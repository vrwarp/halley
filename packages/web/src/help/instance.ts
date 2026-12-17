/**
 * The page's one flight recorder. `getRecorder()` always returns a recorder: before
 * `installHelpRecorder` runs (unit tests, early code) it is a memory-only one that is never started.
 */
import { FlightRecorder } from './recorder.js';

let current: FlightRecorder | null = null;

export function getRecorder(): FlightRecorder {
  current ??= new FlightRecorder({ openStore: undefined, local: null });
  return current;
}

/** Replaces the page's recorder (installation, tests). */
export function setRecorder(r: FlightRecorder | null): void {
  current = r;
}
