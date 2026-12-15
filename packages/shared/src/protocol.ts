import { z } from 'zod';

// Browse = the real site (links work). Edit = clicks select elements; editable
// static text gets an inline caret, and anything can be explicitly sent to chat.
export const PreviewModeSchema = z.enum(['browse', 'edit']);
export type PreviewMode = z.infer<typeof PreviewModeSchema>;

export const ElementContextSchema = z.object({
  file: z.string(),
  loc: z.string(),
  route: z.string(),
  tagName: z.string(),
  renderedText: z.string(),
  outerHTML: z.string(),
  reason: z.enum(['dynamic', 'selected']),
  /** Exact phrase the user highlighted inside the element, if any. */
  selectedText: z.string().optional(),
});
export type ElementContext = z.infer<typeof ElementContextSchema>;

/** Stable identity of a source-mapped element inside the preview. */
export const elementKey = (c: { file: string; loc: string }) => `${c.file}:${c.loc}`;

/** Plain-English element kind for non-technical maintainers (no raw HTML tags). */
export function friendlyElementKind(tagName: string): string {
  const t = tagName.toLowerCase();
  if (/^h[1-6]$/.test(t)) return 'Heading';
  if (t === 'p' || t === 'span' || t === 'strong' || t === 'em' || t === 'small') return 'Text';
  if (t === 'blockquote') return 'Quote';
  if (t === 'a') return 'Link';
  if (t === 'button') return 'Button';
  if (t === 'img' || t === 'picture' || t === 'svg') return 'Image';
  if (t === 'figure' || t === 'figcaption') return 'Caption';
  if (t === 'ul' || t === 'ol') return 'List';
  if (t === 'li') return 'List item';
  if (t === 'nav') return 'Navigation';
  if (t === 'header') return 'Header';
  if (t === 'footer') return 'Footer';
  if (t === 'table' || t === 'tr' || t === 'td' || t === 'th') return 'Table';
  if (t === 'form' || t === 'input' || t === 'textarea' || t === 'select') return 'Form';
  return 'Section';
}

export interface PreviewRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

// Parent -> Preview Iframe
export type PostMessageToPreview =
  | {
      type: 'halley:set-mode';
      mode: PreviewMode;
      readOnly: boolean;
      persona?: 'non-technical' | 'developer';
      touchLayout?: boolean;
      safeAreaBottom?: number;
    }
  | {
      type: 'halley:viewport';
      occludedBottom: number;
      visibleHeight: number;
    }
  | { type: 'halley:lock'; locked: boolean; reason?: string }
  | { type: 'halley:reload'; force?: boolean }
  | { type: 'halley:undo' }
  | { type: 'halley:redo' }
  /** Numbered markers for elements currently attached to the chat composer. */
  | { type: 'halley:pins'; pins: Array<{ key: string; n: number }> }
  /** Temporarily hide transient Edit-mode chrome during a screenshot grab while keeping pins visible. */
  | { type: 'halley:capture-mode'; active: boolean }
  /** Temporarily highlight an attached element (e.g. while hovering its chip). */
  | { type: 'halley:highlight'; key: string | null }
  /** Update the live progress text inside a newly created page placeholder. */
  | { type: 'halley:page-progress'; route: string; status: PageRequestStatus; message?: string }
  /** The answer to a `halley:request`, matched by `id`; `data` is the endpoint's JSON (or `{ error }`). */
  | { type: 'halley:response'; id: string; ok: boolean; status: number; data: unknown };

/**
 * The writes the preview may ask the app to make. The app maps each to a fixed endpoint for the
 * draft it has open (`POST /api/sessions/:id/editor/<action>`, or the session's restart route);
 * nothing else in a message chooses where a request goes.
 */
export const PREVIEW_EDITOR_ACTIONS = ['patch', 'mutate', 'undo', 'redo', 'upload-image'] as const;
export type PreviewEditorAction = (typeof PREVIEW_EDITOR_ACTIONS)[number];
export type PreviewRequestAction = PreviewEditorAction | 'restart';

// Preview Iframe -> Parent
export type PostMessageFromPreview =
  | { type: 'halley:ready'; route: string }
  /** Sent only when the user explicitly presses "Ask Halley…". `rect` is in iframe viewport coords. */
  | { type: 'halley:element-context'; context: ElementContext; rect?: PreviewRect }
  | { type: 'halley:patch-saved'; file: string; loc: string; summary: string }
  | { type: 'halley:route-changed'; route: string; fullPath: string; title: string }
  /** A same-origin link was clicked: the editor records the step in its own history, then navigates the frame. */
  | { type: 'halley:navigate-request'; href: string }
  | { type: 'halley:edit-error'; message: string }
  /** Sent whenever an element selection opens or closes in the preview (used to hide mobile chat bubble). */
  | { type: 'halley:selection-changed'; active: boolean }
  /** Sent on pointerdown/touchstart inside the preview iframe so mobile floating chat card can dismiss cleanly. */
  | { type: 'halley:preview-pointerdown' }
  /**
   * A write the preview wants made (see PREVIEW_EDITOR_ACTIONS). `body` is the JSON body for
   * `patch`/`mutate`; `file`/`existingSrc` are the form fields for `upload-image`.
   */
  | {
      type: 'halley:request';
      id: string;
      action: PreviewRequestAction;
      body?: unknown;
      file?: Blob;
      existingSrc?: string;
    }
  /** Sent by the starting and crash pages, which have no editor bridge. */
  | { type: 'halley:status'; state: 'starting' | 'crashed' }
  /**
   * Whether the page shows another site inside it (a video, a map). Those inherit the preview's
   * sandbox and may stay blank in the preview only; the app says so in one line.
   */
  | { type: 'halley:embeds'; present: boolean };

export const SessionStatusSchema = z.enum([
  'starting',
  'running',
  'sleeping',
  'merged',
  'published',
  'error',
]);
export type SessionStatus = z.infer<typeof SessionStatusSchema>;

export const BootStageSchema = z.enum([
  'queued',
  'claiming_warm',
  'syncing_repo',
  'checking_image',
  'pulling_image',
  'creating_container',
  'starting_container',
  'cloning_repo',
  'installing_deps',
  'starting_preview',
  'starting_ai',
  'ready',
  'error',
]);
export type BootStage = z.infer<typeof BootStageSchema>;

export interface BootProgressDto {
  stage: BootStage;
  message: string;
  detail?: string;
  startedAt: string;
  updatedAt: string;
  warmHit?: boolean;
  crashLoop?: boolean;
  oom?: boolean;
  retryAfterSec?: number;
}

