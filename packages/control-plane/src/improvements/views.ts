/**
 * Builds the API shapes of `@halley/shared` (`improvements-api.ts`) from the stored rows, and
 * decides what each role may see. Pure reads.
 */
import type {
  ChangeState,
  ChangedFile,
  ImprovementAttachment,
  ImprovementAuditRow,
  ImprovementChange,
  ImprovementMessage,
  ImprovementPerson,
  ImprovementReport,
  ImprovementReportDetail,
  ImprovementReview,
  ImprovementRole,
  ImprovementSpend,
  ReportStatus,
  ReviewItem,
  UserDto,
} from '@halley/shared';
import { IMPROVEMENTS_API_BASE } from '@halley/shared';
import { isContributorUser, type ControlPlaneDb } from '../db.js';
import {
  OUTSTANDING_CHANGE_STATES,
  VISIBLE_CHANGE_STATES,
  parseJson,
  type AuditRecord,
  type ChangeRecord,
  type ChangeStats,
  type ChecksOutcome,
  type ImprovementsStore,
  type MessageRecord,
  type ReportAttachment,
  type ReportRecord,
  type ReviewerVerdict,
} from './store.js';

export const TRIAL_LABEL = 'Trial, may change';

export function roleOf(user: Pick<UserDto, 'isAdmin' | 'isStaffEditor' | 'role'>): ImprovementRole {
  if (user.isAdmin) return 'admin';
  return isContributorUser(user) ? 'contributor' : 'editor';
}

export function isEditorOrAdmin(user: Pick<UserDto, 'isAdmin' | 'isStaffEditor' | 'role'>): boolean {
  return roleOf(user) !== 'contributor';
}

const STATUS_LABEL: Record<ReportStatus, string> = {
  filed: 'Received',
  triage: 'Being looked at',
  question: 'Waiting for your answer',
  queued: 'Waiting its turn',
  working: 'Being worked on',
  live: 'Ready to try on the improved version',
  checking: 'Ready to try; the final checks are running',
  ready: 'Ready to try; waiting for the maintainer',
  reworking: 'Being reworked',
  released: 'Part of Halley now',
  withdrawn: 'Taken back for now',
  closed: 'Closed',
  needs_maintainer: 'Needs the maintainer',
};

const STATE_LABEL: Record<ChangeState, string> = {
  building: 'Being built',
  live: 'Live',
  checking: 'Live; the final checks are running',
  ready: 'Live; waiting for the maintainer',
  reworking: 'Live; being reworked',
  withdrawn: 'Taken back for now',
  released: 'Part of Halley now',
  blocked: 'Waiting for the maintainer',
};

export class ImprovementViews {
  constructor(
    private readonly db: ControlPlaneDb,
    private readonly store: ImprovementsStore,
    private readonly opts: { codeRepo: string; now: () => number; full?: boolean },
  ) {}

  person(email: string): ImprovementPerson {
    const user = this.db.getUserByEmail(email);
    return { email, name: user?.name || email };
  }

  /** Whether `viewer` may read the report: their own, one they follow, or any for editors and admins. */
  canSee(report: ReportRecord, viewer: UserDto): boolean {
    if (isEditorOrAdmin(viewer)) return true;
    const email = viewer.email.toLowerCase();
    return report.reporter_email === email || this.store.listFollowers(report.id).includes(email);
  }

  private isMine(report: ReportRecord, viewer: UserDto, followed?: Set<string>): boolean {
    const email = viewer.email.toLowerCase();
    return report.reporter_email === email || (followed ?? this.store.listFollowedReportIds(email)).has(report.id);
  }

  statusLabel(report: ReportRecord): string {
    if (report.status === 'question' && report.question_audience === 'editors') return 'Waiting for the editors to choose';
    if (report.status === 'closed' && report.triage_outcome === 'duplicate') return 'Joined to another report';
    if (report.status === 'closed' && report.triage_outcome === 'site_content') return 'A matter for the website itself';
    return STATUS_LABEL[report.status] ?? report.status;
  }

  report(report: ReportRecord, viewer: UserDto, followed?: Set<string>): ImprovementReport {
    const change = this.store.getChangeByReport(report.id);
    const duplicate = report.duplicate_of ? this.store.getReport(report.duplicate_of) : null;
    const showPr = isEditorOrAdmin(viewer);
    return {
      id: report.id,
      number: report.number,
      kind: report.kind,
      title: report.title,
      status: report.status,
      statusLabel: this.statusLabel(report),
      triageOutcome: report.triage_outcome,
      reporter: this.person(report.reporter_email),
      filedBy: report.filed_by_email && (report.filed_by_email !== report.reporter_email || report.on_behalf_of) ? this.person(report.filed_by_email) : null,
      onBehalfOf: report.on_behalf_of,
      sessionId: report.session_id,
      duplicateOfNumber: duplicate?.number ?? null,
      mine: this.isMine(report, viewer, followed),
      // A question meant for the editors is not the reporter's to answer (and they cannot see it)
      waitingForAnswer: report.status === 'question' && (report.question_audience !== 'editors' || isEditorOrAdmin(viewer)),
      bestGuess: report.best_guess === 1,
      progress: report.progress_text,
      change: change && change.head_sha
        ? { id: change.id, state: change.state, summary: change.summary, enabled: !change.disabled_at, prUrl: showPr ? change.pr_url : null }
        : null,
      feedback: report.feedback,
      createdAt: report.created_at,
      updatedAt: report.updated_at,
    };
  }

