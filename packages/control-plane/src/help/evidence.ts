/**
 * Halley Help: the server's evidence for a case.
 *
 * `collectEvidence` reads the durable log files of every component (control plane, supervisor,
 * runners), the crash notes and the restart counters, so it works after a restart. It matches log
 * lines by the case's request ids first (and follows the run ids those lines name, so a publish run
 * started by a request comes along); only when no line matches does it fall back to a time window.
 *
 * `toExportableLogLine` / `toExportableCrashNote` reduce what was collected to the fields that may
 * leave the church (codes, ids, numbers, Halley's own stack frames). `msg`, `err.message` and any
 * other free text never appear in them.
 */
import fs from 'node:fs';
import readline from 'node:readline';
import {
  HelpCodeSchema,
  HelpIdSchema,
  RouteTemplateSchema,
  routeTemplate,
  normalizeStack,
  type HelpStackFrame,
} from '@halley/shared';
import {
  LOG_COMPONENTS,
  listLogFiles,
  readCrashNotes,
  readRestartRecord,
  restartsBetween,
  type CrashNote,
  type LogComponent,
  type RestartRecord,
  type RollingLogStatus,
} from '@halley/shared/log-files';
import { practiceAt } from './practice.js';

export interface EvidenceQuery {
  /** The case's request ids (browser `b-…` ids and any server ids). Matched first. */
  requestIds?: readonly string[];
  /** Run ids known from the device (assistant runs, publish runs). Matched like request ids. */
  runIds?: readonly string[];
  /** Live-connection message ids. */
  msgIds?: readonly string[];
  /** Fallback only: used when the ids match nothing (or there are none). Epoch ms. */
  window?: { fromMs: number; toMs: number };
  /** Cap on returned lines (newest kept). Default 2000. */
  maxLines?: number;
  /**
   * An outage (fix round 3): the server's own lifecycle lines in this window (a stop, a restart, a
   * rehearsed fault) are added even when the ids matched, so the outage case carries the outage.
   */
  lifecycle?: { fromMs: number; toMs: number };
  /** Restarts are counted here when given (an outage's own window, so the cause and the outage agree). */
  restartWindow?: { fromMs: number; toMs: number };
  /** A real case (fix round 7): a restart a practice real stop caused is not counted. */
  real?: boolean;
}

/** Lines that say Halley stopped, waited, came back or was failing on purpose (an outage's own story). */
export const LIFECYCLE_CODES = /^(CP_START|PRACTICE_[A-Z0-9_]+|HELP_REAL_STOP_[A-Z_]+|HELP_PRACTICE_(ON|OFF))$/;

/** A restart record without the starts a practice real stop caused (a real case never blames a rehearsal). */
export function withoutRealStops(rec: RestartRecord): RestartRecord {
  return { ...rec, starts: rec.starts.filter((s) => practiceAt(Date.parse(s))?.state !== 'real_stop') };
}

/** A line a rehearsal wrote (decision 30): never a real case's evidence or cause. */
export function isPracticeLine(code: string | undefined): boolean {
  return Boolean(code && /^(PRACTICE_|HELP_PRACTICE_|HELP_REAL_STOP_)/.test(code));
}

export interface EvidenceLine {
  ts: string;
  component: LogComponent;
  level: string;
  code?: string;
  requestId?: string;
  runId?: string;
  sessionId?: string;
  /** Added as the outage's own story (a stop, a restart, a rehearsed fault), not by id (fix round 3). */
  lifecycle?: boolean;
  /** The whole parsed line (inside the church only). */
  raw: Record<string, unknown>;
}

export interface ComponentRestarts {
  /** Starts counted since `since` (the first start is 1). */
  starts: number;
  since: string | null;
  /** Restarts inside the evidence window (or the last hour when there is none). */
  restartsInWindow: number;
  lastStart: string | null;
}

export interface CollectedEvidence {
  matchedBy: 'ids' | 'time_window' | 'none';
  /** The time span the evidence covers (from the matched lines, or the fallback window). */
  span: { fromMs: number; toMs: number } | null;
  lines: EvidenceLine[];
  /** Crash notes that name one of the ids, or fall inside the span. */
  crashNotes: CrashNote[];
  restarts: Record<LogComponent, ComponentRestarts>;
  /**
   * Why the logs may be incomplete: a `LOG_GAP` line in the span (lines were lost while the disk
   * could not be written) or a writer that is failing right now.
   */
  partial: { component: LogComponent; reason: 'log_gap' | 'writer_failing'; dropped?: number; detail?: string }[];
  truncated: boolean;
  filesRead: number;
}

