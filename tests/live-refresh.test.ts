/**
 * Live refresh of the preview: file changes appear in the page by themselves (Vite HMR through the
 * preview proxy), without disturbing the person editing, and with a fallback when it breaks.
 *
 * Runs the whole stack: editor app, control plane proxy, runner, astro dev.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  armPatchSaved,
  chromium,
  previewFrame,
  signIn,
  startStack,
  waitForPreviewEditMode,
  type Browser,
  type HalleyStack,
  type Page,
} from './e2e-harness.js';
import { edit, inspect, mark, marked, recordedLoads, sleep } from './live-refresh-helpers.js';

type BrowserContext = import('playwright').BrowserContext;
type WebSocketRoute = import('playwright').WebSocketRoute;

const HMR_SOCKET = /__halley_hmr/;

describe('live refresh through the preview proxy', () => {
  let browser: Browser;
  let stack: HalleyStack;
  let storage: Awaited<ReturnType<BrowserContext['storageState']>>;
  let sessionUrl = '';
  let site = '';
  let ctx: BrowserContext | null = null;
  /** The live refresh sockets of the open page, as the test wants them to behave. */
  let sockets: 'normal' | 'blocked' | 'silent' = 'normal';

  async function openEditor(mode: typeof sockets = 'normal', opts: { serviceWorkers?: 'block' } = {}): Promise<Page> {
    sockets = mode;
    ctx = await browser.newContext({ viewport: { width: 1300, height: 850 }, storageState: storage, ...opts });
    if (mode !== 'normal') {
      await ctx.routeWebSocket(HMR_SOCKET, (ws: WebSocketRoute) => {
        if (sockets === 'blocked') {
          void ws.close({ code: 1011 });
          return;
        }
        const server = ws.connectToServer();
        ws.onMessage((m) => sockets !== 'silent' && server.send(m));
        server.onMessage((m) => sockets !== 'silent' && ws.send(m));
      });
    }
    const page = await ctx.newPage();
    await page.goto(sessionUrl);
    await page.frameLocator('iframe').locator('h1').waitFor({ timeout: 60_000 });
    await (await previewFrame(page)).waitForFunction(() => '__HALLEY_HOT__' in window && document.getElementById('__halley-bridge-host'));
    return page;
  }
  const state = async (page: Page) => (await inspect(await previewFrame(page))).status;
  const waitLive = (page: Page, timeout = 15_000) =>
    expect.poll(() => state(page).catch(() => null), { timeout }).toEqual({ state: 'live' });
  const text = (page: Page, sel: string) => page.frameLocator('iframe').locator(sel).first().textContent();

  beforeAll(async () => {
    [stack, browser] = await Promise.all([
      startStack('live-refresh'),
      chromium.launch({ headless: true, executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined }),
    ]);
    const first = await browser.newContext();
    const page = await first.newPage();
    await signIn(page, stack.baseUrl, 'editor-live@thecrossing.website');
    await page.fill('input[placeholder*="Easter service times"]', 'Live refresh');
    await page.click('button:has-text("New edit")');
    await page.frameLocator('iframe').locator('h1:has-text("Welcome to our community")').waitFor({ timeout: 60_000 });
    const sessionId = /\/p\/([^/]+)\//.exec((await previewFrame(page)).url())![1]!;
    sessionUrl = page.url();
    storage = await first.storageState();
    await first.close();
    site = path.join(path.dirname(stack.repoDir), 'data/workspaces/sessions', sessionId, 'workspace');
    await fs.access(path.join(site, 'src/pages/index.astro'));
  }, 90_000);

  afterEach(async (t) => {
    if (t.task.result?.state === 'fail') console.error('=== CONTROL PLANE LOGS ===\n' + stack.logs.join('').slice(-6000));
    await ctx?.close();
    ctx = null;
  });
  afterAll(async () => {
    await browser?.close();
    await stack?.close();
  });

  it('connects, and shows style, page and content changes without anyone asking', async () => {
    const page = await openEditor();
    const errors: string[] = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    await waitLive(page);

    let frame = await previewFrame(page);
    await mark(frame);
    await edit(path.join(site, 'src/styles/site.css'), (s) => `${s}\nh1 { color: rgb(1, 2, 3); }\n`);
    await expect
      .poll(() => frame.evaluate(() => getComputedStyle(document.querySelector('h1')!).color), { timeout: 5_000 })
      .toBe('rgb(1, 2, 3)');
    await sleep(2_000);
    expect(await marked(frame)).toBe(true); // swapped in place
    expect((await inspect(frame)).stale).toEqual([]);

    // only the <style> block of the page: Astro sends a style update and no reload for these
    const index = path.join(site, 'src/pages/index.astro');
    await edit(index, (s) => `${s}\n<style>small { color: rgb(4, 5, 6); }</style>\n`);
    const smallColor = async () =>
      (await previewFrame(page)).evaluate(() => getComputedStyle(document.querySelector('small')!).color).catch(() => '');
    await expect.poll(smallColor, { timeout: 8_000 }).toBe('rgb(4, 5, 6)');
    await waitLive(page);
    await sleep(1_000);
    frame = await previewFrame(page);
    await mark(frame);
    await edit(index, (s) => s.replace('rgb(4, 5, 6)', 'rgb(7, 8, 9)'));
    await expect.poll(smallColor, { timeout: 8_000 }).toBe('rgb(7, 8, 9)');
    await sleep(2_000);
    expect(await marked(frame)).toBe(true);
    expect((await inspect(frame)).stale).toEqual([]);

    await edit(index, (s) => s.replace('every Sunday morning', 'each Sunday'));
    await expect.poll(() => text(page, 'p'), { timeout: 8_000 }).toContain('each Sunday');
    await waitLive(page);

    await edit(path.join(site, 'src/content/announcements/welcome.json'), (s) => s.replace('Fall', 'Winter'));
    await expect.poll(() => text(page, 'small'), { timeout: 8_000 }).toContain('Winter');

    // Help can tell why the preview reloaded: every load has a cause, and none is unexplained
    const loads = async () => (await recordedLoads(page)).map((e) => e.cause);
    await expect.poll(loads, { timeout: 10_000 }).toContain('file_change');
    expect((await loads())[0]).toBe('open');
    expect((await loads()).slice(1).filter((c) => c !== 'file_change')).toEqual([]);
    expect((await recordedLoads(page)).some((e) => e.inside?.detail?.includes('src/pages/index.astro'))).toBe(true);

    // a page that is not on screen
    await waitLive(page);
    await sleep(1_000);
    frame = await previewFrame(page);
    await mark(frame);
    await edit(path.join(site, 'src/pages/im-new.astro'), (s) => `${s}\n<!-- other page -->\n`);
    await sleep(2_000);
    expect(await marked(frame)).toBe(true);
    expect(errors.filter((e) => /websocket/i.test(e))).toEqual([]);
  });

  it('never reloads for the user’s own inline edit or its undo, and waits while they type', async () => {
    const page = await openEditor();
    await waitLive(page);
    await page.click('button:has-text("Edit this page")');
    await waitForPreviewEditMode(page);
    const frame = await previewFrame(page);
    await mark(frame);
    const p = page.frameLocator('iframe').locator('main > p').first();
    const original = await p.textContent();

    await p.click();
    await expect.poll(() => p.getAttribute('contenteditable'), { timeout: 10_000 }).toBe('true');
    await page.keyboard.press('End');
    await page.keyboard.type(' OWN');
    const saved = await armPatchSaved(page);
    await page.keyboard.press('Control+s');
    await saved();
    await sleep(2_500);
    expect(await marked(frame)).toBe(true);
    expect((await inspect(frame)).stale).toEqual([]);

    await page.keyboard.press('Control+z');
    await expect.poll(() => p.textContent(), { timeout: 5_000 }).toBe(original);
    await sleep(2_500);
    expect(await marked(frame)).toBe(true);

    // someone else changes the page while text is being typed: not under their hands
    await p.click();
    await expect.poll(() => p.getAttribute('contenteditable'), { timeout: 10_000 }).toBe('true');
    await page.keyboard.press('End');
    await page.keyboard.type(' TYPING');
    await edit(path.join(site, 'src/pages/index.astro'), (s) => s.replace('>Events</a>', '>All events</a>'));
    await sleep(2_500);
    expect(await marked(frame)).toBe(true);
    expect(await p.textContent()).toContain('TYPING');
    const savedAgain = await armPatchSaved(page);
    await page.keyboard.press('Control+s');
    await savedAgain();
    await expect.poll(() => text(page, 'a:last-of-type'), { timeout: 8_000 }).toBe('All events');
    expect(await text(page, 'main > p')).toContain('TYPING');
  });

  it('shows the error of a broken page, and the page again as soon as it is fixed', async () => {
    const page = await openEditor();
    await waitLive(page);
    const index = path.join(site, 'src/pages/index.astro');
    const part = path.join(site, 'src/components/LiveRefreshPart.astro');
    await fs.mkdir(path.dirname(part), { recursive: true });
    await fs.writeFile(part, '<b id="part">part</b>\n');
    await edit(index, (s) => s.replace('---\n', "---\nimport Part from '../components/LiveRefreshPart.astro';\n").replace('</main>', '<Part /></main>'));
    const shows = (want: string) => expect.poll(() => text(page, '#part').catch(() => null), { timeout: 10_000 }).toBe(want);
    await shows('part');
    const breaks: Array<[string, string]> = [
      ['crash', '<b id="part">{notDefined.x}</b>\n'],
      ['syntax', '<b id="part">{ foo( </b>\n'],
    ];
    for (const [name, source] of breaks) {
      await edit(part, () => source);
      await page.getByText("This page couldn't load right now").waitFor({ timeout: 10_000 });
      await page.getByText('Show technical details').waitFor({ timeout: 10_000 });
      expect(await page.frameLocator('iframe').locator('#part').count()).toBe(0);
      if (process.env.HALLEY_E2E_SHOTS_DIR) {
        await sleep(500);
        await page.screenshot({ path: path.join(process.env.HALLEY_E2E_SHOTS_DIR, `live-refresh-${name}.png`) });
      }
      await edit(part, () => `<b id="part">fixed ${name}</b>\n`);
      await shows(`fixed ${name}`);
      await page.getByTestId('preview-error-cover').waitFor({ state: 'detached', timeout: 5_000 });
      await waitLive(page);
    }
  });

  it('offers the technical error, and to ask Halley to fix the page', async () => {
    const page = await openEditor();
    await waitLive(page);
    const about = path.join(site, 'src/pages/im-new.astro');
    const good = await fs.readFile(about, 'utf8');
    try {
      await fs.writeFile(about, '---\nconst x = 1;\n---\n<html><head><title>x</title></head><body>{notDefined.x}</body></html>\n');
      const base = (await previewFrame(page)).url().replace(/\/$/, '');
      await page.locator('iframe').evaluate((f: HTMLIFrameElement, url: string) => f.contentWindow!.location.replace(url), `${base}/im-new`);
      await page.getByText('Show technical details').click({ timeout: 15_000 });
      await page.frameLocator('iframe').locator('vite-error-overlay').getByText('notDefined is not defined').first().waitFor();
      await page.getByText('Hide technical details').click();
      await page.fill('textarea', 'something I was still writing');
      await page.getByRole('button', { name: 'Ask Halley to fix it' }).click();
      await page.getByText(/The page \/im-new shows an error in the preview.*notDefined is not defined/).first().waitFor({ timeout: 10_000 });
      expect(await page.inputValue('textarea')).toBe('something I was still writing');
    } finally {
      await fs.writeFile(about, good);
    }
  });

  it('reconnects by itself after the preview server restarted', async () => {
    const page = await openEditor();
    await waitLive(page);
    await edit(path.join(site, 'astro.config.mjs'), (s) => `${s}\n// restart\n`);
    await expect.poll(async () => (await inspect(await previewFrame(page))).transport, { timeout: 10_000 }).not.toBe('live');
    await waitLive(page, 25_000);
    await edit(path.join(site, 'src/pages/index.astro'), (s) => s.replace('</main>', '<i id="after">after restart</i></main>'));
    await expect.poll(() => text(page, '#after').catch(() => null), { timeout: 8_000 }).toBe('after restart');
  });

  it('connects on a first visit, before the service worker is in place', async () => {
    const page = await openEditor('normal', { serviceWorkers: 'block' });
    await waitLive(page);
  });

  it('says so and still refreshes when the socket cannot connect, and recovers when it can', async () => {
    const page = await openEditor('blocked');
    await page.getByText('Live refresh off').waitFor({ timeout: 25_000 });
    expect(await state(page)).toEqual({ state: 'degraded', reason: 'socket' });
    await expect.poll(() => stack.logs.join(''), { timeout: 5_000 }).toContain('PREVIEW_LIVE_REFRESH_DEGRADED');

    await edit(path.join(site, 'src/pages/index.astro'), (s) => s.replace('</main>', '<i id="polled">polled</i></main>'));
    await expect.poll(() => text(page, '#polled').catch(() => null), { timeout: 12_000 }).toBe('polled');

    sockets = 'normal';
    await waitLive(page, 15_000);
    await page.getByText('Live refresh off').waitFor({ state: 'detached', timeout: 5_000 });
  });

  it('notices a socket that is open but dead', async () => {
    const page = await openEditor('silent');
    sockets = 'normal'; // forwards everything until told otherwise
    await waitLive(page, 25_000);
    const frame = await previewFrame(page);
    sockets = 'silent';
    await edit(path.join(site, 'src/pages/index.astro'), (s) => s.replace('</main>', '<i id="silent">silent</i></main>'));
    // the heartbeat that would find out within 20 s is also sent when the tab comes back into view
    await frame.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await expect.poll(() => text(page, '#silent').catch(() => null), { timeout: 25_000 }).toBe('silent');
  });
});
