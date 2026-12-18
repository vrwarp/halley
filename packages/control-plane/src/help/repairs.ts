/**
 * Halley Help's one repair, on the server: restart the person's draft. The rules, enforced here
 * whatever the device asks:
 *  - **at most once per case**: a second try answers `already_tried`;
 *  - **skipped when the cause is upstream**: when the part that runs drafts isn't ready, restarting
 *    one draft can't help (`skipped_upstream`);
 *  - **checked before and after**: the preview lens runs before the restart and, after it, until the
 *    draft answers again (or the wait runs out). The record says how it went.
 *
 * The request waits for the result, so the sheet shows it in one line.
 */
import type { HelpProbe, HelpRepairId, HelpRepairRecord, UserDto } from '@halley/shared';
import type { ControlPlaneContext } from '../control-plane-context.js';
import { canSteerSession } from '../db.js';
import { logger } from '../log.js';
import type { HelpService } from './service.js';
import type { HelpCaseRecord } from './store.js';

export class RepairRefusedError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 403 | 404,
  ) {
    super(message);
  }
}

/** How long a restart may take to get the draft answering again. */
export const REPAIR_WAIT_MS = 120_000;
const POLL_MS = 500;

export interface RepairDeps {
  ctx: ControlPlaneContext;
  help: HelpService;
  /** Tests make waiting instant. */
  sleep?: (ms: number) => Promise<void>;
  pollMs?: number;
}

const toProbe = (r: { state: HelpProbe['state']; code: string; ms: number }): HelpProbe => ({ state: r.state, code: r.code, ms: Math.round(r.ms) });

/** True when the repair already ran on the case (it runs at most once per case). */
export function alreadyTried(records: HelpRepairRecord[], repair: HelpRepairId): boolean {
  return records.some((r) => r.repair === repair && (r.outcome === 'fixed' || r.outcome === 'not_fixed' || r.outcome === 'running'));
}

/** Runs the repair and returns how it went. */
export async function runRepair(d: RepairDeps, row: HelpCaseRecord, user: UserDto | null, repair: HelpRepairId, req: { sessionId?: string }): Promise<HelpRepairRecord> {
  const { ctx, help } = d;
  const nowIso = () => new Date(ctx.clock.now()).toISOString();
  const base = { repair, at: nowIso(), where: 'server', before: null, after: null, note: null, reportQuietly: false } as const;
  if (alreadyTried(help.repairs(row), repair)) return { ...base, outcome: 'already_tried', note: 'once_per_case' };

  const sessionId = req.sessionId ?? row.session_id ?? null;
  const session = sessionId && user ? ctx.db.getVisibleSession(sessionId, user) : null;
  if (!session) return help.recordRepair(row.code, { ...base, outcome: 'not_available', note: 'no_draft' });
  if (user && !(session.kind === 'browse' ? session.owner_user_id === user.id : canSteerSession(session, user))) {
    throw new RepairRefusedError('Only the draft’s owner or a staff editor can restart it.', 403);
  }

  // The part that runs drafts must be there, or restarting one can't help
  const lensQ = { user, sessionId: session.id };
  const health = await help.lens('health', lensQ);
  if (health.state === 'down' || health.code === 'supervisor_not_ready') {
    return help.recordRepair(row.code, { ...base, outcome: 'skipped_upstream', before: toProbe(health), note: health.code });
  }

  const before = toProbe(await help.lens('preview', lensQ));
  const running: HelpRepairRecord = { ...base, outcome: 'running', before };
  help.recordRepair(row.code, running);
  logger.info('help: repair started', { code: 'HELP_REPAIR_STARTED', caseCode: row.code, repair, before: before.code });
  try {
    return await restartAndCheck(d, row, user, repair, session.id, before);
  } catch (err) {
    logger.error('help: a repair failed to run', { code: 'HELP_REPAIR_FAILED', caseCode: row.code, repair, err });
    return help.recordRepair(row.code, { ...running, outcome: 'not_fixed', note: 'repair_failed' });
  }
}

async function restartAndCheck(d: RepairDeps, row: HelpCaseRecord, user: UserDto | null, repair: HelpRepairId, sessionId: string, before: HelpProbe): Promise<HelpRepairRecord> {
  const { ctx, help } = d;
  const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const started = ctx.clock.now();
  let note: string | null = null;
  const s = ctx.db.getSession(sessionId);
  if (!s) note = 'no_draft';
  else {
    const isFrozen = s.status === 'published' || s.status === 'merged';
    ctx.db.transitionSession(s.id, { allowUnfreeze: isFrozen, patch: { status: isFrozen ? s.status : 'starting', publish_error: null, runner_url: null, astro_url: null } });
    const updated = ctx.db.getSession(s.id)!;
    await (ctx.driver.restart ? ctx.driver.restart(updated) : ctx.driver.stop(updated).then(() => ctx.driver.ensureRunning(ctx.db.getSession(s.id) ?? updated)));
  }

  // Checked after: until the draft answers again, or the wait runs out
  let after = toProbe(await help.lens('preview', { user, sessionId }));
  while (!note && after.state !== 'ok' && ctx.clock.now() - started < REPAIR_WAIT_MS) {
    await sleep(d.pollMs ?? POLL_MS);
    after = toProbe(await help.lens('preview', { user, sessionId }));
  }
  // A draft that answered before the restart wasn't fixed by it
  const fixed = !note && after.state === 'ok' && before.state !== 'ok';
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
  logger.info('help: repair finished', { code: 'HELP_REPAIR_FINISHED', caseCode: row.code, repair, outcome: rec.outcome, durationMs: rec.after?.ms ?? null });
  return rec;
}
