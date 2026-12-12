import { useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import { reportIgnored } from './retry.js';

/**
 * Session-history layer for the Halley web app (browser tab, installed PWA, Android back gesture).
 *
 * Two kinds of history entries:
 *  - **Screens** (`navigate` / `up`): real URL changes (`/`, `/?tab=history`, `/?view=admin`,
 *    `/?session=ID&page=/about`). The URL is the source of truth; `useAppHref` re-renders on change.
 *  - **Overlays** (`useBackDismiss`): sheets, modals, chat card. Each open overlay owns one entry with
 *    the same URL as the screen below it, so Back closes the top overlay instead of leaving the app.
 *
 * `history.back()` is asynchronous, so every mutation goes through one deferred `flush`, which first
 * pops entries of overlays that were closed in-app, waits for that `popstate`, then applies queued
 * screen navigations, then pushes entries for overlays that are open but not yet in history.
 *
 * Invariant (outside a pending pop): history = [..., screen entry, ...pushed overlay entries] with the
 * last pushed overlay entry (or the screen entry) being the current one.
 *
 * Entries are tagged with a monotonic `seq` (the traversal direction) and `parentSeq` (the dashboard
 * entry a screen was opened from, so "All edits" can walk back to it instead of piling a new entry).
 * Overlay entries left behind by a reload are "dead": traversing onto one skips past it.
 */

const STATE_KEY = '__halley';
const POP_TIMEOUT_MS = 1500;

export interface HalleyEntryState {
  seq: number;
  parentSeq?: number;
  overlay?: string;
}

export interface HistoryLike {
  readonly state: unknown;
  pushState(data: unknown, unused: string, url?: string | null): void;
  replaceState(data: unknown, unused: string, url?: string | null): void;
  go(delta: number): void;
}

export interface HistoryWindow {
  history: HistoryLike;
  location: { href: string };
  addEventListener(type: 'popstate', listener: (e: { state: unknown }) => void): void;
  removeEventListener(type: 'popstate', listener: (e: { state: unknown }) => void): void;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export function readEntryState(state: unknown): HalleyEntryState | null {
  if (!state || typeof state !== 'object') return null;
  const v = (state as Record<string, unknown>)[STATE_KEY];
  if (!v || typeof v !== 'object') return null;
  const s = v as Record<string, unknown>;
  if (typeof s.seq !== 'number') return null;
  return {
    seq: s.seq,
    parentSeq: typeof s.parentSeq === 'number' ? s.parentSeq : undefined,
    overlay: typeof s.overlay === 'string' ? s.overlay : undefined,
  };
}

const wrap = (s: HalleyEntryState) => ({ [STATE_KEY]: s });

type NavOp =
  | { kind: 'push'; url: string; fromRoot: boolean }
  | { kind: 'replace'; url: string }
  | { kind: 'up'; url: string; isTarget: (href: string) => boolean };

interface OpenOverlay {
  token: string;
  onPop: () => void;
}

export class AppHistory {
  private readonly win: HistoryWindow;
  private seq: number;
  /** Overlays the UI currently shows, in opening order. */
  private open: OpenOverlay[] = [];
  /** Overlay tokens that have an entry in history, bottom-up, ending at the current entry. */
  private pushed: string[] = [];
  private navQueue: NavOp[] = [];
  private awaitingPop = false;
  private popTimer: unknown = null;
  private afterPop: (() => void) | null = null;
  private flushTimer: unknown = null;
  private nextToken = 1;
  private listeners = new Set<() => void>();
  private overlayPopListeners = new Set<() => void>();

  constructor(win: HistoryWindow) {
    this.win = win;
    const cur = readEntryState(win.history.state);
    // A reload restores the entry but not the overlay that owned it: strip the stale token.
    this.seq = cur?.seq ?? 0;
    if (!cur || cur.overlay) {
      win.history.replaceState(wrap({ seq: this.seq, parentSeq: cur?.parentSeq }), '');
    }
    win.addEventListener('popstate', this.onPopState);
  }

  dispose(): void {
    this.win.removeEventListener('popstate', this.onPopState);
    if (this.flushTimer !== null) this.win.clearTimeout(this.flushTimer);
    if (this.popTimer !== null) this.win.clearTimeout(this.popTimer);
  }

  // ---- screens ----

  getHref = (): string => this.win.location.href;

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  /**
   * Push (or replace) a screen URL. `fromRoot`: the current screen is the root (dashboard), so the new
   * entry remembers it as the place `up()` returns to.
   */
  navigate(url: string, opts: { replace?: boolean; fromRoot?: boolean } = {}): void {
    this.navQueue.push(
      opts.replace ? { kind: 'replace', url } : { kind: 'push', url, fromRoot: Boolean(opts.fromRoot) },
    );
    this.scheduleFlush();
  }

  /**
   * In-app "back to the dashboard": walks history back to the entry this screen was opened from (so
   * the next Back press leaves the app instead of returning here); without one (cold deep link),
   * replaces the current entry with `url`.
   */
  up(url: string, isTarget: (href: string) => boolean): void {
    this.navQueue.push({ kind: 'up', url, isTarget });
    this.scheduleFlush();
  }

  // ---- overlays ----

  /**
   * Registers an open overlay; `onPop` runs when the user goes Back past its entry. Flushes
   * synchronously so the entry exists before the overlay is painted: a Back pressed the moment it
   * appears must close it, not leave the screen underneath.
   */
  openOverlay(onPop: () => void, label = 'overlay'): string {
    const token = `${label}#${this.nextToken++}`;
    this.open.push({ token, onPop });
    if (this.flushTimer !== null) {
      this.win.clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.flush();
    return token;
  }

  /** The overlay was closed in-app (or unmounted): drop it, popping its entry if it has one. */
  closeOverlays(tokens: string[]): void {
    if (tokens.length === 0) return;
    const drop = new Set(tokens);
    const before = this.open.length;
    this.open = this.open.filter((o) => !drop.has(o.token));
    if (this.open.length !== before) this.scheduleFlush();
  }

  /**
   * Runs `fn` after each traversal this layer makes to pop the entries of overlays closed in-app.
   * The traversal keeps the screen's URL, but browsers also restore every iframe to the URL it had
   * at the entry landed on: a preview navigated while the overlay was open is put back on the page
   * it showed before. Screens that host such a frame use this to tell that restore apart from the
   * person's own navigation.
   */
  onOverlayPop(fn: () => void): () => void {
    this.overlayPopListeners.add(fn);
    return () => this.overlayPopListeners.delete(fn);
  }

  /** Test/diagnostic view of the internal stacks. */
  debugState() {
    return {
      seq: this.seq,
      open: this.open.map((o) => o.token),
      pushed: [...this.pushed],
      awaitingPop: this.awaitingPop,
      queued: this.navQueue.length,
    };
  }

  // ---- internals ----

  private notify() {
    for (const fn of [...this.listeners]) fn();
  }

  private scheduleFlush() {
    if (this.flushTimer !== null) return;
    this.flushTimer = this.win.setTimeout(() => {
      this.flushTimer = null;
      this.flush();
    }, 0);
  }

  private current(): HalleyEntryState {
    return readEntryState(this.win.history.state) ?? { seq: this.seq };
  }

  private goAndWait(delta: number, then?: () => void) {
    this.awaitingPop = true;
    this.afterPop = then ?? null;
    this.popTimer = this.win.setTimeout(() => {
      // The traversal never reported back (should not happen); do not wedge the queue.
      this.popTimer = null;
      if (!this.awaitingPop) return;
      console.warn('[halley] history traversal did not fire popstate; continuing');
      this.finishOwnPop(this.win.history.state);
    }, POP_TIMEOUT_MS);
    this.win.history.go(delta);
  }

  private finishOwnPop(rawState: unknown) {
    this.awaitingPop = false;
    if (this.popTimer !== null) {
      this.win.clearTimeout(this.popTimer);
      this.popTimer = null;
    }
    this.seq = readEntryState(rawState)?.seq ?? this.seq;
    const cont = this.afterPop;
    this.afterPop = null;
    cont?.();
    this.notify();
    this.flush();
  }

  private flush() {
    if (this.awaitingPop) return;
    const h = this.win.history;

    // 1a) A push while overlay entries sit on top: turn the top overlay entry into the new screen
    // entry instead of traversing back first. A traversal would also restore the preview iframe to
    // the URL it had at the older entry (browsers keep per-entry frame state), undoing a navigation.
    const head = this.navQueue[0];
    if (head?.kind === 'push' && this.pushed.length > 0) {
      const top = this.pushed[this.pushed.length - 1];
      const cur = this.current();
      const depth = this.pushed.length;
      this.pushed.length = 0;
      if (cur.overlay === top) {
        this.navQueue.shift();
        // Entries of overlays further down (if several were open) are left dead and skipped on Back.
        h.replaceState(wrap({ seq: cur.seq, parentSeq: head.fromRoot ? cur.seq - depth : cur.parentSeq }), '', head.url);
        this.notify();
        this.flush();
        return;
      }
    }

    // Going home leaves the screen: its overlays cannot stay open (they would be re-pushed below).
    if (head?.kind === 'up' && this.open.length > 0) {
      for (const o of this.open.splice(0).reverse()) {
        try {
          o.onPop();
        } catch (err) {
          reportIgnored(err, 'overlay back handler threw');
        }
      }
    }

    // 1b) Pop overlay entries that are no longer wanted (all of them before a screen navigation).
    let keep = 0;
    if (this.navQueue.length === 0) {
      while (
        keep < this.pushed.length &&
        keep < this.open.length &&
        this.pushed[keep] === this.open[keep]!.token
      ) {
        keep++;
      }
    }
    const extra = this.pushed.length - keep;
    if (extra > 0) {
      const top = this.pushed[this.pushed.length - 1];
      this.pushed.length = keep;
      if (this.current().overlay === top) {
        this.goAndWait(-extra, () => {
          for (const fn of [...this.overlayPopListeners]) {
            try {
              fn();
            } catch (err) {
              reportIgnored(err, 'overlay pop listener threw');
            }
          }
        });
        return;
      }
      // Desynced (e.g. the entry was replaced): forget it rather than traverse blindly.
    }

    // 2) Screen navigations.
    let changed = false;
    while (this.navQueue.length > 0) {
      const op = this.navQueue.shift()!;
      const cur = this.current();
      if (op.kind === 'push') {
        if (sameUrl(op.url, this.win.location.href)) continue;
        this.seq = cur.seq + 1;
        h.pushState(wrap({ seq: this.seq, parentSeq: op.fromRoot ? cur.seq : cur.parentSeq }), '', op.url);
        changed = true;
      } else if (op.kind === 'replace') {
        h.replaceState(wrap({ seq: cur.seq, parentSeq: cur.parentSeq }), '', op.url);
        changed = true;
      } else {
        const delta = cur.parentSeq !== undefined ? cur.parentSeq - cur.seq : 0;
        if (delta < 0) {
          this.goAndWait(delta, () => {
            if (!op.isTarget(this.win.location.href)) {
              const now = this.current();
              h.replaceState(wrap({ seq: now.seq, parentSeq: now.parentSeq }), '', op.url);
            }
          });
          return;
        }
        if (!op.isTarget(this.win.location.href)) {
          h.replaceState(wrap({ seq: cur.seq }), '', op.url);
          changed = true;
        }
      }
    }

    // 3) Entries for overlays that are open but not in history yet (same URL as the screen).
    for (let i = this.pushed.length; i < this.open.length; i++) {
      const cur = this.current();
      const token = this.open[i]!.token;
      this.seq = cur.seq + 1;
      h.pushState(wrap({ seq: this.seq, parentSeq: cur.parentSeq, overlay: token }), '');
      this.pushed.push(token);
    }

    if (changed) this.notify();
  }

  private onPopState = (e: { state: unknown }) => {
    if (this.awaitingPop) {
      this.finishOwnPop(e.state);
      return;
    }
    // A user traversal (Back / Forward / Android back gesture).
    const st = readEntryState(e.state);
    const prevSeq = this.seq;
    const landingSeq = st?.seq ?? 0;
    const token = st?.overlay;
    const idx = token ? this.pushed.indexOf(token) : -1;
    if (token && idx === -1) {
      // Dead overlay entry (its overlay was closed in-app without traversal, or lost to a reload):
      // keep going in the same direction so the press is not wasted.
      this.seq = landingSeq;
      this.win.history.go(landingSeq < prevSeq ? -1 : 1);
      return;
    }
    this.seq = landingSeq;
    const popped = this.pushed.splice(idx + 1);
    for (const t of popped.reverse()) {
      const i = this.open.findIndex((o) => o.token === t);
      if (i < 0) continue;
      const [o] = this.open.splice(i, 1);
      try {
        o!.onPop();
      } catch (err) {
        reportIgnored(err, 'overlay back handler threw');
      }
    }
    this.notify();
    // Overlays opened but not yet flushed (or a screen change with overlays still open) settle here.
    this.scheduleFlush();
  };
}

function sameUrl(a: string, b: string): boolean {
  try {
    return new URL(a, b).href === new URL(b).href;
  } catch (err) {
    reportIgnored(err, 'comparing history URLs failed');
    return false;
  }
}

let singleton: AppHistory | null = null;

/** The app-wide history controller (created on first use). */
export function getAppHistory(): AppHistory {
  if (!singleton) singleton = new AppHistory(window as unknown as HistoryWindow);
  return singleton;
}

/** Test hook: drop the singleton (e.g. between DOM tests). */
export function resetAppHistoryForTests(): void {
  singleton?.dispose();
  singleton = null;
}

/** Current `location.href`, re-rendering on Back/Forward and on app navigations. */
export function useAppHref(): string {
  const h = getAppHistory();
  return useSyncExternalStore(h.subscribe, h.getHref, h.getHref);
}

/**
 * Ties an overlay to a history entry so Back closes it. `key` is the overlay's current value (`null`
 * / `false` = closed). A key change while open (e.g. menu sheet → checkpoints sheet) stacks a new
 * entry, so Back returns to the previous key; `onBack(prevKey)` receives the key to restore (`null`
 * = close). Closing in-app pops the entry, so no dead Back presses are left behind.
 */
export function useBackDismiss(
  key: string | null | false | undefined,
  onBack: (prevKey: string | null) => void,
): void {
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const chainRef = useRef<Array<{ key: string; token: string }>>([]);
  const k = key || null;

  // Layout effect: runs in the same task as the DOM commit, before paint (see openOverlay).
  useLayoutEffect(() => {
    const ctl = getAppHistory();
    const chain = chainRef.current;
    if (k === null) {
      ctl.closeOverlays(chain.splice(0).map((c) => c.token));
      return;
    }
    const j = chain.findIndex((c) => c.key === k);
    if (j >= 0) {
      ctl.closeOverlays(chain.splice(j + 1).map((c) => c.token));
      return;
    }
    const token = ctl.openOverlay(() => {
      const i = chain.findIndex((c) => c.token === token);
      if (i < 0) return;
      chain.splice(i);
      onBackRef.current(i > 0 ? chain[i - 1]!.key : null);
    }, k);
    chain.push({ key: k, token });
  }, [k]);

  useEffect(() => {
    const chain = chainRef.current;
    return () => {
      getAppHistory().closeOverlays(chain.splice(0).map((c) => c.token));
    };
  }, []);
}
