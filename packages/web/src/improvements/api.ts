/**
 * Calls of reports about Halley: everything under `/api/improvements`. Every answer is checked
 * against the shared schemas, and errors keep the server's plain sentence (these messages are
 * written for people, so no HTTP status is appended).
 */
import {
  IMPROVEMENTS_API_BASE,
  ImprovementAuditListSchema,
  ImprovementInboundEmailListSchema,
  ImprovementReportListSchema,
  ImprovementUploadResponseSchema,
  ImprovementsStatusSchema,
  ReportResponseSchema,
  type FileReportRequest,
  type ImprovementAuditRow,
  type ImprovementInboundEmail,
  type ImprovementReport,
  type ImprovementReportDetail,
  type ImprovementsStatus,
} from '@halley/shared';
import { tracedFetch } from '../help/traced-fetch.js';

/** The part of a shared (Zod) schema this file uses; the web app does not depend on Zod itself. */
interface Schema<T> {
  safeParse(data: unknown): { success: true; data: T } | { success: false; error: { issues: unknown[] } };
}

/** A failed call. `message` is the server's own plain sentence when it sent one. */
export class ImprovementsApiError extends Error {
  readonly status: number;
  /** The server answered, but not in a shape this version of the screens understands. */
  readonly unreadable: boolean;
  constructor(message: string, status: number, unreadable = false) {
    super(message);
    this.name = 'ImprovementsApiError';
    this.status = status;
    this.unreadable = unreadable;
  }
}

const GENERIC = 'Something went wrong. Please try again.';
export const UNREADABLE = 'Halley answered in a way this screen does not understand. Reloading the page may help.';
const UNREACHABLE = 'Halley could not be reached. Please check your connection and try again.';

async function call<T = unknown>(url: string, schema: Schema<T> | null, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    // Request id + flight recorder (Halley Help); behaves exactly like fetch
    res = await tracedFetch(url, { credentials: 'same-origin', ...init });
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
    const body = (data ?? {}) as { error?: unknown };
    throw new ImprovementsApiError(typeof body.error === 'string' && body.error ? body.error : GENERIC, res.status);
  }
  if (!schema) return data as T;
  const parsed = schema.safeParse(data);
  if (!parsed.success) {
    console.warn(`[halley] unexpected answer from ${url}`, parsed.error.issues);
    throw new ImprovementsApiError(UNREADABLE, res.status, true);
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
  closeReport: async (reportId: string): Promise<ImprovementReportDetail> =>
    (await call(`${base}/reports/${id(reportId)}/close`, ReportResponseSchema, json('POST'))).report,

  /** Editors and admins: the newest emails Halley received, to attach one to a report for someone else. */
  listInboundEmails: async (): Promise<ImprovementInboundEmail[]> =>
    (await call(`${base}/inbound-emails`, ImprovementInboundEmailListSchema)).emails,

  audit: async (): Promise<ImprovementAuditRow[]> => (await call(`${base}/audit`, ImprovementAuditListSchema)).rows,
};

export function plainError(err: unknown, fallback = GENERIC): string {
  if (err instanceof ImprovementsApiError) return err.message;
  return fallback;
}
