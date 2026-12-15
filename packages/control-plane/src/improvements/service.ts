/**
 * Composition of the self-improvement feature inside the control plane: store, queue, code
 * mirror, pull requests, emails, canary control and the developer process.
 *
 * Level `off`: this service is never built. Level `reports`: only the store, the views and the
 * "new report" email are used; no process, no timer. Level `full`: `start()` starts the local
 * developer (when no `HALLEY_DEVELOPER_URL` is set) and the timers; `stop()` ends them.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  formatModelRef,
  parseModelRef,
  type DeveloperJobModels,
  type DeveloperModelRole,
  type ImprovementModelChoice,
  type ImprovementSettings,
  type ImprovementsLevel,
  type ImprovementSwitchedOff,
  type UserDto,
} from '@halley/shared';
import type { Clock, TimerHandle } from '../clock.js';
import type { ControlPlaneContext } from '../control-plane-context.js';
import { normalizeSide, type SessionRecord } from '../db.js';
import { ignore, logger } from '../log.js';
import { MoveError } from '../moves.js';
import { CanaryControl } from './canary.js';
import { CodeGitHub, type CodeHost } from './code-github.js';
import { CODE_MIRROR_REFRESH_MS, CodeMirror } from './code-mirror.js';
import { HttpDeveloperClient, LocalDeveloperProcess, type DeveloperClient } from './developer.js';
import { digestItems, ImprovementEmails } from './emails.js';
import { ImprovementsOrchestrator } from './orchestrator.js';
import { PullRequestService } from './pull-requests.js';
import { createReviewModelCaller, type ModelCaller } from './reviewer.js';
import { ImprovementsStore, TERMINAL_REPORT_STATUSES, type ReportRecord } from './store.js';
import { ImprovementViews } from './views.js';

export const TICK_MS = 60_000;
/** Attachments of reports that ended this long ago are removed. */
export const ATTACHMENT_RETENTION_MS = 90 * 24 * 60 * 60_000;
/** Rows of old builds and finished jobs are removed after this long. */
export const BUILD_ROW_RETENTION_MS = 30 * 24 * 60 * 60_000;
export const ORPHAN_UPLOAD_MS = 24 * 60 * 60_000;
export const DIGEST_EVERY_MS = 7 * 24 * 60 * 60_000;
/** Ticks the improved version must be unreachable before the admins are emailed. */
export const CANARY_DOWN_TICKS = 3;

/** Test seams: every field defaults to the real thing. */
export interface ImprovementsOverrides {
  developer?: DeveloperClient;
  codeHost?: CodeHost;
  reviewer?: ModelCaller;
  /** Entry script of the local developer service (default: `packages/developer/dist/index.js`). */
  developerEntry?: string;
  developerEnv?: Record<string, string>;
}

export class ImprovementsService {
  readonly level: ImprovementsLevel;
  readonly store: ImprovementsStore;
  readonly views: ImprovementViews;
  readonly mirror: CodeMirror;
  readonly prs: PullRequestService;
  readonly emails: ImprovementEmails;
  readonly canary: CanaryControl;
  readonly orchestrator: ImprovementsOrchestrator;
  readonly uploadsDir: string;
  private readonly localDeveloper: LocalDeveloperProcess | null;
  private tickTimer: TimerHandle | null = null;
  private mirrorTimer: TimerHandle | null = null;
  private running = false;
  private canaryDownTicks = 0;
  /** The developer service, for the admin's log download. */
  readonly developerClient: DeveloperClient;
  private sweeping: Promise<void> | null = null;
  private timeShiftMs = 0;
  /** The feature's time source (see the constructor). */
  readonly clock: Clock;

