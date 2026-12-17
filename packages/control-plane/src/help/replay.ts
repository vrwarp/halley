/**
 * Halley Help: replays on the server (slice 6, owner decision 5).
 *
 * The device's medium layers (replay B: `state` events; replay A: masked `dom` frames) arrive after
 * the core case (`POST /cases/:code/replay`, or split off any intake step that carried them) and are
 * kept as `replay-b.jsonl` / `replay-a.jsonl` in the case folder. The step strip comes from the
 * intake file and the server's lines from the evidence collector, so they stay whatever happens to
 * the medium layers.
 *
 * Under pressure the medium layers shed first (concept §5): the masked recording (A), then the rebuilt
 * screens (B). Pressure is Help's disk cap (decision 64, the one admin setting), a full disk, or many
 * replays arriving at once (the reconnect storm after an outage). One case keeps at most
 * `REPLAY_CASE_MAX_MB` (fixed, decision 64); the oldest A frames are trimmed first.
 *
 * The full replay stays in Halley: the person, Joy (editors) and admins see it with words; anyone
 * else gets nothing. What goes to GitHub is the masked step strip and a link for admins.
 */
import {
  buildHelpReplay,
  deviceStorageLine,
  type HelpRecorderStatus,
  isMediumEvent,
  parseHelpEvent,
  type HelpDomEvent,
  type HelpEvent,
  type HelpReplay,
  type HelpReplayShedding,
  type HelpReplayUploadResponse,
  type HelpStateEvent,
} from '@halley/shared';
import type { ControlPlaneContext } from '../control-plane-context.js';
import { ignore, logger } from '../log.js';
import type { CaseFile } from './brief.js';
import { toExportableLogLine } from './evidence.js';
import { practiceFault } from './practice.js';
import type { HelpService } from './service.js';
import { parseJson, type HelpCaseRecord } from './store.js';

export interface ReplayLayerKept {
  count: number;
  bytes: number;
  state: 'present' | 'none' | 'shed' | 'evicted';
  why: string | null;
}

/** What a case's replay keeps (`help_cases.replay_json`). */
export interface ReplayKept {
  a: ReplayLayerKept;
  b: ReplayLayerKept;
  updatedAt: string | null;
}

const NONE: ReplayLayerKept = { count: 0, bytes: 0, state: 'none', why: null };

export function replayKept(row: Pick<HelpCaseRecord, 'replay_json'>): ReplayKept {
  const k = parseJson<Partial<ReplayKept> | null>(row.replay_json ?? null, null);
  return { a: { ...NONE, ...(k?.a ?? {}) }, b: { ...NONE, ...(k?.b ?? {}) }, updatedAt: k?.updatedAt ?? null };
}

/** True when a case has a medium replay (B or A): its issue gets `help:replay-attached`. */
export function hasMediumReplay(kept: ReplayKept): boolean {
  return kept.a.count > 0 || kept.b.count > 0;
}

/** The most one case's replay keeps on the server (decision 64: fixed, not a setting). */
export const REPLAY_CASE_MAX_MB = 4;

export const SHED_WORDS = {
  full: "Halley's server was out of room, so only the steps and the logs were kept.",
  cap: "Help's storage was nearly full, so the detailed recording was not kept.",
  busy: 'Halley was busy with many reports at once, so the detailed recording was not kept.',
  case: 'The detailed recording was trimmed to fit the size kept for one case.',
  capEvicted: "Removed to stay within Help's storage limit.",
} as const;

/** Splits a list of events into the core (step strip, logs) and the two medium layers. */
export function splitMedium(events: HelpEvent[]): { core: HelpEvent[]; b: HelpStateEvent[]; a: HelpDomEvent[] } {
  const core: HelpEvent[] = [];
  const b: HelpStateEvent[] = [];
  const a: HelpDomEvent[] = [];
  for (const e of events) {
    if (e.kind === 'state') b.push(e);
    else if (e.kind === 'dom') a.push(e);
    else core.push(e);
  }
  return { core, b, a };
}

/**
 * Takes the medium events out of an intake body (frozen case, snapshot, later events), so the intake
 * file stays the small core case. Returns the body without them and the events taken out.
 */
export function takeMediumOut<B extends Record<string, unknown>>(body: B): { body: B; medium: HelpEvent[] } {
  const medium: HelpEvent[] = [];
  const strip = (list: unknown): unknown => {
    if (!Array.isArray(list)) return list;
    const kept: unknown[] = [];
    for (const e of list as HelpEvent[]) (isMediumEvent(e) ? medium : kept).push(e);
    return kept;
  };
  const next: Record<string, unknown> = { ...body };
  const ev = body.evidence as { frozenCase?: { events?: unknown }; snapshot?: { events?: unknown } } | undefined;
  if (ev) {
    next.evidence = {
      ...ev,
      ...(ev.frozenCase ? { frozenCase: { ...ev.frozenCase, events: strip(ev.frozenCase.events) } } : {}),
      ...(ev.snapshot ? { snapshot: { ...ev.snapshot, events: strip(ev.snapshot.events) } } : {}),
    };
  }
  if (Array.isArray(body.events)) next.events = strip(body.events);
  return { body: next as B, medium };
}

