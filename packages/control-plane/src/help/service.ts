/**
 * Halley Help on the server: case intake (file first, then the database), the server's evidence
 * for each case, the lenses behind the lights, the allowances, and the views of cases.
 *
 * Intake (owner decision 19) runs inside the control plane and always writes the case's intake
 * file before the database row. `recover()` (called at start) applies any intake step the database
 * never saw, so a crash between the two loses nothing.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  CreateHelpCaseRequestSchema,
  EnrichHelpCaseRequestSchema,
  HELP_MOMENT_LABELS,
  HELP_STAGE_LABELS,
  HELP_OUTCOMES,
  helpSituationTitle,
  deviceStorageLine,
  HELP_SITUATIONS,
  isHelpSituationId,
  makeReferenceCode,
  type HelpAllowance,
  type HelpAnswer,
  type HelpCase,
  type HelpCaseDetail,
  type HelpCaseMessage,
  type HelpEvent,
  type HelpGoal,
  type HelpLights,
  type HelpPerson,
  type HelpRecorderStatus,
  type HelpServerEvidenceSummary,
  type HelpSettings,
  type HelpStuckNote,
  type HelpSubject,
  type UserDto,
  HELP_GOALS,
  HELP_WATCH_MS,
  HelpContactSchema,
  HelpListenSchema,
  fingerprintKey,
  goalProgress,
  isHelpGoalId,
  type HelpAskPersonResponse,
  type HelpCaseSteps,
  type HelpClarify,
  type HelpContact,
  type HelpGoalState,
  type HelpKnown,
  type HelpListen,
  type HelpLiveLines,
  type HelpMe,
  type HelpRepairRecord,
  type HelpSeenCard,
  type HelpSettingsInput,
} from '@halley/shared';
import type { z } from 'zod';
import { parseModelRef, type ModelRef } from '@halley/shared';
import { helpModelLabel, resolveHelpModel } from './model.js';
import type { ControlPlaneContext } from '../control-plane-context.js';
import { resolveLogDir } from '../config.js';
import { isContributorUser } from '../db.js';
import { flushLogsSync, ignore, logFilesStatus, logger, recentLogLines, setLogRetention } from '../log.js';
import { listLogFiles } from '@halley/shared/log-files';
import { DEFAULT_HELP_RETENTION, HELP_EMAIL_QUESTIONS, HelpRetentionSchema, routeTemplate, type HelpRetention } from '@halley/shared';
import { HelpIssues } from './issues.js';
import { workaroundWords } from './brief.js';
import { HelpOutages } from './outage.js';
import { HelpReplays, SHED_WORDS, takeMediumOut } from './replay.js';
import type { HelpEmailSignal } from './email-intake.js';
import { practiceAt, practiceFails, practiceKnown, practiceNow } from './practice.js';
import type { CaseFile } from './brief.js';
import { activeListens, listeningUntil, setListens, startWatch, stopWatch, watchOfCase } from './watch.js';
import { CaseFiles, REPLAY_FILES, type IntakeLine } from './case-files.js';
import { collectEvidence } from './evidence.js';
import { runServerLens, type LensDeps, type LensQuery } from './lenses.js';
import { HelpStore, parseJson, type HelpCaseRecord } from './store.js';

type CreateBody = z.output<typeof CreateHelpCaseRequestSchema>;
type EnrichBody = z.output<typeof EnrichHelpCaseRequestSchema>;

/** Help's own daily AI allowance (USD) unless an admin changes it. Separate from editing. */
export const DEFAULT_HELP_DAILY_CAP_USD = 0.5;

/** Evidence the server looks at around a case with no request ids: 5 minutes either side. */
const EVIDENCE_WINDOW_MS = 5 * 60_000;

export type HelpRole = 'contributor' | 'editor' | 'admin';

export function helpRoleOf(user: Pick<UserDto, 'isAdmin' | 'isStaffEditor' | 'role'>): HelpRole {
  if (user.isAdmin) return 'admin';
  return isContributorUser(user) ? 'contributor' : 'editor';
}

export function isHelpEditorOrAdmin(user: Pick<UserDto, 'isAdmin' | 'isStaffEditor' | 'role'>): boolean {
  return helpRoleOf(user) !== 'contributor';
}

export class HelpCaseConflictError extends Error {}

/** The case file could not be written: the server's disk is full. The device keeps the step. */
export class HelpDiskFullError extends Error {
  constructor() {
    super("Halley's server is out of room to keep this right now. It waits on your device and is sent later.");
  }
}

/** Won't fix: the workaround in plain words, for the goal card ("Post now and add the photo later."). */
export function easierWayText(workaround: string): string {
  const w = workaroundWords(workaround);
  return `${w.charAt(0).toUpperCase()}${w.slice(1)}.`;
}

/** A case in a few plain words. */
function caseTitle(row: HelpCaseRecord): string {
  return helpSituationTitle(row.situation) ?? HELP_MOMENT_LABELS[row.moment];
}

function trayIdsOf(row: HelpCaseRecord): string[] {
  return parseJson<string[]>(row.tray_ids_json ?? '[]', []);
}

/**
 * The waiting tray's columns: when it happened by Halley's clock (the device's time corrected by the
 * offset the device measured; else the device events' own offsets), when it arrived, the verdict, the
 * tray item, and the identity the device last knew when the sign-in had expired (confirmed later).
 */
function queuedColumns(body: CreateBody, line: IntakeLine, events: HelpEvent[]): Partial<HelpCaseRecord> {
  const q = body.queued;
  if (!q) return {};
  let offset = q.clockOffsetMs ?? 0;
  if (!offset) {
    const measured = [...events].reverse().find((e): e is Extract<HelpEvent, { kind: 'request' }> => e.kind === 'request' && typeof (e as { clockOffsetMs?: number }).clockOffsetMs === 'number');
    offset = (measured as { clockOffsetMs?: number } | undefined)?.clockOffsetMs ?? 0;
  }
  const happened = Math.min(Date.parse(line.at), q.at + offset);
  return {
    queued_json: JSON.stringify({ happenedAt: new Date(happened).toISOString(), arrivedAt: line.at, verdict: q.verdict ?? null, deviceAt: q.at, clockOffsetMs: offset }),
    tray_ids_json: JSON.stringify([q.trayId]),
    claimed_email: !line.by && q.identity ? q.identity.toLowerCase() : null,
  };
}

export function nextUtcMidnightIso(nowMs: number): string {
  const d = new Date(nowMs);
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)).toISOString();
}

/** Every device event an intake step carried (frozen case, snapshot, later events). */
function eventsOf(body: Record<string, unknown>): HelpEvent[] {
  const ev = (body.evidence ?? {}) as { frozenCase?: { events?: HelpEvent[] }; snapshot?: { events?: HelpEvent[] } };
  return [...(ev.frozenCase?.events ?? []), ...(ev.snapshot?.events ?? []), ...((body.events as HelpEvent[] | undefined) ?? [])];
}

function eventKey(e: HelpEvent): string {
  return `${e.t}:${e.seq}:${e.kind}`;
}

async function readdirSafe(dir: string): Promise<string[]> {
  try {
    return await fs.readdir(dir);
  } catch (err) {
    ignore(err, 'help: a case folder could not be listed', {}, 'debug');
    return [];
  }
}

async function statSafe(p: string): Promise<import('node:fs').Stats | null> {
  try {
    return await fs.stat(p);
  } catch (err) {
    ignore(err, 'help: a case file could not be read', {}, 'debug');
    return null;
  }
}

