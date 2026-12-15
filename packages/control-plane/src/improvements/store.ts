/**
 * Typed access to the self-improvement tables (migration 14) and to the improvement settings
 * kept in the shared `settings` table. No behaviour here: the orchestrator and the routes decide.
 */
import crypto from 'node:crypto';
import type {
  ChangeState,
  ChangedFile,
  CheckStep,
  DeveloperJobType,
  InstantRule,
  ReportKind,
  ReportStatus,
  TriageOutcome,
  WorkingHours,
} from '@halley/shared';
import { WorkingHoursSchema } from '@halley/shared';
import type { Clock } from '../clock.js';
import type { ControlPlaneDb } from '../db.js';
import { ignore } from '../log.js';

export interface ReportAttachment {
  id: string;
  kind: 'draft' | 'screen_capture' | 'email';
  label: string;
  /** `draft`: session id. `email`: inbound email id. `screen_capture`: upload id. */
  ref: string;
  /** An image only: a capture of the screen, or a picture the reporter chose from their files. */
  source?: 'capture' | 'file';
}

/** Labels of an image attachment, by where it came from. */
export const IMAGE_ATTACHMENT_LABEL = { capture: 'Screen capture', file: 'Picture chosen by the reporter' } as const;

export interface ReportRecord {
  id: string;
  number: number;
  kind: ReportKind;
  title: string;
  body: string;
  reporter_email: string;
  filed_by_email: string | null;
  on_behalf_of: string | null;
  inbound_email_id: string | null;
  session_id: string | null;
  attachments_json: string;
  status: ReportStatus;
  triage_outcome: TriageOutcome | null;
  duplicate_of: string | null;
  spend_usd: number;
  /** Which job asked the open question (`triage` or `work`), so the answer resumes the right one. */
  question_stage: 'triage' | 'work' | null;
  question_audience: 'all' | 'editors' | null;
  question_asked_at: string | null;
  best_guess: number;
  progress_text: string | null;
  feedback: 'fixed' | 'not_quite' | null;
  /** UTC day the "we will pick this up tomorrow" note was last posted (one note per day). */
  hold_note_day: string | null;
  attachments_removed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface MessageRecord {
  id: string;
  seq: number;
  report_id: string;
  /** `user:<email>`, `developer` or `system`. */
  author: string;
  kind: 'message' | 'question' | 'answer' | 'status';
  body: string;
  audience: 'all' | 'editors';
  created_at: string;
}

export interface ChangeRecord {
  id: string;
  report_id: string;
  branch: string;
  head_sha: string;
  summary: string;
  problem: string;
  files_json: string;
  changed_tests_json: string;
  stats_json: string | null;
  state: ChangeState;
  slow_lane: number;
  blocked_json: string | null;
  disabled_at: string | null;
  disabled_by: string | null;
  pr_number: number | null;
  pr_url: string | null;
  pr_node_id: string | null;
  pr_draft: number;
  /** Head commit last pushed to GitHub for the pull request. */
  pr_head_sha: string | null;
  /** Id of the newest maintainer review already acted on. */
  pr_review_seen: string | null;
  upstream_pr_url: string | null;
  merge_sha: string | null;
  /** 1 once `HALLEY_DEPLOYED_COMMIT` contains the released change (it then leaves the combined build). */
  in_deployed: number;
  repair_attempts: number;
  checks_json: string | null;
  reviewer_json: string | null;
  /** Slow lane: the newest commit whose checks and review both passed (what builds may contain). */
  verified_sha: string | null;
  live_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface ChecksOutcome {
  passed: boolean;
  steps: CheckStep[];
  /** The commit the checks ran on. */
  headSha: string;
}

export interface ReviewerVerdict {
  ok: boolean;
  concerns: string[];
  headSha: string;
  /** Set when the reviewer could not run; `ok` is then true and nothing was judged. */
  unavailable?: string;
}

export interface BlockedInfo {
  rule: InstantRule;
  paths: string[];
}

export interface ChangeStats {
  files: number;
  additions: number;
  deletions: number;
}

export type JobStatus = 'queued' | 'sent' | 'done' | 'failed' | 'cancelled';

export interface JobPayload {
  repair?: { reason: 'checks' | 'reviewer' | 'maintainer' | 'conflict'; detail: string };
  /** Why a rebuild was asked for (logging only). */
  why?: string;
  /** A rebuild that tests one change of a refused build on top of what is known to run. */
  bisect?: BisectPlan;
}

/**
 * Finding the change that made the improved version refuse a build that held several new ones:
 * each candidate is built on top of everything that is known to run, one at a time. A candidate
 * whose build is kept goes live; one whose build is refused is the cause and goes back to the
 * developer. Candidates not yet tried are held out of every other build meanwhile.
 */
export interface BisectPlan {
  /** The build the improved version refused. */
  rejectedBuildId: string;
  /** Change ids to try, in the order they were made. */
  candidates: string[];
  /** The candidate this job's build adds. */
  index: number;
  /** Candidates already found to be a cause. */
  culprits: string[];
}

export interface JobRecord {
  id: string;
  seq: number;
  type: DeveloperJobType;
  report_id: string | null;
  change_id: string | null;
  status: JobStatus;
  payload_json: string;
  attempts: number;
  /** Event types already handled for this job (idempotence). */
  events_json: string;
  /** Recovery: consecutive times the developer said it is not running this job. */
  missing_checks: number;
  created_at: string;
  sent_at: string | null;
  finished_at: string | null;
}

export interface AuditRecord {
  id: string;
  seq: number;
  actor_email: string | null;
  action: string;
  summary: string;
  report_id: string | null;
  detail_json: string | null;
  created_at: string;
}

export interface InvitationRecord {
  id: string;
  email: string;
  report_id: string;
  change_id: string;
  created_at: string;
  answered_at: string | null;
  accepted: number | null;
}

export interface UploadRecord {
  id: string;
  owner_email: string;
  file_name: string;
  mime: string;
  report_id: string | null;
  created_at: string;
}

export interface FrozenState {
  reason: string;
  since: string;
  /** Whether the admins were already emailed about this freeze. */
  emailed: boolean;
}

/** An admin switched improvements off (`POST /switch`). */
export interface SwitchedOffState {
  since: string;
  byEmail: string | null;
  byName: string | null;
}

export interface StoredSettings {
  developerPaused: boolean;
  pausedUntil: string | null;
  /** Null: the configured default. */
  dailyCapUsd: number | null;
  workingHours: WorkingHours | null;
  subscriptionShare: number;
  questionTimeoutDays: number;
  questionTimeoutAction: 'proceed' | 'close';
  /** An admin's choice of the developer's models (model references); null: the default. */
  developerModel: string | null;
  triageModel: string | null;
  reviewModel: string | null;
}

const KEY = {
  developerPaused: 'improvements.developer_paused',
  pausedUntil: 'improvements.pause_until',
  dailyCap: 'improvements.daily_cap_usd',
  workingHours: 'improvements.working_hours',
  subscriptionShare: 'improvements.subscription_share',
  questionTimeoutDays: 'improvements.question_timeout_days',
  questionTimeoutAction: 'improvements.question_timeout_action',
  frozen: 'improvements.frozen',
  switchedOff: 'improvements.switched_off',
  developerModel: 'improvements.developer_model',
  triageModel: 'improvements.triage_model',
  reviewModel: 'improvements.review_model',
} as const;

/** States in which a change is (or is about to be) part of the improved version. */
export const OUTSTANDING_CHANGE_STATES: readonly ChangeState[] = ['building', 'live', 'checking', 'ready', 'reworking'];
/** States shown in "What changed". */
export const VISIBLE_CHANGE_STATES: readonly ChangeState[] = ['live', 'checking', 'ready', 'reworking', 'released'];
/** Report statuses after which nothing more happens by itself. */
export const TERMINAL_REPORT_STATUSES: readonly ReportStatus[] = ['released', 'withdrawn', 'closed', 'needs_maintainer'];

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    ignore(err, 'improvements: stored JSON could not be read', { length: raw.length });
    return fallback;
  }
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

type Patch<T> = { [K in keyof T]?: T[K] };

export class ImprovementsStore {
  constructor(
    private readonly db: ControlPlaneDb,
    private readonly clock: Clock,
    private readonly randomUUID: () => string,
  ) {}

