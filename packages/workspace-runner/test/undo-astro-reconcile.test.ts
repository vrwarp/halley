import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createRunner,
  loadRunnerConfig,
  type AstroManagerLike,
  type PiRuntimeLike,
} from '../src/index.js';

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) =>
  (await exec('git', args, { cwd })).stdout.trim();

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const a = srv.address();
      srv.close(() => (a && typeof a === 'object' ? resolve(a.port) : reject(new Error('no port'))));
    });
  });
}

function spyAstro() {
  const events: string[] = [];
  let paused = false;
  const status = { ready: true, state: 'ready', port: 4321, previewBase: '/', originalBase: '/' };
  const manager = {
    start: async () => {
      events.push('start');
      paused = false;
      return status;
    },
    stop: async () => {
      events.push('stop');
    },
    pause: async () => {
      events.push('pause');
      paused = true;
      status.ready = false;
      status.state = 'paused';
    },
    resume: async () => {
      events.push('resume');
      if (!paused) return;
      paused = false;
      status.ready = true;
      status.state = 'ready';
    },
    restart: async () => {
      events.push('restart');
      paused = false;
      status.ready = true;
      status.state = 'ready';
    },
    getStatus: () => ({ ...status }),
  } as unknown as AstroManagerLike;
  return { manager, events, isPaused: () => paused };
}

function fakePi(): PiRuntimeLike {
  return {
    start: async () => undefined,
    stop: async () => undefined,
    isBusy: () => false,
    reloadAgentsMd: async () => undefined,
    addSystemContextNote: () => undefined,
    getResolvedModelId: () => 'claude-haiku-5-5',
    resolveModelAlias: (m: string) => m,
    submitPageCreationRequest: async () => undefined,
    submitUserInput: async () => undefined,
    submitOptimizationRequest: async () => undefined,
    abort: async () => undefined,
    continueRun: async () => undefined,
    getDebugTrace: () => ({}),
  } as unknown as PiRuntimeLike;
}

