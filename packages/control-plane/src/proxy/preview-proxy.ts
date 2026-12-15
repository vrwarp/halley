import crypto from 'node:crypto';
import http from 'node:http';
import { pipeline, Readable, type Transform } from 'node:stream';
import zlib from 'node:zlib';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import type { Context, MiddlewareHandler } from 'hono';
import {
  PREVIEW_EDITOR_ACTIONS,
  PREVIEW_SANDBOX_FLAGS,
  parsePreviewSegment,
  previewBasePath,
  type UserDto,
} from '@halley/shared';
import { safeEqualToken } from '@halley/shared/auth';
import type { AuthService } from '../auth/google.js';
import {
  canSteerSession,
  canViewSession,
  isProposalLockedForUser,
  type ControlPlaneDb,
  type SessionRecord,
} from '../db.js';
import { WorkspaceCrashLoopError, type WorkspaceDriver } from '../drivers/workspace-driver.js';
import { ignore, log } from '../log.js';
import { isAppOrigin } from '../origin-guard.js';
import {
  createRewriteStream,
  rewriteKindFor,
  rewriteLocationHeader,
  rewriteRootRelativeUrl,
  type PreviewRebase,
} from './preview-rewrite.js';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Shared by the starting and crash pages, which have no editor bridge: they talk to the editor app
 * by messages only, accept messages only from the window that embeds them, and ask the app to
 * restart the workspace (the app calls the restart route for the draft it has open).
 */
const PREVIEW_PAGE_MESSAGING_JS = `
    var inApp = window.parent !== window;
    function sendStatus(state) {
      if (inApp) window.parent.postMessage({ type: 'halley:status', state: state }, '*');
    }
    var appListeners = [];
    function onAppMessage(fn) { appListeners.push(fn); }
    window.addEventListener('message', function (e) {
      if (!inApp || e.source !== window.parent || !e.data || typeof e.data !== 'object') return;
      for (var i = 0; i < appListeners.length; i++) appListeners[i](e.data);
    });
    function requestRestart(done) {
      var id = 'restart-' + Date.now() + '-' + Math.random().toString(36).slice(2);
      var finished = false;
      function finish() { if (!finished) { finished = true; done(); } }
      onAppMessage(function (msg) {
        if (msg.type === 'halley:response' && msg.id === id) finish();
      });
      window.parent.postMessage({ type: 'halley:request', id: id, action: 'restart' }, '*');
      setTimeout(finish, 15000);
    }
`;

/** The base of a draft's preview: `/p/<id>~<key>` (internal callers that go straight to Astro use it too). */
export function sessionPreviewBase(session: Pick<SessionRecord, 'id' | 'preview_key'>): string {
  return previewBasePath(session.id, session.preview_key);
}

export const PREVIEW_EXPIRED_MESSAGE = 'This preview has expired. Open the draft again.';

const PREVIEW_EXPIRED_HTML = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Preview expired</title>
  <style>
    body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background:#FAF9F7; color:#57534E; display:flex; align-items:center; justify-content:center; height:100vh; padding:24px; box-sizing:border-box; font-size:14px; }
  </style>
</head>
<body><p>${PREVIEW_EXPIRED_MESSAGE}</p></body>
</html>`;

/** What a wrong, old or missing preview key gets (pages, assets and the editor's reads alike). */
function previewExpiredResponse(): Response {
  return new Response(PREVIEW_EXPIRED_HTML, {
    status: 404,
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/** The sandbox every response the preview can receive carries (the frame's own, as a header). */
export const PREVIEW_SANDBOX_CSP = `sandbox ${PREVIEW_SANDBOX_FLAGS}`;

/**
 * Headers on every preview response: anyone may read it cross-origin, never with credentials
 * (nothing under /p/ is secret beyond the key in its address); the address, key included, is never
 * sent to other sites as a Referer; and the page is sandboxed wherever it is opened (in the app's
 * frame or in its own tab), so its scripts never run with the app's origin.
 */
const PREVIEW_RESPONSE_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': PREVIEW_SANDBOX_CSP,
};

export function withPreviewHeaders(res: Response): Response {
  // Always a new Response with its own headers: setting headers on the one passed in is lost when
  // the server adapter rebuilds a string-bodied response from its original init (the expired page,
  // the starting page, JSON errors), and a Response passed through from fetch is immutable.
  const headers = new Headers(res.headers);
  for (const [k, v] of Object.entries(PREVIEW_RESPONSE_HEADERS)) headers.set(k, v);
  headers.delete('Access-Control-Allow-Credentials');
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}

/**
 * Middleware for `/p/*`: answers CORS preflight for the editor's JSON reads and puts the preview
 * headers on every response, whatever produced it.
 */
