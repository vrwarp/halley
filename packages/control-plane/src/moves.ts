/**
 * Moving a draft between the normal and the improved version (docs/self-improvement-plan.md,
 * sections 3 and 6; contract in docs/self-improvement.md, "Draft moves").
 *
 * - To improved: the whole workspace travels (files, checkpoints, uploads, page requests and the
 *   conversation store). The control plane streams it from the normal host to the canary host.
 * - Back to normal: only the files travel, from the branch backup in the control plane's mirror;
 *   the new conversation starts from a handoff note and the old thread stays readable.
 * - Continue on normal: the same, as a new draft, when the improved version cannot be reached. The
 *   improved draft is not touched.
 *
 * Everything here is inert unless `HALLEY_IMPROVEMENTS=full`.
 */
import type { HandoffReason, MoveDrillResult, UserDto, WorkspaceSide } from '@halley/shared';
import { deriveWorkspaceToken } from '@halley/shared/auth';
import { realClock, type Clock, type IdGenerator } from './clock.js';
import type { HalleyConfig } from './config.js';
import { isContributorUser, normalizeSide, type ControlPlaneDb, type SessionRecord } from './db.js';
import type { CanaryReachability } from './drivers/routing-driver.js';
import type { WorkspaceDriver, WorkspaceEndpoint } from './drivers/workspace-driver.js';
import { ignore, logger } from './log.js';
import { handoffSummaryOf, resolveHandoffNote, type HandoffNote } from './move-handoff.js';
import { hashWorkspaceToken } from './proxy/llm-proxy.js';
import type { RunnerClient } from './runner-client.js';
import { isPublishInFlight } from './session-state.js';

/** A move that cannot be done as asked. `message` is plain language for the person; `status` is HTTP. */
export class MoveError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404 | 409 | 502 | 503,
    /** True when the person can use "continue on normal" instead. */
    readonly canContinueOnNormal = false,
  ) {
    super(message);
    this.name = 'MoveError';
  }
}

/** How long the move drill waits for the improved host to answer after a build's restart. */
const DRILL_HOST_WAIT_MS = 20_000;

/** The part of the routing driver the moves use (tests pass a fake). */
export interface MoveHosts {
  driverFor(side: WorkspaceSide): WorkspaceDriver;
  getCanaryReachability(): Promise<CanaryReachability>;
  holdSession(sessionId: string): boolean;
  releaseSession(sessionId: string): void;
  /** Starts the draft on the host its row names. */
  ensureRunning(session: SessionRecord): Promise<WorkspaceEndpoint>;
}

export interface DraftMoveDeps {
  config: Pick<HalleyConfig, 'improvementsLevel' | 'sessionSecret' | 'repo' | 'baseBranch'>;
  db: ControlPlaneDb;
  /** Null unless the level is `full` (and no custom driver was injected). */
  routing: MoveHosts | null;
  runnerFetch: RunnerClient['runnerFetch'];
  clock?: Clock;
  randomUUID?: IdGenerator;
  /** Saves the transcript of a running draft now (best effort before a move back). */
  captureTranscript?: (sessionId: string) => Promise<unknown>;
  isPublishActive?: (sessionId: string) => boolean;
  /** The salvage model call for one draft, or null when none may be made. */
  salvagerFor?: (session: SessionRecord) => ((fragments: string) => Promise<string | null>) | null;
  /** The draft's row changed (side, status): open editors should refresh. */
  onSessionChanged?: (sessionId: string) => void;
}

/** Who may move a draft: its owner (also after a takeover), or any editor, staff editor or admin. */
export function canMoveSession(
  s: Pick<SessionRecord, 'kind' | 'owner_user_id' | 'original_owner_user_id'>,
  user: Pick<UserDto, 'id' | 'isAdmin'> & Partial<Pick<UserDto, 'isStaffEditor' | 'role'>>,
): boolean {
  if (s.kind === 'browse') return false;
  if (s.owner_user_id === user.id) return true;
  if (s.original_owner_user_id && s.original_owner_user_id === user.id) return true;
  return !isContributorUser(user);
}

