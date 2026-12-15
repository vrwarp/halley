import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { AuthService } from '../src/auth/google.js';
import type { ControlPlaneDb } from '../src/db.js';
import type { WorkspaceDriver, WorkspaceEndpoint } from '../src/drivers/workspace-driver.js';
import { createPreviewProxy, STARTING_STATUS_HTML } from '../src/proxy/preview-proxy.js';

/**
 * Regression: opening a published (read-only) session whose workspace container was reaped left
 * the preview iframe blank until a manual refresh, because the proxy held the navigation open
 * for the whole cold boot. It must answer quickly with the self-reloading starting page instead.
 */
describe('preview proxy cold boot', () => {
  function setup(ensureRunning: WorkspaceDriver['ensureRunning']) {
    const session = { id: 'sess_pub', status: 'published', owner_user_id: 'u1', preview_key: 'k'.repeat(22) };
    const auth = { getUserFromContext: () => ({ id: 'u1', isAdmin: false }) } as unknown as AuthService;
    const db = {
      getSession: (id: string) => (id === session.id ? session : null),
      touchSessionActivity: () => {},
    } as unknown as ControlPlaneDb;
    const driver = { ensureRunning } as unknown as WorkspaceDriver;
    const proxy = createPreviewProxy(auth, db, driver, { coldBootResponseWaitMs: 50 });
    const app = new Hono();
    app.all('/p/:sessionId/*', proxy.handleHttp);
    return { app, session };
  }

  it('serves the starting page for a page load while the workspace is still booting', async () => {
    let calls = 0;
    const { app, session } = setup(() => {
      calls += 1;
      return new Promise<WorkspaceEndpoint>(() => {}); // never finishes within the test
    });
    const started = Date.now();
    const res = await app.request(`/p/${session.id}~${session.preview_key}/site/`, { headers: { Accept: 'text/html' } });
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(res.status).toBe(503);
    expect(await res.text()).toBe(STARTING_STATUS_HTML);
    expect(calls).toBe(1);

    // The starting page's health poll also gets a quick retryable answer instead of hanging.
    const health = await app.request(`/p/${session.id}~${session.preview_key}/__editor/health`, {
      headers: { Accept: 'application/json' },
    });
    expect(health.status).toBe(503);
    expect(await health.json()).toMatchObject({ retryable: true });
  });

  it('still proxies normally when the workspace comes up within the wait', async () => {
    const { app, session } = setup(async () => ({
      runnerUrl: 'http://127.0.0.1:1',
      astroUrl: 'http://127.0.0.1:1', // closed port: proves we got past ensureRunning to the upstream fetch
      astroBase: '/',
      baseSha: 'abc',
    }));
    const res = await app.request(`/p/${session.id}~${session.preview_key}/__editor/health`, {
      headers: { Accept: 'application/json' },
    });
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'Preview upstream temporarily unavailable' });
  });
});
