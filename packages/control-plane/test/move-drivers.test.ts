/**
 * The driver side of draft moves and the publish hand-off: what the host driver reads from the
 * control plane's mirror (real git), what it asks of a workspaces host, the hold the routing
 * driver keeps during a move, and the stored handoff notes.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { MOVE_EXPORT_HEAD_HEADER } from '@halley/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { FetchFn } from '../src/clock.js';
import { loadConfig } from '../src/config.js';
import { ControlPlaneMirror } from '../src/drivers/control-plane-mirror.js';
import { DraftMoveInProgressError, ImprovedVersionUnreachableError, RoutingWorkspaceDriver } from '../src/drivers/routing-driver.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { WorkspaceHostDriver } from '../src/drivers/workspace-host-driver.js';
import { priorThreadFromHandoff } from '../src/moves.js';
import { FakeClock } from './helpers/fake-clock.js';
import { cleanupTestDbs, makeTestDb, makeTestSession } from './helpers/safety-fixtures.js';

const execFileAsync = promisify(execFile);
const tmpDirs: string[] = [];

afterEach(async () => {
  cleanupTestDbs();
  while (tmpDirs.length > 0) await fs.rm(tmpDirs.pop()!, { recursive: true, force: true });
});

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('git', ['-c', 'safe.directory=*', ...args], { cwd });
  return stdout.trim();
}

async function commitFile(repo: string, file: string, content: string, message: string): Promise<string> {
  await fs.mkdir(path.dirname(path.join(repo, file)), { recursive: true });
  await fs.writeFile(path.join(repo, file), content);
  await git(repo, 'add', '-A');
  await git(repo, 'commit', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
}

const SUPERVISOR = 'http://supervisor.test';
const SHA = '0123456789abcdef0123456789abcdef01234567';

/** A site repository standing in for GitHub, a draft's workspace, the mirror, and a faked supervisor. */
async function setupWorld(respond?: (href: string, init: RequestInit | undefined) => Response | Promise<Response> | null) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-move-drivers-'));
  tmpDirs.push(tmp);
  const upstream = path.join(tmp, 'upstream');
  await fs.mkdir(upstream);
  await git(upstream, 'init', '-b', 'main');
  await git(upstream, 'config', 'user.name', 'Test');
  await git(upstream, 'config', 'user.email', 'test@example.com');
  await commitFile(upstream, 'README.md', 'hello\n', 'init');

  const clock = new FakeClock();
  const { db } = makeTestDb(clock);
  const session = makeTestSession(db, { side: 'improved' });
  const workspace = path.join(tmp, 'workspace');
  await git(tmp, 'clone', upstream, workspace);
  await git(workspace, 'config', 'user.name', 'Halley');
  await git(workspace, 'config', 'user.email', 'halley@example.com');
  await git(workspace, 'checkout', '-b', session.working_branch);

  const config = { ...loadConfig(), dataDir: path.join(tmp, 'data'), devLocalRepo: upstream, baseBranch: 'main' };
  const mirror = new ControlPlaneMirror(config, {} as never, { clock });
  const asked: Array<{ method: string; path: string; body: unknown }> = [];
  const fetch: FetchFn = async (input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (href.endsWith('/api/mirror/notify-updated')) return Response.json({ ok: true });
    asked.push({
      method: init?.method ?? 'GET',
      path: href.slice(SUPERVISOR.length),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
    });
    if (href.endsWith('/git/push')) {
      const body = JSON.parse(String(init?.body)) as { workingBranch: string; sha?: string };
      await git(workspace, 'push', '--force', mirror.dir, `${body.sha ?? 'HEAD'}:refs/heads/${body.workingBranch}`);
      return Response.json({ ok: true });
    }
    return (await respond?.(href, init)) ?? new Response('not found', { status: 404 });
  };
  const driver = new WorkspaceHostDriver(config, db, {} as never, { clock, fetch, hostUrl: SUPERVISOR, mirror });
  const upstreamHead = async (branch: string) =>
    git(upstream, 'rev-parse', '--verify', '--quiet', `refs/heads/${branch}`).catch(() => null);
  return { tmp, upstream, workspace, db, session, mirror, driver, clock, asked, upstreamHead };
}

