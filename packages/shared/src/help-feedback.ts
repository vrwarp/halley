/**
 * Halley Help, feedback and GitHub: the developer's brief, the GitHub issue and the outbox, and the
 * Help board. Everything that goes to GitHub is composed on the server (names, emails and what the
 * person typed are scrubbed there); these are the shapes the app reads.
 */
import { z } from 'zod';
import { HelpCaseCodeSchema, HelpCaseSchema, HelpMomentSchema } from './help-api.js';

/** The fingerprint's version: a change to how fingerprints are made bumps it, so groups never split silently. */
/**
 * v2 (fix round 1): Help's own steps and calls are left out; a failed HTTP status beats the client
 * error that wraps it (`HTTP_502`, not `ApiError`); frames in the minified bundle are keyed by file
 * only (minified names change with every build).
 * v3 (decision 25): frames in the minified bundle are first mapped to Halley's real file and function
 * with the source maps the server keeps (`web/src/…:publishNow`); a frame no map covers is still keyed
 * by its file only.
 */
export const HELP_FINGERPRINT_VERSION = 3;

export const HELP_CASE_KINDS = ['broken', 'stuck', 'most_broken', 'idea'] as const;
export type HelpCaseKind = (typeof HELP_CASE_KINDS)[number];

// ---------------------------------------------------------------------------------------------
// The developer brief (inside rendering; the issue is the same brief through the export gate)
// ---------------------------------------------------------------------------------------------

export const HELP_CONFIDENCE = ['near_certain', 'likely', 'possible', 'guess'] as const;
export const HelpConfidenceSchema = z.enum(HELP_CONFIDENCE);
export type HelpConfidence = z.infer<typeof HelpConfidenceSchema>;
export const HELP_CONFIDENCE_WORDS: Record<HelpConfidence, string> = { near_certain: 'near certain', likely: 'likely', possible: 'possible', guess: 'guess' };

export const HelpBriefFactSchema = z.object({
  text: z.string(),
  /** `live`: seen as it happened; `afterwards`: filled in later (server logs collected after it). */
  seen: z.enum(['live', 'afterwards']),
  /** The field in the JSON bundle that backs it (`evidence.requests[2]`). */
  ref: z.string().nullable(),
  /** The request it is about (matched exactly, never as a substring). */
  requestId: z.string().nullable().optional(),
});
export type HelpBriefFact = z.infer<typeof HelpBriefFactSchema>;

export const HelpBriefSchema = z.object({
  code: HelpCaseCodeSchema,
  moment: HelpMomentSchema,
  /** One line, readable on a phone: "Likely cause (possible): … · Evidence: … · Reproduced: not attempted". */
  triage: z.string(),
  whatHappened: z.string(),
  /** Null when there is no step to complete (fix round 10: as on the issue). */
  expected: z.string().nullable(),
  steps: z.array(z.string()),
  evidence: z.array(HelpBriefFactSchema),
  alreadyTried: z.array(z.string()),
  component: z.string(),
  likelyCause: z.object({ text: z.string(), confidence: HelpConfidenceSchema, refs: z.array(z.string()), codeArea: z.string().nullable() }),
  wouldProve: z.string(),
  severity: z.object({ level: z.enum(['low', 'medium', 'high', 'critical']), words: z.string() }),
  sinceLastGood: z.string().nullable(),
  fingerprint: z.object({ v: z.number().int(), hash: z.string() }).nullable(),
});
export type HelpBrief = z.infer<typeof HelpBriefSchema>;

/** `POST /board/check`: Halley's status in one sentence, from the server lenses. */
export const HelpCheckNowSchema = z.object({ sentence: z.string(), lenses: z.array(z.object({ lens: z.string(), state: z.string(), code: z.string() })) });
export type HelpCheckNow = z.infer<typeof HelpCheckNowSchema>;

// ---------------------------------------------------------------------------------------------
// For the developer: issues, the outbox, the board, retention
// ---------------------------------------------------------------------------------------------

export const HelpOutboxItemSchema = z.object({
  id: z.string(),
  kind: z.enum(['open_issue', 'comment', 'update_issue']),
  caseCode: z.string().nullable(),
  state: z.enum(['waiting', 'sent']),
  attempts: z.number().int(),
  /** "Waiting to reach the developer, tried 3 times — GitHub said 401: token expired". */
  reason: z.string().nullable(),
  nextAt: z.string().nullable(),
  createdAt: z.string(),
});
export type HelpOutboxItem = z.infer<typeof HelpOutboxItemSchema>;

