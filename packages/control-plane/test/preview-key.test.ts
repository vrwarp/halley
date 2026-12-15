import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { isPreviewKey } from '@halley/shared';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocketServer } from 'ws';
import { loadConfig } from '../src/config.js';
import { ControlPlaneDb, type SessionRecord } from '../src/db.js';
import type { WarmReservation, WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { createControlPlane } from '../src/index.js';
import { redactSecrets } from '../src/log.js';

const EXPIRED = 'This preview has expired. Open the draft again.';

/**
 * The preview key (docs/support-plan.md, "The same-origin preview"): each draft's preview lives at
 * `/p/<draft>~<key>/`, and everything under /p/ authenticates by that key alone.
 */
describe('preview key', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn();
  });

  async function setup(opts: { warm?: WarmReservation } = {}) {
    const upstreamPaths: string[] = [];
    const upstream = http.createServer((req, res) => {
      upstreamPaths.push(req.url ?? '');
      res.setHeader('Content-Type', req.url?.includes('/__editor/') ? 'application/json' : 'text/html');
      res.end(req.url?.includes('/__editor/') ? JSON.stringify({ ok: true, astroReady: true }) : `<h1>draft ${req.url}</h1>`);
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
    const upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;

    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-preview-key-'));
    const restarted: Array<{ id: string; key: string }> = [];
    let warm = opts.warm ?? null;
    const driver: WorkspaceDriver = {
      ensureRunning: async () => ({ runnerUrl: upstreamUrl, astroUrl: upstreamUrl, astroBase: '/', baseSha: 'abc1234' }),
      restart: async (s: SessionRecord) => {
        restarted.push({ id: s.id, key: s.preview_key });
        return { runnerUrl: upstreamUrl, astroUrl: upstreamUrl, astroBase: '/', baseSha: 'abc1234' };
      },
      reserveWarmWorkspace: async () => {
        const w = warm;
        warm = null;
        return w;
      },
      stop: async () => {},
      destroy: async () => {},
      duplicateWorkspace: async () => {},
      pushSessionBranch: async () => {},
      fetchIntoSession: async () => {},
    };
    const cp = createControlPlane(
      { ...loadConfig(), dataDir: tmp, allowedDomains: ['x.test'], devLoginEnabled: true },
      driver,
    );
    cleanups.push(async () => {
      cp.dispose();
      cp.db.close();
      await new Promise<void>((r) => upstream.close(() => r()));
      await fs.rm(tmp, { recursive: true, force: true });
    });
    const login = async (email: string) => {
      const res = await cp.app.request('/api/auth/dev-login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, name: email.split('@')[0] }),
      });
      return res.headers.get('set-cookie')!.split(';')[0]!;
    };
    const cookie = await login('editor@x.test');
    const created = await cp.app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: 'Easter' }),
    });
    const dto = ((await created.json()) as { session: { id: string; previewKey: string } }).session;
    return { cp, cookie, login, dto, upstreamPaths, restarted };
  }

  it('is 22 URL-safe characters, kept with the draft and given to the app', async () => {
    const { cp, dto } = await setup();
    expect(isPreviewKey(dto.previewKey)).toBe(true);
    expect(dto.previewKey).toHaveLength(22);
    expect(cp.db.getSession(dto.id)!.preview_key).toBe(dto.previewKey);
    const other = cp.db.createSession({
      id: 'other', title: 't', slug: 't', ownerUserId: cp.db.getSession(dto.id)!.owner_user_id, repo: 'o/r',
      baseBranch: 'main', workingBranch: 'halley/t', volumeName: 'v', workspaceTokenHash: 'h',
    });
    expect(isPreviewKey(other.preview_key)).toBe(true);
    expect(other.preview_key).not.toBe(dto.previewKey);
  });

  it('a draft that claims a warm workspace adopts the key the workspace started with', async () => {
    const slotKey = 'WarmSlotKey_0123456789';
    const { cp, dto } = await setup({
      warm: { id: 'b8e6a3c4-0000-4000-8000-000000000001', volumeName: 'halley-ws-warm', rawToken: 'r', adoptedWarming: false, previewKey: slotKey },
    });
    expect(dto.id).toBe('b8e6a3c4-0000-4000-8000-000000000001');
    expect(dto.previewKey).toBe(slotKey);
    expect(cp.db.getSession(dto.id)!.preview_key).toBe(slotKey);
  });

  it('serves pages, assets and the editor’s reads by key alone, straight to the keyed base', async () => {
    const { cp, dto, upstreamPaths } = await setup();
    const base = `/p/${dto.id}~${dto.previewKey}`;
    const page = await cp.app.request(`${base}/about`, { headers: { Accept: 'text/html' } });
    expect(page.status).toBe(200);
    expect(await page.text()).toContain(`draft ${base}/about`);
    for (const read of ['health', 'routes', 'styles', 'images']) {
      const res = await cp.app.request(`${base}/__editor/${read}`, { headers: { Accept: 'application/json' } });
      expect(res.status, read).toBe(200);
    }
    const inspect = await cp.app.request(`${base}/__editor/inspect`, { method: 'POST', body: '{}' });
    expect(inspect.status).toBe(200);
    expect(upstreamPaths).toEqual([`${base}/about`, '/__editor/health', '/__editor/routes', '/__editor/styles', '/__editor/images', '/__editor/inspect']);
  });

  it('refuses a wrong, old or missing key with the expired page, even with a valid session cookie', async () => {
    const { cp, cookie, dto, upstreamPaths } = await setup();
    const wrongKey = `${dto.previewKey.slice(1)}x`;
    for (const url of [
      `/p/${dto.id}/`,
      `/p/${dto.id}/__editor/health`,
      `/p/${dto.id}~${wrongKey}/`,
      `/p/${dto.id}~${wrongKey}/__editor/inspect`,
      `/p/${dto.id}~short/`,
      `/p/unknown~${dto.previewKey}/`,
    ]) {
      const res = await cp.app.request(url, { headers: { Cookie: cookie, Accept: 'text/html' } });
      expect(res.status, url).toBe(404);
      expect(await res.text(), url).toContain(EXPIRED);
      expect(res.headers.get('access-control-allow-origin'), url).toBe('*');
    }
    expect(upstreamPaths).toEqual([]);
  });

  it('puts CORS (never with credentials) and Referrer-Policy on every /p/ response and answers preflight', async () => {
    const { cp, dto } = await setup();
    const base = `/p/${dto.id}~${dto.previewKey}`;
    const ok = await cp.app.request(`${base}/`, { headers: { Origin: 'null' } });
    const expired = await cp.app.request(`/p/${dto.id}/`);
    for (const res of [ok, expired]) {
      expect(res.headers.get('access-control-allow-origin')).toBe('*');
      expect(res.headers.get('access-control-allow-credentials')).toBeNull();
      expect(res.headers.get('referrer-policy')).toBe('same-origin');
    }
    const preflight = await cp.app.request(`${base}/__editor/inspect`, {
      method: 'OPTIONS',
      headers: { Origin: 'null', 'Access-Control-Request-Method': 'POST', 'Access-Control-Request-Headers': 'content-type' },
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*');
    expect(preflight.headers.get('access-control-allow-methods')).toContain('POST');
    expect(preflight.headers.get('access-control-allow-headers')?.toLowerCase()).toContain('content-type');
    expect(preflight.headers.get('referrer-policy')).toBe('same-origin');
  });

  it('refuses every WebSocket upgrade under /p/ (and vite-hmr), with or without a key', async () => {
    const { cp, cookie, dto } = await setup();
    const wss = new WebSocketServer({ noServer: true });
    const server = http.createServer((_req, res) => res.end());
    server.on('upgrade', (req, socket, head) => cp.handleWsUpgrade(req, socket, head, wss));
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    cleanups.push(async () => {
      wss.close();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    });
    const port = (server.address() as AddressInfo).port;
    const upgrade = (urlPath: string, protocol?: string) =>
      new Promise<number | 'closed'>((resolve) => {
        const req = http.request({
          host: '127.0.0.1',
          port,
          path: urlPath,
          headers: {
            Connection: 'Upgrade',
            Upgrade: 'websocket',
            'Sec-WebSocket-Version': '13',
            'Sec-WebSocket-Key': 'dGhlIHNhbXBsZSBub25jZQ==',
            Cookie: cookie,
            ...(protocol ? { 'Sec-WebSocket-Protocol': protocol } : {}),
          },
        });
        req.on('upgrade', (_res, socket) => {
          socket.destroy();
          resolve(101);
        });
        req.on('response', (res) => resolve(res.statusCode ?? 0));
        req.on('error', () => resolve('closed'));
        req.end();
      });
    expect(await upgrade(`/p/${dto.id}~${dto.previewKey}/`)).toBe(404);
    expect(await upgrade(`/p/${dto.id}/`)).toBe(404);
    expect(await upgrade('/', 'vite-hmr')).toBe(404);
  });

  it('New preview link: editors get a new key, the old address expires and the workspace restarts', async () => {
    const { cp, cookie, login, dto, restarted } = await setup();
    const oldBase = `/p/${dto.id}~${dto.previewKey}`;
    expect((await cp.app.request(`${oldBase}/`)).status).toBe(200);

    const res = await cp.app.request(`/api/sessions/${dto.id}/preview-link`, { method: 'POST', headers: { Cookie: cookie } });
    expect(res.status).toBe(200);
    const renewed = ((await res.json()) as { session: { previewKey: string } }).session;
    expect(isPreviewKey(renewed.previewKey)).toBe(true);
    expect(renewed.previewKey).not.toBe(dto.previewKey);
    expect(restarted).toEqual([{ id: dto.id, key: renewed.previewKey }]);

    const old = await cp.app.request(`${oldBase}/`);
    expect(old.status).toBe(404);
    expect(await old.text()).toContain(EXPIRED);
    expect((await cp.app.request(`/p/${dto.id}~${renewed.previewKey}/`)).status).toBe(200);

    // Contributors cannot, and nobody signed out can
    const contributorCookie = await login('helper@x.test');
    cp.db.db.prepare("UPDATE users SET role = 'contributor', is_admin = 0 WHERE email = 'helper@x.test'").run();
    const refused = await cp.app.request(`/api/sessions/${dto.id}/preview-link`, {
      method: 'POST',
      headers: { Cookie: contributorCookie },
    });
    expect([403, 404]).toContain(refused.status);
    expect((await cp.app.request(`/api/sessions/${dto.id}/preview-link`, { method: 'POST' })).status).toBe(401);
    expect(cp.db.getSession(dto.id)!.preview_key).toBe(renewed.previewKey);
    expect(restarted).toHaveLength(1);
  });

  it('the log scrubber removes preview keys', () => {
    const line = JSON.stringify({ msg: 'http request', path: '/p/0b8a6c1e-1111-4222-8333-944445555666~AbCdEfGhIjKlMnOpQrSt_-/about' });
    const out = redactSecrets(line);
    expect(out).toContain('/p/0b8a6c1e-1111-4222-8333-944445555666~[redacted]/about');
    expect(out).not.toContain('AbCdEfGhIjKlMnOpQrSt_-');
  });

  it('gives every existing draft a key when the database is upgraded', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-preview-key-mig-'));
    cleanups.push(() => fs.rm(tmp, { recursive: true, force: true }));
    const dbPath = path.join(tmp, 'halley.db');
    const cfg = { ...loadConfig(), dataDir: tmp };
    const first = new ControlPlaneDb(dbPath, cfg);
    const owner = first.upsertUser({ email: 'a@x.test', name: 'A', picture: null });
    for (const id of ['s1', 's2']) {
      first.createSession({
        id, title: id, slug: id, ownerUserId: owner.id, repo: 'o/r', baseBranch: 'main', workingBranch: `halley/${id}`,
        volumeName: id, workspaceTokenHash: id,
      });
    }
    // As if the drafts predate preview keys
    first.db.exec("UPDATE editor_sessions SET preview_key = ''; DELETE FROM schema_version WHERE version >= 17");
    first.close();
    const raw = new DatabaseSync(dbPath);
    expect((raw.prepare("SELECT COUNT(*) AS n FROM editor_sessions WHERE preview_key = ''").get() as { n: number }).n).toBe(2);
    raw.close();

    const again = new ControlPlaneDb(dbPath, cfg);
    cleanups.push(() => again.close());
    const keys = ['s1', 's2'].map((id) => again.getSession(id)!.preview_key);
    expect(keys.every(isPreviewKey)).toBe(true);
    expect(keys[0]).not.toBe(keys[1]);
  });
});
