/**
 * The help bundle's settings, kept on this device for broken days: the admin-configured contacts
 * (decision 8: nothing built in; neutral wording when none are set), the developer's name, where
 * issues go, Halley's address and the waiting tray's jitter. Fetched from `/help-lite/config.json`
 * when Halley answers (the Service Worker keeps a copy too) and kept in local storage.
 */
import { type HelpPractice, HELP_LITE_CONFIG, HELP_TRAY_JITTER_MS, HelpLiteConfigSchema, type HelpContact, type HelpLiteConfig } from '@halley/shared';

const KEY = 'halley.help.config';

export const EMPTY_CONFIG: HelpLiteConfig = { v: 1, at: '', contacts: [], developerName: 'the developer', repo: '', publicUrl: '', jitterMs: HELP_TRAY_JITTER_MS, practice: null };

function ls(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch (err) {
    console.warn('[halley] help: no local storage for the help settings', err);
    return null;
  }
}

export function cachedConfig(): HelpLiteConfig {
  try {
    const raw = ls()?.getItem(KEY);
    const parsed = raw ? HelpLiteConfigSchema.safeParse(JSON.parse(raw)) : null;
    return parsed?.success ? parsed.data : EMPTY_CONFIG;
  } catch (err) {
    console.warn('[halley] help: the kept help settings could not be read', err);
    return EMPTY_CONFIG;
  }
}

export function keepConfig(cfg: HelpLiteConfig): void {
  try {
    ls()?.setItem(KEY, JSON.stringify(cfg));
  } catch (err) {
    console.warn('[halley] help: the help settings could not be kept', err);
  }
  // The Service Worker keeps the same copy next to the help bundle
  try {
    navigator.serviceWorker?.controller?.postMessage({ type: 'HELP_CONFIG', config: cfg });
  } catch (err) {
    console.warn('[halley] help: the Service Worker did not take the help settings', err);
  }
}

/** Reads the settings from Halley (or the Service Worker's copy); keeps them; falls back to what was kept. */
export async function refreshConfig(fetchImpl: typeof fetch = fetch): Promise<HelpLiteConfig> {
  try {
    const res = await fetchImpl(HELP_LITE_CONFIG, { credentials: 'same-origin', cache: 'no-store' });
    if (res.ok) {
      const parsed = HelpLiteConfigSchema.safeParse(await res.json());
      if (parsed.success) {
        keepConfig(parsed.data);
        return parsed.data;
      }
    }
  } catch (err) {
    console.warn('[halley] help: the help settings could not be read; using the kept copy', err);
  }
  return cachedConfig();
}

/** "Email Joy" / "Email the office". */
export function contactWord(c: HelpContact | null | undefined): string {
  return c?.name ?? 'the office';
}

const PRACTICE_KEY = 'halley.help.practice';

/**
 * Decision 47: a rehearsal this phone heard about (the real stop is announced before Halley goes),
 * kept so the help page shows the practice banner while Halley is away, until its window ends.
 */
export function rememberPractice(p: HelpPractice | null): void {
  try {
    if (p) ls()?.setItem(PRACTICE_KEY, JSON.stringify(p));
    else ls()?.removeItem(PRACTICE_KEY);
  } catch (err) {
    console.warn('[halley] help: the rehearsal could not be remembered on this phone', err);
  }
}

export function rememberedPractice(now = Date.now()): HelpPractice | null {
  try {
    const raw = ls()?.getItem(PRACTICE_KEY);
    const p = raw ? (JSON.parse(raw) as HelpPractice) : null;
    return p && Date.parse(p.until) > now ? p : null;
  } catch (err) {
    console.warn('[halley] help: the remembered rehearsal could not be read', err);
    return null;
  }
}
