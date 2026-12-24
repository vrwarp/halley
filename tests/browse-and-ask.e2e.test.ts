/**
 * End-to-end tests for Browse & Ask mode (`kind: 'browse'`).
 *
 * Drives the built web app (`packages/web/dist`) in Chromium with the control-plane API stubbed
 * via Playwright request routing. Verifies:
 *  1. Dashboard split hero ("Browse & Ask" + "Start a new website edit") and private "Browse & Ask"
 *     tab with `lastSummary` snippet and 10-day `Expiring soon · Xd left` warning badge.
 *  2. One-click Browse & Ask launch -> neutral "Browse & Ask · Read-only" header pill, "Start editing"
 *     CTA, and full-width "Live site was updated — Refresh preview" strip.
 *  3. Clicking write controls in PreviewToolbar ("Edit" mode, "+ Page") opens PromoteToEditModal.
 *  4. Inline EditProposalCard ("Start editing & apply") opens PromoteToEditModal pre-filled with
 *     `suggestedTitle` and promotes in-place with `applyPrompt`, transitioning into an Active Draft.
 */
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildClientBridgeScript } from '../packages/astro-dev-edit/src/client-bridge.js';

const require = createRequire(path.resolve('packages/control-plane/package.json'));
const { chromium } = require('playwright') as typeof import('playwright');
type Browser = import('playwright').Browser;
type Page = import('playwright').Page;

const WEB_DIST = path.resolve(process.env.HALLEY_E2E_WEB_DIST || 'packages/web/dist');

const now = new Date().toISOString();
const SPEND = { spentTodayUsd: 0.42, dailyCapUsd: 10, extraGrantedUsd: 0, capped: false };
const USER = {
  id: 'u1',
  email: 'pastor@example.com',
  name: 'Pastor Sam',
  picture: null,
  isAdmin: false,
  persona: 'non-technical',
};
const ROUTES = ['/', '/about', '/im-new'].map((r) => ({
  route: r,
  label: r === '/' ? 'Home' : r.slice(1),
  title: r,
  file: `src/pages${r === '/' ? '/index' : r}.astro`,
}));

