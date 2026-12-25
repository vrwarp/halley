/** Someone removed from the allow list loses the editor they already have open, not only new requests. */
import fs from 'node:fs/promises';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { createControlPlane } from '../src/index.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

/** A control plane on a real port, with one draft that the admin and two editors can open. */
async function setup() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-allowlist-'));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  const cfg = {
    ...loadConfig(),
    dataDir: dir,
    devLoginEnabled: true,
    adminEmails: ['admin@x.test'],
    allowedEmails: [],
    allowedDomains: [],
    publicUrl: '',
    githubToken: '',
    githubAppId: '',
    devLocalRepo: '',
  };
  const driver: WorkspaceDriver = {
    // The workspace never comes up: the browser's own socket is all these tests need
    ensureRunning: () => new Promise(() => {}),
    stop: async () => {},
    destroy: async () => {},
    duplicateWorkspace: async () => {},
    pushSessionBranch: async () => {},
    fetchIntoSession: async () => {},
  };
  const cp = createControlPlane(cfg, driver, { prewarm: () => {}, close: async () => {} } as never);
  cleanups.push(() => {
    cp.dispose();
    cp.db.close();
  });
  const wss = new WebSocketServer({ noServer: true });
  const server = http.createServer();
  server.on('upgrade', (req, socket, head) => cp.handleWsUpgrade(req, socket, head, wss));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  cleanups.push(async () => {
    wss.close();
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
  });

  const login = async (email: string) => {
    const res = await cp.app.request('/api/auth/dev-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, name: email }),
    });
    return res.headers.get('set-cookie')!.split(';')[0]!;
  };
  const admin = await login('admin@x.test');
  const owner = cp.db.listUsers().find((u) => u.email === 'admin@x.test')!;
  cp.db.createSession({
    id: 's1', title: 'T', slug: 't', ownerUserId: owner.id, repo: 'o/r', baseBranch: 'main',
    workingBranch: 'halley/s1', volumeName: 'v', workspaceTokenHash: 'h',
  });
  const openEditor = async (cookie: string) => {
    const ws = new WebSocket(`ws://127.0.0.1:${(server.address() as net.AddressInfo).port}/ws/sessions/s1`, { headers: { Cookie: cookie } });
    cleanups.push(() => ws.terminate());
    const closed = new Promise<number>((resolve) => ws.once('close', (code) => resolve(code)));
    await new Promise<void>((resolve, reject) => {
      ws.once('message', () => resolve());
      ws.once('error', reject);
    });
    return { ws, closed };
  };
  const removeFromAllowlist = async (value: string) => {
    const entry = cp.db.listAllowlist().find((e) => e.value === value)!;
    const res = await cp.app.request(`/api/admin/allowlist/${entry.id}`, { method: 'DELETE', headers: { Cookie: admin } });
    expect(res.status).toBe(200);
  };
  return { cp, login, openEditor, removeFromAllowlist };
}

it("closes the removed person's open editor, and nobody else's", async () => {
  const { login, openEditor, removeFromAllowlist } = await setup();
  const removed = await openEditor(await login('gone@x.test'));
  const kept = await openEditor(await login('stays@x.test'));

  await removeFromAllowlist('gone@x.test');

  expect(await removed.closed).toBe(4403);
  // A ping answered after the removal: this socket is still served
  await new Promise<void>((resolve) => {
    kept.ws.once('pong', () => resolve());
    kept.ws.ping();
  });
  expect(kept.ws.readyState).toBe(WebSocket.OPEN);
});

it('refuses a message on a socket whose person is no longer allowed', async () => {
  const { cp, login, openEditor } = await setup();
  const { ws, closed } = await openEditor(await login('gone@x.test'));
  // Behind the route's back, so only the check on each message can notice
  cp.db.removeAllowlist(cp.db.listAllowlist().find((e) => e.value === 'gone@x.test')!.id);
  ws.send(JSON.stringify({ type: 'submit_input', text: 'hello' }));
  expect(await closed).toBe(4403);
});
