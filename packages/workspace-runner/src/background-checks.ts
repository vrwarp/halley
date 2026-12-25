import type { SiteChecksStateDto, VerificationCheckResult } from '@halley/shared';
import type { Clock, TimerHandle } from './clock.js';
import { ignore, logger } from './log.js';

/** Who asked for the run: an agent turn (failures are surfaced and repaired) or anything else (silent). */
export type BackgroundCheckOrigin = 'agent' | 'other';

export interface BackgroundChecksDeps {
  clock: Clock;
  /** Runs the checks for the current tree; `null` when the run was aborted, preempted or skipped. */
  verify: () => Promise<{ allPassed: boolean; results: VerificationCheckResult[] } | null>;
  /** Stops an in-flight run started by `verify`. */
  invalidate: () => void;
  /** Identifies the current working tree (`null`: unknown, staleness is not checked). */
  treeKey: () => Promise<string | null>;
  isAgentBusy: () => boolean;
  /** False while shutting down or in a read-only / browse session. */
  enabled: () => boolean;
  /** Extra gate for `other` runs (e.g. only with pending changes). */
  shouldRunOther?: () => Promise<boolean> | boolean;
  /** Starts the agent turn that fixes the failed checks. */
  startRepair: (results: VerificationCheckResult[], whenBusy: boolean) => Promise<void>;
  onState: (state: SiteChecksStateDto) => void;
  /** How long a failure waits for the user before Halley fixes it on its own. */
  autoFixDelayMs: number;
  /** Automatic repairs in a row before giving up (the user can still ask for one). */
  maxAutoRepairs?: number;
  /** First retry delay after an aborted / preempted run (doubles each time). */
  retryDelayMs?: number;
  maxRetries?: number;
  /** Quiet time after a change by the user before the agent's unverified work is checked again. */
  recheckDelayMs?: number;
}

type Status = SiteChecksStateDto['status'];

/**
 * Runs the site checks in the background so the user can keep working with the agent.
 *
 * - A pass is silent.
 * - `markDirty` (files changed) stops the running checks; they start again at the next `request`.
 * - A failure of an agent-requested run is never delivered into a running turn: it waits until the
 *   agent is idle, then waits `autoFixDelayMs` for the user (any interaction cancels the countdown),
 *   and only then starts a repair turn.
 */
export class BackgroundChecks {
  private status: Status = 'idle';
  private generation = 0;
  private runInFlight = false;
  private runOrigin: BackgroundCheckOrigin = 'other';
  private startTimer: TimerHandle | null = null;
  private autoFixTimer: TimerHandle | null = null;
  private autoFixAt: number | null = null;
  private failure: VerificationCheckResult[] | null = null;
  private attempts = 0;
  /** The agent's work has not passed the checks yet: every re-check until a pass is the agent's. */
  private agentUnverified = false;
  /** The user changed files since then: they are here, so a failure comes back without a countdown. */
  private userTouched = false;
  /** Stopped or wound-down turn: check status is shown, but automatic repair waits for the user. */
  private suppressAutoFix = false;
  /** A run for the user's own changes fell due while the agent was busy; it runs when the agent is idle. */
  private otherDeferred = false;
  // Starts as the idle state so nothing is sent until something actually happens
  private lastEmitted = JSON.stringify({ status: 'idle', attempts: 0, autoFixInMs: false });

  constructor(private readonly deps: BackgroundChecksDeps) {}

  getState(): SiteChecksStateDto {
    const failedChecks = this.failure?.filter((r) => !r.passed).map((r) => r.name);
    return {
      status: this.status,
      ...(failedChecks && failedChecks.length > 0 ? { failedChecks } : {}),
      ...(this.autoFixAt !== null ? { autoFixInMs: Math.max(0, this.autoFixAt - this.deps.clock.now()) } : {}),
      attempts: this.attempts,
    };
  }

  /** True while something would be lost if the runner were stopped now. */
  isActive(): boolean {
    return (
      (this.runInFlight && this.runOrigin === 'agent') || this.autoFixTimer !== null || this.status === 'failed_pending'
    );
  }

