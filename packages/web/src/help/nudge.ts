/**
 * One nudge about a half-finished draft, at the next visit (owner decision 2): a draft of the
 * person's own, with changes that were never published, last touched on an earlier visit. Each
 * draft is nudged about once, ever, on this device.
 */
import type { EditorSessionDto } from '@halley/shared';

const KEY = 'halley.help.nudged.';
/** "An earlier visit": untouched for at least this long. */
export const NUDGE_AFTER_MS = 2 * 60 * 60_000;

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch (err) {
    console.warn('[halley] help: no local storage for the draft nudge', err);
    return null;
  }
}

function nudged(userId: string, s = storage()): Set<string> {
  try {
    const raw = s?.getItem(KEY + userId);
    return new Set(raw ? (JSON.parse(raw) as string[]) : []);
  } catch (err) {
    console.warn('[halley] help: the draft nudge memory could not be read', err);
    return new Set();
  }
}

export function markNudged(userId: string, sessionId: string, s = storage()): void {
  try {
    const set = nudged(userId, s);
    set.add(sessionId);
    s?.setItem(KEY + userId, JSON.stringify([...set].slice(-200)));
  } catch (err) {
    console.warn('[halley] help: the draft nudge could not be remembered', err);
  }
}

/** The draft to nudge about now, or null. Marks it, so it is offered only once. */
export function halfFinishedDraft(drafts: EditorSessionDto[], userId: string, now = Date.now(), s = storage()): EditorSessionDto | null {
  if (!s) return null;
  const seen = nudged(userId, s);
  const candidate = drafts
    .filter(
      (d) =>
        d.isOwner &&
        d.kind !== 'browse' &&
        (d.status === 'running' || d.status === 'sleeping') &&
        d.changedFilesCount > 0 &&
        !d.archivedAt &&
        now - Date.parse(d.lastActiveAt) >= NUDGE_AFTER_MS &&
        !seen.has(d.id),
    )
    .sort((a, b) => Date.parse(b.lastActiveAt) - Date.parse(a.lastActiveAt))[0];
  if (!candidate) return null;
  markNudged(userId, candidate.id, s);
  return candidate;
}
