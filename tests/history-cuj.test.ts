/**
 * Session-history regression set: the critical user journeys that depend on Back / Forward /
 * reload doing the sensible thing in a browser tab, an installed PWA and the Android back gesture.
 *
 * Drives the *built* web app (packages/web/dist) in Chromium (desktop viewport and Pixel 7
 * emulation) with the control-plane API stubbed via request routing. Preview pages are stub HTML
 * that run the real preview client bridge (buildClientBridgeScript), so in-preview link handling is
 * the production code. "Outside the app" is a launcher page loaded first: landing back on it is
 * what closes an installed PWA.
 */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildClientBridgeScript } from '../packages/astro-dev-edit/src/client-bridge.js';

const require = createRequire(path.resolve('packages/control-plane/package.json'));
const { chromium, devices } = require('playwright') as typeof import('playwright');
type Browser = import('playwright').Browser;
type Page = import('playwright').Page;

// HALLEY_E2E_WEB_DIST: run the set against another build (e.g. to confirm it fails before a fix).
const WEB_DIST = path.resolve(process.env.HALLEY_E2E_WEB_DIST || 'packages/web/dist');
const LAUNCHER = 'http://launcher.test/';

const now = new Date().toISOString();
const mkSession = (id: string, title: string) => ({
  id, title, slug: id, kind: 'edit', parentSessionId: null, revertsSha: null, revertReason: null,
  ownerUserId: 'u1', ownerName: 'Test', ownerEmail: 'test@example.com', ownerPicture: null, isOwner: true,
  canEdit: true, repo: 'o/r', baseBranch: 'main', workingBranch: `halley/${id}`, baseSha: 'abc',
  prevBaseSha: null, status: 'running', astroReady: true, bootProgress: null, publishState: 'idle',
  publishError: null, prNumber: null, prUrl: null, liveSiteUrl: null, mergedSha: null, mergedAt: null,
  archivedAt: null, volumeExpired: false, astroBase: '/', changedFilesCount: 1, lastActiveAt: now, createdAt: now,
});
const SESSIONS = [mkSession('s1', 'Fix the hero'), mkSession('s2', 'Second draft')];
const SPEND = { spentTodayUsd: 0, dailyCapUsd: 10, extraGrantedUsd: 0, capped: false };
const USER = { id: 'u1', email: 'test@example.com', name: 'Test', picture: null, isAdmin: true, persona: 'non-technical' };
const ROUTES = ['/', '/about', '/contact'].map((r) => ({
  route: r, label: r === '/' ? 'Home' : r.slice(1)[0]!.toUpperCase() + r.slice(2), title: r, file: `src/pages${r === '/' ? '/index' : r}.astro`,
}));

const bridgeBySession = new Map<string, string>();
function previewHtml(sid: string, route: string): string {
  if (!bridgeBySession.has(sid)) bridgeBySession.set(sid, buildClientBridgeScript(`/p/${sid}/`));
  const links = ['/', '/about', '/contact']
    .map((r) => `<a id="link-${r === '/' ? 'home' : r.slice(1)}" href="/p/${sid}${r}">${r}</a>`)
    .join(' ');
  return `<!doctype html><html><head><meta charset="utf-8"><title>${route}</title></head>
<body style="font:16px sans-serif;padding:24px"><h1 id="h">Preview ${route}</h1><p>${links}</p>
<p><a id="link-section" href="#section">section</a></p><div style="height:1500px"></div><h2 id="section">Section</h2>
<script>${bridgeBySession.get(sid)}</script></body></html>`;
}

let server: http.Server;
let APP = '';
let browser: Browser;

