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
  HELP_AGENT_API,
  HelpAgentResponseSchema,
  HelpAskPersonResponseSchema,
  HelpCaseStepsSchema,
  HelpListenListSchema,
  HelpLiveLinesSchema,
  HelpMeSchema,
  HelpRepairResponseSchema,
  HelpRepairListSchema,
  type HelpAgentRequest,
  type HelpAgentResponse,
  type HelpAskPersonResponse,
  type HelpCaseSteps,
  type HelpGoalStateInput,
  type HelpListen,
  type HelpLiveLines,
  type HelpMe,
  type HelpRepairId,
  type HelpRepairRecord,
  type HelpRepairRequest,
  type HelpSettingsInput,
  HelpBoardSchema,
  HelpCheckNowSchema,
  HelpDeveloperCaseSchema,
  HelpHealthBoardSchema,
  HelpJoyCardSchema,
  HelpPersonFailuresSchema,
  HelpReceiptSchema,
  HelpRetentionSchema,
  HelpTrackerSchema,
  type HelpAsk,
  type HelpAttachment,
  type HelpAttachmentRequest,
  type HelpBoard,
  type HelpCheckNow,
  type HelpDeveloperCase,
  type HelpFixedMessage,
  type HelpHealthBoard,
  type HelpJoyCard,
  type HelpPersonFailures,
  type HelpReceipt,
  type HelpRetention,
  type HelpTracker,
  HelpSendResponseSchema,
  HelpAttachmentResponseSchema,
  HelpAskResponseSchema,
  HelpPeopleSchema,
  HelpFixedApproveResponseSchema,
} from '@halley/shared';
import { HelpOfficeCardSchema, HelpOutageListSchema, HelpPracticeResponseSchema, HelpRealStopResponseSchema, HelpRealStopStatusSchema, type HelpOfficeCard, type HelpOutage, type HelpPractice, type HelpPracticeState, type HelpRealStopStatus } from '@halley/shared';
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
  saveSettings: (s: HelpSettingsInput): Promise<HelpSettings> => call(`${base}/settings`, HelpSettingsSchema, json('PUT', s)),
  /** The paused goal (any device), "try it while I watch" saved for later, and quiet memory. */
  me: (): Promise<HelpMe> => call(`${base}/me`, HelpMeSchema, { signal: timeoutSignal(4_000) }),
  setGoal: async (code: string, state: HelpGoalStateInput | null): Promise<HelpCaseDetail> => (await call(`${base}/cases/${enc(code)}/goal`, HelpCaseResponseSchema, json('PUT', { state }))).case,
  askPerson: (code: string): Promise<HelpAskPersonResponse> => call(`${base}/cases/${enc(code)}/ask-person`, HelpAskPersonResponseSchema, json('POST', {})),
  watch: async (code: string, state: 'later' | 'running' | 'done', prefix?: string): Promise<HelpCaseDetail> =>
    (await call(`${base}/cases/${enc(code)}/watch`, HelpCaseResponseSchema, json('POST', { state, ...(prefix ? { prefix } : {}) }))).case,
  live: (code: string): Promise<HelpLiveLines> => call(`${base}/cases/${enc(code)}/live`, HelpLiveLinesSchema),
  steps: (code: string): Promise<HelpCaseSteps> => call(`${base}/cases/${enc(code)}/steps`, HelpCaseStepsSchema),
  repair: async (code: string, repair: HelpRepairId, req: HelpRepairRequest): Promise<HelpRepairRecord> =>
    (await call(`${base}/cases/${enc(code)}/repairs/${repair}`, HelpRepairResponseSchema, json('POST', req))).repair,
  repairs: async (code: string): Promise<HelpRepairRecord[]> => (await call(`${base}/cases/${enc(code)}/repairs`, HelpRepairListSchema)).repairs,
  /** One card from the agent, or why to use the scripted brain. Never waits longer than `timeoutMs`. */
  agent: (req: HelpAgentRequest, timeoutMs = 12_000): Promise<HelpAgentResponse> => call(HELP_AGENT_API, HelpAgentResponseSchema, { ...json('POST', req), signal: timeoutSignal(timeoutMs) }),
  listens: async (): Promise<HelpListen[]> => (await call(`${base}/listen`, HelpListenListSchema)).listening,
  listen: async (kind: 'person' | 'draft', target: string, hours = 24): Promise<HelpListen[]> => (await call(`${base}/listen`, HelpListenListSchema, json('POST', { kind, target, hours }))).listening,
  stopListening: async (kind: 'person' | 'draft', target: string): Promise<HelpListen[]> => (await call(`${base}/listen`, HelpListenListSchema, json('DELETE', { kind, target }))).listening,
  // ---- slice 4: feedback, the tracker, Joy's board, the developer ----
  receipt: (code: string): Promise<HelpReceipt> => call(`${base}/cases/${enc(code)}/receipt`, HelpReceiptSchema),
  send: (code: string, opts: { confirmed?: boolean; change?: string } = {}): Promise<{ result: string; receipt: HelpReceipt; tracker: HelpTracker }> =>
    call(`${base}/cases/${enc(code)}/send`, HelpSendResponseSchema, json('POST', { confirmed: opts.confirmed ?? true, ...(opts.change ? { change: opts.change } : {}) })),
  attach: async (code: string, req: HelpAttachmentRequest): Promise<HelpAttachment> =>
    (await call(`${base}/cases/${enc(code)}/attachments`, HelpAttachmentResponseSchema, json('POST', req))).attachment,
  attachmentUrl: (code: string, id: string): string => `${base}/cases/${enc(code)}/attachments/${enc(id)}`,
  tracker: (idOrCode: string): Promise<HelpTracker> => call(`${base}/cases/${enc(idOrCode)}/tracker`, HelpTrackerSchema),
  still: (idOrCode: string, still: boolean): Promise<HelpTracker> => call(`${base}/cases/${enc(idOrCode)}/still`, HelpTrackerSchema, json('POST', { still })),
  answerAsk: async (askId: string, choice: string): Promise<HelpAsk> => (await call(`${base}/asks/${enc(askId)}/answer`, HelpAskResponseSchema, json('POST', { choice }))).ask,
  board: (): Promise<HelpBoard> => call(`${base}/board`, HelpBoardSchema),
  card: (idOrCode: string): Promise<HelpJoyCard> => call(`${base}/cases/${enc(idOrCode)}/card`, HelpJoyCardSchema),
  reply: (caseIds: string[], body: string): Promise<unknown> => call(`${base}/board/reply`, null, json('POST', { caseIds, body })),
  forward: async (idOrCode: string, kind: 'text' | 'email' | 'call', body: string): Promise<HelpCaseDetail> =>
    (await call(`${base}/cases/${enc(idOrCode)}/forward`, HelpCaseResponseSchema, json('POST', { kind, body }))).case,
  sameAs: async (idOrCode: string, code: string): Promise<HelpCaseDetail> => (await call(`${base}/cases/${enc(idOrCode)}/same-as`, HelpCaseResponseSchema, json('POST', { code }))).case,
  sendToDeveloper: (idOrCode: string, reason?: string): Promise<unknown> => call(`${base}/cases/${enc(idOrCode)}/send-to-developer`, null, json('POST', reason ? { reason } : {})),
  sorted: (idOrCode: string): Promise<unknown> => call(`${base}/cases/${enc(idOrCode)}/sorted`, null, json('POST', {})),
  people: async (): Promise<Array<{ email: string; name: string }>> => (await call(`${base}/board/people`, HelpPeopleSchema)).people,
  personFailures: (email: string): Promise<HelpPersonFailures> => call(`${base}/board/person?email=${enc(email)}`, HelpPersonFailuresSchema),
  newCaseFor: async (req: { email?: string; name?: string; code?: string; words?: string }): Promise<HelpCaseDetail> =>
    (await call(`${base}/board/new-case`, HelpCaseResponseSchema, json('POST', req))).case,
  checkNow: (): Promise<HelpCheckNow> => call(`${base}/board/check`, HelpCheckNowSchema, json('POST', {})),
  developerCase: (idOrCode: string): Promise<HelpDeveloperCase> => call(`${base}/cases/${enc(idOrCode)}/developer`, HelpDeveloperCaseSchema),
  healthBoard: (): Promise<HelpHealthBoard> => call(`${base}/health-board`, HelpHealthBoardSchema),
  /** `anyway`: the one-tap "Can't be replayed, send anyway" (decision 23; recorded with who and why). */
  /** Decision 43: tell the people "Halley is answering again; please try once more" (no replay check). */
  answeringAgain: (issueId: string): Promise<unknown> => call(`${base}/issues/${enc(issueId)}/answering-again`, null, json('POST', {})),
  approveFixed: async (issueId: string, opts: { anyway?: boolean } = {}): Promise<HelpFixedMessage> =>
    (await call(`${base}/issues/${enc(issueId)}/fixed-message/approve`, HelpFixedApproveResponseSchema, json('POST', opts.anyway ? { anyway: true } : {}))).fixedMessage,
  syncGitHub: (): Promise<HelpHealthBoard> => call(`${base}/sync`, HelpHealthBoardSchema, json('POST', {})),
  retryOutbox: (id: string): Promise<HelpHealthBoard> => call(`${base}/outbox/${enc(id)}/retry`, HelpHealthBoardSchema, json('POST', {})),
  retention: (): Promise<HelpRetention> => call(`${base}/retention`, HelpRetentionSchema),
  saveRetention: (r: Partial<HelpRetention>): Promise<HelpRetention> => call(`${base}/retention`, HelpRetentionSchema, json('PUT', r)),
  inboundEmails: async (): Promise<Array<{ id: string; from: string; subject: string; receivedAt: string }>> =>
    ((await call(`${base}/inbound-emails`, null)) as { emails: Array<{ id: string; from: string; subject: string; receivedAt: string }> }).emails,
  // ---- slice 5: broken days ----
  /** The address the practice switch never breaks: is a rehearsal on (decision 47: a real stop is announced here)? */
  practiceNow: async (): Promise<HelpPractice | null> => (await call(`${base}/practice/now`, HelpPracticeResponseSchema, { signal: timeoutSignal(4_000) })).practice,
  practice: async (): Promise<HelpPractice | null> => (await call(`${base}/practice`, HelpPracticeResponseSchema)).practice,
  practiceOn: async (state: HelpPracticeState, minutes: number): Promise<HelpPractice | null> => (await call(`${base}/practice`, HelpPracticeResponseSchema, json('PUT', { state, minutes }))).practice,
  practiceOff: async (): Promise<null> => {
    await call(`${base}/practice`, HelpPracticeResponseSchema, json('DELETE'));
    return null;
  },
  /** Decision 29: whether Halley can really stop and come back here, and the last real stop. */
  realStop: (): Promise<HelpRealStopStatus> => call(`${base}/practice/real-stop`, HelpRealStopStatusSchema),
  realStopNow: (minutes: number): Promise<{ stopping: boolean; until: string }> => call(`${base}/practice/real-stop`, HelpRealStopResponseSchema, json('PUT', { minutes })),
  outages: async (): Promise<HelpOutage[]> => (await call(`${base}/outages`, HelpOutageListSchema)).outages,
  officeCard: (): Promise<HelpOfficeCard> => call(`${base}/office-card`, HelpOfficeCardSchema),
  officeCardPrinted: (): Promise<HelpOfficeCard> => call(`${base}/office-card/printed`, HelpOfficeCardSchema, json('POST', {})),
  /** "Yes, this was mine": a case filed under this person while their sign-in had expired. */
  // Replay (slice 6)
  uploadReplay: (code: string, events: HelpEvent[]): Promise<HelpReplayUploadResponse> => call(`${base}/cases/${enc(code)}/replay`, HelpReplayUploadResponseSchema, json('POST', { events })),
  replay: async (idOrCode: string, masked = false): Promise<HelpReplay> => (await call(`${base}/cases/${enc(idOrCode)}/replay${masked ? '?masked=1' : ''}`, HelpReplaySchema)) as HelpReplay,
  claim: async (code: string): Promise<HelpCaseDetail> => (await call(`${base}/cases/${enc(code)}/claim`, HelpCaseResponseSchema, json('POST', {}))).case,
};

export type { HelpOfficeCard };

export function plainHelpError(err: unknown): string {
  return err instanceof HelpApiError ? err.message : HELP_GENERIC;
}
