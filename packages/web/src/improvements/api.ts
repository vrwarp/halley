/**
 * Calls of the self-improvement feature: everything under `/api/improvements` plus the two draft
 * move routes. Every answer is checked against the shared schemas, and errors keep the server's
 * plain sentence (these messages are written for people, so no HTTP status is appended).
 */
import {
  AnswerLinkInfoSchema,
  CanaryActionResponseSchema,
  ChangeResponseSchema,
  IMPROVEMENTS_API_BASE,
  ImprovementAuditListSchema,
  ImprovementChangeListSchema,
  ImprovementInboundEmailListSchema,
  ImprovementPauseSchema,
  ImprovementReportListSchema,
  ImprovementReviewSchema,
  ImprovementSettingsSchema,
  ImprovementSnapshotListSchema,
  ImprovementSpendSchema,
  ImprovementUploadResponseSchema,
  ImprovementsStatusSchema,
  ReportResponseSchema,
  SetSideResponseSchema,
  SwitchResponseSchema,
  type AnswerLinkInfo,
  type EditorSessionDto,
  type FileReportRequest,
  type ImprovementAuditRow,
  type ImprovementChange,
  type ImprovementInboundEmail,
  type ImprovementPause,
  type ImprovementReport,
  type ImprovementReportDetail,
  type ImprovementReview,
  type ImprovementSettings,
  type ImprovementSnapshot,
  type ImprovementSpend,
  type ImprovementsStatus,
  type ImprovementSwitchedOff,
  type PauseRequest,
  type UpdateImprovementSettingsRequest,
} from '@halley/shared';

/** The part of a shared (Zod) schema this file uses; the web app does not depend on Zod itself. */
interface Schema<T> {
  safeParse(data: unknown): { success: true; data: T } | { success: false; error: { issues: unknown[] } };
}

export type ImprovementSide = 'normal' | 'improved';

/** A failed call. `message` is the server's own plain sentence when it sent one. */
export class ImprovementsApiError extends Error {
  readonly status: number;
  /** Set on a `503` for an improved draft: its page is safe and can be continued on normal. */
  readonly canContinueOnNormal: boolean;
  /** The server answered, but not in a shape this version of the screens understands. */
  readonly unreadable: boolean;
  constructor(message: string, status: number, canContinueOnNormal = false, unreadable = false) {
    super(message);
    this.name = 'ImprovementsApiError';
    this.status = status;
    this.canContinueOnNormal = canContinueOnNormal;
    this.unreadable = unreadable;
  }
}

const GENERIC = 'Something went wrong. Please try again.';
export const UNREADABLE = 'Halley answered in a way this screen does not understand. Reloading the page may help.';
const UNREACHABLE = 'Halley could not be reached. Please check your connection and try again.';

async function call<T = unknown>(url: string, schema: Schema<T> | null, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: 'same-origin', ...init });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ImprovementsApiError(UNREACHABLE, 0);
  }
  let data: unknown = null;
  const raw = await res.text();
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
  }
  if (!res.ok) {
    const body = (data ?? {}) as { error?: unknown; canContinueOnNormal?: unknown };
    throw new ImprovementsApiError(
      typeof body.error === 'string' && body.error ? body.error : GENERIC,
      res.status,
      body.canContinueOnNormal === true,
    );
  }
  if (!schema) return data as T;
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    console.warn(`[halley] unexpected answer from ${url}`, parsed.error.issues);
    throw new ImprovementsApiError(UNREADABLE, res.status, false, true);
  }
  return parsed.data;
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
});

const base = IMPROVEMENTS_API_BASE;
const id = encodeURIComponent;

