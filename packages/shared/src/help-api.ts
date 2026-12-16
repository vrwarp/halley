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
import { HelpGoalIdSchema, HelpGoalStateSchema } from './help-goals.js';
import { HelpPracticeMarkSchema, HelpPracticeSchema, HelpQueuedSchema } from './help-broken.js';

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
  /** The layer-2 help page (Halley's server away) or the standalone help page. */
  'help_page',
  /** Joy's office log, kept on her computer while Halley was away. */
  'office_log',
] as const;
export const HelpSourceSchema = z.enum(HELP_SOURCES);
export type HelpSource = z.infer<typeof HelpSourceSchema>;

/**
 * The parcel tracker, each stage with its trigger (concept §6, `help-feedback.ts`): received →
 * understood (a "likely" hypothesis, or `help:triaged`) → sent (the issue is open) → working (a
 * linked pull request) → fixed (merged: waiting for the update) → fixed_live (the running build
 * contains the fix: "Fixed, try again") → told (the "fixed" message went out).
 */
export const HELP_STAGES = ['received', 'understood', 'sent', 'working', 'fixed', 'fixed_live', 'told'] as const;
export const HelpStageSchema = z.enum(HELP_STAGES);
export type HelpStage = z.infer<typeof HelpStageSchema>;

export const HELP_STAGE_LABELS: Record<HelpStage, string> = {
  received: 'Received',
  understood: 'Understood',
  sent: 'Sent to the developer',
  working: 'Being worked on',
  fixed: 'Fixed',
  fixed_live: 'Fixed, try again',
  told: "You've been told",
};

/**
 * The same stages for the people helping (Joy's board, the issue table): short enough for a column,
 * and in a helper's words (fix round 1: never "You've been told" on Joy's own board).
 */
export const HELP_STAGE_LABELS_HELPER: Record<HelpStage, string> = {
  received: 'Received',
  understood: 'Understood',
  sent: 'Sent',
  working: 'Being fixed',
  fixed: 'Fixed',
  fixed_live: 'Fix is live',
  told: 'Person told',
};


/**
 * How a case ended when it did not (or not only) go the tracker's way:
 * - `sorted`: solved without the developer ("Sorted, not sent" on Joy's board);
 * - `kept_back`: Help did not send it on its own (Joy can **Send to the developer**);
 * - `stuck_note`: a stuck moment: stays in Halley as a "hard to find" note (decision 11);
 * - `wont_fix`: the developer closed it as not planned ("Here's an easier way");
 * - `duplicate`: moved to the surviving issue.
 */
export const HELP_OUTCOMES = ['sorted', 'kept_back', 'stuck_note', 'wont_fix', 'duplicate'] as const;
export const HelpOutcomeSchema = z.enum(HELP_OUTCOMES);
export type HelpOutcome = z.infer<typeof HelpOutcomeSchema>;