export const SessionKindSchema = z.enum(['edit', 'continuation', 'revert', 'browse']);
export type SessionKind = z.infer<typeof SessionKindSchema>;

export const PublishStateSchema = z.enum([
  'idle',
  'verifying',
  'rebasing',
  'resolving_conflicts',
  'pushing_pr',
  'waiting_ci',
  'deploying_pages',
  'published',
  'failed_checks',
  'failed_conflict',
  'failed_ci',
  'failed_deploy',
]);
export type PublishState = z.infer<typeof PublishStateSchema>;

export const CheckpointInfoSchema = z.object({
  sha: z.string(),
  shortSha: z.string(),
  message: z.string(),
  summary: z.string(),
  timestamp: z.string(),
  author: z.string(),
  isSyncBoundary: z.boolean().optional(),
});
export type CheckpointInfo = z.infer<typeof CheckpointInfoSchema>;

export const GitFileChangeSchema = z.object({
  path: z.string(),
  status: z.enum(['modified', 'added', 'deleted', 'renamed', 'untracked']),
  additions: z.number(),
  deletions: z.number(),
  diff: z.string(),
});
export type GitFileChange = z.infer<typeof GitFileChangeSchema>;

export const VerificationCheckResultSchema = z.object({
  name: z.string(),
  command: z.string(),
  passed: z.boolean(),
  durationMs: z.number(),
  output: z.string(),
});
export type VerificationCheckResult = z.infer<typeof VerificationCheckResultSchema>;

/** Internal protocol version negotiated between control-plane and workspaces supervisor. */
export const WORKSPACE_HOST_PROTOCOL_VERSION = 2;

/**
 * Which workspaces host a draft lives on (docs/self-improvement.md): `normal` is production,
 * `improved` is the canary running the developer's latest build. Absent means `normal`.
 */
export const WorkspaceSideSchema = z.enum(['normal', 'improved']);
export type WorkspaceSide = z.infer<typeof WorkspaceSideSchema>;

/** How much of the self-improvement feature is on (`HALLEY_IMPROVEMENTS`). */
export const ImprovementsLevelSchema = z.enum(['off', 'reports', 'full']);
export type ImprovementsLevel = z.infer<typeof ImprovementsLevelSchema>;

/**
 * Control plane -> workspaces supervisor `POST /api/verify-commit`: run the site checks on exactly
 * `sha` of a draft branch in a throwaway workspace. The answer has the shape of the runner's
 * `/internal/verify` (`allPassed`, `results`, `headSha`).
 */
export const VerifyCommitRequestSchema = z.object({
  branch: z.string().regex(/^halley\/[A-Za-z0-9][A-Za-z0-9._-]*$/, 'expected a halley/* branch'),
  sha: z.string().regex(/^[0-9a-f]{40}$/, 'expected a full commit id'),
});
export type VerifyCommitRequest = z.infer<typeof VerifyCommitRequestSchema>;

export const PublishProgressPayloadSchema = z.object({
  state: PublishStateSchema,
  prNumber: z.number().nullable().optional(),
  prUrl: z.string().nullable().optional(),
  deployUrl: z.string().nullable().optional(),
  liveSiteUrl: z.string().nullable().optional(),
  retryable: z.boolean().optional(),
  error: z.string().nullable().optional(),
  checks: z.array(VerificationCheckResultSchema).optional(),
  conflictedFiles: z.array(z.string()).optional(),
  ciLogs: z.string().nullable().optional(),
  queuePosition: z.number().nullable().optional(),
  queueMessage: z.string().nullable().optional(),
  /** What Halley is doing about a slow or stuck GitHub step (shown under the active step). */
  stepNote: z.string().nullable().optional(),
});
export type PublishProgressPayload = z.infer<typeof PublishProgressPayloadSchema>;

export const StagedAttachmentSchema = z.object({
  stagedId: z.string(),
  filename: z.string(),
  mimeType: z.string(),
  sizeBytes: z.number(),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  thumbnailDataUrl: z.string().optional(),
});
export type StagedAttachment = z.infer<typeof StagedAttachmentSchema>;

export const GoogleResourceKindSchema = z.enum(['doc', 'sheet', 'slide', 'form', 'drive_file']);

export const GoogleResourceVisibilitySchema = z.enum([
  'public',
  'private',
  'not_found',
  'closed',
  'error',
]);
export type GoogleResourceVisibility = z.infer<typeof GoogleResourceVisibilitySchema>;

export const GoogleResourceIntentSchema = z.enum(['embed', 'extract', 'link']);
export type GoogleResourceIntent = z.infer<typeof GoogleResourceIntentSchema>;

export const GoogleResourceDownloadStatusSchema = z.enum([
  'downloaded',
  'not_applicable',
  'skipped_private',
  'skipped_too_large',
  'skipped_unsupported',
  'failed',
]);
export type GoogleResourceDownloadStatus = z.infer<typeof GoogleResourceDownloadStatusSchema>;

export const GoogleResourceAttachmentSchema = z.object({
  /** Stable canonical key (e.g. `doc:1abc...`, `form:e/1FAIpQL...`). */
  canonicalKey: z.string(),
  kind: GoogleResourceKindSchema,
  id: z.string(),
  title: z.string(),
  originalUrl: z.string(),
  viewUrl: z.string(),
  embedUrl: z.string().optional(),
  embedHtml: z.string().optional(),
  visibility: GoogleResourceVisibilitySchema,
  /** Plain-English summary of visitor accessibility and recommended next step. */
  instructions: z.string(),
  /** Step-by-step sharing fix instructions when visibility is `private` (or editor link). */
  fixSteps: z.array(z.string()).default([]),
  /** Non-blocking warnings (e.g. form closed, file upload sign-in caveat, large file). */
  warnings: z.array(z.string()).default([]),
  /** User's chosen mode in the inspector (`embed`, `extract`, or `link`). */
  intent: GoogleResourceIntentSchema.default('embed'),
  /** Available modes for this resource type & download state. */
  availableIntents: z.array(GoogleResourceIntentSchema).default(['embed', 'link']),
  downloadStatus: GoogleResourceDownloadStatusSchema.default('not_applicable'),
  /** Staged file attachment in the workspace (when downloaded & staged). */
  stagedAttachment: StagedAttachmentSchema.optional(),
  /** Short plain-English download badge (e.g. "Table saved (12 KB)", "Markdown saved"). */
  downloadLabel: z.string().optional(),
  /** Detected file MIME type (for Drive files or exported format). */
  mimeType: z.string().optional(),
  sizeBytes: z.number().optional(),
});
export type GoogleResourceAttachment = z.infer<typeof GoogleResourceAttachmentSchema>;

