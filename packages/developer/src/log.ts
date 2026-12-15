/**
 * Minimal structured logger, same line format as the workspace runner's: one JSON object per line
 * on stdout (info/debug) or stderr (warn/error). Never pass tokens or request headers as fields.
 *
 * Use `ignore(err, reason)` instead of an empty catch block whenever an error is deliberately not
 * propagated, so the swallow is still visible in logs.
 */
export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function minLevel(): number {
  const raw = (process.env.HALLEY_LOG_LEVEL || 'info').toLowerCase() as LogLevel;
  return LEVEL_ORDER[raw] ?? LEVEL_ORDER.info;
}

export function serializeError(err: unknown): Record<string, unknown> | string | undefined {
  if (err === undefined || err === null) return undefined;
  if (err instanceof Error) {
    const e = err as Error & { code?: unknown; signal?: unknown };
    const out: Record<string, unknown> = { name: e.name, message: e.message.slice(0, 4000) };
    if (e.code !== undefined) out.code = e.code;
    if (e.signal) out.signal = e.signal;
    if (e.stack) out.stack = e.stack.split('\n').slice(0, 6).join('\n');
    if (e.cause !== undefined) out.cause = serializeError(e.cause);
    return out;
  }
  if (typeof err === 'string') return err;
  try {
    return JSON.stringify(err);
  } catch (stringifyErr) {
    const why = stringifyErr instanceof Error ? stringifyErr.message : 'unknown';
    return `${String(err)} [unserializable: ${why}]`;
  }
}

/** Recent log lines kept in memory, so an admin can download them from Halley (`/api/admin/logs`). */
const RECENT_MAX_LINES = 1500;
const RECENT_MAX_LINE_CHARS = 4000;
const recent: string[] = [];

/**
 * Blanks what looks like a credential before a line is kept for download: GitHub and API tokens,
 * `Bearer …` values, and JSON fields named like a key, token, secret or password.
 */
export function redactSecrets(line: string): string {
  return line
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

export function log(level: LogLevel, msg: string, fields?: Record<string, unknown> & { err?: unknown }): void {
  if (LEVEL_ORDER[level] < minLevel()) return;
  const { err, ...rest } = fields ?? {};
  const record: Record<string, unknown> = { ts: new Date().toISOString(), level, svc: 'developer', msg, ...rest };
  if (err !== undefined) record.err = serializeError(err);
  let line: string;
  try {
    line = JSON.stringify(record);
  } catch (stringifyErr) {
    line = JSON.stringify({ ts: record.ts, level, msg, err: `unserializable log fields: ${String(stringifyErr)}` });
  }
  remember(line);
  const stream = level === 'warn' || level === 'error' ? process.stderr : process.stdout;
  stream.write(`${line}\n`);
}

export const logger = {
  debug: (msg: string, fields?: Record<string, unknown>) => log('debug', msg, fields),
  info: (msg: string, fields?: Record<string, unknown>) => log('info', msg, fields),
  warn: (msg: string, fields?: Record<string, unknown>) => log('warn', msg, fields),
  error: (msg: string, fields?: Record<string, unknown>) => log('error', msg, fields),
};

/** Records a deliberately swallowed error at warn level. */
export function ignore(err: unknown, reason: string, fields?: Record<string, unknown>): undefined {
  log('warn', reason, { ...fields, err, ignored: true });
  return undefined;
}

/** As `ignore`, for failures that are part of normal operation (debug level). */
export function ignoreExpected(err: unknown, reason: string, fields?: Record<string, unknown>): undefined {
  log('debug', reason, { ...fields, err, ignored: true });
  return undefined;
}

export function errCode(err: unknown): string | undefined {
  if (err && typeof err === 'object' && 'code' in err) {
    const code = (err as { code?: unknown }).code;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

export function errMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
