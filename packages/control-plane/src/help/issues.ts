/**
 * Halley Help and GitHub (concept §6, §8): issues opened automatically through the export gate,
 * folded by fingerprint (+1 comments with new evidence only, a counter in the title, grouped by root
 * cause), tracked both ways (a poll: Halley receives no GitHub webhooks), the ending message
 * the developer approves, and reopening when a fingerprint returns, and the outbox that never loses an intent.
 *
 * The tracker's stages and their triggers:
 * - **Understood**: the hypothesis is "likely" (or better), or the developer adds `help:triaged`;
 * - **Sent to the developer**: the issue is open on GitHub;
 * - **Being worked on**: a pull request links to the issue;
 * - **Changed** (waiting for the update, decision 92): the pull request merged;
 * - **Changed, try again** (decision 92): the running build (`HALLEY_BUILD_SHA`) contains the fix commit;
 * - **You've been told**: the developer approved the ending message and it went out (in Halley only;
 *   by email on the same thread for people whose case came by email).
 */
import crypto from 'node:crypto';
import {
  HELP_EVENT_SCHEMA_VERSION,
  HELP_FINGERPRINT_VERSION,
  HELP_GOALS,
  HELP_OUTCOME_LABELS,
  HELP_STAGES,
  HELP_PRACTICE_TOLD,
  HELP_REPAIR_LABELS,
  HELP_STAGE_LABELS,
  HELP_STAGE_LABELS_HELPER,
  HelpAttachmentSchema,
  capitalise,
  helpSituationTitle,
  helpEndingMessage,
  personStage,
  helpStageLine,
  isHelpGoalId,
  isHelpOwnEvent,
  isRoutineRequest,
  type HelpGoalId,
  HELP_ANSWERING_AGAIN_MESSAGE,
  HELP_CONFIDENCE_WORDS,
  replayCheckLine,
  repairFoundItWorking,
  noReplayLine,
  replayCheckProvesFix,
  HELP_SEND_ANYWAY_REASON,
  helpChangedLine,
  type FrozenCase,
  type HelpAnswer,
  type HelpBoard,
  type HelpClarify,
  type HelpConfidence,
  type HelpDeveloperCase,
  type HelpEvent,
  type HelpFixedMessage,
  type HelpGoal,
  type HelpHealthBoard,
  type HelpIssue,
  type HelpJoyCard,
  type HelpLights,
  type HelpOutboxItem,
  type HelpOutward,
  type HelpReceipt,
  type HelpReplayCheck,
  type HelpStage,
  type HelpTracker,
  type UserDto,
  HELP_WATCH_TRIED,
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
  composeFold,
  composeIssue,
  confidenceRank,
  deviceWords,
  exportTokensOf,
  fingerprintOf,
  hypothesis,
  insideTextsOf,
  lowerFirst,
  issueLabels,
  issueTitle,
  briefConfirmedWords,
  failedRequestId,
  readableMs,
  seenLine,
  personSentence,
  plainSteps,
  seenOf,
  type CaseFile,
  type OutageSection,
  type HeldField,
  type SeenEvidence,
  reproducedWords,
  noCheckWords,
  evidenceFallback,
  replayDraws,
  caseGoalState,
  caseGoalWords,
  noServerLineWhy,
  readableIso,
  serverErrorLines,
  triedFromAnswers,
  watchedResult,
} from './brief.js';
import { toExportableLogLine, type CollectedEvidence } from './evidence.js';
import type { Fingerprint } from './fingerprint.js';
import { ESTIMATED_SOURCES } from './outage.js';
import { practiceNow } from './practice.js';
import { exportableFrame, ExportGate, GateRefusal, buildNeedles } from './gate.js';
import { HelpGitHub, githubReason, type GhComment } from './github-help.js';
import { registerRepairHook } from './repairs.js';
import { helpRoleOf, practiceEnded, type HelpService } from './service.js';
import { parseJson, type HelpCaseRecord } from './store.js';
import { hasMediumReplay, replayKept } from './replay.js';

/** Two commit ids name the same commit (one may be short). */
const sameSha = (a: string, b: string): boolean => a.startsWith(b.slice(0, 7)) || b.startsWith(a.slice(0, 7));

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
  triaged: number;
  pr_number: number | null;
  pr_merged_at: string | null;
  fix_commit: string | null;
  fix_live_at: string | null;
  fixed_message_json: string | null;
  /** The reproduction rerun after the fix (migration 22). */
  replay_check_json?: string | null;
  /** Opened while the practice switch was on: a rehearsal, labelled help:practice. */
  practice?: number;
  /** Fields the export gate held back from the issue (names and reason classes only). */
  held_json?: string | null;
  /** The issue's title as it went to GitHub (Halley shows the same title). */
  title?: string | null;
  /** The build the issue opened on (migration 24): a pass on it proves no fix. */
  reported_build?: string | null;
  comment_cursor: string | null;
  seen_evidence_json: string;
  last_moved_at: string | null;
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
const MARK = '<!-- halley-help';

/** The stage an issue's cases are at, from what was observed (the tracker's triggers, in one place). */
export function stageFor(o: { likely: boolean; triaged: boolean; issueOpen: boolean; prLinked: boolean; prMerged: boolean; buildContainsFix: boolean; told: boolean }): HelpStage {
  if (o.told) return 'told';
  if (o.prMerged && o.buildContainsFix) return 'fixed_live';
  if (o.prMerged) return 'fixed';
  if (o.prLinked) return 'working';
  if (o.issueOpen) return 'sent';
  if (o.likely || o.triaged) return 'understood';
  return 'received';
}

const stageRank = (s: HelpStage) => HELP_STAGES.indexOf(s);

/**
 * `/fixed-message ok` (waits for the replay check) or `/fixed-message ok anyway` (decisions 12, 23).
 * One command (fix round 7: the `/message ok` alias was taught nowhere, so it went).
 */
export function parseFixedMessageOk(body: string): { anyway: boolean } | null {
  const m = /^\/fixed-message\s+(?:ok\b[^\S\n]*(anyway\b)?|(anyway)\b)/im.exec(body);
  if (!m) return null;
  return { anyway: Boolean(m[1] || m[2]) };
}

/** `/replay passes [commit]` / `/replay fails [commit]` (the reproduction rerun after a fix). */
export function parseReplayCheck(body: string): { state: 'passes' | 'fails'; commit: string | null; inFront: boolean } | null {
  return parseReplayChecks(body)[0] ?? null;
}

/** Every `/replay` line of one comment, in order (fix round 5: `--report` posts the pair as one comment). */
export function parseReplayChecks(body: string): Array<{ state: 'passes' | 'fails'; commit: string | null; inFront: boolean }> {
  // `recorded`: the reproduction replayed the recorded failure (no reported build to run against);
  // `in-front`: the failure came from in front of Halley, so a pass shows no code fix (fix round 3)
  return [...body.matchAll(/^\/replay\s+(passes|fails)\b(?:[^\S\n]+([0-9a-f]{7,40}|recorded)\b)?(?:[^\S\n]+(in-front)\b)?/gim)].map((m) => ({
    state: m[1] === 'passes' ? 'passes' : 'fails',
    commit: m[2] ?? null,
    inFront: m[3] === 'in-front',
  }));
}

/**
 * What happens when the export gate distrusts one field. Decision 26 (final): the issue opens without
 * it and says which field was held back and why. `wait_for_admin` stays only as the code path the
 * outbox's "Send without it" uses; it is not a setting.
 */
export const GATE_HELD_POLICY: 'open_without' | 'wait_for_admin' = 'open_without';

