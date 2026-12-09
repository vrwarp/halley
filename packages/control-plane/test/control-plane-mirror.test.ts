import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type { Browser } from 'playwright';
import { afterEach, describe, expect, it } from 'vitest';
import type { FetchFn } from '../src/clock.js';
import { loadConfig, type HalleyConfig } from '../src/config.js';
import type { ControlPlaneContext } from '../src/control-plane-context.js';
import { ControlPlaneMirror, MirrorGate } from '../src/drivers/control-plane-mirror.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { WorkspaceHostDriver } from '../src/drivers/workspace-host-driver.js';
import { createControlPlane } from '../src/index.js';
import { MIRROR_MAINTENANCE_INTERVAL_MS, newMaintenanceState, runMaintenancePass, runReaperPass } from '../src/reaper.js';
import { ScreenshotService } from '../src/screenshot-service.js';
import { resolveNewDraftSide } from '../src/session-factory.js';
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
  await fs.writeFile(path.join(repo, file), content);
  await git(repo, 'add', '-A');
  await git(repo, 'commit', '-m', message);
  return git(repo, 'rev-parse', 'HEAD');
}

const SUPERVISOR = 'http://supervisor.test';

/**
 * A site repository standing in for GitHub (`devLocalRepo`), a draft's workspace cloned from it,
 * and a host driver whose supervisor is faked: `git/push` pushes the workspace's branch into the
 * control plane's mirror, the way the real supervisor does over the internal git server.
 */
async function setupMirrorWorld() {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-mirror-test-'));
  tmpDirs.push(tmp);
  const upstream = path.join(tmp, 'upstream');
  await fs.mkdir(upstream);
  await git(upstream, 'init', '-b', 'main');
  await git(upstream, 'config', 'user.name', 'Test');
  await git(upstream, 'config', 'user.email', 'test@example.com');
  await commitFile(upstream, 'README.md', 'hello\n', 'init');

  const clock = new FakeClock();
  const { db } = makeTestDb(clock);
  const session = makeTestSession(db);
  const branch = session.working_branch;

  const workspace = path.join(tmp, 'workspace');
  await git(tmp, 'clone', upstream, workspace);
  await git(workspace, 'config', 'user.name', 'Halley');
  await git(workspace, 'config', 'user.email', 'halley@example.com');
  await git(workspace, 'checkout', '-b', branch);

  const config = { ...loadConfig(), dataDir: path.join(tmp, 'data'), devLocalRepo: upstream, baseBranch: 'main' };
  const mirror = new ControlPlaneMirror(config, {} as never, { clock });
  /** Pushes asked of the workspaces host (mirror-updated notices are not recorded). */
  const supervisorCalls: string[] = [];
  /** Times the workspaces host was told the mirror has news from GitHub (it then fetches). */
  const mirrorNotices = { count: 0 };
  const fakeSupervisor: FetchFn = async (input, init) => {
    const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (href.endsWith('/api/mirror/notify-updated')) mirrorNotices.count++;
    if (href.endsWith('/git/push')) {
      supervisorCalls.push(href.slice(SUPERVISOR.length));
      const body = JSON.parse(String(init?.body)) as { workingBranch: string; sha?: string };
      await git(workspace, 'push', '--force', mirror.dir, `${body.sha ?? 'HEAD'}:refs/heads/${body.workingBranch}`);
      return Response.json({ ok: true });
    }
    return new Response('not found', { status: 404 });
  };
  const driver = new WorkspaceHostDriver(config, db, {} as never, {
    clock,
    fetch: fakeSupervisor,
    hostUrl: SUPERVISOR,
    mirror,
  });
  const upstreamBranches = async () =>
    (await git(upstream, 'for-each-ref', '--format=%(refname:short)', 'refs/heads')).split('\n').filter(Boolean).sort();
  return { tmp, upstream, workspace, db, session, branch, config, mirror, driver, clock, supervisorCalls, mirrorNotices, upstreamBranches };
}