function mkSession(overrides: Record<string, unknown> = {}) {
  const id = (overrides.id as string) ?? 'b1';
  const kind = (overrides.kind as string) ?? 'browse';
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
    hasMessages: true,
    lastSummary: isBrowse
      ? 'Sunday service is listed as 9:30 AM on the homepage and 10:00 AM on the I\'m New page.'
      : null,
    expiresAt: isBrowse ? new Date(Date.now() + 8 * 86_400_000).toISOString() : null,
    expiringInDays: isBrowse ? 8 : null,
    repo: 'o/r',
    baseBranch: 'main',
    workingBranch: isBrowse ? `halley/browse-${id}` : `halley/${id}`,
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

const PROPOSAL = {
  suggestedTitle: 'Align Sunday service time to 10:00 AM',
  summary: 'Update the homepage hero and footer to match the 10:00 AM service time.',
  files: ['src/pages/index.astro', 'src/data/site.ts'],
  applyPrompt: 'Update Sunday service time on the homepage hero and footer to 10:00 AM.',
};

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
      {
        '.html': 'text/html',
        '.js': 'text/javascript',
        '.css': 'text/css',
        '.svg': 'image/svg+xml',
        '.json': 'application/json',
        '.webmanifest': 'application/manifest+json',
      }[ext] ?? 'application/octet-stream';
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

interface TestEnv {
  page: Page;
  close: () => Promise<void>;
  calls: {
    created: Array<{ title?: string; kind?: string }>;
    refreshed: string[];
    promoted: Array<{ id: string; title: string; applyPrompt?: string }>;
    prompts: Array<{ id: string; text: string }>;
  };
}

async function openEnv(): Promise<TestEnv> {
  const context = await browser.newContext({
    viewport: { width: 1366, height: 840 },
    serviceWorkers: 'block',
  });

  const sessions = new Map<string, ReturnType<typeof mkSession>>([
    ['e1', mkSession({ id: 'e1', kind: 'edit', title: 'Update Easter banner', changedFilesCount: 1 })],
    [
      'b1',
      mkSession({
        id: 'b1',
        kind: 'browse',
        title: 'Check Sunday service times',
        expiringInDays: 8,
      }),
    ],
  ]);

  let behindCount = 2;
  const calls: TestEnv['calls'] = { created: [], refreshed: [], promoted: [], prompts: [] };

  const bridgeScript = buildClientBridgeScript('/p/b1/');
  const previewHtml = (sid: string, route: string) =>
    `<!doctype html><html><head><meta charset="utf-8"><title>${route}</title></head>
<body style="font:16px sans-serif;padding:24px"><h1 id="h">Preview ${sid} ${route}</h1>
<script>${sid === 'b1' ? bridgeScript : buildClientBridgeScript(`/p/${sid}/`)}</script></body></html>`;

  await context.route(/\/p\//, (r) => {
    const u = new URL(r.request().url());
    const m = u.pathname.match(/^\/p\/([^/]+)(\/.*)?$/);
    if (!m) return r.fulfill({ status: 404, body: '' });
    const route = m[2] || '/';
    if (route.startsWith('/__editor')) {
      return r.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
    }
    return r.fulfill({ contentType: 'text/html', body: previewHtml(m[1]!, route) });
  });

  await context.route(/\/api\//, async (r) => {
    const u = new URL(r.request().url());
    const p = u.pathname;
    const method = r.request().method();
    const json = (b: unknown, status = 200) =>
      r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(b) });

    if (p === '/api/auth/me') {
      return json({ authenticated: true, repo: 'o/r', user: USER, spend: SPEND });
    }
    if (p === '/api/sessions' && method === 'GET') {
      return json({ sessions: [...sessions.values()], spend: SPEND });
    }
    if (p === '/api/sessions' && method === 'POST') {
      const body = JSON.parse(r.request().postData() || '{}') as { title?: string; kind?: string };
      calls.created.push(body);
      const id = body.kind === 'browse' ? 'b-new' : 'e-new';
      const created = mkSession({
        id,
        kind: body.kind ?? 'edit',
        title: body.title || 'Browse & Ask',
        hasMessages: false,
        lastSummary: null,
        expiringInDays: null,
      });
      sessions.set(id, created);
      return json({ session: created, spend: SPEND }, 201);
    }
    if (p === '/api/history') {
      return json({ entries: [] });
    }

    const sessionMatch = p.match(/^\/api\/sessions\/([^/]+)$/);
    if (sessionMatch && method === 'GET') {
      const s = sessions.get(sessionMatch[1]!);
      return s ? json({ session: s, spend: SPEND }) : json({ error: 'Not found' }, 404);
    }

    const upstreamMatch = p.match(/^\/api\/sessions\/([^/]+)\/upstream-status$/);
    if (upstreamMatch && method === 'GET') {
      return json({
        behind: behindCount > 0,
        latestMainSha: behindCount > 0 ? 'bbb222' : 'aaa111',
        newerCommits:
          behindCount > 0
            ? [
                { sha: 'bbb222', shortSha: 'bbb222', author: 'Alex', date: now, subject: 'Update calendar dates' },
                { sha: 'ccc333', shortSha: 'ccc333', author: 'Alex', date: now, subject: 'Fix typo' },
              ].slice(0, behindCount)
            : [],
        coEditors: [],
      });
    }

    const refreshMatch = p.match(/^\/api\/sessions\/([^/]+)\/sync\/refresh-browse$/);
    if (refreshMatch && method === 'POST') {
      calls.refreshed.push(refreshMatch[1]!);
      behindCount = 0;
      const s = sessions.get(refreshMatch[1]!);
      if (s) s.baseSha = 'bbb222';
      return json({ ok: true, baseSha: 'bbb222', session: s });
    }

    const promoteMatch = p.match(/^\/api\/sessions\/([^/]+)\/promote$/);
    if (promoteMatch && method === 'POST') {
      const sid = promoteMatch[1]!;
      const body = JSON.parse(r.request().postData() || '{}') as { title: string; applyPrompt?: string };
      calls.promoted.push({ id: sid, title: body.title, applyPrompt: body.applyPrompt });
      const prev = sessions.get(sid);
      const updated = mkSession({
        ...(prev ?? {}),
        id: sid,
        kind: 'edit',
        title: body.title,
        canEdit: true,
        canChat: true,
        canPublish: true,
        expiresAt: null,
        expiringInDays: null,
      });
      sessions.set(sid, updated);
      return json({ session: updated, spend: SPEND });
    }

    const promptMatch = p.match(/^\/api\/sessions\/([^/]+)\/prompt$/);
    if (promptMatch && method === 'POST') {
      const body = JSON.parse(r.request().postData() || '{}') as { type?: string; text?: string };
      if (body.type === 'submit_input' && typeof body.text === 'string') {
        calls.prompts.push({ id: promptMatch[1]!, text: body.text });
      }
      return json({ ok: true });
    }

    if (p.endsWith('/changes')) return json({ changes: [], checkpoints: [] });
    if (p.endsWith('/routes')) return json({ routes: ROUTES });
    if (p.endsWith('/transcript')) {
      return json({
        entries: [
          {
            id: 'm1',
            timestamp: now,
            role: 'user',
            text: 'Did we update all the Sunday service times?',
          },
          {
            id: 'm2',
            timestamp: now,
            role: 'assistant',
            text: 'The homepage still says 9:30 AM, while I\'m New says 10:00 AM.',
          },
          {
            id: 'm3',
            timestamp: now,
            role: 'tool',
            text: PROPOSAL.summary,
            toolName: 'propose_edit',
            editProposal: PROPOSAL,
          },
        ],
        live: { busy: false, activeTools: [], queuedCount: 0 },
        pageRequests: [],
      });
    }
    return json({ error: 'not stubbed' }, 404);
  });

  await context.routeWebSocket(/\/ws\//, (ws) => ws.close());
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  return { page, calls, close: () => context.close() };
}

