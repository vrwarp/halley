/**
 * Typed access to the tables of reports about Halley (`improvement_*`, created by migrations 14
 * and trimmed by 17) and to the module's flags in the shared `settings` table. No behaviour here:
 * the service and the routes decide.
 */
import type { ReportKind, ReportStatus } from '@halley/shared';
import type { Clock } from '../clock.js';
import type { ControlPlaneDb } from '../db.js';
import { ignore } from '../log.js';

export interface ReportAttachment {
  id: string;
  kind: 'draft' | 'screen_capture' | 'email';
  label: string;
  /** `draft`: session id. `email`: inbound email id. `screen_capture`: upload id. */
  ref: string;
  /** An image only: a capture of the screen, or a picture the reporter chose from their files. */
  source?: 'capture' | 'file';
}

/** Labels of an image attachment, by where it came from. */
export const IMAGE_ATTACHMENT_LABEL = { capture: 'Screen capture', file: 'Picture chosen by the reporter' } as const;

export interface ReportRecord {
  id: string;
  number: number;
  kind: ReportKind;
  title: string;
  body: string;
  reporter_email: string;
  filed_by_email: string | null;
  on_behalf_of: string | null;
  inbound_email_id: string | null;
  session_id: string | null;
  attachments_json: string;
  status: ReportStatus;
  attachments_removed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface MessageRecord {
  id: string;
  seq: number;
  report_id: string;
  /** `user:<email>` or `system`. */
  author: string;
  kind: 'message' | 'status';
  body: string;
  created_at: string;
}

export interface AuditRecord {
  id: string;
  seq: number;
  actor_email: string | null;
  action: string;
  summary: string;
  report_id: string | null;
  detail_json: string | null;
  created_at: string;
}

export interface UploadRecord {
  id: string;
  owner_email: string;
  file_name: string;
  mime: string;
  report_id: string | null;
  created_at: string;
}

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch (err) {
    ignore(err, 'improvements: stored JSON could not be read', { length: raw.length });
    return fallback;
  }
}

type Patch<T> = { [K in keyof T]?: T[K] };

export class ImprovementsStore {
  constructor(
    private readonly db: ControlPlaneDb,
    private readonly clock: Clock,
    private readonly randomUUID: () => string,
  ) {}

  nowIso(): string {
    return new Date(this.clock.now()).toISOString();
  }

  private nextSeq(table: string): number {
    const row = this.db.prepared(`SELECT COALESCE(MAX(seq), 0) + 1 AS n FROM ${table}`).get() as { n: number };
    return row.n;
  }

  private update(table: string, id: string, patch: Record<string, unknown>, touch: boolean): void {
    const entries = Object.entries(patch).filter(([, v]) => v !== undefined);
    if (touch) entries.push(['updated_at', this.nowIso()]);
    if (entries.length === 0) return;
    for (const [k] of entries) {
      if (!/^[a-z_]+$/.test(k)) throw new Error(`improvements: invalid column ${k}`);
    }
    const sql = `UPDATE ${table} SET ${entries.map(([k]) => `${k} = ?`).join(', ')} WHERE id = ?`;
    this.db.prepared(sql).run(...entries.map(([, v]) => v as string | number | null), id);
  }

  // ---- flags ----

  /** Free-form flags of this module in the settings table (for example when clean-up last ran). */
  getFlag(name: string): string | null {
    const row = this.db.prepared('SELECT value FROM settings WHERE key = ?').get(`improvements.flag.${name}`) as { value: string } | undefined;
    return row ? row.value : null;
  }

