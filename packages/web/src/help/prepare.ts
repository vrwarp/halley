/**
 * "Open the editor with this ready" (decision 13: point, prepare, hand over). Help puts the exact
 * request in the draft's assistant box and points at Send; the person reads it and presses Send
 * themselves. Help never sends to the assistant and never edits.
 *
 * The request waits here (and in this tab's session storage, so it survives opening the draft) until
 * the draft's composer takes it.
 */
const KEY = 'halley.help.prepared';
/** The last prepared request a composer took (so the phone editor can still open its chat for it). */
let lastTaken: { sessionId: string; at: number } | null = null;
const EVENT = 'halley:help-prepared';

interface Prepared {
  sessionId: string | null;
  text: string;
  at: number;
}

function read(): Prepared | null {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Prepared) : null;
  } catch (err) {
    console.warn('[halley] help: the prepared request could not be read', err);
    return null;
  }
}

/** Puts `text` in the assistant box of `sessionId` (any draft when null). Does not send it. */
export function prepareRequest(sessionId: string | null, text: string): void {
  const p: Prepared = { sessionId, text: text.slice(0, 2000), at: Date.now() };
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify(p));
  } catch (err) {
    console.warn('[halley] help: the prepared request could not be kept for the next screen', err);
  }
  window.dispatchEvent(new CustomEvent(EVENT, { detail: p }));
}

/**
 * For the draft's composer: calls `put(text)` with a request Help prepared for this draft (now, or
 * when one is prepared later). The text is taken once. Returns the unsubscribe.
 */
export function onPreparedRequest(sessionId: string, put: (text: string) => void): () => void {
  const take = (p: Prepared | null) => {
    if (!p || (p.sessionId && p.sessionId !== sessionId) || Date.now() - p.at > 10 * 60_000) return;
    lastTaken = { sessionId, at: Date.now() };
    try {
      window.sessionStorage.removeItem(KEY);
    } catch (err) {
      console.warn('[halley] help: the prepared request could not be cleared', err);
    }
    put(p.text);
  };
  take(read());
  const onEvent = (e: Event) => take((e as CustomEvent<Prepared>).detail);
  window.addEventListener(EVENT, onEvent);
  return () => window.removeEventListener(EVENT, onEvent);
}

/**
 * For the phone editor: told when Help prepares a request for this draft, so it can open the chat
 * and show it (fix round 1: on a phone the box was closed and hidden under Help's strip). Does not
 * take the text; the composer does. Returns the unsubscribe.
 */
export function onRequestPrepared(sessionId: string, fn: () => void): () => void {
  const onEvent = (e: Event) => {
    const p = (e as CustomEvent<Prepared>).detail;
    if (!p.sessionId || p.sessionId === sessionId) fn();
  };
  window.addEventListener(EVENT, onEvent);
  const waiting = read();
  if (waiting && (!waiting.sessionId || waiting.sessionId === sessionId) && Date.now() - waiting.at <= 10 * 60_000) fn();
  else if (lastTaken && lastTaken.sessionId === sessionId && Date.now() - lastTaken.at <= 10_000) fn();
  return () => window.removeEventListener(EVENT, onEvent);
}