  constructor(
    private readonly ctx: ControlPlaneContext,
    overrides: ImprovementsOverrides = {},
  ) {
    const { config, db, randomUUID } = ctx;
    // What the feature reads the time from: the control plane's clock, plus the shift of the
    // development-only seam (`advanceTimeForTesting`; always 0 in production). Timers are not shifted.
    const real = ctx.clock;
    const clock: Clock = {
      now: () => real.now() + this.timeShiftMs,
      setTimeout: (fn, ms) => real.setTimeout(fn, ms),
      clearTimeout: (h) => real.clearTimeout(h),
      sleep: (ms, signal) => real.sleep(ms, signal),
      timeoutSignal: (ms) => real.timeoutSignal(ms),
    };
    this.clock = clock;
    this.level = config.improvementsLevel;
    this.store = new ImprovementsStore(db, clock, randomUUID);
    this.views = new ImprovementViews(db, this.store, { codeRepo: config.codeRepo, now: () => clock.now(), full: this.level === 'full' });
    this.uploadsDir = path.join(config.dataDir, 'improvements', 'uploads');
    this.mirror = new CodeMirror(config, ctx.github, { clock });
    const host = overrides.codeHost ?? new CodeGitHub(config, ctx.github, { fetch: ctx.deps.fetch, clock });
    this.prs = new PullRequestService({ config, db, store: this.store, mirror: this.mirror, host });
    this.emails = new ImprovementEmails({ config, db, store: this.store, email: () => ctx.email });
    this.canary = new CanaryControl({
      buildsDir: config.buildsDir,
      store: this.store,
      reachability: ctx.routingDriver ? () => ctx.routingDriver!.getCanaryReachability() : null,
      canaryDriver: ctx.routingDriver ? () => ctx.routingDriver!.driverFor('improved') : null,
      randomUUID,
    });
    this.localDeveloper =
      this.level === 'full' && !overrides.developer && !config.developerUrl
        ? new LocalDeveloperProcess(config, { entry: overrides.developerEntry, env: overrides.developerEnv, clock })
        : null;
    const developer = (this.developerClient =
      overrides.developer ??
      new HttpDeveloperClient(config, async () => (config.developerUrl ? config.developerUrl : (this.localDeveloper?.getUrl() ?? null)), {
        fetch: ctx.deps.fetch,
        clock,
      }));
    this.orchestrator = new ImprovementsOrchestrator({
      config,
      level: this.level,
      db,
      store: this.store,
      clock,
      developer,
      emails: this.emails,
      prs: this.prs,
      mirror: this.mirror,
      reviewer:
        overrides.reviewer ??
        createReviewModelCaller({
          config,
          modelCatalog: ctx.modelCatalog,
          modelConfigStore: ctx.modelConfigStore,
          reviewModel: () => this.modelFor('review').raw,
          fetch: ctx.deps.fetch,
          clock,
        }),
      models: () => this.jobModels(),
      // Only with a canary to watch (two hosts); with a custom driver a reported build counts as running
      ...(ctx.routingDriver
        ? {
            canaryBuildState: (buildId: string) => this.canary.buildState(buildId),
            moveDrill: async (_buildId: string) =>
              ctx.moves ? ctx.moves.runMoveDrill() : { ok: false, steps: [{ name: 'available', ok: false, detail: 'Draft moves are not set up.' }] },
          }
        : {}),
    });
  }

  /**
   * The model reference in use for one of the developer's roles: an admin's choice in Halley,
   * else the install's setting (`HALLEY_DEVELOPER_*MODEL`), else, for triage and review, the chat
   * models'.
   */
  modelFor(role: DeveloperModelRole): { raw: string; defaultRaw: string; chosen: boolean } {
    const { config } = this.ctx;
    const active = this.ctx.modelConfigStore.getActive();
    const defaults: Record<DeveloperModelRole, string> = {
      developer: config.developerModel,
      triage: config.developerTriageModel || active.modelId,
      review: config.developerReviewModel || active.escalationModelId,
    };
    const s = this.store.getSettings();
    const chosen = { developer: s.developerModel, triage: s.triageModel, review: s.reviewModel }[role];
    return { raw: chosen || defaults[role], defaultRaw: defaults[role], chosen: Boolean(chosen) };
  }

  /** `provider/model`, whatever the reference left out. Unreadable references come back as they are. */
  private qualified(raw: string): string {
    try {
      return formatModelRef(parseModelRef(raw, this.ctx.modelConfigStore.getActive().modelProvider));
    } catch (err) {
      ignore(err, 'improvements: unreadable model reference', { raw }, 'debug');
      return raw;
    }
  }

