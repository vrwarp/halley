/**
 * The browser end of the trace: every request the app makes goes through `tracedFetch`, which
 * sends `X-Request-Id: b-<session>-<counter>` (the server logs it on every line it writes for
 * that request), records the request in the flight recorder with the id the server echoed and
 * the server's clock, and freezes a case when the request fails (5xx, network error) or hangs
 * for 30 seconds.
 */
import { routeTemplate, type FrozenCaseTriggerInfo } from '@halley/shared';
import { intentForRequest } from './intents.js';
import { getRecorder } from './instance.js';

export const REQUEST_ID_HEADER = 'X-Request-Id';
/** Server time in epoch ms (set by the control plane), finer than the `Date` header. */
export const SERVER_TIME_HEADER = 'X-Halley-Time';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';
const METHODS = new Set<Method>(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);

export interface TracedFetchOptions {
  /** Halley's name for the action this request carries out (default: from the route). */
  intent?: string;
  /** Failures are expected (polling a preview that is still starting): record, but freeze no case. */
  expectFailures?: boolean;
}

function urlOf(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/** Server time from the response: `X-Halley-Time` (ms), else the `Date` header (seconds). */
export function serverTimeOf(headers: Headers): number | undefined {
  const fine = Number(headers.get(SERVER_TIME_HEADER));
  if (Number.isFinite(fine) && fine > 0) return Math.round(fine);
  const date = headers.get('Date');
  const parsed = date ? Date.parse(date) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : undefined;
}

/**
 * `fetch` with a request id, recorded in the flight recorder. Behaves exactly like `fetch`
 * (same result, same errors); the recording can never make it fail.
 */
export async function tracedFetch(input: RequestInfo | URL, init: RequestInit = {}, opts: TracedFetchOptions = {}): Promise<Response> {
  const recorder = getRecorder();
  const url = urlOf(input);
  const rawMethod = (init.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  const method: Method = METHODS.has(rawMethod as Method) ? (rawMethod as Method) : 'GET';
  const route = routeTemplate(url);
  const requestId = recorder.nextRequestId();
  const headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
  if (!headers.has(REQUEST_ID_HEADER)) headers.set(REQUEST_ID_HEADER, requestId);
  const intent = opts.intent ?? intentForRequest(method, route);
  if (intent) recorder.recordIntent(intent, requestId);

  const startedAt = Date.now();
  const t0 = performance.now();
  const freeze = (trigger: Omit<FrozenCaseTriggerInfo, 'requestId' | 'route' | 'method'>) => {
    if (!opts.expectFailures) recorder.freezeCase({ ...trigger, requestId, route, method, ...(intent ? { action: intent } : {}) });
  };
  let settled = false;
  const hangTimer = setTimeout(() => {
    if (settled) return;
    recorder.record({ kind: 'request', requestId, method, route, outcome: 'hanging', ms: Math.round(performance.now() - t0) });
    freeze({ kind: 'request_hanging' });
  }, recorder.limits.hangingMs);

  try {
    const res = await fetch(input, { ...init, headers });
    settled = true;
    const ms = Math.round(performance.now() - t0);
    const serverTime = serverTimeOf(res.headers);
    const echoed = res.headers.get(REQUEST_ID_HEADER) ?? undefined;
    recorder.record({
      kind: 'request',
      requestId,
      method,
      route,
      outcome: res.ok || res.status < 400 ? 'ok' : 'http_error',
      status: res.status,
      ms,
      ...(echoed ? { echoedId: echoed.slice(0, 128) } : {}),
      ...(serverTime !== undefined ? { serverTime, clockOffsetMs: Math.round(serverTime - (startedAt + ms / 2)) } : {}),
    });
    if (res.status >= 500) freeze({ kind: 'http_5xx', status: res.status });
    return res;
  } catch (err) {
    settled = true;
    const aborted = err instanceof DOMException && err.name === 'AbortError';
    const timedOut = err instanceof DOMException && err.name === 'TimeoutError';
    recorder.record({
      kind: 'request',
      requestId,
      method,
      route,
      outcome: aborted ? 'aborted' : timedOut ? 'timeout' : 'network_error',
      ms: Math.round(performance.now() - t0),
      inside: { message: err instanceof Error ? err.message.slice(0, 500) : String(err).slice(0, 500), path: url.slice(0, 500) },
    });
    if (!aborted) freeze({ kind: 'network_error' });
    throw err;
  } finally {
    clearTimeout(hangTimer);
  }
}