/** The practice mark for a case being filed: what the device saw, or the switch on when it happened. */
export function practiceMarkFor(body: CreateBody, filedAt: string): string | null {
  const given = (body as { practice?: { state: string; since?: string; until?: string; by?: string } }).practice;
  const asGiven = given ? { state: given.state, since: given.since ?? null, until: given.until ?? null, by: given.by ?? null } : null;
  let server: ReturnType<typeof practiceAt>;
  if (body.queued) {
    // It waited on a phone: when it happened is on the phone's clock, so a minute's grace either side
    server = practiceAt(body.queued.at) ?? practiceAt(Date.parse(filedAt));
  } else {
    // Filed live (fix round 3): the server's own clock is exact, so no grace after the switch went off.
    // A case filed a second after a rehearsal ended is real, unless its failure happened inside it.
    const frozen = body.evidence?.frozenCase;
    const offset = frozen ? ([...frozen.events].reverse().find((e) => e.kind === 'request' && typeof (e as { clockOffsetMs?: number }).clockOffsetMs === 'number') as { clockOffsetMs?: number } | undefined)?.clockOffsetMs ?? 0 : 0;
    server = practiceAt(Date.parse(filedAt), { graceMs: 0 }) ?? (frozen ? practiceAt(frozen.createdAt + offset, { graceMs: 0 }) : null);
    // What the phone said counts only when this process knows of no practice at all (it restarted)
    if (!server && practiceKnown()) return null;
  }
  const mark = server ?? asGiven;
  return mark ? JSON.stringify(mark) : null;
}

/**
 * Fix round 3 (theme E): a case is "most broken / Halley unreachable" only on evidence that Halley did
 * not answer: the help page's checks, the waiting tray (it waited because Halley was away), email from
 * the office, or the lights' server check failing. A single failed request filed live, while Halley
 * answered this very filing and the lights' server check, is an ordinary broken case on its route.
 */
export function outageOnEvidence(body: CreateBody, outageOpen = false): void {
  if (body.moment !== 'most_broken' || body.situation !== 'server_unreachable' || outageOpen) return;
  // Only a failure the device saw answered (a 5xx came back): what a person picked themselves stays theirs
  if (body.evidence?.frozenCase?.trigger.kind !== 'http_5xx') return;
  if (body.queued || body.source === 'help_page' || body.source === 'office_log' || body.source === 'email' || body.inboundEmailId) return;
  const serverDown = body.lights?.lights.some((l) => l.lens === 'server' && (l.state === 'down' || l.state === 'no_answer'));
  if (serverDown) return;
  // The phone itself was offline when it failed: not Halley's outage either, but still not "Halley answered"
  const events = [...(body.evidence?.frozenCase?.events ?? []), ...(body.evidence?.snapshot?.events ?? [])];
  if (events.some((e) => e.kind === 'network' && !(e as { online?: boolean }).online)) return;
  (body as { moment: CreateBody['moment'] }).moment = 'broken';
}

/**
 * Decision 46: a rehearsal's cases disappear from My help and Joy's board once it has ended (they stay
 * in Halley's records, and their GitHub issues close with a practice comment, decision 24).
 */
export function practiceEnded(row: Pick<HelpCaseRecord, 'practice_json'>): boolean {
  if (!row.practice_json) return false;
  const mark = parseJson<{ state?: string; since?: string | null } | null>(row.practice_json, null);
  const now = practiceNow();
  return !now || (mark?.since ? now.since !== mark.since : now.state !== mark?.state);
}

/** Ways into Help that start a conversation (not a failure with its own frozen case): they join the sitting's case. */
const SITTING_SOURCES = new Set(['button', 'struggle', 'menu', 'nudge', 'long_press']);

export class HelpService {
  readonly store: HelpStore;
  readonly files: CaseFiles;
  /** GitHub: issues, the outbox and the tracker (slice 4). */
  readonly issues: HelpIssues;
  /** Outages known from the reports people left while Halley was away (slice 5). */
  readonly outages: HelpOutages;
  /** Replays: the medium layers kept apart, shed first under pressure (slice 6). */
  readonly replays: HelpReplays;
  private evidenceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private closed = false;

  constructor(private readonly ctx: ControlPlaneContext) {
    this.store = new HelpStore(ctx.db, ctx.clock, ctx.randomUUID);
    this.files = new CaseFiles(path.join(ctx.config.dataDir, 'help', 'cases'));
    this.issues = new HelpIssues(ctx, this);
    this.outages = new HelpOutages(ctx, this);
    this.replays = new HelpReplays(ctx, this);
    // Decision 10: log retention follows Help's admin setting
    this.applyLogRetention();
  }

  // ---------------------------------------------------------------------------------------------
  // Intake
  // ---------------------------------------------------------------------------------------------

  /**
   * Files a case: the intake file first, then the database. Filing a code that exists adds to it
   * (the device may send the same case twice); a code that belongs to someone else is a conflict.
   */
  async createCase(input: CreateBody, user: UserDto | null): Promise<HelpCaseRecord> {
    // The replay's medium layers are kept apart from the core case (and shed first)
    const { body, medium } = takeMediumOut(input);
    const existing = this.store.getCaseByCode(body.code);
    if (existing) {
      // The same waiting-tray step, sent twice (by the page and by Background Sync): taken once
      if (body.queued && trayIdsOf(existing).includes(body.queued.trayId)) return existing;
      const email = user?.email.toLowerCase();
      if (existing.person_email && existing.person_email !== email && existing.filed_by_email !== email) {
        throw new HelpCaseConflictError('That reference code belongs to another case.');
      }
      // A code someone emailed in (Copy report / the digest) arrives from its device: the case is theirs
      if (!existing.person_email && email && (existing.source === 'email' || existing.claimed_email === email) && !existing.filed_by_email) {
        this.store.updateCase(existing.id, { person_email: email, claimed_email: null });
        this.store.addMessage(existing.id, 'system', 'The full case arrived from the device that made this code.');
      }
      const { code: _code, source, subject: _subject, sessionId: _s, route: _r, evidence, onBehalfOf: _o, inboundEmailId: _i, forPerson: _p, queued, ...rest } = body;
      // One sitting, one case (fix round 1): Help opened again joins the first case as a new moment,
      // and never makes what is known vaguer (a fresh "general"/"stuck" doesn't replace a real situation)
      if (SITTING_SOURCES.has(source) && !queued) {
        if (rest.situation === 'general' && existing.situation && existing.situation !== 'general') delete (rest as { situation?: string }).situation;
        if (rest.moment === 'stuck' && (existing.moment === 'broken' || existing.moment === 'most_broken')) delete (rest as { moment?: string }).moment;
        this.store.addMessage(existing.id, 'system', 'Opened Help again in the same sitting.');
      }
      // (the card seen and the brain travel on as they are)
      return this.enrichCase(this.store.getCase(existing.id)!, { ...rest, ...(queued ? { trayId: queued.trayId } : {}), events: [...(evidence.frozenCase?.events ?? []), ...(evidence.snapshot?.events ?? []), ...medium] }, user);
    }
    // Fix round 3 (theme E): "Halley unreachable" only on evidence that Halley didn't answer
    outageOnEvidence(body, this.outages.openAround(this.ctx.clock.now()));
    const line = await this.appendIntake(body.code, { op: 'create', at: this.store.nowIso(), by: user?.email.toLowerCase() ?? null, body: body as unknown as Record<string, unknown> });
    const row = this.apply(body.code, line);
    this.keepReplay(row, medium);
    logger.info('help: case filed', { code: 'HELP_CASE_FILED', caseCode: row.code, moment: row.moment, source: row.source, queued: Boolean(body.queued) });
    this.scheduleEvidence(row.code, 0);
    // It waited on a device while Halley was away: it may belong to an outage (folded before any AI work)
    if (row.queued_json) this.outages.noteQueued(row);
    // Filed straight away while an outage is open (the error card, the /help form): it joins it
    else this.outages.noteLive(row);
    // Someone who emailed "Halley is broken": the same questions, as numbered choices, on their thread
    if (row.inbound_email_id && this.ctx.email) {
      void this.ctx.email
        .sendHelpReply(row.inbound_email_id, row.code, emailQuestionsText(row.code, this.contactName()), 'questions')
        .catch((err) => ignore(err, 'help: the numbered questions could not be emailed', { caseCode: row.code }));
    }
    return row;
  }

