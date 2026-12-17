/**
 * The layer-2 check, one link at a time (concept §7): is the phone online (`navigator.onLine` plus a
 * tiny no-cors probe outside Halley)? Is Halley's address reachable (anything answers)? Is Halley
 * answering (its own answer, with its mark)? Each step has a short limit; the verdict is plain.
 */
import { HALLEY_MARK_HEADER, type HelpVerdict } from '@halley/shared';

export type CheckLink = 'phone' | 'address' | 'halley';
export type CheckState = 'checking' | 'ok' | 'down' | 'slow' | 'skipped';

export interface CheckStep {
  link: CheckLink;
  state: CheckState;
  ms: number | null;
}

export const CHECK_LINK_WORDS: Record<CheckLink, string> = {
  phone: 'Your phone online',
  address: "Halley's address reachable",
  halley: 'Halley answering',
};

/** A small, public address outside Halley that answers quickly (only reachability is used). */
export const DEFAULT_PROBE_URL = 'https://www.gstatic.com/generate_204';
/** Halley's own tiny answer. */
export const PING_URL = '/api/help/ping';
export const CHECK_TIMEOUT_MS = 5_000;

export interface CheckDeps {
  fetch: typeof fetch;
  /**
   * Halley's own address (the ping): sends the phone's request id and records the answer as a
   * request in the flight recorder, so a failed check is "a failed request recorded on this phone"
   * and matches the server's line by id (fix round 3). Defaults to `fetch`.
   */
  halleyFetch?: typeof fetch;
  onLine: () => boolean;
  probeUrl?: string;
  pingUrl?: string;
  timeoutMs?: number;
  now?: () => number;
}

async function timed<T>(p: Promise<T>, ms: number): Promise<{ value: T } | { timeout: true } | { error: unknown }> {
  let t: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([p.then((value) => ({ value })), new Promise<{ timeout: true }>((resolve) => (t = setTimeout(() => resolve({ timeout: true }), ms)))]);
  } catch (error) {
    return { error };
  } finally {
    if (t) clearTimeout(t);
  }
}

/**
 * Runs the three checks in order, telling `onStep` as each starts and ends, and returns the verdict.
 * The probe outside Halley matters only when Halley can't be reached: it tells "your internet" from
 * "Halley's server".
 */
export async function runChecks(deps: CheckDeps, onStep: (steps: CheckStep[]) => void = () => {}): Promise<{ verdict: HelpVerdict; steps: CheckStep[] }> {
  const now = deps.now ?? (() => Date.now());
  const limit = deps.timeoutMs ?? CHECK_TIMEOUT_MS;
  const steps: CheckStep[] = [
    { link: 'phone', state: 'checking', ms: null },
    { link: 'address', state: 'checking', ms: null },
    { link: 'halley', state: 'checking', ms: null },
  ];
  const show = () => onStep(steps.map((s) => ({ ...s })));
  const set = (i: number, state: CheckState, ms: number | null) => {
    steps[i] = { ...steps[i]!, state, ms };
    show();
  };
  show();

  // 1. The phone
  let t0 = now();
  if (!deps.onLine()) {
    set(0, 'down', 0);
    set(1, 'skipped', null);
    set(2, 'skipped', null);
    return { verdict: 'phone_offline', steps };
  }
  const probe = await timed(deps.fetch(deps.probeUrl ?? DEFAULT_PROBE_URL, { mode: 'no-cors', cache: 'no-store', credentials: 'omit' }), Math.min(limit, 4_000));
  const internetOk = 'value' in probe;
  set(0, internetOk ? 'ok' : 'down', now() - t0);

  // 2 and 3. Halley's address, then Halley itself (one request answers both)
  t0 = now();
  // A timeout signal too, so the recorded request ends as "timeout" when nothing answers
  const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(limit + 250) : undefined;
  const ping = await timed((deps.halleyFetch ?? deps.fetch)(`${deps.pingUrl ?? PING_URL}?t=${now()}`, { cache: 'no-store', credentials: 'same-origin', ...(signal ? { signal } : {}) }), limit);
  const ms = now() - t0;
  if ('timeout' in ping) {
    // Nothing answered at Halley's address in time: that is "no answer", never "reachable" (fix round 1)
    set(1, 'slow', ms);
    set(2, 'slow', ms);
    // No answer in time is "not answering" (the phone reached the network; Halley said nothing)
    return { verdict: internetOk ? 'halley_not_answering' : 'cant_tell', steps };
  }
  if ('error' in ping) {
    set(1, 'down', ms);
    set(2, 'skipped', null);
    // The phone says it is online but nothing outside answered either: a Wi-Fi filter or a sign-in
    // page looks like this, so Help says it can't tell rather than blaming the phone (fix round 1)
    return { verdict: internetOk ? 'halley_unreachable' : 'cant_tell', steps };
  }
  // Something answered: the address is reachable, even if it was a router's error page
  set(1, 'ok', ms);
  const res = ping.value;
  const halley = res.headers.get(HALLEY_MARK_HEADER) === '1' && res.status < 500;
  set(2, halley ? 'ok' : 'down', ms);
  if (!halley) {
    // The phone reached something: its internet is fine even if the outside probe was blocked
    if (!internetOk) set(0, 'ok', steps[0]!.ms);
    return { verdict: 'halley_not_answering', steps };
  }
  if (!internetOk) set(0, 'ok', steps[0]!.ms);
  return { verdict: 'halley_answering', steps };
}
