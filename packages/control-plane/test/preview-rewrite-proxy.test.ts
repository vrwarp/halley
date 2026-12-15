import fs from 'node:fs/promises';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { createControlPlane } from '../src/index.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const PAGE = '<!doctype html><html><head><link rel="stylesheet" href="/site.css"></head>' +
  '<body><img src="/images/x.png" alt="x"><a href="https://example.org/">out</a>' +
  '<script>fetch("/api/x")</script></body></html>';

/**
 * The preview proxy rewrites root-relative addresses in HTML and CSS to the draft's keyed base
 * (docs/support-plan.md, "The same-origin preview"), so they load without the Service Worker.
 */
describe('preview proxy: root-relative addresses', () => {
  const cleanups: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) await fn();
  });

  async function setup(opts: { siteBase?: string } = {}) {
    const upstreamPaths: string[] = [];
    const acceptEncodings: string[] = [];
    const upstream = http.createServer((req, res) => {
      const url = req.url ?? '';
      upstreamPaths.push(url);
      acceptEncodings.push(String(req.headers['accept-encoding'] ?? ''));
      const sub = url.replace(/^\/p\/[^/]+/, '').replace(/^\/church(?=\/)/, '');
      if (sub.startsWith('/images/')) {
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Content-Length', String(PNG.length));
        res.end(PNG);
      } else if (sub === '/site.css') {
        res.setHeader('Content-Type', 'text/css; charset=utf-8');
        res.end('body{background:url(/bg.png)}@import "/more.css";a{b:url(https://x.org/y.png)}');
      } else if (sub === '/gzip/') {
        const body = zlib.gzipSync(Buffer.from(PAGE));
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Content-Encoding', 'gzip');
        res.setHeader('Content-Length', String(body.length));
        res.end(body);
      } else if (sub === '/br.css') {
        const body = zlib.brotliCompressSync(Buffer.from('a{b:url("/c.png")}'));
        res.setHeader('Content-Type', 'text/css');
        res.setHeader('Content-Encoding', 'br');
        res.end(body);
      } else if (sub === '/gzip.png') {
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Content-Encoding', 'gzip');
        res.end(zlib.gzipSync(PNG));
      } else if (sub === '/cached.png') {
        res.statusCode = 304;
        res.setHeader('ETag', '"abc"');
        res.end();
      } else if (sub === '/old') {
        res.statusCode = 301;
        res.setHeader('Location', '/new/');
        res.end();
      } else if (sub === '/away') {
        res.statusCode = 302;
        res.setHeader('Location', 'https://example.org/');
        res.end();
      } else if (sub === '/app.js') {
        res.setHeader('Content-Type', 'text/javascript');
        res.end('const img = "<img src=\'/x.png\'>"; import("/src/y.js");');
      } else {
        res.setHeader('Content-Type', 'text/html; charset=utf-8');
        res.setHeader('Content-Length', String(Buffer.byteLength(PAGE)));
        res.end(PAGE);
      }
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
    const upstreamUrl = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-preview-rewrite-'));
    const ep = { runnerUrl: upstreamUrl, astroUrl: upstreamUrl, astroBase: opts.siteBase ?? '/', baseSha: 'abc1234' };
    const driver: WorkspaceDriver = {
      ensureRunning: async () => ep,
      restart: async () => ep,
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
    const login = await cp.app.request('/api/auth/dev-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'editor@x.test', name: 'editor' }),
    });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const created = await cp.app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ title: 'Easter' }),
    });
    const dto = ((await created.json()) as { session: { id: string; previewKey: string } }).session;
    return { cp, base: `/p/${dto.id}~${dto.previewKey}`, upstreamPaths, acceptEncodings };
  }

  it('a page’s root-relative image comes back at the keyed address, and that address serves the image', async () => {
    const { cp, base, upstreamPaths, acceptEncodings } = await setup();
    const page = await cp.app.request(`${base}/`, { headers: { Accept: 'text/html', 'Accept-Encoding': 'gzip, br' } });
    expect(page.status).toBe(200);
    expect(page.headers.get('content-length')).toBeNull();
    const body = await page.text();
    expect(body).toContain(`<img src="${base}/images/x.png" alt="x">`);
    expect(body).toContain(`<link rel="stylesheet" href="${base}/site.css">`);
    expect(body).toContain('<a href="https://example.org/">out</a>');
    expect(body).toContain('<script>fetch("/api/x")</script>');
    expect(acceptEncodings[0]).toBe('identity');

    const img = await cp.app.request(`${base}/images/x.png`);
    expect(img.status).toBe(200);
    expect(img.headers.get('content-type')).toBe('image/png');
    expect(Buffer.from(await img.arrayBuffer())).toEqual(PNG);
    expect(upstreamPaths).toEqual([`${base}/`, `${base}/images/x.png`]);
  });

  it('a site with its own base gets the keyed base and its own base, like the Referer routing', async () => {
    const { cp, base, upstreamPaths } = await setup({ siteBase: '/church' });
    const page = await cp.app.request(`${base}/church/`, { headers: { Accept: 'text/html' } });
    expect(await page.text()).toContain(`<img src="${base}/church/images/x.png" alt="x">`);
    const img = await cp.app.request(`${base}/church/images/x.png`);
    expect(Buffer.from(await img.arrayBuffer())).toEqual(PNG);
    // The same image asked for at the app's address, routed by its Referer, reaches the same place
    await cp.app.request('/images/x.png', { headers: { Referer: `http://localhost${base}/church/` } });
    expect(upstreamPaths).toEqual([`${base}/church/`, `${base}/church/images/x.png`, `${base}/church/images/x.png`]);
  });

  it('rewrites stylesheets, including one routed by its Referer', async () => {
    const { cp, base } = await setup();
    const css = await cp.app.request(`${base}/site.css`);
    expect(await css.text()).toBe(`body{background:url(${base}/bg.png)}@import "${base}/more.css";a{b:url(https://x.org/y.png)}`);
    const routed = await cp.app.request('/site.css', { headers: { Referer: `http://localhost${base}/about/` } });
    expect(routed.status).toBe(200);
    expect(await routed.text()).toContain(`url(${base}/bg.png)`);
  });

  it('decodes a compressed upstream before rewriting, and any compressed body it passes on', async () => {
    const { cp, base } = await setup();
    const page = await cp.app.request(`${base}/gzip/`, { headers: { Accept: 'text/html' } });
    expect(page.headers.get('content-encoding')).toBeNull();
    expect(page.headers.get('content-length')).toBeNull();
    expect(await page.text()).toContain(`<img src="${base}/images/x.png" alt="x">`);

    const br = await cp.app.request(`${base}/br.css`);
    expect(br.headers.get('content-encoding')).toBeNull();
    expect(await br.text()).toBe(`a{b:url("${base}/c.png")}`);

    const png = await cp.app.request(`${base}/gzip.png`);
    expect(png.headers.get('content-encoding')).toBeNull();
    expect(Buffer.from(await png.arrayBuffer())).toEqual(PNG);
  });

  it('rewrites a root-relative Location and leaves an absolute one', async () => {
    const { cp, base } = await setup();
    const moved = await cp.app.request(`${base}/old`);
    expect(moved.status).toBe(301);
    expect(moved.headers.get('location')).toBe(`${base}/new/`);
    const away = await cp.app.request(`${base}/away`);
    expect(away.headers.get('location')).toBe('https://example.org/');
  });

  it('passes a 304 on without a body', async () => {
    const { cp, base } = await setup();
    const res = await cp.app.request(`${base}/cached.png`, { headers: { 'If-None-Match': '"abc"' } });
    expect(res.status).toBe(304);
    expect(res.headers.get('etag')).toBe('"abc"');
    expect(res.body).toBeNull();
  });

  it('never rewrites JavaScript', async () => {
    const { cp, base } = await setup();
    const js = await cp.app.request(`${base}/app.js`);
    expect(await js.text()).toBe('const img = "<img src=\'/x.png\'>"; import("/src/y.js");');
  });
});