describe('publishing and describing a draft from the mirror alone', () => {
  it('pushes the saved commit to GitHub without asking any workspaces host', async () => {
    const w = await setupWorld();
    const head = await commitFile(w.workspace, 'page.md', 'one\n', 'halley-checkpoint: Add page /page');
    await w.driver.backupSessionBranch(w.session);
    expect(await w.driver.backedUpBranchHead(w.session)).toBe(head);
    w.asked.length = 0;

    await w.driver.pushBackedUpBranch(w.session, '', { sha: head });
    expect(w.asked).toEqual([]);
    expect(await w.upstreamHead(w.session.working_branch)).toBe(head);
  });

  it('refuses to push when the mirror holds another commit than the checked one, or nothing', async () => {
    const w = await setupWorld();
    expect(await w.driver.backedUpBranchHead(w.session)).toBeNull();
    await expect(w.driver.pushBackedUpBranch(w.session, '', { sha: SHA })).rejects.toThrow(/saved copy is at nothing/);

    const checked = await commitFile(w.workspace, 'page.md', 'one\n', 'halley-checkpoint: Add page');
    await commitFile(w.workspace, 'page.md', 'two\n', 'halley-checkpoint: Later edit');
    await w.driver.backupSessionBranch(w.session);
    await expect(w.driver.pushBackedUpBranch(w.session, '', { sha: checked })).rejects.toThrow(
      /refusing to publish unverified changes/,
    );
    expect(await w.upstreamHead(w.session.working_branch)).toBeNull();
    await expect(
      w.driver.pushBackedUpBranch({ ...w.session, working_branch: 'main' }, '', { sha: checked }),
    ).rejects.toThrow(/non-halley branch/);
  });

  it('finds protected files in the saved commit and lists what the branch changed', async () => {
    const w = await setupWorld();
    await commitFile(w.workspace, 'src/pages/easter.md', 'times\n', 'halley-checkpoint: Add the Easter times');
    const clean = await git(w.workspace, 'rev-parse', 'HEAD');
    await w.driver.backupSessionBranch(w.session);
    expect(await w.driver.protectedPathsInCommit(w.session, clean)).toEqual([]);

    const dirty = await commitFile(w.workspace, '.github/workflows/ci.yml', 'on: push\n', 'halley-checkpoint: Change CI');
    await w.driver.backupSessionBranch(w.session);
    expect(await w.driver.protectedPathsInCommit(w.session, dirty)).toEqual(['.github/workflows/ci.yml']);

    const summary = await w.driver.describeBackedUpBranch(w.session, dirty);
    expect(summary.checkpoints).toEqual(['Change CI', 'Add the Easter times']);
    expect(summary.changedFiles).toEqual(['A\t.github/workflows/ci.yml', 'A\tsrc/pages/easter.md']);
  });
});

