/**
 * Public API of the self-improvement feature: every request and response under
 * `/api/improvements`. The control plane answers with these shapes and the web app parses them.
 * See docs/self-improvement.md ("Public API"). Change these shapes additively only.
 *
 * Wording rule for anything shown to people: never "budget", "withdrawn" or "failed checks".
 * `statusLabel` on reports and `stateLabel` on changes are already written that way.
 */
import { z } from 'zod';
import { TriageOutcomeSchema } from './improvements-protocol.js';

// ---------------------------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------------------------

export const IMPROVEMENTS_API_BASE = '/api/improvements';

export const ImprovementSideSchema = z.enum(['normal', 'improved']);

/** What the signed-in person may do: `contributor` < `editor` < `admin`. */
export const ImprovementRoleSchema = z.enum(['contributor', 'editor', 'admin']);
export type ImprovementRole = z.infer<typeof ImprovementRoleSchema>;

export const REPORT_KINDS = ['bug', 'feature'] as const;
export const ReportKindSchema = z.enum(REPORT_KINDS);
export type ReportKind = z.infer<typeof ReportKindSchema>;

/**
 * Life of a report. `needs_maintainer` is terminal for the developer: the fix needs the person
 * who maintains Halley (it stays on the review page). `closed` covers duplicates, content
 * matters, and reports closed by a person.
 */
export const REPORT_STATUSES = [
  'filed',
  'triage',
  'question',
  'queued',
  'working',
  'live',
  'checking',
  'ready',
  'reworking',
  'released',
  'withdrawn',
  'closed',
  'needs_maintainer',
] as const;
export const ReportStatusSchema = z.enum(REPORT_STATUSES);
export type ReportStatus = z.infer<typeof ReportStatusSchema>;

/** `blocked`: the change touches something that cannot go live; it only becomes a pull request. */
export const CHANGE_STATES = [
  'building',
  'live',
  'checking',
  'ready',
  'reworking',
  'withdrawn',
  'released',
  'blocked',
] as const;
export const ChangeStateSchema = z.enum(CHANGE_STATES);
export type ChangeState = z.infer<typeof ChangeStateSchema>;

/** A person as shown next to a report, message or change. `name` falls back to the email. */
export const ImprovementPersonSchema = z.object({
  email: z.string(),
  name: z.string(),
});
export type ImprovementPerson = z.infer<typeof ImprovementPersonSchema>;

// ---------------------------------------------------------------------------------------------
// GET /status, POST /side, invitations
// ---------------------------------------------------------------------------------------------

/** Shown inside Halley when a change the person asked for is ready to try. */
export const ImprovementInvitationSchema = z.object({
  id: z.string(),
  reportId: z.string(),
  reportNumber: z.number().int(),
  reportTitle: z.string(),
  changeId: z.string(),
  /** Plain summary of the change. */
  summary: z.string(),
  createdAt: z.string(),
});
export type ImprovementInvitation = z.infer<typeof ImprovementInvitationSchema>;

export const CanaryStatusSchema = z.object({
  /** `ok`: serving. `frozen`: serving, but takes no new changes until Halley is updated. `down`: not reachable. */
  state: z.enum(['ok', 'frozen', 'down']),
  /** Build the improved version runs (`image` = the code it shipped with); null when unknown. */
  buildId: z.string().nullable(),
  /** Why it is frozen, in plain words. */
  frozenReason: z.string().nullable(),
  /** When the running build started. */
  since: z.string().nullable(),
  /** True while people are not invited to try new changes because a test move of a draft there and back failed. */
  invitationsHeld: z.boolean().optional(),
});
export type CanaryStatus = z.infer<typeof CanaryStatusSchema>;

