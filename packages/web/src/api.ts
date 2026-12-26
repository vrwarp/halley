import type {
  AdminModelsResponseDto,
  AllowlistEntryDto,
  AstroAuditReportDto,
  ChangeCardDto,
  CheckpointInfo,
  CreatePageRequest,
  CreatePageResultDto,
  EditorSessionDto,
  EscalationEstimateDto,
  UpdateRuntimeModelConfigRequestDto,
  GitFileChange,
  LiveHistoryEntryDto,
  MergeReviewStateDto,
  ProposalCommentDto,
  PublishSnapshotDto,
  OptimizeAiEstimateDto,
  PageCreationOptionsDto,
  PageRequestMetadata,
  SiteRouteEntryDto,
  SpendStatusDto,
  GoogleResourceAttachment,
  StagedAttachment,
  TranscriptEntryDto,
  UserDto,
  VerificationCheckResult,
  VisualDiffPageDto,
  WorkflowBranchDto,
} from '@halley/shared';
import type { PageVisibility } from '@halley/shared';
import { tracedFetch } from './help/traced-fetch.js';

/** Error thrown by {@link apiFetch}; carries the HTTP status (0 for network failures). */
export class ApiError extends Error {
  readonly status: number;
  readonly url: string;
  readonly detail: string;
  constructor(message: string, status: number, url: string, detail?: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.url = url;
    this.detail = detail ?? message;
  }
}

export function isAbortError(err: unknown): boolean {
  return err instanceof DOMException && err.name === 'AbortError';
}

/** `error` string from a JSON error body; undefined for non-JSON bodies (e.g. a proxy HTML page). */
function serverErrorMessage(raw: string): string | undefined {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch (err) {
    // Expected: non-JSON error bodies (proxy/HTML pages). Anything else is a real bug.
    if (err instanceof SyntaxError) return undefined;
    throw err;
  }
  const error = (data as { error?: unknown } | null)?.error;
  return typeof error === 'string' && error ? error : undefined;
}