beforeAll(async () => {
  if (!fs.existsSync(path.join(WEB_DIST, 'index.html'))) {
    throw new Error('packages/web/dist is missing: run `pnpm build` before the E2E tests');
  }
  server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://x');
    let file = path.join(WEB_DIST, path.normalize(url.pathname));
    if (!file.startsWith(WEB_DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(WEB_DIST, 'index.html');
    }
    const ext = path.extname(file);
    const type =
      { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.json': 'application/json', '.webmanifest': 'application/manifest+json' }[ext] ??
      'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  APP = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  browser = await chromium.launch({ executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined });
});

afterAll(async () => {
  await browser?.close();
  await new Promise<void>((r) => server?.close(() => r()));
});

// Runs in the app: tells the test when the app's own history traversals have all reported back.
const trackTraversals = () => {
  const w = window as unknown as { __pendingTraversals: number };
  w.__pendingTraversals = 0;
  const go = history.go.bind(history);
  history.go = (delta) => {
    w.__pendingTraversals++;
    go(delta);
  };
  // Added before the app's own listener, so a follow-up go() from that listener is counted again.
  window.addEventListener('popstate', () => {
    w.__pendingTraversals = 0;
  });
};

interface Ctx {
  page: Page;
  close: () => Promise<void>;
  state: { authed: boolean };
}

async function open(opts: { mobile?: boolean; authed?: boolean } = {}): Promise<Ctx> {
  const context = await browser.newContext({
    ...(opts.mobile ? devices['Pixel 7'] : { viewport: { width: 1280, height: 800 } }),
    serviceWorkers: 'block',
  });
  const state = { authed: opts.authed ?? true };
  // The web font comes from the internet; a slow answer would hold up every page load
  await context.route(/^https:\/\/fonts\./, (r) => r.abort());
  await context.route(`${LAUNCHER}**`, (r) =>
    r.fulfill({ contentType: 'text/html', body: '<title>launcher</title><h1>Outside the app</h1>' }),
  );
  await context.route(/\/p\//, (r) => {
    const u = new URL(r.request().url());
    const m = u.pathname.match(/^\/p\/([^/]+)(\/.*)?$/);
    if (!m) return r.fulfill({ status: 404, body: '' });
    let route = m[2] || '/';
    if (route.startsWith('/__editor')) {
      return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    if (route.length > 1) route = route.replace(/\/$/, '');
    return r.fulfill({ contentType: 'text/html', body: previewHtml(m[1]!, route) });
  });
  await context.route(/\/api\//, (r) => {
    const u = new URL(r.request().url());
    const p = u.pathname;
    const method = r.request().method();
    const json = (b: unknown, status = 200) =>
      r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(b) });
    if (p === '/api/auth/me') {
      return json(
        state.authed
          ? { authenticated: true, repo: 'o/r', user: USER, spend: SPEND }
          : { authenticated: false, repo: 'o/r', devLoginEnabled: true, googleEnabled: true },
      );
    }
    if (p === '/api/auth/dev-login') {
      state.authed = true;
      return json({ user: USER, spend: SPEND });
    }
    if (p === '/api/auth/logout') {
      state.authed = false;
      return json({ ok: true });
    }
    if (p === '/api/sessions' && method === 'GET') return json({ sessions: SESSIONS, spend: SPEND });
    if (p === '/api/history') return json({ entries: [] });
    const m = p.match(/^\/api\/sessions\/([^/]+)$/);
    if (m) {
      const s = SESSIONS.find((x) => x.id === m[1]);
      return s ? json({ session: s, spend: SPEND }) : json({ error: 'Session not found' }, 404);
    }
    if (p.endsWith('/changes')) return json({ changes: [], checkpoints: [] });
    if (p.endsWith('/routes')) return json({ routes: ROUTES });
    if (p.endsWith('/transcript')) {
      return json({ entries: [], live: { busy: false, activeTools: [], queuedCount: 0 }, pageRequests: [] });
    }
    return json({ error: 'not stubbed' }, 404);
  });
  await context.addInitScript(trackTraversals);
  await context.routeWebSocket(/\/ws\//, () => {});
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(LAUNCHER);
  return { page, state, close: () => context.close() };
}

/**
 * Where the user is: `outside`, or the app screen + preview page + open dialogs. Waits for the
 * expected answer (history traversals, iframe loads and React renders settle asynchronously), then
 * for the app to finish its own traversals, and checks that it is still there.
 */
