/**
 * Halley Help: the public API under `/api/help`. Help cases replace the old reports.
 *
 * A **case** is one problem (or idea), with the reference code the device made for it, the kind of
 * moment (stuck, broken, most things broken, an idea), the device's evidence (a recorder snapshot
 * or a frozen case, in the shared event format), the person's replies in Help, its GitHub issue,
 * and the server's evidence (collected when the case arrives).
 *
 * Intake writes every case to a file first, then the database (owner decision 19).
 */
import { z } from 'zod';
import { FrozenCaseSchema, HelpEventSchema, RECORDER_STATES, RouteTemplateSchema } from './help-events.js';
import { ThinkingLevelSchema, type ThinkingLevel } from './model-ref.js';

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
export const HELP_SOURCES = ['error_card', 'menu', 'chat', 'email', 'on_behalf', 'migrated'] as const;
export const HelpSourceSchema = z.enum(HELP_SOURCES);
export type HelpSource = z.infer<typeof HelpSourceSchema>;


/**
 * How a case ended: its GitHub issue was closed. `wont_fix`: closed as not planned; `closed`: closed as
 * completed.
 */
export const HELP_OUTCOMES = ['wont_fix', 'closed'] as const;
export const HelpOutcomeSchema = z.enum(HELP_OUTCOMES);
export type HelpOutcome = z.infer<typeof HelpOutcomeSchema>;

/** What the person is told once the issue is closed. */
export const HELP_OUTCOME_LINES: Record<HelpOutcome, string> = {
  closed: 'This is sorted now. Thank you for telling us.',
  wont_fix: "This won't change soon. Thank you for telling us.",
};

export const HELP_MOMENT_LABELS: Record<HelpMoment, string> = {
  stuck: 'Stuck',
  // Fix round 4: "Something broke" read as if the person broke it
  broken: 'Halley went wrong',
  most_broken: 'Most things down',
  idea: 'An idea',
};

/** Card and answer ids in Help (`ai.1`, `ai_0`, `typed`). */
export const HelpCardIdSchema = z.string().regex(/^[a-z][a-z0-9_.-]{0,79}$/);

/** One reply the person gave in Help. */
export const HelpAnswerSchema = z
  .object({
    card: HelpCardIdSchema,
    answer: HelpCardIdSchema,
    /** The answer's words as shown (Halley's own wording, or the agent's). */
    label: z.string().max(300),
    /** Device time, epoch ms. */
    at: z.number().int().min(0),
    /** What the person typed instead of tapping. Stays inside Halley. */
    typed: z.string().max(1000).optional(),
  })
  .strict();
export type HelpAnswer = z.infer<typeof HelpAnswerSchema>;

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
// Lenses (read-only checks: the agent's check_lens tool and the board's status line)
// ---------------------------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------

/** How much Help's agent thinks when no admin has picked a level. */
export const DEFAULT_HELP_THINKING_LEVEL: ThinkingLevel = 'medium';

/** `PUT /api/help/settings` (admins): Help's own daily AI allowance and how the developer is named. */
export const HelpSettingsSchema = z.object({
  helpDailyCapUsd: z.number().min(0).max(1000),
  /** Decision 1: messages name the developer by first name, or say "the developer". */
  developerName: z.string().trim().max(40).nullable(),
  /**
   * The model Help's agent runs on (`haiku-latest`, `opencode-go/<id>`), picked in Admin → Help,
   * under Help settings.
   * Null: follow the install (a small Anthropic model when the assistant runs on Anthropic, the
   * assistant's own model otherwise).
   */
  model: z.string().trim().max(160).nullable().default(null),
  /** Read only: the model Help runs on now (`anthropic/haiku-latest`), or `none` (Help then shows its plain form). */
  modelInUse: z.string().default('none'),
  /** How much Help's agent thinks before it answers, picked in Admin → Help, under Help settings. */
  thinkingLevel: ThinkingLevelSchema.default(DEFAULT_HELP_THINKING_LEVEL),
  /** Where help issues go (decision 7: Halley's own code repository, `vrwarp/halley`). Null: the default. */
  repo: z.string().trim().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).nullable().default(null),
  /** Read only: the repository help issues go to now. */
  repoInUse: z.string().default('vrwarp/halley'),
  /**
   * Decision 64: Help's one disk cap, in MB (the oldest goes first over it). In Admin's Help form with
   * the other settings (fix round 4: no second place and no second save).
   */
  helpCapMb: z.number().int().min(100).max(100_000).default(2048),
});
export type HelpSettings = z.infer<typeof HelpSettingsSchema>;
/** `PUT /settings`: the model, thinking level, repository and disk cap left out are kept as they are. */
export const PutHelpSettingsRequestSchema = HelpSettingsSchema.extend({
  model: z.string().trim().max(160).nullable().optional(),
  modelInUse: z.string().optional(),
  thinkingLevel: ThinkingLevelSchema.optional(),
  repo: z.string().trim().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/).nullable().optional(),
  repoInUse: z.string().optional(),
  helpCapMb: z.number().int().min(100).max(100_000).optional(),
});
export type HelpSettingsInput = z.input<typeof PutHelpSettingsRequestSchema>;