export const DeveloperStatusSchema = z.object({
  /**
   * `idle`: nothing to do. `working`: on a job. `paused`: a person paused it (or improvements are
   * paused until a date). `held`: waiting for its working hours or for tomorrow. `unavailable`:
   * the developer service does not answer.
   */
  state: z.enum(['idle', 'working', 'paused', 'held', 'unavailable']),
  /** Report the developer is on right now. */
  currentReportNumber: z.number().int().nullable(),
  /** Reports and jobs waiting their turn. */
  queued: z.number().int(),
  /** Plain sentence for `paused` and `held` (for example "We will pick this up tomorrow morning."). */
  message: z.string().nullable(),
  /**
   * Editors and admins: why one of the developer's models cannot be used, one sentence each
   * (for example a model that is not in the model list). Empty or absent when they all can.
   */
  modelProblems: z.array(z.string()).optional(),
});
export type DeveloperStatus = z.infer<typeof DeveloperStatusSchema>;

export const ImprovementPauseSchema = z.object({
  developerPaused: z.boolean(),
  /** ISO date-time; improvements are paused until then. Null: not paused. */
  pausedUntil: z.string().nullable(),
});
export type ImprovementPause = z.infer<typeof ImprovementPauseSchema>;

/**
 * Improvements switched off by an admin (`POST /switch`): the developer gets no work, nobody can
 * switch to the improved version, and drafts on it are moved back to the normal version.
 */
export const ImprovementSwitchedOffSchema = z.object({
  /** ISO date-time. */
  since: z.string(),
  /** Who switched it off; null when the name is no longer known. */
  byName: z.string().nullable(),
  /** Unpublished drafts still on the improved version, waiting to be moved back (retried every minute). */
  draftsLeft: z.number().int(),
});
export type ImprovementSwitchedOff = z.infer<typeof ImprovementSwitchedOffSchema>;

/** `GET /status`. */
export const ImprovementsStatusSchema = z.object({
  level: z.enum(['reports', 'full']),
  role: ImprovementRoleSchema,
  /** Where the person's new drafts start. Always `normal` at level `reports`. */
  side: ImprovementSideSchema,
  /** Null at level `reports`. */
  canary: CanaryStatusSchema.nullable(),
  /** Null at level `reports`. */
  developer: DeveloperStatusSchema.nullable(),
  pause: ImprovementPauseSchema,
  /** Null unless an admin switched improvements off. Always null at level `reports`. */
  switchedOff: ImprovementSwitchedOffSchema.nullable(),
  /** The oldest invitation the person has not answered. */
  invitation: ImprovementInvitationSchema.nullable(),
  /** Changes on the improved version the person has not seen in "What changed". */
  unseenChanges: z.number().int(),
  /** The person's own reports waiting for their answer. */
  openQuestions: z.number().int(),
  /** Editors and admins: reports waiting for an editor to choose. 0 for contributors. */
  editorQuestions: z.number().int(),
});
export type ImprovementsStatus = z.infer<typeof ImprovementsStatusSchema>;

/** `POST /side`. Answers `{ side }`. Choosing `improved` also answers pending invitations. */
export const SetSideRequestSchema = z.object({ side: ImprovementSideSchema });
export type SetSideRequest = z.infer<typeof SetSideRequestSchema>;
export const SetSideResponseSchema = z.object({ side: ImprovementSideSchema });

/** `POST /invitations/:id/respond`. `accept: false` is "Not now" (the invitation is not shown again). */
export const InvitationResponseRequestSchema = z.object({ accept: z.boolean() });
export type InvitationResponseRequest = z.infer<typeof InvitationResponseRequestSchema>;

// ---------------------------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------------------------

/** One entry of a report's thread. */
export const ImprovementMessageSchema = z.object({
  id: z.string(),
  /** `user`: a person (see `person`). `developer`: the AI developer. `system`: Halley itself. */
  authorKind: z.enum(['user', 'developer', 'system']),
  person: ImprovementPersonSchema.nullable(),
  /** `question` waits for an answer; `status` is a one-line note about what happened. */
  kind: z.enum(['message', 'question', 'answer', 'status']),
  body: z.string(),
  /** `editors`: only editors and admins see it (a choice between two requests). */
  audience: z.enum(['all', 'editors']),
  createdAt: z.string(),
});
export type ImprovementMessage = z.infer<typeof ImprovementMessageSchema>;

