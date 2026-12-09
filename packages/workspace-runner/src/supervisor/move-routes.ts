/**
 * Moving a draft between workspaces hosts (docs/self-improvement.md, "Draft moves").
 *
 * - `GET  /api/sessions/:id/export`: the draft's workspace and state as a tar stream (files, git
 *   history, uploads, page requests and the conversation store), without installed packages.
 * - `POST /api/sessions/:id/import`: creates the draft on this host from such a stream.
 * - `POST /api/sessions/:id/create-from-branch`: creates the draft on this host from its backed-up
 *   branch in the control plane's mirror, with a handoff note for the new conversation.
 *
 * The control plane streams between the two hosts; neither host talks to the other.
 */
import crypto from 'node:crypto';
import type { ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { PassThrough, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  CreateFromBranchRequestSchema,
  ImportWorkspaceQuerySchema,
  MOVE_EXPORT_CONTENT_TYPE,
  MOVE_EXPORT_HEAD_HEADER,
  type ConversationStoreState,
} from '@halley/shared';
import type { Hono } from 'hono';
import { writeFileAtomic } from '../fs-util.js';
import { ignore, ignoreExpected, logger, readJsonBodyOrEmpty } from '../log.js';
import { getProcessRunner, killProcessGroup } from '../proc.js';
import { DiskPressureError, fileExists } from './shared.js';
import type { SupervisorContext } from './context.js';

/** Imports are unpacked here before they become a session directory (swept at supervisor startup). */
export const MOVE_IMPORT_DIR = 'move-import';

/** Never part of an export: rebuilt on the target host. */
const NM_META_FILE = 'nm-mode.json';
/** Top-level workspace directories that are rebuilt, when git ignores them. */
const CACHE_DIR_CANDIDATES = ['.astro', '.cache', '.vite', 'dist'];
const STORE_FILE = 'pi.sqlite';
/**
 * Last entry of every export, holding the exported HEAD. tar reports no error for an archive that
 * simply stops at an entry boundary, so an import without this entry is known to be cut off.
 */
const EXPORT_COMPLETE_FILE = 'export-complete';

/** The request cannot be served as asked; `status` is the HTTP status. */
export class MoveRequestError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 422,
  ) {
    super(message);
    this.name = 'MoveRequestError';
  }
}

/** Folds the write-ahead log into the store file so the exported copy is complete on its own. */
function settleConversationStore(stateDir: string, sessionId: string): boolean {
  const storePath = path.join(stateDir, STORE_FILE);
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(storePath);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    return true;
  } catch (err) {
    // The -wal file travels in the archive too, so the copy is still consistent
    ignore(err, 'export: settling the conversation store failed; exporting it as it is', { sessionId });
    return false;
  } finally {
    try {
      db?.close();
    } catch (err) {
      ignoreExpected(err, 'export: closing the conversation store failed', { sessionId });
    }
  }
}

/** Opens the imported conversation store and asks SQLite whether it is intact. */
async function checkConversationStore(stateDir: string): Promise<ConversationStoreState> {
  const storePath = path.join(stateDir, STORE_FILE);
  if (!(await fileExists(storePath))) return 'missing';
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(storePath);
    const row = db.prepare('PRAGMA quick_check').get() as Record<string, unknown> | undefined;
    const verdict = row ? String(Object.values(row)[0]) : '';
    if (verdict !== 'ok') throw new Error(verdict || 'no answer from the integrity check');
    return 'ok';
  } catch (err) {
    throw new MoveRequestError(
      `The conversation did not arrive intact (${err instanceof Error ? err.message : String(err)})`,
      422,
    );
  } finally {
    try {
      db?.close();
    } catch (err) {
      ignoreExpected(err, 'import: closing the conversation store failed');
    }
  }
}

