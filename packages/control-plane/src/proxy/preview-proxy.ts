import crypto from 'node:crypto';
import http from 'node:http';
import { Readable, type Duplex } from 'node:stream';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';
import type { Context } from 'hono';
import type { AuthService } from '../auth/google.js';
import { canSteerSession, canViewSession, isProposalLockedForUser, type ControlPlaneDb } from '../db.js';
import { WorkspaceCrashLoopError, type WorkspaceDriver } from '../drivers/workspace-driver.js';
import { ignore } from '../log.js';
import { practiceFails, practiceFault } from '../help/practice.js';

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function crashLoopHtml(sessionId: string, err: WorkspaceCrashLoopError): string {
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
    document.getElementById('restartBtn').addEventListener('click', function () {
      var btn = this;
      btn.disabled = true;
      btn.textContent = 'Restarting…';
      fetch('/api/sessions/${encodeURIComponent(sessionId)}/restart', { method: 'POST' })
        .finally(function () { setTimeout(function () { location.reload(); }, 1500); });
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
      var reloading = false;
      var halted = false;
      function triggerReload() {
        if (reloading) return;
        reloading = true;
        location.reload();
      }
      window.addEventListener('message', function (e) {
        if (e.origin === location.origin && e.data && e.data.type === 'halley:reload') {
          triggerReload();
        }
      });
      var m = location.pathname.match(/^\\/p\\/([^/]+)(?:\\/|$)/);
      var sid = m ? m[1] : null;
      var healthUrl = sid ? '/p/' + sid + '/__editor/health' : null;
      function renderCrashed(logs) {
        halted = true;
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
        if (sid) {
          var btn = document.createElement('button');
          btn.type = 'button';
          btn.textContent = 'Restart preview';
          btn.addEventListener('click', function () {
            btn.disabled = true;
            btn.textContent = 'Restarting…';
            fetch('/api/sessions/' + sid + '/restart', { method: 'POST' })
              .catch(function (err) { console.debug('[halley-preview] restart request failed', err); })
              .finally(function () { setTimeout(triggerReload, 1500); });
          });
          card.appendChild(btn);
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

/**
 * Halley's own page when a draft's preview stopped (the practice switch's `preview_down`): a calm
 * verdict, what is safe, and **Get help** to the help page (in the whole tab, not the frame).
 */
export const PREVIEW_STOPPED_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>The preview stopped</title>
  <style>
    body { margin:0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background:#F3F8F5; color:#1F3A2E; display:flex; align-items:center; justify-content:center; min-height:100vh; padding:24px; box-sizing:border-box; }
    .card { max-width:420px; background:#EEF4F0; border:1px solid #CFE0D5; border-radius:24px; padding:24px; }
    h1 { font-size:20px; margin:0 0 8px; }
    p { font-size:16px; line-height:1.5; margin:0 0 8px; }
    a { display:block; text-align:center; margin-top:16px; background:#2F5D4A; color:#fff; border-radius:16px; padding:14px; font-weight:600; text-decoration:none; }
  </style>
</head>
<body>
  <div class="card" role="alert" data-testid="preview-stopped">
    <h1>Your draft's preview stopped.</h1>
    <p>You didn't break anything. Everything Halley had already saved is safe.</p>
    <a href="/offline.html#preview" target="_top" data-testid="preview-stopped-help">Get help</a>
  </div>
  <script>
    (function () {
      var m = location.pathname.match(/^\\/(?:p|__halley_p)\\/([^/]+)/);
      var a = document.querySelector('[data-testid="preview-stopped-help"]');
      if (m && a) a.setAttribute('href', '/offline.html#preview=' + encodeURIComponent(m[1]));
    })();
  </script>
</body>
</html>`;

const ASTRO_TOOLBAR_STUB_JS = 'export default {};\nexport const loadDevToolbarApps = async () => [];\n';

/**
 * Unified root-scoped Service Worker served at `/halley-preview-sw.js` with `Service-Worker-Allowed: /`.
 *
 * 1. Preview tab isolation: eliminates the global `Path=/` `halley_preview_session` cookie so
 *    multiple open session tabs never cross-contaminate escaped root-relative requests
 *    (`/@vite/*`, `/src/*`, `/images/*`, CSS `url()`). Each preview iframe browsing context has
 *    a unique `clientId` whose URL starts with `/p/<sessionId>/`.
 * 2. PWA app shell: precaches icons/manifest, caches Halley's own hashed `/assets/*` bundles, and
 *    supports non-disruptive `SKIP_WAITING` updates when a new deployment rolls out.
 * 3. Halley Help on broken days: precaches the layer-2 help page (`/offline.html`), the help bundle
 *    (`/help-lite/help.js`) and its settings in a cache of their own, versioned by their content and
 *    refreshed after every update. A page load that fails, hangs, answers 5xx, or answers without
 *    Halley's mark (`X-Halley: 1`: a NAS's or router's error page) gets the help page instead, the
 *    preview tab included (Halley's own preview pages pass through). Background Sync sends the waiting
 *    tray (IndexedDB `halley-help-tray`) where the browser has it.
 */
export const HALLEY_PREVIEW_SW_JS = `
const SW_VERSION = '__HALLEY_SW_VERSION__';
const HELP_VERSION = '__HALLEY_HELP_VERSION__';
const CACHE_NAME = 'halley-shell-' + SW_VERSION;
// Halley Help's own cache: the layer-2 help page, the help bundle and its settings, versioned on
// their own and refreshed after every update (never shared with the app's bundles)
const HELP_CACHE = 'halley-help-' + HELP_VERSION;
const OFFLINE_URL = '/offline.html';
const HELP_BUNDLE_URL = '/help-lite/help.js';
const HELP_CONFIG_URL = '/help-lite/config.json';
const HELP_URLS = [OFFLINE_URL, HELP_BUNDLE_URL, HELP_CONFIG_URL];
const PRECACHE_URLS = [
  '/manifest.webmanifest',
  '/favicon.svg',
  '/favicon.ico',
  '/apple-touch-icon.png',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
];
// A page that doesn't answer in this long counts as down (the preview gets longer: a cold draft)
const NAV_TIMEOUT_MS = 8000;
const PREVIEW_NAV_TIMEOUT_MS = 30000;
const TRAY_SYNC_TAG = 'halley-help-tray';

const clientSessions = new Map();

function isHalleyAnswer(res) {
  return Boolean(res && res.headers && res.headers.get('X-Halley') === '1');
}

/** Fetches the help files fresh (bypassing the HTTP cache) into Help's own cache. */
function cacheHelpFiles() {
  return caches.open(HELP_CACHE).then((cache) =>
    Promise.all(
      HELP_URLS.map((url) =>
        fetch(new Request(url, { cache: 'reload' }))
          .then((res) => (res && res.ok && isHalleyAnswer(res) ? cache.put(url, res) : null))
          .catch((err) => {
            console.warn('[halley-sw] could not keep a help file for broken days', url, err);
          }),
      ),
    ),
  );
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    Promise.all([
      caches
        .open(CACHE_NAME)
        .then((cache) => cache.addAll(PRECACHE_URLS))
        .catch((err) => {
          // Non-fatal: SW still installs cleanly even if an optional precache item fails
          console.warn('[halley-sw] precaching app-shell assets failed', err);
        }),
      cacheHelpFiles(),
    ]).then(() => {
      // Activate immediately on first install so preview isolation works right away;
      // on upgrades when an active worker already controls clients, wait for SKIP_WAITING.
      if (!self.registration.active) {
        return self.skipWaiting();
      }
    }),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      // The new help files arrived: older help caches go. If they did not, the last good ones stay.
      const helpReady = await caches
        .open(HELP_CACHE)
        .then((c) => c.match(HELP_BUNDLE_URL))
        .then(Boolean, () => false);
      await Promise.all(
        keys
          .filter(
            (key) =>
              (key.startsWith('halley-shell-') && key !== CACHE_NAME) ||
              (helpReady && key.startsWith('halley-help-') && key !== HELP_CACHE),
          )
          .map((key) => caches.delete(key)),
      );
      await self.clients.claim();
    })(),
  );
});

self.addEventListener('message', (event) => {
  const data = event.data || {};
  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  } else if (data.type === 'HELP_CONFIG' && data.config) {
    // The app read fresher contacts: keep them with the help bundle
    event.waitUntil(
      caches.open(HELP_CACHE).then((cache) =>
        cache.put(
          HELP_CONFIG_URL,
          new Response(JSON.stringify(data.config), { headers: { 'Content-Type': 'application/json', 'X-Halley': '1' } }),
        ),
      ),
    );
  } else if (data.type === 'HELP_TRAY_SYNC') {
    event.waitUntil(sendTray().catch((err) => console.warn('[halley-sw] the waiting tray could not be sent yet', err)));
  }
});

function extractSessionFromUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const m = u.pathname.match(/^\\/p\\/([^/]+)(?:\\/|$)/);
    if (m) return m[1];
    const mRewrite = u.pathname.match(/^\\/__halley_p\\/([^/]+)(?:\\/|$)/);
    return mRewrite ? decodeURIComponent(mRewrite[1]) : null;
  } catch (err) {
    if (!(err instanceof TypeError)) throw err; // only an unparseable URL is expected here
    console.debug('[halley-sw] ignoring unparseable client URL', rawUrl, err);
    return null;
  }
}

function isReservedTopLevelPath(pathname) {
  return (
    pathname === '/halley-preview-sw.js' ||
    pathname.startsWith('/p/') ||
    pathname.startsWith('/__halley_p/') ||
    pathname.startsWith('/api/') ||
    pathname.startsWith('/internal/') ||
    pathname.startsWith('/ws/') ||
    pathname.startsWith('/__editor/')
  );
}

function isPwaIconOrManifest(pathname) {
  return (
    pathname.startsWith('/icons/') ||
    pathname === '/favicon.svg' ||
    pathname === '/favicon.ico' ||
    pathname === '/apple-touch-icon.png' ||
    pathname === '/manifest.webmanifest'
  );
}

function isHelpFile(pathname) {
  return pathname.startsWith('/help-lite/') || pathname === OFFLINE_URL;
}

const MINIMAL_HELP_HTML =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Halley Help</title></head>' +
  '<body style="font-family:sans-serif;background:#F3F8F5;color:#1F3A2E;padding:24px"><h1>Halley can\\'t be reached right now.</h1>' +
  '<p>You didn\\'t break anything. Please tell the person who looks after Halley at your church.</p></body></html>';

/**
 * The layer-2 help page, from Help's own cache, told why it is showing (a meta tag the page reads):
 * \`offline\` (the fetch failed with no network), \`unreachable\` (it failed), \`hang\` (no answer in
 * time), \`5xx\`, \`not_halley\` (an answer without Halley's mark: a router's or NAS's page); \`preview\`
 * when it stands in for a draft's preview tab; and the practice state, when it is a rehearsal.
 */
async function helpPage(reason, where, practice, sid, nav) {
  const cached = await caches.match(OFFLINE_URL);
  const html = cached ? await cached.text() : MINIMAL_HELP_HTML;
  const meta =
    '<meta name="halley-reason" content="' + reason + '">' +
    (nav && nav.id ? '<meta name="halley-nav" content="' + nav.id + '|' + (nav.status || 0) + '|' + Math.max(0, Math.round(nav.ms || 0)) + '">' : '') +
    '<meta name="halley-where" content="' + where + '">' +
    (practice ? '<meta name="halley-practice" content="' + String(practice).replace(/[^a-z0-9_]/g, '') + '">' : '') +
    (sid ? '<meta name="halley-session" content="' + encodeURIComponent(sid) + '">' : '');
  return new Response(html.replace('<head>', '<head>' + meta), {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Halley-Help': reason },
  });
}

/**
 * A page load: "answered, but wrong" counts as down. A 5xx (for Halley's own screens), an answer
 * without Halley's mark (HTML from something in front of Halley), no answer in time, or no answer
 * at all: the help page instead. Redirects and Halley's own answers pass through untouched (the
 * preview's own pages, its starting and stopped pages, included).
 */
// A page load of Halley's own screens carries a request id like the app's (b-<tag>-<n>), so the
// server's line for a failed page load joins the help page's case (fix round 3)
const NAV_TAG = 'sw' + Math.random().toString(36).slice(2, 8);
let navSeq = 0;
function stampedNavigation(req, where) {
  if (where !== 'app' || req.method !== 'GET') return { req: req, id: null };
  try {
    const headers = new Headers(req.headers);
    navSeq += 1;
    const id = 'b-' + NAV_TAG + '-' + navSeq;
    headers.set('X-Request-Id', id);
    return { req: new Request(req.url, { method: 'GET', headers: headers, credentials: 'same-origin', redirect: 'manual', referrer: req.referrer, referrerPolicy: req.referrerPolicy }), id: id };
  } catch (err) {
    console.warn('[halley-sw] a page load goes without its request id', err);
    return { req: req, id: null };
  }
}

function navigate(event, where, sid) {
  const stamped = stampedNavigation(event.request, where);
  const req = stamped.req;
  const t0 = Date.now();
  const nav = (status) => (stamped.id ? { id: stamped.id, status: status, ms: Date.now() - t0 } : null);
  const timeoutMs = where === 'preview' ? PREVIEW_NAV_TIMEOUT_MS : NAV_TIMEOUT_MS;
  let timer = null;
  const timedOut = new Promise((resolve) => {
    timer = setTimeout(() => resolve('timeout'), timeoutMs);
  });
  return Promise.race([fetch(req), timedOut])
    .then((res) => {
      if (res === 'timeout') return helpPage('hang', where, null, sid, nav(0));
      if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) return res;
      const practice = res.headers.get('X-Halley-Practice');
      if (!isHalleyAnswer(res)) {
        const type = res.headers.get('Content-Type') || '';
        if (res.status >= 500 || type.includes('text/html') || !type) return helpPage(res.status >= 500 ? '5xx' : 'not_halley', where, practice, sid, nav(res.status));
        return res;
      }
      if (res.status >= 500 && where !== 'preview') return helpPage('5xx', where, practice, sid, nav(res.status));
      return res;
    })
    .catch((err) => {
      console.warn('[halley-sw] a page did not load; showing the help page', err);
      const offline = self.navigator && self.navigator.onLine === false;
      return helpPage(offline ? 'offline' : 'unreachable', where, null, sid, nav(-1));
    })
    .finally(() => clearTimeout(timer));
}

// ---- the waiting tray: Background Sync sends what waited on this phone (where the browser can) ----

function openTray() {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('halley-help-tray', 1);
    open.onupgradeneeded = () => {
      if (!open.result.objectStoreNames.contains('items')) open.result.createObjectStore('items', { keyPath: 'id' });
    };
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
  });
}

function trayRequest(db, mode, fn) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('items', mode);
    const r = fn(tx.objectStore('items'));
    tx.oncomplete = () => resolve(r && r.result);
    tx.onerror = () => reject(tx.error);
  });
}

async function sendTray() {
  const db = await openTray();
  try {
    const items = ((await trayRequest(db, 'readonly', (s) => s.getAll())) || []).sort((a, b) => a.order - b.order);
    let sent = 0;
    for (const item of items) {
      const body = Object.assign({}, item.body);
      if (body.queued) body.queued = Object.assign({}, body.queued, { sentAt: Date.now() });
      const url = item.kind === 'file' ? '/api/help/cases' : '/api/help/cases/' + encodeURIComponent(item.code) + '/enrich';
      const res = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      // Halley still away (or busy): stop here, Background Sync tries again later
      if (!isHalleyAnswer(res) || res.status >= 500 || res.status === 429 || res.status === 401) throw new Error('Halley is not taking the waiting tray yet (' + res.status + ')');
      await trayRequest(db, 'readwrite', (s) => s.delete(item.id));
      sent++;
      // The replay's frames the phone kept with the case go too (best effort: the case already went)
      if (item.kind === 'file' && res.ok && Array.isArray(item.replay) && item.replay.length > 0) {
        try {
          await fetch('/api/help/cases/' + encodeURIComponent(item.code) + '/replay', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ events: item.replay }) });
        } catch (err) {
          console.warn('[halley] help: the waiting case went; its replay could not', err);
        }
      }
    }
    if (sent > 0) {
      const all = await self.clients.matchAll({ includeUncontrolled: true });
      for (const c of all) c.postMessage({ type: 'HELP_TRAY_SENT', sent });
    }
  } finally {
    db.close();
  }
}

self.addEventListener('sync', (event) => {
  if (event.tag === TRAY_SYNC_TAG) event.waitUntil(sendTray());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' && req.method !== 'HEAD') return;

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  if (req.mode === 'navigate') {
    const navSid = extractSessionFromUrl(req.url);
    if (navSid) {
      if (event.resultingClientId) {
        clientSessions.set(event.resultingClientId, navSid);
      }
      // A dead preview tab shows the same help page (Halley's own preview pages pass through)
      event.respondWith(navigate(event, 'preview', navSid));
      return;
    }
    if (isReservedTopLevelPath(url.pathname)) return;
    event.respondWith(navigate(event, 'app'));
    return;
  }

  if (isReservedTopLevelPath(url.pathname)) return;
  if (!event.clientId && !req.referrer) return;

  // Help's own files: never the preview's, kept for broken days
  if (isHelpFile(url.pathname)) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(HELP_CACHE);
        if (url.pathname === HELP_CONFIG_URL) {
          // Fresh settings when Halley answers; the kept copy when it doesn't
          try {
            const res = await fetch(req);
            if (res.ok && isHalleyAnswer(res)) {
              cache.put(HELP_CONFIG_URL, res.clone());
              return res;
            }
          } catch (err) {
            console.debug('[halley-sw] help settings from the kept copy', err);
          }
          return (await caches.match(HELP_CONFIG_URL)) || new Response('{}', { status: 503, headers: { 'Content-Type': 'application/json' } });
        }
        const cached = await caches.match(url.pathname);
        if (cached) return cached;
        return fetch(req);
      })(),
    );
    return;
  }

  event.respondWith(
    (async () => {
      let sid = event.clientId ? clientSessions.get(event.clientId) || null : null;
      if (!sid && event.clientId) {
        const client = await self.clients.get(event.clientId);
        if (client && client.url) {
          sid = extractSessionFromUrl(client.url);
          if (sid) clientSessions.set(event.clientId, sid);
        }
      }
      if (!sid && req.referrer) {
        sid = extractSessionFromUrl(req.referrer);
        if (sid && event.clientId) clientSessions.set(event.clientId, sid);
      }
      if (sid) {
        const rewrittenUrl = new URL(
          '/__halley_p/' + encodeURIComponent(sid) + url.pathname + url.search,
          self.location.origin,
        );
        return fetch(rewrittenUrl.toString(), {
          method: req.method,
          headers: req.headers,
          credentials: 'same-origin',
          redirect: req.redirect,
        });
      }

      // Non-preview (Halley shell) GET requests: cache hashed bundles & icons
      if (req.method === 'GET' && url.pathname.startsWith('/assets/')) {
        const cache = await caches.open(CACHE_NAME);
        const cached = await cache.match(req);
        if (cached) return cached;
        const response = await fetch(req);
        if (response.ok && response.type === 'basic') {
          cache.put(req, response.clone());
        }
        return response;
      }

      if (req.method === 'GET' && isPwaIconOrManifest(url.pathname)) {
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
      }

      return fetch(req);
    })(),
  );
});
`.trimStart();

export const HALLEY_SW_VERSION_PLACEHOLDER = '__HALLEY_SW_VERSION__';
export const HALLEY_HELP_VERSION_PLACEHOLDER = '__HALLEY_HELP_VERSION__';

/**
 * The Service Worker script as served: the version placeholder is replaced with a hash of the SW
 * source plus the built web `index.html`, so each web deploy rolls the app-shell cache; the help
 * version is a hash of the help bundle and the help page, so Help's own cache rolls whenever they
 * change (and a new Service Worker is installed, which refreshes them). Every route that serves the
 * SW must go through this (never serve HALLEY_PREVIEW_SW_JS raw).
 */
export function renderHalleyServiceWorker(indexHtml: string, helpFiles: string = ''): string {
  const swVersion = crypto
    .createHash('sha256')
    .update(HALLEY_PREVIEW_SW_JS)
    .update(indexHtml)
    .update(helpFiles)
    .digest('hex')
    .slice(0, 12);
  const helpVersion = crypto.createHash('sha256').update(helpFiles).digest('hex').slice(0, 12);
  return HALLEY_PREVIEW_SW_JS.split(HALLEY_SW_VERSION_PLACEHOLDER).join(swVersion).split(HALLEY_HELP_VERSION_PLACEHOLDER).join(helpVersion);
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

const MUTATING_EDITOR_ENDPOINTS = new Set([
  '/__editor/patch',
  '/__editor/mutate',
  '/__editor/upload-image',
  '/__editor/undo',
  '/__editor/redo',
]);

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
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const reqHost = (req.headers['x-forwarded-host']?.toString().split(',')[0]?.trim() ||
      req.headers.host ||
      '').toLowerCase();
    if (reqHost && originHost === reqHost) return true;
    if (publicUrl) {
      const pubHost = new URL(publicUrl).host.toLowerCase();
      if (pubHost && originHost === pubHost) return true;
    }
    return false;
  } catch (err) {
    // new URL() throws TypeError for a malformed Origin header (or PUBLIC_URL): reject the upgrade.
    if (!(err instanceof TypeError)) throw err;
    ignore(err, 'preview ws: rejecting upgrade with unparseable origin', { origin }, 'debug');
    return false;
  }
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
  publicUrl?: string,
  opts: { coldBootResponseWaitMs?: number } = {},
) {
  const coldBootResponseWaitMs = opts.coldBootResponseWaitMs ?? COLD_BOOT_RESPONSE_WAIT_MS;
  const proxyHttpRequest = async (
    c: Context,
    sessionId: string,
    opts?: { escapedRootSubPath?: string },
  ) => {
    const user = auth.getUserFromContext(c);
    if (!user) return c.text('Unauthorized', 401);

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

    const session = db.getSession(sessionId);
    if (!session || !canViewSession(session, user)) return c.text('Session not found', 404);

    const editorAction = isEditorRunnerEndpoint(effectivePathname);

    // Block mutating inline edit endpoints if viewer is not owner/admin, session is browse-only, locked for review, or published/merged
    if (c.req.method === 'POST' && editorAction && MUTATING_EDITOR_ENDPOINTS.has(editorAction)) {
      if (isProposalLockedForUser(session, user)) {
        return c.json({ error: 'Withdraw your proposal to make more edits.' }, 409);
      }
      if (
        session.kind === 'browse' ||
        !canSteerSession(session, user) ||
        session.status === 'published' ||
        session.status === 'merged'
      ) {
        return c.json({ error: 'Read-only preview' }, 403);
      }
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

    // The practice switch: this draft's preview has stopped
    if (!editorAction && practiceFails('preview_down', { sessionId })) {
      if (acceptHeader.includes('text/html')) {
        return new Response(PREVIEW_STOPPED_HTML, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
      }
      return c.json({ error: 'The preview stopped', retryable: true }, 503);
    }
    if (practiceFault('preview_down') && editorAction === '/__editor/health') {
      return c.json({ ok: false, astroReady: false, astroState: 'stopped' }, 503);
    }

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
        return c.html(crashLoopHtml(session.id, err), 503);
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
      if (cleanAstroBase && (sub === cleanAstroBase || sub.startsWith(`${cleanAstroBase}/`))) {
        upstreamPath = `/p/${sessionId}${sub}`;
      } else {
        upstreamPath = `/p/${sessionId}${cleanAstroBase}${sub}`;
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

      const resHeaders = new Headers();
      const upstreamOriginPrefix = `http://localhost:${targetPort}`;
      for (const [k, v] of Object.entries(upstream.headers)) {
        const lower = k.toLowerCase();
        if (!v || lower === 'content-encoding' || lower === 'content-length' || HOP_BY_HOP_HEADERS.has(lower)) {
          continue;
        }
        if (lower === 'location' && typeof v === 'string' && v.startsWith(upstreamOriginPrefix)) {
          resHeaders.set(k, v.slice(upstreamOriginPrefix.length) || '/');
          continue;
        }
        if (Array.isArray(v)) {
          for (const item of v) resHeaders.append(k, item);
        } else {
          resHeaders.set(k, v);
        }
      }

      return new Response(Readable.toWeb(upstream) as ReadableStream, {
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

  const handleHttpForSession = async (c: Context, sessionId: string) => {
    const escapedRootSubPath = c.req.path.startsWith('/p/') ? undefined : c.req.path;
    return proxyHttpRequest(c, sessionId, { escapedRootSubPath });
  };

  const handleServiceWorkerRewrite = async (c: Context) => {
    const sessionId = c.req.param('sessionId') || '';
    const prefix = `/__halley_p/${encodeURIComponent(sessionId)}`;
    const rawPath = new URL(c.req.url).pathname;
    const subPath = rawPath.startsWith(prefix) ? rawPath.slice(prefix.length) || '/' : '/';
    return proxyHttpRequest(c, sessionId, { escapedRootSubPath: subPath });
  };

  const handleHttp = async (c: Context) => {
    const sessionId = c.req.param('sessionId') || '';
    return proxyHttpRequest(c, sessionId);
  };

  const handleUpgrade = async (
    req: http.IncomingMessage,
    socket: Duplex,
    head: Buffer,
  ) => {
    // A client reset (ECONNRESET/EPIPE) on a raw upgrade socket with no 'error' listener is an
    // uncaught exception that kills the whole control-plane: attach one before any await.
    socket.on('error', (err) => {
      ignore(err, 'preview upgrade socket error', { url: req.url }, 'debug');
      socket.destroy();
    });
    if (!isAllowedWsOrigin(req, publicUrl)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    const user = auth.getUserFromCookieHeader(req.headers.cookie);
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    let sessionId = '';
    const match = (req.url ?? '').match(/^\/p\/([^/?]+)/);
    if (match?.[1]) {
      sessionId = decodeURIComponent(match[1]);
    } else {
      const ref = req.headers.referer || '';
      const refMatch = ref.match(/\/p\/([^/?#]+)/);
      if (refMatch?.[1]) sessionId = decodeURIComponent(refMatch[1]);
    }
    if (!sessionId) {
      socket.destroy();
      return;
    }
    const session = db.getSession(sessionId);
    if (!session || !canViewSession(session, user) || !session.astro_url) {
      socket.destroy();
      return;
    }

    let astroUrl = session.astro_url;
    try {
      const ep = await driver.ensureRunning(session);
      astroUrl = ep.astroUrl;
    } catch (err) {
      ignore(err, 'preview upgrade: workspace not running', { sessionId }, 'debug');
      socket.destroy();
      return;
    }
    if (socket.destroyed) return;

    driver.touchSession?.(sessionId);

    const target = new URL(astroUrl);
    const proxyReq = http.request({
      hostname: target.hostname,
      port: Number(target.port || 80),
      path: req.url,
      method: req.method,
      timeout: 15_000,
      headers: {
        ...req.headers,
        host: `localhost:${target.port || '4321'}`,
      },
    });

    proxyReq.on('upgrade', (proxyRes, proxySocket, proxyHead) => {
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\n` +
          Object.entries(proxyRes.headers)
            .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(', ') : v}`)
            .join('\r\n') +
          '\r\n\r\n',
      );
      if (proxyHead.length) socket.write(proxyHead);
      proxySocket.pipe(socket);
      socket.pipe(proxySocket);
      proxySocket.on('error', () => socket.destroy());
      socket.on('error', () => proxySocket.destroy());
      socket.on('close', () => proxySocket.destroy());
      proxySocket.on('close', () => socket.destroy());
    });

    proxyReq.on('response', (proxyRes) => {
      proxyRes.resume();
      socket.destroy();
    });
    proxyReq.on('timeout', () => {
      proxyReq.destroy();
      socket.destroy();
    });
    proxyReq.on('error', () => socket.destroy());
    if (head.length) proxyReq.write(head);
    proxyReq.end();
  };

  return { handleHttp, handleHttpForSession, handleServiceWorkerRewrite, handleUpgrade };
}
