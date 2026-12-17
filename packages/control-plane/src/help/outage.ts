/**
 * Outages (concept §7, decision 18: no watchdog). Halley learns it was down from the reports people
 * left while it was away: the cases that waited in phones' waiting trays arrive after recovery, and
 * fold into **one outage** (and one outage issue) before any AI work.
 *
 * - The window starts at the phones' first failed request (on Halley's clock: the device's time
 *   corrected by its clock offset); an office-log or email time is someone's estimate: such a report
 *   joins an outage the phones reported, never starts one and never moves its times (fix round 6). It ends at the first control-plane start after that
 *   (the restart counter), or, without a restart, when the first queued case arrived.
 * - Every case of an outage shares one fingerprint (`outage:<id>`), so the first opens the issue and
 *   the rest fold in as +1s: one brief per fold.
 * - The outage issue carries the server snapshot **taken after recovery** (labelled as such), the
 *   restart counts and the outbox's history in the window.
 * - Once no new queued case has arrived for a while, everyone affected gets one message in Halley
 *   ("Halley was down from 9:10 to 9:40. Halley is working again. Thank you for telling us."), and
 *   the same words wait on Joy's board, drafted for her. It is their ending (decision 81), never
 *   decision 72's "changed Halley": nobody did. A real outage's issue then comments and closes as not
 *   planned, as "answering again" does (decision 88).
 */
import crypto from 'node:crypto';
import { outageMessage, verdictIsOutage, type HelpOutage, type HelpVerdict } from '@halley/shared';
import { readRestartRecord, restartsBetween } from '@halley/shared/log-files';
import { resolveLogDir } from '../config.js';
import type { ControlPlaneContext } from '../control-plane-context.js';
import { ignore, logger } from '../log.js';
import { practiceAt } from './practice.js';
import { collectEvidence, isPracticeLine, withoutRealStops } from './evidence.js';
import type { HelpService } from './service.js';
import { parseJson, type HelpCaseRecord } from './store.js';

/** A queued case this close to an open outage (before its start, or after its last case) joins it. */
export const OUTAGE_JOIN_MS = 30 * 60_000;
/** How far an outage's evidence reaches past its window: the server's stop just before the phones failed. */
export const OUTAGE_EVIDENCE_MARGIN_MS = 15_000;

/**
 * The outage's evidence window (fix round 5: a minute either side listed earlier rehearsals' lines).
 * A rehearsal starts at its own switch (the real stop's announcement, the switch going on), never
 * earlier, so another rehearsal's lines are never listed; otherwise a few seconds either side.
 */
export function outageEvidenceWindow(o: Pick<HelpOutageRecord, 'from_at' | 'to_at' | 'last_case_at' | 'practice_json'>): { fromMs: number; toMs: number } {
  const from = Date.parse(o.from_at);
  const to = Date.parse(o.to_at ?? o.last_case_at);
  const since = Date.parse(parseJson<{ since?: string | null } | null>(o.practice_json ?? null, null)?.since ?? '');
  const start = Number.isFinite(since) && since <= from ? Math.max(since - 1_000, from - 2 * 60_000) : from - OUTAGE_EVIDENCE_MARGIN_MS;
  return { fromMs: start, toMs: to + OUTAGE_EVIDENCE_MARGIN_MS };
}

/** Reports whose time is someone's estimate: they join an outage, never start one or move its window. */
export const ESTIMATED_SOURCES: ReadonlySet<string> = new Set<string>(['email', 'office_log']);

/** An outage settles (and everyone is told) once no queued case has arrived for this long. */
export const OUTAGE_SETTLE_MS = 10 * 60_000;

export interface HelpOutageRecord {
  id: string;
  from_at: string;
  to_at: string | null;
  state: 'open' | 'told';
  issue_id: string | null;
  case_codes_json: string;
  message: string | null;
  snapshot_json: string | null;
  told_at: string | null;
  last_case_at: string;
  created_at: string;
  updated_at: string;
  /** A rehearsal: the practice state it happened under. */
  practice_json?: string | null;
}

/** What the outage issue carries (exportable: times, counts and codes only). */
export interface OutageSnapshot {
  takenAt: string;
  from: string;
  to: string | null;
  restarts: Record<string, number>;
  lines: number;
  errorCodes: string[];
  crashNotes: number;
  partial: boolean;
  outbox: Array<{ kind: string; state: string; attempts: number; reason: string | null }>;
}

