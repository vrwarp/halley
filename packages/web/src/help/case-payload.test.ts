import { HELP_EVENT_SCHEMA_VERSION, type FrozenCase, type HelpEvent } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import { deviceEvidence, mediumEvidence } from './case-payload.js';
import { FlightRecorder } from './recorder.js';
import { MemoryRecorderStore } from './recorder-store.js';

describe('the core case and the replay that follows it', () => {
  it('keeps the medium layers out of the core case and sends them on their own, states first', async () => {
    const r = new FlightRecorder({ openStore: async () => new MemoryRecorderStore(), local: null, persistStorage: async () => null, memoryUsage: () => null });
    await r.start();
    r.record({ kind: 'tap', role: 'button', label: 'editor.publish' });
    r.record({ kind: 'state', screen: 'editor', route: '/' });
    r.record({ kind: 'dom', cause: 'tap', vw: 10, vh: 10, scrollY: 0, nodes: Array.from({ length: 40 }, (_, i) => ({ p: -1, tag: 'div', x: i, y: 0, w: 10, h: 10 })) });
    const t = Date.now();
    const frozen: FrozenCase = {
      v: HELP_EVENT_SCHEMA_VERSION,
      code: 'HLP-7K2Q-M4XA',
      createdAt: t,
      expiresAt: t + 1000,
      deviceId: '7K',
      trigger: { kind: 'manual' },
      events: [{ v: 1, t: t - 10, seq: 999, kind: 'state', screen: 'dashboard', route: '/' } as HelpEvent, { v: 1, t: t - 9, seq: 1000, kind: 'tap', role: 'button' } as HelpEvent],
    };
    const ev = deviceEvidence(r, frozen);
    const all = [...(ev.frozenCase?.events ?? []), ...(ev.snapshot?.events ?? [])];
    expect(all.some((e) => e.kind === 'state' || e.kind === 'dom')).toBe(false);
    expect(all.filter((e) => e.kind === 'tap')).toHaveLength(2);
    const medium = mediumEvidence(r, frozen);
    expect(medium.map((e) => e.kind).sort()).toEqual(['dom', 'state', 'state']);
    // A tiny budget keeps the states and leaves the frames out
    const small = mediumEvidence(r, frozen, 400);
    expect(small.length).toBeGreaterThan(0);
    expect(small.every((e) => e.kind === 'state')).toBe(true);
  });
});