/**
 * Decision 64: one disk cap replaces the ten retention settings (a plain setting, `disk_cap_mb`, in
 * Admin's Help settings). Over it, the oldest data goes first (masked recordings, then rebuilt
 * screens, then closed cases' attachments, then whole cases whose issue isn't open). How much a
 * device keeps and one replay's size are fixed.
 */
export const DEFAULT_HELP_DISK_CAP_MB = 2048;

/** `GET /board` (editors and admins): every case, newest first, and what waits in the outbox. */
export const HelpBoardSchema = z.object({
  cases: z.array(HelpCaseSchema),
  /** Outbox items not sent yet. */
  outbox: z.array(HelpOutboxItemSchema),
  /** Where help issues go (`vrwarp/halley`). */
  repo: z.string(),
});
export type HelpBoard = z.infer<typeof HelpBoardSchema>;

/** `GET /cases/:id/developer`: the developer's case page (admins): the brief, the trace, everything. */
export const HelpDeveloperCaseSchema = z.object({
  brief: HelpBriefSchema,
  /** The stitched trace: browser and server lines on one timeline, by request id. */
  trace: z.array(z.object({ at: z.string(), side: z.enum(['device', 'server']), text: z.string(), requestId: z.string().nullable(), failed: z.boolean().optional() })),
  /** The unmasked trail: what the person did, with their words (inside only). */
  trail: z.array(z.string()),
  /** Why there is nothing to replay (in front of Halley, stuck): no "Reproduce it" then. */
  noReplay: z.string().nullable().default(null),
  /** "Copy everything for my coding agent": the brief, the bundle and how to reproduce, as one text. */
  forCodingAgent: z.string(),
});
export type HelpDeveloperCase = z.infer<typeof HelpDeveloperCaseSchema>;

/** Issue titles in the developer's words, per situation (Halley's own fixed wording: they may leave). */
/** The title for one failed request while Halley answered (fix round 3: not "Halley unreachable"). */
export const HELP_ISSUE_TITLE_ONE_REQUEST = 'One request failed while Halley answered';

export const HELP_ISSUE_TITLES: Record<string, string> = {
  preview_not_loading: 'Preview does not load',
  publish_failed: 'Publish does not finish',
  publish_disabled: 'Publish stays disabled',
  upload_failed: 'Image upload fails',
  assistant_not_answering: 'Assistant does not answer',
  allowance_used: 'Assistant allowance used up',
  save_failed: 'Change does not save',
  signed_out: 'Unexpected sign-out',
  cannot_sign_in: 'Sign-in fails',
  email_not_arriving: 'Email to Halley not answered',
  page_missing: 'Expected page missing',
  image_wrong: 'Image looks wrong',
  slow: 'Halley is slow',
  draft_wont_open: 'Draft does not open or start',
  server_unreachable: 'Halley unreachable',
  connection_dropped: 'Live connection keeps dropping',
  undo_confusion: 'Undo does not do what was expected',
  cant_edit_text: 'Text cannot be edited',
  new_page_failed: 'New page does not appear',
  site_checks_failed: 'Site checks fail',
  app_crashed: 'App stops on a screen',
  control_not_working: 'Button does not work',
  idea: 'Idea',
  general: 'Problem',
};

/** The area label an issue gets, per situation. */
export const HELP_ISSUE_AREAS: Record<string, string> = {
  preview_not_loading: 'preview',
  publish_failed: 'publish',
  publish_disabled: 'publish',
  upload_failed: 'uploads',
  image_wrong: 'uploads',
  assistant_not_answering: 'assistant',
  allowance_used: 'assistant',
  save_failed: 'editor',
  cant_edit_text: 'editor',
  undo_confusion: 'editor',
  new_page_failed: 'editor',
  page_missing: 'editor',
  signed_out: 'sign-in',
  cannot_sign_in: 'sign-in',
  email_not_arriving: 'email',
  server_unreachable: 'server',
  connection_dropped: 'server',
  slow: 'server',
  draft_wont_open: 'drafts',
  site_checks_failed: 'checks',
  app_crashed: 'app',
  control_not_working: 'app',
  idea: 'idea',
  general: 'app',
};

/** `POST /cases/:code/send`: the case goes to the developer (its own GitHub issue). */
export const HelpSendResponseSchema = z.object({ result: z.enum(['sent', 'already']) });
