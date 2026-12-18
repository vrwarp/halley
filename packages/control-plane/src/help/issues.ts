/**
 * Halley Help and GitHub (concept §6, §8): each sent report opens its own issue through the export
 * gate, the outbox that never loses an intent, and the issue read back (a poll: Halley receives no
 * GitHub webhooks). A case is waiting to reach GitHub (no issue number yet), sent (the issue is
 * open) or closed (the issue was closed: completed, or not planned).
 */
import crypto from 'node:crypto';
import {
  HELP_EVENT_SCHEMA_VERSION,
  HELP_FINGERPRINT_VERSION,
  HELP_OUTCOME_LINES,
  HelpAttachmentSchema,
  isHelpOwnEvent,
  isRoutineRequest,
  HELP_CONFIDENCE_WORDS,
  type FrozenCase,
  type HelpAnswer,
  type HelpBoard,
  type HelpClarify,
  type HelpConfidence,
  type HelpDeveloperCase,
  type HelpEvent,
  type HelpGoal,
  type HelpLights,
  type HelpOutboxItem,
  type HelpOutward,
  type HelpReceipt,
  type UserDto,
} from '@halley/shared';
import type { ControlPlaneContext } from '../control-plane-context.js';
import { ignore, logger } from '../log.js';
import { SourceMaps, defaultSourceMapsDir } from './sourcemaps.js';
import {
  ROLE_WORDS,
  areaOf,
  attachmentsOf,
  buildBrief,
  caseFlags,
  completeness,
  noDeviceOf,
  failingStep,
  composeIssue,
  confidenceRank,
  deviceWords,
  exportTokensOf,
  fingerprintOf,
  hypothesis,
  insideTextsOf,
  issueLabels,
  briefConfirmedWords,
  failedRequestId,
  readableMs,
  personSentence,
  firstNameOf,
  plainSteps,
  seenOf,
  type CaseFile,
  type HeldField,
  noCheckWords,
  evidenceFallback,
  replayDraws,
  noServerLineWhy,
} from './brief.js';
import { toExportableLogLine, type CollectedEvidence } from './evidence.js';
import type { Fingerprint } from './fingerprint.js';
import { ExportGate, GateRefusal, buildNeedles } from './gate.js';
import { HelpGitHub, githubReason } from './github-help.js';
import { registerRepairHook } from './repairs.js';
import { helpRoleOf, type HelpService } from './service.js';
import { parseJson, type HelpCaseRecord } from './store.js';
import { hasMediumReplay, replayKept } from './replay.js';

export interface HelpIssueRecord {
  id: string;
  fingerprint: string;
  fingerprint_v: number;
  fingerprint_parts_json: string;
  number: number | null;
  url: string | null;
  state: 'pending' | 'open' | 'closed';
  closed_reason: string | null;
  moment: HelpCaseRecord['moment'];
  area: string;
  severity: string;
  title_base: string;
  labels_json: string;
  times: number;
  people_json: string;
  first_at: string | null;
  last_at: string | null;
  hypothesis_json: string | null;
  /** Fields the export gate held back from the issue (names and reason classes only). */
  held_json?: string | null;
  /** The issue's title as it went to GitHub (Halley shows the same title). */
  title?: string | null;
  seen_evidence_json: string;
  last_polled_at: string | null;
  created_at: string;
  updated_at: string;
}

interface OutboxRecord {
  id: string;
  issue_id: string;
  case_code: string | null;
  kind: HelpOutboxItem['kind'];
  payload_json: string;
  state: 'waiting' | 'sent' | 'held';
  attempts: number;
  last_error: string | null;
  next_at: string;
  created_at: string;
  sent_at: string | null;
}

/** Waits between outbox attempts: 1 min, 5 min, 15 min, 1 h, then every 3 h. */
export const OUTBOX_BACKOFF_MS = [60_000, 5 * 60_000, 15 * 60_000, 60 * 60_000, 3 * 60 * 60_000];
/** A broken case nobody pressed Send on goes to the developer after this long without new steps. */
export const AUTO_SEND_AFTER_MS = 10 * 60_000;
/**
 * What happens when the export gate distrusts one field. Decision 26 (final): the issue opens without
 * it and says which field was held back and why. `wait_for_admin` stays only as the code path the
 * outbox's "Send without it" uses; it is not a setting.
 */
export const GATE_HELD_POLICY: 'open_without' | 'wait_for_admin' = 'open_without';


export class HelpIssues {
  readonly gh: HelpGitHub;
  /** Decision 25: the web app's source maps, read on the server only. */
  readonly sourceMaps: SourceMaps;
  private timer: ReturnType<typeof setInterval> | null = null;
  private ticking: Promise<void> | null = null;
  private lastRetentionAt = 0;

  constructor(
    private readonly ctx: ControlPlaneContext,
    private readonly help: HelpService,
  ) {
    this.gh = new HelpGitHub(ctx, () => help.store.getSetting('repo'));
    this.sourceMaps = new SourceMaps(defaultSourceMapsDir(ctx.config.webDistDir));
    registerRepairHook('retry_github', async ({ row }) => this.retryNow(row.code));
  }

  get db() {
    return this.ctx.db;
  }

  private now(): number {
    return this.ctx.clock.now();
  }

  private iso(ms = this.now()): string {
    return new Date(ms).toISOString();
  }