/** How someone reached the office (the office log's fixed choices), in the issue's words. */
const OFFICE_HOW_WORDS: Record<string, string> = { 'Phone call': 'they rang', 'Text message': 'they texted', Email: 'they emailed', 'In person': 'they came in' };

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

  /** Starts the background loop (outbox, tracking, auto-send, retention). */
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
        this.closeEndedRehearsals();
        // Outages that have settled: one message to everyone affected, drafted for Joy too
        this.help.outages.settle(opts.force);
        // What those queued (a rehearsal's close, an outage's) goes in the same pass (fix round 7: a
        // practice issue waited a whole tick, "not tried yet", to close)
        await this.drainOutbox(opts.force);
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
    const notes = this.help.store
      .listMessages(row.id)
      .filter((m) => m.author.startsWith('user:'))
      .map((m) => m.body);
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
      notes,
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
    for (const c of this.help.contacts()) people.push({ name: c.name, email: c.email });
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

  listIssues(): HelpIssueRecord[] {
    return this.db.prepared('SELECT * FROM help_issues ORDER BY COALESCE(last_at, created_at) DESC LIMIT 500').all() as unknown as HelpIssueRecord[];
  }

  private updateIssue(id: string, patch: Partial<HelpIssueRecord>): HelpIssueRecord {
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
    entries.push(['updated_at', this.iso()]);
    this.db.prepared(`UPDATE help_issues SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...entries.map(([, v]) => v as string | number | null), id);
    return this.getIssue(id)!;
  }

  /**
   * The issue a case folds into. Fix round 3: a real case never folds into a rehearsal's issue (which
   * closes itself), and a rehearsal's case never into a real issue or a closed rehearsal's issue.
   */
  private findIssueFor(fp: Fingerprint, practice = false): HelpIssueRecord | null {
    const kind = practice ? "AND COALESCE(practice, 0) = 1 AND state != 'closed'" : 'AND COALESCE(practice, 0) = 0';
    return (this.db.prepared(`SELECT * FROM help_issues WHERE fingerprint = ? AND fingerprint_v = ? ${kind} ORDER BY created_at DESC LIMIT 1`).get(fp.hash, fp.v) as HelpIssueRecord | undefined) ?? null;
  }

  private peopleOf(issue: HelpIssueRecord): string[] {
    return parseJson<string[]>(issue.people_json, []);
  }

  private stageOfIssue(issue: HelpIssueRecord, likely: boolean): HelpStage {
    return stageFor({
      likely,
      triaged: issue.triaged === 1,
      issueOpen: issue.state === 'open' || (issue.state === 'closed' && issue.number !== null),
      prLinked: issue.pr_number !== null,
      prMerged: issue.pr_merged_at !== null,
      buildContainsFix: issue.fix_live_at !== null,
      told: Boolean(parseJson<HelpFixedMessage | null>(issue.fixed_message_json, null)?.approvedAt),
    });
  }

  /** Moves every case of an issue forward to `stage` (never backwards, except a reopen). */
  private moveCases(issue: HelpIssueRecord, stage: HelpStage, opts: { allowBack?: boolean; note?: string } = {}): void {
    let moved = 0;
    for (const row of this.help.store.listCasesByIssue(issue.id)) {
      if (!opts.allowBack && stageRank(stage) <= stageRank(row.stage)) continue;
      if (row.stage === stage) continue;
      this.help.store.updateCase(row.id, { stage, news_at: this.iso() });
      if (opts.note) this.help.store.addMessage(row.id, 'system', opts.note);
      moved++;
    }
    if (moved > 0) this.updateIssue(issue.id, { last_moved_at: this.iso() });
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
  // Sending a case: open an issue or fold into one
  // ---------------------------------------------------------------------------------------------

  /**
   * Sends a case where it belongs: a stuck moment stays in Halley as a "hard to find" note
   * (decision 11); everything else opens an issue or folds into the one with its fingerprint.
   * `by`: who sent it (`person`, `auto` after a quiet spell, `contact` from the board).
   */
  async sendCase(code: string, by: 'person' | 'auto' | 'contact'): Promise<{ state: 'sent' | 'folded' | 'stuck_note' | 'held' | 'already'; issueId: string | null }> {
    const row = this.help.store.getCaseByCode(code);
    if (!row) return { state: 'already', issueId: null };
    if (row.issue_id) return { state: 'already', issueId: row.issue_id };
    if (row.outcome === 'stuck_note' && by !== 'contact') return { state: 'already', issueId: null };
    // Decision 48: a report that waited on the phone because Halley itself was failing always goes to the
    // developer, whatever chip the person picked (it is a broken case, never a quiet note)
    if (row.moment === 'stuck' && row.queued_json) {
      this.help.store.updateCase(row.id, { moment: 'broken' });
      return this.sendCase(code, by);
    }
    // A stuck moment stays a quiet note, unless an editor or admin sends it by hand (decision 32)
    if (row.moment === 'stuck' && by !== 'contact') {
      this.stuckNote(row);
      return { state: 'stuck_note', issueId: null };
    }
    if (!row.server_json) await this.help.collectServerEvidence(code).catch((err) => ignore(err, 'help: evidence before sending', { caseCode: code }));
    const fresh = this.help.store.getCaseByCode(code)!;
    const f = await this.caseFile(fresh);
    // Every case of one outage shares one fingerprint: the first opens the outage issue, the rest fold in
    const outage = f.row.outage_id ? this.help.outages.get(f.row.outage_id) : null;
    const fp = outage ? outageFingerprint(outage.id) : f.row.moment === 'idea' ? ideaFingerprint(f) : fingerprintOf(f);
    const found = this.findIssueFor(fp, Boolean(f.row.practice_json));
    const who = f.row.person_email ?? f.row.filed_by_email ?? f.row.on_behalf_of ?? f.row.code;
    const personHash = crypto.createHash('sha256').update(who.toLowerCase()).digest('hex').slice(0, 12);
    const now = this.iso();
    // "Seen" is when it happened: a report that waited on a phone arrives later (fix round 8)
    const seenAt = parseJson<{ happenedAt?: string } | null>(fresh.queued_json, null)?.happenedAt ?? now;
    // An office-log or email time is an estimate (fix round 9): it never moves a "Seen" the phones set,
    // as it never moves an outage's window; and a last is never earlier than the first
    const estimated = ESTIMATED_SOURCES.has(fresh.source);
    const h = hypothesis(f);
    if (found) {
      const issue = found;
      const people = new Set(this.peopleOf(issue));
      people.add(personHash);
      const times = issue.times + 1;
      // A fingerprint that comes back after its fix reached Halley reopens the issue
      const returned = issue.fix_live_at !== null && issue.fingerprint_v === fp.v && issue.fingerprint === fp.hash;
      const cases = [...this.help.store.listCasesByIssue(issue.id), fresh];
      const lastAt = estimated ? (issue.last_at ?? issue.first_at) : [issue.first_at, issue.last_at, seenAt].filter((x): x is string => Boolean(x)).sort().at(-1)!;
      let fold: ReturnType<typeof composeFold>;
      const gate = this.gateFor(f);
      try {
        fold = composeFold(f, gate, {
          reporter: this.reporter(f),
          people: people.size,
          times,
          firstAt: issue.first_at,
          lastAt,
          seen: { requestIds: [], codes: [], devices: [], crashes: 0, ...parseJson<Partial<SeenEvidence>>(issue.seen_evidence_json, {}) },
          previous: parseJson<{ text: string; confidence: HelpConfidence } | null>(issue.hypothesis_json, null),
          // Only cases with a device's or the server's trace share a cause (fix round 9: not an office call)
          sameCauseTraces: cases.filter((r) => !noDeviceOf(r)).length,
          quiet: f.repairs.some((r) => r.outcome === 'fixed'),
        });
      } catch (err) {
        if (!(err instanceof GateRefusal)) throw err;
        this.held(issue.id, code, 'comment', err);
        this.help.store.updateCase(fresh.id, { issue_id: issue.id, sent_at: now });
        return { state: 'held', issueId: issue.id };
      }
      const prev = parseJson<{ text: string; confidence: HelpConfidence } | null>(issue.hypothesis_json, null);
      // Fix round 4: the body keeps the first case's facts; a +1 may only raise the confidence (its own
      // evidence is in its +1 comment)
      const next = !prev ? fold.hypothesis : confidenceRank(fold.hypothesis.confidence) > confidenceRank(prev.confidence) ? { text: prev.text, confidence: fold.hypothesis.confidence } : prev;
      const firstCode = this.help.store.listCasesByIssue(issue.id)[0]?.code ?? code;
      const updated = this.updateIssue(issue.id, {
        times,
        people_json: JSON.stringify([...people]),
        last_at: lastAt,
        seen_evidence_json: JSON.stringify(fold.seen),
        hypothesis_json: JSON.stringify(next),
        ...(returned ? { fix_live_at: null, pr_merged_at: null, pr_number: null, fix_commit: null, fixed_message_json: null, state: issue.state === 'closed' ? 'open' : issue.state } : {}),
      });
      this.help.store.updateCase(fresh.id, { issue_id: issue.id, sent_at: now, outcome: null });
      if (outage) this.help.outages.setIssue(outage.id, issue.id);
      this.enqueue(issue.id, code, 'comment', { body: fold.body });
      // The counter in the title, and the labels as they are now
      try {
        const title = gate.seal({ title: issueTitle(f, gate, times) }).title!;
        // "Seen: N people, M times" in the body moves with every +1 (fix round 1)
        const body = this.latestBody(issue.id);
        const seen = `**Seen:** ${seenLine(people.size, times, issue.first_at, lastAt)}`;
        const nextBody = body ? this.withTriage(body.replace(/^\*\*Seen:\*\* .*$/m, seen), next, parseJson<HelpReplayCheck | null>(updated.replay_check_json ?? null, null), firstCode) : null;
        this.enqueue(issue.id, null, 'update_issue', { title, ...(nextBody && nextBody !== body ? { body: nextBody } : {}) });
        this.updateIssue(issue.id, { title });
      } catch (err) {
        if (!(err instanceof GateRefusal)) throw err;
      }
      if (returned) {
        this.enqueue(issue.id, code, 'reopen', { body: `${MARK} return -->\nThis fingerprint (\`${fp.hash}\`, v${fp.v}) came back after the fix reached Halley. Reopening.` });
        this.moveCases(updated, 'sent', { allowBack: true });
      }
      const stage = this.stageOfIssue(updated, confidenceRank(next.confidence) >= confidenceRank('likely'));
      this.help.store.updateCase(fresh.id, { stage: stageRank(stage) > stageRank(fresh.stage) ? stage : fresh.stage });
      logger.info('help: a case folded into an issue', { code: 'HELP_CASE_FOLDED', caseCode: code, issueId: issue.id, returned });
      return { state: 'folded', issueId: issue.id };
    }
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
    if (f.row.practice_json) this.updateIssue(id, { practice: 1 });
    if (f.buildSha) this.updateIssue(id, { reported_build: f.buildSha });
    this.help.store.updateCase(fresh.id, { issue_id: id, sent_at: now, outcome: null, stage: confidenceRank(h.confidence) >= confidenceRank('likely') ? 'understood' : fresh.stage });
    if (outage) this.help.outages.setIssue(outage.id, id);
    const payload = await this.composeOpen(id, f, fp, labels, outage ? await this.outageSection(outage.id) : null);
    if (!payload) return { state: 'held', issueId: id };
    this.enqueue(id, code, 'open_issue', payload);
    // A replay that arrived while the issue was being written (after the case was read, before the
    // issue was linked) still labels it (found in fix round 3: a race the faster broken path exposed)
    const latest = this.help.store.getCaseByCode(code);
    if (latest) this.replayAttached(latest);
    logger.info('help: an issue will open', { code: 'HELP_ISSUE_QUEUED', caseCode: code, issueId: id, by });
    return { state: 'sent', issueId: id };
  }

  /** The outage issue's section: the server snapshot taken after recovery, restarts and the outbox's history. */
  private async outageSection(outageId: string): Promise<OutageSection | null> {
    const o = this.help.outages.get(outageId);
    if (!o) return null;
    const snap = await this.help.outages.snapshot(o).catch((err) => {
      ignore(err, 'help: the outage snapshot was not taken', { outageId });
      return null;
    });
    if (!snap) return null;
    const view = this.help.outages.view(o);
    return { ...snap, cases: view.cases, people: view.people };
  }

  /**
   * When the export gate distrusts one field of a case: `open_without` (decision 26, final) opens the
   * issue without that field and says so on the issue and in Halley; `wait_for_admin` (tests only)
   * holds the issue until an admin presses "Send without it" in the outbox.
   */
  gateHeldPolicy: 'open_without' | 'wait_for_admin' = GATE_HELD_POLICY;

  private async composeOpen(issueId: string, f: CaseFile, fp: Fingerprint, labels: string[], outage: OutageSection | null = null, policy = this.gateHeldPolicy): Promise<{ title: string; body: string; labels: string[] } | null> {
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
        outage,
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

  private stillHappeningOf(i: HelpIssueRecord): boolean {
    const outage = this.db.prepared('SELECT to_at FROM help_outages WHERE issue_id = ? LIMIT 1').get(i.id) as { to_at: string | null } | undefined;
    if (outage) return outage.to_at === null;
    // Fix round 3: "still happening" means seen in the last hour, not any time today
    return Boolean(i.last_at && this.now() - Date.parse(i.last_at) < 60 * 60_000);
  }

  /** "a volunteer on an iPad": who reported it, with no name and no number (decision 59). */
  reporter(f: CaseFile): string {
    // The office logged it on its own computer: say so, not the office's role and computer (fix round 9)
    if (f.row.source === 'office_log') {
      const how = OFFICE_HOW_WORDS[/^How they reached the office: (.+)$/m.exec(f.row.words ?? '')?.[1]?.trim() ?? ''];
      return `the office log${how ? ` (${how})` : ''}`;
    }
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
      const fp = f.row.outage_id ? outageFingerprint(f.row.outage_id) : f.row.moment === 'idea' ? ideaFingerprint(f) : fingerprintOf(f);
      const payload = await this.composeOpen(issue.id, f, fp, parseJson<string[]>(issue.labels_json, []), f.row.outage_id ? await this.outageSection(f.row.outage_id) : null, 'open_without');
      // Nothing was queued (fix round 5): never marked sent; the gate's fresh held row replaces this one
      if (!payload) {
        this.db.prepared('DELETE FROM help_outbox WHERE id = ?').run(item.id);
        return;
      }
      this.enqueue(issue.id, row.code, 'open_issue', payload);
    } else if (item.kind === 'comment' && issue && row) {
      this.enqueue(issue.id, row.code, 'comment', { body: `${MARK} case=${row.code} fold -->\n**+1** · case \`${row.code}\` (its details were held back by the export gate; they stay in Halley)` });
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

  /** Similar past issues: ones in the same area (a real issue never lists a rehearsal's, fix round 7). */
  private similar(issue: HelpIssueRecord): Array<{ number: number; state: string; fixCommit: string | null }> {
    const rows = this.db
      .prepared(`SELECT * FROM help_issues WHERE id != ? AND number IS NOT NULL AND area = ? ${issue.practice ? '' : 'AND COALESCE(practice, 0) = 0'} ORDER BY updated_at DESC LIMIT 5`)
      .all(issue.id, issue.area) as unknown as HelpIssueRecord[];
    return rows.map((r) => ({ number: r.number!, state: r.state, fixCommit: r.fix_commit }));
  }

  /** A stuck moment: an in-Halley "hard to find" note and a gap note against its help document. */
  private stuckNote(row: HelpCaseRecord): void {
    const goal = this.help.goalState(row);
    this.help.store.addStuckNote('hard_to_find', row.route, goal ? `goal.${goal.goalId}` : null, row.person_email);
    if (goal && isHelpGoalId(goal.goalId)) this.help.store.addStuckNote('hard_to_find', null, `doc.${HELP_GOALS[goal.goalId].topic}`, row.person_email);
    this.help.store.updateCase(row.id, { outcome: 'stuck_note' });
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

  outbox(limit = 100): OutboxRecord[] {
    return this.db.prepared("SELECT * FROM help_outbox ORDER BY CASE state WHEN 'sent' THEN 1 ELSE 0 END, created_at DESC LIMIT ?").all(limit) as unknown as OutboxRecord[];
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
    if (!row.issue_id) {
      const r = await this.sendCase(code, 'person');
      if (r.state === 'stuck_note') return { ok: false, note: 'stays_in_halley' };
    }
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
          const opened = this.updateIssue(issue.id, { number: created.number, url: created.html_url, state: 'open', last_moved_at: this.iso() });
          this.moveCases(opened, 'sent');
          logger.info('help: an issue opened', { code: 'HELP_ISSUE_OPENED', issueId: issue.id, number: created.number });
          openedOne = true;
        } else if (item.kind === 'comment') {
          await this.gh.addComment(issue.number!, payload.body!);
        } else if (item.kind === 'update_issue') {
          const { state: st, reason } = payload as { state?: 'open' | 'closed'; reason?: 'completed' | 'not_planned' };
          await this.gh.updateIssue(issue.number!, { ...(payload.title ? { title: payload.title } : {}), ...(payload.body ? { body: payload.body } : {}), ...(payload.labels ? { labels: payload.labels } : {}), ...(st ? { state: st } : {}), ...(st === 'closed' && reason ? { state_reason: reason } : {}) });
          if (st === 'closed') this.updateIssue(issue.id, { state: 'closed', closed_reason: reason ?? 'completed' });
        } else if (item.kind === 'reopen') {
          await this.gh.updateIssue(issue.number!, { state: 'open' });
          if (payload.body) await this.gh.addComment(issue.number!, payload.body);
          this.updateIssue(issue.id, { state: 'open', closed_reason: null });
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
  // Tracking both ways
  // ---------------------------------------------------------------------------------------------

  async syncAll(force = false): Promise<void> {
    // Read back until the ending message is approved: a closed issue can still carry `/fixed-message ok`
    const pollMs = Number(process.env.HALLEY_HELP_POLL_MS) || 5 * 60_000;
    const due = (this.db.prepared("SELECT * FROM help_issues WHERE number IS NOT NULL AND (state = 'open' OR fix_live_at IS NULL OR json_extract(fixed_message_json, '$.approvedAt') IS NULL) ORDER BY COALESCE(last_polled_at, '') ASC LIMIT 30").all() as unknown as HelpIssueRecord[]).filter(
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

  /** Reads one issue back: labels, state, linked pull requests, the fix reaching Halley, comments. */
  async syncIssue(issue0: HelpIssueRecord): Promise<HelpIssueRecord> {
    let issue = this.updateIssue(issue0.id, { last_polled_at: this.iso() });
    const n = issue.number!;
    const gi = await this.gh.getIssue(n);
    const labels = gi.labels.map((l) => (typeof l === 'string' ? l : l.name));
    const triaged = labels.includes('help:triaged') ? 1 : 0;
    issue = this.updateIssue(issue.id, { triaged, state: gi.state, closed_reason: gi.state === 'closed' ? (gi.state_reason ?? 'completed') : null });
    // Linked pull requests: being worked on; merged: fixed (waiting for the update)
    if (!issue.pr_merged_at) {
      const prs = await this.gh.linkedPulls(n);
      for (const p of prs) {
        const pr = await this.gh.getPull(p);
        if (pr.merged && pr.merge_commit_sha) {
          issue = this.updateIssue(issue.id, { pr_number: p, pr_merged_at: pr.merged_at ?? this.iso(), fix_commit: pr.merge_commit_sha });
          break;
        }
        if (pr.state === 'open' && !issue.pr_number) issue = this.updateIssue(issue.id, { pr_number: p });
      }
    }
    // Changed, try again: only once the running build contains the fix commit
    const running = (process.env.HALLEY_BUILD_SHA || '').trim();
    if (issue.fix_commit && !issue.fix_live_at && running) {
      const live = running === issue.fix_commit || (await this.gh.contains(running, issue.fix_commit));
      if (live) issue = this.updateIssue(issue.id, { fix_live_at: this.iso() });
    }
    // Comments: /fixed-message ok (the cursor is "<last id>|<its time>")
    const [lastIdRaw, lastTs] = (issue.comment_cursor ?? '').split('|');
    const lastId = Number(lastIdRaw) || 0;
    const comments = await this.gh.listComments(n, lastTs || null);
    let maxId = lastId;
    let maxTs = lastTs || '';
    for (const c of [...comments].sort((a, b) => a.id - b.id)) {
      if (c.id <= lastId) continue;
      maxId = Math.max(maxId, c.id);
      if (c.created_at > maxTs) maxTs = c.created_at;
      if (c.body.includes(MARK)) continue;
      await this.onComment(issue, c);
      issue = this.getIssue(issue.id)!;
    }
    if (maxId !== lastId) issue = this.updateIssue(issue.id, { comment_cursor: `${maxId}|${maxTs}` });
    // Won't fix: the person is told plainly (decision 57: no workaround or "easier way" is attached)
    if (gi.state === 'closed' && gi.state_reason === 'not_planned') {
      for (const row of this.help.store.listCasesByIssue(issue.id)) {
        // Decision 43: an issue closed after "answering again" is not planned on GitHub, never "won't change"
        // (decision 88: nor after a real outage's own message)
        if (row.outcome === 'wont_fix' || row.outcome === 'answering_again' || this.help.outages.endingOf(row)) continue;
        this.help.store.updateCase(row.id, { outcome: 'wont_fix', news_at: this.iso() });
        this.help.store.addMessage(row.id, 'system', "This won't change soon. Thank you for telling us.");
      }
      return issue;
    }
    // The tracker for every case of the issue
    const h = parseJson<{ confidence: HelpConfidence } | null>(issue.hypothesis_json, null);
    const stage = this.stageOfIssue(issue, Boolean(h && confidenceRank(h.confidence) >= confidenceRank('likely')));
    this.moveCases(issue, stage);
    if (stage === 'fixed_live' && !issue.fixed_message_json) await this.draftFixedMessage(issue);
    return this.getIssue(issue.id)!;
  }

  private async onComment(issue: HelpIssueRecord, c: GhComment): Promise<void> {
    const body = c.body.trim();
    const fixedOk = parseFixedMessageOk(body);
    if (fixedOk) {
      // Decision 23: the same rule as in Halley. Without "failed before ✓ · passes after ✓" it waits,
      // unless the comment says "anyway" (the one-tap "Can't be replayed, send anyway")
      const by = `GitHub (${c.user?.login ?? 'the developer'})`;
      const result = await this.approveFixedMessage(issue.id, by, { anyway: fixedOk.anyway, onIssueAs: `@${c.user?.login ?? 'the developer'}`.replace(/^@the developer$/, 'the developer') });
      if (result === 'waits') {
        const first = this.help.store.listCasesByIssue(issue.id)[0];
        // Decision 96: a case where nothing failed has no replay to run; its reason instead
        const noReplay = first ? noReplayLine(noCheckWords(await this.caseFile(first))) : null;
        this.enqueue(issue.id, null, 'comment', {
          // Fix round 11: never "waits for the replay check" where there is nothing to replay
          body: noReplay
            ? `${MARK} fixed-waits -->\nNot sent yet. ${noReplay} Reply \`/fixed-message ok anyway\` to send it.`
            : `${MARK} fixed-waits -->\nNot sent yet: the message to the people waits for the replay check to read "failed before ✓ · passes after ✓". Run \`pnpm repro --case ${first?.code ?? '<code>'} --report\` on the reported build, then on the fix. If it can't be replayed, reply \`/fixed-message ok anyway\`.`,
        });
      }
      return;
    }
    // One `--report` comment carries the pair: Halley answers it once, with the verdict (fix round 7)
    const checks = parseReplayChecks(body);
    for (const [i, replay] of checks.entries()) await this.recordReplayCheck(issue, replay, `GitHub (${c.user?.login ?? 'the developer'})`, { comment: i === checks.length - 1 });
  }

  /**
   * The reproduction was rerun (`/replay passes <commit>` or `/replay fails`, written by
   * `pnpm repro --case <code> --report`): "Replay now passes ✓" shows on the developer's case page
   * before the ending message is approved, and is said on the issue.
   */
  async recordReplayCheck(given: HelpIssueRecord, check: { state: 'passes' | 'fails'; commit: string | null; inFront?: boolean }, by: string, opts: { comment?: boolean } = {}): Promise<HelpReplayCheck> {
    // The issue as it is now (several comments can arrive in one sync; the fix may have just merged)
    const issue = this.getIssue(given.id) ?? given;
    // A pass proves the fix only after a failure on another build: keep the failure it follows
    const prev = parseJson<HelpReplayCheck | null>(issue.replay_check_json ?? null, null);
    const reported = issue.reported_build ?? null;
    // Fix round 4: a pass on the reported build shows the replay doesn't catch the failure: it clears
    // any earlier "failed before", and a simulated one never counts again until a real build fails
    const onReported = check.state === 'passes' && Boolean(reported && check.commit && check.commit !== 'recorded' && sameSha(check.commit, reported));
    const realFail = check.state === 'fails' && Boolean(check.commit && check.commit !== 'recorded');
    // Decision 86: the reported build both failed and passed (flaky, in either order): no "failed before" from it
    const isReported = (c: string | null | undefined) => Boolean(reported && c && c !== 'recorded' && sameSha(c, reported));
    const failOnReported = realFail && isReported(check.commit);
    const prevFailOnReported = (prev?.state === 'fails' && isReported(prev.commit)) || isReported(prev?.failedBefore?.commit);
    const flaky = Boolean(prev?.flaky) || (onReported && prevFailOnReported) || (failOnReported && Boolean(prev?.passedOnReported));
    const passedOnReported = onReported || (Boolean(prev?.passedOnReported) && !realFail);
    let failedBefore = check.state === 'fails' || onReported ? null : prev?.state === 'fails' ? { commit: prev.commit, at: prev.at } : (prev?.failedBefore ?? null);
    if (flaky && failedBefore && (failedBefore.commit === 'recorded' || isReported(failedBefore.commit))) failedBefore = null;
    const rec: HelpReplayCheck = {
      state: check.state,
      at: this.iso(),
      commit: check.commit,
      by,
      failedBefore: failedBefore && failedBefore.commit && check.commit && failedBefore.commit === check.commit ? null : failedBefore,
      inFront: Boolean(check.inFront || prev?.inFront),
      onFix: check.state === 'passes' ? await this.ranOnFix(issue, check.commit) : null,
      reported,
      ownCode: await this.failedInOwnCode(issue),
      passedOnReported,
      flaky,
    };
    this.updateIssue(issue.id, { replay_check_json: JSON.stringify(rec) });
    const code = this.help.store.listCasesByIssue(issue.id)[0]?.code ?? '';
    if (opts.comment !== false) {
      try {
        // Fix round 3: say exactly where each half ran, never more
        const before = rec.failedBefore ? (rec.failedBefore.commit === 'recorded' ? 'Before: the recorded failure was replayed (simulated; the reported build was not run).' : `Before: failed on \`${(rec.failedBefore.commit ?? 'a build that did not say').slice(0, 12)}\`${rec.failedBefore.commit && reported && rec.failedBefore.commit.startsWith(reported.slice(0, 7)) ? ' (the reported build)' : ''}.`) : null;
        const after = check.state === 'passes' ? `After: passed on \`${(check.commit ?? 'a build that did not say').slice(0, 12)}\`${rec.onFix === true ? ' (contains the fix)' : rec.onFix === false ? ' (not the fix)' : " (Halley couldn't tell whether it contains the fix)"}.` : null;
        const ran = [before, after].filter(Boolean).join(' ');
        const body = this.fixedGate().seal({ body: `${MARK} replay-check -->\n**${replayCheckLine(rec, code)}**${ran ? `\n\n${ran}` : ''}` }).body;
        this.enqueue(issue.id, null, 'comment', { body });
      } catch (err) {
        if (!(err instanceof GateRefusal)) throw err;
        this.held(issue.id, null, 'comment', err);
      }
    }
    this.refreshTriage(issue.id, code);
    const proved = replayCheckProvesFix(rec);
    // Fix round 4: "failed before the fix" only when the reported build really ran; a simulated before says less.
    // Fix round 5: a fail is "still fails" for the person only on a build with the fix; the "before" half
    // of a proving run tells them nothing (they hear only the verdict)
    const failedOnFix = realFail && (await this.ranOnFix(issue, check.commit)) === true;
    // Decision 1: the developer as the admin named them (fix round 7: "The developer" between two "Sam"s)
    const dev = capitalise(this.help.developerName());
    const said =
      failedOnFix
        ? `${dev} replayed your steps: they still fail, so the fix goes on.`
        : proved
          ? rec.failedBefore?.commit === 'recorded'
            ? `${dev} replayed your steps: they work now.`
            : `${dev} replayed your steps: they didn't work before the change and work now.`
          : null;
    if (said) for (const row of this.help.store.listCasesByIssue(issue.id)) this.help.store.addMessage(row.id, 'system', said);
    logger.info('help: a replay was rerun', { code: 'HELP_REPLAY_CHECK', issueId: issue.id, state: check.state, proved });
    return rec;
  }

  /**
   * Decision 43: a failure in front of Halley (a proxy, a server that was down) has no code fix to
   * replay: the people are told "Halley is answering again. Please try once more", the issue says so,
   * and it closes. Never the ending message, and no replay check.
   */
  async answeringAgain(issueId: string, by: string): Promise<boolean> {
    const issue = this.getIssue(issueId);
    if (!issue) return false;
    // One ending (fix round 8): an issue already closed, or an outage's (it ends by itself, decision 88), gets nothing more
    if (issue.state === 'closed' || this.help.store.listCasesByIssue(issue.id).some((r) => r.outage_id)) return true;
    const now = this.iso();
    for (const row of this.help.store.listCasesByIssue(issue.id)) {
      // The tracker ends on the message that was sent (outcome `answering_again`), never "It's fixed"
      this.help.store.updateCase(row.id, { outcome: 'answering_again', told_at: now, news_at: now });
      this.help.store.addMessage(row.id, 'system', HELP_ANSWERING_AGAIN_MESSAGE);
    }
    this.toldAndClosed(issue, `The failure was in front of Halley (no code fix to replay), so the people were told "${HELP_ANSWERING_AGAIN_MESSAGE}" by an admin in Halley.`);
    logger.info('help: people told Halley answers again', { code: 'HELP_ANSWERING_AGAIN', issueId: issue.id, by: by ? 'admin' : 'unknown' });
    return true;
  }

  /**
   * Decision 88: a real outage that ended told its people by itself (the outage's own message), so its
   * issue says so and closes, the same comment-and-close as "answering again". Rehearsals close as
   * completed instead (decision 82).
   */
  outageOver(issueId: string, message: string): void {
    const issue = this.getIssue(issueId);
    // One ending: an issue already closed (by an admin's "answering again") gets no second comment
    if (!issue || issue.practice || issue.state === 'closed') return;
    this.toldAndClosed(issue, `The outage is over (no code fix to replay), so the people were told "${message}" by Halley itself.`);
  }

  /** The comment that the people were told, and the close as not planned: nothing was fixed in Halley's code. */
  private toldAndClosed(issue: HelpIssueRecord, said: string): void {
    this.enqueue(issue.id, null, 'comment', { body: `${MARK} answering-again -->\nHalley answers again. ${said} Closing.` });
    if (issue.state !== 'closed') {
      this.enqueue(issue.id, null, 'update_issue', { state: 'closed', reason: 'not_planned' });
      this.updateIssue(issue.id, { state: 'closed', closed_reason: 'not_planned' });
    }
  }

  /**
   * The issue body's triage, rebuilt from what the issue knows now (fix round 3): the cause and its
   * confidence (raised by a +1), and "Reproduced" from the replay check. Only these lines change.
   */
  private withTriage(body: string, cause: { text: string; confidence: HelpConfidence } | null, check: HelpReplayCheck | null, code: string): string {
    let out = body;
    if (cause) {
      const words = HELP_CONFIDENCE_WORDS[cause.confidence];
      out = out.replace(/^(\*\*Triage:\*\* Cause \()[^)]*(\): ).*?( · Evidence: )/m, (_m, a: string, b: string, c: string) => `${a}${words}${b}${cause.text}${c}`);
      out = out.replace(/^### Cause \([^)]*\)\n.*?( · evidence: )/m, (_m, a: string) => `### Cause (${words})\n${cause.text}${a}`);
      // Every place the issue gives the confidence changes together (fix round 9): the paste block and the bundle
      out = out.replace(/^(Case \S+ · fingerprint .*? · Cause \()[^)]*(\): ).*?( · Evidence: )/m, (_m, a: string, b: string, c: string) => `${a}${words}${b}${cause.text}${c}`);
      out = out.replace(/("hypothesis":\{[^}]*?"confidence":")[a-z_]+"/, (_m, a: string) => `${a}${cause.confidence}"`);
    }
    // Only a real check changes "Reproduced" (fix round 5: a rehearsal's or a stuck issue's own words stay)
    // (and never on an issue with nothing to replay: a rehearsal, in front of Halley, stuck)
    if (!check || /· Reproduced: (none \(|no replay check \()/.test(out)) return out;
    // The paste block's triage line follows too (fix round 5: it kept "Reproduced: not attempted")
    return out
      .replace(/^(\*\*Triage:\*\* .*? · Reproduced: ).*$/m, (_m, a: string) => `${a}${reproducedWords(check, code)}`)
      .replace(/^(Case \S+ · fingerprint .*? · Reproduced: ).*$/m, (_m, a: string) => `${a}${reproducedWords(check, code).replace(/`/g, '')}`);
  }

  /**
   * A case's own evidence came in after its issue opened (fix round 4): when it makes the cause surer,
   * the issue's stored cause and its body say so too, so the case page, the board and the issue agree.
   * Only the first case's cause text is kept in the body; a later case only raises the confidence.
   */
  async raiseCause(issueId: string, code: string): Promise<void> {
    const issue = this.getIssue(issueId);
    const row = this.help.store.getCaseByCode(code);
    if (!issue || !row) return;
    const h = hypothesis(await this.caseFile(row));
    const prev = parseJson<{ text: string; confidence: HelpConfidence } | null>(issue.hypothesis_json, null);
    if (prev && confidenceRank(h.confidence) <= confidenceRank(prev.confidence)) return;
    const first = this.help.store.listCasesByIssue(issueId)[0]?.code ?? code;
    const next = { text: first === code || !prev ? h.text : prev.text, confidence: h.confidence };
    this.updateIssue(issueId, { hypothesis_json: JSON.stringify(next) });
    const body = this.latestBody(issueId);
    if (!body) return;
    const nextBody = this.withTriage(body, next, parseJson<HelpReplayCheck | null>(issue.replay_check_json ?? null, null), first);
    if (nextBody !== body) this.enqueue(issueId, null, 'update_issue', { body: nextBody });
  }

  /** After a replay check: the triage line on the issue says what was reproduced (fix round 3). */
  private refreshTriage(issueId: string, code: string): void {
    const issue = this.getIssue(issueId);
    const body = issue ? this.latestBody(issueId) : null;
    if (!issue || !body) return;
    const next = this.withTriage(body, parseJson<{ text: string; confidence: HelpConfidence } | null>(issue.hypothesis_json, null), parseJson<HelpReplayCheck | null>(issue.replay_check_json ?? null, null), code);
    if (next !== body) this.enqueue(issueId, null, 'update_issue', { body: next });
  }

  /**
   * Decision 42: the failure the replay checks was in Halley's own code (fix round 4: decided from that
   * failure, not from anything else on the case or the issue). The replay (the first case's bundle)
   * checks its failing request: own code when Halley's server logged an error for that very request.
   * With no failing request, it is the error the case froze on: own code when it has a stack frame.
   */
  private async failedInOwnCode(issue: HelpIssueRecord): Promise<boolean | null> {
    const row = this.help.store.listCasesByIssue(issue.id)[0];
    if (!row) return null;
    try {
      const f = await this.caseFile(row);
      const failing = failedRequestId(f);
      if (failing) return serverErrorLines(f).some((l) => l.requestId === failing && l.code && !/^PRACTICE_/.test(l.code));
      return f.events.some((e) => e.kind === 'error' && e.source !== 'caught' && e.frames.some((fr) => exportableFrame(fr) !== null));
    } catch (err) {
      ignore(err, 'help: the case file could not be read for the replay check', { issueId: issue.id });
      return null;
    }
  }

  /**
   * Whether a pass ran on a build with the fix (fix round 3): not the reported build, and the fix's
   * commit or a later one (GitHub's compare). Null when Halley can't tell.
   */
  private async ranOnFix(issue: HelpIssueRecord, commit: string | null): Promise<boolean | null> {
    if (!commit || commit === 'recorded') return null;
    const same = (a: string, b: string) => a.startsWith(b.slice(0, 7)) || b.startsWith(a.slice(0, 7));
    const reported = issue.reported_build ?? null;
    if (reported && same(commit, reported)) return false;
    if (!issue.fix_commit) return reported ? null : null;
    if (same(commit, issue.fix_commit)) return true;
    try {
      return await this.gh.contains(commit, issue.fix_commit);
    } catch (err) {
      ignore(err, 'help: GitHub could not say whether the replayed build contains the fix', { issueId: issue.id });
      return null;
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Closing the loop: the ending message
  // ---------------------------------------------------------------------------------------------

  private async draftFixedMessage(issue: HelpIssueRecord): Promise<void> {
    const cases = this.help.store.listCasesByIssue(issue.id);
    const first = cases[0];
    if (!first) return;
    const people = new Set(cases.map((r) => r.person_email ?? r.on_behalf_of ?? r.code)).size;
    // A rehearsal is never "fixed": nothing was really down (fix round 1)
    // Decision 72: one neutral ending for every case (a stuck case never "broke"); never "fixed"
    const stuck = issue.moment === 'stuck';
    const text = issue.practice ? `${HELP_PRACTICE_TOLD} Thank you, your report reached ${this.help.developerName()}.` : helpEndingMessage(this.help.developerName());
    // Try again points at the step that failed: the goal Help pinned, or the one the failure was in (fix round 1)
    const goal = this.help.goalState(first) ?? goalForSituation(first.situation ?? '');
    const msg: HelpFixedMessage = {
      text,
      // Decision 85: the reporter counts too ("Your report helped 1 person." when it was only them)
      thanks: `Your report helped ${people} ${people === 1 ? 'person' : 'people'}.`,
      draftedBy: 'template',
      draftedAt: this.iso(),
      approvedAt: null,
      approvedBy: null,
      // Decision 72: a stuck case has no failed step to try again
      tryAgain: stuck ? null : { sessionId: first.session_id, route: first.route, goalId: goal?.goalId ?? null, step: goal?.step ?? null },
      sentAnyway: null,
      changed: null,
    };
    this.updateIssue(issue.id, { fixed_message_json: JSON.stringify(msg) });
    const f = await this.caseFile(first);
    const gate = this.gateFor(f);
    let shown: string;
    try {
      shown = gate.summary(text.replace(/[“”]/g, ''), 'ending message');
    } catch (err) {
      if (!(err instanceof GateRefusal)) throw err;
      shown = '(the draft stays in Halley)';
    }
    try {
      const check = parseJson<HelpReplayCheck | null>(this.getIssue(issue.id)?.replay_check_json ?? null, null);
      // Decision 96: nothing failed on the device, so there is no replay to ask for; the reason instead
      const noReplay = check ? null : noReplayLine(noCheckWords(f));
      const body = gate.seal({ body: `${MARK} fixed-message -->\nThe change is in the running build. Halley drafted the message to send to ${people} ${people === 1 ? 'person' : 'people'}:\n\n> ${shown}\n\n${stuck ? 'A stuck case: nothing broke, so there is no replay check (decision 71). Approve it in Halley, or reply `/fixed-message ok`.' : noReplay ? `${noReplay}\n\nReply \`/fixed-message ok anyway\` if it can't be replayed.` : `${replayCheckLine(check, first.code)}\n\nApprove it in Halley, or reply \`/fixed-message ok\` (it waits for "failed before ✓ · passes after ✓"; \`/fixed-message ok anyway\` if it can't be replayed).`}` }).body;
      this.enqueue(issue.id, null, 'comment', { body });
    } catch (err) {
      if (!(err instanceof GateRefusal)) throw err;
      this.held(issue.id, null, 'comment', err);
    }
    // Fix round 11: no conversation message here; the tracker's own stage says "The change is in Halley now."
  }

  /**
   * The developer approves the ending message (in Halley or `/fixed-message ok`): it goes out in
   * Halley (and by email to people who emailed in). Decision 23: it waits (`'waits'`) until the replay
   * check reads "failed before ✓ · passes after ✓", unless `anyway` (the one-tap "Can't be replayed,
   * send anyway"), which is recorded with who and why, in Halley and on the issue. `onIssueAs` is how
   * the approver is named on GitHub (a GitHub login, or "an admin in Halley": no names leave).
   */
  async approveFixedMessage(issueId: string, by: string, opts: { anyway?: boolean; onIssueAs?: string; changed?: string } = {}): Promise<HelpFixedMessage | 'waits' | null> {
    const issue = this.getIssue(issueId);
    const msg = parseJson<HelpFixedMessage | null>(issue?.fixed_message_json, null);
    if (!issue || !msg) return null;
    if (msg.approvedAt) return msg;
    const check = parseJson<HelpReplayCheck | null>(issue.replay_check_json ?? null, null);
    // Decision 71: a stuck case has nothing to replay, so it skips the check, as decision 43's do
    // (decision 96: only those; a case where nothing failed uses "Can't be replayed, send anyway")
    const noCheck = issue.moment === 'stuck';
    const proved = noCheck || replayCheckProvesFix(check);
    if (!proved && !opts.anyway) {
      logger.info('help: the ending message waits for the replay check', { code: 'HELP_FIXED_WAITS', issueId: issue.id, check: check?.state ?? 'none' });
      return 'waits';
    }
    const at = this.iso();
    const sentAnyway = proved ? null : { by, at, reason: HELP_SEND_ANYWAY_REASON };
    // Decision 91: Sam's optional sentence of what changed stays in Halley (the GitHub comment doesn't carry it)
    const approved: HelpFixedMessage = { ...msg, approvedAt: at, approvedBy: by, sentAnyway, changed: helpChangedLine(opts.changed) };
    const said = [approved.text, approved.changed, approved.thanks].filter(Boolean);
    this.updateIssue(issue.id, { fixed_message_json: JSON.stringify(approved) });
    if (sentAnyway) {
      const who = opts.onIssueAs ?? 'an admin in Halley';
      const first = this.help.store.listCasesByIssue(issue.id)[0];
      this.enqueue(issue.id, null, 'comment', {
        // A check that ran but wasn't proof is not "no replay check" (fix round 7)
        body: `${MARK} sent-anyway -->\n**${check ? 'Sent without proof from the replay check.' : 'Sent without a replay check.'}** ${capitalise(who)} chose "${HELP_SEND_ANYWAY_REASON}, send anyway" at ${readableIso(at)}. The replay check read: ${replayCheckLine(check, first?.code ?? '', check || !first ? null : noCheckWords(await this.caseFile(first)))}`,
      });
      // In Halley it is kept on the message itself (the developer's case page shows who and why)
      logger.info('help: the ending message was sent without a replay check', { code: 'HELP_FIXED_SENT_ANYWAY', issueId: issue.id });
    }
    const now = this.iso();
    for (const row of this.help.store.listCasesByIssue(issue.id)) {
      this.help.store.updateCase(row.id, { stage: 'told', told_at: now, news_at: now });
      this.help.store.addMessage(row.id, 'system', said.join(' '));
      if (row.inbound_email_id && this.ctx.email) {
        await this.ctx.email
          .sendHelpReply(row.inbound_email_id, row.code, `${said.join('\n\n')}\n\nYour reference: ${row.code}`)
          .catch((err) => ignore(err, 'help: the ending email could not be sent', { caseCode: row.code }));
      }
    }
    const people = new Set(this.help.store.listCasesByIssue(issue.id).map((r) => r.person_email ?? r.code)).size;
    // Decision 92's word on GitHub too ("Fix live" on a stuck case read as if something broke)
    const live = issue.fix_commit ? `Change live in \`${issue.fix_commit.slice(0, 12)}\`, people told. ` : 'People told. ';
    this.enqueue(issue.id, null, 'comment', { body: `${MARK} told -->\n${live}The message went out to ${people} ${people === 1 ? 'person' : 'people'} in Halley.` });
    // The fix is live and people know: an issue still open is closed (fix round 1: it stayed open)
    if (this.getIssue(issue.id)?.state === 'open' && issue.number !== null) this.enqueue(issue.id, null, 'update_issue', { state: 'closed' });
    logger.info('help: the ending message went out', { code: 'HELP_FIXED_TOLD', issueId: issue.id, people });
    return approved;
  }

  // ---------------------------------------------------------------------------------------------
  // Background: auto-send, rehearsals
  // ---------------------------------------------------------------------------------------------

  /** Broken cases nobody sent (they closed Help) go to the developer after a quiet spell: the case needs them. */
  private async autoSend(): Promise<void> {
    const before = this.iso(this.now() - AUTO_SEND_AFTER_MS);
    const rows = this.db
      // Outage cases go at once (they are already folded); others after a quiet spell
      .prepared("SELECT * FROM help_cases WHERE issue_id IS NULL AND outcome IS NULL AND source != 'migrated' AND moment IN ('broken', 'most_broken') AND (updated_at <= ? OR outage_id IS NOT NULL) AND created_at >= ? ORDER BY created_at ASC LIMIT 20")
      .all(before, this.iso(this.now() - 14 * 24 * 60 * 60_000)) as unknown as HelpCaseRecord[];
    for (const row of rows) {
      // Signed out, with no evidence at all: kept back for the contact to look at
      const kept = !row.person_email && !row.filed_by_email && row.device_events === 0;
      if (kept) {
        this.help.store.updateCase(row.id, { outcome: 'kept_back' });
        continue;
      }
      await this.sendCase(row.code, 'auto').catch((err) => ignore(err, 'help: auto-send failed', { caseCode: row.code }));
    }
    // Stuck cases left as they were become their quiet note
    const stuck = this.db.prepared("SELECT * FROM help_cases WHERE outcome IS NULL AND source != 'migrated' AND moment = 'stuck' AND issue_id IS NULL AND updated_at <= ? LIMIT 50").all(before) as unknown as HelpCaseRecord[];
    for (const row of stuck) {
      const goal = this.help.goalState(row);
      if (goal?.achievedAt) this.help.store.updateCase(row.id, { outcome: 'sorted' });
      else this.stuckNote(row);
    }
  }

  /**
   * Decision 24: a rehearsal's issue closes itself once the practice is switched off (or ran out), with
   * a comment saying it was practice. An admin can keep them open (the setting is on by default).
   */
  private closeEndedRehearsals(): void {
    if (!this.help.settings().practiceCloseIssues || practiceNow()) return;
    for (const issue of this.db.prepared("SELECT * FROM help_issues WHERE practice = 1 AND state = 'open' AND number IS NOT NULL").all() as unknown as HelpIssueRecord[]) {
      const queued = this.db.prepared("SELECT COUNT(*) AS n FROM help_outbox WHERE issue_id = ? AND kind = 'update_issue' AND payload_json LIKE '%\"state\":\"closed\"%'").get(issue.id) as { n: number };
      if (queued.n > 0) continue;
      this.enqueue(issue.id, null, 'comment', { body: `${MARK} practice -->\nThis was a practice run: an admin was breaking Halley on purpose, and nothing was really down. The practice is over, so Halley closes this issue.` });
      // Decision 82: a rehearsal closes as completed (only "answering again" is not planned, decision 43)
      this.enqueue(issue.id, null, 'update_issue', { state: 'closed', reason: 'completed' });
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Views
  // ---------------------------------------------------------------------------------------------

  issueView(i: HelpIssueRecord): HelpIssue {
    const cases = this.help.store.listCasesByIssue(i.id);
    const h = parseJson<{ text: string; confidence: HelpConfidence } | null>(i.hypothesis_json, null);
    return {
      id: i.id,
      number: i.number,
      url: i.url,
      // The title as it went to GitHub, so Halley and the issue agree (fix round 1)
      title: i.title ?? `${HELP_ISSUE_TITLE_OF(i)}${i.times > 1 ? ` (x${i.times})` : ''}`,
      state: i.state,
      closedReason: i.closed_reason,
      fingerprint: i.fingerprint,
      fingerprintV: i.fingerprint_v,
      labels: parseJson<string[]>(i.labels_json, []),
      people: this.peopleOf(i).length,
      times: i.times,
      firstAt: i.first_at,
      lastAt: i.last_at,
      stage: this.stageOfIssue(i, Boolean(h && confidenceRank(h.confidence) >= 2)),
      hypothesis: h,
      // An outage that recovered isn't still happening; otherwise: seen in the last day
      stillHappening: this.stillHappeningOf(i),
      prNumber: i.pr_number,
      fixCommit: i.fix_commit,
      fixLiveAt: i.fix_live_at,
      fixedMessage: parseJson<HelpFixedMessage | null>(i.fixed_message_json, null),
      cases: cases.map((r) => ({ id: r.id, code: r.code as HelpIssue['cases'][number]['code'] })),
      replayCheck: parseJson<HelpReplayCheck | null>(i.replay_check_json ?? null, null),
    };
  }

  tracker(row: HelpCaseRecord): HelpTracker {
    const issue = this.getIssue(row.issue_id);
    const fixed = issue ? parseJson<HelpFixedMessage | null>(issue.fixed_message_json, null) : null;
    const waiting = issue && issue.number === null ? (this.db.prepared("SELECT * FROM help_outbox WHERE issue_id = ? AND state != 'sent' ORDER BY created_at ASC LIMIT 1").get(issue.id) as OutboxRecord | undefined) : undefined;
    const developer = this.help.developerName();
    let line = helpStageLine(personStage(row.moment, row.stage), developer);
    if (waiting?.state === 'waiting' && waiting.attempts > 0) line = `Waiting to reach ${developer}. Halley keeps trying; nothing is lost.`;
    if (row.outcome === 'stuck_note') line = "This stays in Halley: it helps us see where things are hard to find. Nothing was broken.";
    if (row.outcome === 'sorted') line = 'Sorted. Nothing needed sending.';
    if (row.outcome === 'kept_back') line = `Kept in Halley for now. ${this.help.contactName() ?? 'The office'} can send it on.`;
    if (row.outcome === 'wont_fix') line = "This won't change soon. Thank you for telling us.";
    line = this.help.endingOf(row) ?? line;
    return {
      stage: row.stage,
      stageLabel: HELP_STAGE_LABELS[row.stage],
      line,
      outcome: (row.outcome as HelpTracker['outcome']) ?? null,
      outcomeLabel: row.outcome ? (HELP_OUTCOME_LABELS[row.outcome as keyof typeof HELP_OUTCOME_LABELS] ?? null) : null,
      fixed: fixed?.approvedAt ? fixed : null,
      people: issue ? this.peopleOf(issue).length : 1,
    };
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
    // Fix round 4: once the office sent a stuck case on, it went: it reads as sent, never "stays in Halley"
    if ((row.moment === 'stuck' || row.outcome === 'stuck_note') && !row.issue_id) return { line: 'Nothing goes to GitHub: this stays in Halley.', title: null, labels: [], body: null, state: 'not_sent', held: [] };
    if (row.outcome === 'kept_back' || row.outcome === 'sorted') return { line: 'Nothing has gone to GitHub.', title: null, labels: [], body: null, state: 'not_sent', held: [] };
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

  async receipt(row: HelpCaseRecord): Promise<HelpReceipt> {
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
      sentence: personSentence(f),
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
    const h = issue ? parseJson<{ confidence: HelpConfidence } | null>(issue.hypothesis_json, null) : null;
    const brief = buildBrief(f, { sameCauseTraces: issue ? this.help.store.listCasesByIssue(issue.id).filter((r) => !noDeviceOf(r)).length : 1 });
    // One cause everywhere (fix round 3): when the issue knows more (a +1 raised it), its cause text and
    // confidence replace the case's own, together, so "not enough evidence (near certain)" can't happen
    const issueCause = issue ? parseJson<{ text: string; confidence: HelpConfidence } | null>(issue.hypothesis_json, null) : null;
    if (issueCause && confidenceRank(issueCause.confidence) > confidenceRank(brief.likelyCause.confidence)) brief.likelyCause = { ...brief.likelyCause, text: issueCause.text, confidence: issueCause.confidence };
    const check = issue ? parseJson<HelpReplayCheck | null>(issue.replay_check_json ?? null, null) : null;
    brief.triage = `Cause (${HELP_CONFIDENCE_WORDS[brief.likelyCause.confidence]}): ${brief.likelyCause.text} · Evidence: ${brief.likelyCause.refs[0] ?? evidenceFallback(row)} · Reproduced: ${(noCheckWords(f) ?? reproducedWords(check, row.code)).replace(/`/g, '')}`;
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
      // The office's words are the office's (fix round 10: as on the person's page and the case header)
      ...(row.words ? [`${row.source === 'office_log' ? 'The office wrote' : 'In their words'}: ${row.words}`] : []),
      ...f.notes.map((n) => `Note: ${n}`),
    ];
    const outward = await this.outward(row);
    return {
      brief,
      completeness: completeness(f),
      trace: trace.slice(-300),
      trail,
      issue: issue ? this.issueView(issue) : null,
      outward,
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

  // ---------------------------------------------------------------------------------------------
  // Joy's board
  // ---------------------------------------------------------------------------------------------

  async joyCard(row: HelpCaseRecord): Promise<HelpJoyCard> {
    const f = await this.caseFile(row);
    const who = f.person?.name ?? row.on_behalf_of ?? 'Someone (not signed in)';
    // The name typed on the help page's form, when they weren't signed in (fix round 7: "Hi Someone,")
    const given = /^Name given: (.+)$/m.exec(row.words ?? '')?.[1]?.trim() || null;
    const name = f.person?.name ?? row.on_behalf_of ?? given;
    const first = name ? (name.split(/\s+/)[0] ?? name) : null;
    // The goal card's goal only when it is this case's (fix round 8: not one already done, nor a goal that worked)
    const goalState = caseGoalState(f);
    const goalWords = caseGoalWords(f);
    // A goal they typed is quoted, not made into a verb (fix round 7: "couldn't opening Halley")
    // The goal card's own words are the person's ("Publish my changes"): "their" in a line about them (fix round 9)
    const what = goalState ? `couldn't ${lowerFirst(goalState.words.replace(/\.$/, '')).replace(/\bmy\b/g, 'their')}` : goalWords ? `couldn't do this: “${goalWords.replace(/\.$/, '')}”` : `had trouble: ${(helpSituationTitle(row.situation) ?? 'something went wrong').replace(/^\w+/, (w) => (w === 'Halley' ? w : w.toLowerCase()))}`;
    // What really ran and what came of it, and what the person tried from Help's cards (fix round 1)
    const tried = [
      ...f.repairs.filter((r) => r.outcome !== 'running').map((r) => `${lowerFirst(HELP_REPAIR_LABELS[r.repair])} (${repairFoundItWorking(r) ? 'it was already working' : (REPAIR_RESULT_WORDS[r.outcome] ?? 'tried')})`),
      ...triedFromAnswers(f.answers),
      // Decision 94: the watched try and what the strip saw
      ...(watchedResult(row) ? [HELP_WATCH_TRIED[watchedResult(row)!]] : []),
    ];
    const issue = this.getIssue(row.issue_id);
    const developer = this.help.developerName();
    // A broken case goes by itself after a quiet spell (autoSend), as the person was told (fix round 5)
    const unsent = row.moment === 'broken' || row.moment === 'most_broken' ? `Goes to ${developer} by itself` : 'Not sent yet';
    const sentTo = row.outcome === 'stuck_note' ? 'Kept in Halley as a "hard to find" note' : row.outcome === 'sorted' ? 'Sorted, not sent' : row.outcome === 'kept_back' ? 'Kept back' : row.issue_id ? `Sent to ${developer}` : unsent;
    // Once the person was told how it ended, the line stops at what was tried (fix round 9: not "Sent to Sam")
    const ended = this.help.endingOf(row);
    // One record of what was tried and offered, the same one the brief and the issue read (fix round 3)
    const tenSeconds = `${first ?? 'Someone'} ${what}. Tried: ${tried.length ? tried.join(', ') : 'nothing yet'}.${ended ? '' : ` ${sentTo}.`}`;
    const same = issue
      ? this.help.store
          .listCasesByIssue(issue.id)
          .filter((r) => r.id !== row.id)
          .map((r) => ({ caseId: r.id, code: r.code as HelpJoyCard['code'], who: this.help.person(r.person_email)?.name ?? r.on_behalf_of ?? 'Someone' }))
      : [];
    const fixedMsg = issue ? parseJson<HelpFixedMessage | null>(issue.fixed_message_json, null) : null;
    const status = fixedMsg?.approvedAt ? `${capitalise(developer)} changed Halley` : row.issue_id ? `${capitalise(developer)} has it` : "I'm looking into it";
    // Once the person has been told how it ended, the reply repeats those words (fix round 8: not "you'll see it move")
    const told = ended ?? (row.stage === 'told' && fixedMsg?.approvedAt ? fixedMsg.text : null);
    const greet = first ? `Hi ${first},` : 'Hello,';
    // Nobody in Halley to follow it there (signed out, or a name typed in the office log): the reference only (fix round 9)
    const inHalley = Boolean(f.person);
    return {
      caseId: row.id,
      code: row.code as HelpJoyCard['code'],
      tenSeconds,
      who,
      steps: plainSteps(f),
      tried,
      stage: row.stage,
      stageLabel: HELP_STAGE_LABELS_HELPER[row.stage],
      outcome: (row.outcome as HelpJoyCard['outcome']) ?? null,
      replies: {
        email: told
          ? `${greet}\n\n${told}\n\nYour reference is ${row.code}.`
          : inHalley
            ? `${greet}\n\nThank you for letting us know about this. ${status}, and you'll see it move in Halley under My help (your reference is ${row.code}).\n\nIf it happens again, press Help and it will join this report.\n\nThank you for your patience.`
            : `${greet}\n\nThank you for letting us know about this. ${status}. Your reference is ${row.code}; give it if you ring or email us.\n\nThank you for your patience.`,
      },
      same,
      issue: issue ? { id: issue.id, people: this.peopleOf(issue).length, times: issue.times } : null,
      fixed: fixedMsg,
      askedPerson: Boolean(row.asked_person_at),
      askedAt: row.asked_person_at ?? null,
      practice: Boolean(row.practice_json),
      stuckOnly: row.moment === 'stuck' && !row.asked_person_at && !row.issue_id && (row.outcome === null || row.outcome === 'stuck_note') && row.source !== 'on_behalf' && !row.filed_by_email,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async board(): Promise<HelpBoard> {
    // Decision 46: a rehearsal's cases leave the board once it has ended
    const rows = this.help.store.listCases(300).filter((r) => !practiceEnded(r));
    const order = (r: HelpCaseRecord) => stageRank(r.stage);
    const sorted = [...rows].sort((a, b) => order(a) - order(b) || a.created_at.localeCompare(b.created_at));
    const cards: HelpJoyCard[] = [];
    for (const r of sorted.slice(0, 150)) cards.push(await this.joyCard(r));
    // Decision 57: no known-problems list (fingerprint folding stays: a new case joins its issue as +1)
    return { cards };
  }

  async healthBoard(): Promise<HelpHealthBoard> {
    const issues = this.listIssues();
    const usage = await this.help.usage();
    return {
      issues: issues.map((i) => this.issueView(i)),
      outbox: this.outbox(50).map((r) => this.outboxView(r)),
      repo: this.gh.repo,
      usage,
      replayShedding: (await this.help.replays.shedding()).level,
    };
  }
}

/** "Publishing didn't finish": an issue as people say it. */
function plainIssueTitle(i: HelpIssueRecord): string {
  if (i.title_base.startsWith('outage')) return "Halley wasn't answering";
  return helpSituationTitle(i.title_base) ?? capitalise(i.title_base.replace(/_/g, ' '));
}

function HELP_ISSUE_TITLE_OF(i: HelpIssueRecord): string {
  const s = helpSituationTitle(i.title_base);
  return `[help][${i.moment === 'most_broken' ? 'most-broken' : i.moment}][${i.area}] ${s ?? i.title_base}`;
}

/** An idea's fingerprint: the area and the goal (ideas about the same thing fold together). */
/** Every case of one outage folds into one issue. */
export function outageFingerprint(outageId: string): Fingerprint {
  const key = `v${HELP_FINGERPRINT_VERSION}|outage|${outageId}`;
  return {
    v: HELP_FINGERPRINT_VERSION,
    key,
    hash: crypto.createHash('sha256').update(key).digest('hex').slice(0, 12),
    parts: { code: 'HALLEY_UNREACHABLE', frames: [], route: '-', step: 'outage' },
  };
}

export function ideaFingerprint(f: CaseFile): Fingerprint {
  const goal = f.goalState?.goalId ?? 'none';
  const area = areaOf(f);
  const key = `v${HELP_FINGERPRINT_VERSION}|idea|${area}|${goal}`;
  return { v: HELP_FINGERPRINT_VERSION, key, hash: crypto.createHash('sha256').update(key).digest('hex').slice(0, 12), parts: { code: 'idea', frames: [], route: f.row.route ?? '', step: goal } };
}


/** A repair's result for Joy, in words. */
const REPAIR_RESULT_WORDS: Record<string, string> = {
  fixed: 'it worked',
  not_fixed: "it didn't help",
  skipped_upstream: 'skipped: the cause is further up',
  already_tried: 'already tried',
  not_available: "couldn't run from there",
};



/**
 * "earlier today", "yesterday", "on Tuesday", "on 3 December": when the person found it, said the way
 * people say it (fix round 1: never "on Tuesday" on that same Tuesday).
 */
export function foundWhen(at: number, now: number): string {
  const d = new Date(at);
  const n = new Date(now);
  const day = (x: Date) => Date.UTC(x.getFullYear(), x.getMonth(), x.getDate());
  const days = Math.round((day(n) - day(d)) / 86_400_000);
  if (days <= 0) return 'earlier today';
  if (days === 1) return 'yesterday';
  if (days < 7) return `on ${d.toLocaleDateString('en-GB', { weekday: 'long' })}`;
  return `on ${d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}`;
}

/** The goal a failure sits in, for "Try again" when no goal was pinned: the step that leads back to it. */
export function goalForSituation(situation: string): { goalId: HelpGoalId; step: number } | null {
  const map: Partial<Record<string, HelpGoalId>> = {
    publish_failed: 'publish',
    new_page_failed: 'add_page',
    assistant_not_answering: 'ask_assistant',
    cant_edit_text: 'change_words',
    undo_confusion: 'undo_change',
  };
  const goalId = map[situation];
  return goalId ? { goalId, step: 0 } : null;
}
