/**
 * What the device sends with a case: the frozen case (made at the failure) and the recorder's
 * recent events, trimmed to fit (newest kept), validated by the shared schema on the server.
 */
import type { FrozenCase, HelpDeviceEvidence, HelpEvent } from '@halley/shared';
import type { FlightRecorder } from './recorder.js';

/** The recent events sent with a case, at most about this much JSON. */
export const SNAPSHOT_BUDGET_BYTES = 384 * 1024;

export function trimEvents(events: HelpEvent[], budget = SNAPSHOT_BUDGET_BYTES): HelpEvent[] {
  const out: HelpEvent[] = [];
  let bytes = 0;
  for (let i = events.length - 1; i >= 0; i--) {
    const size = JSON.stringify(events[i]).length;
    if (bytes + size > budget) break;
    bytes += size;
    out.push(events[i]!);
  }
  return out.reverse();
}

export function deviceEvidence(recorder: FlightRecorder, frozen: FrozenCase | null): HelpDeviceEvidence {
  const snap = recorder.snapshot();
  const known = new Set((frozen?.events ?? []).map((e) => `${e.t}:${e.seq}`));
  const fresh = snap.events.filter((e) => !known.has(`${e.t}:${e.seq}`));
  return {
    ...(frozen ? { frozenCase: frozen } : {}),
    snapshot: { takenAt: snap.takenAt, deviceId: snap.deviceId, events: trimEvents(fresh), status: snap.status },
  };
}