export const previewHeadersMiddleware: MiddlewareHandler = async (c, next) => {
  if (c.req.method === 'OPTIONS') {
    return withPreviewHeaders(
      new Response(null, {
        status: 204,
        headers: {
          'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
          'Access-Control-Allow-Headers': 'Accept, Content-Type',
          'Access-Control-Max-Age': '600',
        },
      }),
    );
  }
  await next();
  c.res = withPreviewHeaders(c.res);
};

function crashLoopHtml(err: WorkspaceCrashLoopError): string {
  const title = err.oom
    ? 'Workspace ran out of memory'
    : 'Workspace paused after repeated crashes';
  const detail = escapeHtml(err.lastError || err.message);
  return `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background:#FAF9F7; color:#1C1917; display:flex; align-items:center; justify-content:center; height:100vh; padding:24px; box-sizing:border-box; }
    .card { text-align:center; padding:32px; max-width:420px; background:#fff; border:1px solid #FECACA; border-radius:16px; }
    h1 { font-size:16px; font-weight:600; margin:0 0 8px; color:#991B1B; }
    p { font-size:13px; color:#57534E; margin:0 0 14px; line-height:1.5; }
    pre { text-align:left; font-size:11px; background:#FEF2F2; color:#991B1B; border:1px solid #FECACA; border-radius:10px; padding:10px; max-height:120px; overflow:auto; white-space:pre-wrap; margin:0 0 16px; }
    button { background:#1C1917; color:#fff; border:0; border-radius:10px; padding:9px 16px; font-size:13px; font-weight:600; cursor:pointer; }
    button:disabled { opacity:0.6; cursor:default; }
  </style>
</head>
<body>
  <div class="card">
    <h1>${escapeHtml(title)}</h1>
    <p>Auto-restart is paused to prevent a crash loop. Your saved edits are safe.</p>
    <pre>${detail}</pre>
    <button id="restartBtn" type="button">Restart workspace</button>
  </div>
  <script>
${PREVIEW_PAGE_MESSAGING_JS}
    sendStatus('crashed');
    onAppMessage(function (msg) {
      if (msg.type === 'halley:reload') location.reload();
    });
    var restartBtn = document.getElementById('restartBtn');
    if (!inApp) {
      var hint = document.createElement('p');
      hint.textContent = 'Open the draft to restart it.';
      restartBtn.replaceWith(hint);
    }
    restartBtn.addEventListener('click', function () {
      restartBtn.disabled = true;
      restartBtn.textContent = 'Restarting…';
      requestRestart(function () { setTimeout(function () { location.reload(); }, 1500); });
    });
  </script>
</body>
</html>`;
}

