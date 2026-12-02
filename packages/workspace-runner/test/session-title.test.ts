import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { HalleyPiRuntime, type PiRuntimeOptions } from '../src/pi-runtime.js';

interface Recorded {
  method: string;
  auth: string | undefined;
  body: unknown;
}

/** Minimal stand-in for the control plane's /internal/session/title routes. */
async function startFakeControlPlane(state: { title: string; titleSource: 'auto' | 'user' | 'agent' }) {
  const requests: Recorded[] = [];
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : undefined;
      requests.push({ method: req.method!, auth: req.headers.authorization, body });
      res.setHeader('Content-Type', 'application/json');
      if (req.url !== '/internal/session/title') {
        res.statusCode = 404;
        res.end('{}');
        return;
      }
      if (req.headers.authorization !== 'Bearer ws-token') {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: 'Invalid workspace token' }));
        return;
      }
      if (req.method === 'GET') {
        res.end(JSON.stringify(state));
        return;
      }
      const { title, userRequested } = body as { title: string; userRequested?: boolean };
      if (state.titleSource === 'user' && !userRequested) {
        res.statusCode = 409;
        res.end(JSON.stringify({ error: 'The user named this thread themselves.', currentTitle: state.title }));
        return;
      }
      const previousTitle = state.title;
      state.title = title;
      state.titleSource = 'agent';
      res.end(JSON.stringify({ ok: true, title, previousTitle }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, requests, close: () => new Promise<void>((resolve) => server.close(() => resolve())) };
}

const mkRuntime = (controlPlaneInternalUrl: string, workspaceToken = 'ws-token') =>
  new HalleyPiRuntime({
    repoRoot: '/nonexistent',
    stateDir: '/nonexistent',
    controlPlaneInternalUrl,
    workspaceToken,
  } as unknown as PiRuntimeOptions);

let closeServer: (() => Promise<void>) | null = null;
afterEach(async () => {
  await closeServer?.();
  closeServer = null;
});

describe('session title in the agent runtime', () => {
  it('reads the current title into the prompt section', async () => {
    const cp = await startFakeControlPlane({ title: 'Website update', titleSource: 'auto' });
    closeServer = cp.close;
    const rt = mkRuntime(cp.url);
    expect(rt.buildSessionTitlePrompt()).toBeUndefined();

    await rt.refreshSessionTitle();
    const prompt = rt.buildSessionTitlePrompt()!;
    expect(prompt).toContain('Current thread title: "Website update"');
    expect(prompt).toContain('you may call rename_session');
    expect(cp.requests[0]).toMatchObject({ method: 'GET', auth: 'Bearer ws-token' });
  });

  it('tells the agent to keep a user-chosen title', async () => {
    const cp = await startFakeControlPlane({ title: 'My thread', titleSource: 'user' });
    closeServer = cp.close;
    const rt = mkRuntime(cp.url);
    await rt.refreshSessionTitle();
    expect(rt.buildSessionTitlePrompt()).toContain('The user named this thread themselves');
  });

  it('keeps the last known title when the control plane is unreachable or rejects the token', async () => {
    const cp = await startFakeControlPlane({ title: 'Known', titleSource: 'auto' });
    closeServer = cp.close;
    const rt = mkRuntime(cp.url);
    await rt.refreshSessionTitle();
    const bad = mkRuntime(cp.url, 'wrong');
    await bad.refreshSessionTitle();
    expect(bad.buildSessionTitlePrompt()).toBeUndefined();
    await cp.close();
    closeServer = null;
    await rt.refreshSessionTitle();
    expect(rt.buildSessionTitlePrompt()).toContain('"Known"');
  });

  it('renames through the control plane and updates the prompt', async () => {
    const cp = await startFakeControlPlane({ title: 'Website update', titleSource: 'auto' });
    closeServer = cp.close;
    const rt = mkRuntime(cp.url);
    const res = await rt.renameSession('  Sunday  Worship 12/6 ', false);
    expect(res).toEqual({ ok: true, message: 'Thread renamed to "Sunday Worship 12/6" (was "Website update").' });
    expect(cp.requests.at(-1)).toMatchObject({
      method: 'POST',
      auth: 'Bearer ws-token',
      body: { title: 'Sunday Worship 12/6', userRequested: false },
    });
    expect(rt.buildSessionTitlePrompt()).toContain('"Sunday Worship 12/6"');
  });

  it('reports a refused rename of a user-chosen title as an error', async () => {
    const cp = await startFakeControlPlane({ title: 'Mine', titleSource: 'user' });
    closeServer = cp.close;
    const rt = mkRuntime(cp.url);
    const refused = await rt.renameSession('Other', false);
    expect(refused.ok).toBe(false);
    expect(refused.message).toContain('The user named this thread themselves.');
    expect(refused.message).toContain('Current title: "Mine"');
    expect(rt.buildSessionTitlePrompt()).toContain('The user named this thread themselves');

    const allowed = await rt.renameSession('Other', true);
    expect(allowed.ok).toBe(true);
  });

  it('validates the title locally', async () => {
    const rt = mkRuntime('http://127.0.0.1:1');
    expect(await rt.renameSession('   ', false)).toEqual({ ok: false, message: 'Title must not be empty.' });
    expect((await rt.renameSession('x'.repeat(201), false)).message).toContain('too long');
  });
});