const LOAD_WINDOW_MS = 10_000;

export class HelpReplays {
  /** When replays arrived lately (many at once is the reconnect storm: the masked recording sheds). */
  private arrivals: number[] = [];
  private usage: { at: number; ratio: number } | null = null;

  constructor(
    private readonly ctx: ControlPlaneContext,
    private readonly help: HelpService,
  ) {}

  private now(): number {
    return this.ctx.clock.now();
  }

  /** How many replays at once count as load (`HALLEY_HELP_REPLAY_LOAD`, default 8 in 10 s). */
  private loadLimit(): number {
    return Number(process.env.HALLEY_HELP_REPLAY_LOAD) || 8;
  }

  /** Forgets the cached disk use (after retention, or in tests). */
  forgetUsage(): void {
    this.usage = null;
  }

  /**
   * What new replays shed right now: nothing, the masked recording (A), or both medium layers.
   * A full disk sheds both; Help's cap (90 % used: A; 97 %: both); many replays at once: A.
   */
  async shedding(): Promise<{ level: HelpReplayShedding; why: string | null }> {
    if (practiceFault('disk_full')) return { level: 'ab', why: SHED_WORDS.full };
    if (!this.usage || this.now() - this.usage.at > 60_000) {
      const u = await this.help.usage();
      this.usage = { at: this.now(), ratio: u.capBytes > 0 ? u.bytes / u.capBytes : 0 };
    }
    if (this.usage.ratio >= 0.97) return { level: 'ab', why: SHED_WORDS.cap };
    if (this.usage.ratio >= 0.9) return { level: 'a', why: SHED_WORDS.cap };
    const recent = this.arrivals.filter((t) => this.now() - t < LOAD_WINDOW_MS).length;
    if (recent >= this.loadLimit()) return { level: 'a', why: SHED_WORDS.busy };
    return { level: 'none', why: null };
  }

  /** Keeps a case's medium layers (deduplicated, shed under pressure, trimmed to the per-case size). */
  async accept(row: HelpCaseRecord, events: HelpEvent[]): Promise<HelpReplayUploadResponse> {
    this.arrivals = [...this.arrivals.filter((t) => this.now() - t < LOAD_WINDOW_MS), this.now()];
    const valid = events.map((e) => parseHelpEvent(e)).filter((e): e is HelpEvent => e !== null && isMediumEvent(e));
    const { b: newB, a: newA } = splitMedium(valid);
    const kept = replayKept(row);
    if (newA.length === 0 && newB.length === 0) return { kept: { a: kept.a.count, b: kept.b.count }, shed: 'none', why: null };
    const shed = await this.shedding();
    const files = this.help.files;
    const key = (e: HelpEvent) => `${e.t}:${e.seq}:${e.kind}`;
    const merge = async <E extends HelpEvent>(layer: 'a' | 'b', incoming: E[]): Promise<E[]> => {
      const have = (await files.readReplay(row.code, layer)).map((e) => parseHelpEvent(e)).filter((e): e is E => e !== null);
      const seen = new Set(have.map(key));
      const out = [...have];
      for (const e of incoming) if (!seen.has(key(e))) {
        seen.add(key(e));
        out.push(e);
      }
      return out.sort((x, y) => x.t - y.t || x.seq - y.seq);
    };
    const a = shed.level === 'none' ? await merge('a', newA) : [];
    const b = shed.level === 'ab' ? [] : await merge('b', newB);
    let aWhy: string | null = shed.level === 'none' ? null : shed.why;
    const bWhy: string | null = shed.level === 'ab' ? shed.why : null;
    // One case keeps at most REPLAY_CASE_MAX_MB: the oldest masked frames go first, then the oldest states
    const cap = REPLAY_CASE_MAX_MB * 1024 * 1024;
    const size = (list: HelpEvent[]) => list.reduce((n, e) => n + JSON.stringify(e).length + 1, 0);
    let total = size(a) + size(b);
    while (total > cap && a.length > 0) {
      total -= JSON.stringify(a.shift()).length + 1;
      aWhy = SHED_WORDS.case;
    }
    while (total > cap && b.length > 0) total -= JSON.stringify(b.shift()).length + 1;
    let aBytes = 0;
    let bBytes = 0;
    try {
      if (shed.level === 'none') {
        await files.writeReplay(row.code, 'a', a);
        aBytes = size(a);
      }
      if (shed.level !== 'ab') {
        await files.writeReplay(row.code, 'b', b);
        bBytes = size(b);
      }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOSPC' && code !== 'EDQUOT') throw err;
      // The disk filled: the medium layers go, the step strip and the logs stay
      logger.warn('help: a replay was not kept: the disk is full', { code: 'HELP_REPLAY_DISK_FULL', caseCode: row.code });
      await files.writeReplay(row.code, 'a', []).catch((e) => ignore(e, 'help: a partial replay could not be removed', { caseCode: row.code }));
      await files.writeReplay(row.code, 'b', []).catch((e) => ignore(e, 'help: a partial replay could not be removed', { caseCode: row.code }));
      return this.record(row, { a: { count: 0, bytes: 0, state: 'shed', why: SHED_WORDS.full }, b: { count: 0, bytes: 0, state: 'shed', why: SHED_WORDS.full } }, 'ab');
    }
    const layer = (count: number, bytes: number, shedHere: boolean, why: string | null, previous: ReplayLayerKept): ReplayLayerKept =>
      count > 0 ? { count, bytes, state: 'present', why } : shedHere ? { count: 0, bytes: 0, state: 'shed', why } : previous.count > 0 ? previous : { ...NONE };
    const next = {
      a: shed.level === 'none' ? layer(a.length, aBytes, false, aWhy, kept.a) : kept.a.count > 0 ? kept.a : { count: 0, bytes: 0, state: 'shed' as const, why: aWhy },
      b: shed.level !== 'ab' ? layer(b.length, bBytes, false, bWhy, kept.b) : kept.b.count > 0 ? kept.b : { count: 0, bytes: 0, state: 'shed' as const, why: bWhy },
    };
    if (shed.level !== 'none') logger.info('help: a replay shed its medium layers', { code: 'HELP_REPLAY_SHED', caseCode: row.code, shed: shed.level });
    return this.record(row, next, shed.level);
  }