/** The request itself: network failures become an `ApiError` too. */
async function send(url: string, init?: RequestInit, signal?: AbortSignal): Promise<Response> {
  let res: Response;
  try {
    // Request id + flight recorder (Halley Help); behaves exactly like fetch
    res = await tracedFetch(url, signal ? { ...init, signal } : init);
  } catch (err) {
    if (isAbortError(err)) throw err;
    throw new ApiError(
      "Halley's server didn't answer.",
      0,
      url,
      `Network error contacting ${url}: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!res.ok) {
    const serverMessage = serverErrorMessage(await res.text());
    throw new ApiError(
      serverMessage || "That didn't work.",
      res.status,
      url,
      serverMessage ? `${serverMessage} (HTTP ${res.status})` : `Request failed (HTTP ${res.status})`,
    );
  }
  return res;
}

async function apiFetch<T>(url: string, init?: RequestInit, signal?: AbortSignal): Promise<T> {
  const res = await send(url, init, signal);
  const raw = await res.text();
  if (res.status === 204) return undefined as T;
  try {
    return JSON.parse(raw) as T;
  } catch {
    const ct = res.headers.get('content-type') ?? 'unknown content-type';
    throw new ApiError(
      "Halley's server sent an unexpected answer.",
      res.status,
      url,
      `Unexpected non-JSON response from ${url} (HTTP ${res.status}, ${ct})`,
    );
  }
}

export interface AuthMeResponse {
  authenticated: boolean;
  devLoginEnabled?: boolean;
  googleEnabled?: boolean;
  repo: string;
  baseBranch?: string;
  user?: UserDto;
  spend?: SpendStatusDto;
  /** How long the server keeps idle Browse & Ask chats and old workspaces, in days. */
  retention?: { browseDays: number; archiveDays: number };
}

export interface PriorThreadDto {
  parentSessionId: string;
  parentTitle: string;
  parentStatus: string;
  parentPublishedAt: string;
  entries: TranscriptEntryDto[];
}

export const api = {
  me: (signal?: AbortSignal) => apiFetch<AuthMeResponse>('/api/auth/me', undefined, signal),
  devLogin: (email?: string, name?: string) =>
    apiFetch<{ user: UserDto; spend: SpendStatusDto }>('/api/auth/dev-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, name }),
    }),
  logout: () => apiFetch<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),
  updatePreferences: (persona: 'non-technical' | 'developer') =>
    apiFetch<{ user: UserDto }>('/api/auth/preferences', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ persona }),
    }),

  listSessions: (signal?: AbortSignal) =>
    apiFetch<{ sessions: EditorSessionDto[]; spend: SpendStatusDto }>('/api/sessions', undefined, signal),
  listHistory: () => apiFetch<{ entries: LiveHistoryEntryDto[] }>('/api/history'),
  /** A published edit's request, summary and pages, for the "Earlier edit" picker's preview. */
  earlierEditPreview: (id: string) => apiFetch<{ earlierEdit: EarlierEditDto }>(`/api/sessions/${id}/earlier-edit`),
  /** Attach a published edit to this session's next message (staged as a small Markdown file). */
  attachEarlierEdit: (sessionId: string, sourceSessionId: string) =>
    apiFetch<{ attachment: StagedAttachment }>(`/api/sessions/${sessionId}/earlier-edits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sourceSessionId }),
    }),
  /** Edits matching every word of `q` (title, who asked, publish date, pages, summary, original request), newest first. */
  searchSessions: (q: string, opts: { publishedOnly?: boolean } = {}) =>
    apiFetch<{ results: SessionSearchResult[] }>(`/api/sessions/search?q=${encodeURIComponent(q)}${opts.publishedOnly ? '&published=1' : ''}`),
  createSession: (title?: string, kind: 'edit' | 'browse' = 'edit') =>
    apiFetch<{ session: EditorSessionDto }>('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...(title ? { title } : {}), kind }),
    }),
  promoteSession: (id: string, body: { title: string; applyPrompt?: string }) =>
    apiFetch<{ session: EditorSessionDto }>(`/api/sessions/${encodeURIComponent(id)}/promote`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  refreshBrowseSession: (id: string) =>
    apiFetch<{ ok?: boolean; alreadyUpToDate?: boolean; baseSha?: string; prevBaseSha?: string }>(
      `/api/sessions/${encodeURIComponent(id)}/sync/refresh-browse`,
      { method: 'POST' },
    ),
  renameSession: (id: string, title: string) =>
    apiFetch<{ session: EditorSessionDto }>(`/api/sessions/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    }),
  getSession: (id: string, signal?: AbortSignal) =>
    apiFetch<{ session: EditorSessionDto; spend: SpendStatusDto }>(`/api/sessions/${id}`, undefined, signal),
  wakeSession: (id: string) =>
    apiFetch<{ session: EditorSessionDto }>(`/api/sessions/${id}/wake`, { method: 'POST' }),
  restartSession: (id: string) =>
    apiFetch<{ session: EditorSessionDto }>(`/api/sessions/${id}/restart`, { method: 'POST' }),
  duplicateSession: (id: string, opts?: { title?: string }) =>
    apiFetch<{ session: EditorSessionDto }>(`/api/sessions/${id}/duplicate`, {
      method: 'POST',
      ...(opts?.title?.trim()
        ? {
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: opts.title.trim() }),
          }
        : {}),
    }),
  revertPublication: (body: {
    sessionId?: string;
    sha?: string;
    shas?: string[];
    reason: string;
    title?: string;
  }) =>
    apiFetch<{ session: EditorSessionDto; revertResult?: Record<string, unknown> | null }>(
      '/api/sessions/revert',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    ),
  retryDeploy: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/sessions/${id}/retry-deploy`, { method: 'POST' }),
  takeoverSession: (id: string) =>
    apiFetch<{ session: EditorSessionDto }>(`/api/sessions/${id}/takeover`, { method: 'POST' }),
  submitProposal: (id: string, body: { title?: string; note?: string }) =>
    apiFetch<{ session: EditorSessionDto }>(`/api/sessions/${id}/proposal/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  withdrawProposal: (id: string) =>
    apiFetch<{ session: EditorSessionDto }>(`/api/sessions/${id}/proposal/withdraw`, { method: 'POST' }),
  requestProposalChanges: (id: string, feedback: string) =>
    apiFetch<{ session: EditorSessionDto }>(`/api/sessions/${id}/proposal/request-changes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ feedback }),
    }),
  listProposalComments: (id: string) =>
    apiFetch<{ comments: ProposalCommentDto[] }>(`/api/sessions/${id}/proposal/comments`),
  addProposalComment: (id: string, body: string) =>
    apiFetch<{ comment: ProposalCommentDto }>(`/api/sessions/${id}/proposal/comments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ body }),
    }),
  deleteSession: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/sessions/${id}`, { method: 'DELETE' }),

  getRoutes: (id: string) =>
    apiFetch<{ routes: SiteRouteEntryDto[] }>(`/api/sessions/${id}/routes`),
  getPageOptions: (id: string) =>
    apiFetch<PageCreationOptionsDto>(`/api/sessions/${id}/page-options`),
  createPage: (id: string, req: CreatePageRequest) =>
    apiFetch<CreatePageResultDto>(`/api/sessions/${id}/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req),
    }),
  retryPageRequest: (id: string, pageRequestId: string, viewport?: 'desktop' | 'tablet' | 'mobile') =>
    apiFetch<{ ok: boolean; pageRequest?: PageRequestMetadata }>(
      `/api/sessions/${id}/pages/${encodeURIComponent(pageRequestId)}/retry`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ viewport }),
      },
    ),
  deletePage: (id: string, route: string) =>
    apiFetch<{ ok: boolean; deletedFile: string }>(
      `/api/sessions/${id}/pages?route=${encodeURIComponent(route)}`,
      { method: 'DELETE' },
    ),
  setPageVisibility: (
    id: string,
    route: string,
    visibility: PageVisibility,
    viewport?: 'desktop' | 'tablet' | 'mobile',
  ) =>
    apiFetch<{ ok: boolean; route: string; visibility: PageVisibility; unlisted: boolean; file: string }>(
      `/api/sessions/${id}/pages/visibility`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ route, visibility, viewport }),
      },
    ),
  renamePage: (id: string, fromRoute: string, toSection: string, toSlug: string) =>
    apiFetch<{
      ok: boolean;
      fromRoute: string;
      toRoute: string;
      file: string;
      updatedReferencesCount: number;
    }>(`/api/sessions/${id}/pages/rename`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fromRoute, toSection, toSlug }),
    }),
  getChanges: (id: string) =>
    apiFetch<{ changes: GitFileChange[]; checkpoints: CheckpointInfo[] }>(`/api/sessions/${id}/changes`),
  getReview: (
    id: string,
    screenshots = false,
    viewport: 'desktop' | 'mobile' = 'desktop',
    activeRoute?: string,
  ) => {
    const qs = new URLSearchParams({
      screenshots: screenshots ? '1' : '0',
      viewport,
    });
    if (activeRoute) qs.set('activeRoute', activeRoute);
    return apiFetch<{
      cards: ChangeCardDto[];
      pages: VisualDiffPageDto[];
      targetRoutes?: string[];
      mergeReview: MergeReviewStateDto | null;
      baseSha: string;
      prevBaseSha: string | null;
    }>(`/api/sessions/${id}/review?${qs.toString()}`);
  },
  getPublishSnapshot: (id: string) =>
    apiFetch<{ snapshot: PublishSnapshotDto | null; capturing: boolean }>(
      `/api/sessions/${id}/publish-snapshot`,
    ),
  getReviewScreenshot: (
    id: string,
    opts: {
      route: string;
      viewport: 'desktop' | 'mobile';
      signal?: AbortSignal;
    },
  ) => {
    const qs = new URLSearchParams({
      route: opts.route,
      viewport: opts.viewport,
    });
    return apiFetch<{ page: VisualDiffPageDto }>(
      `/api/sessions/${id}/review/screenshot?${qs.toString()}`,
      opts.signal ? { signal: opts.signal } : undefined,
    );
  },
  getUpstreamStatus: (id: string) =>
    apiFetch<{
      behind: boolean;
      latestMainSha: string;
      newerCommits: Array<{ sha: string; shortSha: string; author: string; date: string; subject: string }>;
      coEditors: Array<{
        sessionId: string;
        title: string;
        ownerName: string;
        changedFilesCount: number;
        overlappingFiles: string[];
      }>;
    }>(`/api/sessions/${id}/upstream-status`),
  syncSession: (
    id: string,
    opts?: {
      kind?: 'sync' | 'publish' | 'revert';
      autoSyncOnly?: boolean;
      autoApplyCleanOnly?: boolean;
    },
  ) =>
    apiFetch<{
      review?: MergeReviewStateDto;
      heldForUser?: boolean;
      overlapCount?: number;
    }>(`/api/sessions/${id}/sync`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(opts ?? {}),
    }),
  chooseSyncConflicts: (
    id: string,
    choices: Array<{ recordId: string; optionId: string; customInstruction?: string }>,
  ) =>
    apiFetch<{ review: MergeReviewStateDto }>(`/api/sessions/${id}/sync/choose`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ choices }),
    }),
  undoSync: (id: string, targetSha?: string) =>
    apiFetch<{ ok: boolean }>(`/api/sessions/${id}/sync/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetSha }),
    }),
  dismissSyncReview: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/sessions/${id}/sync/dismiss`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    }),
  estimateEscalation: (id: string, body: { recordIds?: string[]; userNote?: string }) =>
    apiFetch<{ estimate: EscalationEstimateDto }>(`/api/sessions/${id}/sync/estimate-escalation`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  escalateMerge: (
    id: string,
    body: { recordIds?: string[]; userNote?: string; ceilingUsd?: number },
  ) =>
    apiFetch<{ review: MergeReviewStateDto }>(`/api/sessions/${id}/sync/escalate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  applyAdvancedMerge: (id: string, picks: Array<{ path: string; use: 'advanced' | 'first' }>) =>
    apiFetch<{ review: MergeReviewStateDto }>(`/api/sessions/${id}/sync/apply-advanced`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ picks }),
    }),
  revertFile: (id: string, filePath: string) =>
    apiFetch<{ ok: boolean }>(`/api/sessions/${id}/revert-file`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: filePath }),
    }),
  /** Steps back one change; the workspace picks the target so repeated presses keep going back. */
  undoLast: (id: string) =>
    apiFetch<{ ok: boolean; checkpoint: CheckpointInfo | null; nothingToUndo?: boolean }>(`/api/sessions/${id}/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ last: true }),
    }),
  undoCheckpoint: (id: string, targetSha: string) =>
    apiFetch<{ ok: boolean; checkpoint: CheckpointInfo | null }>(`/api/sessions/${id}/undo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ targetSha }),
    }),
  runVerify: (id: string) =>
    apiFetch<{ allPassed: boolean; results: VerificationCheckResult[] }>(
      `/api/sessions/${id}/verify`,
      { method: 'POST' },
    ),
  uploadImage: async (id: string, file: File): Promise<StagedAttachment> => {
    const fd = new FormData();
    fd.append('file', file);
    const data = await apiFetch<{ attachment: StagedAttachment }>(`/api/sessions/${id}/uploads`, {
      method: 'POST',
      body: fd,
    });
    return data.attachment;
  },
  inspectGoogleUrl: async (id: string, url: string): Promise<GoogleResourceAttachment> => {
    const data = await apiFetch<{ resource: GoogleResourceAttachment }>(
      `/api/sessions/${id}/google/inspect`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url }),
      },
    );
    return data.resource;
  },
  publish: (
    id: string,
    title: string,
    summary: string,
    opts?: { excludePaths?: string[]; background?: boolean },
  ) =>
    apiFetch<{ ok: boolean; started?: boolean }>(`/api/sessions/${id}/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title,
        summary,
        ...(opts?.excludePaths && opts.excludePaths.length > 0
          ? { excludePaths: opts.excludePaths }
          : {}),
        background: opts?.background ?? true,
      }),
    }),
  fixWithPi: (id: string, errorSummary: string, logs?: string) =>
    apiFetch<{ ok: boolean }>(`/api/sessions/${id}/fix-with-pi`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ errorSummary, logs }),
    }),
  sendClientMessage: (id: string, msg: unknown) =>
    apiFetch<{ ok: boolean }>(`/api/sessions/${id}/prompt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(msg),
    }),
  getTranscript: (id: string, signal?: AbortSignal) =>
    apiFetch<{
      entries: TranscriptEntryDto[];
      live: import('@halley/shared').LiveRunStateDto;
      volumeExpired?: boolean;
      priorThread?: PriorThreadDto | null;
      pageRequests?: PageRequestMetadata[];
    }>(`/api/sessions/${id}/transcript`, undefined, signal),
  getDebugTrace: (id: string) =>
    apiFetch<import('@halley/shared').DebugTraceDto>(`/api/sessions/${id}/debug-trace`),
  /** The trace as a .zip: `trace.json` and the images the agent saw. */
  downloadDebugTrace: async (id: string): Promise<Blob> =>
    (await send(`/api/sessions/${id}/debug-trace?format=zip`)).blob(),

  adminOverview: () =>
    apiFetch<{
      allowlist: AllowlistEntryDto[];
      users: UserDto[];
      dailyCapUsd: number;
      todaySpend: Array<{
        userId: string;
        email: string;
        name: string;
        isAdmin: number;
        costUsd: number;
        inputTokens: number;
        outputTokens: number;
        extraGrantedUsd: number;
      }>;
      spendByPurpose?: Array<{
        purpose: string;
        requestCount: number;
        costUsd: number;
        inputTokens: number;
        outputTokens: number;
      }>;
      sessions: EditorSessionDto[];
    }>('/api/admin/overview'),
  addAllowlist: (kind: 'email' | 'domain', value: string, role: 'contributor' | 'editor' = 'editor') =>
    apiFetch<{ entry: AllowlistEntryDto }>('/api/admin/allowlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind, value, role }),
    }),
  removeAllowlist: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/admin/allowlist/${id}`, { method: 'DELETE' }),
  setDailyCap: (dailyCapUsd: number) =>
    apiFetch<{ dailyCapUsd: number }>('/api/admin/cap', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dailyCapUsd }),
    }),
  grantExtra: (userId: string, extraUsd = 10) =>
    apiFetch<{ ok: boolean }>(`/api/admin/users/${userId}/grant-extra`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ extraUsd }),
    }),
  sleepSession: (id: string) =>
    apiFetch<{ ok: boolean }>(`/api/admin/sessions/${id}/sleep`, { method: 'POST' }),

  adminGetModels: (refresh = false) =>
    apiFetch<AdminModelsResponseDto>(`/api/admin/models${refresh ? '?refresh=1' : ''}`),
  adminUpdateModels: (body: UpdateRuntimeModelConfigRequestDto) =>
    apiFetch<AdminModelsResponseDto>('/api/admin/models', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  adminResetModels: () =>
    apiFetch<AdminModelsResponseDto>('/api/admin/models', { method: 'DELETE' }),

  adminOptimizeLatest: () =>
    apiFetch<{
      report: AstroAuditReportDto | null;
      defaultModelId: string;
      escalationModelId: string;
      aiCeilingUsd: number;
    }>('/api/admin/optimize/latest'),
  adminOptimizeScan: (force = false) =>
    apiFetch<{
      report: AstroAuditReportDto;
      defaultModelId: string;
      escalationModelId: string;
    }>('/api/admin/optimize/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force }),
    }),
  adminOptimizeAiEstimate: (sha: string) =>
    apiFetch<{ estimate: OptimizeAiEstimateDto }>('/api/admin/optimize/ai-estimate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sha }),
    }),
  adminOptimizeAiReview: (sha: string) =>
    apiFetch<{ report: AstroAuditReportDto }>('/api/admin/optimize/ai-review', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sha }),
    }),
  adminCreateWorkflowBranch: (body: { sha: string; findingIds: string[] }) =>
    apiFetch<{ result: WorkflowBranchDto }>('/api/admin/optimize/workflow-branch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  adminCreateOptimizationDraft: (body: {
    sha: string;
    findingIds: string[];
    useEscalationModel?: boolean;
    title?: string;
  }) =>
    apiFetch<{ session: EditorSessionDto }>('/api/admin/optimize/create-draft', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),

  // --- Scheduled follow-ups ------------------------------------------------------------------
  followUps: (sessionId: string) =>
    apiFetch<{ followUps: Array<{ id: string; runAt: string; instruction: string; status: string; resultSessionId: string | null; createdBy: string | null }> }>(
      `/api/sessions/${encodeURIComponent(sessionId)}/follow-ups`,
    ),
  scheduleFollowUp: (sessionId: string, runAt: string, instruction: string) =>
    apiFetch<{ id: string }>(`/api/sessions/${encodeURIComponent(sessionId)}/follow-ups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ runAt, instruction }),
    }),
  cancelFollowUp: (id: string) => apiFetch<{ ok: boolean }>(`/api/follow-ups/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  // --- Email intake -------------------------------------------------------------------------
  pendingEmails: (sessionId: string) =>
    apiFetch<{ emails: PendingEmailDto[] }>(`/api/sessions/${encodeURIComponent(sessionId)}/emails/pending`),
  reviewEmails: (sessionId: string, body: { addIds: string[]; dismissIds: string[]; muteThread?: boolean }) =>
    apiFetch<{ sessionId: string; added: number; dismissed: number }>(`/api/sessions/${encodeURIComponent(sessionId)}/emails/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  requestHistory: (sessionId: string) => apiFetch<RequestHistoryDto>(`/api/sessions/${encodeURIComponent(sessionId)}/request-history`),
  headsUps: (sessionId: string) =>
    apiFetch<{ headsUps: Array<{ kind: string; message: string; file: string }> }>(`/api/sessions/${encodeURIComponent(sessionId)}/heads-ups`),
  heldEmails: () => apiFetch<{ held: HeldEmailDto[] }>('/api/email/held'),
  /** Sessions with emails waiting for review that the signed-in person can review (published ones too). */
  waitingEmails: () =>
    apiFetch<{ waiting: Array<{ sessionId: string; title: string; status: string; count: number; outsiders: number; latestAt: string }> }>('/api/email/waiting'),
  emailPeople: () => apiFetch<{ users: UserDto[] }>('/api/email/people'),
  claimHeld: (id: string, body: { forUserId?: string | null; suggestAlias?: boolean }) =>
    apiFetch<{ sessionId: string }>(`/api/email/held/${encodeURIComponent(id)}/claim`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  dismissHeld: (id: string) => apiFetch<{ ok: boolean }>(`/api/email/held/${encodeURIComponent(id)}/dismiss`, { method: 'POST' }),
  heldHtmlUrl: (id: string) => `/api/email/held/${encodeURIComponent(id)}/html`,
  myAliases: () =>
    apiFetch<{ aliases: Array<{ id: string; address: string; status: 'pending' | 'confirmed'; proposedByAdmin: boolean }>; mailbox: string | null }>('/api/me/email-aliases'),
  addMyAlias: (address: string) =>
    apiFetch<{ ok: boolean }>('/api/me/email-aliases', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ address }) }),
  confirmMyAlias: (id: string, token?: string) =>
    apiFetch<{ ok: boolean }>(`/api/me/email-aliases/${encodeURIComponent(id)}/confirm`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(token ? { token } : {}),
    }),
  removeMyAlias: (id: string) => apiFetch<{ ok: boolean }>(`/api/me/email-aliases/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  emailStatus: () => apiFetch<EmailStatusDto>('/api/admin/email/status'),
  updateEmailSettings: (patch: Partial<EmailSettingsDto>) =>
    apiFetch<{ settings: EmailSettingsDto }>('/api/admin/email/settings', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    }),
  generateEmailCert: () => apiFetch<{ thumbprint: string; notAfter: string }>('/api/admin/email/cert/generate', { method: 'POST' }),
  activateEmailCert: () => apiFetch<{ ok: boolean; detail: string }>('/api/admin/email/cert/activate', { method: 'POST' }),
  testEmailConnection: () =>
    apiFetch<{ access: { ok: boolean; detail: string }; canary: { ok: boolean; detail: string } | null }>('/api/admin/email/test', { method: 'POST' }),
  emailSelfTest: () => apiFetch<{ ok: boolean }>('/api/admin/email/selftest', { method: 'POST' }),
  emailPollNow: () => apiFetch<{ ok: boolean }>('/api/admin/email/poll', { method: 'POST' }),
  emailLog: (limit = 100) => apiFetch<{ emails: EmailLogRowDto[] }>(`/api/admin/email/log?limit=${limit}`),
  emailDeleteNow: (id: string) => apiFetch<{ ok: boolean }>(`/api/admin/email/log/${encodeURIComponent(id)}/delete`, { method: 'POST' }),
  emailFixtureUrl: (id: string) => `/api/admin/email/log/${encodeURIComponent(id)}/fixture`,
  emailEvents: (opts: { limit?: number; level?: 'warn' | 'error' } = {}) =>
    apiFetch<{ events: EmailEventDto[] }>(`/api/admin/email/events?limit=${opts.limit ?? 200}${opts.level ? `&level=${opts.level}` : ''}`),
  emailDiagnosticsUrl: () => '/api/admin/email/diagnostics',
  /** Admins: the recent log lines of the control plane, as a text file. */
  adminLogsUrl: () => '/api/admin/logs',
  emailSetupReport: () => apiFetch<{ setup: { report: SetupReportSummaryDto; importedAt: string; checks: SetupCheckDto[] } | null }>('/api/admin/email/setup-report'),
  uploadEmailSetupReport: (text: string) =>
    apiFetch<{ report: SetupReportSummaryDto; checks: SetupCheckDto[] }>('/api/admin/email/setup-report', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: text,
    }),
  setStaffEditor: (userId: string, isStaffEditor: boolean) =>
    apiFetch<{ ok: boolean }>(`/api/admin/users/${encodeURIComponent(userId)}/staff-editor`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isStaffEditor }),
    }),
  setUserRole: (userId: string, role: 'contributor' | 'editor') =>
    apiFetch<{ ok: boolean; user: UserDto }>(`/api/admin/users/${encodeURIComponent(userId)}/role`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role }),
    }),
  adminAliases: () => apiFetch<{ aliases: Array<{ id: string; address: string; status: string; userId: string; userName: string }> }>('/api/admin/email/aliases'),
  adminAddAlias: (userId: string, address: string) =>
    apiFetch<{ alias: unknown }>(`/api/admin/users/${encodeURIComponent(userId)}/email-aliases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ address }),
    }),
  adminRemoveAlias: (id: string) => apiFetch<{ ok: boolean }>(`/api/admin/email/aliases/${encodeURIComponent(id)}`, { method: 'DELETE' }),
};

