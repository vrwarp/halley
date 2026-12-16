import 'fake-indexeddb/auto';
import { IDBFactory } from 'fake-indexeddb';
import { normalizeReferenceCode, parseReferenceCode, type HelpEvent } from '@halley/shared';
import { describe, expect, it } from 'vitest';
import { FlightRecorder, type FlightRecorderOptions } from './recorder.js';
import { IdbRecorderStore, MemoryRecorderStore } from './recorder-store.js';

const T0 = Date.UTC(2026, 11, 15, 10, 0, 0);

function memLocal() {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
}

function setup(over: Partial<FlightRecorderOptions> & { idb?: IDBFactory } = {}) {
  let now = T0;
  let perf = 0;
  const ticks: Array<() => void> = [];
  const local = over.local ?? memLocal();
  const idb = over.idb;
  const r = new FlightRecorder({
    now: () => now,
    perfNow: () => perf,
    local,
    openStore: idb ? () => IdbRecorderStore.open(idb) : async () => new MemoryRecorderStore(),
    persistStorage: async () => true,
    memoryUsage: () => null,
    setInterval: ((fn: () => void) => {
      ticks.push(fn);
      return 0 as unknown as ReturnType<typeof setInterval>;
    }) as unknown as typeof setInterval,
    clearInterval: (() => undefined) as unknown as typeof clearInterval,
    ...over,
  });
  return {
    r,
    local,
    advance: (ms: number) => {
      now += ms;
      perf += ms;
    },
    spendPerf: (ms: number) => {
      perf += ms;
    },
    tick: () => ticks.forEach((t) => t()),
    now: () => now,
  };
}

const kinds = (events: HelpEvent[]) => events.map((e) => e.kind);

