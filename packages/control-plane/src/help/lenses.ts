/**
 * Halley Help's server lenses: each a named, read-only check with a real source behind it, for the
 * lights ("Your phone ✓ → Church server ✓ → Your draft ✗ → …").
 *
 *  - `health`: the database (`db.ping`, as `/api/health`), the workspaces supervisor's readiness
 *    (as `/api/health/ready`), the log writer and today's restarts.
 *  - `draft`: the draft's own state (status, crash-loop record, start-up progress) from the database
 *    and the workspace driver.
 *  - `preview`: whether the draft's preview has answered (the driver's readiness of its Astro server).
 *  - `assistant`: the person's daily allowance (as the editor shows it) and the AI provider's last
 *    answer through Halley's proxy.
 *  - `email`: email intake's own status (connected, last good mailbox check, oldest waiting email).
 *  - `github`: the GitHub client's last answer.
 *  - `recent-errors`: Help cases everyone filed in the last hour, by situation.
 *
 * Every source gets 2 seconds; "no answer in 2 s" is its own state (`no_answer`), not "down".
 */
import { HELP_LENS_TIMEOUT_MS, type HelpLensResult, type HelpServerLens, type LensState, type UserDto } from '@halley/shared';
import type { ControlPlaneContext } from '../control-plane-context.js';
import { logFilesStatus } from '../log.js';
import { serviceOutcomes } from './outcomes.js';
import { practiceFault } from './practice.js';
import type { HelpStore } from './store.js';

export interface LensQuery {
  user: UserDto | null;
  sessionId?: string | null;
}

type LensBody = { state: LensState; code: string; facts?: HelpLensResult['facts'] };

export interface LensDeps {
  ctx: Pick<ControlPlaneContext, 'db' | 'driver' | 'email' | 'clock' | 'config'>;
  store: HelpStore;
  /** Next UTC midnight, when daily allowances start again (ISO). */
  resetsAt: () => string;
  timeoutMs?: number;
}

const AI_TROUBLE_WINDOW_MS = 10 * 60_000;

function since(ms: number | undefined, now: number): number | null {
  return ms ? Math.round((now - ms) / 1000) : null;
}

async function healthLens(d: LensDeps): Promise<LensBody> {
  const dbOk = d.ctx.db.ping();
  const supervisor = d.ctx.driver.getSupervisorReadiness ? await d.ctx.driver.getSupervisorReadiness() : { ok: true };
  const logs = logFilesStatus();
  if (!dbOk) return { state: 'down', code: 'database_unavailable', facts: { db: false, supervisor: supervisor.ok } };
  const facts = { db: true, supervisor: supervisor.ok, logsPartial: Boolean(logs?.partial), buildSha: (process.env.HALLEY_BUILD_SHA || '').trim() || null };
  if (!supervisor.ok) return { state: 'degraded', code: 'supervisor_not_ready', facts };
  // A full disk: cases wait on people's devices, logs are partial ("server disk full: logs partial")
  if (practiceFault('disk_full')) return { state: 'degraded', code: 'disk_full', facts: { ...facts, logsPartial: true } };
  if (logs?.partial) return { state: 'degraded', code: 'logs_partial', facts };
  return { state: 'ok', code: 'answering', facts };
}

function sessionFor(d: LensDeps, q: LensQuery) {
  if (!q.sessionId || !q.user) return null;
  return d.ctx.db.getVisibleSession(q.sessionId, q.user);
}

