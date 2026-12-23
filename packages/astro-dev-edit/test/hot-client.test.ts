import vm from 'node:vm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildHotClientScript } from '../src/hot-client.js';

/**
 * Runs the real script against a fake page, so the order of file events, answers and Vite messages
 * can be chosen. The browser suites (tests/live-refresh*.test.ts) cover the real thing.
 */
function openPage(store = new Map<string, string>()) {
  const sockets: FakeSocket[] = [];
  const observers: Array<(records: unknown[]) => void> = [];
  class FakeSocket extends EventTarget {
    readyState = 0;
    sent: Array<{ event: string; data: { id: number } }> = [];
    constructor(readonly url: string) {
      super();
      sockets.push(this);
    }
    send(raw: string) {
      this.sent.push(JSON.parse(raw));
    }
    close() {
      this.readyState = 3;
    }
  }
  const server = { bootId: 'b1', revision: 0, pageStatus: 200, html: '<html><script>__HALLEY_HOT__</script></html>', up: true, missedByWatcher: 0 };
  const changes: Array<{ rev: number; file: string; kind: string; hash: string }> = [];
  const page = { reloads: 0, pageRequests: 0, busy: false, posted: [] as Array<{ type: string; state?: string; reason?: string }>, journalQueries: [] as string[] };
  const documentTarget = Object.assign(new EventTarget(), { visibilityState: 'visible', documentElement: {} });
  const win = Object.assign(new EventTarget(), {
    WebSocket: FakeSocket,
    scrollY: 0,
    parent: { postMessage: (m: { type: string }) => page.posted.push(m) },
    location: { href: 'http://x/p/s/site/', pathname: '/p/s/site/', origin: 'http://x', reload: () => (page.reloads += 1) },
  });
  const snapshot = (since: number) => ({ ...server, ok: true, truncated: false, changes: changes.filter((c) => c.rev > since) });
  const sandbox: Record<string, unknown> = {
    window: win,
    document: documentTarget,
    location: win.location,
    performance: { getEntriesByType: () => [{ serverTiming: [{ name: 'halley-rev', description: 'b1:0' }] }] },
    sessionStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) },
    fetch: async (url: string) => {
      if (url.includes('/__editor/hot')) {
        page.journalQueries.push(url);
        if (!server.up) return { ok: false, status: 503, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => snapshot(Number(/since=(\d+)/.exec(url)?.[1] ?? server.revision)) };
      }
      page.pageRequests += 1;
      return { ok: server.pageStatus === 200, status: server.pageStatus, text: async () => server.html };
    },
    MutationObserver: class {
      constructor(cb: (r: unknown[]) => void) {
        observers.push(cb);
      }
      observe() {}
      disconnect() {}
    },
    console: { debug() {}, warn() {}, log() {} },
    setTimeout: (...a: Parameters<typeof setTimeout>) => setTimeout(...a),
    clearTimeout: (t: NodeJS.Timeout) => clearTimeout(t),
    setInterval: (...a: Parameters<typeof setInterval>) => setInterval(...a),
    Date, EventTarget, Event, MessageEvent, AbortController, DOMException, Map, Set, Promise,
  };
  vm.runInNewContext(buildHotClientScript('/p/s/site'), sandbox);
  type Hot = {
    beginEdit(sent: string): (r?: { file: string; hash: string; previousHash: string }) => void;
    refresh(): Promise<void>;
    setGuards(g: { isBusy: () => boolean; isLocked: () => boolean }): void;
    inspect(): { status: { state: string; reason?: string }; stale: string[]; transport: string };
  };
  const hot = (win as unknown as { __HALLEY_HOT__: Hot }).__HALLEY_HOT__;
  hot.setGuards({ isBusy: () => page.busy, isLocked: () => false });
  const vite = new (win.WebSocket as unknown as new (u: string, p: string) => EventTarget)('ws://x/hmr', 'vite-hmr');
  void vite;

  const emit = (msg: unknown) => sockets.at(-1)!.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(msg) }));
  const pong = () => emit({ type: 'custom', event: 'halley:pong', data: { id: sockets.at(-1)!.sent.at(-1)!.data.id, ...snapshot(server.revision) } });
  return {
    page,
    server,
    hot,
    sockets,
    document: documentTarget,
    async connect() {
      const s = sockets.at(-1)!;
      s.readyState = 1;
      s.dispatchEvent(new Event('open'));
      pong();
      await vi.advanceTimersByTimeAsync(5_000);
      expect(hot.inspect().status).toEqual({ state: 'live' });
    },
    /** The file watcher reports a write; with `asked` Vite wants a reload for it. */
    change(file: string, hash: string, asked = true) {
      server.revision += 1;
      const c = { rev: server.revision, file, kind: 'change', hash };
      changes.push(c);
      emit({ type: 'custom', event: 'halley:change', data: { bootId: server.bootId, ...c } });
      if (asked) emit({ type: 'full-reload' });
    },
    /** Vite swaps the <style> block of an .astro file. */
    styleBlock(file: string) {
      emit({ type: 'update', updates: [{ type: 'js-update', path: `/${file}?astro&type=style&index=0&lang.css`, acceptedPath: '' }] });
      const style = { nodeType: 1, getAttribute: () => `/repo/${file}?astro&type=style`, closest: () => style };
      observers.splice(0).forEach((cb) => cb([{ target: style, addedNodes: [] }]));
    },
    dropSocket() {
      sockets.at(-1)!.readyState = 3;
      sockets.at(-1)!.dispatchEvent(new Event('close'));
    },
    wait: (ms: number) => vi.advanceTimersByTimeAsync(ms),
  };
}

