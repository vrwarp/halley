/**
 * Decision 28: a mis-tapped "That didn't work" (or "Didn't work") gets a short undo before anything
 * leaves the phone. About ten seconds; tests may shorten it.
 */
let ms = 10_000;

export function undoMs(): number {
  return ms;
}

/** Tests only: a shorter undo window. */
export function setUndoMs(next: number): void {
  ms = next;
}

// Countdowns running now, so a test can end one exactly when it means to (no racing a timer)
const running = new Set<() => void>();

/** The sheet registers each countdown's normal ending; returns how to forget it. */
export function trackUndo(end: () => void): () => void {
  running.add(end);
  return () => running.delete(end);
}

/** Tests only: end every running countdown now, as if its time had run out. */
export function endUndoNow(): void {
  for (const end of [...running]) end();
}

/** The action a "That didn't work" pill was beside, from the problem Help opened with. */
export const UNDO_PILL_BY_SITUATION: Record<string, string> = {
  publish_failed: 'didnt-work.publish',
  save_failed: 'didnt-work.save',
  upload_failed: 'didnt-work.upload',
  assistant_not_answering: 'didnt-work.assistant',
};
