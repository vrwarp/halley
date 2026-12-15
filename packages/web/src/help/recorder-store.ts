/**
 * Where the flight recorder keeps its notes: IndexedDB on the device, or memory when IndexedDB is
 * not available (private browsing, storage full, blocked).
 */
import type { FrozenCase, HelpEvent } from '@halley/shared';

export interface RecorderStore {
  readonly kind: 'indexeddb' | 'memory';
  /** Events with `t >= sinceT`, oldest first. */
  loadEvents(sinceT: number): Promise<HelpEvent[]>;
  appendEvents(events: HelpEvent[]): Promise<void>;
  /** Deletes events with `t < beforeT`. */
  deleteEventsBefore(beforeT: number): Promise<void>;
  putCase(c: FrozenCase): Promise<void>;
  listCases(): Promise<FrozenCase[]>;
  deleteCase(code: string): Promise<void>;
  getMeta(key: string): Promise<unknown>;
  setMeta(key: string, value: unknown): Promise<void>;
  close(): void;
}

export class MemoryRecorderStore implements RecorderStore {
  readonly kind = 'memory' as const;
  private events: HelpEvent[] = [];
  private cases = new Map<string, FrozenCase>();
  private meta = new Map<string, unknown>();

  async loadEvents(sinceT: number): Promise<HelpEvent[]> {
    return this.events.filter((e) => e.t >= sinceT);
  }
  async appendEvents(events: HelpEvent[]): Promise<void> {
    this.events.push(...events);
  }
  async deleteEventsBefore(beforeT: number): Promise<void> {
    this.events = this.events.filter((e) => e.t >= beforeT);
  }
  async putCase(c: FrozenCase): Promise<void> {
    this.cases.set(c.code, c);
  }
  async listCases(): Promise<FrozenCase[]> {
    return [...this.cases.values()];
  }
  async deleteCase(code: string): Promise<void> {
    this.cases.delete(code);
  }
  async getMeta(key: string): Promise<unknown> {
    return this.meta.get(key);
  }
  async setMeta(key: string, value: unknown): Promise<void> {
    this.meta.set(key, value);
  }
  close(): void {
    // Nothing to release
  }
}

export const RECORDER_DB_NAME = 'halley-help';
const DB_VERSION = 1;

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed'));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error ?? new DOMException('IndexedDB transaction aborted', 'AbortError'));
  });
}

export class IdbRecorderStore implements RecorderStore {
  readonly kind = 'indexeddb' as const;
  private constructor(private readonly db: IDBDatabase) {}

  /** Opens (or creates) the recorder database. Rejects when IndexedDB cannot be used. */
  static async open(factory: IDBFactory | undefined = globalThis.indexedDB, name = RECORDER_DB_NAME): Promise<IdbRecorderStore> {
    if (!factory) throw new DOMException('IndexedDB is not available', 'NotSupportedError');
    const open = factory.open(name, DB_VERSION);
    open.onupgradeneeded = () => {
      const db = open.result;
      if (!db.objectStoreNames.contains('events')) {
        const events = db.createObjectStore('events', { autoIncrement: true });
        events.createIndex('t', 't');
      }
      if (!db.objectStoreNames.contains('cases')) db.createObjectStore('cases', { keyPath: 'code' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
    };
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error ?? new Error('IndexedDB open failed'));
      open.onblocked = () => reject(new DOMException('IndexedDB open blocked', 'InvalidStateError'));
    });
    return new IdbRecorderStore(db);
  }

  async loadEvents(sinceT: number): Promise<HelpEvent[]> {
    const tx = this.db.transaction('events', 'readonly');
    const all = await req(tx.objectStore('events').index('t').getAll(IDBKeyRange.lowerBound(sinceT)));
    return all as HelpEvent[];
  }

  async appendEvents(events: HelpEvent[]): Promise<void> {
    if (events.length === 0) return;
    const tx = this.db.transaction('events', 'readwrite');
    const store = tx.objectStore('events');
    for (const e of events) store.add(e);
    await done(tx);
  }

  async deleteEventsBefore(beforeT: number): Promise<void> {
    const tx = this.db.transaction('events', 'readwrite');
    const index = tx.objectStore('events').index('t');
    const cursorReq = index.openCursor(IDBKeyRange.upperBound(beforeT, true));
    cursorReq.onsuccess = () => {
      const cursor = cursorReq.result;
      if (!cursor) return;
      cursor.delete();
      cursor.continue();
    };
    await done(tx);
  }

  async putCase(c: FrozenCase): Promise<void> {
    const tx = this.db.transaction('cases', 'readwrite');
    tx.objectStore('cases').put(c);
    await done(tx);
  }

  async listCases(): Promise<FrozenCase[]> {
    const tx = this.db.transaction('cases', 'readonly');
    return (await req(tx.objectStore('cases').getAll())) as FrozenCase[];
  }

  async deleteCase(code: string): Promise<void> {
    const tx = this.db.transaction('cases', 'readwrite');
    tx.objectStore('cases').delete(code);
    await done(tx);
  }

  async getMeta(key: string): Promise<unknown> {
    const tx = this.db.transaction('meta', 'readonly');
    return req(tx.objectStore('meta').get(key));
  }

  async setMeta(key: string, value: unknown): Promise<void> {
    const tx = this.db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put(value, key);
    await done(tx);
  }

  close(): void {
    this.db.close();
  }
}

/** True for the browser's "storage is full" errors. */
export function isQuotaError(err: unknown): boolean {
  return err instanceof DOMException && (err.name === 'QuotaExceededError' || err.code === 22);
}