const DEFAULT_MAX_LINES = 2000;

function lineMatchesAny(line: string, needles: readonly string[]): boolean {
  for (const n of needles) if (line.includes(n)) return true;
  return false;
}

async function scanFile(
  file: string,
  keep: (rawLine: string) => boolean,
  onLine: (parsed: Record<string, unknown>) => void,
): Promise<void> {
  const stream = fs.createReadStream(file, { encoding: 'utf8' });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const raw of rl) {
      if (!raw || !keep(raw)) continue;
      try {
        const parsed = JSON.parse(raw) as unknown;
        if (parsed && typeof parsed === 'object') onLine(parsed as Record<string, unknown>);
      } catch (err) {
        // A torn last line (process killed mid-write) is expected; anything else is too, here
        if (!(err instanceof SyntaxError)) throw err;
      }
    }
  } catch (err) {
    // The file was rotated away while being read: what was read so far still counts
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  } finally {
    rl.close();
    stream.destroy();
  }
}

function toEvidenceLine(component: LogComponent, rec: Record<string, unknown>): EvidenceLine | null {
  const ts = typeof rec.ts === 'string' ? rec.ts : null;
  if (!ts || Number.isNaN(Date.parse(ts))) return null;
  const str = (k: string) => (typeof rec[k] === 'string' ? (rec[k] as string) : undefined);
  return {
    ts,
    component,
    level: str('level') ?? 'info',
    ...(str('code') ? { code: str('code') } : {}),
    ...(str('requestId') ? { requestId: str('requestId') } : {}),
    ...(str('runId') ? { runId: str('runId') } : {}),
    ...(str('sessionId') ? { sessionId: str('sessionId') } : {}),
    raw: rec,
  };
}

/**
 * Gathers the server evidence for a case from the files under `logDir`. Reads files only, so it
 * works after any process restarted. Never throws for missing files or directories.
 */
