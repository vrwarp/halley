/**
 * Help's waiting tray on this device: what Halley couldn't take (its server was away) waits here and
 * is sent, in order, when Halley answers again. It lives in IndexedDB (`halley-help-tray`), so the
 * main app, the help bundle on the layer-2 help page and the Service Worker (Background Sync, where
 * the browser has it) all see the same tray. Without IndexedDB it falls back to local storage.
 *
 * Honest about sending: where Background Sync exists the tray goes by itself as soon as Halley is
 * back; elsewhere (iPhone and iPad) "I'll send this next time you open Halley". After an outage
 * every phone waits a random moment (0 to 60 s) before sending, so they don't all arrive at once.
 * Each item carries an id that the server uses to take a step only once (the page and Background
 * Sync may both send it).
 */
import { HALLEY_MARK_HEADER, HELP_TRAY_JITTER_MS, type CreateHelpCaseRequest, type EnrichHelpCaseRequest, type HelpEvent } from '@halley/shared';
import { mediumEvidence } from './case-payload.js';
import { getRecorder } from './instance.js';

const DB_NAME = 'halley-help-tray';
const STORE = 'items';
const LEGACY_KEY = 'halley.help.tray';
const LS_KEY = 'halley.help.tray.items';
/** At most this many steps wait (the oldest go first when it is full). */
const MAX_ITEMS = 40;
export const TRAY_SYNC_TAG = 'halley-help-tray';

export interface TrayItemBase {
  kind: 'file' | 'enrich';
  code: string;
  /** Device time when it happened, epoch ms. */
  at: number;
  /** What it is about, in plain words ("Halley wasn't answering"), for the tray's list. */
  label?: string;
  /** An office-log entry as Joy wrote it (kept on this computer, never sent as such): to read back and change. */
  officeLog?: { who: string; how: string; doing: string; what: string; notes: string; code: string };
  /**
   * The replay's frames this phone held when the case was left (fix round 1 leftover): they go with
   * the case whoever sends it, the page or the Service Worker's Background Sync.
   */
  replay?: HelpEvent[];
}
export type TrayItemInput = (TrayItemBase & { kind: 'file'; body: CreateHelpCaseRequest }) | (TrayItemBase & { kind: 'enrich'; body: EnrichHelpCaseRequest });
export type TrayItem = TrayItemInput & { id: string; order: number; tries?: number; lastError?: string | null };

export interface TrayStore {
  kind: 'indexeddb' | 'local' | 'memory';
  all(): Promise<TrayItem[]>;
  put(item: TrayItem): Promise<void>;
  remove(id: string): Promise<void>;
}

// ---------------------------------------------------------------------------------------------
// Stores
// ---------------------------------------------------------------------------------------------

function idbStore(idb: IDBFactory): TrayStore {
  let dbp: Promise<IDBDatabase> | null = null;
  const db = () =>
    (dbp ??= new Promise<IDBDatabase>((resolve, reject) => {
      const open = idb.open(DB_NAME, 1);
      open.onupgradeneeded = () => {
        if (!open.result.objectStoreNames.contains(STORE)) open.result.createObjectStore(STORE, { keyPath: 'id' });
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error ?? new Error('the waiting tray could not be opened'));
    }));
  const run = <T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> =>
    db().then(
      (d) =>
        new Promise<T | undefined>((resolve, reject) => {
          const tx = d.transaction(STORE, mode);
          const r = fn(tx.objectStore(STORE));
          tx.oncomplete = () => resolve(r ? r.result : undefined);
          tx.onerror = () => reject(tx.error ?? new Error('the waiting tray could not be written'));
        }),
    );
  return {
    kind: 'indexeddb',
    all: async () => ((await run<TrayItem[]>('readonly', (s) => s.getAll())) ?? []).sort((a, b) => a.order - b.order),
    put: async (item) => void (await run('readwrite', (s) => s.put(item))),
    remove: async (id) => void (await run('readwrite', (s) => s.delete(id))),
  };
}

function localStore(ls: Pick<Storage, 'getItem' | 'setItem'>): TrayStore {
  const read = (): TrayItem[] => {
    try {
      const raw = ls.getItem(LS_KEY);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed) ? (parsed as TrayItem[]) : [];
    } catch (err) {
      console.warn('[halley] help: the waiting tray could not be read', err);
      return [];
    }
  };
  const write = (items: TrayItem[]) => ls.setItem(LS_KEY, JSON.stringify(items.sort((a, b) => a.order - b.order).slice(-MAX_ITEMS)));
  return {
    kind: 'local',
    all: async () => read().sort((a, b) => a.order - b.order),
    put: async (item) => write([...read().filter((i) => i.id !== item.id), item]),
    remove: async (id) => write(read().filter((i) => i.id !== id)),
  };
}