export const STARTING_STATUS_HTML = `<!doctype html>
<html>
<head>
  <meta charset="utf-8" />
  <title>Preview starting…</title>
  <style>
    body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      background:#FAF9F7; color:#57534E; display:flex; align-items:center; justify-content:center; height:100vh; padding:24px; box-sizing:border-box; font-size:14px; }
    .card { text-align:center; padding:28px; max-width:420px; background:#fff; border:1px solid #FECACA; border-radius:16px; color:#1C1917; }
    .card h1 { font-size:15px; font-weight:600; margin:0 0 8px; color:#991B1B; }
    .card p { font-size:13px; color:#57534E; margin:0 0 12px; line-height:1.5; }
    .card pre { text-align:left; font-size:11px; background:#FEF2F2; color:#991B1B; border:1px solid #FECACA; border-radius:10px; padding:10px; max-height:120px; overflow:auto; white-space:pre-wrap; margin:0 0 14px; }
    .card button { background:#1C1917; color:#fff; border:0; border-radius:10px; padding:9px 16px; font-size:13px; font-weight:600; cursor:pointer; }
    .card button:disabled { opacity:0.6; cursor:default; }
  </style>
</head>
<body>
  <div id="statusRoot">Preview server is starting…</div>
  <script>
    (function () {
${PREVIEW_PAGE_MESSAGING_JS}
      var reloading = false;
      var halted = false;
      function triggerReload() {
        if (reloading) return;
        reloading = true;
        location.reload();
      }
      sendStatus('starting');
      onAppMessage(function (msg) {
        if (msg.type === 'halley:reload') triggerReload();
      });
      var m = location.pathname.match(/^\\/p\\/([^/]+)(?:\\/|$)/);
      var sid = m ? m[1] : null;
      var healthUrl = sid ? '/p/' + sid + '/__editor/health' : null;
      function renderCrashed(logs) {
        halted = true;
        sendStatus('crashed');
        var root = document.getElementById('statusRoot');
        if (!root) return;
        root.innerHTML = '';
        var card = document.createElement('div');
        card.className = 'card';
        var h1 = document.createElement('h1');
        h1.textContent = 'Preview server stopped after an error';
        var p = document.createElement('p');
        p.textContent = 'Your saved edits are safe. Restart the preview workspace or ask Halley to check the recent change.';
        card.appendChild(h1);
        card.appendChild(p);
        if (Array.isArray(logs) && logs.length > 0) {
          var pre = document.createElement('pre');
          pre.textContent = logs.join('\\n');
          card.appendChild(pre);
        }
        if (sid && inApp) {
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = 'Restart preview';
          btn.addEventListener('click', function () {
            btn.disabled = true;
            btn.textContent = 'Restarting…';
            requestRestart(function () { setTimeout(triggerReload, 1500); });
          });
          card.appendChild(btn);
        } else if (sid) {
          var hint = document.createElement('p');
          hint.textContent = 'Open the draft to restart it.';
          card.appendChild(hint);
        }
        root.appendChild(card);
      }
      var attempts = 0;
      var delay = 1200;
      function poll() {
        if (reloading || halted || attempts >= 40) return;
        attempts += 1;
        var checkReady = healthUrl
          ? fetch(healthUrl, { cache: 'no-store', headers: { Accept: 'application/json' } })
              .then(function (r) { return r.ok ? r.json() : null; })
              .then(function (d) {
                if (d && d.astroState === 'crashed') {
                  renderCrashed(d.logs);
                  return false;
                }
                return Boolean(d && d.astroReady);
              })
          : Promise.resolve(true);
        checkReady
          .then(function (ready) {
            if (!ready || halted) return false;
            return fetch(location.href, { method: 'HEAD', cache: 'no-store' }).then(function (r) {
              return r.status < 500;
            });
          })
          .then(function (canReload) {
            if (halted) return;
            if (canReload) {
              try {
                var now = Date.now();
                var prev = Number(sessionStorage.getItem('__halley_starting_reload_at') || '0');
                if (now - prev < 2000) {
                  setTimeout(triggerReload, 2000 - (now - prev));
                  return;
                }
                sessionStorage.setItem('__halley_starting_reload_at', String(now));
              } catch (err) {
                console.debug('[halley-preview] sessionStorage unavailable', err);
              }
              triggerReload();
              return;
            }
            delay = Math.min(5000, Math.round(delay * 1.25));
            setTimeout(poll, delay);
          })
          .catch(function (err) {
            console.debug('[halley-preview] still starting', err);
            if (!halted) {
              delay = Math.min(5000, Math.round(delay * 1.25));
              setTimeout(poll, delay);
            }
          });
      }
      setTimeout(poll, delay);
    })();
  </script>
</body>
</html>`;

const ASTRO_TOOLBAR_STUB_JS = 'export default {};\nexport const loadDevToolbarApps = async () => [];\n';

/**
 * Halley's root-scoped Service Worker, served at `/halley-preview-sw.js` with
 * `Service-Worker-Allowed: /` (the address keeps its old name so installed workers update in place).
 *
 * It is the PWA app shell only: it precaches icons, the manifest and `/offline.html`, caches
 * Halley's own hashed `/assets/*` bundles, serves the offline page on offline top-level
 * navigations of the app, and supports non-disruptive `SKIP_WAITING` updates.
 *
 * It must never control or route preview pages again. It runs with the app's origin, so anything
 * it fetches on a preview page's behalf is sent as the app, with the person's cookie: that would
 * undo the preview's sandbox and let a site's scripts act as the person viewing it. Preview
 * requests (`/p/…`) and everything outside the app shell go to the network untouched.
 */
