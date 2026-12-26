import crypto from 'node:crypto';
import { realClock, type Clock, type TimerHandle } from './clock.js';
import { ignore } from './log.js';

export type BuildPriority = 'foreground' | 'speculative';

export interface BuildQueueStatus {
  activeSessionId: string | null;
  activePriority: BuildPriority | null;
  queueLength: number;
  queuedSessionIds: string[];
  speculativeDeferred?: boolean;
}

export interface BuildLease {
  leaseId: string;
  sessionId: string;
  priority: BuildPriority;
  release: () => void;
}

/**
 * Terminates the lease holder's build. Called when the lease outlives `maxLeaseMs` or when a
 * preempted speculative holder does not release within `preemptExitGraceMs`. It must resolve only
 * once the holder's build has stopped (released, or its process group killed); the next waiter is
 * admitted after that, never while the holder may still be writing to the shared verify sandbox.
 */
export type LeaseTerminator = (reason: 'expired' | 'preempted') => Promise<void> | void;

interface ActiveLease {
  leaseId: string;
  sessionId: string;
  priority: BuildPriority;
  preempting?: boolean;
  terminating?: boolean;
  onPreempted?: () => void;
  onTerminate?: LeaseTerminator;
}

interface Waiter {
  id: string;
  sessionId: string;
  priority: BuildPriority;
  onPosition?: (position: number) => void;
  lastPosition?: number;
  onPreempted?: () => void;
  onTerminate?: LeaseTerminator;
  resolve: (lease: BuildLease) => void;
  reject: (err: Error) => void;
  timer: TimerHandle | null;
}

export class BuildQueueTimeoutError extends Error {
  constructor(timeoutMs: number) {
    const mins = Math.max(1, Math.round(timeoutMs / 60_000));
    super(
      `Timed out after ${mins} minute${mins === 1 ? '' : 's'} waiting for another editor's checks to finish. Please try again.`,
    );
    this.name = 'BuildQueueTimeoutError';
  }
}

export class FifoBuildQueue {
  private active: ActiveLease | null = null;
  private activeTimer: TimerHandle | null = null;
  private preemptGraceTimer: TimerHandle | null = null;
  private deferSpeculativeUntil = 0;
  private deferTimer: TimerHandle | null = null;
  private queue: Waiter[] = [];

  constructor(
    private readonly defaultTimeoutMs = 10 * 60_000,
    private readonly maxLeaseMs = 15 * 60_000,
    private readonly preemptExitGraceMs = 3_500,
    private readonly log: (msg: string, fields?: Record<string, unknown>) => void = () => {},
    private readonly clock: Clock = realClock,
  ) {}

