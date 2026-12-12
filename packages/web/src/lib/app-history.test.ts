import { afterEach, describe, expect, it } from 'vitest';
import { AppHistory, readEntryState, type HistoryWindow } from './app-history.js';

/**
 * A small model of a browser tab's session history: push truncates forward entries, traversals
 * are asynchronous and fire `popstate`, traversing past either end does nothing.
 */
class FakeTab implements HistoryWindow {
  entries: Array<{ state: unknown; url: string }>;
  index = 0;
  private popListeners = new Set<(e: { state: unknown }) => void>();
  history = {
    get state() {
      return tab.entries[tab.index]!.state;
    },
    pushState: (data: unknown, _u: string, url?: string | null) => {
      this.entries.splice(this.index + 1);
      this.entries.push({ state: structuredClone(data), url: this.resolve(url) });
      this.index++;
    },
    replaceState: (data: unknown, _u: string, url?: string | null) => {
      this.entries[this.index] = { state: structuredClone(data), url: this.resolve(url) };
    },
    go: (delta: number) => {
      setTimeout(() => {
        const next = this.index + delta;
        if (delta === 0 || next < 0 || next >= this.entries.length) return;
        this.index = next;
        for (const fn of [...this.popListeners]) fn({ state: this.entries[next]!.state });
      }, 1);
    },
  };
  location = {
    get href() {
      return tab.entries[tab.index]!.url;
    },
  };
  constructor(url = 'https://app.test/', state: unknown = null) {
    this.entries = [{ state, url }];
    // eslint-disable-next-line @typescript-eslint/no-this-alias
    tab = this;
  }
  private resolve(url?: string | null) {
    return url ? new URL(url, this.location.href).href : this.location.href;
  }
  addEventListener(_t: 'popstate', fn: (e: { state: unknown }) => void) {
    this.popListeners.add(fn);
  }
  removeEventListener(_t: 'popstate', fn: (e: { state: unknown }) => void) {
    this.popListeners.delete(fn);
  }
  setTimeout(fn: () => void, ms: number) {
    return setTimeout(fn, ms);
  }
  clearTimeout(h: unknown) {
    clearTimeout(h as ReturnType<typeof setTimeout>);
  }
  /** What the user sees as the history stack: paths, with overlay tokens. */
  describe() {
    return this.entries.map((e, i) => {
      const s = readEntryState(e.state);
      const u = new URL(e.url);
      return `${i === this.index ? '*' : ''}${u.pathname}${u.search}${s?.overlay ? `#${s.overlay.split('#')[0]}` : ''}`;
    });
  }
}
let tab: FakeTab;

const settle = () => new Promise((r) => setTimeout(r, 30));

let ctl: AppHistory | null = null;
afterEach(() => {
  ctl?.dispose();
  ctl = null;
});

function start(url?: string, state?: unknown) {
  const t = new FakeTab(url, state);
  ctl = new AppHistory(t);
  return { t, ctl };
}