const NOT_AVAILABLE = 'Moving drafts between versions is not turned on for this Halley.';
const OLD_HOST = 'This version of the workspaces host cannot move drafts yet.';

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

type MoveHost = WorkspaceDriver &
  Required<
    Pick<
      WorkspaceDriver,
      | 'backupSessionBranch'
      | 'backedUpBranchHead'
      | 'exportWorkspace'
      | 'importWorkspace'
      | 'createWorkspaceFromBranch'
      | 'removeWorkspace'
    >
  >;

function asMoveHost(driver: WorkspaceDriver): MoveHost {
  const needed = [
    'backupSessionBranch',
    'backedUpBranchHead',
    'exportWorkspace',
    'importWorkspace',
    'createWorkspaceFromBranch',
    'removeWorkspace',
  ] as const;
  for (const name of needed) {
    if (typeof driver[name] !== 'function') throw new MoveError(OLD_HOST, 503);
  }
  return driver as MoveHost;
}

export class DraftMoveService {
  private readonly db: ControlPlaneDb;
  private readonly clock: Clock;
  private readonly randomUUID: IdGenerator;

  constructor(private readonly deps: DraftMoveDeps) {
    this.db = deps.db;
    this.clock = deps.clock ?? realClock;
    this.randomUUID = deps.randomUUID ?? (() => crypto.randomUUID());
  }

  /** Whether moves exist at all on this install. */
  get enabled(): boolean {
    return this.deps.config.improvementsLevel === 'full' && this.deps.routing !== null;
  }

  private hosts(): MoveHosts {
    if (!this.enabled || !this.deps.routing) throw new MoveError(NOT_AVAILABLE, 404);
    return this.deps.routing;
  }

  /** Checks that apply to every move: an open, unpublished edit draft that is not being published. */
  private assertMovable(session: SessionRecord): void {
    if (session.kind === 'browse') throw new MoveError('Browse & Ask chats cannot be moved.', 400);
    if (session.status === 'published' || session.status === 'merged') {
      throw new MoveError('This draft has already been published, so there is nothing to move.', 409);
    }
    if (session.volume_expired_at) throw new MoveError('The files of this draft are no longer stored.', 409);
    if (isPublishInFlight(session.publish_state) || this.deps.isPublishActive?.(session.id)) {
      throw new MoveError('This draft is being published. Move it when publishing has finished.', 409);
    }
  }

  /** No agent turn may be running (asked from the runner when the draft is awake). */
  private async assertNoTurnRunning(session: SessionRecord): Promise<void> {
    if (!session.runner_url || session.status !== 'running') return;
    let live: { busy?: unknown; queuedCount?: unknown } | undefined;
    try {
      const res = await this.deps.runnerFetch(`${session.runner_url}/internal/transcript`, {
        signal: this.clock.timeoutSignal(5_000),
      });
      if (!res.ok) return;
      live = ((await res.json()) as { live?: { busy?: unknown; queuedCount?: unknown } } | null)?.live;
    } catch (err) {
      // A runner that does not answer is not working on a turn; the move stops it anyway
      ignore(err, 'move: asking the workspace whether a turn is running failed', { sessionId: session.id }, 'debug');
      return;
    }
    if (live?.busy === true || (typeof live?.queuedCount === 'number' && live.queuedCount > 0)) {
      throw new MoveError('Halley is still working on this draft. Wait until it has finished, then move it.', 409);
    }
  }