export const HELP_OUTCOME_LABELS: Record<HelpOutcome, string> = {
  sorted: 'Sorted, not sent',
  kept_back: 'Kept back',
  stuck_note: 'Kept as a "hard to find" note',
  wont_fix: "Here's an easier way",
  duplicate: 'Joined another case',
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
    /** Replay's medium layers on the device (slice 6): shed first under pressure, A then B. */
    medium: z.object({ a: z.enum(['on', 'shed']), b: z.enum(['on', 'shed']) }).strict().optional(),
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

/**
 * The request that just failed, as the lights saw it (fix round 1: the lights name the failure
 * instead of showing all green beside it). Codes only: the action, route template and status.
 */
export const HelpFailedLightSchema = z
  .object({
    action: z.string().regex(/^[a-z][a-z0-9_.-]{0,63}$/).nullable(),
    route: z.string().max(200).nullable(),
    /** HTTP status, or 0 when no answer came back. */
    status: z.number().int().min(0).max(999),
    /** Device time it failed. */
    at: z.number().int().min(0),
    /**
     * Fix round 3: Help knows the step failed (the card it opened from says so) but its notes on this
     * device were off, so it saw nothing of why. The lights then never say "everything is fine".
     */
    unseen: z.boolean().optional(),
  })
  .strict();
export type HelpFailedLight = z.infer<typeof HelpFailedLightSchema>;

/** The lights as they were when Help ran them, attached to the case. */
export const HelpLightsSchema = z
  .object({
    at: z.number().int().min(0),
    sentence: z.string().max(300),
    lights: z.array(HelpLightSchema).max(20),
    failed: HelpFailedLightSchema.nullable().optional(),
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
/** A person Help can hand a case to (decision 8: admin-configured, no built-in default). */
export const HelpContactSchema = z
  .object({
    /** As on the card: "Ask Joy now". */
    name: z.string().trim().min(1).max(40),
    /** How to reach them, as people would say it: "Church office, 01234 567890". */
    how: z.string().trim().max(200).default(''),
    /** The Halley account that gets the case on their list (optional). */
    email: z.string().trim().max(200).nullable().default(null),
    /** A number for **Text …** and **Call …** when Halley is down (digits, spaces, +). */
    phone: z.string().trim().max(30).regex(/^[0-9+()\s.-]*$/).default(''),
    /** When they can be reached, as people say it: "Mon to Fri, 9 to 1". */
    hours: z.string().trim().max(80).default(''),
  })
  .strict();
export type HelpContact = z.infer<typeof HelpContactSchema>;

export const HelpSettingsSchema = z.object({
  helpDailyCapUsd: z.number().min(0).max(1000),
  /** Decision 1: messages name the developer by first name, or say "the developer". */
  developerName: z.string().trim().max(40).nullable(),
  /** The people "Ask … now" hands a case to, first one first. None set: cards say "the office". */
  contacts: z.array(HelpContactSchema).max(5).default([]),
  /**
   * The model Help's agent runs on (`haiku-latest`, `opencode-go/<id>`), picked in Admin → Models.
   * Null: follow the install (a small Anthropic model when the assistant runs on Anthropic, the
   * assistant's own model otherwise).
   */
  model: z.string().trim().max(160).nullable().default(null),
  /** Read only: the model Help runs on now (`anthropic/haiku-latest`), or `none` (scripted brain only). */
  modelInUse: z.string().default('none'),
  /** Where help issues go (decision 7: Halley's own code repository, `vrwarp/halley`). Null: the default. */
  repo: z.string().trim().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).nullable().default(null),
  /** Read only: the repository help issues go to now. */
  repoInUse: z.string().default('vrwarp/halley'),
  /**
   * Decision 6: the flight recorder on people's devices. Admins can switch it off here (fix round 1:
   * not only by the server's `HALLEY_HELP_RECORDER=off`); people are then told an admin switched it off.
   */
  recorder: z.boolean().default(true),
  /** Read only: the server's own switch (`HALLEY_HELP_RECORDER`); when off, this setting can't turn it on. */
  recorderServerOff: z.boolean().default(false),
  /**
   * Decision 24: a rehearsal's GitHub issue (marked [practice], labelled help:practice) closes itself
   * when the practice is switched off, with a comment saying it was practice. On by default.
   */
  practiceCloseIssues: z.boolean().default(true),
});
export type HelpSettings = z.infer<typeof HelpSettingsSchema>;
/** `PUT /settings`: contacts, model and the retention settings left out are kept as they are. */
export const PutHelpSettingsRequestSchema = HelpSettingsSchema.extend({
  contacts: z.array(HelpContactSchema).max(5).optional(),
  model: z.string().trim().max(160).nullable().optional(),
  modelInUse: z.string().optional(),
  repo: z.string().trim().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).nullable().optional(),
  repoInUse: z.string().optional(),
  recorder: z.boolean().optional(),
  recorderServerOff: z.boolean().optional(),
  practiceCloseIssues: z.boolean().optional(),
});
export type HelpSettingsInput = z.input<typeof PutHelpSettingsRequestSchema>;

// ---------------------------------------------------------------------------------------------
// Walking alongside: the card a person saw, clarifying answers, repairs
// ---------------------------------------------------------------------------------------------

/** A card as the person saw it (Halley's own wording; inside only). */
export const HelpSeenCardSchema = z
  .object({
    id: HelpCardIdSchema,
    line: z.string().max(400),
    answers: z.array(z.string().max(300)).max(8),
    at: z.number().int().min(0),
  })
  .strict();
export type HelpSeenCard = z.infer<typeof HelpSeenCardSchema>;

/**
 * Clarifying questions (at most three taps, chosen from the evidence): what the person thinks
 * happened, summarised, beside what the evidence shows.
 */
export const HelpClarifySchema = z
  .object({
    /** The hypothesis ids still standing after the answers. */
    standing: z.array(HelpCardIdSchema).max(10),
    personThinks: z.string().max(500),
    evidenceShows: z.string().max(500),
  })
  .strict();
export type HelpClarify = z.infer<typeof HelpClarifySchema>;

/**
 * Safe repairs (decision 3). Restarts need one confirm card; the rest are one tap. Each runs at most
 * once per case, is skipped when the lights show the cause is upstream, and records a probe before
 * and after. `retry_github` is the hook the GitHub sending (a later slice) plugs into.
 */
export const HELP_REPAIRS = ['restart_preview', 'restart_workspace', 'retry_save', 'resend_email', 'retry_github', 'clear_cache'] as const;
export const HelpRepairIdSchema = z.enum(HELP_REPAIRS);
export type HelpRepairId = z.infer<typeof HelpRepairIdSchema>;
export const HELP_RESTART_REPAIRS: readonly HelpRepairId[] = ['restart_preview', 'restart_workspace'];
/** Repairs that run on the device (the server only records them). */
export const HELP_DEVICE_REPAIRS: readonly HelpRepairId[] = ['retry_save', 'clear_cache'];

export const HELP_REPAIR_LABELS: Record<HelpRepairId, string> = {
  restart_preview: "Restart my draft's preview",
  restart_workspace: 'Restart my draft',
  retry_save: 'Try saving again',
  resend_email: "Check Halley's email again",
  retry_github: 'Send it to the developer again',
  clear_cache: "Clear this phone's copy of Halley",
};

/** A check before or after a repair. */
export const HelpProbeSchema = z
  .object({
    state: LensStateSchema,
    code: z.string().regex(/^[a-z][a-z0-9_]{0,47}$/),
    /** How long the check (or, after a repair, getting back to working) took, ms. */
    ms: z.number().min(0),
  })
  .strict();
export type HelpProbe = z.infer<typeof HelpProbeSchema>;

export const HELP_REPAIR_OUTCOMES = ['running', 'fixed', 'not_fixed', 'skipped_upstream', 'not_available', 'already_tried'] as const;
export const HelpRepairOutcomeSchema = z.enum(HELP_REPAIR_OUTCOMES);
export type HelpRepairOutcome = z.infer<typeof HelpRepairOutcomeSchema>;

/** One repair as recorded on the case ("Already tried"). */
export const HelpRepairRecordSchema = z
  .object({
    repair: HelpRepairIdSchema,
    at: z.string(),
    where: z.enum(['server', 'device']),
    outcome: HelpRepairOutcomeSchema,
    before: HelpProbeSchema.nullable(),
    after: HelpProbeSchema.nullable(),
    /** Why, as a code (`supervisor_not_ready`, `no_draft`). */
    note: z.string().regex(/^[a-z][a-z0-9_]{0,47}$/).nullable().default(null),
    /** A repair that worked is still reported, folded quietly (decision 3). */
    reportQuietly: z.boolean().default(false),
  })
  .strict();
export type HelpRepairRecord = z.infer<typeof HelpRepairRecordSchema>;

/** `POST /cases/:code/repairs/:repair`: run one (server) or record one the device ran. */
export const HelpRepairRequestSchema = z
  .object({
    /** The person confirmed a restart on its confirm card. */
    confirmed: z.boolean().default(false),
    sessionId: z.string().max(200).optional(),
    /** For a repair the device ran: what it saw before and after. */
    device: z
      .object({ outcome: HelpRepairOutcomeSchema, before: HelpProbeSchema.nullable(), after: HelpProbeSchema.nullable(), note: z.string().regex(/^[a-z][a-z0-9_]{0,47}$/).nullable().default(null) })
      .strict()
      .optional(),
  })
  .strict();
export type HelpRepairRequest = z.input<typeof HelpRepairRequestSchema>;
export const HelpRepairResponseSchema = z.object({ repair: HelpRepairRecordSchema });
export const HelpRepairListSchema = z.object({ repairs: z.array(HelpRepairRecordSchema) });

/** "Already tried", in plain words: "Restart preview: fixed it, ready in 1.2 s (was not ready)". */
export function repairLine(r: Pick<HelpRepairRecord, 'repair' | 'outcome' | 'before' | 'after'>): string {
  const name = HELP_REPAIR_LABELS[r.repair];
  const secs = (ms: number) => `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`;
  const was = r.before && r.before.state !== 'ok' ? ` (it was ${r.before.state === 'down' ? 'not working' : r.before.state === 'degraded' ? 'not ready' : 'not answering'})` : '';
  switch (r.outcome) {
    case 'fixed':
      return `${name}: fixed it${r.after ? `, ready in ${secs(r.after.ms)}` : ''}${was}.`;
    case 'not_fixed':
      return `${name}: tried; it didn't help${was}.`;
    case 'skipped_upstream':
      return `${name}: skipped, because the cause is further up.`;
    case 'running':
      return `${name}: running.`;
    case 'already_tried':
      return `${name}: already tried on this problem.`;
    case 'not_available':
      return `${name}: not possible here.`;
  }
}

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
    /** Editors and admins ("New case for…"): the Halley account it is for; their device attaches its trail. */
    forPerson: z.string().trim().email().max(200).optional(),
    /** The card the person is looking at (so a helper can see what they saw). */
    card: HelpSeenCardSchema.optional(),
    /** Which brain wrote the cards so far. */
    brain: z.enum(['agent', 'scripted', 'mixed']).optional(),
    /** It waited on the device while Halley was away (the waiting tray). */
    queued: HelpQueuedSchema.optional(),
    /** Filed while the practice switch was on: a rehearsal. */
    practice: HelpPracticeMarkSchema.optional(),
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
    /** The card the person is looking at (so Joy can see what they saw). */
    card: HelpSeenCardSchema.optional(),
    /** Which brain wrote the cards: the agent, or the scripted brain when the AI was away. */
    brain: z.enum(['agent', 'scripted', 'mixed']).optional(),
    /** What the person thinks happened, beside what the evidence shows (clarifying questions). */
    clarify: HelpClarifySchema.optional(),
    /** A workaround Help gave ("post now, add the photo later"). */
    workaround: HelpCardIdSchema.optional(),
    /** The waiting tray item this step came from (a step sent twice is taken once). */
    trayId: z.string().regex(/^[A-Za-z0-9_-]{6,64}$/).optional(),
    /** "Help failed at step X": Help's own failure, logged into the case. */
    helpFailedAt: HelpCardIdSchema.optional(),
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
  /** The viewer is the person who had the problem (not someone filing for them): no helper panel for them. */
  ownProblem: z.boolean().default(false),
  /** Made while the practice switch was on: a rehearsal, marked as practice everywhere. */
  practice: z.boolean().default(false),
  /** "Ask Joy now": who it was handed to, and when (shown first on the admin list). */
  askedPerson: z.object({ name: z.string(), at: z.string() }).nullable().default(null),
  /** Which brain wrote the cards. `scripted` while the AI was away: the write-up is completed after recovery. */
  brain: z.enum(['agent', 'scripted', 'mixed']).nullable().default(null),
  /** How it ended besides the tracker (sorted, kept back, a stuck note, won't fix, joined another case). */
  outcome: HelpOutcomeSchema.nullable().default(null),
  /** Something new for the person: a fixed message, a question, "Still happening?" (the badge in My help). */
  news: z.boolean().default(false),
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
  /** The goal card, as the person last saw it. */
  goalState: HelpGoalStateSchema.nullable().default(null),
  /** "Already tried": every repair, with its probes. */
  repairs: z.array(HelpRepairRecordSchema).default([]),
  /** The last card the person saw. */
  lastCard: HelpSeenCardSchema.nullable().default(null),
  clarify: HelpClarifySchema.nullable().default(null),
  workaround: z.string().nullable().default(null),
  /** The case's fingerprint-lite (`502|/api/sessions/:x/publish|publish.start`), when it has one. */
  fingerprint: z.string().nullable().default(null),
  /** The write-up is to be completed after the AI is back. */
  afterRecovery: z.boolean().default(false),
  /** "Try it while I watch": when it ran (or was saved for later). */
  watch: z
    .object({ state: z.enum(['later', 'running', 'done']), startedAt: z.string().nullable(), until: z.string().nullable(), prefix: z.string().nullable() })
    .nullable()
    .default(null),
  /** It waited on the device while Halley was away: when it happened (Halley's clock), and when it arrived. */
  queued: z.object({ happenedAt: z.string(), arrivedAt: z.string(), verdict: z.string().nullable() }).nullable().default(null),
  /** Filed under the person the device last knew (their sign-in had expired): not confirmed yet. */
  claimed: z.object({ email: z.string(), name: z.string() }).nullable().default(null),
  /** The device's notes, honestly: "device storage was cleared; the trail is partial" (null when nothing to say). */
  deviceStorage: z.string().nullable().default(null),
  /** "Help failed at step X": Help itself stopped while this case was open. */
  helpFailedAt: z.string().nullable().default(null),
  /** The outage it was folded into. */
  outage: z.object({ id: z.string(), from: z.string(), to: z.string().nullable() }).nullable().default(null),
});
export type HelpCaseDetail = z.infer<typeof HelpCaseDetailSchema>;

