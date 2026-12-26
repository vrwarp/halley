import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { opencodeGoProvider } from '@earendil-works/pi-ai/providers/opencode-go';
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
  type EntryRecord,
  type ToolDiagnostic,
} from '@earendil-works/pi-durable';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { createFitImagesExtension, fitImage } from '@earendil-works/pi-durable/images/fit';
import { MAX_PAGES_PER_CALL, pdfPreview, pdfToolsAvailable, viewPdfPages } from './pdf-pages.js';
import { isDocx, prepareDocxForAgent } from './docx-html.js';
import type { TraceImageCollector, TraceImageRef } from './trace-archive.js';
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
  formatModelRef,
  formatRunFailureMessage,
  isAiKeyRejected,
  isSessionTitleSource,
  parseModelRef,
  slugifyPagePath,
  type CatalogModelDto,
  type DebugTraceDto,
  type DebugTraceEntryDto,
  type EditProposalMetadata,
  type EditorContext,
  type ElementContext,
  type FlightRecorderEventDto,
  type LiveRunStateDto,
  type LlmProvider,
  type ModelRef,
  type PageRequestMetadata,
  type RuntimeModelConfigDto,
  type SessionTitleSource,
  type GoogleResourceAttachment,
  type GoogleResourceKind,
  type StagedAttachment,
  type ThinkingLevel,
  type TranscriptEntryDto,
  type VerificationCheckResult,
} from '@halley/shared';
import sharp from 'sharp';
import { checkSharedContainerBashCommand, isDependencyMutationCommand } from './bash-guard.js';
import { sanitizeProtectedPaths, withRepoGitLock } from './checkpoints-and-git.js';
import { realClock, type Clock, type TimerHandle } from './clock.js';
import { readFileOr, writeFileAtomic } from './fs-util.js';
import { buildGoogleWorkspaceSkillPrompt, detectActiveGoogleSkillKinds } from './google-skill.js';
import { EMAIL_SKILL_PROMPT, hasEmailContent } from './email-skill.js';
import { FONT_SKILL_PROMPT, hasFontContent } from './font-skill.js';
import { addFonts, describeInstalledFont, FONT_FILE_RE, FontInstallError, type UploadedFontFile } from './fonts.js';
import { APP_HELP_ROLE_LINE, APP_HELP_TOOL_NAME, buildAppHelpToolDescription, buildHelpToolOutput } from './app-help-skill.js';
import { createUserFrustratedTool, helpOfferSummary, USER_FRUSTRATED_TOOL_NAME } from './user-frustrated-skill.js';
import { getRequestContext, ignore, ignoreExpected, logger, orDefault, type RequestContext } from './log.js';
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
 * Strips harmless leading `cd .` / `cd ./` prefixes (with optional `2>/dev/null` and `&&` or `;`)
 * that models often prepend before shell commands.
 */
export function stripNoopCdPrefix(cmd: string): string {
  let cur = cmd.trim();
  const noopCdRe =
    /^cd\s+(?:\.\/?|"\.\/?"|'\.\/?')(?=\s|;|&&|$)(?:\s+2>\s*\/dev\/null)?\s*(?:(?:&&|;)\s*|$)/;
  while (cur.length > 0 && noopCdRe.test(cur)) {
    const next = cur.replace(noopCdRe, '').trim();
    if (next === cur) break;
    cur = next;
  }
  return cur;
}

/**
 * Strict pipeline-aware allowlist for shell inspection commands in Browse & Ask (read-only) mode.
 * Rejects newlines, command substitution, redirections, subshells, compound lists, and write flags.
 */
export function isStrictReadOnlyBash(cmd: string): boolean {
  const trimmed = stripNoopCdPrefix(cmd);
  if (!trimmed) return true;
  if (/[\r\n]|&&|\|\||;|[<>]|`|\$\(|\(|\)/.test(trimmed)) return false;
  // Split on unquoted `|`, rejecting unquoted background `&`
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
    } else if (ch === '&') {
      return false;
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
    if (/^find\b/.test(stage) && /\s-(?:delete|exec|execdir|ok|fls|fprintf?)\b/.test(stage)) return false;
    if (/^git\s+branch\b/.test(stage) && /\s-[dDmMfFcC]\b/.test(stage)) return false;
  }
  return true;
}

const LIKELY_READ_ONLY_SIMPLE_STAGE_RE =
  /^(?:rg|grep|ls|cat|head|tail|find|jq|wc|stat|file|pwd|sort|uniq|cut|tr|basename|dirname|realpath|which|true|date|echo)\b/;

function isLikelyReadOnlyStage(stage: string): boolean {
  if (/--in-place\b/.test(stage)) return false;
  if (/^sed\b/.test(stage)) {
    if (/(?:\s|^)-[A-Za-z]*i|--in-place\b/.test(stage)) return false;
    return /(?:\s|^)-(?:[A-Za-z]*n|-quiet\b|-silent\b)/.test(stage);
  }
  if (/^git\b/.test(stage)) {
    if (
      /^git\s+(?:status|diff|log|show|rev-parse|ls-files|stash\s+list)\b/.test(stage) &&
      !/--output(?:=|\s|$)/.test(stage)
    ) {
      return true;
    }
    if (/^git\s+branch\b/.test(stage)) {
      if (/\s-(?:[dDmMfFcC]|-delete\b|-move\b|-copy\b)/.test(stage)) return false;
      return /^git\s+branch(?:\s+(?:--list|-a|--all|-r|--remotes|-v|-vv|--show-current))*\s*$/.test(
        stage,
      );
    }
    return false;
  }
  if (!LIKELY_READ_ONLY_SIMPLE_STAGE_RE.test(stage)) return false;
  if (
    /^find\b/.test(stage) &&
    /\s-(?:delete|exec|execdir|ok|okdir|fls|fprint0?|fprintf)\b/.test(stage)
  ) {
    return false;
  }
  if (!/^(?:rg|grep|find)\b/.test(stage) && /(?:\s-o\b|--output(?:=|\s|$))/.test(stage)) {
    return false;
  }
  return true;
}

/**
 * Pipeline- and compound-list-aware heuristic for deciding whether an Edit-mode `bash` command
 * is read-only (so read-only `cd . ; rg ... 2>/dev/null | head; git status` calls do not mark
 * the workspace dirty, lock the editor UI, or force post-turn checkpoints/builds).
 * Browse & Ask mode continues to enforce `isStrictReadOnlyBash`.
 */
export function isLikelyReadOnlyBash(cmd: string): boolean {
  const stripped = stripNoopCdPrefix(cmd);
  if (!stripped || isStrictReadOnlyBash(stripped)) return true;

  const pipelines: string[] = [];
  let cur = '';
  let quote: "'" | '"' | null = null;

  for (let i = 0; i < stripped.length; i++) {
    const ch = stripped[i]!;
    if (quote === "'") {
      cur += ch;
      if (ch === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (ch === '\\') {
        if (i + 1 >= stripped.length) return false;
        cur += ch + stripped[i + 1]!;
        i += 1;
        continue;
      }
      if (ch === '`' || (ch === '$' && stripped[i + 1] === '(')) return false;
      cur += ch;
      if (ch === '"') quote = null;
      continue;
    }

    if (ch === '\\') {
      if (i + 1 >= stripped.length) return false;
      cur += ch + stripped[i + 1]!;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '`' || ch === '(' || ch === ')' || ch === '{' || ch === '}') {
      return false;
    }
    if (ch === '$' && stripped[i + 1] === '(') {
      return false;
    }
    if (ch === ';' || ch === '\n' || ch === '\r') {
      pipelines.push(cur);
      cur = '';
      continue;
    }
    if (ch === '&') {
      if (stripped[i + 1] === '&') {
        pipelines.push(cur);
        cur = '';
        i += 1;
        continue;
      }
      return false;
    }
    if (ch === '|' && stripped[i + 1] === '|') {
      pipelines.push(cur);
      cur = '';
      i += 1;
      continue;
    }
    if (ch === '<') {
      return false;
    }
    if (ch === '>') {
      const prevTwo = cur.endsWith('2') && (cur.length === 1 || /\s/.test(cur[cur.length - 2]!));
      if (!prevTwo) return false;
      const rest = stripped.slice(i + 1);
      const fdDup = rest.match(/^&1(?=$|[\s;|&])/);
      if (fdDup) {
        cur = cur.slice(0, -1);
        i += fdDup[0].length;
        continue;
      }
      const devNull = rest.match(/^\s*\/dev\/null(?=$|[\s;|&])/);
      if (devNull) {
        cur = cur.slice(0, -1);
        i += devNull[0].length;
        continue;
      }
      return false;
    }
    cur += ch;
  }

  if (quote) return false;
  pipelines.push(cur);

  let sawStage = false;
  for (const rawPipeline of pipelines) {
    const pipeline = stripNoopCdPrefix(rawPipeline);
    if (!pipeline) continue;

    const stages: string[] = [];
    let stageBuf = '';
    let sQuote: "'" | '"' | null = null;
    for (let i = 0; i < pipeline.length; i++) {
      const ch = pipeline[i]!;
      if (sQuote === "'") {
        stageBuf += ch;
        if (ch === "'") sQuote = null;
      } else if (sQuote === '"') {
        if (ch === '\\' && i + 1 < pipeline.length) {
          stageBuf += ch + pipeline[i + 1]!;
          i += 1;
        } else {
          stageBuf += ch;
          if (ch === '"') sQuote = null;
        }
      } else if (ch === '\\' && i + 1 < pipeline.length) {
        stageBuf += ch + pipeline[i + 1]!;
        i += 1;
      } else if (ch === "'" || ch === '"') {
        sQuote = ch;
        stageBuf += ch;
      } else if (ch === '|') {
        stages.push(stageBuf.trim());
        stageBuf = '';
      } else {
        stageBuf += ch;
      }
    }
    stages.push(stageBuf.trim());
    if (stages.some((s) => !s)) return false;

    for (const rawStage of stages) {
      const stage = stripNoopCdPrefix(rawStage);
      if (!stage) continue;
      sawStage = true;
      if (!isLikelyReadOnlyStage(stage)) return false;
    }
  }

  return sawStage;
}

