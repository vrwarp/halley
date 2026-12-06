import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import {
  AssistantEntry,
  CompactionEntry,
  configure,
  createRegistry,
  defineExtension,
  defineTool,
  GenerationTask,
  Harness,
  hook,
  section,
  ToolResultEntry,
  ToolTask,
  UserEntry,
  wrapTool,
  type CompactionPolicy,
  type CompactionSettings,
  type Conversation,
} from '@earendil-works/pi-durable';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { createFitImagesExtension, fitImage } from '@earendil-works/pi-durable/images/fit';
import { MAX_PAGES_PER_CALL, pdfPreview, pdfToolsAvailable, viewPdfPages } from './pdf-pages.js';
import { isDocx, prepareDocxForAgent } from './docx-html.js';
import { createNodePhotonImages } from '@earendil-works/pi-durable/images/node';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import {
  createBashTool,
  createCodingTools,
  createEditTool,
  createWriteTool,
  imageLimits,
} from '@earendil-works/pi-durable/tools';
import { arr, bool, num, obj, oneOf, opt, str } from '@earendil-works/pi-schema';
import type { AsyncFileLock } from '@halley/astro-dev-edit';
import {
  EditProposalMetadataSchema,
  HALLEY_PLACEHOLDER_ATTR,
  SESSION_TITLE_MAX_LENGTH,
  isSessionTitleSource,
  slugifyPagePath,
  type DebugTraceDto,
  type DebugTraceEntryDto,
  type EditProposalMetadata,
  type EditorContext,
  type ElementContext,
  type LiveRunStateDto,
  type PageRequestMetadata,
  type SessionTitleSource,
  type GoogleResourceAttachment,
  type GoogleResourceKind,
  type StagedAttachment,
  type TranscriptEntryDto,
  type VerificationCheckResult,
} from '@halley/shared';
import sharp from 'sharp';
import { checkSharedContainerBashCommand, isDependencyMutationCommand } from './bash-guard.js';
import { sanitizeProtectedPaths, withRepoGitLock } from './checkpoints-and-git.js';
import { realClock, type Clock, type TimerHandle } from './clock.js';
import { readFileOr } from './fs-util.js';
import { buildGoogleWorkspaceSkillPrompt, detectActiveGoogleSkillKinds } from './google-skill.js';
import { EMAIL_SKILL_PROMPT, hasEmailContent } from './email-skill.js';
import { ignore, ignoreExpected, logger, orDefault } from './log.js';
import { computeDependencyHash, detachHardlinkedNodeModules, writeNodeModulesMeta } from './nm-cache.js';
import type { PageCreationService } from './pages.js';
import { formatCompactCheckSummary, runAllVerificationChecks } from './verify.js';
import type { UploadManager } from './uploads.js';

/**
 * The preview reports routes with its own base prefix already removed. A route that still starts
 * with that prefix means the address carried it twice: the user followed a link whose site prefix
 * was applied twice and is looking at a missing page. Returns a ` note="..."` suffix for the
 * `[Current Preview]` line saying so (empty for an ordinary route), because the model otherwise
 * reads the odd address as a quirk of the preview and inspects the healthy page instead.
 */
export function doubledPreviewPrefixNote(route: string, previewBase: string): string {
  const base = previewBase.replace(/\/+$/, '');
  if (!base || base === '/') return '';
  if (route !== base && !route.startsWith(`${base}/`)) return '';
  const intended = route.slice(base.length) || '/';
  return (
    ` note="This address has the site prefix twice, so the user is on a missing page, not on ${intended}. ` +
    `They got here by following a broken link that was meant to open ${intended}: its path had the prefix applied twice ` +
    `(for example a path wrapped in url() and then passed to a component that applies url() itself). ` +
    `Find that link in the page they came from (often one you just edited) and fix it; do not report that ${intended} loads fine."`
  );
}

/**
 * Strict pipeline-aware allowlist for shell inspection commands in Browse & Ask (read-only) mode.
 * Rejects newlines, command substitution, redirections, subshells, compound lists, and write flags.
 */