interface Queued {
  happenedAt: string;
  arrivedAt: string;
  verdict: string | null;
  /** The phone's first failed request, on Halley's clock (evidence); null for an estimate (fix round 4). */
  failedAt?: string | null;
}

export class HelpOutages {
  constructor(
    private readonly ctx: ControlPlaneContext,
    private readonly help: HelpService,
  ) {}

  private iso(ms = this.ctx.clock.now()): string {
    return new Date(ms).toISOString();
  }

  get(id: string | null): HelpOutageRecord | null {
    if (!id) return null;
    return (this.ctx.db.prepared('SELECT * FROM help_outages WHERE id = ?').get(id) as HelpOutageRecord | undefined) ?? null;
  }

  list(limit = 10): HelpOutageRecord[] {
    return this.ctx.db.prepared('SELECT * FROM help_outages ORDER BY from_at DESC LIMIT ?').all(limit) as unknown as HelpOutageRecord[];
  }

  private update(id: string, patch: Partial<HelpOutageRecord>): HelpOutageRecord {
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
    entries.push(['updated_at', this.iso()]);
    this.ctx.db.prepared(`UPDATE help_outages SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...entries.map(([, v]) => v as string | null), id);
    return this.get(id)!;
  }

  /** True when a queued case says Halley's server was the problem (not the phone, not a stuck moment). */
  static isOutageCase(row: HelpCaseRecord): boolean {
    const q = parseJson<Queued | null>(row.queued_json, null);
    if (!q) return false;
    if (q.verdict) return verdictIsOutage(q.verdict as HelpVerdict);
    return row.moment === 'most_broken';
  }

  /**
   * A queued case arrived: it joins the open outage it belongs to (or starts one). Runs at intake,
   * before anything is sent anywhere, so the whole storm folds before any AI work.
   */
  noteQueued(row: HelpCaseRecord): HelpOutageRecord | null {
    if (!HelpOutages.isOutageCase(row) || row.outage_id) return null;
    const q = parseJson<Queued>(row.queued_json, { happenedAt: row.created_at, arrivedAt: row.created_at, verdict: null });
    const happened = Date.parse(q.failedAt ?? q.happenedAt);
    const arrived = Date.parse(q.arrivedAt);
    const open = this.openNear(happened, Boolean(row.practice_json));
    const now = this.iso();
    let outage: HelpOutageRecord;
    // An email or an office-log entry can join an outage people's devices reported, but never starts
    // one by itself: its time is someone's estimate (fix round 6: Margaret's lone entry became an outage)
    if (!open && ESTIMATED_SOURCES.has(row.source)) return null;
    if (open) {
      const codes = [...parseJson<string[]>(open.case_codes_json, []), row.code];
      // The window from evidence: the phones' first failure; estimates only when no phone saw one
      const members = [...this.help.store.listCasesByOutage(open.id), row]
        .filter((r) => !ESTIMATED_SOURCES.has(r.source))
        .map((r) => parseJson<Queued | null>(r.queued_json, null))
        .filter((m): m is Queued => m !== null);
      // (an outage always has the device report that started it; its own times stand otherwise)
      if (members.length === 0) members.push({ happenedAt: open.from_at, arrivedAt: open.to_at ?? open.last_case_at, verdict: null });
      const seen = members.flatMap((m) => (m.failedAt ? [Date.parse(m.failedAt)] : []));
      const from = seen.length > 0 ? Math.min(...seen) : Math.min(...members.map((m) => Date.parse(m.happenedAt)));
      const firstArrival = Math.min(...members.map((m) => Date.parse(m.arrivedAt)));
      outage = this.update(open.id, { from_at: this.iso(from), to_at: this.recoveredAt(from, firstArrival), case_codes_json: JSON.stringify(codes), last_case_at: now });
    } else {
      const id = crypto.randomUUID();
      this.ctx.db
        .prepared('INSERT INTO help_outages (id, from_at, to_at, state, case_codes_json, last_case_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, this.iso(happened), this.recoveredAt(happened, arrived), 'open', JSON.stringify([row.code]), now, now, now);
      outage = this.get(id)!;
      logger.info('help: an outage is known from the reports people left', { code: 'HELP_OUTAGE_OPENED', outageId: id });
    }
    // A rehearsal's reports make a rehearsal outage (fix round 1)
    if (row.practice_json && !outage.practice_json) outage = this.update(outage.id, { practice_json: row.practice_json });
    this.help.store.updateCase(row.id, {
      outage_id: outage.id,
      moment: 'most_broken',
      ...(row.situation === null || row.situation === 'general' ? { situation: 'server_unreachable' } : {}),
    });
    return outage;
  }

  /**
   * The open outage around this moment, of the same kind: a real report never joins a rehearsal's
   * outage and a rehearsal's report never joins a real one (fix round 5: a report Joy logged before a
   * rehearsal was told "practice run" and blamed on the rehearsal's 502).
   */
  private openNear(atMs: number, practice: boolean): HelpOutageRecord | undefined {
    return (this.ctx.db.prepared("SELECT * FROM help_outages WHERE state = 'open' ORDER BY from_at DESC").all() as unknown as HelpOutageRecord[]).find(
      (o) => Boolean(o.practice_json) === practice && atMs >= Date.parse(o.from_at) - OUTAGE_JOIN_MS && atMs <= Date.parse(o.to_at ?? o.last_case_at) + OUTAGE_JOIN_MS,
    );
  }

  /** Whether an outage of this kind is open around this moment (evidence that Halley was away; fix round 3). */
  openAround(atMs: number, practice: boolean): boolean {
    return this.openNear(atMs, practice) !== undefined;
  }

  /**
   * A most-broken case filed straight away (not from the waiting tray: the error card once Halley
   * answered, the /help form) during an open outage joins it, so one outage makes one issue (fix
   * round 1, blackout review). It never starts an outage by itself.
   */
  noteLive(row: HelpCaseRecord): HelpOutageRecord | null {
    if (row.queued_json || row.outage_id || row.moment !== 'most_broken' || row.source === 'email') return null;
    const open = this.openNear(Date.parse(row.created_at), Boolean(row.practice_json));
    if (!open) return null;
    const outage = this.update(open.id, { case_codes_json: JSON.stringify([...parseJson<string[]>(open.case_codes_json, []), row.code]), last_case_at: this.iso() });
    this.help.store.updateCase(row.id, { outage_id: outage.id, ...(row.situation === null || row.situation === 'general' ? { situation: 'server_unreachable' } : {}) });
    return outage;
  }

  /** When Halley was back: the first control-plane start after `from` (the restart counter), else the first arrival. */
  private recoveredAt(fromMs: number, firstArrivalMs: number): string {
    try {
      const rec = readRestartRecord(resolveLogDir(this.ctx.config), 'control-plane');
      const start = rec?.starts.map((s) => Date.parse(s)).find((t) => t > fromMs && t <= firstArrivalMs);
      // A real stop's process starts at once and waits the stop out before it answers (fix round 7:
      // "about a minute" for a two-minute stop): Halley was back when the stop ended
      const stop = start ? practiceAt(start) : null;
      if (start && stop?.state === 'real_stop') return this.iso(Math.min(Math.max(start, Date.parse(stop.until)), firstArrivalMs));
      if (start) return this.iso(start);
    } catch (err) {
      ignore(err, 'help: the restart record could not be read for the outage window');
    }
    return this.iso(firstArrivalMs);
  }

  /** The snapshot taken after recovery: restarts, error codes and crash notes in the window, and the outbox's history. */
  async snapshot(o: HelpOutageRecord): Promise<OutageSnapshot> {
    const { fromMs: from, toMs: to } = outageEvidenceWindow(o);
    const dir = resolveLogDir(this.ctx.config);
    const restarts: Record<string, number> = {};
    for (const component of ['control-plane', 'supervisor'] as const) {
      try {
        const rec = readRestartRecord(dir, component);
        restarts[component] = restartsBetween(rec && !o.practice_json ? withoutRealStops(rec) : rec, from, to);
      } catch (err) {
        ignore(err, 'help: restart counts for the outage', { component });
        restarts[component] = 0;
      }
    }
    // Only the outage's own window (fix round 3: not every earlier rehearsal's codes)
    const found = await collectEvidence(dir, { window: { fromMs: from, toMs: to } }, { now: this.ctx.clock.now() }).catch((err) => {
      ignore(err, 'help: the outage snapshot could not read the logs');
      return null;
    });
    const outbox = (this.ctx.db
      .prepared('SELECT kind, state, attempts, last_error FROM help_outbox WHERE created_at >= ? AND created_at <= ? ORDER BY created_at ASC LIMIT 20')
      .all(this.iso(from), this.iso(this.ctx.clock.now())) as Array<{ kind: string; state: string; attempts: number; last_error: string | null }>).map((r) => ({
      kind: r.kind,
      state: r.state,
      attempts: r.attempts,
      reason: r.last_error ? (/GitHub said (\d{3})/.exec(r.last_error)?.[1] ? `github_${/GitHub said (\d{3})/.exec(r.last_error)![1]}` : 'no_answer') : null,
    }));
    const snap: OutageSnapshot = {
      takenAt: this.iso(),
      from: o.from_at,
      to: o.to_at,
      restarts,
      lines: found?.lines.length ?? 0,
      // Codes of every line that shows trouble in the window (a full disk logs HELP_DISK_FULL), not only errors
      // (a real outage never names a rehearsal's codes; its lines stay counted above)
      errorCodes: [...new Set((found?.lines ?? []).filter((l) => (l.level === 'error' || l.level === 'fatal' || l.level === 'warn') && l.code && l.code !== 'HTTP_REQUEST' && (o.practice_json || !isPracticeLine(l.code))).map((l) => l.code!))].slice(0, 20),
      crashNotes: found?.crashNotes.length ?? 0,
      partial: (found?.partial.length ?? 0) > 0 || !found,
      outbox,
    };
    this.update(o.id, { snapshot_json: JSON.stringify(snap) });
    return snap;
  }

  /** People affected (one message each), by the cases' people. */
  private peopleOf(o: HelpOutageRecord): HelpCaseRecord[] {
    const latest = new Map<string, HelpCaseRecord>();
    for (const row of this.help.store.listCasesByOutage(o.id)) {
      const who = row.person_email ?? row.filed_by_email ?? `case:${row.code}`;
      latest.set(who, row);
    }
    return [...latest.values()];
  }

  /** Outages that have settled (no new queued case for a while): one message to everyone affected, and Joy's draft. */
  settle(force = false): number {
    const before = this.ctx.clock.now() - (force ? 0 : Number(process.env.HALLEY_HELP_OUTAGE_SETTLE_MS) || OUTAGE_SETTLE_MS);
    let told = 0;
    for (const o of this.ctx.db.prepared("SELECT * FROM help_outages WHERE state = 'open'").all() as unknown as HelpOutageRecord[]) {
      if (Date.parse(o.last_case_at) > before) continue;
      const message = this.messageOf(o);
      for (const row of this.peopleOf(o)) {
        this.help.store.addMessage(row.id, 'system', message);
        // They were told it works again: their tracker ends on these words (never for a rehearsal)
        this.help.store.updateCase(row.id, { news_at: this.iso(), ...(o.practice_json ? {} : { stage: 'told' as const }) });
      }
      this.update(o.id, { state: 'told', message, told_at: this.iso() });
      // Decision 88: a real outage's issue says so and closes by itself (a rehearsal's closes as completed)
      if (o.issue_id && !o.practice_json) this.help.issues.outageOver(o.issue_id, message);
      logger.info('help: everyone affected by an outage was told', { code: 'HELP_OUTAGE_TOLD', outageId: o.id });
      told++;
    }
    return told;
  }

  /** The one message (a rehearsal is never "fixed"). */
  messageOf(o: HelpOutageRecord): string {
    return o.message ?? outageMessage(o.from_at, o.to_at ?? o.last_case_at, undefined, { practice: Boolean(o.practice_json), developer: this.help.developerName() });
  }

  /** Decision 81: a told case of a told outage ends on the outage's own words, not decision 72's. */
  endingOf(row: HelpCaseRecord): string | null {
    if (row.stage !== 'told' || !row.outage_id) return null;
    const o = this.get(row.outage_id);
    return o?.state === 'told' ? o.message : null;
  }

  view(o: HelpOutageRecord): HelpOutage {
    const codes = parseJson<string[]>(o.case_codes_json, []);
    const people = this.peopleOf(o);
    return {
      id: o.id,
      from: o.from_at,
      to: o.to_at,
      cases: codes.length,
      people: people.length,
      issueId: o.issue_id,
      message: this.messageOf(o),
      toldAt: o.told_at,
      // Who it goes to, by name (office-log callers too), for Joy to tell the ones she speaks to
      who: people.map((r) => this.help.person(r.person_email)?.name ?? r.on_behalf_of ?? 'Someone not signed in'),
      practice: Boolean(o.practice_json),
    };
  }

  /** Remembers the outage's issue (the first case opened it; the rest fold in). */
  setIssue(id: string, issueId: string): void {
    const o = this.get(id);
    if (o && !o.issue_id) this.update(id, { issue_id: issueId });
  }
}
