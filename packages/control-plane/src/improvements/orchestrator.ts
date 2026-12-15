/**
 * The queue of the self-improvement feature and everything that follows from the developer's
 * events (plan sections 4, 7, 8, 10).
 *
 * The control plane owns the queue (`improvement_jobs`) and gives the developer one job at a
 * time. Order: rebuilds, repairs, checks, triage, then work on bugs before work on features; a
 * job in progress is never interrupted. Nothing is sent while the developer is paused,
 * improvements are paused until a date, or the daily cap is reached; work, repairs and checks
 * also wait for the working hours.
 *
 * Every state change runs inside `serial`, one at a time, so an event, a person's action and the
 * timer never interleave. Slow side work (pull requests, the reviewer, emails after the fact)
 * runs in the background and re-enters `serial` to record its result.
 */
import {
  DeveloperJobAttachmentSchema,
  type DeveloperJobAttachment,
  DeveloperEventSchema,
  type ChangeState,
  type DeveloperEvent,
  type DeveloperJobModels,
  type DeveloperJobRequestInput,
  type DeveloperOpenItem,
  type EnabledBranch,
  type ImprovementsLevel,
  type MoveDrillResult,
  type UserDto,
  type WorkingHours,
} from '@halley/shared';
import type { Clock } from '../clock.js';
import type { HalleyConfig } from '../config.js';
import { isContributorUser, type ControlPlaneDb } from '../db.js';
import { ignore, logger } from '../log.js';
import type { DeveloperClient } from './developer.js';
import type { ImprovementEmails } from './emails.js';
import { privacyRepairDetail } from './privacy-scan.js';
import type { PublishOutcome, ReconcileAction } from './pull-requests.js';
import { runReviewer, type ModelCaller } from './reviewer.js';
import {
  OUTSTANDING_CHANGE_STATES,
  TERMINAL_REPORT_STATUSES,
  VISIBLE_CHANGE_STATES,
  parseJson,
  type BisectPlan,
  type BlockedInfo,
  type ChangeRecord,
  type ChecksOutcome,
  type ImprovementsStore,
  type JobPayload,
  type JobRecord,
  type ReportRecord,
  type ReviewerVerdict,
} from './store.js';

/** Sentences shown to people. None says "budget", "withdrawn" or "failed checks". */
export const TEXT = {
  tomorrow: 'We will pick this up tomorrow morning.',
  paused: 'Improvements are paused for now.',
  live: 'This is now live on the improved version. Open Halley to try it.',
  ready: 'The full checks are done. This change now waits for the maintainer to make it part of normal Halley.',
  fixing: 'A closer look found something to correct in this change. The developer is working on it; the change stays on meanwhile.',
  notToday:
    'This will not be fixed today: it needs an update of Halley itself, which only the maintainer can make. Until then, please keep working the way you did before. The admin has been told.',
  blocked:
    'The change is written, but it touches a part of Halley that is only changed by an update, so it cannot go live here. It has been handed to the maintainer. The admin has been told.',
  frozen: 'Your change is made. It will show up on the improved version after the next update of Halley.',
  siteContent:
    'This is about the content of the website, not about Halley itself. You can hand it to the assistant in your draft and it will make the change there.',
  siteContentNoDraft: 'This is about the content of the website, not about Halley itself. Open a draft and ask the assistant there.',
  contradicts: 'This asks for the opposite of something that is already live. The editors have been asked to choose.',
  contradictsOpen: 'This asks for the opposite of what another report asks for. The editors have been asked to choose.',
  bestGuess: 'No answer came in time, so the developer is going ahead on its best guess. Tell us if it guessed wrong.',
  closedNoAnswer: 'No answer came in time, so this report was closed. Answer here to open it again.',
  released: 'The maintainer accepted this change. It becomes part of normal Halley with the next update.',
  gaveUp: 'We could not finish this. The admin has been told and the report stays open.',
  reworking: 'This change is being reworked. It stays on the improved version meanwhile.',
  notYet: 'The improved version did not keep running with this change, so it is not on yet. The developer is correcting it.',
} as const;

export const MAX_REPAIR_ATTEMPTS = 2;
export const MAX_JOB_SENDS = 2;
/** Consecutive times the developer must say it is not on our job before the job counts as lost. */
export const LOST_JOB_CHECKS = 2;
export const ANSWER_LINK_TTL_MS = 30 * 24 * 60 * 60_000;

const JOB_PRIORITY: Record<string, number> = { rebuild: 0, repair: 1, checks: 2, triage: 3, work: 4 };

export type Gate =
  | { open: true }
  | { open: false; reason: 'switched_off' | 'paused' | 'paused_until' | 'cap'; message: string }
  /** Outside working hours: triage and rebuilds still run. */
  | { open: 'light'; reason: 'hours'; message: string };

