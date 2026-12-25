import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import type { AuthService } from '../src/auth/google.js';
import type { ControlPlaneDb } from '../src/db.js';
import type { WorkspaceDriver, WorkspaceEndpoint } from '../src/drivers/workspace-driver.js';
import { createPreviewProxy } from '../src/proxy/preview-proxy.js';

/**
 * An open preview tab reconnects and asks for changes by itself, for hours. That must never start or
 * wake a workspace that was put to sleep, nor count as activity that keeps an idle one awake.
 */
describe('preview proxy: live refresh requests', () => {
  const closers: Array<() => void> = [];
  afterEach(() => closers.splice(0).forEach((fn) => fn()));

  const listen = (server: http.Server) =>
    new Promise<number>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve((server.address() as AddressInfo).port));
      closers.push(() => {
        server.closeAllConnections();
        server.close();
      });
    });

  function setup(running: WorkspaceEndpoint | null) {
    const user = { id: 'u1', isAdmin: false, role: 'editor' };
    const session = { id: 'sess1', status: 'sleeping', owner_user_id: 'u1', astro_url: 'http://127.0.0.1:1' };
    const ensureRunning = vi.fn(async () => {
      throw new Error('must not start the workspace');
    });
    const touchSession = vi.fn();
    const touchSessionActivity = vi.fn();
    const access = { allowed: true };
    const proxy = createPreviewProxy(
      { getUserFromContext: () => user, getUserFromCookieHeader: () => user } as unknown as AuthService,
      { getSession: () => session, getUserById: () => user, isEmailAllowed: () => access.allowed, touchSessionActivity } as unknown as ControlPlaneDb,
      { ensureRunning, touchSession, getRunningEndpoint: async () => running } as unknown as WorkspaceDriver,
    );
    const app = new Hono();
    app.all('/p/:sessionId/*', proxy.handleHttp);
    return { access, user, session, app, proxy, ensureRunning, touchSession, touchSessionActivity };
  }
  const connect = async (proxy: ReturnType<typeof setup>['proxy']) => {
    const front = http.createServer();
    front.on('upgrade', (req, socket, head) => void proxy.handleUpgrade(req, socket, head));
    const port = await listen(front);
    return new WebSocket(`ws://127.0.0.1:${port}/p/sess1/site/__halley_hmr?token=t`, 'vite-hmr');
  };

  it('answers 503 for a sleeping workspace without waking it', async () => {
    const t = setup(null);
    const res = await t.app.request('/p/sess1/site/__editor/hot?since=3', { headers: { Accept: 'application/json' } });
    expect(res.status).toBe(503);
    const ws = await connect(t.proxy);
    const err = await new Promise<Error>((resolve) => ws.once('error', resolve));
    expect(err.message).toContain('503');
    expect(t.ensureRunning).not.toHaveBeenCalled();
    expect(t.touchSession).not.toHaveBeenCalled();
    expect(t.touchSessionActivity).not.toHaveBeenCalled();
  });

  it('connects the socket of a running workspace both ways, and keeps it open while idle', async () => {
    const back = http.createServer();
    const wss = new WebSocketServer({ server: back, path: '/p/sess1/site/__halley_hmr' });
    wss.on('connection', (s) => s.on('message', (m) => s.send(`echo ${String(m)}`)));
    const port = await listen(back);
    const url = `http://127.0.0.1:${port}`;
    const t = setup({ runnerUrl: url, astroUrl: url, astroBase: '/site', baseSha: 'abc' });
    const ws = await connect(t.proxy);
    closers.push(() => ws.terminate());
    await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));
    // longer than the proxy's 15 s limit for the handshake itself
    await new Promise((r) => setTimeout(r, 16_500));
    const reply = new Promise((resolve) => ws.once('message', (m) => resolve(String(m))));
    ws.send('hi');
    expect(await reply).toBe('echo hi');
    expect(t.touchSession).not.toHaveBeenCalled();

    // still allowed: stays open; access taken away: closed
    t.proxy.closeInaccessibleSockets('u1');
    await new Promise((r) => setTimeout(r, 100));
    expect(ws.readyState).toBe(WebSocket.OPEN);
    const closed = new Promise((resolve) => ws.once('close', resolve));
    t.session.owner_user_id = 'someone-else';
    t.user.role = 'contributor';
    t.proxy.closeInaccessibleSockets('u1');
    await closed;
  }, 25_000);

  it('closes the socket of someone taken off the allow list, though the draft is still theirs', async () => {
    const back = http.createServer();
    new WebSocketServer({ server: back, path: '/p/sess1/site/__halley_hmr' });
    const url = `http://127.0.0.1:${await listen(back)}`;
    const t = setup({ runnerUrl: url, astroUrl: url, astroBase: '/site', baseSha: 'abc' });
    const ws = await connect(t.proxy);
    closers.push(() => ws.terminate());
    await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));
    const closed = new Promise((resolve) => ws.once('close', resolve));
    t.access.allowed = false;
    t.proxy.closeInaccessibleSockets('u1');
    await closed;
  });
});