export const EditorContextSchema = z.object({
  currentRoute: z.string(),
  viewport: z.enum(['desktop', 'tablet', 'mobile']).optional(),
  mode: PreviewModeSchema.optional(),
});
export type EditorContext = z.infer<typeof EditorContextSchema>;

export const ChatClientMessageSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('submit_input'),
    requestId: z.string(),
    text: z.string(),
    contextChips: z.array(ElementContextSchema).default([]),
    attachments: z.array(StagedAttachmentSchema).default([]),
    googleResources: z.array(GoogleResourceAttachmentSchema).default([]),
    editorContext: EditorContextSchema.optional(),
    whenBusy: z.enum(['steer', 'followUp']).optional(),
  }),
  z.object({
    type: z.literal('abort'),
  }),
  z.object({
    type: z.literal('continue_run'),
  }),
  z.object({
    type: z.literal('cancel_queued'),
    submissionId: z.string().min(1),
  }),
  z.object({
    // Reply to a failed background site check: fix it now, or hold the automatic fix
    type: z.literal('checks_action'),
    action: z.enum(['fix_now', 'hold']),
  }),
]);
export type ChatClientMessage = z.infer<typeof ChatClientMessageSchema>;

export interface QueuedMessageDto {
  id: string;
  text: string;
  mode: 'steer' | 'followUp';
}

export const EditProposalMetadataSchema = z.object({
  proposalId: z.string(),
  suggestedTitle: z.string().max(200),
  summary: z.string().max(2000),
  files: z.array(z.string()).default([]),
  applyPrompt: z.string().max(4000),
});
export type EditProposalMetadata = z.infer<typeof EditProposalMetadataSchema>;

export interface TranscriptEntryDto {
  id: string;
  kind: string;
  role: 'user' | 'assistant' | 'tool' | 'system' | 'activity';
  text: string;
  /** True for assistant commentary emitted alongside tool calls (stopReason === 'toolUse'). */
  isIntermediate?: boolean;
  toolName?: string;
  toolArgsSummary?: string;
  toolStatus?: 'running' | 'done' | 'error';
  toolOutput?: string;
  contextChips?: ElementContext[];
  attachments?: StagedAttachment[];
  pageRequest?: PageRequestMetadata;
  editProposal?: EditProposalMetadata;
  /** Set on the entry that starts a turn fixing failed background site checks (shown as a notice, not a user message). */
  checkRepair?: { failedChecks: string[] };
  createdAt?: number;
}

/**
 * Background site checks (run after the agent's turn so the user can keep working).
 * `failed_pending`: failed, waiting for the agent to finish its current turn.
 * `awaiting_user`: failed, waiting for the user (with `autoFixInMs`: Halley starts the fix on its own then).
 */
export interface SiteChecksStateDto {
  status: 'idle' | 'running' | 'passed' | 'failed_pending' | 'awaiting_user' | 'repairing' | 'gave_up';
  failedChecks?: string[];
  /** Time left before the automatic fix starts; absent when no countdown is running. */
  autoFixInMs?: number;
  attempts: number;
}

export interface LiveRunStateDto {
  busy: boolean;
  streamingText?: string;
  activeTools: Array<{
    callId: string;
    name: string;
    summary: string;
    output?: string;
    status: 'running' | 'sleeping' | 'waiting' | 'done' | 'error';
  }>;
  queuedCount: number;
  queuedMessages?: QueuedMessageDto[];
  runFailure?: {
    reason: string;
    detail?: string;
  };
}

/**
 * Ordering metadata stamped by the workspace runner on every server→client WebSocket frame.
 * Both fields are optional so clients keep working against older runners that omit them.
 */
export interface ServerFrameSequence {
  /** Monotonic per-epoch frame counter (increments by 1 for every frame sent on the session). */
  seq?: number;
  /** Identifies one runner boot; a change means the server restarted and seq restarted too. */
  epoch?: string;
}

export type ChatServerMessage = ServerFrameSequence & (
  | {
      type: 'transcript_state';
      entries: TranscriptEntryDto[];
      live: LiveRunStateDto;
      usageUsd: number;
    }
  | {
      type: 'workspace_lock';
      locked: boolean;
      file?: string;
    }
  | {
      type: 'checkpoint_created';
      checkpoint: CheckpointInfo;
      changedFilesCount: number;
      origin?: 'inline' | 'ai' | 'git' | 'page';
    }
  | {
      type: 'publish_state';
      payload: PublishProgressPayload;
    }
  | {
      type: 'spend_status';
      spentTodayUsd: number;
      dailyCapUsd: number;
      extraGrantedUsd: number;
      capped: boolean;
    }
  | {
      type: 'boot_progress';
      progress: BootProgressDto;
    }
  | {
      type: 'preview_paused';
      paused: boolean;
      reason?: string;
    }
  | {
      type: 'checks_state';
      checks: SiteChecksStateDto;
    }
  | {
      type: 'page_request_state';
      pageRequest: PageRequestMetadata;
      autoNavigate?: boolean;
    }
  | {
      type: 'page_requests_sync';
      pageRequests: PageRequestMetadata[];
    }
  | {
      type: 'session_meta_updated';
    }
  | {
      type: 'session_state_sync';
      workspaceLocked: boolean;
      lockedFile?: string;
      previewPaused: boolean;
      previewPauseReason?: string;
      astroReady: boolean;
      publishProgress?: PublishProgressPayload | null;
      mergeReview?: MergeReviewStateDto | null;
      checks?: SiteChecksStateDto;
    }
  | {
      type: 'error';
      message: string;
    }
);

export const EditorFontPresetSchema = z.object({
  id: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(60),
  className: z.string().trim().min(1).max(80),
  cssFamily: z.string().trim().min(1).max(200).optional(),
});
export type EditorFontPreset = z.infer<typeof EditorFontPresetSchema>;

export const EditorTextSizePresetSchema = z.object({
  id: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(60),
  className: z.string().trim().min(1).max(120),
});
export type EditorTextSizePreset = z.infer<typeof EditorTextSizePresetSchema>;

