/**
 * The practice switch (owner decision 11): an admin breaks Halley on purpose, for a while, to
 * rehearse Help in each broken state. Never on by default, kept in memory only (a restart turns it
 * off), clearly labelled while on (every screen says so, and the fake answers carry
 * `X-Halley-Practice`), and off by itself after the chosen minutes.
 *
 * - `server_502`: every page and API answers a plain 502 error page **with Halley's mark** and the
 *   request's id (decision 77: it rehearses Halley's own 5xx, so the phone and the log agree that
 *   Halley answered).
 * - `server_hang`: requests hang for 60 seconds, then a plain 504 (released at once when turned off).
 * - `preview_down`: drafts' previews answer "The preview stopped".
 * - `ai_529`: the AI answers "overloaded" (529), for the assistant and for Help's own agent.
 * - `email_refused`: Halley's mailbox refuses to send and to check.
 * - `github_401`: GitHub refuses Halley's token (401).
 * - `disk_full`: case files cannot be written (the device keeps the step and sends it later).
 *
 * Always reachable, so the switch can be turned off and Halley's container stays healthy:
 * `/api/help/practice`, `/api/health*` (the orchestrator's health checks) and `/internal/*` (the
 * runners talking to the control plane).
 */
import {
  HALLEY_MARK_HEADER,
  HALLEY_PRACTICE_HEADER,
  HELP_PRACTICE_HANG_MS,
  HELP_PRACTICE_LABELS,
  type HelpPractice,
  type HelpPracticeState,
} from '@halley/shared';
import type { MiddlewareHandler } from 'hono';
import { logger } from '../log.js';
import { REQUEST_ID_HEADER, SERVER_TIME_HEADER, resolveRequestId } from '../request-context.js';

interface PracticeOn {
  state: HelpPracticeState;
  since: number;
  until: number;
  by: string;
}

let current: PracticeOn | null = null;
/** Practice windows that ended, newest last (kept in memory for a day): a case that waited on a phone and arrives after the switch went off is still a rehearsal. */
const past: PracticeOn[] = [];
const PAST_KEEP_MS = 24 * 60 * 60_000;

function remember(p: PracticeOn, endedAt: number): void {
  past.push({ ...p, until: Math.min(p.until, endedAt) });
  while (past.length > 0 && endedAt - past[0]!.until > PAST_KEEP_MS) past.shift();
  if (past.length > 50) past.shift();
}

/**
 * The practice state that was on at `atMs` (now, or a window that ended): a case that happened then is
 * a rehearsal. A minute's grace either side covers the clocks of phones.
 */
export function practiceAt(atMs: number, opts: { graceMs?: number } = {}): { state: HelpPracticeState; since: string; until: string; by: string } | null {
  const grace = opts.graceMs ?? 60_000;
  for (const p of [...(current ? [current] : []), ...[...past].reverse()]) {
    if (atMs >= p.since - grace && atMs <= p.until + grace) return { state: p.state, since: new Date(p.since).toISOString(), until: new Date(p.until).toISOString(), by: p.by };
  }
  return null;
}

/** Whether this process knows of any practice window (on now, or ended in the last day). */
export function practiceKnown(): boolean {
  return current !== null || past.length > 0;
}

/** Tests: forget the windows that ended. */
export function forgetPracticeHistory(): void {
  past.length = 0;
}
let now: () => number = () => Date.now();
const hanging = new Set<() => void>();

/** Tests (and the control plane) may give the practice switch their clock. */
export function setPracticeClock(fn: () => number): void {
  now = fn;
}

function releaseHanging(): void {
  for (const release of [...hanging]) release();
  hanging.clear();
}

/** The practice state that is on now (it turns itself off when its time is up). */
export function practiceNow(): HelpPractice | null {
  if (current && now() >= current.until) {
    logger.info('help: the practice switch turned itself off', { code: 'HELP_PRACTICE_OFF', state: current.state, auto: true });
    remember(current, current.until);
    current = null;
    releaseHanging();
  }
  if (!current) return null;
  return {
    state: current.state,
    label: HELP_PRACTICE_LABELS[current.state],
    since: new Date(current.since).toISOString(),
    until: new Date(current.until).toISOString(),
    by: current.by,
  };
}

/** Turns a practice state on for `minutes` (replacing any other). */
/**
 * Decision 47: the real stop's announcement. While it runs, the practice state is `real_stop`, so the
 * status and `/practice/now` tell open phones "practice stop" before Halley goes.
 */
export function announceRealStop(sinceMs: number, untilMs: number, by: string): void {
  releaseHanging();
  if (current) remember(current, sinceMs);
  current = { state: 'real_stop', since: sinceMs, until: untilMs, by };
}

export function startPractice(state: HelpPracticeState, minutes: number, by: string): HelpPractice {
  releaseHanging();
  const t = now();
  if (current) remember(current, t);
  current = { state, since: t, until: t + minutes * 60_000, by };
  logger.info('help: the practice switch is on', { code: 'HELP_PRACTICE_ON', state, minutes });
  return practiceNow()!;
}

