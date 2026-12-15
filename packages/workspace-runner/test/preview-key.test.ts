/**
 * The preview key in Astro's base (`/p/<draft>~<key>/`): the supervisor starts a runner with the
 * draft's key, restarts it when the key changes (New preview link), and publishing refuses a file
 * that carries a preview address.
 */
import { execFile, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { computePreviewBase } from '../src/astro-manager.js';
import { realProcessRunner, setProcessRunner, type ProcessRunner } from '../src/proc.js';
import { RUNNER_PROTOCOL_VERSION } from '../src/runner-protocol.js';
import { createWorkspaceSupervisor } from '../src/supervisor.js';
import { findPreviewAddresses, runAstroHygieneGuard } from '../src/verify.js';

const exec = promisify(execFile);
const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});
async function tmpDir(prefix: string): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  cleanups.push(() => fs.rm(d, { recursive: true, force: true }));
  return d;
}

const KEY_A = 'AAAAAAAAAAAAAAAAAAAAA1';
const KEY_B = 'BBBBBBBBBBBBBBBBBBBBB2';

interface Spawned {
  env: NodeJS.ProcessEnv;
  signals: NodeJS.Signals[];
}

/** Runner processes are in-process fakes: an HTTP server that reports ready, ended by any signal. */
function fakeRunners(spawned: Spawned[]): ProcessRunner {
  return {
    exec: realProcessRunner.exec,
    spawn: (_cmd, _args, opts) => {
      const ee = new EventEmitter() as unknown as ChildProcess & { exitCode: number | null; signalCode: NodeJS.Signals | null };
      const entry: Spawned = { env: opts.env ?? {}, signals: [] };
      const server = http.createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true, protocolVersion: RUNNER_PROTOCOL_VERSION, astroReady: true, astroState: 'ready', originalBase: '/' }));
      });
      Object.assign(ee, {
        pid: undefined,
        exitCode: null,
        signalCode: null,
        stdout: new PassThrough(),
        stderr: new PassThrough(),
        kill: (sig: NodeJS.Signals = 'SIGTERM') => {
          entry.signals.push(sig);
          ee.signalCode = sig;
          server.close();
          server.closeAllConnections();
          queueMicrotask(() => ee.emit('exit', null, sig));
          return true;
        },
      });
      server.listen(Number(opts.env?.RUNNER_PORT), '127.0.0.1');
      cleanups.push(() => {
        server.close();
        server.closeAllConnections();
      });
      spawned.push(entry);
      return ee;
    },
  };
}

describe('preview key', () => {
  it('computePreviewBase bakes the key into Astro’s base', () => {
    expect(computePreviewBase('d1', KEY_A, '/')).toBe(`/p/d1~${KEY_A}`);
    expect(computePreviewBase('d1', KEY_A, '/church')).toBe(`/p/d1~${KEY_A}/church`);
    expect(computePreviewBase('d1', '', '/')).toBe('/p/d1');
  });

  it('the supervisor starts a runner with the draft’s key and restarts it when the key changes', async () => {
    const root = await tmpDir('halley-preview-key-sup-');
    const sessionId = `pk-${process.pid}-${Date.now()}`;
    await fs.mkdir(path.join(root, 'sessions', sessionId, 'workspace', '.git'), { recursive: true });
    const spawned: Spawned[] = [];
    const sup = createWorkspaceSupervisor({
      workspacesDir: root,
      controlPlaneInternalUrl: path.join(root, 'cp'),
      repo: 'test/site',
      baseBranch: 'main',
      modelId: 'haiku-latest',
      thinkingLevel: 'off' as const,
      gitBotName: 'Bot',
      gitBotEmail: 'bot@x.test',
      warmPoolSize: 0,
      maxActiveWorkspaces: 5,
      bindHost: '127.0.0.1',
      runnerEntry: '/fake-runner.js',
      processRunner: fakeRunners(spawned),
    });
    cleanups.push(() => setProcessRunner(null));
    cleanups.push(() => sup.stopAll());
    const start = (previewKey: string) =>
      sup.app.request(`/api/sessions/${sessionId}/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ baseBranch: 'main', workingBranch: 'halley/pk', workspaceToken: 't', previewKey }),
      });

    expect((await start(KEY_A)).status).toBe(200);
    expect(spawned).toHaveLength(1);
    expect(spawned[0]!.env.HALLEY_PREVIEW_KEY).toBe(KEY_A);

    // Same key: the running workspace is reused
    expect((await start(KEY_A)).status).toBe(200);
    expect(spawned).toHaveLength(1);

    // New preview link: the runner is stopped and started again with the new key
    expect((await start(KEY_B)).status).toBe(200);
    expect(spawned).toHaveLength(2);
    expect(spawned[0]!.signals.length).toBeGreaterThan(0);
    expect(spawned[1]!.env.HALLEY_PREVIEW_KEY).toBe(KEY_B);
  });

  describe('publish hygiene', () => {
    const address = `/p/0b8a6c1e-1111-4222-8333-944445555666~${KEY_A}/about`;

    it('refuses a committed or new file that contains a preview address', async () => {
      const repo = await tmpDir('halley-preview-key-hygiene-');
      await exec('git', ['init', '-q'], { cwd: repo });
      await fs.mkdir(path.join(repo, 'src/pages'), { recursive: true });
      await fs.writeFile(path.join(repo, 'src/pages/index.astro'), '<a href="/about">About</a>\n');
      await fs.writeFile(path.join(repo, 'src/pages/tracked.astro'), `<a href="${address}">About</a>\n`);
      await exec('git', ['add', '-A'], { cwd: repo });
      await fs.writeFile(path.join(repo, 'src/data.json'), JSON.stringify({ link: `http://localhost${address}` }));
      await fs.mkdir(path.join(repo, 'dist'), { recursive: true });
      await fs.writeFile(path.join(repo, '.gitignore'), 'dist/\n');
      await fs.writeFile(path.join(repo, 'dist/ignored.html'), `<a href="${address}">x</a>`);
      await fs.mkdir(path.join(repo, 'node_modules/pkg'), { recursive: true });
      await fs.writeFile(path.join(repo, 'node_modules/pkg/index.js'), `fetch(${JSON.stringify(address)})`);

      expect((await findPreviewAddresses(repo)).map((l) => l.split(':')[0]).sort()).toEqual([
        'src/data.json',
        'src/pages/tracked.astro',
      ]);
      const res = await runAstroHygieneGuard(repo, '/');
      expect(res.passed).toBe(false);
      expect(res.output).toContain('src/pages/tracked.astro: contains a Halley preview address');
    });

    it('passes a site without one, and works outside a git repository', async () => {
      const dir = await tmpDir('halley-preview-key-hygiene-plain-');
      await fs.mkdir(path.join(dir, 'src/pages'), { recursive: true });
      await fs.writeFile(path.join(dir, 'src/pages/index.astro'), '<a href="/p/not-a-draft">x</a>\n');
      expect(await findPreviewAddresses(dir)).toEqual([]);
      expect((await runAstroHygieneGuard(dir, '/')).passed).toBe(true);
      await fs.writeFile(path.join(dir, 'src/pages/copied.astro'), `<a href="${address}">x</a>\n`);
      expect(await findPreviewAddresses(dir)).toHaveLength(1);
    });
  });
});
