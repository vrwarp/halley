import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { WORKSPACE_HOST_PROTOCOL_VERSION } from '@halley/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { FetchFn } from '../src/clock.js';
import { loadConfig } from '../src/config.js';
import { createControlPlane } from '../src/index.js';
import type { SessionRecord } from '../src/db.js';
import { RoutingWorkspaceDriver } from '../src/drivers/routing-driver.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { FakeClock } from './helpers/fake-clock.js';
import { cleanupTestDbs, makeTestDb, makeTestSession } from './helpers/safety-fixtures.js';

afterEach(cleanupTestDbs);

type Calls = string[];

/** A host driver that records every call as `<name>:<method>[:<arg>]`. */
function recordingDriver(name: string, calls: Calls, overrides: Partial<WorkspaceDriver> = {}): WorkspaceDriver {
  const endpoint = { runnerUrl: `http://${name}:1`, astroUrl: `http://${name}:2`, astroBase: '/', baseSha: 'abc' };
  const note = (method: string, arg?: string) => calls.push([name, method, arg].filter(Boolean).join(':'));
  return {
    setRawWorkspaceToken: (id) => note('token', id),
    ensureRunning: async (s) => {
      note('ensureRunning', s.id);
      return endpoint;
    },
    stop: async (s) => note('stop', s.id),
    destroy: async (s) => note('destroy', s.id),
    restart: async (s) => {
      note('restart', s.id);
      return endpoint;
    },
    duplicateWorkspace: async (_source, target, mode) => note('duplicate', `${target.id}:${mode}`),
    pushSessionBranch: async (s) => note('push', s.id),
    fetchIntoSession: async (s) => note('fetch', s.id),
    backupSessionBranch: async (s) => note('backup', s.id),
    removeSessionBranchBackup: async (s) => note('removeBackup', s.id),
    runMirrorMaintenance: async () => {
      note('maintenance');
      return 'ran';
    },
    verifyCommit: async (s, sha) => {
      note('verifyCommit', `${s.id}:${sha}`);
      return { allPassed: true, results: [], headSha: sha };
    },
    getSupervisorReadiness: async () => ({ ok: true }),
    runDoctorChecks: async () => ({ ok: true, warnings: [], errors: [], details: { host: name } }),
    reconcileSessions: async () => note('reconcile'),
    ensureReconciledOnce: async () => note('reconcileOnce'),
    startWarmPool: () => note('startWarmPool'),
    stopWarmPool: async () => note('stopWarmPool'),
    reserveWarmWorkspace: async () => {
      note('reserveWarm');
      return { id: `warm-${name}`, volumeName: `vol-warm-${name}`, rawToken: 't', tokenHash: 'h' } as never;
    },
    releaseWarmWorkspace: async (id) => note('releaseWarm', id),
    getWarmPoolStatus: () => ({ enabled: true, target: 1, ready: 1, warming: 0 }),
    notifyMirrorUpdated: (branch) => note('mirrorUpdated', branch),
    deferSpeculativeBuilds: () => note('defer'),
    broadcastModelConfig: async () => {
      note('broadcast');
      return { updatedSessions: 1, updatedWarmSlots: 2 };
    },
    close: async () => note('close'),
    ...overrides,
  };
}

function setup(canaryOverrides: Partial<WorkspaceDriver> = {}, normalOverrides: Partial<WorkspaceDriver> = {}) {
  const clock = new FakeClock();
  const { db } = makeTestDb(clock);
  const calls: Calls = [];
  const normal = recordingDriver('normal', calls, normalOverrides);
  const canary = recordingDriver('canary', calls, canaryOverrides);
  const routing = new RoutingWorkspaceDriver(normal, canary, db, { clock, canaryWaitMs: 3_000 });
  return { clock, db, calls, routing };
}

/** A promise that never settles: a canary host that accepts the connection and then hangs. */
const hang = <T>() => new Promise<T>(() => {});

