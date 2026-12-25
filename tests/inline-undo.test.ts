/**
 * Inline (in-preview) undo/redo, driven through the real client bridge in Chromium against a real
 * `astro dev` with the halleyDevEdit integration (live refresh on, as in the workspace runner).
 *
 * Each case is a behaviour that used to feel "not quite right": undo reporting success while the
 * page kept showing the edit, Ctrl+Z doing nothing, or a quick burst of Ctrl+Z failing.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const require = createRequire(path.resolve('packages/control-plane/package.json'));
const { chromium } = require('playwright') as typeof import('playwright');
type Browser = import('playwright').Browser;
type BrowserContext = import('playwright').BrowserContext;
type Page = import('playwright').Page;
type Frame = import('playwright').Frame;

const DEV_EDIT_PKG = path.resolve('packages/astro-dev-edit');
const REPO_ROOT = path.resolve('.');

const INDEX_ASTRO = `---
const title = 'Undo fixture';
---
<html lang="en">
  <head><meta charset="utf-8" /><title>{title}</title></head>
  <body>
    <main>
      <h1 id="h">Welcome</h1>
      <p id="p1">First paragraph of text.</p>
      <p id="p2">Second paragraph of text.</p>
      <p id="p3">Third paragraph of text.</p>
    </main>
  </body>
</html>
`;
const ABOUT_ASTRO = `<html lang="en">
  <head><meta charset="utf-8" /><title>About</title></head>
  <body>
    <main>
      <h1 id="ah">About page</h1>
      <p id="ap">About paragraph.</p>
    </main>
  </body>
</html>
`;
// Stand-in for the editor app: hosts the preview iframe and switches it to Edit mode once ready.
const SHELL_HTML = `<!doctype html><html><body style="margin:0">
<input id="chat" placeholder="chat" />
<iframe id="pv" src="/" style="width:1200px;height:700px;border:0"></iframe>
<script>
const pv = document.getElementById('pv');
window.addEventListener('message', (e) => {
  if (e.data && e.data.type === 'halley:ready') {
    pv.contentWindow.postMessage({ type: 'halley:set-mode', mode: 'edit', readOnly: false, touchLayout: false }, location.origin);
    window.__readyCount = (window.__readyCount || 0) + 1;
  }
});
</script></body></html>
`;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = addr && typeof addr === 'object' ? addr.port : 0;
      srv.close(() => (port ? resolve(port) : reject(new Error('Failed to allocate port'))));
    });
    srv.on('error', reject);
  });
}

async function waitFor<T>(what: string, probe: () => Promise<T | false | null | undefined>, timeoutMs = 10_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastErr: unknown;
  for (;;) {
    try {
      const v = await probe();
      if (v) return v;
    } catch (err) {
      lastErr = err; // frame mid-navigation
    }
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}${lastErr ? `: ${String(lastErr)}` : ''}`);
    await sleep(50);
  }
}

interface Tab {
  ctx: BrowserContext;
  page: Page;
  frame: () => Frame;
  /** `/__editor/undo|redo|patch|mutate` responses seen by this tab, in order. */
  net: Array<{ name: string; status: number }>;
}