  /**
   * Why a model cannot be used by the developer right now, in plain words; null when it can. Uses
   * the model list as Halley last loaded it (see `ModelCatalogService`).
   */
  modelProblem(raw: string): string | null {
    const { config } = this.ctx;
    let ref;
    try {
      ref = parseModelRef(raw, this.ctx.modelConfigStore.getActive().modelProvider);
    } catch (err) {
      // Not swallowed: the reason is the answer, shown to the admin
      ignore(err, 'improvements: a developer model reference cannot be read', { raw }, 'debug');
      return err instanceof Error ? err.message : String(err);
    }
    const name = `${ref.provider}/${ref.modelId}`;
    if (ref.provider === 'anthropic' && !config.anthropicApiKey) return `${name} needs an Anthropic key (ANTHROPIC_API_KEY), and Halley has none.`;
    if (ref.provider === 'opencode-go' && !config.opencodeApiKey) return `${name} needs an OpenCode Go key (OPENCODE_API_KEY), and Halley has none.`;
    if (!this.ctx.modelCatalog.findModel(ref)) return `${name} is not in the list of models Halley can use.`;
    return null;
  }

  /** The developer's three models and whether each can be used. */
  modelChoices(): Record<DeveloperModelRole, ImprovementModelChoice> {
    const one = (role: DeveloperModelRole): ImprovementModelChoice => {
      const m = this.modelFor(role);
      return { ref: this.qualified(m.raw), defaultRef: this.qualified(m.defaultRaw), chosen: m.chosen, problem: this.modelProblem(m.raw) };
    };
    return { developer: one('developer'), triage: one('triage'), review: one('review') };
  }

  /** One sentence per model of the developer that cannot be used (for the overview). */
  modelProblems(): string[] {
    const words: Record<DeveloperModelRole, string> = { developer: 'The developer’s model', triage: 'The model that reads new reports', review: 'The reviewer’s model' };
    const choices = this.modelChoices();
    return (Object.keys(words) as DeveloperModelRole[]).flatMap((role) => {
      const problem = choices[role].problem;
      return problem ? [`${words[role]}: ${problem}`] : [];
    });
  }

  /** Models an admin can choose for the developer: those of the providers Halley has a key for. */
  private availableModels(): Array<{ ref: string; name: string }> {
    const { config } = this.ctx;
    const out: Array<{ ref: string; name: string }> = [];
    if (config.anthropicApiKey) {
      for (const m of this.ctx.modelCatalog.getAnthropicModels()) out.push({ ref: `anthropic/${m.id}`, name: m.name || m.id });
    }
    if (config.opencodeApiKey) {
      const go = this.ctx.modelCatalog.getGoState();
      for (const m of [...go.models, ...go.textModels]) out.push({ ref: `opencode-go/${m.id}`, name: m.name || m.id });
    }
    return out;
  }

  /** Model references for a developer job: fully qualified unless the model is Anthropic's. */
  jobModels(): DeveloperJobModels {
    const active = this.ctx.modelConfigStore.getActive();
    const ref = (raw: string) => formatModelRef(parseModelRef(raw, active.modelProvider), 'anthropic');
    const thinking = active.thinkingLevel;
    return {
      triage: ref(this.modelFor('triage').raw),
      developer: ref(this.modelFor('developer').raw),
      review: ref(this.modelFor('review').raw),
      ...(thinking === 'off' || thinking === 'low' || thinking === 'medium' || thinking === 'high' ? { thinkingLevel: thinking } : {}),
    };
  }

  /** The model references the developer may ask the proxy for. */
  allowedDeveloperModels(): string[] {
    const m = this.jobModels();
    return [m.triage, m.developer, ...(m.review ? [m.review] : [])];
  }