async function expectAt(page: Page, expected: string): Promise<void> {
  const read = () => readWhere(page).catch(() => 'navigating');
  await expect.poll(read, { timeout: 10_000, interval: 50 }).toBe(expected);
  await settled(page);
  expect(await read()).toBe(expected);
}

/** No traversal of the app's own is in flight, and what it queued and rendered has run. */
async function settled(page: Page): Promise<void> {
  if (page.url().startsWith(LAUNCHER)) return;
  await page.waitForFunction(() => !(window as unknown as { __pendingTraversals?: number }).__pendingTraversals);
  await page.evaluate(
    () => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 0)))),
  );
}

async function readWhere(page: Page): Promise<string> {
  if (page.url().startsWith(LAUNCHER)) return 'outside';
  return page.evaluate(() => {
    const frame = document.querySelector('iframe');
    let preview = '';
    if (frame) {
      try {
        preview = ` preview=${frame.contentWindow!.location.pathname.replace(/^\/p\/[^/]+/, '') || '/'}`;
      } catch {
        preview = ' preview=?';
      }
    }
    const text = document.body.innerText;
    const screen = frame
      ? `editor:${new URLSearchParams(location.search).get('session')}`
      : [...document.querySelectorAll('h1')].some((h) => h.textContent?.startsWith('Admin'))
        ? 'admin'
        : document.querySelector('[data-testid="load-error"]')
        ? 'load-error'
        : /Continue with Google|Sign in/i.test(text) && !/(?:Published )?History/.test(text)
          ? 'signin'
          : /(?:Published )?History/.test(text)
            ? 'dashboard'
            : 'other';
    const dialogs = [...document.querySelectorAll('[role=dialog]')]
      .map((d) => d.getAttribute('aria-label') || '')
      .filter(Boolean);
    return `${screen}${preview}${dialogs.length ? ` [${dialogs.join('|')}]` : ''}`;
  });
}

// goBack/goForward resolve once the traversal has committed (popstate included), so a check made
// afterwards cannot be answered by the screen being left.
const traverse = async (page: Page, go: () => Promise<unknown>, expected: string) => {
  for (const deadline = Date.now() + 10_000; ; ) {
    try {
      await go();
      break;
    } catch (err) {
      // Entering or leaving the app swaps the browser's page. Until that is over Chromium refuses to
      // look at the history, before anything has moved: the same step can simply be asked for again.
      if (!/Not attached to an active page/.test(String(err)) || Date.now() > deadline) throw err;
      await new Promise((r) => setTimeout(r, 50));
    }
  }
  await settled(page);
  await expectAt(page, expected);
};
const back = (page: Page, expected: string) => traverse(page, () => page.goBack({ waitUntil: 'commit' }), expected);
const forward = (page: Page, expected: string) => traverse(page, () => page.goForward({ waitUntil: 'commit' }), expected);
const button = (page: Page, name: string | RegExp) =>
  page.getByRole('button', { name, exact: typeof name === 'string' }).filter({ visible: true }).first();
const allEdits = (page: Page, mobile: boolean) =>
  button(page, mobile ? 'All edits' : 'Back to edits');
const preview = (page: Page) => page.frameLocator('iframe');

async function openDraftFromDashboard(page: Page, title = 'Fix the hero') {
  await page.goto(`${APP}/`);
  await page.getByRole('link', { name: 'Open draft →' }).filter({ visible: true }).first().waitFor();
  const card = page.locator('a', { hasText: title }).filter({ visible: true }).first();
  await card.click();
  await preview(page).locator('#h').waitFor();
}

async function switchPage(page: Page, _mobile: boolean, label: string) {
  await button(page, 'Switch page').click();
  // Page entries are labelled by route (e.g. "/about").
  const route = `/${label.toLowerCase()}`;
  await page.getByRole('button', { name: new RegExp(`(^|\\s)${route}(\\s|$)`) }).filter({ visible: true }).last().click();
  await preview(page).getByRole('heading', { name: `Preview ${route}` }).waitFor();
}

