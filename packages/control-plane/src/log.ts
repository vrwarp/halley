/**
 * Tiny structured JSON logger. One line per event so `docker logs` / log shippers can parse it.
 * Debug lines are only emitted when HALLEY_LOG_LEVEL=debug.
 *
 * Every line also goes to a memory ring (the admin download) and, once `startLogFiles` ran, to
 * rolling JSONL files on disk (`<HALLEY_LOG_DIR>/control-plane/`), which Halley Help's evidence
 * collector reads after a restart. Error lines carry a stable `code` (`PREVIEW_READY_TIMEOUT`);
 * `scripts/check-log-codes.mjs` fails when an error-level log has none.
 */
import {
  RollingLogFile,
  recordProcessStart,
  redactSecrets as redactLogSecrets,
  writeCrashNote,
  type LogRetention,
  type RestartRecord,
  type RollingLogStatus,
} from '@halley/shared/log-files';
import { getRequestContext } from './request-context.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogContext {
  /** Stable code for this kind of line (`PREVIEW_READY_TIMEOUT`); required on error lines. */
  code?: string;
  sessionId?: string;
  runId?: string;
  [key: string]: unknown;
}

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

let cachedLevelRaw: string | undefined;
let cachedMinLevel = LEVEL_ORDER.info;
function minLevel(): number {
  // Re-resolve only when the env var changes (tests flip it); avoids parsing on every log line.
  const raw = process.env.HALLEY_LOG_LEVEL;
  if (raw !== cachedLevelRaw) {
    cachedLevelRaw = raw;
    cachedMinLevel = LEVEL_ORDER[(raw || '').toLowerCase() as LogLevel] ?? LEVEL_ORDER.info;
  }
  return cachedMinLevel;
}

export function isLogLevelEnabled(level: LogLevel): boolean {
  return LEVEL_ORDER[level] >= minLevel();
}

export function serializeError(err: unknown): unknown {
  if (err instanceof Error) {
    return { name: err.name, message: err.message, stack: err.stack };
  }
  return err === undefined ? undefined : String(err);
}

/** Recent log lines kept in memory, so an admin can download them from Halley (`/api/admin/logs`). */
const RECENT_MAX_LINES = 1500;
const RECENT_MAX_LINE_CHARS = 4000;
const recent: string[] = [];

/**
 * Blanks what looks like a credential before a line is kept: GitHub and API tokens, `Bearer …`
 * values, and JSON fields named like a key, token, secret or password.
 */
export const redactSecrets = redactLogSecrets;

let fileSink: RollingLogFile | null = null;
let fileSinkRoot: string | null = null;

/**
 * Starts writing this process's log lines to rolling files under `dir` and counts the start in
 * the restart counter. Never throws: when the disk cannot be written the lines stay in memory and
 * `logFilesStatus()` reports `partial`.
 */
export function startLogFiles(dir: string, retention?: Partial<LogRetention>): RestartRecord | null {
  fileSink?.close();
  fileSink = new RollingLogFile({ dir, component: 'control-plane', retention });
  fileSinkRoot = dir;
  return recordProcessStart(dir, 'control-plane');
}

/** Stops writing log files (tests). */
export function stopLogFiles(): void {
  fileSink?.close();
  fileSink = null;
  fileSinkRoot = null;
}

/** Where log files are written, and whether lines are being lost; null before `startLogFiles`. */
export function logFilesStatus(): (RollingLogStatus & { root: string }) | null {
  return fileSink && fileSinkRoot ? { ...fileSink.status(), root: fileSinkRoot } : null;
}

/** Changes log retention at runtime (an admin setting). */
export function setLogRetention(r: Partial<LogRetention>): void {
  fileSink?.setRetention(r);
}

/** Writes queued log lines now, synchronously: the last gasp in fatal handlers. */
export function flushLogsSync(): void {
  fileSink?.flushSync();
}

/**
 * Fatal exit of this process: flushes the log files and leaves a crash note with the last lines
 * and the request ids in flight. Synchronous; never throws.
 */
export function writeOwnCrashNote(fields: { exitCode: number | null; inFlightRequestIds: string[]; uptimeMs: number }): void {
  flushLogsSync();
  if (!fileSinkRoot) return;
  writeCrashNote(fileSinkRoot, {
    at: new Date().toISOString(),
    component: 'control-plane',
    id: 'control-plane',
    exitCode: fields.exitCode,
    signal: null,
    oom: false,
    uptimeMs: fields.uptimeMs,
    inFlightRequestIds: fields.inFlightRequestIds,
    lastLines: recent.slice(-50),
  });
}

function remember(line: string): void {
  recent.push(redactSecrets(line.length > RECENT_MAX_LINE_CHARS ? `${line.slice(0, RECENT_MAX_LINE_CHARS)}…` : line));
  if (recent.length > RECENT_MAX_LINES) recent.splice(0, recent.length - RECENT_MAX_LINES);
}

/** The most recent log lines of this process, oldest first, with credentials blanked. */
export function recentLogLines(): string[] {
  return [...recent];
}

export function log(level: LogLevel, msg: string, ctx: LogContext & { err?: unknown } = {}): void {
  const rc = getRequestContext();
  // A request Halley Help is watching closely is logged at debug level whatever the setting
  if (LEVEL_ORDER[level] < minLevel() && !(rc?.debug && level === 'debug')) return;
  const { err, ...rest } = ctx;
  const line = JSON.stringify({
    ts: new Date().toISOString(),
    level,
    ...(typeof rest.code === 'string' ? { code: rest.code } : {}),
    msg,
    ...(rc?.requestId ? { requestId: rc.requestId } : {}),
    ...(rc?.runId ? { runId: rc.runId } : {}),
    ...rest,
    ...(err !== undefined ? { err: serializeError(err) } : {}),
  });
  remember(line);
  fileSink?.append(line);
  if (level === 'error' || level === 'warn') console.error(line);
  else console.log(line);
}

export const logger = {
  debug: (msg: string, ctx?: LogContext & { err?: unknown }) => log('debug', msg, ctx),
  info: (msg: string, ctx?: LogContext & { err?: unknown }) => log('info', msg, ctx),
  warn: (msg: string, ctx?: LogContext & { err?: unknown }) => log('warn', msg, ctx),
  error: (msg: string, ctx?: LogContext & { err?: unknown }) => log('error', msg, ctx),
};

/**
 * Explicitly swallow an error that is safe to ignore, but leave a trace. Use instead of an empty
 * catch block so failures in best-effort paths remain diagnosable.
 */
export function ignore(err: unknown, reason: string, ctx: LogContext = {}, level: 'debug' | 'warn' = 'warn'): void {
  log(level, reason, { ...ctx, err });
}

/**
 * Awaits `promise`, substituting `fallback` when it rejects. The rejection is logged via `ignore`
 * (use 'debug' for high-frequency expected failures) so the fallback never hides a real fault.
 */
export function orDefault<T, F>(
  promise: Promise<T>,
  fallback: F,
  reason: string,
  ctx: LogContext = {},
  level: 'debug' | 'warn' = 'warn',
): Promise<T | F> {
  return promise.then(undefined, (err: unknown) => {
    ignore(err, reason, ctx, level);
    return fallback;
  });
}
