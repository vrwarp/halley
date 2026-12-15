import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { createControlPlane } from '../src/index.js';
import { isAppOrigin } from '../src/origin-guard.js';

/**
 * Every GET under /api/, reviewed: a sandboxed popup (the preview may open one) navigates with the
 * person's SameSite=Lax cookie and no Origin, so a GET must never change anything a person would
 * notice (an invitation answered, an address confirmed: those are POSTs behind a page with a
 * button). The note says what a GET still does besides reading, and why that is acceptable.
 * A new GET route fails here until it is added, with a note when it does more than read.
 */
const REVIEWED_API_GETS: Array<[string, string | null]> = [
  ['/api/admin/email/aliases', null],
  ['/api/admin/email/cert.cer', null],
  ['/api/admin/email/diagnostics', null],
  ['/api/admin/email/events', null],
  ['/api/admin/email/log', null],
  ['/api/admin/email/log/:id/fixture', null],
  ['/api/admin/email/setup-report', null],
  ['/api/admin/email/setup-script', null],
  ['/api/admin/email/status', null],
  ['/api/admin/ledger.csv', null],
  ['/api/admin/logs', null],
  ['/api/admin/models', 'refreshes the cached model catalog (cache)'],
  ['/api/admin/optimize/latest', null],
  ['/api/admin/overview', null],
  ['/api/auth/google', 'starts Google sign-in (sets the one-time state cookie): OAuth, must be a GET'],
  ['/api/auth/google/callback', "Google's redirect back: OAuth, must be a GET; protected by the state cookie"],
  ['/api/auth/me', null],
  ['/api/email/held', null],
  ['/api/email/held/:id/html', null],
  ['/api/email/notifications', null],
  ['/api/email/people', null],
  ['/api/email/waiting', null],
  ['/api/health', null],
  ['/api/health/doctor', null],
  ['/api/health/ready', null],
  ['/api/history', null],
  ['/api/improvements/answer/:token', null],
  ['/api/improvements/audit', null],
  ['/api/improvements/changes', null],
  ['/api/improvements/inbound-emails', null],
  ['/api/improvements/reports', null],
  ['/api/improvements/reports/:id', null],
  ['/api/improvements/reports/:id/attachments/:attachmentId', null],
  ['/api/improvements/review', null],
  ['/api/improvements/settings', null],
  ['/api/improvements/snapshots', null],
  ['/api/improvements/spend', null],
  ['/api/improvements/status', null],
  ['/api/me/email-aliases', null],
  ['/api/screenshots/:id', null],
  ['/api/sessions', 'reconciles workspace states once after a restart (bookkeeping)'],
  ['/api/sessions/:id', "keeps the person's own Browse & Ask conversation from expiring while they look at it (bookkeeping)"],
  ['/api/sessions/:id/archive', null],
  ['/api/sessions/:id/changes', 'refreshes the cached count of changed files, may wake the workspace (cache)'],
  ['/api/sessions/:id/debug-trace', null],
  ['/api/sessions/:id/earlier-edit', null],
  ['/api/sessions/:id/emails/pending', null],
  ['/api/sessions/:id/follow-ups', null],
  ['/api/sessions/:id/heads-ups', null],
  ['/api/sessions/:id/page-options', 'may wake the workspace (no change to the draft)'],
  ['/api/sessions/:id/proposal/comments', null],
  ['/api/sessions/:id/publish-snapshot', null],
  ['/api/sessions/:id/publish-snapshot/files/:name', null],
  ['/api/sessions/:id/request-history', null],
  ['/api/sessions/:id/review', 'may wake the workspace and defer speculative builds (no change to the draft)'],
  ['/api/sessions/:id/review/screenshot', 'takes a screenshot of the preview (a cached picture, no change to the draft)'],
  ['/api/sessions/:id/routes', 'may wake the workspace (no change to the draft)'],
  ['/api/sessions/:id/transcript', null],
  ['/api/sessions/:id/uploads/:stagedId', 'may wake the workspace to read a staged file'],
  ['/api/sessions/:id/upstream-status', null],
  ['/api/sessions/search', null],
];