describe('what a move asks of a workspaces host', () => {
  it('export: streams the archive and takes the commit from the response header', async () => {
    const w = await setupWorld((href) =>
      href.endsWith('/export')
        ? new Response('tar-bytes', { headers: { [MOVE_EXPORT_HEAD_HEADER]: SHA, 'Content-Type': 'application/x-tar' } })
        : null,
    );
    const exported = await w.driver.exportWorkspace('s 1');
    expect(exported.headSha).toBe(SHA);
    expect(await new Response(exported.body).text()).toBe('tar-bytes');
    expect(w.asked).toEqual([{ method: 'GET', path: '/api/sessions/s%201/export', body: undefined }]);
  });

  it('export: an answer without a commit, or a refusal, is an error', async () => {
    const noHead = await setupWorld((href) => (href.endsWith('/export') ? new Response('tar-bytes') : null));
    await expect(noHead.driver.exportWorkspace('s1')).rejects.toThrow(/does not understand/);
    const refused = await setupWorld((href) =>
      href.endsWith('/export') ? Response.json({ error: 'Session workspace not found' }, { status: 404 }) : null,
    );
    await expect(refused.driver.exportWorkspace('s1')).rejects.toThrow(/Session workspace not found/);
  });

  it('import: sends the stream with the expected commit and returns what arrived', async () => {
    let received = '';
    const w = await setupWorld(async (href, init) => {
      if (!href.includes('/import')) return null;
      received = await new Response(init?.body as ReadableStream).text();
      return Response.json({ ok: true, headSha: SHA, conversationStore: 'ok' });
    });
    const body = new Response('the-archive').body!;
    expect(await w.driver.importWorkspace('s1', body, { headSha: SHA })).toEqual({ headSha: SHA, conversationStore: 'ok' });
    expect(received).toBe('the-archive');
    expect(w.asked[0]).toMatchObject({ method: 'POST', path: `/api/sessions/s1/import?headSha=${SHA}&replace=1` });
  });

  it('import: a refusal carries the host\'s reason', async () => {
    const w = await setupWorld((href) =>
      href.includes('/import') ? Response.json({ error: 'The conversation store arrived damaged' }, { status: 422 }) : null,
    );
    await expect(w.driver.importWorkspace('s1', new Response('x').body!, { headSha: SHA })).rejects.toThrow(
      /conversation store arrived damaged/,
    );
  });

  it('create from branch: names the saved branch, the commit and the draft\'s own branch', async () => {
    const w = await setupWorld((href) => (href.endsWith('/create-from-branch') ? Response.json({ ok: true, headSha: SHA }) : null));
    const made = await w.driver.createWorkspaceFromBranch(w.session, { branch: 'halley/source', sha: SHA, handoffNote: 'HANDOFF NOTE: x' });
    expect(made).toEqual({ headSha: SHA });
    expect(w.asked).toEqual([
      {
        method: 'POST',
        path: `/api/sessions/${w.session.id}/create-from-branch`,
        body: {
          branch: 'halley/source',
          sha: SHA,
          workingBranch: w.session.working_branch,
          baseBranch: 'main',
          handoffNote: 'HANDOFF NOTE: x',
          replace: true,
        },
      },
    ]);
  });

  it('remove: deletes the workspace on the host and leaves the draft\'s row alone', async () => {
    const w = await setupWorld((href, init) => (init?.method === 'DELETE' ? Response.json({ ok: true }) : null));
    const before = w.db.getSession(w.session.id);
    await w.driver.removeWorkspace(w.session.id);
    expect(w.asked).toEqual([{ method: 'DELETE', path: `/api/sessions/${w.session.id}`, body: undefined }]);
    expect(w.db.getSession(w.session.id)).toEqual(before);
    // A workspace that is already gone is fine; another failure is not
    const gone = await setupWorld();
    await expect(gone.driver.removeWorkspace('s1')).resolves.toBeUndefined();
    const broken = await setupWorld((_h, init) => (init?.method === 'DELETE' ? Response.json({ error: 'busy' }, { status: 500 }) : null));
    await expect(broken.driver.removeWorkspace('s1')).rejects.toThrow(/busy/);
  });
});

describe('the hold during a move', () => {
  it('keeps a draft from being started or restarted on either host until it is released', async () => {
    const clock = new FakeClock();
    const { db } = makeTestDb(clock);
    const started: string[] = [];
    const host = (name: string): WorkspaceDriver => ({
      ensureRunning: async (s) => {
        started.push(`${name}:${s.id}`);
        return { runnerUrl: '', astroUrl: '', astroBase: '/', baseSha: '' };
      },
      restart: async (s) => {
        started.push(`${name}:restart:${s.id}`);
        return { runnerUrl: '', astroUrl: '', astroBase: '/', baseSha: '' };
      },
      stop: async () => {},
      destroy: async () => {},
      duplicateWorkspace: async () => {},
      pushSessionBranch: async () => {},
      fetchIntoSession: async () => {},
    });
    const routing = new RoutingWorkspaceDriver(host('normal'), host('canary'), db, { clock });
    const s = makeTestSession(db);
    const other = makeTestSession(db);

    expect(routing.holdSession(s.id)).toBe(true);
    expect(routing.holdSession(s.id)).toBe(false); // one move at a time
    expect(routing.isSessionHeld(s.id)).toBe(true);
    await expect(routing.ensureRunning(s)).rejects.toBeInstanceOf(DraftMoveInProgressError);
    await expect(routing.restart(s)).rejects.toThrow(/being moved/);
    await routing.ensureRunning(other); // other drafts are not affected
    // The move itself talks to the host drivers directly
    await routing.driverFor('improved').ensureRunning(s);
    expect(started).toEqual([`normal:${other.id}`, `canary:${s.id}`]);

    routing.releaseSession(s.id);
    expect(routing.isSessionHeld(s.id)).toBe(false);
    await routing.ensureRunning(s);
    expect(started.at(-1)).toBe(`normal:${s.id}`);
  });
});