/** What a report carries besides its text. The files never leave this Halley. */
export const ImprovementAttachmentSchema = z.object({
  id: z.string(),
  /** `draft`: the draft it was filed from. `screen_capture`: an image. `email`: an email log entry. */
  kind: z.enum(['draft', 'screen_capture', 'email']),
  /** Short label ("Screen capture", the draft's title, the email's subject). */
  label: z.string(),
  /** `screen_capture`: where to load the image from (same origin, signed-in). Null otherwise. */
  url: z.string().nullable(),
  /** `draft`: its session id. `email`: the inbound email id. Null for a screen capture. */
  ref: z.string().nullable(),
  /**
   * For an image: `capture` when Halley took a picture of the reporter's screen, `file` when the
   * reporter chose a picture from their own files (the label says so too). Absent otherwise.
   */
  source: z.enum(['capture', 'file']).nullable().optional(),
});
export type ImprovementAttachment = z.infer<typeof ImprovementAttachmentSchema>;

/** Short view of a report's change, carried by list items. */
export const ImprovementChangeSummarySchema = z.object({
  id: z.string(),
  state: ChangeStateSchema,
  summary: z.string(),
  enabled: z.boolean(),
  prUrl: z.string().nullable(),
});
export type ImprovementChangeSummary = z.infer<typeof ImprovementChangeSummarySchema>;

