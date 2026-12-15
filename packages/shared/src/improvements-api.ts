/**
 * Public API of reports about Halley: every request and response under `/api/improvements`.
 * The control plane answers with these shapes and the web app parses them.
 */
import { z } from 'zod';

// ---------------------------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------------------------

export const IMPROVEMENTS_API_BASE = '/api/improvements';

/** What the signed-in person may do: `contributor` < `editor` < `admin`. */
export const ImprovementRoleSchema = z.enum(['contributor', 'editor', 'admin']);
export type ImprovementRole = z.infer<typeof ImprovementRoleSchema>;

export const REPORT_KINDS = ['bug', 'feature'] as const;
export const ReportKindSchema = z.enum(REPORT_KINDS);
export type ReportKind = z.infer<typeof ReportKindSchema>;

/** A report is `filed` (open) until someone closes it. */
export const REPORT_STATUSES = ['filed', 'closed'] as const;
export const ReportStatusSchema = z.enum(REPORT_STATUSES);
export type ReportStatus = z.infer<typeof ReportStatusSchema>;

/** A person as shown next to a report or message. `name` falls back to the email. */
export const ImprovementPersonSchema = z.object({
  email: z.string(),
  name: z.string(),
});
export type ImprovementPerson = z.infer<typeof ImprovementPersonSchema>;

// ---------------------------------------------------------------------------------------------
// GET /status
// ---------------------------------------------------------------------------------------------

/** `GET /status`: answers `404` while reporting is off. */
export const ImprovementsStatusSchema = z.object({
  level: z.literal('reports'),
  role: ImprovementRoleSchema,
});
export type ImprovementsStatus = z.infer<typeof ImprovementsStatusSchema>;

// ---------------------------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------------------------

/** One entry of a report's thread. */
export const ImprovementMessageSchema = z.object({
  id: z.string(),
  /** `user`: a person (see `person`). `system`: Halley itself. */
  authorKind: z.enum(['user', 'system']),
  person: ImprovementPersonSchema.nullable(),
  /** `status` is a one-line note about what happened. */
  kind: z.enum(['message', 'status']),
  body: z.string(),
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
  /** The person who reported it. */
  reporter: ImprovementPersonSchema,
  /** Set when an editor filed it for someone else. */
  filedBy: ImprovementPersonSchema.nullable(),
  /** Name or address of the person it was filed for, when they do not sign in. */
  onBehalfOf: z.string().nullable(),
  /** Draft the report was filed from. */
  sessionId: z.string().nullable(),
  /** True when the signed-in person is the reporter or follows it. */
  mine: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type ImprovementReport = z.infer<typeof ImprovementReportSchema>;

/** `GET /reports/:id`: the report with its text, attachments and thread. */
export const ImprovementReportDetailSchema = ImprovementReportSchema.extend({
  body: z.string(),
  attachments: z.array(ImprovementAttachmentSchema),
  thread: z.array(ImprovementMessageSchema),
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
 * `GET /inbound-emails` (editors and admins): the newest emails Halley received, just enough to
 * pick the one a request came in with when filing a report on someone's behalf
 * (`FileReportRequest.inboundEmailId`). The full email log stays admin-only.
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

/** `POST /reports/:id/messages`: a message on the report's thread. */
export const PostReportMessageRequestSchema = z.object({ body: z.string().trim().min(1).max(20_000) });
export type PostReportMessageRequest = z.infer<typeof PostReportMessageRequestSchema>;

// ---------------------------------------------------------------------------------------------
// Activity log
// ---------------------------------------------------------------------------------------------

/** `GET /audit` (editors, admins): who did what, newest first. */
export const ImprovementAuditRowSchema = z.object({
  id: z.string(),
  at: z.string(),
  /** Null for something Halley did by itself. */
  actor: ImprovementPersonSchema.nullable(),
  /** For example `report.filed`, `report.close`, `email.skipped`. */
  action: z.string(),
  /** A plain sentence. */
  summary: z.string(),
  reportNumber: z.number().int().nullable(),
});
export type ImprovementAuditRow = z.infer<typeof ImprovementAuditRowSchema>;
export const ImprovementAuditListSchema = z.object({ rows: z.array(ImprovementAuditRowSchema) });
