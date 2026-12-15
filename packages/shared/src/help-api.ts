/**
 * Halley Help: the public API under `/api/help`. Help cases replace the old reports.
 *
 * A **case** is one problem (or idea), with the reference code the device made for it, the kind of
 * moment (stuck, broken, most things broken, an idea), the device's evidence (a recorder snapshot
 * or a frozen case, in the shared event format), the person's answers to Help's cards, their goal,
 * the parcel-tracker stage, and the server's evidence (collected when the case arrives).
 *
 * Intake writes every case to a file first, then the database (owner decision 19).
 */
import { z } from 'zod';
import { FixedLabelSchema, FrozenCaseSchema, HelpEventSchema, IntentActionSchema, RECORDER_STATES, RouteTemplateSchema } from './help-events.js';

export const HELP_API_BASE = '/api/help';

// ---------------------------------------------------------------------------------------------
// Shared pieces
// ---------------------------------------------------------------------------------------------

/** A reference code as stored: `HLP-7K2Q-M4XA` (normalised; see `normalizeReferenceCode`). */
export const HelpCaseCodeSchema = z.string().regex(/^HLP-[2-9A-Y]{4}-[2-9A-Y]{4}$/);

/**
 * The kind of moment (charter M1 to M3, plus ideas): `stuck` (nothing broke, the person can't do
 * what they want), `broken` (an error, a crash, a hang), `most_broken` (the server, the AI, the
 * network or email down), `idea` (something Halley could do better).
 */
export const HELP_MOMENTS = ['stuck', 'broken', 'most_broken', 'idea'] as const;
export const HelpMomentSchema = z.enum(HELP_MOMENTS);
export type HelpMoment = z.infer<typeof HelpMomentSchema>;

/** Where Help was opened from. */
export const HELP_SOURCES = [
  'button',
  'error_card',
  'long_press',
  'mini_button',
  'disabled',
  'struggle',
  'nudge',
  'menu',
  'email',
  'on_behalf',
  'migrated',
] as const;
export const HelpSourceSchema = z.enum(HELP_SOURCES);
export type HelpSource = z.infer<typeof HelpSourceSchema>;

/**
 * The parcel tracker. Only `received` is set by this slice; the later stages are set by the
 * GitHub tracking (a later slice), each with its own trigger (concept §6).
 */
export const HELP_STAGES = ['received', 'understood', 'sent', 'working', 'fixed', 'told'] as const;
export const HelpStageSchema = z.enum(HELP_STAGES);
export type HelpStage = z.infer<typeof HelpStageSchema>;

export const HELP_STAGE_LABELS: Record<HelpStage, string> = {
  received: 'Received',
  understood: 'Understood',
  sent: 'Sent to the developer',
  working: 'Being worked on',
  fixed: 'Fixed',
  told: "You've been told",
};

export const HELP_MOMENT_LABELS: Record<HelpMoment, string> = {
  stuck: 'Stuck',
  broken: 'Something broke',
  most_broken: 'Most things down',
  idea: 'An idea',
};

/** Card and answer ids of Help's own cards: `happened.upload`, `not_sure`. */
export const HelpCardIdSchema = z.string().regex(/^[a-z][a-z0-9_.-]{0,79}$/);

/** One answer the person gave on a card. */
export const HelpAnswerSchema = z
  .object({
    card: HelpCardIdSchema,
    answer: HelpCardIdSchema,
    /** The answer's words as shown (Halley's own wording; stays inside the church). */
    label: z.string().max(300),
    /** Device time, epoch ms. */
    at: z.number().int().min(0),
    /** What the person typed or said instead of tapping (one answer slot only). Inside only. */
    typed: z.string().max(1000).optional(),
  })
  .strict();
export type HelpAnswer = z.infer<typeof HelpAnswerSchema>;

/** What the person was hoping to do. */
export const HelpGoalSchema = z
  .object({
    /** Halley's own action name for it, when known (`publish.start`). */
    action: IntentActionSchema.optional(),
    /** The goal in plain words (Halley's wording or the person's). Inside only. */
    words: z.string().max(500).optional(),
    /** True when the person confirmed it; false when Help guessed. */
    confirmed: z.boolean(),
  })
  .strict();
export type HelpGoal = z.infer<typeof HelpGoalSchema>;

/** The control the case is about (long-press "This isn't working", a disabled control). */
export const HelpSubjectSchema = z
  .object({
    helpId: FixedLabelSchema.optional(),
    role: z.string().regex(/^[a-z]{1,24}$/).optional(),
    /** Why it was disabled, when Halley knew (`publish.no_changes`). */
    reason: HelpCardIdSchema.optional(),
  })
  .strict();
