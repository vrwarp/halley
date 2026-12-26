import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { createControlPlane } from '../src/index.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function setup(archive: () => Response) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-trace-dl-'));
  const requests: Array<{ url: string; method?: string; body: string }> = [];
  const driver = {
    ensureRunning: async () => ({ runnerUrl: 'http://runner.test', astroUrl: 'http://astro.test', astroBase: '/', baseSha: 'abc1234' }),
    stop: async () => {},
    destroy: async () => {},
    duplicateWorkspace: async () => {},
    pushSessionBranch: async () => {},
    fetchIntoSession: async () => {},
    getSessionLogs: async () => ['container line'],
  } as WorkspaceDriver;
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.includes('/internal/debug/')) return Response.json({});
    requests.push({ url, method: init?.method, body: String(init?.body) });
    return archive();
  };
  const cfg = { ...loadConfig(), dataDir, adminEmails: [], allowedDomains: ['church.org'], devLoginEnabled: true };
  const cp = createControlPlane(cfg, driver, undefined, { fetch: fetchImpl as typeof fetch });
  cleanups.push(async () => {
    cp.dispose();
    cp.db.close();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  const login = await cp.app.request('/api/auth/dev-login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'sam@church.org', name: 'Sam' }),
  });
  const Cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const created = await cp.app.request('/api/sessions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie },
    body: JSON.stringify({ title: 'Website update' }),
  });
  const { session } = (await created.json()) as { session: { id: string } };
  const url = `/api/sessions/${session.id}/debug-trace?format=zip`;
  return { cp, requests, url, get: () => cp.app.request(url, { headers: { Cookie } }) };
}

describe('GET /api/sessions/:id/debug-trace?format=zip', () => {
  it('sends the logs to the runner and passes its archive through', async () => {
    const h = await setup(() => new Response(new Uint8Array([80, 75, 3, 4]), { headers: { 'Content-Type': 'application/zip' } }));
    const res = await h.get();
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toContain('attachment');
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([80, 75, 3, 4]);
    expect(h.requests).toEqual([
      { url: 'http://runner.test/internal/debug/trace/archive', method: 'POST', body: JSON.stringify({ recentLogs: ['container line'] }) },
    ]);
  });

  it('answers with an error, not a broken file, when the runner fails', async () => {
    const h = await setup(() => new Response('boom', { status: 500 }));
    const res = await h.get();
    expect(res.status).toBe(502);
    expect(((await res.json()) as { error: string }).error).toBe('Could not build the diagnostic file right now.');
  });

  it('needs a login', async () => {
    const h = await setup(() => new Response('zip'));
    expect((await h.cp.app.request(h.url)).status).toBe(401);
    expect(h.requests).toEqual([]);
  });
});