  /**
   * Email covers the app: an email saying Halley is broken becomes a help case (source `email`), with
   * the server's snapshot from when it came in (or from the digest's time). One carrying a code that
   * Halley already has joins that case; a code Halley doesn't have yet (the device's waiting tray
   * hasn't been sent) starts the case under that code, and the device's case links up later.
   */
  async caseFromEmail(
    email: { id: string; fromAddress: string; fromName: string; subject: string; receivedAt: string; user: UserDto | null },
    text: string,
    signal: HelpEmailSignal,
  ): Promise<string> {
    const existing = signal.code ? this.store.getCaseByCode(signal.code) : null;
    const who = email.user?.name || email.fromName || email.fromAddress || 'someone';
    if (existing) {
      this.store.addMessage(existing.id, 'system', `An email came in about this from ${who}:\n${text.slice(0, 4000)}`);
      if (!existing.inbound_email_id) this.store.updateCase(existing.id, { inbound_email_id: email.id });
      logger.info('help: an email joined a help case', { code: 'HELP_EMAIL_JOINED', caseCode: existing.code });
      return existing.code;
    }
    const now = this.ctx.clock.now();
    let code = signal.code ?? '';
    for (let i = 0; !code && i < 20; i++) {
      const made = makeReferenceCode({ atMs: now, deviceId: 'EM' });
      if (!this.store.getCaseByCode(made)) code = made;
    }
    const situation = signal.digest && isHelpSituationId(signal.digest.situation) ? signal.digest.situation : 'server_unreachable';
    const received = Number.isFinite(Date.parse(email.receivedAt)) ? Date.parse(email.receivedAt) : now;
    const row = await this.createCase(
      {
        code,
        moment: HELP_SITUATIONS[situation].moment,
        source: 'email',
        situation,
        evidence: {},
        answers: [],
        words: `${email.subject ? `${email.subject}\n\n` : ''}${text}`.slice(0, 5000),
        inboundEmailId: email.id,
        ...(email.user ? { forPerson: email.user.email } : { onBehalfOf: who.slice(0, 200) }),
        sentByPerson: true,
        // When it happened: the digest's time, or when the email came in (the snapshot is from then)
        queued: { trayId: `email_${email.id}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64), at: signal.digest?.at ?? received, sentAt: received, clockOffsetMs: 0, ...(signal.digest ? { verdict: signal.digest.verdict } : {}) },
      },
      null,
    );
    logger.info('help: an email became a help case', { code: 'HELP_EMAIL_CASE', caseCode: row.code, digest: Boolean(signal.digest) });
    return row.code;
  }

  /** Adds answers, events, the goal, words or the lights to a case. */
  async enrichCase(row: HelpCaseRecord, input: EnrichBody, user: UserDto | null): Promise<HelpCaseRecord> {
    if (input.trayId && trayIdsOf(row).includes(input.trayId)) return row;
    const { body, medium } = takeMediumOut(input);
    const line = await this.appendIntake(row.code, { op: 'enrich', at: this.store.nowIso(), by: user?.email.toLowerCase() ?? null, body: body as unknown as Record<string, unknown> });
    const next = this.apply(row.code, line);
    this.keepReplay(next, medium);
    if ((body.events?.length ?? 0) > 0) this.scheduleEvidence(row.code, 2_000);
    if (body.helpFailedAt) {
      logger.warn('help: Help itself failed on a device', { code: 'HELP_FAILED_ON_DEVICE', caseCode: row.code, step: body.helpFailedAt });
      this.store.addMessage(row.id, 'system', `Help failed at step ${body.helpFailedAt}; it fell back to its simplest layer.`);
    }
    return next;
  }

  /** Keeps the replay's medium layers that came with an intake step (in the background; never fails intake). */
  private keepReplay(row: HelpCaseRecord, medium: HelpEvent[]): void {
    if (medium.length === 0) return;
    void this.replays.accept(row, medium).catch((err) => ignore(err, 'help: a replay could not be kept', { caseCode: row.code }));
  }

  /**
   * Writes the intake step to the case file (decision 19: the file first). A full disk (or the
   * practice switch pretending one) is its own error: the device keeps the step and sends it later.
   */
  private async appendIntake(code: string, step: Omit<IntakeLine, 'v' | 'seq'>): Promise<IntakeLine> {
    try {
      if (practiceFails('disk_full', { caseCode: code })) throw Object.assign(new Error('ENOSPC: no space left on device (practice)'), { code: 'ENOSPC' });
      return await this.files.append(code, step);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOSPC' || (err as NodeJS.ErrnoException).code === 'EDQUOT') {
        logger.error('help: the case file could not be written: the disk is full', { code: 'HELP_DISK_FULL', caseCode: code, err });
        throw new HelpDiskFullError();
      }
      throw err;
    }
  }

  /** Applies one intake line to the database (the one path for live intake and recovery). */
  private apply(code: string, line: IntakeLine): HelpCaseRecord {
    const existing = this.store.getCaseByCode(code);
    if (existing && existing.intake_seq >= line.seq) return existing;
    const b = line.body;
    const newEvents = eventsOf(b);
    if (!existing || line.op === 'create') {
      if (existing) return existing;
      const body = b as unknown as CreateBody;
      const frozen = body.evidence?.frozenCase;
      const snapshot = body.evidence?.snapshot;
      const unique = new Set(newEvents.map(eventKey));
      const filedForSomeone = Boolean(body.onBehalfOf || body.inboundEmailId || body.forPerson);
      return this.store.insertCase({
        code,
        moment: body.moment,
        source: body.source,
        situation: body.situation ?? null,
        person_email: body.forPerson ? body.forPerson.toLowerCase() : filedForSomeone ? null : line.by,
        filed_by_email: filedForSomeone ? line.by : null,
        on_behalf_of: body.onBehalfOf ?? null,
        inbound_email_id: body.inboundEmailId ?? null,
        session_id: body.sessionId ?? null,
        route: body.route ?? null,
        subject_json: body.subject ? JSON.stringify(body.subject) : null,
        goal_json: body.goal ? JSON.stringify(body.goal) : null,
        answers_json: JSON.stringify(body.answers ?? []),
        words: body.words ?? null,
        lights_json: body.lights ? JSON.stringify(body.lights) : null,
        device_trigger: frozen?.trigger.kind ?? null,
        device_events: unique.size,
        recorder_json: snapshot ? JSON.stringify(snapshot.status) : null,
        server_json: null,
        sent_by_person: body.sentByPerson ? 1 : 0,
        intake_seq: line.seq,
        created_at: line.at,
        fingerprint: frozen && frozen.trigger.kind !== 'manual' ? fingerprintKey(frozen.trigger) : null,
        brain: body.brain ?? null,
        after_recovery: body.brain && body.brain !== 'agent' ? 1 : 0,
        last_card_json: body.card ? JSON.stringify(body.card) : null,
        ...queuedColumns(body, line, newEvents),
        // A rehearsal: the device's mark, or the switch that was on when it happened (fix round 1)
        practice_json: practiceMarkFor(body, line.at),
      });
    }
    const body = b as unknown as EnrichBody;
    const answers = parseJson<HelpAnswer[]>(existing.answers_json, []);
    for (const a of body.answers ?? []) {
      if (!answers.some((x) => x.card === a.card && x.answer === a.answer && x.at === a.at)) answers.push(a);
    }
    return this.store.updateCase(existing.id, {
      moment: body.moment ?? existing.moment,
      situation: body.situation ?? existing.situation,
      answers_json: JSON.stringify(answers),
      goal_json: body.goal ? JSON.stringify(body.goal) : existing.goal_json,
      words: body.words !== undefined ? body.words : existing.words,
      lights_json: body.lights ? JSON.stringify(body.lights) : existing.lights_json,
      device_events: existing.device_events + newEvents.length,
      sent_by_person: body.sentByPerson ? 1 : existing.sent_by_person,
      intake_seq: line.seq,
      ...(body.card ? { last_card_json: JSON.stringify(body.card) } : {}),
      ...(body.brain
        ? {
            brain: existing.brain && existing.brain !== body.brain ? 'mixed' : body.brain,
            // Cards ran on the scripted brain (the AI away or the allowance used): the agent's
            // write-up is completed after recovery
            after_recovery: body.brain === 'agent' ? existing.after_recovery : 1,
          }
        : {}),
      ...(body.clarify ? { clarify_json: JSON.stringify(body.clarify) } : {}),
      ...(body.workaround ? { workaround: body.workaround } : {}),
      ...(body.trayId ? { tray_ids_json: JSON.stringify([...trayIdsOf(existing), body.trayId].slice(-200)) } : {}),
      ...(body.helpFailedAt ? { help_failed_at: body.helpFailedAt } : {}),
    });
  }

  /** At start: applies intake lines the database never saw (a crash between file and database). */
  async recover(): Promise<number> {
    let applied = 0;
    for (const code of await this.files.listCodes()) {
      try {
        const lines = await this.files.readIntake(code);
        const seen = this.store.getCaseByCode(code)?.intake_seq ?? 0;
        for (const line of lines) {
          if (line.seq <= seen) continue;
          this.apply(code, line);
          applied++;
        }
      } catch (err) {
        logger.error('help: a case file could not be read back', { code: 'HELP_CASE_RECOVER_FAILED', caseCode: code, err });
      }
    }
    if (applied > 0) logger.info('help: intake steps recovered from case files', { code: 'HELP_CASES_RECOVERED', count: applied });
    return applied;
  }

  // ---------------------------------------------------------------------------------------------
  // Server evidence
  // ---------------------------------------------------------------------------------------------

  private scheduleEvidence(code: string, delayMs: number): void {
    const prev = this.evidenceTimers.get(code);
    if (prev) clearTimeout(prev);
    const timer = setTimeout(() => {
      this.evidenceTimers.delete(code);
      void this.collectServerEvidence(code).catch((err) => ignore(err, 'help: collecting server evidence failed', { caseCode: code }));
    }, delayMs);
    timer.unref?.();
    this.evidenceTimers.set(code, timer);
  }

  /**
   * Collects the server's evidence for a case: log lines matched by the case's request, message
   * and run ids (or a ±5 minute window), crash notes and restarts. The full result stays in the
   * case's folder; the database keeps a summary (counts and codes).
   */
  async collectServerEvidence(code: string): Promise<HelpServerEvidenceSummary | null> {
    if (this.closed) return null;
    const row = this.store.getCaseByCode(code);
    if (!row) return null;
    const lines = await this.files.readIntake(code);
    const events = lines.flatMap((l) => eventsOf(l.body));
    const requestIds = new Set<string>();
    const msgIds = new Set<string>();
    const runIds = new Set<string>();
    for (const e of events) {
      if (e.kind === 'request') {
        requestIds.add(e.requestId);
        if (e.echoedId) requestIds.add(e.echoedId);
      } else if (e.kind === 'live_message' && e.msgId) msgIds.add(e.msgId);
      else if (e.kind === 'assistant_run' && e.runId) runIds.add(e.runId);
    }
    // A case that waited on a device (or came in by email) is about when it happened, not when it arrived
    const happened = parseJson<{ happenedAt?: string } | null>(row.queued_json, null)?.happenedAt;
    const at = happened && Number.isFinite(Date.parse(happened)) ? Date.parse(happened) : Date.parse(row.created_at);
    // The first failed request, on Halley's clock where the phone knew the offset (else the filing time)
    const firstFailed = events.find((e): e is Extract<HelpEvent, { kind: 'request' }> => e.kind === 'request' && (e.outcome !== 'ok' && e.outcome !== 'aborted'));
    const offset = [...events].reverse().find((e): e is Extract<HelpEvent, { kind: 'request' }> => e.kind === 'request' && e.clockOffsetMs !== undefined)?.clockOffsetMs ?? 0;
    const anchor = firstFailed && Math.abs(firstFailed.t + offset - at) < 6 * 60 * 60_000 ? Math.min(at, firstFailed.t + offset) : at;
    // This process's own lines are buffered for up to a quarter second: write them first, so the
    // failing request's line is found by its id, not missed and replaced by a time window (fix round 1)
    flushLogsSync();
    const writer = logFilesStatus();
    const found = await collectEvidence(
      resolveLogDir(this.ctx.config),
      {
        requestIds: [...requestIds],
        msgIds: [...msgIds],
        runIds: [...runIds],
        // Anchored on when it went wrong (the first failed request), not on the filing (fix round 3)
        window: { fromMs: anchor - EVIDENCE_WINDOW_MS, toMs: anchor + 60_000 },
        // An outage carries the outage: the server's own stop, restart and rehearsed-fault lines (fix round 3)
        ...(row.moment === 'most_broken' ? { lifecycle: { fromMs: anchor - EVIDENCE_WINDOW_MS, toMs: Math.max(at, anchor) + 10 * 60_000 } } : {}),
      },
      { now: this.ctx.clock.now(), writerStatus: writer ? [writer] : [] },
    );
    if (this.closed) return null;
    await this.files.writeServerEvidence(code, found);
    const summary: HelpServerEvidenceSummary = {
      matchedBy: found.matchedBy,
      lines: found.lines.length,
      errorCodes: [...new Set(found.lines.filter((l) => l.level === 'error' && l.code).map((l) => l.code!))].slice(0, 20),
      crashNotes: found.crashNotes.length,
      partial: found.partial.length > 0,
      collectedAt: this.store.nowIso(),
    };
    if (this.closed) return null;
    this.store.updateCase(row.id, { server_json: JSON.stringify(summary) });
    return summary;
  }

  /** Waits for evidence collection that is scheduled (tests and shutdown). */
  async flushEvidence(): Promise<void> {
    const codes = [...this.evidenceTimers.keys()];
    for (const code of codes) {
      clearTimeout(this.evidenceTimers.get(code)!);
      this.evidenceTimers.delete(code);
      await this.collectServerEvidence(code);
    }
  }

  close(): void {
    this.closed = true;
    this.issues.stop();
    for (const t of this.evidenceTimers.values()) clearTimeout(t);
    this.evidenceTimers.clear();
  }

  // ---------------------------------------------------------------------------------------------
  // Lenses and allowances
  // ---------------------------------------------------------------------------------------------

  lensDeps(): LensDeps {
    return { ctx: this.ctx, store: this.store, resetsAt: () => nextUtcMidnightIso(this.ctx.clock.now()) };
  }

  lens(name: Parameters<typeof runServerLens>[0], q: LensQuery) {
    return runServerLens(name, this.lensDeps(), q);
  }

  settings(): HelpSettings {
    const cap = Number(this.store.getSetting('daily_cap_usd'));
    return {
      helpDailyCapUsd: Number.isFinite(cap) && this.store.getSetting('daily_cap_usd') !== null ? cap : DEFAULT_HELP_DAILY_CAP_USD,
      developerName: this.store.getSetting('developer_name'),
      contacts: this.contacts(),
      model: this.store.getSetting('model'),
      modelInUse: helpModelLabel(this.helpModel()),
      repo: this.store.getSetting('repo'),
      repoInUse: this.issues.gh.repo,
      recorder: this.store.getSetting('recorder_off') !== '1',
      recorderServerOff: this.ctx.config.helpRecorderEnabled === false,
      // Decision 24: on unless an admin turned it off
      practiceCloseIssues: this.store.getSetting('practice_close_issues') !== '0',
    };
  }

  /** The flight recorder runs on devices: the server's switch and the admin's setting both allow it. */
  recorderEnabled(): boolean {
    return this.ctx.config.helpRecorderEnabled !== false && this.store.getSetting('recorder_off') !== '1';
  }

  /** The model Help's agent runs on now, or null (no provider key: the scripted brain only). */
  helpModel(): ModelRef | null {
    return resolveHelpModel(this.ctx, this.store.getSetting('model'));
  }

  updateSettings(next: HelpSettingsInput): HelpSettings {
    this.store.setSetting('daily_cap_usd', String(next.helpDailyCapUsd));
    this.store.setSetting('developer_name', next.developerName ? next.developerName : null);
    if (next.model !== undefined) {
      if (next.model) parseModelRef(next.model, this.ctx.modelConfigStore.getActive().modelProvider);
      this.store.setSetting('model', next.model ? next.model : null);
    }
    if (next.repo !== undefined) this.store.setSetting('repo', next.repo ? next.repo : null);
    if (next.recorder !== undefined) this.store.setSetting('recorder_off', next.recorder ? null : '1');
    if (next.practiceCloseIssues !== undefined) this.store.setSetting('practice_close_issues', next.practiceCloseIssues ? null : '0');
    if (next.contacts !== undefined) {
      const contacts = next.contacts.map((c) => HelpContactSchema.parse(c));
      this.store.setSetting('contacts', contacts.length > 0 ? JSON.stringify(contacts) : null);
    }
    return this.settings();
  }

  /** The people "Ask … now" hands a case to (decision 8: set by admins; none by default). */
  contacts(): HelpContact[] {
    const raw = parseJson<unknown[]>(this.store.getSetting('contacts'), []);
    return raw.flatMap((c) => {
      const parsed = HelpContactSchema.safeParse(c);
      return parsed.success ? [parsed.data] : [];
    });
  }

  /** The first contact's name, or null (cards then say "the office"). */
  contactName(): string | null {
    return this.contacts()[0]?.name ?? null;
  }

  /** "the developer", or the first name an admin set (decision 1). */
  developerName(): string {
    return this.settings().developerName || 'the developer';
  }

  private today(): string {
    return new Date(this.ctx.clock.now()).toISOString().slice(0, 10);
  }

  /** The person's assistant allowance and Help's own. */
  allowance(user: UserDto | null): HelpAllowance {
    const resetsAt = nextUtcMidnightIso(this.ctx.clock.now());
    const spend = user ? this.ctx.db.getSpendStatus(user.id) : null;
    const help = this.store.helpSpend(this.today());
    const cap = this.settings().helpDailyCapUsd;
    return {
      assistant: {
        capped: spend?.capped ?? false,
        spentTodayUsd: spend?.spentTodayUsd ?? 0,
        dailyCapUsd: (spend?.dailyCapUsd ?? 0) + (spend?.extraGrantedUsd ?? 0),
        resetsAt,
      },
      help: { capped: help.costUsd >= cap, spentTodayUsd: Number(help.costUsd.toFixed(4)), dailyCapUsd: cap, resetsAt },
    };
  }

  /** For the agent (a later slice): may Help spend `estimateUsd` more today? */
  canSpendHelpAllowance(estimateUsd = 0): boolean {
    return this.store.helpSpend(this.today()).costUsd + estimateUsd <= this.settings().helpDailyCapUsd;
  }

  /** For the agent (a later slice): records what one Help AI call cost. */
  recordHelpSpend(costUsd: number): void {
    this.store.addHelpSpend(this.today(), Math.max(0, costUsd));
  }

  // ---------------------------------------------------------------------------------------------
  // Views
  // ---------------------------------------------------------------------------------------------

  person(email: string | null): HelpPerson | null {
    if (!email) return null;
    const user = this.ctx.db.getUserByEmail(email);
    return { email, name: user?.name || email };
  }

  isMine(row: HelpCaseRecord, viewer: UserDto | null): boolean {
    const email = viewer?.email.toLowerCase();
    return Boolean(email && (row.person_email === email || row.filed_by_email === email));
  }

  canSee(row: HelpCaseRecord, viewer: UserDto | null): boolean {
    return Boolean(viewer && (isHelpEditorOrAdmin(viewer) || this.isMine(row, viewer)));
  }

  summaryOf(row: HelpCaseRecord): string {
    const goal = parseJson<HelpGoal | null>(row.goal_json, null);
    const situation = helpSituationTitle(row.situation);
    if (situation && row.situation !== 'general') return situation;
    if (goal?.words) return `Wanted to: ${goal.words}`.slice(0, 120);
    const firstLine = row.words?.split('\n').find((l) => l.trim())?.trim();
    if (firstLine) return firstLine.slice(0, 120);
    return situation ?? HELP_MOMENT_LABELS[row.moment];
  }

  toCase(row: HelpCaseRecord, viewer: UserDto | null): HelpCase {
    return {
      id: row.id,
      code: row.code,
      moment: row.moment,
      source: row.source,
      situation: row.situation,
      summary: this.summaryOf(row),
      stage: row.stage,
      stageLabel: HELP_STAGE_LABELS[row.stage] ?? row.stage,
      person: this.person(row.person_email),
      filedBy: this.person(row.filed_by_email),
      onBehalfOf: row.on_behalf_of,
      sessionId: row.session_id,
      sentByPerson: row.sent_by_person === 1,
      mine: this.isMine(row, viewer),
      ownProblem: Boolean(viewer && row.person_email === viewer.email.toLowerCase()),
      practice: Boolean(row.practice_json),
      askedPerson: row.asked_person_at ? { name: row.asked_person_name || 'the office', at: row.asked_person_at } : null,
      brain: row.brain === 'agent' || row.brain === 'scripted' || row.brain === 'mixed' ? row.brain : null,
      outcome: (HELP_OUTCOMES as readonly string[]).includes(row.outcome ?? '') ? (row.outcome as HelpCase['outcome']) : null,
      news: Boolean(row.news_at && (!row.seen_at || row.seen_at < row.news_at)),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  message(m: { id: string; author: string; body: string; created_at: string }): HelpCaseMessage {
    const isUser = m.author.startsWith('user:');
    return { id: m.id, authorKind: isUser ? 'user' : 'system', person: isUser ? this.person(m.author.slice(5)) : null, body: m.body, createdAt: m.created_at };
  }

  toDetail(row: HelpCaseRecord, viewer: UserDto | null): HelpCaseDetail {
    return {
      ...this.toCase(row, viewer),
      answers: parseJson<HelpAnswer[]>(row.answers_json, []),
      goal: parseJson<HelpGoal | null>(row.goal_json, null),
      subject: parseJson<HelpSubject | null>(row.subject_json, null),
      words: row.words,
      lights: parseJson<HelpLights | null>(row.lights_json, null),
      route: row.route,
      device: { events: row.device_events, trigger: row.device_trigger, recorder: parseJson<HelpRecorderStatus | null>(row.recorder_json, null) },
      server: parseJson<HelpServerEvidenceSummary | null>(row.server_json, null),
      thread: this.store.listMessages(row.id).map((m) => this.message(m)),
      goalState: this.goalState(row),
      repairs: this.repairs(row),
      lastCard: parseJson<HelpSeenCard | null>(row.last_card_json, null),
      clarify: parseJson<HelpClarify | null>(row.clarify_json, null),
      workaround: row.workaround,
      fingerprint: row.fingerprint,
      afterRecovery: row.after_recovery === 1,
      watch: parseJson<HelpCaseDetail['watch']>(row.watch_json, null),
      queued: (() => {
        const q = parseJson<{ happenedAt?: string; arrivedAt?: string; verdict?: string | null } | null>(row.queued_json, null);
        return q?.happenedAt && q.arrivedAt ? { happenedAt: q.happenedAt, arrivedAt: q.arrivedAt, verdict: q.verdict ?? null } : null;
      })(),
      claimed: row.claimed_email && !row.person_email ? this.person(row.claimed_email) : null,
      deviceStorage: deviceStorageLine(parseJson<HelpRecorderStatus | null>(row.recorder_json, null)),
      helpFailedAt: row.help_failed_at,
      outage: (() => {
        const o = row.outage_id ? this.outages.get(row.outage_id) : null;
        return o ? { id: o.id, from: o.from_at, to: o.to_at } : null;
      })(),
    };
  }

  listMine(viewer: UserDto): HelpCase[] {
    return this.store.listCasesFor(viewer.email).filter((r) => !practiceEnded(r)).map((r) => this.toCase(r, viewer));
  }

  listAll(viewer: UserDto): HelpCase[] {
    return this.store.listCases().filter((r) => !practiceEnded(r)).map((r) => this.toCase(r, viewer));
  }

  /**
   * "Where people get stuck": the quiet notes, plus the stuck moments still open (fix round 1: they
   * used to show only once their quiet spell was over, so the list said "None yet" beside them).
   */
  stuckNotes(): HelpStuckNote[] {
    const notes = this.store.listStuckNotes().map((n) => ({
      kind: n.kind,
      route: n.route || null,
      helpId: n.help_id || null,
      count: n.count,
      people: parseJson<string[]>(n.people_json, []).length,
      lastAt: n.last_at,
    }));
    const open = this.ctx.db
      .prepared("SELECT * FROM help_cases WHERE moment = 'stuck' AND outcome IS NULL AND issue_id IS NULL AND asked_person_at IS NULL AND source != 'migrated' ORDER BY updated_at DESC LIMIT 200")
      .all() as unknown as HelpCaseRecord[];
    for (const row of open) {
      const goal = this.goalState(row);
      const helpId = goal ? `goal.${goal.goalId}` : null;
      const route = row.route ?? null;
      const same = notes.find((n) => n.kind === 'hard_to_find' && n.route === route && n.helpId === helpId);
      if (same) {
        same.count++;
        if (row.updated_at > same.lastAt) same.lastAt = row.updated_at;
      } else notes.push({ kind: 'hard_to_find', route, helpId, count: 1, people: 1, lastAt: row.updated_at });
    }
    return notes.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
  }

  // ---------------------------------------------------------------------------------------------
  // Walking alongside: the goal card, memory, the known-problems shelf, a person, watching
  // ---------------------------------------------------------------------------------------------

  goalState(row: HelpCaseRecord): HelpGoalState | null {
    const g = parseJson<HelpGoalState | null>(row.goal_state_json, null);
    return g && isHelpGoalId(g.goalId) ? g : null;
  }

  /** Keeps the goal card on the case (so it resumes on any device), and the goal's confidence. */
  setGoal(row: HelpCaseRecord, state: HelpGoalState | null): HelpCaseRecord {
    if (!state) return this.store.updateCase(row.id, { goal_state_json: null });
    const goal: HelpGoal = { words: state.words, confirmed: state.confidence === 'confirmed' };
    return this.store.updateCase(row.id, { goal_state_json: JSON.stringify(state), goal_json: JSON.stringify(goal) });
  }

  /**
   * The person's paused goal (newest, not achieved, from the last 14 days), what they saved for
   * later, and what Help remembers to guess better. The memory is used quietly (decision 14).
   */
  me(user: UserDto): HelpMe {
    const rows = this.store.listCasesFor(user.email);
    const since = this.ctx.clock.now() - 14 * 24 * 60 * 60_000;
    let activeGoal: HelpMe['activeGoal'] = null;
    const goals = new Map<string, number>();
    const halfFinished = new Set<string>();
    const situations = new Map<string, number>();
    const watchLater: HelpMe['watchLater'] = [];
    const easierWays: HelpMe['easierWays'] = [];
    for (const row of rows) {
      const g = this.goalState(row);
      // Won't fix: "Here's an easier way", pinned to the goal card in the sheet
      const easier = row.outcome === 'wont_fix' && row.workaround ? easierWayText(row.workaround) : null;
      if (easier && easierWays.length < 10) easierWays.push({ code: row.code, goalId: g && isHelpGoalId(g.goalId) ? g.goalId : null, text: easier });
      if (g) {
        goals.set(g.goalId, (goals.get(g.goalId) ?? 0) + 1);
        if (!g.achievedAt) halfFinished.add(g.goalId);
        if (!activeGoal && g.paused && !g.achievedAt && Date.parse(row.updated_at) >= since) activeGoal = { code: row.code, state: g, easierWay: easier };
      }
      if (row.situation && row.situation !== 'general') situations.set(row.situation, (situations.get(row.situation) ?? 0) + 1);
      const w = parseJson<{ state?: string } | null>(row.watch_json, null);
      if (w?.state === 'later' && watchLater.length < 5 && !['fixed', 'fixed_live', 'told'].includes(row.stage)) watchLater.push({ code: row.code, situation: row.situation });
    }
    const top = <K extends string>(m: Map<K, number>) => [...m].sort((a, b) => b[1] - a[1]).slice(0, 10);
    return {
      activeGoal,
      watchLater,
      easierWays,
      unconfirmed: this.store
        .listClaimedBy(user.email)
        .slice(0, 10)
        .map((r) => ({ code: r.code as HelpMe['unconfirmed'][number]['code'], at: r.created_at, title: caseTitle(r) })),
      memory: {
        goals: top(goals).flatMap(([goalId, count]) => (isHelpGoalId(goalId) ? [{ goalId, count }] : [])),
        halfFinished: [...halfFinished].filter(isHelpGoalId).slice(0, 10),
        situations: top(situations).map(([situation, count]) => ({ situation, count })),
      },
      // Cases a helper opened for this person in the last two days that have no device trail yet
      attachTrail: rows
        .filter((r) => r.filed_by_email && r.filed_by_email !== user.email.toLowerCase() && r.device_events === 0 && this.ctx.clock.now() - Date.parse(r.created_at) < 2 * 86_400_000)
        .slice(0, 5)
        .map((r) => r.code as HelpMe['attachTrail'][number]),
    };
  }

  /** How many of the person's cases have something new for them (the badge on My help). */
  newsFor(user: UserDto): number {
    return this.store.listCasesFor(user.email).filter((r) => r.news_at && (!r.seen_at || r.seen_at < r.news_at)).length;
  }

  /**
   * The known-problems shelf: open cases sharing this fingerprint-lite (how many, and this case's
   * place among them: "you're the 5th"; never names), and closed ones like it with their fix note.
   */
  known(fingerprint: string | null, code: string | null, situation: string | null = null): HelpKnown {
    const closed = (r: HelpCaseRecord) => r.stage === 'fixed' || r.stage === 'fixed_live' || r.stage === 'told';
    const same = fingerprint ? this.store.listCasesByFingerprint(fingerprint) : [];
    const open = same.filter((r) => !closed(r));
    const at = code ? open.findIndex((r) => r.code === code) : -1;
    const fixedRows = [...same.filter(closed), ...(situation ? this.store.listCasesBySituation(situation).filter(closed) : [])];
    const seen = new Set<string>();
    const fixed = fixedRows
      .filter((r) => (seen.has(r.code) ? false : (seen.add(r.code), true)))
      .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
      .slice(0, 3)
      .map((r) => {
        const last = this.store.listMessages(r.id).at(-1);
        return { code: r.code, closedAt: r.updated_at, note: last ? last.body.slice(0, 300) : null };
      });
    // A problem is known once a second person has it (or it was fixed before)
    return { known: open.length >= 2 || fixed.length > 0, count: open.length, position: at >= 0 ? at + 1 : null, fixed };
  }

  /** "Ask Joy now": hands the case to the first contact (or "the office" when none is set). */
  askPerson(row: HelpCaseRecord, user: UserDto | null): HelpAskPersonResponse {
    const contact = this.contacts()[0] ?? null;
    const name = contact?.name ?? 'the office';
    this.store.updateCase(row.id, { asked_person_at: this.store.nowIso(), asked_person_name: name, sent_by_person: 1 });
    const who = user?.name || user?.email || 'Someone';
    this.store.addMessage(row.id, 'system', `${who} asked for a person. ${contact ? `${contact.name} has it.` : 'It is with the office.'}`);
    logger.info('help: a person was asked', { code: 'HELP_PERSON_ASKED', caseCode: row.code, named: Boolean(contact) });
    // Decision 35: it goes to them whatever the time; the device says honestly when they'll see it
    return { name, how: contact?.how ?? '', named: Boolean(contact), hours: contact?.hours || null };
  }

  /** "Try it while I watch": later, running (debug logging for the device's request ids for 2 minutes), done. */
  setWatch(row: HelpCaseRecord, state: 'later' | 'running' | 'done', prefix: string | null): HelpCaseRecord {
    const now = this.ctx.clock.now();
    const prev = parseJson<HelpCaseDetail['watch']>(row.watch_json, null);
    const p = prefix ?? prev?.prefix ?? null;
    if (state === 'running' && p) startWatch(row.code, p, now + HELP_WATCH_MS);
    if (state === 'done' && p) stopWatch(p);
    const watch: NonNullable<HelpCaseDetail['watch']> = {
      state,
      startedAt: state === 'running' ? new Date(now).toISOString() : (prev?.startedAt ?? null),
      until: state === 'running' ? new Date(now + HELP_WATCH_MS).toISOString() : (prev?.until ?? null),
      prefix: p,
    };
    if (state === 'running') logger.info('help: watching closely', { code: 'HELP_WATCH_STARTED', caseCode: row.code, prefix: p });
    return this.store.updateCase(row.id, { watch_json: JSON.stringify(watch) });
  }

  /** Admins: the server's lines for the case's watched request ids, as they arrive. */
  liveLines(row: HelpCaseRecord): HelpLiveLines {
    const watch = parseJson<HelpCaseDetail['watch']>(row.watch_json, null);
    const prefix = watch?.prefix;
    if (!prefix) return { watching: false, lines: [] };
    const since = watch.startedAt ?? row.created_at;
    const lines: HelpLiveLines['lines'] = [];
    for (const raw of recentLogLines()) {
      let l: { ts?: string; level?: string; code?: string; requestId?: string; msg?: string; method?: string; path?: string; status?: number };
      try {
        l = JSON.parse(raw);
      } catch (err) {
        ignore(err, 'help: a log line could not be read for the live view', {}, 'debug');
        continue;
      }
      if (!l.requestId?.startsWith(prefix) || (l.ts ?? '') < since) continue;
      const detail = l.method && l.path ? ` ${l.method} ${l.path}${l.status ? ` → ${l.status}` : ''}` : '';
      lines.push({ ts: l.ts ?? '', level: l.level ?? 'info', code: l.code ?? null, requestId: l.requestId, msg: `${l.msg ?? ''}${detail}`.slice(0, 300) });
    }
    return { watching: Boolean(watchOfCase(row.code, this.ctx.clock.now())), lines: lines.slice(-200) };
  }

  // ---- listening closer (admins) ----

  listens(): HelpListen[] {
    const raw = parseJson<unknown[]>(this.store.getSetting('listen'), []);
    const now = this.ctx.clock.now();
    const list = raw.flatMap((l) => {
      const parsed = HelpListenSchema.safeParse(l);
      return parsed.success && Date.parse(parsed.data.until) >= now ? [parsed.data] : [];
    });
    setListens(list);
    return list;
  }

  listen(kind: 'person' | 'draft', target: string, hours: number): HelpListen[] {
    const until = new Date(this.ctx.clock.now() + hours * 60 * 60_000).toISOString();
    const t = kind === 'person' ? target.toLowerCase() : target;
    const next = [...this.listens().filter((l) => !(l.kind === kind && l.target === t)), { kind, target: t, until }];
    this.store.setSetting('listen', JSON.stringify(next));
    logger.info('help: listening closer', { code: 'HELP_LISTEN_ON', kind, hours });
    return this.listens();
  }

  stopListening(kind: 'person' | 'draft', target: string): HelpListen[] {
    const t = kind === 'person' ? target.toLowerCase() : target;
    this.store.setSetting('listen', JSON.stringify(this.listens().filter((l) => !(l.kind === kind && l.target === t))));
    return this.listens();
  }

  /** Until when the device should capture in high detail for this person (or draft), or null. */
  highDetailUntil(user: UserDto | null, sessionId: string | null): string | null {
    if (activeListens(this.ctx.clock.now()).length === 0) return null;
    return listeningUntil({ email: user?.email ?? null, sessionId }, this.ctx.clock.now());
  }

  /** Helping someone: the goal's steps as lines to say, ticked from the person's live events. */
  async steps(row: HelpCaseRecord): Promise<HelpCaseSteps> {
    const goal = this.goalState(row);
    if (!goal) return { goal: null, steps: [], lastHeardAt: null };
    const lines = await this.files.readIntake(row.code);
    const events = lines.flatMap((l) => eventsOf(l.body));
    const progress = goalProgress(goal.goalId, events, goal.since, goal.step);
    const last = lines.filter((l) => eventsOf(l.body).length > 0).at(-1);
    return {
      goal,
      steps: HELP_GOALS[goal.goalId].steps.map((st, i) => ({ id: st.id, say: st.say, done: progress.done[i] ?? false })),
      lastHeardAt: last?.at ?? null,
    };
  }

  // ---- repairs ("Already tried") ----

  repairs(row: HelpCaseRecord): HelpRepairRecord[] {
    return parseJson<HelpRepairRecord[]>(row.repairs_json, []);
  }

  /** Adds or replaces (same repair, still running) a repair record on the case. */
  recordRepair(code: string, rec: HelpRepairRecord): HelpRepairRecord {
    const row = this.store.getCaseByCode(code);
    if (!row) return rec;
    const list = this.repairs(row).filter((r) => !(r.repair === rec.repair && r.outcome === 'running'));
    list.push(rec);
    this.store.updateCase(row.id, { repairs_json: JSON.stringify(list.slice(-20)) });
    return rec;
  }

  // ---------------------------------------------------------------------------------------------
  // Since last good, retention and the disk cap (decision 10)
  // ---------------------------------------------------------------------------------------------

  /**
   * "Since last good": when the case's failing step last worked for anyone, from the control
   * plane's access lines (same method and route template, a 2xx or 3xx answer, before the case).
   */
  async lastGood(f: CaseFile): Promise<string | null> {
    const failed = [...f.events].reverse().find((e): e is Extract<HelpEvent, { kind: 'request' }> => e.kind === 'request' && e.outcome !== 'ok' && e.outcome !== 'aborted');
    if (!failed) return null;
    const before = failed.serverTime ?? failed.t;
    const files = listLogFiles(resolveLogDir(this.ctx.config), 'control-plane').filter((x) => x.startedMs <= before).reverse().slice(0, 6);
    for (const file of files) {
      let text: string;
      try {
        text = await fs.readFile(file.path, 'utf8');
      } catch (err) {
        ignore(err, 'help: a log file could not be read for since-last-good', {}, 'debug');
        continue;
      }
      const lines = text.split('\n');
      for (let i = lines.length - 1; i >= 0; i--) {
        const l = lines[i]!;
        if (!l.includes(failed.method) || !l.includes('"status"')) continue;
        let rec: { ts?: string; method?: string; path?: string; status?: number };
        try {
          rec = JSON.parse(l) as typeof rec;
        } catch (err) {
          if (!(err instanceof SyntaxError)) throw err;
          continue;
        }
        if (!rec.ts || !rec.path || rec.method !== failed.method || typeof rec.status !== 'number') continue;
        if (Date.parse(rec.ts) >= before || rec.status >= 400) continue;
        if (routeTemplate(rec.path) === failed.route) return rec.ts;
      }
    }
    return null;
  }

  retentionSettings(): HelpRetention {
    const parsed = HelpRetentionSchema.safeParse(parseJson<unknown>(this.store.getSetting('retention'), {}));
    return parsed.success ? parsed.data : DEFAULT_HELP_RETENTION;
  }

  setRetention(next: Partial<HelpRetention>): HelpRetention {
    const merged = HelpRetentionSchema.parse({ ...this.retentionSettings(), ...next });
    this.store.setSetting('retention', JSON.stringify(merged));
    this.applyLogRetention();
    return merged;
  }

  private applyLogRetention(): void {
    const r = this.retentionSettings();
    setLogRetention({ maxAgeMs: r.logDays * 86_400_000, maxTotalBytes: r.logMb * 1024 * 1024 });
  }

  private helpDir(): string {
    return path.join(this.ctx.config.dataDir, 'help');
  }

  /** Help's disk use: case folders (with replays and attachments) and the logs. */
  async usage(): Promise<{ bytes: number; capBytes: number; cases: number; logsBytes: number; replaysBytes: number; logs: Array<{ component: string; files: number; bytes: number }> }> {
    let bytes = 0;
    let replaysBytes = 0;
    const codes = await this.files.listCodes();
    for (const code of codes) {
      const dir = this.files.dir(code);
      for (const name of await readdirSafe(dir)) {
        const st = await statSafe(path.join(dir, name));
        if (!st?.isFile()) continue;
        bytes += st.size;
        if (name.startsWith('replay')) replaysBytes += st.size;
      }
    }
    const files = listLogFiles(resolveLogDir(this.ctx.config));
    const logsBytes = files.reduce((n, x) => n + x.size, 0);
    const per = new Map<string, { component: string; files: number; bytes: number }>();
    for (const f of files) {
      const c = per.get(f.component) ?? { component: f.component, files: 0, bytes: 0 };
      c.files++;
      c.bytes += f.size;
      per.set(f.component, c);
    }
    return { bytes: bytes + logsBytes, capBytes: this.retentionSettings().helpCapMb * 1024 * 1024, cases: codes.length, logsBytes, replaysBytes, logs: [...per.values()] };
  }

  /**
   * Retention (decision 10): cases older than `caseDays` (kept while their issue is open) or
   * `caseDaysAfterClose` after their issue closed, replays older than `replayDays`; then the disk
   * cap: the oldest masked recordings (A) go first, then the oldest rebuilt screens (B), then the
   * oldest closed cases' attachments.
   */
  async retention(): Promise<{ deletedCases: number; evicted: number }> {
    const r = this.retentionSettings();
    const now = this.ctx.clock.now();
    const DAY = 86_400_000;
    let deletedCases = 0;
    let evicted = 0;
    for (const row of this.store.listAllCasesOldestFirst()) {
      const issue = this.issues.getIssue(row.issue_id);
      const open = issue && issue.state !== 'closed' && !issue.duplicate_of;
      const closedAt = issue && issue.state === 'closed' ? Date.parse(issue.updated_at) : null;
      const old = now - Date.parse(row.created_at) > r.caseDays * DAY;
      const afterClose = closedAt !== null && now - closedAt > r.caseDaysAfterClose * DAY;
      if (open || !(old || afterClose)) continue;
      await fs.rm(this.files.dir(row.code), { recursive: true, force: true });
      this.store.deleteCase(row.id);
      deletedCases++;
    }
    // Replays by age, then the cap: the masked recordings (A) first, then the rebuilt screens (B),
    // oldest first, then attachments of closed cases. The step strip (intake) and logs stay.
    const files: Array<{ code: string; path: string; size: number; mtimeMs: number; layer: 'a' | 'b' | null; closed: boolean }> = [];
    for (const code of await this.files.listCodes()) {
      const row = this.store.getCaseByCode(code);
      const closed = !row?.issue_id || this.issues.getIssue(row.issue_id)?.state === 'closed';
      const dir = this.files.dir(code);
      for (const name of await readdirSafe(dir)) {
        const p = path.join(dir, name);
        const st = await statSafe(p);
        if (!st?.isFile()) continue;
        const layer = name === REPLAY_FILES.a ? 'a' : name === REPLAY_FILES.b ? 'b' : null;
        if ((layer || name.startsWith('replay')) && now - st.mtimeMs > r.replayDays * DAY) {
          await fs.rm(p, { force: true });
          if (layer) this.replays.evicted(code, layer, SHED_WORDS.age(r.replayDays));
          evicted++;
          continue;
        }
        files.push({ code, path: p, size: st.size, mtimeMs: st.mtimeMs, layer, closed: closed && name.startsWith('attachment-') });
      }
    }
    const cap = r.helpCapMb * 1024 * 1024;
    const logsBytes = listLogFiles(resolveLogDir(this.ctx.config)).reduce((n, x) => n + x.size, 0);
    let total = files.reduce((n, x) => n + x.size, 0) + logsBytes;
    const oldest = (a: { mtimeMs: number }, b: { mtimeMs: number }) => a.mtimeMs - b.mtimeMs;
    const victims = [...files.filter((x) => x.layer === 'a').sort(oldest), ...files.filter((x) => x.layer === 'b').sort(oldest), ...files.filter((x) => x.closed).sort(oldest)];
    for (const v of victims) {
      if (total <= cap) break;
      await fs.rm(v.path, { force: true });
      if (v.layer) this.replays.evicted(v.code, v.layer, SHED_WORDS.capEvicted);
      total -= v.size;
      evicted++;
    }
    this.replays.forgetUsage();
    if (deletedCases + evicted > 0) logger.info('help: retention', { code: 'HELP_RETENTION', deletedCases, evicted });
    return { deletedCases, evicted };
  }

  // ---------------------------------------------------------------------------------------------
  // Clarifying by email
  // ---------------------------------------------------------------------------------------------

  /** A reply to the numbered questions ("1 2", "1, then 3"): each number answers the next question. */
  async emailAnswer(code: string, text: string, from: string | null): Promise<void> {
    const row = this.store.getCaseByCode(code);
    if (!row) return;
    const picks = parseNumberedAnswers(text, HELP_EMAIL_QUESTIONS.map((q) => q.choices.length));
    const at = this.ctx.clock.now();
    const answers: HelpAnswer[] = [];
    picks.forEach((n, i) => {
      const q = HELP_EMAIL_QUESTIONS[i];
      const choice = q && n !== null ? q.choices[n - 1] : undefined;
      if (q && choice) answers.push({ card: `email.${q.id}`, answer: choice.id, label: choice.label, at });
    });
    const goalChoice = answers.find((a) => a.card === 'email.what');
    await this.enrichCase(row, { answers, ...(goalChoice ? { goal: { words: goalChoice.label.toLowerCase(), confirmed: true } } : {}) } as EnrichBody, null);
    this.store.addMessage(row.id, `user:${(from ?? 'email').toLowerCase()}`, `By email: ${text.trim().slice(0, 4000)}`);
    logger.info('help: an emailed answer arrived', { code: 'HELP_EMAIL_ANSWER', caseCode: code, answered: answers.length });
  }
}

/** The numbered questions for someone who emailed in. */
export function emailQuestionsText(code: string, contact: string | null): string {
  const qs = HELP_EMAIL_QUESTIONS.map((q, i) => `${i + 1}. ${q.question}\n${q.choices.map((c, j) => `   Reply ${j + 1}: ${c.label}`).join('\n')}`).join('\n\n');
  return [
    "Thank you for telling us. You didn't break anything.",
    `To help us understand, please reply with one number for each question (for example "1 2"):`,
    qs,
    `Your reference is ${code}. ${contact ? `${contact} can also` : 'The office can also'} help if you'd rather talk.`,
  ].join('\n\n');
}

/** "1 2" → [1, 2]; "2" → [2]; numbers outside a question's choices are ignored. */
export function parseNumberedAnswers(text: string, sizes: number[]): Array<number | null> {
  const firstLines = text.split(/\r?\n/).filter((l) => l.trim() && !l.trim().startsWith('>')).slice(0, 3).join(' ');
  const nums = (firstLines.match(/\b\d\b/g) ?? []).map(Number);
  return sizes.map((size, i) => {
    const n = nums[i];
    return n !== undefined && n >= 1 && n <= size ? n : null;
  });
}