  /** Settings for the admin screen. Refreshes the OpenCode Go model list first when it is old. */
  async settings(): Promise<ImprovementSettings> {
    await this.ctx.modelCatalog.ensureGoCatalogFresh().catch((err) => ignore(err, 'improvements: refreshing the model list failed'));
    const s = this.store.getSettings();
    const { config } = this.ctx;
    return {
      developerPaused: s.developerPaused,
      pausedUntil: s.pausedUntil,
      dailyCapUsd: s.dailyCapUsd ?? config.developerDailyCapUsd,
      dailyCapDefaultUsd: config.developerDailyCapUsd,
      spentTodayUsd: Number(this.store.spentOn().toFixed(4)),
      workingHours: s.workingHours,
      subscriptionShare: s.subscriptionShare,
      questionTimeoutDays: s.questionTimeoutDays,
      questionTimeoutAction: s.questionTimeoutAction,
      codeRepo: config.codeRepo,
      upstreamRepo: config.codeUpstreamRepo || null,
      models: this.modelChoices(),
      availableModels: this.availableModels(),
    };
  }

  // ---- lifecycle ----

  /** Starts the developer and the timers (level `full` only). Idempotent. */
  start(): void {
    if (this.running || this.level !== 'full') return;
    this.running = true;
    void this.mirror
      .ensure({ allowStale: true })
      .catch((err) => ignore(err, 'improvements: preparing the code mirror failed'))
      .then(() => this.localDeveloper?.getUrl())
      .then(() => this.orchestrator.onStart())
      .then(() => this.orchestrator.recover())
      .catch((err) => ignore(err, 'improvements: start-up pass failed'));
    const tick = () => {
      if (!this.running) return;
      void this.tick()
        .catch((err) => ignore(err, 'improvements: tick failed'))
        .finally(() => {
          if (this.running) this.tickTimer = this.ctx.clock.setTimeout(tick, TICK_MS);
        });
    };
    this.tickTimer = this.ctx.clock.setTimeout(tick, TICK_MS);
    const refresh = () => {
      if (!this.running) return;
      void this.mirror
        .ensure({ force: true, allowStale: true })
        .catch((err) => ignore(err, 'improvements: refreshing the code mirror failed'))
        .finally(() => {
          if (this.running) this.mirrorTimer = this.ctx.clock.setTimeout(refresh, CODE_MIRROR_REFRESH_MS);
        });
    };
    this.mirrorTimer = this.ctx.clock.setTimeout(refresh, CODE_MIRROR_REFRESH_MS);
    logger.info('improvements: started', { level: this.level, codeRepo: this.ctx.config.codeRepo, localDeveloper: Boolean(this.localDeveloper) });
    // Said once at start, so a wrong model shows in the log before the first report fails on it
    void this.ctx.modelCatalog
      .ensureGoCatalogFresh()
      .catch((err) => ignore(err, 'improvements: refreshing the model list failed'))
      .then(() => {
        const problems = this.modelProblems();
        if (problems.length > 0) logger.warn('improvements: a developer model cannot be used', { problems });
      });
  }

  /** Stops the timers and the local developer. */
  async stop(): Promise<void> {
    this.running = false;
    this.ctx.clock.clearTimeout(this.tickTimer);
    this.ctx.clock.clearTimeout(this.mirrorTimer);
    this.tickTimer = null;
    this.mirrorTimer = null;
    await this.localDeveloper?.stop();
  }

  /**
   * Development and test seam (reachable only through `POST /api/improvements/dev/advance-time`,
   * which exists only with `HALLEY_DEV_LOGIN=true`): from now on the feature reads a time that is
   * `ms` later, and the periodic pass runs once. Lets a test reach "three days later" (a question
   * nobody answered, the day after the daily cap) without waiting. Kept in memory: a restart
   * returns to the real time.
   */
  async advanceTimeForTesting(ms: number): Promise<number> {
    if (!this.ctx.config.devLoginEnabled) throw new Error('advancing the time is a development seam');
    this.timeShiftMs += Math.max(0, ms);
    await this.tick();
    return this.clock.now();
  }

  /** Once a minute: the queue, lost jobs, unanswered questions, and whether the improved version answers. */
  async tick(): Promise<void> {
    await this.orchestrator.tick();
    await this.watchCanary();
    if (this.store.getSwitchedOff()) await this.sweepSwitchedOff();
  }

  // ---- the switch (admins) ----

  /** Null unless an admin switched improvements off (and always at level `reports`). */
  switchedOff(): ImprovementSwitchedOff | null {
    const state = this.level === 'full' ? this.store.getSwitchedOff() : null;
    if (!state) return null;
    return { since: state.since, byName: state.byName, draftsLeft: this.draftsOnImproved().length };
  }

