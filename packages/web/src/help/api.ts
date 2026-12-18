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
  HELP_LENS_TIMEOUT_MS,
  HelpAllowanceSchema,
  HelpAssistantChatLensSchema,
  HelpCaseListSchema,
  HelpCaseResponseSchema,
  HelpLensResultSchema,
  HelpSettingsSchema,
  HelpStatusSchema,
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
  HELP_AGENT_API,
  HelpAgentResponseSchema,
  HelpCaseStepsSchema,
  HelpLiveLinesSchema,
  HelpMeSchema,
  HelpRepairResponseSchema,
  HelpRepairListSchema,
  type HelpAgentRequest,
  type HelpAgentResponse,
  type HelpCaseSteps,
  type HelpGoalStateInput,
  type HelpLiveLines,
  type HelpMe,
  type HelpRepairId,
  type HelpRepairRecord,
  type HelpRepairRequest,
  type HelpSettingsInput,
  HelpBoardSchema,
  HelpCheckNowSchema,
  HelpDeveloperCaseSchema,
  HelpReceiptSchema,
  type HelpAttachment,
  type HelpAttachmentRequest,
  type HelpBoard,
  type HelpCheckNow,
  type HelpDeveloperCase,
  type HelpReceipt,
  HelpSendResponseSchema,
  HelpAttachmentResponseSchema,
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
  status: (sessionId?: string | null): Promise<HelpStatus> => call(`${base}/status${sessionId ? `?session=${enc(sessionId)}` : ''}`, HelpStatusSchema),
  fileCase: async (req: CreateHelpCaseRequest): Promise<HelpCaseDetail> => (await call(`${base}/cases`, HelpCaseResponseSchema, json('POST', req))).case,
  enrichCase: async (code: string, req: EnrichHelpCaseRequest): Promise<HelpCaseDetail> =>
    (await call(`${base}/cases/${enc(code)}/enrich`, HelpCaseResponseSchema, json('POST', req))).case,
  /** The person's own cases, newest first. */
  listCases: async (): Promise<HelpCase[]> => (await call(`${base}/cases`, HelpCaseListSchema)).cases,
  getCase: async (idOrCode: string): Promise<HelpCaseDetail> => (await call(`${base}/cases/${enc(idOrCode)}`, HelpCaseResponseSchema)).case,
  /** One lens, with the 2-second limit on the device too. */
  lens: (name: HelpServerLens, sessionId?: string | null, timeoutMs = HELP_LENS_TIMEOUT_MS): Promise<HelpLensResult> =>
    call(`${base}/lens/${name}${sessionId ? `?session=${enc(sessionId)}` : ''}`, HelpLensResultSchema, { signal: timeoutSignal(timeoutMs) }),
  /** What the person typed to the assistant in a draft (decision 17). Stays inside the church. */
  assistantChat: (sessionId: string): Promise<HelpAssistantChatLens> =>
    call(`${base}/lens/assistant-chat?session=${enc(sessionId)}`, HelpAssistantChatLensSchema, { signal: timeoutSignal(HELP_LENS_TIMEOUT_MS) }),
  allowance: (): Promise<HelpAllowance> => call(`${base}/allowance`, HelpAllowanceSchema, { signal: timeoutSignal(HELP_LENS_TIMEOUT_MS) }),
  settings: (): Promise<HelpSettings> => call(`${base}/settings`, HelpSettingsSchema),
  saveSettings: (s: HelpSettingsInput): Promise<HelpSettings> => call(`${base}/settings`, HelpSettingsSchema, json('PUT', s)),
  /** The paused goal (any device), "try it while I watch" saved for later, and quiet memory. */
  me: (): Promise<HelpMe> => call(`${base}/me`, HelpMeSchema, { signal: timeoutSignal(4_000) }),
  setGoal: async (code: string, state: HelpGoalStateInput | null): Promise<HelpCaseDetail> => (await call(`${base}/cases/${enc(code)}/goal`, HelpCaseResponseSchema, json('PUT', { state }))).case,
  watch: async (code: string, state: 'later' | 'running' | 'done', prefix?: string, result?: 'went_through' | 'failed'): Promise<HelpCaseDetail> =>
    (await call(`${base}/cases/${enc(code)}/watch`, HelpCaseResponseSchema, json('POST', { state, ...(prefix ? { prefix } : {}), ...(result ? { result } : {}) }))).case,
  live: (code: string): Promise<HelpLiveLines> => call(`${base}/cases/${enc(code)}/live`, HelpLiveLinesSchema),
  steps: (code: string): Promise<HelpCaseSteps> => call(`${base}/cases/${enc(code)}/steps`, HelpCaseStepsSchema),
  repair: async (code: string, repair: HelpRepairId, req: HelpRepairRequest): Promise<HelpRepairRecord> =>
    (await call(`${base}/cases/${enc(code)}/repairs/${repair}`, HelpRepairResponseSchema, json('POST', req))).repair,
  repairs: async (code: string): Promise<HelpRepairRecord[]> => (await call(`${base}/cases/${enc(code)}/repairs`, HelpRepairListSchema)).repairs,
  /** One card from the agent, or why to use the scripted brain. Never waits longer than `timeoutMs`. */
  agent: (req: HelpAgentRequest, timeoutMs = 12_000): Promise<HelpAgentResponse> => call(HELP_AGENT_API, HelpAgentResponseSchema, { ...json('POST', req), signal: timeoutSignal(timeoutMs) }),
  // ---- slice 4: feedback, the Help board, the developer ----
  receipt: (code: string): Promise<HelpReceipt> => call(`${base}/cases/${enc(code)}/receipt`, HelpReceiptSchema),
  send: (code: string, opts: { confirmed?: boolean; change?: string } = {}): Promise<{ result: string; receipt: HelpReceipt }> =>
    call(`${base}/cases/${enc(code)}/send`, HelpSendResponseSchema, json('POST', { confirmed: opts.confirmed ?? true, ...(opts.change ? { change: opts.change } : {}) })),
  attach: async (code: string, req: HelpAttachmentRequest): Promise<HelpAttachment> =>
    (await call(`${base}/cases/${enc(code)}/attachments`, HelpAttachmentResponseSchema, json('POST', req))).attachment,
  attachmentUrl: (code: string, id: string): string => `${base}/cases/${enc(code)}/attachments/${enc(id)}`,
  board: (): Promise<HelpBoard> => call(`${base}/board`, HelpBoardSchema),
  /** Halley's status, in one sentence. */
  checkNow: (): Promise<HelpCheckNow> => call(`${base}/board/check`, HelpCheckNowSchema, json('POST', {})),
  developerCase: (idOrCode: string): Promise<HelpDeveloperCase> => call(`${base}/cases/${enc(idOrCode)}/developer`, HelpDeveloperCaseSchema),
  /** Check GitHub now (admins). */
  syncGitHub: (): Promise<HelpBoard> => call(`${base}/sync`, HelpBoardSchema, json('POST', {})),
  retryOutbox: (id: string): Promise<HelpBoard> => call(`${base}/outbox/${enc(id)}/retry`, HelpBoardSchema, json('POST', {})),
  // Replay (slice 6)
  uploadReplay: (code: string, events: HelpEvent[]): Promise<HelpReplayUploadResponse> => call(`${base}/cases/${enc(code)}/replay`, HelpReplayUploadResponseSchema, json('POST', { events })),
  replay: async (idOrCode: string, masked = false): Promise<HelpReplay> => (await call(`${base}/cases/${enc(idOrCode)}/replay${masked ? '?masked=1' : ''}`, HelpReplaySchema)) as HelpReplay,
};

export function plainHelpError(err: unknown): string {
  return err instanceof HelpApiError ? err.message : HELP_GENERIC;
}