export const EditorTextColorPresetSchema = z.object({
  id: z.string().trim().min(1).max(40),
  label: z.string().trim().min(1).max(60),
  className: z.string().trim().min(1).max(80),
  swatch: z.string().trim().min(1).max(40),
});
export type EditorTextColorPreset = z.infer<typeof EditorTextColorPresetSchema>;

export const EditorStylePresetsSchema = z.object({
  fonts: z.array(EditorFontPresetSchema).max(12).optional(),
  textSizes: z.array(EditorTextSizePresetSchema).max(12).optional(),
  textColors: z.array(EditorTextColorPresetSchema).max(16).optional(),
});
export type EditorStylePresets = z.infer<typeof EditorStylePresetsSchema>;

export const HalleyRepoConfigSchema = z.object({
  checks: z
    .array(
      z.object({
        name: z.string(),
        command: z.string(),
      }),
    )
    .optional(),
  imageDirHint: z.string().optional(),
  hygiene: z
    .object({
      forbidRootRelativeLinks: z.boolean().optional(),
      verifyPublicAssets: z.boolean().optional(),
      /** Check internal links in the built site against the built pages (default on). */
      verifyBuiltLinks: z.boolean().optional(),
    })
    .optional(),
  editor: EditorStylePresetsSchema.optional(),
});
export type HalleyRepoConfig = z.infer<typeof HalleyRepoConfigSchema>;

export const AgentPersonaSchema = z.enum(['non-technical', 'developer']);
export type AgentPersona = z.infer<typeof AgentPersonaSchema>;

export const UserRoleSchema = z.enum(['contributor', 'editor']);
export type UserRole = z.infer<typeof UserRoleSchema>;

export const ProposalStatusSchema = z.enum(['none', 'submitted', 'changes_requested']);
export type ProposalStatus = z.infer<typeof ProposalStatusSchema>;

export interface UserDto {
  id: string;
  email: string;
  name: string;
  picture: string | null;
  isAdmin: boolean;
  /** Staff editors (and every admin) can edit, publish or take over any session. */
  isStaffEditor: boolean;
  /** Access level: 'contributor' can only propose changes and see own/published sessions; 'editor' can publish. */
  role?: UserRole;
  persona: AgentPersona;
  /** Where this person's new drafts start (self-improvement); absent means `normal`. */
  side?: WorkspaceSide;
}

export interface EditorSessionDto {
  id: string;
  /** Workspaces host the draft lives on (self-improvement); absent means `normal`. */
  side?: WorkspaceSide;
  /**
   * Only on an improved draft whose workspace did not start because the improved version does
   * not answer: its page is safe and it can be continued on the normal version.
   */
  canContinueOnNormal?: boolean;
  title: string;
  slug: string;
  kind: SessionKind;
  parentSessionId: string | null;
  revertsSha: string | null;
  revertReason: string | null;
  /** Undo draft whose revert has not been applied to the workspace yet (it applies in the background). */
  revertPending?: boolean;
  ownerUserId: string;
  ownerName: string;
  ownerEmail: string;
  ownerPicture: string | null;
  isOwner: boolean;
  canEdit: boolean;
  /** True if the viewer can send chat messages / attach context (true for browse owner and editable drafts). */
  canChat?: boolean;
  /** Owner (if editor), reviewer on a submitted proposal, or staff editor/admin. Never true for contributors. */
  canPublish?: boolean;
  /** Viewer can delete/discard this draft (own draft, or staff editor/admin). */
  canDelete?: boolean;
  /** Viewer is a staff editor who is not the owner. */
  canTakeOver?: boolean;
  /** Who owned the session before a staff editor took it over. */
  originalOwnerUserId?: string | null;
  originalOwnerName?: string | null;
  /** Who published this session (shown for attribution when a reviewer publishes a contributor's proposal). */
  publishedByName?: string | null;
  /** Proposal workflow status for contributor drafts. */
  proposalStatus?: ProposalStatus;
  /** Optional note written by the contributor when submitting for review. */
  proposalNote?: string | null;
  /** ISO timestamp when the proposal was last submitted for review. */
  proposalSubmittedAt?: string | null;
  /** Reviewer feedback note when changes were requested. */
  proposalFeedback?: string | null;
  /** Name of the reviewer who requested changes. */
  proposalReviewedByName?: string | null;
  /** ISO timestamp when changes were requested. */
  proposalReviewedAt?: string | null;
  /** True when the viewer can submit (or resubmit) this draft for review. */
  canSubmitProposal?: boolean;
  /** True when the viewer can withdraw this submitted proposal back to draft. */
  canWithdrawProposal?: boolean;
  /** True when the viewer (editor/staff/admin) can approve or request changes on this submitted proposal. */
  canReviewProposal?: boolean;
  /** True when the contributor's edits are paused while their proposal is pending review. */
  lockedForReview?: boolean;
  /** Number of entries in the proposal review thread (notes, change requests, and replies). */
  proposalCommentCount?: number;
  /** Latest entry in the proposal review thread (privacy-safe: never includes email). */
  proposalLastComment?: ProposalLastCommentDto | null;
  /** Set when the session was started by an email request. */
  requestedByEmail?: string | null;
  /** Owner, original owner or staff editor (also on published sessions: adding starts a follow-up). */
  canReviewEmails?: boolean;
  /** Follow-up emails waiting behind the Review chip. */
  pendingEmailCount?: number;
  /** True once at least one user message has been sent (used to hide/auto-discard empty browse chats). */
  hasMessages?: boolean;
  /** Short 1-line snippet of the agent's latest answer (shown on saved Browse & Ask cards). */
  lastSummary?: string | null;
  /** ISO timestamp when an inactive browse chat will auto-expire (null for non-browse sessions). */
  expiresAt?: string | null;
  /** Whole days remaining until expiry when within the warning window (null otherwise). */
  expiringInDays?: number | null;
  repo: string;
  baseBranch: string;
  workingBranch: string;
  baseSha: string;
  prevBaseSha: string | null;
  status: SessionStatus;
  astroReady?: boolean;
  bootProgress?: BootProgressDto | null;
  publishState: PublishState;
  publishError: string | null;
  prNumber: number | null;
  prUrl: string | null;
  liveSiteUrl?: string | null;
  /** Retry deploy can ask GitHub to run the deploy again (HALLEY_ACTIONS_GITHUB_TOKEN is set). */
  deployRerunAvailable?: boolean;
  mergedSha: string | null;
  mergedAt: string | null;
  archivedAt: string | null;
  volumeExpired: boolean;
  astroBase: string;
  /** Key of the draft's preview address `/p/<id>~<previewKey>/` (see preview-key.ts). */
  previewKey?: string;
  changedFilesCount: number;
  activeModelLabel?: string | null;
  /** Who last set the title: `auto` (generated), `user` (renamed by a person) or `agent`. */
  titleSource?: SessionTitleSource;
  lastActiveAt: string;
  createdAt: string;
}

