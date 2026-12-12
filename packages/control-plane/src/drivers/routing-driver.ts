import type { AstroAuditReportDto, BootProgressDto, RuntimeModelConfigDto, WorkspaceSide } from '@halley/shared';
import { realClock, type Clock } from '../clock.js';
import { normalizeSide, type ControlPlaneDb, type SessionRecord } from '../db.js';
import { ignore, logger } from '../log.js';
import type {
  BackedUpBranchSummary,
  BootProgressListener,
  CommitVerification,
  DoctorCheckResult,
  DuplicateMode,
  WarmPoolStatus,
  WarmReservation,
  WorkspaceCrashInfo,
  WorkspaceDriver,
  WorkspaceEndpoint,
} from './workspace-driver.js';

/** Whether the canary workspaces host answers (shown by the improvements status later). */
export type CanaryReachability = 'ok' | 'down';

export interface RoutingDriverDeps {
  clock?: Clock;
  /** How long host-wide calls wait for the canary before carrying on without it. */
  canaryWaitMs?: number;
}

/** A draft that is being moved between hosts cannot be started until the move is over. */
export class DraftMoveInProgressError extends Error {
  readonly moveInProgress = true;
  constructor() {
    super('This draft is being moved to the other version of Halley. It will open again in a moment.');
    this.name = 'DraftMoveInProgressError';
  }
}

/**
 * An improved draft's workspace could not be started because the improved version itself does not
 * answer. The draft's page is safe in the control plane's mirror, so the person can continue it
 * on the normal version (`POST /api/sessions/:id/continue-on-normal`).
 */
export class ImprovedVersionUnreachableError extends Error {
  readonly canContinueOnNormal = true;
  constructor(cause?: unknown) {
    super('The improved version of Halley is not available right now. Your page is safe.', cause === undefined ? undefined : { cause });
    this.name = 'ImprovedVersionUnreachableError';
  }
}

/** Warm reservations remembered until their session row exists (bounded). */
const MAX_TRACKED_WARM_RESERVATIONS = 64;

/**
 * One WorkspaceDriver over two workspaces hosts (docs/self-improvement.md). Every per-session call
 * goes to the host the draft lives on (`session.side`, read fresh from the database). Host-wide
 * calls go to both, and the canary can only ever add a warning: when it is slow or down, the
 * normal side's answer, health and timing are what they would be without it.
 *
 * Only built when `HALLEY_IMPROVEMENTS=full`; otherwise the control plane uses its single driver.
 */
export class RoutingWorkspaceDriver implements WorkspaceDriver {
  private readonly clock: Clock;
  private readonly canaryWaitMs: number;
  /** Side of warm workspaces reserved before their session row was created. */
  private readonly warmSides = new Map<string, WorkspaceSide>();
  /** Drafts being moved between hosts: nothing may start their workspace meanwhile. */
  private readonly heldSessions = new Set<string>();
  /** Improved drafts whose last start failed while the improved version did not answer. */
  private readonly unreachableStarts = new Set<string>();

  constructor(
    private readonly normal: WorkspaceDriver,
    private readonly canary: WorkspaceDriver,
    private readonly db: Pick<ControlPlaneDb, 'getSession'>,
    deps: RoutingDriverDeps = {},
  ) {
    this.clock = deps.clock ?? realClock;
    this.canaryWaitMs = deps.canaryWaitMs ?? 3_000;
  }

  /** The host driver of one side (draft moves talk to a specific host). */
  driverFor(side: WorkspaceSide): WorkspaceDriver {
    return side === 'improved' ? this.canary : this.normal;
  }

  /** The side a session id belongs to: its row, else a warm reservation, else `normal`. */
  sideOfId(sessionId: string): WorkspaceSide {
    const row = this.db.getSession(sessionId);
    if (row) return normalizeSide(row.side);
    return this.warmSides.get(sessionId) ?? 'normal';
  }

  /**
   * Keeps a draft's workspace from being started on either host while it is copied between them
   * (a wake in the middle would let edits land in the copy that is about to be removed). Returns
   * false when the draft is already held.
   */
  holdSession(sessionId: string): boolean {
    if (this.heldSessions.has(sessionId)) return false;
    this.heldSessions.add(sessionId);
    return true;
  }

  releaseSession(sessionId: string): void {
    this.heldSessions.delete(sessionId);
  }

  isSessionHeld(sessionId: string): boolean {
    return this.heldSessions.has(sessionId);
  }

  private sideOf(session: SessionRecord): WorkspaceSide {
    // The row is authoritative: the caller's copy may predate a move
    const row = this.db.getSession(session.id);
    return normalizeSide(row ? row.side : session.side);
  }