describe('AppHistory overlays', () => {
  it('gives an open overlay its own entry; Back closes it and stays on the screen', async () => {
    const { t, ctl } = start();
    let closed = 0;
    ctl.openOverlay(() => closed++, 'sheet');
    await settle();
    expect(t.describe()).toEqual(['/', '*/#sheet']);
    t.history.go(-1);
    await settle();
    expect(closed).toBe(1);
    expect(t.describe()).toEqual(['*/', '/#sheet']);
    expect(ctl.debugState().open).toEqual([]);
  });

  it('closing in-app pops the entry, so the next Back is not a dead press', async () => {
    const { t, ctl } = start();
    const tok = ctl.openOverlay(() => {}, 'modal');
    await settle();
    ctl.closeOverlays([tok]);
    await settle();
    expect(t.index).toBe(0);
    expect(ctl.debugState().pushed).toEqual([]);
  });

  it('swapping one overlay for another in the same tick leaves a single entry', async () => {
    const { t, ctl } = start();
    const a = ctl.openOverlay(() => {}, 'menu');
    await settle();
    ctl.closeOverlays([a]);
    ctl.openOverlay(() => {}, 'publish');
    await settle();
    expect(t.describe()).toEqual(['/', '*/#publish']);
  });

  it('nested overlays close one Back at a time, top first', async () => {
    const { t, ctl } = start();
    const order: string[] = [];
    ctl.openOverlay(() => order.push('menu'), 'menu');
    ctl.openOverlay(() => order.push('checkpoints'), 'checkpoints');
    await settle();
    expect(t.describe()).toEqual(['/', '/#menu', '*/#checkpoints']);
    t.history.go(-1);
    await settle();
    expect(order).toEqual(['checkpoints']);
    t.history.go(-1);
    await settle();
    expect(order).toEqual(['checkpoints', 'menu']);
  });

  it('reports the traversal it makes to close an overlay in-app, not a Back the person pressed', async () => {
    const { t, ctl } = start('https://app.test/?session=s1');
    let pops = 0;
    const off = ctl.onOverlayPop(() => pops++);
    const tok = ctl.openOverlay(() => {}, 'new-page');
    await settle();
    ctl.closeOverlays([tok]);
    await settle();
    expect(t.index).toBe(0);
    expect(pops).toBe(1);

    // The person's own Back closes the overlay too, but that traversal is theirs
    ctl.openOverlay(() => {}, 'sheet');
    await settle();
    t.history.go(-1);
    await settle();
    expect(pops).toBe(1);

    off();
    const again = ctl.openOverlay(() => {}, 'modal');
    await settle();
    ctl.closeOverlays([again]);
    await settle();
    expect(pops).toBe(1);
  });

  it('a navigation while an overlay is open reuses its entry instead of traversing', async () => {
    const { t, ctl } = start('https://app.test/?session=s1');
    const tok = ctl.openOverlay(() => {}, 'pages');
    await settle();
    ctl.closeOverlays([tok]);
    ctl.navigate('/?session=s1&page=/about');
    await settle();
    expect(t.describe()).toEqual(['/?session=s1', '*/?session=s1&page=/about']);
  });

  it('skips overlay entries left behind by a reload', async () => {
    // Before the reload: [ / ][ /#sheet (dead) ][ /?session=s1 (current) ]
    const t = new FakeTab('https://app.test/', { __halley: { seq: 0 } });
    t.entries.push({ state: { __halley: { seq: 1, overlay: 'sheet#1' } }, url: 'https://app.test/' });
    t.entries.push({ state: { __halley: { seq: 2, parentSeq: 0 } }, url: 'https://app.test/?session=s1' });
    t.index = 2;
    ctl = new AppHistory(t);
    t.history.go(-1);
    await settle();
    expect(t.index).toBe(0);
    expect(t.describe()[0]).toBe('*/');
  });

  it('strips the stale overlay token from the entry a reload lands on', () => {
    const t = new FakeTab('https://app.test/', { __halley: { seq: 3, overlay: 'publish#2' } });
    ctl = new AppHistory(t);
    expect(readEntryState(t.history.state)).toEqual({ seq: 3, parentSeq: undefined, overlay: undefined });
  });
});

describe('AppHistory screens', () => {
  const isDashboard = (href: string) => !new URL(href).searchParams.has('session');

  it('up() walks back to the dashboard the screen was opened from', async () => {
    const { t, ctl } = start();
    ctl.navigate('/?session=s1', { fromRoot: true });
    await settle();
    ctl.navigate('/?session=s1&page=/about');
    await settle();
    ctl.openOverlay(() => {}, 'menu');
    await settle();
    expect(t.describe()).toEqual(['/', '/?session=s1', '/?session=s1&page=/about', '*/?session=s1&page=/about#menu']);
    ctl.up('/', isDashboard);
    await settle();
    await settle();
    expect(t.index).toBe(0);
    expect(new URL(t.location.href).search).toBe('');
  });

  it('up() on a cold deep link replaces the entry, so Back then leaves the app', async () => {
    const { t, ctl } = start('https://app.test/?session=s1');
    ctl.up('/', isDashboard);
    await settle();
    expect(t.describe()).toEqual(['*/']);
  });

  it('pushing the URL already shown is a no-op', async () => {
    const { t, ctl } = start('https://app.test/?tab=history');
    ctl.navigate('/?tab=history');
    await settle();
    expect(t.entries).toHaveLength(1);
  });

  it('notifies subscribers on Back/Forward and on navigations', async () => {
    const { t, ctl } = start();
    const seen: string[] = [];
    ctl.subscribe(() => seen.push(new URL(ctl.getHref()).search));
    ctl.navigate('/?view=admin', { fromRoot: true });
    await settle();
    t.history.go(-1);
    await settle();
    expect(seen).toEqual(['?view=admin', '']);
  });
});
