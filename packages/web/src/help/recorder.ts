/**
 * Halley Help's flight recorder: always on, on the device, the last 10 minutes (or about 5 MB) of
 * what happened, in the shared event format (`@halley/shared` help-events). Nothing leaves the
 * device unless help is used.
 *
 * It must never become the incident:
 *  - every public method catches its own errors; it never throws into the page;
 *  - it measures its own cost and turns itself off past an overhead budget, under memory
 *    pressure, when the page keeps stalling, or after repeated errors of its own, recording a
 *    `recorder` event that says so;
 *  - an admin kill switch (from the server) turns it off;
 *  - when IndexedDB is not available (private browsing, storage full) it keeps notes in memory
 *    and says so (`status().storage === 'memory'`: "I can't keep notes on this device");
 *  - repeated silent failures are sampled: the first is recorded in full, then a count, and the
 *    last one in full with a `repeat` summary.
 *
 * On a failure (5xx, network error, a request hanging 30 s, the error boundary, an unhandled
 * rejection) it freezes a **case**: the recent events plus a reference code, kept 7 days, so Help
 * can open "already knowing".
 */
import {
  HELP_EVENT_SCHEMA_VERSION,
  isMediumEvent,
  isReferenceDeviceId,
  makeReferenceCode,
  newReferenceDeviceId,
  parseHelpEvent,
  type FrozenCase,
  type FrozenCaseTriggerInfo,
  type HelpEvent,
  type HelpEventInput,
} from '@halley/shared';
import { IdbRecorderStore, MemoryRecorderStore, isQuotaError, type RecorderStore } from './recorder-store.js';

const DAY_MS = 86_400_000;

/** Defaults (owner decision 10: device 10 min / 5 MB, frozen cases 7 days). */
export const RECORDER_LIMITS = {
  /** Events older than this are dropped. */
  windowMs: 10 * 60_000,
  /** Approximate cap on kept events (JSON size). */
  maxBytes: 5 * 1024 * 1024,
  /** Frozen cases are deleted after this. */
  frozenCaseTtlMs: 7 * DAY_MS,
  maxFrozenCases: 30,
  /** A frozen case keeps at most this much of the recent events (the newest). */
  maxCaseBytes: 512 * 1024,
  /** The same failure does not freeze a second case within this time. */
  caseDedupeMs: 60_000,
  /** A request still open after this is "hanging" (and freezes a case). */
  hangingMs: 30_000,
  /** A long task over this is a freeze. */
  freezeMs: 2_000,
  /** The recorder's own work may take at most this share of wall time (2%). */
  overheadBudget: 0.02,
  overheadWindowMs: 10_000,
  /** Errors of its own before it turns itself off. */
  maxOwnErrors: 5,
  /** This many freezes within `stalledWindowMs` turn it off. */
  stalledFreezes: 5,
  stalledWindowMs: 60_000,
  /** JS heap use (where the browser reports it) above this share of the limit turns it off. */
  memoryPressureRatio: 0.9,
  /** Buffered events are written to storage this often. */
  flushMs: 1_000,
  /** A repeated failure that stays quiet this long is summarised. */
  repeatQuietMs: 30_000,
  /**
   * Replay's medium layers (B states, A masked frames) may use at most this share of `maxBytes`;
   * past it the oldest A frames go first, then the oldest B states (the core events stay).
   */
  mediumShare: 0.4,
  /** A frozen case keeps at most this much of the medium layers, on top of `maxCaseBytes`. */
  maxCaseMediumBytes: 384 * 1024,
  /** Pressure that sheds the masked recording (A) for the rest of the page load: overhead (share of budget), kept bytes (share of max), heap. */
  shedA: { overhead: 0.6, bytes: 0.85, memory: 0.75 },
  /** … and then the rebuilt screens (B). */
  shedB: { overhead: 0.85, bytes: 0.95, memory: 0.85 },
};
export type RecorderLimits = typeof RECORDER_LIMITS;

export type RecorderState = 'on' | 'memory_only' | 'off';
export type RecorderOffReason =
  | 'memory_pressure'
  | 'stalled_frames'
  | 'own_errors'
  | 'overhead_budget'
  | 'kill_switch';