describe('FlightRecorder', () => {
  it('records valid events with version, time and order, and refuses free text in exportable fields', async () => {
    const { r } = setup();
    await r.start();
    expect(r.record({ kind: 'tap', role: 'button', label: 'publish-confirm' })).toBe(true);
    expect(r.record({ kind: 'tap', role: 'button', label: 'Ruth Smith’s page' } as never)).toBe(false);
    const snap = r.snapshot();
    expect(kinds(snap.events)).toEqual(['recorder', 'tap']);
    expect(snap.events[1]).toMatchObject({ v: 1, t: T0, kind: 'tap', label: 'publish-confirm' });
    expect(snap.events[1]!.seq).toBeGreaterThan(snap.events[0]!.seq);
    expect(r.status()).toMatchObject({ state: 'memory_only', storage: 'memory', dropped: 1 });
  });

  it('keeps the last 10 minutes and about 5 MB', async () => {
    const { r, advance } = setup({ limits: { maxBytes: 2_000 } });
    await r.start();
    r.recordIntent('publish.start');
    advance(11 * 60_000);
    r.recordIntent('draft.save');
    let snap = r.snapshot();
    expect(snap.events.map((e) => (e.kind === 'intent' ? e.action : e.kind))).toEqual(['draft.save']);
    for (let i = 0; i < 100; i++) r.recordIntent('draft.save', `b-abc123-${i}`);
    snap = r.snapshot();
    expect(r.status().approxBytes).toBeLessThanOrEqual(2_000);
    expect(snap.events.length).toBeLessThan(40);
    expect(snap.events.at(-1)).toMatchObject({ kind: 'intent', ref: 'b-abc123-99' });
  });

  it('keeps notes in IndexedDB across a reload, and frozen cases for 7 days', async () => {
    const idb = new IDBFactory();
    const local = memLocal();
    const a = setup({ idb, local });
    await a.r.start();
    a.r.recordIntent('publish.start', 'b-abc123-1');
    const frozen = a.r.freezeCase({ kind: 'http_5xx', requestId: 'b-abc123-1', route: '/api/sessions/:x/publish', status: 502 });
    expect(frozen).not.toBeNull();
    expect(normalizeReferenceCode(frozen!.code)).toBe(frozen!.code);
    expect(parseReferenceCode(frozen!.code)).toMatchObject({ day: '2026-12-15', deviceId: a.r.deviceId });
    expect(frozen!.trigger.action).toBe('publish.start');
    await a.r.stop();

    // A reload: a new recorder on the same device storage
    const b = setup({ idb, local });
    await b.r.start();
    expect(b.r.deviceId).toBe(a.r.deviceId);
    expect(b.r.snapshot().events.some((e) => e.kind === 'intent' && e.action === 'publish.start')).toBe(true);
    expect((await b.r.listFrozenCases()).map((c) => c.code)).toEqual([frozen!.code]);
    expect(b.r.status()).toMatchObject({ storage: 'indexeddb', persisted: true, evicted: false });
    await b.r.stop();

    // Eight days later the case is gone
    const c = setup({ idb, local, now: () => T0 + 8 * 86_400_000 });
    await c.r.start();
    expect(await c.r.listFrozenCases()).toEqual([]);
  });

  it('notices when the browser wiped its storage', async () => {
    const local = memLocal();
    local.setItem('halley.help.lastWrite', String(T0 - 1000));
    const { r } = setup({ idb: new IDBFactory(), local });
    await r.start();
    expect(r.status().evicted).toBe(true);
    expect(r.snapshot().events[0]).toMatchObject({ kind: 'recorder', reason: 'storage_evicted' });
  });

  it('falls back to memory when IndexedDB is unavailable, and says so', async () => {
    const { r } = setup({ openStore: async () => Promise.reject(new DOMException('no', 'NotSupportedError')) });
    await r.start();
    expect(r.status()).toMatchObject({ state: 'memory_only', storage: 'memory', storageReason: 'indexeddb_unavailable' });
    expect(r.snapshot().events[0]).toMatchObject({ kind: 'recorder', state: 'memory_only', reason: 'indexeddb_unavailable' });
    // Fix round 1: the masked recording (A) is shed at once in memory only, and the status says so
    expect(r.status().medium).toEqual({ a: 'shed', b: 'on' });
    expect(r.snapshot().events.some((e) => e.kind === 'recorder' && e.reason === 'medium_shed_a')).toBe(true);
    expect(r.record({ kind: 'freeze', ms: 2500 })).toBe(true);
    expect(r.freezeCase({ kind: 'manual' })).not.toBeNull();
  });

  it('switches to memory when storage fills up', async () => {
    const store = new MemoryRecorderStore();
    (store as unknown as { kind: string }).kind = 'indexeddb';
    store.appendEvents = async () => Promise.reject(new DOMException('full', 'QuotaExceededError'));
    const { r } = setup({ openStore: async () => store });
    await r.start();
    r.recordIntent('image.upload');
    await r.flush();
    expect(r.status()).toMatchObject({ state: 'memory_only', storageReason: 'quota_exceeded' });
    expect(r.snapshot().events.some((e) => e.kind === 'recorder' && e.reason === 'quota_exceeded')).toBe(true);
  });

  it('samples repeated silent failures: the first, a count, and the last', async () => {
    const { r, advance, tick } = setup();
    await r.start();
    for (let i = 0; i < 5; i++) {
      r.record({ kind: 'request', requestId: `b-abc123-${i + 1}`, method: 'POST', route: '/api/sessions/:x/sync', outcome: 'http_error', status: 503 });
      advance(1000);
    }
    advance(31_000);
    tick();
    const events = r.snapshot().events.filter((e) => e.kind !== 'recorder');
    expect(events.map((e) => (e.kind === 'request' ? e.requestId : e.kind))).toEqual(['b-abc123-1', 'b-abc123-5', 'repeat']);
    expect(events[2]).toMatchObject({ kind: 'repeat', count: 5, firstT: T0, lastT: T0 + 4000 });
  });

  it('keeps a frozen case small: the newest events up to its size cap', async () => {
    const { r } = setup({ limits: { maxCaseBytes: 1_000 } });
    await r.start();
    for (let i = 0; i < 50; i++) r.recordIntent('draft.save', `b-abc123-${i}`);
    const c = r.freezeCase({ kind: 'manual' })!;
    expect(JSON.stringify(c.events).length).toBeLessThanOrEqual(1_100);
    expect(c.events.at(-1)).toMatchObject({ ref: 'b-abc123-49' });
  });

  it('freezes at most one case a minute for the same failure', async () => {
    const { r, advance } = setup();
    await r.start();
    const trigger = { kind: 'http_5xx' as const, route: '/api/sessions/:x/publish', status: 502 };
    expect(r.freezeCase(trigger)).not.toBeNull();
    expect(r.freezeCase(trigger)).toBeNull();
    expect(r.freezeCase({ ...trigger, status: 504 })).not.toBeNull();
    advance(61_000);
    expect(r.freezeCase(trigger)).not.toBeNull();
    const codes = (await r.listFrozenCases()).map((c) => c.code);
    expect(new Set(codes).size).toBe(3);
  });

  it('obeys the admin kill switch, and remembers it on the device', async () => {
    const local = memLocal();
    const a = setup({ local });
    await a.r.start();
    a.r.applyServerSwitch(false);
    expect(a.r.status()).toMatchObject({ state: 'off', offReason: 'kill_switch' });
    expect(a.r.record({ kind: 'freeze', ms: 3000 })).toBe(false);
    expect(a.r.freezeCase({ kind: 'manual' })).toBeNull();
    expect(a.r.snapshot().events.at(-1)).toMatchObject({ kind: 'recorder', state: 'off', reason: 'kill_switch' });

    const b = setup({ local });
    expect(b.r.status().state).toBe('off');
    b.r.applyServerSwitch(true);
    expect(b.r.status().state).not.toBe('off');
    expect(b.r.record({ kind: 'freeze', ms: 3000 })).toBe(true);
  });

  it('turns itself off past its overhead budget, and records why', async () => {
    const { r, spendPerf, advance } = setup();
    await r.start();
    // Each event "costs" 50 ms of a 10 s window: 25 events = 12.5 %, far over 2 %
    const slow = new FlightRecorder({
      ...{},
      now: () => T0,
      perfNow: (() => {
        let p = 0;
        return () => (p += 25);
      })(),
      local: memLocal(),
      openStore: async () => new MemoryRecorderStore(),
      memoryUsage: () => null,
    });
    for (let i = 0; i < 500 && slow.status().state !== 'off'; i++) slow.recordIntent('draft.save');
    expect(slow.status()).toMatchObject({ state: 'off', offReason: 'overhead_budget' });
    expect(slow.snapshot().events.at(-1)).toMatchObject({ kind: 'recorder', state: 'off', reason: 'overhead_budget' });
    // The normal recorder stays on
    spendPerf(0);
    advance(10);
    expect(r.status().state).toBe('memory_only');
    await slow.stop();
  });

  it('turns itself off under memory pressure, stalled frames, or its own errors', async () => {
    let usage = 0.5;
    const mem = setup({ memoryUsage: () => usage });
    await mem.r.start();
    usage = 0.95;
    mem.tick();
    expect(mem.r.status()).toMatchObject({ state: 'off', offReason: 'memory_pressure' });

    const stalled = setup();
    await stalled.r.start();
    for (let i = 0; i < 5; i++) stalled.r.record({ kind: 'freeze', ms: 2500 });
    expect(stalled.r.status()).toMatchObject({ state: 'off', offReason: 'stalled_frames' });

    const faulty = setup();
    await faulty.r.start();
    faulty.r.subscribe(() => {
      throw new Error('listener broke');
    });
    for (let i = 0; i < 6; i++) faulty.r.freezeCase({ kind: 'manual', name: `E${i}` });
    expect(faulty.r.status()).toMatchObject({ state: 'off', offReason: 'own_errors' });
    expect(faulty.r.lastOwnError).toContain('listener broke');
  });

  it('never throws into the page', async () => {
    const { r } = setup({ openStore: async () => Promise.reject(new Error('boom')) });
    await expect(r.start()).resolves.toBeUndefined();
    expect(() => r.record({ kind: 'nonsense' } as never)).not.toThrow();
    expect(() => r.snapshot()).not.toThrow();
  });

  it('makes request and message ids', () => {
    const { r } = setup();
    expect(r.nextRequestId()).toMatch(/^b-[a-z0-9]{6}-1$/);
    expect(r.nextRequestId()).toMatch(/^b-[a-z0-9]{6}-2$/);
    expect(r.nextMessageId()).toMatch(/^m-[a-z0-9]{6}-1$/);
  });
});