/**
 * The device's notes, honestly (concept §1): memory-only (private browsing, a full disk), or the
 * browser cleared Help's notes. Null when the recorder kept its notes as usual.
 */
export function deviceStorageLine(rec: HelpRecorderStatus | null | undefined): string | null {
  if (!rec) return null;
  if (rec.evicted) return 'Device storage was cleared; the trail is partial.';
  if (rec.storage === 'memory') {
    return rec.storageReason === 'quota_exceeded'
      ? "The device's storage was full, so Help kept notes in memory only; the trail is partial."
      : 'Help could only keep notes in memory on this device (for example a private window); the trail is partial.';
  }
  if (rec.state === 'off') return 'The device kept no notes (the recorder was off).';
  return null;
}

export const HelpCaseListSchema = z.object({ cases: z.array(HelpCaseSchema) });
export const HelpCaseResponseSchema = z.object({ case: HelpCaseDetailSchema });

/** `POST /cases/:id/messages`. */
export const PostHelpMessageRequestSchema = z.object({ body: z.string().trim().min(1).max(20_000) });

// ---------------------------------------------------------------------------------------------
// Quiet notes ("people get stuck here")
// ---------------------------------------------------------------------------------------------

export const HELP_STRUGGLE_KINDS = ['repeated_taps', 'undo_loop', 'back_and_forth', 'disabled_tapped', 'same_question', 'hard_to_find', 'withdrawn'] as const;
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
  /** The first contact's name for "Ask … now", or null ("the office"). */
  contactName: z.string().nullable().default(null),
  /** That contact's hours as an admin wrote them ("Mon to Fri, 9 to 1"), for "when they'll see it" (decision 35). */
  contactHours: z.string().nullable().default(null),
  /** An admin asked for high-detail capture for this person or this draft (until then). */
  highDetailUntil: z.string().nullable().default(null),
  /** Decision 10: how much the device keeps (minutes, MB) and how long frozen cases live (days). */
  device: z.object({ minutes: z.number(), mb: z.number(), frozenDays: z.number() }).nullable().default(null),
  /** My help has something new (a fixed message, a question, "Still happening?"). */
  news: z.number().int().default(0),
  /** Who is signed in (kept on the device: a case left while the sign-in expired is filed under them). */
  me: z.object({ email: z.string(), name: z.string() }).nullable().default(null),
  /** A practice state is on (decision 11): every screen says it is a rehearsal. */
  practice: HelpPracticeSchema.nullable().default(null),
  /** The commit this Halley runs (`HALLEY_BUILD_SHA`), so `pnpm repro` names the build it ran against. */
  build: z.string().nullable().default(null),
});
export type HelpStatus = z.infer<typeof HelpStatusSchema>;

