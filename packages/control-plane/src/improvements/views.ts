/**
 * Builds the API shapes of `@halley/shared` (`improvements-api.ts`) from the stored rows, and
 * decides what each role may see. Pure reads.
 */
import type {
  ImprovementAttachment,
  ImprovementAuditRow,
  ImprovementMessage,
  ImprovementPerson,
  ImprovementReport,
  ImprovementReportDetail,
  ImprovementRole,
  ReportStatus,
  UserDto,
} from '@halley/shared';
import { IMPROVEMENTS_API_BASE } from '@halley/shared';
import { isContributorUser, type ControlPlaneDb } from '../db.js';
import { parseJson, type AuditRecord, type ImprovementsStore, type MessageRecord, type ReportAttachment, type ReportRecord } from './store.js';

export function roleOf(user: Pick<UserDto, 'isAdmin' | 'isStaffEditor' | 'role'>): ImprovementRole {
  if (user.isAdmin) return 'admin';
  return isContributorUser(user) ? 'contributor' : 'editor';
}

export function isEditorOrAdmin(user: Pick<UserDto, 'isAdmin' | 'isStaffEditor' | 'role'>): boolean {
  return roleOf(user) !== 'contributor';
}

const STATUS_LABEL: Record<ReportStatus, string> = {
  filed: 'Received',
  closed: 'Closed',
};

export class ImprovementViews {
  constructor(
    private readonly db: ControlPlaneDb,
    private readonly store: ImprovementsStore,
  ) {}

  person(email: string): ImprovementPerson {
    const user = this.db.getUserByEmail(email);
    return { email, name: user?.name || email };
  }

  /** Whether `viewer` may read the report: their own, one they follow, or any for editors and admins. */
  canSee(report: ReportRecord, viewer: UserDto): boolean {
    return isEditorOrAdmin(viewer) || this.isMine(report, viewer);
  }

  isMine(report: ReportRecord, viewer: UserDto, followed?: Set<string>): boolean {
    const email = viewer.email.toLowerCase();
    return report.reporter_email === email || (followed ?? this.store.listFollowedReportIds(email)).has(report.id);
  }

  report(report: ReportRecord, viewer: UserDto, followed?: Set<string>): ImprovementReport {
    return {
      id: report.id,
      number: report.number,
      kind: report.kind,
      title: report.title,
      status: report.status,
      statusLabel: STATUS_LABEL[report.status] ?? report.status,
      reporter: this.person(report.reporter_email),
      filedBy: report.filed_by_email && (report.filed_by_email !== report.reporter_email || report.on_behalf_of) ? this.person(report.filed_by_email) : null,
      onBehalfOf: report.on_behalf_of,
      sessionId: report.session_id,
      mine: this.isMine(report, viewer, followed),
      createdAt: report.created_at,
      updatedAt: report.updated_at,
    };
  }

  message(m: MessageRecord): ImprovementMessage {
    const isUser = m.author.startsWith('user:');
    return {
      id: m.id,
      authorKind: isUser ? 'user' : 'system',
      person: isUser ? this.person(m.author.slice(5)) : null,
      kind: m.kind,
      body: m.body,
      createdAt: m.created_at,
    };
  }

  attachments(report: ReportRecord): ImprovementAttachment[] {
    if (report.attachments_removed_at) return [];
    return parseJson<ReportAttachment[]>(report.attachments_json, []).map((a) => ({
      id: a.id,
      kind: a.kind,
      label: a.label,
      url: a.kind === 'screen_capture' ? `${IMPROVEMENTS_API_BASE}/reports/${report.id}/attachments/${a.id}` : null,
      ref: a.kind === 'screen_capture' ? null : a.ref,
      ...(a.kind === 'screen_capture' ? { source: a.source ?? 'capture' } : {}),
    }));
  }

  reportDetail(report: ReportRecord, viewer: UserDto): ImprovementReportDetail {
    return {
      ...this.report(report, viewer),
      body: report.body,
      attachments: this.attachments(report),
      thread: this.store.listMessages(report.id).map((m) => this.message(m)),
    };
  }

  listReports(viewer: UserDto, scope: 'mine' | 'all'): ImprovementReport[] {
    const followed = this.store.listFollowedReportIds(viewer.email);
    const all = this.store.listReports();
    const visible = scope === 'all' && isEditorOrAdmin(viewer) ? all : all.filter((r) => this.isMine(r, viewer, followed));
    return visible.map((r) => this.report(r, viewer, followed));
  }

  audit(row: AuditRecord): ImprovementAuditRow {
    const report = row.report_id ? this.store.getReport(row.report_id) : null;
    return {
      id: row.id,
      at: row.created_at,
      actor: row.actor_email ? this.person(row.actor_email) : null,
      action: row.action,
      summary: row.summary,
      reportNumber: report?.number ?? null,
    };
  }
}