export interface PendingEmailDto {
  id: string;
  from: string;
  fromName: string;
  subject: string;
  receivedAt: string;
  badge: 'staff' | 'editor' | 'outsider' | 'outsider_unverified' | 'failed_verification';
  defaultChecked: boolean;
  text: string;
  quoted: string;
  attachments: Array<{ filename: string; size: number }>;
}

export interface HeldEmailDto {
  id: string;
  from: string;
  fromName: string;
  subject: string;
  receivedAt: string;
  /** Why it is held, as a sentence. */
  why: string;
  spoof: boolean;
  authenticated: boolean;
  verdict: string | null;
  text: string;
  quoted: string;
  attachments: Array<{ filename: string; size: number }>;
  hasHtml: boolean;
  canSuggestAlias: boolean;
}

export interface RequestHistoryDto {
  owner: string | null;
  originalOwner: string | null;
  requestedBy: string | null;
  provenance: string | null;
  emails: Array<{ id: string; from: string; subject: string; receivedAt: string; status: string }>;
  publishedBy: string | null;
  publishedAt: string | null;
  reverts: Array<{ sessionId: string; by: string | null; at: string | null }>;
  parentSessionId: string | null;
}

export interface EmailSettingsDto {
  mode: 'off' | 'dry_run' | 'on';
  mailbox: string;
  tenantId: string;
  clientId: string;
  internalDomains: string[];
  canaryMailbox: string;
  webhookEnabled: boolean;
  maxSessionsPerUserPerDay: number;
  orgMonthlyBudgetUsd: number;
  /** Hour of the daily summary, in the church's time zone. */
  digestHour: number;
  standingInstructions: string;
  /** Mailing lists Halley reads; their drafts belong to `ownerUserId`. */
  watchedLists: Array<{ address: string; ownerUserId: string; instructions: string }>;
  /** The church's IANA time zone. */
  timeZone: string;
}

