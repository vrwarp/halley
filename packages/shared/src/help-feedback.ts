/**
 * Halley Help, feedback and GitHub (slice 4): the case for the person (the receipt) and for the
 * developer (the brief), completeness checked by code, the export gate's "what leaves" note, the
 * GitHub issue and the outbox, and the Help board.
 *
 * Everything that leaves the church is composed on the server and passes the export gate there;
 * these are the shapes the app reads.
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

// ---------------------------------------------------------------------------------------------
// Completeness: "enough", per case type, checked by code
// ---------------------------------------------------------------------------------------------

export const HELP_CASE_KINDS = ['broken', 'stuck', 'most_broken', 'idea'] as const;
export type HelpCaseKind = (typeof HELP_CASE_KINDS)[number];

/**
 * What "enough" means for each kind of case (concept §3). `required` items are the gate: the issue
 * opens once they are there, or once Help has asked at most one more question and says why the rest
 * can't be had. The others are shown for context.
 */
export const HELP_COMPLETENESS_ITEMS = {
  route: { label: 'where it happened', required: ['broken'] },
  request_ids: { label: 'the trace', required: ['broken'] },
  server_lines: { label: 'server logs', required: ['broken'] },
  build: { label: "Halley's version", required: ['broken'] },
  failing_step: { label: 'the step that failed', required: ['broken'] },
  goal: { label: 'goal', required: ['stuck', 'idea'] },
  steps: { label: 'steps', required: ['stuck'] },
  screen: { label: 'the screen', required: ['stuck'] },
  device: { label: 'the device', required: ['most_broken'] },
  went_dark: { label: 'when it went dark', required: ['most_broken'] },
  last_good: { label: 'the last thing that worked', required: ['most_broken'] },
  how_often: { label: 'how often', required: ['idea'] },
} as const satisfies Record<string, { label: string; required: readonly HelpCaseKind[] }>;
export type HelpCompletenessItemId = keyof typeof HELP_COMPLETENESS_ITEMS;

/**
 * The same items in the person's words, for "What Sam will get" on their receipt (fix round 1: no
 * "the trace" or "server logs" in front of a volunteer; the developer's labels stay on the brief).
 */
export const HELP_COMPLETENESS_PERSON_LABELS: Record<HelpCompletenessItemId, string> = {
  route: 'which screen it was',
  request_ids: 'what your device did',
  server_lines: "what Halley's computer saw",
  build: 'which version of Halley',
  failing_step: 'the step that stopped',
  goal: 'what you were hoping to do',
  steps: 'your last few steps',
  screen: 'which screen it was',
  device: "your device's details",
  went_dark: 'when it stopped working',
  last_good: 'when it last worked',
  how_often: "how often you'd use it",
};

/** The receipt's sentence when there is nothing of the person's to read back (no "Is that right?" then). */
export const HELP_RECEIPT_NOTHING_TO_REFLECT = "I've got what your device noticed in the last few minutes.";

export const HelpCompletenessItemSchema = z.object({
  id: z.string(),
  label: z.string(),
  ok: z.boolean(),
  required: z.boolean(),
  /** Why it is missing ("Server logs: will be added when Halley is back"). */
  why: z.string().nullable(),
  /** The one card the device may ask to fill it (at most one more question). */
  fill: z.string().nullable(),
});
export type HelpCompletenessItem = z.infer<typeof HelpCompletenessItemSchema>;

export const HelpCompletenessSchema = z.object({
  kind: z.enum(HELP_CASE_KINDS),
  items: z.array(HelpCompletenessItemSchema),
  /** Every required item is there (or explained). */
  enough: z.boolean(),
  /** "What the developer will get: steps ✓ logs ✓ goal ✗". */
  line: z.string(),
});
export type HelpCompleteness = z.infer<typeof HelpCompletenessSchema>;

export function completenessLine(items: readonly Pick<HelpCompletenessItem, 'label' | 'ok'>[]): string {
  return `What the developer will get: ${items.map((i) => `${i.label} ${i.ok ? '✓' : '✗'}`).join(' ')}`;
}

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
  goal: z.object({ text: z.string(), confidence: z.enum(['confirmed', 'guessed', 'unknown']) }),
  whatHappened: z.string(),
  /** Null when there is no step to complete (fix round 10: as on the issue). */
  expected: z.string().nullable(),
  steps: z.array(z.string()),
  evidence: z.array(HelpBriefFactSchema),
  alreadyTried: z.array(z.string()),
  component: z.string(),
  likelyCause: z.object({ text: z.string(), confidence: HelpConfidenceSchema, refs: z.array(z.string()), codeArea: z.string().nullable() }),
  questions: z.array(z.string()),
  personThinks: z.string().nullable(),
  /** `reporter`: the person confirmed "Here's what I'll send"; `agent`: written by Help, not confirmed. */
  confirmedBy: z.enum(['reporter', 'agent']),
  wouldProve: z.string(),
  severity: z.object({ level: z.enum(['low', 'medium', 'high', 'critical']), words: z.string() }),
  sinceLastGood: z.string().nullable(),
  fingerprint: z.object({ v: z.number().int(), hash: z.string() }).nullable(),
});
export type HelpBrief = z.infer<typeof HelpBriefSchema>;