export interface SessionArchiveDto {
  sessionId: string;
  transcriptJson: string;
  handoffSummary: string | null;
  diffSummary: string;
  mergedSha: string | null;
  prUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SpendStatusDto {
  spentTodayUsd: number;
  dailyCapUsd: number;
  extraGrantedUsd: number;
  capped: boolean;
}

export interface AllowlistEntryDto {
  id: string;
  kind: 'email' | 'domain';
  value: string;
  role?: UserRole;
  addedBy: string | null;
  createdAt: string;
}

export interface DebugTraceEntryDto {
  id: string;
  kind: string;
  role: 'user' | 'assistant' | 'tool' | 'other';
  text?: string;
  thinking?: string;
  toolCalls?: Array<{ id?: string; name: string; arguments: unknown }>;
  toolCallId?: string;
  toolName?: string;
  toolOutput?: string;
  isError?: boolean;
  imagesCount?: number;
  model?: string;
  stopReason?: string;
  usage?: unknown;
}

export type FlightRecorderEventDto =
  | {
      ts: string;
      kind: 'tool_start';
      callId?: string;
      toolName: string;
      target?: string;
      round: number;
    }
  | {
      ts: string;
      kind: 'tool_end';
      callId?: string;
      toolName: string;
      target?: string;
      round: number;
      durationMs: number;
      isError: boolean;
      timedOut?: boolean;
      blockedReason?: string;
    }
  | {
      ts: string;
      kind: 'loop_guard';
      stage: 'warn' | 'block' | 'abort';
      reason: string;
      round: number;
      toolName?: string;
    }
  | {
      ts: string;
      kind: 'lifecycle';
      event:
        | 'user_submit'
        | 'user_abort'
        | 'idle_watchdog_abort'
        | 'continue_run'
        | 'run_failure'
        | 'partial_checkpoint';
      detail?: string;
    };

export interface DebugTraceDto {
  exportedAt: string;
  sessionId: string;
  modelId: string;
  thinkingLevel: string;
  persona: string;
  previewBase: string;
  lastEditorContext?: EditorContext | null;
  systemPrompt: {
    halleyRole: string;
    sessionTitle?: string | null;
    googleWorkspaceSkill?: string | null;
    emailSkill?: string | null;
    agentsMd: string | null;
    contextNotes?: string[];
  };
  usageUsd: number;
  usageByModel: Record<string, unknown>;
  live: LiveRunStateDto;
  entries: DebugTraceEntryDto[];
  /** Bounded durable flight recorder surviving compaction, LRU sleep, and crashes. */
  flightRecorder?: FlightRecorderEventDto[];
  recentLogs?: string[];
}

export interface RevertedCommitSummaryDto {
  sha: string;
  shortSha: string;
  author: string;
  date: string;
  subject: string;
  body: string;
  files: Array<{
    path: string;
    status: 'modified' | 'added' | 'deleted' | 'renamed';
    additions: number;
    deletions: number;
  }>;
}
/** `check-repair`: a turn Halley started itself to fix failed site checks; allowed past the daily cap. */
export type SpendPurpose =
  | 'chat'
  | 'conflict'
  | 'conflict-escalation'
  | 'handoff'
  | 'optimize'
  | 'check-repair'
  /** The AI developer of the self-improvement feature (billed to the developer's own daily cap). */
  | 'developer'
  /** The control plane's reviewer of a developer change. */
  | 'developer-review';

export type ConflictCategory =
  | 'adjacent_disjoint'
  | 'identical_intent'
  | 'formatting_vs_content'
  | 'refinement'
  | 'moved_refactored'
  | 'both_added'
  | 'derived_file'
  | 'delete_vs_modify'
  | 'true_contradiction'
  | 'binary_contradiction';

export type ConflictConfidence = 'high' | 'medium' | 'low';

export interface ConflictOptionDto {
  id: string;
  label: string;
  description: string;
  recommended?: boolean;
  previewText?: string;
  source: 'theirs' | 'ours' | 'combined' | 'custom';
}

export interface ConflictResolutionRecordDto {
  id: string;
  path: string;
  category: ConflictCategory;
  confidence: ConflictConfidence;
  status: 'auto_resolved' | 'needs_review' | 'needs_choice' | 'chosen';
  explanation: string;
  evidenceUsed: string[];
  affectedRoute?: string;
  options?: ConflictOptionDto[];
  chosenOptionId?: string;
  customInstruction?: string;
  oursPreview?: string;
  theirsPreview?: string;
  resolvedPreview?: string;
  resolvedContent?: string;
  modelUsed?: string;
}

export interface UpstreamCommitInfoDto {
  sha: string;
  shortSha: string;
  author: string;
  date: string;
  subject: string;
  files?: string[];
  touchesProtected?: boolean;
}

export interface MergeReviewStateDto {
  mergeId: string;
  kind: 'sync' | 'publish' | 'revert';
  status: 'clean' | 'needs_choices' | 'ready_for_review' | 'applied' | 'aborted';
  preSyncSha: string;
  prevBaseSha: string;
  newBaseSha: string;
  alreadyUpToDate?: boolean;
  summary: string;
  records: ConflictResolutionRecordDto[];
  upstreamCommits: UpstreamCommitInfoDto[];
  touchedUserFiles: string[];
  firstPassUsageUsd?: number;
  advancedAttempt?: {
    records: ConflictResolutionRecordDto[];
    usageUsd: number;
    identicalToFirst: boolean;
    stoppedAtCeiling?: boolean;
    message?: string;
  };
}

export interface EscalationEstimateDto {
  estimatedInputTokens: number;
  aboutUsd: number;
  upToUsd: number;
  hardCeilingUsd: number;
  exceedsCeiling: boolean;
  remainingBudgetUsd: number;
  canAfford: boolean;
  modelLabel: string;
  conflictCount: number;
}

export interface ChangeCardDto {
  id: string;
  path: string;
  status: 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked';
  title: string;
  route?: string;
  summary: string;
  attribution: string;
  conflictBadge?: 'auto_resolved' | 'needs_review' | 'chosen';
  overwriteWarning?: string;
  isImage?: boolean;
  beforePreview?: string;
  afterPreview?: string;
  wordDiff?: Array<{ type: 'equal' | 'add' | 'del'; value: string }>;
  jsonFields?: Array<{ field: string; before: string; after: string }>;
  diff: string;
  included: boolean;
}

export interface VisualDiffHighlightDto {
  x: number;
  y: number;
  width: number;
  height: number;
  kind: 'draft' | 'merged_from_live';
  warning?: string;
  file?: string;
}

export interface VisualDiffHunkDto {
  id: string;
  liveScreenshotDataUrl?: string;
  draftScreenshotDataUrl: string;
  diffScreenshotDataUrl?: string;
  highlights: VisualDiffHighlightDto[];
  /** Cropped pixel dimensions (after any bottom height-alignment padding). */
  width: number;
  height: number;
  /** Original Y range in Draft full-page coordinates (px). */
  draftCropY: number;
  draftCropHeight: number;
  /** Original Y range in Live full-page coordinates (px), when Live was captured. */
  liveCropY?: number;
  liveCropHeight?: number;
  /** Horizontal crop box in full-page coordinates (px). */
  cropX: number;
  cropWidth: number;
  /** Unchanged vertical pixels trimmed immediately before this hunk. */
  unchangedBeforePx: number;
}

export interface VisualDiffViewportShotDto {
  liveScreenshotDataUrl?: string;
  draftScreenshotDataUrl?: string;
  diffScreenshotDataUrl?: string;
  highlights: VisualDiffHighlightDto[];
  width?: number;
  height?: number;
  /** Cropped diff hunks (1..4), or empty when identical === true. */
  hunks?: VisualDiffHunkDto[];
  /** Unchanged vertical pixels trimmed below the final hunk (or below 1400px Draft-only preview). */
  unchangedAfterPx?: number;
  /** True when Live and Draft rendered pixel-identically across the full page. */
  identical?: boolean;
  /** Full uncropped page dimensions (px) for context & "Full page" toggle. */
  fullWidth?: number;
  fullHeight?: number;
  hasFullPage?: boolean;
}

export interface VisualDiffPageDto {
  route: string;
  title: string;
  liveScreenshotDataUrl?: string;
  draftScreenshotDataUrl?: string;
  mobileLiveScreenshotDataUrl?: string;
  mobileDraftScreenshotDataUrl?: string;
  highlights: VisualDiffHighlightDto[];
  shots?: {
    desktop?: VisualDiffViewportShotDto;
    mobile?: VisualDiffViewportShotDto;
  };
  viewport?: 'desktop' | 'mobile';
  liveTimestamp: string;
}

/** Before/after screenshots recorded while a session was being published (archive view). */
export interface PublishSnapshotDto {
  version: 1;
  capturedAt: string;
  routes: string[];
  baseSha: string | null;
  pages: { desktop: VisualDiffPageDto[]; mobile: VisualDiffPageDto[] };
}

export interface LiveHistoryEntryDto {
  id: string;
  source: 'halley' | 'github';
  sha: string;
  shortSha: string;
  title: string;
  authorName: string;
  publishedByName?: string | null;
  timestamp: string;
  prNumber?: number | null;
  prUrl?: string | null;
  sessionId?: string | null;
  sessionKind?: SessionKind;
  parentSessionId?: string | null;
  revertsSha?: string | null;
  revertReason?: string | null;
  revertedBy?: { sessionId: string; authorName: string; timestamp: string; reason: string | null } | null;
  canUndo: boolean;
  undoDisabledReason?: string;
  volumeExpired?: boolean;
}

export const HALLEY_PLACEHOLDER_ATTR = 'data-halley-placeholder';

export const PageNavPlacementSchema = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('none') }),
  z.object({ mode: z.literal('group'), group: z.string().min(1) }),
]);
export type PageNavPlacement = z.infer<typeof PageNavPlacementSchema>;

