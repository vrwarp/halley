/**
 * Keeping a draft's work safe outside its workspaces host (docs/self-improvement-plan.md,
 * section 6): after every checkpoint the draft's branch is backed up to the control plane's
 * mirror, and at the end of every agent turn its transcript is saved (the last few are kept).
 *
 * Both run off the request path and never fail a user action: a failure is logged and the next
 * checkpoint or turn tries again.
 */
import { realClock, type Clock, type TimerHandle } from './clock.js';
import type { ControlPlaneDb } from './db.js';
import type { WorkspaceDriver } from './drivers/workspace-driver.js';
import { ignore, logger } from './log.js';
import type { RunnerClient } from './runner-client.js';
import { isPublishInFlight } from './session-state.js';

interface KeyState {
  timer: TimerHandle | null;
  /** When the pending (not yet started) request was first made. */
  firstRequestedAt: number;
  running: Promise<void> | null;
  /** A request arrived while the job was running: run once more afterwards. */
  again: boolean;
}

export interface KeyedCoalescerOptions {
  clock?: Clock;
  /** Quiet time after the latest request before the job starts. */
  delayMs: number;
  /** A burst of requests cannot postpone the job beyond this (default 10 x delayMs). */
  maxWaitMs?: number;
  run: (key: string) => Promise<unknown>;
  /** Called with a failed run's error; the next request retries. */
  onError: (key: string, err: unknown) => void;
}

/**
 * Debounces and coalesces a job per key: many requests in a burst become one run, and at most one
 * run per key is in flight (a request during a run causes exactly one more run after it).
 */
export class KeyedCoalescer {
  private readonly clock: Clock;
  private readonly delayMs: number;
  private readonly maxWaitMs: number;
  private readonly states = new Map<string, KeyState>();
  private disposed = false;

  constructor(private readonly opts: KeyedCoalescerOptions) {
    this.clock = opts.clock ?? realClock;
    this.delayMs = Math.max(0, opts.delayMs);
    this.maxWaitMs = opts.maxWaitMs ?? this.delayMs * 10;
  }

  request(key: string): void {
    if (this.disposed) return;
    let st = this.states.get(key);
    if (!st) {
      st = { timer: null, firstRequestedAt: 0, running: null, again: false };
      this.states.set(key, st);
    }
    if (st.running) {
      st.again = true;
      return;
    }
    const now = this.clock.now();
    if (st.timer) {
      // Already armed: push it back, unless this burst has waited long enough
      if (now - st.firstRequestedAt >= this.maxWaitMs) return;
      this.clock.clearTimeout(st.timer);
    } else {
      st.firstRequestedAt = now;
    }
    st.timer = this.clock.setTimeout(() => this.start(key), this.delayMs);
  }

  private start(key: string): void {
    const st = this.states.get(key);
    if (!st || this.disposed) return;
    st.timer = null;
    st.again = false;
    const run = (async () => {
      try {
        await this.opts.run(key);
      } catch (err) {
        this.opts.onError(key, err);
      }
    })().finally(() => {
      if (st.running !== run) return;
      st.running = null;
      if (st.again && !this.disposed) {
        st.again = false;
        this.request(key);
      } else if (!st.timer) {
        this.states.delete(key);
      }
    });
    st.running = run;
  }

  /** Drops whatever is pending for `key` (a run already in flight finishes). */
  forget(key: string): void {
    const st = this.states.get(key);
    if (!st) return;
    this.clock.clearTimeout(st.timer);
    st.timer = null;
    st.again = false;
    if (!st.running) this.states.delete(key);
  }

  /** Keys with a pending or running job. */
  get pendingKeys(): string[] {
    return [...this.states.keys()];
  }

  /** Resolves once the runs in flight right now have settled (pending timers are not waited for). */
  async settled(): Promise<void> {
    await Promise.all([...this.states.values()].map((st) => st.running).filter(Boolean));
  }

  dispose(): void {
    this.disposed = true;
    for (const st of this.states.values()) this.clock.clearTimeout(st.timer);
    this.states.clear();
  }
}