  /** Commits pending edits in a running draft so the saved branch holds everything. Best effort. */
  private async checkpointIfRunning(session: SessionRecord, summary: string): Promise<void> {
    if (!session.runner_url || session.status !== 'running') return;
    try {
      const res = await this.deps.runnerFetch(`${session.runner_url}/internal/git/checkpoint`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ summary }),
        signal: this.clock.timeoutSignal(20_000),
      });
      if (!res.ok) logger.warn('move: checkpoint before the move was refused', { sessionId: session.id, status: res.status });
    } catch (err) {
      ignore(err, 'move: checkpoint before the move failed', { sessionId: session.id });
    }
  }

  /** Starts the draft's workspace in the background, as opening it would. */
  private wake(session: SessionRecord): void {
    const routing = this.deps.routing;
    if (!routing) return;
    const starting =
      this.db.transitionSession(session.id, {
        fromStatuses: ['sleeping', 'error'],
        patch: { status: 'starting', publish_error: null },
      }) ?? this.db.getSession(session.id);
    if (!starting) return;
    this.deps.onSessionChanged?.(session.id);
    void routing.ensureRunning(starting).then(
      () => this.deps.onSessionChanged?.(session.id),
      (err) => {
        logger.warn('move: starting the draft after the move failed', { sessionId: session.id, err });
        this.db.transitionSession(session.id, {
          expectedEpoch: starting.lease_epoch,
          patch: { status: 'error', publish_error: String(err) },
        });
      },
    );
  }

  private async buildNote(
    session: SessionRecord,
    opts: { reason: HandoffReason; headSha: string | null; canaryUp: boolean },
  ): Promise<HandoffNote> {
    const hosts = this.hosts();
    const canary = hosts.driverFor('improved');
    const normal = hosts.driverFor('normal');
    return resolveHandoffNote(
      {
        db: this.db,
        exportTranscript: opts.canaryUp
          ? async () => {
              const latest = this.db.getSession(session.id) ?? session;
              // The host driver itself: the draft may be held for the move
              const runnerUrl =
                latest.runner_url && latest.status === 'running'
                  ? latest.runner_url
                  : (await canary.ensureRunning(latest)).runnerUrl;
              const res = await this.deps.runnerFetch(`${runnerUrl}/internal/transcript`, {
                signal: this.clock.timeoutSignal(15_000),
              });
              if (!res.ok) throw new Error(`Workspace returned HTTP ${res.status} for the transcript`);
              return res.text();
            }
          : null,
        salvage: this.deps.salvagerFor?.(session) ?? null,
        describeBranch:
          opts.headSha && normal.describeBackedUpBranch
            ? () => normal.describeBackedUpBranch!(session, opts.headSha!)
            : null,
      },
      session,
      { reason: opts.reason, headSha: opts.headSha },
    );
  }

  /**
   * Moves a draft to the improved version with its whole conversation. On any failure the draft
   * stays on the normal version as it was and whatever reached the improved host is removed.
   */
  async moveToImproved(input: SessionRecord): Promise<SessionRecord> {
    const hosts = this.hosts();
    const session = this.db.getSession(input.id);
    if (!session) throw new MoveError('This draft no longer exists.', 404);
    this.assertMovable(session);
    if (normalizeSide(session.side) !== 'normal') {
      throw new MoveError('This draft is already on the improved version.', 409);
    }
    await this.assertNoTurnRunning(session);
    if ((await hosts.getCanaryReachability()) !== 'ok') {
      throw new MoveError('The improved version cannot be reached right now. Your draft stays where it is.', 503);
    }
    const normal = asMoveHost(hosts.driverFor('normal'));
    const canary = asMoveHost(hosts.driverFor('improved'));
    if (!hosts.holdSession(session.id)) throw new MoveError('This draft is already being moved.', 409);

    let flipped: SessionRecord | null = null;
    let reachedCanary = false;
    try {
      await this.checkpointIfRunning(session, 'Before moving to the improved version');
      await normal.backupSessionBranch(this.db.getSession(session.id) ?? session);
      await normal.stop(this.db.getSession(session.id) ?? session);
      const stopped = this.db.getSession(session.id);
      if (!stopped) throw new MoveError('This draft was deleted while it was being moved.', 404);

      const exported = await normal.exportWorkspace(session.id);
      reachedCanary = true;
      let imported: Awaited<ReturnType<MoveHost['importWorkspace']>>;
      try {
        imported = await canary.importWorkspace(session.id, exported.body, { headSha: exported.headSha });
      } catch (err) {
        if (!exported.body.locked) {
          await exported.body.cancel().catch((e) => ignore(e, 'move: cancelling the export failed', { sessionId: session.id }, 'debug'));
        }
        throw err;
      }
      if (imported.headSha !== exported.headSha) {
        throw new Error(
          `the copy is at ${imported.headSha.slice(0, 7)} but the draft is at ${exported.headSha.slice(0, 7)}`,
        );
      }

      // One transition: from here on every call for this draft goes to the improved host
      flipped = this.db.transitionSession(session.id, {
        expectedEpoch: stopped.lease_epoch,
        bumpEpoch: true,
        patch: {
          side: 'improved',
          status: 'sleeping',
          runner_url: null,
          astro_url: null,
          node_modules_pruned_at: null,
          publish_error: null,
        },
      });
      if (!flipped) throw new Error('the draft changed while it was being copied');
      logger.info('draft moved to the improved version', {
        sessionId: session.id,
        headSha: exported.headSha,
        conversationStore: imported.conversationStore,
      });
      // Only now, with the copy verified and the row pointing at it, the old workspace goes
      await normal.removeWorkspace(session.id).catch((err) =>
        logger.warn('move: removing the old workspace on the normal host failed (it is no longer used)', {
          sessionId: session.id,
          err,
        }),
      );
    } catch (err) {
      if (!flipped && reachedCanary) {
        await canary.removeWorkspace(session.id).catch((e) =>
          logger.warn('move: removing the partial copy on the improved host failed', { sessionId: session.id, err: e }),
        );
      }
      if (!flipped) {
        logger.warn('moving a draft to the improved version failed; it stays on normal', { sessionId: session.id, err });
        hosts.releaseSession(session.id);
        const current = this.db.getSession(session.id);
        if (current) this.wake(current);
        if (err instanceof MoveError) throw err;
        throw new MoveError(
          `Your draft could not be moved and stays on the normal version, unchanged. (${message(err)})`,
          502,
        );
      }
    } finally {
      hosts.releaseSession(session.id);
    }
    this.wake(flipped!);
    return this.db.getSession(session.id) ?? flipped!;
  }

  /**
   * Moves a draft back to the normal version: the same draft, its files from the branch backup,
   * a new conversation that starts from a handoff note. Needs the improved host to be reachable
   * (otherwise `continueOnNormal` is the way). On failure the draft stays on the improved version.
   */
  async moveToNormal(input: SessionRecord, reason: HandoffReason = 'move'): Promise<SessionRecord> {
    const hosts = this.hosts();
    const session = this.db.getSession(input.id);
    if (!session) throw new MoveError('This draft no longer exists.', 404);
    this.assertMovable(session);
    if (normalizeSide(session.side) !== 'improved') {
      throw new MoveError('This draft is already on the normal version.', 409);
    }
    if ((await hosts.getCanaryReachability()) !== 'ok') {
      throw new MoveError(
        'The improved version cannot be reached right now. Your page is safe: you can continue it on the normal version.',
        503,
        true,
      );
    }
    await this.assertNoTurnRunning(session);
    const normal = asMoveHost(hosts.driverFor('normal'));
    const canary = asMoveHost(hosts.driverFor('improved'));
    if (!hosts.holdSession(session.id)) throw new MoveError('This draft is already being moved.', 409);

    let flipped: SessionRecord | null = null;
    let reachedNormal = false;
    try {
      await this.checkpointIfRunning(session, 'Before moving to the normal version');
      if (session.runner_url && session.status === 'running' && this.deps.captureTranscript) {
        await this.deps
          .captureTranscript(session.id)
          .catch((err) => ignore(err, 'move: saving the conversation before the move failed', { sessionId: session.id }));
      }
      await canary.backupSessionBranch(this.db.getSession(session.id) ?? session);
      const headSha = await normal.backedUpBranchHead(session);
      if (!headSha) throw new Error('no saved copy of the draft was found');
      const note = await this.buildNote(session, { reason, headSha, canaryUp: true });

      await canary.stop(this.db.getSession(session.id) ?? session);
      const stopped = this.db.getSession(session.id);
      if (!stopped) throw new MoveError('This draft was deleted while it was being moved.', 404);

      reachedNormal = true;
      const created = await normal.createWorkspaceFromBranch(stopped, {
        branch: stopped.working_branch,
        sha: headSha,
        handoffNote: note.note,
      });
      if (created.headSha !== headSha) {
        throw new Error(`the copy is at ${created.headSha.slice(0, 7)} but the draft is at ${headSha.slice(0, 7)}`);
      }

      flipped = this.db.transaction(() => {
        const row = this.db.transitionSession(session.id, {
          expectedEpoch: stopped.lease_epoch,
          bumpEpoch: true,
          patch: {
            side: 'normal',
            status: 'sleeping',
            runner_url: null,
            astro_url: null,
            node_modules_pruned_at: null,
            publish_error: null,
          },
        });
        if (!row) return null;
        this.db.saveDraftHandoff({
          sessionId: session.id,
          fromSessionId: session.id,
          fromTitle: session.title,
          reason,
          source: note.source,
          note: note.note,
          transcriptJson: note.transcriptJson,
          headSha,
        });
        return row;
      });
      if (!flipped) throw new Error('the draft changed while it was being copied');
      logger.info('draft moved back to the normal version', { sessionId: session.id, headSha, noteSource: note.source });
      // The improved copy is closed in favour of the normal one, now that the normal one is verified
      await canary.removeWorkspace(session.id).catch((err) =>
        logger.warn('move: removing the old workspace on the improved host failed (it is no longer used)', {
          sessionId: session.id,
          err,
        }),
      );
    } catch (err) {
      if (!flipped && reachedNormal) {
        await normal.removeWorkspace(session.id).catch((e) =>
          logger.warn('move: removing the partial copy on the normal host failed', { sessionId: session.id, err: e }),
        );
      }
      if (!flipped) {
        logger.warn('moving a draft back to normal failed; it stays on improved', { sessionId: session.id, err });
        hosts.releaseSession(session.id);
        const current = this.db.getSession(session.id);
        if (current) this.wake(current);
        if (err instanceof MoveError) throw err;
        throw new MoveError(
          `Your draft could not be moved and stays on the improved version, unchanged. (${message(err)})`,
          502,
        );
      }
    } finally {
      hosts.releaseSession(session.id);
    }
    this.wake(flipped!);
    return this.db.getSession(session.id) ?? flipped!;
  }

  /**
   * Starts a new draft on the normal version from the last saved state of an improved draft, with
   * a handoff note. Works while the improved host is completely unreachable, and never changes
   * the improved draft: it and its conversation are there when the improved version returns.
   */
  async continueOnNormal(
    input: SessionRecord,
    opts: { reason?: HandoffReason } = {},
  ): Promise<SessionRecord> {
    const hosts = this.hosts();
    const session = this.db.getSession(input.id);
    if (!session) throw new MoveError('This draft no longer exists.', 404);
    this.assertMovable(session);
    if (normalizeSide(session.side) !== 'improved') {
      throw new MoveError('This draft is already on the normal version.', 409);
    }
    const reason = opts.reason ?? 'canary_down';
    const normal = asMoveHost(hosts.driverFor('normal'));
    const canary = hosts.driverFor('improved');
    const canaryUp = (await hosts.getCanaryReachability()) === 'ok';

    // The newest saved copy, when the improved host can still be asked; never required
    if (canaryUp && canary.backupSessionBranch) {
      const settled = new AbortController();
      await Promise.race([
        canary
          .backupSessionBranch(session)
          .catch((err) => ignore(err, 'continue on normal: refreshing the saved copy failed', { sessionId: session.id }))
          .finally(() => settled.abort()),
        this.clock.sleep(20_000, settled.signal),
      ]);
    }
    const headSha = await normal.backedUpBranchHead(session);
    if (!headSha && session.changed_files_count > 0) {
      throw new MoveError(
        'No saved copy of this draft was found, so it cannot be continued on the normal version yet. It is still on the improved version.',
        409,
      );
    }
    const note = await this.buildNote(session, { reason, headSha, canaryUp });

    const id = this.randomUUID();
    const workingBranch = `halley/${session.slug}-${id.slice(0, 6)}`;
    const rawToken = deriveWorkspaceToken(this.deps.config.sessionSecret, id, 0);
    const copy = this.db.transaction(() => {
      const created = this.db.createSession({
        id,
        title: session.title,
        slug: session.slug,
        kind: 'continuation',
        parentSessionId: session.id,
        ownerUserId: session.owner_user_id,
        repo: session.repo,
        baseBranch: session.base_branch,
        workingBranch,
        baseSha: headSha ? session.base_sha : '',
        volumeName: `halley-ws-${id}`,
        workspaceTokenHash: hashWorkspaceToken(rawToken),
        side: 'normal',
      });
      this.db.updateSession(created.id, {
        status: 'sleeping',
        title_source: session.title_source,
        ...(headSha && session.changed_files_count > 0
          ? { changed_files_count: session.changed_files_count, changed_files_json: session.changed_files_json }
          : {}),
      });
      this.db.saveDraftHandoff({
        sessionId: created.id,
        fromSessionId: session.id,
        fromTitle: session.title,
        reason,
        source: note.source,
        note: note.note,
        transcriptJson: note.transcriptJson,
        headSha,
      });
      return this.db.getSession(created.id) ?? created;
    });

    try {
      if (headSha) {
        const created = await normal.createWorkspaceFromBranch(copy, {
          branch: session.working_branch,
          sha: headSha,
          handoffNote: note.note,
        });
        if (created.headSha !== headSha) {
          throw new Error(`the copy is at ${created.headSha.slice(0, 7)} but the saved draft is at ${headSha.slice(0, 7)}`);
        }
      }
    } catch (err) {
      logger.warn('continue on normal failed; the improved draft is untouched', { sessionId: session.id, err });
      this.db.deleteSession(copy.id);
      await normal
        .removeWorkspace(copy.id)
        .catch((e) => logger.warn('continue on normal: removing the partial workspace failed', { sessionId: copy.id, err: e }));
      throw new MoveError(
        `The draft could not be continued on the normal version. Nothing was changed; it is still on the improved version. (${message(err)})`,
        502,
      );
    }
    normal.setRawWorkspaceToken?.(copy.id, rawToken);
    logger.info('draft continued on the normal version', {
      sessionId: copy.id,
      fromSessionId: session.id,
      headSha,
      noteSource: note.source,
      canaryUp,
    });

    if (headSha) {
      this.wake(copy);
    } else {
      // Nothing was saved: a fresh draft from the live site, told about the note once it runs
      const starting = this.db.transitionSession(copy.id, { fromStatuses: ['sleeping'], patch: { status: 'starting' } }) ?? copy;
      void hosts
        .ensureRunning(starting)
        .then((ep) =>
          this.deps.runnerFetch(`${ep.runnerUrl}/internal/context-note`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ note: note.note, persist: true }),
            signal: this.clock.timeoutSignal(15_000),
          }),
        )
        .catch((err) => {
          logger.warn('continue on normal: starting the new draft failed', { sessionId: copy.id, err });
          this.db.transitionSession(copy.id, {
            expectedEpoch: starting.lease_epoch,
            patch: { status: 'error', publish_error: String(err) },
          });
        });
    }
    return this.db.getSession(copy.id) ?? copy;
  }

  /** Waits until the draft's agent runtime answers (its conversation store is open by then). */
  private async waitForAgent(runnerUrl: string, timeoutMs = 90_000): Promise<void> {
    const deadline = this.clock.now() + timeoutMs;
    for (;;) {
      try {
        const res = await this.deps.runnerFetch(`${runnerUrl}/internal/debug/trace`, {
          signal: this.clock.timeoutSignal(10_000),
        });
        if (res.ok) return;
        if (res.status !== 503) throw new Error(`the agent runtime answered HTTP ${res.status}`);
      } catch (err) {
        if (this.clock.now() >= deadline) throw err;
        ignore(err, 'move drill: agent runtime not reachable yet', {}, 'debug');
      }
      if (this.clock.now() >= deadline) throw new Error('the agent runtime did not start in time');
      await this.clock.sleep(1_000);
    }
  }

  /**
   * The move drill, run after a build goes live: a scratch draft from the base branch is moved to
   * the improved version (conversation store opens, HEAD matches), moved back (handoff note
   * written), and removed from both hosts. Leaves nothing a person could see.
   */
  async runMoveDrill(): Promise<MoveDrillResult> {
    const steps: MoveDrillResult['steps'] = [];
    const step = async (name: string, fn: () => Promise<string>): Promise<boolean> => {
      try {
        steps.push({ name, ok: true, detail: await fn() });
        return true;
      } catch (err) {
        steps.push({ name, ok: false, detail: message(err) });
        return false;
      }
    };
    if (!this.enabled || !this.deps.routing) {
      return { ok: false, steps: [{ name: 'available', ok: false, detail: NOT_AVAILABLE }] };
    }
    const hosts = this.deps.routing;
    const { config } = this.deps;
    const id = `drill-${this.randomUUID()}`;
    const branch = `halley/move-drill-${id.slice(6, 12)}`;
    const rawToken = deriveWorkspaceToken(config.sessionSecret, id, 0);
    const found: { normal?: MoveHost; canary?: MoveHost; ownerId?: string } = {};
    let headSha = '';
    let ok = false;
    try {
      const ready = await step('hosts', async () => {
        found.normal = asMoveHost(hosts.driverFor('normal'));
        found.canary = asMoveHost(hosts.driverFor('improved'));
        // The drill starts moments after the improved host was restarted with the new build. A
        // health check that failed during that restart is remembered for a few seconds, so one
        // "down" answer is not proof: it gets a short, bounded time to answer before the drill fails.
        const deadline = this.clock.now() + DRILL_HOST_WAIT_MS;
        while ((await hosts.getCanaryReachability()) !== 'ok') {
          if (this.clock.now() >= deadline) throw new Error('the improved version is not reachable');
          await this.clock.sleep(1_000);
        }
        return 'both workspaces hosts answer';
      });
      const n = found.normal;
      const c = found.canary;
      if (!ready || !n || !c) return { ok: false, steps };

      const started = await step('create', async () => {
        // A private (Browse & Ask kind) draft of a system user: no person can see it in any list
        found.ownerId = this.db.upsertUser({ email: DRILL_USER_EMAIL, name: 'Halley move drill', picture: null }).id;
        this.db.createSession({
          id,
          title: 'Move drill',
          slug: 'move-drill',
          kind: 'browse',
          ownerUserId: found.ownerId,
          repo: config.repo,
          baseBranch: config.baseBranch,
          workingBranch: branch,
          volumeName: `halley-ws-${id}`,
          workspaceTokenHash: hashWorkspaceToken(rawToken),
          side: 'normal',
        });
        n.setRawWorkspaceToken?.(id, rawToken);
        const ep = await n.ensureRunning(this.db.getSession(id)!);
        await this.waitForAgent(ep.runnerUrl);
        await n.backupSessionBranch(this.db.getSession(id)!);
        const head = await n.backedUpBranchHead({ working_branch: branch });
        if (!head) throw new Error('the scratch draft was not saved to the mirror');
        headSha = head;
        return `scratch draft on normal at ${head.slice(0, 7)}`;
      });
      if (!started) return { ok: false, steps };

      const there = await step('move to improved', async () => {
        await n.stop(this.db.getSession(id)!);
        const exported = await n.exportWorkspace(id);
        const imported = await c.importWorkspace(id, exported.body, { headSha: exported.headSha });
        if (imported.headSha !== headSha) {
          throw new Error(`HEAD is ${imported.headSha.slice(0, 7)} on improved, ${headSha.slice(0, 7)} on normal`);
        }
        if (imported.conversationStore !== 'ok') throw new Error('the conversation store did not arrive');
        this.db.transitionSession(id, {
          bumpEpoch: true,
          patch: { side: 'improved', status: 'sleeping', runner_url: null, astro_url: null },
        });
        await n.removeWorkspace(id);
        return `HEAD ${imported.headSha.slice(0, 7)} on both sides; the conversation store arrived intact`;
      });
      if (!there) return { ok: false, steps };

      const opened = await step('open on improved', async () => {
        const ep = await c.ensureRunning(this.db.getSession(id)!);
        await this.waitForAgent(ep.runnerUrl);
        return 'the improved build opened the conversation store';
      });
      if (!opened) return { ok: false, steps };

      ok = await step('move back', async () => {
        const session = this.db.getSession(id)!;
        await c.backupSessionBranch(session);
        const head = await n.backedUpBranchHead(session);
        if (head !== headSha) throw new Error(`the saved copy is at ${(head ?? 'nothing').slice(0, 7)}`);
        const note = await this.buildNote(session, { reason: 'drill', headSha: head, canaryUp: true });
        if (!note.note.trim()) throw new Error('no handoff note was written');
        await c.stop(this.db.getSession(id)!);
        const made = await n.createWorkspaceFromBranch(this.db.getSession(id)!, {
          branch,
          sha: head,
          handoffNote: note.note,
        });
        if (made.headSha !== headSha) throw new Error(`HEAD is ${made.headSha.slice(0, 7)} after the move back`);
        this.db.transitionSession(id, {
          bumpEpoch: true,
          patch: { side: 'normal', status: 'sleeping', runner_url: null, astro_url: null },
        });
        return `files back on normal at ${made.headSha.slice(0, 7)}; handoff note from ${note.source}`;
      });
    } finally {
      // Both hosts, the mirror branch, the row and the system user go, whatever happened
      const cleaned = await step('clean up', async () => {
        const problems: string[] = [];
        for (const [name, host] of [
          ['normal', found.normal],
          ['improved', found.canary],
        ] as Array<[string, MoveHost | undefined]>) {
          if (!host) continue;
          await host.removeWorkspace(id).catch((err) => problems.push(`${name}: ${message(err)}`));
        }
        const row = this.db.getSession(id);
        if (row) {
          await found.normal?.removeSessionBranchBackup?.(row).catch((err: unknown) => problems.push(`mirror: ${message(err)}`));
          this.db.deleteSession(id);
        }
        if (found.ownerId) {
          try {
            this.db.prepared('DELETE FROM users WHERE id = ? AND email = ?').run(found.ownerId, DRILL_USER_EMAIL);
          } catch (err) {
            // Another drill's scratch draft still refers to the system user: it removes it later
            ignore(err, 'move drill: removing the system user failed', {}, 'debug');
          }
        }
        if (problems.length > 0) throw new Error(problems.join('; '));
        return 'scratch draft removed from both hosts';
      });
      if (!cleaned) {
        ok = false;
        logger.warn('move drill: clean-up was incomplete', { id });
      }
    }
    return { ok, steps };
  }
}