describe.each([
  { label: 'desktop', mobile: false },
  { label: 'mobile', mobile: true },
])('history CUJs ($label)', ({ mobile }) => {
  // On a phone the chat card starts open, until the person closes it or taps the preview.
  const chat = mobile ? ' [Halley chat]' : '';

  it('CUJ 1: dashboard → draft → Back returns to the dashboard, then leaves the app', async () => {
    const { page, close } = await open({ mobile });
    try {
      await openDraftFromDashboard(page);
      await expectAt(page, `editor:s1 preview=/${chat}`);
      await back(page, 'dashboard');
      await back(page, 'outside');
      await forward(page, 'dashboard');
      await forward(page, `editor:s1 preview=/${chat}`);
    } finally {
      await close();
    }
  });

  it('CUJ 4: Back closes the Publish modal; closing it in-app leaves no dead Back press', async () => {
    const { page, close } = await open({ mobile });
    try {
      await openDraftFromDashboard(page);
      await button(page, 'Publish').click();
      await button(page, 'Close publish modal').waitFor();
      await back(page, 'editor:s1 preview=/');
      await button(page, 'Close publish modal').waitFor({ state: 'hidden' });
      // Reopen, close with X: the next Back goes straight to the dashboard.
      await button(page, 'Publish').click();
      await button(page, 'Close publish modal').click();
      await expectAt(page, 'editor:s1 preview=/');
      await back(page, 'dashboard');
      if (!mobile) {
        await page.goForward();
        await preview(page).locator('#h').waitFor();
        await button(page, 'Publish').click();
        await button(page, 'Close publish modal').waitFor();
        await page.keyboard.press('Escape');
        await button(page, 'Close publish modal').waitFor({ state: 'hidden' });
      }
    } finally {
      await close();
    }
  });

  it('CUJ 5: links inside the preview are Back steps that stay in the app', async () => {
    const { page, close } = await open({ mobile });
    try {
      await openDraftFromDashboard(page);
      await preview(page).locator('#link-about').click();
      await expectAt(page, 'editor:s1 preview=/about');
      expect(new URL(page.url()).searchParams.get('page')).toBe('/about');
      await preview(page).locator('#link-contact').click();
      await expectAt(page, 'editor:s1 preview=/contact');
      await back(page, 'editor:s1 preview=/about');
      await back(page, 'editor:s1 preview=/');
      await back(page, 'dashboard');
      await back(page, 'outside');
    } finally {
      await close();
    }
  });

  it('CUJ 6 + 7: page switcher steps, then "All edits" returns home without dead Back presses', async () => {
    const { page, close } = await open({ mobile });
    try {
      await openDraftFromDashboard(page);
      await switchPage(page, mobile, 'About');
      await switchPage(page, mobile, 'Contact');
      await expectAt(page, 'editor:s1 preview=/contact');
      await back(page, 'editor:s1 preview=/about');
      await allEdits(page, mobile).click();
      await expectAt(page, 'dashboard');
      await back(page, 'outside');
    } finally {
      await close();
    }
  });

  it('CUJ 8: dashboard tabs are history steps and survive reload', async () => {
    const { page, close } = await open({ mobile });
    try {
      await page.goto(`${APP}/`);
      await button(page, /(?:Published )?History/).click();
      await page.getByText('Live updates made in Halley and outside Halley').waitFor();
      expect(new URL(page.url()).searchParams.get('tab')).toBe('history');
      await page.reload();
      await page.getByText('Live updates made in Halley and outside Halley').waitFor();
      await page.goBack();
      await page.getByText('Your active drafts').waitFor();
      await back(page, 'outside');
    } finally {
      await close();
    }
  });

  it('CUJ 9: admin is a history step and survives reload', async () => {
    const { page, close } = await open({ mobile });
    try {
      await page.goto(`${APP}/`);
      // Admin is a header button on wide screens and an account-menu item on narrow ones
      if (mobile) {
        await button(page, 'Account menu').click();
        await page.getByRole('menuitem', { name: 'Admin', exact: true }).click();
      } else {
        await page.getByRole('button', { name: 'Admin', exact: true }).click();
      }
      await expectAt(page, 'admin');
      expect(new URL(page.url()).searchParams.get('view')).toBe('admin');
      await page.reload();
      await expectAt(page, 'admin');
      await back(page, 'dashboard');
      await back(page, 'outside');
    } finally {
      await close();
    }
  });

  it('CUJ 10: draft A → All edits → draft B → Back returns to the dashboard, then leaves', async () => {
    const { page, close } = await open({ mobile });
    try {
      await openDraftFromDashboard(page);
      await allEdits(page, mobile).click();
      await expectAt(page, 'dashboard');
      await page.locator('a', { hasText: 'Second draft' }).filter({ visible: true }).first().click();
      await preview(page).locator('#h').waitFor();
      await expectAt(page, `editor:s2 preview=/${chat}`);
      await back(page, 'dashboard');
      await back(page, 'outside');
    } finally {
      await close();
    }
  });

  it('CUJ 11: reload (or the OS restoring the app) keeps the draft and the preview page', async () => {
    const { page, close } = await open({ mobile });
    try {
      await page.goto(`${APP}/?session=s1`);
      await preview(page).locator('#link-about').click();
      await expectAt(page, 'editor:s1 preview=/about');
      await page.reload();
      await preview(page).getByRole('heading', { name: 'Preview /about' }).waitFor();
      await expectAt(page, `editor:s1 preview=/about${chat}`);
      await back(page, `editor:s1 preview=/${chat}`);
      await forward(page, `editor:s1 preview=/about${chat}`);
    } finally {
      await close();
    }
  });

  it('CUJ 12: an unsent prompt survives reload and leaving the draft', async () => {
    const { page, close } = await open({ mobile });
    try {
      await openDraftFromDashboard(page);
      const openComposer = async () => {
        const box = page.locator('textarea').filter({ visible: true }).first();
        await box.waitFor();
        return box;
      };
      await (await openComposer()).fill('make the hero taller please');
      await page.reload();
      await preview(page).locator('#h').waitFor();
      expect(await (await openComposer()).inputValue()).toBe('make the hero taller please');
      await page.goto(`${APP}/`);
      await page.locator('a', { hasText: 'Fix the hero' }).filter({ visible: true }).first().click();
      await preview(page).locator('#h').waitFor();
      expect(await (await openComposer()).inputValue()).toBe('make the hero taller please');
    } finally {
      await close();
    }
  });

  it('cold start on a deep link: "All edits" goes home and Back then leaves the app', async () => {
    const { page, close } = await open({ mobile });
    try {
      await page.goto(`${APP}/?session=s1`);
      await preview(page).locator('#h').waitFor();
      await allEdits(page, mobile).click();
      await expectAt(page, 'dashboard');
      await back(page, 'outside');
    } finally {
      await close();
    }
  });

  it('in-preview hash links do not add Back steps', async () => {
    const { page, close } = await open({ mobile });
    try {
      await openDraftFromDashboard(page);
      await preview(page).locator('#link-section').click();
      // The frame has followed the link once its hash shows; a history step for it would exist by now.
      await expect.poll(() => preview(page).locator('body').evaluate(() => location.hash)).toBe('#section');
      await back(page, 'dashboard');
    } finally {
      await close();
    }
  });
});

