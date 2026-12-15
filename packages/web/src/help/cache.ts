/**
 * "Clear this phone's copy of Halley": removes the app's cached files (Cache Storage) and its
 * Service Worker, so the next load fetches Halley fresh. Help's own store is always kept: the
 * flight recorder and frozen cases (IndexedDB `halley-help`), the waiting tray, rescued words and
 * Help's other notes (`halley.help.*` in local storage). It runs only after the case's device
 * evidence is saved to the server, or kept on the device when the server can't be reached.
 */

/** Local-storage keys Help keeps whatever is cleared. */
export const HELP_STORAGE_PREFIX = 'halley.help.';

export interface ClearCacheResult {
  caches: number;
  workers: number;
}

export async function clearAppCache(): Promise<ClearCacheResult> {
  let caches_ = 0;
  let workers = 0;
  if (typeof caches !== 'undefined') {
    for (const name of await caches.keys()) {
      if (await caches.delete(name)) caches_ += 1;
    }
  }
  if (typeof navigator !== 'undefined' && navigator.serviceWorker?.getRegistrations) {
    for (const reg of await navigator.serviceWorker.getRegistrations()) {
      if (await reg.unregister()) workers += 1;
    }
  }
  // Session storage holds only this tab's passing state; Help's prepared request is kept
  try {
    const keep = Object.keys(window.sessionStorage).filter((k) => k.startsWith(HELP_STORAGE_PREFIX));
    const kept = keep.map((k) => [k, window.sessionStorage.getItem(k)] as const);
    window.sessionStorage.clear();
    for (const [k, v] of kept) if (v !== null) window.sessionStorage.setItem(k, v);
  } catch (err) {
    console.warn('[halley] help: session storage could not be cleared', err);
  }
  return { caches: caches_, workers };
}

/**
 * Saves the evidence first (`save` resolves once the server has it; when it throws, `keepLocally`
 * keeps it on the device), then clears. Never clears before the evidence is somewhere safe.
 */
export async function clearAfterSaving(save: () => Promise<void>, keepLocally: () => void): Promise<ClearCacheResult & { saved: 'server' | 'device' }> {
  let saved: 'server' | 'device' = 'server';
  try {
    await save();
  } catch (err) {
    console.warn('[halley] help: the evidence is kept on this device; clearing goes ahead', err);
    keepLocally();
    saved = 'device';
  }
  return { ...(await clearAppCache()), saved };
}
