import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CanaryStateSchema, type CanaryState } from '@halley/shared';
import { CanaryLauncher, pruneSnapshots, snapshotConversations } from '../src/canary-launcher.js';

type Mode = 'ok' | 'never' | 'exit' | 'crashy' | 'wrong-protocol' | 'dies-after-healthy-once';

/** A tiny stand-in for supervisor.js: serves /health (or deliberately does not). */
function fakeSupervisor(name: string, mode: Mode): string {
  return `
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
const name = ${JSON.stringify(name)};
const mode = ${JSON.stringify(mode)};
const dir = process.env.WORKSPACES_DIR;
fs.appendFileSync(path.join(dir, 'starts.log'), name + ' ' + (process.env.HALLEY_CANARY_BUILD_ID ?? '') + '\\n');
if (mode === 'exit') process.exit(1);
if (mode === 'never') setInterval(() => {}, 1000);
else {
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ ok: true, protocolVersion: mode === 'wrong-protocol' ? 99 : 2, name }));
  });
  server.listen(Number(process.env.SUPERVISOR_PORT), '127.0.0.1');
  if (mode === 'crashy') setTimeout(() => process.exit(7), 250);
  if (mode === 'dies-after-healthy-once') {
    const marker = path.join(dir, name + '.died');
    if (!fs.existsSync(marker)) setTimeout(() => { fs.writeFileSync(marker, 'x'); process.exit(7); }, 250);
  }
}
process.on('SIGTERM', () => { fs.appendFileSync(path.join(dir, 'starts.log'), name + ' stopped\\n'); process.exit(0); });
`;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = (srv.address() as net.AddressInfo).port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitFor<T>(what: string, fn: () => T | null | undefined | false, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe('canary launcher', () => {
  let root: string;
  let buildsDir: string;
  let workspacesDir: string;
  let imageEntry: string;
  let port: number;
  let launcher: CanaryLauncher | null;

  const addBuild = (id: string, mode: Mode) => {
    const entry = path.join(buildsDir, id, 'packages/workspace-runner/dist/supervisor.js');
    fs.mkdirSync(path.dirname(entry), { recursive: true });
    fs.writeFileSync(entry, fakeSupervisor(id, mode));
  };
  const setCurrent = (id: string) => {
    const tmp = path.join(buildsDir, '.current.tmp');
    fs.writeFileSync(tmp, JSON.stringify({ buildId: id, commit: `commit-of-${id}`, path: id, changes: [], createdAt: new Date().toISOString() }));
    fs.renameSync(tmp, path.join(buildsDir, 'current.json'));
  };
  const control = (action: string, nonce: string) => fs.writeFileSync(path.join(buildsDir, 'canary-control.json'), JSON.stringify({ action, nonce }));
  const state = (): CanaryState | null => {
    try {
      return CanaryStateSchema.parse(JSON.parse(fs.readFileSync(path.join(buildsDir, 'canary-state.json'), 'utf8')));
    } catch {
      return null;
    }
  };
  const starts = () => (fs.existsSync(path.join(workspacesDir, 'starts.log')) ? fs.readFileSync(path.join(workspacesDir, 'starts.log'), 'utf8').trim().split('\n') : []);
  const serving = async (): Promise<string | null> => {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(500) });
      return ((await res.json()) as { name: string }).name;
    } catch {
      return null;
    }
  };
  const runningHealthy = (id: string) => () => {
    const s = state();
    return s && s.running === id && s.phase === 'healthy' ? s : null;
  };
  const addSession = (id: string, content: string) => {
    const dir = path.join(workspacesDir, 'sessions', id, 'state');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'pi.sqlite'), content);
    fs.writeFileSync(path.join(dir, 'pi.sqlite-wal'), `${content}-wal`);
  };

  async function launch(overrides: Partial<ConstructorParameters<typeof CanaryLauncher>[0]> = {}): Promise<CanaryLauncher> {
    launcher = new CanaryLauncher({
      buildsDir,
      imageEntry,
      port,
      workspacesDir,
      env: { ...process.env, WORKSPACES_DIR: workspacesDir },
      expectedProtocol: 2,
      pollMs: 40,
      healthIntervalMs: 30,
      healthTimeoutMs: 1_200,
      settleMs: 150,
      stopGraceMs: 2_000,
      maxCrashes: 2,
      imageRetryMs: 50,
      ...overrides,
    });
    await launcher.start();
    return launcher;
  }

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'halley-canary-'));
    buildsDir = path.join(root, 'builds');
    workspacesDir = path.join(root, 'workspaces');
    fs.mkdirSync(buildsDir, { recursive: true });
    fs.mkdirSync(workspacesDir, { recursive: true });
    imageEntry = path.join(root, 'image', 'supervisor.js');
    fs.mkdirSync(path.dirname(imageEntry), { recursive: true });
    fs.writeFileSync(imageEntry, fakeSupervisor('image', 'ok'));
    port = await freePort();
    launcher = null;
  });

  afterEach(async () => {
    await launcher?.stop();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('runs the image\'s own code when no build was handed over', async () => {
    await launch();
    await waitFor('image healthy', runningHealthy('image'));
    expect(await serving()).toBe('image');
    expect(state()).toMatchObject({ running: 'image', lastGood: null, failed: [] });
    expect(starts()).toEqual(['image image']);
  });

  it('picks the current build, passes the environment on, and makes it the last good build once settled', async () => {
    addBuild('b1', 'ok');
    setCurrent('b1');
    await launch();
    const first = await waitFor('b1 healthy', runningHealthy('b1'));
    expect(first.since).toMatch(/^\d{4}-/);
    expect(await serving()).toBe('b1');
    await waitFor('b1 last good', () => state()?.lastGood === 'b1');
    expect(state()).toMatchObject({ running: 'b1', lastGood: 'b1', failed: [], phase: 'healthy' });
    expect(starts()).toEqual(['b1 b1']);
  });

  it('falls back to the last good build when the current one never becomes healthy', async () => {
    addBuild('b1', 'ok');
    addBuild('b2', 'never');
    fs.writeFileSync(path.join(buildsDir, 'canary-state.json'), JSON.stringify({ running: 'b1', lastGood: 'b1', failed: [], since: new Date().toISOString() }));
    setCurrent('b2');
    await launch({ healthTimeoutMs: 400 });
    await waitFor('b1 healthy', runningHealthy('b1'));
    expect(state()).toMatchObject({ running: 'b1', lastGood: 'b1', failed: ['b2'] });
    expect(await serving()).toBe('b1');
    expect(starts().filter((l) => !l.endsWith('stopped'))).toEqual(['b2 b2', 'b1 b1']);
  });

  it('falls back to the image when the current build exits and nothing else is good', async () => {
    addBuild('b2', 'exit');
    setCurrent('b2');
    await launch();
    await waitFor('image healthy', runningHealthy('image'));
    expect(state()).toMatchObject({ running: 'image', lastGood: null, failed: ['b2'] });
    // the failed build is not tried again
    await new Promise((r) => setTimeout(r, 200));
    expect(starts()).toEqual(['b2 b2', 'image image']);
  });

  it('rejects a build that reports another protocol version', async () => {
    addBuild('b2', 'wrong-protocol');
    setCurrent('b2');
    await launch();
    await waitFor('image healthy', runningHealthy('image'));
    expect(state()!.failed).toEqual(['b2']);
  });

  it('remembers failed builds across a restart of the launcher', async () => {
    addBuild('b2', 'ok');
    setCurrent('b2');
    fs.writeFileSync(path.join(buildsDir, 'canary-state.json'), JSON.stringify({ running: 'image', lastGood: null, failed: ['b2'], since: new Date().toISOString() }));
    await launch();
    await waitFor('image healthy', runningHealthy('image'));
    expect(starts()).toEqual(['image image']);
  });

  it('switches when current.json names a new build, stopping the old supervisor first', async () => {
    addBuild('b1', 'ok');
    setCurrent('b1');
    await launch();
    await waitFor('b1 last good', () => state()?.lastGood === 'b1');
    addBuild('b3', 'ok');
    setCurrent('b3');
    await waitFor('b3 healthy', runningHealthy('b3'));
    expect(await serving()).toBe('b3');
    expect(starts()).toEqual(['b1 b1', 'b1 stopped', 'b3 b3']);
    await waitFor('b3 last good', () => state()?.lastGood === 'b3');
    expect(state()!.goodHistory).toEqual(['b3', 'b1']);
  });

  it('returns to the last good build by itself when a new build fails', async () => {
    addBuild('b1', 'ok');
    setCurrent('b1');
    await launch({ healthTimeoutMs: 400 });
    await waitFor('b1 last good', () => state()?.lastGood === 'b1');
    addBuild('b4', 'never');
    setCurrent('b4');
    await waitFor('b4 failed', () => state()?.failed.includes('b4'));
    await waitFor('b1 healthy again', runningHealthy('b1'));
    expect(await serving()).toBe('b1');
    expect(state()).toMatchObject({ running: 'b1', lastGood: 'b1', failed: ['b4'] });
  });

  it('restarts a build that crashed once, and gives up on one that keeps crashing', async () => {
    addBuild('b5', 'dies-after-healthy-once');
    setCurrent('b5');
    await launch({ maxCrashes: 2, settleMs: 100 });
    await waitFor('b5 started twice', () => starts().filter((l) => l === 'b5 b5').length === 2);
    await waitFor('b5 last good', () => state()?.lastGood === 'b5');
    expect(state()!.failed).toEqual([]);

    addBuild('b6', 'crashy');
    setCurrent('b6');
    await waitFor('b6 failed', () => state()?.failed.includes('b6'), 20_000);
    await waitFor('b5 healthy again', runningHealthy('b5'));
    expect(starts().filter((l) => l === 'b6 b6').length).toBe(2);
  });

  it('acts on a rollback or restart request once per nonce', async () => {
    addBuild('b1', 'ok');
    setCurrent('b1');
    await launch();
    await waitFor('b1 last good', () => state()?.lastGood === 'b1');
    addBuild('b3', 'ok');
    setCurrent('b3');
    await waitFor('b3 last good', () => state()?.lastGood === 'b3');

    control('restart', 'n1');
    await waitFor('b3 restarted', () => starts().filter((l) => l === 'b3 b3').length === 2);
    await waitFor('b3 healthy', runningHealthy('b3'));
    expect(state()!.controlNonce).toBe('n1');
    await new Promise((r) => setTimeout(r, 200));
    expect(starts().filter((l) => l === 'b3 b3').length).toBe(2); // same nonce: not again

    control('rollback', 'n2');
    await waitFor('b1 healthy', runningHealthy('b1'));
    expect(state()).toMatchObject({ running: 'b1', lastGood: 'b1', failed: ['b3'], controlNonce: 'n2' });
    expect(await serving()).toBe('b1');

    launcher!.requestRestart(); // what SIGHUP does
    await waitFor('b1 restarted', () => starts().filter((l) => l === 'b1 b1').length === 3);
    await waitFor('b1 healthy', runningHealthy('b1'));
  });

  it('snapshots every conversation before a build first serves, and keeps the newest snapshots', async () => {
    addSession('s1', 'one');
    addSession('s2', 'two');
    fs.mkdirSync(path.join(workspacesDir, 'sessions', 'warm', 'state'), { recursive: true });
    fs.writeFileSync(path.join(workspacesDir, 'sessions', 'warm', '.warm-slot'), '');
    fs.writeFileSync(path.join(workspacesDir, 'sessions', 'warm', 'state', 'pi.sqlite'), 'warm');
    const snapshots = path.join(workspacesDir, 'snapshots');

    addBuild('b1', 'ok');
    setCurrent('b1');
    await launch({ keepSnapshots: 2 });
    await waitFor('b1 healthy', runningHealthy('b1'));
    expect(fs.readdirSync(path.join(snapshots, 'b1')).sort()).toEqual(['s1', 's2', 'snapshot.json']);
    expect(fs.readFileSync(path.join(snapshots, 'b1', 's1', 'pi.sqlite'), 'utf8')).toBe('one');
    expect(fs.readFileSync(path.join(snapshots, 'b1', 's1', 'pi.sqlite-wal'), 'utf8')).toBe('one-wal');

    // the store changes while b1 serves; the next build's snapshot has the newer content
    addSession('s1', 'one-changed');
    addBuild('b2', 'ok');
    setCurrent('b2');
    await waitFor('b2 healthy', runningHealthy('b2'));
    expect(fs.readFileSync(path.join(snapshots, 'b2', 's1', 'pi.sqlite'), 'utf8')).toBe('one-changed');
    expect(fs.readFileSync(path.join(snapshots, 'b1', 's1', 'pi.sqlite'), 'utf8')).toBe('one');
    // taken between stopping b1 and starting b2
    expect(starts()).toEqual(['b1 b1', 'b1 stopped', 'b2 b2']);

    addBuild('b3', 'ok');
    setCurrent('b3');
    await waitFor('b3 healthy', runningHealthy('b3'));
    expect(fs.readdirSync(snapshots).sort()).toEqual(['b2', 'b3']);

    // a restart of the same build does not overwrite its snapshot
    addSession('s1', 'later');
    launcher!.requestRestart();
    await waitFor('b3 restarted', () => starts().filter((l) => l === 'b3 b3').length === 2);
    expect(fs.readFileSync(path.join(snapshots, 'b3', 's1', 'pi.sqlite'), 'utf8')).toBe('one-changed');
  });

  it('stops the supervisor when the launcher is stopped', async () => {
    addBuild('b1', 'ok');
    setCurrent('b1');
    const l = await launch();
    await waitFor('b1 healthy', runningHealthy('b1'));
    await l.stop();
    launcher = null;
    expect(await serving()).toBeNull();
    expect(starts()).toEqual(['b1 b1', 'b1 stopped']);
    expect(state()).toMatchObject({ phase: 'stopped' });
  });

  it('ignores a build id that would leave the builds directory', async () => {
    fs.writeFileSync(path.join(buildsDir, 'current.json'), JSON.stringify({ buildId: '../image', commit: 'c', path: 'x', changes: [], createdAt: 'now' }));
    await launch();
    await waitFor('image healthy', runningHealthy('image'));
    expect(state()!.failed).toEqual([]);
  });
});