export async function collectEvidence(
  logDir: string,
  query: EvidenceQuery,
  opts: { now?: number; writerStatus?: (RollingLogStatus | null)[] } = {},
): Promise<CollectedEvidence> {
  const now = opts.now ?? Date.now();
  const maxLines = query.maxLines ?? DEFAULT_MAX_LINES;
  const files = listLogFiles(logDir);
  let filesRead = 0;
  const lines: EvidenceLine[] = [];
  const gaps: { component: LogComponent; ts: number; dropped?: number }[] = [];

  const ids = new Set([...(query.requestIds ?? []), ...(query.runIds ?? []), ...(query.msgIds ?? [])].filter(Boolean));
  let matchedBy: CollectedEvidence['matchedBy'] = 'none';

  if (ids.size > 0) {
    // Pass 1 by the ids; then follow run ids those lines carry (a publish run, an assistant turn)
    const seen = new Set<string>();
    let pending = [...ids];
    const followed = new Set(ids);
    for (let pass = 0; pass < 2 && pending.length > 0; pass++) {
      const needles = pending;
      pending = [];
      for (const f of files) {
        filesRead++;
        await scanFile(
          f.path,
          (raw) => lineMatchesAny(raw, needles),
          (rec) => {
            const matches = needles.some(
              (id) => rec.requestId === id || rec.runId === id || rec.msgId === id,
            );
            if (!matches) return;
            const ev = toEvidenceLine(f.component, rec);
            if (!ev) return;
            const key = `${f.path}\u0000${ev.ts}\u0000${JSON.stringify(rec).length}\u0000${String(rec.msg)}`;
            if (seen.has(key)) return;
            seen.add(key);
            lines.push(ev);
            if (ev.runId && !followed.has(ev.runId)) {
              followed.add(ev.runId);
              pending.push(ev.runId);
            }
          },
        );
      }
    }
    if (lines.length > 0) matchedBy = 'ids';
  }

  if (lines.length === 0 && query.window) {
    const { fromMs, toMs } = query.window;
    for (const f of files) {
      if (f.mtimeMs < fromMs || f.startedMs > toMs) continue;
      filesRead++;
      await scanFile(
        f.path,
        () => true,
        (rec) => {
          const ev = toEvidenceLine(f.component, rec);
          if (!ev) return;
          const t = Date.parse(ev.ts);
          if (t >= fromMs && t <= toMs) lines.push(ev);
        },
      );
    }
    if (lines.length > 0) matchedBy = 'time_window';
  }

  if (query.lifecycle) {
    const { fromMs, toMs } = query.lifecycle;
    const have = new Set(lines.map((l) => `${l.component}\u0000${l.ts}\u0000${l.code ?? ''}\u0000${l.requestId ?? ''}`));
    for (const f of files) {
      if (f.mtimeMs < fromMs || f.startedMs > toMs) continue;
      filesRead++;
      await scanFile(
        f.path,
        (raw) => raw.includes('"code"'),
        (rec) => {
          const ev = toEvidenceLine(f.component, rec);
          if (!ev || !ev.code || !LIFECYCLE_CODES.test(ev.code)) return;
          const t = Date.parse(ev.ts);
          const key = `${ev.component}\u0000${ev.ts}\u0000${ev.code}\u0000${ev.requestId ?? ''}`;
          if (t < fromMs || t > toMs || have.has(key)) return;
          have.add(key);
          lines.push({ ...ev, lifecycle: true });
        },
      );
    }
  }

  lines.sort((a, b) => Date.parse(a.ts) - Date.parse(b.ts));
  const truncated = lines.length > maxLines;
  const kept = truncated ? lines.slice(lines.length - maxLines) : lines;

  const span =
    kept.length > 0
      ? { fromMs: Date.parse(kept[0]!.ts), toMs: Date.parse(kept[kept.length - 1]!.ts) }
      : query.window
        ? { ...query.window }
        : null;

  // Gaps: LOG_GAP lines written inside (or just after) the span say lines were lost there
  if (span) {
    for (const f of files) {
      if (f.mtimeMs < span.fromMs) continue;
      await scanFile(
        f.path,
        (raw) => raw.includes('"LOG_GAP"'),
        (rec) => {
          const gapFrom = typeof rec.gapFrom === 'string' ? Date.parse(rec.gapFrom) : Number.NaN;
          const gapTo = typeof rec.ts === 'string' ? Date.parse(rec.ts) : Number.NaN;
          if (gapFrom <= span.toMs && gapTo >= span.fromMs) {
            gaps.push({ component: f.component, ts: gapTo, dropped: typeof rec.dropped === 'number' ? rec.dropped : undefined });
          }
        },
      );
    }
  }

  const partial: CollectedEvidence['partial'] = gaps.map((g) => ({ component: g.component, reason: 'log_gap' as const, dropped: g.dropped }));
  for (const st of opts.writerStatus ?? []) {
    if (st?.partial) partial.push({ component: st.component, reason: 'writer_failing', dropped: st.droppedLines, detail: st.lastError ?? undefined });
  }

  // Crash notes: those naming one of the ids, or inside the span (with a minute of slack)
  const allIds = new Set([...ids, ...kept.map((l) => l.requestId).filter((x): x is string => Boolean(x))]);
  const crashNotes = readCrashNotes(logDir).filter((n) => {
    if (n.inFlightRequestIds.some((id) => allIds.has(id))) return true;
    if (!span) return false;
    const t = Date.parse(n.at);
    return t >= span.fromMs - 60_000 && t <= span.toMs + 60_000;
  });

  const restartFrom = query.restartWindow?.fromMs ?? (span ? span.fromMs - 10 * 60_000 : now - 3600_000);
  const restartTo = query.restartWindow?.toMs ?? (span ? span.toMs + 10 * 60_000 : now);
  const restarts = Object.fromEntries(
    LOG_COMPONENTS.map((c) => {
      const read: RestartRecord | null = readRestartRecord(logDir, c);
      const rec = read && query.real ? withoutRealStops(read) : read;
      return [
        c,
        {
          starts: rec?.count ?? 0,
          since: rec?.since ?? null,
          restartsInWindow: restartsBetween(rec, restartFrom, restartTo),
          lastStart: rec?.starts[rec.starts.length - 1] ?? null,
        },
      ];
    }),
  ) as Record<LogComponent, ComponentRestarts>;

  return { matchedBy, span, lines: kept, crashNotes, restarts, partial, truncated, filesRead };
}

// ---------------------------------------------------------------------------------------------
// The exportable view (what the export gate may let out)
// ---------------------------------------------------------------------------------------------

export interface ExportableLogLine {
  ts: string;
  component: LogComponent;
  level: 'debug' | 'info' | 'warn' | 'error';
  code?: string;
  requestId?: string;
  runId?: string;
  /** Numeric fields named `…Ms` (durations), rounded. */
  durations?: Record<string, number>;
  /** An HTTP status, when the line has one. */
  status?: number;
  /** The request's method and route template (`POST /api/sessions/:x/publish`), for access lines. */
  method?: string;
  route?: string;
  /** The error's class name and errno-style code, when they are plain identifiers. */
  errName?: string;
  errCode?: string;
  /** Halley's own stack frames from the error, normalised (no hosts or user paths). */
  frames?: HelpStackFrame[];
}