  /** Asks for the checks to run on the current tree, replacing any run in progress. */
  request(origin: BackgroundCheckOrigin, delayMs = 0): void {
    if (!this.deps.enabled()) return;
    // Already checking this tree for the agent (files changing would have gone through markDirty)
    if (origin === 'agent' && delayMs <= 0 && this.runInFlight && this.runOrigin === 'agent') return;
    this.clearStartTimer();
    if (delayMs > 0) {
      this.startTimer = this.deps.clock.setTimeout(() => {
        this.startTimer = null;
        void this.start(origin, 0);
      }, delayMs);
      this.startTimer.unref?.();
      return;
    }
    void this.start(origin, 0);
  }

  /**
   * Files changed: the running checks and any failure they reported no longer describe the tree.
   * `by`: the agent (its turn asks for new checks when it is done) or the user (inline edit, undo,
   * sync). After a change by the user, work of the agent that has not passed yet is checked again
   * and a failure is shown again, so a notice never just disappears while the site is still broken.
   */
  markDirty(by: 'agent' | 'user' = 'user'): void {
    this.generation += 1;
    this.clearStartTimer();
    this.clearAutoFix();
    this.deps.invalidate();
    this.failure = null;
    // Also while "repairing" below: a run for the old tree must not swallow the next request
    this.runInFlight = false;
    this.otherDeferred = false;
    if (by === 'agent') {
      this.userTouched = false;
      this.suppressAutoFix = false;
    }
    // A repair turn is expected to change files; it stays "repairing" until it ends
    if (this.status === 'repairing') return;
    if (by === 'user' && this.agentUnverified && this.deps.enabled()) {
      this.userTouched = true;
      this.setStatus('running');
      this.request('agent', this.deps.recheckDelayMs ?? 15_000);
      return;
    }
    this.setStatus('idle');
  }

  /** The user is doing something: do not start a fix on their behalf. */
  hold(): void {
    if (this.status !== 'awaiting_user' || this.autoFixTimer === null) return;
    this.clearAutoFix();
    this.emit();
  }

  /**
   * Suppresses the auto-fix countdown on the next settled failure (used when a turn ended via
   * Stop, interruption, or loop/budget wind-down so an uncapped repair turn doesn't auto-launch).
   */
  suppressNextAutoFix(): void {
    this.suppressAutoFix = true;
    this.clearAutoFix();
    if (this.status === 'awaiting_user') this.emit();
  }

  /** The active agent turn was stopped: hold any countdown and exit `repairing` cleanly. */
  onAgentAborted(): void {
    this.suppressAutoFix = true;
    this.clearAutoFix();
    if (this.status === 'repairing' && !this.runInFlight && this.startTimer === null && this.failure) {
      this.setStatus('awaiting_user');
      return;
    }
    if (this.status === 'awaiting_user') this.emit();
  }

  /** The user asked for the fix. */
  async fixNow(): Promise<void> {
    if (!this.failure || (this.status !== 'awaiting_user' && this.status !== 'gave_up' && this.status !== 'failed_pending')) {
      return;
    }
    this.attempts = 0;
    this.suppressAutoFix = false;
    await this.repair();
  }

  /** The agent finished its turn and nothing is queued behind it. */
  onAgentIdle(): void {
    if (this.otherDeferred) {
      this.otherDeferred = false;
      if (!this.runInFlight && this.startTimer === null) void this.start('other', 0);
    } else if (this.status === 'failed_pending') {
      this.settleFailure();
    } else if (this.status === 'repairing' && !this.runInFlight && this.startTimer === null) {
      // The repair turn ended without changing files: see where the same tree stands
      void this.start('agent', 0);
    }
  }