export const HALLEY_PREVIEW_SW_JS = `
// Generation 2: the app shell only (generation 1 also routed preview requests; that is gone)
const SW_GENERATION = 2;
const SW_VERSION = '__HALLEY_SW_VERSION__';
const CACHE_NAME = 'halley-shell-' + SW_GENERATION + '-' + SW_VERSION;
const OFFLINE_URL = '/offline.html';
// The improved UI lives under /next/ with its own bundle; this one worker serves both addresses
const NEXT_PREFIX = '/next/';
const NEXT_OFFLINE_URL = '/next/offline.html';
const PRECACHE_URLS = [
  OFFLINE_URL,
  '/manifest.webmanifest',
  '/favicon.svg',
  '/favicon.ico',
  '/apple-touch-icon.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        cache.addAll(PRECACHE_URLS).then(() =>
          // Best effort: without an improved build /next/ redirects to the root address
          fetch(NEXT_OFFLINE_URL, { credentials: 'same-origin' })
            .then((res) => (res.ok && !res.redirected ? cache.put(NEXT_OFFLINE_URL, res) : undefined))
            .catch((err) => console.debug('[halley-sw] no improved offline page to precache', err)),
        ),
      )
      .catch((err) => {
        // Non-fatal: SW still installs cleanly even if an optional precache item fails
        console.warn('[halley-sw] precaching app-shell assets failed', err);
      })
      .then(() => {
        // Activate immediately on first install; on upgrades when an active worker already
        // controls clients, wait for SKIP_WAITING (the app's update prompt).
        if (!self.registration.active) {
          return self.skipWaiting();
        }
      }),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith('halley-shell-') && key !== CACHE_NAME)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

/** Addresses that are never the app shell: the preview, the API, and the server's own routes. */
function isOutsideAppShell(pathname) {
  return (
    pathname === '/halley-preview-sw.js' ||
    pathname.startsWith('/p/') ||
    pathname === '/p' ||
    pathname.startsWith('/api/') ||
    pathname.startsWith('/internal/') ||
    pathname.startsWith('/ws/') ||
    pathname.startsWith('/__editor/')
  );
}

/** A request a preview page made (a sandboxed one sends no Referer; its requests are under /p/). */
function isFromPreview(req) {
  try {
    return Boolean(req.referrer) && new URL(req.referrer).pathname.startsWith('/p/');
  } catch (err) {
    if (!(err instanceof TypeError)) throw err; // only an unparseable referrer is expected here
    return true;
  }
}

function isPwaIconOrManifest(rawPathname) {
  const pathname = rawPathname.startsWith(NEXT_PREFIX) ? rawPathname.slice(NEXT_PREFIX.length - 1) : rawPathname;
  return (
    pathname.startsWith('/icons/') ||
    pathname === '/favicon.svg' ||
    pathname === '/favicon.ico' ||
    pathname === '/apple-touch-icon.png' ||
    pathname === '/manifest.webmanifest'
  );
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' && req.method !== 'HEAD') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // Never answer for a preview page: the network serves it with its own (opaque) origin
  if (isOutsideAppShell(url.pathname) || isFromPreview(req)) return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(async () => {
        const nextCached = url.pathname.startsWith(NEXT_PREFIX) ? await caches.match(NEXT_OFFLINE_URL) : null;
        const cached = nextCached || (await caches.match(OFFLINE_URL));
        return (
          cached ||
          new Response('Offline — please reconnect and reload.', {
            status: 503,
            headers: { 'Content-Type': 'text/plain; charset=utf-8' },
          })
        );
      }),
    );
    return;
  }

  if (req.method !== 'GET') return;

  // Halley's own hashed bundles: cache first
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith(NEXT_PREFIX + 'assets/')) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(req);
        if (cached) return cached;
        const response = await fetch(req);
        if (response.ok && response.type === 'basic') {
          cache.put(req, response.clone());
        }
        return response;
      })(),
    );
    return;
  }

  if (isPwaIconOrManifest(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(req);
        const networkPromise = fetch(req)
          .then((response) => {
            if (response.ok && response.type === 'basic') {
              cache.put(req, response.clone());
            }
            return response;
          })
          .catch(() => cached);
        return cached || (await networkPromise) || Response.error();
      })(),
    );
  }
  // Anything else goes to the network untouched
});
`.trimStart();

export const HALLEY_SW_VERSION_PLACEHOLDER = '__HALLEY_SW_VERSION__';

/**
 * The Service Worker script as served: the version placeholder is replaced with a hash of the SW
 * source plus the built web `index.html`, so each web deploy rolls the app-shell cache. Every route
 * that serves the SW must go through this (never serve HALLEY_PREVIEW_SW_JS raw).
 *
 * `nextIndexHtml` is the `index.html` of the improved UI's bundle under `/next/` ('' when there is
 * none): a new improved build rolls the cache as well.
 */