function draftLens(d: LensDeps, q: LensQuery): LensBody {
  if (!q.sessionId) return { state: 'not_applicable', code: 'no_draft_open' };
  const s = sessionFor(d, q);
  if (!s) return { state: 'unknown', code: 'draft_not_found' };
  const crash = d.ctx.driver.getCrashInfo?.(s.id) ?? null;
  const boot = d.ctx.driver.getBootProgress?.(s.id) ?? null;
  const facts = { status: s.status, publishState: s.publish_state, changedFiles: s.changed_files_count ?? 0 };
  if (crash) return { state: 'down', code: 'draft_crashed', facts: { ...facts, retryAfterSec: crash.retryAfterSec ?? null } };
  if (s.status === 'error') return { state: 'down', code: 'draft_error', facts };
  if (boot?.stage === 'error') return { state: 'down', code: 'draft_failed_to_start', facts: { ...facts, step: boot.stage } };
  if (s.status === 'starting' || (boot && boot.stage !== 'ready')) {
    return { state: 'degraded', code: 'draft_starting', facts: { ...facts, step: boot?.stage ?? null } };
  }
  if (s.status === 'sleeping') return { state: 'ok', code: 'draft_resting', facts };
  return { state: 'ok', code: 'draft_running', facts };
}

function previewLens(d: LensDeps, q: LensQuery): LensBody {
  if (!q.sessionId) return { state: 'not_applicable', code: 'no_draft_open' };
  if (practiceFault('preview_down')) return { state: 'down', code: 'preview_stopped', facts: { practice: 1 } };
  const s = sessionFor(d, q);
  if (!s) return { state: 'unknown', code: 'draft_not_found' };
  const crash = d.ctx.driver.getCrashInfo?.(s.id) ?? null;
  if (crash) return { state: 'down', code: 'preview_stopped', facts: { status: s.status } };
  if (s.status !== 'running') return { state: s.status === 'error' ? 'down' : 'unknown', code: `draft_${s.status}`.slice(0, 48), facts: { status: s.status } };
  const ready = d.ctx.driver.isSessionAstroReady?.(s.id);
  if (ready === false) return { state: 'degraded', code: 'preview_not_ready', facts: { status: s.status } };
  return { state: 'ok', code: 'preview_ready', facts: { status: s.status } };
}

function assistantLens(d: LensDeps, q: LensQuery): LensBody {
  const now = d.ctx.clock.now();
  const ai = serviceOutcomes('ai');
  const spend = q.user ? d.ctx.db.getSpendStatus(q.user.id) : null;
  const facts = {
    capped: spend?.capped ?? null,
    resetsAt: d.resetsAt(),
    lastAnswerStatus: ai.lastFailure && (!ai.lastOk || ai.lastFailure.at > ai.lastOk.at) ? ai.lastFailure.status : (ai.lastOk?.status ?? null),
    secondsSinceLastOk: since(ai.lastOk?.at, now),
    failuresInARow: ai.failuresInARow,
  };
  const failingNow = ai.lastFailure && now - ai.lastFailure.at < AI_TROUBLE_WINDOW_MS && (!ai.lastOk || ai.lastFailure.at > ai.lastOk.at);
  if (failingNow && ai.failuresInARow >= 2) return { state: 'down', code: ai.lastFailure!.status === 0 ? 'ai_unreachable' : 'ai_failing', facts };
  if (spend?.capped) return { state: 'degraded', code: 'allowance_used', facts };
  if (failingNow) return { state: 'degraded', code: 'ai_hiccup', facts };
  return { state: 'ok', code: ai.lastOk ? 'ai_answering' : 'ai_not_used_yet', facts };
}

async function emailLens(d: LensDeps): Promise<LensBody> {
  if (practiceFault('email_refused')) return { state: 'down', code: 'email_refused' };
  if (!d.ctx.email) return { state: 'not_applicable', code: 'email_not_set_up' };
  const st = await d.ctx.email.status();
  const now = d.ctx.clock.now();
  const lastOk = st.lastPollOkAt ? Date.parse(st.lastPollOkAt) : 0;
  const facts = {
    connected: st.configured,
    mode: st.mode,
    secondsSinceLastCheck: lastOk ? Math.round((now - lastOk) / 1000) : null,
    oldestWaitingMinutes: st.oldestUnprocessedMinutes,
    held: st.heldCount,
  };
  if (!st.configured) return { state: 'not_applicable', code: 'email_not_set_up', facts };
  if (!lastOk || now - lastOk > 60 * 60_000) return { state: 'down', code: 'mailbox_not_checked', facts };
  if ((st.oldestUnprocessedMinutes ?? 0) > 30) return { state: 'degraded', code: 'email_waiting', facts };
  return { state: 'ok', code: 'email_checked', facts };
}

