import fs from 'node:fs/promises';
import path from 'node:path';
import { serveStatic } from '@hono/node-server/serve-static';
import { ignore } from './log.js';
import { createPreviewProxy, previewHeadersMiddleware } from './proxy/preview-proxy.js';
import { type App, type ControlPlaneContext } from './control-plane-context.js';

/** Registers the preview proxy, the cookie-free preview fallback and the built web UI (registered last). */
export function register(app: App, ctx: ControlPlaneContext) {
  const { config, db, auth, driver } = ctx;
  // Preview Proxy (/p/<draft>~<key>/* + Service Worker /__halley_p/<draft>~<key>/* + Referer fallback).
  // Everything under /p/ authenticates by the key in its address alone, answers CORS preflight and
  // carries Access-Control-Allow-Origin: * and Referrer-Policy: same-origin.
  const previewProxy = createPreviewProxy(auth, db, driver);
  app.use('/p/*', previewHeadersMiddleware);
  app.use('/p', previewHeadersMiddleware);
  app.all('/p/:sessionId/*', previewProxy.handleHttp);
  app.all('/p/:sessionId', previewProxy.handleHttp);
  app.all('/__halley_p/:sessionId/*', previewProxy.handleServiceWorkerRewrite);
  app.all('/__halley_p/:sessionId', previewProxy.handleServiceWorkerRewrite);
  // The preview's inline-edit writes, made by the app with the session cookie (never by the preview)
  app.post('/api/sessions/:id/editor/:action', auth.requireAuth, previewProxy.handleEditorWrite);

  app.all('*', async (c, next) => {
    const p = c.req.path;
    if (
      p.startsWith('/api/') ||
      p.startsWith('/p/') ||
      p.startsWith('/__halley_p/') ||
      p.startsWith('/internal/') ||
      p === '/halley-preview-sw.js'
    ) {
      return next();
    }
    // A root-relative request from a preview page that the proxy's rewrite of HTML and CSS missed
    // (a stylesheet's url() it could not see, an address built in JavaScript): its Referer carries
    // `<draft>~<key>`, and the key is checked like any /p/ request. A Referer without a key (an old
    // keyless address) is not routed to any draft.
    const ref = c.req.header('referer') || '';
    const refMatch = ref.match(/\/(?:p|__halley_p)\/([^/?#]+)/);
    const previewSegment = refMatch?.[1] ?? '';
    if (previewSegment && /~|%7e/i.test(previewSegment)) {
      return previewProxy.handleHttpForSession(c, previewSegment);
    }
    const isEscapedDevModule =
      p.startsWith('/@vite/') ||
      p.startsWith('/@fs/') ||
      p.startsWith('/@id/') ||
      p.startsWith('/__astro') ||
      p.startsWith('/src/') ||
      p.startsWith('/node_modules/') ||
      p.startsWith('/_astro/');
    if (isEscapedDevModule || p.startsWith('/__editor/')) {
      // Never fall through to SPA index.html (text/html) for Vite/Astro dev module paths
      return c.notFound();
    }
    return next();
  });

  // Serve built React Web UI in production
  const webRoot = config.webDistDir;
  // PWA caching: the manifest must revalidate; hashed build assets are immutable; icons cache a day
  app.use('/*', async (c, next) => {
    await next();
    const p = c.req.path;
    if (p === '/manifest.webmanifest') {
      c.header('Cache-Control', 'no-cache');
      c.header('Content-Type', 'application/manifest+json; charset=utf-8');
    } else if (p.startsWith('/assets/')) {
      c.header('Cache-Control', 'public, max-age=31536000, immutable');
    } else if (
      p.startsWith('/icons/') ||
      p === '/favicon.ico' ||
      p === '/favicon.svg' ||
      p === '/apple-touch-icon.png'
    ) {
      c.header('Cache-Control', 'public, max-age=86400');
    }
  });
  app.use('/*', serveStatic({ root: webRoot }));
  app.get('*', async (c, next) => {
    if (
      c.req.path.startsWith('/api/') ||
      c.req.path.startsWith('/p/') ||
      c.req.path.startsWith('/__halley_p/') ||
      c.req.path.startsWith('/internal/')
    ) {
      return next();
    }
    // Never return index.html with text/html for missing static asset extensions
    if (/\.(?:js|mjs|ts|css|map|wasm|webp|png|jpg|jpeg|svg|ico|woff2?|webmanifest)$/i.test(c.req.path)) {
      return c.notFound();
    }
    try {
      const html = await fs.readFile(path.join(webRoot, 'index.html'), 'utf8');
      return c.html(html);
    } catch (err) {
      ignore(err, 'web UI index.html not found', { webRoot }, 'debug');
      return c.text('Halley Control Plane running. Start @halley/web dev server or build packages/web.', 200);
    }
  });
  return { previewProxy };
}