  /** Unpublished drafts that are on the improved version. */
  private draftsOnImproved(): SessionRecord[] {
    return this.ctx.db
      .listSessions()
      .filter(
        (s) =>
          normalizeSide(s.side) === 'improved' &&
          s.kind !== 'browse' &&
          s.status !== 'published' &&
          s.status !== 'merged' &&
          !s.volume_expired_at,
      );
  }

  /**
   * Switches improvements off: the developer is given no work, everyone's new drafts start on the
   * normal version, announcements wait, and the drafts on the improved version are moved back (in
   * the background; the ones that cannot go yet are tried again every minute).
   */
  async switchOff(user: Pick<UserDto, 'email' | 'name'>): Promise<void> {
    if (this.level !== 'full' || this.store.getSwitchedOff()) return;
    this.store.setSwitchedOff({ since: this.store.nowIso(), byEmail: user.email, byName: user.name });
    const people = this.ctx.db.resetAllUserSides();
    const drafts = this.draftsOnImproved().length;
    this.store.addAudit({
      actorEmail: user.email,
      action: 'switch.off',
      summary: `${user.name} switched improvements off. ${people} ${people === 1 ? 'person was' : 'people were'} set to the normal version; ${drafts} ${drafts === 1 ? 'draft is' : 'drafts are'} being moved back.`,
    });
    logger.info('improvements: switched off', { people, drafts });
    await this.orchestrator.settingsChanged();
    void this.sweepSwitchedOff().catch((err) => ignore(err, 'improvements: moving drafts back after the switch failed'));
  }

  /** Switches improvements on again. Pauses set separately stay as they were. */
  async switchOn(user: Pick<UserDto, 'email' | 'name'>): Promise<void> {
    if (this.level !== 'full' || !this.store.getSwitchedOff()) return;
    this.store.setSwitchedOff(null);
    this.store.addAudit({ actorEmail: user.email, action: 'switch.on', summary: `${user.name} switched improvements on again.` });
    logger.info('improvements: switched on');
    await this.orchestrator.switchedOn();
  }

  /**
   * Moves the drafts still on the improved version back to the normal version, one at a time.
   * A draft that cannot go now (being published, Halley still working on it, the improved version
   * not answering) is tried again at the next tick. Only one pass runs at a time.
   */
  sweepSwitchedOff(): Promise<void> {
    if (this.sweeping) return this.sweeping;
    const run = async () => {
      const moves = this.ctx.moves;
      if (!moves?.enabled) return;
      for (const draft of this.draftsOnImproved()) {
        if (!this.store.getSwitchedOff()) return;
        try {
          await moves.moveToNormal(draft, 'switched_off');
          logger.info('improvements: draft moved back because improvements are switched off', { sessionId: draft.id });
        } catch (err) {
          if (err instanceof MoveError) {
            logger.info('improvements: a draft could not be moved back yet; trying again in a minute', {
              sessionId: draft.id,
              reason: err.message,
            });
          } else {
            ignore(err, 'improvements: moving a draft back after the switch failed', { sessionId: draft.id });
          }
        }
      }
    };
    this.sweeping = run().finally(() => {
      this.sweeping = null;
    });
    return this.sweeping;
  }

  /** Emails the admins once per outage, after the improved version has been unreachable for a few ticks. */
  private async watchCanary(): Promise<void> {
    const status = await this.canary.status();
    if (status.state !== 'down') {
      this.canaryDownTicks = 0;
      if (this.store.getFlag('canary_down_emailed')) this.store.setFlag('canary_down_emailed', null);
      return;
    }
    this.canaryDownTicks += 1;
    if (this.canaryDownTicks < CANARY_DOWN_TICKS || this.store.getFlag('canary_down_emailed')) return;
    this.store.setFlag('canary_down_emailed', this.store.nowIso());
    this.store.addAudit({ action: 'canary.down', summary: 'The improved version is not reachable.' });
    await this.emails.canaryDown();
  }

  // ---- maintenance (hooked into the reaper's maintenance pass) ----

