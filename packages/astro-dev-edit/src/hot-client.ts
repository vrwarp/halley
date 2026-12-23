/**
 * Live refresh in the preview: takes over the WebSocket Vite's own client opens, so that Halley
 * decides when (and whether) the page reloads, and notices when live refresh is not working.
 *
 * Vite's client cannot be used as it is in an editor:
 * - every save of an `.astro` file makes it reload the page, including the inline edit the user just
 *   made in that very page (losing their selection and undo history) and while they are typing;
 * - it reloads onto a blank error page when the agent is halfway through a multi-file change;
 * - when the dev server restarts it reloads whatever the user is doing, and until then it pings once
 *   a second through a proxy that would keep waking a workspace that was put to sleep;
 * - when its socket cannot connect it says so in the console only, and nothing refreshes any more.
 *
 * Only sockets with the `vite-hmr` protocol are taken over. Hot updates (stylesheets, scripts) still
 * go to Vite's client untouched; page reloads and errors do not.
 *
 * How a page knows whether it is current: the dev server numbers every file change (`hot-journal.ts`)
 * and tells each page the revision it was rendered from. The page follows the changes after it over
 * the socket, or over `GET /__editor/hot` while the socket is down.
 */
export function buildHotClientScript(previewBase: string): string {
  const baseLiteral = JSON.stringify(previewBase === '/' ? '' : previewBase.replace(/\/$/, ''));
  // NOTE: no backticks and no "${" below, so the script can live inside this template literal.
  return `
(() => {
  if (window.__HALLEY_HOT__) return;
  const BASE = ${baseLiteral};
  const NativeWebSocket = window.WebSocket;
  // Opened on its own (the screenshot browser, a separate tab) the page never reloads by itself.
  const embedded = window.parent !== window;

  const HEARTBEAT_MS = 20000;
  const HEARTBEAT_WATCHER_MS = 5000;
  const PONG_TIMEOUT_MS = 6000;
  const CONNECT_TIMEOUT_MS = 8000;
  const DEGRADED_AFTER_MS = 8000;
  const POLL_DEGRADED_MS = 4000;
  const POLL_WAITING_MAX_MS = 15000;
  const RECENT_MS = 3000;
  const RELOAD_GRACE_MS = 20000;
  const CSS_APPLY_MS = 1500;
  const LOOP_WINDOW_MS = 30000;
  const LOOP_MAX_RELOADS = 10;
  const LOOP_PAUSE_MS = 60000;
  const WATCHER_SUSPECT_MS = 120000;
  const KNOWN_KEY = '__halley_hot_known:' + BASE;
  const RELOADS_KEY = '__halley_hot_reloads:' + BASE;
  const KNOWN_TTL_MS = 15000;

  // ---------- Small helpers ----------

  function storageGet(key) {
    try {
      return JSON.parse(sessionStorage.getItem(key) || 'null');
    } catch (err) {
      if (!(err instanceof DOMException) && !(err instanceof SyntaxError)) throw err;
      return null; // storage blocked, or not ours
    }
  }
  function storageSet(key, value) {
    try {
      sessionStorage.setItem(key, JSON.stringify(value));
    } catch (err) {
      if (!(err instanceof DOMException)) throw err; // storage blocked or full: only an extra reload is at stake
    }
  }

  // ---------- What this page shows ----------

  // "boot:revision" this page was rendered from; null when the browser does not expose it.
  function renderedFrom() {
    try {
      const nav = performance.getEntriesByType('navigation')[0];
      const entries = (nav && nav.serverTiming) || [];
      for (let i = 0; i < entries.length; i++) {
        if (entries[i].name !== 'halley-rev') continue;
        const parts = String(entries[i].description || '').split(':');
        const rev = Number(parts[1]);
        if (parts[0] && Number.isFinite(rev)) return { boot: parts[0], rev };
      }
    } catch (err) {
      console.debug('[halley-hot] page revision unavailable', err);
    }
    return null;
  }
  const origin = renderedFrom();
  let boot = origin ? origin.boot : '';
  let seen = origin ? origin.rev : -1;
  // Without a revision there is no proof that the page is current: a refresh request always reloads.
  let provable = Boolean(origin);
  /** The dev server restarted, or its journal no longer reaches back to this page. */
  let outdated = false;

  /** file -> { hash, at } this page is known to show (own edits; state saved just before a reload). */
  const shown = new Map();
  const stored = storageGet(KNOWN_KEY);
  // only for the page load they were saved for: a later one may be rendered from newer files
  storageSet(KNOWN_KEY, null);
  if (stored && Date.now() - stored.at < KNOWN_TTL_MS && stored.files) {
    for (const f in stored.files) shown.set(f, stored.files[f]);
  }
  /**
   * Hashes this page's own edits produced and that the watcher has not reported yet, oldest first.
   * With two quick edits the first one is reported after the second was saved.
   */
  const own = new Map();
  /** Changes this page does not show yet: file -> { hash, at, minor, asked }. asked: only a reload shows it. */
  const stale = new Map();
  /** Changes that arrived while an own edit was in flight: whose they are is not known yet. */
  let undecided = [];
  let editsInFlight = 0;
  let lastHarmlessAt = 0;
  let reloadAskedAt = 0;
  /** The editor asked for the latest version and this page may not be it. */
  let refreshWanted = false;
  /** Last boot and revision seen after the server restarted. */
  let outdatedAt = '';
  let isBusy = () => false;
  let isLocked = () => false;

  function currentRouteFiles() {
    let p = decodeURIComponent(location.pathname);
    if (BASE && p.indexOf(BASE) === 0) p = p.slice(BASE.length);
    while (p.startsWith('/')) p = p.slice(1);
    while (p.endsWith('/')) p = p.slice(0, -1);
    p = p.replace(/\\.html$/, '');
    return p ? [p, p + '/index'] : ['index'];
  }

  // Changes that need no reload by themselves: they are picked up at the end of a turn. A page file
  // only affects its own route, and files in public/ or the repo root are not part of the page's code.
  function isMinor(file) {
    if (file.indexOf('/') < 0 || file.indexOf('public/') === 0) return true;
    // '_' marks files in src/pages that are not pages
    if (file.indexOf('src/pages/') !== 0 || file.indexOf('[') >= 0 || file.indexOf('/_') >= 0) return false;
    const dot = file.lastIndexOf('.');
    return currentRouteFiles().indexOf(file.slice('src/pages/'.length, dot)) < 0;
  }

  function isOwn(change) {
    const hashes = own.get(change.file);
    const i = hashes && change.hash ? hashes.indexOf(change.hash) : -1;
    if (i < 0) return false;
    // each counts once: the same content written again later is someone else's
    hashes.splice(0, i + 1);
    return true;
  }

  function classify(change) {
    if (isOwn(change)) {
      lastHarmlessAt = Date.now();
      return;
    }
    const known = shown.get(change.file);
    if (known && change.hash && known === change.hash && !stale.has(change.file)) {
      if (change.file.endsWith('.astro')) lastHarmlessAt = Date.now();
      return;
    }
    const minor = isMinor(change.file);
    if (minor) lastHarmlessAt = Date.now();
    // an earlier change of this file that still needs a reload is not settled by a newer one
    const before = stale.get(change.file);
    const asked = Boolean(change.asked) || Boolean(before && before.asked);
    const entry = { hash: change.hash, at: change.at || Date.now(), minor, asked };
    stale.set(change.file, entry);
    failedChecks = 0;
    if (refreshWanted) schedule();
    if (minor) return;
    // Vite says when a change it handled needs a reload; for one its watcher missed it may not
    if (change.recovered) entry.asked = true;
    if (change.recovered || transport !== 'live') schedule();
  }

  function takeChanges(data) {
    if (!data || !data.bootId) return;
    if (!boot) boot = data.bootId;
    if (data.bootId !== boot || data.truncated) {
      // a page that did not render after the restart may do so after the next change
      const at = data.bootId + ':' + data.revision;
      if (!outdated || at !== outdatedAt) failedChecks = 0;
      outdated = true;
      outdatedAt = at;
      schedule();
      return;
    }
    if (seen < 0) seen = Number(data.revision) || 0;
    const list = Array.isArray(data.changes) ? data.changes : [];
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (c.rev <= seen) continue;
      seen = c.rev;
      if (editsInFlight > 0) undecided.push({ ...c, at: Date.now() });
      else classify(c);
    }
  }

  // An inline edit is being saved. The returned function reports how it ended; the file then counts
  // as shown, unless someone else changed it in the meantime.
  function beginEdit(sentFileHash) {
    editsInFlight += 1;
    let done = false;
    return (result) => {
      if (done) return;
      done = true;
      editsInFlight -= 1;
      if (result && result.file && result.hash) {
        const before = result.previousHash || '';
        const expected = shown.get(result.file) || sentFileHash || '';
        if (before && expected && before !== expected) {
          stale.set(result.file, { hash: result.hash, at: Date.now(), minor: false, asked: true });
          schedule();
        }
        shown.set(result.file, result.hash);
        if (!own.has(result.file)) own.set(result.file, []);
        own.get(result.file).push(result.hash);
        lastHarmlessAt = Date.now();
      }
      if (editsInFlight === 0) {
        const waiting = undecided;
        undecided = [];
        waiting.forEach(classify);
        if (reloadAskedAt) schedule();
      }
    };
  }

  function rememberShown() {
    const files = {};
    shown.forEach((hash, file) => { files[file] = hash; });
    stale.forEach((s, file) => { if (s.hash) files[file] = s.hash; else delete files[file]; });
    storageSet(KNOWN_KEY, { at: Date.now(), files });
  }

  // ---------- Reloading ----------

  let timer = null;
  let timerDue = 0;
  let checking = false;
  let lastReloadAt = Date.now();
  let reloadStartedAt = 0;
  let loopUntil = 0;
  /** Page checks in a row that did not succeed; a new change starts over. */
  let failedChecks = 0;
  const MAX_FAILED_CHECKS = 5;

  function schedule(delay) {
    if (!embedded) return;
    const ms = delay || (isLocked() ? 700 : 250);
    const due = Date.now() + ms;
    if (timer) {
      // a new change does not wait for the retry of a page that was broken
      if (due >= timerDue) return;
      clearTimeout(timer);
    }
    timerDue = due;
    timer = setTimeout(() => {
      timer = null;
      void flush();
    }, ms);
  }

  function needsReload() {
    if (outdated || refreshWanted) return true;
    let major = false;
    stale.forEach((s) => { if (!s.minor && !s.applying && (s.asked || transport !== 'live')) major = true; });
    if (major) return true;
    if (!reloadAskedAt) return false;
    // Vite asked for a reload and nothing here explains it (new dependencies, the content layer
    // finishing after the file change was seen, …): believe it, unless it follows a change this page
    // already shows or does not need.
    let applying = false;
    stale.forEach((s) => { if (s.applying) applying = true; });
    return !applying && reloadAskedAt - lastHarmlessAt > RECENT_MS;
  }

  // An error inside a component comes after the 200 was sent: astro dev then stops where it is and
  // adds Vite's client as the last thing on the page. A whole page has it in the head.
  function isCutOff(html) {
    return html.indexOf('__HALLEY_HOT__') < 0 || /<script type="module" src="[^"]*\\/@vite\\/client"><\\/script>\\s*$/.test(html);
  }

  async function flush() {
    if (checking) return schedule(300);
    // asking again would restart a reload that is on its way (a page can take long to render)
    if (Date.now() - reloadStartedAt < RELOAD_GRACE_MS) return schedule(RELOAD_GRACE_MS);
    if (editsInFlight > 0 || isBusy()) return schedule(500);
    let applying = false;
    stale.forEach((s) => { if (s.applying) applying = true; });
    if (applying) return schedule(200);
    if (!needsReload()) {
      reloadAskedAt = 0;
      return;
    }
    // Asking for the page would wake a workspace that is asleep; check() calls again once it is back
    if (transport === 'waiting') return;
    if (failedChecks >= MAX_FAILED_CHECKS) return;
    const now = Date.now();
    const wait = (isLocked() ? 4000 : 1000) - (now - lastReloadAt);
    if (wait > 0) return schedule(wait);

    // A site that writes files while rendering would reload for ever
    const reloads = (storageGet(RELOADS_KEY) || []).filter((t) => now - t < LOOP_WINDOW_MS);
    if (!refreshWanted && (reloads.length >= LOOP_MAX_RELOADS || now < loopUntil)) {
      if (now >= loopUntil) loopUntil = now + LOOP_PAUSE_MS;
      updateStatus();
      return schedule(loopUntil - now + 50);
    }

    // Keep showing the last good page while the new one does not render
    checking = true;
    let ok = false;
    try {
      const ctl = new AbortController();
      const abort = setTimeout(() => ctl.abort(), 15000);
      const res = await fetch(location.href, { headers: { Accept: 'text/html' }, cache: 'no-store', signal: ctl.signal });
      // asked for the latest version of a page that was deleted: show that it is gone
      ok = res.ok || (refreshWanted && res.status === 404);
      const html = await res.text();
      if (res.ok && isCutOff(html)) ok = false;
      clearTimeout(abort);
    } catch (err) {
      ok = false;
      console.debug('[halley-hot] page not ready to refresh yet', err);
    }
    checking = false;
    if (!ok) {
      // Broken for now. The next change tries again; a few retries cover a server that is just starting.
      failedChecks += 1;
      return schedule(3000 * failedChecks);
    }
    failedChecks = 0;
    if (editsInFlight > 0 || isBusy()) return schedule(500);
    reloads.push(now);
    storageSet(RELOADS_KEY, reloads);
    reloadPage();
  }

  function reloadPage() {
    reloadStartedAt = Date.now();
    rememberShown();
    try {
      sessionStorage.setItem('__halley_scroll_y', String(window.scrollY));
    } catch (err) {
      if (!(err instanceof DOMException)) throw err; // storage blocked: scroll is not restored
    }
    window.location.reload();
  }

  // The editor asks for the latest version (end of a turn). Unless this page is provably current it
  // is reloaded, under the same conditions as always: not while someone is typing or an edit is being
  // saved, and not into an error page. Resolves once that is arranged, not when it happened.
  async function refresh() {
    const data = await fetchJournal();
    if (data && data.ok) takeChanges(data);
    if (data && data.ok && provable && !outdated && stale.size === 0 && !reloadAskedAt && editsInFlight === 0) return;
    refreshWanted = true;
    failedChecks = 0;
    schedule();
  }

  // ---------- Stylesheets ----------

  // Vite swaps stylesheets in place. The change counts as shown once a style element really changed.
  function watchStylesheet(file, block) {
    const entry = stale.get(file);
    if (!entry || entry.applying) return;
    entry.applying = true;
    const isIts = (node) => {
      const el = node && (node.nodeType === 1 ? node : node.parentElement);
      const id = el && el.closest ? (el.closest('style[data-vite-dev-id]') || el).getAttribute('data-vite-dev-id') : null;
      return Boolean(id) && id.split('?')[0].endsWith('/' + file);
    };
    let settled = false;
    const finish = (applied) => {
      if (settled) return;
      settled = true;
      obs.disconnect();
      entry.applying = false;
      // the rest of an .astro file may have changed as well
      if (applied && !(block && entry.asked) && stale.get(file) === entry) {
        stale.delete(file);
        if (entry.hash) shown.set(file, entry.hash);
        lastHarmlessAt = Date.now();
      } else if (stale.get(file) === entry) {
        // nothing was swapped: only a reload can show it
        entry.asked = true;
      }
      schedule();
    };
    const obs = new MutationObserver((records) => {
      for (const r of records) {
        if (isIts(r.target) || Array.from(r.addedNodes).some(isIts)) return finish(true);
      }
    });
    obs.observe(document.documentElement, { subtree: true, childList: true, characterData: true });
    setTimeout(() => finish(false), CSS_APPLY_MS);
  }

  // ---------- Connection ----------

  let transport = 'connecting'; // 'connecting' | 'live' | 'waiting' | 'down'
  let downSince = 0;
  let viteSocket = null;
  let real = null;
  let hmrUrl = '';
  let pingSeq = 0;
  let pongTimer = null;
  let pingTimer = null;
  let checkTimer = null;
  let checkDelay = 1000;
  let watcherSuspectUntil = 0;
  let missedCount = -1;
  let reason = '';
  let lastStatus = '';

  function status() {
    const now = Date.now();
    if (now < loopUntil) return { state: 'degraded', reason: 'loop' };
    if (transport === 'live') {
      return now < watcherSuspectUntil ? { state: 'degraded', reason: 'watcher' } : { state: 'live' };
    }
    if (transport === 'down' && now - downSince >= DEGRADED_AFTER_MS) return { state: 'degraded', reason: reason || 'socket' };
    return { state: transport === 'waiting' ? 'waiting' : 'connecting' };
  }
  function updateStatus(force) {
    // a hidden tab does not try to reconnect, so its socket being down says nothing
    if (!force && document.visibilityState === 'hidden' && transport !== 'live') return;
    const s = status();
    const key = s.state + ':' + (s.reason || '');
    if (key === lastStatus && !force) return;
    const was = lastStatus;
    lastStatus = key;
    if (s.state === 'degraded') console.warn('[halley-hot] live refresh is not working (' + s.reason + '); using the fallback');
    if (embedded) window.parent.postMessage({ type: 'halley:hot-status', state: s.state, reason: s.reason }, window.location.origin);
    // leave a trace on the server too
    if (s.state === 'degraded' || was.indexOf('degraded') === 0) void fetchJournal();
  }

  async function fetchJournal() {
    const s = status();
    const query = '?state=' + s.state + (s.reason ? '&reason=' + s.reason : '') + (seen >= 0 ? '&since=' + seen : '');
    const ctl = new AbortController();
    const abort = setTimeout(() => ctl.abort(), 8000);
    try {
      const res = await fetch(BASE + '/__editor/hot' + query, {
        cache: 'no-store',
        headers: { Accept: 'application/json' },
        signal: ctl.signal,
      });
      const data = await res.json();
      return res.ok ? data : { ok: false, waiting: res.status === 503 };
    } catch (err) {
      console.debug('[halley-hot] change journal not reachable', err);
      return null;
    } finally {
      clearTimeout(abort);
    }
  }

  function noteWatcher(data) {
    const missed = Number(data.missedByWatcher) || 0;
    if (missedCount >= 0 && missed > missedCount) watcherSuspectUntil = Date.now() + WATCHER_SUSPECT_MS;
    missedCount = missed;
  }

  // The socket is down: follow the changes over HTTP and try to get it back.
  function scheduleCheck(delay) {
    if (checkTimer) clearTimeout(checkTimer);
    checkTimer = setTimeout(() => {
      checkTimer = null;
      void check();
    }, delay);
  }
  async function check() {
    if (transport === 'live') return;
    // a tab nobody looks at catches up when it is shown again
    if (document.visibilityState === 'hidden') return;
    const data = await fetchJournal();
    if (transport === 'live') return;
    if (data && data.ok) {
      if (transport !== 'down') {
        transport = 'down';
        downSince = downSince || Date.now();
        checkDelay = 1000;
      }
      noteWatcher(data);
      takeChanges(data);
      if (needsReload()) schedule();
      updateStatus();
      // the token of a page from before a restart is refused: only a reload can reconnect it
      if (!outdated && !real) connect();
      scheduleCheck(checkDelay);
      checkDelay = Math.min(POLL_DEGRADED_MS, checkDelay * 2);
      return;
    }
    // Starting, asleep or offline: not a fault of live refresh, and nothing to show meanwhile
    transport = 'waiting';
    downSince = 0;
    updateStatus();
    scheduleCheck(checkDelay);
    checkDelay = Math.min(POLL_WAITING_MAX_MS, checkDelay * 1.5);
  }

  function lost(why) {
    if (pongTimer) clearTimeout(pongTimer);
    if (pingTimer) clearTimeout(pingTimer);
    pongTimer = pingTimer = null;
    reason = why;
    if (transport === 'live' || transport === 'connecting') {
      transport = 'down';
      downSince = Date.now();
      checkDelay = 1000;
      // let a restart or a proxy reconnect finish before asking
      scheduleCheck(500);
    }
    updateStatus();
    if (viteSocket) viteSocket.opened();
  }

  function ping(scan) {
    if (!real || real.readyState !== 1) return;
    if (pongTimer) clearTimeout(pongTimer);
    pingSeq += 1;
    real.send(JSON.stringify({ type: 'custom', event: 'halley:ping', data: { id: pingSeq, since: seen >= 0 ? seen : undefined, scan } }));
    const sock = real;
    pongTimer = setTimeout(() => {
      // open but silent: a proxy or a laptop's sleep cut the connection without telling anyone
      if (real === sock) {
        drop(sock);
        lost('silent');
      }
    }, PONG_TIMEOUT_MS);
  }
  function schedulePing() {
    if (pingTimer) clearTimeout(pingTimer);
    pingTimer = setTimeout(() => {
      if (document.visibilityState !== 'hidden') ping(true);
    }, Date.now() < watcherSuspectUntil ? HEARTBEAT_WATCHER_MS : HEARTBEAT_MS);
  }
  function drop(sock) {
    if (real === sock) real = null;
    try {
      sock.close();
    } catch (err) {
      console.debug('[halley-hot] closing a dead socket failed', err);
    }
  }

  function connect() {
    if (!hmrUrl) return;
    let sock;
    try {
      sock = new NativeWebSocket(hmrUrl, 'vite-hmr');
    } catch (err) {
      console.debug('[halley-hot] cannot open the live refresh socket', err);
      lost('socket');
      return;
    }
    real = sock;
    const giveUp = setTimeout(() => {
      if (real === sock && transport !== 'live') {
        drop(sock);
        lost('socket');
      }
    }, CONNECT_TIMEOUT_MS);
    sock.addEventListener('open', () => {
      if (real !== sock) return;
      viteSocket.opened();
      // not live before the dev server itself answered
      ping(false);
    });
    sock.addEventListener('message', (e) => {
      if (real === sock) onMessage(e.data, () => clearTimeout(giveUp));
    });
    sock.addEventListener('close', () => {
      clearTimeout(giveUp);
      if (real !== sock) return;
      real = null;
      lost('socket');
    });
  }

  let forwardedConnected = false;
  function onMessage(raw, onPong) {
    let msg = null;
    try {
      msg = JSON.parse(raw);
    } catch (err) {
      console.debug('[halley-hot] unreadable message', err);
      return;
    }
    if (msg.type === 'custom' && msg.event === 'halley:pong') {
      onPong();
      if (pongTimer) clearTimeout(pongTimer);
      pongTimer = null;
      if (checkTimer) clearTimeout(checkTimer);
      checkTimer = null;
      transport = 'live';
      downSince = 0;
      reason = '';
      noteWatcher(msg.data);
      // changes that were made while the socket was down come without a reload message
      const before = seen;
      takeChanges(msg.data);
      if (seen > before) {
        stale.forEach((s) => { if (!s.minor) s.asked = true; });
        undecided.forEach((c) => { c.asked = true; });
      }
      if (needsReload()) schedule(600);
      updateStatus();
      schedulePing();
      return;
    }
    if (msg.type === 'custom' && msg.event === 'halley:change') {
      takeChanges({ bootId: msg.data.bootId, revision: msg.data.rev, changes: [msg.data] });
      return;
    }
    if (msg.type === 'full-reload') {
      // It does not say which file it is about, but it follows the change at once. Older entries are
      // files Vite did not find on any page (yet): they wait for the end of the turn.
      const now = Date.now();
      reloadAskedAt = now;
      stale.forEach((s) => { if (now - s.at < RECENT_MS) s.asked = true; });
      undecided.forEach((c) => { if (now - c.at < RECENT_MS) c.asked = true; });
      failedChecks = 0;
      schedule();
      return;
    }
    if (msg.type === 'error') {
      // the preview keeps its last good page; the agent and the site checks report the error itself
      console.debug('[halley-hot] dev server error', msg.err && msg.err.message);
      return;
    }
    if (msg.type === 'connected') {
      if (forwardedConnected) return;
      forwardedConnected = true;
    }
    if (msg.type === 'update' && Array.isArray(msg.updates)) {
      for (const u of msg.updates) {
        const parts = String(u.path || '').split('?');
        const p = parts[0].replace(/^\\/+/, '');
        // The <style> block of an .astro file is a module of its own. It is sent along when the markup
        // changed too, but then after a request to reload.
        const block = /[?&]type=style(&|$)/.test('?' + (parts[1] || ''));
        if (block ? !(stale.get(p) || {}).asked : /\\.(css|scss|sass|less|styl|stylus|pcss|postcss)$/i.test(p)) watchStylesheet(p, block);
      }
    }
    viteSocket.deliver(raw);
  }

  // What Vite's client gets instead of a real socket. It never closes: Vite would answer that with
  // its own reconnect pings and an unconditional reload.
  class ViteSocket extends EventTarget {
    constructor(url) {
      super();
      this.url = String(url);
      this.protocol = 'vite-hmr';
      this.binaryType = 'blob';
      this.bufferedAmount = 0;
      this.extensions = '';
      this.readyState = 0;
      this.held = [];
    }
    opened() {
      if (this.readyState !== 0) return;
      this.readyState = 1;
      this.dispatchEvent(new Event('open'));
      const held = this.held;
      this.held = [];
      for (const raw of held) this.deliver(raw);
    }
    deliver(raw) {
      if (this.readyState === 0) this.held.push(raw);
      else this.dispatchEvent(new MessageEvent('message', { data: raw }));
    }
    send(data) {
      if (real && real.readyState === 1) real.send(data);
    }
    close() {}
  }

  window.WebSocket = new Proxy(NativeWebSocket, {
    construct(target, args) {
      const protocols = [].concat(args[1] || []);
      if (viteSocket || protocols.indexOf('vite-hmr') < 0) return Reflect.construct(target, args);
      hmrUrl = String(args[0]);
      viteSocket = new ViteSocket(hmrUrl);
      connect();
      return viteSocket;
    },
  });

  // Vite's client did not start (blocked or failed to load): still follow the changes over HTTP.
  window.addEventListener('load', () => {
    setTimeout(() => {
      if (!viteSocket) lost('client');
    }, 5000);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') return;
    if (transport === 'live') ping(true);
    else {
      if (lastStatus.indexOf('degraded') !== 0) downSince = Date.now();
      checkDelay = 1000;
      scheduleCheck(0);
    }
  });
  // status() depends on time as well (grace periods running out)
  setInterval(() => updateStatus(), 1000);

  window.__HALLEY_HOT__ = {
    beginEdit,
    refresh,
    /** Call before reloading the page for another reason: it will show what is on disk now. */
    rememberShown,
    setGuards: (guards) => { isBusy = guards.isBusy; isLocked = guards.isLocked; },
    announce: () => updateStatus(true),
    /** For diagnostics and tests. */
    inspect: () => ({ status: status(), transport, boot, seen, outdated, stale: Array.from(stale.keys()), reloadAskedAt }),
  };
})();
`;
}