/** A tray kept in memory only (tests, or a device that keeps nothing). */
export function memoryTrayStore(): TrayStore {
  const m = new Map<string, TrayItem>();
  return {
    kind: 'memory',
    all: async () => [...m.values()].sort((a, b) => a.order - b.order),
    put: async (item) => void m.set(item.id, item),
    remove: async (id) => void m.delete(id),
  };
}

function localStorageOrNull(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch (err) {
    console.warn('[halley] help: no local storage for the waiting tray', err);
    return null;
  }
}

let defaultStore: TrayStore | null = null;

/** The device's tray: IndexedDB, else local storage, else memory (it says which). */
export function trayStore(): TrayStore {
  if (defaultStore) return defaultStore;
  const ls = localStorageOrNull();
  if (typeof indexedDB !== 'undefined') defaultStore = idbStore(indexedDB);
  else if (ls) defaultStore = localStore(ls);
  else defaultStore = memoryTrayStore();
  // Steps kept by the earlier tray (local storage) move over once
  if (ls) {
    try {
      const legacy = ls.getItem(LEGACY_KEY);
      if (legacy) {
        ls.removeItem(LEGACY_KEY);
        const items = JSON.parse(legacy) as TrayItemInput[];
        if (Array.isArray(items)) for (const it of items) void addToTray(it, defaultStore);
      }
    } catch (err) {
      console.warn('[halley] help: the earlier waiting tray could not be moved', err);
    }
  }
  return defaultStore;
}

/** Tests: use this store as the device's tray. */
export function setTrayStore(store: TrayStore | null): void {
  defaultStore = store;
}

// ---------------------------------------------------------------------------------------------
// Changes (so the tray on screen stays honest)
// ---------------------------------------------------------------------------------------------

const listeners = new Set<() => void>();
export function onTrayChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
/** Something else changed the tray (the Service Worker sent it): tell the screens. */
export function notifyTrayChanged(): void {
  changed();
}
function changed(): void {
  for (const fn of [...listeners]) {
    try {
      fn();
    } catch (err) {
      console.warn('[halley] help: a waiting-tray listener failed', err);
    }
  }
}

let counter = 0;
function newId(): string {
  const rnd = Math.random().toString(36).slice(2, 10);
  counter = (counter + 1) % 1000;
  return `t${Date.now().toString(36)}${counter.toString(36)}${rnd}`.slice(0, 40);
}

/** Keeps a step to send later. Null when this device can't keep it. */
export async function addToTray(item: TrayItemInput, store: TrayStore = trayStore()): Promise<TrayItem | null> {
  const id = newId();
  const full = { ...item, id, order: Date.now() * 1000 + counter } as TrayItem;
  // A case that waited carries its tray id (taken once), when it happened and Halley's clock offset
  if (full.kind === 'file') {
    if (!full.replay) {
      try {
        const frames = mediumEvidence(getRecorder(), null);
        if (frames.length > 0) full.replay = frames;
      } catch (err) {
        console.warn('[halley] help: the replay could not be kept with the waiting case; its steps go with it', err);
      }
    }
    full.body = {
      ...full.body,
      queued: {
        trayId: id,
        at: item.at,
        sentAt: item.at,
        clockOffsetMs: Math.round(clockOffsetMs()),
        ...(full.body.queued?.verdict ? { verdict: full.body.queued.verdict } : {}),
        ...(lastIdentity() ? { identity: lastIdentity()! } : {}),
      },
    };
  } else {
    full.body = { ...full.body, trayId: id };
  }
  try {
    const all = await store.all();
    // Full: the oldest go first
    for (const old of all.slice(0, Math.max(0, all.length - MAX_ITEMS + 1))) await store.remove(old.id);
    await store.put(full);
  } catch (err) {
    console.warn('[halley] help: the waiting tray could not keep this', err);
    return null;
  }
  changed();
  void requestBackgroundSync();
  return full;
}

export async function trayItems(store: TrayStore = trayStore()): Promise<TrayItem[]> {
  try {
    return await store.all();
  } catch (err) {
    console.warn('[halley] help: the waiting tray could not be read', err);
    return [];
  }
}

// ---------------------------------------------------------------------------------------------
// What the device knows about itself and Halley (kept for when Halley is away)
// ---------------------------------------------------------------------------------------------

const IDENTITY_KEY = 'halley.help.identity';
const OFFSET_KEY = 'halley.help.clockOffset';

