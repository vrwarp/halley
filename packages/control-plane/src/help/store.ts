/**
 * Typed access to Halley Help's tables (migration 18, `help/schema.ts`). No behaviour here: the
 * service and the routes decide.
 */
import crypto from 'node:crypto';
import type { HelpMoment, HelpSource, HelpStage, HelpStruggleKind } from '@halley/shared';
import type { Clock } from '../clock.js';
import type { ControlPlaneDb } from '../db.js';
import { ignore } from '../log.js';

export interface HelpCaseRecord {
  id: string;
  code: string;
  moment: HelpMoment;
  source: HelpSource;
  situation: string | null;
  stage: HelpStage;
  person_email: string | null;
  filed_by_email: string | null;
  on_behalf_of: string | null;
  inbound_email_id: string | null;
  session_id: string | null;
  route: string | null;
  subject_json: string | null;
  goal_json: string | null;
  answers_json: string;
  words: string | null;
  lights_json: string | null;
  device_trigger: string | null;
  device_events: number;
  recorder_json: string | null;
  server_json: string | null;
  sent_by_person: number;
  intake_seq: number;
  created_at: string;
  updated_at: string;
  // migration 19
  fingerprint: string | null;
  goal_state_json: string | null;
  repairs_json: string;
  asked_person_at: string | null;
  asked_person_name: string | null;
  last_card_json: string | null;
  brain: string | null;
  after_recovery: number;
  clarify_json: string | null;
  workaround: string | null;
  watch_json: string | null;
  // migration 20
  issue_id: string | null;
  outcome: string | null;
  sent_at: string | null;
  told_at: string | null;
  still_asked_at: string | null;
  still_answer: string | null;
  heartbeat_at: string | null;
  same_as: string | null;
  attachments_json: string;
  confirmed_at: string | null;
  news_at: string | null;
  seen_at: string | null;
  // migration 21
  queued_json: string | null;
  tray_ids_json: string;
  claimed_email: string | null;
  help_failed_at: string | null;
  outage_id: string | null;
  /** What the case's replay keeps (migration 22): `ReplayKept`. */
  replay_json?: string | null;
  /** A rehearsal: the practice state when it was filed (`{ state, by, since, until }`). */
  practice_json?: string | null;
  /** What the export gate held back from GitHub for this case (`[{ field, reason }]`). */
  held_json?: string | null;
}

export interface HelpMessageRecord {
  id: string;
  seq: number;
  case_id: string;
  /** `user:<email>` or `system`. */
  author: string;
  body: string;
  created_at: string;
}

export interface HelpStuckNoteRecord {
  kind: HelpStruggleKind;
  route: string;
  help_id: string;
  count: number;
  people_json: string;
  last_at: string;
}

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    ignore(err, 'help: stored JSON could not be read', { length: raw.length });
    return fallback;
  }
}

type CasePatch = Partial<Omit<HelpCaseRecord, 'id' | 'code' | 'created_at' | 'updated_at'>>;

type V19Columns =
  | 'fingerprint'
  | 'goal_state_json'
  | 'repairs_json'
  | 'asked_person_at'
  | 'asked_person_name'
  | 'last_card_json'
  | 'brain'
  | 'after_recovery'
  | 'clarify_json'
  | 'workaround'
  | 'watch_json'
  | 'issue_id'
  | 'outcome'
  | 'sent_at'
  | 'told_at'
  | 'still_asked_at'
  | 'still_answer'
  | 'heartbeat_at'
  | 'same_as'
  | 'attachments_json'
  | 'confirmed_at'
  | 'news_at'
  | 'seen_at'
  | 'queued_json'
  | 'tray_ids_json'
  | 'claimed_email'
  | 'help_failed_at'
  | 'outage_id';

export class HelpStore {
  constructor(
    private readonly db: ControlPlaneDb,
    private readonly clock: Clock,
    private readonly randomUUID: () => string,
  ) {}

  nowIso(): string {
    return new Date(this.clock.now()).toISOString();
  }

  // ---- cases ----