describe('inline undo/redo in the preview (real browser)', () => {
  let siteDir = '';
  let origin = '';
  let astro: ChildProcess | null = null;
  let astroLog = '';
  let browser: Browser;
  const tabs: Tab[] = [];

  // Atomic (temp file + rename), like the editor's own writes: a plain writeFile truncates first, and a
  // dev server that reads the file mid-write compiles an empty page and shows Vite's error overlay
  const writeAtomic = async (file: string, contents: string) => {
    // Temp file outside the site (same filesystem): one inside src/pages would be picked up as a route
    const tmp = path.join(path.dirname(siteDir), `.inline-undo-fixture-${process.pid}-${Date.now()}`);
    await fs.writeFile(tmp, contents);
    await fs.rename(tmp, file);
  };
  const writeFixture = async () => {
    await writeAtomic(path.join(siteDir, 'src/pages/index.astro'), INDEX_ASTRO);
    await writeAtomic(path.join(siteDir, 'src/pages/about.astro'), ABOUT_ASTRO);
  };
  const diskText = async (id: string) => {
    const src = await fs.readFile(path.join(siteDir, 'src/pages/index.astro'), 'utf8');
    return new RegExp(`<(\\w+) id="${id}"[^>]*>([\\s\\S]*?)</\\1>`).exec(src)?.[2] ?? '(absent)';
  };

  async function openTab(): Promise<Tab> {
    const ctx = await browser.newContext({ viewport: { width: 1300, height: 800 } });
    const page = await ctx.newPage();
    const seen: Tab['net'] = [];
    page.on('response', (res) => {
      const name = new URL(res.url()).pathname.split('/__editor/')[1];
      if (name && ['undo', 'redo', 'patch', 'mutate'].includes(name)) seen.push({ name, status: res.status() });
    });
    await page.goto(`${origin}/shell.html`);
    const tab: Tab = { ctx, page, frame: () => page.frames().find((f) => f !== page.mainFrame())!, net: seen };
    await previewReady(tab, 1);
    tabs.push(tab);
    return tab;
  }
  /** Resolves once the preview has announced itself `count` times (1 = first load, 2 = after one reload, …). */
  async function previewReady(tab: Tab, count: number): Promise<void> {
    await waitFor(`preview ready #${count}`, () =>
      tab.page.evaluate((n) => ((window as unknown as { __readyCount?: number }).__readyCount ?? 0) >= n, count),
    );
    await waitFor('bridge host', () => tab.frame().evaluate(() => Boolean(document.getElementById('__halley-bridge-host'))));
    // The host's set-mode message lands after 'ready': the bridge fills this style in once it is in Edit mode
    await waitFor('edit mode set', () =>
      tab.frame().evaluate(() => Boolean(document.getElementById('__halley-edit-cursor')?.textContent)),
    );
  }
  /** The dev server notices a saved file a moment after the save; a reload before that still gets the old page. */
  const served = (text: string) =>
    waitFor(`dev server serves "${text}"`, () => fetch(`${origin}/`).then(async (r) => r.ok && (await r.text()).includes(text)));
  const readyCount = (tab: Tab) =>
    tab.page.evaluate(() => (window as unknown as { __readyCount?: number }).__readyCount ?? 0);
  const domText = (tab: Tab, sel: string) =>
    tab.frame().evaluate((s) => document.querySelector(s)?.innerHTML ?? '(absent)', sel);
  const toast = (tab: Tab) =>
    tab.frame().evaluate(() => {
      const sh = document.getElementById('__halley-bridge-host')!.shadowRoot!;
      const el = sh.querySelector('.toast')!;
      const btn = sh.querySelector('.toast-undo') as HTMLElement;
      const shown = el.classList.contains('visible');
      return {
        text: shown ? sh.querySelector('.toast-msg')!.textContent ?? '' : '',
        button: shown && getComputedStyle(btn).display !== 'none' ? btn.textContent ?? '' : '',
      };
    });
  const isEditing = (tab: Tab, sel: string) =>
    tab.frame().evaluate((s) => (document.querySelector(s) as HTMLElement | null)?.isContentEditable ?? false, sel);

  async function startEdit(tab: Tab, sel: string): Promise<void> {
    await tab.frame().click(sel);
    await waitFor(`edit mode on ${sel}`, () => isEditing(tab, sel));
    await tab.page.keyboard.press('End');
  }
  /** Types `text` at the end of `sel` and saves with Ctrl+S (leaves the element selected, not in edit mode). */
  async function editText(tab: Tab, sel: string, text: string): Promise<void> {
    const before = tab.net.filter((n) => n.name === 'patch').length;
    await startEdit(tab, sel);
    await tab.page.keyboard.type(text);
    await tab.page.keyboard.press('Control+s');
    await waitFor('patch saved', async () => tab.net.filter((n) => n.name === 'patch').length > before);
    await waitFor('edit closed', async () => !(await isEditing(tab, sel)));
  }
  /** Gives the iframe keyboard focus with no text edit open. */
  async function focusPreview(tab: Tab, sel: string): Promise<void> {
    await tab.frame().click(sel);
    await waitFor(`edit mode on ${sel}`, () => isEditing(tab, sel));
    await tab.page.keyboard.press('Escape');
    await waitFor('edit closed', async () => !(await isEditing(tab, sel)));
  }
  const undoCount = (tab: Tab) => tab.net.filter((n) => n.name === 'undo').length;
  /** The text of Vite's error overlay in the preview, or '' when there is none. */
  const overlayText = (tab: Tab) =>
    tab.frame().evaluate(() => {
      const o = document.querySelector('vite-error-overlay');
      return o ? (o.shadowRoot?.textContent ?? 'vite-error-overlay (no text)').replace(/\s+/g, ' ').trim().slice(0, 2000) : '';
    });

  beforeAll(async () => {
    siteDir = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-inline-undo-'));
    await fs.mkdir(path.join(siteDir, 'src/pages'), { recursive: true });
    await fs.mkdir(path.join(siteDir, 'public'), { recursive: true });
    await fs.symlink(path.join(DEV_EDIT_PKG, 'node_modules'), path.join(siteDir, 'node_modules'), 'dir');
    await fs.writeFile(path.join(siteDir, 'package.json'), JSON.stringify({ name: 'undo-fixture', private: true, type: 'module' }));
    await fs.writeFile(path.join(siteDir, 'public/shell.html'), SHELL_HTML);
    await writeFixture();
    const port = await getFreePort();
    origin = `http://127.0.0.1:${port}`;
    await fs.writeFile(
      path.join(siteDir, 'astro.config.mjs'),
      `import { halleyDevEdit } from ${JSON.stringify(path.join(DEV_EDIT_PKG, 'dist/index.js'))};
export default {
  integrations: [halleyDevEdit({ repoRoot: ${JSON.stringify(siteDir)}, previewBase: '/', originalBase: '/' })],
  server: { host: '127.0.0.1', port: ${port} },
  // The fixture's node_modules is a symlink into the repo: allow Vite to serve files from there too
  // (otherwise it refuses the dev toolbar's script, whose source annotations the editor relies on)
  vite: { server: { strictPort: true, fs: { allow: [${JSON.stringify(siteDir)}, ${JSON.stringify(REPO_ROOT)}] } } },
};
`,
    );
    astro = spawn(process.execPath, [path.join(DEV_EDIT_PKG, 'node_modules/astro/astro.js'), 'dev'], {
      cwd: siteDir,
      env: { ...process.env, NODE_ENV: 'development', ASTRO_TELEMETRY_DISABLED: '1' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    astro.stdout?.on('data', (d) => (astroLog += String(d)));
    astro.stderr?.on('data', (d) => (astroLog += String(d)));
    await waitFor(
      'astro dev',
      async () => {
        if (astro?.exitCode !== null) throw new Error(`astro dev exited early:\n${astroLog}`);
        const res = await fetch(`${origin}/__editor/health`).catch(() => null);
        return res?.ok;
      },
      50_000,
    );
    // optional override for machines whose preinstalled Chromium differs from the pinned Playwright build
    const executablePath = process.env.HALLEY_E2E_CHROMIUM_PATH || undefined;
    browser = await chromium.launch({ headless: true, executablePath });
    // Warm-up: the first page load makes Vite optimize dependencies and reload, which can leave its
    // error overlay up for a moment on a cold machine. Load the preview until it is clean once.
    const warm = await openTab();
    await waitFor(
      'preview without an error overlay',
      async () => {
        if (!(await overlayText(warm))) return true;
        await warm.page.reload();
        await previewReady(warm, 1);
        return false;
      },
      40_000,
    );
    await warm.ctx.close();
    tabs.splice(tabs.indexOf(warm), 1);
  });

  afterEach(async (ctx) => {
    if (ctx.task.result?.state !== 'fail') return;
    // Say why the preview was unusable (Vite overlay text, dev server errors) instead of only "click timed out"
    for (const t of tabs) {
      const overlay = await overlayText(t).catch(() => '');
      if (overlay) console.error(`[inline-undo] Vite error overlay in the preview:\n${overlay}`);
    }
    console.error(`[inline-undo] astro dev log (last 3000 chars):\n${astroLog.slice(-3000)}`);
  });

  afterAll(async () => {
    await browser?.close();
    if (astro && astro.exitCode === null) {
      const exited = new Promise((r) => astro!.once('exit', r));
      astro.kill('SIGTERM');
      await Promise.race([exited, sleep(5_000)]);
      if (astro.exitCode === null) astro.kill('SIGKILL');
    }
    if (siteDir) await fs.rm(siteDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    for (const t of tabs.splice(0)) await t.ctx.close();
    // empty the server stack left by the previous case, then restore the pristine pages
    for (;;) {
      const res = await fetch(`${origin}/__editor/undo`, { method: 'POST' });
      if (res.status === 404) break; // nothing left to undo
      // any other refusal would leave edits on the stack for the next case to undo
      expect(res.status, await res.text()).toBe(200);
    }
    await writeFixture();
    // wait until the dev server serves the pristine page (not a stale or half-compiled one)
    await waitFor('dev server serves the fixture', async () => {
      const html = await fetch(`${origin}/`).then((r) => (r.ok ? r.text() : ''), () => '');
      return html.includes('>First paragraph of text.</p>') && !html.includes('vite-error-overlay');
    });
  });

  it('undoes and redoes an edit in place, and offers Redo on the toast', async () => {
    const t = await openTab();
    await editText(t, '#p1', ' EDIT');
    expect(await diskText('p1')).toBe('First paragraph of text. EDIT');

    await t.page.keyboard.press('Control+z');
    await waitFor('undo applied', async () => (await domText(t, '#p1')) === 'First paragraph of text.');
    expect(await diskText('p1')).toBe('First paragraph of text.');
    expect(await toast(t)).toEqual({ text: 'Undid: Inline edit', button: 'Redo' });

    await t.page.keyboard.press('Control+Shift+z');
    await waitFor('redo applied', async () => (await domText(t, '#p1')) === 'First paragraph of text. EDIT');
    expect(await diskText('p1')).toBe('First paragraph of text. EDIT');
    expect(await toast(t)).toEqual({ text: 'Redid: Inline edit', button: 'Undo' });
    expect(await readyCount(t)).toBe(1); // no reload needed on the paired path
  });

  it('shows the undone state when the preview was reloaded between the edit and the undo', async () => {
    const t = await openTab();
    await editText(t, '#p1', ' EDIT');
    await served('First paragraph of text. EDIT');
    await t.frame().evaluate(() => location.reload());
    await previewReady(t, 2);
    expect(await domText(t, '#p1')).toBe('First paragraph of text. EDIT');

    await focusPreview(t, '#h');
    await t.page.keyboard.press('Control+z');
    await previewReady(t, 3); // no DOM step for it on this page load: the preview refreshes itself
    expect(await diskText('p1')).toBe('First paragraph of text.');
    expect(await domText(t, '#p1')).toBe('First paragraph of text.');
    expect((await toast(t)).text).toBe('Undid: Inline edit');
  });

  it('says so when the undone edit is on a page that is not on screen', async () => {
    const t = await openTab();
    await editText(t, '#p1', ' EDIT');
    await t.frame().evaluate(() => {
      location.href = '/about';
    });
    await previewReady(t, 2);
    await focusPreview(t, '#ah');
    await t.page.keyboard.press('Control+z');
    await waitFor('undo response', async () => undoCount(t) === 1);
    await waitFor('toast', async () => (await toast(t)).text === 'Undid: Inline edit (on another page)');
    expect(await diskText('p1')).toBe('First paragraph of text.');
    expect(await readyCount(t)).toBe(2); // nothing on this page changed, so no reload
  });

  it('never leaves a tab showing an edit that another tab undid', async () => {
    const a = await openTab();
    const b = await openTab();
    await editText(a, '#p1', ' FROM-A');
    await served('First paragraph of text. FROM-A');
    await b.frame().evaluate(() => location.reload());
    await previewReady(b, 2);
    expect(await domText(b, '#p1')).toBe('First paragraph of text. FROM-A');

    await focusPreview(b, '#h');
    await b.page.keyboard.press('Control+z');
    await previewReady(b, 3);
    expect(await diskText('p1')).toBe('First paragraph of text.');
    expect(await domText(b, '#p1')).toBe('First paragraph of text.');

    // A notices the change and reloads by itself. Wait for that: a click just before it would be lost
    await previewReady(a, 2);
    await waitFor('tab A shows the undone text', async () => (await domText(a, '#p1')) === 'First paragraph of text.');
    await focusPreview(a, '#h');
    await a.page.keyboard.press('Control+z');
    await waitFor('toast', async () => (await toast(a)).text === 'Nothing to undo');
    expect(await domText(a, '#p1')).toBe('First paragraph of text.');
  });

  it('Ctrl+Z works right after clicking into the next piece of text', async () => {
    const t = await openTab();
    await startEdit(t, '#p1');
    await t.page.keyboard.type(' EDIT');
    await t.frame().click('#p2'); // blur saves p1 and opens p2 for editing
    await waitFor('patch saved', async () => t.net.some((n) => n.name === 'patch' && n.status === 200));
    await waitFor('p2 editing', () => isEditing(t, '#p2'));

    await t.page.keyboard.press('Control+z');
    await waitFor('undo applied', async () => (await domText(t, '#p1')) === 'First paragraph of text.');
    expect(await diskText('p1')).toBe('First paragraph of text.');
  });

  it('keeps Ctrl+Z native while there is unsaved typing in the open text', async () => {
    const t = await openTab();
    await editText(t, '#p1', ' SAVED');
    await startEdit(t, '#p2');
    await t.page.keyboard.insertText(' typing');
    // ControlOrMeta: on macOS the browser's own undo is Cmd+Z, and Ctrl+Z does nothing natively
    await t.page.keyboard.press('ControlOrMeta+z');
    await sleep(400);
    expect(undoCount(t)).toBe(0);
    expect(await domText(t, '#p1')).toBe('First paragraph of text. SAVED');
    expect((await domText(t, '#p2')).replace(/&nbsp;/g, ' ').trimEnd()).toBe('Second paragraph of text.');
  });

  it('undoes when the app forwards the shortcut from outside the preview', async () => {
    const t = await openTab();
    await editText(t, '#p1', ' EDIT');
    await t.page.click('#chat'); // keyboard focus leaves the iframe
    await t.page.evaluate(() => {
      const pv = document.getElementById('pv') as HTMLIFrameElement;
      pv.contentWindow!.postMessage({ type: 'halley:undo' }, location.origin);
    });
    await waitFor('undo applied', async () => (await domText(t, '#p1')) === 'First paragraph of text.');
    expect(await diskText('p1')).toBe('First paragraph of text.');
    await t.page.evaluate(() => {
      const pv = document.getElementById('pv') as HTMLIFrameElement;
      pv.contentWindow!.postMessage({ type: 'halley:redo' }, location.origin);
    });
    await waitFor('redo applied', async () => (await domText(t, '#p1')) === 'First paragraph of text. EDIT');
  });

  it('a quick burst of Ctrl+Z undoes one edit per press without errors', async () => {
    const t = await openTab();
    await editText(t, '#p1', ' ONE');
    await editText(t, '#p2', ' TWO');
    await editText(t, '#p3', ' THREE');
    await focusPreview(t, '#h');
    await t.page.keyboard.down('Control');
    for (let i = 0; i < 3; i++) {
      await t.page.keyboard.down('z');
      await t.page.keyboard.up('z');
    }
    await t.page.keyboard.up('Control');
    await waitFor('three undo responses', async () => undoCount(t) === 3);
    expect(t.net.filter((n) => n.name === 'undo').map((n) => n.status)).toEqual([200, 200, 200]);
    await waitFor('dom restored', async () => (await domText(t, '#p1')) === 'First paragraph of text.');
    expect([await domText(t, '#p2'), await domText(t, '#p3')]).toEqual(['Second paragraph of text.', 'Third paragraph of text.']);
    expect([await diskText('p1'), await diskText('p2'), await diskText('p3')]).toEqual([
      'First paragraph of text.',
      'Second paragraph of text.',
      'Third paragraph of text.',
    ]);
  });

  it('scrolls an off-screen undo into view', async () => {
    const t = await openTab();
    await t.frame().addStyleTag({ content: 'main{display:block;min-height:4000px}' });
    await editText(t, '#p1', ' EDIT');
    await t.frame().evaluate(() => window.scrollTo(0, 3000));
    await t.page.keyboard.press('Escape'); // close the selection; focus stays in the preview
    await t.page.keyboard.press('Control+z');
    await waitFor('undo applied', async () => (await domText(t, '#p1')) === 'First paragraph of text.');
    const visible = await t.frame().evaluate(() => {
      const r = document.querySelector('#p1')!.getBoundingClientRect();
      return r.bottom > 0 && r.top < window.innerHeight;
    });
    expect(visible).toBe(true);
  });
});