/** The person signed in last on this device (a case left while the sign-in expired is filed under them). */
export function rememberIdentity(me: { email: string; name: string; role?: string | null } | null): void {
  const ls = localStorageOrNull();
  try {
    if (me) ls?.setItem(IDENTITY_KEY, JSON.stringify({ email: me.email, name: me.name, role: me.role ?? null }));
  } catch (err) {
    console.warn('[halley] help: the identity could not be kept', err);
  }
}

export function lastIdentityInfo(): { email: string; name: string; role: string | null } | null {
  try {
    const raw = localStorageOrNull()?.getItem(IDENTITY_KEY);
    const v = raw ? (JSON.parse(raw) as { email?: string; name?: string; role?: string | null }) : null;
    return v?.email ? { email: v.email, name: v.name ?? v.email, role: v.role ?? null } : null;
  } catch (err) {
    console.warn('[halley] help: the kept identity could not be read', err);
    return null;
  }
}

function lastIdentity(): string | null {
  const v = lastIdentityInfo()?.email ?? null;
  return v && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? v : null;
}

/** Halley's clock minus this device's, from the last answer Halley gave (0 when unknown). */
export function rememberClockOffset(ms: number): void {
  try {
    if (Number.isFinite(ms)) localStorageOrNull()?.setItem(OFFSET_KEY, String(Math.round(ms)));
  } catch (err) {
    console.warn('[halley] help: the clock offset could not be kept', err);
  }
}
export function clockOffsetMs(): number {
  const v = Number(localStorageOrNull()?.getItem(OFFSET_KEY) ?? 0);
  return Number.isFinite(v) ? v : 0;
}

// ---------------------------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------------------------

/** What sending one step answered: `sent`, `refused` (it will never go: dropped) or `wait` (try later). */
export type TraySendResult = 'sent' | 'refused' | 'wait' | 'signin';
export type TraySender = (item: TrayItem) => Promise<TraySendResult>;

function trayRequestId(): string {
  try {
    return getRecorder().nextRequestId();
  } catch (err) {
    console.warn('[halley] help: no recorder for a request id; the tray sends without one of its own', err);
    return `b-tray-${Date.now().toString(36)}`;
  }
}

/** Sends one step with a plain fetch (the help bundle uses this too; it needs nothing else). */
export const fetchSender: TraySender = async (item) => {
  const body: Record<string, unknown> = { ...item.body };
  if (item.kind === 'file' && (body as CreateHelpCaseRequest).queued) body.queued = { ...(body as CreateHelpCaseRequest).queued!, sentAt: Date.now() };
  const url = item.kind === 'file' ? '/api/help/cases' : `/api/help/cases/${encodeURIComponent(item.code)}/enrich`;
  let res: Response;
  try {
    // The phone's own request id, so the server's line for this report joins it (fix round 3)
    res = await fetch(url, { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Request-Id': trayRequestId() }, body: JSON.stringify(body) });
  } catch (err) {
    console.warn('[halley] help: Halley is still away; the tray waits', err);
    return 'wait';
  }
  // Something in front of Halley answered (a NAS's error page): Halley is still away
  if (res.headers.get(HALLEY_MARK_HEADER) !== '1') return 'wait';
  if (res.ok) {
    const t = Number(res.headers.get('X-Halley-Time'));
    if (Number.isFinite(t) && t > 0) rememberClockOffset(t - Date.now());
    return 'sent';
  }
  if (res.status >= 500 || res.status === 429 || res.status === 408) return 'wait';
  // Filed for someone else (the office log) needs staff signed in: it waits until they are
  if ((res.status === 401 || res.status === 403) && item.kind === 'file' && item.body.onBehalfOf) return 'signin';
  console.warn('[halley] help: a waiting step was refused', res.status);
  return 'refused';
};

let flushing: Promise<number> | null = null;

/**
 * A case that waited goes with the replay frames this phone still holds (fix round 1: broken-day
 * cases carried only the step strip). Best effort: the case itself has already gone.
 */
export async function sendTrayReplay(code: string, kept?: HelpEvent[]): Promise<void> {
  const events = kept && kept.length > 0 ? kept : mediumEvidence(getRecorder(), null);
  if (events.length === 0) return;
  try {
    const res = await fetch(`/api/help/cases/${encodeURIComponent(code)}/replay`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ events }),
    });
    if (!res.ok) console.warn(`[halley] help: the waiting case's replay was not taken (${res.status}); its steps went with it`);
  } catch (err) {
    console.warn("[halley] help: the waiting case's replay could not be sent; its steps went with it", err);
  }
}

