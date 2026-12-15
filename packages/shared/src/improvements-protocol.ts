/**
 * Contracts of the self-improvement feature shared by the control plane, the developer service
 * (`packages/developer`) and the canary launcher (`packages/workspace-runner/src/canary-launcher.ts`).
 * See docs/self-improvement.md ("Contracts"). Change these shapes additively only.
 */
import { z } from 'zod';

/** Version of the control plane <-> developer HTTP protocol; returned by the developer's `/health`. */
export const DEVELOPER_PROTOCOL_VERSION = 1;

/** Spend purpose the developer sends to the model proxy in `x-halley-purpose`. */
export const DEVELOPER_SPEND_PURPOSE = 'developer';
/** Header carrying the report id a model request is billed to (developer -> model proxy). */
export const DEVELOPER_REPORT_ID_HEADER = 'x-halley-report-id';
/** Header carrying the developer job id of a model request (developer -> model proxy). */
export const DEVELOPER_JOB_ID_HEADER = 'x-halley-job-id';

/** Path of the events endpoint on the control plane. */
export const DEVELOPER_EVENTS_PATH = '/internal/developer/events';
/** Path of the code repository on the control plane (smart HTTP git). */
export const DEVELOPER_CODE_GIT_PATH = '/git/code.git';
/**
 * `GET <this>/<attachment id>` on the control plane, with the developer token: the bytes of a
 * screen capture a job names (`DeveloperJobRequest.attachments`). Only the developer agent's
 * model sees it; it is never written into the repository.
 */
export const DEVELOPER_ATTACHMENTS_PATH = '/internal/developer/attachments';
/** A screen capture larger than this is not handed to the model. */
export const DEVELOPER_ATTACHMENT_MAX_BYTES = 5 * 1024 * 1024;

/** Branch prefixes the developer may push. */
export const FIX_BRANCH_PREFIX = 'halley-fix/';
export const BUILD_BRANCH_PREFIX = 'halley-build/';

export const TRIAGE_OUTCOMES = [
  'site_content',
  'duplicate',
  'cannot_reproduce',
  'needs_control_plane',
  'contradicts',
  'ready',
] as const;
export const TriageOutcomeSchema = z.enum(TRIAGE_OUTCOMES);
export type TriageOutcome = z.infer<typeof TriageOutcomeSchema>;

export const DEVELOPER_JOB_TYPES = ['triage', 'work', 'repair', 'rebuild', 'checks'] as const;
export const DeveloperJobTypeSchema = z.enum(DEVELOPER_JOB_TYPES);
export type DeveloperJobType = z.infer<typeof DeveloperJobTypeSchema>;

export const DeveloperJobReportSchema = z.object({
  id: z.string().min(1),
  /** Shown to people as "Report 12"; used in branch names and commit messages. */
  number: z.number().int().positive(),
  kind: z.enum(['bug', 'feature']),
  title: z.string(),
  body: z.string(),
});
export type DeveloperJobReport = z.infer<typeof DeveloperJobReportSchema>;

/** Something a report carries that the developer may fetch (see `DEVELOPER_ATTACHMENTS_PATH`). */
export const DeveloperJobAttachmentSchema = z.object({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,200}$/),
  kind: z.literal('screen_capture'),
  mimeType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
});
export type DeveloperJobAttachment = z.infer<typeof DeveloperJobAttachmentSchema>;

export const DeveloperJobThreadMessageSchema = z.object({
  /** `user:<email>`, `developer` or `system`. */
  author: z.string(),
  kind: z.enum(['message', 'question', 'answer', 'status']).default('message'),
  body: z.string(),
  createdAt: z.string().optional(),
});
export type DeveloperJobThreadMessage = z.infer<typeof DeveloperJobThreadMessageSchema>;

/** The change a job is about. `work`: only `id` (optional, preallocated). `repair`/`checks`: `branch` is required. */
export const DeveloperJobChangeSchema = z.object({
  id: z.string().min(1),
  branch: z.string().optional(),
  headSha: z.string().optional(),
});
export type DeveloperJobChange = z.infer<typeof DeveloperJobChangeSchema>;

