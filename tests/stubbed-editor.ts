/**
 * A light harness for editor UI tests: the built web app (`packages/web/dist`) in Chromium, with the
 * control-plane API answered by request routing and a small preview page that runs the real preview
 * bridge. No control plane, runner or Astro server is started, so a test takes a second or two.
 *
 * Use it for what the editor's own screen does (layout, buttons, the preview bridge's behaviour).
 * Anything that needs real files, a real model turn or a publish belongs in the full-stack suites
 * (`e2e-harness.ts`).
 */
import fs from 'node:fs';
import http from 'node:http';
import { createRequire } from 'node:module';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { buildClientBridgeScript } from '../packages/astro-dev-edit/src/client-bridge.js';

const require = createRequire(path.resolve('packages/control-plane/package.json'));
const { chromium } = require('playwright') as typeof import('playwright');
export type Browser = import('playwright').Browser;
export type BrowserContext = import('playwright').BrowserContext;
export type Page = import('playwright').Page;
export type Frame = import('playwright').Frame;

const WEB_DIST = path.resolve(process.env.HALLEY_E2E_WEB_DIST || 'packages/web/dist');
const now = new Date().toISOString();
const SPEND = { spentTodayUsd: 0.42, dailyCapUsd: 10, extraGrantedUsd: 0, capped: false };
const USER = { id: 'u1', email: 'pastor@example.com', name: 'Pastor Sam', picture: null, isAdmin: false, persona: 'non-technical' };

/** Source position attributes, as Astro's dev server puts them on every element. */
export const src = (loc: string, file = '/src/pages/index.astro') =>
  `data-astro-source-file="${file}" data-astro-source-loc="${loc}"`;

/** A session as the API returns it: an editable draft unless overridden. */
export function stubSession(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const id = (overrides.id as string) ?? 'e1';
  const kind = (overrides.kind as string) ?? 'edit';
  const isBrowse = kind === 'browse';
  return {
    id,
    title: isBrowse ? 'Browse & Ask' : 'Update Sunday service times',
    slug: id,
    kind,
    parentSessionId: null,
    revertsSha: null,
    revertReason: null,
    ownerUserId: 'u1',
    ownerName: 'Pastor Sam',
    ownerEmail: 'pastor@example.com',
    ownerPicture: null,
    isOwner: true,
    canEdit: !isBrowse,
    canChat: true,
    canPublish: !isBrowse,
    hasMessages: false,
    lastSummary: null,
    expiresAt: null,
    expiringInDays: null,
    repo: 'o/r',
    baseBranch: 'main',
    workingBranch: `halley/${id}`,
    baseSha: 'aaa111',
    prevBaseSha: null,
    status: 'running',
    astroReady: true,
    bootProgress: null,
    publishState: 'idle',
    publishError: null,
    prNumber: null,
    prUrl: null,
    liveSiteUrl: null,
    mergedSha: null,
    mergedAt: null,
    archivedAt: null,
    volumeExpired: false,
    astroBase: '/',
    changedFilesCount: 0,
    lastActiveAt: now,
    createdAt: now,
    ...overrides,
  };
}

export interface StubbedApp {
  url: string;
  browser: Browser;
  close: () => Promise<void>;
}

