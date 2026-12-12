/**
 * Conversation snapshots kept by the canary launcher (`<workspaces dir>/snapshots/<buildId>/`):
 * listing them, and putting one draft's conversation store back. Used by the control plane's
 * admin restore screen; registered on every supervisor (a host without snapshots lists none).
 *
 *   GET  /api/snapshots                       -> { snapshots: [{ id, createdAt, sessions }] }
 *   POST /api/snapshots/restore { snapshotId, sessionId } -> { ok, restoredFiles, keptAs }
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { Hono } from 'hono';
import { ignoreExpected, logger, readJsonBodyOrEmpty } from '../log.js';
import type { SupervisorContext } from './context.js';

const STORE_FILES = ['pi.sqlite', 'pi.sqlite-wal', 'pi.sqlite-shm'] as const;
const META_FILE = 'snapshot.json';
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/;

export interface SnapshotInfo {
  id: string;
  createdAt: string;
  sessions: string[];
}

export function snapshotsDirOf(sessionsRoot: string, env: NodeJS.ProcessEnv = process.env): string {
  return (env.HALLEY_CANARY_SNAPSHOTS_DIR || '').trim() || path.join(path.dirname(sessionsRoot), 'snapshots');
}

async function isDir(p: string): Promise<boolean> {
  return fs.stat(p).then(
    (s) => s.isDirectory(),
    (err) => {
      ignoreExpected(err, 'snapshots: path is not there', { p });
      return false;
    },
  );
}

/** Snapshots on disk, newest first. A folder without a readable `snapshot.json` is skipped. */
export async function listSnapshots(snapshotsDir: string): Promise<SnapshotInfo[]> {
  if (!(await isDir(snapshotsDir))) return [];
  const out: SnapshotInfo[] = [];
  for (const entry of await fs.readdir(snapshotsDir, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    try {
      const meta = JSON.parse(await fs.readFile(path.join(snapshotsDir, entry.name, META_FILE), 'utf8')) as {
        createdAt?: unknown;
        sessions?: unknown;
      };
      out.push({
        id: entry.name,
        createdAt: typeof meta.createdAt === 'string' ? meta.createdAt : '',
        sessions: Array.isArray(meta.sessions) ? meta.sessions.filter((s): s is string => typeof s === 'string') : [],
      });
    } catch (err) {
      ignoreExpected(err, 'snapshots: unreadable snapshot folder skipped', { name: entry.name });
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export class SnapshotRestoreError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409,
  ) {
    super(message);
    this.name = 'SnapshotRestoreError';
  }
}

/**
 * Copies one draft's conversation store from a snapshot back into its workspace. The store in
 * place is kept next to it as `pi.sqlite.before-restore-<time>`. The draft's runner must not be
 * running: a store that is open cannot be replaced safely.
 */
export async function restoreSnapshot(opts: {
  snapshotsDir: string;
  sessionsRoot: string;
  snapshotId: string;
  sessionId: string;
  isRunning: (sessionId: string) => boolean;
  now?: Date;
}): Promise<{ restoredFiles: string[]; keptAs: string | null }> {
  const { snapshotId, sessionId } = opts;
  if (!SAFE_ID.test(snapshotId) || !SAFE_ID.test(sessionId)) throw new SnapshotRestoreError('Invalid snapshot or draft id', 400);
  const from = path.join(opts.snapshotsDir, snapshotId, sessionId);
  if (!(await isDir(from))) throw new SnapshotRestoreError('This snapshot does not hold that draft', 404);
  const sessionDir = path.join(opts.sessionsRoot, sessionId);
  if (!(await isDir(sessionDir))) throw new SnapshotRestoreError('That draft has no workspace on this host', 404);
  if (opts.isRunning(sessionId)) throw new SnapshotRestoreError('The draft is running; stop it before restoring', 409);
  // Checked before anything is moved: a snapshot without a store must leave the draft as it is
  const hasStore = await fs.stat(path.join(from, STORE_FILES[0])).then(
    (s) => s.isFile(),
    (err) => {
      ignoreExpected(err, 'snapshots: the snapshot holds no store for this draft', { snapshotId, sessionId });
      return false;
    },
  );
  if (!hasStore) throw new SnapshotRestoreError('The snapshot holds no conversation for that draft', 404);
  const stateDir = path.join(sessionDir, 'state');
  await fs.mkdir(stateDir, { recursive: true });
  const stamp = (opts.now ?? new Date()).toISOString().replace(/[:.]/g, '-');
  let keptAs: string | null = null;
  for (const file of STORE_FILES) {
    const current = path.join(stateDir, file);
    const backup = path.join(stateDir, `${file}.before-restore-${stamp}`);
    const moved = await fs.rename(current, backup).then(
      () => true,
      (err) => {
        ignoreExpected(err, 'snapshots: no current store file to keep', { file });
        return false;
      },
    );
    if (moved && file === STORE_FILES[0]) keptAs = path.basename(backup);
  }
  const restoredFiles: string[] = [];
  for (const file of STORE_FILES) {
    const src = path.join(from, file);
    const copied = await fs.copyFile(src, path.join(stateDir, file)).then(
      () => true,
      (err) => {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
        return false;
      },
    );
    if (copied) restoredFiles.push(file);
  }
  return { restoredFiles, keptAs };
}

export function registerSnapshotRoutes(app: Hono, ctx: SupervisorContext): void {
  const snapshotsDir = snapshotsDirOf(ctx.sessionsRoot);

  app.get('/api/snapshots', async (c) => c.json({ snapshots: await listSnapshots(snapshotsDir) }));

  app.post('/api/snapshots/restore', async (c) => {
    const body = (await readJsonBodyOrEmpty(c)) as { snapshotId?: unknown; sessionId?: unknown };
    if (typeof body.snapshotId !== 'string' || typeof body.sessionId !== 'string') {
      return c.json({ error: 'snapshotId and sessionId are required' }, 400);
    }
    try {
      const result = await restoreSnapshot({
        snapshotsDir,
        sessionsRoot: ctx.sessionsRoot,
        snapshotId: body.snapshotId,
        sessionId: body.sessionId,
        isRunning: (id) => ctx.activeSessions.has(id) || ctx.bootingSessions.has(id),
      });
      logger.info('supervisor: conversation restored from a snapshot', { snapshotId: body.snapshotId, sessionId: body.sessionId });
      return c.json({ ok: true, ...result });
    } catch (err) {
      if (err instanceof SnapshotRestoreError) return c.json({ error: err.message }, err.status);
      logger.error('supervisor: restoring a snapshot failed', { err });
      return c.json({ error: err instanceof Error ? err.message : 'Restoring the snapshot failed' }, 500);
    }
  });
}