export function renderHalleyServiceWorker(indexHtml: string, nextIndexHtml = ''): string {
  const swVersion = crypto
    .createHash('sha256')
    .update(HALLEY_PREVIEW_SW_JS)
    .update(indexHtml)
    .update(nextIndexHtml)
    .digest('hex')
    .slice(0, 12);
  return HALLEY_PREVIEW_SW_JS.split(HALLEY_SW_VERSION_PLACEHOLDER).join(swVersion);
}

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

const MUTATING_EDITOR_ENDPOINTS = new Set<string>(PREVIEW_EDITOR_ACTIONS.map((a) => `/__editor/${a}`));

/**
 * Why `user` may not make inline edits to this draft (null when they may): the checks every
 * preview write passes before it reaches the workspace runner.
 */
export function previewWriteRefusal(
  session: Pick<
    SessionRecord,
    'kind' | 'status' | 'owner_user_id' | 'original_owner_user_id' | 'proposal_status' | 'owner_role'
  >,
  user: UserDto,
): { error: string; status: 403 | 409 } | null {
  if (isProposalLockedForUser(session, user)) {
    return { error: 'Withdraw your proposal to make more edits.', status: 409 };
  }
  if (
    session.kind === 'browse' ||
    !canSteerSession(session, user) ||
    session.status === 'published' ||
    session.status === 'merged'
  ) {
    return { error: 'Read-only preview', status: 403 };
  }
  return null;
}

function isEditorRunnerEndpoint(pathname: string): string | null {
  for (const suffix of [
    '/__editor/health',
    '/__editor/routes',
    '/__editor/images',
    '/__editor/styles',
    '/__editor/inspect',
    '/__editor/patch',
    '/__editor/mutate',
    '/__editor/upload-image',
    '/__editor/undo',
    '/__editor/redo',
  ]) {
    if (pathname === suffix || pathname.endsWith(suffix)) {
      return suffix;
    }
  }
  return null;
}

export function isAllowedWsOrigin(req: http.IncomingMessage, publicUrl?: string): boolean {
  const origin = req.headers.origin;
  if (!origin) return true; // Non-browser WS clients or same-origin without Origin
  return isAppOrigin(
    origin,
    { host: req.headers.host, forwardedHost: req.headers['x-forwarded-host']?.toString() },
    publicUrl,
  );
}

/**
 * Marks a request handler that reaches the preview proxy. Every route registered with one is a way
 * into the preview, and J28's table (`tests/preview-ways-in.ts`) must have a row for it: a unit test
 * walks the app's routes and fails on a marked route without a row.
 */
export const PREVIEW_PROXY_ENTRY = Symbol.for('halley.previewProxyEntry');

export function markPreviewProxyEntry<T extends (...args: never[]) => unknown>(handler: T, label: string): T {
  (handler as unknown as Record<symbol, string>)[PREVIEW_PROXY_ENTRY] = label;
  return handler;
}

/**
 * A request for a page: what the browser would show at the address it asked for (a top-level page
 * or a frame). `Accept: text/html` stands in for browsers that send no `Sec-Fetch-Dest`.
 */
export function isDocumentRequest(c: Context): boolean {
  const dest = (c.req.header('sec-fetch-dest') || '').toLowerCase();
  if (dest) return dest === 'document' || dest === 'iframe' || dest === 'frame';
  return (c.req.header('accept') || '').includes('text/html');
}

const NULL_BODY_STATUSES = new Set([101, 204, 205, 304]);

/** A decoder for an upstream `Content-Encoding`, or null for one this proxy cannot decode. */
function decoderFor(encoding: string): Transform | null {
  switch (encoding) {
    case 'gzip':
    case 'x-gzip':
      return zlib.createGunzip();
    case 'deflate':
      return zlib.createInflate();
    case 'br':
      return zlib.createBrotliDecompress();
    default:
      return null;
  }
}

/**
 * The body the browser gets for an upstream preview response. A compressed body is decoded (the
 * proxy asks for identity, but does not rely on it) unless its encoding is unknown, in which case
 * it passes through with its `Content-Encoding`. HTML and CSS then have their root-relative
 * addresses rewritten to the keyed base as they stream (`preview-rewrite.ts`). `Content-Length`
 * is never copied, since a rewritten body is longer: the response is sent chunked.
 */