export const PageRequestStatusSchema = z.enum([
  'created',
  'queued',
  'writing',
  'photo',
  'menu',
  'done',
  'failed',
  'capped',
]);
export type PageRequestStatus = z.infer<typeof PageRequestStatusSchema>;

/**
 * Who can find a page:
 * - `public`: indexed by search engines; may be linked from menus.
 * - `unlisted`: hidden from search engines and the sitemap, but may still be linked from menus.
 * - `hidden`: hidden from search engines and the sitemap, and never linked from menus or the footer
 *   (reachable only by its direct link or a link written into another page's content).
 */
export const PageVisibilitySchema = z.enum(['public', 'unlisted', 'hidden']);
export type PageVisibility = z.infer<typeof PageVisibilitySchema>;

/** True when search engines must not index the page (`unlisted` and `hidden`). */
export function isHiddenFromSearch(visibility: PageVisibility): boolean {
  return visibility !== 'public';
}

/** True when the page may be linked from navigation menus or the footer (`public` and `unlisted`). */
export function allowsMenuLink(visibility: PageVisibility): boolean {
  return visibility !== 'hidden';
}

/**
 * Resolves the visibility of a record that may predate the three-state model. The legacy
 * `unlisted: true` flag meant "noindex and out of every menu", which is today's `hidden`.
 */
export function resolvePageVisibility(input: {
  visibility?: PageVisibility | null;
  unlisted?: boolean | null;
}): PageVisibility {
  if (input.visibility) return input.visibility;
  return input.unlisted ? 'hidden' : 'public';
}

export const CreatePageRequestSchema = z.object({
  title: z.string().trim().min(1, 'Page title is required').max(160),
  slug: z.string().trim().min(1, 'URL slug is required').max(160),
  section: z.string().trim().default('/'),
  purpose: z.string().max(4000).optional(),
  styleLikeRoute: z.string().optional(),
  nav: PageNavPlacementSchema.default({ mode: 'none' }),
  /** Takes precedence over the legacy `unlisted` flag when both are sent. */
  visibility: PageVisibilitySchema.optional(),
  /** Legacy two-state flag: `true` is read as `visibility: 'hidden'`. */
  unlisted: z.boolean().default(false),
  attachment: StagedAttachmentSchema.optional(),
  editorContext: EditorContextSchema.optional(),
});
export type CreatePageRequest = z.infer<typeof CreatePageRequestSchema>;