function isContentLayerRelPath(relPath: string): boolean {
  const clean = relPath.replace(/^\.?\//, '');
  return (
    clean.startsWith('src/content/') ||
    /^src\/content\.config\.(?:mjs|mts|cjs|cts|js|ts)$/i.test(clean)
  );
}

const BASH_DEFAULT_TIMEOUT_S = Number(process.env.HALLEY_BASH_DEFAULT_TIMEOUT_S || 20);
const BASH_MIN_TIMEOUT_S = 5;
const BASH_MAX_TIMEOUT_S = Number(process.env.HALLEY_BASH_MAX_TIMEOUT_S || 60);
const BASH_DEP_DEFAULT_TIMEOUT_S = Number(process.env.HALLEY_BASH_DEP_DEFAULT_TIMEOUT_S || 180);
const BASH_DEP_MIN_TIMEOUT_S = 30;
const BASH_DEP_MAX_TIMEOUT_S = Number(process.env.HALLEY_BASH_DEP_MAX_TIMEOUT_S || 300);

/**
 * Context-aware timeout floor & ceiling (in seconds) for `bash` tool calls:
 * - Normal shell commands default to 20s and clamp to [5s, 60s].
 * - Package-manager commands (`npm install`, `pnpm add`, ...) default to 180s and clamp to [30s, 300s].
 */
export function resolveBashTimeoutSeconds(command: string, requestedSeconds?: unknown): number {
  const isDep = isDependencyMutationCommand(command);
  const def = isDep ? BASH_DEP_DEFAULT_TIMEOUT_S : BASH_DEFAULT_TIMEOUT_S;
  const min = isDep ? BASH_DEP_MIN_TIMEOUT_S : BASH_MIN_TIMEOUT_S;
  const max = isDep ? BASH_DEP_MAX_TIMEOUT_S : BASH_MAX_TIMEOUT_S;
  if (typeof requestedSeconds !== 'number' || !Number.isFinite(requestedSeconds) || requestedSeconds <= 0) {
    return def;
  }
  return Math.min(max, Math.max(min, Math.round(requestedSeconds)));
}

export interface TurnLoopGuardThresholds {
  warnRound: number;
  hardRound: number;
  identicalCallWarn: number;
  identicalCallBlock: number;
  errorStreakWarn: number;
  errorStreakHard: number;
  sameRouteScreenshotWarn: number;
  sameRouteScreenshotBlock: number;
  cleanupGraceCalls: number;
  escapeAbortBlockedRounds: number;
}

const DEFAULT_LOOP_GUARD_THRESHOLDS: TurnLoopGuardThresholds = {
  warnRound: 18,
  hardRound: 25,
  identicalCallWarn: 3,
  identicalCallBlock: 4,
  errorStreakWarn: 3,
  errorStreakHard: 5,
  sameRouteScreenshotWarn: 4,
  sameRouteScreenshotBlock: 6,
  cleanupGraceCalls: 2,
  escapeAbortBlockedRounds: 2,
};

function stableJsonStringify(val: unknown): string {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map((v) => (v === undefined ? 'null' : stableJsonStringify(v))).join(',')}]`;
  const rec = val as Record<string, unknown>;
  const keys = Object.keys(rec)
    .filter((k) => rec[k] !== undefined)
    .sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJsonStringify(rec[k])}`).join(',')}}`;
}

function normalizeScreenshotRouteArg(rawArgs: unknown): string {
  const rec = rawArgs && typeof rawArgs === 'object' ? (rawArgs as Record<string, unknown>) : {};
  const raw = typeof rec.route === 'string' && rec.route.trim() ? rec.route.trim() : '/';
  const withLeading = raw.startsWith('/') ? raw : `/${raw}`;
  return withLeading.length > 1 ? withLeading.replace(/\/+$/, '') : '/';
}

/**
 * Run-scoped two-stage loop & round guard for interactive `chat` turns:
 * - Counts assistant rounds (not parallel tool calls within a round).
 * - Resets automatically whenever a new genuine `UserEntry` (including `steer` or `followUp`) enters
 *   the transcript, or on `abort()` / `continueRun()` — never on mid-turn compaction summaries.
 * - Stage 1 emits a non-blocking wind-down diagnostic so temporary debug edits can be cleaned up.
 * - Stage 2 blocks exploratory tools while granting a small cleanup grace (`edit`/`write`/`read`) if
 *   files were mutated, and triggers an `abort()` escape hatch if `{ block }` is ignored repeatedly.
 */
export class TurnLoopGuard {
  readonly thresholds: TurnLoopGuardThresholds;
  private round = 0;
  private lastUserEntryId: string | number | null = null;
  private lastToolSig: string | null = null;
  private identicalStreak = 0;
  private consecutiveErrorRounds = 0;
  private roundCallsTotal = 0;
  private roundCallsErrored = 0;
  private roundCallsBlockedByGuard = 0;
  private consecutiveBlockedRounds = 0;
  private routeScreenshotCounts = new Map<string, number>();
  private emittedWarnings = new Set<string>();
  private stage2Reason: string | null = null;
  private cleanupCallsUsed = 0;
  private windDownTriggered = false;

  constructor(overrides?: Partial<TurnLoopGuardThresholds>) {
    this.thresholds = { ...DEFAULT_LOOP_GUARD_THRESHOLDS, ...overrides };
  }

  get currentRound(): number {
    return this.round;
  }

  get isWindDownTriggered(): boolean {
    return this.windDownTriggered;
  }

  reset(): void {
    this.round = 0;
    this.lastUserEntryId = null;
    this.lastToolSig = null;
    this.identicalStreak = 0;
    this.consecutiveErrorRounds = 0;
    this.roundCallsTotal = 0;
    this.roundCallsErrored = 0;
    this.roundCallsBlockedByGuard = 0;
    this.consecutiveBlockedRounds = 0;
    this.routeScreenshotCounts.clear();
    this.emittedWarnings.clear();
    this.stage2Reason = null;
    this.cleanupCallsUsed = 0;
    this.windDownTriggered = false;
  }

  consumeWindDownFlag(): boolean {
    const flag = this.windDownTriggered;
    this.reset();
    return flag;
  }

  /**
   * Resets counters when a new genuine `UserEntry` (e.g. `followUp` or mid-run `steer`) enters
   * the transcript. Passing `null` (or the same `UserEntry` ID after compaction) never resets.
   */
  onUserEntrySeen(userEntryId: string | number | null): void {
    if (userEntryId === null) return;
    if (this.lastUserEntryId !== null && userEntryId !== this.lastUserEntryId) {
      this.reset();
    }
    this.lastUserEntryId = userEntryId;
  }

  /** Called once when the assistant emits a tool-using response (one round regardless of batch size). */
  onAssistantRoundStart(enabled: boolean): number {
    this.round += 1;
    this.roundCallsTotal = 0;
    this.roundCallsErrored = 0;
    this.roundCallsBlockedByGuard = 0;
    if (enabled && this.round >= this.thresholds.hardRound && !this.stage2Reason) {
      this.stage2Reason = 'round_budget_limit';
      this.windDownTriggered = true;
    }
    return this.round;
  }

  beforeToolCall(
    call: { name: string; arguments: unknown },
    opts: { enabled: boolean; hasDirtyMutations: boolean; domainBlocked?: boolean },
  ): { block?: string; reason?: string; usedCleanupGrace?: boolean; identicalStreak?: number } {
    this.roundCallsTotal += 1;
    if (!opts.enabled) return {};

    if (this.stage2Reason !== null) {
      if (
        !opts.domainBlocked &&
        opts.hasDirtyMutations &&
        this.cleanupCallsUsed < this.thresholds.cleanupGraceCalls &&
        (call.name === 'edit' || call.name === 'write' || call.name === 'read')
      ) {
        this.cleanupCallsUsed += 1;
        return { usedCleanupGrace: true };
      }
      this.roundCallsBlockedByGuard += 1;
      return {
        block:
          'Turn step limit reached for this message. Do not call more tools in this turn — summarize where things stand for the user (following the active persona rules) and ask if they would like you to continue.',
        reason: this.stage2Reason,
      };
    }

    const sig = `${call.name}:${stableJsonStringify(call.arguments)}`;
    const nextIdentical = this.lastToolSig === sig ? this.identicalStreak + 1 : 1;
    if (nextIdentical >= this.thresholds.identicalCallBlock) {
      this.identicalStreak = nextIdentical;
      this.windDownTriggered = true;
      this.roundCallsBlockedByGuard += 1;
      return {
        block: `Repeated identical \`${call.name}\` call (${nextIdentical} times in a row in this turn). Stop repeating this call — try a different approach or explain what is blocking you to the user.`,
        reason: 'identical_tool_call_block',
        identicalStreak: nextIdentical,
      };
    }

    if (!opts.domainBlocked && call.name === 'screenshot_page') {
      const route = normalizeScreenshotRouteArg(call.arguments);
      const prevCount = this.routeScreenshotCounts.get(route) ?? 0;
      if (prevCount + 1 >= this.thresholds.sameRouteScreenshotBlock) {
        this.routeScreenshotCounts.set(route, prevCount + 1);
        this.windDownTriggered = true;
        this.roundCallsBlockedByGuard += 1;
        return {
          block: `\`screenshot_page\` has already captured \`${route}\` ${prevCount} times in this turn. Stop taking more screenshots of \`${route}\` in this turn — clean up any temporary debug edits, call \`run_checks\` if needed, and summarize for the user.`,
          reason: 'screenshot_thrash_block',
          identicalStreak: nextIdentical,
        };
      }
      this.routeScreenshotCounts.set(route, prevCount + 1);
    }

    this.lastToolSig = sig;
    this.identicalStreak = nextIdentical;
    return { identicalStreak: nextIdentical };
  }

  afterToolCall(
    call: { name: string; arguments: unknown },
    isError: boolean,
    opts: {
      enabled: boolean;
      usedCleanupGrace?: boolean;
      wasBlocked?: boolean;
      wasAborted?: boolean;
      identicalStreak?: number;
    },
  ): { warningMessage?: string; warningReason?: string } {
    if (opts.wasAborted) return {};
    if (isError && !opts.wasBlocked) {
      this.roundCallsErrored += 1;
    }
    if (!opts.enabled || opts.wasBlocked) return {};

    if (opts.usedCleanupGrace) {
      return {
        warningMessage: `Halley runtime note: Cleanup grace (${this.cleanupCallsUsed}/${this.thresholds.cleanupGraceCalls} used). Finish reverting any temporary debug edits and reply to the user now; further tool calls in this turn will be blocked.`,
        warningReason: 'cleanup_grace',
      };
    }

    const callIdenticalStreak = opts.identicalStreak ?? this.identicalStreak;
    if (
      callIdenticalStreak >= this.thresholds.identicalCallWarn &&
      !this.emittedWarnings.has('identical_tool_call_warn')
    ) {
      this.emittedWarnings.add('identical_tool_call_warn');
      this.windDownTriggered = true;
      return {
        warningMessage: `Halley runtime note: You called \`${call.name}\` with the exact same arguments ${callIdenticalStreak} times in a row in this turn. Do not repeat that identical call again — revert any temporary debug changes, step back, and check in with the user if blocked.`,
        warningReason: 'identical_tool_call_warn',
      };
    }

    if (call.name === 'screenshot_page') {
      const route = normalizeScreenshotRouteArg(call.arguments);
      const count = this.routeScreenshotCounts.get(route) ?? 0;
      const warnKey = `screenshot_thrash_warn:${route}`;
      if (count >= this.thresholds.sameRouteScreenshotWarn && !this.emittedWarnings.has(warnKey)) {
        this.emittedWarnings.add(warnKey);
        this.windDownTriggered = true;
        return {
          warningMessage: `Halley runtime note: You have captured \`${route}\` ${count} times in this turn. Check hidden assumptions (note \`screenshot_page\` emulates \`prefers-reduced-motion: reduce\` unless \`reducedMotion: "no-preference"\` is set, and check any reported browser JS errors). Clean up temporary debug markers and ask the user before continuing if still unresolved.`,
          warningReason: 'screenshot_thrash_warn',
        };
      }
    }

    const projectedErrorStreak =
      this.roundCallsTotal > 0 && this.roundCallsErrored === this.roundCallsTotal
        ? this.consecutiveErrorRounds + 1
        : 0;
    if (
      projectedErrorStreak >= this.thresholds.errorStreakWarn &&
      !this.emittedWarnings.has('error_streak_warn')
    ) {
      this.emittedWarnings.add('error_streak_warn');
      this.windDownTriggered = true;
      return {
        warningMessage: `Halley runtime note: ${projectedErrorStreak} consecutive tool rounds ended in errors in this turn. Stop retrying failing commands — clean up any partial/debug edits and explain the issue to the user.`,
        warningReason: 'error_streak_warn',
      };
    }

    if (this.round >= this.thresholds.warnRound && !this.emittedWarnings.has('round_budget_warn')) {
      this.emittedWarnings.add('round_budget_warn');
      this.windDownTriggered = true;
      return {
        warningMessage: `Halley runtime note: You have used ${this.round} tool rounds on this message (limit: ${this.thresholds.hardRound}). Wrap up now: revert any temporary debug markers so all files are clean, call \`run_checks\` if you edited files, and summarize where things stand for the user.`,
        warningReason: 'round_budget_warn',
      };
    }

    return {};
  }

  /** Settled at `GenerationTask.afterTools`: tracks consecutive error/blocked rounds and escape-hatch abort. */
  onRoundFinished(enabled: boolean): { shouldAbort: boolean; reason?: string } {
    if (this.roundCallsTotal <= 0) return { shouldAbort: false };

    if (this.roundCallsBlockedByGuard === this.roundCallsTotal) {
      this.consecutiveBlockedRounds += 1;
      if (this.consecutiveBlockedRounds >= this.thresholds.escapeAbortBlockedRounds) {
        return {
          shouldAbort: true,
          reason: `Model ignored tool wind-down block for ${this.consecutiveBlockedRounds} consecutive rounds`,
        };
      }
      return { shouldAbort: false };
    }

    this.consecutiveBlockedRounds = 0;

    if (this.roundCallsErrored === this.roundCallsTotal) {
      this.consecutiveErrorRounds += 1;
      if (enabled && this.consecutiveErrorRounds >= this.thresholds.errorStreakHard && !this.stage2Reason) {
        this.stage2Reason = 'error_streak_limit';
        this.windDownTriggered = true;
      }
    } else {
      this.consecutiveErrorRounds = 0;
    }

    return { shouldAbort: false };
  }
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
  getHostSecret?: () => string | undefined;
  modelProvider?: LlmProvider;
  modelId: string;
  thinkingLevel: ThinkingLevel;
  getPersona?: () => 'non-technical' | 'developer';
  isBrowseOnly?: () => boolean;
  fileLock: AsyncFileLock;
  uploadManager: UploadManager;
  pageService?: PageCreationService;
  onLockChange: (locked: boolean, file?: string) => void;
  onRunAborted?: () => void;
  /**
   * `describeChanges`: name the checkpoint after what changed (pages and files); `summary` is
   * then only the fallback for when that cannot be worked out.
   */
  onRunFinishedWithEdits: (
    summary: string,
    opts?: { suppressAutoFix?: boolean; describeChanges?: boolean },
  ) => Promise<void>;
  /** A tool is changing files in the workspace (called before and after each mutation). */
  onWorkspaceMutated?: () => void;
  /**
   * Starts the site checks behind the conversation. When set, `run_checks` in an ordinary chat turn
   * returns at once instead of waiting for the result (a failure comes back as a repair turn).
   */
  requestBackgroundChecks?: () => void;
  pauseAstroForBuild?: () => Promise<void>;
  resumeAstroAfterBuild?: () => Promise<void>;
  restartAstroPreview?: () => Promise<void>;
  /** Optional override for the interactive (`chat` / `check-repair`) zero-progress watchdog (default 4 min). */
  interactiveIdleTimeoutMs?: number;
  /** Optional threshold overrides for `TurnLoopGuard` (tests). */
  loopGuardThresholds?: Partial<TurnLoopGuardThresholds>;
  onTranscriptUpdate: (snapshot: {
    entries: TranscriptEntryDto[];
    live: LiveRunStateDto;
    usageUsd: number;
  }) => void;
}