/**
 * What the help bundle needs when Halley is away (`/help-lite/config.json`), cached on the device:
 * the admin-configured contacts (decision 8: none built in), the developer's name, where issues go,
 * Halley's address, the waiting tray's jitter, and a practice state that is on.
 */
export const HelpLiteConfigSchema = z.object({
  v: z.literal(1),
  at: z.string(),
  contacts: z.array(HelpContactSchema).max(5),
  developerName: z.string(),
  repo: z.string(),
  publicUrl: z.string(),
  jitterMs: z.number().int().min(0).max(10 * 60_000),
  practice: HelpPracticeSchema.nullable(),
});
export type HelpLiteConfig = z.infer<typeof HelpLiteConfigSchema>;

// ---------------------------------------------------------------------------------------------
// Walking alongside: the person's goal, memory, the known-problems shelf, a person, watching
// ---------------------------------------------------------------------------------------------

/**
 * `GET /api/help/me`: the person's paused goal (the badge on the Help button, on any device),
 * a "try it while I watch" saved for later, and what Help remembers to guess better. The memory is
 * used quietly (decision 14): never shown or said.
 */
export const HelpMeSchema = z.object({
  activeGoal: z.object({ code: HelpCaseCodeSchema, state: HelpGoalStateSchema, easierWay: z.string().nullable().default(null) }).nullable(),
  /**
   * Won't fix: "Here's an easier way". The workaround, pinned to the goal card in the Help sheet
   * (by the case's code, or by the goal it was about).
   */
  easierWays: z.array(z.object({ code: HelpCaseCodeSchema, goalId: HelpGoalIdSchema.nullable(), text: z.string() })).max(10).default([]),
  /** Cases filed under this person while their sign-in had expired: "Was this you?" */
  unconfirmed: z.array(z.object({ code: HelpCaseCodeSchema, at: z.string(), title: z.string() })).max(10).default([]),
  watchLater: z.array(z.object({ code: HelpCaseCodeSchema, situation: z.string().nullable() })).max(5),
  memory: z.object({
    /** Goals from past cases, most frequent first. */
    goals: z.array(z.object({ goalId: HelpGoalIdSchema, count: z.number().int() })).max(10),
    /** Goals set going and never ticked. */
    halfFinished: z.array(HelpGoalIdSchema).max(10),
    /** Situations from past cases, most frequent first. */
    situations: z.array(z.object({ situation: z.string(), count: z.number().int() })).max(10),
  }),
  /** Cases a helper opened for this person: the device attaches its recent trail to them. */
  attachTrail: z.array(HelpCaseCodeSchema).max(5).default([]),
});
export type HelpMe = z.infer<typeof HelpMeSchema>;