describe('history CUJs (mobile only)', () => {
  it('CUJ 2: Back closes the chat card instead of the app', async () => {
    const { page, close } = await open({ mobile: true });
    try {
      await openDraftFromDashboard(page);
      await expectAt(page, 'editor:s1 preview=/ [Halley chat]');
      await button(page, 'Close chat card').click();
      await button(page, 'Open Halley chat').click();
      await expectAt(page, 'editor:s1 preview=/ [Halley chat]');
      await back(page, 'editor:s1 preview=/');
      await back(page, 'dashboard');
    } finally {
      await close();
    }
  });

  it('the chat card that starts open is not a Back step', async () => {
    const { page, close } = await open({ mobile: true });
    try {
      await openDraftFromDashboard(page);
      await expectAt(page, 'editor:s1 preview=/ [Halley chat]');
      await back(page, 'dashboard');
      await back(page, 'outside');
    } finally {
      await close();
    }
  });

  it('CUJ 3: nested sheets close one at a time', async () => {
    const { page, close } = await open({ mobile: true });
    try {
      await openDraftFromDashboard(page);
      await button(page, 'More actions').click();
      await expectAt(page, 'editor:s1 preview=/ [Draft menu]');
      await button(page, /Version history/i).click();
      await expectAt(page, 'editor:s1 preview=/ [Version History]');
      await back(page, 'editor:s1 preview=/ [Draft menu]');
      await back(page, 'editor:s1 preview=/');
      await back(page, 'dashboard');
    } finally {
      await close();
    }
  });

  it('CUJ 6: a sheet opened after preview navigation closes on Back; the preview stays put', async () => {
    const { page, close } = await open({ mobile: true });
    try {
      await openDraftFromDashboard(page);
      await preview(page).locator('#link-about').click();
      await button(page, 'More actions').click();
      await expectAt(page, 'editor:s1 preview=/about [Draft menu]');
      await back(page, 'editor:s1 preview=/about');
      await back(page, 'editor:s1 preview=/');
    } finally {
      await close();
    }
  });

  it('switching from one overlay to another leaves a single Back step', async () => {
    const { page, close } = await open({ mobile: true });
    try {
      await openDraftFromDashboard(page);
      await button(page, 'More actions').click();
      await button(page, /Diagnostics \(for support\)/).click();
      await page.waitForTimeout(300);
      await settled(page);
      expect(await readWhere(page)).not.toContain('[Draft menu]');
      await back(page, 'editor:s1 preview=/');
      await back(page, 'dashboard');
    } finally {
      await close();
    }
  });

  it('"All edits" from the menu sheet goes home and Back then leaves the app', async () => {
    const { page, close } = await open({ mobile: true });
    try {
      await openDraftFromDashboard(page);
      await button(page, 'More actions').click();
      await page.getByRole('dialog').getByRole('button', { name: /All edits/ }).click();
      await expectAt(page, 'dashboard');
      await back(page, 'outside');
    } finally {
      await close();
    }
  });
});