  private async record(row: HelpCaseRecord, next: Pick<ReplayKept, 'a' | 'b'>, shed: HelpReplayShedding): Promise<HelpReplayUploadResponse> {
    const before = hasMediumReplay(replayKept(row));
    const full: ReplayKept = { ...next, updatedAt: new Date(this.now()).toISOString() };
    const fresh = this.help.store.updateCase(row.id, { replay_json: JSON.stringify(full) });
    // A replay arrived after the issue opened: the issue gets `help:replay-attached`
    if (!before && hasMediumReplay(full) && fresh.issue_id) await this.help.issues.replayAttached(fresh);
    return { kept: { a: full.a.count, b: full.b.count }, shed, why: full.a.why ?? full.b.why };
  }

  /** Marks a layer evicted by the disk cap (decision 64: nothing goes by age), so the replay says why it is gone. */
  evicted(code: string, layer: 'a' | 'b', why: string): void {
    const row = this.help.store.getCaseByCode(code);
    if (!row) return;
    const kept = replayKept(row);
    kept[layer] = { count: 0, bytes: 0, state: 'evicted', why };
    this.help.store.updateCase(row.id, { replay_json: JSON.stringify({ ...kept, updatedAt: new Date(this.now()).toISOString() }) });
  }

  /** The case's replay: the step strip, both medium layers and the server's lines on one scrubber. */
  async build(f: CaseFile, opts: { masked?: boolean } = {}): Promise<HelpReplay> {
    const code = f.row.code;
    const read = async (layer: 'a' | 'b') =>
      (await this.help.files.readReplay(code, layer).catch((err) => {
        ignore(err, 'help: a replay layer could not be read', { caseCode: code, layer });
        return [];
      }))
        .map((e) => parseHelpEvent(e))
        .filter((e): e is HelpEvent => e !== null);
    const medium = [...(await read('b')), ...(await read('a'))];
    const kept = replayKept(f.row);
    const queued = parseJson<{ clockOffsetMs?: number } | null>(f.row.queued_json, null);
    const notes: string[] = [];
    const partial = f.server?.partial.length ? 'Some of the server’s notes from that time are missing (the log was partial).' : null;
    if (partial) notes.push(partial);
    const recorder = parseJson<HelpRecorderStatus | null>(f.row.recorder_json, null);
    const storage = deviceStorageLine(recorder);
    if (storage) notes.push(storage);
    if (recorder?.medium?.b === 'shed') notes.push('The device stopped keeping the detailed replay to stay light; the steps were kept.');
    else if (recorder?.medium?.a === 'shed') notes.push('The device stopped keeping the masked recording to stay light; the steps and screens were kept.');
    return buildHelpReplay({
      code,
      events: [...f.events, ...medium],
      server: (f.server?.lines ?? []).map((l) => {
        const ex = toExportableLogLine(l);
        const ms = ex.durations ? Object.values(ex.durations).find((v) => typeof v === 'number') : undefined;
        return {
          ts: ex.ts,
          component: ex.component,
          level: ex.level,
          code: ex.code ?? null,
          requestId: ex.requestId ?? null,
          runId: ex.runId ?? null,
          status: ex.status ?? null,
          ms: typeof ms === 'number' ? ms : null,
          msg: typeof l.raw.msg === 'string' ? l.raw.msg : null,
        };
      }),
      queuedOffsetMs: typeof queued?.clockOffsetMs === 'number' ? queued.clockOffsetMs : null,
      layers: {
        a: { state: kept.a.state, why: kept.a.why },
        b: { state: kept.b.state, why: kept.b.why },
        server: f.server ? { state: 'none', why: f.server.matchedBy === 'none' ? "Halley's server had no lines for this." : null } : { state: 'none', why: "The server's lines haven't been collected yet." },
      },
      notes,
      masked: opts.masked === true,
    });
  }
}