export type HelpSubject = z.infer<typeof HelpSubjectSchema>;

/** The recorder's status as the device reported it (for "I can't keep notes on this device"). */
export const HelpRecorderStatusSchema = z
  .object({
    state: z.enum(RECORDER_STATES),
    storage: z.enum(['starting', 'indexeddb', 'memory']),
    storageReason: z.enum(['indexeddb_unavailable', 'quota_exceeded']).nullable(),
    offReason: z.string().regex(/^[a-z_]{1,40}$/).nullable(),
    persisted: z.boolean().nullable(),
    evicted: z.boolean(),
    events: z.number().int().min(0),
    approxBytes: z.number().int().min(0),
    dropped: z.number().int().min(0),
    overhead: z.number().min(0),
    frozenCases: z.number().int().min(0),
  })
  .strict();
export type HelpRecorderStatus = z.infer<typeof HelpRecorderStatusSchema>;

/** The recorder's recent events (`FlightRecorder.snapshot()`), trimmed by the device to fit. */
export const HelpSnapshotSchema = z
  .object({
    takenAt: z.number().int().min(0),
    deviceId: z.string().regex(/^[A-Z2-9]{2,8}$/),
    events: z.array(HelpEventSchema).max(20_000),
    status: HelpRecorderStatusSchema,
  })
  .strict();
export type HelpSnapshot = z.infer<typeof HelpSnapshotSchema>;

/** The device's evidence: a frozen case (made at the failure) and/or a recorder snapshot. */
export const HelpDeviceEvidenceSchema = z
  .object({
    frozenCase: FrozenCaseSchema.optional(),
    snapshot: HelpSnapshotSchema.optional(),
  })
  .strict();
export type HelpDeviceEvidence = z.infer<typeof HelpDeviceEvidenceSchema>;

// ---------------------------------------------------------------------------------------------
// The lights: lenses
// ---------------------------------------------------------------------------------------------

/** The chain shown by "Show me", in order. */
export const HELP_CHAIN_LENSES = ['phone', 'server', 'draft', 'preview', 'assistant', 'email', 'github'] as const;
export type HelpChainLens = (typeof HELP_CHAIN_LENSES)[number];

/** Every server lens (each a named, read-only endpoint `GET /api/help/lens/<name>`). */
export const HELP_SERVER_LENSES = ['health', 'draft', 'preview', 'assistant', 'email', 'github', 'recent-errors'] as const;
export type HelpServerLens = (typeof HELP_SERVER_LENSES)[number];

/**
 * `ok`, `degraded` (working, with trouble), `down`, `no_answer` (no answer within 2 s: its own
 * state, not "down"), `not_applicable` (nothing to check, for example no draft open), `unknown`.
 */
export const LENS_STATES = ['ok', 'degraded', 'down', 'no_answer', 'not_applicable', 'unknown'] as const;
export const LensStateSchema = z.enum(LENS_STATES);
export type LensState = z.infer<typeof LensStateSchema>;

/** Each lens has 2 seconds (on the server for its source, and on the device for the request). */
export const HELP_LENS_TIMEOUT_MS = 2_000;

/** What one server lens answers. `facts` holds numbers, codes and short ids only. */
export const HelpLensResultSchema = z
  .object({
    lens: z.enum(HELP_SERVER_LENSES),
    state: LensStateSchema,
    /** Why, as a code: `preview_not_ready`, `allowance_used`, `token_expired`. */
    code: z.string().regex(/^[a-z][a-z0-9_]{0,47}$/),
    /** How long the source took on the server, ms. */
    ms: z.number().min(0),
    checkedAt: z.string(),
    facts: z.record(z.union([z.string().max(200), z.number(), z.boolean(), z.null()])).default({}),
  })
  .strict();
export type HelpLensResult = z.infer<typeof HelpLensResultSchema>;

/** `GET /api/help/lens/assistant-chat?session=ID`: what the person typed to the assistant (decision 17). Inside only. */
export const HelpAssistantChatLensSchema = z.object({
  state: LensStateSchema,
  messages: z.array(z.object({ text: z.string(), at: z.number().nullable() })),
});
export type HelpAssistantChatLens = z.infer<typeof HelpAssistantChatLensSchema>;