export const PageRequestMetadataSchema = z.object({
  pageRequestId: z.string(),
  title: z.string(),
  route: z.string(),
  file: z.string(),
  section: z.string(),
  purpose: z.string().optional(),
  styleLikeRoute: z.string().optional(),
  nav: PageNavPlacementSchema,
  /** Absent on records stored before the three-state model; see `resolvePageVisibility`. */
  visibility: PageVisibilitySchema.optional(),
  /** True whenever the page is hidden from search (`unlisted` or `hidden`). */
  unlisted: z.boolean(),
  attachment: StagedAttachmentSchema.optional(),
  status: PageRequestStatusSchema,
  error: z.string().optional(),
  instructions: z.string().optional(),
  createdAt: z.number().optional(),
});
export type PageRequestMetadata = z.infer<typeof PageRequestMetadataSchema>;

export interface SiteRouteEntryDto {
  route: string;
  label: string;
  file?: string;
  section?: string;
  visibility?: PageVisibility;
  /** True whenever the page is hidden from search (`unlisted` or `hidden`). */
  unlisted?: boolean;
  mtimeMs?: number;
}

export interface PageSectionOptionDto {
  section: string;
  label: string;
  defaultStyleRoute?: string;
}

export interface PageCreationOptionsDto {
  sections: PageSectionOptionDto[];
  routes: SiteRouteEntryDto[];
  dynamicPatterns: string[];
  generatedRoutes: string[];
  navGroups: string[];
  capped: boolean;
}

export interface CreatePageResultDto {
  ok: true;
  route: string;
  file: string;
  pageRequest: PageRequestMetadata;
  checkpoint?: CheckpointInfo | null;
  changedFilesCount?: number;
  changedFiles?: string[];
}

/**
 * Normalizes a single URL segment: strips diacritics/accents, lowercases,
 * replaces non-alphanumeric runs with hyphens, and trims leading/trailing hyphens.
 */
export function slugifyRouteSegment(raw: string): string {
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
}

/**
 * Normalizes a slug that may contain slash-separated segments (e.g. "retreats/spring-2026").
 */
export function slugifyPagePath(raw: string): string {
  return raw
    .split('/')
    .map((seg) => slugifyRouteSegment(seg))
    .filter(Boolean)
    .join('/');
}

const RESERVED_EXACT_ROUTES = new Set([
  '/',
  '/404',
  '/500',
  '/index',
  '/robots.txt',
  '/sitemap.xml',
  '/sitemap-index.xml',
  '/favicon.ico',
]);

const RESERVED_PREFIXES = ['/api', '/p', '/assets', '/images', '/_astro', '/__editor', '/ws', '/internal'];

function normalizeRoute(route: string): string {
  const trimmed = route.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed === '/') return '/';
  return trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
}

function matchesDynamicPattern(route: string, pattern: string): boolean {
  const rSegs = normalizeRoute(route).split('/').filter(Boolean);
  const pSegs = normalizeRoute(pattern).split('/').filter(Boolean);
  for (let i = 0; i < pSegs.length; i++) {
    const p = pSegs[i]!;
    if (p.startsWith('[...') && p.endsWith(']')) {
      return rSegs.length >= i;
    }
    if (i >= rSegs.length) return false;
    if (p.startsWith('[') && p.endsWith(']')) continue;
    if (p.toLowerCase() !== rSegs[i]!.toLowerCase()) return false;
  }
  return rSegs.length === pSegs.length;
}

export interface ValidateNewPageRouteInput {
  section: string;
  slug: string;
  existingRoutes: string[];
  dynamicPatterns?: string[];
  generatedRoutes?: string[];
}

export interface ValidateNewPageRouteResult {
  valid: boolean;
  route: string;
  normalizedSlug: string;
  error?: string;
  collisionRoute?: string;
}

export function validateNewPageRoute(input: ValidateNewPageRouteInput): ValidateNewPageRouteResult {
  const cleanSection = normalizeRoute(input.section || '/');
  const cleanSlug = slugifyPagePath(input.slug || '');

  if (!cleanSlug) {
    return {
      valid: false,
      route: cleanSection === '/' ? '/' : `${cleanSection}/`,
      normalizedSlug: '',
      error: 'Enter a URL slug using letters or numbers.',
    };
  }

  const route = cleanSection === '/' ? `/${cleanSlug}` : `${cleanSection}/${cleanSlug}`;
  const lowerRoute = route.toLowerCase();

  if (RESERVED_EXACT_ROUTES.has(lowerRoute)) {
    return {
      valid: false,
      route,
      normalizedSlug: cleanSlug,
      error: `\`${route}\` is a reserved site path.`,
    };
  }

  for (const prefix of RESERVED_PREFIXES) {
    if (lowerRoute === prefix || lowerRoute.startsWith(`${prefix}/`)) {
      return {
        valid: false,
        route,
        normalizedSlug: cleanSlug,
        error: `Paths under \`${prefix}\` are reserved.`,
      };
    }
  }

  for (const existing of input.existingRoutes) {
    const norm = normalizeRoute(existing);
    if (norm.toLowerCase() === lowerRoute) {
      return {
        valid: false,
        route,
        normalizedSlug: cleanSlug,
        error: `A page already exists at ${norm}.`,
        collisionRoute: norm,
      };
    }
  }

  for (const gen of input.generatedRoutes ?? []) {
    const norm = normalizeRoute(gen);
    if (norm.toLowerCase() === lowerRoute) {
      return {
        valid: false,
        route,
        normalizedSlug: cleanSlug,
        error: `This URL is already used by a generated page (${norm}).`,
        collisionRoute: norm,
      };
    }
  }

  for (const pattern of input.dynamicPatterns ?? []) {
    if (matchesDynamicPattern(route, pattern)) {
      return {
        valid: false,
        route,
        normalizedSlug: cleanSlug,
        error: `This URL conflicts with dynamic route \`${pattern}\`.`,
      };
    }
  }

  return {
    valid: true,
    route,
    normalizedSlug: cleanSlug,
  };
}

// ============================================================================
// Optimize Astro — Halley Readiness & Speed Advisor DTOs
// ============================================================================

export type OptimizationPillar =
  | 'inline_edit'
  | 'agent_context'
  | 'source_mapping'
  | 'guardrails'
  | 'speed_and_ci';

export type OptimizationActionKind =
  | 'deterministic_webp'
  | 'deterministic_gitignore'
  | 'agent_refactor'
  | 'workflow_yaml';

