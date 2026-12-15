/**
 * Halley Help's calls: everything under `/api/help`. Every answer is checked against the shared
 * schemas; errors keep the server's plain sentence. Help's own requests never freeze a case of
 * their own (a failing Help request is evidence, not a new problem to report).
 */
import {
  HELP_API_BASE,
  HELP_LENS_TIMEOUT_MS,
  HelpAllowanceSchema,
  HelpAssistantChatLensSchema,
  HelpCaseListSchema,
  HelpCaseResponseSchema,
  HelpLensResultSchema,
  HelpSettingsSchema,
  HelpStatusSchema,
  HelpStuckNoteListSchema,
  type CreateHelpCaseRequest,
  type EnrichHelpCaseRequest,
  type HelpAllowance,
  type HelpAssistantChatLens,
  type HelpCase,
  type HelpCaseDetail,
  type HelpLensResult,
  type HelpServerLens,
  type HelpSettings,
  type HelpStatus,
  type HelpStuckNote,
  type HelpStuckNoteRequest,
} from '@halley/shared';
import { tracedFetch } from './traced-fetch.js';

/** The part of a shared (Zod) schema this file uses. */
interface Schema<T> {
  safeParse(data: unknown): { success: true; data: T } | { success: false; error: { issues: unknown[] } };
}

export class HelpApiError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'HelpApiError';
    this.status = status;
  }
}

/** Plain sentences (see docs/help-flow/VOICE.md). */
export const HELP_UNREACHABLE = "Halley's server didn't answer. Your notes are kept on this device.";
const HELP_GENERIC = "That didn't go through. Nothing is lost; you can try again.";
const HELP_UNREADABLE = "Halley answered in a way this screen doesn't understand. Reloading the page may help.";

async function call<T>(url: string, schema: Schema<T> | null, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await tracedFetch(url, { credentials: 'same-origin', ...init }, { expectFailures: true });
  } catch (err) {
    if (err instanceof DOMException && (err.name === 'AbortError' || err.name === 'TimeoutError')) throw err;
    throw new HelpApiError(HELP_UNREACHABLE, 0);
  }
  const raw = await res.text();
  let data: unknown = null;
  try {
    data = raw ? JSON.parse(raw) : null;
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    data = null;
  }
  if (!res.ok) {
    const body = (data ?? {}) as { error?: unknown };
    throw new HelpApiError(typeof body.error === 'string' && body.error ? body.error : HELP_GENERIC, res.status);
  }
  if (!schema) return data as T;
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new HelpApiError(HELP_UNREADABLE, res.status);
  return parsed.data;
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
});

const base = HELP_API_BASE;
const enc = encodeURIComponent;

/** A signal that aborts after `ms` (2 seconds for a lens). */
function timeoutSignal(ms: number): AbortSignal {
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(new DOMException('No answer in time', 'TimeoutError')), ms);
  return ctrl.signal;
}

export const helpApi = {
  status: (): Promise<HelpStatus> => call(`${base}/status`, HelpStatusSchema),
  fileCase: async (req: CreateHelpCaseRequest): Promise<HelpCaseDetail> => (await call(`${base}/cases`, HelpCaseResponseSchema, json('POST', req))).case,
  enrichCase: async (code: string, req: EnrichHelpCaseRequest): Promise<HelpCaseDetail> =>
    (await call(`${base}/cases/${enc(code)}/enrich`, HelpCaseResponseSchema, json('POST', req))).case,
  listCases: async (scope: 'mine' | 'all' = 'mine'): Promise<HelpCase[]> =>
    (await call(`${base}/cases${scope === 'all' ? '?scope=all' : ''}`, HelpCaseListSchema)).cases,
  getCase: async (idOrCode: string): Promise<HelpCaseDetail> => (await call(`${base}/cases/${enc(idOrCode)}`, HelpCaseResponseSchema)).case,
  postMessage: async (idOrCode: string, body: string): Promise<HelpCaseDetail> =>
    (await call(`${base}/cases/${enc(idOrCode)}/messages`, HelpCaseResponseSchema, json('POST', { body }))).case,
  /** One lens, with the 2-second limit on the device too. */
  lens: (name: HelpServerLens, sessionId?: string | null, timeoutMs = HELP_LENS_TIMEOUT_MS): Promise<HelpLensResult> =>
    call(`${base}/lens/${name}${sessionId ? `?session=${enc(sessionId)}` : ''}`, HelpLensResultSchema, { signal: timeoutSignal(timeoutMs) }),
  /** What the person typed to the assistant in a draft (decision 17). Stays inside the church. */
  assistantChat: (sessionId: string): Promise<HelpAssistantChatLens> =>
    call(`${base}/lens/assistant-chat?session=${enc(sessionId)}`, HelpAssistantChatLensSchema, { signal: timeoutSignal(HELP_LENS_TIMEOUT_MS) }),
  allowance: (): Promise<HelpAllowance> => call(`${base}/allowance`, HelpAllowanceSchema, { signal: timeoutSignal(HELP_LENS_TIMEOUT_MS) }),
  note: (req: HelpStuckNoteRequest): Promise<unknown> => call(`${base}/notes`, null, json('POST', req)),
  notes: async (): Promise<HelpStuckNote[]> => (await call(`${base}/notes`, HelpStuckNoteListSchema)).notes,
  settings: (): Promise<HelpSettings> => call(`${base}/settings`, HelpSettingsSchema),
  saveSettings: (s: HelpSettings): Promise<HelpSettings> => call(`${base}/settings`, HelpSettingsSchema, json('PUT', s)),
  inboundEmails: async (): Promise<Array<{ id: string; from: string; subject: string; receivedAt: string }>> =>
    ((await call(`${base}/inbound-emails`, null)) as { emails: Array<{ id: string; from: string; subject: string; receivedAt: string }> }).emails,
};

export function plainHelpError(err: unknown): string {
  return err instanceof HelpApiError ? err.message : HELP_GENERIC;
}