const INDEX = 'src/pages/index.astro';

describe('live refresh client', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('reloads for a change of the page, once', async () => {
    const t = openPage();
    await t.connect();
    t.change(INDEX, 'agent');
    await t.wait(3_000);
    expect(t.page.reloads).toBe(1);
  });

  it('does not reload for quick own edits whose file events arrive late', async () => {
    const t = openPage();
    await t.connect();
    const first = t.hot.beginEdit('h0');
    first({ file: INDEX, hash: 'h1', previousHash: 'h0' });
    const second = t.hot.beginEdit('h1');
    t.change(INDEX, 'h1');
    second({ file: INDEX, hash: 'h0', previousHash: 'h1' });
    t.change(INDEX, 'h0');
    await t.wait(10_000);
    expect(t.page.reloads).toBe(0);
    expect(t.hot.inspect().stale).toEqual([]);
    // the same content written again by someone else is a change
    t.change(INDEX, 'h1');
    await t.wait(3_000);
    expect(t.page.reloads).toBe(1);
  });

  it('does not reload for an own edit because of an older change no page uses', async () => {
    const t = openPage();
    await t.connect();
    t.change('src/components/New.astro', 'n1', false);
    await t.wait(10_000);
    t.hot.beginEdit('h0')({ file: INDEX, hash: 'h1', previousHash: 'h0' });
    t.change(INDEX, 'h1');
    await t.wait(10_000);
    expect(t.page.reloads).toBe(0);
    // the end of the turn picks it up
    await t.hot.refresh();
    await t.wait(3_000);
    expect(t.page.reloads).toBe(1);
  });

  it('swaps a style-only change, but not over markup that still has to be shown', async () => {
    const t = openPage();
    await t.connect();
    t.change('src/components/Header.astro', 's1', false);
    t.styleBlock('src/components/Header.astro');
    await t.wait(5_000);
    expect(t.page.reloads).toBe(0);
    expect(t.hot.inspect().stale).toEqual([]);

    t.page.busy = true;
    t.change('src/components/Header.astro', 'markup');
    await t.wait(1_000);
    t.change('src/components/Header.astro', 'markup+style', false);
    t.styleBlock('src/components/Header.astro');
    await t.wait(5_000);
    expect(t.page.reloads).toBe(0);
    t.page.busy = false;
    await t.wait(3_000);
    expect(t.page.reloads).toBe(1);
  });

  it('uses what an earlier page showed only for the load it was saved for', async () => {
    const saved = JSON.stringify({ at: Date.now(), files: { [INDEX]: 'old' } });
    const store = new Map(['__halley_hot_known:/p/s/site'].map((k) => [k, saved]));
    openPage(store);
    const t = openPage(store);
    await t.connect();
    t.hot.beginEdit('newer')({ file: INDEX, hash: 'mine', previousHash: 'newer' });
    await t.wait(10_000);
    expect(t.page.reloads).toBe(0);
  });

  it('shows changes of files in src/pages that are not pages', async () => {
    const t = openPage();
    await t.connect();
    t.change('src/pages/about.astro', 'x');
    await t.wait(5_000);
    expect(t.page.reloads).toBe(0);
    t.change('src/pages/_components/Hero.astro', 'x');
    await t.wait(3_000);
    expect(t.page.reloads).toBe(1);
  });

  it('a refresh request waits for typing and for an edit being saved', async () => {
    const t = openPage();
    await t.connect();
    t.page.busy = true;
    t.change(INDEX, 'agent');
    await t.hot.refresh();
    await t.wait(20_000);
    expect(t.page.reloads).toBe(0);
    const done = t.hot.beginEdit('h0');
    t.page.busy = false;
    await t.wait(5_000);
    expect(t.page.reloads).toBe(0);
    done();
    await t.wait(3_000);
    expect(t.page.reloads).toBe(1);
  });

  it('a refresh request keeps the last good page while the new one is broken', async () => {
    const t = openPage();
    await t.connect();
    t.server.pageStatus = 500;
    t.change(INDEX, 'broken');
    await t.hot.refresh();
    await t.wait(120_000);
    expect(t.page.reloads).toBe(0);
    const asked = t.page.pageRequests;
    expect(asked).toBeLessThan(15); // gives up asking until something changes
    t.server.pageStatus = 200;
    t.change('src/lib/x.ts', 'fixed');
    await t.wait(3_000);
    expect(t.page.reloads).toBe(1);
  });

  it.each([
    ['before anything was sent', '<script type="module" src="/@vite/client"></script>'],
    ['halfway', '<html><script>__HALLEY_HOT__</script><h1>Hi</h1><script type="module" src="/p/s/@vite/client"></script>'],
  ])('keeps the last good page when a component fails %s, although the answer is 200', async (_when, html) => {
    const t = openPage();
    await t.connect();
    const whole = t.server.html;
    t.server.html = html;
    t.change('src/components/Hero.astro', 'broken');
    await t.wait(10_000);
    expect(t.page.reloads).toBe(0);
    t.server.html = whole;
    t.change('src/components/Hero.astro', 'fixed');
    await t.wait(3_000);
    expect(t.page.reloads).toBe(1);
  });

  it('a refresh request does nothing when the page is current', async () => {
    const t = openPage();
    await t.connect();
    await t.hot.refresh();
    await t.wait(10_000);
    expect(t.page.reloads).toBe(0);
  });

  it('recovers when the page was broken at a server restart and is fixed much later', async () => {
    const t = openPage();
    await t.connect();
    t.server.bootId = 'b2';
    t.server.revision = 0;
    t.server.pageStatus = 500;
    t.dropSocket();
    await t.wait(90_000);
    expect(t.page.reloads).toBe(0);
    t.server.pageStatus = 200;
    t.server.revision = 1;
    await t.wait(8_000);
    expect(t.page.reloads).toBe(1);
  });

  it('a hidden tab does not report a dropped socket as broken; a visible one does', async () => {
    const t = openPage();
    await t.connect();
    t.document.visibilityState = 'hidden';
    t.dropSocket();
    await t.wait(60_000);
    expect(t.page.posted.some((m) => m.state === 'degraded')).toBe(false);
    expect(t.page.journalQueries.some((q) => q.includes('degraded'))).toBe(false);
    t.document.visibilityState = 'visible';
    t.document.dispatchEvent(new Event('visibilitychange'));
    await t.wait(4_000);
    expect(t.page.posted.some((m) => m.state === 'degraded')).toBe(false);
    await t.wait(10_000);
    expect(t.page.posted.at(-1)).toMatchObject({ state: 'degraded', reason: 'socket' });
  });

  it('does not reload or report anything while the workspace is asleep', async () => {
    const t = openPage();
    await t.connect();
    t.server.up = false;
    t.dropSocket();
    await t.wait(120_000);
    expect(t.hot.inspect().status).toEqual({ state: 'waiting' });
    expect(t.page.reloads + t.page.pageRequests).toBe(0);
  });
});
