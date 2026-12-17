/**
 * Halley Help's safe repairs (decision 3), on the server: restart my draft's preview, restart my
 * draft, check Halley's email again (a message that failed is tried again), and the hook a later
 * slice plugs GitHub sending into. The device's own repairs (retry a failed save, clear this
 * phone's copy of Halley) are only recorded here.
 *
 * The rules, enforced here whatever the device asks:
 *  - **at most once per case**: a second try answers `already_tried`;
 *  - **restarts need the confirm card** (`confirmed: true`);
 *  - **skipped when the cause is upstream**: when the part that runs drafts isn't ready, restarting
 *    one draft can't help (`skipped_upstream`);
 *  - **probe before and after**: the matching lens runs before the repair and, after it, until the
 *    part answers again (or the wait runs out); both are recorded with timings;
 *  - a repair that worked is **still reported, folded quietly** (`reportQuietly`).
 *
 * A repair returns at once with `running`; it finishes in the background and the device reads the
 * result from the case.
 */
import { HELP_DEVICE_REPAIRS, HELP_REPAIR_LABELS, HELP_RESTART_REPAIRS, repairLine, type HelpProbe, type HelpRepairId, type HelpRepairRecord, type HelpServerLens, type UserDto } from '@halley/shared';
import type { ControlPlaneContext } from '../control-plane-context.js';
import { canSteerSession } from '../db.js';
import { ignore, logger } from '../log.js';
import type { HelpService } from './service.js';
import type { HelpCaseRecord } from './store.js';

export type RepairHookResult = { ok: boolean; note?: string };
/** A repair a later slice provides (GitHub sending: `retry_github`). */
export type RepairHook = (q: { row: HelpCaseRecord; user: UserDto | null }) => Promise<RepairHookResult>;

const hooks: Partial<Record<HelpRepairId, RepairHook>> = {};

/** Plugs in a repair the server can't do by itself yet (slice 4: `retry_github`). */
export function registerRepairHook(repair: HelpRepairId, hook: RepairHook | null): void {
  if (hook) hooks[repair] = hook;
  else delete hooks[repair];
}

export class RepairRefusedError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404,
  ) {
    super(message);
  }
}

/** How long a repair may take to get the part answering again. */
export const REPAIR_WAIT_MS: Record<HelpRepairId, number> = {
  restart_preview: 45_000,
  restart_workspace: 120_000,
  retry_save: 0,
  resend_email: 30_000,
  retry_github: 30_000,
  clear_cache: 0,
};
const POLL_MS = 500;

/** The lens that shows whether a repair worked. */
const PROBE_LENS: Partial<Record<HelpRepairId, HelpServerLens>> = {
  restart_preview: 'preview',
  restart_workspace: 'preview',
  resend_email: 'email',
  retry_github: 'github',
};

export interface RepairDeps {
  ctx: ControlPlaneContext;
  help: HelpService;
  /** Tests make waiting instant. */
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
}

const toProbe = (r: { state: HelpProbe['state']; code: string; ms: number }): HelpProbe => ({ state: r.state, code: r.code, ms: Math.round(r.ms) });

/** True when a repair of this kind is already on the case (it runs at most once per case). */
export function alreadyTried(records: HelpRepairRecord[], repair: HelpRepairId): boolean {
  return records.some((r) => r.repair === repair && (r.outcome === 'fixed' || r.outcome === 'not_fixed' || r.outcome === 'running'));
}

/**
 * Starts a repair (or records a device repair). Returns the record as it stands now: `running`,
 * or a final outcome when nothing needs to wait.
 */
export async function startRepair(
  d: RepairDeps,
  row: HelpCaseRecord,
  user: UserDto | null,
  repair: HelpRepairId,
  req: { confirmed?: boolean; sessionId?: string; device?: { outcome: HelpRepairRecord['outcome']; before: HelpProbe | null; after: HelpProbe | null; note: string | null } },
): Promise<HelpRepairRecord> {
  const { ctx, help } = d;
  const nowIso = () => new Date(ctx.clock.now()).toISOString();
  const base = { repair, at: nowIso(), before: null, after: null, note: null, reportQuietly: false } as const;
  if (alreadyTried(help.repairs(row), repair)) return { ...base, where: 'server', outcome: 'already_tried', note: 'once_per_case' };

  // ---- the device's own repairs: recorded ----
  if (HELP_DEVICE_REPAIRS.includes(repair)) {
    if (!req.device) throw new RepairRefusedError('That repair runs on the device; send what it saw.', 400);
    // Fixed only when the part wasn't working before (fix round 11)
    const outcome = req.device.outcome === 'fixed' && req.device.before?.state === 'ok' ? 'not_fixed' : req.device.outcome;
    const rec: HelpRepairRecord = { ...base, where: 'device', outcome, before: req.device.before, after: req.device.after, note: req.device.note, reportQuietly: outcome === 'fixed' };
    help.recordRepair(row.code, rec);
    noteOnCase(d, row, rec);
    return rec;
  }

  if (HELP_RESTART_REPAIRS.includes(repair) && !req.confirmed) throw new RepairRefusedError('A restart needs the person to confirm it first.', 400);

  const sessionId = req.sessionId ?? row.session_id ?? null;
  const session = sessionId && user ? ctx.db.getVisibleSession(sessionId, user) : null;
  if ((repair === 'restart_preview' || repair === 'restart_workspace') && !session) {
    return help.recordRepair(row.code, { ...base, where: 'server', outcome: 'not_available', note: 'no_draft' });
  }
  if (repair === 'restart_workspace' && session && user && !(session.kind === 'browse' ? session.owner_user_id === user.id : canSteerSession(session, user))) {
    throw new RepairRefusedError('Only the draft’s owner or a staff editor can restart it.', 403);
  }

  // ---- upstream: the part that runs drafts must be there, or restarting one can't help ----
  const lensQ = { user, sessionId: session?.id ?? null };
  if (repair === 'restart_preview' || repair === 'restart_workspace') {
    const health = await help.lens('health', lensQ);
    if (health.state === 'down' || health.code === 'supervisor_not_ready') {
      const rec: HelpRepairRecord = { ...base, where: 'server', outcome: 'skipped_upstream', before: toProbe(health), note: health.code };
      help.recordRepair(row.code, rec);
      return rec;
    }
  }
  if (repair === 'resend_email' && !ctx.email) return help.recordRepair(row.code, { ...base, where: 'server', outcome: 'not_available', note: 'email_not_set_up' });
  if (repair === 'retry_github' && !hooks.retry_github) return help.recordRepair(row.code, { ...base, where: 'server', outcome: 'not_available', note: 'not_built_yet' });

  // ---- probe before ----
  const lens = PROBE_LENS[repair]!;
  const before = toProbe(await help.lens(lens, lensQ));
  const running: HelpRepairRecord = { ...base, where: 'server', outcome: 'running', before };
  help.recordRepair(row.code, running);
  logger.info('help: repair started', { code: 'HELP_REPAIR_STARTED', caseCode: row.code, repair, before: before.code });

  void runRepair(d, row, user, repair, session?.id ?? null, before).catch((err) => {
    logger.error('help: a repair failed to run', { code: 'HELP_REPAIR_FAILED', caseCode: row.code, repair, err });
    help.recordRepair(row.code, { ...running, outcome: 'not_fixed', note: 'repair_failed' });
  });
  return running;
}