const LEVELS = new Set(['debug', 'info', 'warn', 'error']);
const DURATION_KEY = /^[a-z][A-Za-z0-9]{0,40}Ms$/;

function safeId(v: unknown): string | undefined {
  return typeof v === 'string' && HelpIdSchema.safeParse(v).success ? v : undefined;
}

function safeCode(v: unknown): string | undefined {
  return typeof v === 'string' && HelpCodeSchema.safeParse(v).success ? v : undefined;
}

/**
 * The allowlisted fields of a log line: `{ts, component, level, code, requestId, runId, durations,
 * status}` plus Halley's normalised stack frames. Everything else (`msg`, `err.message`, paths,
 * names) is dropped, field by field, never copied as a raw line.
 */
export function toExportableLogLine(line: Pick<EvidenceLine, 'ts' | 'component' | 'raw'>): ExportableLogLine {
  const rec = line.raw;
  const level = typeof rec.level === 'string' && LEVELS.has(rec.level) ? (rec.level as ExportableLogLine['level']) : 'info';
  const out: ExportableLogLine = { ts: new Date(Date.parse(line.ts)).toISOString(), component: line.component, level };
  const code = safeCode(rec.code);
  if (code) out.code = code;
  const requestId = safeId(rec.requestId);
  if (requestId) out.requestId = requestId;
  const runId = safeId(rec.runId);
  if (runId) out.runId = runId;
  const durations: Record<string, number> = {};
  for (const [k, v] of Object.entries(rec)) {
    if (DURATION_KEY.test(k) && typeof v === 'number' && Number.isFinite(v) && v >= 0) durations[k] = Math.round(v);
  }
  if (Object.keys(durations).length > 0) out.durations = durations;
  if (typeof rec.status === 'number' && Number.isInteger(rec.status) && rec.status >= 100 && rec.status <= 599) out.status = rec.status;
  // Access lines: the route as a template (ids replaced), never the raw path (fix round 1)
  if (typeof rec.method === 'string' && /^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(rec.method)) out.method = rec.method;
  if (typeof rec.path === 'string' && rec.path.startsWith('/')) {
    const route = routeTemplate(rec.path);
    if (RouteTemplateSchema.safeParse(route).success) out.route = route;
  }
  const err = rec.err;
  if (err && typeof err === 'object') {
    const e = err as { name?: unknown; code?: unknown; stack?: unknown };
    const errName = safeCode(e.name);
    if (errName) out.errName = errName;
    const errCode = typeof e.code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(e.code) ? e.code : undefined;
    if (errCode) out.errCode = errCode;
    if (typeof e.stack === 'string') {
      const frames = normalizeStack(e.stack, { max: 10 });
      if (frames.length > 0) out.frames = frames;
    }
  }
  return out;
}

export interface ExportableCrashNote {
  at: string;
  component: LogComponent;
  exitCode: number | null;
  signal: string | null;
  oom: boolean;
  uptimeMs: number | null;
  inFlightRequestIds: string[];
  /** The note's last lines reduced to their exportable fields (lines that are not JSON are left out). */
  lastLines: ExportableLogLine[];
}

/** A crash note without its raw lines or the session id: only codes, numbers and request ids. */
export function toExportableCrashNote(note: CrashNote): ExportableCrashNote {
  const lastLines: ExportableLogLine[] = [];
  for (const l of note.lastLines) {
    if (!l.startsWith('{')) continue;
    try {
      const rec = JSON.parse(l) as Record<string, unknown>;
      if (typeof rec.ts === 'string' && !Number.isNaN(Date.parse(rec.ts))) {
        lastLines.push(toExportableLogLine({ ts: rec.ts, component: note.component, raw: rec }));
      }
    } catch (err) {
      if (!(err instanceof SyntaxError)) throw err;
    }
  }
  return {
    at: note.at,
    component: note.component,
    exitCode: note.exitCode,
    signal: note.signal && /^SIG[A-Z0-9]+$/.test(note.signal) ? note.signal : null,
    oom: note.oom,
    uptimeMs: note.uptimeMs,
    inFlightRequestIds: note.inFlightRequestIds.filter((id) => HelpIdSchema.safeParse(id).success),
    lastLines,
  };
}
