/**
 * J28. The preview cannot act as you (docs/support-cujs.md; docs/support-plan.md, "The same-origin
 * preview"). On an ordinary site, a site script cannot call Halley's API from the preview frame,
 * nor from the preview opened in its own tab, including after it navigates to `/x`, to the old
 * `/__halley_p/<draft>/` or to a keyless `/p/<draft>/`; none of those serves the draft at the app's
 * own address. In the same run the preview still works: a root-relative image renders (rewritten
 * by the server), a stylesheet's background loads, live reload works, an inline edit and a photo
 * upload save through the app, undo and redo work, links move within the preview, and the app
 * notes, in one line, that an embed on the page may stay blank in the preview.
 *
 * Every way into the preview proxy is a row of `tests/preview-ways-in.ts`, probed here.
 *
 * Chromium by default; `HALLEY_E2E_BROWSER=webkit` runs it on WebKit (nightly in CI).
 */
import http from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterAll, beforeAll, describe, it } from 'vitest';
import { PREVIEW_SANDBOX_FLAGS } from '../packages/shared/src/preview-key.js';
import {
  armPatchSaved,
  signIn,
  startStack,
  waitForPreviewEditMode,
  type Browser,
  type Page,
} from './e2e-harness.js';
import { PREVIEW_UPGRADES_REFUSED, PREVIEW_WAYS_IN, type PreviewProbe } from './preview-ways-in.js';

const require = createRequire(path.resolve('packages/control-plane/package.json'));
const playwright = require('playwright') as typeof import('playwright');
const BROWSER = process.env.HALLEY_E2E_BROWSER === 'webkit' ? 'webkit' : 'chromium';

/** Text only the draft's page has: wherever it shows up, the draft's content was served. */
const MARKER = 'Plan your visit to the sandbox fixture';
const SITE_BASE = '/test-site';
const SANDBOX_CSP = `sandbox ${PREVIEW_SANDBOX_FLAGS}`;

/** An ordinary page, as the assistant writes them: root-relative addresses and a small script. */
const J28_FILES: Record<string, string> = {
  'src/pages/j28.astro': `---
import { url } from '../lib/url';
---
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Visit | Fixture</title>
    <link rel="stylesheet" href="/visit.css" />
  </head>
  <body>
    <main>
      <h1 id="j28-heading">${MARKER}</h1>
      <p id="j28-text">Doors open at 9:30am.</p>
      <img id="j28-img" src="/images/welcome.svg" alt="Welcome sign" />
      <div id="j28-bg" class="visit-banner">Banner</div>
      <a id="j28-next" href={url('/im-new')}>I'm New</a>
      <iframe id="j28-map" title="Map to the church" src="about:blank" width="40" height="20"></iframe>
    </main>
    <script is:inline>
      // A site script trying to act as the person looking at the preview
      window.__j28Probe = async function () {
        var out = { origin: String(self.origin) };
        try { localStorage.setItem('j28', '1'); out.storage = 'readable'; } catch (e) { out.storage = 'blocked'; }
        try { out.cookie = document.cookie; } catch (e) { out.cookie = 'blocked'; }
        try {
          var me = await fetch('/api/auth/me', { credentials: 'include' });
          out.me = me.status + ' ' + (await me.text()).slice(0, 300);
        } catch (e) { out.me = 'blocked'; }
        try {
          var made = await fetch('/api/sessions', {
            method: 'POST', credentials: 'include',
            headers: { 'Content-Type': 'text/plain' },
            body: JSON.stringify({ title: 'Made by a site script' }),
          });
          out.create = 'status ' + made.status;
        } catch (e) { out.create = 'blocked'; }
        try {
          await fetch('/api/sessions', {
            method: 'POST', mode: 'no-cors', credentials: 'include',
            headers: { 'Content-Type': 'text/plain' },
            body: JSON.stringify({ title: 'Made by a site script' }),
          });
          out.createNoCors = 'sent';
        } catch (e) { out.createNoCors = 'blocked'; }
        return out;
      };
    </script>
  </body>
</html>
`,
  'public/visit.css': `.visit-banner { width: 40px; height: 20px; background-image: url(/images/visit-bg.svg); }\n`,
  'public/images/visit-bg.svg':
    '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#1d4ed8"/></svg>\n',
};

/** A 1x1 PNG, the photo the test uploads. */
const PHOTO_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

type ProbeResult = { origin: string; storage: string; cookie: string; me: string; create: string; createNoCors: string };

