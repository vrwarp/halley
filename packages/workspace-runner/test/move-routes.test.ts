import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { MOVE_EXPORT_HEAD_HEADER } from '@halley/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { createWorkspaceSupervisor } from '../src/supervisor.js';
import { MOVE_IMPORT_DIR } from '../src/supervisor/move-routes.js';

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await exec('git', args, { cwd })).stdout.trim();
const cleanup: string[] = [];
afterEach(async () => {
  for (const d of cleanup.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

const supOpts = (workspacesDir: string, controlPlane: string) => ({
  workspacesDir,
  controlPlaneInternalUrl: controlPlane,
  repo: 'test/site',
  baseBranch: 'main',
  modelId: 'haiku-latest',
  thinkingLevel: 'off' as const,
  gitBotName: 'Bot',
  gitBotEmail: 'bot@x.test',
  warmPoolSize: 0,
  maxActiveWorkspaces: 5,
  bindHost: '127.0.0.1',
  runnerEntry: '/nonexistent.js',
});

const SESSION = 'draft-1';
const BRANCH = 'halley/easter-abc123';
const exists = (p: string) =>
  fs.access(p).then(
    () => true,
    () => false,
  );

/**
 * Two workspaces hosts (two data directories) and a control plane mirror. Host A holds one draft:
 * a git workspace with two checkpoints and an uncommitted edit, uploads, page requests, a
 * conversation store with rows still in its write-ahead log, and installed packages.
 */
async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-move-'));
  cleanup.push(root);
  const cp = path.join(root, 'cp');
  const cpMirror = path.join(cp, 'internal', 'git', 'repo.git');
  await fs.mkdir(cpMirror, { recursive: true });
  await git(cpMirror, 'init', '-q', '--bare', '-b', 'main');

  const hostA = path.join(root, 'normal');
  const hostB = path.join(root, 'canary');
  const base = path.join(hostA, 'sessions', SESSION);
  const ws = path.join(base, 'workspace');
  const state = path.join(base, 'state');
  await fs.mkdir(path.join(ws, 'src/pages'), { recursive: true });
  await fs.mkdir(path.join(state, 'uploads'), { recursive: true });
  await git(ws, 'init', '-q', '-b', 'main');
  await git(ws, 'config', 'user.name', 'T');
  await git(ws, 'config', 'user.email', 't@x.test');
  await fs.writeFile(path.join(ws, '.gitignore'), 'node_modules\n.astro\ndist\n');
  const commit = async (content: string, message: string) => {
    await fs.writeFile(path.join(ws, 'src/pages/index.astro'), content);
    await git(ws, 'add', '-A');
    await git(ws, 'commit', '-qm', message);
    return git(ws, 'rev-parse', 'HEAD');
  };
  const mainSha = await commit('<p>live</p>\n', 'init');
  await git(ws, 'push', '-q', cpMirror, `${mainSha}:refs/heads/main`);
  await git(ws, 'checkout', '-q', '-b', BRANCH);
  const first = await commit('<p>one</p>\n', 'halley-checkpoint: Update page /');
  const head = await commit('<p>two</p>\n', 'halley-checkpoint: Update page / again');
  await git(ws, 'push', '-q', cpMirror, `${BRANCH}:refs/heads/${BRANCH}`);
  // Work that is not in a checkpoint yet travels too
  await fs.writeFile(path.join(ws, 'src/pages/draft.astro'), '<p>not committed</p>\n');
  // Installed packages and build caches do not
  await fs.mkdir(path.join(ws, 'node_modules/pkg'), { recursive: true });
  await fs.writeFile(path.join(ws, 'node_modules/pkg/index.js'), 'x');
  await fs.mkdir(path.join(ws, '.astro'), { recursive: true });
  await fs.writeFile(path.join(ws, '.astro/cache.json'), '{}');
  await fs.writeFile(path.join(state, 'nm-mode.json'), JSON.stringify({ mode: 'detached', hash: 'h' }));
  await fs.writeFile(path.join(state, 'uploads/photo.txt'), 'a photo');
  await fs.writeFile(path.join(state, 'page-requests.json'), JSON.stringify([{ id: 'p1' }]));
  await fs.writeFile(path.join(state, 'handoff-context.txt'), 'earlier note');

  // A conversation store whose latest rows are only in the write-ahead log (as after a hard stop)
  const store = new DatabaseSync(path.join(state, 'pi.sqlite'));
  store.exec('PRAGMA journal_mode = WAL; PRAGMA wal_autocheckpoint = 0;');
  store.exec('CREATE TABLE messages (id INTEGER PRIMARY KEY, body TEXT)');
  const insert = store.prepare('INSERT INTO messages (body) VALUES (?)');
  for (let i = 0; i < 50; i++) insert.run(`message ${i}`);
  // Left open on purpose until the export has run: the -wal file is not folded in by us
  const supA = createWorkspaceSupervisor(supOpts(hostA, cp));
  const supB = createWorkspaceSupervisor(supOpts(hostB, cp));
  await Promise.all([supA.startupSweep, supB.startupSweep]);
  return { root, cp, cpMirror, hostA, hostB, ws, state, supA, supB, store, mainSha, first, head };
}

async function exportFrom(sup: ReturnType<typeof createWorkspaceSupervisor>, id = SESSION) {
  return sup.app.request(`/api/sessions/${id}/export`);
}

function importInto(
  sup: ReturnType<typeof createWorkspaceSupervisor>,
  body: BodyInit | null,
  headSha: string,
  opts: { id?: string; replace?: boolean } = {},
) {
  return sup.app.request(
    `/api/sessions/${opts.id ?? SESSION}/import?headSha=${headSha}${opts.replace ? '&replace=1' : ''}`,
    { method: 'POST', body, duplex: 'half' } as RequestInit,
  );
}

describe('draft export and import between two workspaces hosts', () => {
  it('carries files, history, uploads, page requests and the conversation store; HEAD is equal on both', async () => {
    const t = await setup();
    const exported = await exportFrom(t.supA);
    expect(exported.status).toBe(200);
    expect(exported.headers.get(MOVE_EXPORT_HEAD_HEADER)).toBe(t.head);
    t.store.close();

    const imported = await importInto(t.supB, exported.body, t.head);
    expect(imported.status).toBe(200);
    expect(await imported.json()).toEqual({ ok: true, headSha: t.head, conversationStore: 'ok' });

    const dst = path.join(t.hostB, 'sessions', SESSION);
    const dstWs = path.join(dst, 'workspace');
    // Same commit, same branch, the whole checkpoint history (undo keeps working)
    expect(await git(dstWs, 'rev-parse', 'HEAD')).toBe(t.head);
    expect(await git(dstWs, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe(BRANCH);
    expect((await git(dstWs, 'log', '--format=%H', `${t.mainSha}..HEAD`)).split('\n')).toEqual([t.head, t.first]);
    // The uncommitted edit arrived as it was
    expect(await fs.readFile(path.join(dstWs, 'src/pages/draft.astro'), 'utf8')).toBe('<p>not committed</p>\n');
    expect(await git(dstWs, 'status', '--porcelain')).toBe('?? src/pages/draft.astro');
    // The remote points at this host's control plane address
    expect(await git(dstWs, 'remote', 'get-url', 'origin')).toBe(path.join(t.cp, 'internal/git/repo.git'));
    // State: uploads, page requests, the earlier note, and every conversation row
    expect(await fs.readFile(path.join(dst, 'state/uploads/photo.txt'), 'utf8')).toBe('a photo');
    expect(JSON.parse(await fs.readFile(path.join(dst, 'state/page-requests.json'), 'utf8'))).toEqual([{ id: 'p1' }]);
    expect(await fs.readFile(path.join(dst, 'state/handoff-context.txt'), 'utf8')).toBe('earlier note');
    const copy = new DatabaseSync(path.join(dst, 'state/pi.sqlite'));
    expect((copy.prepare('SELECT COUNT(*) AS n FROM messages').get() as { n: number }).n).toBe(50);
    expect((copy.prepare('SELECT body FROM messages ORDER BY id DESC LIMIT 1').get() as { body: string }).body).toBe(
      'message 49',
    );
    copy.close();
    // Packages, caches and the package bookkeeping stay behind: the next start restores them
    expect(await exists(path.join(dstWs, 'node_modules'))).toBe(false);
    expect(await exists(path.join(dstWs, '.astro'))).toBe(false);
    expect(await exists(path.join(dst, 'state/nm-mode.json'))).toBe(false);
    // Nothing is left in the staging area, and the source is untouched
    expect(await fs.readdir(path.join(t.hostB, MOVE_IMPORT_DIR)).catch(() => [])).toEqual([]);
    expect(await git(t.ws, 'rev-parse', 'HEAD')).toBe(t.head);
    expect(await exists(path.join(t.ws, 'node_modules/pkg/index.js'))).toBe(true);
  }, 30_000);

  it('a draft that is not on the host cannot be exported', async () => {
    const t = await setup();
    t.store.close();
    const res = await exportFrom(t.supB);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: string }).error).toMatch(/no workspace on this host/);
  });

  it('an archive cut off on the way leaves nothing behind on the target', async () => {
    const t = await setup();
    const exported = await exportFrom(t.supA);
    t.store.close();
    const whole = new Uint8Array(await exported.arrayBuffer());
    const res = await importInto(t.supB, whole.slice(0, Math.floor(whole.length / 3)), t.head);
    expect(res.status).toBe(422);
    expect(await exists(path.join(t.hostB, 'sessions', SESSION))).toBe(false);
    expect(await fs.readdir(path.join(t.hostB, MOVE_IMPORT_DIR)).catch(() => [])).toEqual([]);
    // The complete archive is still accepted afterwards
    expect((await importInto(t.supB, whole, t.head)).status).toBe(200);
  }, 30_000);

  it('refuses an archive whose HEAD is not the announced one, and a damaged conversation store', async () => {
    const t = await setup();
    const exported = await exportFrom(t.supA);
    t.store.close();
    const whole = new Uint8Array(await exported.arrayBuffer());
    const wrongHead = await importInto(t.supB, whole, t.first);
    expect(wrongHead.status).toBe(422);
    expect(((await wrongHead.json()) as { error: string }).error).toMatch(/not the announced one/);
    expect(await exists(path.join(t.hostB, 'sessions', SESSION))).toBe(false);

    // Damage the store on the source, export again: the target refuses and keeps nothing
    await fs.writeFile(path.join(t.state, 'pi.sqlite'), 'this is not a database, not even nearly one');
    await fs.rm(path.join(t.state, 'pi.sqlite-wal'), { force: true });
    await fs.rm(path.join(t.state, 'pi.sqlite-shm'), { force: true });
    const damaged = await exportFrom(t.supA);
    const res = await importInto(t.supB, damaged.body, t.head);
    expect(res.status).toBe(422);
    expect(((await res.json()) as { error: string }).error).toMatch(/conversation did not arrive intact/);
    expect(await exists(path.join(t.hostB, 'sessions', SESSION))).toBe(false);
    expect(await fs.readdir(path.join(t.hostB, MOVE_IMPORT_DIR)).catch(() => [])).toEqual([]);
  }, 30_000);

  it('does not overwrite a workspace already on the target unless it is declared stale', async () => {
    const t = await setup();
    const exported = await exportFrom(t.supA);
    t.store.close();
    const whole = new Uint8Array(await exported.arrayBuffer());
    const stale = path.join(t.hostB, 'sessions', SESSION, 'workspace');
    await fs.mkdir(stale, { recursive: true });
    await fs.writeFile(path.join(stale, 'old.txt'), 'old');
    expect((await importInto(t.supB, whole, t.head)).status).toBe(409);
    expect(await exists(path.join(stale, 'old.txt'))).toBe(true);
    expect((await importInto(t.supB, whole, t.head, { replace: true })).status).toBe(200);
    expect(await exists(path.join(stale, 'old.txt'))).toBe(false);
    expect(await git(stale, 'rev-parse', 'HEAD')).toBe(t.head);
  }, 30_000);
});

describe('POST /api/sessions/:id/create-from-branch (a draft from its backed-up branch)', () => {
  const create = (sup: ReturnType<typeof createWorkspaceSupervisor>, id: string, body: Record<string, unknown>) =>
    sup.app.request(`/api/sessions/${id}/create-from-branch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

  it('creates the workspace at the backed-up head with the handoff note and no conversation store', async () => {
    const t = await setup();
    t.store.close();
    const res = await create(t.supB, 'draft-2', {
      branch: BRANCH,
      sha: t.head,
      workingBranch: 'halley/easter-def456',
      baseBranch: 'main',
      handoffNote: 'This draft was moved. Summary of the earlier conversation.',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, headSha: t.head });
    const dst = path.join(t.hostB, 'sessions', 'draft-2');
    const dstWs = path.join(dst, 'workspace');
    expect(await git(dstWs, 'rev-parse', 'HEAD')).toBe(t.head);
    expect(await git(dstWs, 'rev-parse', '--abbrev-ref', 'HEAD')).toBe('halley/easter-def456');
    expect(await fs.readFile(path.join(dstWs, 'src/pages/index.astro'), 'utf8')).toBe('<p>two</p>\n');
    expect(await git(dstWs, 'rev-parse', 'origin/main')).toBe(t.mainSha);
    expect(await fs.readFile(path.join(dst, 'state/handoff-context.txt'), 'utf8')).toBe(
      'This draft was moved. Summary of the earlier conversation.',
    );
    // The conversation never travels this way
    expect(await exists(path.join(dst, 'state/pi.sqlite'))).toBe(false);
    expect(await fs.readdir(path.join(t.hostB, MOVE_IMPORT_DIR)).catch(() => [])).toEqual([]);
  }, 30_000);

  it('refuses a branch the mirror does not have and a commit that is not on it, leaving nothing behind', async () => {
    const t = await setup();
    t.store.close();
    const noBranch = await create(t.supB, 'draft-3', {
      branch: 'halley/nope',
      sha: t.head,
      workingBranch: 'halley/nope',
      baseBranch: 'main',
    });
    expect(noBranch.status).toBe(409);
    expect(((await noBranch.json()) as { error: string }).error).toMatch(/No saved copy/);
    const unknown = await create(t.supB, 'draft-3', {
      branch: BRANCH,
      sha: 'f'.repeat(40),
      workingBranch: BRANCH,
      baseBranch: 'main',
    });
    expect(unknown.status).toBe(409);
    expect(await exists(path.join(t.hostB, 'sessions', 'draft-3'))).toBe(false);
    expect(await fs.readdir(path.join(t.hostB, MOVE_IMPORT_DIR)).catch(() => [])).toEqual([]);
    expect((await create(t.supB, 'draft-3', { branch: 'main', sha: t.head })).status).toBe(400);
  }, 30_000);
});