function waitForExit(child: ChildProcess): Promise<{ code: number | null; signal: NodeJS.Signals | null }> {
  return new Promise((resolve) => {
    child.once('error', () => resolve({ code: 1, signal: null }));
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
}

/** Registers the draft move routes. Registered by createWorkspaceSupervisor. */
export function registerMoveRoutes(app: Hono, ctx: SupervisorContext): void {
  const { opts, mirrorDir, internalGitUrl, sessionDir, sessionGitLocks, activeSessions, bootingSessions, runGit } = ctx;
  const importRoot = path.join(path.dirname(ctx.sessionsRoot), MOVE_IMPORT_DIR);

  const errorResponse = (c: { json: (b: unknown, s: number) => Response }, what: string, sessionId: string, err: unknown) => {
    if (err instanceof DiskPressureError) return c.json({ error: err.message, diskPressure: true }, 507);
    if (err instanceof MoveRequestError) {
      logger.warn(`supervisor: ${what} refused`, { sessionId, status: err.status, err });
      return c.json({ error: err.message }, err.status);
    }
    logger.error(`supervisor: ${what} failed`, { sessionId, err });
    return c.json({ error: err instanceof Error ? err.message : `${what} failed` }, 500);
  };

  /** Puts a prepared directory in place as the session's directory (replacing a stale one). */
  async function installSessionDir(sessionId: string, prepared: string, replace: boolean): Promise<void> {
    await sessionGitLocks.run(sessionId, async () => {
      if (activeSessions.has(sessionId) || bootingSessions.has(sessionId)) {
        throw new MoveRequestError('This draft is running on this host', 409);
      }
      const target = sessionDir(sessionId);
      if (await fileExists(target)) {
        if (!replace) throw new MoveRequestError('This draft already has a workspace on this host', 409);
        await fs.rm(target, { recursive: true, force: true });
      }
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.rename(prepared, target);
    });
    ctx.deletedSessionIds.delete(sessionId);
  }

  app.get('/api/sessions/:id/export', async (c) => {
    const sessionId = c.req.param('id')!;
    const baseDir = sessionDir(sessionId);
    const workspaceDir = path.join(baseDir, 'workspace');
    const stateDir = path.join(baseDir, 'state');
    if (!(await fileExists(path.join(workspaceDir, '.git')))) {
      return c.json({ error: 'This draft has no workspace on this host' }, 404);
    }
    const booting = bootingSessions.get(sessionId);
    if (booting) await booting.catch((e) => ignoreExpected(e, 'export: boot failed before export', { sessionId }));

    // The session's git lock is held until the archive has been written: a start of this draft
    // waits for it, so the files cannot change underneath the copy.
    let releaseLock: () => void = () => {};
    const archived = new Promise<void>((resolve) => {
      releaseLock = resolve;
    });
    let prepared: { headSha: string; excludes: string[] };
    try {
      prepared = await new Promise<{ headSha: string; excludes: string[] }>((resolve, reject) => {
        sessionGitLocks
          .run(sessionId, async () => {
            try {
              // Runner stopped first: nothing writes the files or the conversation store any more
              await ctx.stopSessionProcess(sessionId);
              await fs.mkdir(stateDir, { recursive: true });
              const settled =
                (await fileExists(path.join(stateDir, STORE_FILE))) && settleConversationStore(stateDir, sessionId);
              const headSha = await runGit(workspaceDir, ['rev-parse', 'HEAD']);
              await writeFileAtomic(path.join(baseDir, EXPORT_COMPLETE_FILE), headSha);
              const excludes = ['./workspace/node_modules', `./state/${NM_META_FILE}`];
              // Once the write-ahead log is folded into the store, its side files are empty and
              // SQLite may remove them at any moment (a last handle closing); leave them out so
              // the archive never depends on files that vanish while it is written.
              if (settled) excludes.push(`./state/${STORE_FILE}-wal`, `./state/${STORE_FILE}-shm`);
              for (const name of CACHE_DIR_CANDIDATES) {
                if (!(await fileExists(path.join(workspaceDir, name)))) continue;
                const ignored = await runGit(workspaceDir, ['check-ignore', '-q', name]).then(
                  () => true,
                  (e) => {
                    ignoreExpected(e, 'export: cache directory is tracked; keeping it', { sessionId, name });
                    return false;
                  },
                );
                if (ignored) excludes.push(`./workspace/${name}`);
              }
              resolve({ headSha, excludes });
            } catch (err) {
              reject(err);
              return;
            }
            await archived;
          })
          .catch(reject);
      });
    } catch (err) {
      releaseLock();
      return errorResponse(c, 'export', sessionId, err);
    }

    const out = new PassThrough();
    let child: ChildProcess;
    try {
      child = getProcessRunner().spawn(
        'tar',
        ['-cf', '-', '-C', baseDir, ...prepared.excludes.map((e) => `--exclude=${e}`), './workspace', './state', `./${EXPORT_COMPLETE_FILE}`],
        { stdio: ['ignore', 'pipe', 'pipe'], detached: true },
      );
    } catch (err) {
      releaseLock();
      return errorResponse(c, 'export', sessionId, err);
    }
    let stderr = '';
    child.stderr?.on('data', (chunk: Buffer) => {
      if (stderr.length < 4_000) stderr += chunk.toString('utf8');
    });
    child.stdout!.pipe(out, { end: false });
    let finished = false;
    void waitForExit(child).then(({ code, signal }) => {
      finished = true;
      releaseLock();
      // GNU tar exits 1 when a directory's listing changed while it was read (a late log line or
      // a removed journal file in state/). The archive is still whole; the importer checks the
      // commit and the conversation store before accepting it.
      const onlyChangedWarnings =
        code === 1 &&
        stderr.trim().length > 0 &&
        stderr
          .trim()
          .split('\n')
          .every((line) => /file changed as we read it$/.test(line.trim()));
      if (code === 0 || onlyChangedWarnings) {
        if (onlyChangedWarnings) logger.warn('supervisor: export saw files change while archiving', { sessionId, stderr: stderr.trim().slice(0, 300) });
        out.end();
        logger.info('supervisor: exported workspace', { sessionId, headSha: prepared.headSha });
      } else {
        // An archive that ends early must not look complete to the reader
        const err = new Error(`tar exited with ${signal ?? code}: ${stderr.trim().slice(0, 300)}`);
        logger.error('supervisor: export archive failed', { sessionId, err });
        out.destroy(err);
      }
    });
    out.once('close', () => {
      // The reader went away: stop writing an archive nobody receives
      if (!finished) killProcessGroup(child, 'SIGTERM');
    });

    return new Response(Readable.toWeb(out) as ReadableStream<Uint8Array>, {
      status: 200,
      headers: {
        'Content-Type': MOVE_EXPORT_CONTENT_TYPE,
        [MOVE_EXPORT_HEAD_HEADER]: prepared.headSha,
        'Cache-Control': 'no-store',
      },
    });
  });

  app.post('/api/sessions/:id/import', async (c) => {
    const sessionId = c.req.param('id')!;
    const query = ImportWorkspaceQuerySchema.safeParse({
      headSha: c.req.query('headSha'),
      ...(c.req.query('replace') ? { replace: c.req.query('replace') } : {}),
    });
    if (!query.success) return c.json({ error: query.error.issues[0]?.message || 'Invalid request' }, 400);
    const replace = query.data.replace === '1';
    const tmp = path.join(importRoot, `${sessionId}-${crypto.randomUUID()}`);
    try {
      await ctx.assertDiskAdmission('import a draft', { sessionId });
      if (activeSessions.has(sessionId) || bootingSessions.has(sessionId)) {
        throw new MoveRequestError('This draft is running on this host', 409);
      }
      if (!replace && (await fileExists(sessionDir(sessionId)))) {
        throw new MoveRequestError('This draft already has a workspace on this host', 409);
      }
      const body = c.req.raw.body;
      if (!body) throw new MoveRequestError('The archive is missing', 400);
      await fs.mkdir(tmp, { recursive: true });

      const child = getProcessRunner().spawn('tar', ['-xf', '-', '-C', tmp, '--no-same-owner'], {
        stdio: ['pipe', 'ignore', 'pipe'],
        detached: true,
      });
      let stderr = '';
      child.stderr?.on('data', (chunk: Buffer) => {
        if (stderr.length < 4_000) stderr += chunk.toString('utf8');
      });
      const exited = waitForExit(child);
      const fed = pipeline(Readable.fromWeb(body as import('node:stream/web').ReadableStream), child.stdin!).catch(
        (err: unknown) => {
          killProcessGroup(child, 'SIGTERM');
          return err instanceof Error ? err : new Error(String(err));
        },
      );
      const [{ code, signal }, feedErr] = await Promise.all([exited, fed]);
      if (feedErr) throw new Error(`The archive did not arrive completely: ${feedErr.message}`);
      if (code !== 0) {
        throw new MoveRequestError(
          `The archive could not be unpacked (tar exited with ${signal ?? code}: ${stderr.trim().slice(0, 300)})`,
          422,
        );
      }

      const entries = await fs.readdir(tmp);
      const marker = path.join(tmp, EXPORT_COMPLETE_FILE);
      const complete = await fs.readFile(marker, 'utf8').catch((e) => {
        ignoreExpected(e, 'import: archive has no completion entry', { sessionId });
        return '';
      });
      if (complete.trim() !== query.data.headSha) {
        throw new MoveRequestError('The archive is incomplete or is not the announced one', 422);
      }
      await fs.rm(marker, { force: true });
      const unexpected = entries.filter((e) => e !== 'workspace' && e !== 'state' && e !== EXPORT_COMPLETE_FILE);
      if (unexpected.length > 0) {
        throw new MoveRequestError(`The archive holds unexpected entries: ${unexpected.slice(0, 5).join(', ')}`, 422);
      }
      const workspaceDir = path.join(tmp, 'workspace');
      const stateDir = path.join(tmp, 'state');
      if (!(await fileExists(path.join(workspaceDir, '.git')))) {
        throw new MoveRequestError('The archive holds no workspace', 422);
      }
      await fs.mkdir(stateDir, { recursive: true });
      let headSha: string;
      try {
        headSha = await runGit(workspaceDir, ['rev-parse', 'HEAD']);
        await runGit(workspaceDir, ['cat-file', '-e', `${headSha}^{tree}`]);
      } catch (err) {
        ignore(err, 'import: the unpacked workspace is not a usable repository', { sessionId });
        throw new MoveRequestError('The archive does not hold a complete workspace', 422);
      }
      if (headSha !== query.data.headSha) {
        throw new MoveRequestError(
          `The archive is at ${headSha.slice(0, 7)} but ${query.data.headSha.slice(0, 7)} was announced`,
          422,
        );
      }
      await runGit(workspaceDir, ['remote', 'set-url', 'origin', internalGitUrl]).catch(async (e) => {
        ignoreExpected(e, 'import: workspace has no origin remote; adding it', { sessionId });
        await runGit(workspaceDir, ['remote', 'add', 'origin', internalGitUrl]);
      });
      // Packages are restored through the nm-cache at the next start, as for any draft
      await fs.rm(path.join(workspaceDir, 'node_modules'), { recursive: true, force: true });
      await fs.rm(path.join(stateDir, NM_META_FILE), { force: true });
      const conversationStore = await checkConversationStore(stateDir);

      await installSessionDir(sessionId, tmp, replace);
      logger.info('supervisor: imported workspace', { sessionId, headSha, conversationStore });
      return c.json({ ok: true, headSha, conversationStore });
    } catch (err) {
      await fs
        .rm(tmp, { recursive: true, force: true })
        .catch((e) => ignore(e, 'import: removing the partial import failed', { sessionId }));
      return errorResponse(c, 'import', sessionId, err);
    }
  });

  app.post('/api/sessions/:id/create-from-branch', async (c) => {
    const sessionId = c.req.param('id')!;
    const parsed = CreateFromBranchRequestSchema.safeParse(await readJsonBodyOrEmpty(c));
    if (!parsed.success) return c.json({ error: parsed.error.issues[0]?.message || 'Invalid request' }, 400);
    const req = parsed.data;
    const tmp = path.join(importRoot, `${sessionId}-${crypto.randomUUID()}`);
    try {
      await ctx.assertDiskAdmission('create a draft from its saved copy', { sessionId });
      if (activeSessions.has(sessionId) || bootingSessions.has(sessionId)) {
        throw new MoveRequestError('This draft is running on this host', 409);
      }
      if (!req.replace && (await fileExists(sessionDir(sessionId)))) {
        throw new MoveRequestError('This draft already has a workspace on this host', 409);
      }
      const workspaceDir = path.join(tmp, 'workspace');
      const stateDir = path.join(tmp, 'state');
      await fs.mkdir(stateDir, { recursive: true });
      // The local mirror supplies the live site; only the draft's own commits come over the network
      await ctx.syncLocalMirror(req.baseBranch);
      await ctx.withMirrorRead(() => runGit(tmp, ['clone', '--no-checkout', mirrorDir, 'workspace']));
      await runGit(workspaceDir, ['remote', 'set-url', 'origin', internalGitUrl]);
      const remoteRef = `refs/remotes/origin/${req.branch}`;
      try {
        await runGit(workspaceDir, ['fetch', 'origin', `+refs/heads/${req.branch}:${remoteRef}`], true, 120_000);
      } catch (err) {
        ignore(err, 'create-from-branch: fetching the saved branch failed', { sessionId, branch: req.branch });
        throw new MoveRequestError(`No saved copy of branch ${req.branch} was found`, 409);
      }
      try {
        await runGit(workspaceDir, ['merge-base', '--is-ancestor', `${req.sha}^{commit}`, remoteRef]);
      } catch (err) {
        ignoreExpected(err, 'create-from-branch: commit is not on the saved branch', { sessionId, sha: req.sha });
        throw new MoveRequestError(`Commit ${req.sha.slice(0, 7)} is not on branch ${req.branch}`, 409);
      }
      await runGit(workspaceDir, ['checkout', '-B', req.workingBranch, req.sha]);
      const headSha = await runGit(workspaceDir, ['rev-parse', 'HEAD']);
      if (req.handoffNote?.trim()) {
        await writeFileAtomic(path.join(stateDir, 'handoff-context.txt'), req.handoffNote.trim(), { durable: true });
      }
      await installSessionDir(sessionId, tmp, Boolean(req.replace));
      logger.info('supervisor: created workspace from saved branch', { sessionId, branch: req.branch, headSha });
      return c.json({ ok: true, headSha });
    } catch (err) {
      await fs
        .rm(tmp, { recursive: true, force: true })
        .catch((e) => ignore(e, 'create-from-branch: removing the partial workspace failed', { sessionId }));
      return errorResponse(c, 'create-from-branch', sessionId, err);
    }
  });
}