async function runRepair(d: RepairDeps, row: HelpCaseRecord, user: UserDto | null, repair: HelpRepairId, sessionId: string | null, before: HelpProbe): Promise<void> {
  const { ctx, help } = d;
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started = ctx.clock.now();
  let note: string | null = null;
  switch (repair) {
    case 'restart_preview': {
      const s = sessionId ? ctx.db.getSession(sessionId) : null;
      if (!s?.runner_url || s.status !== 'running') {
        note = 'draft_not_running';
        break;
      }
      const res = await ctx.runnerFetch(`${s.runner_url}/internal/astro/restart`, { method: 'POST', signal: ctx.clock.timeoutSignal(REPAIR_WAIT_MS.restart_preview) });
      if (!res.ok) note = 'restart_refused';
      break;
    }
    case 'restart_workspace': {
      const s = sessionId ? ctx.db.getSession(sessionId) : null;
      if (!s) {
        note = 'no_draft';
        break;
      }
      const isFrozen = s.status === 'published' || s.status === 'merged';
      ctx.db.transitionSession(s.id, { allowUnfreeze: isFrozen, patch: { status: isFrozen ? s.status : 'starting', publish_error: null, runner_url: null, astro_url: null } });
      const updated = ctx.db.getSession(s.id)!;
      const starter = ctx.driver.restart ? ctx.driver.restart(updated) : ctx.driver.stop(updated).then(() => ctx.driver.ensureRunning(ctx.db.getSession(s.id) ?? updated));
      await starter;
      break;
    }
    case 'resend_email':
      await ctx.email!.pollNow();
      break;
    case 'retry_github': {
      const r = await hooks.retry_github!({ row, user });
      if (!r.ok) note = r.note ?? 'github_refused';
      break;
    }
    default:
      note = 'not_a_server_repair';
  }

  // ---- probe after: until the part answers again, or the wait runs out ----
  const lens = PROBE_LENS[repair]!;
  let after = toProbe(await help.lens(lens, { user, sessionId }));
  while (!note && after.state !== 'ok' && ctx.clock.now() - started < REPAIR_WAIT_MS[repair]) {
    await sleep(d.pollMs ?? POLL_MS);
    after = toProbe(await help.lens(lens, { user, sessionId }));
  }
  // Fix round 11: a part that answered before the repair wasn't fixed by it. Retrying GitHub has its
  // own answer (whether the issue went), so its before-check doesn't decide.
  const fixed = !note && after.state === 'ok' && (before.state !== 'ok' || repair === 'retry_github');
  const rec: HelpRepairRecord = {
    repair,
    at: new Date(started).toISOString(),
    where: 'server',
    outcome: fixed ? 'fixed' : 'not_fixed',
    before,
    after: { ...after, ms: Math.round(ctx.clock.now() - started) },
    note,
    reportQuietly: fixed,
  };
  help.recordRepair(row.code, rec);
  noteOnCase(d, row, rec);
  logger.info('help: repair finished', { code: 'HELP_REPAIR_FINISHED', caseCode: row.code, repair, outcome: rec.outcome, durationMs: rec.after?.ms ?? null });
}

/** Writes the repair into the case's conversation ("Already tried"), quietly. */
function noteOnCase(d: RepairDeps, row: HelpCaseRecord, rec: HelpRepairRecord): void {
  try {
    d.help.store.addMessage(row.id, 'system', `Already tried: ${repairLine(rec)}${rec.reportQuietly ? ` It worked; I'll let ${d.help.developerName()} know anyway.` : ''}`);
  } catch (err) {
    ignore(err, 'help: noting a repair on the case failed', { caseCode: row.code, repair: HELP_REPAIR_LABELS[rec.repair] });
  }
}