async function setupRunnerEnv() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-undo-astro-'));
  const bare = path.join(root, 'remote.git');
  const upstream = path.join(root, 'upstream');
  const wsRepo = path.join(root, 'workspace');
  const stateDir = path.join(root, 'state');
  await fs.mkdir(stateDir, { recursive: true });

  await exec('git', ['init', '--bare', '-b', 'main', bare]);
  await exec('git', ['clone', bare, upstream]);
  await git(upstream, 'config', 'user.name', 'Editor');
  await git(upstream, 'config', 'user.email', 'editor@example.com');
  await fs.mkdir(path.join(upstream, 'src/layouts'), { recursive: true });
  await fs.mkdir(path.join(upstream, 'src/components'), { recursive: true });
  await fs.mkdir(path.join(upstream, 'src/pages'), { recursive: true });
  await fs.writeFile(
    path.join(upstream, 'package.json'),
    JSON.stringify({ name: 'site', version: '1.0.0', scripts: { build: 'astro build' } }, null, 2) + '\n',
  );
  await fs.writeFile(
    path.join(upstream, 'src/layouts/BaseLayout.astro'),
    '---\n---\n<html><body><slot /></body></html>\n',
  );
  await fs.writeFile(
    path.join(upstream, 'src/pages/index.astro'),
    '---\nimport BaseLayout from "../layouts/BaseLayout.astro";\n---\n<BaseLayout><h1>Home</h1></BaseLayout>\n',
  );
  await git(upstream, 'add', '-A');
  await git(upstream, 'commit', '-m', 'init');
  await git(upstream, 'push', 'origin', 'main');

  // Publish a commit that adds a component and imports it from BaseLayout (the X-mas undo scenario)
  await fs.writeFile(path.join(upstream, 'src/components/Snowfall.astro'), '<div class="snow" />\n');
  await fs.writeFile(
    path.join(upstream, 'src/layouts/BaseLayout.astro'),
    '---\nimport Snowfall from "../components/Snowfall.astro";\n---\n<html><body><Snowfall /><slot /></body></html>\n',
  );
  await git(upstream, 'add', '-A');
  await git(upstream, 'commit', '-m', 'X-mas');
  await git(upstream, 'push', 'origin', 'main');
  const xmasSha = await git(upstream, 'rev-parse', 'HEAD');

  await exec('git', ['clone', bare, wsRepo]);
  await git(wsRepo, 'config', 'user.name', 'Editor');
  await git(wsRepo, 'config', 'user.email', 'editor@example.com');
  await git(wsRepo, 'checkout', '-b', 'halley/undo-x-mas');

  const runnerPort = await freePort();
  const astro = spyAstro();
  const token = 'test-undo-token';
  const cfg = loadRunnerConfig({
    RUNNER_PORT: String(runnerPort),
    RUNNER_BIND_HOST: '127.0.0.1',
    HALLEY_WORKSPACE_DIR: wsRepo,
    HALLEY_STATE_DIR: stateDir,
    HALLEY_SESSION_ID: 'undo-astro-sess',
    BASE_BRANCH: 'main',
    HALLEY_WORKSPACE_TOKEN: token,
    CONTROL_PLANE_INTERNAL_URL: 'http://127.0.0.1:1',
  });
  const runner = await createRunner(cfg, {
    createAstroManager: () => astro.manager,
    createPiRuntime: () => fakePi(),
  });

  cleanups.push(async () => {
    await runner.shutdown();
    await fs.rm(root, { recursive: true, force: true });
  });

  const url = `http://127.0.0.1:${runnerPort}`;
  for (let i = 0; i < 100; i++) {
    const h = await fetch(`${url}/health`);
    if (h.status === 200) {
      const data = (await h.json()) as { astroReady?: boolean };
      if (data.astroReady) break;
    }
    await new Promise((r) => setImmediate(r));
  }

  const post = async <T = unknown>(endpoint: string, body: unknown) => {
    const res = await fetch(`${url}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-workspace-token': token },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as T };
  };

  return { root, upstream, wsRepo, stateDir, xmasSha, astro, runner, post };
}

describe('undo / bulk tree-change Astro reconciliation', () => {
  it('pauses astro dev during revert-start and restarts it when .astro components are deleted/reverted', async () => {
    const env = await setupRunnerEnv();
    env.astro.events.length = 0;

    const res = await env.post<{ status: string; revertCheckpointSha?: string }>(
      '/internal/git/revert-start',
      { shas: [env.xmasSha] },
    );

    expect(res.status).toBe(200);
    expect(res.json.status).toBe('clean');
    expect(res.json.revertCheckpointSha).toBeTruthy();

    // Astro must be paused before git read-tree runs, restarted for deleted/changed .astro files,
    // and left unpaused afterward.
    const pauseIdx = env.astro.events.indexOf('pause');
    const restartIdx = env.astro.events.indexOf('restart');
    expect(pauseIdx).toBeGreaterThanOrEqual(0);
    expect(restartIdx).toBeGreaterThan(pauseIdx);
    expect(env.astro.isPaused()).toBe(false);

    // Snowfall.astro must be gone and BaseLayout.astro clean
    await expect(fs.access(path.join(env.wsRepo, 'src/components/Snowfall.astro'))).rejects.toThrow();
    const layout = await fs.readFile(path.join(env.wsRepo, 'src/layouts/BaseLayout.astro'), 'utf8');
    expect(layout).not.toContain('Snowfall');
  });

  it('resumes astro dev cleanly when revert-start finds nothing_to_undo', async () => {
    const env = await setupRunnerEnv();
    // First revert removes X-mas
    const first = await env.post<{ status: string }>('/internal/git/revert-start', { shas: [env.xmasSha] });
    expect(first.json.status).toBe('clean');

    env.astro.events.length = 0;
    // Second revert of the same commit is nothing_to_undo: must pause + resume without staying paused
    const second = await env.post<{ status: string }>('/internal/git/revert-start', { shas: [env.xmasSha] });
    expect(second.status).toBe(200);
    expect(second.json.status).toBe('nothing_to_undo');
    expect(env.astro.events).toContain('pause');
    expect(env.astro.events).toContain('resume');
    expect(env.astro.events).not.toContain('restart');
    expect(env.astro.isPaused()).toBe(false);
  });

  it('skips astro dev restart on script-only package.json syncs', async () => {
    const env = await setupRunnerEnv();
    const { computeDependencyHash, writeNodeModulesMeta } = await import('../src/nm-cache.js');
    const initialHash = await computeDependencyHash(env.wsRepo);
    if (initialHash) {
      await writeNodeModulesMeta(env.stateDir, { mode: 'hardlinked', hash: initialHash });
    }
    await fs.writeFile(
      path.join(env.upstream, 'package.json'),
      JSON.stringify({ name: 'site', version: '1.0.0', scripts: { build: 'astro build', lint: 'echo ok' } }, null, 2) + '\n',
    );
    await git(env.upstream, 'add', '-A');
    await git(env.upstream, 'commit', '-m', 'chore: add lint script');
    await git(env.upstream, 'push', 'origin', 'main');

    env.astro.events.length = 0;
    const syncRes = await env.post<{ review: { status: string } }>('/internal/sync/start', {
      baseBranch: 'main',
      kind: 'sync',
    });
    expect(syncRes.status).toBe(200);
    expect(syncRes.json.review.status).toBe('applied');
    expect(env.astro.events).not.toContain('restart');
  });

  it('restarts astro dev when /internal/git/undo restores a previous .astro tree', async () => {
    const env = await setupRunnerEnv();
    const first = await env.post<{ status: string }>('/internal/git/revert-start', { shas: [env.xmasSha] });
    expect(first.json.status).toBe('clean');

    env.astro.events.length = 0;
    const undoRes = await env.post<{ ok: boolean }>('/internal/git/undo', { targetSha: env.xmasSha });
    expect(undoRes.status).toBe(200);
    expect(undoRes.json.ok).toBe(true);
    expect(env.astro.events).toContain('restart');
  });

  it('restarts astro dev when src/content.config.ts changes across a tree sync', async () => {
    const env = await setupRunnerEnv();
    await fs.writeFile(
      path.join(env.upstream, 'src/content.config.ts'),
      'export const collections = {};\n',
      'utf8',
    );
    await git(env.upstream, 'add', '-A');
    await git(env.upstream, 'commit', '-m', 'feat: add content schema');
    await git(env.upstream, 'push', 'origin', 'main');

    env.astro.events.length = 0;
    const syncRes = await env.post<{ review: { status: string } }>('/internal/sync/start', {
      baseBranch: 'main',
      kind: 'sync',
    });
    expect(syncRes.status).toBe(200);
    expect(syncRes.json.review.status).toBe('applied');
    expect(env.astro.events).toContain('restart');
  });
});