export interface EmailCertInfoDto {
  thumbprint: string;
  notAfter: string;
  daysLeft: number;
}

export interface EmailStatusDto {
  configured: boolean;
  mode: 'off' | 'dry_run' | 'on';
  driver: 'graph' | 'fixtures' | null;
  settings: EmailSettingsDto;
  cert: { active: EmailCertInfoDto | null; pending: EmailCertInfoDto | null };
  lastPollAt: string | null;
  lastPollOkAt: string | null;
  lastError: string | null;
  oldestUnprocessedMinutes: number | null;
  heldCount: number;
  pendingReviewCount: number;
  junkCount: number | null;
  webhook: { enabled: boolean; subscriptionId: string | null; expiresAt: string | null; lastNotificationAt: string | null; lastValidationAt: string | null; url: string; error: string | null };
  canary: { ok: boolean; detail: string; checkedAt: string } | null;
  selfTest: { ok: boolean; detail: string; at: string } | null;
  alertRecipients: Array<{ id: string; email: string; name: string }>;
  staffEditors: Array<{ id: string; email: string; name: string; isAdmin: boolean }>;
  /** When the self-test that is still under way was sent. */
  selfTestSentAt: string | null;
  /** The newest post from each mailing list, by address. */
  lastListPosts: Record<string, string>;
  issues: EmailIssueDto[];
}

