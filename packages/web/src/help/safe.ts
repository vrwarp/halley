/**
 * Help never breaks the app (fix round 3, theme C). Everything Help runs inside a Halley screen's
 * render (`useHelpPlace`, the tucking check, the nudge) goes through `helpSafe`: a failure there is
 * written down once per place as a quiet device note ("help failed at useHelpPlace") and Help carries
 * on without it. It never throws into the host screen.
 */
import { normalizeStack, type EditorSessionDto } from '@halley/shared';
import { getRecorder } from './instance.js';

const noted = new Set<string>();

/** Writes "Help failed at <at>" once per page load (a device note; it goes with a case like any event). */
export function noteHelpFailed(at: string, err: unknown): void {
  console.warn(`[halley] help: ${at} failed; Help carries on without it`, err);
  if (noted.has(at)) return;
  noted.add(at);
  try {
    const e = err as { name?: unknown; stack?: unknown } | null;
    getRecorder().record({
      kind: 'error',
      source: 'caught',
      name: 'HELP_INSTRUMENT_FAILED',
      code: /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(at) ? at : 'help',
      frames: normalizeStack(typeof e?.stack === 'string' ? e.stack : undefined),
    });
  } catch (recordErr) {
    console.warn('[halley] help: the note about it could not be kept either', recordErr);
  }
}

/** Runs `fn`; if it throws, notes it and returns `fallback`. */
export function helpSafe<T>(at: string, fn: () => T, fallback: T): T {
  try {
    return fn();
  } catch (err) {
    noteHelpFailed(at, err);
    return fallback;
  }
}

/** Only what looks like a draft (malformed lists from the server are not Help's to crash on). */
export function saneDrafts(drafts: unknown): EditorSessionDto[] | undefined {
  if (drafts === undefined || drafts === null) return undefined;
  if (!Array.isArray(drafts)) return [];
  return drafts.filter((d): d is EditorSessionDto => typeof d === 'object' && d !== null && typeof (d as { id?: unknown }).id === 'string');
}

/** JSON for comparing places; a cyclic or odd value gets one fixed key (never a loop of re-renders), never throws. */
export function placeKey(value: unknown): string {
  try {
    return JSON.stringify(value) ?? '';
  } catch (err) {
    noteHelpFailed('placeKey', err);
    return 'unkeyable';
  }
}

let step: { id: string; code: string | null; filed: boolean } | null = null;
/** The card Help is on, its case's code and whether it is filed (so a failure can say "help failed at step X"). */
export function setHelpStep(next: { id: string; code: string | null; filed: boolean } | null): void {
  step = next;
}
export function helpStep(): { id: string; code: string | null; filed: boolean } | null {
  return step;
}

/** For tests. */
export function resetHelpFailedNotes(): void {
  noted.clear();
}