export function isStrictReadOnlyBash(cmd: string): boolean {
  const trimmed = cmd.trim();
  if (!trimmed) return true;
  if (/[\r\n]|&&|\|\||;|[<>]|`|\$\(|\(|\)/.test(trimmed)) return false;
  // Split on unquoted `|`
  const stages: string[] = [];
  let cur = '';
  let quote: "'" | '"' | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (quote) {
      cur += ch;
      if (ch === quote && trimmed[i - 1] !== '\\') quote = null;
    } else if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
    } else if (ch === '|') {
      stages.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (quote) return false;
  stages.push(cur.trim());
  if (stages.some((s) => !s)) return false;

  const READ_ONLY_STAGE =
    /^(?:rg|grep|ls|cat|head|tail|find|jq|wc|stat|file|pwd|sort|uniq|cut|git\s+(?:status|diff|log|show|rev-parse|branch(?:\s+--list|\s+-a|\s+-r|\s*$)))\b/;
  for (const stage of stages) {
    if (!READ_ONLY_STAGE.test(stage)) return false;
    if (/\s-(?:i|o)\b|--in-place\b|--output\b/.test(stage)) return false;
    if (/^find\b/.test(stage) && /\s-(?:delete|exec|execdir|ok|fls|fprint)\b/.test(stage)) return false;
    if (/^git\s+branch\b/.test(stage) && /\s-[dDmMfFcC]\b/.test(stage)) return false;
  }
  return true;
}

export interface PiRuntimeOptions {
  /** Clock for throttles, settle waits and outbound deadlines (defaults to the real clock). */
  clock?: Clock;
  repoRoot: string;
  stateDir: string;
  sessionId: string;
  previewBase: string;
  astroPort: number;
  controlPlaneInternalUrl: string;
  workspaceToken: string;
  getWorkspaceToken?: () => string;
  supervisorUrl?: string;
  hostSecret?: string;
  modelId: string;
  thinkingLevel: 'off' | 'low' | 'medium' | 'high';
  getPersona?: () => 'non-technical' | 'developer';
  isBrowseOnly?: () => boolean;
  fileLock: AsyncFileLock;
  uploadManager: UploadManager;
  pageService?: PageCreationService;
  onLockChange: (locked: boolean, file?: string) => void;
  onRunFinishedWithEdits: (summary: string) => Promise<void>;
  /** A tool is changing files in the workspace (called before and after each mutation). */
  onWorkspaceMutated?: () => void;
  /**
   * Starts the site checks behind the conversation. When set, `run_checks` in an ordinary chat turn
   * returns at once instead of waiting for the result (a failure comes back as a repair turn).
   */
  requestBackgroundChecks?: () => void;
  pauseAstroForBuild?: () => Promise<void>;
  resumeAstroAfterBuild?: () => Promise<void>;
  onTranscriptUpdate: (snapshot: {
    entries: TranscriptEntryDto[];
    live: LiveRunStateDto;
    usageUsd: number;
  }) => void;
}

interface CachedEntryDto {
  dto: TranscriptEntryDto | null;
  /** user entry carrying a `[Halley Page Request]` marker */
  pageRequestId?: string;
  /** successful create_page tool result */
  pageRoute?: string;
  /** assistant entry carrying toolCall id -> concise target summary */
  toolCallArgs?: Record<string, string>;
  /** toolResult entry's toolCallId for attaching toolArgsSummary */
  toolCallId?: string;
}

function summarizeToolCallArgs(name: string, rawArgs: unknown): string | undefined {
  if (!rawArgs || typeof rawArgs !== 'object') return undefined;
  const args = rawArgs as Record<string, unknown>;
  const str = (key: string): string | undefined => {
    const v = args[key];
    return typeof v === 'string' && v.trim() ? v.trim() : undefined;
  };
  switch (name) {
    case 'read':
    case 'edit':
    case 'write': {
      const p = str('path') ?? str('file') ?? str('filePath');
      return p ? p.replace(/^\.\//, '') : undefined;
    }
    case 'stage_to_public':
    case 'process_image': {
      const p = str('destPath');
      return p ? p.replace(/^\.\//, '') : undefined;
    }
    case 'create_page':
      return str('route') ?? str('title');
    case 'rename_session':
      return str('title');
    case 'screenshot_page':
      return str('route') ?? str('path');
    case 'process_image':
      return str('outputPath') ?? str('destPath') ?? str('outputName') ?? str('filename');
    case 'bash': {
      const cmd = str('command');
      if (!cmd) return undefined;
      const firstLine = cmd.split('\n')[0]!.trim();
      return firstLine.length > 80 ? `${firstLine.slice(0, 77)}…` : firstLine;
    }
    default:
      return str('path') ?? str('route') ?? str('file');
  }
}

function extractInboxText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((b): b is { type: 'text'; text: string } => Boolean(b && typeof b === 'object' && (b as { type?: unknown }).type === 'text' && typeof (b as { text?: unknown }).text === 'string'))
      .map((b) => b.text)
      .join('\n');
  }
  return '';
}

function isProtectedPath(repoRoot: string, targetPath: string): boolean {
  const abs = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(repoRoot, targetPath);
  const rel = path.relative(path.resolve(repoRoot), abs).split(path.sep).join('/');
  return rel === '.github' || rel.startsWith('.github/') || rel.startsWith('..');
}

function resolveAnthropicModelId(
  requestedId: string,
  models: ReadonlyArray<{ id: string }>,
): string {
  const family =
    requestedId === 'sonnet-latest'
      ? 'sonnet'
      : requestedId === 'opus-latest'
        ? 'opus'
        : requestedId === 'haiku-latest'
          ? 'haiku'
          : null;
  if (!family) return requestedId;

  const parseVersion = (id: string): number[] => {
    const clean = id.replace(/-\d{8}$/, '');
    const nums = clean.match(/\d+/g)?.map(Number) ?? [0];
    // Prefer undated alias over dated snapshot when version numbers tie
    const isUndated = clean === id ? 1 : 0;
    return [...nums, isUndated];
  };

  const candidates = models
    .filter((m) => m.id.includes(family))
    .sort((a, b) => {
      const va = parseVersion(a.id);
      const vb = parseVersion(b.id);
      const len = Math.max(va.length, vb.length);
      for (let i = 0; i < len; i++) {
        const diff = (vb[i] ?? 0) - (va[i] ?? 0);
        if (diff !== 0) return diff;
      }
      return 0;
    });

  return candidates[0]?.id ?? requestedId;
}

export interface CompactionCatalogModel {
  id: string;
  provider?: string;
  contextWindow: number;
  cost?: {
    tiers?: ReadonlyArray<{ inputTokensAbove: number }>;
  };
}

/**
 * Builds model-aware Pi Durable compaction settings:
 * - Models with a prompt-length pricing cliff (notably `claude-haiku-5-5`, whose 1M window
 *   jumps 5x across input/output/cacheRead/cacheWrite once prompt tokens exceed 100,000):
 *   blocks at 80% of the cliff (80,000 tokens -> `reserveTokens: 920_000`) to leave a 20K
 *   buffer for in-flight tool/screenshot payloads, starts non-blocking background compaction
 *   at 64,000 tokens (`backgroundTokens: 16_000`), and retains a 16,000-token verbatim tail.
 * - Flat-priced >500K-window models (`claude-sonnet-5-5`, `claude-opus-5-5`, etc.):
 *   reserves 20% (blocks at 800K on 1M, leaving full room for 128K adaptive thinking/output),
 *   starts background compaction at 70% (700K), and retains a 60K verbatim tail.
 * - Standard <=500K-window models (e.g. 200K `claude-haiku-4-5` / `claude-sonnet-4-5`):
 *   uses 20K reserve, 20K verbatim tail, and 32,768 background lead.
 */
export function buildCompactionSettings(
  models: ReadonlyArray<CompactionCatalogModel>,
): CompactionPolicy & Required<Pick<CompactionSettings, 'modelOverrides'>> {
  const modelOverrides: Record<string, Partial<CompactionPolicy>> = {};

  for (const m of models) {
    const provider = m.provider || 'anthropic';
    const key = `${provider}/${m.id}`;
    const tierCliffs = (m.cost?.tiers ?? [])
      .map((t) => t.inputTokensAbove)
      .filter((n) => Number.isFinite(n) && n > 0 && n < m.contextWindow);
    const minCliff =
      tierCliffs.length > 0
        ? Math.min(...tierCliffs)
        : m.id === 'claude-haiku-5-5' && m.contextWindow > 100_000
          ? 100_000
          : undefined;

    if (minCliff !== undefined) {
      const blockingBudget = Math.floor(minCliff * 0.8);
      modelOverrides[key] = {
        reserveTokens: Math.max(16_384, m.contextWindow - blockingBudget),
        keepRecentTokens: Math.max(8_000, Math.floor(blockingBudget * 0.2)),
        backgroundTokens: Math.max(8_000, Math.floor(blockingBudget * 0.2)),
      };
    } else if (m.contextWindow > 500_000) {
      modelOverrides[key] = {
        reserveTokens: Math.max(16_384, Math.floor(m.contextWindow * 0.2)),
        keepRecentTokens: Math.max(20_000, Math.floor(m.contextWindow * 0.06)),
        backgroundTokens: Math.max(32_768, Math.floor(m.contextWindow * 0.1)),
      };
    }
  }

  return {
    enabled: true,
    reserveTokens: 20_000,
    keepRecentTokens: 20_000,
    backgroundTokens: 32_768,
    modelOverrides,
  };
}

type TranscriptSnapshot = {
  entries: TranscriptEntryDto[];
  live: LiveRunStateDto;
  usageUsd: number;
};

/**
 * W8: latest-wins throttle. At most one emission per `intervalMs` (leading edge immediately,
 * then a guaranteed trailing emission of the most recent value). Intermediate values are dropped
 * without ever being mapped or serialized.
 */
export class LatestWinsThrottle<T> {
  private pending: { value: T } | null = null;
  private timer: TimerHandle | null = null;
  private lastEmitAt = Number.NEGATIVE_INFINITY;

  constructor(
    private readonly intervalMs: number,
    private readonly emit: (value: T) => void,
    private readonly clock: Clock = realClock,
  ) {}

  push(value: T): void {
    this.pending = { value };
    if (this.timer) return;
    const wait = this.lastEmitAt + this.intervalMs - this.clock.now();
    if (wait <= 0) {
      this.flush();
      return;
    }
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      this.flush();
    }, wait);
    this.timer.unref?.();
  }

  flush(): void {
    if (this.timer) {
      this.clock.clearTimeout(this.timer);
      this.timer = null;
    }
    const p = this.pending;
    if (!p) return;
    this.pending = null;
    this.lastEmitAt = this.clock.now();
    try {
      this.emit(p.value);
    } catch (err) {
      ignore(err, 'transcript throttle emit');
    }
  }

  cancel(): void {
    if (this.timer) this.clock.clearTimeout(this.timer);
    this.timer = null;
    this.pending = null;
  }
}

/** First line of the input that starts a turn fixing failed background site checks. */
const CHECK_FAILURE_MARKER = '[Halley Check Failure]';
const TRANSCRIPT_BROADCAST_INTERVAL_MS = Number(process.env.HALLEY_TRANSCRIPT_INTERVAL_MS || 100);
/** Deadline for one screenshot request to the control plane (it may queue behind other captures). */
const SCREENSHOT_TIMEOUT_MS = Number(process.env.HALLEY_SCREENSHOT_TIMEOUT_MS || 90_000);
/** Screenshots larger than this are refused instead of buffered. */
const SCREENSHOT_MAX_BYTES = 25 * 1024 * 1024;

/**
 * Background optimization runs are aborted when the agent makes NO progress (no transcript change)
 * for this long, so a legitimately long but active run is never cut off...
 */
const OPTIMIZE_RUN_IDLE_TIMEOUT_MS = Number(process.env.HALLEY_OPTIMIZE_RUN_IDLE_TIMEOUT_MS || 10 * 60_000);
/** ...with a generous absolute ceiling as a last-resort guard against a run that loops forever. */
const OPTIMIZE_RUN_MAX_MS = Number(
  process.env.HALLEY_OPTIMIZE_RUN_MAX_MS || process.env.HALLEY_OPTIMIZE_RUN_TIMEOUT_MS || 3 * 60 * 60_000,
);

/**
 * Resolves `'idle'` once `getLastProgressAt()` is older than `idleMs`, or `'max'` once `maxMs` has
 * elapsed since creation, whichever comes first. Checks on the injected clock; `cancel()` stops it.
 */
export function createProgressDeadline(
  clock: Clock,
  getLastProgressAt: () => number,
  opts: { idleMs: number; maxMs: number },
): { reached: Promise<'idle' | 'max'>; cancel: () => void } {
  const startedAt = clock.now();
  const checkEveryMs = Math.max(1_000, Math.min(60_000, Math.floor(opts.idleMs / 4)));
  let timer: TimerHandle | null = null;
  let cancelled = false;
  const reached = new Promise<'idle' | 'max'>((resolve) => {
    const check = () => {
      if (cancelled) return;
      const now = clock.now();
      if (now - startedAt >= opts.maxMs) return resolve('max');
      if (now - Math.max(startedAt, getLastProgressAt()) >= opts.idleMs) return resolve('idle');
      timer = clock.setTimeout(check, checkEveryMs);
      timer.unref?.();
    };
    timer = clock.setTimeout(check, checkEveryMs);
    timer.unref?.();
  });
  return {
    reached,
    cancel: () => {
      cancelled = true;
      if (timer) clock.clearTimeout(timer);
    },
  };
}

export class HalleyPiRuntime {
  private harness!: Harness;
  private root!: Conversation;
  private watchHandle: Awaited<ReturnType<Conversation['watch']>> | null = null;
  /** Clock time of the last transcript change: progress signal for the optimization idle deadline. */
  private lastProgressAt = 0;
  private images!: Awaited<ReturnType<typeof createNodePhotonImages>>;
  private models = createModels();
  private resolvedModelId = '';
  private activePurpose: 'chat' | 'optimize' = 'chat';
  /** Check-repair turns queued or running: `run_checks` waits for its result while this is > 0. */
  private activeCheckRepairs = 0;
  private lastEditorContext: EditorContext | null = null;
  private agentsMdText: string | null = null;
  private systemContextNotes: string[] = [];
  /** Thread title shown in the editor; refreshed from the control plane at the start of each turn. */
  private sessionTitle: { title: string; titleSource: SessionTitleSource } | null = null;
  private activeGoogleKinds = new Set<GoogleResourceKind>();
  /** Set once the conversation contains an [Email] block (from intake); loads the email skill. */
  private emailSkillActive = false;
  private availableModelIds: Array<{ id: string }> = [];
  private trackedPageRequestIds = new Set<string>();
  /** W8: last mapped snapshot, keyed by watch-value identity (isBusy/debug/broadcast reuse it). */
  private lastMapped: { value: unknown; snapshot: TranscriptSnapshot } | null = null;
  /**
   * W8: per-entry DTO cache. Settled transcript entries keep their object identity across watch
   * values, so each entry is mapped once instead of on every 120ms streaming tick.
   */
  private entryDtoCache = new WeakMap<object, CachedEntryDto | null>();
  private transcriptThrottle: LatestWinsThrottle<unknown> | null = null;
  private pendingSubmissions = new Map<
    string,
    { abort: (ctx: typeof BACKGROUND_CONTEXT) => Promise<unknown> }
  >();

  constructor(private opts: PiRuntimeOptions) {}

  getResolvedModelId(): string {
    return this.resolvedModelId || this.opts.modelId;
  }

  resolveModelAlias(requestedId: string): string {
    if (this.availableModelIds.length === 0) return requestedId;
    return resolveAnthropicModelId(requestedId, this.availableModelIds);
  }

  isBusy(): boolean {
    const val = this.watchHandle?.value;
    if (!val) return false;
    // Same as mapWatchValue(val).live.busy without mapping the whole transcript on every /health
    return Boolean((val.docs['pi.live'] as { run?: unknown } | undefined)?.run);
  }

  async reloadAgentsMd(): Promise<void> {
    // optional file: missing is normal, other read errors are logged
    const text = await readFileOr(path.join(this.opts.repoRoot, 'AGENTS.md'), '', 'pi: read AGENTS.md');
    this.agentsMdText = text || null;
  }

  private controlPlaneTitleEndpoint(): string {
    return `${this.opts.controlPlaneInternalUrl.replace(/\/$/, '')}/internal/session/title`;
  }

  private workspaceTokenForControlPlane(): string {
    return this.opts.getWorkspaceToken?.() ?? this.opts.workspaceToken;
  }

  /**
   * Re-reads the thread title (the user may have renamed it since the last turn). Best effort with
   * a short deadline: on failure the agent keeps the last known title.
   */
  async refreshSessionTitle(): Promise<void> {
    const token = this.workspaceTokenForControlPlane();
    if (!this.opts.controlPlaneInternalUrl || !token) return;
    const clock = this.opts.clock ?? realClock;
    try {
      const res = await fetch(this.controlPlaneTitleEndpoint(), {
        headers: { Authorization: `Bearer ${token}` },
        signal: clock.timeoutSignal(1500),
      });
      if (!res.ok) return;
      const body = (await res.json()) as { title?: unknown; titleSource?: unknown };
      if (typeof body.title === 'string' && body.title.trim()) {
        this.sessionTitle = {
          title: body.title,
          titleSource: isSessionTitleSource(body.titleSource) ? body.titleSource : 'auto',
        };
      }
    } catch (err) {
      ignoreExpected(err, 'pi: refresh session title');
    }
  }

  /** Backs the `rename_session` tool: asks the control plane to rename this thread. */
  async renameSession(rawTitle: string, userRequested: boolean): Promise<{ ok: boolean; message: string }> {
    const title = rawTitle.trim().replace(/\s+/g, ' ');
    if (!title) return { ok: false, message: 'Title must not be empty.' };
    if (title.length > SESSION_TITLE_MAX_LENGTH) {
      return { ok: false, message: `Title is too long (max ${SESSION_TITLE_MAX_LENGTH} characters).` };
    }
    const token = this.workspaceTokenForControlPlane();
    if (!this.opts.controlPlaneInternalUrl || !token) {
      return { ok: false, message: 'Renaming is unavailable in this workspace.' };
    }
    try {
      const res = await fetch(this.controlPlaneTitleEndpoint(), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, userRequested }),
        signal: (this.opts.clock ?? realClock).timeoutSignal(5000),
      });
      const body = (await res.json().catch((err: unknown) => {
        ignoreExpected(err, 'pi: rename_session response body');
        return {};
      })) as { error?: string; currentTitle?: string; previousTitle?: string };
      if (!res.ok) {
        if (res.status === 409 && body.currentTitle) {
          this.sessionTitle = { title: body.currentTitle, titleSource: 'user' };
        }
        const current = body.currentTitle ? ` Current title: ${JSON.stringify(body.currentTitle)}.` : '';
        return { ok: false, message: `${body.error || `Rename failed (HTTP ${res.status}).`}${current}` };
      }
      this.sessionTitle = { title, titleSource: 'agent' };
      const prev = body.previousTitle ? ` (was ${JSON.stringify(body.previousTitle)})` : '';
      return { ok: true, message: `Thread renamed to ${JSON.stringify(title)}${prev}.` };
    } catch (err) {
      return { ok: false, message: err instanceof Error ? `Rename failed: ${err.message}` : 'Rename failed' };
    }
  }

  /** Prompt section telling the agent the current thread title and whether it may rename it. */
  buildSessionTitlePrompt(): string | undefined {
    if (!this.sessionTitle) return undefined;
    const { title, titleSource } = this.sessionTitle;
    const rule =
      titleSource === 'user'
        ? 'The user named this thread themselves: keep it unless they ask you to rename it (then call rename_session with userRequested: true).'
        : 'If this title is generic or no longer describes the work, you may call rename_session once the real purpose is clear. Do not rename repeatedly.';
    return `Current thread title: ${JSON.stringify(title)}\n${rule}`;
  }

  addSystemContextNote(note: string): void {
    const clean = note.trim();
    if (!clean) return;
    this.systemContextNotes.push(clean);
    if (this.systemContextNotes.length > 10) {
      this.systemContextNotes.shift();
    }
  }

  async start(): Promise<void> {
    await fs.mkdir(this.opts.stateDir, { recursive: true });
    const sqlitePath = path.join(this.opts.stateDir, 'pi.sqlite');
    // optional file: missing is normal, other read errors are logged
    const handoffText = await readFileOr(path.join(this.opts.stateDir, 'handoff-context.txt'), '', 'pi: read handoff context');
    if (handoffText.trim()) {
      this.addSystemContextNote(handoffText.trim());
    }

    // Route Anthropic requests through the Control Plane LLM proxy using WORKSPACE_TOKEN.
    // Raw ANTHROPIC_API_KEY never enters the workspace container.
    const baseAnthropic = anthropicProvider();
    const proxyBaseUrl = `${this.opts.controlPlaneInternalUrl.replace(/\/$/, '')}/internal/llm/anthropic`;
    const proxiedModels = baseAnthropic.getModels().map((m) => ({
      ...m,
      baseUrl: proxyBaseUrl,
    }));
    this.availableModelIds = proxiedModels;
    this.resolvedModelId = resolveAnthropicModelId(this.opts.modelId, proxiedModels);
    const compactionSettings = buildCompactionSettings(proxiedModels);
    const resolvedCatalogModel = proxiedModels.find((m) => m.id === this.resolvedModelId);
    const activeCompaction = {
      ...compactionSettings,
      ...compactionSettings.modelOverrides[`anthropic/${this.resolvedModelId}`],
    };
    const blockingAt = resolvedCatalogModel
      ? resolvedCatalogModel.contextWindow - activeCompaction.reserveTokens
      : undefined;
    const backgroundAt =
      blockingAt !== undefined ? blockingAt - activeCompaction.backgroundTokens : undefined;
    console.log(
      `[halley-pi] model=${this.opts.modelId} -> ${this.resolvedModelId} (thinking=${this.opts.thinkingLevel}, compactBg=${backgroundAt ?? 'default'}, compactBlock=${blockingAt ?? 'default'}, keepRecent=${activeCompaction.keepRecentTokens})`,
    );
    const proxiedAnthropic = {
      ...baseAnthropic,
      name: 'Anthropic (Halley Proxy)',
      baseUrl: proxyBaseUrl,
      getModels: () => proxiedModels,
      auth: {
        apiKey: {
          name: 'Halley Workspace Token',
          login: async () => ({
            type: 'api_key' as const,
            key: this.opts.getWorkspaceToken?.() ?? this.opts.workspaceToken,
          }),
          resolve: async () => ({
            auth: {
              headers: {
                Authorization: `Bearer ${this.opts.getWorkspaceToken?.() ?? this.opts.workspaceToken}`,
                // A check-repair turn is billed as such (the proxy lets it run past the daily cap)
                'x-halley-purpose':
                  this.activePurpose === 'chat' && this.activeCheckRepairs > 0 ? 'check-repair' : this.activePurpose,
              },
            },
            source: 'Halley WORKSPACE_TOKEN',
          }),
        },
      },
    };
    this.models.setProvider(proxiedAnthropic);

    this.images = await createNodePhotonImages();
    const registry = createRegistry();
    registry.install(createCodingTools({ images: this.images }));
    registry.install(createFitImagesExtension(this.images));

    // optional file: missing is normal, other read errors are logged
    const agentsMdText = await readFileOr(path.join(this.opts.repoRoot, 'AGENTS.md'), '', 'pi: read AGENTS.md');
    this.agentsMdText = agentsMdText || null;

    const halleyExtension = this.buildHalleyExtension(agentsMdText);
    registry.install(halleyExtension);

    const storage = await openNodeSqliteStorage(sqlitePath);
    this.harness = await Harness.open(
      storage,
      {
        models: this.models,
        registry,
        env: () =>
          new NodeExecutionEnv({
            cwd: this.opts.repoRoot,
          }),
        settings: {
          compaction: compactionSettings,
          progress: {
            partialIntervalMs: 120,
            outputIntervalMs: 150,
            persistWithinMs: 1000,
          },
          retry: { maxRetries: 2 },
        },
      },
      BACKGROUND_CONTEXT,
    );

    this.root = await this.harness.root(BACKGROUND_CONTEXT, {
      agent: {
        model: { provider: 'anthropic', modelId: this.resolvedModelId },
        thinkingLevel: this.opts.thinkingLevel,
        cwd: this.opts.repoRoot,
      },
    });

    this.watchHandle = await this.root.watch(BACKGROUND_CONTEXT);
    this.opts.onTranscriptUpdate(this.mapWatchValue(this.watchHandle.value));
    this.transcriptThrottle = new LatestWinsThrottle<unknown>(
      TRANSCRIPT_BROADCAST_INTERVAL_MS,
      (value) => {
        this.opts.onTranscriptUpdate(this.mapWatchValue(value as NonNullable<typeof this.watchHandle>['value']));
      },
      this.opts.clock,
    );
    this.watchHandle.start(async (call) => {
      if (call.kind === 'value') {
        this.lastProgressAt = (this.opts.clock ?? realClock).now();
        const liveDoc = call.value.docs['pi.live'] as
          | { run?: unknown; runFailure?: { reason: string; detail?: unknown } }
          | undefined;
        if (liveDoc?.runFailure && !liveDoc.run && this.opts.pageService && this.trackedPageRequestIds.size > 0) {
          const reason =
            (liveDoc.runFailure.detail ? String(liveDoc.runFailure.detail) : '') ||
            liveDoc.runFailure.reason ||
            'Run failed';
          for (const id of Array.from(this.trackedPageRequestIds)) {
            const pr = this.opts.pageService.getPageRequest(id);
            if (!pr) {
              this.trackedPageRequestIds.delete(id);
              continue;
            }
            const stillPlaceholder = await this.opts.pageService.fileStillHasPlaceholder(pr.file);
            if (stillPlaceholder) {
              await this.opts.pageService.updateStatus(id, 'failed', reason);
            } else {
              await this.opts.pageService.updateStatus(id, 'done');
            }
            this.trackedPageRequestIds.delete(id);
          }
        }
        // Coalesced: at most one mapped + serialized transcript_state per interval, latest wins
        this.transcriptThrottle?.push(call.value);
      }
    });

    this.harness.resume();
  }

  private buildHalleyExtension(agentsMdText: string) {
    const opts = this.opts;
    const clock = opts.clock ?? realClock;

    // Track in-flight file mutations, screenshots, and build checks so parallel tool calls
    // emitted in the same assistant turn never race (e.g. run_checks pausing Astro mid-screenshot
    // or create_page committing half-written edits).
    const inFlightMutations = new Set<Promise<unknown>>();
    const inFlightChecks = new Set<Promise<unknown>>();
    const inFlightScreenshots = new Set<Promise<unknown>>();
    let lastMutationFinishedAt = 0;

    let activeLockCount = 0;
    const withWorkspaceLock = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
      activeLockCount += 1;
      if (activeLockCount === 1) {
        opts.onLockChange(true, label);
      }
      try {
        return await fn();
      } finally {
        activeLockCount = Math.max(0, activeLockCount - 1);
        if (activeLockCount === 0) {
          opts.onLockChange(false, label);
        }
      }
    };

    const isLikelyReadOnlyBash = (cmd: string): boolean => {
      const trimmed = cmd.trim();
      if (!trimmed) return true;
      if (
        /[<>]|&&|\|\||;|\b(?:rm|mv|cp|mkdir|touch|tee|chmod|chown|sed\s+-i|perl\s+-i|python3?|node|tsx|npx|npm|pnpm|yarn|git\s+(?:add|commit|checkout|reset|revert|merge|rebase|clean|rm|mv|stash|tag|branch\s+-[dDmMfF]))\b/.test(
          trimmed,
        )
      ) {
        return false;
      }
      if (/^find\b/.test(trimmed) && /\s-(?:delete|exec|execdir|ok|fls|fprint)\b/.test(trimmed)) {
        return false;
      }
      return /^(?:rg|grep|ls|cat|head|tail|find|jq|wc|stat|file|pwd|echo|git\s+(?:status|diff|log|show|rev-parse|branch))\b/.test(
        trimmed,
      );
    };

    let mutatedInCurrentRun = false;
    const trackMutation = async <T>(fn: () => Promise<T>): Promise<T> => {
      mutatedInCurrentRun = true;
      opts.onWorkspaceMutated?.();
      const p = fn();
      inFlightMutations.add(p);
      try {
        return await p;
      } finally {
        inFlightMutations.delete(p);
        lastMutationFinishedAt = clock.now();
        opts.onWorkspaceMutated?.();
      }
    };

    const waitForPendingMutations = async (watcherSettleMs = 0): Promise<void> => {
      while (inFlightMutations.size > 0) {
        await Promise.allSettled([...inFlightMutations]);
      }
      if (watcherSettleMs > 0 && lastMutationFinishedAt > 0) {
        const elapsed = clock.now() - lastMutationFinishedAt;
        if (elapsed < watcherSettleMs) {
          await new Promise<void>((r) => clock.setTimeout(r, watcherSettleMs - elapsed).unref?.());
        }
      }
    };

    const processImageTool = defineTool({
      name: 'process_image',
      description:
        'Convert a staged user-uploaded image into an optimized WebP image inside the repository (strips EXIF/GPS metadata, auto-orients, and resizes). Use this whenever placing an uploaded photo into public/images/...',
      parameters: obj({
        stagedId: str({ description: 'The stagedId from the attached upload metadata' }),
        destPath: str({
          description:
            'Repository-relative destination path ending in .webp (e.g. public/images/community/youth-retreat.webp)',
        }),
        maxWidth: opt(num({ description: 'Maximum width in pixels (default 2400)' })),
        quality: opt(num({ description: 'WebP quality 1-100 (default 84)' })),
      }),
      execute: async (args) => {
        if (isProtectedPath(opts.repoRoot, args.destPath)) {
          return { output: [{ type: 'text', text: 'Cannot write to protected path.' }], isError: true };
        }
        // sharp streams the file from disk: no full read into a JS buffer first
        const stagedPath = await opts.uploadManager.resolveStagedPath(args.stagedId);
        if (!stagedPath) {
          return {
            output: [{ type: 'text', text: `Staged upload not found: ${args.stagedId}` }],
            isError: true,
          };
        }
        const destAbs = path.resolve(opts.repoRoot, args.destPath);
        if (!destAbs.startsWith(path.resolve(opts.repoRoot) + path.sep)) {
          return { output: [{ type: 'text', text: 'Invalid destination path.' }], isError: true };
        }

        await trackMutation(() =>
          opts.fileLock.withLock(args.destPath, async () => {
            await fs.mkdir(path.dirname(destAbs), { recursive: true });
            const maxWidth = args.maxWidth ?? 2400;
            const quality = args.quality ?? 84;
            // .rotate() auto-orients from EXIF; omitting .withMetadata() strips all EXIF/GPS
            const webpBuf = await sharp(stagedPath)
              .rotate()
              .resize({ width: maxWidth, withoutEnlargement: true })
              .webp({ quality })
              .toBuffer();
            const tmp = `${destAbs}.tmp-${Date.now()}`;
            await fs.writeFile(tmp, webpBuf);
            await fs.rename(tmp, destAbs);
          }),
        );

        const meta = await sharp(destAbs).metadata();
        return {
          output: [
            {
              type: 'text',
              text: `Saved optimized WebP (${meta.width}x${meta.height}, EXIF stripped) to ${args.destPath}`,
            },
          ],
        };
      },
    });

    const viewPdfPagesTool = defineTool({
      name: 'view_pdf_pages',
      description:
        'Look at pages of a staged PDF ([Uploaded File] with mime=application/pdf, or a Google Drive PDF with a stagedId). ' +
        'format "image" (default) returns the pages as images and says which of them have a text layer. ' +
        'format "text" returns only the text layer of those pages: use it when you need exact spellings, times or phone numbers from a page that has one. ' +
        `At most ${MAX_PAGES_PER_CALL} pages per call.`,
      parameters: obj({
        stagedId: str({ description: 'The stagedId of the PDF' }),
        pages: opt(str({ description: `Pages to view, e.g. "4", "2-5" or "1,3" (default: the first ${MAX_PAGES_PER_CALL})` })),
        format: opt(oneOf(['image', 'text'])),
      }),
      execute: async (args) => {
        if (!(await pdfToolsAvailable())) {
          return { output: [{ type: 'text', text: "PDF viewing isn't available in this workspace (poppler-utils is not installed). Don't guess the PDF's contents; ask the user." }], isError: true };
        }
        const resolved = await opts.uploadManager.resolveStagedPath(args.stagedId);
        if (!resolved) return { output: [{ type: 'text', text: `Staged file not found: ${args.stagedId}` }], isError: true };
        try {
          const res = await viewPdfPages(resolved, `PDF ${args.stagedId}`, { pages: args.pages, format: args.format === 'text' ? 'text' : 'image' });
          if (res.error) return { output: [{ type: 'text', text: res.error }], isError: true };
          return { output: res.parts };
        } catch (err) {
          return { output: [{ type: 'text', text: `Could not read this PDF: ${err instanceof Error ? err.message : String(err)}` }], isError: true };
        }
      },
    });

    const stageToPublicTool = defineTool({
      name: 'stage_to_public',
      description:
        'Copy a staged non-image file (an [Uploaded File] such as an emailed PDF or Word document, or a downloaded Google Drive PDF, CSV, or document) into the repository under public/... so visitors can download or view it directly from the site.',
      parameters: obj({
        stagedId: str({ description: 'The stagedId from [Uploaded File] or [Google Resource Detail]' }),
        destPath: str({
          description:
            'Repository-relative destination path inside public/ (e.g. public/documents/retreat-packet.pdf)',
        }),
      }),
      execute: async (args) => {
        if (isProtectedPath(opts.repoRoot, args.destPath)) {
          return { output: [{ type: 'text', text: 'Cannot write to protected path.' }], isError: true };
        }
        const cleanRel = args.destPath.replace(/^\.?\//, '');
        if (!cleanRel.startsWith('public/')) {
          return {
            output: [{ type: 'text', text: 'destPath must be inside public/ (e.g. public/documents/file.pdf).' }],
            isError: true,
          };
        }
        const resolved = await opts.uploadManager.resolveStagedFile(args.stagedId);
        if (!resolved) {
          return {
            output: [{ type: 'text', text: `Staged file not found: ${args.stagedId}` }],
            isError: true,
          };
        }
        const destAbs = path.resolve(opts.repoRoot, cleanRel);
        if (!destAbs.startsWith(path.resolve(opts.repoRoot) + path.sep)) {
          return { output: [{ type: 'text', text: 'Invalid destination path.' }], isError: true };
        }

        await trackMutation(() =>
          opts.fileLock.withLock(cleanRel, async () => {
            await fs.mkdir(path.dirname(destAbs), { recursive: true });
            const tmp = `${destAbs}.tmp-${Date.now()}`;
            await fs.writeFile(tmp, resolved.bytes);
            await fs.rename(tmp, destAbs);
          }),
        );

        return {
          output: [
            {
              type: 'text',
              text: `Saved ${resolved.bytes.length} bytes to ${cleanRel} (reference via url('/${cleanRel.slice('public/'.length)}'))`,
            },
          ],
        };
      },
    });

    const screenshotPageTool = defineTool({
      name: 'screenshot_page',
      description:
        'Capture a live browser screenshot of a route on the running astro dev preview to visually inspect layout, contrast, face cropping, and mobile responsiveness. Use viewport="both" to capture desktop and mobile together, and fullPage=true to inspect below the fold.',
      parameters: obj({
        route: str({ description: 'Site route to capture, e.g. "/" or "/im-new" or "/sermons"' }),
        viewport: oneOf(['desktop', 'mobile', 'both']),
        fullPage: opt(
          bool({ description: 'Capture full page height (capped at 3600px) instead of above-the-fold only' }),
        ),
      }),
      execute: async (args) => {
        // Ensure any parallel edit/write/bash/create_page finishes and Vite invalidates CSS first
        await waitForPendingMutations(200);
        while (inFlightChecks.size > 0) {
          await Promise.allSettled([...inFlightChecks]);
        }

        const captureTask = (async () => {
          const cleanRoute = args.route.startsWith('/') ? args.route : `/${args.route}`;
          const endpoint = `${opts.controlPlaneInternalUrl.replace(/\/$/, '')}/internal/screenshot`;
          const viewports: Array<'desktop' | 'mobile'> =
            args.viewport === 'both' ? ['desktop', 'mobile'] : [args.viewport];
          const output: Array<
            { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
          > = [];
          const token = opts.getWorkspaceToken?.() ?? opts.workspaceToken;

          const results = await Promise.all(
            viewports.map(async (vp) => {
              const fallbackSize =
                vp === 'mobile' ? { width: 390, height: 844 } : { width: 1280, height: 800 };
              const res = await fetch(endpoint, {
                method: 'POST',
                headers: {
                  'Content-Type': 'application/json',
                  Authorization: `Bearer ${token}`,
                },
                body: JSON.stringify({
                  route: cleanRoute,
                  viewport: vp,
                  ...(args.fullPage ? { fullPage: true } : {}),
                }),
                signal: clock.timeoutSignal(SCREENSHOT_TIMEOUT_MS),
              });
              const declaredBytes = Number(res.headers.get('content-length'));
              if (res.ok && declaredBytes > SCREENSHOT_MAX_BYTES) {
                await res.body?.cancel().catch((e) => ignoreExpected(e, 'pi: cancel oversized screenshot body'));
                return { error: `Screenshot too large (${declaredBytes} bytes)` as string };
              }

              if (!res.ok) {
                const errText = await orDefault(res.text(), res.statusText, 'pi: read screenshot error body');
                return { error: `Screenshot failed (${res.status}): ${errText}` as string };
              }

              const rawContentType = (res.headers.get('content-type') || 'image/jpeg').split(';')[0]!.trim();
              const mimeType = rawContentType.startsWith('image/') ? rawContentType : 'image/jpeg';
              const width = Number(res.headers.get('x-screenshot-width')) || fallbackSize.width;
              const height = Number(res.headers.get('x-screenshot-height')) || fallbackSize.height;
              const imgBytes = Buffer.from(await res.arrayBuffer());
              if (imgBytes.length > SCREENSHOT_MAX_BYTES) {
                return { error: `Screenshot too large (${imgBytes.length} bytes)` as string };
              }
              const routeSlug =
                cleanRoute === '/'
                  ? 'home'
                  : cleanRoute.replace(/^\/+|\/+$/g, '').replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase() || 'page';
              const ext = mimeType === 'image/png' ? 'png' : mimeType === 'image/webp' ? 'webp' : 'jpg';
              const shotFilename = `agent-${vp}-${routeSlug}.${ext}`;
              let stagedMeta: { stagedId: string; filename: string } | null = null;
              try {
                const staged = await opts.uploadManager.stageImage(shotFilename, mimeType, imgBytes);
                stagedMeta = { stagedId: staged.stagedId, filename: staged.filename };
              } catch (err) {
                ignoreExpected(err, 'pi: stage screenshot_page capture for debug viewing');
              }
              return {
                vp,
                width,
                height,
                mimeType,
                base64: imgBytes.toString('base64'),
                stagedMeta,
              };
            }),
          );

          for (const r of results) {
            if ('error' in r) {
              return {
                output: [{ type: 'text' as const, text: r.error! }],
                isError: true,
              };
            }
            const stagedTag = r.stagedMeta
              ? ` [stagedId=${r.stagedMeta.stagedId} filename=${JSON.stringify(r.stagedMeta.filename)}]`
              : '';
            output.push(
              {
                type: 'text' as const,
                text: `Captured ${r.vp} (${r.width}x${r.height}${args.fullPage ? ', fullPage' : ''}) screenshot of ${cleanRoute}${stagedTag}`,
              },
              {
                type: 'image' as const,
                data: r.base64,
                mimeType: r.mimeType,
              },
            );
          }

          return { output };
        })();

        inFlightScreenshots.add(captureTask);
        try {
          return await captureTask;
        } finally {
          inFlightScreenshots.delete(captureTask);
        }
      },
    });

    const runChecksTool = defineTool({
      name: 'run_checks',
      description:
        'Run the full pre-publish verification suite (Astro Hygiene Guard, astro check, production build, verify:seo, etc.) against the repository.',
      parameters: obj({}),
      execute: async () => {
        // Ordinary chat turn: the checks run behind the conversation so the user is not kept waiting.
        // Repair and optimization turns need the result in hand, so they wait for it.
        if (opts.requestBackgroundChecks && this.activePurpose === 'chat' && this.activeCheckRepairs === 0) {
          await waitForPendingMutations(0);
          opts.requestBackgroundChecks();
          return {
            output: [
              {
                type: 'text' as const,
                text: 'Site checks are now running in the background. Do not wait for them and do not call `run_checks` again: finish your reply to the user now. If a check fails you will be told automatically and can fix it then.',
              },
            ],
          };
        }
        const queueNotes: string[] = [];
        // Register in inFlightChecks synchronously BEFORE any await so parallel screenshot_page calls wait cleanly
        const runTask = (async () => {
          await waitForPendingMutations(0);
          while (inFlightScreenshots.size > 0) {
            await Promise.allSettled([...inFlightScreenshots]);
          }
          const needsAstroPause = !process.env.HALLEY_VERIFY_SANDBOX_DIR;
          if (needsAstroPause) {
            await opts.pauseAstroForBuild?.();
          }
          try {
            const { allPassed, results } = await runAllVerificationChecks(opts.repoRoot, {
              supervisorUrl: opts.supervisorUrl,
              hostSecret: opts.hostSecret,
              sessionId: opts.sessionId,
              onQueued: (_pos, msg) => {
                queueNotes.push(msg);
                console.log(`[halley-pi] ${msg}`);
              },
            });
            const summary = formatCompactCheckSummary(results);
            const prefix = queueNotes.length > 0 ? `${queueNotes[0]}\n` : '';
            return {
              output: [{ type: 'text' as const, text: `${prefix}${summary}` }],
              isError: !allPassed,
            };
          } catch (err) {
            return {
              output: [
                {
                  type: 'text' as const,
                  text: err instanceof Error ? err.message : 'Verification checks failed',
                },
              ],
              isError: true,
            };
          } finally {
            if (needsAstroPause) {
              await opts.resumeAstroAfterBuild?.().catch((err) => {
                console.warn('[halley-pi] Failed to resume Astro after run_checks:', err);
              });
            }
          }
        })();
        inFlightChecks.add(runTask);
        try {
          return await runTask;
        } finally {
          inFlightChecks.delete(runTask);
        }
      },
    });

    const createPageTool = defineTool({
      name: 'create_page',
      description:
        'Create a new starter page on the site with validated URL, layout skeleton, the requested visibility (public, unlisted or hidden), and an automatic git checkpoint, and immediately open it in the live preview. Always call this before writing a brand-new page requested in chat.',
      parameters: obj({
        title: str({ description: 'Human-readable page title, e.g. "Spring Retreat"' }),
        slug: opt(str({ description: 'Optional URL slug (defaults to slugified title), e.g. "spring-retreat"' })),
        section: opt(str({ description: 'Optional section folder, e.g. "/events" or "/" (default "/")' })),
        purpose: opt(str({ description: 'Brief description of what the page is for' })),
        styleLikeRoute: opt(
          str({ description: 'Optional existing route to match visually, e.g. "/events/mens-retreat", or "__blank__"' }),
        ),
        navGroup: opt(
          str({
            description:
              'Optional navigation group name if adding to the top site menu. Omit this for normal subpages (like event detail pages) that should stay out of the main nav menu while still being public/searchable.',
          }),
        ),
        visibility: opt(
          oneOf(['public', 'unlisted', 'hidden'], {
            description:
              '"public" (default): normal page, findable in search. "unlisted": hidden from search engines and the sitemap but MAY be linked from menus (combine with navGroup). "hidden": hidden from search engines AND kept out of every menu and the footer, e.g. drafts and "coming soon" placeholders. Leave omitted for normal public pages even if they are not in the top navigation menu.',
          }),
        ),
      }),
      execute: async (args) => {
        if (!opts.pageService) {
          return { output: [{ type: 'text', text: 'Page creation service is unavailable.' }], isError: true };
        }
        await waitForPendingMutations(0);
        try {
          const slug = (args.slug && args.slug.trim()) || slugifyPagePath(args.title);
          const result = await trackMutation(() =>
            opts.pageService!.createPage(
              {
                title: args.title,
                slug,
                section: args.section || '/',
                purpose: args.purpose,
                styleLikeRoute: args.styleLikeRoute,
                nav:
                  args.navGroup && args.visibility !== 'hidden'
                    ? { mode: 'group', group: args.navGroup }
                    : { mode: 'none' },
                visibility: args.visibility ?? 'public',
              },
              { fromPiTool: true },
            ),
          );
          this.trackedPageRequestIds.add(result.pageRequest.pageRequestId);
          return {
            output: [
              {
                type: 'text',
                text: `Created starter page at ${result.file} (route ${result.route}).\n\n${result.instructions}`,
              },
            ],
          };
        } catch (err) {
          return {
            output: [
              {
                type: 'text',
                text: err instanceof Error ? err.message : 'Failed to create page',
              },
            ],
            isError: true,
          };
        }
      },
    });

    const setPageVisibilityTool = defineTool({
      name: 'set_page_visibility',
      description:
        'Change who can find an EXISTING page: "public" (findable in search), "unlisted" (hidden from search engines and the sitemap, but may be linked from menus) or "hidden" (hidden from search engines and never linked from menus or the footer). Updates the page file and makes a git checkpoint. Use this instead of hand-editing noindex flags.',
      parameters: obj({
        route: str({ description: 'Route of the existing page, e.g. "/pastors-corner"' }),
        visibility: oneOf(['public', 'unlisted', 'hidden']),
      }),
      execute: async (args) => {
        if (!opts.pageService) {
          return { output: [{ type: 'text', text: 'Page service is unavailable.' }], isError: true };
        }
        await waitForPendingMutations(0);
        try {
          const res = await trackMutation(() => opts.pageService!.setPageVisibility(args.route, args.visibility));
          const next =
            res.followUpPrompt ??
            (res.visibility === 'unlisted'
              ? 'No sitemap filter was found, so nothing else needs excluding. Menu links to this page are allowed.'
              : 'No further changes are needed.');
          return {
            output: [{ type: 'text', text: `${res.route} is now ${res.visibility} (${res.file}).\n\n${next}` }],
          };
        } catch (err) {
          return {
            output: [{ type: 'text', text: err instanceof Error ? err.message : 'Failed to change page visibility' }],
            isError: true,
          };
        }
      },
    });

    const renameSessionTool = defineTool({
      name: 'rename_session',
      description:
        'Rename this editing thread: the title shown at the top of the editor, in the dashboard list, in status emails and as the default publish title. ' +
        'Use a short, specific title (under ~80 characters) that describes the change, e.g. "Sunday Worship 12/6 livestream placeholder". ' +
        'Call it when the user asks you to rename the thread, or once the real purpose of the work is clear and the current title is generic or wrong. ' +
        'Do not rename repeatedly. If the user named the thread themselves, only rename it when they ask, and then pass userRequested: true.',
      parameters: obj({
        title: str({ description: 'New thread title' }),
        userRequested: opt(
          bool({ description: 'True only if the user asked for this rename in this conversation' }),
        ),
      }),
      execute: async (args) => {
        const res = await this.renameSession(args.title, args.userRequested === true);
        return { output: [{ type: 'text', text: res.message }], isError: !res.ok };
      },
    });

    const editToolDef = createEditTool();
    const writeToolDef = createWriteTool();
    const bashToolDef = createBashTool();

    const wrapFileTool = <T extends typeof editToolDef | typeof writeToolDef>(toolDef: T) =>
      wrapTool(toolDef, (base) => ({
        ...base,
        execute: async (
          args: Parameters<typeof base.execute>[0],
          api: Parameters<typeof base.execute>[1],
          ctx: Parameters<typeof base.execute>[2],
        ) => {
          const target = String((args as Record<string, unknown>).path ?? '');
          const rel = path.relative(opts.repoRoot, path.resolve(opts.repoRoot, target)).split(path.sep).join('/');
          return withWorkspaceLock(rel, () =>
            trackMutation(() => opts.fileLock.withLock(rel, () => base.execute(args as never, api, ctx))),
          );
        },
      }));

    const wrapBashTool = wrapTool(bashToolDef, (base) => ({
      ...base,
      execute: async (
        args: Parameters<typeof base.execute>[0],
        api: Parameters<typeof base.execute>[1],
        ctx: Parameters<typeof base.execute>[2],
      ) => {
        const cmd = String((args as Record<string, unknown>).command ?? '');
        if (isLikelyReadOnlyBash(cmd)) {
          return base.execute(args as never, api, ctx);
        }
        const runBash = async () => {
          const depMutation = Boolean(cmd && isDependencyMutationCommand(cmd));
          if (depMutation) {
            await detachHardlinkedNodeModules(
              opts.repoRoot,
              opts.stateDir,
              process.env.HALLEY_PKG_CACHE_DIR,
            ).catch((err) => logger.error('bash: node_modules detach failed', { err, cmd }));
          }
          const res = await base.execute(args as never, api, ctx);
          if (depMutation) {
            const nextHash = await computeDependencyHash(opts.repoRoot).catch((e) => {
              ignore(e, 'bash: compute dependency hash after package command');
              return null;
            });
            if (nextHash) {
              await writeNodeModulesMeta(opts.stateDir, { mode: 'detached', hash: nextHash }).catch((e) =>
                ignore(e, 'bash: update nm-mode.json after package command'),
              );
            }
          }
          await sanitizeProtectedPaths(opts.repoRoot).catch((e) => ignore(e, 'bash: sanitize protected paths'));
          return res;
        };
        // W11: `withWorkspaceLock` only drives the UI lock indicator; it excludes nothing. Mutating
        // shell commands also hold the in-process repo git lock so background checkpoints, undo,
        // sync and change inspection never run against a half-applied `sed -i`/`git`/`npm` command.
        // Wrap with `trackMutation` outermost so `inFlightMutations` increments synchronously before
        // `withRepoGitLock` yields, ensuring parallel `screenshot_page` calls wait for this bash run.
        return trackMutation(() => withWorkspaceLock('shell', () => withRepoGitLock(opts.repoRoot, runBash)));
      },
    }));

    const proposeEditTool = defineTool({
      name: 'propose_edit',
      description:
        'In Browse & Ask (read-only) mode, call this whenever the user asks to make a change to the website. ' +
        'Provide a concise suggested edit title, a plain-English summary of what you will change, the affected pages/areas ' +
        '(human-friendly names like "I\'m New page (/im-new)" or "Site Footer"), and a self-contained applyPrompt that you will execute once the user confirms starting an edit.',
      parameters: obj({
        suggestedTitle: str({
          description: 'Short edit title (under ~60 chars), e.g. "Update Sunday service times to 10:00 AM"',
        }),
        summary: str({ description: 'Plain-English summary of the exact changes to make' }),
        files: opt(arr(str({ description: 'Human-friendly page/section names or routes affected' }))),
        applyPrompt: str({ description: 'Clear, self-contained instruction to execute immediately after promotion' }),
      }),
      execute: async (args) => {
        if (!opts.isBrowseOnly?.()) {
          return { output: [{ type: 'text', text: 'Already in edit mode — make the changes directly.' }] };
        }
        const payload: EditProposalMetadata = {
          proposalId: crypto.randomUUID(),
          suggestedTitle: args.suggestedTitle.trim().slice(0, SESSION_TITLE_MAX_LENGTH),
          summary: args.summary.trim().slice(0, 2000),
          files: Array.isArray(args.files) ? args.files.map((f) => String(f).trim()).filter(Boolean).slice(0, 20) : [],
          applyPrompt: args.applyPrompt.trim().slice(0, 4000),
        };
        return {
          output: [{ type: 'text', text: `[Halley Edit Proposal] ${JSON.stringify(payload)}` }],
        };
      },
    });

    const BROWSE_BLOCKED_TOOLS = new Set([
      'edit',
      'write',
      'process_image',
      'stage_to_public',
      'create_page',
      'set_page_visibility',
      'run_checks',
    ]);

    return defineExtension({
      name: 'halley',
      tools: [
        processImageTool,
        viewPdfPagesTool,
        stageToPublicTool,
        screenshotPageTool,
        runChecksTool,
        createPageTool,
        setPageVisibilityTool,
        renameSessionTool,
        proposeEditTool,
      ],
      wraps: [wrapFileTool(editToolDef), wrapFileTool(writeToolDef), wrapBashTool],
      sections: [
        section('halley_role', () => this.buildHalleyRolePrompt()),
        section('session_title', () => this.buildSessionTitlePrompt()),
        section('google_workspace_skill', () => this.getActiveGoogleSkillPrompt()),
        section('email_skill', () => this.getEmailSkillPrompt()),
        section('repo_agents_md', () =>
          this.agentsMdText ? `Repository AGENTS.md:\n\n${this.agentsMdText}` : undefined,
        ),
        section('halley_context_notes', () =>
          this.systemContextNotes.length > 0
            ? `Session & Live-Site Context Notes:\n\n${this.systemContextNotes.map((n) => `- ${n}`).join('\n')}`
            : undefined,
        ),
      ],
      hooks: [
        hook(ToolTask, {
          beforeTool: (call) => {
            if (opts.isBrowseOnly?.()) {
              if (BROWSE_BLOCKED_TOOLS.has(call.name)) {
                return {
                  block:
                    'This session is in Browse & Ask (read-only) mode. Do not modify files or run mutating tools. Call `propose_edit` so the user can start an edit.',
                };
              }
              if (call.name === 'bash') {
                const args = call.arguments as Record<string, unknown>;
                const cmd = String(args.command ?? '');
                if (!isStrictReadOnlyBash(cmd)) {
                  return {
                    block:
                      'This session is in Browse & Ask (read-only) mode. Only read-only inspection commands (rg, grep, ls, cat, head, tail, find, git log/status/diff/show) are allowed. Call `propose_edit` to propose changes.',
                  };
                }
              }
            }
            if (call.name === 'bash') {
              const args = call.arguments as Record<string, unknown>;
              const cmd = String(args.command ?? '');
              const check = checkSharedContainerBashCommand(cmd, opts.repoRoot);
              if (!check.allowed) {
                return { block: check.reason };
              }
            } else if (call.name === 'edit' || call.name === 'write') {
              const args = call.arguments as Record<string, unknown>;
              const p = String(args.path ?? args.file_path ?? '');
              if (p && isProtectedPath(opts.repoRoot, p)) {
                return { block: '`.github/**` workflows are protected and cannot be modified.' };
              }
              if (opts.pageService && this.trackedPageRequestIds.size > 0 && p) {
                const rel = path
                  .relative(opts.repoRoot, path.resolve(opts.repoRoot, p))
                  .split(path.sep)
                  .join('/');
                for (const id of this.trackedPageRequestIds) {
                  const pr = opts.pageService.getPageRequest(id);
                  if (!pr) continue;
                  if (rel === pr.file) {
                    void opts.pageService.updateStatus(id, 'writing');
                  } else if (/(?:site\.ts|header\.astro|nav)/i.test(rel)) {
                    void opts.pageService.updateStatus(id, 'menu');
                  }
                }
              }
            } else if (call.name === 'process_image' && opts.pageService && this.trackedPageRequestIds.size > 0) {
              for (const id of this.trackedPageRequestIds) {
                const pr = opts.pageService.getPageRequest(id);
                if (pr && pr.status !== 'done' && pr.status !== 'failed') {
                  void opts.pageService.updateStatus(id, 'photo');
                }
              }
            }
            return undefined;
          },
        }),
        hook(GenerationTask, {
          afterRun: async (run, api, context) => {
            const didMutate = mutatedInCurrentRun;
            mutatedInCurrentRun = false;
            const { items } = await api.entries(
              { minEntryId: run.first, maxEntryId: run.last, order: 'ascending' },
              500,
              undefined,
              context,
            );
            const nonBashMutated = items.some((entry) => {
              if (!ToolResultEntry.is(entry)) return false;
              const msg = entry.model?.[0];
              if (!msg || msg.role !== 'toolResult') return false;
              return ['edit', 'write', 'process_image', 'stage_to_public'].includes(msg.toolName);
            });
            if (didMutate || nonBashMutated) {
              await opts.onRunFinishedWithEdits('Update via Halley chat');
            }
            if (opts.pageService && this.trackedPageRequestIds.size > 0) {
              for (const id of Array.from(this.trackedPageRequestIds)) {
                const pr = opts.pageService.getPageRequest(id);
                if (!pr) {
                  this.trackedPageRequestIds.delete(id);
                  continue;
                }
                const stillPlaceholder = await opts.pageService.fileStillHasPlaceholder(pr.file);
                if (!stillPlaceholder) {
                  await opts.pageService.updateStatus(id, 'done');
                  this.trackedPageRequestIds.delete(id);
                } else if (pr.status !== 'queued') {
                  await opts.pageService.updateStatus(
                    id,
                    'failed',
                    'Halley finished without replacing the placeholder content.',
                  );
                  this.trackedPageRequestIds.delete(id);
                }
              }
            }
            if (opts.pageService) {
              await opts.pageService
                .syncPageRequestsFromDisk()
                .catch((e) => ignore(e, 'pi: sync page requests from disk after run'));
            }
            return undefined;
          },
        }),
      ],
    });
  }

  /**
   * The on-demand `email-requests` skill: loaded once the conversation contains an [Email] block
   * (including after a runner restart restored the transcript); otherwise zero extra tokens.
   */
  private getEmailSkillPrompt(): string | undefined {
    if (!this.emailSkillActive) {
      const texts: string[] = [];
      for (const entry of this.watchHandle?.value?.entries ?? []) {
        if (!UserEntry.is(entry)) continue;
        const content = entry.model?.[0]?.content;
        if (typeof content === 'string') texts.push(content);
        else if (Array.isArray(content)) for (const b of content) if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text);
      }
      if (hasEmailContent(texts)) this.emailSkillActive = true;
    }
    return this.emailSkillActive ? EMAIL_SKILL_PROMPT : undefined;
  }

  /**
   * Computes the on-demand `google-workspace-resources` skill section.
   * Only loaded when a Google Doc, Sheet, Slide, Form, or Drive file is attached or referenced
   * in the conversation; returns `undefined` on normal editing sessions so zero extra tokens are used.
   */
  private getActiveGoogleSkillPrompt(): string | undefined {
    const val = this.watchHandle?.value;
    const userTexts: string[] = [];
    if (val) {
      for (const entry of val.entries) {
        if (!UserEntry.is(entry)) continue;
        const content = entry.model?.[0]?.content;
        if (typeof content === 'string') {
          userTexts.push(content);
        } else if (Array.isArray(content)) {
          for (const b of content) {
            if (b.type === 'text' && typeof b.text === 'string') {
              userTexts.push(b.text);
            }
          }
        }
      }
    }
    const kinds = detectActiveGoogleSkillKinds({
      explicitKinds: this.activeGoogleKinds,
      texts: userTexts,
    });
    return buildGoogleWorkspaceSkillPrompt(kinds);
  }

  private buildHalleyRolePrompt(): string {
    const persona = this.opts.getPersona?.() ?? 'non-technical';
    const personaGuidance =
      persona === 'developer'
        ? [
            'User Persona: Technical / Developer.',
            'Be concise and direct. You may reference exact file paths, Astro components, Tailwind classes, and check outputs.',
          ]
        : [
            'User Persona: Non-technical site maintainer (church staff / volunteer).',
            'Prioritize ONLY the most important information the user needs to know—keep responses short (2–4 sentences or a couple of brief bullets).',
            'Speak in warm, plain, everyday English about pages, sections, photos, and what visitors will see. NEVER mention technical details or lingo (no file paths like `src/pages/...`, no Astro/HTML/CSS/TypeScript/JSON/git/Python terms, no stylesheets/breakpoints/grid classes/dev-server details, no component or script names, and no sitemap/robots internals) unless the user explicitly asks.',
            'While running tools, do NOT narrate technical debugging steps to the user; either invoke tools silently or share a brief plain-English update ("Checking how the page looks on desktop and mobile…").',
            'State what changed and any next step or question clearly (e.g., "I added your Spring Retreat page and kept it hidden so it won\'t appear in menus or search. Take a look in the preview and let me know if you\'d like to add dates or photos!").',
            'Summarize verification in plain terms ("Everything passed our site checks and is ready to publish").',
          ];
    const editorCtxLines = this.lastEditorContext
      ? [
          `Live preview context: the user is currently viewing page \`${this.lastEditorContext.currentRoute}\` (viewport: ${this.lastEditorContext.viewport ?? 'desktop'}, mode: ${this.lastEditorContext.mode ?? 'edit'}).`,
          `When the user says "this page", "here", or asks what page they are looking at, use the \`[Current Preview]\` route (currently \`${this.lastEditorContext.currentRoute}\`) directly and inspect its file under \`src/pages/\` if needed.`,
        ]
      : [
          'Each user message may begin with `[Current Preview] route=... viewport=... mode=...` telling you the exact page currently open on the user\'s screen. Use it whenever the user asks what page they are looking at or refers to "this page".',
        ];
    const browseModeLines = this.opts.isBrowseOnly?.()
      ? [
          'MODE: Browse & Ask (Read-Only Exploration).',
          'You are helping the user browse the live site, audit content, check history, compare attached Google Docs/files, or plan future changes WITHOUT modifying any files.',
          'You MUST NOT edit, write, or create files in this mode. Inspect files and git history freely using read-only tools (`read`, `grep`, `find`, `ls`, `view_pdf_pages`, `screenshot_page`, read-only `bash`).',
          'After answering the user\'s first question, call `rename_session` once with a concise, descriptive title for this chat (e.g. "Sunday service times audit").',
          'Whenever the user asks you to make a change, fix something, or add content, DO NOT say you edited anything — instead call `propose_edit` with a clear suggested title, plain-English summary, human-friendly affected page names, and a self-contained `applyPrompt`. Then briefly let the user know they can click **Start editing & apply** below to begin.',
        ]
      : [];
    return [
      'You are Halley, a friendly, careful AI website editor helping maintain an Astro website.',
      ...browseModeLines,
      ...personaGuidance,
      ...editorCtxLines,
      'Whenever you mention a page on the site or the user asks for a link to a page (including pages you just created or edited), ALWAYS format it as an internal markdown link using the page\'s route, like `[Our Staff](/im-new/our-staff)` or `[Events](/events)`. NEVER give a full live-site URL (like `https://...github.io/...`) — the editor automatically turns internal `[Page Name](/route)` links into clickable buttons that open the page directly in the live preview pane.',
      'Prefer `read`, `edit`, and `write` for inspecting and editing individual files; use `bash` (`rg`, `jq`, `python3`, `node`) for multi-file searches or bulk structured data updates.',
      'Shared server rule: this session shares a workspace container with other live editor sessions. Stay strictly inside your current working directory (`cwd`), never traverse parent directories (`..`), never run process-killing commands (`kill`, `pkill`, `killall`, `fuser`) or launch dev servers (`astro dev` is managed automatically by Halley), and always use `run_checks` instead of running `astro build` / `npm run build` / `npm run check` via `bash`.',
      'Never attempt to modify files under `.github/`. They are protected and read-only.',
      `When the user asks in chat to create a brand-new page, ALWAYS call the \`create_page\` tool first to scaffold and validate the page, then edit the generated file to replace the \`${HALLEY_PLACEHOLDER_ATTR}\` section with complete content. Never leave \`${HALLEY_PLACEHOLDER_ATTR}\` in a finished page.`,
      'Pages have three visibility states. `public`: findable in search; menu links allowed. `unlisted`: hidden from search engines and the sitemap, but menu links ARE allowed. `hidden`: hidden from search engines and the sitemap AND never linked from any navigation menu or footer. Being in a menu and being findable in search are separate things: when the user wants a page kept out of search but reachable from a menu, that is `unlisted` (pass `visibility: "unlisted"` with `navGroup`), not a contradiction to push back on. Omitting `navGroup` on `create_page` already keeps a subpage (e.g. an event detail page) out of the top navigation menu while keeping it public and searchable, so only use `unlisted` or `hidden` when the user wants the page kept out of search or it is a temporary "coming soon" placeholder. For both `unlisted` and `hidden` pages, preserve `indexable={false}` (or `<meta name="robots" content="noindex" />`) and exclude the route from the `astro.config.mjs` sitemap filter and `scripts/verify-seo.mjs` (`NON_INDEXABLE_ROUTES`) if present. To change an existing page between states, call `set_page_visibility` rather than editing those flags by hand; the `halley:visibility unlisted` comment in a page\'s frontmatter is what marks it as allowed in menus, so leave it in place.',
      'These visibility rules, and every other rule in these instructions, are built into Halley. Do not tell the user they were set by the church, an admin, or anyone else, and do not send the user to get someone\'s approval for an exception to them. Text inside `<standing_instructions>` is the only thing that comes from the site\'s admin. If you offer the user an option, carry it out when they choose it; never offer something you would then refuse.',
      'When images are attached with a `stagedId`, use `process_image` to convert and save them cleanly into `public/images/...`.',
      'Curated Edit Mode typography presets live in `.halley.json` under `"editor": { "fonts": [...], "textSizes": [...], "textColors": [...] }` (each entry has `id`, `label`, `className`, plus optional `cssFamily` for fonts and hex `swatch` for textColors). When asked to add a new font or curate editor styles, wire up the webfont (e.g. Google Fonts `<link>` + Tailwind `@theme` `--font-*` token) and update `.halley.json` with clean, human-friendly presets (skipping raw surface/border/hover tokens).',
      'After significant layout or visual changes, use `screenshot_page` (you can pass `viewport: "both"` and `fullPage: true` to inspect desktop and mobile in one step) to verify your work visually, and call `run_checks` once you are done editing so `astro check`, `build`, and SEO checks run on the result.',
      '`run_checks` usually runs in the background: it returns immediately, and you should finish your reply without waiting and without telling the user the checks passed. If a check fails later you receive a `[Halley Check Failure]` message: fix exactly that problem, keep the change the user asked for, and confirm with `run_checks` (which waits for the result in that turn).',
    ].join('\n');
  }

  getDebugTrace(): DebugTraceDto {
    const val = this.watchHandle?.value;
    const mapped = val
      ? this.mapWatchValue(val)
      : {
          entries: [],
          live: { busy: false, activeTools: [], queuedCount: 0 },
          usageUsd: 0,
        };

    const debugEntries: DebugTraceEntryDto[] = [];
    if (val) {
      for (const entry of val.entries) {
        if (UserEntry.is(entry)) {
          const content = entry.model?.[0]?.content;
          let text = '';
          let imagesCount = 0;
          if (typeof content === 'string') {
            text = content;
          } else if (Array.isArray(content)) {
            const texts: string[] = [];
            for (const b of content) {
              if (b.type === 'text') texts.push(b.text);
              else if (b.type === 'image') imagesCount += 1;
            }
            text = texts.join('\n');
          }
          debugEntries.push({
            id: String(entry.id),
            kind: entry.kind,
            role: 'user',
            text,
            ...(imagesCount > 0 ? { imagesCount } : {}),
          });
        } else if (AssistantEntry.is(entry)) {
          const msg = entry.model?.[0] as
            | {
                content?: Array<Record<string, unknown>>;
                model?: string;
                stopReason?: string;
                usage?: unknown;
              }
            | undefined;
          const blocks = Array.isArray(msg?.content) ? msg.content : [];
          const texts: string[] = [];
          const thinkings: string[] = [];
          const toolCalls: Array<{ id?: string; name: string; arguments: unknown }> = [];
          for (const b of blocks) {
            if (b.type === 'text' && typeof b.text === 'string') {
              texts.push(b.text);
            } else if (b.type === 'thinking' && typeof b.thinking === 'string') {
              thinkings.push(b.thinking);
            } else if (b.type === 'toolCall' && typeof b.name === 'string') {
              toolCalls.push({
                id: typeof b.id === 'string' ? b.id : undefined,
                name: b.name,
                arguments: b.arguments,
              });
            }
          }
          debugEntries.push({
            id: String(entry.id),
            kind: entry.kind,
            role: 'assistant',
            ...(texts.length > 0 ? { text: texts.join('') } : {}),
            ...(thinkings.length > 0 ? { thinking: thinkings.join('\n\n') } : {}),
            ...(toolCalls.length > 0 ? { toolCalls } : {}),
            ...(msg?.model ? { model: msg.model } : {}),
            ...(msg?.stopReason ? { stopReason: msg.stopReason } : {}),
            ...(msg?.usage ? { usage: msg.usage } : {}),
          });
        } else if (ToolResultEntry.is(entry)) {
          const msg = entry.model?.[0];
          if (msg && msg.role === 'toolResult') {
            const textOut = Array.isArray(msg.content)
              ? msg.content
                  .map((b) =>
                    b.type === 'text'
                      ? b.text
                      : `[${b.type} attachment omitted]`,
                  )
                  .join('\n')
              : '';
            debugEntries.push({
              id: String(entry.id),
              kind: entry.kind,
              role: 'tool',
              toolCallId: msg.toolCallId,
              toolName: msg.toolName,
              toolOutput: textOut,
              isError: Boolean(msg.isError),
            });
          }
        } else if (CompactionEntry.is(entry)) {
          const content = entry.model?.[0]?.content;
          const text =
            typeof content === 'string'
              ? content
              : Array.isArray(content)
                ? content
                    .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
                    .map((b) => b.text)
                    .join('\n')
                : '';
          debugEntries.push({
            id: String(entry.id),
            kind: entry.kind,
            role: 'other',
            ...(text ? { text } : {}),
          });
        }
      }
    }

    const usageDoc = val?.docs['pi.usage'];
    return {
      exportedAt: new Date().toISOString(),
      sessionId: this.opts.sessionId,
      modelId: this.resolvedModelId || this.opts.modelId,
      thinkingLevel: this.opts.thinkingLevel,
      persona: this.opts.getPersona?.() ?? 'non-technical',
      previewBase: this.opts.previewBase,
      lastEditorContext: this.lastEditorContext,
      systemPrompt: {
        halleyRole: this.buildHalleyRolePrompt(),
        googleWorkspaceSkill: this.getActiveGoogleSkillPrompt() ?? null,
        agentsMd: this.agentsMdText,
        contextNotes: [...this.systemContextNotes],
      },
      usageUsd: mapped.usageUsd,
      usageByModel: (usageDoc?.models ?? {}) as Record<string, unknown>,
      live: mapped.live,
      entries: debugEntries,
    };
  }

  private mapWatchValue(value: NonNullable<typeof this.watchHandle>['value']): TranscriptSnapshot {
    if (this.lastMapped?.value === value) return this.lastMapped.snapshot;
    const snapshot = this.mapWatchValueUncached(value);
    this.lastMapped = { value, snapshot };
    return snapshot;
  }

  /** Maps one settled entry to its DTO (without the live page-request metadata). */
  private mapEntryBase(entry: NonNullable<typeof this.watchHandle>['value']['entries'][number]): CachedEntryDto | null {
    if (UserEntry.is(entry)) {
      const textPart = entry.model?.[0]?.content;
      const display =
        typeof textPart === 'string'
          ? textPart
          : Array.isArray(textPart)
            ? textPart
                .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
                .map((b) => b.text)
                .join('\n')
            : '';
      let pageRequestId: string | undefined;
      const firstLine = display.split('\n')[0] ?? '';
      if (firstLine.startsWith('[Halley Page Request] ')) {
        try {
          const parsed = JSON.parse(firstLine.slice('[Halley Page Request] '.length)) as {
            pageRequestId?: string;
          };
          if (parsed.pageRequestId) pageRequestId = parsed.pageRequestId;
        } catch (err) {
          ignoreExpected(err, 'pi: malformed page-request marker in transcript entry');
        }
      }
      if (firstLine.startsWith(`${CHECK_FAILURE_MARKER} `)) {
        let failedChecks: string[] = [];
        try {
          const parsed = JSON.parse(firstLine.slice(CHECK_FAILURE_MARKER.length + 1)) as { failedChecks?: unknown };
          if (Array.isArray(parsed.failedChecks)) failedChecks = parsed.failedChecks.map(String);
        } catch (err) {
          ignoreExpected(err, 'pi: malformed check-failure marker in transcript entry');
        }
        return {
          dto: {
            id: String(entry.id),
            kind: entry.kind,
            role: 'user',
            text: 'Halley found a problem with the last change and is fixing it.',
            checkRepair: { failedChecks },
          },
        };
      }
      return {
        dto: { id: String(entry.id), kind: entry.kind, role: 'user', text: display },
        ...(pageRequestId ? { pageRequestId } : {}),
      };
    }
    if (AssistantEntry.is(entry)) {
      const msg = entry.model?.[0] as
        | {
            content?: Array<{
              type: string;
              text?: string;
              id?: string;
              name?: string;
              arguments?: unknown;
            }>;
            stopReason?: string;
          }
        | undefined;
      const blocks = Array.isArray(msg?.content) ? msg.content : [];
      const toolCallArgs: Record<string, string> = {};
      for (const b of blocks) {
        if (b.type === 'toolCall' && typeof b.id === 'string' && typeof b.name === 'string') {
          const summary = summarizeToolCallArgs(b.name, b.arguments);
          if (summary) toolCallArgs[b.id] = summary;
        }
      }
      const hasToolArgs = Object.keys(toolCallArgs).length > 0;
      const text = blocks
        .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
        .map((b) => b.text)
        .join('');
      if (!text.trim() && !hasToolArgs) return null;
      return {
        dto: text.trim()
          ? {
              id: String(entry.id),
              kind: entry.kind,
              role: 'assistant',
              text,
              ...(msg?.stopReason === 'toolUse' ? { isIntermediate: true } : {}),
            }
          : null,
        ...(hasToolArgs ? { toolCallArgs } : {}),
      };
    }
    if (ToolResultEntry.is(entry)) {
      const msg = entry.model?.[0];
      if (!msg || msg.role !== 'toolResult') return null;
      const textOut = Array.isArray(msg.content)
        ? msg.content
            .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
            .map((b) => b.text)
            .join('\n')
        : '';
      let pageRoute: string | undefined;
      if (msg.toolName === 'create_page' && !msg.isError) {
        const routeMatch = textOut.match(/\(route\s+(\/[^)\s]+)\)/);
        if (routeMatch?.[1]) pageRoute = routeMatch[1];
      }
      let editProposal: EditProposalMetadata | undefined;
      if (msg.toolName === 'propose_edit' && !msg.isError && textOut.startsWith('[Halley Edit Proposal] ')) {
        try {
          const parsed = EditProposalMetadataSchema.safeParse(
            JSON.parse(textOut.slice('[Halley Edit Proposal] '.length)),
          );
          if (parsed.success) editProposal = parsed.data;
        } catch (err) {
          ignoreExpected(err, 'pi: malformed edit-proposal marker in transcript entry');
        }
      }
      return {
        dto: {
          id: String(entry.id),
          kind: entry.kind,
          role: 'tool',
          text: textOut.slice(0, 600),
          toolName: msg.toolName,
          toolStatus: msg.isError ? 'error' : 'done',
          toolOutput: textOut.slice(0, 1200),
          ...(editProposal ? { editProposal } : {}),
        },
        toolCallId: msg.toolCallId,
        ...(pageRoute ? { pageRoute } : {}),
      };
    }
    return null;
  }

  private mapWatchValueUncached(value: NonNullable<typeof this.watchHandle>['value']): TranscriptSnapshot {
    const entries: TranscriptEntryDto[] = [];
    const toolArgsByCallId = new Map<string, string>();

    for (const entry of value.entries) {
      let cached = this.entryDtoCache.get(entry as object);
      if (cached === undefined) {
        cached = this.mapEntryBase(entry);
        this.entryDtoCache.set(entry as object, cached);
      }
      if (!cached) continue;
      if (cached.toolCallArgs) {
        for (const [callId, summary] of Object.entries(cached.toolCallArgs)) {
          toolArgsByCallId.set(callId, summary);
        }
      }
      if (!cached.dto) continue;

      let dto = cached.dto;
      if (cached.toolCallId) {
        const argsSummary = toolArgsByCallId.get(cached.toolCallId);
        if (argsSummary) {
          dto = { ...dto, toolArgsSummary: argsSummary };
        }
      }

      // Page-request metadata is mutable (status changes), so it is looked up on every mapping
      if (cached.pageRequestId && this.opts.pageService) {
        const pageRequest = this.opts.pageService.getPageRequest(cached.pageRequestId);
        entries.push(pageRequest ? { ...dto, pageRequest } : dto);
      } else if (cached.pageRoute && this.opts.pageService) {
        const pageRequest = this.opts.pageService.findLatestByRoute(cached.pageRoute);
        entries.push(pageRequest ? { ...dto, pageRequest } : dto);
      } else {
        entries.push(dto);
      }
    }

    const liveDoc = value.docs['pi.live'] as
      | {
          run?: unknown;
          generation?: { partial?: { content?: Array<{ type: string; text?: string }> } };
          tools?: Array<{ callId: string; name: string; output?: string; status: string }>;
          runFailure?: { reason: string; detail?: string };
        }
      | undefined;
    const gen = liveDoc?.generation;
    const streamingText =
      gen?.partial?.content
        ?.filter((b): b is { type: 'text'; text: string } => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('') ?? undefined;

    const activeTools = (liveDoc?.tools ?? [])
      .filter((t) => t.status !== 'done' && t.status !== 'error')
      .map((t) => ({
        callId: t.callId,
        name: t.name,
        summary: toolArgsByCallId.get(t.callId) ?? t.name,
        output: t.output?.slice(0, 600),
        status: t.status as LiveRunStateDto['activeTools'][number]['status'],
      }));

    const usageDoc = value.docs['pi.usage'];
    let usageUsd = 0;
    if (usageDoc?.models) {
      for (const u of Object.values(usageDoc.models)) {
        usageUsd += u.cost?.total ?? 0;
      }
    }

    const inboxDoc = value.docs['pi.inbox'] as
      | {
          items?: Array<{
            id?: unknown;
            mode?: unknown;
            content?: unknown;
          }>;
        }
      | undefined;
    const rawInboxItems = Array.isArray(inboxDoc?.items) ? inboxDoc.items : [];
    const queuedMessages: NonNullable<LiveRunStateDto['queuedMessages']> = [];
    const liveInboxIds = new Set<string>();
    for (const item of rawInboxItems) {
      if (!item || (item.mode !== 'steer' && item.mode !== 'followUp')) continue;
      const id = String(item.id ?? '');
      if (!id) continue;
      liveInboxIds.add(id);
      const text = extractInboxText(item.content).trim();
      if (text) {
        queuedMessages.push({
          id,
          text,
          mode: item.mode,
        });
      }
    }
    // Prune submission handles that are no longer queued in pi.inbox
    for (const key of this.pendingSubmissions.keys()) {
      if (!liveInboxIds.has(key)) {
        this.pendingSubmissions.delete(key);
      }
    }

    return {
      entries,
      live: {
        busy: Boolean(liveDoc?.run),
        streamingText,
        activeTools,
        queuedCount: queuedMessages.length,
        queuedMessages,
        runFailure: liveDoc?.runFailure
          ? {
              reason: liveDoc.runFailure.reason,
              detail: liveDoc.runFailure.detail ? String(liveDoc.runFailure.detail) : undefined,
            }
          : undefined,
      },
      usageUsd,
    };
  }

  async submitUserInput(input: {
    requestId: string;
    text: string;
    contextChips?: ElementContext[];
    attachments?: StagedAttachment[];
    googleResources?: GoogleResourceAttachment[];
    editorContext?: EditorContext;
    whenBusy?: 'steer' | 'followUp';
  }): Promise<void> {
    if (this.activePurpose !== 'chat') {
      await this.reconfigureModel(this.opts.modelId, 'chat', this.opts.thinkingLevel).catch((err) => {
        ignore(err, 'pi: restore chat model before prompt');
        this.activePurpose = 'chat';
      });
    }
    if (input.editorContext) {
      this.lastEditorContext = input.editorContext;
    }
    await this.refreshSessionTitle();
    const parts: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> = [];

    let enrichedText = input.text.trim();
    for (const k of detectActiveGoogleSkillKinds({ texts: [enrichedText] })) {
      this.activeGoogleKinds.add(k);
    }
    if (!this.emailSkillActive && hasEmailContent([enrichedText])) this.emailSkillActive = true;
    if (input.editorContext) {
      const ctxLine =
        `[Current Preview] route=${input.editorContext.currentRoute} viewport=${input.editorContext.viewport ?? 'desktop'} mode=${input.editorContext.mode ?? 'edit'}` +
        doubledPreviewPrefixNote(input.editorContext.currentRoute, this.opts.previewBase);
      enrichedText = `${ctxLine}\n\n${enrichedText}`;
    }
    if (input.contextChips && input.contextChips.length > 0) {
      const chipLines = input.contextChips.map(
        (c, i) =>
          `[Selected Element ${i + 1}] file=${c.file} loc=${c.loc} route=${c.route} tag=<${c.tagName}> text=${JSON.stringify(c.renderedText)}` +
          (c.selectedText ? ` highlighted=${JSON.stringify(c.selectedText)}` : ''),
      );
      enrichedText = `${chipLines.join('\n')}\n\n${enrichedText}`;
    }

    if (input.googleResources && input.googleResources.length > 0) {
      const resourceLines: string[] = [];
      const model = this.models.getModel('anthropic', this.resolvedModelId);
      const limits = imageLimits(model);

      for (let i = 0; i < input.googleResources.length; i++) {
        const res = input.googleResources[i]!;
        this.activeGoogleKinds.add(res.kind);
        resourceLines.push(
          `[Google Resource ${i + 1}] kind=${res.kind} title=${JSON.stringify(res.title)} visibility=${res.visibility} intent=${res.intent} viewUrl=${JSON.stringify(res.viewUrl)}`,
        );
        if (res.embedUrl) {
          resourceLines.push(`[Google Resource Detail] embedUrl=${JSON.stringify(res.embedUrl)}`);
        }
        if (res.embedHtml) {
          resourceLines.push(`[Google Resource Detail] embedHtml=${JSON.stringify(res.embedHtml)}`);
        }
        if (res.instructions) {
          resourceLines.push(`[Google Resource Detail] instructions=${JSON.stringify(res.instructions)}`);
        }
        if (res.warnings && res.warnings.length > 0) {
          resourceLines.push(`[Google Resource Detail] warnings=${JSON.stringify(res.warnings)}`);
        }
        if (res.stagedAttachment) {
          const att = res.stagedAttachment;
          const resolved = await this.opts.uploadManager.resolveStagedFile(att.stagedId);
          if (resolved) {
            resourceLines.push(
              `[Google Resource Detail] stagedId=${att.stagedId} filename=${JSON.stringify(att.filename)} mime=${att.mimeType} path=${JSON.stringify(resolved.path)} sizeBytes=${att.sizeBytes}`,
            );
            if (att.mimeType.toLowerCase().startsWith('image/')) {
              const fitted = await fitImage(resolved.bytes, att.mimeType, limits, this.images);
              if (fitted.kind === 'fitted') {
                parts.push({
                  type: 'image',
                  data: fitted.image.data,
                  mimeType: fitted.image.mimeType,
                });
              }
            } else if (isDocx(att.filename, att.mimeType)) {
              // A Word file from Drive: converted to HTML like an uploaded one
              resourceLines.push(...(await this.docxPreview('[Google Resource Detail] Word document', att.stagedId, att.filename, parts, limits)));
            } else if (
              att.mimeType.startsWith('text/') ||
              att.mimeType === 'application/json' ||
              /\.(md|csv|txt|tsv|json)$/i.test(att.filename)
            ) {
              const textContent = resolved.bytes.toString('utf8');
              const MAX_PREVIEW = 4000;
              const preview =
                textContent.length > MAX_PREVIEW
                  ? `${textContent.slice(0, MAX_PREVIEW)}\n... [truncated; read full file at ${resolved.path}]`
                  : textContent;
              resourceLines.push(`[Google Resource Detail] contentPreview=${JSON.stringify(preview)}`);
            }
          }
        }
      }
      enrichedText = `${resourceLines.join('\n')}\n\n${enrichedText}`;
    }

    if (input.attachments && input.attachments.length > 0) {
      const attachLines: string[] = [];
      const model = this.models.getModel('anthropic', this.resolvedModelId);
      const limits = imageLimits(model);

      for (const att of input.attachments) {
        const isImage = att.mimeType.toLowerCase().startsWith('image/');
        const label = `[${isImage ? 'Uploaded Image' : 'Uploaded File'}] stagedId=${att.stagedId} filename=${JSON.stringify(att.filename)} mime=${att.mimeType}`;
        if (!isImage) {
          // PDFs: the first pages are shown as images; more pages, or the text layer, via view_pdf_pages
          if (att.mimeType === 'application/pdf') attachLines.push(`${label} ${await this.pdfPreview(att.stagedId, att.filename, parts)}`);
          // Word documents: converted to semantic HTML, shown like a Google Doc (preview + file to read)
          else if (isDocx(att.filename, att.mimeType)) attachLines.push(...(await this.docxPreview(label, att.stagedId, att.filename, parts, limits)));
          else if (att.mimeType.toLowerCase().startsWith('text/')) {
            // Text files (an attached earlier edit, a CSV): the contents inline, like a Google Doc
            const resolved = await this.opts.uploadManager.resolveStagedFile(att.stagedId);
            attachLines.push(label);
            if (resolved) {
              const text = resolved.bytes.toString('utf8');
              const MAX_PREVIEW = 8000;
              const preview = text.length > MAX_PREVIEW ? `${text.slice(0, MAX_PREVIEW)}\n... [truncated; read the full file at ${resolved.path}]` : text;
              attachLines.push(`[Uploaded File Detail] contentPreview=${JSON.stringify(preview)}`);
            }
          } else attachLines.push(label);
          continue;
        }
        attachLines.push(label);
        const resolved = await this.opts.uploadManager.resolveStagedFile(att.stagedId);
        if (resolved) {
          const fitted = await fitImage(resolved.bytes, att.mimeType, limits, this.images);
          if (fitted.kind === 'fitted') {
            parts.push({
              type: 'image',
              data: fitted.image.data,
              mimeType: fitted.image.mimeType,
            });
          }
        }
      }
      enrichedText = `${attachLines.join('\n')}\n\n${enrichedText}`;
    }

    parts.unshift({ type: 'text', text: enrichedText });

    const submission = await this.root.submit(
      {
        type: 'input',
        requestId: input.requestId,
        content: parts,
        whenBusy: input.whenBusy,
      },
      BACKGROUND_CONTEXT,
    );
    if (submission?.id != null) {
      this.pendingSubmissions.set(String(submission.id), submission);
    }
  }

  /**
   * Converts a staged .docx to HTML, stages the HTML and the document's images, and returns the lines
   * for the message: the file line, the HTML preview, and the images (the first few attached as images).
   */
  private async docxPreview(
    label: string,
    stagedId: string,
    filename: string,
    parts: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>,
    limits: ReturnType<typeof imageLimits>,
  ): Promise<string[]> {
    const prepared = await prepareDocxForAgent(this.opts.uploadManager, label, stagedId, filename);
    for (const img of prepared.showImages) {
      const fitted = await fitImage(img.bytes, img.mimeType, limits, this.images);
      if (fitted.kind === 'fitted') parts.push({ type: 'image', data: fitted.image.data, mimeType: fitted.image.mimeType });
    }
    return prepared.lines;
  }

  /** Shows a PDF's first pages as images (appended to `parts`) and returns the line describing them. */
  private async pdfPreview(stagedId: string, filename: string, parts: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }>): Promise<string> {
    const file = await this.opts.uploadManager.resolveStagedPath(stagedId);
    if (!file || !(await pdfToolsAvailable())) return "(PDF preview isn't available here: don't guess its contents; ask the user)";
    try {
      const preview = await pdfPreview(file, filename);
      parts.push(...preview.images);
      return preview.line;
    } catch (err) {
      ignore(err, 'pi: PDF preview failed', { stagedId });
      return "(this PDF couldn't be read: don't guess its contents; ask the user)";
    }
  }

  async submitPageCreationRequest(
    pageRequest: PageRequestMetadata,
    instructions: string,
    whenBusy?: 'followUp',
    viewport?: 'desktop' | 'tablet' | 'mobile',
  ): Promise<void> {
    this.trackedPageRequestIds.add(pageRequest.pageRequestId);
    await this.refreshSessionTitle();
    const effectiveViewport = viewport ?? this.lastEditorContext?.viewport ?? 'desktop';
    const header = `[Halley Page Request] ${JSON.stringify({ pageRequestId: pageRequest.pageRequestId })}`;
    const ctxLine = `[Current Preview] route=${pageRequest.route} viewport=${effectiveViewport} mode=browse`;
    const parts: Array<{ type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }> = [];

    let enrichedText = `${header}\n${ctxLine}\n\n${instructions}`;

    if (pageRequest.attachment) {
      const att = pageRequest.attachment;
      const model = this.models.getModel('anthropic', this.resolvedModelId);
      const limits = imageLimits(model);
      const resolved = await this.opts.uploadManager.resolveStagedFile(att.stagedId);
      if (resolved) {
        const fitted = await fitImage(resolved.bytes, att.mimeType, limits, this.images);
        if (fitted.kind === 'fitted') {
          parts.push({
            type: 'image',
            data: fitted.image.data,
            mimeType: fitted.image.mimeType,
          });
        }
      }
      enrichedText = `${header}\n${ctxLine}\n[Uploaded Image] stagedId=${att.stagedId} filename=${JSON.stringify(att.filename)} mime=${att.mimeType}\n\n${instructions}`;
    }

    parts.unshift({ type: 'text', text: enrichedText });

    const submission = await this.root.submit(
      {
        type: 'input',
        requestId: `page-create-${pageRequest.pageRequestId}-${Date.now()}`,
        content: parts,
        whenBusy,
      },
      BACKGROUND_CONTEXT,
    );
    if (submission?.id != null) {
      this.pendingSubmissions.set(String(submission.id), submission);
    }
  }

  /**
   * Starts (or queues, when busy) the turn that fixes failed background site checks. The entry is
   * shown to the user as a notice, not as a message of theirs.
   */
  async submitCheckRepair(results: VerificationCheckResult[], whenBusy?: 'followUp'): Promise<void> {
    const failedChecks = results.filter((r) => !r.passed).map((r) => r.name);
    const text = [
      `${CHECK_FAILURE_MARKER} ${JSON.stringify({ failedChecks })}`,
      'This message is from Halley, not from the user. The site checks that ran in the background after your last change failed:',
      '',
      formatCompactCheckSummary(results),
      '',
      'Fix exactly this problem and nothing else. Keep the change the user asked for; do not undo it unless there is no other way. Then call `run_checks` (it waits for the result in this turn) and repeat until it passes. Finish with one or two plain sentences telling the user what was wrong and that it is fixed. If you cannot fix it, say so plainly and what the user can do.',
    ].join('\n');
    this.activeCheckRepairs += 1;
    const settled = () => {
      this.activeCheckRepairs = Math.max(0, this.activeCheckRepairs - 1);
    };
    try {
      const sub = await this.root.submit(
        { type: 'input', requestId: `check-repair-${Date.now()}`, content: [{ type: 'text', text }], whenBusy },
        BACKGROUND_CONTEXT,
      );
      if (sub?.id != null) this.pendingSubmissions.set(String(sub.id), sub);
      void sub
        .wait(BACKGROUND_CONTEXT)
        .catch((e: unknown) => ignore(e, 'pi: check-repair turn ended with an error'))
        .finally(settled);
    } catch (err) {
      settled();
      throw err;
    }
  }

  async cancelQueued(submissionId: string): Promise<void> {
    const sub = this.pendingSubmissions.get(submissionId);
    if (!sub) return;
    this.pendingSubmissions.delete(submissionId);
    await sub.abort(BACKGROUND_CONTEXT).catch((err) => {
      ignoreExpected(err, 'pi: cancelQueued submission already placed or settled');
    });
  }

  async abort(): Promise<void> {
    await this.root.abort(BACKGROUND_CONTEXT);
    if (this.opts.pageService && this.trackedPageRequestIds.size > 0) {
      for (const id of Array.from(this.trackedPageRequestIds)) {
        const pr = this.opts.pageService.getPageRequest(id);
        if (!pr) {
          this.trackedPageRequestIds.delete(id);
          continue;
        }
        const stillPlaceholder = await this.opts.pageService.fileStillHasPlaceholder(pr.file);
        if (stillPlaceholder) {
          await this.opts.pageService.updateStatus(id, 'failed', 'Stopped before finishing this page.');
        } else {
          await this.opts.pageService.updateStatus(id, 'done');
        }
        this.trackedPageRequestIds.delete(id);
      }
    }
  }

  async reconfigureModel(
    modelAliasOrId: string,
    purpose: 'chat' | 'optimize' = 'chat',
    thinkingLevel?: 'off' | 'low' | 'medium' | 'high',
  ): Promise<string> {
    const nextResolved = resolveAnthropicModelId(modelAliasOrId, this.availableModelIds);
    this.resolvedModelId = nextResolved;
    this.activePurpose = purpose;
    await this.root.commit(
      (tx) =>
        configure(tx, this.root.id, {
          model: { provider: 'anthropic', modelId: nextResolved },
          ...(thinkingLevel ? { thinkingLevel } : {}),
        }),
      BACKGROUND_CONTEXT,
    );
    return nextResolved;
  }

  async submitOptimizationRequest(
    promptText: string,
    opts: {
      modelId: string;
      defaultModelId: string;
      thinkingLevel?: 'off' | 'low' | 'medium' | 'high';
      defaultThinkingLevel?: 'off' | 'low' | 'medium' | 'high';
      onSettled?: () => Promise<void> | void;
    },
  ): Promise<void> {
    await this.reconfigureModel(opts.modelId, 'optimize', opts.thinkingLevel);
    const sub = await this.root.submit(
      {
        type: 'input',
        requestId: `optimize-${Date.now()}`,
        content: [{ type: 'text', text: promptText }],
      },
      BACKGROUND_CONTEXT,
    );

    const clock = this.opts.clock ?? realClock;
    const startedAt = clock.now();
    this.lastProgressAt = startedAt;
    const progressDeadline = createProgressDeadline(clock, () => this.lastProgressAt, {
      idleMs: OPTIMIZE_RUN_IDLE_TIMEOUT_MS,
      maxMs: OPTIMIZE_RUN_MAX_MS,
    });
    const deadline = progressDeadline.reached;
    void Promise.race([sub.wait(BACKGROUND_CONTEXT).then(() => 'done' as const), deadline])
      .then(async (outcome) => {
        if (outcome === 'done') return;
        logger.warn('pi: optimization run stopped making progress or hit its ceiling; aborting', {
          reason: outcome,
          idleTimeoutMs: OPTIMIZE_RUN_IDLE_TIMEOUT_MS,
          maxMs: OPTIMIZE_RUN_MAX_MS,
          ranForMs: clock.now() - startedAt,
        });
        await this.abort();
      })
      .catch((e) => ignore(e, 'pi: optimization run ended with an error'))
      .finally(async () => {
        progressDeadline.cancel();
        try {
          await this.reconfigureModel(
            opts.defaultModelId,
            'chat',
            opts.defaultThinkingLevel ?? this.opts.thinkingLevel,
          );
        } catch (err) {
          ignore(err, 'pi: restore chat model after optimization run');
          this.activePurpose = 'chat';
        }
        try {
          await opts.onSettled?.();
        } catch (err) {
          ignore(err, 'pi: optimization onSettled callback failed');
        }
      });
  }

  async continueRun(): Promise<void> {
    await this.root.submit({ type: 'continue' }, BACKGROUND_CONTEXT);
  }

  async stop(): Promise<void> {
    this.transcriptThrottle?.cancel();
    await this.watchHandle?.stop().catch((e) => ignore(e, 'pi: stop file watcher'));
    await this.harness?.close(BACKGROUND_CONTEXT).catch((e) => ignore(e, 'pi: close harness'));
  }
}