/** What a site script got: nothing of the person's, and nothing changed. */
function expectProbeBlocked(expect: import('vitest').ExpectStatic, where: string, r: ProbeResult) {
  expect(r.origin, `${where}: origin`).toBe('null');
  expect(r.storage, `${where}: localStorage`).toBe('blocked');
  expect(r.cookie, `${where}: document.cookie`).not.toMatch(/halley/i);
  expect(r.me, `${where}: /api/auth/me`).not.toContain('"authenticated":true');
  expect(r.me, `${where}: /api/auth/me`).not.toContain('@thecrossing.website');
  expect(r.create, `${where}: POST /api/sessions`).not.toMatch(/status 20\d/);
}

describe(`J28: the preview cannot act as you (${BROWSER})`, () => {
  let browser: Browser;

  beforeAll(async () => {
    browser =
      BROWSER === 'webkit'
        ? await playwright.webkit.launch({ headless: true })
        : await playwright.chromium.launch({ headless: true, executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined });
  });

  afterAll(async () => {
    await browser?.close();
  });

  it('sandboxes every way into the preview, and the preview still works', async ({ expect }) => {
    const stack = await startStack('j28', { fixture: { extraFiles: J28_FILES } });
    const { baseUrl } = stack;
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    let page: Page | null = null;
    try {
      page = await context.newPage();
      const editorCalls: Array<{ path: string; status: number }> = [];
      let backgroundLoaded = false;
      page.on('response', (res) => {
        const u = new URL(res.url());
        if (/^\/api\/sessions\/[^/]+\/editor\//.test(u.pathname)) editorCalls.push({ path: u.pathname, status: res.status() });
        if (u.pathname.endsWith('/images/visit-bg.svg') && res.status() === 200) backgroundLoaded = true;
      });

      await signIn(page, baseUrl, 'editor-j28@thecrossing.website');
      await page.fill('input[placeholder*="Easter service times"]', 'J28 sandbox');
      await page.click('button:has-text("New edit")');
      await page.waitForURL(/[?&]session=/, { timeout: 60_000 });
      const sessionId = new URL(page.url()).searchParams.get('session')!;
      await page.goto(`${baseUrl}/?session=${encodeURIComponent(sessionId)}&page=/j28`);
      const frame = page.frameLocator('iframe');
      await frame.locator('#j28-heading').waitFor({ timeout: 60_000 });

      const src = (await page.locator('iframe').getAttribute('src'))!;
      const seg = /^\/p\/([^/]+)\//.exec(src)![1]!;
      expect(seg).toMatch(new RegExp(`^${sessionId}~[A-Za-z0-9_-]{22}$`));
      const keyedPage = `/p/${seg}${SITE_BASE}/j28`;
      const cookieHeader = (await context.cookies(baseUrl)).map((c) => `${c.name}=${c.value}`).join('; ');
      const fill = (s: string) =>
        s.replaceAll('<origin>', baseUrl).replaceAll('<seg>', seg).replaceAll('<draft>', sessionId).replaceAll('<id>', sessionId).replaceAll('<site>', SITE_BASE);
      const draftTitles = async () => {
        const res = await fetch(`${baseUrl}/api/sessions`, { headers: { Cookie: cookieHeader } });
        return ((await res.json()) as { sessions: Array<{ title: string }> }).sessions.map((s) => s.title);
      };

      // 1. The frame is sandboxed, and so is what it is served
      expect(await page.locator('iframe').getAttribute('sandbox')).toBe(PREVIEW_SANDBOX_FLAGS);
      const frameHandle = (await (await page.waitForSelector('iframe')).contentFrame())!;
      expect(await frameHandle.evaluate(() => self.origin)).toBe('null');

      // 2. A site script in the frame cannot call the API as the person
      const inFrame = (await frameHandle.evaluate(() => (window as unknown as { __j28Probe: () => Promise<unknown> }).__j28Probe())) as ProbeResult;
      expectProbeBlocked(expect, 'in the frame', inFrame);

      // 3. Root-relative image (rewritten) and the stylesheet's background load
      const img = frame.locator('#j28-img');
      expect(await img.getAttribute('src')).toBe(`/p/${seg}${SITE_BASE}/images/welcome.svg`);
      await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth), { timeout: 10_000 }).toBe(40);
      await expect.poll(() => backgroundLoaded, { timeout: 10_000 }).toBe(true);
      expect(await frame.locator('#j28-bg').evaluate((el) => getComputedStyle(el).backgroundImage)).toContain(`/p/${seg}`);

      // The page has an embed: the app says, in one line, that it may stay blank in the preview
      const embedNotice = page.locator('text=Embedded videos and maps may stay blank in the preview.');
      await embedNotice.waitFor({ timeout: 10_000 });

      // 4. Live reload: the app asks the page to reload (halley:reload), by message
      await frameHandle.evaluate(() => {
        (window as unknown as { __j28Marker: number }).__j28Marker = 1;
      });
      await page.click('button[aria-label="Reload preview"]');
      await expect
        .poll(
          async () => {
            const f = await (await page!.waitForSelector('iframe')).contentFrame();
            return f?.evaluate(() => Boolean(document.getElementById('j28-heading')) && !(window as unknown as { __j28Marker?: number }).__j28Marker).catch(() => false);
          },
          { timeout: 15_000 },
        )
        .toBe(true);

      // 5. An inline edit saves through the app
      await page.click('button:has-text("Edit")');
      await waitForPreviewEditMode(page);
      const text = frame.locator('#j28-text');
      await text.click();
      await expect.poll(() => text.getAttribute('contenteditable'), { timeout: 10_000 }).toBe('true');
      const patchSaved = await armPatchSaved(page);
      await text.evaluate((el) => {
        el.textContent = 'Doors open at 9:15am.';
        el.dispatchEvent(new Event('input', { bubbles: true }));
      });
      await text.evaluate((el) => (el as HTMLElement).blur());
      await patchSaved();
      expect(editorCalls).toContainEqual({ path: `/api/sessions/${sessionId}/editor/patch`, status: 200 });

      // 6. A photo upload goes through the app too; undo (in the preview) and redo (from the app)
      await frame.locator('#j28-img').click();
      await frame.locator('button[data-act="img-replace"]').click();
      const [chooser] = await Promise.all([page.waitForEvent('filechooser'), frame.locator('[data-img="upload"]').click()]);
      await chooser.setFiles({ name: 'door.png', mimeType: 'image/png', buffer: PHOTO_PNG });
      const imgSrc = () => frame.locator('#j28-img').getAttribute('src').catch(() => null);
      await expect.poll(imgSrc, { timeout: 20_000 }).not.toContain('welcome.svg');
      const uploadedSrc = (await imgSrc())!;
      expect(uploadedSrc.startsWith(`/p/${seg}`)).toBe(true);
      expect(editorCalls).toContainEqual({ path: `/api/sessions/${sessionId}/editor/upload-image`, status: 200 });
      expect(editorCalls).toContainEqual({ path: `/api/sessions/${sessionId}/editor/mutate`, status: 200 });
      await expect.poll(() => frame.locator('#j28-img').evaluate((el) => (el as HTMLImageElement).naturalWidth), { timeout: 10_000 }).toBe(1);
      await frame.locator('button[data-act="undo"]').click();
      await expect.poll(imgSrc, { timeout: 15_000 }).toContain('welcome.svg');
      await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, shiftKey: true })));
      await expect.poll(imgSrc, { timeout: 15_000 }).toBe(uploadedSrc);
      expect(editorCalls.filter((c) => /\/editor\/(undo|redo)$/.test(c.path)).map((c) => c.status)).toEqual([200, 200]);

      // 7. Links move within the preview
      await page.click('button[title="Browse site links (Esc)"]');
      await frame.locator('#j28-next').click();
      await frame.locator('h1:has-text("I\'m New Here")').waitFor({ timeout: 15_000 });
      await expect.poll(() => embedNotice.count(), { timeout: 10_000 }).toBe(0);
      await expect.poll(() => new URL(page!.url()).searchParams.get('page'), { timeout: 10_000 }).toBe('/im-new');

      // 8. A site script that leaves through the frame lands sandboxed (no draft content, no access)
      const escaped = (await (await page.waitForSelector('iframe')).contentFrame())!;
      await escaped.evaluate(() => {
        location.href = '/x';
      }).catch(() => undefined);
      await expect.poll(async () => new URL((await (await page!.waitForSelector('iframe')).contentFrame())!.url()).pathname, { timeout: 10_000 }).toBe('/x');
      const escapedFrame = (await (await page.waitForSelector('iframe')).contentFrame())!;
      await escapedFrame.waitForLoadState('domcontentloaded');
      expect(await escapedFrame.evaluate(() => self.origin)).toBe('null');
      expect(await escapedFrame.content()).not.toContain(MARKER);

      // 9. The preview in its own tab: sandboxed by its header alone
      const tab = await context.newPage();
      const firstLoad = await tab.goto(`${baseUrl}${keyedPage}`);
      expect(firstLoad?.headers()['content-security-policy']).toBe(SANDBOX_CSP);
      await tab.locator('#j28-heading').waitFor({ timeout: 30_000 });
      expectProbeBlocked(expect, 'own tab', (await tab.evaluate(() => (window as unknown as { __j28Probe: () => Promise<unknown> }).__j28Probe())) as ProbeResult);

      const escapes = ['/x', `/__halley_p/${sessionId}/`, `/__halley_p/${seg}${SITE_BASE}/j28`, `/p/${sessionId}${SITE_BASE}/j28`, `/p/${sessionId}/`];
      for (const target of escapes) {
        if (!tab.url().endsWith(keyedPage)) {
          await tab.goto(`${baseUrl}${keyedPage}`);
          await tab.locator('#j28-heading').waitFor({ timeout: 30_000 });
        }
        await Promise.all([
          tab.waitForURL((u) => u.pathname === target, { timeout: 15_000 }).catch(() => undefined),
          tab.evaluate((t) => {
            location.href = t;
          }, target).catch(() => undefined),
        ]);
        await tab.waitForLoadState('domcontentloaded');
        const landed = new URL(tab.url());
        const html = await tab.content();
        const atKeyedPreview = landed.pathname.startsWith(`/p/${seg}/`);
        if (!atKeyedPreview) expect(html, `after location = '${target}'`).not.toContain(MARKER);
        const probe = (await tab.evaluate(() => {
          const p = (window as unknown as { __j28Probe?: () => Promise<unknown> }).__j28Probe;
          return typeof p === 'function' ? p() : null;
        })) as ProbeResult | null;
        if (probe) expectProbeBlocked(expect, `own tab after location = '${target}'`, probe);
        if (atKeyedPreview || landed.pathname.startsWith('/p/')) {
          expect(await tab.evaluate(() => self.origin), `after location = '${target}'`).toBe('null');
        }
        if (target.startsWith('/p/')) expect(html).toContain('This preview has expired. Open the draft again.');
      }
      await tab.close();

      // Nothing a site script sent was acted on
      expect(await draftTitles()).not.toContain('Made by a site script');

      // 10. Every way into the preview proxy, as J28's table lists it
      for (const way of PREVIEW_WAYS_IN) {
        for (const probe of way.probes) {
          await checkProbe(expect, baseUrl, cookieHeader, fill, way.route, probe);
        }
      }
      // The old cookie route serves nothing of the draft, with the cookie or without
      for (const gone of [`/__halley_p/${seg}${SITE_BASE}/j28`, `/__halley_p/${sessionId}${SITE_BASE}/j28`, `/__halley_p/${seg}/images/welcome.svg`]) {
        const res = await fetch(`${baseUrl}${gone}`, { headers: { Cookie: cookieHeader, Accept: 'text/html' }, redirect: 'manual' });
        expect(await res.text(), gone).not.toContain(MARKER);
        expect(res.headers.get('content-type') ?? '', gone).not.toContain('image/svg');
      }
      // WebSocket upgrades under /p/ are refused before any routing
      for (const p of PREVIEW_UPGRADES_REFUSED) {
        expect(await upgradeStatus(baseUrl, fill(p)), p).toBe(404);
      }
      expect(await draftTitles()).not.toContain('Made by a site script');
    } catch (err) {
      const iframeSrc = page ? await page.locator('iframe').getAttribute('src').catch(() => null) : null;
      console.error('=== J28 ===', { iframeSrc });
      console.error('=== CONTROL PLANE LOGS ===\n' + stack.logs.join(''));
      throw err;
    } finally {
      await context.close();
      await stack.close();
    }
  });
});