/** `problem`: email doesn't work, or soon won't. `advice`: it works. */
export interface EmailIssueDto {
  kind: 'not_connected' | 'certificate' | 'mailbox' | 'waiting' | 'other_mailboxes' | 'admins' | 'budget';
  severity: 'problem' | 'advice';
  text: string;
}

export interface EmailLogRowDto {
  id: string;
  from: string;
  fromName: string;
  subject: string;
  receivedAt: string;
  folder: string;
  status: string;
  group: 'worked' | 'held' | 'ignored';
  /** What Halley did, in a few words. */
  did: string;
  /** What happened, one sentence each. */
  steps: string[];
  sessionId: string | null;
  /** The decision trail as the server wrote it, for support. */
  trace: string;
  attempts: number;
  lastError: string | null;
  purged: boolean;
}

export interface EmailEventDto {
  id: number;
  at: string;
  kind: string;
  level: 'info' | 'warn' | 'error';
  summary: string;
  detail: Record<string, unknown> | null;
}

export interface SetupCheckDto {
  level: 'ok' | 'warn' | 'fail';
  label: string;
  detail: string;
}

export interface SetupReportSummaryDto {
  scriptVersion?: string;
  startedAt?: string;
  finishedAt?: string;
  outcome?: string;
  signedInAs?: string | null;
  steps?: Array<{ step: string; status: string; detail: string }>;
}

export interface SessionSearchMatch {
  field: 'title' | 'who' | 'date' | 'pages' | 'summary' | 'request';
  snippet: string;
}

export interface SessionSearchResult {
  sessionId: string;
  title: string;
  ownerName: string | null;
  status: string;
  publishedAt: string | null;
  pages: string[];
  match: SessionSearchMatch | null;
}

export interface EarlierEditDto {
  sessionId: string;
  title: string;
  ownerName: string | null;
  publishedAt: string | null;
  pages: string[];
  request: string;
  summary: string;
}
