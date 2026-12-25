/**
 * Halley Help's calls: everything under `/api/help`. Every answer is checked against the shared
 * schemas; errors keep the server's plain sentence. Help's own requests never freeze a case of
 * their own (a failing Help request is evidence, not a new problem to report).
 */
import {
  HelpReplaySchema,
  HelpReplayUploadResponseSchema,
  type HelpEvent,
  type HelpReplay,
  type HelpReplayUploadResponse,
  HELP_API_BASE,
  HelpCaseListSchema,
  HelpCaseResponseSchema,
  HelpSettingsSchema,
  HelpStatusSchema,
  type CreateHelpCaseRequest,
  type EnrichHelpCaseRequest,
  type HelpCase,
  type HelpCaseDetail,
  type HelpSettings,
  type HelpStatus,
  HELP_AGENT_API,
  HelpAgentResponseSchema,
  HelpRepairResponseSchema,
  type HelpAgentRequest,
  type HelpAgentResponse,
  type HelpRepairId,
  type HelpRepairRecord,
  type HelpRepairRequest,
  type HelpSettingsInput,
  HelpBoardSchema,
  HelpCheckNowSchema,
  HelpDeveloperCaseSchema,
  HelpSendResponseSchema,
  type HelpBoard,
  type HelpCheckNow,
  type HelpDeveloperCase,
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

/** A signal that aborts after `ms`. */
function timeoutSignal(ms: number): AbortSignal {
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(new DOMException('No answer in time', 'TimeoutError')), ms);
  return ctrl.signal;
}

export const helpApi = {
  status: (sessionId?: string | null): Promise<HelpStatus> => call(`${base}/status${sessionId ? `?session=${enc(sessionId)}` : ''}`, HelpStatusSchema),
  fileCase: async (req: CreateHelpCaseRequest): Promise<HelpCaseDetail> => (await call(`${base}/cases`, HelpCaseResponseSchema, json('POST', req))).case,
  enrichCase: async (code: string, req: EnrichHelpCaseRequest): Promise<HelpCaseDetail> =>
    (await call(`${base}/cases/${enc(code)}/enrich`, HelpCaseResponseSchema, json('POST', req))).case,
  /** The person's own cases, newest first. */
  listCases: async (): Promise<HelpCase[]> => (await call(`${base}/cases`, HelpCaseListSchema)).cases,
  getCase: async (idOrCode: string): Promise<HelpCaseDetail> => (await call(`${base}/cases/${enc(idOrCode)}`, HelpCaseResponseSchema)).case,
  settings: (): Promise<HelpSettings> => call(`${base}/settings`, HelpSettingsSchema),
  saveSettings: (s: HelpSettingsInput): Promise<HelpSettings> => call(`${base}/settings`, HelpSettingsSchema, json('PUT', s)),
  /** Runs the repair once and answers with how it went. */
  repair: async (code: string, repair: HelpRepairId, req: HelpRepairRequest): Promise<HelpRepairRecord> =>
    (await call(`${base}/cases/${enc(code)}/repairs/${repair}`, HelpRepairResponseSchema, json('POST', req))).repair,
  /**
   * One card from the agent, or why Help shows its plain form. Never waits longer than `timeoutMs`
   * (a little past the longest the server lets the agent think, so the server's own answer arrives first).
   */
  agent: (req: HelpAgentRequest, timeoutMs = 35_000): Promise<HelpAgentResponse> => call(HELP_AGENT_API, HelpAgentResponseSchema, { ...json('POST', req), signal: timeoutSignal(timeoutMs) }),
  /** The case goes to the developer. */
  send: (code: string): Promise<{ result: 'sent' | 'already' }> => call(`${base}/cases/${enc(code)}/send`, HelpSendResponseSchema, json('POST', {})),
  board: (): Promise<HelpBoard> => call(`${base}/board`, HelpBoardSchema),
  /** Halley's status, in one sentence. */
  checkNow: (): Promise<HelpCheckNow> => call(`${base}/board/check`, HelpCheckNowSchema, json('POST', {})),
  developerCase: (idOrCode: string): Promise<HelpDeveloperCase> => call(`${base}/cases/${enc(idOrCode)}/developer`, HelpDeveloperCaseSchema),
  /** Check GitHub now (admins). */
  syncGitHub: (): Promise<HelpBoard> => call(`${base}/sync`, HelpBoardSchema, json('POST', {})),
  retryOutbox: (id: string): Promise<HelpBoard> => call(`${base}/outbox/${enc(id)}/retry`, HelpBoardSchema, json('POST', {})),
  uploadReplay: (code: string, events: HelpEvent[]): Promise<HelpReplayUploadResponse> => call(`${base}/cases/${enc(code)}/replay`, HelpReplayUploadResponseSchema, json('POST', { events })),
  replay: async (idOrCode: string, masked = false): Promise<HelpReplay> => (await call(`${base}/cases/${enc(idOrCode)}/replay${masked ? '?masked=1' : ''}`, HelpReplaySchema)) as HelpReplay,
};

export function plainHelpError(err: unknown): string {
  return err instanceof HelpApiError ? err.message : HELP_GENERIC;
}