/** Whether `nowMs` falls inside the working hours (which may cross midnight). */
export function withinWorkingHours(hours: WorkingHours, nowMs: number): boolean {
  let hhmm: string;
  try {
    hhmm = new Intl.DateTimeFormat('en-GB', { timeZone: hours.timeZone, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(nowMs));
  } catch (err) {
    // An unknown time zone must not stop the developer for good
    ignore(err, 'improvements: working hours have an unusable time zone; ignoring them', { timeZone: hours.timeZone });
    return true;
  }
  const now = hhmm.replace(/^24/, '00');
  if (hours.start === hours.end) return true;
  return hours.start < hours.end ? now >= hours.start && now < hours.end : now >= hours.start || now < hours.end;
}

/** What the orchestrator needs from the pull-request service (faked in unit tests). */
export interface PullRequests {
  publish(change: ChangeRecord, report: ReportRecord): Promise<PublishOutcome>;
  refresh(changeId: string): Promise<boolean>;
  markReady(changeId: string): Promise<boolean>;
  reconcile(): Promise<ReconcileAction[]>;
}

export interface OrchestratorDeps {
  config: HalleyConfig;
  level: ImprovementsLevel;
  db: ControlPlaneDb;
  store: ImprovementsStore;
  clock: Clock;
  developer: DeveloperClient;
  emails: ImprovementEmails;
  prs: PullRequests;
  /** The code mirror: refreshed before work is handed out; source of the diff for the reviewer. */
  mirror: { ensure(opts?: { force?: boolean; ttlMs?: number; allowStale?: boolean }): Promise<unknown>; diff(sha: string): Promise<string> };
  reviewer: ModelCaller;
  /** Models for a job, resolved from the configuration and the active model settings. */
  models: () => DeveloperJobModels;
  /**
   * Whether the improved version runs `buildId` yet: `running` (its supervisor is healthy),
   * `failed` (the launcher gave up on the build and returned to an earlier one) or `pending`.
   * Absent (no canary to watch, as in unit tests): a build counts as running when it is reported.
   */
  canaryBuildState?: (buildId: string) => Promise<'running' | 'failed' | 'pending'>;
  /** The move drill: a scratch draft moved to the improved version and back, on every new build. */
  moveDrill?: (buildId: string) => Promise<MoveDrillResult>;
}

/** How long the improved version has to take a new build before it is assumed to have. */
export const CANARY_ADOPTION_TIMEOUT_MS = 3 * 60_000;
export const CANARY_ADOPTION_POLL_MS = 500;

export class ImprovementsOrchestrator {
  private chain: Promise<unknown> = Promise.resolve();
  private readonly tasks = new Set<Promise<unknown>>();
  private developerUnreachable = false;

  constructor(private readonly deps: OrchestratorDeps) {}

  // ---------------------------------------------------------------------------------------------
  // Plumbing
  // ---------------------------------------------------------------------------------------------

  /** Runs `fn` after everything queued before it. A failure of one step never blocks the next. */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.chain.then(fn, fn);
    this.chain = run.catch((err) => ignore(err, 'improvements: a queued step failed'));
    return run;
  }

  /** Side work that nobody waits for; failures are logged. */
  private background(what: string, fn: () => Promise<unknown>): void {
    const task: Promise<unknown> = fn()
      .catch((err) => logger.error('improvements: background work failed', { what, err }))
      .finally(() => this.tasks.delete(task));
    this.tasks.add(task);
  }

  /** Resolves when nothing is running or queued (tests, shutdown). */
  async idle(): Promise<void> {
    for (;;) {
      await this.chain;
      if (this.tasks.size === 0) return;
      await Promise.allSettled([...this.tasks]);
    }
  }

  private get store(): ImprovementsStore {
    return this.deps.store;
  }

  private name(email: string | null | undefined): string {
    if (!email) return 'Someone';
    return this.deps.db.getUserByEmail(email)?.name || email;
  }

  private system(reportId: string, body: string, audience: 'all' | 'editors' = 'all'): void {
    this.store.addMessage(reportId, 'system', 'status', body, audience);
  }

  private pendingJob(match: (job: JobRecord) => boolean): JobRecord | null {
    return [...this.store.listJobs('queued'), ...this.store.listJobs('sent')].find(match) ?? null;
  }

  private enqueue(input: Parameters<ImprovementsStore['enqueueJob']>[0]): JobRecord | null {
    // One pending job of a kind per report (or one rebuild at all): asking twice changes nothing
    const dup = this.pendingJob((j) =>
      input.type === 'rebuild' ? j.type === 'rebuild' && j.status === 'queued' : j.type === input.type && j.report_id === (input.reportId ?? null),
    );
    if (dup) return null;
    return this.store.enqueueJob(input);
  }

  private queueRebuild(why: string): void {
    this.enqueue({ type: 'rebuild', payload: { why } });
  }

  // ---------------------------------------------------------------------------------------------
  // Gates and status
  // ---------------------------------------------------------------------------------------------

  dailyCapUsd(): number {
    return this.store.getSettings().dailyCapUsd ?? this.deps.config.developerDailyCapUsd;
  }

  capReached(): boolean {
    return this.store.spentOn() >= this.dailyCapUsd();
  }

  /**
   * What the model proxy asks before a developer call: is there allowance left for `provider`?
   * The subscription share limits how much of the day's cap may go to OpenCode Go.
   */
  allowanceFor(provider: string): { allowed: boolean; message: string } {
    const cap = this.dailyCapUsd();
    if (this.store.spentOn() >= cap) return { allowed: false, message: `The developer's daily cap ($${cap.toFixed(2)}) is reached.` };
    if (provider === 'opencode-go') {
      const share = this.store.getSettings().subscriptionShare;
      if (share < 1 && this.store.spentOn(undefined, 'opencode-go') >= cap * share) {
        return { allowed: false, message: "The developer's share of the subscription for today is used up." };
      }
    }
    return { allowed: true, message: '' };
  }

  /** Called when the cap stops a call or the queue: the admins hear about it once a day. */
  noteCapReached(): void {
    const day = this.store.today();
    if (this.store.getFlag('cap_email_day') === day) return;
    this.store.setFlag('cap_email_day', day);
    this.store.addAudit({ action: 'cap.reached', summary: "The developer reached today's limit and stopped until tomorrow." });
    this.background('cap email', () => this.deps.emails.capReached(this.dailyCapUsd()));
  }

  gate(): Gate {
    const settings = this.store.getSettings();
    const now = this.deps.clock.now();
    if (this.store.getSwitchedOff()) return { open: false, reason: 'switched_off', message: 'Improvements are switched off.' };
    if (settings.developerPaused) return { open: false, reason: 'paused', message: 'The developer is paused.' };
    if (settings.pausedUntil) {
      const until = Date.parse(settings.pausedUntil);
      if (Number.isFinite(until) && until > now) {
        return { open: false, reason: 'paused_until', message: `Improvements are paused until ${settings.pausedUntil.slice(0, 10)}.` };
      }
    }
    if (this.capReached()) return { open: false, reason: 'cap', message: TEXT.tomorrow };
    if (settings.workingHours && !withinWorkingHours(settings.workingHours, now)) {
      return { open: 'light', reason: 'hours', message: `The developer works outside office hours. It starts again at ${settings.workingHours.start}.` };
    }
    return { open: true };
  }

  developerStatus(): { state: 'idle' | 'working' | 'paused' | 'held' | 'unavailable'; currentReportNumber: number | null; queued: number; message: string | null } {
    const inFlight = this.store.inFlightJob();
    const queued = this.store.listJobs('queued').length;
    const gate = this.gate();
    if (inFlight) {
      const report = inFlight.report_id ? this.store.getReport(inFlight.report_id) : null;
      return { state: 'working', currentReportNumber: report?.number ?? null, queued, message: null };
    }
    if (gate.open === false) {
      return { state: gate.reason === 'cap' ? 'held' : 'paused', currentReportNumber: null, queued, message: gate.message };
    }
    if (this.developerUnreachable) return { state: 'unavailable', currentReportNumber: null, queued, message: null };
    if (gate.open === 'light' && queued > 0) return { state: 'held', currentReportNumber: null, queued, message: gate.message };
    return { state: 'idle', currentReportNumber: null, queued, message: null };
  }

  // ---------------------------------------------------------------------------------------------
  // The queue
  // ---------------------------------------------------------------------------------------------

  /** Every enabled outstanding change, in the order they were made. */
  enabledBranches(alsoChangeId?: string): EnabledBranch[] {
    const out: EnabledBranch[] = [];
    const held = this.heldChanges();
    for (const c of this.store.listChanges()) {
      if (!c.branch || !c.head_sha || c.disabled_at) continue;
      // Held out: a change the improved version did not keep running with, until it is corrected,
      // or one of several new changes that are being tried one at a time (see `BisectPlan`)
      if (held.has(c.id) && c.id !== alsoChangeId) continue;
      const outstanding = OUTSTANDING_CHANGE_STATES.includes(c.state) || (c.state === 'released' && !c.in_deployed);
      if (!outstanding) continue;
      // Slow lane: only a commit whose checks and review passed is in anyone's build. A newer
      // commit that is still being checked waits; the build keeps the last checked one.
      const sha = c.slow_lane ? c.verified_sha : c.head_sha;
      if (!sha) continue;
      const report = this.store.getReport(c.report_id);
      out.push({ changeId: c.id, branch: c.branch, sha, ...(report ? { reportNumber: report.number } : {}) });
    }
    return out;
  }

  // ---- changes held out of builds, and invitations held back ----

  /** Changes that no build may contain right now (see `enabledBranches`). */
  heldChanges(): Set<string> {
    return new Set(parseJson<string[]>(this.store.getFlag('held_changes'), []));
  }

  private setHeld(changeId: string, held: boolean): void {
    const now = this.heldChanges();
    if (held === now.has(changeId)) return;
    if (held) now.add(changeId);
    else now.delete(changeId);
    this.store.setFlag('held_changes', now.size > 0 ? JSON.stringify([...now]) : null);
  }

  /** Changes that are live but whose people were not invited yet: the move drill has not passed. */
  private uninvited(): string[] {
    return parseJson<string[]>(this.store.getFlag('invitations_held'), []);
  }

  private setUninvited(ids: string[]): void {
    this.store.setFlag('invitations_held', ids.length > 0 ? JSON.stringify([...new Set(ids)]) : null);
  }

  /**
   * Improvements were switched on again: the announcements held while they were off go out now,
   * unless they also wait for a move drill that passes.
   */
  async switchedOn(): Promise<void> {
    await this.serial(async () => {
      if (this.store.getFlag('drill_failed_build') !== null) return;
      const waiting = this.uninvited();
      this.setUninvited([]);
      for (const id of waiting) this.announceLive(id);
    });
    await this.pump();
  }

  /** True while invitations wait for a move drill that passes (shown to admins). */
  invitationsHeld(): boolean {
    return this.store.getFlag('drill_failed_build') !== null && this.uninvited().length > 0;
  }

  /** "This is live, come and try it": the thread, the invitation inside Halley and the email. */
  private announceLive(changeId: string): void {
    const change = this.store.getChange(changeId);
    const report = change ? this.store.getReport(change.report_id) : null;
    if (!change || !report || !change.live_at || !VISIBLE_CHANGE_STATES.includes(change.state) || change.state === 'released') return;
    if (this.store.getSwitchedOff()) {
      // Nobody can try it while improvements are switched off: announced when they are on again
      this.setUninvited([...this.uninvited(), change.id]);
      return;
    }
    this.system(report.id, TEXT.live);
    for (const email of this.store.audienceOf(report)) this.store.invite(email, report.id, change.id);
    this.background('ready email', () => this.deps.emails.readyToTry(report));
  }

  private openItems(exceptReportId: string): DeveloperOpenItem[] {
    const items: DeveloperOpenItem[] = [];
    const changes = new Map(this.store.listChanges().map((c) => [c.report_id, c]));
    for (const r of this.store.listReports()) {
      if (r.id === exceptReportId) continue;
      const change = changes.get(r.id);
      if (change && VISIBLE_CHANGE_STATES.includes(change.state)) {
        items.push({ id: r.id, number: r.number, title: r.title, summary: change.summary, state: 'change' });
      } else if (!TERMINAL_REPORT_STATUSES.includes(r.status)) {
        items.push({ id: r.id, number: r.number, title: r.title, summary: r.body.slice(0, 400), state: 'report' });
      }
    }
    return items.slice(0, 100);
  }

  /** The job as the developer expects it (`POST /jobs`). Null when the job no longer makes sense. */
  buildRequest(job: JobRecord): DeveloperJobRequestInput | null {
    const payload = parseJson<JobPayload>(job.payload_json, {});
    const base = {
      id: job.id,
      type: job.type,
      // A rebuild that tries one change of a refused build adds exactly that change to what runs
      enabledBranches: this.enabledBranches(job.type === 'rebuild' ? payload.bisect?.candidates[payload.bisect.index] : undefined),
      ...(this.deps.config.deployedCommit ? { deployedCommit: this.deps.config.deployedCommit } : {}),
    };
    if (job.type === 'rebuild') return base;
    const report = job.report_id ? this.store.getReport(job.report_id) : null;
    if (!report) return null;
    const change = job.type === 'triage' ? null : this.store.ensureChange(report.id);
    if ((job.type === 'repair' || job.type === 'checks') && !change?.branch) return null;
    const attachments = parseJson<Array<{ kind: string; label: string; ref: string; source?: string }>>(report.attachments_json, []);
    const thread = this.store.listMessages(report.id).map((m) => ({ author: m.author, kind: m.kind, body: m.body, createdAt: m.created_at }));
    // Screen captures go to the developer that changes the code (it fetches them with its token
    // and shows them to its model); triage and the checks do not need them
    const captures: DeveloperJobAttachment[] = [];
    if (job.type === 'work' || job.type === 'repair') {
      for (const a of attachments) {
        const upload = a.kind === 'screen_capture' ? this.store.getUpload(a.ref) : null;
        const mime = DeveloperJobAttachmentSchema.shape.mimeType.safeParse(upload?.mime);
        if (upload && upload.report_id === report.id && mime.success && captures.length < 4) {
          captures.push({ id: upload.id, kind: 'screen_capture', mimeType: mime.data });
        }
      }
      if (captures.length > 0 && attachments.some((a) => a.kind === 'screen_capture' && a.source === 'file')) {
        // The developer's model must not read a photo or an older picture as "the screen right now"
        thread.unshift({
          author: 'system',
          kind: 'status',
          body: 'The attached picture was chosen by the reporter from their own files. It is not a capture of the screen taken by Halley.',
          createdAt: report.created_at,
        });
      }
    } else if (attachments.some((a) => a.kind === 'screen_capture')) {
      thread.unshift({
        author: 'system',
        kind: 'status',
        body: 'The reporter attached a screen capture. The developer will see it when it works on the report.',
        createdAt: report.created_at,
      });
    }
    return {
      ...base,
      report: { id: report.id, number: report.number, kind: report.kind, title: report.title, body: report.body },
      thread,
      ...(captures.length > 0 ? { attachments: captures } : {}),
      models: this.deps.models(),
      ...(change ? { change: { id: change.id, ...(change.branch ? { branch: change.branch } : {}), ...(change.head_sha ? { headSha: change.head_sha } : {}) } } : {}),
      ...(job.type === 'triage' ? { openItems: this.openItems(report.id) } : {}),
      ...(job.type === 'repair' ? { repair: payload.repair ?? { reason: 'checks' as const, detail: 'Please look at this change again.' } } : {}),
    };
  }

  private pick(queued: JobRecord[], gate: Gate): JobRecord | null {
    if (gate.open === false) return null;
    const rank = (j: JobRecord): number => {
      const p = JOB_PRIORITY[j.type] ?? 9;
      if (j.type !== 'work') return p;
      const report = j.report_id ? this.store.getReport(j.report_id) : null;
      return report?.kind === 'feature' ? p + 1 : p;
    };
    const allowed = gate.open === 'light' ? queued.filter((j) => j.type === 'triage' || j.type === 'rebuild') : queued;
    return [...allowed].sort((a, b) => rank(a) - rank(b) || a.seq - b.seq)[0] ?? null;
  }

  /** Posts "we will pick this up tomorrow morning" once a day on reports the cap keeps waiting. */
  private noteHeld(queued: JobRecord[]): void {
    const day = this.store.today();
    for (const job of queued) {
      if (!job.report_id || (job.type !== 'triage' && job.type !== 'work')) continue;
      const report = this.store.getReport(job.report_id);
      if (!report || report.hold_note_day === day) continue;
      this.system(report.id, TEXT.tomorrow);
      this.store.updateReport(report.id, { hold_note_day: day });
    }
  }

  /** Sends the next job when the developer is free and nothing holds the queue. */
  pump(): Promise<void> {
    return this.serial(() => this.pumpInner());
  }

  private async pumpInner(): Promise<void> {
    if (this.deps.level !== 'full') return;
    for (let guard = 0; guard < 20; guard++) {
      if (this.store.inFlightJob()) return;
      const queued = this.store.listJobs('queued');
      if (queued.length === 0) return;
      const gate = this.gate();
      if (gate.open === false && gate.reason === 'cap') {
        this.noteHeld(queued);
        this.noteCapReached();
      }
      const job = this.pick(queued, gate);
      if (!job) return;
      const request = this.buildRequest(job);
      if (!request) {
        this.store.updateJob(job.id, { status: 'cancelled', finished_at: this.store.nowIso() });
        continue;
      }
      if (job.type !== 'triage') {
        // Fresh base branch before the developer builds on it; a stale mirror still works
        await this.deps.mirror.ensure({ allowStale: true }).catch((err) => ignore(err, 'improvements: refreshing the code mirror failed'));
      }
      const result = await this.deps.developer.submit(request);
      this.developerUnreachable = result.status === 'unreachable';
      if (result.status === 'accepted' || (result.status === 'busy' && result.jobId === job.id)) {
        this.store.updateJob(job.id, { status: 'sent', sent_at: this.store.nowIso(), attempts: job.attempts + 1, missing_checks: 0 });
        if (job.report_id && (job.type === 'work' || job.type === 'repair')) {
          const report = this.store.getReport(job.report_id);
          if (report && (report.status === 'queued' || report.status === 'triage')) this.store.updateReport(report.id, { status: 'working' });
        }
        logger.info('improvements: job sent to the developer', { jobId: job.id, type: job.type });
        return;
      }
      if (result.status === 'invalid') {
        logger.error('improvements: the developer refused a job as invalid', { jobId: job.id, type: job.type, error: result.error });
        this.store.updateJob(job.id, { status: 'failed', finished_at: this.store.nowIso() });
        if (job.report_id) await this.giveUp(job, 'The job could not be handed to the developer.');
        continue;
      }
      // busy with something else, or unreachable: try again at the next tick
      logger.debug('improvements: the developer did not take the job', { jobId: job.id, result: result.status });
      return;
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Reports and what people do
  // ---------------------------------------------------------------------------------------------

  /**
   * An editor or admin asks the developer to try a report again after it gave up: the step that
   * failed (reading the report, or the work on it) starts over. Refused for a report that waits
   * for the maintainer for another reason (a change that is written, or not finished).
   */
  retryReport(reportId: string, user: Pick<UserDto, 'email' | 'name'>): Promise<{ ok: true } | { ok: false; reason: string }> {
    return this.serial(async () => {
      const report = this.store.getReport(reportId);
      if (!report || !this.store.canRetryReport(report)) {
        return { ok: false as const, reason: 'Only a report the developer could not finish can be tried again.' };
      }
      const last = this.store.lastJobOfReport(report.id);
      const work = last?.type === 'work';
      this.store.cancelQueuedJobs(report.id);
      this.enqueue({
        type: work ? 'work' : 'triage',
        reportId: report.id,
        ...(work && last ? { changeId: last.change_id, payload: parseJson<JobPayload>(last.payload_json, {}) } : {}),
      });
      this.store.updateReport(report.id, { status: work ? 'queued' : 'triage', progress_text: null });
      this.system(report.id, `${user.name} asked the developer to try this again.`);
      this.store.addAudit({
        actorEmail: user.email,
        action: 'report.retry',
        summary: `${user.name} asked the developer to try Report ${report.number} again (${work ? 'the work on it' : 'reading it'}).`,
        reportId: report.id,
      });
      await this.pumpInner();
      return { ok: true as const };
    });
  }

  /** A new report: triage at level `full`, an email to the admins at level `reports`. */
  fileReport(report: ReportRecord): Promise<void> {
    return this.serial(async () => {
      if (this.deps.level === 'full') {
        this.enqueue({ type: 'triage', reportId: report.id });
        this.store.updateReport(report.id, { status: 'triage' });
        await this.pumpInner();
      } else {
        this.background('new report email', () => this.deps.emails.newReport(report));
      }
    });
  }

  private isEditor(user: UserDto | null): boolean {
    return Boolean(user && !isContributorUser(user));
  }

  /**
   * A message on a report's thread. While a question is open it is the answer (from the reporter
   * or a follower, or for a choice between two requests from an editor) and the developer resumes.
   */
  postMessage(reportId: string, authorEmail: string, body: string): Promise<void> {
    return this.serial(async () => {
      const report = this.store.getReport(reportId);
      if (!report) return;
      const user = this.deps.db.getUserByEmail(authorEmail);
      const waiting = report.status === 'question' || (report.status === 'closed' && report.question_stage !== null);
      const mayAnswer = report.question_audience === 'editors' ? this.isEditor(user) : true;
      if (!waiting || !mayAnswer || this.deps.level !== 'full') {
        this.store.addMessage(report.id, `user:${authorEmail.toLowerCase()}`, 'message', body);
        return;
      }
      this.store.addMessage(report.id, `user:${authorEmail.toLowerCase()}`, 'answer', body);
      const stage = report.question_stage ?? 'triage';
      this.store.updateReport(report.id, {
        status: stage === 'work' ? 'queued' : 'triage',
        question_stage: null,
        question_audience: null,
        question_asked_at: null,
      });
      this.enqueue({ type: stage === 'work' ? 'work' : 'triage', reportId: report.id });
      await this.pumpInner();
    });
  }

  /** "Is your problem fixed?" */
  feedback(reportId: string, authorEmail: string, fixed: boolean, note: string | undefined): Promise<void> {
    return this.serial(async () => {
      const report = this.store.getReport(reportId);
      if (!report) return;
      this.store.updateReport(report.id, { feedback: fixed ? 'fixed' : 'not_quite' });
      if (fixed) {
        this.system(report.id, `${this.name(authorEmail)} says this is fixed.`);
        return;
      }
      if (note) this.store.addMessage(report.id, `user:${authorEmail.toLowerCase()}`, 'message', note);
      this.system(report.id, `${this.name(authorEmail)} says this is not quite fixed yet.`);
      const change = this.store.getChangeByReport(report.id);
      if (change && OUTSTANDING_CHANGE_STATES.includes(change.state) && this.deps.level === 'full') {
        this.startRework(change, report, `The person who reported this says it is not quite fixed yet.${note ? ` They wrote: ${note}` : ''}`);
        await this.pumpInner();
      }
    });
  }

  closeReport(reportId: string, actorEmail: string): Promise<void> {
    return this.serial(async () => {
      const report = this.store.getReport(reportId);
      if (!report || TERMINAL_REPORT_STATUSES.includes(report.status)) return;
      this.store.cancelQueuedJobs(report.id);
      const inFlight = this.store.inFlightJob();
      if (inFlight?.report_id === report.id && (inFlight.type === 'triage' || inFlight.type === 'work')) {
        await this.deps.developer.cancel(inFlight.id);
      }
      this.store.updateReport(report.id, { status: 'closed', question_stage: null, question_audience: null, question_asked_at: null });
      this.system(report.id, `${this.name(actorEmail)} closed this report.`);
      this.store.addAudit({ actorEmail, action: 'report.close', summary: `${this.name(actorEmail)} closed Report ${report.number}.`, reportId: report.id });
    });
  }

  /** Turning a change off or back on: logged with the person's name, told to the thread, then a rebuild. */
  setChangeEnabled(changeId: string, enabled: boolean, actorEmail: string): Promise<ChangeRecord | null> {
    return this.serial(async () => {
      const change = this.store.getChange(changeId);
      const report = change ? this.store.getReport(change.report_id) : null;
      if (!change || !report) return null;
      if (enabled === !change.disabled_at) return change;
      const who = this.name(actorEmail);
      this.store.updateChange(change.id, enabled ? { disabled_at: null, disabled_by: null } : { disabled_at: this.store.nowIso(), disabled_by: actorEmail.toLowerCase() });
      this.system(report.id, enabled ? `${who} turned this change back on.` : `${who} turned this change off.`);
      this.store.addAudit({
        actorEmail,
        action: enabled ? 'change.on' : 'change.off',
        summary: `${who} turned the change for Report ${report.number} ${enabled ? 'back on' : 'off'}.`,
        reportId: report.id,
      });
      this.queueRebuild(enabled ? 'change turned on' : 'change turned off');
      this.background('pr text', () => this.deps.prs.refresh(change.id));
      await this.pumpInner();
      return this.store.getChange(change.id);
    });
  }

  private startRework(change: ChangeRecord, report: ReportRecord, detail: string): void {
    this.store.updateChange(change.id, { state: 'reworking', repair_attempts: 0 });
    this.store.updateReport(report.id, { status: 'reworking' });
    this.system(report.id, TEXT.reworking);
    this.enqueue({ type: 'repair', reportId: report.id, changeId: change.id, payload: { repair: { reason: 'maintainer', detail } } });
  }

  /** An editor asks for changes; the feature stays on the improved version meanwhile. */
  requestRework(changeId: string, actorEmail: string, note: string): Promise<ChangeRecord | null> {
    return this.serial(async () => {
      const change = this.store.getChange(changeId);
      const report = change ? this.store.getReport(change.report_id) : null;
      if (!change || !report || !OUTSTANDING_CHANGE_STATES.includes(change.state)) return null;
      this.store.addMessage(report.id, `user:${actorEmail.toLowerCase()}`, 'message', note);
      this.store.addAudit({ actorEmail, action: 'change.rework', summary: `${this.name(actorEmail)} asked for Report ${report.number} to be reworked.`, reportId: report.id });
      this.startRework(change, report, note);
      await this.pumpInner();
      return this.store.getChange(change.id);
    });
  }

  /** After the pause, the cap or the settings changed. */
  settingsChanged(): Promise<void> {
    return this.pump();
  }

  // ---------------------------------------------------------------------------------------------
  // Developer events
  // ---------------------------------------------------------------------------------------------

  /**
   * Handles one developer event, idempotently: an event of a finished job, or one this job
   * already had (other than progress and questions), changes nothing. Returns `unknown_job` for a
   * job this control plane never queued.
   */
  handleEvent(raw: unknown): Promise<'ok' | 'invalid' | 'unknown_job'> {
    const parsed = DeveloperEventSchema.safeParse(raw);
    if (!parsed.success) return Promise.resolve('invalid');
    const event = parsed.data;
    return this.serial(async () => {
      const job = this.store.getJob(event.jobId);
      if (!job) return 'unknown_job';
      if (job.status !== 'sent' && job.status !== 'queued') return 'ok';
      // The developer took the job although its answer to `POST /jobs` never arrived
      if (job.status === 'queued') this.store.updateJob(job.id, { status: 'sent', sent_at: this.store.nowIso(), attempts: job.attempts + 1 });
      const seen = parseJson<string[]>(job.events_json, []);
      const repeatable = event.type === 'progress' || event.type === 'question';
      if (!repeatable && seen.includes(event.type)) return 'ok';
      await this.apply(job, event);
      if (!repeatable) this.store.updateJob(job.id, { events_json: JSON.stringify([...seen, event.type]) });
      if (event.type === 'job_done' || event.type === 'job_failed') await this.pumpInner();
      return 'ok';
    });
  }

  private async apply(job: JobRecord, event: DeveloperEvent): Promise<void> {
    const report = job.report_id ? this.store.getReport(job.report_id) : null;
    switch (event.type) {
      case 'progress':
        if (report) this.store.updateReport(report.id, { progress_text: event.message.slice(0, 300) });
        return;
      case 'question':
        if (report && this.store.lastQuestion(report.id)?.body !== event.message) {
          this.ask(report, event.message, job.type === 'triage' ? 'triage' : 'work');
        }
        return;
      case 'triage_result':
        if (report) this.onTriage(job, report, event);
        return;
      case 'change_built':
        if (report) this.onChangeBuilt(report, event);
        return;
      case 'build_live':
        await this.onBuildLive(job, event);
        return;
      case 'build_frozen':
        this.onBuildFrozen(job, report, event.reason);
        return;
      case 'checks_result': {
        const change = job.change_id ? this.store.getChange(job.change_id) : report ? this.store.getChangeByReport(report.id) : null;
        if (!change) return;
        const checks: ChecksOutcome = { passed: event.passed, steps: event.steps, headSha: change.head_sha };
        this.store.updateChange(change.id, { checks_json: JSON.stringify(checks) });
        await this.evaluate(change.id);
        this.background('pr text', () => this.deps.prs.refresh(change.id));
        return;
      }
      case 'job_failed':
        await this.onJobFailed(job, report, event);
        return;
      case 'job_done':
        this.store.updateJob(job.id, { status: 'done', finished_at: this.store.nowIso() });
        if (report) this.store.updateReport(report.id, { progress_text: null });
        return;
    }
  }

  /** The developer's question: the report waits; the reporter is emailed a link to answer without opening a draft. */
  private ask(report: ReportRecord, message: string, stage: 'triage' | 'work'): void {
    this.store.addMessage(report.id, 'developer', 'question', message);
    this.store.updateReport(report.id, {
      status: 'question',
      question_stage: stage,
      question_audience: 'all',
      question_asked_at: this.store.nowIso(),
      progress_text: null,
    });
    const links = new Map<string, string>();
    for (const email of this.store.audienceOf(report)) {
      const token = this.store.createAnswerToken(report.id, email, ANSWER_LINK_TTL_MS);
      links.set(email, `${this.deps.config.publicUrl}/?improvementAnswer=${token}`);
    }
    this.background('question email', () => this.deps.emails.question(report, message, links));
  }

  private needsMaintainer(report: ReportRecord, developerMessage: string, plain: string): void {
    if (developerMessage.trim()) this.store.addMessage(report.id, 'developer', 'message', developerMessage);
    this.system(report.id, plain);
    this.store.cancelQueuedJobs(report.id);
    this.store.updateReport(report.id, { status: 'needs_maintainer', progress_text: null });
    this.store.addAudit({ action: 'report.needs_maintainer', summary: `Report ${report.number} needs the maintainer.`, reportId: report.id });
    const fresh = this.store.getReport(report.id) ?? report;
    this.background('needs maintainer email', () => this.deps.emails.needsMaintainer(fresh, developerMessage || plain));
  }

  private onTriage(job: JobRecord, report: ReportRecord, event: Extract<DeveloperEvent, { type: 'triage_result' }>): void {
    let outcome = event.outcome;
    const other = event.duplicateOf ? this.store.getReport(event.duplicateOf) : null;
    if ((outcome === 'duplicate' || outcome === 'contradicts') && (!other || other.id === report.id)) outcome = 'ready';
    this.store.updateReport(report.id, { triage_outcome: outcome, progress_text: null });
    switch (outcome) {
      case 'ready':
        this.store.addMessage(report.id, 'developer', 'message', event.message);
        this.store.updateReport(report.id, { status: 'queued' });
        this.enqueue({ type: 'work', reportId: report.id });
        return;
      case 'duplicate': {
        this.store.addMessage(report.id, 'developer', 'message', event.message);
        this.store.updateReport(report.id, { status: 'closed', duplicate_of: other!.id });
        this.system(report.id, `This was joined to Report ${other!.number}. You will hear about it there.`);
        for (const email of this.store.audienceOf(report)) {
          if (email !== other!.reporter_email) this.store.addFollower(other!.id, email);
        }
        this.system(other!.id, `Report ${report.number} asks for the same thing and was joined to this one.`);
        const change = this.store.getChangeByReport(other!.id);
        // (While that change's invitations are held back, these people are invited with everyone else)
        if (change?.live_at && VISIBLE_CHANGE_STATES.includes(change.state) && !this.uninvited().includes(change.id)) {
          for (const email of this.store.audienceOf(report)) this.store.invite(email, other!.id, change.id);
        }
        return;
      }
      case 'cannot_reproduce':
        this.ask(report, event.message, job.type === 'triage' ? 'triage' : 'work');
        return;
      case 'site_content':
        this.store.addMessage(report.id, 'developer', 'message', event.message);
        this.system(report.id, report.session_id ? TEXT.siteContent : TEXT.siteContentNoDraft);
        this.store.updateReport(report.id, { status: 'closed' });
        return;
      case 'needs_control_plane':
        this.needsMaintainer(report, event.message, TEXT.notToday);
        return;
      case 'contradicts':
      {
        // "Already live" only when it is: the other report may still be waiting its turn
        const otherChange = this.store.getChangeByReport(other!.id);
        const otherIsLive = Boolean(otherChange?.live_at && VISIBLE_CHANGE_STATES.includes(otherChange.state));
        this.store.addMessage(
          report.id,
          'developer',
          'question',
          `${event.message}\n\nThis goes against Report ${other!.number} ("${other!.title}"), ${otherIsLive ? 'which is already live' : 'which someone else asked for'}. Editors: which one should ${otherIsLive ? 'stay' : 'be done'}? Answer here.`,
          'editors',
        );
        this.system(report.id, otherIsLive ? TEXT.contradicts : TEXT.contradictsOpen);
        this.store.updateReport(report.id, {
          status: 'question',
          question_stage: 'triage',
          question_audience: 'editors',
          question_asked_at: this.store.nowIso(),
        });
        return;
      }
    }
  }

  private onChangeBuilt(report: ReportRecord, event: Extract<DeveloperEvent, { type: 'change_built' }>): void {
    const before = this.store.ensureChange(report.id);
    const headChanged = before.head_sha !== event.headSha;
    // A corrected change that is already live stays as it is shown; anything else is being built
    const keepState = (['live', 'checking', 'reworking'] as ChangeState[]).includes(before.state);
    const state: ChangeState = event.blocked ? 'blocked' : before.state === 'ready' ? 'checking' : keepState ? before.state : 'building';
    const change = this.store.updateChange(before.id, {
      branch: event.branch,
      head_sha: event.headSha,
      summary: event.summary,
      problem: event.problem ?? before.problem,
      files_json: JSON.stringify(event.files),
      changed_tests_json: JSON.stringify(event.changedTests ?? []),
      slow_lane: event.slowLane ? 1 : 0,
      blocked_json: event.blocked ? JSON.stringify(event.blocked satisfies BlockedInfo) : null,
      state,
      ...(headChanged ? { checks_json: null, reviewer_json: null } : {}),
    });
    // A corrected change may be built again; an unchanged one stays held
    if (headChanged) this.setHeld(change.id, false);
    if (event.blocked) {
      // As `needs_control_plane`, but the branch is kept and becomes a pull request for the maintainer
      this.needsMaintainer(report, event.summary, TEXT.blocked);
      this.publish(change.id);
      return;
    }
    this.publish(change.id);
    if (change.slow_lane) this.review(change.id);
  }

  /** Privacy scan, then the pull request. Private text found: nothing is pushed and the developer is asked to redo it. */
  private publish(changeId: string): void {
    this.background('publish pull request', async () => {
      const change = this.store.getChange(changeId);
      const report = change ? this.store.getReport(change.report_id) : null;
      if (!change || !report) return;
      const outcome = await this.deps.prs.publish(change, report);
      if (outcome.status === 'published') return;
      if (outcome.status === 'missing') {
        logger.warn('improvements: the pull request could not be opened', { report: report.number, reason: outcome.reason });
        return;
      }
      await this.serial(async () => {
        const fresh = this.store.getChange(changeId);
        if (!fresh || fresh.head_sha !== change.head_sha) return;
        this.store.addAudit({
          action: 'privacy.blocked',
          summary: `The change for Report ${report.number} was not sent to GitHub: it contained private text (${outcome.scan.findings.length} place${outcome.scan.findings.length === 1 ? '' : 's'}).`,
          reportId: report.id,
          detail: { kinds: [...new Set(outcome.scan.findings.map((f) => f.kind))], where: [...new Set(outcome.scan.findings.map((f) => f.where))] },
        });
        if (fresh.state === 'blocked') return;
        await this.requestRepair(fresh, 'reviewer', privacyRepairDetail(outcome.scan), 'It could not be prepared for sharing without including private details.');
        await this.pumpInner();
      });
    });
  }

  /** The reviewer, in the background; its verdict is stored and then weighed with the checks. */
  private review(changeId: string): void {
    this.background('reviewer', async () => {
      const change = this.store.getChange(changeId);
      const report = change ? this.store.getReport(change.report_id) : null;
      if (!change || !report || !change.head_sha) return;
      const diff = await this.deps.mirror.diff(change.head_sha).catch((err) => {
        ignore(err, 'improvements: reading the diff for the reviewer failed', { changeId });
        return null;
      });
      const result =
        diff === null
          ? { ok: true, concerns: [], unavailable: 'The change could not be read from the code mirror.' }
          : await runReviewer(
              {
                reportNumber: report.number,
                kind: report.kind,
                reportTitle: report.title,
                reportBody: report.body,
                problem: change.problem,
                summary: change.summary,
                diff,
                changedTests: parseJson<string[]>(change.changed_tests_json, []),
              },
              this.deps.reviewer,
              (spend) =>
                this.store.recordSpend({
                  reportId: report.id,
                  purpose: 'developer-review',
                  provider: spend.provider,
                  model: spend.model,
                  costUsd: spend.costUsd,
                  inputTokens: spend.inputTokens,
                  outputTokens: spend.outputTokens,
                }),
            );
      await this.serial(async () => {
        const fresh = this.store.getChange(changeId);
        // A newer commit arrived while the reviewer read the old one: that verdict is void
        if (!fresh || fresh.head_sha !== change.head_sha) return;
        const verdict: ReviewerVerdict = { ...result, headSha: change.head_sha };
        this.store.updateChange(changeId, { reviewer_json: JSON.stringify(verdict) });
        await this.evaluate(changeId);
        await this.pumpInner();
      });
      await this.deps.prs.refresh(changeId).catch((err) => ignore(err, 'improvements: updating the pull request text failed', { changeId }));
    });
  }

  /**
   * Weighs the checks and the reviewer's verdict for the change's current commit. A failure of
   * either asks for a repair at once; a pass needs both, and the change to be live.
   */
  private async evaluate(changeId: string): Promise<void> {
    const change = this.store.getChange(changeId);
    const report = change ? this.store.getReport(change.report_id) : null;
    if (!change || !report) return;
    if (!(['building', 'live', 'checking', 'reworking'] as ChangeState[]).includes(change.state)) return;
    const checks = parseJson<ChecksOutcome | null>(change.checks_json, null);
    const reviewer = parseJson<ReviewerVerdict | null>(change.reviewer_json, null);
    const checksNow = checks && checks.headSha === change.head_sha ? checks : null;
    const reviewNow = reviewer && reviewer.headSha === change.head_sha ? reviewer : null;
    if (checksNow && !checksNow.passed) {
      const failed = checksNow.steps.find((s) => !s.ok);
      await this.requestRepair(
        change,
        'checks',
        `The step "${failed?.name ?? 'checks'}" did not pass.\n\n${failed?.detail ?? ''}`.trim(),
        'The full checks kept finding problems with it.',
      );
      return;
    }
    if (reviewNow && !reviewNow.ok) {
      await this.requestRepair(
        change,
        'reviewer',
        `The reviewer has concerns:\n${reviewNow.concerns.map((c) => `- ${c}`).join('\n')}`,
        'A second look kept finding problems with it.',
      );
      return;
    }
    if (!checksNow || !reviewNow) return;
    if (change.slow_lane && change.verified_sha !== change.head_sha) {
      // Slow lane: this commit passed both, so now (and only now) it may be built and go live
      this.store.updateChange(change.id, { verified_sha: change.head_sha });
      this.queueRebuild('slow-lane change checked');
      return;
    }
    if (!change.live_at || change.state === 'building') return;
    this.store.updateChange(change.id, { state: 'ready' });
    this.store.updateReport(report.id, { status: 'ready' });
    this.system(report.id, TEXT.ready);
    this.background('mark pull request ready', () => this.deps.prs.markReady(change.id));
  }

  /**
   * Asks the developer to correct a change. Checks, reviewer and conflict repairs count toward
   * the two attempts; after those the change is taken off the improved version.
   */
  private async requestRepair(
    change: ChangeRecord,
    reason: 'checks' | 'reviewer' | 'conflict',
    detail: string,
    removalReason: string,
  ): Promise<void> {
    const report = this.store.getReport(change.report_id);
    if (!report) return;
    if (this.pendingJob((j) => j.type === 'repair' && j.report_id === report.id)) return;
    if (change.repair_attempts >= MAX_REPAIR_ATTEMPTS) {
      await this.remove(change, report, removalReason);
      return;
    }
    this.store.updateChange(change.id, { repair_attempts: change.repair_attempts + 1 });
    if (change.live_at) this.system(report.id, TEXT.fixing);
    this.enqueue({ type: 'repair', reportId: report.id, changeId: change.id, payload: { repair: { reason, detail: detail.slice(0, 12_000) } } });
  }

  /** Takes a change off the improved version. The people using it are emailed first, with the reason. */
  private async remove(change: ChangeRecord, report: ReportRecord, reason: string): Promise<void> {
    if (change.state === 'withdrawn') return;
    const wasLive = Boolean(change.live_at);
    if (wasLive) await this.deps.emails.beforeRemoval(report, reason);
    this.store.updateChange(change.id, { state: 'withdrawn' });
    this.setHeld(change.id, false);
    this.setUninvited(this.uninvited().filter((id) => id !== change.id));
    this.store.updateReport(report.id, { status: 'withdrawn', progress_text: null });
    this.system(
      report.id,
      wasLive
        ? `This change has been taken off the improved version. Why: ${reason} The report stays here, and you will hear from us when there is a new version to try.`
        : `This change did not make it to the improved version. Why: ${reason} The report stays here.`,
    );
    this.store.addAudit({ action: 'change.removed', summary: `The change for Report ${report.number} was taken off the improved version: ${reason}`, reportId: report.id });
    this.store.cancelQueuedJobs(report.id);
    this.queueRebuild('change removed');
    this.background('removal follow-up', async () => {
      await this.deps.emails.changeRemoved(report, reason);
      await this.deps.prs.refresh(change.id);
    });
  }

  private async onBuildLive(job: JobRecord, event: Extract<DeveloperEvent, { type: 'build_live' }>): Promise<void> {
    this.store.recordCurrentBuild(event.buildId, event.commit, event.changes);
    this.store.setFrozen(null);
    const probe = this.deps.canaryBuildState;
    if (!probe) {
      await this.onBuildAdopted(job, event, false);
      return;
    }
    // The developer handed the build over; it is live once the improved version runs it. The
    // launcher needs a moment to switch, and returns to the last good build if the new one fails.
    this.background('improved version takes the build', async () => {
      const deadline = this.deps.clock.now() + CANARY_ADOPTION_TIMEOUT_MS;
      let outcome: 'running' | 'failed' | 'pending' = 'pending';
      for (;;) {
        outcome = await probe(event.buildId).catch((err) => {
          ignore(err, 'improvements: reading the state of the improved version failed', { buildId: event.buildId });
          return 'pending' as const;
        });
        if (outcome !== 'pending' || this.deps.clock.now() >= deadline) break;
        await this.deps.clock.sleep(CANARY_ADOPTION_POLL_MS);
      }
      await this.serial(async () => {
        if (outcome === 'failed') await this.onBuildRejected(job, event);
        else {
          if (outcome === 'pending') {
            logger.warn('improvements: the improved version did not report the new build in time; assuming it runs', { buildId: event.buildId });
          }
          await this.onBuildAdopted(job, event, outcome === 'running');
        }
        await this.pumpInner();
      });
    });
  }

  /** The improved version runs the build: its changes are live, the drill and the checks start. */
  private async onBuildAdopted(job: JobRecord, event: Extract<DeveloperEvent, { type: 'build_live' }>, drill: boolean): Promise<void> {
    // What the improved version is known to run: the yardstick when a later build is refused
    this.store.setFlag('good_build_changes', JSON.stringify(event.changes));
    const wentLive: ChangeRecord[] = [];
    const firstTime: string[] = [];
    for (const id of event.changes) {
      const change = this.store.getChange(id);
      const report = change ? this.store.getReport(change.report_id) : null;
      if (!change || !report || change.state !== 'building') continue;
      const first = !change.live_at;
      wentLive.push(this.store.updateChange(change.id, { state: 'live', ...(first ? { live_at: this.store.nowIso() } : {}) }));
      this.store.updateReport(report.id, { status: 'live', progress_text: null });
      if (first) firstTime.push(change.id);
      this.background('pr text', () => this.deps.prs.refresh(change.id));
    }
    if (this.deps.moveDrill && drill) {
      // People are invited once a test draft has made the trip to the improved version and back
      // on this build: an invitation to a version drafts cannot be moved to or from helps nobody.
      this.setUninvited([...this.uninvited(), ...firstTime]);
      const run = this.deps.moveDrill;
      this.background('move drill', async () => {
        const result = await run(event.buildId);
        await this.serial(async () => this.onDrillResult(event.buildId, result));
      });
    } else {
      for (const id of firstTime) this.announceLive(id);
    }
    // Slow lane: checks and review passed before the build; going live completes the change
    for (const change of wentLive) if (change.slow_lane) await this.evaluate(change.id);
    const plan = parseJson<JobPayload>(job.payload_json, {}).bisect;
    if (job.type === 'rebuild' && plan) {
      // The change this build added runs: it is cleared, checked like any new change, and the next one is tried
      const cleared = plan.candidates[plan.index];
      if (cleared) {
        this.setHeld(cleared, false);
        this.startChecks(cleared, event.changes);
      }
      this.continueBisect(plan, plan.index + 1);
      return;
    }
    // Background checks for the change this job was about
    if (job.type !== 'work' && job.type !== 'repair') return;
    const own = job.change_id ? this.store.getChange(job.change_id) : job.report_id ? this.store.getChangeByReport(job.report_id) : null;
    if (own) this.startChecks(own.id, event.changes);
  }

  /** The full checks and the reviewer for a change that has just gone live in a build. */
  private startChecks(changeId: string, inBuild: string[]): void {
    const own = this.store.getChange(changeId);
    if (!own || !inBuild.includes(own.id) || own.slow_lane) return;
    if (own.state === 'live') {
      this.store.updateChange(own.id, { state: 'checking' });
      this.store.updateReport(own.report_id, { status: 'checking' });
    }
    this.enqueue({ type: 'checks', reportId: own.report_id, changeId: own.id });
    this.review(own.id);
  }

  /**
   * The move drill of a build ended. Passed: everyone whose change went live is invited now.
   * Failed: the invitations stay held (people already on the improved version keep working; a
   * draft could not be moved there or back), and the admins are told once per build.
   */
  private onDrillResult(buildId: string, result: MoveDrillResult): void {
    const failed = result.steps.find((s) => !s.ok);
    this.store.addAudit({
      action: result.ok ? 'drill.passed' : 'drill.failed',
      summary: result.ok
        ? `A test draft was moved to the improved version and back on build ${buildId}.`
        : `Moving a test draft to the improved version and back did not work on build ${buildId} (step "${failed?.name ?? 'drill'}"). Invitations are held back until it works.`,
      detail: { buildId, steps: result.steps },
    });
    if (result.ok) {
      this.store.setFlag('drill_failed_build', null);
      const waiting = this.uninvited();
      this.setUninvited([]);
      for (const id of waiting) this.announceLive(id);
      return;
    }
    logger.error('improvements: the move drill did not pass', { buildId, steps: result.steps });
    if (this.store.getFlag('drill_failed_build') === buildId) return;
    this.store.setFlag('drill_failed_build', buildId);
    this.background('drill failed email', () => this.deps.emails.moveDrillFailed(failed?.name ?? 'drill', failed?.detail ?? ''));
  }

  /**
   * The launcher gave up on the build (its supervisor did not become healthy, or kept exiting)
   * and the improved version is back on an earlier build. Nothing of this build went live.
   *
   * Who is to blame? Everything in the build that the improved version has not run before: the
   * change the job was about and every other change that was not in the last build it kept. With
   * one such change it goes back to the developer. With several, nobody is blamed yet: each is
   * built on top of what runs, one at a time (`BisectPlan`), and only one whose own build is
   * refused goes back to the developer.
   */
  private async onBuildRejected(job: JobRecord, event: Extract<DeveloperEvent, { type: 'build_live' }>): Promise<void> {
    this.store.setBuildStatus(event.buildId, 'rolled_back');
    this.store.addAudit({
      action: 'canary.build_rejected',
      summary: `The improved version did not keep running with build ${event.buildId} and went back to the build before it.`,
      reportId: job.report_id,
      detail: { buildId: event.buildId, changes: event.changes },
    });
    const plan = parseJson<JobPayload>(job.payload_json, {}).bisect;
    if (job.type === 'rebuild' && plan) {
      // Everything else in this build is known to run: the one change it added is the cause
      const culprit = plan.candidates[plan.index];
      if (culprit) await this.blameForRefusedBuild(culprit);
      this.continueBisect({ ...plan, culprits: culprit ? [...plan.culprits, culprit] : plan.culprits }, plan.index + 1);
      return;
    }
    const good = new Set(parseJson<string[]>(this.store.getFlag('good_build_changes'), []));
    const own =
      job.type === 'work' || job.type === 'repair'
        ? job.change_id
          ? this.store.getChange(job.change_id)
          : job.report_id
            ? this.store.getChangeByReport(job.report_id)
            : null
        : null;
    const candidates = event.changes
      .map((id) => this.store.getChange(id))
      .filter((c): c is ChangeRecord => c !== null && OUTSTANDING_CHANGE_STATES.includes(c.state) && !c.disabled_at)
      // The job's own change is new even when an earlier commit of it ran before (a repair)
      .filter((c) => c.id === own?.id || !good.has(c.id))
      .sort((a, b) => a.created_at.localeCompare(b.created_at));
    if (candidates.length === 0) return;
    if (candidates.length === 1) {
      await this.blameForRefusedBuild(candidates[0]!.id);
      return;
    }
    for (const c of candidates) this.setHeld(c.id, true);
    this.store.addAudit({
      action: 'canary.bisect_started',
      summary: `Build ${event.buildId} held ${candidates.length} new changes. Each is now tried by itself to find the one the improved version does not run with.`,
      detail: { buildId: event.buildId, candidates: candidates.map((c) => c.id) },
    });
    this.continueBisect({ rejectedBuildId: event.buildId, candidates: candidates.map((c) => c.id), index: 0, culprits: [] }, 0);
  }

  /** Queues the build that tries candidate `index`, skipping ones that are gone; or ends the search. */
  private continueBisect(plan: BisectPlan, index: number): void {
    for (let i = index; i < plan.candidates.length; i++) {
      const c = this.store.getChange(plan.candidates[i]!);
      if (c && c.head_sha && !c.disabled_at && OUTSTANDING_CHANGE_STATES.includes(c.state)) {
        // Not through `enqueue`: an ordinary rebuild may be waiting too, and both are needed
        this.store.enqueueJob({ type: 'rebuild', payload: { why: 'trying one change of a refused build', bisect: { ...plan, index: i } } });
        return;
      }
      // Turned off or taken back meanwhile: nothing to try, and nothing to keep out any more
      if (c && !plan.culprits.includes(c.id)) this.setHeld(c.id, false);
    }
    const numbers = plan.culprits
      .map((id) => this.store.getChange(id))
      .map((c) => (c ? this.store.getReport(c.report_id)?.number : undefined))
      .filter((n): n is number => n !== undefined);
    this.store.addAudit({
      action: 'canary.bisect_done',
      summary:
        numbers.length > 0
          ? `The improved version does not run with the change${numbers.length === 1 ? '' : 's'} for Report ${numbers.join(', ')}. ${numbers.length === 1 ? 'It was' : 'They were'} given back to the developer; the other changes of build ${plan.rejectedBuildId} are live.`
          : `Each change of build ${plan.rejectedBuildId} runs by itself and together with the ones before it; all of them are live now.`,
      detail: { buildId: plan.rejectedBuildId, culprits: plan.culprits },
    });
  }

  /** A change the improved version did not keep running with: kept out of builds and given back to the developer. */
  private async blameForRefusedBuild(changeId: string, reason: 'checks' | 'conflict' = 'checks'): Promise<void> {
    const change = this.store.getChange(changeId);
    const report = change ? this.store.getReport(change.report_id) : null;
    if (!change || !report || !OUTSTANDING_CHANGE_STATES.includes(change.state)) return;
    this.setHeld(change.id, true);
    // Slow lane: the commit that was checked is the one that does not run; nothing of it is built until a new one is checked
    if (change.slow_lane) this.store.updateChange(change.id, { verified_sha: null });
    const attemptsBefore = change.repair_attempts;
    if (reason === 'conflict') {
      await this.requestRepair(
        change,
        'conflict',
        'This change could not be built together with the other changes on the improved version. Bring it in line with them.',
        'It could not be combined with the other changes.',
      );
    } else {
      await this.requestRepair(
        change,
        'checks',
        'With this change in place the workspaces supervisor of the improved version did not stay up: it passed the trial run, but once it was put in place it did not become healthy or kept exiting, so the improved version went back to the build before it. Look at what the change does when the supervisor starts.',
        'The improved version did not keep running with it.',
      );
    }
    const after = this.store.getChange(change.id);
    if (after && !after.live_at && after.repair_attempts > attemptsBefore) this.system(report.id, TEXT.notYet);
  }

  private onBuildFrozen(job: JobRecord, report: ReportRecord | null, reason: string): void {
    const plan = parseJson<JobPayload>(job.payload_json, {}).bisect;
    if (plan) {
      // Nothing can be tried until Halley is updated: the search ends, and the changes that were
      // not tried are no longer kept out (the build after the update holds them again)
      for (const id of plan.candidates.slice(plan.index)) if (!plan.culprits.includes(id)) this.setHeld(id, false);
    }
    const existing = this.store.getFrozen();
    if (!existing) {
      this.store.setFrozen({ reason, since: this.store.nowIso(), emailed: true });
      this.store.addAudit({ action: 'canary.frozen', summary: `The improved version stopped taking new changes: ${reason}` });
      this.background('frozen email', () => this.deps.emails.canaryFrozen(reason));
    }
    if (report && !TERMINAL_REPORT_STATUSES.includes(report.status)) {
      const last = this.store.listMessages(report.id).at(-1);
      if (last?.body !== TEXT.frozen) this.system(report.id, TEXT.frozen);
      this.store.updateReport(report.id, { status: 'queued', progress_text: null });
    }
  }

  private async giveUp(job: JobRecord, detail: string, technical: string | null = null): Promise<void> {
    const report = job.report_id ? this.store.getReport(job.report_id) : null;
    this.store.addAudit({
      action: 'job.gave_up',
      summary: `A ${job.type} job${report ? ` for Report ${report.number}` : ''} could not be finished: ${detail.slice(0, 300)}`,
      reportId: report?.id ?? null,
      ...(technical ? { detail: { technical } } : {}),
    });
    if (!report || TERMINAL_REPORT_STATUSES.includes(report.status)) return;
    if (job.type === 'triage' || job.type === 'work') this.needsMaintainer(report, '', TEXT.gaveUp);
    if (job.type === 'repair') {
      // A correction that cannot be made leaves a change nobody vouches for: it comes off
      const change = this.store.getChangeByReport(report.id);
      if (change && OUTSTANDING_CHANGE_STATES.includes(change.state)) await this.remove(change, report, 'The developer could not correct it.');
    }
  }

  private async onJobFailed(job: JobRecord, report: ReportRecord | null, event: Extract<DeveloperEvent, { type: 'job_failed' }>): Promise<void> {
    this.store.updateJob(job.id, { status: event.cancelled ? 'cancelled' : 'failed', finished_at: this.store.nowIso() });
    if (report) this.store.updateReport(report.id, { progress_text: null });
    if (event.cancelled) return;
    // Every failed attempt is in the activity log, with the technical cause for editors and admins
    const technical = event.detail?.trim() || null;
    this.store.addAudit({
      action: 'job.failed',
      summary: `A ${job.type} job${report ? ` for Report ${report.number}` : ''} failed (attempt ${job.attempts} of ${MAX_JOB_SENDS}): ${event.message}`,
      reportId: report?.id ?? null,
      ...(technical ? { detail: { technical } } : {}),
    });
    const plan = parseJson<JobPayload>(job.payload_json, {}).bisect;
    if (job.type === 'rebuild' && plan && (event.conflict || job.attempts >= MAX_JOB_SENDS)) {
      // The one change this build added cannot be built on top of what runs: it is the cause
      const culprit = plan.candidates[plan.index];
      if (culprit) await this.blameForRefusedBuild(culprit, event.conflict ? 'conflict' : 'checks');
      this.continueBisect({ ...plan, culprits: culprit ? [...plan.culprits, culprit] : plan.culprits }, plan.index + 1);
      return;
    }
    if (event.conflict) {
      // Two changes do not combine: the newest of them is asked to adapt
      const numbers = new Set(event.conflict.reports);
      const candidates = this.store
        .listChanges()
        .filter((c) => {
          const r = this.store.getReport(c.report_id);
          return r && numbers.has(r.number) && OUTSTANDING_CHANGE_STATES.includes(c.state);
        })
        .sort((a, b) => b.created_at.localeCompare(a.created_at));
      const own = report ? this.store.getChangeByReport(report.id) : null;
      const target = own && OUTSTANDING_CHANGE_STATES.includes(own.state) ? own : candidates[0];
      if (target) {
        await this.requestRepair(
          target,
          'conflict',
          `This change does not combine with the other changes on the improved version (reports ${[...numbers].join(', ')}). Bring it in line with them.`,
          'It could not be combined with the other changes.',
        );
        return;
      }
    }
    if (job.attempts < MAX_JOB_SENDS) {
      if (report && (job.type === 'triage' || job.type === 'work' || job.type === 'repair')) this.system(report.id, event.message);
      this.store.enqueueJob({
        type: job.type,
        reportId: job.report_id,
        changeId: job.change_id,
        payload: parseJson<JobPayload>(job.payload_json, {}),
        attempts: job.attempts,
      });
      return;
    }
    await this.giveUp(job, event.message, technical);
  }

  // ---------------------------------------------------------------------------------------------
  // Pull requests seen from GitHub
  // ---------------------------------------------------------------------------------------------

  /** Applies what the reconcile pass found on GitHub. */
  applyReconcile(actions: ReconcileAction[]): Promise<void> {
    return this.serial(async () => {
      for (const action of actions) {
        const change = this.store.getChange(action.changeId);
        const report = change ? this.store.getReport(change.report_id) : null;
        if (!change || !report) continue;
        switch (action.type) {
          case 'merged':
            if (change.state === 'released') break;
            this.store.updateChange(change.id, { state: 'released', merge_sha: action.mergeSha, pr_draft: 0 });
            this.store.updateReport(report.id, { status: 'released' });
            this.system(report.id, TEXT.released);
            this.store.cancelQueuedJobs(report.id);
            this.store.addAudit({ action: 'change.released', summary: `The change for Report ${report.number} was merged.`, reportId: report.id });
            this.queueRebuild('change released');
            break;
          case 'closed':
            if (change.state === 'blocked') {
              this.store.updateChange(change.id, { state: 'withdrawn' });
              this.system(report.id, 'The maintainer decided not to take this change.');
              break;
            }
            await this.remove(change, report, 'The maintainer decided not to take this change.');
            break;
          case 'changes_requested':
            if (change.pr_review_seen === action.reviewId) break;
            this.store.updateChange(change.id, { pr_review_seen: action.reviewId });
            if (!OUTSTANDING_CHANGE_STATES.includes(change.state)) break;
            this.startRework(change, report, `The maintainer asked for changes on the pull request:\n${action.detail || '(no text was given)'}`);
            break;
          case 'deployed':
            this.store.updateChange(change.id, { in_deployed: 1 });
            break;
        }
      }
      await this.pumpInner();
    });
  }

  // ---------------------------------------------------------------------------------------------
  // Time: restart recovery, lost jobs, unanswered questions
  // ---------------------------------------------------------------------------------------------

  /**
   * After a restart, and at every tick: is the developer still on the job we think it has? A job
   * the developer twice says it is not running was lost (its events never arrived): it is sent
   * again, or given up on after `MAX_JOB_SENDS`.
   */
  recover(): Promise<void> {
    return this.serial(async () => {
      const job = this.store.inFlightJob();
      if (job) {
        const health = await this.deps.developer.health();
        this.developerUnreachable = health === null;
        if (health && !(health.busy && health.jobId === job.id)) {
          const misses = job.missing_checks + 1;
          if (misses < LOST_JOB_CHECKS) {
            this.store.updateJob(job.id, { missing_checks: misses });
          } else if (job.attempts < MAX_JOB_SENDS) {
            logger.warn('improvements: a job was lost by the developer; sending it again', { jobId: job.id, type: job.type });
            this.store.updateJob(job.id, { status: 'queued', missing_checks: 0, events_json: '[]' });
          } else {
            logger.warn('improvements: a job was lost by the developer; giving up on it', { jobId: job.id, type: job.type });
            this.store.updateJob(job.id, { status: 'failed', finished_at: this.store.nowIso() });
            await this.giveUp(job, 'The developer stopped working on it twice.');
          }
        } else if (health) {
          this.store.updateJob(job.id, { missing_checks: 0 });
        }
      }
      await this.pumpInner();
    });
  }

  /** Questions nobody answered in time: go ahead on the best guess, or close (a setting). */
  private expireQuestions(): void {
    const settings = this.store.getSettings();
    const cutoff = this.deps.clock.now() - settings.questionTimeoutDays * 24 * 60 * 60_000;
    for (const report of this.store.listReportsByStatus(['question'])) {
      // A choice between two requests is the editors' to make; it never times out
      if (report.question_audience === 'editors' || !report.question_asked_at) continue;
      if (Date.parse(report.question_asked_at) > cutoff) continue;
      if (settings.questionTimeoutAction === 'close') {
        this.system(report.id, TEXT.closedNoAnswer);
        this.store.updateReport(report.id, { status: 'closed', question_asked_at: null });
        continue;
      }
      this.system(report.id, TEXT.bestGuess);
      this.store.updateReport(report.id, {
        status: 'queued',
        best_guess: 1,
        question_stage: null,
        question_audience: null,
        question_asked_at: null,
      });
      this.enqueue({ type: 'work', reportId: report.id });
    }
  }

  /** The periodic pass (about once a minute at level `full`). */
  async tick(): Promise<void> {
    if (this.deps.level !== 'full') return;
    await this.serial(async () => this.expireQuestions());
    await this.recover();
  }

  /**
   * At start-up: if the improved version was frozen and production has been updated since, ask
   * for a fresh build (the developer answers `build_live` or `build_frozen` again).
   */
  onStart(): Promise<void> {
    return this.serial(async () => {
      if (this.deps.level !== 'full') return;
      const frozen = this.store.getFrozen();
      const deployed = this.deps.config.deployedCommit;
      if (frozen && this.store.getFlag('frozen_deployed_commit') !== deployed) {
        this.store.setFlag('frozen_deployed_commit', deployed);
        this.queueRebuild('production was updated');
      }
    });
  }
}