export interface RecorderStatus {
  state: RecorderState;
  /** Where notes are kept. `memory`: "I can't keep notes on this device". */
  storage: 'indexeddb' | 'memory' | 'starting';
  /** Why storage is memory only, when it is. */
  storageReason: 'indexeddb_unavailable' | 'quota_exceeded' | null;
  /** Why the recorder is off, when it is. */
  offReason: RecorderOffReason | null;
  /** Whether the browser agreed to keep the storage (null: unknown / not asked). */
  persisted: boolean | null;
  /** True when the browser deleted the recorder's storage since it last wrote (e.g. iPad Safari). */
  evicted: boolean;
  events: number;
  approxBytes: number;
  /** Events lost (not recorded or not stored). */
  dropped: number;
  /** Share of wall time spent recording in the last window (0..1). */
  overhead: number;
  frozenCases: number;
  /** Replay's medium layers on this device: A (masked frames) and B (rebuilt screens), on or shed. */
  medium?: { a: 'on' | 'shed'; b: 'on' | 'shed' };
}

export interface RecorderSnapshot {
  takenAt: number;
  deviceId: string;
  events: HelpEvent[];
  status: RecorderStatus;
}

export interface FlightRecorderOptions {
  /** Storage to use. Default: IndexedDB, falling back to memory. `null`: memory only. */
  openStore?: () => Promise<RecorderStore>;
  now?: () => number;
  /** High-resolution clock for overhead measurement. */
  perfNow?: () => number;
  random?: () => number;
  limits?: Partial<RecorderLimits>;
  /** Small persistent key-value storage (localStorage) for the device id, kill switch and marker. */
  local?: Pick<Storage, 'getItem' | 'setItem'> | null;
  /** Asks the browser to keep the storage; resolves whether it agreed. */
  persistStorage?: () => Promise<boolean | null>;
  /** Heap use / limit, when the browser reports it. */
  memoryUsage?: () => number | null;
  /** Timers (tests pass fakes through vitest). */
  setInterval?: typeof setInterval;
  clearInterval?: typeof clearInterval;
}

const LS_DEVICE = 'halley.help.deviceId';
const LS_KILL = 'halley.help.recorderOff';
const LS_LAST_WRITE = 'halley.help.lastWrite';

interface RepeatEntry {
  count: number;
  firstT: number;
  lastT: number;
  last: HelpEvent | null;
}

/** The key under which repeated silent failures are sampled, or null to record every instance. */
function repeatKey(ev: HelpEventInput): string | null {
  if (ev.kind === 'request' && ev.outcome !== 'ok') return `request:${ev.method}:${ev.route}:${ev.status ?? ev.outcome}`;
  if (ev.kind === 'console_error') return `console:${ev.name ?? 'Error'}`;
  if (ev.kind === 'error' && ev.source === 'caught') return `error:${ev.name}:${ev.frames[0]?.file ?? ''}:${ev.frames[0]?.line ?? ''}`;
  if (ev.kind === 'live_connection' && ev.state === 'drop') return 'live:drop';
  return null;
}

function approxSize(ev: HelpEvent): number {
  // Events passed the schema, so they serialise; a nominal size would only hide a bug
  return JSON.stringify(ev).length;
}

export class FlightRecorder {
  readonly limits: RecorderLimits;
  private readonly now: () => number;
  private readonly perfNow: () => number;
  private readonly random: () => number;
  private readonly local: Pick<Storage, 'getItem' | 'setItem'> | null;
  private readonly opts: FlightRecorderOptions;
  private store: RecorderStore | null = null;
  private storeReady: Promise<void> | null = null;
  private ring: HelpEvent[] = [];
  private ringBytes = 0;
  /** Bytes of medium events (`state`, `dom`) in the ring. */
  private mediumBytes = 0;
  private medium: { a: 'on' | 'shed'; b: 'on' | 'shed' } = { a: 'on', b: 'on' };
  private pendingWrite: HelpEvent[] = [];
  private seq = 0;
  private state: RecorderState = 'on';
  private storage: RecorderStatus['storage'] = 'starting';
  private storageReason: RecorderStatus['storageReason'] = null;
  private offReason: RecorderOffReason | null = null;
  private persisted: boolean | null = null;
  private evicted = false;
  private dropped = 0;
  private ownErrors = 0;
  private overheadMs = 0;
  private overheadWindowStart: number;
  private lastOverhead = 0;
  private freezeTimes: number[] = [];
  private repeats = new Map<string, RepeatEntry>();
  private cases = new Map<string, FrozenCase>();
  private lastCaseByKey = new Map<string, number>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private listeners = new Set<(s: RecorderStatus) => void>();
  private frozenListeners = new Set<(c: FrozenCase) => void>();
  private eventListeners = new Set<(ev: HelpEvent) => void>();
  private flushing: Promise<void> | null = null;
  private currentIntent: { action: string; t: number } | null = null;
  readonly deviceId: string;
  /** Per page load: the `<session>` part of `b-<session>-<counter>` request ids. */
  readonly sessionTag: string;
  private requestCounter = 0;
  /** The last error inside the recorder itself (for its status line and tests). */
  lastOwnError: string | null = null;
  private msgCounter = 0;

