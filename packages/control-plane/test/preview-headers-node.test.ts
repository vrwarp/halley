import type { AddressInfo } from 'node:net';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PREVIEW_SANDBOX_CSP, previewHeadersMiddleware } from '../src/proxy/preview-proxy.js';

/**
 * Through the real Node server adapter (not `app.request`): it rebuilds a string-bodied response
 * from its original init, which once dropped the preview headers from the expired page, the
 * starting page and JSON errors. Without the sandbox header the expired page opened in its own
 * tab ran at the app's origin, and without CORS the sandboxed starting page could not poll.
 */
describe('preview headers survive the Node server adapter', () => {
  let server: ReturnType<typeof serve>;
  let base = '';
  beforeAll(async () => {
    const app = new Hono();
    app.use('/p/*', previewHeadersMiddleware);
    app.get('/p/html', () => new Response('<p>expired</p>', { status: 404, headers: { 'content-type': 'text/html' } }));
    app.get('/p/json', (c) => c.json({ error: 'Preview server is starting' }, 503));
    app.get('/p/stream', () => new Response(new Blob(['x']).stream(), { status: 200 }));
    await new Promise<void>((resolve) => {
      server = serve({ fetch: app.fetch, port: 0, hostname: '127.0.0.1' }, () => resolve());
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it.each(['/p/html', '/p/json', '/p/stream'])('%s carries the sandbox, CORS and the Referrer-Policy', async (p) => {
    const res = await fetch(`${base}${p}`);
    expect(res.headers.get('content-security-policy')).toBe(PREVIEW_SANDBOX_CSP);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    expect(res.headers.get('referrer-policy')).toBe('same-origin');
    await res.text();
  });
});
