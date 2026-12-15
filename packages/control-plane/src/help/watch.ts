/**
 * Listening closer, on the server.
 *
 * - **Try it while I watch**: for 2 minutes the server logs at debug level every request whose id
 *   starts with the device's prefix (`b-<session>-`), so the case's request ids carry everything.
 * - **The developer listens closer**: an admin switch for one person or one draft for a day; their
 *   requests are logged at debug level too, and their device turns on high-detail capture.
 *
 * The registry is in memory (a restart ends a watch early; a listen is kept in settings and read
 * back). Matching is by request-id prefix, the person's email and the draft id: nothing else.
 */
import type { HelpListen } from '@halley/shared';

interface Watch {
  prefix: string;
  caseCode: string;
  until: number;
}

const watches = new Map<string, Watch>();
let listens: HelpListen[] = [];

/** Starts (or extends) a watch on a device's request ids. */
export function startWatch(caseCode: string, prefix: string, untilMs: number): void {
  watches.set(prefix, { prefix, caseCode, until: untilMs });
}

export function stopWatch(prefix: string): void {
  watches.delete(prefix);
}

/** The watch covering this request id now, if any. */
export function watchFor(requestId: string | undefined, nowMs: number): Watch | null {
  if (!requestId) return null;
  for (const w of watches.values()) {
    if (w.until < nowMs) {
      watches.delete(w.prefix);
      continue;
    }
    if (requestId.startsWith(w.prefix)) return w;
  }
  return null;
}

/** The active watch of a case, if any. */
export function watchOfCase(caseCode: string, nowMs: number): Watch | null {
  for (const w of watches.values()) if (w.caseCode === caseCode && w.until >= nowMs) return w;
  return null;
}

export function setListens(next: HelpListen[]): void {
  listens = [...next];
}

export function activeListens(nowMs: number): HelpListen[] {
  return listens.filter((l) => Date.parse(l.until) >= nowMs);
}

/** Until when an admin asked to listen closer to this person or this draft (ISO), or null. */
export function listeningUntil(q: { email?: string | null; sessionId?: string | null }, nowMs: number): string | null {
  const email = q.email?.toLowerCase();
  let best: string | null = null;
  for (const l of activeListens(nowMs)) {
    const hit = (l.kind === 'person' && email && l.target.toLowerCase() === email) || (l.kind === 'draft' && q.sessionId && l.target === q.sessionId);
    if (hit && (!best || l.until > best)) best = l.until;
  }
  return best;
}

/** True when this request should be logged at debug level. */
export function debugFor(q: { requestId?: string; email?: string | null; sessionId?: string | null }, nowMs: number): boolean {
  return Boolean(watchFor(q.requestId, nowMs) || listeningUntil(q, nowMs));
}

/** Tests only. */
export function resetWatches(): void {
  watches.clear();
  listens = [];
}
