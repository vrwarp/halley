/**
 * Live refresh on top of an unreliable file watcher, and of a site that never stops changing. Runs
 * `astro dev` alone (no proxy), with a plugin that swallows watcher events.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { chromium, getFreePort, type Browser } from './e2e-harness.js';
import { edit, inspect, sleep } from './live-refresh-helpers.js';

describe('live refresh when the file watcher misses changes', () => {
  const PKG = path.resolve('packages/astro-dev-edit');
  let browser: Browser;
  let dir = '';
  let origin = '';
  let astro: ChildProcess | null = null;
  let log = '';

  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-live-refresh-'));
    await fs.mkdir(path.join(dir, 'src/pages'), { recursive: true });
    await fs.mkdir(path.join(dir, 'public'), { recursive: true });
    await fs.symlink(path.join(PKG, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
    await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ name: 'fixture', private: true, type: 'module' }));
    await fs.writeFile(path.join(dir, 'public/shell.html'), '<!doctype html><iframe src="/" style="width:900px;height:500px"></iframe>');
    await fs.writeFile(
      path.join(dir, 'src/pages/index.astro'),
      '<html lang="en"><head><title>x</title></head><body><p>one</p></body></html>\n',
    );
    // Renders a different file on every request, as a site that writes generated data would
    await fs.writeFile(
      path.join(dir, 'src/pages/loop.astro'),
      `---
import fs from 'node:fs';
import '../lib/generated.ts';
setTimeout(() => fs.writeFileSync('src/lib/generated.ts', 'export default ' + Date.now() + ';\\n'), 200);
---
<html lang="en"><head><title>loop</title></head><body><p>loop</p></body></html>
`,
    );
    await fs.mkdir(path.join(dir, 'src/lib'), { recursive: true });
    await fs.writeFile(path.join(dir, 'src/lib/generated.ts'), 'export default 0;\n');
    const port = await getFreePort();
    origin = `http://127.0.0.1:${port}`;
    await fs.writeFile(
      path.join(dir, 'astro.config.mjs'),
      `import { halleyDevEdit } from ${JSON.stringify(path.join(PKG, 'dist/index.js'))};
// Swallows every watcher event for index.astro, unless it is replayed by the journal
const deaf = { name: 'deaf-watcher', enforce: 'pre', configureServer(server) {
  const emit = server.watcher.emit.bind(server.watcher);
  server.watcher.emit = (event, ...args) => {
    const own = new Error().stack.includes('hot-journal');
    if (!own && args.some((a) => String(a).endsWith('index.astro'))) return false;
    return emit(event, ...args);
  };
} };
export default {
  integrations: [halleyDevEdit({ repoRoot: ${JSON.stringify(dir)}, previewBase: '/', originalBase: '/' })],
  server: { host: '127.0.0.1', port: ${port} },
  vite: { plugins: [deaf], server: { strictPort: true, fs: { strict: false } } },
};
`,
    );
    astro = spawn(process.execPath, [path.join(PKG, 'node_modules/astro/astro.js'), 'dev'], {
      cwd: dir,
      env: { ...process.env, NODE_ENV: 'development', ASTRO_TELEMETRY_DISABLED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    astro.stdout?.on('data', (d) => (log += String(d)));
    astro.stderr?.on('data', (d) => (log += String(d)));
    browser = await chromium.launch({ headless: true, executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined });
    const deadline = Date.now() + 40_000;
    while (!(await fetch(`${origin}/`).then((r) => r.ok, () => false))) {
      if (Date.now() > deadline) throw new Error(`astro dev did not start:\n${log}`);
      await sleep(100);
    }
  });
  afterEach((t) => {
    if (t.task.result?.state === 'fail') console.error(log.slice(-3000));
  });
  afterAll(async () => {
    await browser?.close();
    if (astro && astro.exitCode === null) {
      const exited = new Promise((r) => astro!.once('exit', r));
      astro.kill('SIGTERM');
      await Promise.race([exited, sleep(5_000)]);
      if (astro.exitCode === null) astro.kill('SIGKILL');
    }
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  });

  it('finds the missed change, shows it, and reports the watcher', async () => {
    const page = await browser.newPage();
    await page.goto(`${origin}/shell.html`);
    const frame = () => page.frames().find((f) => f !== page.mainFrame())!;
    await expect.poll(() => inspect(frame()).then((i) => i.status, () => null), { timeout: 20_000 }).toEqual({ state: 'live' });
    await sleep(500);

    await edit(path.join(dir, 'src/pages/index.astro'), (s) => s.replace('one', 'two'));
    await sleep(1_500);
    expect(await frame().locator('body > p').textContent()).toBe('one'); // the watcher really missed it
    await frame().evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect.poll(() => frame().locator('body > p').textContent().catch(() => null), { timeout: 10_000 }).toBe('two');
    expect(log).toContain('file watcher missed a change');
    await page.close();
  });

  it('stops reloading a page that changes files every time it is rendered', async () => {
    const page = await browser.newPage();
    let loads = 0;
    page.on('framenavigated', (f) => f !== page.mainFrame() && (loads += 1));
    await page.goto(`${origin}/shell.html`);
    const frame = () => page.frames().find((f) => f !== page.mainFrame())!;
    await frame().goto(`${origin}/loop`);
    await expect
      .poll(() => inspect(frame()).then((i) => i.status, () => null), { timeout: 45_000, interval: 250 })
      .toEqual({ state: 'degraded', reason: 'loop' });
    const settled = loads;
    await sleep(3_000);
    expect(loads).toBe(settled);
    await page.close();
  });
});