describe('conversation snapshots', () => {
  it('copies stores with their WAL files, skips sessions without one, and prunes by age', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'halley-snap-'));
    try {
      const workspacesDir = path.join(root, 'ws');
      const snapshotsDir = path.join(root, 'snaps');
      const state = path.join(workspacesDir, 'sessions', 'a', 'state');
      fs.mkdirSync(state, { recursive: true });
      for (const f of ['pi.sqlite', 'pi.sqlite-wal', 'pi.sqlite-shm', 'flight-recorder.jsonl']) fs.writeFileSync(path.join(state, f), f);
      fs.mkdirSync(path.join(workspacesDir, 'sessions', 'empty', 'state'), { recursive: true });

      const first = await snapshotConversations({ workspacesDir, snapshotsDir, buildId: 'b1', now: new Date('2026-01-01T00:00:00Z') });
      expect(first).toEqual({ created: true, sessions: ['a'] });
      expect(fs.readdirSync(path.join(snapshotsDir, 'b1', 'a')).sort()).toEqual(['pi.sqlite', 'pi.sqlite-shm', 'pi.sqlite-wal']);
      expect(await snapshotConversations({ workspacesDir, snapshotsDir, buildId: 'b1' })).toEqual({ created: false, sessions: [] });

      for (let i = 2; i <= 4; i++) {
        await snapshotConversations({ workspacesDir, snapshotsDir, buildId: `b${i}`, keep: 10, now: new Date(`2026-01-0${i}T00:00:00Z`) });
      }
      fs.mkdirSync(path.join(snapshotsDir, 'someone-elses'));
      fs.mkdirSync(path.join(snapshotsDir, '.tmp-b9-1'));
      expect((await pruneSnapshots(snapshotsDir, 2)).sort()).toEqual(['b1', 'b2']);
      expect(fs.readdirSync(snapshotsDir).sort()).toEqual(['b3', 'b4', 'someone-elses']);

      // no sessions directory at all (first boot) still records the snapshot
      const empty = await snapshotConversations({ workspacesDir: path.join(root, 'none'), snapshotsDir, buildId: 'b5' });
      expect(empty).toEqual({ created: true, sessions: [] });
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });
});