  /**
   * Pull requests seen from GitHub, the fork kept in step, the weekly digest and clean-up.
   * Safe to call at every reaper tick: each part limits itself.
   */
  async maintenancePass(): Promise<void> {
    if (this.level === 'full') {
      const lastReconcile = Number(this.store.getFlag('reconcile_at') ?? '0');
      if (this.ctx.clock.now() - lastReconcile >= 5 * 60_000) {
        this.store.setFlag('reconcile_at', String(this.ctx.clock.now()));
        await this.reconcilePullRequests();
      }
      await this.hourly('fork_sync_at', () => this.prs.syncFork());
      await this.weeklyDigest();
    }
    await this.hourly('cleanup_at', () => this.cleanup());
  }

  private async hourly(flag: string, fn: () => Promise<unknown>): Promise<void> {
    const last = Number(this.store.getFlag(flag) ?? '0');
    if (this.ctx.clock.now() - last < 60 * 60_000) return;
    this.store.setFlag(flag, String(this.ctx.clock.now()));
    await fn().catch((err) => ignore(err, 'improvements: maintenance step failed', { flag }));
  }

  /** Merged, closed and "changes requested" pull requests, and released changes production now runs. */
  async reconcilePullRequests(): Promise<void> {
    const actions = await this.prs.reconcile();
    if (actions.length > 0) await this.orchestrator.applyReconcile(actions);
  }

  /** What is live and not yet merged, once a week, to the admins. Nothing to list: no email. */
  async weeklyDigest(): Promise<boolean> {
    const last = Date.parse(this.store.getFlag('digest_at') ?? '') || 0;
    if (this.ctx.clock.now() - last < DIGEST_EVERY_MS) return false;
    this.store.setFlag('digest_at', this.store.nowIso());
    const changes = this.store.listChanges(['live', 'checking', 'ready', 'reworking']);
    if (changes.length === 0) return false;
    const reports = new Map<string, ReportRecord>();
    for (const c of changes) {
      const r = this.store.getReport(c.report_id);
      if (r) reports.set(r.id, r);
    }
    await this.emails.weeklyDigest(digestItems(changes, reports));
    return true;
  }

  /** Old attachments, orphaned uploads, rows of old builds and jobs, expired answer links, mirror housekeeping. */
  async cleanup(): Promise<{ attachments: number; uploads: number; builds: number; jobs: number }> {
    const now = this.ctx.clock.now();
    let attachments = 0;
    const cutoff = new Date(now - ATTACHMENT_RETENTION_MS).toISOString();
    for (const report of this.store.listReportsByStatus(TERMINAL_REPORT_STATUSES)) {
      if (report.attachments_removed_at || report.updated_at > cutoff) continue;
      for (const upload of this.store.listUploadsForReport(report.id)) {
        await this.removeUploadFile(upload.file_name);
        this.store.deleteUpload(upload.id);
        attachments += 1;
      }
      // Not through updateReport: clean-up must not make the report look recently changed
      this.ctx.db.prepared('UPDATE improvement_reports SET attachments_removed_at = ? WHERE id = ?').run(this.store.nowIso(), report.id);
    }
    let uploads = 0;
    for (const upload of this.store.listOrphanUploads(new Date(now - ORPHAN_UPLOAD_MS).toISOString())) {
      await this.removeUploadFile(upload.file_name);
      this.store.deleteUpload(upload.id);
      uploads += 1;
    }
    const rowCutoff = new Date(now - BUILD_ROW_RETENTION_MS).toISOString();
    const builds = this.store.pruneBuilds(rowCutoff);
    const jobs = this.store.pruneJobs(rowCutoff);
    this.store.pruneAnswerTokens();
    if (this.level === 'full') await this.mirror.runMaintenance().catch((err) => ignore(err, 'improvements: code mirror housekeeping failed'));
    if (attachments + uploads + builds + jobs > 0) logger.info('improvements: clean-up', { attachments, uploads, builds, jobs });
    return { attachments, uploads, builds, jobs };
  }

  private async removeUploadFile(fileName: string): Promise<void> {
    await fs.rm(path.join(this.uploadsDir, path.basename(fileName)), { force: true }).catch((err) =>
      ignore(err, 'improvements: removing an upload failed', { fileName }),
    );
  }
}