describe('branch backup to the control plane mirror', () => {
  it('backs the draft branch up to the mirror and never pushes it to GitHub', async () => {
    const w = await setupMirrorWorld();
    const first = await commitFile(w.workspace, 'page.md', 'one\n', 'halley-checkpoint: Add page /page');

    await w.driver.backupSessionBranch(w.session);
    expect(await w.mirror.branchHead(w.branch)).toBe(first);
    expect(await w.upstreamBranches()).toEqual(['main']);

    // Every later checkpoint moves the backup forward
    const second = await commitFile(w.workspace, 'page.md', 'two\n', 'halley-checkpoint: Update page /page');
    await w.driver.backupSessionBranch(w.session);
    expect(await w.mirror.branchHead(w.branch)).toBe(second);
    expect(await w.upstreamBranches()).toEqual(['main']);
    expect(w.supervisorCalls).toEqual([
      `/api/sessions/${w.session.id}/git/push`,
      `/api/sessions/${w.session.id}/git/push`,
    ]);
  });

  it('a backup creates the mirror when it is missing but never refreshes it from GitHub', async () => {
    const w = await setupMirrorWorld();
    await commitFile(w.workspace, 'page.md', 'one\n', 'halley-checkpoint: Add page /page');
    await w.driver.backupSessionBranch(w.session);
    const mainInMirror = await w.mirror.branchHead('main');
    expect(mainInMirror).toMatch(/^[0-9a-f]{40}$/);
    const noticesAfterCreation = w.mirrorNotices.count;

    // The live site moves on, and plenty of time passes: later backups still do not fetch it
    await commitFile(w.upstream, 'README.md', 'newer\n', 'live site update');
    await w.clock.advance(10 * 60_000);
    const later = await commitFile(w.workspace, 'page.md', 'two\n', 'halley-checkpoint: Update page /page');
    await w.driver.backupSessionBranch(w.session);
    expect(await w.mirror.branchHead(w.branch)).toBe(later);
    expect(await w.mirror.branchHead('main')).toBe(mainInMirror);
    expect(w.mirrorNotices.count).toBe(noticesAfterCreation);
  });

  it('with a commit asked for, skips the workspaces host when the mirror already holds it', async () => {
    const w = await setupMirrorWorld();
    const sha = await commitFile(w.workspace, 'page.md', 'one\n', 'halley-checkpoint: Add page /page');
    await w.driver.backupSessionBranch(w.session, { sha });
    expect(await w.mirror.branchHead(w.branch)).toBe(sha);
    expect(w.supervisorCalls).toHaveLength(1);

    await w.driver.backupSessionBranch(w.session, { sha });
    expect(w.supervisorCalls).toHaveLength(1);
  });

  it('refuses to back up a branch that is not a draft branch', async () => {
    const w = await setupMirrorWorld();
    await expect(w.driver.backupSessionBranch({ ...w.session, working_branch: 'main' })).rejects.toThrow(
      /non-halley branch/,
    );
    expect(w.supervisorCalls).toEqual([]);
  });

  it('publish still reaches GitHub, with exactly the verified commit even when a backup is newer', async () => {
    const w = await setupMirrorWorld();
    const verified = await commitFile(w.workspace, 'page.md', 'one\n', 'halley-checkpoint: Add page /page');
    await w.driver.pushSessionBranch(w.session, '', { sha: verified });
    expect(await w.upstreamBranches()).toEqual([w.branch, 'main'].sort());
    expect(await git(w.upstream, 'rev-parse', `refs/heads/${w.branch}`)).toBe(verified);

    // A backup of a later checkpoint lands in the mirror; pushing the verified commit ignores it
    const later = await commitFile(w.workspace, 'page.md', 'two\n', 'halley-checkpoint: Update page /page');
    await w.driver.backupSessionBranch(w.session);
    expect(await w.mirror.branchHead(w.branch)).toBe(later);
    await w.mirror.pushBranchToOrigin(w.branch, '', { sha: verified });
    expect(await git(w.upstream, 'rev-parse', `refs/heads/${w.branch}`)).toBe(verified);

    await expect(w.mirror.pushBranchToOrigin('main', '')).rejects.toThrow(/non-halley branch/);
  });
});