  private forSession(session: SessionRecord): WorkspaceDriver {
    return this.driverFor(this.sideOf(session));
  }

  private forId(sessionId: string): WorkspaceDriver {
    return this.driverFor(this.sideOfId(sessionId));
  }

  /**
   * Starts a canary call that the caller does not depend on, and waits for it at most
   * `canaryWaitMs`. A failure is logged; a slow call keeps running in the background.
   */
  private async canaryBestEffort(what: string, fn: () => Promise<unknown> | unknown): Promise<void> {
    const settled = new AbortController();
    const run = (async () => {
      await fn();
    })()
      .catch((err) => ignore(err, `canary: ${what} failed`, {}, 'debug'))
      .finally(() => settled.abort());
    await Promise.race([run, this.clock.sleep(this.canaryWaitMs, settled.signal)]);
  }

  /** Whether the canary workspaces host answers its health check right now. */
  async getCanaryReachability(): Promise<CanaryReachability> {
    if (!this.canary.getSupervisorReadiness) return 'ok';
    try {
      return (await this.canary.getSupervisorReadiness()).ok ? 'ok' : 'down';
    } catch (err) {
      ignore(err, 'canary: readiness check failed', {}, 'debug');
      return 'down';
    }
  }

  // ---- per-session calls: routed by side ----

  setRawWorkspaceToken(sessionId: string, token: string): void {
    this.forId(sessionId).setRawWorkspaceToken?.(sessionId, token);
  }

  ensureRunning(session: SessionRecord): Promise<WorkspaceEndpoint> {
    if (this.heldSessions.has(session.id)) return Promise.reject(new DraftMoveInProgressError());
    return this.startOnItsSide(session, (driver) => driver.ensureRunning(session));
  }

  /**
   * Starts a draft's workspace on its own host. When that is the improved host and the start
   * fails while the host does not answer at all, the failure says so explicitly
   * (`ImprovedVersionUnreachableError`, `canContinueOnNormal`) and the draft is remembered as
   * waiting for the improved version, until a later start works.
   */
  private async startOnItsSide(session: SessionRecord, start: (driver: WorkspaceDriver) => Promise<WorkspaceEndpoint>): Promise<WorkspaceEndpoint> {
    const side = this.sideOf(session);
    try {
      const endpoint = await start(this.driverFor(side));
      this.unreachableStarts.delete(session.id);
      return endpoint;
    } catch (err) {
      if (side !== 'improved' || (await this.getCanaryReachability()) !== 'down') {
        this.unreachableStarts.delete(session.id);
        throw err;
      }
      this.unreachableStarts.add(session.id);
      throw new ImprovedVersionUnreachableError(err);
    }
  }

  /**
   * True for an improved draft whose last start failed because the improved version does not
   * answer: the web app then offers "continue on the normal version" instead of an error.
   */
  canContinueOnNormal(sessionId: string): boolean {
    return this.unreachableStarts.has(sessionId) && this.sideOfId(sessionId) === 'improved';
  }

  stop(session: SessionRecord): Promise<void> {
    return this.forSession(session).stop(session);
  }

  async destroy(session: SessionRecord): Promise<void> {
    await this.forSession(session).destroy(session);
    this.warmSides.delete(session.id);
    this.unreachableStarts.delete(session.id);
  }

  restart(session: SessionRecord): Promise<WorkspaceEndpoint> {
    if (this.heldSessions.has(session.id)) return Promise.reject(new DraftMoveInProgressError());
    return this.startOnItsSide(session, (driver) => (driver.restart ? driver.restart(session) : driver.ensureRunning(session)));
  }

  async pruneNodeModules(session: SessionRecord): Promise<void> {
    await this.forSession(session).pruneNodeModules?.(session);
  }

  /**
   * A copy is made on the source's host. A fresh-from-main draft has nothing to copy, so it is
   * prepared on the target's host. Copying working files between hosts is a draft move, which
   * goes through the backed-up branch instead.
   */
  duplicateWorkspace(source: SessionRecord, target: SessionRecord, mode: DuplicateMode = 'branch-off'): Promise<void> {
    const targetSide = this.sideOf(target);
    if (mode === 'fresh-from-main') return this.driverFor(targetSide).duplicateWorkspace(source, target, mode);
    const sourceSide = this.sideOf(source);
    if (sourceSide !== targetSide) {
      return Promise.reject(
        new Error(`Cannot copy a draft from the ${sourceSide} version to the ${targetSide} version directly`),
      );
    }
    return this.driverFor(sourceSide).duplicateWorkspace(source, target, mode);
  }