describe('RoutingWorkspaceDriver', () => {
  it('sends every per-session call to the host the draft lives on', async () => {
    const { db, calls, routing } = setup();
    const onNormal = makeTestSession(db);
    const onCanary = makeTestSession(db, { side: 'improved' });
    expect(onNormal.side ?? 'normal').toBe('normal');
    expect(onCanary.side).toBe('improved');

    for (const s of [onNormal, onCanary]) {
      routing.setRawWorkspaceToken(s.id, 'tok');
      await routing.ensureRunning(s);
      await routing.restart(s);
      await routing.stop(s);
      await routing.pushSessionBranch(s, 'gh');
      await routing.fetchIntoSession(s, 'gh');
      await routing.backupSessionBranch(s);
      await routing.destroy(s);
    }
    const methods = ['token', 'ensureRunning', 'restart', 'stop', 'push', 'fetch', 'backup', 'destroy'];
    expect(calls).toEqual([
      ...methods.map((m) => `normal:${m}:${onNormal.id}`),
      ...methods.map((m) => `canary:${m}:${onCanary.id}`),
    ]);
  });

  it('trusts the database row over a stale copy of the session (a draft that has moved)', async () => {
    const { db, calls, routing } = setup();
    const row = makeTestSession(db, { side: 'improved' });
    const staleCopy: SessionRecord = { ...row, side: 'normal' };
    await routing.ensureRunning(staleCopy);
    expect(calls).toEqual([`canary:ensureRunning:${row.id}`]);
    expect(routing.sideOfId(row.id)).toBe('improved');
    expect(routing.sideOfId('no-such-session')).toBe('normal');
  });

  it('copies on the source host, prepares fresh drafts on the target host, and refuses cross-host copies', async () => {
    const { db, calls, routing } = setup();
    const normalA = makeTestSession(db);
    const normalB = makeTestSession(db);
    const canaryA = makeTestSession(db, { side: 'improved' });
    const canaryB = makeTestSession(db, { side: 'improved' });

    await routing.duplicateWorkspace(canaryA, canaryB, 'branch-off');
    await routing.duplicateWorkspace(normalA, normalB);
    await routing.duplicateWorkspace(normalA, canaryB, 'fresh-from-main');
    expect(calls).toEqual([
      `canary:duplicate:${canaryB.id}:branch-off`,
      `normal:duplicate:${normalB.id}:branch-off`,
      `canary:duplicate:${canaryB.id}:fresh-from-main`,
    ]);
    await expect(routing.duplicateWorkspace(normalA, canaryB, 'branch-off')).rejects.toThrow(
      /from the normal version to the improved version/,
    );
  });

  it('runs commit checks, mirror housekeeping and backup removal on the normal host only', async () => {
    const { db, calls, routing } = setup();
    const onCanary = makeTestSession(db, { side: 'improved' });
    const sha = 'a'.repeat(40);
    expect(await routing.verifyCommit(onCanary, sha)).toEqual({ allPassed: true, results: [], headSha: sha });
    await routing.removeSessionBranchBackup(onCanary);
    expect(await routing.runMirrorMaintenance()).toBe('ran');
    expect(calls).toEqual([
      `normal:verifyCommit:${onCanary.id}:${sha}`,
      `normal:removeBackup:${onCanary.id}`,
      'normal:maintenance',
    ]);
  });

  it('reports the canary as ok or down without throwing', async () => {
    expect(await setup().routing.getCanaryReachability()).toBe('ok');
    expect(
      await setup({ getSupervisorReadiness: async () => ({ ok: false, error: 'refused' }) }).routing.getCanaryReachability(),
    ).toBe('down');
    expect(
      await setup({
        getSupervisorReadiness: async () => {
          throw new Error('ECONNREFUSED');
        },
      }).routing.getCanaryReachability(),
    ).toBe('down');
  });

  it('a canary that is down adds a warning and never makes Halley unhealthy or not ready', async () => {
    const { routing } = setup({
      getSupervisorReadiness: async () => ({ ok: false, error: 'refused' }),
      runDoctorChecks: async () => ({ ok: false, warnings: [], errors: ['canary is broken'], details: {} }),
    });
    expect(await routing.getSupervisorReadiness()).toEqual({ ok: true });
    const report = await routing.runDoctorChecks();
    expect(report.ok).toBe(true);
    expect(report.errors).toEqual([]);
    expect(report.warnings).toEqual(['The improved version (canary workspaces host) is not reachable.']);
    expect(report.details).toEqual({ host: 'normal', canary: 'down' });
  });

  it('a healthy canary changes nothing in the doctor report but the detail', async () => {
    const report = await setup().routing.runDoctorChecks();
    expect(report).toEqual({ ok: true, warnings: [], errors: [], details: { host: 'normal', canary: 'ok' } });
  });

  it('the normal host being unhealthy is still reported, whatever the canary says', async () => {
    const { routing } = setup(
      {},
      {
        getSupervisorReadiness: async () => ({ ok: false, error: 'down' }),
        runDoctorChecks: async () => ({ ok: false, warnings: [], errors: ['disk full'], details: {} }),
      },
    );
    expect(await routing.getSupervisorReadiness()).toEqual({ ok: false, error: 'down' });
    expect((await routing.runDoctorChecks()).errors).toEqual(['disk full']);
  });

  it('host-wide calls reach both hosts, and a failing canary does not fail them', async () => {
    const boom = async () => {
      throw new Error('canary exploded');
    };
    const { calls, routing } = setup({
      reconcileSessions: boom,
      ensureReconciledOnce: boom,
      stopWarmPool: boom,
      broadcastModelConfig: boom,
      close: boom,
      startWarmPool: () => {
        throw new Error('canary exploded');
      },
      notifyMirrorUpdated: () => {
        throw new Error('canary exploded');
      },
      deferSpeculativeBuilds: () => {
        throw new Error('canary exploded');
      },
    });
    await routing.reconcileSessions();
    await routing.ensureReconciledOnce();
    routing.startWarmPool();
    await routing.stopWarmPool();
    routing.notifyMirrorUpdated('main');
    routing.deferSpeculativeBuilds(1000);
    expect(await routing.broadcastModelConfig({} as never)).toEqual({ updatedSessions: 1, updatedWarmSlots: 2 });
    await routing.close();
    expect(calls).toEqual([
      'normal:reconcile',
      'normal:reconcileOnce',
      'normal:startWarmPool',
      'normal:stopWarmPool',
      'normal:mirrorUpdated:main',
      'normal:defer',
      'normal:broadcast',
      'normal:close',
    ]);
  });

  it('adds up both hosts when a model change is broadcast', async () => {
    const { calls, routing } = setup();
    expect(await routing.broadcastModelConfig({} as never)).toEqual({ updatedSessions: 2, updatedWarmSlots: 4 });
    expect([...calls].sort()).toEqual(['canary:broadcast', 'normal:broadcast']);
  });

  it('a canary that hangs delays host-wide calls by at most the canary wait, and never the first session list', async () => {
    const { clock, calls, routing } = setup({
      reconcileSessions: () => hang<void>(),
      ensureReconciledOnce: () => hang<void>(),
      getSupervisorReadiness: () => hang<{ ok: boolean }>(),
    });

    // The first reconcile (behind the session list) does not wait for the canary at all
    await routing.ensureReconciledOnce();
    expect(calls).toEqual(['normal:reconcileOnce']);

    let reconciled = false;
    const reconcile = routing.reconcileSessions().then(() => {
      reconciled = true;
    });
    await clock.advance(2_999);
    expect(reconciled).toBe(false);
    await clock.advance(1);
    await reconcile;
    expect(reconciled).toBe(true);

    const doctor = routing.runDoctorChecks();
    // The wait starts once the normal host has answered
    await new Promise((resolve) => setImmediate(resolve));
    await clock.advance(3_000);
    const report = await doctor;
    expect(report.ok).toBe(true);
    expect(report.warnings).toEqual([]);
    expect(report.details.canary).toBe('unknown');
  });

  it('takes warm workspaces from the asked side only and remembers where they came from', async () => {
    const { calls, routing } = setup();
    expect((await routing.reserveWarmWorkspace())?.id).toBe('warm-normal');
    const improved = await routing.reserveWarmWorkspace({ side: 'improved' });
    expect(improved?.id).toBe('warm-canary');

    // Before the session row exists, calls by id still reach the canary host
    expect(routing.sideOfId('warm-canary')).toBe('improved');
    routing.setRawWorkspaceToken('warm-canary', 'tok');
    await routing.releaseWarmWorkspace('warm-canary');
    await routing.releaseWarmWorkspace('warm-normal');
    expect(calls).toEqual([
      'normal:reserveWarm',
      'canary:reserveWarm',
      'canary:token:warm-canary',
      'canary:releaseWarm:warm-canary',
      'normal:releaseWarm:warm-normal',
    ]);
    expect(routing.sideOfId('warm-canary')).toBe('normal');
  });

  it('an empty canary warm pool yields nothing rather than a workspace from the normal host', async () => {
    const { calls, routing } = setup({ reserveWarmWorkspace: async () => null });
    expect(await routing.reserveWarmWorkspace({ side: 'improved' })).toBeNull();
    expect(calls).toEqual([]);
    expect(routing.getWarmPoolStatus()).toEqual({ enabled: true, target: 1, ready: 1, warming: 0 });
  });
});