describe('mirror housekeeping', () => {
  it('removes the branch of a destroyed draft from the mirror, and nothing else', async () => {
    const w = await setupMirrorWorld();
    await commitFile(w.workspace, 'page.md', 'one\n', 'halley-checkpoint: Add page /page');
    await w.driver.backupSessionBranch(w.session);
    const mainBefore = await w.mirror.branchHead('main');
    expect(mainBefore).toMatch(/^[0-9a-f]{40}$/);

    await w.driver.removeSessionBranchBackup(w.session);
    expect(await w.mirror.branchHead(w.branch)).toBeNull();
    expect(await w.mirror.branchHead('main')).toBe(mainBefore);
    expect(await w.upstreamBranches()).toEqual(['main']);

    // Already gone: nothing to do, no error
    expect(await w.mirror.deleteBranch(w.branch)).toBe(false);
    await w.driver.removeSessionBranchBackup(w.session);
    // The base branch can never be removed this way
    await expect(w.mirror.deleteBranch('main')).rejects.toThrow(/non-halley branch/);
    await w.driver.removeSessionBranchBackup({ ...w.session, working_branch: 'main' });
    expect(await w.mirror.branchHead('main')).toBe(mainBefore);
  });

  it('does nothing when the mirror was never created', async () => {
    const w = await setupMirrorWorld();
    expect(await w.mirror.deleteBranch(w.branch)).toBe(false);
    expect(await w.driver.runMirrorMaintenance()).toBe('skipped');
  });

  it('runs git housekeeping only while nothing is using the mirror', async () => {
    const w = await setupMirrorWorld();
    await commitFile(w.workspace, 'page.md', 'one\n', 'halley-checkpoint: Add page /page');
    await w.driver.backupSessionBranch(w.session);

    // A push, fetch or smart-HTTP request holds a use: housekeeping is left for later
    const release = await w.mirror.gate.enter();
    expect(await w.driver.runMirrorMaintenance()).toBe('skipped');
    release();
    release(); // idempotent
    expect(w.mirror.gate.activeUses).toBe(0);
    expect(await w.driver.runMirrorMaintenance()).toBe('ran');
    // The mirror still works afterwards
    expect(await w.mirror.branchHead(w.branch)).toMatch(/^[0-9a-f]{40}$/);
  });

  it('MirrorGate makes new uses wait for housekeeping in progress', async () => {
    const gate = new MirrorGate();
    const order: string[] = [];
    let finishHousekeeping!: () => void;
    const housekeeping = gate.exclusive(async () => {
      order.push('housekeeping starts');
      await new Promise<void>((resolve) => {
        finishHousekeeping = resolve;
      });
      order.push('housekeeping ends');
      return 'done';
    });
    expect(await gate.exclusive(async () => 'second')).toBe('busy');
    const use = gate.use(async () => {
      order.push('push runs');
    });
    await new Promise((resolve) => setImmediate(resolve));
    expect(order).toEqual(['housekeeping starts']);
    finishHousekeeping();
    expect(await housekeeping).toBe('done');
    await use;
    expect(order).toEqual(['housekeeping starts', 'housekeeping ends', 'push runs']);

    // A failed use still releases the gate
    await expect(
      gate.use(async () => {
        throw new Error('push failed');
      }),
    ).rejects.toThrow('push failed');
    expect(gate.activeUses).toBe(0);
    expect(await gate.exclusive(async () => 'again')).toBe('again');
  });

  it('the reaper offers housekeeping about hourly, retries a skipped one, and waits for publishes', async () => {
    const { db } = makeTestDb(new FakeClock());
    const config = { dbBackupIntervalMs: 0, dataDir: '/nonexistent' } as HalleyConfig;
    const state = newMaintenanceState();
    let outcome: 'ran' | 'skipped' = 'skipped';
    let calls = 0;
    const driver = {
      runMirrorMaintenance: async () => {
        calls++;
        return outcome;
      },
    };
    const T0 = Date.parse('2026-01-01T12:00:00Z');

    await runMaintenancePass(config, db, state, T0, driver);
    expect(calls).toBe(1);
    // Skipped (mirror in use): offered again on the next pass
    outcome = 'ran';
    await runMaintenancePass(config, db, state, T0 + 60_000, driver);
    expect(calls).toBe(2);
    // Ran: not again within the hour
    await runMaintenancePass(config, db, state, T0 + 30 * 60_000, driver);
    expect(calls).toBe(2);
    await runMaintenancePass(config, db, state, T0 + 60_000 + MIRROR_MAINTENANCE_INTERVAL_MS, driver);
    expect(calls).toBe(3);

    // A failure is not retried on every pass, and never throws
    const failing = {
      runMirrorMaintenance: async () => {
        calls++;
        throw new Error('git is missing');
      },
    };
    const later = T0 + 3 * MIRROR_MAINTENANCE_INTERVAL_MS;
    await runMaintenancePass(config, db, state, later, failing);
    await runMaintenancePass(config, db, state, later + 60_000, failing);
    expect(calls).toBe(4);

    // Without a driver that offers it (the default call), nothing happens
    await runMaintenancePass(config, db, newMaintenanceState(), later);
    await runMaintenancePass(config, db, newMaintenanceState(), later, {});
    expect(calls).toBe(4);
  });

  it('the reaper drops the backed-up branch of a draft it destroys, and a failure there does not stop it', async () => {
    const clock = new FakeClock();
    const { db } = makeTestDb(clock);
    const a = makeTestSession(db, { kind: 'browse' });
    const b = makeTestSession(db, { kind: 'browse' });
    const removed: string[] = [];
    const driver = {
      destroy: async () => {},
      stop: async () => {},
      removeSessionBranchBackup: async (s: { id: string; working_branch: string }) => {
        removed.push(s.working_branch);
        if (s.id === a.id) throw new Error('mirror is read-only');
      },
    } as unknown as WorkspaceDriver;
    const config = {
      nodeModulesPruneDays: 7,
      archiveRetentionDays: 420,
      workspaceIdleTimeoutMs: 20 * 60_000,
      browseRetentionDays: 30,
      browseExpiringWarningDays: 10,
      browseEmptyCleanupMinutes: 30,
    } as HalleyConfig;
    await clock.advance(45 * 60_000);
    await runReaperPass(config, db, driver, clock.now(), { hasActiveConnections: () => false });
    expect(db.getSession(a.id)).toBeNull();
    expect(db.getSession(b.id)).toBeNull();
    expect(removed.sort()).toEqual([a.working_branch, b.working_branch].sort());
  });
});