/** Serves the built web app and starts a browser. Call once per test file. */
export async function startStubbedApp(): Promise<StubbedApp> {
  if (!fs.existsSync(path.join(WEB_DIST, 'index.html'))) {
    throw new Error('packages/web/dist is missing: run `pnpm build` before the E2E tests');
  }
  const server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://x');
    let file = path.join(WEB_DIST, path.normalize(url.pathname));
    if (!file.startsWith(WEB_DIST) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      file = path.join(WEB_DIST, 'index.html');
    }
    const type =
      {
        '.html': 'text/html',
        '.js': 'text/javascript',
        '.css': 'text/css',
        '.svg': 'image/svg+xml',
        '.json': 'application/json',
        '.webmanifest': 'application/manifest+json',
      }[path.extname(file)] ?? 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type });
    fs.createReadStream(file).pipe(res);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const browser = await chromium.launch({ executablePath: process.env.HALLEY_E2E_CHROMIUM_PATH || undefined });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    browser,
    close: async () => {
      await browser.close();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

export interface StubbedEditorOptions {
  viewport?: { width: number; height: number };
  /** A phone or tablet: touch input (and the phone layout under 640 px). */
  touch?: boolean;
  session?: Record<string, unknown>;
  /** The preview page's `<body>` content for a route (the bridge script is added after it). */
  previewBody?: (route: string) => string;
  /** Answer of `/__editor/inspect` for a source position; the default says "plain text, editable". */
  inspect?: (loc: string) => Record<string, unknown>;
  /** The conversation so far (empty: a draft nobody has typed in yet). */
  entries?: unknown[];
  routes?: string[];
}

export interface StubbedEditor {
  page: Page;
  context: BrowserContext;
  session: Record<string, unknown>;
  /** The preview iframe's frame (re-resolved: it navigates between pages). */
  preview: () => Promise<Frame>;
  close: () => Promise<void>;
}

const defaultBody = (route: string) => `<h1 id="h" ${src('6:5')}>Preview ${route}</h1>`;

/** Opens the editor on one stubbed session and waits until its preview has loaded. */
export async function openStubbedEditor(app: StubbedApp, opts: StubbedEditorOptions = {}): Promise<StubbedEditor> {
  const session = stubSession(opts.session);
  const sid = session.id as string;
  const context = await app.browser.newContext({
    viewport: opts.viewport ?? { width: 1280, height: 800 },
    hasTouch: Boolean(opts.touch),
    isMobile: Boolean(opts.touch),
    serviceWorkers: 'block',
    reducedMotion: 'reduce',
  });
  const body = opts.previewBody ?? defaultBody;
  const bridge = buildClientBridgeScript(`/p/${sid}/`);
  const routes = (opts.routes ?? ['/', '/about']).map((r) => ({
    route: r,
    label: r === '/' ? 'Home' : r.slice(1),
    title: r,
    file: `src/pages${r === '/' ? '/index' : r}.astro`,
  }));

  await context.route(/\/p\//, (r) => {
    const u = new URL(r.request().url());
    const m = u.pathname.match(/^\/p\/([^/]+)(\/.*)?$/);
    if (!m) return r.fulfill({ status: 404, body: '' });
    const route = m[2] || '/';
    if (route.startsWith('/__editor/inspect')) {
      const asked = JSON.parse(r.request().postData() || '{}') as { loc?: string };
      const answer = opts.inspect?.(asked.loc ?? '') ?? { editability: 'editable-static', snapshotHash: 'h', fileHash: 'f', contentHash: 'c' };
      return r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(answer) });
    }
    if (route.startsWith('/__editor')) {
      return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    return r.fulfill({
      contentType: 'text/html',
      body: `<!doctype html><html><head><meta charset="utf-8"><title>${route}</title></head>
<body style="font:16px sans-serif;padding:24px;margin:0">${body(route)}
<script>${bridge}</script></body></html>`,
    });
  });

  await context.route(/\/api\//, async (r) => {
    const p = new URL(r.request().url()).pathname;
    const method = r.request().method();
    const json = (b: unknown, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(b) });
    if (p === '/api/auth/me') return json({ authenticated: true, repo: 'o/r', user: USER, spend: SPEND });
    if (p === '/api/sessions' && method === 'GET') return json({ sessions: [session], spend: SPEND });
    if (p === '/api/history') return json({ entries: [] });
    if (p === `/api/sessions/${sid}` && method === 'GET') return json({ session, spend: SPEND });
    if (p.endsWith('/upstream-status')) return json({ behind: false, latestMainSha: 'aaa111', newerCommits: [], coEditors: [] });
    if (p.endsWith('/prompt') && method === 'POST') return json({ ok: true });
    if (p.endsWith('/changes')) return json({ changes: [], checkpoints: [] });
    if (p.endsWith('/routes')) return json({ routes });
    if (p.endsWith('/transcript')) {
      return json({ entries: opts.entries ?? [], live: { busy: false, activeTools: [], queuedCount: 0 }, pageRequests: [] });
    }
    return json({ error: 'not stubbed' }, 404);
  });
  await context.routeWebSocket(/\/ws\//, (ws) => ws.close());

  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  await page.goto(`${app.url}/?session=${sid}`);
  const preview = async () => {
    const handle = await page.waitForSelector('iframe[title="Live website preview"]');
    const frame = await handle.contentFrame();
    if (!frame) throw new Error('preview iframe has no content frame');
    return frame;
  };
  // The bridge has loaded and the editor has told it the mode (the offer in Browse waits for that)
  await (await preview()).waitForSelector('#__halley-bridge-host[data-mode]', { state: 'attached' });
  return { page, context, session, preview, close: () => context.close() };
}