  private async start(requested: BackgroundCheckOrigin, retry: number): Promise<void> {
    if (!this.deps.enabled()) return;
    const origin: BackgroundCheckOrigin = this.agentUnverified ? 'agent' : requested;
    const gen = ++this.generation;
    const superseded = () => gen !== this.generation;
    try {
      if (origin === 'other') {
        if (this.deps.isAgentBusy()) {
          this.otherDeferred = true;
          return;
        }
        if (this.deps.shouldRunOther && !(await this.deps.shouldRunOther())) return;
        if (superseded()) return;
      }
      this.clearAutoFix();
      this.failure = null;
      this.runInFlight = true;
      this.runOrigin = origin;
      if (origin === 'agent') this.agentUnverified = true;
      // A repair turn's own re-check keeps showing as the repair
      if (this.status !== 'repairing' || !this.deps.isAgentBusy()) this.setStatus('running');

      const before = await this.deps.treeKey();
      if (superseded()) return;
      const res = await this.deps.verify();
      if (superseded()) return;
      const after = await this.deps.treeKey();
      if (superseded()) return;

      const stale = before !== after;
      if (!res || stale) {
        // Preempted by another build, aborted, or the files moved under the run: try again
        const maxRetries = this.deps.maxRetries ?? 5;
        if (retry >= maxRetries) {
          this.setStatus('idle');
          return;
        }
        const delay = stale ? 0 : (this.deps.retryDelayMs ?? 5_000) * 2 ** retry;
        logger.info('background checks: run did not finish; trying again', { stale, retry, delayMs: delay });
        this.runInFlight = false;
        this.startTimer = this.deps.clock.setTimeout(() => {
          this.startTimer = null;
          void this.start(origin, retry + 1);
        }, delay);
        this.startTimer.unref?.();
        return;
      }

      if (res.allPassed) {
        this.attempts = 0;
        this.agentUnverified = false;
        this.userTouched = false;
        this.suppressAutoFix = false;
        this.setStatus('passed');
        return;
      }
      if (origin !== 'agent') {
        this.setStatus('idle');
        return;
      }
      this.failure = res.results;
      this.runInFlight = false;
      this.settleFailure();
    } catch (err) {
      ignore(err, 'background checks: run failed');
      if (!superseded()) this.setStatus('idle');
    } finally {
      if (!superseded()) this.runInFlight = false;
    }
  }

  private settleFailure(): void {
    if (!this.failure) return;
    if (this.deps.isAgentBusy()) {
      this.setStatus('failed_pending');
      return;
    }
    if (this.attempts >= (this.deps.maxAutoRepairs ?? 2)) {
      this.setStatus('gave_up');
      return;
    }
    this.clearAutoFix();
    if (this.userTouched || this.suppressAutoFix) {
      // The user has been editing since (or the turn stopped/wound down): wait for them to ask
      this.setStatus('awaiting_user');
      return;
    }
    this.autoFixAt = this.deps.clock.now() + this.deps.autoFixDelayMs;
    this.autoFixTimer = this.deps.clock.setTimeout(() => {
      this.autoFixTimer = null;
      this.autoFixAt = null;
      if (this.deps.isAgentBusy()) {
        // The user started something in the meantime: leave the choice with them
        this.emit();
        return;
      }
      void this.repair();
    }, this.deps.autoFixDelayMs);
    this.status = 'awaiting_user';
    this.emit();
  }

  private async repair(): Promise<void> {
    const failure = this.failure;
    if (!failure || !this.deps.enabled()) return;
    this.clearAutoFix();
    this.attempts += 1;
    this.setStatus('repairing');
    try {
      await this.deps.startRepair(failure, this.deps.isAgentBusy());
    } catch (err) {
      ignore(err, 'background checks: starting the repair turn failed');
      if (this.status === 'repairing') {
        this.failure = failure;
        this.setStatus('awaiting_user');
      }
    }
  }

  private clearStartTimer(): void {
    if (this.startTimer) {
      this.deps.clock.clearTimeout(this.startTimer);
      this.startTimer = null;
    }
  }

  private clearAutoFix(): void {
    if (this.autoFixTimer) {
      this.deps.clock.clearTimeout(this.autoFixTimer);
      this.autoFixTimer = null;
    }
    this.autoFixAt = null;
  }

  private setStatus(status: Status): void {
    this.status = status;
    if (status !== 'running') this.runInFlight = false;
    this.emit();
  }

  private emit(): void {
    const state = this.getState();
    // The countdown value changes every call; compare what the client would actually render
    const key = JSON.stringify({ ...state, autoFixInMs: state.autoFixInMs !== undefined });
    if (key === this.lastEmitted) return;
    this.lastEmitted = key;
    this.deps.onState(state);
  }
}