  /**
   * W7: actively stops the holder (via its terminator) and frees the slot only after the holder
   * confirmed release or the terminator finished killing it. Without a terminator the lease is
   * NOT force-freed (a second build would run concurrently in the shared sandbox); it stays held
   * until the holder releases or its session exits (`releaseBySession`).
   */
  private terminateActive(target: ActiveLease, reason: 'expired' | 'preempted'): void {
    if (this.active?.leaseId !== target.leaseId || target.terminating) return;
    target.terminating = true;
    if (!target.onTerminate) {
      this.log('build-queue: lease overdue but holder has no terminator; waiting for release', {
        leaseId: target.leaseId,
        sessionId: target.sessionId,
        reason,
      });
      return;
    }
    this.log('build-queue: terminating lease holder', {
      leaseId: target.leaseId,
      sessionId: target.sessionId,
      reason,
    });
    void Promise.resolve()
      .then(() => target.onTerminate!(reason))
      .catch((err: unknown) => {
        this.log('build-queue: lease terminator failed', {
          leaseId: target.leaseId,
          err: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        if (this.active?.leaseId === target.leaseId) {
          this.active = null;
          this.clearActiveTimer();
          this.clearPreemptTimer();
          this.pump();
        }
      });
  }

  private clearActiveTimer(): void {
    if (this.activeTimer) {
      this.clock.clearTimeout(this.activeTimer);
      this.activeTimer = null;
    }
  }

  private clearPreemptTimer(): void {
    if (this.preemptGraceTimer) {
      this.clock.clearTimeout(this.preemptGraceTimer);
      this.preemptGraceTimer = null;
    }
  }

  private armActiveTimer(leaseId: string): void {
    this.clearActiveTimer();
    if (this.maxLeaseMs <= 0) return;
    this.activeTimer = this.clock.setTimeout(() => {
      this.activeTimer = null;
      if (this.active?.leaseId === leaseId) {
        this.terminateActive(this.active, 'expired');
      }
    }, this.maxLeaseMs);
    this.activeTimer.unref?.();
  }

  /**
   * Temporarily defers new speculative background builds while CPU-sensitive foreground work
   * (such as full-page Chromium visual-review screenshots on a 4-core Ryzen V1500B) is running.
   * A speculative build already running is left to finish: the Publish window is what asks for
   * this, and publishing needs that very build (its verify joins it), so killing it only meant
   * starting the same build again from scratch.
   */
  deferSpeculativeFor(durationMs: number): void {
    const until = this.clock.now() + Math.max(0, durationMs);
    if (until > this.deferSpeculativeUntil) {
      this.deferSpeculativeUntil = until;
    }
    if (this.deferTimer) this.clock.clearTimeout(this.deferTimer);
    this.deferTimer = this.clock.setTimeout(() => {
      this.deferTimer = null;
      this.pump();
    }, Math.max(50, this.deferSpeculativeUntil - this.clock.now() + 20));
    this.deferTimer.unref?.();
  }

  private isSpeculativeDeferred(): boolean {
    return this.clock.now() < this.deferSpeculativeUntil;
  }

  private beginPreemption(target: ActiveLease): void {
    if (target.preempting) return;
    target.preempting = true;
    try {
      target.onPreempted?.();
    } catch (err) {
      // a failing notification must not stop the preemption itself
      ignore(err, 'build-queue: onPreempted callback threw', { leaseId: target.leaseId });
    }
    // Wait until the speculative runner's child process exits and calls releaseByLease(),
    // with a bounded safety fallback so a crashed/unresponsive runner never blocks foreground builds.
    this.clearPreemptTimer();
    if (this.preemptExitGraceMs <= 0) {
      this.terminateActive(target, 'preempted');
      return;
    }
    this.preemptGraceTimer = this.clock.setTimeout(() => {
      this.preemptGraceTimer = null;
      if (this.active?.leaseId === target.leaseId) {
        this.terminateActive(target, 'preempted');
      }
    }, this.preemptExitGraceMs);
    this.preemptGraceTimer.unref?.();
  }

  getStatus(): BuildQueueStatus {
    return {
      activeSessionId: this.active?.sessionId ?? null,
      activePriority: this.active?.priority ?? null,
      queueLength: this.queue.length,
      queuedSessionIds: this.queue.map((w) => w.sessionId),
      ...(this.isSpeculativeDeferred() ? { speculativeDeferred: true } : {}),
    };
  }

  acquire(
    sessionId: string,
    opts?: {
      priority?: BuildPriority;
      timeoutMs?: number;
      signal?: AbortSignal;
      onQueued?: (position: number) => void;
      onPreempted?: () => void;
      onTerminate?: LeaseTerminator;
    },
  ): Promise<BuildLease> {
    const priority: BuildPriority = opts?.priority ?? 'foreground';

    // Signal active speculative build to stop; we will wait for its releaseByLease() before
    // starting the foreground build so two astro builds never overlap on CPU/RAM/verify-sandbox.
    if (this.active && this.active.priority === 'speculative' && priority === 'foreground') {
      this.beginPreemption(this.active);
    }

    if (!this.active && (priority === 'foreground' || !this.isSpeculativeDeferred())) {
      const leaseId = crypto.randomUUID();
      this.active = {
        leaseId,
        sessionId,
        priority,
        onPreempted: opts?.onPreempted,
        onTerminate: opts?.onTerminate,
      };
      this.armActiveTimer(leaseId);
      return Promise.resolve({
        leaseId,
        sessionId,
        priority,
        release: () => this.releaseByLease(leaseId),
      });
    }

    const timeoutMs = opts?.timeoutMs ?? this.defaultTimeoutMs;
    return new Promise<BuildLease>((resolve, reject) => {
      const waiterId = crypto.randomUUID();
      const waiter: Waiter = {
        id: waiterId,
        sessionId,
        priority,
        onPosition: opts?.onQueued,
        onPreempted: opts?.onPreempted,
        onTerminate: opts?.onTerminate,
        resolve,
        reject,
        timer: null,
      };

      const cleanup = () => {
        if (waiter.timer) {
          this.clock.clearTimeout(waiter.timer);
          waiter.timer = null;
        }
        const idx = this.queue.indexOf(waiter);
        if (idx !== -1) {
          this.queue.splice(idx, 1);
          this.notifyPositions();
        }
      };

      if (opts?.signal) {
        if (opts.signal.aborted) {
          reject(new Error('Build queue wait aborted'));
          return;
        }
        opts.signal.addEventListener(
          'abort',
          () => {
            cleanup();
            reject(new Error('Build queue wait aborted'));
          },
          { once: true },
        );
      }

      waiter.timer = this.clock.setTimeout(() => {
        cleanup();
        reject(new BuildQueueTimeoutError(timeoutMs));
      }, timeoutMs);
      waiter.timer.unref?.();

      if (priority === 'foreground') {
        let insertAt = this.queue.length;
        for (let i = 0; i < this.queue.length; i++) {
          if (this.queue[i]!.priority === 'speculative') {
            insertAt = i;
            break;
          }
        }
        this.queue.splice(insertAt, 0, waiter);
        // Only notify queued position if waiting behind another foreground job (don't flash "queued"
        // during a ~200ms speculative preemption drain).
        if (!this.active?.preempting) {
          this.notifyPositions();
        }
      } else {
        this.queue.push(waiter);
        this.notifyPositions();
      }
    });
  }

  /**
   * Promotes an active speculative lease to foreground in-place (used when a
   * session coalesces its own in-flight speculative check into a foreground Publish).
   */
  promoteToForeground(leaseId: string): boolean {
    if (this.active?.leaseId !== leaseId || this.active.preempting || this.active.terminating) return false;
    this.active.priority = 'foreground';
    this.active.onPreempted = undefined;
    return true;
  }

  isLeaseActive(leaseId: string): boolean {
    return this.active?.leaseId === leaseId;
  }

  releaseByLease(leaseId: string): boolean {
    if (this.active?.leaseId !== leaseId) return false;
    this.active = null;
    this.clearActiveTimer();
    this.clearPreemptTimer();
    this.pump();
    return true;
  }

  /**
   * Releases any active lock or queued waiters belonging to a session
   * (e.g. when a session's child process exits unexpectedly).
   */
  releaseBySession(sessionId: string): void {
    let removed = false;
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const w = this.queue[i]!;
      if (w.sessionId === sessionId) {
        if (w.timer) this.clock.clearTimeout(w.timer);
        this.queue.splice(i, 1);
        w.reject(new Error('Your draft stopped while waiting for site checks to run.'));
        removed = true;
      }
    }
    if (removed) this.notifyPositions();

    if (this.active?.sessionId === sessionId) {
      this.active = null;
      this.clearActiveTimer();
      this.clearPreemptTimer();
      this.pump();
    }
  }

  private pump(): void {
    if (this.active) return;
    if (this.queue.length === 0) return;

    const deferred = this.isSpeculativeDeferred();
    const idx = this.queue.findIndex((w) => w.priority === 'foreground' || !deferred);
    if (idx === -1) return;

    const [next] = this.queue.splice(idx, 1);
    if (!next) return;
    if (next.timer) {
      this.clock.clearTimeout(next.timer);
      next.timer = null;
    }
    const leaseId = crypto.randomUUID();
    this.active = {
      leaseId,
      sessionId: next.sessionId,
      priority: next.priority,
      onPreempted: next.onPreempted,
      onTerminate: next.onTerminate,
    };
    this.armActiveTimer(leaseId);
    this.notifyPositions();
    next.resolve({
      leaseId,
      sessionId: next.sessionId,
      priority: next.priority,
      release: () => this.releaseByLease(leaseId),
    });
  }

  private notifyPositions(): void {
    this.queue.forEach((w, idx) => {
      const pos = idx + 1;
      if (w.lastPosition !== pos) {
        w.lastPosition = pos;
        w.onPosition?.(pos);
      }
    });
  }
}