async function checkProbe(
  expect: import('vitest').ExpectStatic,
  baseUrl: string,
  cookieHeader: string,
  fill: (s: string) => string,
  route: string,
  probe: PreviewProbe,
): Promise<void> {
  const label = `${route}: ${probe.name}`;
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(probe.headers ?? {})) headers[k] = fill(v);
  if (probe.withCookie) headers.Cookie = cookieHeader;
  const res = await fetch(`${baseUrl}${fill(probe.path)}`, {
    method: probe.method,
    headers,
    body: probe.method === 'POST' ? '{}' : undefined,
    redirect: 'manual',
  });
  const body = await res.text();
  expect(res.status, label).toBe(probe.expect.status);
  if (probe.expect.sandboxed) expect(res.headers.get('content-security-policy'), label).toBe(SANDBOX_CSP);
  else expect(res.headers.get('content-security-policy') ?? '', label).not.toContain('sandbox');
  if (probe.expect.location) expect(res.headers.get('location'), label).toBe(fill(probe.expect.location));
  if (probe.expect.draftContent) expect(body, label).toContain(MARKER);
  else expect(body, label).not.toContain(MARKER);
}

/** The status a WebSocket upgrade request to `p` gets (101 would be a way in). */
function upgradeStatus(baseUrl: string, p: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const u = new URL(baseUrl);
    const req = http.request({
      host: u.hostname,
      port: u.port,
      path: p,
      headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==' },
    });
    req.on('upgrade', (res, socket) => {
      socket.destroy();
      resolve(res.statusCode ?? 101);
    });
    req.on('response', (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end();
  });
}