export function stopPractice(): void {
  if (current) {
    logger.info('help: the practice switch is off', { code: 'HELP_PRACTICE_OFF', state: current.state, auto: false });
    remember(current, now());
  }
  current = null;
  releaseHanging();
}

/** True while this practice state is on (the places that read the state, such as the lights, ask this). */
export function practiceFault(state: HelpPracticeState): boolean {
  return practiceNow()?.state === state;
}

/**
 * Decision 30: a rehearsed fault writes a server log line, like a real one would, with its own practice
 * code (`PRACTICE_SERVER_502`) and the request's id (from the request context, or given), so the
 * evidence for a rehearsal's case matches it by request id.
 */
export function logPracticeFault(state: HelpPracticeState, fields: Record<string, unknown> = {}): void {
  // The same as HELP_PRACTICE_CODES[state] (`PRACTICE_SERVER_502`)
  logger.error('help: a practice fault (a rehearsal: nothing is really broken)', { code: `PRACTICE_${state.toUpperCase()}`, practice: state, ...fields });
}

/** True while this practice state is on, and writes its log line: the places that pretend to fail ask this. */
export function practiceFails(state: HelpPracticeState, fields: Record<string, unknown> = {}): boolean {
  if (!practiceFault(state)) return false;
  logPracticeFault(state, fields);
  return true;
}

/**
 * A practice window that happened while this process was not running (decision 29: the real stop),
 * remembered when Halley is back, so cases left on phones meanwhile are marked as practice.
 */
export function rememberPracticeWindow(state: HelpPracticeState, sinceMs: number, untilMs: number, by: string): void {
  remember({ state, since: sinceMs, until: untilMs, by }, untilMs);
}

/** Paths that keep answering whatever the practice state (see the module comment). */
export function isPracticeExempt(path: string): boolean {
  return path === '/api/help/practice' || path === '/api/help/practice/now' || path === '/api/help/practice/real-stop' || path === '/api/health' || path.startsWith('/api/health/') || path.startsWith('/internal/');
}

const SERVER_ERROR_HTML = '<html><head><title>502</title></head><body><h1>Halley had a problem (practice)</h1><p>This is a rehearsal: an admin is breaking Halley on purpose.</p></body></html>';
const GATEWAY_TIMEOUT_HTML = '<html><head><title>504 Gateway Time-out</title></head><body><center><h1>504 Gateway Time-out</h1></center><hr><center>nginx</center></body></html>';

function notHalley(status: number, html: string, state: HelpPracticeState): Response {
  // Deliberately without Halley's mark: this is what a NAS or router in front of Halley answers
  return new Response(html, { status, headers: { 'content-type': 'text/html', 'cache-control': 'no-store', [HALLEY_PRACTICE_HEADER]: state } });
}

/**
 * The first middleware: answers like a broken server in front of Halley while `server_502` or
 * `server_hang` is on. Registered before Halley marks its own answers.
 */
export function practiceMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    const p = practiceNow();
    if (!p || isPracticeExempt(c.req.path)) return next();
    // The request's own id (the phone's, when it sent one), so the evidence matches the line exactly
    const at = () => ({ requestId: resolveRequestId(c.req.header('x-request-id')), method: c.req.method, path: c.req.path });
    if (p.state === 'server_502') {
      const req = at();
      logPracticeFault(p.state, { ...req, status: 502 });
      // Decision 77: Halley's own 5xx, so it carries Halley's mark and the request's id
      return new Response(SERVER_ERROR_HTML, {
        status: 502,
        headers: { 'content-type': 'text/html', 'cache-control': 'no-store', [HALLEY_PRACTICE_HEADER]: p.state, [HALLEY_MARK_HEADER]: '1', [REQUEST_ID_HEADER]: req.requestId, [SERVER_TIME_HEADER]: String(Date.now()) },
      });
    }
    if (p.state === 'server_hang') {
      logPracticeFault(p.state, { ...at(), status: 504 });
      await new Promise<void>((resolve) => {
        const release = () => {
          clearTimeout(timer);
          hanging.delete(release);
          resolve();
        };
        const timer = setTimeout(release, HELP_PRACTICE_HANG_MS);
        timer.unref?.();
        hanging.add(release);
        c.req.raw.signal?.addEventListener('abort', release, { once: true });
      });
      // Turned off meanwhile: carry on as if nothing happened (only a slow answer)
      if (practiceNow()?.state !== 'server_hang') return next();
      return notHalley(504, GATEWAY_TIMEOUT_HTML, p.state);
    }
    return next();
  };
}

/** The AI answers "overloaded" while `ai_529` is on (the assistant's proxy and Help's agent). */
export class PracticeAiOverloadedError extends Error {
  readonly status = 529;
  constructor() {
    super('The AI is overloaded (practice)');
  }
}

/** Email is refused while `email_refused` is on. */
export class PracticeEmailRefusedError extends Error {
  constructor() {
    super('Email refused (practice)');
  }
}