/** One outstanding change that is switched on and belongs in the combined build, in merge order. */
export const EnabledBranchSchema = z.object({
  changeId: z.string().min(1),
  branch: z.string().min(1),
  reportNumber: z.number().int().positive().optional(),
  /**
   * The commit of `branch` to merge. The control plane always names it: for a slow-lane change
   * it is the last commit whose checks and review passed, which may be older than the branch.
   * Absent (older control plane): the head of the branch.
   */
  sha: z.string().regex(/^[0-9a-f]{40}$/i).optional(),
});
export type EnabledBranch = z.infer<typeof EnabledBranchSchema>;

/** An open report or a live change, so triage can spot duplicates and contradictions. */
export const DeveloperOpenItemSchema = z.object({
  /** Report id (what `duplicateOf` refers to). */
  id: z.string().min(1),
  number: z.number().int().positive(),
  title: z.string(),
  summary: z.string().default(''),
  /** `report`: still open; `change`: already live on the improved version. */
  state: z.enum(['report', 'change']).default('report'),
});
export type DeveloperOpenItem = z.infer<typeof DeveloperOpenItemSchema>;

export const DeveloperJobModelsSchema = z.object({
  /** Model refs as elsewhere in Halley: `claude-haiku-5-5` or `opencode-go/glm-5.3`. */
  triage: z.string().min(1),
  developer: z.string().min(1),
  review: z.string().optional(),
  thinkingLevel: z.enum(['off', 'low', 'medium', 'high']).optional(),
});
export type DeveloperJobModels = z.infer<typeof DeveloperJobModelsSchema>;

/** `POST /jobs` on the developer. */
export const DeveloperJobRequestSchema = z.object({
  id: z.string().min(1).max(200),
  type: DeveloperJobTypeSchema,
  /** Required for every type except `rebuild`. */
  report: DeveloperJobReportSchema.nullable().optional(),
  thread: z.array(DeveloperJobThreadMessageSchema).default([]),
  /** `work` and `repair`: screen captures of the report, for the agent to look at. */
  attachments: z.array(DeveloperJobAttachmentSchema).max(4).default([]),
  change: DeveloperJobChangeSchema.nullable().optional(),
  enabledBranches: z.array(EnabledBranchSchema).default([]),
  /** Commit production runs; falls back to the developer's `HALLEY_DEPLOYED_COMMIT`. */
  deployedCommit: z.string().optional(),
  models: DeveloperJobModelsSchema.optional(),
  /** `triage`: open reports and live changes. */
  openItems: z.array(DeveloperOpenItemSchema).default([]),
  /** `repair`: what has to be fixed (failing check output, reviewer concerns, maintainer request). */
  repair: z
    .object({
      reason: z.enum(['checks', 'reviewer', 'maintainer', 'conflict']),
      detail: z.string(),
    })
    .optional(),
});
export type DeveloperJobRequest = z.infer<typeof DeveloperJobRequestSchema>;
export type DeveloperJobRequestInput = z.input<typeof DeveloperJobRequestSchema>;

/** `GET /health` on the developer. */
export const DeveloperHealthSchema = z.object({
  ok: z.boolean(),
  protocol: z.number().int(),
  busy: z.boolean(),
  jobId: z.string().nullable(),
});
export type DeveloperHealth = z.infer<typeof DeveloperHealthSchema>;

/** `POST /handshake` on the developer (zero-config token adoption, as the workspaces host does). */
export const DeveloperHandshakeRequestSchema = z.object({
  developerToken: z.string().min(1),
});

export const INSTANT_RULES = ['control_plane', 'developer', 'ci', 'rules_definition', 'pi_versions'] as const;
export const InstantRuleSchema = z.enum(INSTANT_RULES);
export type InstantRule = z.infer<typeof InstantRuleSchema>;

export const ChangedFileSchema = z.object({
  path: z.string(),
  /** Git status letter: A added, M modified, D deleted, R renamed, C copied, T type changed. */
  status: z.string(),
  /** Previous path of a rename or copy. */
  oldPath: z.string().optional(),
});
export type ChangedFile = z.infer<typeof ChangedFileSchema>;

export const CheckStepSchema = z.object({
  name: z.string(),
  ok: z.boolean(),
  detail: z.string(),
});
export type CheckStep = z.infer<typeof CheckStepSchema>;

const jobId = z.string().min(1);