  /** Starts the background loop (outbox, reading issues back, auto-send, retention). */
  start(intervalMs = Number(process.env.HALLEY_HELP_TICK_MS) || 60_000): void {
    if (this.timer) return;
    this.timer = setInterval(() => void this.tick().catch((err) => logger.error('help: the GitHub loop failed', { code: 'HELP_TICK_FAILED', err })), intervalMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One pass of everything that runs in the background. Never two at once. */
  tick(opts: { force?: boolean } = {}): Promise<void> {
    if (this.ticking) return this.ticking;
    this.ticking = (async () => {
      try {
        await this.autoSend();
        await this.drainOutbox(opts.force);
        await this.syncAll(opts.force);
        if (opts.force || this.now() - this.lastRetentionAt > 60 * 60_000) {
          this.lastRetentionAt = this.now();
          await this.help.retention().catch((err) => ignore(err, 'help: retention did not finish'));
        }
      } finally {
        this.ticking = null;
      }
    })();
    return this.ticking;
  }

  // ---------------------------------------------------------------------------------------------
  // The case file and the gate
  // ---------------------------------------------------------------------------------------------

  async caseFile(row: HelpCaseRecord): Promise<CaseFile> {
    const lines = await this.help.files.readIntake(row.code);
    const events: HelpEvent[] = [];
    const seen = new Set<string>();
    let frozen: FrozenCase | null = null;
    for (const l of lines) {
      const b = l.body as { evidence?: { frozenCase?: FrozenCase; snapshot?: { events?: HelpEvent[] } }; events?: HelpEvent[] };
      if (b.evidence?.frozenCase && !frozen) frozen = b.evidence.frozenCase;
      for (const e of [...(b.evidence?.frozenCase?.events ?? []), ...(b.evidence?.snapshot?.events ?? []), ...(b.events ?? [])]) {
        const k = `${e.t}:${e.seq}:${e.kind}`;
        if (seen.has(k)) continue;
        seen.add(k);
        events.push(e);
      }
    }
    events.sort((a, b) => a.t - b.t || a.seq - b.seq);
    // Decision 25: minified frames become Halley's real files and functions (the maps stay here)
    const mapped = this.sourceMaps.symbolicateEvents(events);
    events.splice(0, events.length, ...mapped);
    if (frozen) frozen = { ...frozen, events: this.sourceMaps.symbolicateEvents(frozen.events) };
    const server = (await this.help.files.readServerEvidence(row.code).catch((err) => {
      ignore(err, 'help: server evidence unreadable', { caseCode: row.code });
      return null;
    })) as CollectedEvidence | null;
    const person = this.help.person(row.person_email);
    const user = row.person_email ? this.ctx.db.getUserByEmail(row.person_email) : null;
    const active = this.ctx.modelConfigStore.getActive();
    const f: CaseFile = {
      row,
      events,
      frozen,
      server,
      answers: parseJson<HelpAnswer[]>(row.answers_json, []),
      goal: parseJson<HelpGoal | null>(row.goal_json, null),
      goalState: this.help.goalState(row),
      repairs: this.help.repairs(row),
      clarify: parseJson<HelpClarify | null>(row.clarify_json, null),
      lights: parseJson<HelpLights | null>(row.lights_json, null),
      attachments: attachmentsOf(row),
      person,
      role: user ? helpRoleOf(user) : null,
      buildSha: (process.env.HALLEY_BUILD_SHA || '').trim() || null,
      modelRoute: `${active.modelProvider}/${active.modelId}`,
      lastGoodAt: null,
      replay: (() => {
        const k = replayKept(row);
        return { b: k.b.count, a: k.a.count };
      })(),
    };
    await this.siteAstroVersion();
    f.lastGoodAt = await this.help.lastGood(f).catch((err) => {
      ignore(err, 'help: since last good could not be read', { caseCode: row.code }, 'debug');
      return null;
    });
    return f;
  }

  /** The gate for one case: the people list, the church's setup values and the case's inside words. */
  gateFor(f: CaseFile | CaseFile[]): ExportGate {
    const files = Array.isArray(f) ? f : [f];
    const people: Array<{ name?: string | null; email?: string | null }> = this.ctx.db.listUsers().map((u) => ({ name: u.name, email: u.email }));
    const dev = this.help.settings().developerName;
    if (dev) people.push({ name: dev });
    for (const r of this.db.prepared('SELECT DISTINCT on_behalf_of AS n FROM help_cases WHERE on_behalf_of IS NOT NULL LIMIT 500').all() as Array<{ n: string }>) people.push({ name: r.n });
    for (const r of this.db.prepared('SELECT DISTINCT from_address AS a, from_name AS n FROM inbound_emails ORDER BY received_at DESC LIMIT 500').all() as Array<{ a: string; n: string | null }>) people.push({ name: r.n, email: r.a });
    const cfg = this.ctx.config;
    const host = (u: string) => {
      try {
        return u ? new URL(u).hostname : '';
      } catch (err) {
        ignore(err, 'help: a setup address could not be read', {}, 'debug');
        return '';
      }
    };
    const setupValues = [cfg.repo, host(cfg.publicUrl), host(cfg.liveSiteUrl), ...cfg.adminEmails, ...cfg.allowedEmails, ...cfg.allowedDomains].filter(Boolean);
    return new ExportGate(
      buildNeedles({ people, setupValues, insideTexts: files.flatMap(insideTextsOf), exportTokens: files.flatMap(exportTokensOf) }),
    );
  }

  /** The gate for Halley's own fixed words (labels, check lines): the people list and the church's setup values. */
  private fixedGate(): ExportGate {
    const people = this.ctx.db.listUsers().map((u) => ({ name: u.name, email: u.email }));
    const cfg = this.ctx.config;
    return new ExportGate(buildNeedles({ people, setupValues: [cfg.repo, ...cfg.adminEmails, ...cfg.allowedEmails, ...cfg.allowedDomains].filter(Boolean), insideTexts: [], exportTokens: [] }));
  }

  // ---------------------------------------------------------------------------------------------
  // Issues: store
  // ---------------------------------------------------------------------------------------------

  getIssue(id: string | null): HelpIssueRecord | null {
    if (!id) return null;
    return (this.db.prepared('SELECT * FROM help_issues WHERE id = ?').get(id) as HelpIssueRecord | undefined) ?? null;
  }

  private updateIssue(id: string, patch: Partial<HelpIssueRecord>): HelpIssueRecord {
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
    entries.push(['updated_at', this.iso()]);
    this.db.prepared(`UPDATE help_issues SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...entries.map(([, v]) => v as string | number | null), id);
    return this.getIssue(id)!;
  }

  private peopleOf(issue: HelpIssueRecord): string[] {
    return parseJson<string[]>(issue.people_json, []);
  }

  /**
   * A case's replay arrived after its issue opened: the issue gets `help:replay-attached` (the labels
   * are Halley's own fixed words; they go through the gate's label check like every label).
   */
  async replayAttached(row: HelpCaseRecord): Promise<void> {
    const issue = this.getIssue(row.issue_id);
    // Only a replay that draws something, as on the case page (fix round 10)
    if (!issue || !hasMediumReplay(replayKept(row)) || !replayDraws(await this.caseFile(row))) return;
    const labels = parseJson<string[]>(issue.labels_json, []);
    if (labels.includes('help:replay-attached')) return;
    const next = [...labels, 'help:replay-attached'];
    this.updateIssue(issue.id, { labels_json: JSON.stringify(next) });
    this.enqueue(issue.id, null, 'update_issue', { labels: this.fixedGate().seal({ labels: next }).labels });
    logger.info('help: a replay was attached to an issue', { code: 'HELP_REPLAY_ATTACHED', caseCode: row.code, issueId: issue.id });
  }

  // ---------------------------------------------------------------------------------------------
  // Sending a case: it opens its own issue
  // ---------------------------------------------------------------------------------------------

  /** Sends a case: it opens its own issue. `by`: the person, or `auto` after a quiet spell. */
  async sendCase(code: string, by: 'person' | 'auto'): Promise<{ state: 'sent' | 'held' | 'already'; issueId: string | null }> {
    const row = this.help.store.getCaseByCode(code);
    if (!row) return { state: 'already', issueId: null };
    if (row.issue_id) return { state: 'already', issueId: row.issue_id };
    if (!row.server_json) await this.help.collectServerEvidence(code).catch((err) => ignore(err, 'help: evidence before sending', { caseCode: code }));
    const fresh = this.help.store.getCaseByCode(code)!;
    const f = await this.caseFile(fresh);
    const fp = f.row.moment === 'idea' ? ideaFingerprint(f) : fingerprintOf(f);
    const who = f.row.person_email ?? f.row.filed_by_email ?? f.row.on_behalf_of ?? f.row.code;
    const personHash = crypto.createHash('sha256').update(who.toLowerCase()).digest('hex').slice(0, 12);
    const now = this.iso();
    const seenAt = now;
    const h = hypothesis(f);
    // Every report opens its own issue: nothing is folded or matched (a 200-person congregation has few)
    // A new issue
    const id = this.ctx.randomUUID();
    const flags = caseFlags(f);
    const labels = issueLabels(f, flags);
    this.db
      .prepared(
        `INSERT INTO help_issues (id, fingerprint, fingerprint_v, fingerprint_parts_json, state, moment, area, severity, title_base, labels_json, times, people_json, first_at, last_at, hypothesis_json, seen_evidence_json, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, fp.hash, fp.v, JSON.stringify(fp.parts), f.row.moment, areaOf(f), labels.find((l) => l.startsWith('severity:'))!.slice(9), f.row.situation ?? 'general', JSON.stringify(labels), JSON.stringify([personHash]), seenAt, seenAt, JSON.stringify({ text: h.text, confidence: h.confidence }), JSON.stringify(seenOf(f)), now, now);
    this.help.store.updateCase(fresh.id, { issue_id: id, sent_at: now });
    const payload = await this.composeOpen(id, f, fp, labels);
    if (!payload) return { state: 'held', issueId: id };
    this.enqueue(id, code, 'open_issue', payload);
    // A replay that arrived while the issue was being written (after the case was read, before the
    // issue was linked) still labels it (found in fix round 3: a race the faster broken path exposed)
    const latest = this.help.store.getCaseByCode(code);
    if (latest) this.replayAttached(latest);
    logger.info('help: an issue will open', { code: 'HELP_ISSUE_QUEUED', caseCode: code, issueId: id, by });
    return { state: 'sent', issueId: id };
  }

  /**
   * When the export gate distrusts one field of a case: `open_without` (decision 26, final) opens the
   * issue without that field and says so on the issue and in Halley; `wait_for_admin` (tests only)
   * holds the issue until an admin presses "Send without it" in the outbox.
   */
  gateHeldPolicy: 'open_without' | 'wait_for_admin' = GATE_HELD_POLICY;

  private async composeOpen(issueId: string, f: CaseFile, fp: Fingerprint, labels: string[], policy = this.gateHeldPolicy): Promise<{ title: string; body: string; labels: string[] } | null> {
    const issue = this.getIssue(issueId)!;
    const gate = this.gateFor(f);
    try {
      const c = composeIssue(f, gate, {
        reporter: this.reporter(f),
        people: this.peopleOf(issue).length,
        times: issue.times,
        firstAt: issue.first_at,
        lastAt: issue.last_at,
        fingerprint: fp,
        labels,
        similar: this.similar(issue),
        versions: this.versions(f),
        sameCauseTraces: 1,
        appUrl: this.ctx.config.publicUrl,
        policy,
      });
      this.updateIssue(issueId, { title: c.title, held_json: c.held.length > 0 ? JSON.stringify(c.held) : null });
      if (c.held.length > 0) {
        this.help.store.updateCase(f.row.id, { held_json: JSON.stringify(c.held) });
        this.noteHeldOpened(issueId, f.row.code, c.held);
      }
      return { title: c.title, body: c.body, labels: c.labels };
    } catch (err) {
      if (!(err instanceof GateRefusal)) throw err;
      this.help.store.updateCase(f.row.id, { held_json: JSON.stringify([{ field: err.field, reason: err.why }]) });
      this.held(issueId, f.row.code, 'open_issue', err);
      return null;
    }
  }

  /** "a volunteer on an iPad": who reported it, with no name and no number (decision 59). */
  reporter(f: CaseFile): string {
    const role = f.role ? ROLE_WORDS[f.role] : f.row.source === 'email' ? 'emailed in' : f.row.on_behalf_of ? 'filed for them' : 'not signed in';
    return `${role}, ${deviceWords(f)}`;
  }

  /** The issue's body as last sent (the opening, or the latest edit), to edit one line of it. */
  latestBody(issueId: string): string | null {
    const rows = this.db.prepared("SELECT payload_json FROM help_outbox WHERE issue_id = ? AND kind IN ('open_issue', 'update_issue') ORDER BY created_at DESC, rowid DESC").all(issueId) as Array<{ payload_json: string }>;
    for (const r of rows) {
      const p = parseJson<{ body?: string }>(r.payload_json, {});
      if (p.body) return p.body;
    }
    return null;
  }

  /**
   * The person confirmed what was sent ("That's right") after the issue opened: the issue's Brief and
   * Goal lines say so too, so Halley and the issue never disagree (fix round 1).
   */
  noteConfirmed(row: HelpCaseRecord): void {
    const issue = this.getIssue(row.issue_id);
    if (!issue || !issue.number && !this.latestBody(issue.id)) return;
    const body = this.latestBody(issue.id);
    if (!body) return;
    // Fix round 4: reading and sending the brief doesn't confirm a guessed goal; the Brief line says what
    // the Goal line above it says (the same words as the case page)
    const goalConfirmed = /goal confidence: confirmed by the reporter/.test(body);
    const next = body.replace(/^Agent-written, not confirmed/m, briefConfirmedWords('reporter', goalConfirmed ? 'confirmed' : 'guessed'));
    if (next !== body) this.enqueue(issue.id, null, 'update_issue', { body: next });
  }

  /** The outbox says what was left out of an issue that opened anyway (the field and why, never the words). */
  private noteHeldOpened(issueId: string, caseCode: string, held: HeldField[]): void {
    const what = held.map((x) => `${x.field} (${x.reason})`).join('; ');
    logger.warn('help: the export gate left a field out of an issue', { code: 'HELP_GATE_HELD_FIELD', caseCode, fields: held.map((x) => x.field) });
    this.db
      .prepared("INSERT INTO help_outbox (id, issue_id, case_code, kind, payload_json, state, attempts, last_error, next_at, created_at) VALUES (?, ?, ?, 'update_issue', '{\"note\":true}', 'held', 0, ?, ?, ?)")
      .run(this.ctx.randomUUID(), issueId, caseCode, `Opened without the ${what}: the export gate left it out. It stays in Halley.`, this.iso(), this.iso());
  }

  /**
   * "Send without it" / "Try now" on a held outbox item: an issue the gate held back opens without the
   * fields it distrusts; a note about an issue that opened anyway is cleared.
   */
  async retryHeld(itemId: string): Promise<void> {
    const item = this.db.prepared("SELECT * FROM help_outbox WHERE id = ? AND state = 'held'").get(itemId) as OutboxRecord | undefined;
    if (!item) return;
    const issue = this.getIssue(item.issue_id);
    const row = item.case_code ? this.help.store.getCaseByCode(item.case_code) : null;
    if (item.kind === 'open_issue' && issue && issue.number === null && row) {
      const f = await this.caseFile(row);
      const fp = f.row.moment === 'idea' ? ideaFingerprint(f) : fingerprintOf(f);
      const payload = await this.composeOpen(issue.id, f, fp, parseJson<string[]>(issue.labels_json, []), 'open_without');
      // Nothing was queued (fix round 5): never marked sent; the gate's fresh held row replaces this one
      if (!payload) {
        this.db.prepared('DELETE FROM help_outbox WHERE id = ?').run(item.id);
        return;
      }
      this.enqueue(issue.id, row.code, 'open_issue', payload);
    }
    this.db.prepared("UPDATE help_outbox SET state = 'sent', sent_at = ? WHERE id = ?").run(this.iso(), item.id);
    await this.drainOutbox(true);
  }

  private astro: { at: number; version: string | null } | null = null;

  /**
   * The Astro version the site declares (its package.json on the base branch), read at most once an
   * hour (fix round 1 left it "unknown"). `HALLEY_ASTRO_VERSION` wins when set.
   */
  async siteAstroVersion(): Promise<string | null> {
    if (process.env.HALLEY_ASTRO_VERSION) return process.env.HALLEY_ASTRO_VERSION;
    if (this.astro && this.now() - this.astro.at < 60 * 60_000) return this.astro.version;
    let version: string | null = null;
    try {
      const text = await this.ctx.github.readRepoFile('package.json', this.ctx.config.baseBranch);
      const pkg = text ? (JSON.parse(text) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string> }) : null;
      const v = pkg?.dependencies?.astro ?? pkg?.devDependencies?.astro ?? null;
      version = v && /^[~^]?\d+\.\d+(\.\d+)?([-.][A-Za-z0-9.]+)?$/.test(v.trim()) ? v.trim() : null;
    } catch (err) {
      ignore(err, "help: the site's Astro version could not be read", {}, 'debug');
    }
    this.astro = { at: this.now(), version };
    return version;
  }

  versions(f: CaseFile): Record<string, string | null> {
    const dev = f.events.find((e): e is Extract<HelpEvent, { kind: 'device' }> => e.kind === 'device');
    // The Service Worker the phone ran (fix round 1 left it "unknown"): its own report, newest first
    const sw = [...f.events].reverse().find((e): e is Extract<HelpEvent, { kind: 'service_worker' }> => e.kind === 'service_worker' && Boolean(e.version));
    const active = this.ctx.modelConfigStore.getActive();
    const helpModel = this.help.helpModel();
    return {
      'Halley commit': f.buildSha,
      'runner image': (process.env.HALLEY_WORKSPACE_IMAGE || '').split('@')[0]?.split(':').pop() || f.buildSha,
      Astro: process.env.HALLEY_ASTRO_VERSION || this.astro?.version || null,
      'model route': `${active.modelProvider}/${active.modelId}`,
      'help model': helpModel ? `${helpModel.provider}/${helpModel.modelId}` : null,
      'app build': dev?.appBuild ?? null,
      'service worker': dev?.swVersion ?? sw?.version ?? null,
      node: process.version,
      'event schema': String(HELP_EVENT_SCHEMA_VERSION),
    };
  }

  /** Similar past issues: ones in the same area. */
  private similar(issue: HelpIssueRecord): Array<{ number: number; state: string }> {
    const rows = this.db.prepared('SELECT * FROM help_issues WHERE id != ? AND number IS NOT NULL AND area = ? ORDER BY updated_at DESC LIMIT 5').all(issue.id, issue.area) as unknown as HelpIssueRecord[];
    return rows.map((r) => ({ number: r.number!, state: r.state }));
  }

  // ---------------------------------------------------------------------------------------------
  // The outbox: never lost
  // ---------------------------------------------------------------------------------------------

  private enqueue(issueId: string, caseCode: string | null, kind: OutboxRecord['kind'], payload: Record<string, unknown>): void {
    this.db
      .prepared('INSERT INTO help_outbox (id, issue_id, case_code, kind, payload_json, state, attempts, next_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)')
      .run(this.ctx.randomUUID(), issueId, caseCode, kind, JSON.stringify(payload), 'waiting', this.iso(), this.iso());
  }

  private held(issueId: string, caseCode: string | null, kind: OutboxRecord['kind'], err: GateRefusal): void {
    logger.warn('help: the export gate held something back', { code: 'HELP_GATE_HELD', caseCode, field: err.field, why: err.why });
    this.db
      .prepared("INSERT INTO help_outbox (id, issue_id, case_code, kind, payload_json, state, attempts, last_error, next_at, created_at) VALUES (?, ?, ?, ?, '{}', 'held', 0, ?, ?, ?)")
      .run(this.ctx.randomUUID(), issueId, caseCode, kind, `The export gate held back the ${err.field}: ${err.why}`, this.iso(), this.iso());
  }

  /** What has not reached GitHub yet (waiting or held), newest first. */
  unsent(limit = 50): OutboxRecord[] {
    return this.db.prepared("SELECT * FROM help_outbox WHERE state != 'sent' ORDER BY created_at DESC LIMIT ?").all(limit) as unknown as OutboxRecord[];
  }

  outboxView(r: OutboxRecord): HelpOutboxItem {
    const reason =
      r.state === 'held'
        ? r.last_error
        : r.state === 'waiting' && r.attempts > 0
          ? `Waiting to reach the developer, tried ${r.attempts} ${r.attempts === 1 ? 'time' : 'times'} — ${r.last_error ?? 'no answer'}`
          : r.state === 'waiting'
            ? this.getIssue(r.issue_id)?.number === null
              ? 'Waiting for its issue to open on GitHub first'
              : // Which issue it is for (fix round 7: the rows named none)
                `Waiting to go${this.getIssue(r.issue_id)?.number ? ` to #${this.getIssue(r.issue_id)!.number}` : ''} (not tried yet)`
            : null;
    // Every row names its case (fix round 10: an issue's own update named none)
    return { id: r.id, kind: r.kind, caseCode: r.case_code ?? this.help.store.listCasesByIssue(r.issue_id)[0]?.code ?? null, state: r.state, attempts: r.attempts, reason, nextAt: r.state === 'waiting' ? r.next_at : null, createdAt: r.created_at };
  }

  /** "Send it to the developer again": the case's waiting outbox items go now. */
  async retryNow(code: string): Promise<{ ok: boolean; note?: string }> {
    const row = this.help.store.getCaseByCode(code);
    if (!row) return { ok: false, note: 'no_case' };
    if (!row.issue_id) await this.sendCase(code, 'person');
    const fresh = this.help.store.getCaseByCode(code)!;
    this.db.prepared("UPDATE help_outbox SET next_at = ? WHERE state = 'waiting' AND issue_id = ?").run(this.iso(), fresh.issue_id ?? '');
    await this.drainOutbox(true);
    const left = this.db.prepared("SELECT COUNT(*) AS n FROM help_outbox WHERE state = 'waiting' AND issue_id = ?").get(fresh.issue_id ?? '') as { n: number };
    return left.n === 0 ? { ok: true } : { ok: false, note: 'github_not_reached' };
  }

  async drainOutbox(force = false, pass = 0): Promise<void> {
    // Items queued while this pass ran (a +1's comment, the title's counter) go in a second pass, so
    // nothing waits behind an issue that just opened (fix round 3: "Waiting to go" with no reason)
    const startedAt = this.iso();
    let openedOne = false;
    const due = this.db
      .prepared("SELECT * FROM help_outbox WHERE state = 'waiting' AND (? = 1 OR next_at <= ?) ORDER BY CASE kind WHEN 'open_issue' THEN 0 ELSE 1 END, created_at ASC LIMIT 50")
      .all(force ? 1 : 0, this.iso()) as unknown as OutboxRecord[];
    const blocked = new Set<string>();
    for (const item of due) {
      // In order per issue: a comment waits for its issue to open
      if (blocked.has(item.issue_id)) continue;
      const issue = this.getIssue(item.issue_id);
      if (!issue) {
        this.db.prepared("UPDATE help_outbox SET state = 'held', last_error = 'The issue is gone' WHERE id = ?").run(item.id);
        continue;
      }
      if (item.kind !== 'open_issue' && issue.number === null) {
        blocked.add(item.issue_id);
        continue;
      }
      const payload = JSON.parse(item.payload_json) as { title?: string; body?: string; labels?: string[] };
      try {
        if (item.kind === 'open_issue') {
          const created = await this.gh.createIssue({ title: payload.title!, body: payload.body!, labels: payload.labels ?? [] });
          this.updateIssue(issue.id, { number: created.number, url: created.html_url, state: 'open' });
          logger.info('help: an issue opened', { code: 'HELP_ISSUE_OPENED', issueId: issue.id, number: created.number });
          openedOne = true;
        } else if (item.kind === 'comment') {
          await this.gh.addComment(issue.number!, payload.body!);
        } else if (item.kind === 'update_issue') {
          const { state: st, reason } = payload as { state?: 'open' | 'closed'; reason?: 'completed' | 'not_planned' };
          await this.gh.updateIssue(issue.number!, { ...(payload.title ? { title: payload.title } : {}), ...(payload.body ? { body: payload.body } : {}), ...(payload.labels ? { labels: payload.labels } : {}), ...(st ? { state: st } : {}), ...(st === 'closed' && reason ? { state_reason: reason } : {}) });
          if (st === 'closed') this.updateIssue(issue.id, { state: 'closed', closed_reason: reason ?? 'completed' });
        }
        this.db.prepared("UPDATE help_outbox SET state = 'sent', sent_at = ?, attempts = attempts + 1, last_error = NULL WHERE id = ?").run(this.iso(), item.id);
      } catch (err) {
        const attempts = item.attempts + 1;
        const wait = OUTBOX_BACKOFF_MS[Math.min(attempts - 1, OUTBOX_BACKOFF_MS.length - 1)]!;
        this.db.prepared('UPDATE help_outbox SET attempts = ?, last_error = ?, next_at = ? WHERE id = ?').run(attempts, githubReason(err), this.iso(this.now() + wait), item.id);
        logger.warn('help: GitHub could not be reached; the outbox will try again', { code: 'HELP_OUTBOX_RETRY', issueId: issue.id, attempts, reason: githubReason(err) });
        blocked.add(item.issue_id);
      }
    }
    if (pass < 2) {
      const behind = this.db.prepared("SELECT COUNT(*) AS n FROM help_outbox WHERE state = 'waiting' AND created_at >= ? AND (? = 1 OR next_at <= ?)").get(startedAt, force ? 1 : 0, this.iso()) as { n: number };
      if (openedOne || behind.n > 0) await this.drainOutbox(force, pass + 1);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Reading issues back
  // ---------------------------------------------------------------------------------------------

  async syncAll(force = false): Promise<void> {
    const pollMs = Number(process.env.HALLEY_HELP_POLL_MS) || 5 * 60_000;
    const due = (this.db.prepared("SELECT * FROM help_issues WHERE number IS NOT NULL AND state = 'open' ORDER BY COALESCE(last_polled_at, '') ASC LIMIT 30").all() as unknown as HelpIssueRecord[]).filter(
      (i) => force || !i.last_polled_at || this.now() - Date.parse(i.last_polled_at) >= pollMs,
    );
    for (const issue of due) {
      try {
        await this.syncIssue(issue);
      } catch (err) {
        logger.warn('help: an issue could not be read from GitHub', { code: 'HELP_ISSUE_SYNC_FAILED', issueId: issue.id, reason: githubReason(err) });
      }
    }
  }

  /**
   * Reads one issue back. Closing it on GitHub closes its cases: completed ("This is sorted now"), or
   * not planned ("This won't change soon"). Reopening it opens them again.
   */
  async syncIssue(issue0: HelpIssueRecord): Promise<HelpIssueRecord> {
    let issue = this.updateIssue(issue0.id, { last_polled_at: this.iso() });
    const gi = await this.gh.getIssue(issue.number!);
    issue = this.updateIssue(issue.id, { state: gi.state, closed_reason: gi.state === 'closed' ? (gi.state_reason ?? 'completed') : null });
    const outcome = gi.state === 'closed' ? (gi.state_reason === 'not_planned' ? 'wont_fix' : 'closed') : null;
    for (const row of this.help.store.listCasesByIssue(issue.id)) {
      if (row.outcome === outcome) continue;
      this.help.store.updateCase(row.id, { outcome, ...(outcome ? { news_at: this.iso() } : {}) });
    }
    return issue;
  }

  /**
   * The issue body's cause line, rebuilt with a surer cause (fix round 3). Only these lines change.
   */
  private withCause(body: string, cause: { text: string; confidence: HelpConfidence }): string {
    const words = HELP_CONFIDENCE_WORDS[cause.confidence];
    return body
      .replace(/^(\*\*Triage:\*\* Cause \()[^)]*(\): ).*?( · Evidence: )/m, (_m, a: string, b: string, c: string) => `${a}${words}${b}${cause.text}${c}`)
      .replace(/^### Cause \([^)]*\)\n.*?( · evidence: )/m, (_m, a: string) => `### Cause (${words})\n${cause.text}${a}`)
      .replace(/^(Case \S+ · fingerprint .*? · Cause \()[^)]*(\): ).*?( · Evidence: )/m, (_m, a: string, b: string, c: string) => `${a}${words}${b}${cause.text}${c}`)
      .replace(/("hypothesis":\{[^}]*?"confidence":")[a-z_]+"/, (_m, a: string) => `${a}${cause.confidence}"`);
  }

  /**
   * A case's own evidence came in after its issue opened (fix round 4): when it makes the cause surer,
   * the issue's stored cause and its body say so too.
   */
  async raiseCause(issueId: string, code: string): Promise<void> {
    const issue = this.getIssue(issueId);
    const row = this.help.store.getCaseByCode(code);
    if (!issue || !row) return;
    const h = hypothesis(await this.caseFile(row));
    const prev = parseJson<{ text: string; confidence: HelpConfidence } | null>(issue.hypothesis_json, null);
    if (prev && confidenceRank(h.confidence) <= confidenceRank(prev.confidence)) return;
    const next = { text: h.text, confidence: h.confidence };
    this.updateIssue(issueId, { hypothesis_json: JSON.stringify(next) });
    const body = this.latestBody(issueId);
    if (!body) return;
    const nextBody = this.withCause(body, next);
    if (nextBody !== body) this.enqueue(issueId, null, 'update_issue', { body: nextBody });
  }

  // ---------------------------------------------------------------------------------------------
  // Background: auto-send
  // ---------------------------------------------------------------------------------------------

  /**
   * Broken cases nobody sent (they closed Help) go to the developer after a quiet spell. Not one filed
   * signed out with no evidence at all.
   */
  private async autoSend(): Promise<void> {
    const before = this.iso(this.now() - AUTO_SEND_AFTER_MS);
    const rows = this.db
      .prepared(
        "SELECT * FROM help_cases WHERE issue_id IS NULL AND outcome IS NULL AND source != 'migrated' AND moment IN ('broken', 'most_broken') AND (person_email IS NOT NULL OR filed_by_email IS NOT NULL OR device_events > 0) AND updated_at <= ? AND created_at >= ? ORDER BY created_at ASC LIMIT 20",
      )
      .all(before, this.iso(this.now() - 14 * 24 * 60 * 60_000)) as unknown as HelpCaseRecord[];
    for (const row of rows) await this.sendCase(row.code, 'auto').catch((err) => ignore(err, 'help: auto-send failed', { caseCode: row.code }));
  }

  // ---------------------------------------------------------------------------------------------
  // Views
  // ---------------------------------------------------------------------------------------------

  /** Where a case is, in one line for the person. */
  line(row: HelpCaseRecord): string {
    const issue = this.getIssue(row.issue_id);
    if (row.outcome === 'closed' || row.outcome === 'wont_fix') return HELP_OUTCOME_LINES[row.outcome];
    if (!issue) return 'Received. Help has it.';
    const developer = this.help.developerName();
    if (issue.number === null) {
      const waiting = this.db.prepared("SELECT * FROM help_outbox WHERE issue_id = ? AND state != 'sent' ORDER BY created_at ASC LIMIT 1").get(issue.id) as OutboxRecord | undefined;
      if (waiting && (waiting.state === 'held' || waiting.attempts > 0)) return `Waiting to reach ${developer}. Halley keeps trying; nothing is lost.`;
    }
    return `Sent to ${developer}.`;
  }

  /** What leaves for GitHub, exactly (or would leave), for the receipt's "what leaves" note. */
  async outward(row: HelpCaseRecord): Promise<HelpOutward> {
    // Filed by the office or by email: what stays is theirs, not the person's (fix round 6)
    const stays = row.source === 'email' ? ['your email', 'your name'] : noDeviceOf(row) ? ['what the office wrote', 'their name'] : ['your words', ...(attachmentsOf(row).some((a) => a.kind === 'screenshot') ? ['your screenshot'] : []), 'your name'];
    // A replay with nothing to draw isn't promised (fix round 10, as on the case page)
    const replay = hasMediumReplay(replayKept(row)) && replayDraws(await this.caseFile(row));
    // No device, no steps (fix round 7): what goes is what happened and when
    const going = noDeviceOf(row) ? 'what happened and when' : `the steps, codes and timings${replay ? ' (a replay with every word left out)' : ''}`;
    const line = `Going to GitHub: ${going}, with no name. Staying in Halley: ${[...stays.slice(0, -1), ...(replay ? ['the full replay'] : []), stays.at(-1)!].join(', ')}.`;
    const sent = (this.db.prepared("SELECT * FROM help_outbox WHERE case_code = ? AND kind IN ('open_issue', 'comment') ORDER BY created_at ASC LIMIT 1").get(row.code) as OutboxRecord | undefined) ?? null;
    if (sent) {
      const p = JSON.parse(sent.payload_json) as { title?: string; body?: string; labels?: string[] };
      return { line, title: p.title ?? null, labels: p.labels ?? [], body: p.body ?? null, state: sent.state === 'held' ? 'held' : sent.state === 'sent' ? 'sent' : 'will_send', held: parseJson<HeldField[]>(row.held_json ?? null, []) };
    }
    // Not sent yet: compose what would go, through the same gate
    const f = await this.caseFile(row);
    const gate = this.gateFor(f);
    const fp = f.row.moment === 'idea' ? ideaFingerprint(f) : fingerprintOf(f);
    try {
      const c = composeIssue(f, gate, {
        reporter: this.reporter(f),
        people: 1,
        times: 1,
        firstAt: row.created_at,
        lastAt: row.created_at,
        fingerprint: fp,
        labels: issueLabels(f, caseFlags(f)),
        similar: [],
        versions: this.versions(f),
        sameCauseTraces: 1,
        appUrl: this.ctx.config.publicUrl,
      });
      return { line, title: c.title, labels: c.labels, body: c.body, state: 'will_send', held: c.held };
    } catch (err) {
      if (!(err instanceof GateRefusal)) throw err;
      return { line, title: null, labels: [], body: null, state: 'held', held: [{ field: err.field, reason: err.why }] };
    }
  }

  /** `forHelper`: Joy's or Sam's view of someone else's case, which names the person (fix round 12). */
  async receipt(row: HelpCaseRecord, forHelper = false): Promise<HelpReceipt> {
    // The person's meter: a failure Help understood names what they were doing (its failed step), so
    // no empty circle sits under "When you started a new draft, it stopped." (fix round 6); the
    // developer's brief still says the goal wasn't confirmed
    const personCompleteness = (f: CaseFile) => {
      const c = completeness(f);
      if (f.row.moment !== 'broken' || !failingStep(f)) return c;
      return { ...c, items: c.items.map((i) => (i.id === 'goal' ? { ...i, ok: true, why: null, fill: null } : i)) };
    };
    const f = await this.caseFile(row);
    return {
      code: row.code as HelpReceipt['code'],
      sentence: personSentence(f, forHelper ? (firstNameOf(f) ?? 'They') : undefined),
      completeness: personCompleteness(f),
      outward: await this.outward(row),
      attachments: attachmentsOf(row).map((a) => HelpAttachmentSchema.parse(a)),
      confirmed: Boolean(row.confirmed_at),
    };
  }

  /** The developer's case page: the brief, the stitched trace, the unmasked trail, the issue, everything. */
  async developerCase(row: HelpCaseRecord): Promise<HelpDeveloperCase> {
    const f = await this.caseFile(row);
    const issue = this.getIssue(row.issue_id);
    const brief = buildBrief(f, { sameCauseTraces: issue ? this.help.store.listCasesByIssue(issue.id).filter((r) => !noDeviceOf(r)).length : 1 });
    // One cause everywhere (fix round 3): when the issue knows more (a +1 raised it), its cause text and
    // confidence replace the case's own, together, so "not enough evidence (near certain)" can't happen
    const issueCause = issue ? parseJson<{ text: string; confidence: HelpConfidence } | null>(issue.hypothesis_json, null) : null;
    if (issueCause && confidenceRank(issueCause.confidence) > confidenceRank(brief.likelyCause.confidence)) brief.likelyCause = { ...brief.likelyCause, text: issueCause.text, confidence: issueCause.confidence };
    brief.triage = `Cause (${HELP_CONFIDENCE_WORDS[brief.likelyCause.confidence]}): ${brief.likelyCause.text} · Evidence: ${brief.likelyCause.refs[0] ?? evidenceFallback(row)} · Reproduced: ${noCheckWords(f) ?? 'not attempted'}`;
    // The stitched trace: device requests on the server's clock (by their recorded offset), server lines
    // by time; the failing request marked (with a row saying when the server has no line for it), and
    // routine polling folded into count lines (fix round 1)
    const failedId = failedRequestId(f);
    const raw: Array<HelpDeveloperCase['trace'][number] & { routine: boolean }> = [];
    // Help's own taps and calls fold into one "In Help" line, as in the issue and the step list (fix round 3)
    const inHelp = { at: 0, n: 0 };
    const serverFlagged = new Set((f.server?.lines ?? []).filter((l) => l.requestId && (l.level === 'warn' || l.level === 'error')).map((l) => l.requestId!));
    for (const e of f.events) {
      if (e.kind !== 'request' && e.kind !== 'intent' && e.kind !== 'tap' && e.kind !== 'error' && e.kind !== 'screen') continue;
      const at = e.kind === 'request' && e.serverTime ? e.serverTime : e.t + ((e.kind === 'request' ? e.clockOffsetMs : undefined) ?? 0);
      // (a Help request that failed stays listed: it may be the evidence, as the agent's 529 is; so does
      // one the server logged a warning or error for, even when the device got an answer: the agent
      // falls back to the scripted cards after a 529, so the phone sees 200)
      if (e.kind !== 'error' && isHelpOwnEvent(e) && !(e.kind === 'request' && (e.requestId === failedId || (e.outcome !== 'ok' && e.outcome !== 'aborted') || (e.requestId && serverFlagged.has(e.requestId))))) {
        if (inHelp.n === 0) inHelp.at = at;
        inHelp.n += 1;
        continue;
      }
      // The browser gave up, but the server finished it: say both (fix round 3)
      const finished = e.kind === 'request' && e.outcome === 'aborted' ? (f.server?.lines ?? []).find((l) => l.requestId === e.requestId && typeof l.raw.status === 'number') : undefined;
      const text =
        e.kind === 'request'
          ? `${e.method} ${e.route} → ${e.status ?? e.outcome}${e.ms !== undefined ? ` (${readableMs(e.ms)})` : ''}${finished ? ` · the server finished it later: ${finished.raw.status as number}${typeof finished.raw.durationMs === 'number' ? ` in ${readableMs(finished.raw.durationMs)}` : ''}` : ''}`
          : e.kind === 'intent'
            ? `intent ${e.action}`
            : e.kind === 'tap'
              ? `tap ${e.role}${e.label ? ` ${e.label}` : ''}`
              : e.kind === 'screen'
                ? `screen ${e.screen}`
                : `error ${e.name}${e.inside?.message ? `: ${e.inside.message}` : ''}`;
      const failed = e.kind === 'request' && e.requestId === failedId;
      raw.push({ at: new Date(at).toISOString(), side: 'device', text, requestId: e.kind === 'request' ? e.requestId : null, failed, routine: e.kind === 'request' && isRoutineRequest(e) });
      if (failed && !(f.server?.lines ?? []).some((l) => l.requestId === failedId)) {
        raw.push({ at: new Date(at + 1).toISOString(), side: 'server', text: `no server line for this request: ${noServerLineWhy(e as { status?: number })}`, requestId: failedId, failed: true, routine: false });
      }
    }
    if (inHelp.n > 0) raw.push({ at: new Date(inHelp.at).toISOString(), side: 'device', text: `In Help: ${inHelp.n} ${inHelp.n === 1 ? 'step' : 'steps'} (Help's own taps and calls, folded)`, requestId: null, failed: false, routine: false });
    for (const l of f.server?.lines ?? []) {
      const ex = toExportableLogLine(l);
      const msg = typeof l.raw.msg === 'string' && l.raw.msg !== 'http request' ? l.raw.msg : '';
      const access = ex.route ? `${ex.method ?? ''} ${ex.route}${ex.status ? ` → ${ex.status}` : ''}${ex.durations?.durationMs !== undefined ? ` (${readableMs(ex.durations.durationMs)})` : ''}`.trim() : '';
      const routine = ex.level === 'info' && (ex.status ?? 200) < 400 && Boolean(ex.route && isRoutineRequest({ method: ex.method ?? 'GET', route: ex.route, outcome: 'ok' }));
      raw.push({ at: l.ts, side: 'server', text: `${l.component} ${l.level}${l.code && l.code !== 'HTTP_REQUEST' ? ` ${l.code}` : ''} ${access} ${msg}`.replace(/\s+/g, ' ').trim().slice(0, 300), requestId: l.requestId ?? null, failed: Boolean(failedId && l.requestId === failedId), routine });
    }
    raw.sort((a, b) => a.at.localeCompare(b.at));
    const trace: HelpDeveloperCase['trace'] = [];
    let run: { n: number; at: string } | null = null;
    for (const r of raw) {
      if (r.routine) {
        run = run ? { n: run.n + 1, at: run.at } : { n: 1, at: r.at };
        continue;
      }
      if (run) trace.push({ at: run.at, side: 'device', text: `… ${run.n} routine ${run.n === 1 ? 'request' : 'requests'} (status checks and polling), all answered`, requestId: null });
      run = null;
      const { routine: _r, ...row } = r;
      trace.push(row);
    }
    if (run) trace.push({ at: run.at, side: 'device', text: `… ${run.n} routine ${run.n === 1 ? 'request' : 'requests'} (status checks and polling), all answered`, requestId: null });
    const trail = [
      ...plainSteps(f, 30),
      ...f.answers.map((a) => `Answered “${a.typed ?? a.label}” on ${a.card}`),
      ...(row.words ? [`In their words: ${row.words}`] : []),
    ];
    const outward = await this.outward(row);
    return {
      brief,
      trace: trace.slice(-300),
      trail,
      noReplay: noCheckWords(f),
      forCodingAgent: [
        `Halley Help case ${row.code}${issue?.number ? ` (issue #${issue.number}${issue.url ? `, ${issue.url}` : ''})` : ''}.`,
        brief.triage,
        '',
        outward.body ?? '(nothing has left Halley for this case)',
      ].join('\n'),
      attachments: f.attachments,
    };
  }

  /** The Help board: every case, newest first, and what has not reached GitHub yet. */
  board(viewer: UserDto): HelpBoard {
    return { cases: this.help.listAll(viewer), outbox: this.unsent().map((r) => this.outboxView(r)), repo: this.gh.repo };
  }
}

/** An idea's fingerprint: the area and the goal (ideas about the same thing fold together). */
export function ideaFingerprint(f: CaseFile): Fingerprint {
  const goal = f.goalState?.goalId ?? 'none';
  const area = areaOf(f);
  const key = `v${HELP_FINGERPRINT_VERSION}|idea|${area}|${goal}`;
  return { v: HELP_FINGERPRINT_VERSION, key, hash: crypto.createHash('sha256').update(key).digest('hex').slice(0, 12), parts: { code: 'idea', frames: [], route: f.row.route ?? '', step: goal } };
}


