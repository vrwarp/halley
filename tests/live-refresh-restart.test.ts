/**
 * Opening a draft that is behind the live website: Halley merges the updates at once and restarts the
 * preview server while the page is still being rendered. The person must not be told that the page has
 * an error, nor that live refresh is off.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { chromium, execFileAsync, previewFrame, signIn, startStack, type Browser, type HalleyStack } from './e2e-harness.js';
import { inspect, mark, marked } from './live-refresh-helpers.js';

const COVER = '[data-testid="preview-error-cover"]';
const STEPS = 25;

/** Runs in the page: keeps every text the preview area showed over the page. */
function recordCovers(selector: string) {
  if (window.top !== window) return;
  const seen: string[] = [];
  (window as unknown as { __covers: string[] }).__covers = seen;
  const look = () => {
    const text = document.querySelector<HTMLElement>(selector)?.innerText.replace(/\s+/g, ' ').trim();
    if (text && seen.at(-1) !== text) seen.push(text);
    requestAnimationFrame(look);
  };
  look();
}

/**
 * The compiler helper (esbuild) of this stack's preview server dies while the page is being rendered.
 * It happens when the server is stopped while its main thread is busy: too short a moment to hit
 * reliably, so the test makes it happen.
 */
async function killCompiler(stackDir: string): Promise<number> {
  let killed = 0;
  for (const pid of await fs.readdir('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      if (!(await fs.readFile(`/proc/${pid}/cmdline`, 'utf8')).includes('esbuild')) continue;
      if (!(await fs.readlink(`/proc/${pid}/cwd`)).startsWith(stackDir)) continue;
      process.kill(Number(pid), 'SIGKILL');
      killed += 1;
    } catch {
      // the process ended meanwhile, or is not ours
    }
  }
  return killed;
}

describe.skipIf(process.platform !== 'linux')('opening a draft that has to be updated first', () => {
  let browser: Browser;
  let stack: HalleyStack;
  const git = (...args: string[]) => execFileAsync('git', args, { cwd: stack.repoDir });

  beforeAll(async () => {
    [stack, browser] = await Promise.all([
      startStack('live-refresh-restart'),
      chromium.launch({ headless: true, executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined }),
    ]);
    // a page whose first part takes a few seconds, as a big one does on a cold start: it is cut off in there
    const gen = path.join(stack.repoDir, 'src/gen');
    await fs.mkdir(gen, { recursive: true });
    for (let i = 0; i < STEPS; i++) await fs.writeFile(path.join(gen, `g${i}.ts`), `export const n: number = ${i};\n`);
    await fs.mkdir(path.join(stack.repoDir, 'src/components'), { recursive: true });
    await fs.writeFile(
      path.join(stack.repoDir, 'src/components/Slow.astro'),
      `---
const files = import.meta.glob('../gen/*.ts');
let sum = 0;
for (const load of Object.values(files)) {
  await new Promise((done) => setTimeout(done, 120));
  sum += ((await load()) as { n: number }).n;
}
---
<p>{sum}</p>
`,
    );
    const home = path.join(stack.repoDir, 'src/pages/index.astro');
    const src = await fs.readFile(home, 'utf8');
    await fs.writeFile(
      home,
      src.replace(/^---\r?\n/, () => `---\nimport Slow from '../components/Slow.astro';\n`).replace(/<body[^>]*>/, (body) => `${body}<Slow />`),
    );
    await git('add', '-A');
    await git('commit', '-m', 'Slow home page');
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
    await stack?.close();
  });

  it('shows neither an error page nor "Live refresh off" while the preview restarts', async () => {
    const ctx = await browser.newContext({ viewport: { width: 1300, height: 850 } });
    await ctx.addInitScript(recordCovers, COVER);
    const page = await ctx.newPage();
    await signIn(page, stack.baseUrl, 'admin@thecrossing.website');
    await page.fill('input[placeholder*="Easter service times"]', 'Behind');
    await page.click('button:has-text("New edit")');
    await page.frameLocator('iframe').locator('h1').waitFor({ timeout: 60_000 });
    const url = page.url();
    const sessionId = new URL(url).searchParams.get('session')!;

    // the control plane caches the list of live updates for half a minute; the merge itself is real
    let behind = false;
    await page.route('**/upstream-status', (route) =>
      route.fulfill({ json: { behind, latestMainSha: 'x', newerCommits: [], coEditors: [] } }),
    );
    const seen: string[] = [];
    for (let round = 1; round <= 3; round++) {
      // asleep, so that the preview server starts cold and the page still has to be compiled
      const headers = { origin: stack.baseUrl };
      await page.goto('about:blank');
      expect((await page.request.post(`${stack.baseUrl}/api/admin/sessions/${sessionId}/sleep`, { headers })).status()).toBe(200);
      await fs.writeFile(path.join(stack.repoDir, 'src/gen/g0.ts'), `export const n: number = ${100 + round};\n`);
      await git('commit', '-am', `Live update ${round}`);
      behind = true;
      const synced = page.waitForResponse((r) => r.url().endsWith('/sync') && r.request().method() === 'POST', { timeout: 30_000 });
      const syncing = page.waitForRequest((r) => r.url().endsWith('/sync') && r.method() === 'POST', { timeout: 30_000 });
      await page.goto(url);
      await syncing;
      // on a slow machine the preview server may not have started its compiler yet
      await expect.poll(() => killCompiler(path.dirname(stack.repoDir)), { timeout: 10_000, interval: 50 }).toBeGreaterThan(0);
      expect((await synced).status()).toBe(200);
      behind = false;
      await page.waitForTimeout(500);
      await page.frameLocator('iframe').locator('h1').waitFor({ timeout: 60_000 });
      seen.push(...(await page.evaluate(() => (window as unknown as { __covers: string[] }).__covers)));
    }
    const logs = stack.logs.join('');
    expect(seen.filter((t) => /error/i.test(t))).toEqual([]);
    expect(logs).toMatch(/service (is no longer running|was stopped)/i); // the page really failed
    // The first scan for changes the watcher missed, which coming back to the tab asks for: this server
    // has just started and nothing changed since, so the page must not reload under the person's hands
    const frame = await previewFrame(page);
    await expect.poll(async () => (await inspect(frame)).status, { timeout: 15_000 }).toEqual({ state: 'live' });
    await mark(frame);
    await frame.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForTimeout(8_000);
    expect(await marked(await previewFrame(page))).toBe(true);
    expect(stack.logs.join('')).not.toContain('PREVIEW_LIVE_REFRESH_DEGRADED');
    await ctx.close();
  }, 180_000);
});