  pushSessionBranch(session: SessionRecord, token: string, opts?: { sha?: string }): Promise<void> {
    return this.forSession(session).pushSessionBranch(session, token, opts);
  }

  fetchIntoSession(session: SessionRecord, token: string): Promise<void> {
    return this.forSession(session).fetchIntoSession(session, token);
  }

  async backupSessionBranch(session: SessionRecord, opts?: { sha?: string }): Promise<void> {
    const driver = this.forSession(session);
    if (!driver.backupSessionBranch) throw new Error('Branch backup is not available on this workspaces host');
    await driver.backupSessionBranch(session, opts);
  }

  getBootProgress(sessionId: string): BootProgressDto | null {
    return this.forId(sessionId).getBootProgress?.(sessionId) ?? null;
  }

  getCrashInfo(sessionId: string): WorkspaceCrashInfo | null {
    return this.forId(sessionId).getCrashInfo?.(sessionId) ?? null;
  }

  async getSessionLogs(sessionId: string): Promise<string[]> {
    return (await this.forId(sessionId).getSessionLogs?.(sessionId)) ?? [];
  }

  touchSession(sessionId: string): void {
    this.forId(sessionId).touchSession?.(sessionId);
  }

  isSessionAstroReady(sessionId: string): boolean {
    const driver = this.forId(sessionId);
    if (driver.isSessionAstroReady) return driver.isSessionAstroReady(sessionId);
    const row = this.db.getSession(sessionId);
    return Boolean(row?.astro_url && row.status === 'running');
  }

  // ---- the control plane's mirror is one shared thing; the normal driver answers for it ----

  async removeSessionBranchBackup(session: SessionRecord): Promise<void> {
    await this.normal.removeSessionBranchBackup?.(session);
  }

  async runMirrorMaintenance(): Promise<'ran' | 'skipped'> {
    return (await this.normal.runMirrorMaintenance?.()) ?? 'skipped';
  }

  backedUpBranchHead(session: Pick<SessionRecord, 'working_branch'>): Promise<string | null> {
    if (!this.normal.backedUpBranchHead) return Promise.resolve(null);
    return this.normal.backedUpBranchHead(session);
  }

  /** Publishing from the mirror needs no workspaces host: it works while the canary is down. */
  pushBackedUpBranch(session: SessionRecord, token: string, opts: { sha: string }): Promise<void> {
    if (!this.normal.pushBackedUpBranch) {
      return Promise.reject(new Error('Publishing from the saved copy is not available on this workspaces host'));
    }
    return this.normal.pushBackedUpBranch(session, token, opts);
  }

  protectedPathsInCommit(session: SessionRecord, sha: string): Promise<string[]> {
    if (!this.normal.protectedPathsInCommit) {
      return Promise.reject(new Error('Reading a saved commit is not available on this workspaces host'));
    }
    return this.normal.protectedPathsInCommit(session, sha);
  }

  describeBackedUpBranch(session: SessionRecord, sha: string): Promise<BackedUpBranchSummary> {
    if (!this.normal.describeBackedUpBranch) {
      return Promise.reject(new Error('Reading a saved branch is not available on this workspaces host'));
    }
    return this.normal.describeBackedUpBranch(session, sha);
  }

  // ---- work that must never run on canary code: always the normal host ----

  /** Site checks for an exact commit always run on the normal host, whichever side the draft is on. */
  verifyCommit(session: SessionRecord, sha: string): Promise<CommitVerification> {
    if (!this.normal.verifyCommit) {
      return Promise.reject(new Error('Checking a commit is not available on this workspaces host'));
    }
    return this.normal.verifyCommit(session, sha);
  }

  scanRepository(baseBranch: string): Promise<{ sha: string; report: AstroAuditReportDto; digest: string }> {
    if (!this.normal.scanRepository) {
      return Promise.reject(new Error('Repository scan is not available on this workspaces host'));
    }
    return this.normal.scanRepository(baseBranch);
  }

  // ---- host-wide calls: the normal side decides, the canary is best effort ----

  setBootProgressListener(listener: BootProgressListener): void {
    this.normal.setBootProgressListener?.(listener);
    this.canary.setBootProgressListener?.(listener);
  }

  /** Readiness of the control plane depends on the normal host only. */
  async getSupervisorReadiness(): Promise<{ ok: boolean; error?: string; ageMs?: number }> {
    return (await this.normal.getSupervisorReadiness?.()) ?? { ok: true };
  }

