/**
 * Halley Help on the server: case intake (file first, then the database), the server's evidence
 * for each case, the lenses, Help's own AI allowance, and the views of cases.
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
  HELP_OUTCOMES,
  HELP_REPAIRS,
  HELP_SOURCES,
  helpSituationTitle,
  deviceStorageLine,
  HELP_SITUATIONS,
  makeReferenceCode,
  type HelpAnswer,
  type HelpCase,
  type HelpCaseDetail,
  type HelpEvent,
  type HelpPerson,
  type HelpRecorderStatus,
  type HelpServerEvidenceSummary,
  type HelpSettings,
  type UserDto,
  fingerprintKey,
  type HelpRepairRecord,
  type HelpSettingsInput,
} from '@halley/shared';
import type { z } from 'zod';
import { DEFAULT_HELP_THINKING_LEVEL, isThinkingLevel, parseModelRef, type ModelRef, type ThinkingLevel } from '@halley/shared';
import { helpModelLabel, resolveHelpModel } from './model.js';
import type { ControlPlaneContext } from '../control-plane-context.js';
import { resolveLogDir } from '../config.js';
import { isContributorUser } from '../db.js';
import { flushLogsSync, ignore, logFilesStatus, logger } from '../log.js';
import { listLogFiles } from '@halley/shared/log-files';
import { DEFAULT_HELP_DISK_CAP_MB, routeTemplate } from '@halley/shared';
import { HelpIssues } from './issues.js';
import { HelpReplays, SHED_WORDS, takeMediumOut } from './replay.js';
import type { HelpEmailSignal } from './email-intake.js';
import type { CaseFile } from './brief.js';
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

/** The case file could not be written: the server's disk is full. */
export class HelpDiskFullError extends Error {
  constructor() {
    super("Halley's server is out of space to save this right now. Please try again in a little while.");
  }
}


