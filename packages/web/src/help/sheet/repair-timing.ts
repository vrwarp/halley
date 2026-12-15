/** How long the sheet follows a repair the server runs, and how often it looks (tests shorten it). */
export let REPAIR_WAIT_MS = 130_000;
export let REPAIR_POLL_MS = 1_000;

export function setRepairTiming(waitMs: number, pollMs: number): void {
  REPAIR_WAIT_MS = waitMs;
  REPAIR_POLL_MS = pollMs;
}