  insertCase(
    row: Omit<HelpCaseRecord, 'id' | 'updated_at' | 'stage' | V19Columns> & Partial<Pick<HelpCaseRecord, V19Columns>> & { id?: string; stage?: HelpStage },
  ): HelpCaseRecord {
    const id = row.id ?? this.randomUUID();
    const cols: Record<string, string | number | null> = {
      id,
      code: row.code,
      moment: row.moment,
      source: row.source,
      situation: row.situation,
      stage: row.stage ?? 'received',
      person_email: row.person_email?.toLowerCase() ?? null,
      filed_by_email: row.filed_by_email?.toLowerCase() ?? null,
      on_behalf_of: row.on_behalf_of,
      inbound_email_id: row.inbound_email_id,
      session_id: row.session_id,
      route: row.route,
      subject_json: row.subject_json,
      goal_json: row.goal_json,
      answers_json: row.answers_json,
      words: row.words,
      lights_json: row.lights_json,
      device_trigger: row.device_trigger,
      device_events: row.device_events,
      recorder_json: row.recorder_json,
      server_json: row.server_json,
      sent_by_person: row.sent_by_person,
      intake_seq: row.intake_seq,
      created_at: row.created_at,
      updated_at: this.nowIso(),
      fingerprint: row.fingerprint ?? null,
      goal_state_json: row.goal_state_json ?? null,
      brain: row.brain ?? null,
      after_recovery: row.after_recovery ?? 0,
      last_card_json: row.last_card_json ?? null,
      queued_json: row.queued_json ?? null,
      tray_ids_json: row.tray_ids_json ?? '[]',
      claimed_email: row.claimed_email?.toLowerCase() ?? null,
      practice_json: row.practice_json ?? null,
    };
    const keys = Object.keys(cols);
    this.db
      .prepared(`INSERT INTO help_cases (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`)
      .run(...keys.map((k) => cols[k]!));
    return this.getCase(id)!;
  }

  updateCase(id: string, patch: CasePatch): HelpCaseRecord {
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
    entries.push(['updated_at', this.nowIso()]);
    for (const [k] of entries) {
      if (!/^[a-z_]+$/.test(k)) throw new Error(`help: invalid column ${k}`);
    }
    this.db
      .prepared(`UPDATE help_cases SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`)
      .run(...entries.map(([, v]) => v as string | number | null), id);
    return this.getCase(id)!;
  }

  getCase(id: string): HelpCaseRecord | null {
    return (this.db.prepared('SELECT * FROM help_cases WHERE id = ?').get(id) as HelpCaseRecord | undefined) ?? null;
  }

  getCaseByCode(code: string): HelpCaseRecord | null {
    return (this.db.prepared('SELECT * FROM help_cases WHERE code = ?').get(code) as HelpCaseRecord | undefined) ?? null;
  }

  listCases(limit = 500): HelpCaseRecord[] {
    // Cases where someone asked for a person come first ("Ask Joy now"), newest ask first
    return this.db
      .prepared('SELECT * FROM help_cases ORDER BY (asked_person_at IS NOT NULL) DESC, asked_person_at DESC, created_at DESC LIMIT ?')
      .all(limit) as unknown as HelpCaseRecord[];
  }

  listCasesFor(email: string): HelpCaseRecord[] {
    return this.db
      .prepared('SELECT * FROM help_cases WHERE person_email = ? OR filed_by_email = ? ORDER BY created_at DESC LIMIT 500')
      .all(email.toLowerCase(), email.toLowerCase()) as unknown as HelpCaseRecord[];
  }

  /** Cases filed under this person while their sign-in had expired, not confirmed yet. */
  listClaimedBy(email: string): HelpCaseRecord[] {
    return this.db
      .prepared('SELECT * FROM help_cases WHERE claimed_email = ? AND person_email IS NULL ORDER BY created_at DESC LIMIT 50')
      .all(email.toLowerCase()) as unknown as HelpCaseRecord[];
  }

  /** Cases folded into one outage, oldest first. */
  listCasesByOutage(outageId: string): HelpCaseRecord[] {
    return this.db.prepared('SELECT * FROM help_cases WHERE outage_id = ? ORDER BY created_at ASC').all(outageId) as unknown as HelpCaseRecord[];
  }

  /** Cases with this fingerprint-lite, oldest first (the known-problems shelf). */
  listCasesByFingerprint(fingerprint: string): HelpCaseRecord[] {
    return this.db.prepared('SELECT * FROM help_cases WHERE fingerprint = ? ORDER BY created_at ASC LIMIT 500').all(fingerprint) as unknown as HelpCaseRecord[];
  }

  /** Cases with this situation, newest first. */
  listCasesBySituation(situation: string, limit = 50): HelpCaseRecord[] {
    return this.db.prepared('SELECT * FROM help_cases WHERE situation = ? ORDER BY created_at DESC LIMIT ?').all(situation, limit) as unknown as HelpCaseRecord[];
  }

