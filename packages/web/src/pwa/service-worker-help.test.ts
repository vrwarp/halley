import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it, vi } from 'vitest';

// Halley Help on broken days, in the Service Worker (HALLEY_PREVIEW_SW_JS): the help bundle and the
// layer-2 help page are precached in Help's own versioned cache; "answered, but wrong" counts as down
// (5xx, no answer in time, or HTML without Halley's mark); a dead preview tab gets the same help page;
// and Background Sync sends the waiting tray.

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const previewProxyPath = path.resolve(__dirname, '../../../control-plane/src/proxy/preview-proxy.ts');
const ORIGIN = 'https://halley.test';
const HELP_PAGE = '<!doctype html><html><head><title>Halley Help</title></head><body><div id="halley-help-page"></div></body></html>';

function swSource(helpVersion = 'h1'): string {
  const src = fs.readFileSync(previewProxyPath, 'utf8');
  const m = src.match(/export const HALLEY_PREVIEW_SW_JS = `([\s\S]*?)`\.trimStart\(\);/);
  if (!m) throw new Error('HALLEY_PREVIEW_SW_JS not found');
  return (new Function(`return \`${m[1]}\`;`) as () => string)().replace('__HALLEY_SW_VERSION__', 'v1').replace('__HALLEY_HELP_VERSION__', helpVersion);
}

function halley(body: string, init: ResponseInit = {}, type = 'text/html'): Response {
  return new Response(body, { status: 200, ...init, headers: { 'Content-Type': type, 'X-Halley': '1', ...(init.headers as Record<string, string> | undefined) } });
}

class FakeCaches {
  stores = new Map<string, Map<string, Response>>();
  async open(name: string) {
    let m = this.stores.get(name);
    if (!m) this.stores.set(name, (m = new Map()));
    const key = (r: RequestInfo | URL) => new URL(typeof r === 'string' ? r : r instanceof URL ? r.href : r.url, ORIGIN).pathname;
    return {
      put: async (r: RequestInfo | URL, res: Response) => void m!.set(key(r), res.clone()),
      match: async (r: RequestInfo | URL) => m!.get(key(r))?.clone(),
      addAll: async (urls: string[]) => {
        for (const u of urls) m!.set(u, halley('x'));
      },
    };
  }
  async match(r: RequestInfo | URL) {
    const k = new URL(typeof r === 'string' ? r : r instanceof URL ? r.href : r.url, ORIGIN).pathname;
    for (const m of this.stores.values()) if (m.has(k)) return m.get(k)!.clone();
    return undefined;
  }
  async keys() {
    return [...this.stores.keys()];
  }
  async delete(name: string) {
    return this.stores.delete(name);
  }
}

function createSw(opts: { fetch: (input: unknown, init?: RequestInit) => Promise<Response>; helpVersion?: string; caches?: FakeCaches; online?: boolean; idb?: IDBFactory; clientUrls?: Record<string, string> }) {
  const listeners = new Map<string, (e: unknown) => void>();
  const caches = opts.caches ?? new FakeCaches();
  const fetchFn = vi.fn(opts.fetch);
  const posted: unknown[] = [];
  const self = {
    location: new URL(`${ORIGIN}/halley-preview-sw.js`),
    registration: { active: null as unknown },
    navigator: { onLine: opts.online ?? true },
    addEventListener: (type: string, fn: (e: unknown) => void) => listeners.set(type, fn),
    skipWaiting: vi.fn(),
    clients: {
      claim: vi.fn(),
      get: vi.fn(async (id: string) => (opts.clientUrls?.[id] ? { url: opts.clientUrls[id] } : undefined)),
      matchAll: vi.fn(async () => [{ postMessage: (m: unknown) => posted.push(m) }]),
    },
  };
  // In a Service Worker, relative addresses resolve against its own origin
  class SwRequest extends Request {
    constructor(input: RequestInfo | URL, init?: RequestInit) {
      super(typeof input === 'string' ? new URL(input, ORIGIN) : input, init);
    }
  }
  const ctx = vm.createContext({ self, caches, fetch: fetchFn, indexedDB: opts.idb, URL, Map, Promise, Response, Request: SwRequest, Headers, console, TypeError, Error, String, Boolean, Object, JSON, setTimeout, clearTimeout, Date, encodeURIComponent });
  vm.runInContext(swSource(opts.helpVersion), ctx);
  const waitUntil = async (type: string, extra: Record<string, unknown> = {}) => {
    let p: Promise<unknown> = Promise.resolve();
    listeners.get(type)!({ ...extra, waitUntil: (x: Promise<unknown>) => (p = x) });
    return p;
  };
  const navigate = async (pathname: string, extra: { clientId?: string } = {}) => {
    const respondWith = vi.fn();
    listeners.get('fetch')!({ request: { url: `${ORIGIN}${pathname}`, method: 'GET', mode: 'navigate', headers: new Headers(), referrer: '' }, clientId: extra.clientId ?? '', resultingClientId: 'r1', respondWith });
    expect(respondWith).toHaveBeenCalledTimes(1);
    return respondWith.mock.calls[0]![0] as Promise<Response>;
  };
  const get = async (pathname: string, clientId: string) => {
    const respondWith = vi.fn();
    listeners.get('fetch')!({ request: { url: `${ORIGIN}${pathname}`, method: 'GET', mode: 'cors', headers: new Headers(), referrer: '', redirect: 'follow' }, clientId, respondWith });
    return respondWith.mock.calls[0]?.[0] as Promise<Response> | undefined;
  };
  return { caches, fetchFn, waitUntil, navigate, get, posted, self };
}

