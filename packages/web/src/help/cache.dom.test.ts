// @vitest-environment happy-dom
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { clearAfterSaving, clearAppCache } from './cache.js';

function openDb(name: string): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(name, 1);
    req.onupgradeneeded = () => req.result.createObjectStore('events');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

describe("clear this phone's copy of Halley", () => {
  it('clears the app cache and Service Worker, and keeps Help’s own store', async () => {
    const deleted: string[] = [];
    vi.stubGlobal('caches', { keys: async () => ['halley-shell-v3', 'halley-assets'], delete: async (k: string) => (deleted.push(k), true) });
    const unregister = vi.fn(async () => true);
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: { getRegistrations: async () => [{ unregister }] } });
    const db = await openDb('halley-help');
    db.close();
    window.localStorage.setItem('halley.help.rescue', '[{"key":"composer-input"}]');
    window.sessionStorage.setItem('halley.help.prepared', '{"text":"x"}');
    window.sessionStorage.setItem('something-else', '1');

    expect(await clearAppCache()).toEqual({ caches: 2, workers: 1 });
    expect(deleted).toEqual(['halley-shell-v3', 'halley-assets']);
    // Help's store: the recorder's database, rescued words, the prepared request
    const dbs = await indexedDB.databases();
    expect(dbs.map((d) => d.name)).toContain('halley-help');
    expect(window.localStorage.getItem('halley.help.rescue')).toBe('[{"key":"composer-input"}]');
    expect(window.sessionStorage.getItem('halley.help.prepared')).toBe('{"text":"x"}');
    expect(window.sessionStorage.getItem('something-else')).toBeNull();
  });

  it('runs only after trying to send the device evidence to the server', async () => {
    const order: string[] = [];
    vi.stubGlobal('caches', { keys: async () => (order.push('clear'), []), delete: async () => true });
    const r1 = await clearAfterSaving(async () => void order.push('saved'));
    expect(order).toEqual(['saved', 'clear']);
    expect(r1.saved).toBe('server');
    order.length = 0;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r2 = await clearAfterSaving(async () => {
      order.push('tried');
      throw new Error('offline');
    });
    expect(order).toEqual(['tried', 'clear']);
    expect(r2.saved).toBe('device');
  });
});