/** A report as listed by `GET /reports`. */
export const ImprovementReportSchema = z.object({
  id: z.string(),
  /** Shown as "Report 12". */
  number: z.number().int(),
  kind: ReportKindSchema,
  title: z.string(),
  status: ReportStatusSchema,
  /** The status in plain words, ready to show. */
  statusLabel: z.string(),
  triageOutcome: TriageOutcomeSchema.nullable(),
  /** The person who follows the report (and is invited when the change is ready). */
  reporter: ImprovementPersonSchema,
  /** Set when an editor filed it for someone else. */
  filedBy: ImprovementPersonSchema.nullable(),
  /** Name or address of the person it was filed for, when they do not sign in. */
  onBehalfOf: z.string().nullable(),
  /** Draft the report was filed from. */
  sessionId: z.string().nullable(),
  /** Number of the report this one was joined to. */
  duplicateOfNumber: z.number().int().nullable(),
  /** True when the signed-in person is the reporter or follows it. */
  mine: z.boolean(),
  /** A question is waiting for the reporter (or, for `audience: editors`, for an editor). */
  waitingForAnswer: z.boolean(),
  /** The developer went ahead without an answer; the result is its best guess. */
  bestGuess: z.boolean(),
  /** What the developer is doing right now, when it is on this report. */
  progress: z.string().nullable(),
  change: ImprovementChangeSummarySchema.nullable(),
  /** The reporter's answer to "Is your problem fixed?". */
  feedback: z.enum(['fixed', 'not_quite']).nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ImprovementReport = z.infer<typeof ImprovementReportSchema>;

/** `GET /reports/:id`: the report with its text, attachments and thread. */
export const ImprovementReportDetailSchema = ImprovementReportSchema.extend({
  body: z.string(),
  attachments: z.array(ImprovementAttachmentSchema),
  thread: z.array(ImprovementMessageSchema),
  /**
   * Set when the developer found this to be a matter of the site's content and the report was
   * filed from a draft: the web app may offer to send `message` to that draft's assistant.
   */
  siteAgentSuggestion: z.object({ sessionId: z.string(), message: z.string() }).nullable(),
  /** Editors and admins only; null for others. */
  spendUsd: z.number().nullable(),
  /**
   * Editors and admins only: the technical cause of the developer's last failed attempt on this
   * report (an error message, not meant for everyone). Absent or null when there is none.
   */
  lastProblem: z.object({ at: z.string(), detail: z.string() }).nullable().optional(),
  /** Editors and admins only: the developer gave up on this report and it can be tried again (`POST /reports/:id/retry`). */
  canRetry: z.boolean().optional(),
});
export type ImprovementReportDetail = z.infer<typeof ImprovementReportDetailSchema>;

/** `GET /reports` (`?scope=all` for editors and admins; default: the person's own). */
export const ImprovementReportListSchema = z.object({ reports: z.array(ImprovementReportSchema) });
export type ImprovementReportList = z.infer<typeof ImprovementReportListSchema>;

/**
 * `POST /uploads`: the request body is the image itself (`Content-Type: image/png`, `image/jpeg`
 * or `image/webp`). The answer's `uploadId` goes into `FileReportRequest.screenCaptureId`.
 */
export const ImprovementUploadResponseSchema = z.object({ uploadId: z.string() });

/** `POST /reports`. Answers `{ report: ImprovementReportDetail }` with status 201. */
export const FileReportRequestSchema = z.object({
  kind: ReportKindSchema,
  title: z.string().trim().min(3).max(200),
  body: z.string().trim().min(1).max(20_000),
  /** Draft the report is filed from. */
  sessionId: z.string().min(1).max(200).optional(),
  /** From `POST /uploads`. Leave out when the reporter unticked the screen capture. */
  screenCaptureId: z.string().min(1).max(200).optional(),
  /** Where that image came from: a capture of the screen (default) or a file the reporter chose. */
  screenCaptureSource: z.enum(['capture', 'file']).optional(),
  /** Editors and admins: the person the report is filed for (a name or an address). */
  onBehalfOf: z.string().trim().min(1).max(200).optional(),
  /** Editors and admins: the email log entry the request came in with. */
  inboundEmailId: z.string().min(1).max(200).optional(),
});
export type FileReportRequest = z.infer<typeof FileReportRequestSchema>;

/**
 * `GET /inbound-emails` (editors and admins, levels `reports` and `full`): the newest emails
 * Halley received, just enough to pick the one a request came in with when filing a report on
 * someone's behalf (`FileReportRequest.inboundEmailId`). The full email log stays admin-only.
 */
export const ImprovementInboundEmailSchema = z.object({
  id: z.string(),
  /** The sender's name when the email gave one, else the address. */
  from: z.string(),
  subject: z.string(),
  receivedAt: z.string(),
});
export type ImprovementInboundEmail = z.infer<typeof ImprovementInboundEmailSchema>;
export const ImprovementInboundEmailListSchema = z.object({ emails: z.array(ImprovementInboundEmailSchema) });

export const ReportResponseSchema = z.object({ report: ImprovementReportDetailSchema });
export type ReportResponse = z.infer<typeof ReportResponseSchema>;

/** `POST /reports/:id/messages`: a message, or the answer to the developer's question. */
export const PostReportMessageRequestSchema = z.object({ body: z.string().trim().min(1).max(20_000) });
export type PostReportMessageRequest = z.infer<typeof PostReportMessageRequestSchema>;

/** `POST /reports/:id/feedback`: "Is your problem fixed?" `false` sends the report back to the developer. */
export const ReportFeedbackRequestSchema = z.object({
  fixed: z.boolean(),
  /** With `fixed: false`: what is still wrong. */
  note: z.string().trim().max(20_000).optional(),
});
export type ReportFeedbackRequest = z.infer<typeof ReportFeedbackRequestSchema>;

/**
 * `GET /answer/:token` (no sign-in): what the emailed link shows. `POST /answer/:token` takes
 * `AnswerByLinkRequest` once and answers `{ ok: true }`.
 */
export const AnswerLinkInfoSchema = z.object({
  reportNumber: z.number().int(),
  reportTitle: z.string(),
  question: z.string(),
  /** False when the link was used, the question was answered elsewhere, or it expired. */
  open: z.boolean(),
});
export type AnswerLinkInfo = z.infer<typeof AnswerLinkInfoSchema>;
export const AnswerByLinkRequestSchema = z.object({ body: z.string().trim().min(1).max(20_000) });
export type AnswerByLinkRequest = z.infer<typeof AnswerByLinkRequestSchema>;

// ---------------------------------------------------------------------------------------------
// Changes ("What changed")
// ---------------------------------------------------------------------------------------------

/** One entry of "What changed" on the improved version. */
export const ImprovementChangeSchema = z.object({
  id: z.string(),
  reportId: z.string(),
  reportNumber: z.number().int(),
  kind: ReportKindSchema,
  /** The report's title. */
  title: z.string(),
  /** What changed, in plain words. */
  summary: z.string(),
  /** Who asked. */
  askedBy: ImprovementPersonSchema,
  /** When it was asked for. */
  askedAt: z.string(),
  /** When it first went live on the improved version. */
  liveAt: z.string().nullable(),
  state: ChangeStateSchema,
  /** The state in plain words, ready to show. */
  stateLabel: z.string(),
  /** False while someone has turned it off. */
  enabled: z.boolean(),
  disabledBy: ImprovementPersonSchema.nullable(),
  disabledAt: z.string().nullable(),
  /** True until the change is part of normal Halley: show `trialLabel` next to it. */
  trial: z.boolean(),
  trialLabel: z.string(),
  /** The pull request (editors and admins; null for contributors). */
  prUrl: z.string().nullable(),
  prNumber: z.number().int().nullable(),
  prDraft: z.boolean(),
  /** Pull request on the main repository, when an admin offered the change upstream. */
  upstreamPrUrl: z.string().nullable(),
  /** False when it went live after the person last looked at the list. */
  seen: z.boolean(),
  /** True when the signed-in person asked for it (ask them "Is your problem fixed?"). */
  mine: z.boolean(),
});
export type ImprovementChange = z.infer<typeof ImprovementChangeSchema>;

/** `GET /changes`. Newest first. */
export const ImprovementChangeListSchema = z.object({ changes: z.array(ImprovementChangeSchema) });
export type ImprovementChangeList = z.infer<typeof ImprovementChangeListSchema>;

/** `POST /changes/:id/off`, `/on`, `/rework`, `/offer-upstream` answer `{ change }`. */
export const ChangeResponseSchema = z.object({ change: ImprovementChangeSchema });
export type ChangeResponse = z.infer<typeof ChangeResponseSchema>;

/** `POST /changes/:id/rework` (editors, admins): what should be different. The feature stays live. */
export const ReworkRequestSchema = z.object({ note: z.string().trim().min(1).max(20_000) });
export type ReworkRequest = z.infer<typeof ReworkRequestSchema>;

// ---------------------------------------------------------------------------------------------
// Pause and settings
// ---------------------------------------------------------------------------------------------

/** `POST /pause` (editors, admins). Leave a field out to keep it. Answers `ImprovementPause`. */
export const PauseRequestSchema = z.object({
  developerPaused: z.boolean().optional(),
  /** ISO date or date-time; null clears it. */
  pausedUntil: z.string().max(40).nullable().optional(),
});
export type PauseRequest = z.infer<typeof PauseRequestSchema>;

/** The developer only starts work between `start` and `end` (24-hour `HH:MM`, may cross midnight). */
export const WorkingHoursSchema = z.object({
  start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  /** IANA time zone, for example `America/Los_Angeles`. */
  timeZone: z.string().min(1).max(64),
});
export type WorkingHours = z.infer<typeof WorkingHoursSchema>;

/** The three models the developer uses: its work, triage, and the reviewer of its changes. */
export const DeveloperModelRoleSchema = z.enum(['developer', 'triage', 'review']);
export type DeveloperModelRole = z.infer<typeof DeveloperModelRoleSchema>;

/** One of the developer's models as it stands: the one in use, where it comes from, and whether it can be used. */
export const ImprovementModelChoiceSchema = z.object({
  /** In use, fully qualified (`opencode-go/kimi-k3`, `anthropic/claude-sonnet-5-5`). */
  ref: z.string(),
  /** What it is without an admin's choice: the install's setting or the chat models'. */
  defaultRef: z.string(),
  /** An admin chose it in Halley (else it is the default). */
  chosen: z.boolean(),
  /** Why it cannot be used right now (not in the model list, no key), in plain words; null when it can. */
  problem: z.string().nullable(),
});
export type ImprovementModelChoice = z.infer<typeof ImprovementModelChoiceSchema>;

/** `GET /settings` and the answer of `PUT /settings` (admins). */
export const ImprovementSettingsSchema = z.object({
  developerPaused: z.boolean(),
  pausedUntil: z.string().nullable(),
  /** Most the developer may use in a day across everyone, in US dollars at list price. */
  dailyCapUsd: z.number(),
  /** The install's default (`HALLEY_DEVELOPER_DAILY_CAP_USD`). */
  dailyCapDefaultUsd: z.number(),
  /** Used so far today. */
  spentTodayUsd: z.number(),
  /** Null: the developer may work at any time. */
  workingHours: WorkingHoursSchema.nullable(),
  /**
   * Share (0 to 1) of the daily cap the developer may use on the shared subscription
   * (OpenCode Go), so it cannot lock editors out.
   */
  subscriptionShare: z.number().min(0).max(1),
  /** Days a question waits for its answer. */
  questionTimeoutDays: z.number().int().min(1).max(90),
  /** After that: `proceed` on the developer's best guess, or `close` the report. */
  questionTimeoutAction: z.enum(['proceed', 'close']),
  /** Repository the developer opens pull requests on, and the optional main repository. */
  codeRepo: z.string(),
  upstreamRepo: z.string().nullable(),
  /** The developer's models. */
  models: z.object({ developer: ImprovementModelChoiceSchema, triage: ImprovementModelChoiceSchema, review: ImprovementModelChoiceSchema }),
  /** Models that can be chosen, fully qualified, with a readable name; only providers with a key. */
  availableModels: z.array(z.object({ ref: z.string(), name: z.string() })),
});
export type ImprovementSettings = z.infer<typeof ImprovementSettingsSchema>;

/** `PUT /settings` (admins). Leave a field out to keep it. */
export const UpdateImprovementSettingsRequestSchema = z.object({
  developerPaused: z.boolean().optional(),
  pausedUntil: z.string().max(40).nullable().optional(),
  /** Null returns to the install's default. */
  dailyCapUsd: z.number().min(0).max(1000).nullable().optional(),
  workingHours: WorkingHoursSchema.nullable().optional(),
  subscriptionShare: z.number().min(0).max(1).optional(),
  questionTimeoutDays: z.number().int().min(1).max(90).optional(),
  questionTimeoutAction: z.enum(['proceed', 'close']).optional(),
  /** A model reference (`opencode-go/kimi-k3`); null returns to the default. */
  developerModel: z.string().trim().min(1).max(120).nullable().optional(),
  triageModel: z.string().trim().min(1).max(120).nullable().optional(),
  reviewModel: z.string().trim().min(1).max(120).nullable().optional(),
});
export type UpdateImprovementSettingsRequest = z.infer<typeof UpdateImprovementSettingsRequestSchema>;

// ---------------------------------------------------------------------------------------------
// Spend, review page, snapshots, audit
// ---------------------------------------------------------------------------------------------

/** `GET /spend?month=YYYY-MM` (editors, admins). Amounts are US dollars at list price. */
export const ImprovementSpendSchema = z.object({
  month: z.string(),
  monthTotalUsd: z.number(),
  todayUsd: z.number(),
  dailyCapUsd: z.number(),
  byReport: z.array(
    z.object({
      reportId: z.string(),
      reportNumber: z.number().int().nullable(),
      title: z.string(),
      reporter: ImprovementPersonSchema.nullable(),
      usd: z.number(),
    }),
  ),
  byPerson: z.array(z.object({ person: ImprovementPersonSchema, usd: z.number(), reports: z.number().int() })),
});
export type ImprovementSpend = z.infer<typeof ImprovementSpendSchema>;

/** One outstanding pull request on the review page. */
export const ReviewItemSchema = z.object({
  /** Position in the suggested merge order, from 1. */
  order: z.number().int(),
  changeId: z.string(),
  reportId: z.string(),
  reportNumber: z.number().int(),
  title: z.string(),
  summary: z.string(),
  state: ChangeStateSchema,
  prNumber: z.number().int().nullable(),
  prUrl: z.string().nullable(),
  prDraft: z.boolean(),
  /** Size of the change. */
  files: z.number().int(),
  additions: z.number().int(),
  deletions: z.number().int(),
  paths: z.array(z.string()),
  /** Existing tests the change modifies or deletes. */
  changedTests: z.array(z.string()),
  openedAt: z.string(),
  ageDays: z.number().int(),
  /** Whether anyone turned the change off, and who. */
  disabled: z.boolean(),
  disabledBy: ImprovementPersonSchema.nullable(),
  /** Null: not known yet. */
  checksPassed: z.boolean().nullable(),
  reviewerOk: z.boolean().nullable(),
  /** The reviewer's concerns in full. */
  reviewerConcerns: z.array(z.string()),
  /** Report numbers of other outstanding changes touching the same files. */
  overlapsWith: z.array(z.number().int()),
  /** True when the change cannot go live and only waits for the maintainer. */
  blocked: z.boolean(),
});
export type ReviewItem = z.infer<typeof ReviewItemSchema>;

/** `GET /review` (editors, admins). */
export const ImprovementReviewSchema = z.object({
  /** Suggested merge order. A group with several items is a chain: merge them together, in order. */
  groups: z.array(z.object({ chained: z.boolean(), items: z.array(ReviewItemSchema) })),
  /** Reports the developer could not fix itself. */
  needsMaintainer: z.array(
    z.object({
      reportId: z.string(),
      reportNumber: z.number().int(),
      title: z.string(),
      /** The developer's explanation. */
      message: z.string(),
      since: z.string(),
    }),
  ),
  codeRepo: z.string(),
});
export type ImprovementReview = z.infer<typeof ImprovementReviewSchema>;

/** `GET /snapshots` (admins): conversation stores saved before a new build first opened them. */
export const ImprovementSnapshotSchema = z.object({
  /** The build that was about to start when the snapshot was taken. */
  id: z.string(),
  createdAt: z.string(),
  drafts: z.array(z.object({ sessionId: z.string(), title: z.string().nullable() })),
});
export type ImprovementSnapshot = z.infer<typeof ImprovementSnapshotSchema>;
export const ImprovementSnapshotListSchema = z.object({ snapshots: z.array(ImprovementSnapshotSchema) });

/** `POST /snapshots/:id/restore` (admins): puts one draft's conversation back. The draft is stopped first. */
export const RestoreSnapshotRequestSchema = z.object({ sessionId: z.string().min(1).max(200) });
export type RestoreSnapshotRequest = z.infer<typeof RestoreSnapshotRequestSchema>;

/** `GET /audit` (editors, admins): who did what, newest first. */
export const ImprovementAuditRowSchema = z.object({
  id: z.string(),
  at: z.string(),
  /** Null for something Halley did by itself. */
  actor: ImprovementPersonSchema.nullable(),
  /** For example `change.off`, `change.on`, `pause`, `canary.restart`, `settings`, `email.skipped`. */
  action: z.string(),
  /** A plain sentence. */
  summary: z.string(),
  reportNumber: z.number().int().nullable(),
  /** The technical cause behind it, when there is one (for example the error of a failed job). */
  technical: z.string().nullable().optional(),
});
export type ImprovementAuditRow = z.infer<typeof ImprovementAuditRowSchema>;
export const ImprovementAuditListSchema = z.object({ rows: z.array(ImprovementAuditRowSchema) });

/**
 * `POST /switch` (admins, level `full`). `off: true` switches improvements off: the developer is
 * given no work, everyone is set to the normal version, and drafts on the improved version are
 * moved back. `off: false` switches them on again (pauses set separately stay as they were).
 * Answers `SwitchResponse`.
 */
export const SwitchRequestSchema = z.object({ off: z.boolean() });
export type SwitchRequest = z.infer<typeof SwitchRequestSchema>;
export const SwitchResponseSchema = z.object({ switchedOff: ImprovementSwitchedOffSchema.nullable() });
export type SwitchResponse = z.infer<typeof SwitchResponseSchema>;

/** `POST /canary/restart`, `/canary/rollback`, `/canary/everyone-normal` (admins). */
export const CanaryActionResponseSchema = z.object({
  ok: z.literal(true),
  /** `everyone-normal`: how many people were moved. */
  moved: z.number().int().optional(),
});