describe('checkpoint and turn hooks, draft deletion, and where new drafts start', () => {
  async function setupControlPlane() {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-safety-cp-test-'));
    tmpDirs.push(tmp);
    const clock = new FakeClock({ autoAdvance: true });
    const tokens = new Map<string, string>();
    const backups: string[] = [];
    const removedBackups: string[] = [];
    const driver: WorkspaceDriver = {
      setRawWorkspaceToken: (id, token) => {
        tokens.set(id, token);
      },
      ensureRunning: async () => ({
        runnerUrl: 'http://runner.test',
        astroUrl: 'http://astro.test',
        astroBase: '/',
        baseSha: 'abc1234',
      }),
      stop: async () => {},
      destroy: async () => {},
      duplicateWorkspace: async () => {},
      pushSessionBranch: async () => {},
      fetchIntoSession: async () => {},
      backupSessionBranch: async (s) => {
        backups.push(s.id);
      },
      removeSessionBranchBackup: async (s) => {
        removedBackups.push(s.working_branch);
      },
    };
    const fakeFetch: FetchFn = async (input) => {
      const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (href === 'http://runner.test/internal/transcript') {
        return Response.json({ entries: [{ role: 'user', text: 'Please update the Easter times' }] });
      }
      return new Response('{}', { status: 404 });
    };
    const screenshots = new ScreenshotService({
      clock,
      launchBrowser: async () => {
        const emitter = new EventEmitter();
        return Object.assign(emitter, { isConnected: () => true, close: async () => {} }) as unknown as Browser;
      },
    });
    const cfg = {
      ...loadConfig(),
      dataDir: tmp,
      devLoginEnabled: true,
      allowedDomains: ['example.test'],
      adminEmails: [],
      sessionSecret: 'safety-test-secret-0123456789abcdef',
    };
    const cp = createControlPlane(cfg, driver, screenshots, { clock, fetch: fakeFetch });
    const login = await cp.app.request('/api/auth/dev-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'editor@example.test', name: 'Editor' }),
    });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const created = await cp.app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: 'Update Easter Times' }),
    });
    expect(created.status).toBe(201);
    const { session } = (await created.json()) as { session: { id: string; side?: string } };
    return { cp, clock, cookie, session, token: tokens.get(session.id)!, backups, removedBackups };
  }

  const settle = async (cp: { sessionSafety: { settled(): Promise<void> } }) => {
    // The auto-advancing clock fires the debounce timers once the event loop is idle
    for (let i = 0; i < 5; i++) {
      await new Promise((resolve) => setTimeout(resolve, 5));
      await cp.sessionSafety.settled();
    }
  };

  it('with improvements off there is one driver and drafts are plain normal-side drafts', async () => {
    const { cp, session } = await setupControlPlane();
    try {
      expect(cp.routingDriver).toBeNull();
      expect(session).not.toHaveProperty('side');
      expect(cp.db.getSession(session.id)!.side).toBe('normal');
    } finally {
      await cp.dispose();
    }
  });

  it('a checkpoint notification backs the branch up; the end of a turn captures the transcript', async () => {
    const { cp, session, token, backups } = await setupControlPlane();
    try {
      cp.db.updateSession(session.id, { runner_url: 'http://runner.test' });
      const auth = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };

      for (let i = 0; i < 3; i++) {
        const res = await cp.app.request('/internal/session/diverged', {
          method: 'POST',
          headers: auth,
          body: JSON.stringify({ changedFilesCount: 1 }),
        });
        expect(res.status).toBe(200);
      }
      const ended = await cp.app.request('/internal/session/turn-ended', { method: 'POST', headers: auth, body: '{}' });
      expect(ended.status).toBe(200);
      expect(await ended.json()).toEqual({ ok: true });

      await settle(cp);
      // Three checkpoints in a burst: one backup
      expect(backups).toEqual([session.id]);
      const capture = cp.db.getLatestTranscriptCapture(session.id);
      expect(JSON.parse(capture!.transcriptJson).entries[0].text).toBe('Please update the Easter times');

      const unauth = await cp.app.request('/internal/session/turn-ended', {
        method: 'POST',
        headers: { Authorization: 'Bearer wrong' },
      });
      expect(unauth.status).toBe(401);
    } finally {
      await cp.dispose();
    }
  });

  it('deleting a draft removes its branch from the mirror', async () => {
    const { cp, cookie, session, removedBackups } = await setupControlPlane();
    try {
      const branch = cp.db.getSession(session.id)!.working_branch;
      const res = await cp.app.request(`/api/sessions/${session.id}`, { method: 'DELETE', headers: { Cookie: cookie } });
      expect(res.status).toBe(200);
      await settle(cp);
      expect(cp.db.getSession(session.id)).toBeNull();
      expect(removedBackups).toEqual([branch]);
    } finally {
      await cp.dispose();
    }
  });

  it('new drafts start on the improved side only at level full, for an improved user, with the canary reachable', async () => {
    const { db } = makeTestDb(new FakeClock());
    const user = db.upsertUser({ email: 'alice@example.com', name: 'Alice', picture: null });
    let reachability: 'ok' | 'down' = 'ok';
    let asked = 0;
    const routingDriver = {
      getCanaryReachability: async () => {
        asked++;
        return reachability;
      },
    } as unknown as ControlPlaneContext['routingDriver'];
    const ctx = (improvementsLevel: HalleyConfig['improvementsLevel'], routing = routingDriver) => ({
      config: { improvementsLevel } as HalleyConfig,
      db,
      routingDriver: routing,
    });

    // A normal-side user never even asks the canary
    expect(await resolveNewDraftSide(ctx('full'), user.id)).toBe('normal');
    expect(asked).toBe(0);

    db.setUserSide(user.id, 'improved');
    expect(await resolveNewDraftSide(ctx('full'), user.id)).toBe('improved');
    expect(await resolveNewDraftSide(ctx('off'), user.id)).toBe('normal');
    expect(await resolveNewDraftSide(ctx('reports'), user.id)).toBe('normal');
    expect(await resolveNewDraftSide(ctx('full', null), user.id)).toBe('normal');

    reachability = 'down';
    expect(await resolveNewDraftSide(ctx('full'), user.id)).toBe('normal');
    expect(asked).toBe(2);
  });
});