describe('an improved draft that cannot start', () => {
  const endpoint = { runnerUrl: '', astroUrl: '', astroBase: '/', baseSha: '' };
  function world() {
    const clock = new FakeClock();
    const { db } = makeTestDb(clock);
    const state = { canaryUp: false, startFails: true };
    const normal: WorkspaceDriver = {
      ensureRunning: async () => Promise.reject(new Error('no space left')),
      stop: async () => {},
      destroy: async () => {},
      duplicateWorkspace: async () => {},
      pushSessionBranch: async () => {},
      fetchIntoSession: async () => {},
    };
    const canary: WorkspaceDriver = {
      ...normal,
      ensureRunning: async () => (state.startFails ? Promise.reject(new Error('fetch failed')) : endpoint),
      getSupervisorReadiness: async () => ({ ok: state.canaryUp }) as never,
    };
    return { db, state, routing: new RoutingWorkspaceDriver(normal, canary, db, { clock }) };
  }

  it('says that the draft can be continued on normal when the improved version does not answer', async () => {
    const w = world();
    const improved = makeTestSession(w.db, { side: 'improved' });
    expect(w.routing.canContinueOnNormal(improved.id)).toBe(false);
    const failure = await w.routing.ensureRunning(improved).catch((err: unknown) => err);
    expect(failure).toBeInstanceOf(ImprovedVersionUnreachableError);
    expect((failure as ImprovedVersionUnreachableError).canContinueOnNormal).toBe(true);
    expect((failure as Error).message).toContain('Your page is safe');
    expect(w.routing.canContinueOnNormal(improved.id)).toBe(true);
    // A restart that fails the same way keeps the mark; a start that works clears it
    await expect(w.routing.restart(improved)).rejects.toBeInstanceOf(ImprovedVersionUnreachableError);
    w.state.startFails = false;
    await w.routing.ensureRunning(improved);
    expect(w.routing.canContinueOnNormal(improved.id)).toBe(false);
  });

  it('does not say so for a failure while the improved version answers, or for a normal draft', async () => {
    const w = world();
    w.state.canaryUp = true;
    const improved = makeTestSession(w.db, { side: 'improved' });
    await expect(w.routing.ensureRunning(improved)).rejects.toThrow('fetch failed');
    expect(w.routing.canContinueOnNormal(improved.id)).toBe(false);
    w.state.canaryUp = false;
    const normal = makeTestSession(w.db);
    await expect(w.routing.ensureRunning(normal)).rejects.toThrow('no space left');
    expect(w.routing.canContinueOnNormal(normal.id)).toBe(false);
  });
});

describe('stored handoff notes (migration 15)', () => {
  it('keeps the note, its source and the earlier thread with the draft that received them', () => {
    const { db } = makeTestDb(new FakeClock());
    const from = makeTestSession(db, { side: 'improved' });
    const to = makeTestSession(db);
    expect(db.getLatestDraftHandoff(to.id)).toBeNull();
    expect(priorThreadFromHandoff(db, to)).toBeNull();

    db.saveDraftHandoff({
      sessionId: to.id,
      fromSessionId: from.id,
      fromTitle: from.title,
      reason: 'canary_down',
      source: 'capture',
      note: 'HANDOFF NOTE: first',
      transcriptJson: JSON.stringify({ entries: [{ role: 'user', text: 'hello' }] }),
      headSha: SHA,
    });
    db.saveDraftHandoff({
      sessionId: to.id,
      fromSessionId: from.id,
      fromTitle: from.title,
      reason: 'move',
      source: 'git',
      note: 'HANDOFF NOTE: second',
      transcriptJson: null,
      headSha: null,
    });
    expect(db.getLatestDraftHandoff(to.id)).toMatchObject({ note: 'HANDOFF NOTE: second', source: 'git', reason: 'move', headSha: null });
    expect(db.listDraftHandoffsFrom(from.id).map((h) => h.note)).toEqual(['HANDOFF NOTE: second', 'HANDOFF NOTE: first']);
    // Without a transcript the earlier thread is empty but still says where the draft came from
    expect(priorThreadFromHandoff(db, to)).toMatchObject({
      parentSessionId: from.id,
      parentTitle: from.title,
      entries: [],
      handoff: { reason: 'move', source: 'git' },
    });
    // The notes go with the draft
    db.deleteSession(to.id);
    expect(db.listDraftHandoffsFrom(from.id)).toEqual([]);
  });
});