/** A case in a few plain words. */
function caseTitle(row: HelpCaseRecord): string {
  return helpSituationTitle(row.situation) ?? HELP_MOMENT_LABELS[row.moment];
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

/**
 * A case is "most broken / Halley unreachable" only on evidence that Halley did not answer (email,
 * or the device offline). A single failed request filed live, while Halley answered this very
 * filing, is an ordinary broken case on its route.
 */
export function unreachableOnEvidence(body: CreateBody): void {
  if (body.moment !== 'most_broken' || body.situation !== 'server_unreachable') return;
  // Only a failure the device saw answered (a 5xx came back): what a person picked themselves stays theirs
  if (body.evidence?.frozenCase?.trigger.kind !== 'http_5xx') return;
  if (body.source === 'email' || body.inboundEmailId) return;
  // The phone itself was offline when it failed: still not "Halley answered"
  const events = [...(body.evidence?.frozenCase?.events ?? []), ...(body.evidence?.snapshot?.events ?? [])];
  if (events.some((e) => e.kind === 'network' && !(e as { online?: boolean }).online)) return;
  (body as { moment: CreateBody['moment'] }).moment = 'broken';
}

export class HelpService {
  readonly store: HelpStore;
  readonly files: CaseFiles;
  /** GitHub: issues and the outbox (slice 4). */
  readonly issues: HelpIssues;
  /** Replays: the medium layers kept apart, shed first under pressure (slice 6). */
  readonly replays: HelpReplays;
  private evidenceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private closed = false;

  constructor(private readonly ctx: ControlPlaneContext) {
    this.store = new HelpStore(ctx.db, ctx.clock, ctx.randomUUID);
    this.files = new CaseFiles(path.join(ctx.config.dataDir, 'help', 'cases'));
    this.issues = new HelpIssues(ctx, this);
    this.replays = new HelpReplays(ctx, this);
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
      const email = user?.email.toLowerCase();
      if (existing.person_email && existing.person_email !== email && existing.filed_by_email !== email) {
        throw new HelpCaseConflictError('That reference code belongs to another case.');
      }
      // A code someone emailed in arrives later from its device: the case is theirs
      if (!existing.person_email && email && existing.source === 'email' && !existing.filed_by_email) this.store.updateCase(existing.id, { person_email: email });
      const { code: _code, source: _source, sessionId: _s, route: _r, evidence, onBehalfOf: _o, inboundEmailId: _i, forPerson: _p, ...rest } = body;
      return this.enrichCase(this.store.getCase(existing.id)!, { ...rest, events: [...(evidence.frozenCase?.events ?? []), ...(evidence.snapshot?.events ?? []), ...medium] }, user);
    }
    unreachableOnEvidence(body);
    const line = await this.appendIntake(body.code, { op: 'create', at: this.store.nowIso(), by: user?.email.toLowerCase() ?? null, body: body as unknown as Record<string, unknown> });
    const row = this.apply(body.code, line);
    this.keepReplay(row, medium);
    logger.info('help: case filed', { code: 'HELP_CASE_FILED', caseCode: row.code, moment: row.moment, source: row.source });
    this.scheduleEvidence(row.code, 0);
    return row;
  }

  /**
   * Email covers the app: an email saying Halley is broken becomes a help case (source `email`), with
   * the server's snapshot from when it came in. One carrying a code that Halley already has joins
   * that case; a code Halley doesn't have yet starts the case under that code, and the device's case
   * links up later.
   */
  async caseFromEmail(
    email: { id: string; fromAddress: string; fromName: string; subject: string; receivedAt: string; user: UserDto | null },
    text: string,
    signal: HelpEmailSignal,
  ): Promise<string> {
    const existing = signal.code ? this.store.getCaseByCode(signal.code) : null;
    const who = email.user?.name || email.fromName || email.fromAddress || 'someone';
    if (existing) {
      const words = `An email came in about this from ${who}:\n${text.slice(0, 4000)}`;
      this.store.updateCase(existing.id, { words: [existing.words, words].filter(Boolean).join('\n\n').slice(0, 5000), ...(existing.inbound_email_id ? {} : { inbound_email_id: email.id }) });
      logger.info('help: an email joined a help case', { code: 'HELP_EMAIL_JOINED', caseCode: existing.code });
      return existing.code;
    }
    const now = this.ctx.clock.now();
    let code = signal.code ?? '';
    for (let i = 0; !code && i < 20; i++) {
      const made = makeReferenceCode({ atMs: now, deviceId: 'EM' });
      if (!this.store.getCaseByCode(made)) code = made;
    }
    const situation = 'server_unreachable';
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
      },
      null,
    );
    logger.info('help: an email became a help case', { code: 'HELP_EMAIL_CASE', caseCode: row.code });
    return row.code;
  }

  /** Adds replies, events or words to a case. */
  async enrichCase(row: HelpCaseRecord, input: EnrichBody, user: UserDto | null): Promise<HelpCaseRecord> {
    const { body, medium } = takeMediumOut(input);
    const line = await this.appendIntake(row.code, { op: 'enrich', at: this.store.nowIso(), by: user?.email.toLowerCase() ?? null, body: body as unknown as Record<string, unknown> });
    const next = this.apply(row.code, line);
    this.keepReplay(next, medium);
    if ((body.events?.length ?? 0) > 0) this.scheduleEvidence(row.code, 2_000);
    return next;
  }

  /** Keeps the replay's medium layers that came with an intake step (in the background; never fails intake). */
  private keepReplay(row: HelpCaseRecord, medium: HelpEvent[]): void {
    if (medium.length === 0) return;
    void this.replays.accept(row, medium).catch((err) => ignore(err, 'help: a replay could not be kept', { caseCode: row.code }));
  }

  /**
   * Writes the intake step to the case file (decision 19: the file first). A full disk is its own
   * error, so the device can say so.
   */
  private async appendIntake(code: string, step: Omit<IntakeLine, 'v' | 'seq'>): Promise<IntakeLine> {
    try {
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
        answers_json: JSON.stringify(body.answers ?? []),
        words: body.words ?? null,
        device_trigger: frozen?.trigger.kind ?? null,
        device_events: unique.size,
        recorder_json: snapshot ? JSON.stringify(snapshot.status) : null,
        server_json: null,
        sent_by_person: body.sentByPerson ? 1 : 0,
        intake_seq: line.seq,
        created_at: line.at,
        fingerprint: frozen && frozen.trigger.kind !== 'manual' ? fingerprintKey(frozen.trigger) : null,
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
      words: body.words !== undefined ? body.words : existing.words,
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
    // The first failed request, on Halley's clock where the phone knew the offset (else the filing time)
    const firstFailed = events.find((e): e is Extract<HelpEvent, { kind: 'request' }> => e.kind === 'request' && (e.outcome !== 'ok' && e.outcome !== 'aborted'));
    const offset = [...events].reverse().find((e): e is Extract<HelpEvent, { kind: 'request' }> => e.kind === 'request' && e.clockOffsetMs !== undefined)?.clockOffsetMs ?? 0;
    const anchor = firstFailed && Math.abs(firstFailed.t + offset - at) < 6 * 60 * 60_000 ? firstFailed.t + offset : at;
    const lifecycle = { fromMs: anchor - EVIDENCE_WINDOW_MS, toMs: Math.max(at, anchor) + 10 * 60_000 };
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
        // Halley not answering: the server's own stop and restart lines (fix round 3)
        ...(row.moment === 'most_broken' ? { lifecycle } : {}),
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
    // Evidence that arrived after the issue opened can raise its cause: one confidence everywhere (fix round 4)
    if (row.issue_id) await this.issues.raiseCause(row.issue_id, code).catch((err) => ignore(err, 'help: the issue cause could not be raised', { caseCode: code }));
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
  // Lenses, settings and Help's allowance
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
      model: this.store.getSetting('model'),
      modelInUse: helpModelLabel(this.helpModel()),
      thinkingLevel: this.thinkingLevel(),
      repo: this.store.getSetting('repo'),
      repoInUse: this.issues.gh.repo,
      helpCapMb: this.diskCapMb(),
    };
  }


  /** The model Help's agent runs on now, or null (no provider key: Help shows its plain form). */
  helpModel(): ModelRef | null {
    return resolveHelpModel(this.ctx, this.store.getSetting('model'));
  }

  /** How much Help's agent thinks before it answers (an admin's choice, else the default). */
  thinkingLevel(): ThinkingLevel {
    const saved = this.store.getSetting('thinking_level');
    return saved && isThinkingLevel(saved) ? saved : DEFAULT_HELP_THINKING_LEVEL;
  }

  updateSettings(next: HelpSettingsInput): HelpSettings {
    this.store.setSetting('daily_cap_usd', String(next.helpDailyCapUsd));
    this.store.setSetting('developer_name', next.developerName ? next.developerName : null);
    if (next.model !== undefined) {
      if (next.model) parseModelRef(next.model, this.ctx.modelConfigStore.getActive().modelProvider);
      this.store.setSetting('model', next.model ? next.model : null);
    }
    if (next.thinkingLevel !== undefined) this.store.setSetting('thinking_level', next.thinkingLevel);
    if (next.repo !== undefined) this.store.setSetting('repo', next.repo ? next.repo : null);
    if (next.helpCapMb !== undefined) this.store.setSetting('disk_cap_mb', String(next.helpCapMb));
    return this.settings();
  }

  /** "the developer", or the first name an admin set (decision 1). */
  developerName(): string {
    return this.settings().developerName || 'the developer';
  }

  private today(): string {
    return new Date(this.ctx.clock.now()).toISOString().slice(0, 10);
  }

  /** May Help's agent spend `estimateUsd` more today? */
  canSpendHelpAllowance(estimateUsd = 0): boolean {
    return this.store.helpSpend(this.today()).costUsd + estimateUsd <= this.settings().helpDailyCapUsd;
  }

  /** Records what one Help AI call cost. */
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

  /** The case's title in Halley: its situation, else the person's own first words (typed in the form or in Type it instead). */
  summaryOf(row: HelpCaseRecord): string {
    const situation = helpSituationTitle(row.situation);
    if (situation && row.situation !== 'general') return situation;
    const typed = parseJson<HelpAnswer[]>(row.answers_json, []).find((a) => a.typed?.trim())?.typed;
    const firstLine = [row.words, typed].map((t) => t?.split('\n').find((l) => l.trim())?.trim()).find(Boolean);
    if (firstLine) return firstLine.slice(0, 120);
    return situation ?? HELP_MOMENT_LABELS[row.moment];
  }

  toCase(row: HelpCaseRecord, viewer: UserDto | null): HelpCase {
    const issue = this.issues.getIssue(row.issue_id);
    return {
      id: row.id,
      code: row.code,
      moment: row.moment,
      // Old rows may carry ways into Help that are gone: those read as none
      source: (HELP_SOURCES as readonly string[]).includes(row.source) ? (row.source as HelpCase['source']) : null,
      situation: row.situation,
      summary: this.summaryOf(row),
      person: this.person(row.person_email),
      filedBy: this.person(row.filed_by_email),
      onBehalfOf: row.on_behalf_of,
      sessionId: row.session_id,
      sentByPerson: row.sent_by_person === 1,
      mine: this.isMine(row, viewer),
      ownProblem: Boolean(viewer && row.person_email === viewer.email.toLowerCase()),
      // Old rows may carry outcomes that are gone (a stuck note, kept back): those read as none
      outcome: (HELP_OUTCOMES as readonly string[]).includes(row.outcome ?? '') ? (row.outcome as HelpCase['outcome']) : null,
      line: this.issues.line(row),
      issue: issue ? { number: issue.number, url: issue.url, state: issue.state } : null,
      news: Boolean(row.news_at && (!row.seen_at || row.seen_at < row.news_at)),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  toDetail(row: HelpCaseRecord, viewer: UserDto | null): HelpCaseDetail {
    return {
      ...this.toCase(row, viewer),
      answers: parseJson<HelpAnswer[]>(row.answers_json, []),
      words: row.words,
      route: row.route,
      device: { events: row.device_events, trigger: row.device_trigger, recorder: parseJson<HelpRecorderStatus | null>(row.recorder_json, null) },
      server: parseJson<HelpServerEvidenceSummary | null>(row.server_json, null),
      repairs: this.repairs(row),
      fingerprint: row.fingerprint,
      deviceStorage: deviceStorageLine(parseJson<HelpRecorderStatus | null>(row.recorder_json, null)),
    };
  }

  listMine(viewer: UserDto): HelpCase[] {
    return this.store.listCasesFor(viewer.email).map((r) => this.toCase(r, viewer));
  }

  listAll(viewer: UserDto): HelpCase[] {
    return this.store.listCases().map((r) => this.toCase(r, viewer));
  }

  /** How many of the person's cases have something new for them (the badge on My help). */
  newsFor(user: UserDto): number {
    return this.store.listCasesFor(user.email).filter((r) => r.news_at && (!r.seen_at || r.seen_at < r.news_at)).length;
  }

  // ---- repairs ("Already tried") ----

  /** The case's repairs (old rows may carry repairs that are gone: those are left out). */
  repairs(row: HelpCaseRecord): HelpRepairRecord[] {
    return parseJson<HelpRepairRecord[]>(row.repairs_json, []).filter((r) => (HELP_REPAIRS as readonly string[]).includes(r.repair));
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

  /** Decision 64: the one disk cap, a plain setting like the daily cap (fix round 5). */
  diskCapMb(): number {
    const mb = Number(this.store.getSetting('disk_cap_mb'));
    return Number.isInteger(mb) && mb >= 100 ? mb : DEFAULT_HELP_DISK_CAP_MB;
  }

  private helpDir(): string {
    return path.join(this.ctx.config.dataDir, 'help');
  }

  /** Help's disk use: case folders (with replays) and the logs. */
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
    return { bytes: bytes + logsBytes, capBytes: this.diskCapMb() * 1024 * 1024, cases: codes.length, logsBytes, replaysBytes, logs: [...per.values()] };
  }

  /**
   * Retention (decision 64): one disk cap, and over it the oldest data goes first: the masked
   * recordings (A), then the rebuilt screens (B), then whole cases
   * whose issue isn't open, oldest first. Logs keep their own limits (`HALLEY_LOG_*`) and count
   * toward the cap; the step strip of a case that stays is kept.
   */
  async retention(): Promise<{ deletedCases: number; evicted: number }> {
    let deletedCases = 0;
    let evicted = 0;
    const files: Array<{ code: string; path: string; size: number; mtimeMs: number; layer: 'a' | 'b' | null }> = [];
    const caseBytes = new Map<string, number>();
    for (const code of await this.files.listCodes()) {
      const dir = this.files.dir(code);
      for (const name of await readdirSafe(dir)) {
        const p = path.join(dir, name);
        const st = await statSafe(p);
        if (!st?.isFile()) continue;
        const layer = name === REPLAY_FILES.a ? 'a' : name === REPLAY_FILES.b ? 'b' : null;
        files.push({ code, path: p, size: st.size, mtimeMs: st.mtimeMs, layer });
        caseBytes.set(code, (caseBytes.get(code) ?? 0) + st.size);
      }
    }
    const cap = this.diskCapMb() * 1024 * 1024;
    const logsBytes = listLogFiles(resolveLogDir(this.ctx.config)).reduce((n, x) => n + x.size, 0);
    let total = files.reduce((n, x) => n + x.size, 0) + logsBytes;
    const oldest = (a: { mtimeMs: number }, b: { mtimeMs: number }) => a.mtimeMs - b.mtimeMs;
    const victims = [...files.filter((x) => x.layer === 'a').sort(oldest), ...files.filter((x) => x.layer === 'b').sort(oldest)];
    for (const v of victims) {
      if (total <= cap) break;
      await fs.rm(v.path, { force: true });
      if (v.layer) this.replays.evicted(v.code, v.layer, SHED_WORDS.capEvicted);
      total -= v.size;
      caseBytes.set(v.code, (caseBytes.get(v.code) ?? 0) - v.size);
      evicted++;
    }
    // Still over because of the cases themselves: whole cases go, oldest first, except while their
    // issue is open. Logs alone over the cap are the logs' own limits to mend, never a reason to
    // delete every case.
    for (const row of this.store.listAllCasesOldestFirst()) {
      if (total <= cap || logsBytes >= cap) break;
      const issue = this.issues.getIssue(row.issue_id);
      if (issue && issue.state !== 'closed') continue;
      await fs.rm(this.files.dir(row.code), { recursive: true, force: true });
      this.store.deleteCase(row.id);
      total -= caseBytes.get(row.code) ?? 0;
      deletedCases++;
    }
    this.replays.forgetUsage();
    if (deletedCases + evicted > 0) logger.info('help: retention', { code: 'HELP_RETENTION', deletedCases, evicted });
    return { deletedCases, evicted };
  }
}
