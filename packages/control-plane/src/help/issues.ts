/**
 * Halley Help and GitHub: each sent report opens its own issue (scrubbed of names, emails and the
 * person's typed words), the outbox that never loses an intent, and the issue read back (a poll:
 * Halley receives no GitHub webhooks). A case is waiting to reach GitHub (no issue number yet), sent (the issue is
 * open) or closed (the issue was closed: completed, or not planned).
 */
import crypto from 'node:crypto';
import {
  HELP_EVENT_SCHEMA_VERSION,
  HELP_FINGERPRINT_VERSION,
  HELP_OUTCOME_LINES,
  isHelpOwnEvent,
  isRoutineRequest,
  HELP_CONFIDENCE_WORDS,
  type FrozenCase,
  type HelpAnswer,
  type HelpBoard,
  type HelpConfidence,
  type HelpDeveloperCase,
  type HelpEvent,
  type HelpOutboxItem,
  type UserDto,
} from '@halley/shared';
import type { ControlPlaneContext } from '../control-plane-context.js';
import { ignore, logger } from '../log.js';
import { SourceMaps, defaultSourceMapsDir } from './sourcemaps.js';
import {
  ROLE_WORDS,
  areaOf,
  buildBrief,
  caseFlags,
  noDeviceOf,
  composeIssue,
  confidenceRank,
  deviceWords,
  fingerprintOf,
  hypothesis,
  issueLabels,
  failedRequestId,
  readableMs,
  plainSteps,
  typedTextsOf,
  type CaseFile,
  noCheckWords,
  evidenceFallback,
  replayDraws,
  noServerLineWhy,
} from './brief.js';
import { toExportableLogLine, type CollectedEvidence } from './evidence.js';
import type { Fingerprint } from './fingerprint.js';
import { Scrubber } from './scrub.js';
import { HelpGitHub, githubReason } from './github-help.js';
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
  state: 'waiting' | 'sent';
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
  // The case file and the scrub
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
      repairs: this.help.repairs(row),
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

  /** The scrub for one case: the people Halley knows and what the person typed. */
  scrubberFor(f: CaseFile): Scrubber {
    const people: Array<{ name?: string | null; email?: string | null }> = this.ctx.db.listUsers().map((u) => ({ name: u.name, email: u.email }));
    const dev = this.help.settings().developerName;
    if (dev) people.push({ name: dev });
    for (const r of this.db.prepared('SELECT DISTINCT on_behalf_of AS n FROM help_cases WHERE on_behalf_of IS NOT NULL LIMIT 500').all() as Array<{ n: string }>) people.push({ name: r.n });
    for (const r of this.db.prepared('SELECT DISTINCT from_address AS a, from_name AS n FROM inbound_emails ORDER BY received_at DESC LIMIT 500').all() as Array<{ a: string; n: string | null }>) people.push({ name: r.n, email: r.a });
    return new Scrubber({ people, typed: typedTextsOf(f) });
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

  /** A case's replay arrived after its issue opened: the issue gets `help:replay-attached`. */
  async replayAttached(row: HelpCaseRecord): Promise<void> {
    const issue = this.getIssue(row.issue_id);
    if (!issue || !hasMediumReplay(replayKept(row)) || !replayDraws(await this.caseFile(row))) return;
    const labels = parseJson<string[]>(issue.labels_json, []);
    if (labels.includes('help:replay-attached')) return;
    const next = [...labels, 'help:replay-attached'];
    this.updateIssue(issue.id, { labels_json: JSON.stringify(next) });
    this.enqueue(issue.id, null, 'update_issue', { labels: next });
    logger.info('help: a replay was attached to an issue', { code: 'HELP_REPLAY_ATTACHED', caseCode: row.code, issueId: issue.id });
    void this.drainOutbox().catch((err) => ignore(err, 'help: the outbox could not be drained now'));
  }

  // ---------------------------------------------------------------------------------------------
  // Sending a case: it opens its own issue
  // ---------------------------------------------------------------------------------------------

  /** Sends a case: it opens its own issue. `by`: the person, or `auto` after a quiet spell. */
  async sendCase(code: string, by: 'person' | 'auto'): Promise<{ state: 'sent' | 'already'; issueId: string | null }> {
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
      .run(id, fp.hash, fp.v, JSON.stringify(fp.parts), f.row.moment, areaOf(f), labels.find((l) => l.startsWith('severity:'))!.slice(9), f.row.situation ?? 'general', JSON.stringify(labels), JSON.stringify([personHash]), seenAt, seenAt, JSON.stringify({ text: h.text, confidence: h.confidence }), '{}', now, now);
    this.help.store.updateCase(fresh.id, { issue_id: id, sent_at: now });
    this.enqueue(id, code, 'open_issue', this.composeOpen(id, f, fp, labels));
    // A replay that arrived while the issue was being written (after the case was read, before the
    // issue was linked) still labels it
    const latest = this.help.store.getCaseByCode(code);
    if (latest) this.replayAttached(latest);
    logger.info('help: an issue will open', { code: 'HELP_ISSUE_QUEUED', caseCode: code, issueId: id, by });
    return { state: 'sent', issueId: id };
  }

  private composeOpen(issueId: string, f: CaseFile, fp: Fingerprint, labels: string[]): { title: string; body: string; labels: string[] } {
    const issue = this.getIssue(issueId)!;
    const c = composeIssue(f, {
      reporter: this.reporter(f),
      people: this.peopleOf(issue).length,
      times: issue.times,
      firstAt: issue.first_at,
      lastAt: issue.last_at,
      fingerprint: fp,
      labels,
      versions: this.versions(f),
      sameCauseTraces: 1,
      appUrl: this.ctx.config.publicUrl,
    });
    const scrub = this.scrubberFor(f);
    const title = scrub.text(c.title);
    this.updateIssue(issueId, { title });
    return { title, body: scrub.text(c.body), labels: c.labels };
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

  // ---------------------------------------------------------------------------------------------
  // The outbox: never lost
  // ---------------------------------------------------------------------------------------------

  private enqueue(issueId: string, caseCode: string | null, kind: OutboxRecord['kind'], payload: Record<string, unknown>): void {
    this.db
      .prepared('INSERT INTO help_outbox (id, issue_id, case_code, kind, payload_json, state, attempts, next_at, created_at) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)')
      .run(this.ctx.randomUUID(), issueId, caseCode, kind, JSON.stringify(payload), 'waiting', this.iso(), this.iso());
  }

  /** What has not reached GitHub yet, newest first. */
  unsent(limit = 50): OutboxRecord[] {
    return this.db.prepared("SELECT * FROM help_outbox WHERE state = 'waiting' ORDER BY created_at DESC LIMIT ?").all(limit) as unknown as OutboxRecord[];
  }

  outboxView(r: OutboxRecord): HelpOutboxItem {
    const reason =
      r.state === 'waiting' && r.attempts > 0
        ? `Waiting to reach ${this.help.developerName()} (tried ${r.attempts} ${r.attempts === 1 ? 'time' : 'times'}): ${r.last_error ?? 'no answer'}`
        : r.state === 'waiting'
          ? this.getIssue(r.issue_id)?.number === null
            ? 'Waiting for its issue to open on GitHub first'
            : `Waiting to go${this.getIssue(r.issue_id)?.number ? ` to #${this.getIssue(r.issue_id)!.number}` : ''} (not tried yet)`
          : null;
    return { id: r.id, kind: r.kind, caseCode: r.case_code ?? this.help.store.listCasesByIssue(r.issue_id)[0]?.code ?? null, state: r.state, attempts: r.attempts, reason, nextAt: r.state === 'waiting' ? r.next_at : null, createdAt: r.created_at };
  }

  /** Sends what is due, one pass at a time (a second caller waits for the pass under way). */
  drainOutbox(force = false): Promise<void> {
    const run = this.drainChain.then(() => this.drainPass(force, 0));
    this.drainChain = run.catch((err) => ignore(err, 'help: an outbox pass failed'));
    return run;
  }

  private drainChain: Promise<void> = Promise.resolve();

  private async drainPass(force: boolean, pass: number): Promise<void> {
    // Items queued while this pass ran go in a second pass, so nothing waits behind an issue that just opened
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
        this.db.prepared("UPDATE help_outbox SET state = 'sent', last_error = 'The issue is gone' WHERE id = ?").run(item.id);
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
      if (openedOne || behind.n > 0) await this.drainPass(force, pass + 1);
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

  /** The issue body's cause line, rebuilt with a surer cause. Only these lines change. */
  private withCause(body: string, cause: { text: string; confidence: HelpConfidence }): string {
    const words = HELP_CONFIDENCE_WORDS[cause.confidence];
    return body
      .replace(/^(\*\*Triage:\*\* Cause \()[^)]*(\): ).*?( · Evidence: )/m, (_m, a: string, b: string, c: string) => `${a}${words}${b}${cause.text}${c}`)
      .replace(/^### Cause \([^)]*\)\n.*?( · evidence: )/m, (_m, a: string) => `### Cause (${words})\n${cause.text}${a}`)
      .replace(/^(Case \S+ · fingerprint .*? · Cause \()[^)]*(\): ).*?( · Evidence: )/m, (_m, a: string, b: string, c: string) => `${a}${words}${b}${cause.text}${c}`)
      .replace(/("hypothesis":\{[^}]*?"confidence":")[a-z_]+"/, (_m, a: string) => `${a}${cause.confidence}"`);
  }

  /** A case's own evidence came in after its issue opened: when it makes the cause surer, the issue says so too. */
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
      if (waiting && waiting.attempts > 0) return `Waiting to reach ${developer}. Halley will keep trying; nothing is lost.`;
    }
    return `Sent to ${developer}.`;
  }

  /** The issue body a case would get now (scrubbed), before it is sent. */
  private draftBody(f: CaseFile): string {
    const fp = f.row.moment === 'idea' ? ideaFingerprint(f) : fingerprintOf(f);
    const c = composeIssue(f, {
      reporter: this.reporter(f),
      people: 1,
      times: 1,
      firstAt: f.row.created_at,
      lastAt: f.row.created_at,
      fingerprint: fp,
      labels: issueLabels(f, caseFlags(f)),
      versions: this.versions(f),
      sameCauseTraces: 1,
      appUrl: this.ctx.config.publicUrl,
    });
    return this.scrubberFor(f).text(c.body);
  }

  /** The developer's case page: the brief, the stitched trace, the unmasked trail, the issue, everything. */
  async developerCase(row: HelpCaseRecord): Promise<HelpDeveloperCase> {
    const f = await this.caseFile(row);
    const issue = this.getIssue(row.issue_id);
    const brief = buildBrief(f, { sameCauseTraces: issue ? this.help.store.listCasesByIssue(issue.id).filter((r) => !noDeviceOf(r)).length : 1 });
    // One cause everywhere: when the issue knows more, its cause text and
    // confidence replace the case's own, together, so "not enough evidence (near certain)" can't happen
    const issueCause = issue ? parseJson<{ text: string; confidence: HelpConfidence } | null>(issue.hypothesis_json, null) : null;
    if (issueCause && confidenceRank(issueCause.confidence) > confidenceRank(brief.likelyCause.confidence)) brief.likelyCause = { ...brief.likelyCause, text: issueCause.text, confidence: issueCause.confidence };
    brief.triage = `Cause (${HELP_CONFIDENCE_WORDS[brief.likelyCause.confidence]}): ${brief.likelyCause.text} · Evidence: ${brief.likelyCause.refs[0] ?? evidenceFallback(row)} · Reproduced: ${noCheckWords(f) ?? 'not attempted'}`;
    // The stitched trace: device requests on the server's clock (by their recorded offset), server lines
    // by time; the failing request marked (with a row saying when the server has no line for it), and
    // routine polling folded into count lines
    const failedId = failedRequestId(f);
    const raw: Array<HelpDeveloperCase['trace'][number] & { routine: boolean }> = [];
    // Help's own taps and calls fold into one "In Help" line, as in the issue and the step list
    const inHelp = { at: 0, n: 0 };
    const serverFlagged = new Set((f.server?.lines ?? []).filter((l) => l.requestId && (l.level === 'warn' || l.level === 'error')).map((l) => l.requestId!));
    for (const e of f.events) {
      if (e.kind !== 'request' && e.kind !== 'intent' && e.kind !== 'tap' && e.kind !== 'error' && e.kind !== 'screen') continue;
      const at = e.kind === 'request' && e.serverTime ? e.serverTime : e.t + ((e.kind === 'request' ? e.clockOffsetMs : undefined) ?? 0);
      // (a Help request that failed stays listed: it may be the evidence, as the agent's 529 is; so does
      // one the server logged a warning or error for, even when the device got an answer: the agent
      // answers the sheet with its plain form after a 529, so the phone sees 200)
      if (e.kind !== 'error' && isHelpOwnEvent(e) && !(e.kind === 'request' && (e.requestId === failedId || (e.outcome !== 'ok' && e.outcome !== 'aborted') || (e.requestId && serverFlagged.has(e.requestId))))) {
        if (inHelp.n === 0) inHelp.at = at;
        inHelp.n += 1;
        continue;
      }
      // The browser gave up, but the server finished it: say both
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
    const routineText = (n: number) =>
      n === 1 ? '… 1 routine request (status check or polling), answered' : `… ${n} routine requests (status checks and polling), all answered`;
    let run: { n: number; at: string } | null = null;
    for (const r of raw) {
      if (r.routine) {
        run = run ? { n: run.n + 1, at: run.at } : { n: 1, at: r.at };
        continue;
      }
      if (run) trace.push({ at: run.at, side: 'device', text: routineText(run.n), requestId: null });
      run = null;
      const { routine: _r, ...row } = r;
      trace.push(row);
    }
    if (run) trace.push({ at: run.at, side: 'device', text: routineText(run.n), requestId: null });
    const trail = [
      ...plainSteps(f, 30),
      ...f.answers.map((a) => `Answered "${a.typed ?? a.label}" on ${a.card}`),
      ...(row.words ? [`In their words: ${row.words}`] : []),
    ];
    const body = (issue && this.latestBody(issue.id)) ?? this.draftBody(f);
    return {
      brief,
      trace: trace.slice(-300),
      trail,
      noReplay: noCheckWords(f),
      forCodingAgent: [
        `Halley Help case ${row.code}${issue?.number ? ` (issue #${issue.number}${issue.url ? `, ${issue.url}` : ''})` : ''}.`,
        brief.triage,
        '',
        body,
      ].join('\n'),
    };
  }

  /** The Help board: every case, newest first, and what has not reached GitHub yet. */
  board(viewer: UserDto): HelpBoard {
    return { cases: this.help.listAll(viewer), outbox: this.unsent().map((r) => this.outboxView(r)), repo: this.gh.repo };
  }
}

/** An idea's fingerprint: its area. */
export function ideaFingerprint(f: CaseFile): Fingerprint {
  const area = areaOf(f);
  const key = `v${HELP_FINGERPRINT_VERSION}|idea|${area}`;
  return { v: HELP_FINGERPRINT_VERSION, key, hash: crypto.createHash('sha256').update(key).digest('hex').slice(0, 12), parts: { code: 'idea', frames: [], route: f.row.route ?? '', step: '' } };
}