/** Sends what is waiting, in order; stops at the first step Halley still can't take. */
export function flushTray(opts: { store?: TrayStore; send?: TraySender; replay?: (code: string, kept?: HelpEvent[]) => Promise<void> } = {}): Promise<number> {
  const store = opts.store ?? trayStore();
  const send = opts.send ?? fetchSender;
  const replay = opts.replay ?? (opts.send ? null : sendTrayReplay);
  flushing ??= (async () => {
    let sent = 0;
    try {
      for (const item of await trayItems(store)) {
        const r = await send(item);
        if (r === 'wait' || r === 'signin') {
          await store.put({ ...item, tries: (item.tries ?? 0) + 1, lastError: r === 'signin' ? 'signin' : 'waiting' }).catch((err) => console.warn('[halley] help: the tray note was not kept', err));
          // Waiting for staff to sign in holds only that step; Halley away holds them all
          if (r === 'signin') continue;
          break;
        }
        await store.remove(item.id);
        if (r === 'sent') sent++;
        if (r === 'sent' && item.kind === 'file' && replay) await replay(item.code, item.replay);
      }
    } finally {
      flushing = null;
      changed();
    }
    return sent;
  })();
  return flushing;
}

/**
 * After an outage: waits a random moment (0 to `jitterMs`, default 60 s) and sends. Every phone
 * waits its own moment, so a reconnect storm arrives spread out. Returns a cancel function.
 */
export function flushTrayAfterJitter(jitterMs = HELP_TRAY_JITTER_MS, opts: { store?: TrayStore; send?: TraySender; replay?: (code: string, kept?: HelpEvent[]) => Promise<void>; random?: () => number; onDone?: (sent: number) => void } = {}): () => void {
  const wait = Math.floor((opts.random ?? Math.random)() * Math.max(0, jitterMs));
  const timer = setTimeout(() => {
    void flushTray(opts)
      .then((n) => opts.onDone?.(n))
      .catch((err) => console.warn('[halley] help: the waiting tray could not be sent yet', err));
  }, wait);
  return () => clearTimeout(timer);
}

// ---------------------------------------------------------------------------------------------
// Honest about sending
// ---------------------------------------------------------------------------------------------

/** True when this browser can send the tray in the background (Background Sync). iPhone can't. */
export function hasBackgroundSync(): boolean {
  return typeof window !== 'undefined' && 'SyncManager' in window && typeof navigator !== 'undefined' && 'serviceWorker' in navigator;
}

/** Asks the Service Worker to send the tray when the connection is back (where the browser can). */
export async function requestBackgroundSync(): Promise<boolean> {
  if (!hasBackgroundSync()) return false;
  try {
    const reg = (await navigator.serviceWorker.getRegistration()) as (ServiceWorkerRegistration & { sync?: { register: (tag: string) => Promise<void> } }) | undefined;
    if (!reg?.sync) return false;
    await reg.sync.register(TRAY_SYNC_TAG);
    return true;
  } catch (err) {
    console.warn('[halley] help: Background Sync is not available here', err);
    return false;
  }
}

/** What the tray says about when it goes: honest per device. */
export function expectedSendLine(opts: { background?: boolean; jitterMs?: number } = {}): string {
  const background = opts.background ?? hasBackgroundSync();
  if (!background) return "I'll send this next time you open Halley.";
  const jitter = Math.round((opts.jitterMs ?? HELP_TRAY_JITTER_MS) / 1000);
  return jitter > 0 ? `I'll send this by myself within a minute of Halley being back, even if you close this page.` : "I'll send this by myself as soon as Halley is back, even if you close this page.";
}

/** "1 message waiting to send" / "2 messages waiting to send". */
export function waitingLine(n: number): string {
  return `${n} ${n === 1 ? 'message' : 'messages'} waiting to send`;
}

const SEEN_KEY = 'halley.help.trayReports';

/**
 * The reports (filed cases) that were waiting the last time this phone looked and aren't any more:
 * they went (by this page, another tab, or the Service Worker). Each is returned once.
 */
export function sentSinceLastLook(items: readonly TrayItem[]): Array<{ code: string; at: number }> {
  const now = items.filter((i) => i.kind === 'file').map((i) => ({ code: i.code, at: i.at }));
  let before: Array<{ code: string; at: number }> = [];
  try {
    before = JSON.parse(localStorage.getItem(SEEN_KEY) ?? '[]') as Array<{ code: string; at: number }>;
    localStorage.setItem(SEEN_KEY, JSON.stringify(now));
  } catch (err) {
    console.warn('[halley] help: the waiting reports could not be remembered', err);
  }
  return before.filter((b) => !now.some((n) => n.code === b.code));
}