  /** Cases folded into one issue, oldest first. */
  listCasesByIssue(issueId: string): HelpCaseRecord[] {
    return this.db.prepared('SELECT * FROM help_cases WHERE issue_id = ? ORDER BY created_at ASC').all(issueId) as unknown as HelpCaseRecord[];
  }

  /** Every case, oldest first (retention). */
  listAllCasesOldestFirst(): HelpCaseRecord[] {
    return this.db.prepared('SELECT * FROM help_cases ORDER BY created_at ASC').all() as unknown as HelpCaseRecord[];
  }

  deleteCase(id: string): void {
    this.db.prepared('DELETE FROM help_case_messages WHERE case_id = ?').run(id);
    this.db.prepared('DELETE FROM help_cases WHERE id = ?').run(id);
  }

  /** Cases from everyone since `sinceIso` (for "two others had preview trouble in the last hour"). */
  listCasesSince(sinceIso: string): HelpCaseRecord[] {
    return this.db.prepared('SELECT * FROM help_cases WHERE created_at >= ? ORDER BY created_at DESC').all(sinceIso) as unknown as HelpCaseRecord[];
  }

  // ---- conversation ----

  addMessage(caseId: string, author: string, body: string): HelpMessageRecord {
    const id = this.randomUUID();
    const seq = (this.db.prepared('SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM help_case_messages').get() as { n: number }).n;
    this.db
      .prepared('INSERT INTO help_case_messages (id, seq, case_id, author, body, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(id, seq, caseId, author, body, this.nowIso());
    this.updateCase(caseId, {});
    return this.db.prepared('SELECT * FROM help_case_messages WHERE id = ?').get(id) as unknown as HelpMessageRecord;
  }

  listMessages(caseId: string): HelpMessageRecord[] {
    return this.db.prepared('SELECT * FROM help_case_messages WHERE case_id = ? ORDER BY seq ASC').all(caseId) as unknown as HelpMessageRecord[];
  }

  // ---- quiet notes ----

  /** Counts one more "people get stuck here" note; people are kept as short hashes, at most 200. */
  addStuckNote(kind: HelpStruggleKind, route: string | null, helpId: string | null, personEmail: string | null): void {
    const r = route ?? '';
    const h = helpId ?? '';
    const existing = this.db
      .prepared('SELECT * FROM help_stuck_notes WHERE kind = ? AND route = ? AND help_id = ?')
      .get(kind, r, h) as HelpStuckNoteRecord | undefined;
    const people = new Set(parseJson<string[]>(existing?.people_json, []));
    if (personEmail && people.size < 200) {
      people.add(crypto.createHash('sha256').update(personEmail.toLowerCase()).digest('hex').slice(0, 12));
    }
    this.db
      .prepared(
        `INSERT INTO help_stuck_notes (kind, route, help_id, count, people_json, last_at) VALUES (?, ?, ?, 1, ?, ?)
         ON CONFLICT(kind, route, help_id) DO UPDATE SET count = count + 1, people_json = excluded.people_json, last_at = excluded.last_at`,
      )
      .run(kind, r, h, JSON.stringify([...people]), this.nowIso());
  }

  listStuckNotes(): HelpStuckNoteRecord[] {
    return this.db.prepared('SELECT * FROM help_stuck_notes ORDER BY last_at DESC LIMIT 200').all() as unknown as HelpStuckNoteRecord[];
  }

  // ---- settings ----

  getSetting(name: string): string | null {
    const row = this.db.prepared('SELECT value FROM settings WHERE key = ?').get(`help.${name}`) as { value: string } | undefined;
    return row ? row.value : null;
  }

  setSetting(name: string, value: string | null): void {
    const key = `help.${name}`;
    if (value === null) this.db.prepared('DELETE FROM settings WHERE key = ?').run(key);
    else this.db.prepared('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
  }

  // ---- Help's own AI allowance ----

  helpSpend(utcDate: string): { costUsd: number; requests: number } {
    const row = this.db.prepared('SELECT cost_usd, requests FROM help_spend WHERE utc_date = ?').get(utcDate) as
      | { cost_usd: number; requests: number }
      | undefined;
    return { costUsd: row?.cost_usd ?? 0, requests: row?.requests ?? 0 };
  }

  addHelpSpend(utcDate: string, costUsd: number): void {
    this.db
      .prepared(
        `INSERT INTO help_spend (utc_date, cost_usd, requests) VALUES (?, ?, 1)
         ON CONFLICT(utc_date) DO UPDATE SET cost_usd = cost_usd + excluded.cost_usd, requests = requests + 1`,
      )
      .run(utcDate, costUsd);
  }
}