/** `PUT /api/help/cases/:code/goal`. */
export const PutHelpGoalRequestSchema = z.object({ state: HelpGoalStateSchema.nullable() }).strict();

/**
 * `GET /api/help/known?fingerprint=…&situation=…`: the known-problems shelf. Open cases sharing a
 * fingerprint-lite: how many (no names), and whether a workaround is known.
 */
export const HelpKnownSchema = z.object({
  known: z.boolean(),
  /** Open cases with this fingerprint, this one included. */
  count: z.number().int(),
  /** This case's place among them (1-based): "you're the 5th". */
  position: z.number().int().nullable(),
  /** Closed cases like it, newest first ("this looks like the one fixed in March"). */
  fixed: z.array(z.object({ code: HelpCaseCodeSchema, closedAt: z.string(), note: z.string().nullable() })).max(3),
});
export type HelpKnown = z.infer<typeof HelpKnownSchema>;

/** `POST /api/help/cases/:code/ask-person`: hand the case to a person. */
export const HelpAskPersonResponseSchema = z.object({ name: z.string(), how: z.string(), named: z.boolean(), hours: z.string().nullable().default(null) });
export type HelpAskPersonResponse = z.infer<typeof HelpAskPersonResponseSchema>;

/** `POST /api/help/cases/:code/watch`: "Try it while I watch" (or save it for later). */
export const HelpWatchRequestSchema = z
  .object({
    state: z.enum(['later', 'running', 'done']),
    /** The device's request-id prefix (`b-<session>-`): the server logs these at debug level for 2 minutes. */
    prefix: z.string().regex(/^[A-Za-z0-9._:-]{3,64}$/).optional(),
  })
  .strict();