function previewResponseBody(
  upstream: http.IncomingMessage,
  opts: { method: string; rebase: PreviewRebase | null; sessionId: string },
): { stream: Readable | null; keptEncoding: boolean } {
  const status = upstream.statusCode ?? 200;
  if (NULL_BODY_STATUSES.has(status)) {
    // A Response with one of these statuses must have no body (a 304 revalidating a cached image)
    upstream.resume();
    return { stream: null, keptEncoding: false };
  }
  if (opts.method === 'HEAD') return { stream: upstream, keptEncoding: false };
  const encoding = String(upstream.headers['content-encoding'] ?? '').trim().toLowerCase();
  const stages: Transform[] = [];
  if (encoding && encoding !== 'identity') {
    const decoder = decoderFor(encoding);
    if (!decoder) return { stream: upstream, keptEncoding: true };
    stages.push(decoder);
  }
  const kind = opts.rebase ? rewriteKindFor(upstream.headers['content-type']) : null;
  if (kind && opts.rebase) {
    stages.push(
      createRewriteStream(kind, opts.rebase, (overflowed) => {
        if (overflowed > 0) {
          log('debug', 'preview proxy: tags too long to rewrite passed through as they are', {
            sessionId: opts.sessionId,
            overflowed,
          });
        }
      }),
    );
  }
  if (stages.length === 0) return { stream: upstream, keptEncoding: false };
  const last = stages[stages.length - 1]!;
  pipeline([upstream, ...stages], (err) => {
    if (err) ignore(err, 'preview proxy: response body stream ended early', { sessionId: opts.sessionId }, 'debug');
  });
  return { stream: last, keptEncoding: false };
}

/** Thrown internally when a cold workspace is still booting after the short response wait. */
class PreviewStillStartingError extends Error {
  constructor() {
    super('Preview workspace is still starting');
  }
}

/** How long a page load waits for a cold workspace before getting the starting page instead. */
export const COLD_BOOT_RESPONSE_WAIT_MS = 4_000;