describe('history: links, sign-in and bad deep links', () => {
  it('draft cards are real links (new tab / copy link work)', async () => {
    const { page, close } = await open();
    try {
      await page.goto(`${APP}/`);
      const link = page.getByRole('link', { name: 'Open draft →' }).first();
      await link.waitFor();
      expect(await link.getAttribute('href')).toBe('/?session=s1');
    } finally {
      await close();
    }
  });

  it('a signed-out deep link survives sign-in, and Google sign-in carries it as returnTo', async () => {
    const { page, close } = await open({ authed: false });
    try {
      await page.goto(`${APP}/?session=s1&page=/about`);
      await page.getByText('Continue with Google').waitFor();
      const href = await page.getByRole('link', { name: /Continue with Google/ }).getAttribute('href');
      expect(href).toBe(`/api/auth/google?returnTo=${encodeURIComponent('/?session=s1&page=/about')}`);
      await button(page, 'Dev Sign In').click();
      await preview(page).getByRole('heading', { name: 'Preview /about' }).waitFor();
      await expectAt(page, 'editor:s1 preview=/about');
    } finally {
      await close();
    }
  });

  it('sign-in error params are dropped from the URL once shown', async () => {
    const { page, close } = await open();
    try {
      await page.goto(`${APP}/?authError=not_allowed&email=x%40y.z`);
      await page.getByText('Published History').first().waitFor();
      await expect.poll(() => new URL(page.url()).search).toBe('');
    } finally {
      await close();
    }
  });

  it('a deep link to a missing draft stops retrying and offers the dashboard', async () => {
    const { page, close } = await open();
    try {
      await page.goto(`${APP}/?session=nope`);
      await page.getByText("This draft isn't available").waitFor();
      expect(await page.getByText(/try again by myself/).count()).toBe(0);
      await button(page, 'Back to dashboard').click();
      await expectAt(page, 'dashboard');
      await back(page, 'outside');
    } finally {
      await close();
    }
  });
});
