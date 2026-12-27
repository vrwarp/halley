import path from 'node:path';
import { realClock, type Clock } from './clock.js';
import type { HalleyConfig } from './config.js';
import { backupDatabase, latestBackupDay } from './db-backup.js';
import type { ControlPlaneDb, SessionRecord } from './db.js';
import type { WorkspaceDriver } from './drivers/workspace-driver.js';
import { ignore, logger } from './log.js';
import { mapWithConcurrency } from './concurrency.js';
import { isPublishInFlight } from './session-state.js';

/** Sessions handled in parallel by one reaper pass. */
export const REAPER_CONCURRENCY = 4;

/** After a draft's workspace is destroyed its backed-up branch is dropped from the mirror (best effort). */
async function removeBranchBackup(driver: WorkspaceDriver, session: SessionRecord): Promise<void> {
  await driver
    .removeSessionBranchBackup?.(session)
    .catch((err) => ignore(err, 'reaper: removing a destroyed draft\'s branch from the mirror failed', { sessionId: session.id }));
}

/**
 * Saves a draft's chat where it outlives the draft's files. Anything but true: keep the files.
 * 'skipped': tried recently, so nothing was woken this time.
 */
export type SaveDraftChat = (session: SessionRecord) => Promise<boolean | 'skipped'>;