/** A light as the device worked it out (server lens result, or a device check). */
export const HelpLightSchema = z
  .object({
    lens: z.enum(HELP_CHAIN_LENSES),
    state: LensStateSchema,
    code: z.string().regex(/^[a-z][a-z0-9_]{0,47}$/),
    /** Round trip from the device, ms (null for a device-only check). */
    ms: z.number().min(0).nullable(),
  })
  .strict();
export type HelpLight = z.infer<typeof HelpLightSchema>;

/** The lights as they were when Help ran them, attached to the case. */
export const HelpLightsSchema = z
  .object({
    at: z.number().int().min(0),
    sentence: z.string().max(300),
    lights: z.array(HelpLightSchema).max(20),
  })
  .strict();
export type HelpLights = z.infer<typeof HelpLightsSchema>;

// ---------------------------------------------------------------------------------------------
// Allowances
// ---------------------------------------------------------------------------------------------

/**
 * `GET /api/help/allowance`: the person's assistant allowance (for plain account answers) and
 * Help's own small daily AI allowance, separate from editing.
 */
export const HelpAllowanceSchema = z.object({
  assistant: z.object({
    capped: z.boolean(),
    spentTodayUsd: z.number(),
    dailyCapUsd: z.number(),
    /** When the day's allowance starts again (ISO). */
    resetsAt: z.string(),
  }),
  help: z.object({
    capped: z.boolean(),
    spentTodayUsd: z.number(),
    dailyCapUsd: z.number(),
    resetsAt: z.string(),
  }),
});
export type HelpAllowance = z.infer<typeof HelpAllowanceSchema>;

/** `PUT /api/help/settings` (admins): Help's own daily AI allowance and how the developer is named. */
export const HelpSettingsSchema = z.object({
  helpDailyCapUsd: z.number().min(0).max(1000),
  /** Decision 1: messages name the developer by first name, or say "the developer". */
  developerName: z.string().trim().max(40).nullable(),
});
export type HelpSettings = z.infer<typeof HelpSettingsSchema>;

// ---------------------------------------------------------------------------------------------
// Cases
// ---------------------------------------------------------------------------------------------

/**
 * `POST /cases`: file a case. Sent as soon as Help opens from an error, or after the first answer
 * when someone is stuck. Filing the same code again only adds to it (it is idempotent).
 * Signed-out people may file too (from the sign-in screen); those cases have no person.
 */
export const CreateHelpCaseRequestSchema = z
  .object({
    code: HelpCaseCodeSchema,
    moment: HelpMomentSchema,
    source: HelpSourceSchema,
    /** The flow the cards ran (`publish_failed`, `general`). */
    situation: HelpCardIdSchema.optional(),
    subject: HelpSubjectSchema.optional(),
    /** The draft it is about. */
    sessionId: z.string().min(1).max(200).optional(),
    /** The screen, as a route template. */
    route: RouteTemplateSchema.optional(),
    evidence: HelpDeviceEvidenceSchema.default({}),
    answers: z.array(HelpAnswerSchema).max(100).default([]),
    goal: HelpGoalSchema.optional(),
    /** The person's own words (optional). Inside only. */
    words: z.string().max(5000).optional(),
    lights: HelpLightsSchema.optional(),
    /** True when the person pressed Send (rather than the case being filed in the background). */
    sentByPerson: z.boolean().optional(),
    /** Editors and admins: the person this is for (a name or an address), when they do not sign in. */
    onBehalfOf: z.string().trim().min(1).max(200).optional(),
    /** Editors and admins: the email the problem came in with. */
    inboundEmailId: z.string().min(1).max(200).optional(),
  })
  .strict();
export type CreateHelpCaseRequest = z.input<typeof CreateHelpCaseRequestSchema>;

/** `POST /cases/:code/enrich`: more answers, events, the goal or the lights, added later. */
export const EnrichHelpCaseRequestSchema = z
  .object({
    moment: HelpMomentSchema.optional(),
    situation: HelpCardIdSchema.optional(),
    answers: z.array(HelpAnswerSchema).max(100).optional(),
    /** More device events (de-duplicated by `t` and `seq`). */
    events: z.array(HelpEventSchema).max(5000).optional(),
    goal: HelpGoalSchema.optional(),
    words: z.string().max(5000).optional(),
    lights: HelpLightsSchema.optional(),
    sentByPerson: z.boolean().optional(),
  })
  .strict();
export type EnrichHelpCaseRequest = z.input<typeof EnrichHelpCaseRequestSchema>;