/** Owner of the move drill's scratch drafts (never signs in). */
export const DRILL_USER_EMAIL = 'move-drill@halley.invalid';

/**
 * The earlier thread of a draft that came back from the improved version, in the shape the
 * transcript route's `priorThread` has. Null when the draft has no handoff with a transcript.
 */
export function priorThreadFromHandoff(
  db: Pick<ControlPlaneDb, 'getLatestDraftHandoff'>,
  session: Pick<SessionRecord, 'id' | 'status'>,
): {
  parentSessionId: string;
  parentTitle: string;
  parentStatus: string;
  parentPublishedAt: string;
  entries: unknown[];
  /**
   * Present for a thread that ended with a move between versions. `summary` is the readable part
   * of the note the new conversation started from (for every source, so the editor can show it
   * when the earlier thread itself could not be read).
   */
  handoff: { reason: string; source: string; summary: string };
} | null {
  const handoff = db.getLatestDraftHandoff(session.id);
  if (!handoff) return null;
  let entries: unknown[] = [];
  if (handoff.transcriptJson) {
    try {
      const parsed = JSON.parse(handoff.transcriptJson) as { entries?: unknown[] } | null;
      entries = Array.isArray(parsed?.entries) ? parsed.entries : [];
    } catch (err) {
      ignore(err, 'transcript: handoff transcript is not valid JSON', { sessionId: session.id });
    }
  }
  return {
    parentSessionId: handoff.fromSessionId,
    parentTitle: handoff.fromTitle,
    parentStatus: session.status,
    parentPublishedAt: handoff.createdAt,
    entries,
    handoff: { reason: handoff.reason, source: handoff.source, summary: handoffSummaryOf(handoff.note) },
  };
}