// ---------------------------------------------------------------------------------------------
// The repair
// ---------------------------------------------------------------------------------------------

/** The one repair Help offers: restarting the person's draft. It runs at most once per case. */
export const HELP_REPAIRS = ['restart_workspace'] as const;
export const HelpRepairIdSchema = z.enum(HELP_REPAIRS);
export type HelpRepairId = z.infer<typeof HelpRepairIdSchema>;

export const HELP_REPAIR_LABELS: Record<HelpRepairId, string> = {
  restart_workspace: 'Restart my draft',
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

/** `POST /cases/:code/repairs/:repair`: run it and wait for how it went. */
export const HelpRepairRequestSchema = z.object({ sessionId: z.string().max(200).optional() }).strict();
export type HelpRepairRequest = z.input<typeof HelpRepairRequestSchema>;
export const HelpRepairResponseSchema = z.object({ repair: HelpRepairRecordSchema });
export const HelpRepairListSchema = z.object({ repairs: z.array(HelpRepairRecordSchema) });

/** How a repair went, in one plain line: "Restart my draft: fixed it." */
export function repairLine(r: Pick<HelpRepairRecord, 'repair' | 'outcome' | 'before' | 'after'>): string {
  const name = HELP_REPAIR_LABELS[r.repair];
  switch (r.outcome) {
    case 'fixed':
      return `${name}: fixed it.`;
    case 'not_fixed':
      return r.before?.state === 'ok' && r.after?.state === 'ok' ? `${name}: it was already working, so that changed nothing Halley can see.` : `${name}: tried; it didn't help.`;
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
 * `POST /cases`: file a case (Help's Send). Filing the same code again only adds to it.
 * Signed-out people may file too (from an error card); those cases have no person.
 */
export const CreateHelpCaseRequestSchema = z
  .object({
    code: HelpCaseCodeSchema,
    moment: HelpMomentSchema,
    source: HelpSourceSchema,
    /** What it is about (`publish_failed`, `general`): gives the case its title. */
    situation: HelpCardIdSchema.optional(),
    /** The draft it is about. */
    sessionId: z.string().min(1).max(200).optional(),
    /** The screen, as a route template. */
    route: RouteTemplateSchema.optional(),
    evidence: HelpDeviceEvidenceSchema.default({}),
    /** The person's replies in Help. Typed words stay inside Halley. */
    answers: z.array(HelpAnswerSchema).max(100).default([]),
    /** The person's own words (optional). Inside only. */
    words: z.string().max(5000).optional(),
    /** True when the person pressed Send. */
    sentByPerson: z.boolean().optional(),
    /** Editors and admins: the person this is for (a name or an address), when they do not sign in. */
    onBehalfOf: z.string().trim().min(1).max(200).optional(),
    /** Editors and admins: the email the problem came in with. */
    inboundEmailId: z.string().min(1).max(200).optional(),
    /** Editors and admins: the Halley account it is for. */
    forPerson: z.string().trim().email().max(200).optional(),
  })
  .strict();
export type CreateHelpCaseRequest = z.input<typeof CreateHelpCaseRequestSchema>;

/** `POST /cases/:code/enrich`: more replies, events or words, added later. */
export const EnrichHelpCaseRequestSchema = z
  .object({
    moment: HelpMomentSchema.optional(),
    situation: HelpCardIdSchema.optional(),
    answers: z.array(HelpAnswerSchema).max(100).optional(),
    /** More device events (de-duplicated by `t` and `seq`). */
    events: z.array(HelpEventSchema).max(5000).optional(),
    words: z.string().max(5000).optional(),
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
  /** Where Help was opened from (null for an old case from a way in that is gone). */
  source: HelpSourceSchema.nullable(),
  situation: z.string().nullable(),
  /** One plain line saying what it is about. */
  summary: z.string(),
  /** Null for a case filed while signed out. */
  person: HelpPersonSchema.nullable(),
  filedBy: HelpPersonSchema.nullable(),
  onBehalfOf: z.string().nullable(),
  sessionId: z.string().nullable(),
  sentByPerson: z.boolean(),
  mine: z.boolean(),
  /** The viewer is the person who had the problem (not someone filing for them). */
  ownProblem: z.boolean().default(false),
  /** How it ended: its issue was closed (null while it is open or not sent). */
  outcome: HelpOutcomeSchema.nullable().default(null),
  /** Where it is, in one line for the person ("Sent to the developer."). */
  line: z.string(),
  /** Its GitHub issue: null before it is sent; `number` null while it waits to reach GitHub. */
  issue: z.object({ number: z.number().int().nullable(), url: z.string().nullable(), state: z.enum(['pending', 'open', 'closed']) }).nullable().default(null),
  /** Something new for the person: the issue was closed. */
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

/** `GET /cases/:id`: the case with everything it carries. */
export const HelpCaseDetailSchema = HelpCaseSchema.extend({
  answers: z.array(HelpAnswerSchema),
  words: z.string().nullable(),
  route: z.string().nullable(),
  device: z.object({
    events: z.number().int(),
    trigger: z.string().nullable(),
    recorder: HelpRecorderStatusSchema.nullable(),
  }),
  server: HelpServerEvidenceSummarySchema.nullable(),
  /** The repair, if it ran. */
  repairs: z.array(HelpRepairRecordSchema).default([]),
  /** The case's fingerprint-lite (`502|/api/sessions/:x/publish|publish.start`), when it has one. */
  fingerprint: z.string().nullable().default(null),
  /** The device's notes, honestly: "device storage was cleared; the trail is partial" (null when nothing to say). */
  deviceStorage: z.string().nullable().default(null),
});
export type HelpCaseDetail = z.infer<typeof HelpCaseDetailSchema>;

/**
 * The device's notes, honestly: memory-only (private browsing, a full disk), or the browser
 * cleared Help's notes. Null when the recorder kept its notes as usual.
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

/** `GET /status`: who the person is to Help. */
export const HelpStatusSchema = z.object({
  signedIn: z.boolean(),
  role: z.enum(['contributor', 'editor', 'admin']).nullable(),
  /** How messages name the developer ("the developer" unless an admin set a first name). */
  developerName: z.string(),
  /** My help has something new (an issue was closed). */
  news: z.number().int().default(0),
  /** The commit this Halley runs (`HALLEY_BUILD_SHA`), so `pnpm repro` names the build it ran against. */
  build: z.string().nullable().default(null),
});
export type HelpStatus = z.infer<typeof HelpStatusSchema>;

/**
 * The fingerprint-lite of a failure as one string, `code|route|step` (`502|/api/sessions/:x/publish|publish.start`):
 * what failed (HTTP status, error name or trigger kind), where (route template) and in which step
 * (Halley's action in progress). Open cases that share it are one known problem.
 */
export function fingerprintKey(trigger: { kind: string; status?: number; name?: string; route?: string; action?: string }): string {
  const code = trigger.status !== undefined ? String(trigger.status) : (trigger.name ?? trigger.kind);
  return `${code}|${trigger.route ?? ''}|${trigger.action ?? ''}`.slice(0, 300);
}