export const HelpPersonSchema = z.object({ email: z.string(), name: z.string() });
export type HelpPerson = z.infer<typeof HelpPersonSchema>;

/** A case as listed. */
export const HelpCaseSchema = z.object({
  id: z.string(),
  code: HelpCaseCodeSchema,
  moment: HelpMomentSchema,
  source: HelpSourceSchema,
  situation: z.string().nullable(),
  /** One plain line saying what it is about. */
  summary: z.string(),
  stage: HelpStageSchema,
  stageLabel: z.string(),
  /** Null for a case filed while signed out. */
  person: HelpPersonSchema.nullable(),
  filedBy: HelpPersonSchema.nullable(),
  onBehalfOf: z.string().nullable(),
  sessionId: z.string().nullable(),
  sentByPerson: z.boolean(),
  mine: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type HelpCase = z.infer<typeof HelpCaseSchema>;

/** What the server evidence collector found for the case (no log text: counts and codes). */
export const HelpServerEvidenceSummarySchema = z.object({
  matchedBy: z.enum(['ids', 'time_window', 'none']),
  lines: z.number().int(),
  errorCodes: z.array(z.string()),
  crashNotes: z.number().int(),
  partial: z.boolean(),
  collectedAt: z.string(),
});
export type HelpServerEvidenceSummary = z.infer<typeof HelpServerEvidenceSummarySchema>;

export const HelpCaseMessageSchema = z.object({
  id: z.string(),
  authorKind: z.enum(['user', 'system']),
  person: HelpPersonSchema.nullable(),
  body: z.string(),
  createdAt: z.string(),
});
export type HelpCaseMessage = z.infer<typeof HelpCaseMessageSchema>;

/** `GET /cases/:id`: the case with everything it carries. */
export const HelpCaseDetailSchema = HelpCaseSchema.extend({
  answers: z.array(HelpAnswerSchema),
  goal: HelpGoalSchema.nullable(),
  subject: HelpSubjectSchema.nullable(),
  words: z.string().nullable(),
  lights: HelpLightsSchema.nullable(),
  route: z.string().nullable(),
  device: z.object({
    events: z.number().int(),
    trigger: z.string().nullable(),
    recorder: HelpRecorderStatusSchema.nullable(),
  }),
  server: HelpServerEvidenceSummarySchema.nullable(),
  thread: z.array(HelpCaseMessageSchema),
});
export type HelpCaseDetail = z.infer<typeof HelpCaseDetailSchema>;

export const HelpCaseListSchema = z.object({ cases: z.array(HelpCaseSchema) });
export const HelpCaseResponseSchema = z.object({ case: HelpCaseDetailSchema });

/** `POST /cases/:id/messages`. */
export const PostHelpMessageRequestSchema = z.object({ body: z.string().trim().min(1).max(20_000) });

// ---------------------------------------------------------------------------------------------
// Quiet notes ("people get stuck here")
// ---------------------------------------------------------------------------------------------

export const HELP_STRUGGLE_KINDS = ['repeated_taps', 'undo_loop', 'back_and_forth', 'disabled_tapped', 'same_question'] as const;
export const HelpStruggleKindSchema = z.enum(HELP_STRUGGLE_KINDS);
export type HelpStruggleKind = z.infer<typeof HelpStruggleKindSchema>;

/** `POST /notes`: a quiet "people get stuck here" note (decision 2). Codes only. */
export const HelpStuckNoteRequestSchema = z
  .object({
    kind: HelpStruggleKindSchema,
    route: RouteTemplateSchema.optional(),
    helpId: FixedLabelSchema.optional(),
  })
  .strict();
export type HelpStuckNoteRequest = z.infer<typeof HelpStuckNoteRequestSchema>;

export const HelpStuckNoteSchema = z.object({
  kind: HelpStruggleKindSchema,
  route: z.string().nullable(),
  helpId: z.string().nullable(),
  count: z.number().int(),
  people: z.number().int(),
  lastAt: z.string(),
});
export type HelpStuckNote = z.infer<typeof HelpStuckNoteSchema>;
export const HelpStuckNoteListSchema = z.object({ notes: z.array(HelpStuckNoteSchema) });

/** `GET /status`: who the person is to Help. */
export const HelpStatusSchema = z.object({
  signedIn: z.boolean(),
  role: z.enum(['contributor', 'editor', 'admin']).nullable(),
  /** How messages name the developer ("the developer" unless an admin set a first name). */
  developerName: z.string(),
});
export type HelpStatus = z.infer<typeof HelpStatusSchema>;