describe('the API checks Origin', () => {
  let dataDir = '';
  let cp: ReturnType<typeof createControlPlane>;
  let cookie = '';
  beforeAll(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'halley-origin-'));
    const driver = {
      ensureRunning: async () => ({ runnerUrl: 'http://127.0.0.1:1', astroUrl: 'http://127.0.0.1:1', astroBase: '/', baseSha: 'x' }),
      stop: async () => {},
      destroy: async () => {},
      duplicateWorkspace: async () => {},
      pushSessionBranch: async () => {},
      fetchIntoSession: async () => {},
    } as unknown as WorkspaceDriver;
    cp = createControlPlane(
      {
        ...loadConfig(),
        dataDir,
        publicUrl: 'https://halley.example.org',
        allowedDomains: ['thecrossing.website'],
        devLoginEnabled: true,
        improvementsLevel: 'full',
      },
      driver,
    );
    const login = await cp.app.request('/api/auth/dev-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'editor@thecrossing.website', name: 'Editor' }),
    });
    cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  });
  afterAll(() => {
    cp.db.close();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  const createDraft = (headers: Record<string, string>) =>
    cp.app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie, ...headers },
      body: JSON.stringify({ title: 'Origin check' }),
    });
  const drafts = async () =>
    ((await (await cp.app.request('/api/sessions', { headers: { Cookie: cookie } })).json()) as { sessions: unknown[] }).sessions
      .length;

  it('refuses Origin: null always, reads included', async () => {
    const before = await drafts();
    const write = await createDraft({ Origin: 'null' });
    expect(write.status).toBe(403);
    expect(await drafts()).toBe(before);
    const read = await cp.app.request('/api/auth/me', { headers: { Cookie: cookie, Origin: 'null' } });
    expect(read.status).toBe(403);
    expect(await read.text()).not.toContain('editor@thecrossing.website');
    const logout = await cp.app.request('/api/auth/logout', { method: 'POST', headers: { Cookie: cookie, Origin: 'null' } });
    expect(logout.status).toBe(403);
  });

  it("refuses another site's writes, and allows its reads", async () => {
    const before = await drafts();
    for (const origin of ['https://elsewhere.example', 'https://halley.example.org.evil.example', 'not a url']) {
      const res = await createDraft({ Origin: origin });
      expect(res.status, origin).toBe(403);
    }
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      const res = await cp.app.request('/api/sessions/x', { method, headers: { Cookie: cookie, Origin: 'https://elsewhere.example' } });
      expect(res.status, method).toBe(403);
    }
    expect(await drafts()).toBe(before);
    const read = await cp.app.request('/api/auth/me', { headers: { Cookie: cookie, Origin: 'https://elsewhere.example' } });
    expect(read.status).toBe(200);
  });

  it("allows the app's own origin (public address or the host asked) and a missing Origin", async () => {
    const before = await drafts();
    expect((await createDraft({ Origin: 'https://halley.example.org' })).status).toBe(201);
    expect((await createDraft({ Origin: 'http://nas.local:3000', Host: 'nas.local:3000' })).status).toBe(201);
    expect((await createDraft({ Origin: 'https://site.example', Host: '127.0.0.1:3000', 'X-Forwarded-Host': 'site.example' })).status).toBe(201);
    expect((await createDraft({})).status).toBe(201);
    expect(await drafts()).toBe(before + 4);
  });

  it('leaves the OAuth callback, inbound email and /internal/ alone', async () => {
    const callback = await cp.app.request('/api/auth/google/callback?error=x', { headers: { Origin: 'null' } });
    expect(callback.status).toBe(302);
    const graph = await cp.app.request('/api/email/notifications', {
      method: 'POST',
      headers: { Origin: 'null', 'Content-Type': 'application/json' },
      body: '{}',
    });
    expect(graph.status).not.toBe(403);
    const internal = await cp.app.request('/internal/session/title', { headers: { Origin: 'null' } });
    expect(await internal.text()).not.toContain('sandboxed page');
  });

  it('isAppOrigin compares hosts, and never accepts null or garbage', () => {
    expect(isAppOrigin('https://a.example', { host: 'a.example' })).toBe(true);
    expect(isAppOrigin('https://a.example', { host: 'b.example' }, 'https://a.example/')).toBe(true);
    expect(isAppOrigin('https://a.example', { host: 'b.example' })).toBe(false);
    expect(isAppOrigin('null', { host: 'a.example' })).toBe(false);
    expect(isAppOrigin('', { host: '' })).toBe(false);
  });

  it('has every GET under /api/ reviewed (none changes anything a person would notice)', () => {
    const gets = [...new Set(cp.app.routes.filter((r) => r.method === 'GET' && r.path.startsWith('/api/')).map((r) => r.path))].sort();
    expect(gets).toEqual(REVIEWED_API_GETS.map(([p]) => p).sort());
  });
});
