/**
 * Tiny structured JSON logger. One line per event so `docker logs` / log shippers can parse it.
 * Debug lines are only emitted when HALLEY_LOG_LEVEL=debug.
 */
import { redactPreviewKeys } from '@halley/shared';
import { getRequestContext } from './request-context.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogContext {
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
 * Blanks what looks like a credential before a line is kept for download: GitHub and API tokens,
 * `Bearer …` values, JSON fields named like a key, token, secret or password, and the key in a
 * draft's preview address (`/p/<draft>~<key>`).
 */
export function redactSecrets(line: string): string {
  return redactPreviewKeys(line)
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9]{16,}|github_pat_[A-Za-z0-9_]{16,}|sk-ant-[A-Za-z0-9_-]{8,}|sk-[A-Za-z0-9_-]{20,})/g, '[redacted]')
    .replace(/(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[redacted]')
    .replace(/("[A-Za-z_]*(?:token|Token|apiKey|api_key|ApiKey|secret|Secret|password|Password|authorization|Authorization)"\s*:\s*")(?:[^"\\]|\\.)*"/g, '$1[redacted]"');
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
  if (LEVEL_ORDER[level] < minLevel()) return;
  const { err, ...rest } = ctx;
  const rc = getRequestContext();
  // Preview keys never reach the logs (request paths under /p/ carry them)
  const line = redactPreviewKeys(JSON.stringify({
    ts: new Date().toISOString(),
    level,
    msg,
    ...(rc?.requestId ? { requestId: rc.requestId } : {}),
    ...(rc?.runId ? { runId: rc.runId } : {}),
    ...rest,
    ...(err !== undefined ? { err: serializeError(err) } : {}),
  }));
  remember(line);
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
