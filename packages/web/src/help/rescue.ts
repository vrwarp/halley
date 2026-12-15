/**
 * Rescue: what the person typed (the assistant box, forms) is kept safe on this device, in Help's
 * own store, so it can be offered back after something fails ("I kept what you typed").
 *
 * Never passwords or one-time codes, never Help's own fields, never sent anywhere. Kept for a day,
 * at most ten fields. A field the person empties themselves is forgotten, and so is a form that was
 * sent; the composer forgets its text once it was sent (`forgetRescued`).
 */
const KEY = 'halley.help.rescue';
const MAX_FIELDS = 10;
const MAX_CHARS = 5000;
const KEEP_MS = 24 * 60 * 60_000;
/** Shorter than this is not worth offering back. */
const MIN_CHARS = 12;

export interface Rescued {
  key: string;
  route: string;
  text: string;
  at: number;
}

export function listRescued(now = Date.now()): Rescued[] {
  try {
    const raw = window.localStorage.getItem(KEY);
    const list = raw ? (JSON.parse(raw) as Rescued[]) : [];
    return list.filter((r) => now - r.at <= KEEP_MS);
  } catch (err) {
    console.warn('[halley] help: rescued words could not be read', err);
    return [];
  }
}

function save(list: Rescued[]): void {
  try {
    window.localStorage.setItem(KEY, JSON.stringify(list.slice(-MAX_FIELDS)));
  } catch (err) {
    console.warn('[halley] help: rescued words could not be kept', err);
  }
}

export function keyOf(el: Element): string {
  const labelled = el.closest('[data-help-id], [data-testid]');
  return (labelled?.getAttribute('data-help-id') ?? labelled?.getAttribute('data-testid') ?? el.getAttribute('name') ?? el.id ?? 'field').slice(0, 80) || 'field';
}

/** Keeps (or forgets, when empty) what was typed in one field. */
export function keepRescued(key: string, route: string, text: string, now = Date.now()): void {
  const rest = listRescued(now).filter((r) => r.key !== key);
  if (text.trim().length < MIN_CHARS) return save(rest);
  save([...rest, { key, route, text: text.slice(0, MAX_CHARS), at: now }]);
}

export function forgetRescued(key: string): void {
  save(listRescued().filter((r) => r.key !== key));
}

/** The words to offer back: typed in a field that is now empty (or gone), newest first. */
export function rescueToOffer(now = Date.now()): Rescued | null {
  for (const r of [...listRescued(now)].reverse()) {
    const field = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[data-help-id="${CSS.escape(r.key)}"], [data-testid="${CSS.escape(r.key)}"]`);
    const value = field && 'value' in field ? field.value : '';
    if (!value.trim()) return r;
  }
  return null;
}

function eligible(el: EventTarget | null): el is HTMLInputElement | HTMLTextAreaElement {
  if (el instanceof HTMLTextAreaElement) return !el.closest('[data-help-ui]');
  if (!(el instanceof HTMLInputElement)) return false;
  if (!['text', 'search', ''].includes(el.type)) return false;
  if (el.autocomplete === 'one-time-code' || el.closest('[data-help-ui]')) return false;
  return true;
}

let installed = false;

/** Listens to typing on the page (once). */
export function installRescue(): void {
  if (installed || typeof document === 'undefined') return;
  installed = true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: HTMLInputElement | HTMLTextAreaElement | null = null;
  const flush = () => {
    timer = null;
    const el = pending;
    pending = null;
    if (el) keepRescued(keyOf(el), window.location.pathname + window.location.search.replace(/=[^&]*/g, '=:x'), el.value);
  };
  // A form that was sent has done its job: its words need no rescue
  document.addEventListener(
    'submit',
    (e) => {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = null;
      const form = e.target instanceof HTMLFormElement ? e.target : null;
      for (const el of Array.from(form?.querySelectorAll('input, textarea') ?? [])) if (eligible(el)) forgetRescued(keyOf(el));
    },
    { capture: true, passive: true },
  );
  document.addEventListener(
    'input',
    (e) => {
      if (!eligible(e.target)) return;
      if (pending && pending !== e.target) flush();
      pending = e.target;
      if (timer) clearTimeout(timer);
      timer = setTimeout(flush, 600);
    },
    { capture: true, passive: true },
  );
}