describe('Browse & Ask E2E', () => {
  it('shows split hero and Browse & Ask tab with lastSummary and 10-day expiry warning', async () => {
    const { page, calls, close } = await openEnv();
    try {
      await page.goto(`${APP}/`);
      await page.getByText('Browse & Ask').first().waitFor();
      await page.getByText('Start a new website edit').waitFor();

      // Switch to Browse & Ask tab
      await page.getByRole('button', { name: /Browse & Ask/i }).filter({ hasText: /1/ }).first().click();
      await page.getByText('Check Sunday service times').waitFor();
      await page.getByText(/Sunday service is listed as 9:30 AM/).waitFor();
      await page.getByText('Expiring soon · 8d left').waitFor();

      // One-click Browse & Ask launch from hero
      await page.getByRole('button', { name: /Open Browse & Ask|Browse & Ask/i }).first().click();
      await page.waitForURL(/session=b-new/);
      expect(calls.created).toEqual([{ kind: 'browse' }]);
    } finally {
      await close();
    }
  });

  it('refreshes stale preview, sends chat via Enter and Send, intercepts write controls, and promotes in-place from EditProposalCard', async () => {
    const { page, calls, close } = await openEnv();
    try {
      await page.goto(`${APP}/?session=b1`);
      await page.frameLocator('iframe').locator('#h').waitFor();

      // Header shows Browse & Ask · Read-only pill and Start editing CTA (not Publish)
      await page.getByText('Browse & Ask · Read-only').waitFor();
      await page.getByRole('button', { name: 'Start editing', exact: true }).waitFor();
      expect(await page.getByRole('button', { name: /^Publish/ }).count()).toBe(0);

      // Chatting works in Browse & Ask via both Enter key and Send button
      const composer = page.locator('textarea').first();
      await composer.fill('Where are service times listed?');
      await composer.press('Enter');
      await page.waitForFunction(() => (document.querySelector('textarea') as HTMLTextAreaElement | null)?.value === '');

      await composer.fill('What about the footer?');
      await page.getByRole('button', { name: 'Send', exact: true }).click();
      await page.waitForFunction(() => (document.querySelector('textarea') as HTMLTextAreaElement | null)?.value === '');
      expect(calls.prompts).toEqual([
        { id: 'b1', text: 'Where are service times listed?' },
        { id: 'b1', text: 'What about the footer?' },
      ]);

      // Full-width freshness strip is visible when main is ahead; clicking Refresh preview syncs & dismisses
      await page.getByText(/Live site was updated/).waitFor();
      await page.getByRole('button', { name: 'Refresh preview' }).click();
      await page.getByText(/Live site was updated/).waitFor({ state: 'detached' });
      expect(calls.refreshed).toEqual(['b1']);

      // Clicking "Edit" mode in PreviewToolbar intercepts and opens PromoteToEditModal
      await page.getByRole('button', { name: 'Edit this page', exact: true }).click();
      const dialog = page.getByRole('dialog');
      await dialog.waitFor();
      await dialog.getByText('Start a website edit').waitFor();
      await dialog.getByRole('button', { name: 'Cancel' }).click();
      await dialog.waitFor({ state: 'detached' });

      // Clicking "Start editing & apply" on inline EditProposalCard pre-fills suggestedTitle and promotes with applyPrompt
      await page.getByText('Ready to make this edit').waitFor();
      await page.getByRole('button', { name: /Start editing & apply/i }).click();
      await dialog.waitFor();
      await dialog.getByRole('heading', { name: 'Start editing & apply' }).waitFor();
      const titleInput = dialog.locator('#promote-title-input');
      expect(await titleInput.inputValue()).toBe(PROPOSAL.suggestedTitle);

      await dialog.getByRole('button', { name: /Start editing & apply/i }).click();
      await dialog.waitFor({ state: 'detached' });

      expect(calls.promoted).toEqual([
        {
          id: 'b1',
          title: PROPOSAL.suggestedTitle,
          applyPrompt: PROPOSAL.applyPrompt,
        },
      ]);

      // Editor has transitioned in-place to Active Draft
      await page.getByRole('button', { name: /^Publish/ }).waitFor();
      expect(await page.getByText('Browse & Ask · Read-only').count()).toBe(0);
      await page.getByText('Edit started — full conversation carried over').waitFor();
    } finally {
      await close();
    }
  });
});