export function createPreviewProxy(
  auth: AuthService,
  db: ControlPlaneDb,
  driver: WorkspaceDriver,
  opts: { coldBootResponseWaitMs?: number } = {},
) {
  const coldBootResponseWaitMs = opts.coldBootResponseWaitMs ?? COLD_BOOT_RESPONSE_WAIT_MS;
  /**
   * The draft a preview request is for. Reads (`/p/<id>~<key>/…` and the `Referer` routing)
   * authenticate by the key in the address alone and never look at the session cookie; only the
   * app's editor writes (`/api/sessions/:id/editor/*`) use the cookie.
   */
  const resolvePreviewSession = (
    c: Context,
    target: string,
    opts?: { editorWrite?: string },
  ): { session: SessionRecord; user: UserDto | null } | Response => {
    if (opts?.editorWrite) {
      const user = auth.getUserFromContext(c);
      if (!user) return c.json({ error: 'Unauthorized' }, 401);
      const session = db.getSession(target);
      if (!session || !canViewSession(session, user)) return c.json({ error: 'Not found' }, 404);
      // Not owner/staff, browse-only, locked for review, or published/merged
      const refusal = previewWriteRefusal(session, user);
      if (refusal) return c.json({ error: refusal.error }, refusal.status);
      return { session, user };
    }
    const parsed = parsePreviewSegment(target);
    const session = parsed ? db.getSession(parsed.draftId) : null;
    if (!parsed || !session || !safeEqualToken(parsed.key, session.preview_key)) return previewExpiredResponse();
    return { session, user: null };
  };

  const proxyHttpRequest = async (
    c: Context,
    target: string,
    opts?: { escapedRootSubPath?: string; editorWrite?: string },
  ) => {
    const resolved = resolvePreviewSession(c, target, opts);
    if (resolved instanceof Response) return resolved;
    const { session } = resolved;
    const sessionId = session.id;

    const incomingUrl = new URL(c.req.url);
    const effectivePathname = opts?.escapedRootSubPath ?? incomingUrl.pathname;

    if (
      c.req.method === 'GET' &&
      (effectivePathname.endsWith('/dev-toolbar/entrypoint.js') ||
        effectivePathname.includes('__x00__astro:toolbar:internal'))
    ) {
      return new Response(ASTRO_TOOLBAR_STUB_JS, {
        status: 200,
        headers: {
          'content-type': 'application/javascript; charset=utf-8',
          'cache-control': 'no-store',
        },
      });
    }

    const editorAction = opts?.editorWrite ?? isEditorRunnerEndpoint(effectivePathname);

    if (!opts?.editorWrite && editorAction && MUTATING_EDITOR_ENDPOINTS.has(editorAction)) {
      // The preview's own routes are read-only: its writes go through the app
      // (`POST /api/sessions/:id/editor/<action>`), never straight from the preview.
      return c.json({ error: 'Editor changes are saved through the app' }, 405);
    }

    // A cold workspace (e.g. a published/merged archive whose container was reaped, or an
    // LRU-evicted draft) can take a minute or more to boot. Holding a top-level navigation open
    // that long leaves the preview iframe blank, so for page loads and the starting page's own
    // health poll we only wait briefly, then answer with the self-reloading starting page while
    // the (deduplicated) boot continues in the background.
    const acceptHeader = c.req.header('accept') || '';
    const isRead = c.req.method === 'GET' || c.req.method === 'HEAD';
    const answerEarlyIfCold =
      isRead && (acceptHeader.includes('text/html') || editorAction === '/__editor/health');

    let endpoint;
    try {
      const boot = driver.ensureRunning(session);
      if (answerEarlyIfCold) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const outcome = await Promise.race([
          boot.then((ep) => ({ ep })),
          new Promise<null>((resolve) => {
            timer = setTimeout(() => resolve(null), coldBootResponseWaitMs);
          }),
        ]).finally(() => clearTimeout(timer));
        if (!outcome) {
          // Keep booting; the starting page (or its health poll) picks it up once ready.
          boot.catch((err) =>
            ignore(err, 'preview proxy: background workspace boot failed', { sessionId }, 'debug'),
          );
          throw new PreviewStillStartingError();
        }
        endpoint = outcome.ep;
      } else {
        endpoint = await boot;
      }
    } catch (err) {
      const wantsHtml = acceptHeader.includes('text/html');
      if (err instanceof WorkspaceCrashLoopError && wantsHtml) {
        return c.html(crashLoopHtml(err), 503);
      }
      if (wantsHtml) {
        return new Response(STARTING_STATUS_HTML, {
          status: 503,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            'retry-after': '2',
          },
        });
      }
      return c.json({ error: 'Preview server is starting', retryable: true }, 503);
    }

    // Only stamp activity once the session is confirmed running (throttled: ≤1 write/15s/session)
    db.touchSessionActivity(session.id);
    driver.touchSession?.(session.id);

    // Route `/__editor/*` directly to single-writer `workspace-runner` (never `astro dev`)
    const targetBase = new URL(editorAction ? endpoint.runnerUrl : endpoint.astroUrl);
    const targetPort = Number(targetBase.port || (editorAction ? 4322 : 4321));

    let upstreamPath = effectivePathname;
    if (editorAction) {
      upstreamPath = editorAction;
    } else if (opts?.escapedRootSubPath) {
      const sub = opts.escapedRootSubPath.startsWith('/')
        ? opts.escapedRootSubPath
        : `/${opts.escapedRootSubPath}`;
      const cleanAstroBase =
        !endpoint.astroBase || endpoint.astroBase === '/'
          ? ''
          : `/${endpoint.astroBase.replace(/^\/+|\/+$/g, '')}`;
      const keyedBase = sessionPreviewBase(session);
      if (cleanAstroBase && (sub === cleanAstroBase || sub.startsWith(`${cleanAstroBase}/`))) {
        upstreamPath = `${keyedBase}${sub}`;
      } else {
        upstreamPath = `${keyedBase}${cleanAstroBase}${sub}`;
      }
    }

    const headers: Record<string, string> = {};
    c.req.raw.headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (lower === 'host' || lower === 'accept-encoding' || HOP_BY_HOP_HEADERS.has(lower)) {
        return;
      }
      headers[key] = value;
    });
    headers['host'] = `localhost:${targetPort}`;
    // Request uncompressed upstream bytes so Node streams match stripped content-encoding
    headers['accept-encoding'] = 'identity';

    // Stream request bodies (inline-edit patches, form posts) instead of buffering them
    const reqBody =
      c.req.method === 'GET' || c.req.method === 'HEAD' || !c.req.raw.body
        ? null
        : Readable.fromWeb(c.req.raw.body as unknown as NodeReadableStream<Uint8Array>);

    try {
      const upstream = await new Promise<http.IncomingMessage>((resolve, reject) => {
        const proxyReq = http.request(
          {
            hostname: targetBase.hostname,
            port: targetPort,
            path: `${upstreamPath}${incomingUrl.search}`,
            method: c.req.method,
            headers,
            timeout: 25_000,
          },
          (res) => {
            c.req.raw.signal?.removeEventListener('abort', onAbort);
            resolve(res);
          },
        );
        const onAbort = () => {
          proxyReq.destroy(new Error('Preview proxy client aborted'));
        };
        c.req.raw.signal?.addEventListener('abort', onAbort, { once: true });
        proxyReq.on('timeout', () => {
          proxyReq.destroy(new Error('Preview proxy upstream timed out'));
        });
        proxyReq.on('error', (err) => {
          c.req.raw.signal?.removeEventListener('abort', onAbort);
          reject(err);
        });
        if (reqBody) {
          reqBody.on('error', (err) => proxyReq.destroy(err));
          reqBody.pipe(proxyReq);
        } else {
          proxyReq.end();
        }
      });

      const rebase: PreviewRebase = { keyed: sessionPreviewBase(session), site: endpoint.astroBase || '/' };
      const body = previewResponseBody(upstream, {
        method: c.req.method,
        // The editor's endpoints answer JSON; only the site's own HTML and CSS is rewritten
        rebase: editorAction ? null : rebase,
        sessionId,
      });
      const resHeaders = new Headers();
      const upstreamOriginPrefix = `http://localhost:${targetPort}`;
      for (const [k, v] of Object.entries(upstream.headers)) {
        const lower = k.toLowerCase();
        if (!v || lower === 'content-length' || HOP_BY_HOP_HEADERS.has(lower)) continue;
        if (lower === 'content-encoding' && !body.keptEncoding) continue;
        if (lower === 'location' && typeof v === 'string') {
          const location = v.startsWith(upstreamOriginPrefix) ? v.slice(upstreamOriginPrefix.length) || '/' : v;
          resHeaders.set(k, editorAction ? location : rewriteLocationHeader(location, rebase));
          continue;
        }
        if (Array.isArray(v)) {
          for (const item of v) resHeaders.append(k, item);
        } else {
          resHeaders.set(k, v);
        }
      }

      return new Response(body.stream ? (Readable.toWeb(body.stream) as ReadableStream) : null, {
        status: upstream.statusCode ?? 200,
        headers: resHeaders,
      });
    } catch (err) {
      ignore(err, 'preview proxy: upstream request failed', { sessionId, path: upstreamPath }, 'debug');
      const wantsHtml = (c.req.header('accept') || '').includes('text/html');
      if (wantsHtml) {
        return new Response(STARTING_STATUS_HTML, {
          status: 503,
          headers: {
            'content-type': 'text/html; charset=utf-8',
            'cache-control': 'no-store',
            'retry-after': '2',
          },
        });
      }
      return c.json({ error: 'Preview upstream temporarily unavailable', retryable: true }, 503);
    }
  };

  /**
   * A root-relative request routed by its `Referer` (`<draft>~<key>` from the preview's address):
   * a stylesheet's `url()` the rewrite missed, for instance. A page asked for this way is never
   * served at the app's own address: it is sent (302) to the same page under the preview's keyed
   * address, where it is sandboxed like every preview page.
   */
  const handleHttpForSession = async (c: Context, previewSegment: string) => {
    if (isDocumentRequest(c)) {
      const resolved = resolvePreviewSession(c, previewSegment);
      if (resolved instanceof Response) return withPreviewHeaders(resolved);
      const url = new URL(c.req.url);
      const keyedAddress = rewriteRootRelativeUrl(url.pathname, {
        keyed: sessionPreviewBase(resolved.session),
        site: resolved.session.astro_base || '/',
      });
      return withPreviewHeaders(
        new Response(null, { status: 302, headers: { Location: `${keyedAddress}${url.search}`, 'Cache-Control': 'no-store' } }),
      );
    }
    return withPreviewHeaders(await proxyHttpRequest(c, previewSegment, { escapedRootSubPath: c.req.path }));
  };

  /** `/p/<draft>~<key>/…`: authenticated by the key in the address alone. */
  const handleHttp = markPreviewProxyEntry(async (c: Context) => {
    return proxyHttpRequest(c, c.req.param('sessionId') || '');
  }, 'preview page or asset (/p/<draft>~<key>/…)');

  /** `POST /api/sessions/:id/editor/:action`: an inline-edit write the app makes for the preview. */
  const handleEditorWrite = markPreviewProxyEntry(async (c: Context) => {
    const action = c.req.param('action') || '';
    if (!(PREVIEW_EDITOR_ACTIONS as readonly string[]).includes(action)) {
      return c.json({ error: 'Not found' }, 404);
    }
    return proxyHttpRequest(c, c.req.param('id') || '', { editorWrite: `/__editor/${action}` });
  }, "the app's inline-edit writes");

  return { handleHttp, handleHttpForSession, handleEditorWrite };
}
