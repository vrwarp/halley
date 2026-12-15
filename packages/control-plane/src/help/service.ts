/**
 * Halley Help on the server: case intake (file first, then the database), the server's evidence
 * for each case, the lenses behind the lights, the allowances, and the views of cases.
 *
 * Intake (owner decision 19) runs inside the control plane and always writes the case's intake
 * file before the database row. `recover()` (called at start) applies any intake step the database
 * never saw, so a crash between the two loses nothing.
 */
import path from 'node:path';
import {
  CreateHelpCaseRequestSchema,
  EnrichHelpCaseRequestSchema,
  HELP_MOMENT_LABELS,
  HELP_STAGE_LABELS,
  helpSituationTitle,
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
} from '@halley/shared';
import type { z } from 'zod';
import type { ControlPlaneContext } from '../control-plane-context.js';
import { resolveLogDir } from '../config.js';
import { isContributorUser } from '../db.js';
import { ignore, logFilesStatus, logger } from '../log.js';
import { CaseFiles, type IntakeLine } from './case-files.js';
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

export class HelpService {
  readonly store: HelpStore;
  readonly files: CaseFiles;
  private evidenceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private closed = false;

  constructor(private readonly ctx: ControlPlaneContext) {
    this.store = new HelpStore(ctx.db, ctx.clock, ctx.randomUUID);
    this.files = new CaseFiles(path.join(ctx.config.dataDir, 'help', 'cases'));
  }

  // ---------------------------------------------------------------------------------------------
  // Intake
  // ---------------------------------------------------------------------------------------------

  /**
   * Files a case: the intake file first, then the database. Filing a code that exists adds to it
   * (the device may send the same case twice); a code that belongs to someone else is a conflict.
   */
  async createCase(body: CreateBody, user: UserDto | null): Promise<HelpCaseRecord> {
    const existing = this.store.getCaseByCode(body.code);
    if (existing) {
      if (existing.person_email && existing.person_email !== user?.email.toLowerCase() && existing.filed_by_email !== user?.email.toLowerCase()) {
        throw new HelpCaseConflictError('That reference code belongs to another case.');
      }
      const { code: _code, source: _source, subject: _subject, sessionId: _s, route: _r, evidence, onBehalfOf: _o, inboundEmailId: _i, ...rest } = body;
      return this.enrichCase(existing, { ...rest, events: [...(evidence.frozenCase?.events ?? []), ...(evidence.snapshot?.events ?? [])] }, user);
    }
    const line = await this.files.append(body.code, { op: 'create', at: this.store.nowIso(), by: user?.email.toLowerCase() ?? null, body: body as unknown as Record<string, unknown> });
    const row = this.apply(body.code, line);
    logger.info('help: case filed', { code: 'HELP_CASE_FILED', caseCode: row.code, moment: row.moment, source: row.source });
    this.scheduleEvidence(row.code, 0);
    return row;
  }

  /** Adds answers, events, the goal, words or the lights to a case. */
  async enrichCase(row: HelpCaseRecord, body: EnrichBody, user: UserDto | null): Promise<HelpCaseRecord> {
    const line = await this.files.append(row.code, { op: 'enrich', at: this.store.nowIso(), by: user?.email.toLowerCase() ?? null, body: body as unknown as Record<string, unknown> });
    const next = this.apply(row.code, line);
    if ((body.events?.length ?? 0) > 0) this.scheduleEvidence(row.code, 2_000);
    return next;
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
      const filedForSomeone = Boolean(body.onBehalfOf || body.inboundEmailId);
      return this.store.insertCase({
        code,
        moment: body.moment,
        source: body.source,
        situation: body.situation ?? null,
        person_email: filedForSomeone ? null : line.by,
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
    const at = Date.parse(row.created_at);
    const writer = logFilesStatus();
    const found = await collectEvidence(
      resolveLogDir(this.ctx.config),
      { requestIds: [...requestIds], msgIds: [...msgIds], runIds: [...runIds], window: { fromMs: at - EVIDENCE_WINDOW_MS, toMs: at + 60_000 } },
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
    };
  }

  updateSettings(next: HelpSettings): HelpSettings {
    this.store.setSetting('daily_cap_usd', String(next.helpDailyCapUsd));
    this.store.setSetting('developer_name', next.developerName ? next.developerName : null);
    return this.settings();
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
    };
  }

  listMine(viewer: UserDto): HelpCase[] {
    return this.store.listCasesFor(viewer.email).map((r) => this.toCase(r, viewer));
  }

  listAll(viewer: UserDto): HelpCase[] {
    return this.store.listCases().map((r) => this.toCase(r, viewer));
  }

  stuckNotes(): HelpStuckNote[] {
    return this.store.listStuckNotes().map((n) => ({
      kind: n.kind,
      route: n.route || null,
      helpId: n.help_id || null,
      count: n.count,
      people: parseJson<string[]>(n.people_json, []).length,
      lastAt: n.last_at,
    }));
  }
}