  async runDoctorChecks(): Promise<DoctorCheckResult> {
    const canaryState = this.getCanaryReachability();
    const report: DoctorCheckResult = (await this.normal.runDoctorChecks?.()) ?? {
      ok: true,
      warnings: [],
      errors: [],
      details: {},
    };
    // Never an error: the improved version being unavailable must not mark Halley unhealthy
    const canary: { state: CanaryReachability | 'unknown' } = { state: 'unknown' };
    await this.canaryBestEffort('doctor check', async () => {
      canary.state = await canaryState;
    });
    const warnings = [...report.warnings];
    if (canary.state === 'down') warnings.push('The improved version (canary workspaces host) is not reachable.');
    return { ...report, warnings, details: { ...report.details, canary: canary.state } };
  }

  async reconcileSessions(): Promise<void> {
    const canaryRun = this.canaryBestEffort('reconcile', () => this.canary.reconcileSessions?.());
    try {
      await this.normal.reconcileSessions?.();
    } finally {
      await canaryRun;
    }
  }

  async ensureReconciledOnce(): Promise<void> {
    // Not awaited: session lists must not wait for a canary that is down
    void this.canaryBestEffort('initial reconcile', () => this.canary.ensureReconciledOnce?.());
    await this.normal.ensureReconciledOnce?.();
  }

  startWarmPool(): void {
    this.normal.startWarmPool?.();
    try {
      this.canary.startWarmPool?.();
    } catch (err) {
      ignore(err, 'canary: starting warm pool failed');
    }
  }

  async stopWarmPool(): Promise<void> {
    const canaryRun = this.canaryBestEffort('stop warm pool', () => this.canary.stopWarmPool?.());
    try {
      await this.normal.stopWarmPool?.();
    } finally {
      await canaryRun;
    }
  }

  /** Takes a warm workspace from the asked side only (never the other host's as a substitute). */
  async reserveWarmWorkspace(opts?: { side?: WorkspaceSide }): Promise<WarmReservation | null> {
    const side = normalizeSide(opts?.side);
    const reserved = (await this.driverFor(side).reserveWarmWorkspace?.(opts)) ?? null;
    if (reserved && side === 'improved') {
      this.warmSides.set(reserved.id, side);
      if (this.warmSides.size > MAX_TRACKED_WARM_RESERVATIONS) {
        const oldest = this.warmSides.keys().next().value;
        if (oldest !== undefined) this.warmSides.delete(oldest);
      }
    }
    return reserved;
  }

  async releaseWarmWorkspace(id: string): Promise<void> {
    const side = this.sideOfId(id);
    this.warmSides.delete(id);
    await this.driverFor(side).releaseWarmWorkspace?.(id);
  }

  getWarmPoolStatus(): WarmPoolStatus {
    return this.normal.getWarmPoolStatus?.() ?? { enabled: false, target: 0, ready: 0, warming: 0 };
  }

  notifyMirrorUpdated(baseBranch: string): void {
    this.normal.notifyMirrorUpdated?.(baseBranch);
    try {
      this.canary.notifyMirrorUpdated?.(baseBranch);
    } catch (err) {
      ignore(err, 'canary: mirror notify failed', { baseBranch }, 'debug');
    }
  }

  deferSpeculativeBuilds(durationMs: number): void {
    this.normal.deferSpeculativeBuilds?.(durationMs);
    try {
      this.canary.deferSpeculativeBuilds?.(durationMs);
    } catch (err) {
      ignore(err, 'canary: defer speculative builds failed', {}, 'debug');
    }
  }

  async broadcastModelConfig(next: RuntimeModelConfigDto): Promise<{ updatedSessions: number; updatedWarmSlots: number }> {
    const zero = { updatedSessions: 0, updatedWarmSlots: 0 };
    const canary = { result: zero };
    const canaryRun = this.canaryBestEffort('model config broadcast', async () => {
      canary.result = (await this.canary.broadcastModelConfig?.(next)) ?? zero;
    });
    const normalResult = (await this.normal.broadcastModelConfig?.(next)) ?? zero;
    await canaryRun;
    return {
      updatedSessions: normalResult.updatedSessions + canary.result.updatedSessions,
      updatedWarmSlots: normalResult.updatedWarmSlots + canary.result.updatedWarmSlots,
    };
  }

  async close(): Promise<void> {
    const results = await Promise.allSettled([
      Promise.resolve(this.normal.close?.()),
      Promise.resolve(this.canary.close?.()),
    ]);
    for (const [i, r] of results.entries()) {
      if (r.status === 'rejected') {
        logger.warn('closing workspaces host driver failed', { side: i === 0 ? 'normal' : 'improved', err: r.reason });
      }
    }
  }
}