// ---------------------------------------------------------------------------------------------
// For the person: "Here's what I'll send", the meter, the "what leaves" note, attachments
// ---------------------------------------------------------------------------------------------

export const HELP_ATTACHMENT_KINDS = ['screenshot'] as const;
export const HelpAttachmentSchema = z.object({
  id: z.string(),
  kind: z.enum(HELP_ATTACHMENT_KINDS),
  mime: z.string(),
  bytes: z.number().int(),
  at: z.string(),
});
export type HelpAttachment = z.infer<typeof HelpAttachmentSchema>;

/** `POST /cases/:code/attachments`: a screenshot with a scribble. Stays inside the church. */
export const HelpAttachmentRequestSchema = z
  .object({
    kind: z.enum(HELP_ATTACHMENT_KINDS),
    mime: z.string().regex(/^image\/[a-z0-9.+-]{1,40}(;.{0,60})?$/),
    /** Base64 of the file: at most about 6 MB. */
    data: z.string().max(8_000_000),
  })
  .strict();
export type HelpAttachmentRequest = z.infer<typeof HelpAttachmentRequestSchema>;

/** What will leave (or left) for GitHub: the exact text, after the export gate. */
export const HelpOutwardSchema = z.object({
  /** One line for the receipt: "Going to GitHub: steps, codes, timings. Staying in Halley: your words, your screenshot." */
  line: z.string(),
  /** The exact title, labels and body (or +1 comment) that leave, as the gate let them out. */
  title: z.string().nullable(),
  labels: z.array(z.string()),
  body: z.string().nullable(),
  /** `will_send`, `sent`, `held` (the gate refused). */
  state: z.enum(['will_send', 'sent', 'held']),
  /** Parts the export gate left out (the field and the reason class, never the words); the rest went. */
  held: z.array(z.object({ field: z.string(), reason: z.string() })).default([]),
});
export type HelpOutward = z.infer<typeof HelpOutwardSchema>;

/** `GET /cases/:code/receipt`: the case as the person sees it before and after sending. */
export const HelpReceiptSchema = z.object({
  code: HelpCaseCodeSchema,
  /** "Here's what I'll send: You were …; when you pressed …, it stopped; you tried twice." */
  sentence: z.string(),
  completeness: HelpCompletenessSchema,
  outward: HelpOutwardSchema,
  attachments: z.array(HelpAttachmentSchema),
  /** True once the person said "Send it". */
  confirmed: z.boolean(),
});
export type HelpReceipt = z.infer<typeof HelpReceiptSchema>;

/**
 * `POST /cases/:code/send`: "Send it" (`confirmed`: the person confirmed what will be sent), or the
 * short path telling them "I've told the developer" (`confirmed: false`: the brief is agent-written).
 */
export const HelpSendRequestSchema = z.object({ confirmed: z.boolean(), change: z.string().max(2000).optional() }).strict();

/** `POST /board/check`: the lights chain on the server, in one sentence. */
export const HelpCheckNowSchema = z.object({ sentence: z.string(), lenses: z.array(z.object({ lens: z.string(), state: z.string(), code: z.string() })) });
export type HelpCheckNow = z.infer<typeof HelpCheckNowSchema>;

// ---------------------------------------------------------------------------------------------
// For the developer: issues, the outbox, the board, retention
// ---------------------------------------------------------------------------------------------

export const HelpOutboxItemSchema = z.object({
  id: z.string(),
  kind: z.enum(['open_issue', 'comment', 'update_issue']),
  caseCode: z.string().nullable(),
  state: z.enum(['waiting', 'sent', 'held']),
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
  /** Outbox items not sent yet (waiting or held). */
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
  attachments: z.array(HelpAttachmentSchema),
});
export type HelpDeveloperCase = z.infer<typeof HelpDeveloperCaseSchema>;

/** Issue titles in the developer's words, per situation (Halley's own fixed wording: they may leave). */
/** The title for one failed request while Halley answered (fix round 3: not "Halley unreachable"). */
export const HELP_ISSUE_TITLE_ONE_REQUEST = 'One request failed while Halley answered';

export const HELP_ISSUE_TITLES: Record<string, string> = {
  preview_not_loading: 'Preview never loads',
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
  image_wrong: 'Picture looks wrong',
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

// Responses of the slice-4 routes (the app checks every answer against these)
export const HelpSendResponseSchema = z.object({ result: z.string(), receipt: HelpReceiptSchema });
export const HelpAttachmentResponseSchema = z.object({ attachment: HelpAttachmentSchema });