export interface OptimizationFindingDto {
  id: string;
  pillar: OptimizationPillar;
  severity: 'high' | 'medium' | 'low';
  actionKind: OptimizationActionKind;
  source: 'static' | 'ai';
  title: string;
  description: string;
  impactLabel: string;
  files: Array<{ path: string; line?: number; detail?: string }>;
  scorePenalty: number;
  workflowSuggestion?: {
    targetPath: string;
    githubEditUrl: string;
    yamlContent: string;
  };
  webpCandidate?: {
    publicRelPath: string;
    bytes: number;
  };
  agentInstructions?: string;
}

/** Result of applying workflow suggestions on a branch; a person opens the pull request. */
export interface WorkflowBranchDto {
  branch: string;
  branchUrl: string;
  /** GitHub compare page with the pull request title and description prefilled. */
  createPrUrl: string;
  title: string;
  body: string;
  files: Array<{ path: string; status: string; additions: number; deletions: number }>;
}

export interface AstroAuditMetricsDto {
  totalTextElements: number;
  inlineEditableElements: number;
  inlineEditablePct: number;
  intentionalDynamicElements: number;
  avoidableLockedElements: number;
  astroPageCount: number;
  oversizedImageBytes: number;
}

export interface AstroAuditReportDto {
  id: string;
  sha: string;
  shortSha: string;
  baseBranch: string;
  score: number;
  pillarScores: Record<OptimizationPillar, number>;
  metrics: AstroAuditMetricsDto;
  findings: OptimizationFindingDto[];
  aiReviewedAt: string | null;
  aiSummary: string | null;
  aiCostUsd: number;
  createdAt: string;
  previousReport?: {
    sha: string;
    shortSha: string;
    score: number;
    inlineEditablePct: number;
    createdAt: string;
  } | null;
}

export interface OptimizeAiEstimateDto {
  sha: string;
  modelId: string;
  inputTokens: number;
  estimatedUsd: number;
  ceilingUsd: number;
  remainingBudgetUsd: number;
  alreadyReviewed: boolean;
}

// ============================================================================
// API Boundary Request Schemas (Zod-validated in Control-Plane & Runner)
// ============================================================================

export const CreateSessionRequestSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  kind: z.enum(['edit', 'browse']).default('edit'),
});

export const SESSION_TITLE_SOURCES = ['auto', 'user', 'agent'] as const;
export type SessionTitleSource = (typeof SESSION_TITLE_SOURCES)[number];
export function isSessionTitleSource(value: unknown): value is SessionTitleSource {
  return typeof value === 'string' && (SESSION_TITLE_SOURCES as readonly string[]).includes(value);
}

export const SESSION_TITLE_MAX_LENGTH = 200;

export const UpdateSessionRequestSchema = z.object({
  title: z.string().trim().min(1).max(SESSION_TITLE_MAX_LENGTH),
});

export const PromoteSessionRequestSchema = z.object({
  title: z.string().trim().min(1).max(SESSION_TITLE_MAX_LENGTH),
  /** Optional follow-up instruction to dispatch to Pi immediately after promoting. */
  applyPrompt: z.string().trim().min(1).max(4000).optional(),
});
export type PromoteSessionRequest = z.infer<typeof PromoteSessionRequestSchema>;

/** Agent rename (`rename_session` tool → control plane `/internal/session/title`). */
export const AgentRenameSessionRequestSchema = z.object({
  title: z.string().trim().min(1).max(SESSION_TITLE_MAX_LENGTH),
  /** The user asked for this rename in the conversation (lets the agent replace a user-chosen title). */
  userRequested: z.boolean().optional(),
});

export const PublishRequestSchema = z.object({
  title: z.string().trim().max(240).optional(),
  summary: z.string().trim().max(4000).optional(),
  excludePaths: z.array(z.string().min(1).max(500)).max(200).optional(),
  background: z.boolean().optional(),
});
export type PublishRequest = z.infer<typeof PublishRequestSchema>;

export const SyncStartRequestSchema = z.object({
  baseBranch: z.string().trim().min(1).max(120).optional(),
  kind: z.enum(['sync', 'publish', 'revert']).optional(),
  autoSyncOnly: z.boolean().optional(),
  autoApplyCleanOnly: z.boolean().optional(),
  skipFetch: z.boolean().optional(),
  acknowledgeReviewed: z.boolean().optional(),
});
export type SyncStartRequest = z.infer<typeof SyncStartRequestSchema>;

export const RevertSessionCreateSchema = z
  .object({
    sessionId: z.string().trim().min(1).max(120).optional(),
    sha: z.string().trim().min(4).max(80).optional(),
    shas: z.array(z.string().trim().min(4).max(80)).max(50).optional(),
    reason: z.string().trim().max(1000).optional(),
    title: z.string().trim().max(240).optional(),
  })
  .refine((v) => Boolean(v.sessionId || v.sha || (v.shas && v.shas.length > 0)), {
    message: 'Commit SHA or sessionId is required',
  });

export const AdminAllowlistCreateSchema = z.object({
  kind: z.enum(['email', 'domain']),
  value: z.string().trim().min(2).max(320),
  role: UserRoleSchema.optional(),
});

export const AdminUserRoleSchema = z.object({
  role: UserRoleSchema,
});

export const ProposalSubmitRequestSchema = z.object({
  title: z.string().trim().min(1).max(SESSION_TITLE_MAX_LENGTH).optional(),
  note: z.string().trim().max(2000).optional(),
});

export const ProposalRequestChangesSchema = z.object({
  feedback: z.string().trim().min(1, 'Please include a short note explaining what to update.').max(2000),
});

export type ProposalCommentKind = 'submitted' | 'changes_requested' | 'comment';

export interface ProposalCommentDto {
  id: string;
  sessionId: string;
  authorUserId: string;
  authorName: string;
  authorPicture: string | null;
  authorRole: UserRole;
  kind: ProposalCommentKind;
  body: string;
  createdAt: string;
}

export interface ProposalLastCommentDto {
  authorName: string;
  authorRole: UserRole;
  kind: ProposalCommentKind;
  body: string;
  createdAt: string;
}

export const ProposalCommentCreateSchema = z.object({
  body: z.string().trim().min(1, 'Please enter a message.').max(2000),
});

export const AdminSpendCapSchema = z.object({
  dailyCapUsd: z.number().finite().nonnegative().max(10_000),
});

export const AdminGrantExtraSchema = z.object({
  userId: z.string().trim().min(1).optional(),
  extraUsd: z.number().finite().positive().max(10_000).optional(),
});