export const DeveloperEventSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('triage_result'),
    jobId,
    outcome: TriageOutcomeSchema,
    message: z.string(),
    /** Report id of the report this one duplicates or contradicts. */
    duplicateOf: z.string().optional(),
  }),
  z.object({ type: z.literal('question'), jobId, message: z.string() }),
  z.object({ type: z.literal('progress'), jobId, message: z.string() }),
  z.object({
    type: z.literal('change_built'),
    jobId,
    branch: z.string(),
    headSha: z.string(),
    summary: z.string(),
    /** The reported problem restated in plain words by the developer. */
    problem: z.string().optional(),
    files: z.array(ChangedFileSchema),
    slowLane: z.boolean(),
    /** Existing tests the change modifies or deletes (listed at the top of the pull request). */
    changedTests: z.array(z.string()).optional(),
    blocked: z.object({ rule: InstantRuleSchema, paths: z.array(z.string()) }).optional(),
  }),
  z.object({
    type: z.literal('build_live'),
    jobId,
    buildId: z.string(),
    commit: z.string(),
    /** Change ids contained in the build, in merge order. */
    changes: z.array(z.string()),
  }),
  z.object({ type: z.literal('build_frozen'), jobId, reason: z.string() }),
  z.object({
    type: z.literal('checks_result'),
    jobId,
    passed: z.boolean(),
    steps: z.array(CheckStepSchema),
  }),
  z.object({
    type: z.literal('job_failed'),
    jobId,
    /** For people: a plain sentence. */
    message: z.string(),
    /** For editors and admins: the technical cause (the error), shortened. */
    detail: z.string().max(4000).optional(),
    /** True when the job ended because it was cancelled. */
    cancelled: z.boolean().optional(),
    /** Set when two changes cannot be combined: the report numbers that clash. */
    conflict: z.object({ reports: z.array(z.number().int()) }).optional(),
  }),
  /** Always the last event of a job that did not end in `job_failed`. */
  z.object({ type: z.literal('job_done'), jobId, jobType: DeveloperJobTypeSchema }),
]);
export type DeveloperEvent = z.infer<typeof DeveloperEventSchema>;
export type DeveloperEventType = DeveloperEvent['type'];

/** `HALLEY_BUILDS_DIR/current.json`, written by the developer, read by the canary launcher and the control plane. */
export const CurrentBuildSchema = z.object({
  buildId: z.string().min(1),
  commit: z.string(),
  /** Directory of the build, relative to `HALLEY_BUILDS_DIR` (each reader joins it with its own mount). */
  path: z.string(),
  /** Change ids contained in the build, in merge order. */
  changes: z.array(z.string()),
  createdAt: z.string(),
});
export type CurrentBuild = z.infer<typeof CurrentBuildSchema>;

/** `"image"`: the code the canary container image itself ships. */
export const CANARY_IMAGE_BUILD = 'image';

/** `HALLEY_BUILDS_DIR/canary-state.json`, written by the canary launcher. */
export const CanaryStateSchema = z.object({
  running: z.string(),
  lastGood: z.string().nullable(),
  failed: z.array(z.string()),
  since: z.string(),
  /** `starting` until the supervisor answers its health check, then `healthy`. */
  phase: z.enum(['starting', 'healthy', 'stopped']).optional(),
  /** Builds that served well, newest first; `lastGood` is the first of them that is not in `failed`. */
  goodHistory: z.array(z.string()).optional(),
  /** `nonce` of the last `canary-control.json` request acted on. */
  controlNonce: z.string().optional(),
});
export type CanaryState = z.infer<typeof CanaryStateSchema>;

/** `HALLEY_BUILDS_DIR/canary-control.json`, written by the control plane; acted on once per `nonce`. */
export const CanaryControlSchema = z.object({
  action: z.enum(['restart', 'rollback']),
  nonce: z.string().min(1),
});
export type CanaryControl = z.infer<typeof CanaryControlSchema>;

export const CURRENT_BUILD_FILE = 'current.json';
export const CANARY_STATE_FILE = 'canary-state.json';
export const CANARY_CONTROL_FILE = 'canary-control.json';
/** File inside each build directory repeating its `current.json` entry. */
export const BUILD_META_FILE = 'halley-build.json';
/** Entry point of the supervisor inside a build directory. */
export const BUILD_SUPERVISOR_ENTRY = 'packages/workspace-runner/dist/supervisor.js';
/** Web bundle of a build, relative to the build directory (served by the control plane under `/next/`). */
export const BUILD_WEB_DIST = 'packages/web/dist';
/** Base path the improved web bundle is built with. */
export const IMPROVED_WEB_BASE = '/next/';