describe('two workspaces hosts in the control plane', () => {
  async function controlPlane(improvementsLevel: 'off' | 'reports' | 'full') {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-two-hosts-'));
    const asked: string[] = [];
    const fetch: FetchFn = async (input) => {
      const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      asked.push(href);
      if (href.startsWith('http://canary.test')) throw new Error('connect ECONNREFUSED');
      if (href === 'http://normal.test/health') {
        return Response.json({ protocolVersion: WORKSPACE_HOST_PROTOCOL_VERSION, instanceId: 'normal-1', activeSessionIds: [] });
      }
      return new Response('{}', { status: 404 });
    };
    const cp = createControlPlane(
      {
        ...loadConfig(),
        dataDir: tmp,
        improvementsLevel,
        workspaceHostUrl: 'http://normal.test',
        canaryWorkspaceHostUrl: 'http://canary.test',
      },
      undefined,
      undefined,
      { fetch },
    );
    return { cp, asked, cleanup: async () => {
      await cp.dispose();
      await fs.rm(tmp, { recursive: true, force: true });
    } };
  }

  it('builds the routing driver only at level full', async () => {
    for (const level of ['off', 'reports'] as const) {
      const { cp, asked, cleanup } = await controlPlane(level);
      try {
        expect(cp.routingDriver).toBeNull();
        expect(asked.filter((u) => u.includes('canary'))).toEqual([]);
      } finally {
        await cleanup();
      }
    }
  });

  it('at level full a canary that is down is reported as down and leaves the normal host ready', async () => {
    const { cp, asked, cleanup } = await controlPlane('full');
    try {
      expect(cp.routingDriver).not.toBeNull();
      expect(await cp.routingDriver!.getCanaryReachability()).toBe('down');
      expect(asked.some((u) => u.startsWith('http://canary.test'))).toBe(true);
      expect((await cp.routingDriver!.getSupervisorReadiness()).ok).toBe(true);
    } finally {
      await cleanup();
    }
  });
});