  message(m: MessageRecord): ImprovementMessage {
    const isUser = m.author.startsWith('user:');
    return {
      id: m.id,
      authorKind: isUser ? 'user' : m.author === 'developer' ? 'developer' : 'system',
      person: isUser ? this.person(m.author.slice(5)) : null,
      kind: m.kind,
      body: m.body,
      audience: m.audience,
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
    const editor = isEditorOrAdmin(viewer);
    const thread = this.store
      .listMessages(report.id)
      .filter((m) => editor || m.audience === 'all')
      .map((m) => this.message(m));
    return {
      ...this.report(report, viewer),
      body: report.body,
      attachments: this.attachments(report),
      thread,
      siteAgentSuggestion:
        report.triage_outcome === 'site_content' && report.session_id
          ? { sessionId: report.session_id, message: `${report.title}\n\n${report.body}` }
          : null,
      spendUsd: editor ? Number(report.spend_usd.toFixed(4)) : null,
      ...(editor ? { lastProblem: this.store.lastJobProblem(report.id), canRetry: Boolean(this.opts.full) && this.store.canRetryReport(report) } : {}),
    };
  }

  listReports(viewer: UserDto, scope: 'mine' | 'all'): ImprovementReport[] {
    const followed = this.store.listFollowedReportIds(viewer.email);
    const all = this.store.listReports();
    const visible = scope === 'all' && isEditorOrAdmin(viewer) ? all : all.filter((r) => this.isMine(r, viewer, followed));
    return visible.map((r) => this.report(r, viewer, followed));
  }

  change(change: ChangeRecord, report: ReportRecord, viewer: UserDto, seenAt: string | null, followed?: Set<string>): ImprovementChange {
    const showPr = isEditorOrAdmin(viewer);
    return {
      id: change.id,
      reportId: report.id,
      reportNumber: report.number,
      kind: report.kind,
      title: report.title,
      summary: change.summary,
      askedBy: report.on_behalf_of ? { email: report.reporter_email, name: report.on_behalf_of } : this.person(report.reporter_email),
      askedAt: report.created_at,
      liveAt: change.live_at,
      state: change.state,
      stateLabel: change.disabled_at && change.state !== 'released' ? 'Turned off' : STATE_LABEL[change.state] ?? change.state,
      enabled: !change.disabled_at,
      disabledBy: change.disabled_by ? this.person(change.disabled_by) : null,
      disabledAt: change.disabled_at,
      trial: change.state !== 'released',
      trialLabel: TRIAL_LABEL,
      prUrl: showPr ? change.pr_url : null,
      prNumber: showPr ? change.pr_number : null,
      prDraft: change.pr_draft === 1,
      upstreamPrUrl: showPr ? change.upstream_pr_url : null,
      seen: Boolean(seenAt && change.live_at && change.live_at <= seenAt),
      mine: this.isMine(report, viewer, followed),
    };
  }

  /**
   * "What changed" (`scope: 'live'`): everything that is or was live on the improved version,
   * newest first. `scope: 'all'` (editors and admins, checked by the route): every change that
   * exists as code, also the ones still being made, blocked or taken back, newest first.
   */
  listChanges(viewer: UserDto, scope: 'live' | 'all' = 'live'): ImprovementChange[] {
    const seenAt = this.store.changesSeenAt(viewer.id);
    const followed = this.store.listFollowedReportIds(viewer.email);
    const out: Array<{ at: string; change: ImprovementChange }> = [];
    for (const c of scope === 'all' ? this.store.listChanges() : this.store.listChanges(VISIBLE_CHANGE_STATES)) {
      if (scope === 'all' ? !c.head_sha : !c.live_at) continue;
      const report = this.store.getReport(c.report_id);
      if (report) out.push({ at: scope === 'all' ? c.created_at : (c.live_at ?? ''), change: this.change(c, report, viewer, seenAt, followed) });
    }
    return out.sort((a, b) => b.at.localeCompare(a.at)).map((o) => o.change);
  }

  unseenChanges(viewer: UserDto): number {
    const seenAt = this.store.changesSeenAt(viewer.id);
    return this.store.listChanges(VISIBLE_CHANGE_STATES).filter((c) => c.live_at && (!seenAt || c.live_at > seenAt)).length;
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
      technical: (() => {
        const technical = parseJson<{ technical?: unknown }>(row.detail_json, {}).technical;
        return typeof technical === 'string' && technical ? technical : null;
      })(),
    };
  }