export const HELP_WATCH_MS = 2 * 60_000;

/** `GET /api/help/cases/:code/live` (admins): the server's lines for the watched request ids. */
export const HelpLiveLinesSchema = z.object({
  watching: z.boolean(),
  lines: z.array(z.object({ ts: z.string(), level: z.string(), code: z.string().nullable(), requestId: z.string().nullable(), msg: z.string() })).max(200),
});
export type HelpLiveLines = z.infer<typeof HelpLiveLinesSchema>;

/** `GET /api/help/cases/:code/steps` (helping someone): the goal's steps, ticked from the person's live events. */
export const HelpCaseStepsSchema = z.object({
  goal: HelpGoalStateSchema.nullable(),
  steps: z.array(z.object({ id: z.string(), say: z.string(), done: z.boolean() })),
  /** When the person's device last sent anything, ISO. */
  lastHeardAt: z.string().nullable(),
});
export type HelpCaseSteps = z.infer<typeof HelpCaseStepsSchema>;

/** Admins: listen closer to one person or one draft for a day, without them doing anything. */
export const HelpListenSchema = z
  .object({
    kind: z.enum(['person', 'draft']),
    /** An email address, or a draft id. */
    target: z.string().trim().min(1).max(200),
    until: z.string(),
  })
  .strict();
export type HelpListen = z.infer<typeof HelpListenSchema>;
export const HelpListenRequestSchema = z.object({ kind: z.enum(['person', 'draft']), target: z.string().trim().min(1).max(200), hours: z.number().min(1).max(72).default(24) }).strict();
export const HelpListenListSchema = z.object({ listening: z.array(HelpListenSchema) });


/**
 * The fingerprint-lite of a failure as one string, `code|route|step` (`502|/api/sessions/:x/publish|publish.start`):
 * what failed (HTTP status, error name or trigger kind), where (route template) and in which step
 * (Halley's action in progress). Open cases that share it are one known problem.
 */
export function fingerprintKey(trigger: { kind: string; status?: number; name?: string; route?: string; action?: string }): string {
  const code = trigger.status !== undefined ? String(trigger.status) : (trigger.name ?? trigger.kind);
  return `${code}|${trigger.route ?? ''}|${trigger.action ?? ''}`.slice(0, 300);
}