describe('FlightRecorder: replay’s medium layers (slice 6)', () => {
  const state = (n: number) => ({ kind: 'state' as const, screen: 'editor', route: '/?session=:x', controls: [{ label: `c-${n}` }], inside: { title: 'x'.repeat(200) } });
  const frame = () => ({ kind: 'dom' as const, cause: 'change' as const, vw: 100, vh: 100, scrollY: 0, nodes: Array.from({ length: 50 }, (_, i) => ({ p: -1, tag: 'div', x: i, y: i, w: 10, h: 10, text: 5 })) });

  it('keeps the medium layers within their share, dropping masked frames before states, never the core events', async () => {
    const { r } = setup({ limits: { maxBytes: 60_000, mediumShare: 0.5 } });
    await r.start();
    r.record({ kind: 'tap', role: 'button', label: 'editor.publish' });
    for (let i = 0; i < 5; i++) r.record(state(i));
    for (let i = 0; i < 20; i++) r.record(frame());
    const events = r.snapshot().events;
    const bytes = (k: string) => events.filter((e) => e.kind === k).reduce((n, e) => n + JSON.stringify(e).length, 0);
    expect(bytes('dom') + bytes('state')).toBeLessThanOrEqual(30_000);
    expect(events.filter((e) => e.kind === 'state')).toHaveLength(5);
    expect(events.some((e) => e.kind === 'tap')).toBe(true);
  });

  it('sheds the masked recording first, then the rebuilt screens, under pressure; the step strip goes on', async () => {
    const { r } = setup();
    await r.start();
    expect(r.mediumAllowed('a')).toBe(true);
    r.checkMediumPressure(0.8);
    expect(r.status().medium).toEqual({ a: 'shed', b: 'on' });
    expect(r.record(frame())).toBe(false);
    expect(r.record(state(1))).toBe(true);
    r.checkMediumPressure(0.9);
    expect(r.status().medium).toEqual({ a: 'shed', b: 'shed' });
    expect(r.record(state(2))).toBe(false);
    expect(r.record({ kind: 'tap', role: 'button' })).toBe(true);
    const reasons = r.snapshot().events.filter((e) => e.kind === 'recorder').map((e) => (e as { reason: string }).reason);
    expect(reasons).toEqual(expect.arrayContaining(['medium_shed_a', 'medium_shed_b']));
  });

  it('a frozen case keeps its steps first and the medium layers within their own budget', async () => {
    const { r } = setup({ limits: { maxCaseMediumBytes: 4_000 } });
    await r.start();
    for (let i = 0; i < 10; i++) r.record(frame());
    r.record(state(1));
    r.record({ kind: 'tap', role: 'button', label: 'editor.publish' });
    const c = r.freezeCase({ kind: 'http_5xx', route: '/api/x', status: 502 })!;
    const medium = c.events.filter((e) => e.kind === 'dom' || e.kind === 'state');
    expect(medium.reduce((n, e) => n + JSON.stringify(e).length, 0)).toBeLessThanOrEqual(4_000);
    expect(c.events.some((e) => e.kind === 'tap')).toBe(true);
    expect(medium.some((e) => e.kind === 'state')).toBe(true);
  });
});