  spend(month: string, dailyCapUsd: number): ImprovementSpend {
    const byReport = this.store.spendByReport(month);
    const byPerson = this.store.spendByPerson(month);
    const round = (n: number) => Number(n.toFixed(4));
    return {
      month,
      monthTotalUsd: round(byReport.reduce((sum, r) => sum + r.usd, 0)),
      todayUsd: round(this.store.spentOn()),
      dailyCapUsd,
      byReport: byReport.map((r) => {
        const report = r.report_id ? this.store.getReport(r.report_id) : null;
        return {
          reportId: r.report_id ?? '',
          reportNumber: report?.number ?? null,
          title: report?.title ?? 'Not tied to a report',
          reporter: report ? this.person(report.reporter_email) : null,
          usd: round(r.usd),
        };
      }),
      byPerson: byPerson
        .filter((p) => p.reporter_email)
        .map((p) => ({ person: this.person(p.reporter_email!), usd: round(p.usd), reports: p.reports })),
    };
  }

  private reviewItem(change: ChangeRecord, report: ReportRecord, overlaps: number[]): Omit<ReviewItem, 'order'> {
    const files = parseJson<ChangedFile[]>(change.files_json, []);
    const stats = parseJson<ChangeStats | null>(change.stats_json, null);
    const checks = parseJson<ChecksOutcome | null>(change.checks_json, null);
    const reviewer = parseJson<ReviewerVerdict | null>(change.reviewer_json, null);
    return {
      changeId: change.id,
      reportId: report.id,
      reportNumber: report.number,
      title: report.title,
      summary: change.summary,
      state: change.state,
      prNumber: change.pr_number,
      prUrl: change.pr_url,
      prDraft: change.pr_draft === 1,
      files: stats?.files ?? files.length,
      additions: stats?.additions ?? 0,
      deletions: stats?.deletions ?? 0,
      paths: files.map((f) => f.path),
      changedTests: parseJson<string[]>(change.changed_tests_json, []),
      openedAt: change.created_at,
      ageDays: Math.max(0, Math.floor((this.opts.now() - Date.parse(change.created_at)) / 86_400_000)),
      disabled: Boolean(change.disabled_at),
      disabledBy: change.disabled_by ? this.person(change.disabled_by) : null,
      checksPassed: checks && checks.headSha === change.head_sha ? checks.passed : null,
      reviewerOk: reviewer && reviewer.headSha === change.head_sha && !reviewer.unavailable ? reviewer.ok : null,
      reviewerConcerns: reviewer?.concerns ?? [],
      overlapsWith: overlaps,
      blocked: change.state === 'blocked',
    };
  }

  /**
   * The review page. Changes that touch a common file form a chain (merge together, oldest
   * first); chains and single changes are then listed by the age of their oldest change.
   */
  review(): ImprovementReview {
    const rows = this.store
      .listChanges([...OUTSTANDING_CHANGE_STATES, 'blocked'])
      .filter((c) => c.head_sha)
      .map((c) => ({ change: c, report: this.store.getReport(c.report_id), paths: new Set(parseJson<ChangedFile[]>(c.files_json, []).flatMap((f) => (f.oldPath ? [f.path, f.oldPath] : [f.path]))) }))
      .filter((r): r is { change: ChangeRecord; report: ReportRecord; paths: Set<string> } => r.report !== null)
      .sort((a, b) => a.change.created_at.localeCompare(b.change.created_at));
    // Union-find over shared paths
    const parent = rows.map((_, i) => i);
    const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
    const overlaps = rows.map(() => new Set<number>());
    for (let i = 0; i < rows.length; i++) {
      for (let j = i + 1; j < rows.length; j++) {
        let shared = false;
        for (const p of rows[i]!.paths) {
          if (rows[j]!.paths.has(p)) {
            shared = true;
            break;
          }
        }
        if (!shared) continue;
        overlaps[i]!.add(rows[j]!.report.number);
        overlaps[j]!.add(rows[i]!.report.number);
        parent[find(j)] = find(i);
      }
    }
    const groups = new Map<number, number[]>();
    rows.forEach((_, i) => {
      const root = find(i);
      groups.set(root, [...(groups.get(root) ?? []), i]);
    });
    let order = 0;
    const out = [...groups.values()]
      .sort((a, b) => a[0]! - b[0]!)
      .map((members) => ({
        chained: members.length > 1,
        items: members.map((i) => ({ order: ++order, ...this.reviewItem(rows[i]!.change, rows[i]!.report, [...overlaps[i]!].sort((x, y) => x - y)) })),
      }));
    const needsMaintainer = this.store.listReportsByStatus(['needs_maintainer']).map((r) => {
      const said = this.store
        .listMessages(r.id)
        .filter((m) => m.author === 'developer')
        .at(-1);
      return { reportId: r.id, reportNumber: r.number, title: r.title, message: said?.body ?? '', since: r.updated_at };
    });
    return { groups: out, needsMaintainer, codeRepo: this.opts.codeRepo };
  }
}