  constructor(opts: FlightRecorderOptions = {}) {
    this.opts = opts;
    this.limits = { ...RECORDER_LIMITS, ...opts.limits };
    this.now = opts.now ?? Date.now;
    this.perfNow = opts.perfNow ?? (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
    this.random = opts.random ?? Math.random;
    this.local = opts.local === undefined ? safeLocalStorage() : opts.local;
    this.overheadWindowStart = this.perfNow();
    this.deviceId = this.loadDeviceId();
    this.sessionTag = Math.floor(this.random() * 36 ** 6)
      .toString(36)
      .padStart(6, '0');
    if (this.readLocal(LS_KILL) === '1') {
      this.state = 'off';
      this.offReason = 'kill_switch';
    }
  }

  // -------------------------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------------------------

  /** Opens storage, loads the recent past, drops expired cases and starts the flush timer. */
  start(): Promise<void> {
    if (this.storeReady) return this.storeReady;
    this.storeReady = this.guardAsync(async () => {
      await this.openStorage();
      const setI = this.opts.setInterval ?? setInterval;
      this.timer = setI(() => this.tick(), this.limits.flushMs);
      (this.timer as { unref?: () => void }).unref?.();
    });
    return this.storeReady;
  }

  /** Stops timers and writes what is buffered (tests, page unload). */
  async stop(): Promise<void> {
    if (this.timer) (this.opts.clearInterval ?? clearInterval)(this.timer);
    this.timer = null;
    await this.flush();
  }

  private async openStorage(): Promise<void> {
    let store: RecorderStore;
    try {
      store = await (this.opts.openStore ?? (() => IdbRecorderStore.open()))();
    } catch (err) {
      this.noteStorageFailure(err);
      store = new MemoryRecorderStore();
    }
    this.store = store;
    this.storage = store.kind;
    if (store.kind === 'indexeddb') {
      // Was the storage wiped since we last wrote to it? (Safari evicts after 7 days without a visit)
      const createdAt = await store.getMeta('createdAt');
      if (createdAt === undefined) {
        if (this.readLocal(LS_LAST_WRITE)) this.evicted = true;
        await store.setMeta('createdAt', this.now());
      }
      const loaded = await store.loadEvents(this.now() - this.limits.windowMs);
      const valid = loaded.filter((e) => parseHelpEvent(e) !== null);
      this.ring = [...valid, ...this.ring];
      this.ringBytes = this.ring.reduce((s, e) => s + approxSize(e), 0);
      this.mediumBytes = this.ring.reduce((s, e) => s + (isMediumEvent(e) ? approxSize(e) : 0), 0);
      for (const c of await store.listCases()) this.cases.set(c.code, c);
      await this.dropExpiredCases(store);
      this.persisted = await (this.opts.persistStorage ?? defaultPersistStorage)();
    }
    this.record({
      kind: 'recorder',
      state: this.state === 'off' ? 'off' : store.kind === 'memory' ? 'memory_only' : 'on',
      reason: this.state === 'off' ? 'kill_switch' : this.evicted ? 'storage_evicted' : store.kind === 'memory' ? (this.storageReason ?? 'indexeddb_unavailable') : 'started',
    }, true);
    // Fell back to memory only: the masked recording (A) is shed at once, and the status says so (fix round 1)
    if (store.kind === 'memory' && this.storageReason) this.shedMedium('a');
    this.emit();
  }

  private noteStorageFailure(err: unknown): void {
    this.storageReason = isQuotaError(err) ? 'quota_exceeded' : 'indexeddb_unavailable';
  }

  // -------------------------------------------------------------------------------------------
  // Recording
  // -------------------------------------------------------------------------------------------

  /** Records one event. Never throws. Returns false when it was not recorded. */
  record(input: HelpEventInput, force = false): boolean {
    const t0 = this.perfNow();
    try {
      if (this.state === 'off' && !force) return false;
      if (input.kind === 'dom' && this.medium.a === 'shed') return false;
      if (input.kind === 'state' && this.medium.b === 'shed') return false;
      const t = input.t ?? this.now();
      const key = force ? null : repeatKey(input);
      if (key) {
        const r = this.repeats.get(key);
        if (r) {
          r.count++;
          r.lastT = t;
          r.last = this.build(input, t);
          return true;
        }
        this.repeats.set(key, { count: 1, firstT: t, lastT: t, last: null });
      }
      const ev = this.build(input, t);
      if (!ev) {
        this.dropped++;
        return false;
      }
      this.push(ev);
      if (ev.kind === 'intent') this.currentIntent = { action: ev.action, t: ev.t };
      if (ev.kind === 'freeze') this.noteFreeze(ev.t);
      return true;
    } catch (err) {
      this.ownError(err);
      return false;
    } finally {
      this.spend(this.perfNow() - t0);
    }
  }

  private build(input: HelpEventInput, t: number): HelpEvent | null {
    const candidate = { ...input, v: HELP_EVENT_SCHEMA_VERSION, t: Math.round(t), seq: this.seq++ };
    return parseHelpEvent(candidate);
  }

  private push(ev: HelpEvent): void {
    this.ring.push(ev);
    const size = approxSize(ev);
    this.ringBytes += size;
    if (isMediumEvent(ev)) this.mediumBytes += size;
    this.pendingWrite.push(ev);
    this.trimRing();
    for (const fn of this.eventListeners) {
      try {
        fn(ev);
      } catch (err) {
        this.ownError(err);
      }
    }
  }

  /** Called with every event as it is recorded (Help's struggle detection). Returns an unsubscribe. */
  /** Called with each case frozen for a failure (decision 27: the Help button and the pill pulse; nothing opens). */
  onFrozen(fn: (c: FrozenCase) => void): () => void {
    this.frozenListeners.add(fn);
    return () => this.frozenListeners.delete(fn);
  }

  onEvent(fn: (ev: HelpEvent) => void): () => void {
    this.eventListeners.add(fn);
    return () => this.eventListeners.delete(fn);
  }

  private trimRing(): void {
    // The medium layers stay within their share: the oldest masked frames (A) go first, then states (B)
    const mediumCap = this.limits.maxBytes * this.limits.mediumShare;
    if (this.mediumBytes > mediumCap) {
      for (const kind of ['dom', 'state'] as const) {
        for (let i = 0; i < this.ring.length && this.mediumBytes > mediumCap; ) {
          const e = this.ring[i]!;
          if (e.kind !== kind) {
            i++;
            continue;
          }
          const size = approxSize(e);
          this.ring.splice(i, 1);
          this.ringBytes -= size;
          this.mediumBytes -= size;
        }
      }
    }
    const cutoff = this.now() - this.limits.windowMs;
    let drop = 0;
    let bytes = this.ringBytes;
    let medium = this.mediumBytes;
    while (drop < this.ring.length && (this.ring[drop]!.t < cutoff || bytes > this.limits.maxBytes)) {
      const size = approxSize(this.ring[drop]!);
      bytes -= size;
      if (isMediumEvent(this.ring[drop]!)) medium -= size;
      drop++;
    }
    if (drop > 0) {
      this.ring.splice(0, drop);
      this.ringBytes = Math.max(0, bytes);
      this.mediumBytes = Math.max(0, medium);
    }
  }

  /** Whether a medium layer may record now (`a`: the masked recording, `b`: the rebuilt screens). */
  mediumAllowed(layer: 'a' | 'b'): boolean {
    return this.state !== 'off' && this.medium[layer] === 'on';
  }

  /**
   * Sheds a medium layer for the rest of the page load (A always before B), recording why. The core
   * events (the step strip) keep going.
   */
  shedMedium(layer: 'a' | 'b'): void {
    const layers: Array<'a' | 'b'> = layer === 'b' ? ['a', 'b'] : ['a'];
    for (const l of layers) {
      if (this.medium[l] === 'shed') continue;
      this.medium = { ...this.medium, [l]: 'shed' };
      this.record({ kind: 'recorder', state: this.state === 'off' ? 'off' : this.storage === 'memory' ? 'memory_only' : 'on', reason: l === 'a' ? 'medium_shed_a' : 'medium_shed_b', dropped: this.dropped }, true);
      // What is already kept of the layer stays (it may be what Help needs); nothing new is added
    }
    this.emit();
  }

  /** Work done for the recorder outside `record` (the replay's capture walking the page) counts toward its budget. */
  noteWork(ms: number): void {
    try {
      this.spend(ms);
    } catch (err) {
      this.ownError(err);
    }
  }

  /** Checks the pressure that sheds the medium layers (called each tick, and by tests). */
  checkMediumPressure(memory: number | null = null): void {
    const budget = this.limits.overheadBudget;
    const bytesShare = this.ringBytes / this.limits.maxBytes;
    const over = (p: RecorderLimits['shedA']) => this.lastOverhead > budget * p.overhead || bytesShare > p.bytes || (memory !== null && memory > p.memory);
    if (this.medium.a === 'on' && (over(this.limits.shedA) || this.storage === 'memory')) this.shedMedium('a');
    if (this.medium.b === 'on' && over(this.limits.shedB)) this.shedMedium('b');
  }

  /** A new browser request id: `b-<session>-<counter>`. */
  nextRequestId(): string {
    this.requestCounter++;
    return `b-${this.sessionTag}-${this.requestCounter}`;
  }

  /** A new live-connection message id: `m-<session>-<counter>`. */
  nextMessageId(): string {
    this.msgCounter++;
    return `m-${this.sessionTag}-${this.msgCounter}`;
  }

  /** Halley's name for what the person set out to do (`publish.start`). */
  recordIntent(action: string, ref?: string): void {
    this.record({ kind: 'intent', action, ...(ref ? { ref } : {}) });
  }

  /** The intent recorded last, if it was within the last minute. */
  private highDetailUntil = 0;

  /**
   * High-detail capture until `untilMs` (try it while I watch: 2 minutes; an admin listening
   * closer: a day): taps on anything are recorded, not only on controls. Recorded as a `recorder`
   * event when it starts and ends.
   */
  setHighDetail(untilMs: number): void {
    const was = this.highDetail();
    this.highDetailUntil = untilMs;
    const now = this.highDetail();
    if (now !== was) this.record({ kind: 'recorder', state: this.state === 'off' ? 'off' : this.state, reason: now ? 'high_detail_on' : 'high_detail_off' }, true);
  }

  highDetail(): boolean {
    return this.highDetailUntil > this.now();
  }

  /** The prefix of every request id this page sends (`b-<session>-`), for watching them on the server. */
  requestIdPrefix(): string {
    return `b-${this.sessionTag}-`;
  }

  recentIntent(): string | null {
    const i = this.currentIntent;
    return i && this.now() - i.t <= 60_000 ? i.action : null;
  }

  // -------------------------------------------------------------------------------------------
  // Frozen cases
  // -------------------------------------------------------------------------------------------

  /**
   * Freezes a case for a failure: the recent events and a new reference code. The same failure
   * (same kind, route and status) freezes at most one case a minute. Never throws; returns null
   * when nothing was frozen.
   */
  freezeCase(trigger: FrozenCaseTriggerInfo): FrozenCase | null {
    try {
      if (this.offReason === 'kill_switch') return null;
      const now = this.now();
      const key = `${trigger.kind}:${trigger.route ?? ''}:${trigger.status ?? ''}:${trigger.name ?? ''}`;
      const last = this.lastCaseByKey.get(key);
      if (last !== undefined && now - last < this.limits.caseDedupeMs) return null;
      this.lastCaseByKey.set(key, now);
      this.flushRepeats(true);
      const code = makeReferenceCode({
        atMs: now,
        deviceId: this.deviceId,
        random: this.random,
        taken: new Set(this.cases.keys()),
      });
      const action = trigger.action ?? this.recentIntent() ?? undefined;
      const c: FrozenCase = {
        v: HELP_EVENT_SCHEMA_VERSION,
        code,
        createdAt: now,
        expiresAt: now + this.limits.frozenCaseTtlMs,
        deviceId: this.deviceId,
        trigger: { ...trigger, ...(action ? { action } : {}) },
        events: this.caseEvents(now),
      };
      this.cases.set(code, c);
      // Keep the newest cases only
      const sorted = [...this.cases.values()].sort((a, b) => a.createdAt - b.createdAt);
      for (const old of sorted.slice(0, Math.max(0, sorted.length - this.limits.maxFrozenCases))) {
        this.cases.delete(old.code);
        void this.storeOp((s) => s.deleteCase(old.code));
      }
      void this.storeOp((s) => s.putCase(c));
      this.emit();
      for (const fn of this.frozenListeners) {
        try {
          fn(c);
        } catch (err) {
          this.ownError(err);
        }
      }
      return c;
    } catch (err) {
      this.ownError(err);
      return null;
    }
  }

  /**
   * The newest events within the window: core events up to `maxCaseBytes`, and the replay's medium
   * layers up to `maxCaseMediumBytes` on top (states before frames), so a case always has its steps.
   */
  private caseEvents(now: number): HelpEvent[] {
    const out: HelpEvent[] = [];
    let bytes = 0;
    let mediumBytes = 0;
    let coreFull = false;
    for (let i = this.ring.length - 1; i >= 0; i--) {
      const e = this.ring[i]!;
      if (e.t < now - this.limits.windowMs) break;
      const size = approxSize(e);
      if (isMediumEvent(e)) {
        // Frames take only what states leave over: keep the newest few
        if (mediumBytes + size > this.limits.maxCaseMediumBytes || (e.kind === 'dom' && mediumBytes + size > this.limits.maxCaseMediumBytes * 0.75)) continue;
        mediumBytes += size;
        out.push(e);
        continue;
      }
      if (coreFull) continue;
      if (bytes + size > this.limits.maxCaseBytes) {
        coreFull = true;
        continue;
      }
      bytes += size;
      out.push(e);
    }
    return out.reverse();
  }

  /** The newest frozen case made within `withinMs` (sync, from memory), or null. */
  latestFrozenCase(withinMs = 60_000): FrozenCase | null {
    const now = this.now();
    let best: FrozenCase | null = null;
    for (const c of this.cases.values()) {
      if (now - c.createdAt <= withinMs && c.expiresAt > now && (!best || c.createdAt > best.createdAt)) best = c;
    }
    return best;
  }

  /**
   * A reference code for a problem that has no frozen case (the kill switch is on, or the same
   * failure froze one a moment ago and that one is used): the device can always make a code.
   */
  newReferenceCode(): string {
    return makeReferenceCode({ atMs: this.now(), deviceId: this.deviceId, random: this.random, taken: new Set(this.cases.keys()) });
  }

  /** Frozen cases that have not expired, newest first. */
  async listFrozenCases(): Promise<FrozenCase[]> {
    try {
      await this.storeReady;
      await this.dropExpiredCases();
      return [...this.cases.values()].sort((a, b) => b.createdAt - a.createdAt);
    } catch (err) {
      this.ownError(err);
      return [];
    }
  }

  /** One frozen case by its reference code. */
  async getFrozenCase(code: string): Promise<FrozenCase | null> {
    return (await this.listFrozenCases()).find((c) => c.code === code) ?? null;
  }

  /** Forgets a frozen case (once Help has used it). */
  async discardFrozenCase(code: string): Promise<void> {
    this.cases.delete(code);
    await this.storeOp((s) => s.deleteCase(code));
    this.emit();
  }

  /** `store` is passed while starting (the store is not "ready" yet, so storeOp would wait on itself). */
  private async dropExpiredCases(store?: RecorderStore): Promise<void> {
    const now = this.now();
    for (const c of [...this.cases.values()]) {
      if (c.expiresAt <= now) {
        this.cases.delete(c.code);
        if (store) await store.deleteCase(c.code);
        else await this.storeOp((s) => s.deleteCase(c.code));
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // Reading
  // -------------------------------------------------------------------------------------------

  /** The recent events (within the window) and the recorder's status, for Help. Never throws. */
  /** Decision 10: how much the device keeps is an admin setting (minutes, MB, days for frozen cases). */
  setLimits(next: Partial<Pick<RecorderLimits, 'windowMs' | 'maxBytes' | 'frozenCaseTtlMs'>>): void {
    Object.assign(this.limits, next);
  }

  snapshot(): RecorderSnapshot {
    try {
      this.flushRepeats(true);
      this.trimRing();
      return { takenAt: this.now(), deviceId: this.deviceId, events: [...this.ring], status: this.status() };
    } catch (err) {
      this.ownError(err);
      return { takenAt: this.now(), deviceId: this.deviceId, events: [], status: this.status() };
    }
  }

  status(): RecorderStatus {
    return {
      state: this.state === 'off' ? 'off' : this.storage === 'memory' ? 'memory_only' : 'on',
      storage: this.storage,
      storageReason: this.storageReason,
      offReason: this.offReason,
      persisted: this.persisted,
      evicted: this.evicted,
      events: this.ring.length,
      approxBytes: this.ringBytes,
      dropped: this.dropped,
      overhead: this.lastOverhead,
      frozenCases: this.cases.size,
      medium: this.storage === 'memory' && this.storageReason ? { ...this.medium, a: 'shed' } : this.medium,
    };
  }

  /** Called with the new status whenever it changes. Returns an unsubscribe function. */
  subscribe(fn: (s: RecorderStatus) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    const s = this.status();
    for (const fn of this.listeners) {
      try {
        fn(s);
      } catch (err) {
        this.ownError(err);
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // Kill switch and self-protection
  // -------------------------------------------------------------------------------------------

  /** The server's switch (an admin setting): false turns the recorder off on this device. */
  applyServerSwitch(enabled: boolean): void {
    try {
      if (!enabled) {
        this.writeLocal(LS_KILL, '1');
        this.turnOff('kill_switch');
      } else {
        this.writeLocal(LS_KILL, '');
        if (this.offReason === 'kill_switch') {
          this.state = 'on';
          this.offReason = null;
          this.record({ kind: 'recorder', state: this.storage === 'memory' ? 'memory_only' : 'on', reason: 'resumed' });
          this.emit();
        }
      }
    } catch (err) {
      this.ownError(err);
    }
  }

  /** Turns recording off for this page load, recording why. */
  turnOff(reason: RecorderOffReason): void {
    if (this.state === 'off') return;
    this.record({ kind: 'recorder', state: 'off', reason, dropped: this.dropped }, true);
    this.state = 'off';
    this.offReason = reason;
    this.repeats.clear();
    void this.flush();
    this.emit();
  }

  private spend(ms: number): void {
    this.overheadMs += Math.max(0, ms);
    const now = this.perfNow();
    const elapsed = now - this.overheadWindowStart;
    if (elapsed >= this.limits.overheadWindowMs) {
      this.lastOverhead = this.overheadMs / elapsed;
      this.overheadMs = 0;
      this.overheadWindowStart = now;
      if (this.lastOverhead > this.limits.overheadBudget) this.turnOff('overhead_budget');
    }
  }

  private noteFreeze(t: number): void {
    this.freezeTimes.push(t);
    this.freezeTimes = this.freezeTimes.filter((x) => t - x <= this.limits.stalledWindowMs);
    if (this.freezeTimes.length >= this.limits.stalledFreezes) this.turnOff('stalled_frames');
  }

  private ownError(err: unknown): void {
    this.ownErrors++;
    this.dropped++;
    this.lastOwnError = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    if (this.ownErrors >= this.limits.maxOwnErrors && this.state !== 'off') {
      this.state = 'off';
      this.offReason = 'own_errors';
      // Best effort: say why, bypassing the normal path that just failed
      try {
        const ev = this.build({ kind: 'recorder', state: 'off', reason: 'own_errors', dropped: this.dropped }, this.now());
        if (ev) this.push(ev);
      } catch (inner) {
        // Nothing left to report to: the page must not see this
        console.warn('[halley] help recorder: could not record that it turned off', inner);
      }
      this.emit();
    }
  }

  /** Periodic work: write buffered events, summarise quiet repeats, check memory. */
  private tick(): void {
    const t0 = this.perfNow();
    try {
      this.flushRepeats(false);
      const usage = (this.opts.memoryUsage ?? defaultMemoryUsage)();
      if (usage !== null && usage > this.limits.memoryPressureRatio) this.turnOff('memory_pressure');
      // Before the recorder turns itself off, the replay's medium layers go (A, then B)
      this.checkMediumPressure(usage);
      void this.flush();
    } catch (err) {
      this.ownError(err);
    } finally {
      this.spend(this.perfNow() - t0);
    }
  }

  private flushRepeats(force: boolean): void {
    const now = this.now();
    for (const [key, r] of this.repeats) {
      if (!force && now - r.lastT < this.limits.repeatQuietMs) continue;
      this.repeats.delete(key);
      if (r.count <= 1 || !r.last) continue;
      this.push(r.last);
      const summary = this.build({ kind: 'repeat', key: key.slice(0, 200), count: r.count, firstT: r.firstT, lastT: r.lastT }, now);
      if (summary) this.push(summary);
    }
  }

  /** Writes buffered events to storage and drops what is outside the window. Never throws. */
  flush(): Promise<void> {
    if (this.flushing) return this.flushing;
    this.flushing = (async () => {
      try {
        await this.storeReady;
        const store = this.store;
        if (!store || this.pendingWrite.length === 0) return;
        const batch = this.pendingWrite;
        this.pendingWrite = [];
        try {
          await store.appendEvents(batch);
          const oldest = this.ring[0]?.t ?? this.now();
          await store.deleteEventsBefore(Math.min(oldest, this.now() - this.limits.windowMs));
          if (store.kind === 'indexeddb') this.writeLocal(LS_LAST_WRITE, String(this.now()));
        } catch (err) {
          if (isQuotaError(err) || store.kind === 'indexeddb') {
            // Storage failed: keep notes in memory from now on and say so
            this.noteStorageFailure(err);
            this.store = new MemoryRecorderStore();
            this.storage = 'memory';
            store.close();
            this.record({ kind: 'recorder', state: 'memory_only', reason: this.storageReason ?? 'indexeddb_unavailable' }, true);
            this.emit();
          } else throw err;
        }
      } catch (err) {
        this.ownError(err);
      } finally {
        this.flushing = null;
      }
    })();
    return this.flushing;
  }

  private async storeOp(fn: (s: RecorderStore) => Promise<void>): Promise<void> {
    try {
      await this.storeReady;
      if (this.store) await fn(this.store);
    } catch (err) {
      this.ownError(err);
    }
  }

  private guardAsync(fn: () => Promise<void>): Promise<void> {
    return fn().catch((err: unknown) => {
      this.ownError(err);
      this.store ??= new MemoryRecorderStore();
      if (this.storage === 'starting') this.storage = 'memory';
    });
  }

  // -------------------------------------------------------------------------------------------
  // Device id and small persistent values
  // -------------------------------------------------------------------------------------------

  private loadDeviceId(): string {
    const stored = this.readLocal(LS_DEVICE);
    if (stored && isReferenceDeviceId(stored)) return stored;
    const id = newReferenceDeviceId(this.random);
    this.writeLocal(LS_DEVICE, id);
    return id;
  }

  private readLocal(key: string): string | null {
    try {
      return this.local?.getItem(key) ?? null;
    } catch (err) {
      // Storage blocked (privacy settings): behave as if empty
      this.noteLocalStorageError(err);
      return null;
    }
  }

  private writeLocal(key: string, value: string): void {
    try {
      this.local?.setItem(key, value);
    } catch (err) {
      // Storage blocked or full: the value is only kept for this page load
      this.noteLocalStorageError(err);
    }
  }

  private noteLocalStorageError(err: unknown): void {
    this.lastOwnError = `localStorage: ${err instanceof Error ? err.name : String(err)}`;
  }
}

function safeLocalStorage(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch (err) {
    // Accessing localStorage throws when the browser blocks storage
    console.warn('[halley] help recorder: localStorage is blocked', err);
    return null;
  }
}

/** Asks the browser to keep this site's storage. Skipped in Firefox, which would ask the person. */
async function defaultPersistStorage(): Promise<boolean | null> {
  try {
    const storage = typeof navigator !== 'undefined' ? navigator.storage : undefined;
    if (!storage?.persist) return null;
    if (await storage.persisted?.()) return true;
    if (/Firefox\//.test(navigator.userAgent)) return false;
    return await storage.persist();
  } catch (err) {
    console.warn('[halley] help recorder: could not ask the browser to keep storage', err);
    return null;
  }
}

function defaultMemoryUsage(): number | null {
  const mem = (typeof performance !== 'undefined' ? (performance as Performance & { memory?: { usedJSHeapSize: number; jsHeapSizeLimit: number } }).memory : undefined);
  if (!mem || !mem.jsHeapSizeLimit) return null;
  return mem.usedJSHeapSize / mem.jsHeapSizeLimit;
}