function githubLens(d: LensDeps): LensBody {
  const now = d.ctx.clock.now();
  const gh = serviceOutcomes('github');
  const facts = {
    lastStatus: gh.lastFailure && (!gh.lastOk || gh.lastFailure.at > gh.lastOk.at) ? gh.lastFailure.status : (gh.lastOk?.status ?? null),
    secondsSinceLastOk: since(gh.lastOk?.at, now),
    failuresInARow: gh.failuresInARow,
  };
  const latestIsFailure = gh.lastFailure && (!gh.lastOk || gh.lastFailure.at > gh.lastOk.at);
  if (latestIsFailure) {
    const status = gh.lastFailure!.status;
    if (status === 401 || status === 403) return { state: 'down', code: 'token_rejected', facts };
    return { state: gh.failuresInARow >= 3 ? 'down' : 'degraded', code: status === 0 ? 'github_unreachable' : 'github_errors', facts };
  }
  return { state: gh.lastOk ? 'ok' : 'unknown', code: gh.lastOk ? 'github_answering' : 'no_calls_yet', facts };
}

function recentErrorsLens(d: LensDeps, q: LensQuery): LensBody {
  const now = d.ctx.clock.now();
  // Rehearsals never count as real trouble (fix round 3)
  const cases = d.store.listCasesSince(new Date(now - 60 * 60_000).toISOString()).filter((c) => c.moment !== 'idea' && !c.practice_json);
  const mine = q.user?.email.toLowerCase();
  const others = cases.filter((c) => c.person_email !== mine);
  const people = new Set(others.map((c) => c.person_email ?? `anon:${c.id}`));
  const facts: HelpLensResult['facts'] = { cases: cases.length, otherPeople: people.size };
  const bySituation = new Map<string, number>();
  for (const c of others) if (c.situation) bySituation.set(c.situation, (bySituation.get(c.situation) ?? 0) + 1);
  for (const [k, v] of [...bySituation].sort((a, b) => b[1] - a[1]).slice(0, 5)) facts[`situation.${k}`] = v;
  if (people.size >= 2) return { state: 'degraded', code: 'others_had_trouble', facts };
  return { state: 'ok', code: people.size === 1 ? 'one_other' : 'nobody_else', facts };
}

async function source(name: HelpServerLens, d: LensDeps, q: LensQuery): Promise<LensBody> {
  switch (name) {
    case 'health':
      return healthLens(d);
    case 'draft':
      return draftLens(d, q);
    case 'preview':
      return previewLens(d, q);
    case 'assistant':
      return assistantLens(d, q);
    case 'email':
      return emailLens(d);
    case 'github':
      return githubLens(d);
    case 'recent-errors':
      return recentErrorsLens(d, q);
    default:
      return { state: 'unknown', code: 'no_such_lens' };
  }
}

/** Runs one lens with its 2-second limit. Never throws: a failing source is `unknown`. */
export async function runServerLens(name: HelpServerLens, d: LensDeps, q: LensQuery): Promise<HelpLensResult> {
  const started = d.ctx.clock.now();
  const timeoutMs = d.timeoutMs ?? HELP_LENS_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<LensBody>((resolve) => {
    timer = setTimeout(() => resolve({ state: 'no_answer', code: 'no_answer_in_time' }), timeoutMs);
  });
  let body: LensBody;
  try {
    body = await Promise.race([source(name, d, q), timeout]);
  } catch (err) {
    body = { state: 'unknown', code: 'check_failed', facts: { error: err instanceof Error ? err.name : 'Error' } };
  } finally {
    if (timer) clearTimeout(timer);
  }
  return {
    lens: name,
    state: body.state,
    code: body.code,
    ms: Math.max(0, d.ctx.clock.now() - started),
    checkedAt: new Date(d.ctx.clock.now()).toISOString(),
    facts: body.facts ?? {},
  };
}