export async function runReaperPass(
  config: HalleyConfig,
  db: ControlPlaneDb,
  driver: WorkspaceDriver,
  now = realClock.now(),
  opts?: { hasActiveConnections?: (sessionId: string) => boolean; saveDraftChat?: SaveDraftChat },
): Promise<void> {
  await driver.reconcileSessions?.().catch((err) => ignore(err, 'reaper: reconcileSessions failed'));
  const sessions = db.listSessions();
  const activeRunSessionIds = new Set(db.listActivePublishRuns().map((r) => r.session_id));
  const pruneMs = config.nodeModulesPruneDays * 24 * 60 * 60 * 1000;
  const retentionMs = config.archiveRetentionDays * 24 * 60 * 60 * 1000;
  const browseRetentionMs = config.browseRetentionDays * 24 * 60 * 60 * 1000;
  const browseEmptyMs = config.browseEmptyCleanupMinutes * 60 * 1000;

  const isPublishProtected = (s: { id: string; publish_state: string }) =>
    activeRunSessionIds.has(s.id) ||
    isPublishInFlight(s.publish_state) ||
    s.publish_state === 'failed_conflict';

  // Saving a chat wakes its draft, and waking can put someone else's to sleep: one per pass
  let savedChatThisPass = false;

  // Sessions are processed with bounded concurrency so one slow supervisor call (stop/prune/destroy)
  // can't stall the whole pass; a failure on one session never aborts the others.
  const reapOne = async (snapshot: { id: string }): Promise<void> => {
    let s = db.getSession(snapshot.id);
    if (!s) return;

    // 0. Browse & Ask lifecycle: auto-discard empty chats (>30m idle) and auto-expire inactive chats (>30d)
    if (s.kind === 'browse' && !opts?.hasActiveConnections?.(s.id)) {
      const lastActive = new Date(s.last_active_at).getTime();
      const isEmptyStale = !s.has_messages && Number.isFinite(lastActive) && now - lastActive > browseEmptyMs;
      const isExpired = Number.isFinite(lastActive) && now - lastActive > browseRetentionMs;
      if (isEmptyStale || isExpired) {
        const fresh = db.getSession(s.id);
        if (
          fresh &&
          fresh.kind === 'browse' &&
          !opts?.hasActiveConnections?.(fresh.id) &&
          ((isEmptyStale && !fresh.has_messages && now - new Date(fresh.last_active_at).getTime() > browseEmptyMs) ||
            (isExpired && now - new Date(fresh.last_active_at).getTime() > browseRetentionMs))
        ) {
          console.log(
            `[reaper] ${isEmptyStale ? 'Discarding empty' : 'Expiring inactive'} Browse & Ask session ${fresh.id}`,
          );
          try {
            await driver.destroy(fresh);
            db.deleteSession(fresh.id);
            await removeBranchBackup(driver, fresh);
          } catch (err) {
            logger.warn('reaper: destroying Browse & Ask session failed; will retry', {
              sessionId: fresh.id,
              err,
            });
          }
          return;
        }
      }
    }

    // 1. Stop idle running containers (and published/merged containers woken for read-only viewing)
    if (
      (s.status === 'running' ||
        ((s.status === 'published' || s.status === 'merged') && Boolean(s.runner_url))) &&
      !isPublishProtected(s)
    ) {
      const lastActive = new Date(s.last_active_at).getTime();
      if (now - lastActive > config.workspaceIdleTimeoutMs) {
        const freshBeforeStop = db.getSession(s.id);
        if (
          freshBeforeStop &&
          !isPublishProtected(freshBeforeStop) &&
          new Date(freshBeforeStop.last_active_at).getTime() <= now - config.workspaceIdleTimeoutMs
        ) {
          console.log(`[reaper] Putting idle ${freshBeforeStop.status} session ${freshBeforeStop.id} to sleep`);
          await driver
            .stop(freshBeforeStop)
            .catch((err) => ignore(err, 'reaper: stopping idle session failed', { sessionId: freshBeforeStop.id }));
          s = db.getSession(s.id);
          if (!s) return;
        }
      }
    }

    if (s.volume_expired_at) return;

    // 2. Slim sleeping/published/merged volumes after NODE_MODULES_PRUNE_DAYS (default 7d)
    if (
      driver.pruneNodeModules &&
      !s.node_modules_pruned_at &&
      (s.status === 'sleeping' || s.status === 'published' || s.status === 'merged') &&
      !isPublishProtected(s)
    ) {
      const refTime = new Date(s.archived_at ?? s.merged_at ?? s.last_active_at).getTime();
      if (now - refTime > pruneMs) {
        const freshBeforePrune = db.getSession(s.id);
        if (
          freshBeforePrune &&
          !freshBeforePrune.node_modules_pruned_at &&
          (freshBeforePrune.status === 'sleeping' ||
            freshBeforePrune.status === 'published' ||
            freshBeforePrune.status === 'merged') &&
          !isPublishProtected(freshBeforePrune)
        ) {
          console.log(`[reaper] Pruning node_modules for idle/archived session ${freshBeforePrune.id}`);
          try {
            await driver.pruneNodeModules(freshBeforePrune);
            db.updateSession(freshBeforePrune.id, {
              node_modules_pruned_at: new Date(now).toISOString(),
            });
          } catch (err) {
            console.warn(
              `[reaper] Skipping node_modules_pruned_at stamp for ${freshBeforePrune.id} after error: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          s = db.getSession(s.id);
          if (!s) return;
        }
      }
    }

    // 3. Clean up published session volumes after ARCHIVE_RETENTION_DAYS (default 420d)
    //    ('merged' sessions are still awaiting deploy verification and keep their volume)
    if (s.status === 'published' && !isPublishProtected(s)) {
      const refIso = s.archived_at ?? s.merged_at ?? s.last_active_at;
      const archivedAt = new Date(refIso).getTime();
      if (now - archivedAt > retentionMs) {
        console.log(`[reaper] Expiring archived volume for published session ${s.id}`);
        try {
          await driver.destroy(s);
          db.updateSession(s.id, {
            archived_at: null,
            volume_expired_at: new Date(now).toISOString(),
          });
          await removeBranchBackup(driver, s);
        } catch (err) {
          // Only stamp volume_expired_at once the volume is really gone; retry next pass.
          logger.warn('reaper: destroying expired published volume failed; will retry', { sessionId: s.id, err });
        }
      }
      return;
    }

    // 4. Expire abandoned drafts after ARCHIVE_RETENTION_DAYS (default 420d) from last activity.
    //    Their chat exists only in the volume: the volume is kept until the chat is saved.
    if ((s.status === 'sleeping' || s.status === 'error') && !isPublishProtected(s)) {
      const lastActive = new Date(s.last_active_at).getTime();
      if (now - lastActive > retentionMs) {
        const freshBeforeExpire = db.getSession(s.id);
        if (
          freshBeforeExpire &&
          (freshBeforeExpire.status === 'sleeping' || freshBeforeExpire.status === 'error') &&
          !isPublishProtected(freshBeforeExpire) &&
          !opts?.hasActiveConnections?.(s.id) &&
          !savedChatThisPass
        ) {
          savedChatThisPass = true;
          const saved = await opts?.saveDraftChat?.(freshBeforeExpire);
          // A draft that can't be saved must not use up every pass and keep the others from expiring
          if (saved === 'skipped') savedChatThisPass = false;
          if (saved !== true) return;
          if (opts?.hasActiveConnections?.(freshBeforeExpire.id)) {
            // Someone opened it meanwhile: it is in use again
            db.updateSession(freshBeforeExpire.id, { last_active_at: new Date(now).toISOString() });
            return;
          }
          console.log(`[reaper] Expiring abandoned draft volume for session ${freshBeforeExpire.id}`);
          try {
            await driver.destroy(freshBeforeExpire);
            db.updateSession(freshBeforeExpire.id, {
              status: 'sleeping',
              volume_expired_at: new Date(now).toISOString(),
            });
            await removeBranchBackup(driver, freshBeforeExpire);
          } catch (err) {
            logger.warn('reaper: destroying abandoned draft volume failed; will retry', {
              sessionId: freshBeforeExpire.id,
              err,
            });
          }
        }
      }
    }
  };
  await mapWithConcurrency(sessions, REAPER_CONCURRENCY, (snapshot) =>
    reapOne(snapshot).catch((err) => logger.error('reaper: session pass failed', { code: 'REAPER_SESSION_PASS_FAILED', sessionId: snapshot.id, err })),
  );
}

const RETENTION_INTERVAL_MS = 60 * 60_000;
/** How often git housekeeping is offered to the control plane's mirror (`--auto`: usually a no-op). */
export const MIRROR_MAINTENANCE_INTERVAL_MS = 60 * 60_000;
const BACKUP_RETRY_AFTER_FAILURE_MS = 60 * 60_000;

export interface MaintenanceState {
  lastRetentionAt: number;
  /** Epoch ms of the last successful backup (or the newest backup file's day on first run). */
  lastBackupAt: number | null | undefined;
  lastBackupAttemptAt: number;
  /** Epoch ms of the last mirror housekeeping that ran (a skipped one is offered again next pass). */
  lastMirrorMaintenanceAt: number;
}

export function newMaintenanceState(): MaintenanceState {
  return { lastRetentionAt: 0, lastBackupAt: undefined, lastBackupAttemptAt: 0, lastMirrorMaintenanceAt: 0 };
}

/**
 * Git housekeeping on the control plane's mirror, about hourly. Left for the next pass while a
 * publish is in flight (it pushes through the mirror) or the mirror is otherwise in use.
 */
async function runMirrorMaintenanceIfDue(
  db: ControlPlaneDb,
  state: MaintenanceState,
  now: number,
  driver: Pick<WorkspaceDriver, 'runMirrorMaintenance'>,
): Promise<void> {
  if (!driver.runMirrorMaintenance) return;
  if (now - state.lastMirrorMaintenanceAt < MIRROR_MAINTENANCE_INTERVAL_MS) return;
  try {
    if (db.listActivePublishRuns().length > 0) return;
    const outcome = await driver.runMirrorMaintenance();
    if (outcome === 'ran') state.lastMirrorMaintenanceAt = now;
  } catch (err) {
    // Housekeeping is optional: try again in an hour instead of on every pass
    state.lastMirrorMaintenanceAt = now;
    logger.error('mirror housekeeping failed; will retry later', { code: 'MIRROR_HOUSEKEEPING_FAILED', err });
  }
}

/**
 * Housekeeping that must stay off the request path: spend_events retention (hourly), git
 * housekeeping on the control plane's mirror (hourly, when `driver` offers it) and the daily
 * online SQLite backup (VACUUM INTO in a worker thread). Never throws.
 */
export async function runMaintenancePass(
  config: HalleyConfig,
  db: ControlPlaneDb,
  state: MaintenanceState,
  now = realClock.now(),
  driver?: Pick<WorkspaceDriver, 'runMirrorMaintenance'>,
): Promise<void> {
  if (now - state.lastRetentionAt >= RETENTION_INTERVAL_MS) {
    state.lastRetentionAt = now;
    try {
      const removed = db.pruneSpendEvents(config.spendEventRetentionDays, now);
      if (removed > 0) {
        logger.info('retention: rolled up and removed old spend events', {
          removed,
          retentionDays: config.spendEventRetentionDays,
        });
      }
    } catch (err) {
      logger.error('retention: pruning spend events failed', { code: 'SPEND_EVENT_PRUNE_FAILED', err });
    }
  }

  if (driver) await runMirrorMaintenanceIfDue(db, state, now, driver);

  if (config.dbBackupIntervalMs <= 0) return;
  const backupDir = path.join(config.dataDir, 'backups');
  try {
    if (state.lastBackupAt === undefined) state.lastBackupAt = await latestBackupDay(backupDir);
    const due = state.lastBackupAt === null || now - state.lastBackupAt >= config.dbBackupIntervalMs;
    const backedOff = now - state.lastBackupAttemptAt < BACKUP_RETRY_AFTER_FAILURE_MS;
    if (!due || backedOff) return;
    state.lastBackupAttemptAt = now;
    await backupDatabase(db.path, backupDir, { keep: config.dbBackupKeep, now });
    state.lastBackupAt = now;
    state.lastBackupAttemptAt = 0;
  } catch (err) {
    logger.error('database backup failed; will retry later', { code: 'DB_BACKUP_FAILED', err, backupDir });
  }
}

export interface ReaperDeps {
  clock?: Clock;
  intervalMs?: number;
  hasActiveConnections?: (sessionId: string) => boolean;
  saveDraftChat?: SaveDraftChat;
  /** Extra maintenance run after each pass (e.g. manual-merge reconciliation); failures are logged. */
  extraPasses?: Array<{ name: string; run: () => Promise<unknown> }>;
}

export function startSessionReaper(
  config: HalleyConfig,
  db: ControlPlaneDb,
  driver: WorkspaceDriver,
  deps: ReaperDeps = {},
): () => void {
  const clock = deps.clock ?? realClock;
  const intervalMs = deps.intervalMs ?? 60_000;
  const maintenance = newMaintenanceState();
  let inFlight = false;
  let stopped = false;
  let timer: ReturnType<Clock['setTimeout']> | null = null;
  const tick = () => {
    if (stopped) return;
    if (!inFlight) {
      inFlight = true;
      void runReaperPass(config, db, driver, clock.now(), {
        hasActiveConnections: deps.hasActiveConnections,
        saveDraftChat: deps.saveDraftChat,
      })
        .catch((err) => logger.error('reaper pass failed', { code: 'REAPER_PASS_FAILED', err }))
        .then(() => runMaintenancePass(config, db, maintenance, clock.now(), driver))
        .then(async () => {
          for (const pass of deps.extraPasses ?? []) {
            if (stopped) return;
            await pass.run().catch((err) => logger.error('maintenance pass failed', { code: 'MAINTENANCE_PASS_FAILED', pass: pass.name, err }));
          }
        })
        .finally(() => {
          inFlight = false;
        });
    }
    timer = clock.setTimeout(tick, intervalMs);
  };
  timer = clock.setTimeout(tick, intervalMs);

  return () => {
    stopped = true;
    clock.clearTimeout(timer);
  };
}
