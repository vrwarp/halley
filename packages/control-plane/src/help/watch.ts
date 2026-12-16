/**
 * **Try it while I watch**, on the server (the only live view, decision 60): for 2 minutes the
 * server logs at debug level every request whose id starts with the device's prefix
 * (`b-<session>-`), so the case's request ids carry everything.
 *
 * The registry is in memory (a restart ends a watch early). Matching is by request-id prefix only.
 */

interface Watch {
  prefix: string;
  caseCode: string;
  until: number;
}

const watches = new Map<string, Watch>();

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

/** Tests only. */
export function resetWatches(): void {
  watches.clear();
}
