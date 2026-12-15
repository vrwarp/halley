/**
 * Halley Help's trace on the control plane: the browser's request id is honoured and echoed on
 * every response with the server's clock, the flight recorder's kill switch reaches the app, and
 * live-connection message ids are logged.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { createControlPlane } from '../src/index.js';
import { logBrowserMessage } from '../src/ws-bridge.js';

const driver: WorkspaceDriver = {
  ensureRunning: async () => ({ runnerUrl: 'http://127.0.0.1:49999', astroUrl: 'http://127.0.0.1:49998', astroBase: '/', baseSha: 'abc1234' }),
  stop: async () => {},
  destroy: async () => {},
  duplicateWorkspace: async () => {},
  pushSessionBranch: async () => {},
  fetchIntoSession: async () => {},
};

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0)) await c();
  vi.restoreAllMocks();
});

async function makeCp(over: Record<string, unknown> = {}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-trace-'));
  const cp = createControlPlane({ ...loadConfig(), dataDir: tmp, ...over }, driver);
  cleanups.push(async () => {
    cp.dispose();
    cp.db.close();
    await fs.rm(tmp, { recursive: true, force: true });
  });
  return cp;
}

function captureLogs(): string[] {
  const lines: string[] = [];
  vi.spyOn(console, 'log').mockImplementation((l: unknown) => void lines.push(String(l)));
  vi.spyOn(console, 'error').mockImplementation((l: unknown) => void lines.push(String(l)));
  return lines;
}

describe('the browser end of the trace on the server', () => {
  it('honours the browser request id, logs it, and returns it with the server time', async () => {
    const cp = await makeCp();
    const lines = captureLogs();
    const before = Date.now();
    const res = await cp.app.request('/api/auth/me', { headers: { 'X-Request-Id': 'b-k7q2zx-12' } });
    expect(res.status).toBe(200);
    expect(res.headers.get('X-Request-Id')).toBe('b-k7q2zx-12');
    const serverTime = Number(res.headers.get('X-Halley-Time'));
    expect(serverTime).toBeGreaterThanOrEqual(before);
    expect(serverTime).toBeLessThanOrEqual(Date.now());
    const access = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.msg === 'http request');
    expect(access).toMatchObject({ requestId: 'b-k7q2zx-12', path: '/api/auth/me', status: 200 });
  });

  it('mints its own id when the incoming one is unsafe', async () => {
    const cp = await makeCp();
    captureLogs();
    const res = await cp.app.request('/api/auth/me', { headers: { 'X-Request-Id': 'not ok; <script>' } });
    expect(res.headers.get('X-Request-Id')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('tells the app whether the flight recorder may run (the admin kill switch)', async () => {
    captureLogs();
    const on = await makeCp();
    expect(((await (await on.app.request('/api/auth/me')).json()) as { helpRecorder: boolean }).helpRecorder).toBe(true);
    const off = await makeCp({ helpRecorderEnabled: false });
    expect(((await (await off.app.request('/api/auth/me')).json()) as { helpRecorder: boolean }).helpRecorder).toBe(false);
  });

  it('logs a live-connection message id and type, never its text', () => {
    const lines = captureLogs();
    logBrowserMessage('sess-1', JSON.stringify({ type: 'submit_input', msgId: 'm-k7q2zx-3', requestId: 'run-abc', text: 'Please add Ruth’s phone number' }));
    logBrowserMessage('sess-1', 'not json');
    const logged = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.code === 'WS_BROWSER_MESSAGE');
    expect(logged).toEqual([
      expect.objectContaining({ sessionId: 'sess-1', msgId: 'm-k7q2zx-3', requestId: 'm-k7q2zx-3', runId: 'run-abc', type: 'submit_input' }),
    ]);
    expect(lines.join('\n')).not.toContain('Ruth');
  });
});