export const improvementsApi = {
  /** Null when the feature is off on this Halley (`404`). */
  status: async (signal?: AbortSignal): Promise<ImprovementsStatus | null> => {
    try {
      return await call(`${base}/status`, ImprovementsStatusSchema, signal ? { signal } : undefined);
    } catch (err) {
      if (err instanceof ImprovementsApiError && err.status === 404) return null;
      throw err;
    }
  },
  setSide: (side: ImprovementSide) => call(`${base}/side`, SetSideResponseSchema, json('POST', { side })),
  respondToInvitation: (invitationId: string, accept: boolean) =>
    call(`${base}/invitations/${id(invitationId)}/respond`, SetSideResponseSchema, json('POST', { accept })),

  uploadScreenCapture: async (image: Blob): Promise<string> => {
    const res = await call(`${base}/uploads`, ImprovementUploadResponseSchema, {
      method: 'POST',
      headers: { 'Content-Type': image.type },
      body: image,
    });
    return res.uploadId;
  },
  listReports: async (scope: 'mine' | 'all' = 'mine'): Promise<ImprovementReport[]> =>
    (await call(`${base}/reports${scope === 'all' ? '?scope=all' : ''}`, ImprovementReportListSchema)).reports,
  fileReport: async (req: FileReportRequest): Promise<ImprovementReportDetail> =>
    (await call(`${base}/reports`, ReportResponseSchema, json('POST', req))).report,
  getReport: async (reportId: string): Promise<ImprovementReportDetail> =>
    (await call(`${base}/reports/${id(reportId)}`, ReportResponseSchema)).report,
  postMessage: async (reportId: string, body: string): Promise<ImprovementReportDetail> =>
    (await call(`${base}/reports/${id(reportId)}/messages`, ReportResponseSchema, json('POST', { body }))).report,
  sendFeedback: async (reportId: string, fixed: boolean, note?: string): Promise<ImprovementReportDetail> =>
    (await call(`${base}/reports/${id(reportId)}/feedback`, ReportResponseSchema, json('POST', { fixed, ...(note ? { note } : {}) }))).report,
  closeReport: async (reportId: string): Promise<ImprovementReportDetail> =>
    (await call(`${base}/reports/${id(reportId)}/close`, ReportResponseSchema, json('POST'))).report,
  /** Editors and admins: the developer tries a report again after it gave up. */
  retryReport: async (reportId: string): Promise<ImprovementReportDetail> =>
    (await call(`${base}/reports/${id(reportId)}/retry`, ReportResponseSchema, json('POST'))).report,

  /** Editors and admins: the newest emails Halley received, to attach one to a report for someone else. */
  listInboundEmails: async (): Promise<ImprovementInboundEmail[]> =>
    (await call(`${base}/inbound-emails`, ImprovementInboundEmailListSchema)).emails,

  answerLinkInfo: (token: string): Promise<AnswerLinkInfo> => call(`${base}/answer/${id(token)}`, AnswerLinkInfoSchema),
  answerByLink: (token: string, body: string) => call(`${base}/answer/${id(token)}`, null, json('POST', { body })),

  /** `live`: what is or was on the improved version. `all` (editors, admins): every change there is. */
  listChanges: async (scope: 'live' | 'all' = 'live'): Promise<ImprovementChange[]> =>
    (await call(`${base}/changes${scope === 'all' ? '?scope=all' : ''}`, ImprovementChangeListSchema)).changes,
  markChangesSeen: () => call(`${base}/changes/seen`, null, json('POST')),
  turnChangeOff: async (changeId: string): Promise<ImprovementChange> =>
    (await call(`${base}/changes/${id(changeId)}/off`, ChangeResponseSchema, json('POST'))).change,
  turnChangeOn: async (changeId: string): Promise<ImprovementChange> =>
    (await call(`${base}/changes/${id(changeId)}/on`, ChangeResponseSchema, json('POST'))).change,
  askForRework: async (changeId: string, note: string): Promise<ImprovementChange> =>
    (await call(`${base}/changes/${id(changeId)}/rework`, ChangeResponseSchema, json('POST', { note }))).change,
  offerUpstream: async (changeId: string): Promise<ImprovementChange> =>
    (await call(`${base}/changes/${id(changeId)}/offer-upstream`, ChangeResponseSchema, json('POST'))).change,

  /** Admins: switch improvements off for everyone (`true`), or on again. Answers the new state. */
  switchImprovements: async (off: boolean): Promise<ImprovementSwitchedOff | null> =>
    (await call(`${base}/switch`, SwitchResponseSchema, json('POST', { off }))).switchedOff,
  pause: (req: PauseRequest): Promise<ImprovementPause> => call(`${base}/pause`, ImprovementPauseSchema, json('POST', req)),
  getSettings: (): Promise<ImprovementSettings> => call(`${base}/settings`, ImprovementSettingsSchema),
  updateSettings: (req: UpdateImprovementSettingsRequest): Promise<ImprovementSettings> =>
    call(`${base}/settings`, ImprovementSettingsSchema, json('PUT', req)),
  spend: (month?: string): Promise<ImprovementSpend> =>
    call(`${base}/spend${month ? `?month=${id(month)}` : ''}`, ImprovementSpendSchema),
  review: (): Promise<ImprovementReview> => call(`${base}/review`, ImprovementReviewSchema),
  audit: async (): Promise<ImprovementAuditRow[]> => (await call(`${base}/audit`, ImprovementAuditListSchema)).rows,
  canaryAction: (action: 'restart' | 'rollback' | 'everyone-normal') =>
    call(`${base}/canary/${action}`, CanaryActionResponseSchema, json('POST')),
  listSnapshots: async (): Promise<ImprovementSnapshot[]> => (await call(`${base}/snapshots`, ImprovementSnapshotListSchema)).snapshots,
  restoreSnapshot: (snapshotId: string, sessionId: string) =>
    call(`${base}/snapshots/${id(snapshotId)}/restore`, null, json('POST', { sessionId })),

  /** Moves a draft to the other version. Answers the draft after the move. */
  moveDraft: async (sessionId: string, to: ImprovementSide): Promise<EditorSessionDto> =>
    ((await call(`/api/sessions/${id(sessionId)}/move`, null, json('POST', { to }))) as { session: EditorSessionDto }).session,
  /** Starts a new draft on the normal version from the saved copy of an improved draft. */
  continueOnNormal: async (sessionId: string): Promise<EditorSessionDto> =>
    ((await call(`/api/sessions/${id(sessionId)}/continue-on-normal`, null, json('POST'))) as { session: EditorSessionDto }).session,
};

export function plainError(err: unknown, fallback = GENERIC): string {
  if (err instanceof ImprovementsApiError) return err.message;
  return fallback;
}