/** A network where Halley's help files exist. */
function helpFilesFetch(extra: (url: string, init?: RequestInit) => Promise<Response> | null = () => null) {
  return async (input: unknown, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : (input as Request).url;
    const p = new URL(url, ORIGIN).pathname;
    const other = extra(p, init);
    if (other) return other;
    if (p === '/offline.html') return halley(HELP_PAGE);
    if (p === '/help-lite/help.js') return halley('window.HalleyHelpLite={}', {}, 'application/javascript');
    if (p === '/help-lite/config.json') return halley('{"v":1}', {}, 'application/json');
    return halley('<html>Halley</html>');
  };
}

async function installed(opts: Parameters<typeof createSw>[0]) {
  const sw = createSw(opts);
  await sw.waitUntil('install');
  return sw;
}

afterEach(() => {
  vi.useRealTimers();
});

describe('the Service Worker on broken days', () => {
  it('precaches the help page, the help bundle and its settings in Help’s own versioned cache, fetched fresh', async () => {
    const sw = await installed({ fetch: helpFilesFetch() });
    const help = sw.caches.stores.get('halley-help-h1')!;
    expect([...help.keys()].sort()).toEqual(['/help-lite/config.json', '/help-lite/help.js', '/offline.html']);
    const fresh = sw.fetchFn.mock.calls.filter(([r]) => r instanceof Request).map(([r]) => (r as Request).cache);
    expect(fresh).toEqual(['reload', 'reload', 'reload']);
    // The app's bundles live elsewhere: no shared entries
    expect([...(sw.caches.stores.get('halley-shell-v1')?.keys() ?? [])]).not.toContain('/help-lite/help.js');
  });

  it('refreshes the help files after an update and only then drops the old help cache', async () => {
    const caches = new FakeCaches();
    await installed({ fetch: helpFilesFetch(), caches, helpVersion: 'old' });
    // The new version's help files can't be fetched: the old ones stay
    const failing = await installed({ fetch: async () => Promise.reject(new TypeError('offline')), caches, helpVersion: 'new1' });
    await failing.waitUntil('activate');
    expect(caches.stores.has('halley-help-old')).toBe(true);
    // They can: the new help cache replaces the old one
    const ok = await installed({ fetch: helpFilesFetch(), caches, helpVersion: 'new2' });
    await ok.waitUntil('activate');
    expect(caches.stores.has('halley-help-new2')).toBe(true);
    expect(caches.stores.has('halley-help-old')).toBe(false);
  });

  it('opens the help bundle with the main bundle deleted from the cache and Halley away', async () => {
    const caches = new FakeCaches();
    const sw = await installed({ fetch: helpFilesFetch(), caches, clientUrls: { app: `${ORIGIN}/` } });
    caches.stores.delete('halley-shell-v1');
    sw.fetchFn.mockImplementation(async () => Promise.reject(new TypeError('Failed to fetch')));
    const bundle = await sw.get('/help-lite/help.js', 'app');
    expect(await bundle!.text()).toContain('HalleyHelpLite');
    const page = await sw.navigate('/');
    expect(await page.text()).toContain('halley-help-page');
  });

  it('serves the help page when a page load fails, saying why (offline, unreachable)', async () => {
    const sw = await installed({ fetch: helpFilesFetch((p) => (p === '/' ? Promise.reject(new TypeError('Failed to fetch')) : null)) });
    const res = await sw.navigate('/');
    expect(res.headers.get('X-Halley-Help')).toBe('unreachable');
    expect(await res.text()).toContain('<meta name="halley-reason" content="unreachable"><meta name="halley-where" content="app">');
    sw.self.navigator.onLine = false;
    expect((await sw.navigate('/')).headers.get('X-Halley-Help')).toBe('offline');
  });

  it('fix round 3 (theme D): a page load carries a request id, and the help page is told which one failed', async () => {
    const seen: Array<string | null> = [];
    const files = helpFilesFetch();
    const sw = await installed({
      fetch: async (input: unknown, init?: RequestInit) => {
        const url = typeof input === 'string' ? input : (input as Request).url;
        if (new URL(url, ORIGIN).pathname !== '/') return files(input, init);
        seen.push(typeof input === 'string' ? null : (input as Request).headers.get('X-Request-Id'));
        return new Response('<h1>502 Bad Gateway</h1>', { status: 502, headers: { 'Content-Type': 'text/html' } });
      },
    });
    const res = await sw.navigate('/');
    expect(seen[0]).toMatch(/^b-sw[a-z0-9]+-\d+$/);
    expect(await res.text()).toContain(`<meta name="halley-nav" content="${seen[0]}|502|`);
  });

  it('"answered, but wrong" counts as down: a NAS 502 page, Halley’s own 5xx, or HTML without Halley’s mark', async () => {
    let answer: Response = halley('');
    const sw = await installed({ fetch: helpFilesFetch((p) => (p === '/' ? Promise.resolve(answer.clone()) : null)) });
    answer = new Response('<h1>502 Bad Gateway</h1>', { status: 502, headers: { 'Content-Type': 'text/html', 'X-Halley-Practice': 'server_502' } });
    let res = await sw.navigate('/');
    expect(res.headers.get('X-Halley-Help')).toBe('5xx');
    expect(await res.text()).toContain('<meta name="halley-practice" content="server_502">');
    answer = halley('oops', { status: 500 });
    expect((await sw.navigate('/')).headers.get('X-Halley-Help')).toBe('5xx');
    answer = new Response('<html>Router login</html>', { status: 200, headers: { 'Content-Type': 'text/html' } });
    expect((await sw.navigate('/')).headers.get('X-Halley-Help')).toBe('not_halley');
    answer = halley('<html>Halley</html>');
    res = await sw.navigate('/');
    expect(res.headers.get('X-Halley-Help')).toBeNull();
    expect(await res.text()).toBe('<html>Halley</html>');
  });

  it('a page that doesn’t answer in time gets the help page (the server hangs)', async () => {
    vi.useFakeTimers();
    const sw = createSw({ fetch: helpFilesFetch((p) => (p === '/' ? new Promise<Response>(() => {}) : null)) });
    const install = sw.waitUntil('install');
    await vi.runOnlyPendingTimersAsync();
    await install;
    const pending = sw.navigate('/');
    await vi.advanceTimersByTimeAsync(8_100);
    expect((await pending).headers.get('X-Halley-Help')).toBe('hang');
  });

  it('a dead preview tab shows the same help page; Halley’s own preview pages pass through untouched', async () => {
    let answer: () => Promise<Response> = async () => halley('starting', { status: 503 });
    const sw = await installed({ fetch: helpFilesFetch((p) => (p.startsWith('/p/') || p.startsWith('/__halley_p/') ? answer() : null)) });
    // The preview proxy's own starting page (503, Halley's mark): untouched
    let res = await sw.navigate('/p/sess-1/');
    expect(res.status).toBe(503);
    expect(await res.text()).toBe('starting');
    // A NAS's error page in front of a dead Halley: the help page, for the preview
    answer = async () => new Response('<h1>502 Bad Gateway</h1>', { status: 502, headers: { 'Content-Type': 'text/html' } });
    res = await sw.navigate('/p/sess-1/');
    expect(await res.text()).toContain('<meta name="halley-where" content="preview">');
    answer = async () => Promise.reject(new TypeError('Failed to fetch'));
    expect((await sw.navigate('/__halley_p/sess-1/')).headers.get('X-Halley-Help')).toBe('unreachable');
    // A redirect passes through
    answer = async () => Response.redirect(`${ORIGIN}/p/sess-1/home/`, 302);
    expect((await sw.navigate('/p/sess-1/')).status).toBe(302);
  });

  it('never rewrites Help’s own files into a preview (the help page over a dead preview loads its bundle)', async () => {
    const sw = await installed({ fetch: helpFilesFetch(), clientUrls: { preview: `${ORIGIN}/p/sess-1/` } });
    const res = await sw.get('/help-lite/help.js', 'preview');
    expect(await res!.text()).toContain('HalleyHelpLite');
    expect(sw.fetchFn.mock.calls.some(([u]) => String(u).includes('/__halley_p/'))).toBe(false);
  });

  it('keeps fresher help settings the app sends, for broken days', async () => {
    const sw = await installed({ fetch: helpFilesFetch() });
    await sw.waitUntil('message', { data: { type: 'HELP_CONFIG', config: { v: 1, contacts: [{ name: 'Joy' }] } } });
    const kept = await sw.caches.match('/help-lite/config.json');
    expect(await kept!.json()).toEqual({ v: 1, contacts: [{ name: 'Joy' }] });
  });

  it('Background Sync sends the waiting tray in order and stops while Halley is still away', async () => {
    const idb = new IDBFactory();
    await new Promise<void>((resolve, reject) => {
      const open = idb.open('halley-help-tray', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('items', { keyPath: 'id' });
      open.onsuccess = () => {
        const tx = open.result.transaction('items', 'readwrite');
        tx.objectStore('items').put({ id: 'b', order: 2, kind: 'enrich', code: 'HLP-7K2Q-M4XA', at: 2, body: { words: 'more', trayId: 'bbbbbbbb' } });
        tx.objectStore('items').put({ id: 'a', order: 1, kind: 'file', code: 'HLP-7K2Q-M4XA', at: 1, body: { code: 'HLP-7K2Q-M4XA', queued: { trayId: 'aaaaaaaa', at: 1, sentAt: 1 } } });
        tx.oncomplete = () => {
          open.result.close();
          resolve();
        };
      };
      open.onerror = () => reject(open.error);
    });
    let away = true;
    const sent: Array<{ url: string; body: { queued?: { sentAt: number } } }> = [];
    const sw = await installed({
      idb,
      fetch: helpFilesFetch((p, init) => {
        if (!p.startsWith('/api/help/')) return null;
        if (away) return Promise.resolve(new Response('<h1>502</h1>', { status: 502 }));
        sent.push({ url: p, body: JSON.parse(String(init!.body)) });
        return Promise.resolve(halley('{}', { status: 201 }, 'application/json'));
      }),
    });
    await expect(sw.waitUntil('sync', { tag: 'halley-help-tray' })).rejects.toThrow(/not taking the waiting tray/);
    expect(sent).toEqual([]);
    away = false;
    await sw.waitUntil('sync', { tag: 'halley-help-tray' });
    expect(sent.map((s) => s.url)).toEqual(['/api/help/cases', '/api/help/cases/HLP-7K2Q-M4XA/enrich']);
    expect(sent[0]!.body.queued!.sentAt).toBeGreaterThan(1);
    expect(sw.posted).toEqual([{ type: 'HELP_TRAY_SENT', sent: 2 }]);
  });

  it('a waiting case sent by Background Sync carries the replay frames the phone kept with it (fix round 1 leftover)', async () => {
    const idb = new IDBFactory();
    const frames = [{ v: 1, t: 1, seq: 1, kind: 'dom', vw: 390, vh: 844, nodes: [] }];
    await new Promise<void>((resolve, reject) => {
      const open = idb.open('halley-help-tray', 1);
      open.onupgradeneeded = () => open.result.createObjectStore('items', { keyPath: 'id' });
      open.onsuccess = () => {
        const tx = open.result.transaction('items', 'readwrite');
        tx.objectStore('items').put({ id: 'a', order: 1, kind: 'file', code: 'HLP-7K2Q-M4XA', at: 1, body: { code: 'HLP-7K2Q-M4XA', queued: { trayId: 'aaaaaaaa', at: 1, sentAt: 1 } }, replay: frames });
        tx.oncomplete = () => {
          open.result.close();
          resolve();
        };
      };
      open.onerror = () => reject(open.error);
    });
    const sent: Array<{ url: string; body: unknown }> = [];
    const sw = await installed({
      idb,
      fetch: helpFilesFetch((p, init) => {
        if (!p.startsWith('/api/help/')) return null;
        sent.push({ url: p, body: JSON.parse(String(init!.body)) });
        return Promise.resolve(halley('{}', { status: 201 }, 'application/json'));
      }),
    });
    await sw.waitUntil('sync', { tag: 'halley-help-tray' });
    expect(sent.map((s) => s.url)).toEqual(['/api/help/cases', '/api/help/cases/HLP-7K2Q-M4XA/replay']);
    expect(sent[1]!.body).toEqual({ events: frames });
  });
});