interface CachedEntryDto {
  /** A model request that broke off; the text is what had arrived by then. */
  failedAttempt?: boolean;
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
      const p = str('destPath') ?? str('outputPath') ?? str('outputName') ?? str('filename');
      return p ? p.replace(/^\.\//, '') : undefined;
    }
    case 'create_page':
      return str('route') ?? str('title');
    case 'add_font':
      return str('google') ?? str('name');
    case 'rename_session':
      return str('title');
    case USER_FRUSTRATED_TOOL_NAME:
      return helpOfferSummary(args.what_went_wrong);
    case 'screenshot_page':
      return str('route') ?? str('path');
    case 'bash': {
      const cmd = str('command');
      if (!cmd) return undefined;
      const cleaned = (stripNoopCdPrefix(cmd) || cmd.trim()).replace(/\s+/g, ' ');
      return cleaned.length > 80 ? `${cleaned.slice(0, 77)}…` : cleaned;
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

function isWithinDirPath(targetAbs: string, dirAbs: string): boolean {
  return targetAbs === dirAbs || targetAbs.startsWith(dirAbs + path.sep);
}

function isOutsideWorkspace(repoRoot: string, targetPath: string): boolean {
  const abs = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(repoRoot, targetPath);
  return !isWithinDirPath(abs, path.resolve(repoRoot));
}

function isOutsideAllowedReadRoots(
  repoRoot: string,
  targetPath: string,
  allowedReadDirs: readonly string[],
): boolean {
  if (!isOutsideWorkspace(repoRoot, targetPath)) return false;
  const abs = path.isAbsolute(targetPath)
    ? path.resolve(targetPath)
    : path.resolve(repoRoot, targetPath);
  return !allowedReadDirs.some((dir) => isWithinDirPath(abs, path.resolve(dir)));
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
/** Checkpoint summary of an agent turn when its changes cannot be described (see describeCheckpointChanges). */
export const AGENT_TURN_CHECKPOINT_FALLBACK = 'Update website';
const TRANSCRIPT_BROADCAST_INTERVAL_MS = Number(process.env.HALLEY_TRANSCRIPT_INTERVAL_MS || 100);
/** Deadline for one screenshot request to the control plane (it may queue behind other captures). */
const SCREENSHOT_TIMEOUT_MS = Number(process.env.HALLEY_SCREENSHOT_TIMEOUT_MS || 90_000);
/** Screenshots larger than this are refused instead of buffered. */
const SCREENSHOT_MAX_BYTES = 25 * 1024 * 1024;

const INTERACTIVE_RUN_IDLE_TIMEOUT_MS = Number(
  process.env.HALLEY_INTERACTIVE_RUN_IDLE_TIMEOUT_MS || 4 * 60_000,
);
const MAX_FLIGHT_RECORDER_EVENTS = 300;
const COMPACT_FLIGHT_RECORDER_AFTER = 400;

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
  /** Clock time of the last transcript change: progress signal for the idle deadlines. */
  private lastProgressAt = 0;
  private interactiveIdleTimer: TimerHandle | null = null;
  private mutatedInCurrentRun = false;
  private inFlightChecksCount = 0;
  private inFlightDepMutationBashCount = 0;
  private escapeAbortPending = false;
  private waitForPendingMutationsFn: ((watcherSettleMs?: number) => Promise<void>) | null = null;
  private clearInFlightToolMetaFn: (() => void) | null = null;
  private lastSettledFailureKey: string | null = null;
  private readonly loopGuard: TurnLoopGuard;
  private flightEvents: FlightRecorderEventDto[] = [];
  private flightLinesOnDisk = 0;
  private flightWriteChain: Promise<void> = Promise.resolve();
  private images!: Awaited<ReturnType<typeof createNodePhotonImages>>;
  private models = createModels();
  private resolvedModelId = '';
  private activePurpose: 'chat' | 'optimize' = 'chat';
  /** Queued or running check-repair submission IDs; check-repair mode activates only when placed in the active run. */
  private repairSubmissionIds = new Set<string>();
  private activeRunIsCheckRepair = false;
  private lastEditorContext: EditorContext | null = null;
  private agentsMdText: string | null = null;
  private systemContextNotes: string[] = [];
  /** Thread title shown in the editor; refreshed from the control plane at the start of each turn. */
  private sessionTitle: { title: string; titleSource: SessionTitleSource } | null = null;
  private activeGoogleKinds = new Set<GoogleResourceKind>();
  /** Set once the conversation contains an [Email] block (from intake); loads the email skill. */
  private emailSkillActive = false;
  /** Set once the conversation is about fonts; loads the font skill. */
  private fontSkillActive = false;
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

  private resolvedProvider: LlmProvider = 'anthropic';
  private compactionSettings: CompactionPolicy & Required<Pick<CompactionSettings, 'modelOverrides'>> =
    buildCompactionSettings([]);
  private isOptimizationRunning = false;
  private availableGoModelIds: Array<{ id: string }> = [];

  constructor(private opts: PiRuntimeOptions) {
    this.loopGuard = new TurnLoopGuard(opts.loopGuardThresholds);
  }

  getResolvedModelId(): string {
    return this.resolvedModelId || this.opts.modelId;
  }

  getResolvedModelRef(): ModelRef {
    return {
      provider: this.resolvedProvider,
      modelId: this.resolvedModelId || this.opts.modelId,
    };
  }

  resolveModelAlias(requestedId: string, provider: LlmProvider = this.resolvedProvider): string {
    const parsed = parseModelRef(requestedId, provider);
    if (parsed.provider !== 'anthropic') return parsed.modelId;
    if (this.availableModelIds.length === 0) return parsed.modelId;
    return resolveAnthropicModelId(parsed.modelId, this.availableModelIds);
  }

  getCatalogModel(ref: ModelRef) {
    return this.models.getModel(ref.provider, ref.modelId);
  }

  async completePrompt(opts: {
    provider: LlmProvider;
    modelId: string;
    systemPrompt: string;
    userPrompt: string;
    thinkingLevel: ThinkingLevel;
    maxTokens?: number;
    purpose: 'chat' | 'conflict' | 'conflict-escalation' | 'optimize';
    runId?: string;
    runCeilingUsd?: number;
    signal?: AbortSignal;
  }): Promise<{
    ok: boolean;
    text: string;
    errorMessage?: string;
    usageUsd: number;
    inputTokens: number;
    outputTokens: number;
  }> {
    let model = this.models.getModel(opts.provider, opts.modelId);
    if (!model && opts.provider === 'opencode-go') {
      await this.refreshCatalog();
      model = this.models.getModel(opts.provider, opts.modelId);
    }
    if (!model) {
      return {
        ok: false,
        text: '',
        errorMessage: `Model "${opts.provider}/${opts.modelId}" not found in active catalog.`,
        usageUsd: 0,
        inputTokens: 0,
        outputTokens: 0,
      };
    }

    const extraHeaders: Record<string, string> = {
      'x-halley-purpose': opts.purpose,
    };
    if (opts.runId) extraHeaders['x-halley-run-id'] = opts.runId;
    if (opts.runCeilingUsd) extraHeaders['x-halley-run-ceiling-usd'] = String(opts.runCeilingUsd);

    const msg = await this.models.completeSimple(
      model,
      {
        systemPrompt: opts.systemPrompt,
        messages: [{ role: 'user', content: opts.userPrompt, timestamp: (this.opts.clock ?? realClock).now() }],
      },
      {
        maxTokens: opts.maxTokens ?? 8192,
        sessionId: this.opts.sessionId,
        maxRetries: 0,
        signal: opts.signal,
        headers: extraHeaders,
        // Never pass reasoning: 'off' (pi-ai treats 'off' as truthy and enables adaptive high or NaN budget)
        ...(opts.thinkingLevel === 'off' ? {} : { reasoning: opts.thinkingLevel }),
      },
    );

    if (msg.stopReason === 'error') {
      return {
        ok: false,
        text: '',
        errorMessage: msg.errorMessage || 'Model call failed',
        usageUsd: msg.usage.cost.total,
        inputTokens: msg.usage.input,
        outputTokens: msg.usage.output,
      };
    }

    const text = msg.content
      .filter((b): b is { type: 'text'; text: string } => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text)
      .join('');

    return {
      ok: true,
      text,
      usageUsd: msg.usage.cost.total,
      inputTokens: msg.usage.input,
      outputTokens: msg.usage.output,
    };
  }

  private async refreshCatalog(): Promise<void> {
    const cpBase = this.opts.controlPlaneInternalUrl.replace(/\/$/, '');
    const anthropicProxyBase = `${cpBase}/internal/llm/anthropic`;
    const goProxyBase = `${cpBase}/internal/llm/opencode-go`;

    const baseAnthropic = anthropicProvider();
    const baseGo = opencodeGoProvider();

    let rawAnthropicModels: Array<Record<string, unknown>> = (
      baseAnthropic.getModels() as unknown as Array<Record<string, unknown>>
    ).filter((m) => Array.isArray(m.input) && m.input.includes('image'));
    let rawGoModels: Array<Record<string, unknown>> = (
      baseGo.getModels() as unknown as Array<Record<string, unknown>>
    ).filter((m) => {
      const id = typeof m.id === 'string' ? m.id.toLowerCase() : '';
      return Array.isArray(m.input) && m.input.includes('image') && !id.endsWith('-free') && id !== 'big-pickle';
    });

    const catalogToken =
      this.opts.getHostSecret?.() || this.opts.hostSecret || this.workspaceTokenForControlPlane();
    if (catalogToken) {
      try {
        const res = await fetch(`${cpBase}/internal/llm/catalog`, {
          headers: { Authorization: `Bearer ${catalogToken}` },
          signal: (this.opts.clock ?? realClock).timeoutSignal(5_000),
        });
        if (res.ok) {
          const data = (await res.json()) as {
            anthropic?: CatalogModelDto[];
            'opencode-go'?: CatalogModelDto[];
          };
          if (Array.isArray(data.anthropic) && data.anthropic.length > 0) {
            rawAnthropicModels = data.anthropic as unknown as Array<Record<string, unknown>>;
          }
          if (Array.isArray(data['opencode-go']) && data['opencode-go'].length > 0) {
            rawGoModels = data['opencode-go'] as unknown as Array<Record<string, unknown>>;
          }
        }
      } catch (err) {
        ignore(err, 'pi: dynamic /internal/llm/catalog fetch failed; using static fallback');
      }
    }

    const proxiedAnthropicModels = rawAnthropicModels.map((m) => ({
      ...m,
      baseUrl: anthropicProxyBase,
    }));
    const proxiedGoModels = rawGoModels.map((m) => ({
      ...m,
      baseUrl: String(m.baseUrl || 'https://opencode.ai/inference/go/openai/v1').replace(
        /^https:\/\/opencode\.ai\/inference\/go/,
        goProxyBase,
      ),
    }));

    this.availableModelIds = proxiedAnthropicModels as unknown as Array<{ id: string }>;
    this.availableGoModelIds = proxiedGoModels as unknown as Array<{ id: string }>;
    this.compactionSettings = buildCompactionSettings([
      ...(proxiedAnthropicModels as unknown as CompactionCatalogModel[]),
      ...(proxiedGoModels as unknown as CompactionCatalogModel[]),
    ]);

    const sharedAuth = {
      apiKey: {
        name: 'Halley Workspace Token',
        login: async () => ({
          type: 'api_key' as const,
          key: this.workspaceTokenForControlPlane(),
        }),
        resolve: async () => {
          const token = this.workspaceTokenForControlPlane();
          return {
            auth: {
              apiKey: token,
              headers: {
                Authorization: `Bearer ${token}`,
                // A check-repair turn is billed as such (the proxy lets it run past the daily cap)
                'x-halley-purpose':
                  this.activePurpose === 'chat' && this.isActiveRunCheckRepair()
                    ? 'check-repair'
                    : this.activePurpose,
              },
            },
            source: 'Halley WORKSPACE_TOKEN',
          };
        },
      },
    };

    this.models.setProvider({
      ...baseAnthropic,
      name: 'Anthropic (Halley Proxy)',
      baseUrl: anthropicProxyBase,
      getModels: () => proxiedAnthropicModels as never,
      auth: sharedAuth,
    });
    this.models.setProvider({
      ...baseGo,
      name: 'OpenCode Go (Halley Proxy)',
      getModels: () => proxiedGoModels as never,
      auth: sharedAuth,
    });
  }

  async updateDefaultModel(cfg: RuntimeModelConfigDto): Promise<void> {
    this.opts.modelProvider = cfg.modelProvider;
    this.opts.modelId = cfg.modelId;
    this.opts.thinkingLevel = cfg.thinkingLevel;

    const targetRef = parseModelRef(cfg.modelId, cfg.modelProvider);
    if (targetRef.provider === 'opencode-go' && !this.models.getModel('opencode-go', targetRef.modelId)) {
      await this.refreshCatalog();
    }
    // Do not clobber an active temporary optimization escalation model mid-run;
    // its finally block will restore the updated `this.opts` defaults automatically.
    if (!this.isOptimizationRunning && this.root) {
      await this.reconfigureModel(cfg.modelId, 'chat', cfg.thinkingLevel, cfg.modelProvider);
    }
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

  private flightRecorderPath(): string {
    return path.join(this.opts.stateDir, 'flight-recorder.jsonl');
  }

  private async loadFlightRecorder(): Promise<void> {
    const file = this.flightRecorderPath();
    const raw = await readFileOr(file, '', 'pi: read flight-recorder.jsonl');
    if (!raw.trim()) return;
    const lines = raw.split(/\r?\n/).filter((l) => l.trim().length > 0);
    const parsed: FlightRecorderEventDto[] = [];
    for (const line of lines) {
      try {
        const evt = JSON.parse(line) as FlightRecorderEventDto;
        if (evt && typeof evt === 'object' && typeof evt.kind === 'string') {
          parsed.push(evt);
        }
      } catch (err) {
        ignoreExpected(err, 'pi: skip malformed line in flight-recorder.jsonl');
      }
    }
    this.flightEvents = parsed.slice(-MAX_FLIGHT_RECORDER_EVENTS);
    this.flightLinesOnDisk = lines.length;
    if (lines.length > COMPACT_FLIGHT_RECORDER_AFTER) {
      const body = this.flightEvents.map((e) => JSON.stringify(e)).join('\n') + '\n';
      await writeFileAtomic(file, body).catch((err) =>
        ignore(err, 'pi: compact flight-recorder.jsonl on boot'),
      );
      this.flightLinesOnDisk = this.flightEvents.length;
    }
  }

  /** Trace ids of recent messages by submission, so that a failed turn is logged under its own. */
  private submissionTraces = new Map<string, RequestContext>();

  private rememberTrace(submissionId: unknown): void {
    const trace = getRequestContext();
    if (submissionId == null || !trace) return;
    this.submissionTraces.set(String(submissionId), trace);
    if (this.submissionTraces.size > 50) this.submissionTraces.delete(this.submissionTraces.keys().next().value!);
  }

  /** A turn that Halley started itself (a repair) or that failed before a restart has no trace. */
  private traceOfFailure(inputs: unknown): RequestContext {
    if (!Array.isArray(inputs)) return {};
    for (const id of [...inputs].reverse()) {
      const trace = this.submissionTraces.get(String(id));
      if (trace) return trace;
    }
    return {};
  }

  recordFlightEvent(evt: FlightRecorderEventDto): void {
    this.flightEvents.push(evt);
    if (this.flightEvents.length > MAX_FLIGHT_RECORDER_EVENTS) {
      this.flightEvents.splice(0, this.flightEvents.length - MAX_FLIGHT_RECORDER_EVENTS);
    }
    if (!this.opts.stateDir) return;
    const file = this.flightRecorderPath();
    const snapshotForCompact =
      this.flightLinesOnDisk + 1 > COMPACT_FLIGHT_RECORDER_AFTER ? [...this.flightEvents] : null;
    this.flightLinesOnDisk = snapshotForCompact ? snapshotForCompact.length : this.flightLinesOnDisk + 1;
    this.flightWriteChain = this.flightWriteChain
      .then(async () => {
        if (snapshotForCompact) {
          const body = snapshotForCompact.map((e) => JSON.stringify(e)).join('\n') + '\n';
          await writeFileAtomic(file, body);
        } else {
          await fs.appendFile(file, `${JSON.stringify(evt)}\n`, 'utf8');
        }
      })
      .catch((err) => ignore(err, 'pi: persist flight-recorder event'));
  }

  private isActiveRunCheckRepair(): boolean {
    if (this.activeRunIsCheckRepair) return true;
    if (this.repairSubmissionIds.size === 0) return false;
    const liveDoc = this.watchHandle?.value?.docs['pi.live'] as
      | { run?: { inputs?: unknown[] } }
      | undefined;
    const inputs = liveDoc?.run?.inputs;
    if (!Array.isArray(inputs) || inputs.length === 0) return false;
    return inputs.some((id) => this.repairSubmissionIds.has(String(id)));
  }

  private isChatRoundCapEnabled(): boolean {
    return this.activePurpose === 'chat' && !this.isActiveRunCheckRepair();
  }

  private disarmInteractiveIdleWatchdog(): void {
    if (this.interactiveIdleTimer) {
      (this.opts.clock ?? realClock).clearTimeout(this.interactiveIdleTimer);
      this.interactiveIdleTimer = null;
    }
  }

  private syncInteractiveIdleWatchdog(busy: boolean): void {
    const idleMs = this.opts.interactiveIdleTimeoutMs ?? INTERACTIVE_RUN_IDLE_TIMEOUT_MS;
    if (!busy || this.activePurpose !== 'chat' || idleMs <= 0) {
      this.disarmInteractiveIdleWatchdog();
      return;
    }
    if (this.interactiveIdleTimer) return;
    const clock = this.opts.clock ?? realClock;
    const checkEveryMs = Math.max(250, Math.min(30_000, Math.floor(idleMs / 4)));
    const tick = () => {
      this.interactiveIdleTimer = null;
      if (!this.isBusy() || this.activePurpose !== 'chat') return;
      const now = clock.now();
      // Pause idle countdown while synchronous run_checks waits on FifoBuildQueue or a package-manager install runs
      if (this.inFlightChecksCount > 0 || this.inFlightDepMutationBashCount > 0) {
        this.lastProgressAt = now;
        this.interactiveIdleTimer = clock.setTimeout(tick, checkEveryMs);
        this.interactiveIdleTimer.unref?.();
        return;
      }
      if (now - this.lastProgressAt >= idleMs) {
        logger.warn('pi: interactive run made no progress within idle timeout; aborting', {
          sessionId: this.opts.sessionId,
          idleMs,
        });
        this.recordFlightEvent({
          ts: new Date(now).toISOString(),
          kind: 'lifecycle',
          event: 'idle_watchdog_abort',
          detail: `No progress for ${Math.round(idleMs / 1000)}s`,
        });
        void this.abort('idle_watchdog').catch((err) =>
          ignore(err, 'pi: interactive idle watchdog abort failed'),
        );
        return;
      }
      this.interactiveIdleTimer = clock.setTimeout(tick, checkEveryMs);
      this.interactiveIdleTimer.unref?.();
    };
    this.interactiveIdleTimer = clock.setTimeout(tick, checkEveryMs);
    this.interactiveIdleTimer.unref?.();
  }

  private async settleInterruptedMutations(checkpointSummary: string): Promise<void> {
    await this.waitForPendingMutationsFn?.(0);
    if (!this.mutatedInCurrentRun) return;
    this.mutatedInCurrentRun = false;
    await this.opts.onRunFinishedWithEdits(checkpointSummary, { suppressAutoFix: true });
    this.recordFlightEvent({
      ts: new Date((this.opts.clock ?? realClock).now()).toISOString(),
      kind: 'lifecycle',
      event: 'partial_checkpoint',
      detail: checkpointSummary,
    });
  }

  async start(): Promise<void> {
    await fs.mkdir(this.opts.stateDir, { recursive: true });
    await this.loadFlightRecorder();
    const sqlitePath = path.join(this.opts.stateDir, 'pi.sqlite');
    // optional file: missing is normal, other read errors are logged
    const handoffText = await readFileOr(path.join(this.opts.stateDir, 'handoff-context.txt'), '', 'pi: read handoff context');
    if (handoffText.trim()) {
      this.addSystemContextNote(handoffText.trim());
    }

    // Route Anthropic & OpenCode Go requests through Control Plane LLM proxies using WORKSPACE_TOKEN.
    // Raw API keys never enter the workspace container.
    await this.refreshCatalog();
    const parsedInitial = parseModelRef(this.opts.modelId, this.opts.modelProvider ?? 'anthropic');
    this.resolvedProvider = parsedInitial.provider;
    this.resolvedModelId =
      parsedInitial.provider === 'anthropic'
        ? resolveAnthropicModelId(parsedInitial.modelId, this.availableModelIds)
        : parsedInitial.modelId;
    const resolvedCatalogModel = this.models.getModel(this.resolvedProvider, this.resolvedModelId);
    const activeCompaction = {
      ...this.compactionSettings,
      ...this.compactionSettings.modelOverrides[`${this.resolvedProvider}/${this.resolvedModelId}`],
    };
    const blockingAt = resolvedCatalogModel
      ? resolvedCatalogModel.contextWindow - activeCompaction.reserveTokens
      : undefined;
    const backgroundAt =
      blockingAt !== undefined ? blockingAt - activeCompaction.backgroundTokens : undefined;
    console.log(
      `[halley-pi] model=${this.opts.modelProvider ?? 'anthropic'}/${this.opts.modelId} -> ${this.resolvedProvider}/${this.resolvedModelId} (thinking=${this.opts.thinkingLevel}, compactBg=${backgroundAt ?? 'default'}, compactBlock=${blockingAt ?? 'default'}, keepRecent=${activeCompaction.keepRecentTokens})`,
    );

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
        settings: () => ({
          compaction: this.compactionSettings,
          stream: { timeoutMs: 90_000 },
          progress: {
            partialIntervalMs: 120,
            outputIntervalMs: 150,
            persistWithinMs: 1000,
          },
          retry: { maxRetries: 2 },
        }),
      },
      BACKGROUND_CONTEXT,
    );

    this.root = await this.harness.root(BACKGROUND_CONTEXT, {
      agent: {
        model: { provider: this.resolvedProvider, modelId: this.resolvedModelId },
        thinkingLevel: this.opts.thinkingLevel,
        cwd: this.opts.repoRoot,
      },
    });

    // Reconcile persisted pi.sqlite agent config on resumed sessions so a provider/model switch
    // while the session was sleeping never sends stale model IDs that the proxy rejects with 403.
    try {
      const persistedAgent = (await this.root.agent(BACKGROUND_CONTEXT)) as
        | { model?: { provider?: string; modelId?: string }; thinkingLevel?: string }
        | undefined;
      if (
        persistedAgent &&
        (persistedAgent.model?.provider !== this.resolvedProvider ||
          persistedAgent.model?.modelId !== this.resolvedModelId ||
          persistedAgent.thinkingLevel !== this.opts.thinkingLevel)
      ) {
        await this.root.configure(
          {
            model: { provider: this.resolvedProvider, modelId: this.resolvedModelId },
            thinkingLevel: this.opts.thinkingLevel,
          },
          BACKGROUND_CONTEXT,
        );
      }
    } catch (err) {
      ignore(err, 'pi: reconciling persisted root agent model config failed');
    }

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
        const now = (this.opts.clock ?? realClock).now();
        this.lastProgressAt = now;
        const liveDoc = call.value.docs['pi.live'] as
          | {
              run?: unknown;
              runFailure?: { taskId?: unknown; reason: string; detail?: unknown; inputs?: unknown };
            }
          | undefined;
        this.syncInteractiveIdleWatchdog(Boolean(liveDoc?.run));
        if (liveDoc?.run) {
          this.lastSettledFailureKey = null;
        }
        if (liveDoc?.runFailure && !liveDoc.run) {
          const failureKey = String(
            liveDoc.runFailure.taskId ??
              `${liveDoc.runFailure.reason}:${String(liveDoc.runFailure.detail ?? '')}`,
          );
          if (this.lastSettledFailureKey !== failureKey) {
            this.lastSettledFailureKey = failureKey;
            this.loopGuard.reset();
            this.activeRunIsCheckRepair = false;
            this.escapeAbortPending = false;
            this.clearInFlightToolMetaFn?.();
            if (liveDoc.runFailure.reason !== 'aborted') {
              const detailText = `${liveDoc.runFailure.reason}${
                liveDoc.runFailure.detail ? `: ${String(liveDoc.runFailure.detail)}` : ''
              }`.slice(0, 240);
              const keyRejected = isAiKeyRejected(String(liveDoc.runFailure.detail ?? ''));
              logger.warn('pi: the assistant run failed', {
                code: keyRejected ? 'AI_KEY_REJECTED' : 'ASSISTANT_RUN_FAILED',
                ...this.traceOfFailure(liveDoc.runFailure.inputs),
                detail: detailText,
              });
              this.recordFlightEvent({
                ts: new Date(now).toISOString(),
                kind: 'lifecycle',
                event: 'run_failure',
                detail: detailText,
              });
              await this.settleInterruptedMutations('Partial edit (interrupted)').catch((err) =>
                ignore(err, 'pi: settle partial mutations after runFailure'),
              );
              if (this.opts.pageService && this.trackedPageRequestIds.size > 0) {
                const reason =
                  (liveDoc.runFailure.detail ? String(liveDoc.runFailure.detail) : '') ||
                  liveDoc.runFailure.reason ||
                  'Could not finish writing this page.';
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
            }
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
    let lastContentMutationFinishedAt = 0;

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

    const trackMutation = async <T>(
      fn: () => Promise<T>,
      mutationOpts?: { contentLayer?: boolean },
    ): Promise<T> => {
      this.mutatedInCurrentRun = true;
      opts.onWorkspaceMutated?.();
      const p = fn();
      inFlightMutations.add(p);
      try {
        return await p;
      } finally {
        inFlightMutations.delete(p);
        const finishedAt = clock.now();
        lastMutationFinishedAt = finishedAt;
        if (mutationOpts?.contentLayer) {
          lastContentMutationFinishedAt = finishedAt;
        }
        opts.onWorkspaceMutated?.();
      }
    };

    const waitForPendingMutations = async (
      watcherSettleMs = 0,
      contentWatcherSettleMs = watcherSettleMs,
    ): Promise<void> => {
      while (inFlightMutations.size > 0) {
        await Promise.allSettled([...inFlightMutations]);
      }
      const now = clock.now();
      let remainingMs = 0;
      if (watcherSettleMs > 0 && lastMutationFinishedAt > 0) {
        remainingMs = Math.max(remainingMs, watcherSettleMs - (now - lastMutationFinishedAt));
      }
      if (contentWatcherSettleMs > 0 && lastContentMutationFinishedAt > 0) {
        remainingMs = Math.max(
          remainingMs,
          contentWatcherSettleMs - (now - lastContentMutationFinishedAt),
        );
      }
      if (remainingMs > 0) {
        await new Promise<void>((r) => clock.setTimeout(r, remainingMs).unref?.());
      }
    };
    this.waitForPendingMutationsFn = waitForPendingMutations;

    const processImageTool = defineTool({
      name: 'process_image',
      description:
        'Convert a staged user-uploaded image into an optimized WebP image inside the repository (strips EXIF/GPS metadata, auto-orients, optionally crops, and resizes). Use this whenever placing or cropping an uploaded photo/screenshot into public/images/...',
      parameters: obj({
        stagedId: str({ description: 'The stagedId from the attached upload metadata' }),
        destPath: str({
          description:
            'Repository-relative destination path ending in .webp (e.g. public/images/community/youth-retreat.webp)',
        }),
        crop: opt(
          obj(
            {
              left: num({ description: 'Left offset (0-indexed pixels, or 0-100 when unit="percent")' }),
              top: num({ description: 'Top offset (0-indexed pixels, or 0-100 when unit="percent")' }),
              width: num({ description: 'Crop width (pixels, or 0-100 when unit="percent")' }),
              height: num({ description: 'Crop height (pixels, or 0-100 when unit="percent")' }),
              unit: opt(
                oneOf(['px', 'percent'], {
                  description:
                    'Coordinate unit: "px" (default, matching [Uploaded Image] width/height) or "percent" (0-100 percentages of image width/height)',
                }),
              ),
            },
            {
              description:
                'Optional crop rectangle applied after EXIF auto-orientation and before maxWidth resizing',
            },
          ),
        ),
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

        let cropRect: { left: number; top: number; width: number; height: number } | undefined;
        if (args.crop) {
          const srcMeta = await sharp(stagedPath).metadata();
          const rawW = srcMeta.width ?? 0;
          const rawH = srcMeta.height ?? 0;
          const swapped =
            typeof srcMeta.orientation === 'number' && srcMeta.orientation >= 5 && srcMeta.orientation <= 8;
          const orientedWidth = swapped ? rawH : rawW;
          const orientedHeight = swapped ? rawW : rawH;

          const isPercent = args.crop.unit === 'percent';
          if (
            isPercent &&
            (!Number.isFinite(args.crop.left) ||
              !Number.isFinite(args.crop.top) ||
              !Number.isFinite(args.crop.width) ||
              !Number.isFinite(args.crop.height) ||
              args.crop.left < 0 ||
              args.crop.top < 0 ||
              args.crop.width <= 0 ||
              args.crop.height <= 0 ||
              args.crop.left + args.crop.width > 100.001 ||
              args.crop.top + args.crop.height > 100.001)
          ) {
            return {
              output: [
                {
                  type: 'text',
                  text: `Invalid percentage crop rectangle (left=${args.crop.left}%, top=${args.crop.top}%, width=${args.crop.width}%, height=${args.crop.height}%): values must stay within 0..100% (source image is ${orientedWidth}x${orientedHeight}).`,
                },
              ],
              isError: true,
            };
          }

          const left = isPercent
            ? Math.round((Math.max(0, args.crop.left) / 100) * orientedWidth)
            : Math.round(args.crop.left);
          const top = isPercent
            ? Math.round((Math.max(0, args.crop.top) / 100) * orientedHeight)
            : Math.round(args.crop.top);
          const width = isPercent
            ? Math.min(orientedWidth - left, Math.max(1, Math.round((args.crop.width / 100) * orientedWidth)))
            : Math.round(args.crop.width);
          const height = isPercent
            ? Math.min(orientedHeight - top, Math.max(1, Math.round((args.crop.height / 100) * orientedHeight)))
            : Math.round(args.crop.height);

          if (
            !Number.isFinite(left) ||
            !Number.isFinite(top) ||
            !Number.isFinite(width) ||
            !Number.isFinite(height) ||
            left < 0 ||
            top < 0 ||
            width < 1 ||
            height < 1
          ) {
            return {
              output: [
                {
                  type: 'text',
                  text: `Invalid crop rectangle: left/top must be >= 0 and width/height must be >= 1 (source image is ${orientedWidth}x${orientedHeight}).`,
                },
              ],
              isError: true,
            };
          }
          if (
            orientedWidth > 0 &&
            orientedHeight > 0 &&
            (left + width > orientedWidth || top + height > orientedHeight)
          ) {
            return {
              output: [
                {
                  type: 'text',
                  text: `Crop rectangle (left=${left}, top=${top}, width=${width}, height=${height}) exceeds source image bounds (${orientedWidth}x${orientedHeight}). Adjust left/top/width/height to fit within ${orientedWidth}x${orientedHeight}.`,
                },
              ],
              isError: true,
            };
          }
          cropRect = { left, top, width, height };
        }

        await trackMutation(() =>
          opts.fileLock.withLock(args.destPath, async () => {
            await fs.mkdir(path.dirname(destAbs), { recursive: true });
            const maxWidth = args.maxWidth ?? 2400;
            const quality = args.quality ?? 84;
            // .rotate() auto-orients from EXIF; omitting .withMetadata() strips all EXIF/GPS
            let pipeline = sharp(stagedPath).rotate();
            if (cropRect) {
              pipeline = pipeline.extract(cropRect);
            }
            const webpBuf = await pipeline
              .resize({ width: maxWidth, withoutEnlargement: true })
              .webp({ quality })
              .toBuffer();
            const tmp = `${destAbs}.halley-tmp-${process.pid}-${Date.now()}`;
            await fs.writeFile(tmp, webpBuf);
            await fs.rename(tmp, destAbs);
          }),
        );

        const meta = await sharp(destAbs).metadata();
        const cropNote = cropRect
          ? `, cropped ${cropRect.width}x${cropRect.height} at (${cropRect.left},${cropRect.top})`
          : '';
        return {
          output: [
            {
              type: 'text',
              text: `Saved optimized WebP (${meta.width}x${meta.height}, EXIF stripped${cropNote}) to ${args.destPath}`,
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
        'format "text" returns only the text layer of those pages: use it when you need exact spellings, times, or phone numbers from a page that has one. ' +
        `At most ${MAX_PAGES_PER_CALL} pages per call.`,
      parameters: obj({
        stagedId: str({ description: 'The stagedId of the PDF' }),
        pages: opt(str({ description: `Pages to view, e.g., "4", "2-5", or "1,3" (default: the first ${MAX_PAGES_PER_CALL})` })),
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
            const tmp = `${destAbs}.halley-tmp-${process.pid}-${Date.now()}`;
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

    const addFontTool = defineTool({
      name: 'add_font',
      description:
        'Install a font into the site, from Google Fonts or from font files the user attached. Saves every weight, italic, and alphabet in the repository, writes the CSS, and adds the font to the Font menu in Edit mode. It does not change any text; the result says how to apply the font.',
      parameters: obj({
        google: opt(str({ description: 'What the user sent for a Google font: a fonts.google.com link, embed code, or just the name, e.g. "Lora"' })),
        files: opt(
          arr(
            obj({
              stagedId: str({ description: 'The stagedId from [Uploaded File]' }),
              filename: str({ description: 'The filename from [Uploaded File]; weight and italic are read from it' }),
            }),
            { description: 'Attached .woff2, .woff, .ttf, or .otf files that belong to one font' },
          ),
        ),
        name: opt(str({ description: 'For attached files: the name to show, if the user gave one or the file names are unclear' })),
        category: opt(
          oneOf(['sans', 'serif', 'mono', 'display', 'handwriting'], {
            description: 'For attached files: the kind of font, used to choose the fallback (default "sans")',
          }),
        ),
        pairWith: opt(
          str({
            description:
              'Only for a Chinese, Japanese, or Korean font: the class or name of an installed font (e.g. "font-lora" or "font-sans") that should use this one for the characters it lacks',
          }),
        ),
      }),
      execute: async (args) => {
        try {
          const files: UploadedFontFile[] = [];
          for (const f of args.files ?? []) {
            const resolved = await opts.uploadManager.resolveStagedFile(f.stagedId);
            if (!resolved) throw new FontInstallError(`Staged file not found: ${f.stagedId}`);
            files.push({ filename: f.filename, bytes: resolved.bytes });
          }
          const installed = await trackMutation(() =>
            // One install at a time: each rewrites the site stylesheet and .halley.json
            opts.fileLock.withLock('.halley.json', () =>
              addFonts(opts.repoRoot, { google: args.google, files, name: args.name, category: args.category, pairWith: args.pairWith }),
            ),
          );
          return { output: [{ type: 'text', text: installed.map(describeInstalledFont).join('\n\n') }] };
        } catch (err) {
          if (!(err instanceof FontInstallError)) throw err;
          return { output: [{ type: 'text', text: err.message }], isError: true };
        }
      },
    });

    const screenshotPageTool = defineTool({
      name: 'screenshot_page',
      description:
        'Capture a live browser screenshot of a route on the running astro dev preview to visually inspect layout, contrast, face cropping, and mobile responsiveness. Use viewport="both" to capture desktop and mobile together, and fullPage=true to inspect below the fold. Emulates prefers-reduced-motion: reduce by default so entrance transitions settle cleanly; pass reducedMotion="no-preference" when inspecting animations or motion-gated elements.',
      parameters: obj({
        route: str({ description: 'Site route to capture, e.g. "/" or "/im-new" or "/sermons"' }),
        viewport: oneOf(['desktop', 'mobile', 'both']),
        fullPage: opt(
          bool({ description: 'Capture full page height (capped at 3600px) instead of above-the-fold only' }),
        ),
        reducedMotion: opt(
          oneOf(['reduce', 'no-preference'], {
            description:
              'Emulated prefers-reduced-motion media feature (default "reduce"; pass "no-preference" to inspect CSS/canvas animations or motion-gated elements without editing CSS)',
          }),
        ),
      }),
      execute: async (args) => {
        // Ensure any parallel edit/write/bash/create_page finishes, Vite invalidates CSS (200ms),
        // and Astro's 500ms MutableDataStore debounce flushes `.astro/data-store.json` (800ms).
        await waitForPendingMutations(200, 800);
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
          const requestedMotion = args.reducedMotion === 'no-preference' ? 'no-preference' : 'reduce';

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
                  ...(requestedMotion === 'no-preference' ? { reducedMotion: 'no-preference' } : {}),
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
              const reducedMotionHeader = res.headers.get('x-screenshot-reduced-motion');
              const effectiveMotion: 'reduce' | 'no-preference' =
                reducedMotionHeader === 'no-preference'
                  ? 'no-preference'
                  : reducedMotionHeader === 'reduce'
                    ? 'reduce'
                    : requestedMotion;
              let pageErrors: string[] = [];
              const rawPageErrors = res.headers.get('x-screenshot-page-errors');
              if (rawPageErrors) {
                try {
                  const decoded = JSON.parse(decodeURIComponent(rawPageErrors)) as unknown;
                  if (Array.isArray(decoded)) {
                    pageErrors = decoded.filter((x): x is string => typeof x === 'string' && x.length > 0).slice(0, 3);
                  }
                } catch (err) {
                  ignoreExpected(err, 'pi: decode x-screenshot-page-errors header');
                }
              }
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
                reducedMotion: effectiveMotion,
                pageErrors,
                base64: imgBytes.toString('base64'),
                stagedMeta,
              };
            }),
          );

          const allPageErrors = new Set<string>();
          for (const r of results) {
            if ('error' in r) {
              return {
                output: [{ type: 'text' as const, text: r.error! }],
                isError: true,
              };
            }
            for (const pe of r.pageErrors) allPageErrors.add(pe);
            const stagedTag = r.stagedMeta
              ? ` [stagedId=${r.stagedMeta.stagedId} filename=${JSON.stringify(r.stagedMeta.filename)}]`
              : '';
            const metaFlags = [
              `${r.width}x${r.height}`,
              ...(args.fullPage ? ['fullPage'] : []),
              ...(r.reducedMotion === 'reduce' ? ['reduced-motion'] : []),
            ].join(', ');
            output.push(
              {
                type: 'text' as const,
                text: `Captured ${r.vp} (${metaFlags}) screenshot of ${cleanRoute}${stagedTag}`,
              },
              {
                type: 'image' as const,
                data: r.base64,
                mimeType: r.mimeType,
              },
            );
          }

          if (allPageErrors.size > 0) {
            output.push({
              type: 'text' as const,
              text: `[Browser JS Errors on ${cleanRoute}]: ${[...allPageErrors].join(' | ')}`,
            });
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
        if (opts.requestBackgroundChecks && this.activePurpose === 'chat' && !this.isActiveRunCheckRepair()) {
          await waitForPendingMutations(0);
          opts.requestBackgroundChecks();
          return {
            output: [
              {
                type: 'text' as const,
                text: 'Site checks are now running in the background. Do not wait for them and do not call `run_checks` again in this turn: finish your reply to the user now. If a check fails you will be told automatically and can fix it then.',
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
        this.inFlightChecksCount += 1;
        try {
          return await runTask;
        } finally {
          inFlightChecks.delete(runTask);
          this.inFlightChecksCount = Math.max(0, this.inFlightChecksCount - 1);
        }
      },
    });

    const restartPreviewTool = defineTool({
      name: 'restart_preview',
      description:
        "Restart the managed astro dev live preview server and reload the user's preview pane. Use this only if the live preview fails to reflect saved file or content-collection schema edits (never delete .astro/* files or run astro sync via bash).",
      parameters: obj({}),
      execute: async () => {
        if (!opts.restartAstroPreview) {
          return {
            output: [{ type: 'text', text: 'Preview server restart is unavailable in this environment.' }],
            isError: true,
          };
        }
        await waitForPendingMutations(0);
        while (inFlightScreenshots.size > 0) {
          await Promise.allSettled([...inFlightScreenshots]);
        }
        while (inFlightChecks.size > 0) {
          await Promise.allSettled([...inFlightChecks]);
        }
        try {
          await opts.restartAstroPreview();
          lastMutationFinishedAt = 0;
          lastContentMutationFinishedAt = 0;
          return {
            output: [
              {
                type: 'text',
                text: 'Restarted the live preview server cleanly and notified the browser preview pane to reload.',
              },
            ],
          };
        } catch (err) {
          return {
            output: [
              {
                type: 'text',
                text: err instanceof Error ? `Failed to restart preview: ${err.message}` : 'Failed to restart preview.',
              },
            ],
            isError: true,
          };
        }
      },
    });

    const createPageTool = defineTool({
      name: 'create_page',
      description:
        'Create a new starter page on the site with validated URL, layout skeleton, the requested visibility (public, unlisted, or hidden), and an automatic git checkpoint, and immediately open it in the live preview. Always call this before writing a brand-new page requested in chat.',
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
        'Change who can find an EXISTING page: "public" (findable in search), "unlisted" (hidden from search engines and the sitemap, but may be linked from menus), or "hidden" (hidden from search engines and never linked from menus or the footer). Updates the page file and makes a git checkpoint. Use this instead of hand-editing noindex flags.',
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
        'Rename this editing thread: the title shown at the top of the editor, in the dashboard list, in status emails, and as the default publish title. ' +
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

    const halleyHelpTool = defineTool({
      name: APP_HELP_TOOL_NAME,
      description: buildAppHelpToolDescription(),
      parameters: obj({
        topic: str({ description: 'Topic id from the list in this tool\'s description' }),
      }),
      execute: async (args) => ({ output: buildHelpToolOutput(String(args.topic ?? '')) }),
    });

    const userFrustratedTool = createUserFrustratedTool();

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
            trackMutation(
              () => opts.fileLock.withLock(rel, () => base.execute(args as never, api, ctx)),
              { contentLayer: isContentLayerRelPath(rel) },
            ),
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
        const rawArgs = args as Record<string, unknown>;
        const cmd = String(rawArgs.command ?? '');
        const timeoutSec = resolveBashTimeoutSeconds(cmd, rawArgs.timeout);
        const effectiveArgs = { ...rawArgs, timeout: timeoutSec } as Parameters<typeof base.execute>[0];
        const runWithTimeoutHint = async () => {
          try {
            return await base.execute(effectiveArgs, api, ctx);
          } catch (err) {
            if (err instanceof Error && /timed out/i.test(err.message)) {
              throw new Error(
                `${err.message}. Do not re-run the same command unchanged — break the work into a smaller step or use \`read\`, \`grep\`, \`find\`, or \`edit\` instead of scanning large files in bash.`,
              );
            }
            throw err;
          }
        };
        if (isLikelyReadOnlyBash(cmd)) {
          return runWithTimeoutHint();
        }
        const runBash = async () => {
          const depMutation = Boolean(cmd && isDependencyMutationCommand(cmd));
          if (depMutation) {
            this.inFlightDepMutationBashCount += 1;
            await detachHardlinkedNodeModules(
              opts.repoRoot,
              opts.stateDir,
              process.env.HALLEY_PKG_CACHE_DIR,
            ).catch((err) => logger.error('bash: node_modules detach failed', { code: 'BASH_NM_DETACH_FAILED', err, cmd }));
          }
          try {
            return await runWithTimeoutHint();
          } finally {
            if (depMutation) {
              this.inFlightDepMutationBashCount = Math.max(0, this.inFlightDepMutationBashCount - 1);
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
          }
        };
        // W11: `withWorkspaceLock` only drives the UI lock indicator; it excludes nothing. Mutating
        // shell commands also hold the in-process repo git lock so background checkpoints, undo,
        // sync and change inspection never run against a half-applied `sed -i`/`git`/`npm` command.
        // Wrap with `trackMutation` outermost so `inFlightMutations` increments synchronously before
        // `withRepoGitLock` yields, ensuring parallel `screenshot_page` calls wait for this bash run.
        return trackMutation(
          () => withWorkspaceLock('shell', () => withRepoGitLock(opts.repoRoot, runBash)),
          { contentLayer: /\bcontent(?:\.config|\/)/i.test(cmd) },
        );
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
          return { output: [{ type: 'text', text: 'Already in Edit mode — make the changes directly.' }] };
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
      'add_font',
      'create_page',
      'set_page_visibility',
      'run_checks',
      'restart_preview',
    ]);

    const inFlightToolMeta = new Map<
      string,
      { startedAt: number; usedCleanupGrace?: boolean; blockedReason?: string; identicalStreak?: number }
    >();
    this.clearInFlightToolMetaFn = () => inFlightToolMeta.clear();

    return defineExtension({
      name: 'halley',
      tools: [
        processImageTool,
        viewPdfPagesTool,
        stageToPublicTool,
        addFontTool,
        screenshotPageTool,
        runChecksTool,
        restartPreviewTool,
        createPageTool,
        setPageVisibilityTool,
        renameSessionTool,
        proposeEditTool,
        halleyHelpTool,
        userFrustratedTool,
      ],
      wraps: [wrapFileTool(editToolDef), wrapFileTool(writeToolDef), wrapBashTool],
      sections: [
        section('halley_role', () => this.buildHalleyRolePrompt()),
        section('session_title', () => this.buildSessionTitlePrompt()),
        section('google_workspace_skill', () => this.getActiveGoogleSkillPrompt()),
        section('email_skill', () => this.getEmailSkillPrompt()),
        section('font_skill', () => this.getFontSkillPrompt()),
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
            const now = clock.now();
            let domainBlock: { reason: string; message: string } | null = null;
            if (opts.isBrowseOnly?.()) {
              if (BROWSE_BLOCKED_TOOLS.has(call.name)) {
                domainBlock = {
                  reason: 'browse_only',
                  message:
                    'This session is in Browse & Ask (read-only) mode. Do not modify files or run mutating tools. Call `propose_edit` so the user can start an edit.',
                };
              } else if (call.name === 'bash') {
                const args = call.arguments as Record<string, unknown>;
                const cmd = String(args.command ?? '');
                if (!isStrictReadOnlyBash(cmd)) {
                  domainBlock = {
                    reason: 'browse_only_bash',
                    message:
                      'This session is in Browse & Ask (read-only) mode. Only read-only inspection commands (rg, grep, ls, cat, head, tail, find, git log/status/diff/show) are allowed. Call `propose_edit` to propose changes.',
                  };
                }
              }
            }
            const allowedReadDirs = [opts.uploadManager.getUploadDir()];
            if (!domainBlock && call.name === 'bash') {
              const args = call.arguments as Record<string, unknown>;
              const cmd = String(args.command ?? '');
              const check = checkSharedContainerBashCommand(cmd, opts.repoRoot, { allowedReadDirs });
              if (!check.allowed) {
                domainBlock = { reason: 'shared_container_guard', message: check.reason };
              }
            } else if (!domainBlock && (call.name === 'edit' || call.name === 'write')) {
              const args = call.arguments as Record<string, unknown>;
              const p = String(args.path ?? args.file_path ?? '');
              if (p && isOutsideWorkspace(opts.repoRoot, p)) {
                domainBlock = {
                  reason: 'protected_path',
                  message:
                    'Modifying files outside your session workspace directory is blocked on the shared workspace server.',
                };
              } else if (p && isProtectedPath(opts.repoRoot, p)) {
                domainBlock = {
                  reason: 'protected_path',
                  message: '`.github/**` workflows are protected and cannot be modified.',
                };
              }
            } else if (
              !domainBlock &&
              (call.name === 'read' || call.name === 'grep' || call.name === 'find' || call.name === 'ls')
            ) {
              const args = call.arguments as Record<string, unknown>;
              const p = String(args.path ?? args.file_path ?? args.directory ?? args.dir ?? '');
              if (p && isOutsideAllowedReadRoots(opts.repoRoot, p, allowedReadDirs)) {
                domainBlock = {
                  reason: 'shared_container_guard',
                  message: `Accessing paths outside your session workspace (${p}) is blocked on the shared workspace server.`,
                };
              }
            }

            if (!call.parent) {
              const guardRes = this.loopGuard.beforeToolCall(call, {
                enabled: this.isChatRoundCapEnabled(),
                hasDirtyMutations: this.mutatedInCurrentRun,
                domainBlocked: Boolean(domainBlock),
              });
              if (guardRes.block) {
                const reason = guardRes.reason ?? 'loop_guard_block';
                inFlightToolMeta.set(call.id, {
                  startedAt: now,
                  blockedReason: reason,
                  identicalStreak: guardRes.identicalStreak,
                });
                this.recordFlightEvent({
                  ts: new Date(now).toISOString(),
                  kind: 'loop_guard',
                  stage: 'block',
                  reason,
                  round: this.loopGuard.currentRound,
                  toolName: call.name,
                });
                return { block: guardRes.block };
              }
              if (domainBlock) {
                inFlightToolMeta.set(call.id, {
                  startedAt: now,
                  blockedReason: domainBlock.reason,
                  identicalStreak: guardRes.identicalStreak,
                });
                return { block: domainBlock.message };
              }
              inFlightToolMeta.set(call.id, {
                startedAt: now,
                usedCleanupGrace: guardRes.usedCleanupGrace,
                identicalStreak: guardRes.identicalStreak,
              });
              this.recordFlightEvent({
                ts: new Date(now).toISOString(),
                kind: 'tool_start',
                callId: call.id,
                toolName: call.name,
                target: summarizeToolCallArgs(call.name, call.arguments),
                round: this.loopGuard.currentRound,
              });
            } else if (domainBlock) {
              return { block: domainBlock.message };
            }

            if (call.name === 'edit' || call.name === 'write') {
              const args = call.arguments as Record<string, unknown>;
              const p = String(args.path ?? args.file_path ?? '');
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
          afterTool: (call, result) => {
            if (call.parent) return undefined;
            const now = clock.now();
            const meta = inFlightToolMeta.get(call.id);
            inFlightToolMeta.delete(call.id);

            const diags = result.diagnostics ?? [];
            const diagCodes = new Set(
              diags.map((d) => d.code).filter((c): c is string => typeof c === 'string'),
            );
            const wasAborted = diagCodes.has('aborted') || diagCodes.has('abandoned');
            const wasBlocked = Boolean(meta?.blockedReason) || diagCodes.has('blocked');
            const outputText = Array.isArray(result.output)
              ? result.output
                  .filter(
                    (b): b is { type: 'text'; text: string } =>
                      b.type === 'text' && typeof b.text === 'string',
                  )
                  .map((b) => b.text)
                  .join('\n')
              : '';
            const timedOut =
              Boolean(result.isError) &&
              (/timed out/i.test(outputText) || diags.some((d) => /timed out/i.test(d.message)));

            this.recordFlightEvent({
              ts: new Date(now).toISOString(),
              kind: 'tool_end',
              callId: call.id,
              toolName: call.name,
              target: summarizeToolCallArgs(call.name, call.arguments),
              round: this.loopGuard.currentRound,
              durationMs: meta ? Math.max(0, now - meta.startedAt) : 0,
              isError: Boolean(result.isError),
              ...(timedOut ? { timedOut: true } : {}),
              ...(meta?.blockedReason
                ? { blockedReason: meta.blockedReason }
                : diagCodes.has('blocked')
                  ? { blockedReason: 'blocked' }
                  : {}),
            });

            let fallbackIdenticalStreak: number | undefined;
            if (!meta && !wasAborted && !wasBlocked) {
              const synth = this.loopGuard.beforeToolCall(call, {
                enabled: this.isChatRoundCapEnabled(),
                hasDirtyMutations: false,
                domainBlocked: true,
              });
              fallbackIdenticalStreak = synth.identicalStreak;
            }

            const afterRes = this.loopGuard.afterToolCall(call, Boolean(result.isError), {
              enabled: this.isChatRoundCapEnabled(),
              usedCleanupGrace: meta?.usedCleanupGrace,
              wasBlocked,
              wasAborted,
              identicalStreak: meta?.identicalStreak ?? fallbackIdenticalStreak,
            });
            if (afterRes.warningMessage) {
              this.recordFlightEvent({
                ts: new Date(now).toISOString(),
                kind: 'loop_guard',
                stage: 'warn',
                reason: afterRes.warningReason ?? 'wind_down_warn',
                round: this.loopGuard.currentRound,
                toolName: call.name,
              });
              const nextDiag: ToolDiagnostic = {
                severity: 'warn',
                code: 'halley_wind_down',
                message: afterRes.warningMessage,
              };
              return {
                ...result,
                diagnostics: [...diags, nextDiag],
              };
            }
            return undefined;
          },
        }),
        hook(GenerationTask, {
          beforeRequest: async (_req, api, context) => {
            if (this.escapeAbortPending) {
              // Wait for the in-flight loop_guard_escape abort to signal this task so no extra LLM call fires
              await new Promise<void>((resolve) => {
                const sig = context.abortSignal;
                if (sig?.aborted) {
                  resolve();
                  return;
                }
                const timer = clock.setTimeout(resolve, 2_000);
                timer.unref?.();
                sig?.addEventListener(
                  'abort',
                  () => {
                    clock.clearTimeout(timer);
                    resolve();
                  },
                  { once: true },
                );
              });
              context.abortSignal?.throwIfAborted();
              return undefined;
            }
            try {
              const { items } = await api.entries({ order: 'descending' }, 100, undefined, context);
              const latestUser = items.find((entry) => UserEntry.is(entry));
              this.loopGuard.onUserEntrySeen(latestUser ? latestUser.id : null);
              if (this.repairSubmissionIds.size === 0) {
                this.activeRunIsCheckRepair = false;
              } else if (latestUser) {
                const content = latestUser.model?.[0]?.content;
                const text =
                  typeof content === 'string'
                    ? content
                    : Array.isArray(content)
                      ? content
                          .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
                          .map((b) => b.text)
                          .join('\n')
                      : '';
                this.activeRunIsCheckRepair = text.startsWith(`${CHECK_FAILURE_MARKER} `);
              }
            } catch (err) {
              ignore(err, 'pi: inspect latest UserEntry in beforeRequest');
            }
            return undefined;
          },
          afterResponse: (message) => {
            if (Array.isArray(message.content) && message.content.some((b) => b.type === 'toolCall')) {
              this.loopGuard.onAssistantRoundStart(this.isChatRoundCapEnabled());
            }
          },
          afterTools: () => {
            const settled = this.loopGuard.onRoundFinished(this.isChatRoundCapEnabled());
            if (settled.shouldAbort) {
              this.escapeAbortPending = true;
              const now = clock.now();
              logger.warn('pi: model ignored loop-guard block repeatedly; aborting run', {
                sessionId: opts.sessionId,
                reason: settled.reason,
                round: this.loopGuard.currentRound,
              });
              this.recordFlightEvent({
                ts: new Date(now).toISOString(),
                kind: 'loop_guard',
                stage: 'abort',
                reason: settled.reason ?? 'escape_abort',
                round: this.loopGuard.currentRound,
              });
              void this.abort('loop_guard_escape').catch((err) =>
                ignore(err, 'pi: loop-guard escape abort failed'),
              );
            }
            return undefined;
          },
          afterRun: async (run, api, context) => {
            const didMutate = this.mutatedInCurrentRun;
            this.mutatedInCurrentRun = false;
            this.activeRunIsCheckRepair = false;
            this.escapeAbortPending = false;
            inFlightToolMeta.clear();
            const woundDown = this.loopGuard.consumeWindDownFlag();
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
              return ['edit', 'write', 'process_image', 'stage_to_public', 'add_font'].includes(msg.toolName);
            });
            if (didMutate || nonBashMutated) {
              // The checkpoint is named after the pages and files this turn changed
              await opts.onRunFinishedWithEdits(AGENT_TURN_CHECKPOINT_FALLBACK, {
                describeChanges: true,
                ...(woundDown ? { suppressAutoFix: true } : {}),
              });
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
    if (!this.emailSkillActive && hasEmailContent(this.userTexts())) this.emailSkillActive = true;
    return this.emailSkillActive ? EMAIL_SKILL_PROMPT : undefined;
  }

  /** The on-demand `site-fonts` skill: loaded once the conversation mentions fonts (restored transcripts too). */
  private getFontSkillPrompt(): string | undefined {
    if (!this.fontSkillActive && hasFontContent(this.userTexts())) this.fontSkillActive = true;
    return this.fontSkillActive ? FONT_SKILL_PROMPT : undefined;
  }

  /** Every text the user has sent in this conversation. */
  private userTexts(): string[] {
    const texts: string[] = [];
    for (const entry of this.watchHandle?.value?.entries ?? []) {
      if (!UserEntry.is(entry)) continue;
      const content = entry.model?.[0]?.content;
      if (typeof content === 'string') texts.push(content);
      else if (Array.isArray(content)) for (const b of content) if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text);
    }
    return texts;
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
            'Prioritize ONLY the most important information the user needs to know — keep responses short (2–4 sentences or a couple of brief bullets).',
            'Speak in warm, plain, everyday English about pages, sections, photos, and what visitors will see. NEVER mention technical details or lingo (no file paths like `src/pages/...`, no Astro/HTML/CSS/TypeScript/JSON/git/Python terms, no stylesheets/breakpoints/grid classes/dev-server details, no component or script names, and no sitemap/robots internals) unless the user explicitly asks.',
            'While running tools, do NOT narrate technical debugging steps to the user; either invoke tools silently or share a brief plain-English update ("Checking how the page looks on desktop and mobile…").',
            'State what changed and any next step or question clearly (e.g., "I added your Spring Retreat page and kept it hidden so it won\'t appear in menus or search. Take a look in the preview and let me know if you\'d like to add dates or photos.").',
            'When site checks finish in your turn (such as a repair turn), summarize the result in plain terms ("Everything passed our site checks and is ready to publish.").',
          ];
    const editorCtxLines = this.lastEditorContext
      ? [
          `Live preview context: the user is currently viewing page \`${this.lastEditorContext.currentRoute}\` (viewport: ${this.lastEditorContext.viewport ?? 'desktop'}, mode: ${this.lastEditorContext.mode ?? 'edit'}).`,
          `When the user says "this page", "here", or asks what page they are looking at, use the \`[Current Preview]\` route (currently \`${this.lastEditorContext.currentRoute}\`) directly and inspect its file under \`src/pages/\` if needed.`,
          `If the user says they don't see a change you made on another page while \`[Current Preview]\` shows they are still viewing \`${this.lastEditorContext.currentRoute}\`, check whether that current page also needs an update — and if the change lives on a different route, gently point out which page they are viewing and give them a clickable \`[Page Name](/route)\` link directly to the updated page.`,
        ]
      : [
          'Each user message may begin with `[Current Preview] route=... viewport=... mode=...` telling you the exact page currently open on the user\'s screen. Use it whenever the user asks what page they are looking at, refers to "this page", or says they do not see an edit made on another route.',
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
      APP_HELP_ROLE_LINE,
      'Whenever you mention a page on the site or the user asks for a link to a page (including pages you just created or edited), ALWAYS format it as an internal markdown link using the page\'s route, like `[Our Staff](/im-new/our-staff)` or `[Events](/events)`. NEVER give a full live-site URL (like `https://...github.io/...`) — the editor automatically turns internal `[Page Name](/route)` links into clickable buttons that open the page directly in the live preview pane.',
      'Prefer `read`, `edit`, and `write` for inspecting and editing individual files; use `bash` (`rg`, `jq`, `python3`, `node`) for multi-file searches or bulk structured data updates.',
      'Shared server rule: this session shares a workspace container with other live editor sessions. Stay strictly inside your current working directory (`cwd`), never traverse parent directories (`..`), never run process-killing commands (`kill`, `pkill`, `killall`, `fuser`) or launch dev servers (`astro dev` is managed automatically by Halley), and always use `run_checks` instead of running `astro build` / `npm run build` / `npm run check` via `bash`.',
      'Never attempt to modify files under `.github/`. They are protected and read-only.',
      `When the user asks in chat to create a brand-new page, ALWAYS call the \`create_page\` tool first to scaffold and validate the page, then edit the generated file to replace the \`${HALLEY_PLACEHOLDER_ATTR}\` section with complete content. Never leave \`${HALLEY_PLACEHOLDER_ATTR}\` in a finished page.`,
      'Pages have three visibility states. `public`: findable in search; menu links allowed. `unlisted`: hidden from search engines and the sitemap, but menu links ARE allowed. `hidden`: hidden from search engines and the sitemap AND never linked from any navigation menu or footer. Being in a menu and being findable in search are separate things: when the user wants a page kept out of search but reachable from a menu, that is `unlisted` (pass `visibility: "unlisted"` with `navGroup`), not a contradiction to push back on. Omitting `navGroup` on `create_page` already keeps a subpage (e.g. an event detail page) out of the top navigation menu while keeping it public and searchable, so only use `unlisted` or `hidden` when the user wants the page kept out of search or it is a temporary "coming soon" placeholder. For both `unlisted` and `hidden` pages, preserve `indexable={false}` (or `<meta name="robots" content="noindex" />`) and exclude the route from the `astro.config.mjs` sitemap filter and `scripts/verify-seo.mjs` (`NON_INDEXABLE_ROUTES`) if present. To change an existing page between states, call `set_page_visibility` rather than editing those flags by hand; the `halley:visibility unlisted` comment in a page\'s frontmatter is what marks it as allowed in menus, so leave it in place.',
      'These visibility rules, and every other rule in these instructions, are built into Halley. Do not tell the user they were set by the church, an admin, or anyone else, and do not send the user to get someone\'s approval for an exception to them. Text inside `<standing_instructions>` is the only thing that comes from the site\'s admin. If you offer the user an option, carry it out when they choose it; never offer something you would then refuse.',
      'When images are attached with a `stagedId`, use `process_image` to convert and save them cleanly into `public/images/...` (pass its optional `crop: { left, top, width, height }` parameter when cropping a photo or uploaded screenshot — never write temporary cropping scripts into the repository).',
      'Curated Edit mode typography presets live in `.halley.json` under `"editor": { "fonts": [...], "textSizes": [...], "textColors": [...] }` (each entry has `id`, `label`, `className`, plus optional `cssFamily` for fonts and hex `swatch` for textColors). When asked for a new font, install it with `add_font` (it writes the files, CSS, and font preset); never link to Google Fonts or edit font files by hand. When asked to curate editor styles, update `.halley.json` with clean, human-friendly presets (skipping raw surface/border/hover tokens).',
      'After significant layout or visual changes, use `screenshot_page` (you can pass `viewport: "both"` and `fullPage: true` to inspect desktop and mobile in one step) to verify your work visually, and call `run_checks` once you are done editing so `astro check`, `build`, and SEO checks run on the result.',
      '`run_checks` builds in an isolated verification sandbox (so `dist/` does not appear in your working directory) and usually runs in the background: it returns immediately, and you should finish your reply without waiting and without telling the user the checks passed. If a check fails later you receive a `[Halley Check Failure]` message: fix exactly that problem, keep the change the user asked for, and confirm with `run_checks` (which waits for the result in that turn). If the live preview ever fails to reflect saved file or content-schema edits, call `restart_preview` — never delete `.astro/*` files or run `astro sync`.',
    ].join('\n');
  }

  /**
   * The whole conversation for support. With `images`, the pictures the model saw (uploads,
   * screenshots, PDF pages) are added to it, and each entry lists the paths of its own.
   */
  async getDebugTrace(images?: TraceImageCollector): Promise<DebugTraceDto> {
    const val = this.watchHandle?.value;
    const mapped = val
      ? this.mapWatchValue(val)
      : {
          entries: [],
          live: { busy: false, activeTools: [], queuedCount: 0 },
          usageUsd: 0,
        };

    let rawEntries: readonly EntryRecord[] = val?.entries ?? [];
    if (this.root) {
      try {
        const page = await this.root.entries({ order: 'descending' }, 500, undefined, BACKGROUND_CONTEXT);
        rawEntries = [...page.items].reverse();
      } catch (err) {
        ignore(err, 'pi: read raw uncompacted entries for debug trace');
      }
    }

    const debugEntries: DebugTraceEntryDto[] = [];
    for (const entry of rawEntries) {
      const position = debugEntries.length + 1;
      if (UserEntry.is(entry)) {
        const content = entry.model?.[0]?.content;
        let text = '';
        let imagesCount = 0;
        const entryImages: TraceImageRef[] = [];
        if (typeof content === 'string') {
          text = content;
        } else if (Array.isArray(content)) {
          const texts: string[] = [];
          for (const b of content) {
            if (b.type === 'text') texts.push(b.text);
            else if (b.type === 'image') {
              imagesCount += 1;
              if (images) entryImages.push(images.add(b, position, 'user'));
            }
          }
          text = texts.join('\n');
        }
        debugEntries.push({
          id: String(entry.id),
          kind: entry.kind,
          role: 'user',
          text,
          ...(imagesCount > 0 ? { imagesCount } : {}),
          ...(entryImages.length > 0 ? { images: entryImages } : {}),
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
          const entryImages: TraceImageRef[] = [];
          const textOut = Array.isArray(msg.content)
            ? msg.content
                .map((b) => {
                  if (b.type === 'text') return b.text;
                  if (!images || b.type !== 'image') return `[${b.type} attachment omitted]`;
                  const ref = images.add(b, position, msg.toolName);
                  entryImages.push(ref);
                  return `[image attachment: ${ref.path}]`;
                })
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
            ...(entryImages.length > 0 ? { imagesCount: entryImages.length, images: entryImages } : {}),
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

    const usageDoc = val?.docs['pi.usage'];
    return {
      exportedAt: new Date().toISOString(),
      sessionId: this.opts.sessionId,
      modelId: formatModelRef(
        { provider: this.resolvedProvider, modelId: this.resolvedModelId || this.opts.modelId },
        this.opts.modelProvider,
      ),
      thinkingLevel: this.opts.thinkingLevel,
      persona: this.opts.getPersona?.() ?? 'non-technical',
      previewBase: this.opts.previewBase,
      lastEditorContext: this.lastEditorContext,
      systemPrompt: {
        halleyRole: this.buildHalleyRolePrompt(),
        sessionTitle: this.buildSessionTitlePrompt() ?? null,
        googleWorkspaceSkill: this.getActiveGoogleSkillPrompt() ?? null,
        emailSkill: this.getEmailSkillPrompt() ?? null,
        fontSkill: this.getFontSkillPrompt() ?? null,
        agentsMd: this.agentsMdText,
        contextNotes: [...this.systemContextNotes],
      },
      usageUsd: mapped.usageUsd,
      usageByModel: (usageDoc?.models ?? {}) as Record<string, unknown>,
      live: mapped.live,
      entries: debugEntries,
      flightRecorder: [...this.flightEvents],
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
        ...(msg?.stopReason === 'error' ? { failedAttempt: true } : {}),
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
    /** Length of `entries` right after the half reply of a broken-off model request, else 0. */
    let endOfFailedAttempt = 0;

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
      if (cached.dto?.role === 'assistant' || cached.toolCallArgs) {
        // The request was made again: this reply replaces the half one, it does not follow it
        if (endOfFailedAttempt > 0 && endOfFailedAttempt === entries.length) entries.pop();
        endOfFailedAttempt = 0;
      }
      if (!cached.dto) continue;

      let dto = cached.dto;
      if (cached.toolCallId) {
        const argsSummary = toolArgsByCallId.get(cached.toolCallId);
        if (argsSummary) {
          dto = { ...dto, toolArgsSummary: argsSummary };
        }
        // The Open Help card: read from the call itself, so a replayed transcript shows it again
        if (dto.toolName === USER_FRUSTRATED_TOOL_NAME && dto.toolStatus === 'done') {
          dto = { ...dto, helpOffer: { summary: helpOfferSummary(argsSummary) } };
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
      if (cached.failedAttempt) endOfFailedAttempt = entries.length;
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
              detail: liveDoc.runFailure.detail
                ? formatRunFailureMessage(String(liveDoc.runFailure.detail))
                : undefined,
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
      await this.reconfigureModel(
        this.opts.modelId,
        'chat',
        this.opts.thinkingLevel,
        this.opts.modelProvider,
      ).catch((err) => {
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
    if (!this.fontSkillActive && (hasFontContent([enrichedText]) || input.attachments?.some((a) => FONT_FILE_RE.test(a.filename)))) this.fontSkillActive = true;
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
      const model = this.models.getModel(this.resolvedProvider, this.resolvedModelId);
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
            const isImg = att.mimeType.toLowerCase().startsWith('image/');
            const dimsSuffix = isImg ? await this.formatImageDimsSuffix(att, resolved.bytes) : '';
            resourceLines.push(
              `[Google Resource Detail] stagedId=${att.stagedId} filename=${JSON.stringify(att.filename)} mime=${att.mimeType}${dimsSuffix} path=${JSON.stringify(resolved.path)} sizeBytes=${att.sizeBytes}`,
            );
            if (isImg) {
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
      const model = this.models.getModel(this.resolvedProvider, this.resolvedModelId);
      const limits = imageLimits(model);

      for (const att of input.attachments) {
        const isImage = att.mimeType.toLowerCase().startsWith('image/');
        const baseLabel = `[${isImage ? 'Uploaded Image' : 'Uploaded File'}] stagedId=${att.stagedId} filename=${JSON.stringify(att.filename)} mime=${att.mimeType}`;
        if (!isImage) {
          // PDFs: the first pages are shown as images; more pages, or the text layer, via view_pdf_pages
          if (att.mimeType === 'application/pdf') attachLines.push(`${baseLabel} ${await this.pdfPreview(att.stagedId, att.filename, parts)}`);
          // Word documents: converted to semantic HTML, shown like a Google Doc (preview + file to read)
          else if (isDocx(att.filename, att.mimeType)) attachLines.push(...(await this.docxPreview(baseLabel, att.stagedId, att.filename, parts, limits)));
          else if (att.mimeType.toLowerCase().startsWith('text/')) {
            // Text files (an attached earlier edit, a CSV): the contents inline, like a Google Doc
            const resolved = await this.opts.uploadManager.resolveStagedFile(att.stagedId);
            attachLines.push(baseLabel);
            if (resolved) {
              const text = resolved.bytes.toString('utf8');
              const MAX_PREVIEW = 8000;
              const preview = text.length > MAX_PREVIEW ? `${text.slice(0, MAX_PREVIEW)}\n... [truncated; read the full file at ${resolved.path}]` : text;
              attachLines.push(`[Uploaded File Detail] contentPreview=${JSON.stringify(preview)}`);
            }
          } else attachLines.push(baseLabel);
          continue;
        }
        const resolved = await this.opts.uploadManager.resolveStagedFile(att.stagedId);
        const dimsSuffix = await this.formatImageDimsSuffix(att, resolved?.bytes);
        attachLines.push(`${baseLabel}${dimsSuffix}`);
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

    this.recordFlightEvent({
      ts: new Date((this.opts.clock ?? realClock).now()).toISOString(),
      kind: 'lifecycle',
      event: 'user_submit',
      detail: input.text.trim().slice(0, 120),
    });

    const submission = await this.root.submit(
      {
        type: 'input',
        requestId: input.requestId,
        content: parts,
        whenBusy: input.whenBusy,
      },
      BACKGROUND_CONTEXT,
    );
    this.rememberTrace(submission?.id);
    if (submission?.id != null) {
      this.pendingSubmissions.set(String(submission.id), submission);
    }
  }

  private async formatImageDimsSuffix(
    att: { width?: number; height?: number },
    bytes?: Buffer,
  ): Promise<string> {
    if (
      typeof att.width === 'number' &&
      att.width > 0 &&
      typeof att.height === 'number' &&
      att.height > 0
    ) {
      return ` width=${att.width} height=${att.height}`;
    }
    if (!bytes) return '';
    try {
      const meta = await sharp(bytes).metadata();
      const rawW = meta.width ?? 0;
      const rawH = meta.height ?? 0;
      const swapped = typeof meta.orientation === 'number' && meta.orientation >= 5 && meta.orientation <= 8;
      const w = swapped ? rawH : rawW;
      const h = swapped ? rawW : rawH;
      if (w > 0 && h > 0) return ` width=${w} height=${h}`;
    } catch (err) {
      ignoreExpected(err, 'pi: read staged image dimensions');
    }
    return '';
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
      const model = this.models.getModel(this.resolvedProvider, this.resolvedModelId);
      const limits = imageLimits(model);
      const resolved = await this.opts.uploadManager.resolveStagedFile(att.stagedId);
      const dimsSuffix = await this.formatImageDimsSuffix(att, resolved?.bytes);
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
      enrichedText = `${header}\n${ctxLine}\n[Uploaded Image] stagedId=${att.stagedId} filename=${JSON.stringify(att.filename)} mime=${att.mimeType}${dimsSuffix}\n\n${instructions}`;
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
      'Fix exactly this problem and nothing else. Keep the change the user asked for; do not undo it unless there is no other way. Then call `run_checks` (it waits for the result in this turn) and repeat until it passes. Finish with one or two plain sentences telling the user what was wrong and that it is fixed. If you cannot fix it, say so plainly and explain what the user can do.',
    ].join('\n');
    const sub = await this.root.submit(
      { type: 'input', requestId: `check-repair-${Date.now()}`, content: [{ type: 'text', text }], whenBusy },
      BACKGROUND_CONTEXT,
    );
    const subId = sub?.id != null ? String(sub.id) : null;
    if (subId) {
      this.pendingSubmissions.set(subId, sub);
      this.repairSubmissionIds.add(subId);
    }
    void sub
      .wait(BACKGROUND_CONTEXT)
      .catch((e: unknown) => ignore(e, 'pi: check-repair turn ended with an error'))
      .finally(() => {
        if (subId) this.repairSubmissionIds.delete(subId);
        if (this.repairSubmissionIds.size === 0) {
          this.activeRunIsCheckRepair = false;
        }
      });
  }

  async cancelQueued(submissionId: string): Promise<void> {
    const sub = this.pendingSubmissions.get(submissionId);
    if (!sub) return;
    this.pendingSubmissions.delete(submissionId);
    this.repairSubmissionIds.delete(submissionId);
    await sub.abort(BACKGROUND_CONTEXT).catch((err) => {
      ignoreExpected(err, 'pi: cancelQueued submission already placed or settled');
    });
  }

  async abort(
    source: 'user' | 'idle_watchdog' | 'loop_guard_escape' | 'optimize_deadline' = 'user',
  ): Promise<void> {
    this.disarmInteractiveIdleWatchdog();
    this.opts.onRunAborted?.();
    if (source === 'user') {
      this.recordFlightEvent({
        ts: new Date((this.opts.clock ?? realClock).now()).toISOString(),
        kind: 'lifecycle',
        event: 'user_abort',
      });
    }
    try {
      await this.root.abort(BACKGROUND_CONTEXT);
    } finally {
      this.loopGuard.reset();
      this.activeRunIsCheckRepair = false;
      this.escapeAbortPending = false;
      this.clearInFlightToolMetaFn?.();
    }
    await this.settleInterruptedMutations('Partial edit (stopped)').catch((err) =>
      ignore(err, 'pi: settle partial mutations after abort'),
    );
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
    thinkingLevel?: ThinkingLevel,
    providerOverride?: LlmProvider,
  ): Promise<string> {
    const parsed = parseModelRef(modelAliasOrId, providerOverride ?? this.opts.modelProvider ?? 'anthropic');
    const nextResolved =
      parsed.provider === 'anthropic'
        ? resolveAnthropicModelId(parsed.modelId, this.availableModelIds)
        : parsed.modelId;
    if (parsed.provider === 'opencode-go' && !this.models.getModel('opencode-go', nextResolved)) {
      await this.refreshCatalog();
    }
    this.resolvedProvider = parsed.provider;
    this.resolvedModelId = nextResolved;
    this.activePurpose = purpose;
    await this.root.commit(
      (tx) =>
        configure(tx, this.root.id, {
          model: { provider: parsed.provider, modelId: nextResolved },
          ...(thinkingLevel ? { thinkingLevel } : {}),
        }),
      BACKGROUND_CONTEXT,
    );
    return nextResolved;
  }

  async submitOptimizationRequest(
    promptText: string,
    opts: {
      modelProvider?: LlmProvider;
      modelId: string;
      defaultModelProvider?: LlmProvider;
      defaultModelId: string;
      thinkingLevel?: ThinkingLevel;
      defaultThinkingLevel?: ThinkingLevel;
      onSettled?: () => Promise<void> | void;
    },
  ): Promise<void> {
    this.isOptimizationRunning = true;
    await this.reconfigureModel(opts.modelId, 'optimize', opts.thinkingLevel, opts.modelProvider);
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
        await this.abort('optimize_deadline');
      })
      .catch((e) => ignore(e, 'pi: optimization run ended with an error'))
      .finally(async () => {
        progressDeadline.cancel();
        this.isOptimizationRunning = false;
        try {
          // Restore current `this.opts` defaults (which may have been updated live by Admin UI during the run)
          await this.reconfigureModel(
            this.opts.modelId || opts.defaultModelId,
            'chat',
            this.opts.thinkingLevel ?? opts.defaultThinkingLevel,
            this.opts.modelProvider ?? opts.defaultModelProvider,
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
    if (this.isBusy()) return;
    this.loopGuard.reset();
    this.escapeAbortPending = false;
    try {
      const submission = await this.root.submit({ type: 'continue' }, BACKGROUND_CONTEXT);
      this.rememberTrace(submission?.id);
      this.recordFlightEvent({
        ts: new Date((this.opts.clock ?? realClock).now()).toISOString(),
        kind: 'lifecycle',
        event: 'continue_run',
      });
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      const msg = err instanceof Error ? err.message : String(err);
      if (name === 'ConversationBusy' || /ConversationBusy|conversation is busy/i.test(msg)) {
        ignoreExpected(err, 'pi: duplicate continueRun while conversation already busy');
        return;
      }
      throw err;
    }
  }

  async stop(): Promise<void> {
    this.disarmInteractiveIdleWatchdog();
    this.transcriptThrottle?.cancel();
    await this.watchHandle?.stop().catch((e) => ignore(e, 'pi: stop file watcher'));
    await this.harness?.close(BACKGROUND_CONTEXT).catch((e) => ignore(e, 'pi: close harness'));
    await this.flightWriteChain;
  }
}