  nowIso(): string {
    return new Date(this.clock.now()).toISOString();
  }

  today(): string {
    return this.nowIso().slice(0, 10);
  }

  private nextSeq(table: string): number {
    const row = this.db.prepared(`SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM ${table}`).get() as { n: number };
    return row.n;
  }

  private update(table: string, id: string, patch: Record<string, unknown>, touch: boolean): void {
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
    if (touch) entries.push(['updated_at', this.nowIso()]);
    if (entries.length === 0) return;
    for (const [k] of entries) {
      if (!/^[a-z_]+$/.test(k)) throw new Error(`improvements: invalid column ${k}`);
    }
    const sql = `UPDATE ${table} SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`;
    this.db.prepared(sql).run(...entries.map(([, v]) => v as string | number | null), id);
  }

  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn);
  }

  // ---- settings ----

  private getSetting(key: string): string | null {
    const row = this.db.prepared('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
    return row ? row.value : null;
  }

  private setSetting(key: string, value: string | null): void {
    if (value === null) this.db.prepared('DELETE FROM settings WHERE key = ?').run(key);
    else this.db.prepared('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
  }

  getSettings(): StoredSettings {
    const cap = this.getSetting(KEY.dailyCap);
    const hours = WorkingHoursSchema.safeParse(parseJson<unknown>(this.getSetting(KEY.workingHours), null));
    const share = Number(this.getSetting(KEY.subscriptionShare) ?? '1');
    const days = Number(this.getSetting(KEY.questionTimeoutDays) ?? '7');
    return {
      developerPaused: this.getSetting(KEY.developerPaused) === '1',
      pausedUntil: this.getSetting(KEY.pausedUntil) || null,
      dailyCapUsd: cap !== null && Number.isFinite(Number(cap)) ? Number(cap) : null,
      workingHours: hours.success ? hours.data : null,
      subscriptionShare: Number.isFinite(share) ? Math.min(1, Math.max(0, share)) : 1,
      questionTimeoutDays: Number.isFinite(days) && days >= 1 ? Math.floor(days) : 7,
      questionTimeoutAction: this.getSetting(KEY.questionTimeoutAction) === 'close' ? 'close' : 'proceed',
      developerModel: this.getSetting(KEY.developerModel),
      triageModel: this.getSetting(KEY.triageModel),
      reviewModel: this.getSetting(KEY.reviewModel),
    };
  }

  updateSettings(patch: Partial<StoredSettings>): StoredSettings {
    if (patch.developerPaused !== undefined) this.setSetting(KEY.developerPaused, patch.developerPaused ? '1' : null);
    if (patch.pausedUntil !== undefined) this.setSetting(KEY.pausedUntil, patch.pausedUntil);
    if (patch.dailyCapUsd !== undefined) this.setSetting(KEY.dailyCap, patch.dailyCapUsd === null ? null : String(patch.dailyCapUsd));
    if (patch.workingHours !== undefined) {
      this.setSetting(KEY.workingHours, patch.workingHours ? JSON.stringify(patch.workingHours) : null);
    }
    if (patch.subscriptionShare !== undefined) this.setSetting(KEY.subscriptionShare, String(patch.subscriptionShare));
    if (patch.questionTimeoutDays !== undefined) this.setSetting(KEY.questionTimeoutDays, String(patch.questionTimeoutDays));
    if (patch.questionTimeoutAction !== undefined) this.setSetting(KEY.questionTimeoutAction, patch.questionTimeoutAction);
    if (patch.developerModel !== undefined) this.setSetting(KEY.developerModel, patch.developerModel);
    if (patch.triageModel !== undefined) this.setSetting(KEY.triageModel, patch.triageModel);
    if (patch.reviewModel !== undefined) this.setSetting(KEY.reviewModel, patch.reviewModel);
    return this.getSettings();
  }

  getSwitchedOff(): SwitchedOffState | null {
    return parseJson<SwitchedOffState | null>(this.getSetting(KEY.switchedOff), null);
  }

  setSwitchedOff(state: SwitchedOffState | null): void {
    this.setSetting(KEY.switchedOff, state ? JSON.stringify(state) : null);
  }

  getFrozen(): FrozenState | null {
    return parseJson<FrozenState | null>(this.getSetting(KEY.frozen), null);
  }

  setFrozen(state: FrozenState | null): void {
    this.setSetting(KEY.frozen, state ? JSON.stringify(state) : null);
  }

  /** Free-form flags of this module in the settings table (for example "cap email sent on <day>"). */
  getFlag(name: string): string | null {
    return this.getSetting(`improvements.flag.${name}`);
  }

  setFlag(name: string, value: string | null): void {
    this.setSetting(`improvements.flag.${name}`, value);
  }

  // ---- reports ----

  createReport(input: {
    kind: ReportKind;
    title: string;
    body: string;
    reporterEmail: string;
    filedByEmail?: string | null;
    onBehalfOf?: string | null;
    inboundEmailId?: string | null;
    sessionId?: string | null;
    attachments?: ReportAttachment[];
  }): ReportRecord {
    return this.db.transaction(() => {
      const id = this.randomUUID();
      const number = (this.db.prepared('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM improvement_reports').get() as { n: number }).n;
      const now = this.nowIso();
      this.db
        .prepared(
          `INSERT INTO improvement_reports
             (id, number, kind, title, body, reporter_email, filed_by_email, on_behalf_of, inbound_email_id, session_id,
              attachments_json, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'filed', ?, ?)`,
        )
        .run(
          id,
          number,
          input.kind,
          input.title,
          input.body,
          input.reporterEmail.toLowerCase(),
          input.filedByEmail?.toLowerCase() ?? null,
          input.onBehalfOf ?? null,
          input.inboundEmailId ?? null,
          input.sessionId ?? null,
          JSON.stringify(input.attachments ?? []),
          now,
          now,
        );
      return this.getReport(id)!;
    });
  }

  getReport(id: string): ReportRecord | null {
    return (this.db.prepared('SELECT * FROM improvement_reports WHERE id = ?').get(id) as ReportRecord | undefined) ?? null;
  }

  listReports(): ReportRecord[] {
    return this.db.prepared('SELECT * FROM improvement_reports ORDER BY number DESC').all() as unknown as ReportRecord[];
  }

  listReportsByStatus(statuses: readonly ReportStatus[]): ReportRecord[] {
    if (statuses.length === 0) return [];
    return this.db
      .prepared(`SELECT * FROM improvement_reports WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY number ASC`)
      .all(...statuses) as unknown as ReportRecord[];
  }

  updateReport(id: string, patch: Patch<Omit<ReportRecord, 'id' | 'number' | 'created_at' | 'updated_at'>>): ReportRecord {
    this.update('improvement_reports', id, patch, true);
    return this.getReport(id)!;
  }

  addFollower(reportId: string, email: string): void {
    this.db
      .prepared('INSERT OR IGNORE INTO improvement_followers (report_id, email, created_at) VALUES (?, ?, ?)')
      .run(reportId, email.toLowerCase(), this.nowIso());
  }

  listFollowers(reportId: string): string[] {
    return (this.db.prepared('SELECT email FROM improvement_followers WHERE report_id = ? ORDER BY created_at').all(reportId) as Array<{ email: string }>).map(
      (r) => r.email,
    );
  }

  listFollowedReportIds(email: string): Set<string> {
    return new Set(
      (this.db.prepared('SELECT report_id FROM improvement_followers WHERE email = ?').all(email.toLowerCase()) as Array<{ report_id: string }>).map(
        (r) => r.report_id,
      ),
    );
  }

  /** The reporter and everyone whose duplicate report was joined to this one. */
  audienceOf(report: ReportRecord): string[] {
    return [...new Set([report.reporter_email, ...this.listFollowers(report.id)])];
  }

  // ---- thread ----

  addMessage(
    reportId: string,
    author: string,
    kind: MessageRecord['kind'],
    body: string,
    audience: MessageRecord['audience'] = 'all',
  ): MessageRecord {
    const id = this.randomUUID();
    this.db
      .prepared(
        'INSERT INTO improvement_messages (id, seq, report_id, author, kind, body, audience, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(id, this.nextSeq('improvement_messages'), reportId, author, kind, body, audience, this.nowIso());
    this.update('improvement_reports', reportId, {}, true);
    return this.db.prepared('SELECT * FROM improvement_messages WHERE id = ?').get(id) as unknown as MessageRecord;
  }

  listMessages(reportId: string): MessageRecord[] {
    return this.db.prepared('SELECT * FROM improvement_messages WHERE report_id = ? ORDER BY seq ASC').all(reportId) as unknown as MessageRecord[];
  }

  lastQuestion(reportId: string): MessageRecord | null {
    return (
      (this.db
        .prepared("SELECT * FROM improvement_messages WHERE report_id = ? AND kind = 'question' ORDER BY seq DESC LIMIT 1")
        .get(reportId) as MessageRecord | undefined) ?? null
    );
  }

  // ---- changes ----

  /** The report's change row, created on first use (one change per report). */
  ensureChange(reportId: string): ChangeRecord {
    const existing = this.getChangeByReport(reportId);
    if (existing) return existing;
    const id = this.randomUUID();
    const now = this.nowIso();
    this.db
      .prepared('INSERT OR IGNORE INTO improvement_changes (id, report_id, created_at, updated_at) VALUES (?, ?, ?, ?)')
      .run(id, reportId, now, now);
    return this.getChangeByReport(reportId)!;
  }

  getChange(id: string): ChangeRecord | null {
    return (this.db.prepared('SELECT * FROM improvement_changes WHERE id = ?').get(id) as ChangeRecord | undefined) ?? null;
  }

  getChangeByReport(reportId: string): ChangeRecord | null {
    return (this.db.prepared('SELECT * FROM improvement_changes WHERE report_id = ?').get(reportId) as ChangeRecord | undefined) ?? null;
  }

  listChanges(states?: readonly ChangeState[]): ChangeRecord[] {
    if (!states) return this.db.prepared('SELECT * FROM improvement_changes ORDER BY created_at ASC').all() as unknown as ChangeRecord[];
    if (states.length === 0) return [];
    return this.db
      .prepared(`SELECT * FROM improvement_changes WHERE state IN (${states.map(() => '?').join(',')}) ORDER BY created_at ASC`)
      .all(...states) as unknown as ChangeRecord[];
  }

  updateChange(id: string, patch: Patch<Omit<ChangeRecord, 'id' | 'report_id' | 'created_at' | 'updated_at'>>): ChangeRecord {
    this.update('improvement_changes', id, patch, true);
    return this.getChange(id)!;
  }

  // ---- builds ----

  /** Records the build the improved version now runs; the previous current build becomes `retired`. */
  recordCurrentBuild(id: string, commit: string, changes: string[]): void {
    this.db.transaction(() => {
      this.db.prepared("UPDATE improvement_builds SET status = 'retired' WHERE status = 'current' AND id <> ?").run(id);
      this.db
        .prepared(
          `INSERT INTO improvement_builds (id, commit_sha, changes_json, status, created_at) VALUES (?, ?, ?, 'current', ?)
           ON CONFLICT(id) DO UPDATE SET commit_sha = excluded.commit_sha, changes_json = excluded.changes_json, status = 'current'`,
        )
        .run(id, commit, JSON.stringify(changes), this.nowIso());
    });
  }

  setBuildStatus(id: string, status: 'failed' | 'retired' | 'rolled_back' | 'current'): void {
    this.db.prepared('UPDATE improvement_builds SET status = ? WHERE id = ?').run(status, id);
  }

  currentBuild(): { id: string; commit_sha: string; changes_json: string; created_at: string } | null {
    return (
      (this.db.prepared("SELECT * FROM improvement_builds WHERE status = 'current' ORDER BY created_at DESC LIMIT 1").get() as
        | { id: string; commit_sha: string; changes_json: string; created_at: string }
        | undefined) ?? null
    );
  }

  /** Removes rows of builds that are no longer current and older than `cutoffIso`. */
  pruneBuilds(cutoffIso: string): number {
    return Number(this.db.prepared("DELETE FROM improvement_builds WHERE status <> 'current' AND created_at < ?").run(cutoffIso).changes);
  }

  // ---- jobs ----

  enqueueJob(input: { type: DeveloperJobType; reportId?: string | null; changeId?: string | null; payload?: JobPayload; attempts?: number }): JobRecord {
    const id = `job-${this.randomUUID()}`;
    this.db
      .prepared(
        `INSERT INTO improvement_jobs (id, seq, type, report_id, change_id, status, payload_json, attempts, created_at)
         VALUES (?, ?, ?, ?, ?, 'queued', ?, ?, ?)`,
      )
      .run(
        id,
        this.nextSeq('improvement_jobs'),
        input.type,
        input.reportId ?? null,
        input.changeId ?? null,
        JSON.stringify(input.payload ?? {}),
        input.attempts ?? 0,
        this.nowIso(),
      );
    return this.getJob(id)!;
  }

  getJob(id: string): JobRecord | null {
    return (this.db.prepared('SELECT * FROM improvement_jobs WHERE id = ?').get(id) as JobRecord | undefined) ?? null;
  }

  listJobs(status: JobStatus): JobRecord[] {
    return this.db.prepared('SELECT * FROM improvement_jobs WHERE status = ? ORDER BY seq ASC').all(status) as unknown as JobRecord[];
  }

  /** The job the developer was last sent and has not finished. */
  inFlightJob(): JobRecord | null {
    return (this.db.prepared("SELECT * FROM improvement_jobs WHERE status = 'sent' ORDER BY seq ASC LIMIT 1").get() as JobRecord | undefined) ?? null;
  }

  updateJob(id: string, patch: Patch<Pick<JobRecord, 'status' | 'attempts' | 'events_json' | 'missing_checks' | 'sent_at' | 'finished_at'>>): void {
    this.update('improvement_jobs', id, patch, false);
  }

  cancelQueuedJobs(reportId: string): number {
    return Number(
      this.db
        .prepared("UPDATE improvement_jobs SET status = 'cancelled', finished_at = ? WHERE report_id = ? AND status = 'queued'")
        .run(this.nowIso(), reportId).changes,
    );
  }

  pruneJobs(cutoffIso: string): number {
    return Number(
      this.db.prepared("DELETE FROM improvement_jobs WHERE status IN ('done', 'failed', 'cancelled') AND created_at < ?").run(cutoffIso).changes,
    );
  }

  // ---- spend ----

  recordSpend(input: {
    reportId: string | null;
    purpose: string;
    provider: string;
    model: string;
    costUsd: number;
    inputTokens: number;
    outputTokens: number;
  }): void {
    const report = input.reportId ? this.getReport(input.reportId) : null;
    this.db.transaction(() => {
      this.db
        .prepared(
          `INSERT INTO improvement_spend (report_id, reporter_email, utc_date, purpose, provider, model, cost_usd, input_tokens, output_tokens, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          report?.id ?? null,
          report?.reporter_email ?? null,
          this.today(),
          input.purpose,
          input.provider,
          input.model,
          input.costUsd,
          input.inputTokens,
          input.outputTokens,
          this.nowIso(),
        );
      if (report) {
        this.db.prepared('UPDATE improvement_reports SET spend_usd = spend_usd + ? WHERE id = ?').run(input.costUsd, report.id);
      }
    });
  }

  spentOn(utcDate = this.today(), provider?: string): number {
    const row = provider
      ? (this.db.prepared('SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM improvement_spend WHERE utc_date = ? AND provider = ?').get(utcDate, provider) as {
          usd: number;
        })
      : (this.db.prepared('SELECT COALESCE(SUM(cost_usd), 0) AS usd FROM improvement_spend WHERE utc_date = ?').get(utcDate) as { usd: number });
    return row.usd;
  }

  spendByReport(month: string): Array<{ report_id: string | null; usd: number }> {
    return this.db
      .prepared(
        `SELECT report_id, COALESCE(SUM(cost_usd), 0) AS usd FROM improvement_spend
         WHERE utc_date LIKE ? GROUP BY report_id ORDER BY usd DESC`,
      )
      .all(`${month}-%`) as Array<{ report_id: string | null; usd: number }>;
  }

  spendByPerson(month: string): Array<{ reporter_email: string | null; usd: number; reports: number }> {
    return this.db
      .prepared(
        `SELECT reporter_email, COALESCE(SUM(cost_usd), 0) AS usd, COUNT(DISTINCT report_id) AS reports FROM improvement_spend
         WHERE utc_date LIKE ? GROUP BY reporter_email ORDER BY usd DESC`,
      )
      .all(`${month}-%`) as Array<{ reporter_email: string | null; usd: number; reports: number }>;
  }

  // ---- audit ----

  addAudit(input: { actorEmail?: string | null; action: string; summary: string; reportId?: string | null; detail?: Record<string, unknown> }): void {
    this.db
      .prepared(
        'INSERT INTO improvement_audit (id, seq, actor_email, action, summary, report_id, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        this.randomUUID(),
        this.nextSeq('improvement_audit'),
        input.actorEmail?.toLowerCase() ?? null,
        input.action,
        input.summary,
        input.reportId ?? null,
        input.detail ? JSON.stringify(input.detail) : null,
        this.nowIso(),
      );
  }

  /** The technical cause of the developer's last failed attempt on a report, if any. */
  lastJobProblem(reportId: string): { at: string; detail: string } | null {
    const row = this.db
      .prepared("SELECT created_at, detail_json FROM improvement_audit WHERE report_id = ? AND action IN ('job.failed', 'job.gave_up') ORDER BY seq DESC LIMIT 1")
      .get(reportId) as { created_at: string; detail_json: string | null } | undefined;
    const technical = row ? parseJson<{ technical?: unknown }>(row.detail_json, {}).technical : undefined;
    return row && typeof technical === 'string' && technical ? { at: row.created_at, detail: technical } : null;
  }

  /** The newest job of a report, whatever became of it. */
  lastJobOfReport(reportId: string): JobRecord | null {
    return (this.db.prepared('SELECT * FROM improvement_jobs WHERE report_id = ? ORDER BY seq DESC LIMIT 1').get(reportId) as unknown as JobRecord | undefined) ?? null;
  }

  /**
   * True when the developer gave up on a report and nothing else holds it: it needs the
   * maintainer and has no built change on the improved version or waiting for the maintainer.
   * (A work job makes an empty change record before it builds anything: that one does not count.)
   */
  canRetryReport(report: ReportRecord): boolean {
    if (report.status !== 'needs_maintainer') return false;
    const change = this.getChangeByReport(report.id);
    return !change?.head_sha || !(OUTSTANDING_CHANGE_STATES.includes(change.state) || change.state === 'blocked');
  }

  listAudit(limit = 200): AuditRecord[] {
    return this.db.prepared('SELECT * FROM improvement_audit ORDER BY seq DESC LIMIT ?').all(limit) as unknown as AuditRecord[];
  }

  // ---- invitations and "seen" ----

  /** Invites `email` to try `change`; one invitation per person and change. Returns true when new. */
  invite(email: string, reportId: string, changeId: string): boolean {
    const res = this.db
      .prepared('INSERT OR IGNORE INTO improvement_invitations (id, email, report_id, change_id, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(this.randomUUID(), email.toLowerCase(), reportId, changeId, this.nowIso());
    return Number(res.changes) > 0;
  }

  pendingInvitation(email: string): InvitationRecord | null {
    return (
      (this.db
        .prepared('SELECT * FROM improvement_invitations WHERE email = ? AND answered_at IS NULL ORDER BY created_at ASC LIMIT 1')
        .get(email.toLowerCase()) as InvitationRecord | undefined) ?? null
    );
  }

  getInvitation(id: string): InvitationRecord | null {
    return (this.db.prepared('SELECT * FROM improvement_invitations WHERE id = ?').get(id) as InvitationRecord | undefined) ?? null;
  }

  answerInvitation(id: string, accepted: boolean): void {
    this.db.prepared('UPDATE improvement_invitations SET answered_at = ?, accepted = ? WHERE id = ? AND answered_at IS NULL').run(this.nowIso(), accepted ? 1 : 0, id);
  }

  answerAllInvitations(email: string, accepted: boolean): void {
    this.db
      .prepared('UPDATE improvement_invitations SET answered_at = ?, accepted = ? WHERE email = ? AND answered_at IS NULL')
      .run(this.nowIso(), accepted ? 1 : 0, email.toLowerCase());
  }

  changesSeenAt(userId: string): string | null {
    const row = this.db.prepared('SELECT changes_seen_at FROM improvement_user_state WHERE user_id = ?').get(userId) as
      | { changes_seen_at: string | null }
      | undefined;
    return row?.changes_seen_at ?? null;
  }

  markChangesSeen(userId: string): void {
    this.db
      .prepared(
        'INSERT INTO improvement_user_state (user_id, changes_seen_at) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET changes_seen_at = excluded.changes_seen_at',
      )
      .run(userId, this.nowIso());
  }

  // ---- answer links ----

  /** A one-use token for answering the open question of `reportId` by link. Only its hash is stored. */
  createAnswerToken(reportId: string, email: string, ttlMs: number): string {
    const token = crypto.randomBytes(32).toString('base64url');
    this.db
      .prepared('INSERT INTO improvement_answer_tokens (token_hash, report_id, email, expires_at, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(hashToken(token), reportId, email.toLowerCase(), new Date(this.clock.now() + ttlMs).toISOString(), this.nowIso());
    return token;
  }

  getAnswerToken(token: string): { report_id: string; email: string; expires_at: string; used_at: string | null } | null {
    return (
      (this.db.prepared('SELECT report_id, email, expires_at, used_at FROM improvement_answer_tokens WHERE token_hash = ?').get(hashToken(token)) as
        | { report_id: string; email: string; expires_at: string; used_at: string | null }
        | undefined) ?? null
    );
  }

  /** Marks the token used; false when it was used already (two requests racing). */
  useAnswerToken(token: string): boolean {
    const res = this.db
      .prepared('UPDATE improvement_answer_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL')
      .run(this.nowIso(), hashToken(token));
    return Number(res.changes) > 0;
  }

  pruneAnswerTokens(): number {
    return Number(this.db.prepared('DELETE FROM improvement_answer_tokens WHERE expires_at < ?').run(this.nowIso()).changes);
  }

  // ---- uploads ----

  addUpload(input: { ownerEmail: string; fileName: string; mime: string }): UploadRecord {
    const id = this.randomUUID();
    this.db
      .prepared('INSERT INTO improvement_uploads (id, owner_email, file_name, mime, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, input.ownerEmail.toLowerCase(), input.fileName, input.mime, this.nowIso());
    return this.getUpload(id)!;
  }

  getUpload(id: string): UploadRecord | null {
    return (this.db.prepared('SELECT * FROM improvement_uploads WHERE id = ?').get(id) as UploadRecord | undefined) ?? null;
  }

  attachUpload(id: string, reportId: string): void {
    this.db.prepared('UPDATE improvement_uploads SET report_id = ? WHERE id = ?').run(reportId, id);
  }

  listUploadsForReport(reportId: string): UploadRecord[] {
    return this.db.prepared('SELECT * FROM improvement_uploads WHERE report_id = ?').all(reportId) as unknown as UploadRecord[];
  }

  listOrphanUploads(cutoffIso: string): UploadRecord[] {
    return this.db.prepared('SELECT * FROM improvement_uploads WHERE report_id IS NULL AND created_at < ?').all(cutoffIso) as unknown as UploadRecord[];
  }

  deleteUpload(id: string): void {
    this.db.prepared('DELETE FROM improvement_uploads WHERE id = ?').run(id);
  }
}

export function changeFiles(change: ChangeRecord): ChangedFile[] {
  return parseJson<ChangedFile[]>(change.files_json, []);
}