  setFlag(name: string, value: string | null): void {
    const key = `improvements.flag.${name}`;
    if (value === null) this.db.prepared('DELETE FROM settings WHERE key = ?').run(key);
    else this.db.prepared('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
  }

  // ---- reports ----

  createReport(input: {
    kind: ReportKind;
    title: string;
    body: string;
    reporterEmail: string;
    filedByEmail?: string | null;
    onBehalfOf?: string | null;
    inboundEmailId?: string | null;
    sessionId?: string | null;
    attachments?: ReportAttachment[];
  }): ReportRecord {
    return this.db.transaction(() => {
      const id = this.randomUUID();
      const number = (this.db.prepared('SELECT COALESCE(MAX(number), 0) + 1 AS n FROM improvement_reports').get() as { n: number }).n;
      const now = this.nowIso();
      this.db
        .prepared(
          `INSERT INTO improvement_reports
             (id, number, kind, title, body, reporter_email, filed_by_email, on_behalf_of, inbound_email_id, session_id,
              attachments_json, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'filed', ?, ?)`,
        )
        .run(
          id,
          number,
          input.kind,
          input.title,
          input.body,
          input.reporterEmail.toLowerCase(),
          input.filedByEmail?.toLowerCase() ?? null,
          input.onBehalfOf ?? null,
          input.inboundEmailId ?? null,
          input.sessionId ?? null,
          JSON.stringify(input.attachments ?? []),
          now,
          now,
        );
      return this.getReport(id)!;
    });
  }

  getReport(id: string): ReportRecord | null {
    return (this.db.prepared('SELECT * FROM improvement_reports WHERE id = ?').get(id) as ReportRecord | undefined) ?? null;
  }

  listReports(): ReportRecord[] {
    return this.db.prepared('SELECT * FROM improvement_reports ORDER BY number DESC').all() as unknown as ReportRecord[];
  }

  listReportsByStatus(statuses: readonly ReportStatus[]): ReportRecord[] {
    if (statuses.length === 0) return [];
    return this.db
      .prepared(`SELECT * FROM improvement_reports WHERE status IN (${statuses.map(() => '?').join(',')}) ORDER BY number ASC`)
      .all(...statuses) as unknown as ReportRecord[];
  }

  updateReport(id: string, patch: Patch<Omit<ReportRecord, 'id' | 'number' | 'created_at' | 'updated_at'>>): ReportRecord {
    this.update('improvement_reports', id, patch, true);
    return this.getReport(id)!;
  }

  /** Reports someone follows besides their own (kept from reports joined together in the past). */
  listFollowedReportIds(email: string): Set<string> {
    return new Set(
      (this.db.prepared('SELECT report_id FROM improvement_followers WHERE email = ?').all(email.toLowerCase()) as Array<{ report_id: string }>).map(
        (r) => r.report_id,
      ),
    );
  }

  // ---- thread ----

  addMessage(reportId: string, author: string, kind: MessageRecord['kind'], body: string): MessageRecord {
    const id = this.randomUUID();
    this.db
      .prepared('INSERT INTO improvement_messages (id, seq, report_id, author, kind, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(id, this.nextSeq('improvement_messages'), reportId, author, kind, body, this.nowIso());
    this.update('improvement_reports', reportId, {}, true);
    return this.db.prepared('SELECT * FROM improvement_messages WHERE id = ?').get(id) as unknown as MessageRecord;
  }

  listMessages(reportId: string): MessageRecord[] {
    return this.db.prepared('SELECT * FROM improvement_messages WHERE report_id = ? ORDER BY seq ASC').all(reportId) as unknown as MessageRecord[];
  }

  // ---- audit ----

  addAudit(input: { actorEmail?: string | null; action: string; summary: string; reportId?: string | null; detail?: Record<string, unknown> }): void {
    this.db
      .prepared(
        'INSERT INTO improvement_audit (id, seq, actor_email, action, summary, report_id, detail_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        this.randomUUID(),
        this.nextSeq('improvement_audit'),
        input.actorEmail?.toLowerCase() ?? null,
        input.action,
        input.summary,
        input.reportId ?? null,
        input.detail ? JSON.stringify(input.detail) : null,
        this.nowIso(),
      );
  }

  listAudit(limit = 200): AuditRecord[] {
    return this.db.prepared('SELECT * FROM improvement_audit ORDER BY seq DESC LIMIT ?').all(limit) as unknown as AuditRecord[];
  }

  // ---- uploads ----

  addUpload(input: { ownerEmail: string; fileName: string; mime: string }): UploadRecord {
    const id = this.randomUUID();
    this.db
      .prepared('INSERT INTO improvement_uploads (id, owner_email, file_name, mime, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(id, input.ownerEmail.toLowerCase(), input.fileName, input.mime, this.nowIso());
    return this.getUpload(id)!;
  }

  getUpload(id: string): UploadRecord | null {
    return (this.db.prepared('SELECT * FROM improvement_uploads WHERE id = ?').get(id) as UploadRecord | undefined) ?? null;
  }

  attachUpload(id: string, reportId: string): void {
    this.db.prepared('UPDATE improvement_uploads SET report_id = ? WHERE id = ?').run(reportId, id);
  }

  listUploadsForReport(reportId: string): UploadRecord[] {
    return this.db.prepared('SELECT * FROM improvement_uploads WHERE report_id = ?').all(reportId) as unknown as UploadRecord[];
  }

  listOrphanUploads(cutoffIso: string): UploadRecord[] {
    return this.db.prepared('SELECT * FROM improvement_uploads WHERE report_id IS NULL AND created_at < ?').all(cutoffIso) as unknown as UploadRecord[];
  }

  deleteUpload(id: string): void {
    this.db.prepared('DELETE FROM improvement_uploads WHERE id = ?').run(id);
  }
}