export interface SessionSafetyDeps {
  db: ControlPlaneDb;
  driver: WorkspaceDriver;
  runnerFetch: RunnerClient['runnerFetch'];
  clock?: Clock;
  /** Quiet time after a checkpoint before its branch is backed up (default 2 s). */
  backupDebounceMs?: number;
  /** Quiet time after a turn ends before its transcript is fetched (default 500 ms). */
  captureDebounceMs?: number;
}

export class SessionSafetyService {
  private readonly db: ControlPlaneDb;
  private readonly driver: WorkspaceDriver;
  private readonly runnerFetch: RunnerClient['runnerFetch'];
  private readonly clock: Clock;
  private readonly backups: KeyedCoalescer;
  private readonly captures: KeyedCoalescer;

  constructor(deps: SessionSafetyDeps) {
    this.db = deps.db;
    this.driver = deps.driver;
    this.runnerFetch = deps.runnerFetch;
    this.clock = deps.clock ?? realClock;
    this.backups = new KeyedCoalescer({
      clock: this.clock,
      delayMs: deps.backupDebounceMs ?? 2_000,
      run: (sessionId) => this.backupBranch(sessionId),
      onError: (sessionId, err) =>
        ignore(err, 'branch backup failed; the next checkpoint will try again', { sessionId }),
    });
    this.captures = new KeyedCoalescer({
      clock: this.clock,
      delayMs: deps.captureDebounceMs ?? 500,
      run: (sessionId) => this.captureTranscript(sessionId),
      onError: (sessionId, err) =>
        ignore(err, 'transcript capture failed; the next turn will try again', { sessionId }),
    });
  }

  /** A checkpoint was created in the draft (agent turn, inline edit, undo, restore, sync). */
  noteCheckpoint(sessionId: string): void {
    if (!this.driver.backupSessionBranch) return;
    this.backups.request(sessionId);
  }

  /** The draft's agent finished a turn. */
  noteTurnEnded(sessionId: string): void {
    this.captures.request(sessionId);
  }

  /** The draft is gone: nothing more to do for it. */
  forget(sessionId: string): void {
    this.backups.forget(sessionId);
    this.captures.forget(sessionId);
  }

  /** Backs the branch up now. Public for tests; production goes through noteCheckpoint. */
  async backupBranch(sessionId: string): Promise<'backed_up' | 'skipped'> {
    const session = this.db.getSession(sessionId);
    if (!session || !this.driver.backupSessionBranch) return 'skipped';
    if (session.kind === 'browse' || session.volume_expired_at) return 'skipped';
    // A publish pushes exactly the commit it verified; a backup of HEAD must not race with it
    if (isPublishInFlight(session.publish_state)) return 'skipped';
    await this.driver.backupSessionBranch(session);
    logger.debug('branch backed up to the control plane mirror', { sessionId, branch: session.working_branch });
    return 'backed_up';
  }

  /** Saves the transcript now. Public for tests; production goes through noteTurnEnded. */
  async captureTranscript(sessionId: string): Promise<'captured' | 'skipped'> {
    const session = this.db.getSession(sessionId);
    if (!session?.runner_url) return 'skipped';
    const res = await this.runnerFetch(`${session.runner_url}/internal/transcript`, {
      signal: this.clock.timeoutSignal(15_000),
    });
    if (!res.ok) throw new Error(`Workspace returned HTTP ${res.status} for the transcript`);
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      throw new Error(`Workspace returned a transcript that is not JSON: ${err instanceof Error ? err.message : String(err)}`);
    }
    const entries = (parsed as { entries?: unknown } | null)?.entries;
    // Nothing said yet: an empty capture would only push a real one out of the last few
    if (!Array.isArray(entries) || entries.length === 0) return 'skipped';
    // The draft may have been deleted while the transcript was being fetched
    if (!this.db.getSession(sessionId)) return 'skipped';
    this.db.saveTranscriptCapture(sessionId, text);
    return 'captured';
  }

  /** Waits for backups and captures in flight (tests and shutdown). */
  async settled(): Promise<void> {
    await Promise.all([this.backups.settled(), this.captures.settled()]);
  }

  dispose(): void {
    this.backups.dispose();
    this.captures.dispose();
  }
}
