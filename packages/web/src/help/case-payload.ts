/**
 * What the device sends with a case: the frozen case (made at the failure) and the recorder's
 * recent events, trimmed to fit (newest kept), validated by the shared schema on the server.
 */
import { isMediumEvent, type FrozenCase, type HelpDeviceEvidence, type HelpEvent } from '@halley/shared';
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

/**
 * The core case: the frozen case and the recent events, without the replay's medium layers (they
 * follow on their own, `mediumEvidence`), so a small core case goes first on a weak connection.
 */
export function deviceEvidence(recorder: FlightRecorder, frozen: FrozenCase | null): HelpDeviceEvidence {
  const snap = recorder.snapshot();
  const known = new Set((frozen?.events ?? []).map((e) => `${e.t}:${e.seq}`));
  const fresh = snap.events.filter((e) => !known.has(`${e.t}:${e.seq}`) && !isMediumEvent(e));
  return {
    ...(frozen ? { frozenCase: { ...frozen, events: frozen.events.filter((e) => !isMediumEvent(e)) } } : {}),
    snapshot: { takenAt: snap.takenAt, deviceId: snap.deviceId, events: trimEvents(fresh), status: snap.status },
  };
}

/** The replay's medium layers sent after the core case, at most about this much JSON. */
export const MEDIUM_BUDGET_BYTES = 1536 * 1024;

/**
 * The replay's medium layers for a case: from the frozen case (what was on screen at the failure)
 * and the recorder now, without repeats, the rebuilt screens (B) first, then the newest masked
 * frames (A) that fit.
 */
export function mediumEvidence(recorder: FlightRecorder, frozen: FrozenCase | null, budget = MEDIUM_BUDGET_BYTES): HelpEvent[] {
  const seen = new Set<string>();
  const all: HelpEvent[] = [];
  for (const e of [...(frozen?.events ?? []), ...recorder.snapshot().events]) {
    if (!isMediumEvent(e)) continue;
    const k = `${e.t}:${e.seq}:${e.kind}`;
    if (seen.has(k)) continue;
    seen.add(k);
    all.push(e);
  }
  const states = trimEvents(all.filter((e) => e.kind === 'state'), Math.floor(budget / 2));
  const used = states.reduce((n, e) => n + JSON.stringify(e).length, 0);
  const frames = trimEvents(all.filter((e) => e.kind === 'dom'), budget - used);
  return [...states, ...frames].sort((a, b) => a.t - b.t || a.seq - b.seq);
}
