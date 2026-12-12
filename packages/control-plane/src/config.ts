import path from 'node:path';
import {
  DEFAULT_ESCALATION_MODEL_ID,
  DEFAULT_MODEL_ID,
  ImprovementsLevelSchema,
  isLlmProvider,
  isThinkingLevel,
  parseModelRef,
  type ImprovementsLevel,
  type LlmProvider,
  type ThinkingLevel,
} from '@halley/shared';

export interface HalleyConfig {
  port: number;
  publicUrl: string;
  dataDir: string;
  repo: string; // owner/name
  baseBranch: string;
  /** Optional GitHub Actions workflow filename or name used to confirm live site deployment. */
  deployWorkflow: string;
  /**
   * Merge the publish PR as soon as it is opened instead of waiting for its CI run. The commit has
   * already passed Halley's local checks; if GitHub refuses the merge, Halley waits for CI as usual.
   */
  publishSkipCi: boolean;
  /** Optional override for live site URL used in Live vs Draft screenshots (defaults to https://<owner>.github.io/<repo> from HALLEY_REPO; "none" disables). */
  liveSiteUrl: string;
  githubAppId: string;
  githubAppPrivateKey: string;
  githubAppInstallationId: string;
  githubToken: string;
  /**
   * Separate credential used ONLY to create optimizer workflow branches (needs Contents and
   * Workflows write). Keeping it apart means the main credential never holds the Workflows
   * permission, so GitHub itself still rejects any session push that touches a workflow file.
   */
  workflowGithubToken: string;
  /** Optional narrow token (Actions read & write only) used when a person asks to re-run a GitHub workflow. */
  actionsGithubToken: string;
  gitBotName: string;
  gitBotEmail: string;
  googleClientId: string;
  googleClientSecret: string;
  adminEmails: string[];
  allowedEmails: string[];
  allowedDomains: string[];
  sessionSecret: string;
  anthropicApiKey: string;
  anthropicBaseUrl: string;
  opencodeApiKey: string;
  opencodeGoBaseUrl: string;
  githubApiBaseUrl: string;
  modelProvider: LlmProvider;
  modelId: string;
  thinkingLevel: ThinkingLevel;
  conflictModelId: string;
  escalationModelId: string;
  escalationThinkingLevel: ThinkingLevel;
  escalationMaxUsd: number;
  dailyCostCapUsd: number;
  workspaceHostUrl: string;
  workspaceHostSecret: string;
  maxActiveWorkspaces: number;
  controlPlaneInternalUrl: string;
  workspaceIdleTimeoutMs: number;
  browserIdleTimeoutMs: number;
  archiveRetentionDays: number;
  nodeModulesPruneDays: number;
  browseRetentionDays: number;
  browseExpiringWarningDays: number;
  browseEmptyCleanupMinutes: number;
  warmPoolSize: number;
  /** spend_events rows older than this are rolled up and deleted by the reaper. */
  spendEventRetentionDays: number;
  /** Online SQLite backup cadence (0 disables). */
  dbBackupIntervalMs: number;
  /** Number of daily backups kept in <dataDir>/backups. */
  dbBackupKeep: number;
  /** JSON API request body cap (bytes). */
  apiBodyLimitBytes: number;
  /** Upload route body cap (bytes); matches the runner's 25 MB upload limit. */
  uploadBodyLimitBytes: number;
  devLoginEnabled: boolean;
  devLocalRepo: string;
  webDistDir: string;
  // ---- Self-improvement (docs/self-improvement.md). Everything is inert while the level is `off`. ----
  /** `HALLEY_IMPROVEMENTS`: `off` (default), `reports` (reports only) or `full` (developer + canary). */
  improvementsLevel: ImprovementsLevel;
  /** Code repository (`owner/name`) the developer pushes branches to and opens pull requests on. */
  codeRepo: string;
  codeBaseBranch: string;
  /** Optional main repository a fix may also be offered to; empty = never. */
  codeUpstreamRepo: string;
  /** Tests and local development: a local git repository used in place of GitHub for the code repository. */
  devLocalCodeRepo: string;
  /** Commit of the code repository production runs (default: the image's build SHA; empty when unknown). */
  deployedCommit: string;
  /** Remote canary workspaces host; empty = a second local supervisor under `<dataDir>/canary`. */
  canaryWorkspaceHostUrl: string;
  /** Remote developer service; empty = a local one under `<dataDir>/developer`. */
  developerUrl: string;
  /** Shared volume the developer writes builds to (the control plane serves static files from it only). */
  buildsDir: string;
  developerModel: string;
  /** Empty = the chat model in use when triage runs. */
  developerTriageModel: string;
  /** Empty = the escalation model in use when the reviewer runs. */
  developerReviewModel: string;
  /** Daily cap for the developer across all users (the admin screen can change it later). */
  developerDailyCapUsd: number;
  /** Whether the developer's background checks include the browser tests. */
  developerRunE2e: boolean;
}

/**
 * Derives the default GitHub Pages URL for an `owner/repo` slug:
 * - Project site: `https://<owner>.github.io/<repo>`
 * - User/org site (`<owner>.github.io`): `https://<owner>.github.io`
 */
export function deriveGitHubPagesUrl(repo: string): string | null {
  const parts = repo.trim().split('/').filter(Boolean);
  if (parts.length !== 2) return null;
  const [owner, repoName] = parts;
  if (!owner || !repoName) return null;
  const host = `${owner.toLowerCase()}.github.io`;
  if (repoName.toLowerCase() === host) {
    return `https://${host}`;
  }
  return `https://${host}/${repoName}`;
}

/**
 * Resolves the live site base URL used for Live vs Draft screenshots.
 * Precedence:
 * 1. `HALLEY_LIVE_SITE_URL` (`none`/`off` disables; any other value overrides)
 * 2. Derived GitHub Pages URL from `HALLEY_REPO` (`https://<owner>.github.io/<repo>`)
 * 3. Fallback to `detectedSiteUrl` from `astro.config.*` if `HALLEY_REPO` is not `owner/repo`
 */
export function resolveLiveSiteUrl(
  config: Pick<HalleyConfig, 'liveSiteUrl' | 'repo'>,
  detectedSiteUrl?: string | null,
): string | null {
  const envLive = config.liveSiteUrl.trim().replace(/\/+$/, '');
  if (envLive.toLowerCase() === 'none' || envLive.toLowerCase() === 'off') {
    return null;
  }
  if (envLive) {
    return envLive;
  }
  return deriveGitHubPagesUrl(config.repo) || detectedSiteUrl?.trim().replace(/\/+$/, '') || null;
}

function splitCsv(val: string | undefined): string[] {
  return (val ?? '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * Reads a numeric env var. Unset/empty → `fallback`. Anything else must be a finite number within
 * [min, max] (and an integer when `integer`), otherwise loadConfig fails loudly naming the variable:
 * a typo like `WORKSPACE_IDLE_TIMEOUT_MS=20m` used to become NaN and silently disable reaping.
 */
export function envNumber(
  name: string,
  fallback: number,
  opts: { min?: number; max?: number; integer?: boolean } = {},
  env: NodeJS.ProcessEnv = process.env,
): number {
  const raw = env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw.trim());
  const { min = -Infinity, max = Infinity, integer = false } = opts;
  if (!Number.isFinite(value) || (integer && !Number.isInteger(value)) || value < min || value > max) {
    const range = [
      integer ? 'an integer' : 'a number',
      Number.isFinite(min) ? `>= ${min}` : '',
      Number.isFinite(max) ? `<= ${max}` : '',
    ]
      .filter(Boolean)
      .join(' ');
    throw new ConfigError(`Invalid ${name}=${JSON.stringify(raw)}: expected ${range}`);
  }
  return value;
}

export { DEFAULT_ESCALATION_MODEL_ID, DEFAULT_MODEL_ID };

function validateHttpUrl(name: string, raw: string): string {
  const cleaned = raw.trim().replace(/\/+$/, '');
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new ConfigError(`Invalid ${name}=${JSON.stringify(raw)}: expected a valid http(s) URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ConfigError(`Invalid ${name}=${JSON.stringify(raw)}: expected http:// or https:// URL`);
  }
  return cleaned;
}

const TRUTHY = ['1', 'true', 'yes', 'on'];
const FALSY = ['0', 'false', 'no', 'off'];

/** Reads a boolean env var. Unset/empty → `fallback`; anything unrecognised fails loudly. */
export function envBoolean(name: string, fallback: boolean, env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = (env[name] ?? '').trim().toLowerCase();
  if (!raw) return fallback;
  if (TRUTHY.includes(raw)) return true;
  if (FALSY.includes(raw)) return false;
  throw new ConfigError(`Invalid ${name}=${JSON.stringify(env[name])}: expected true or false`);
}

const REPO_SLUG_RE = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function validateRepoSlug(name: string, raw: string): string {
  const cleaned = raw.trim();
  if (!REPO_SLUG_RE.test(cleaned)) {
    throw new ConfigError(`Invalid ${name}=${JSON.stringify(raw)}: expected owner/name`);
  }
  return cleaned;
}

/**
 * The self-improvement settings (docs/self-improvement.md, "Configuration"). `fallbackProvider`
 * resolves bare model ids; `dataDir` anchors the default builds directory.
 */
export function loadImprovementsConfig(
  env: NodeJS.ProcessEnv,
  opts: { dataDir: string; fallbackProvider: LlmProvider },
): Pick<
  HalleyConfig,
  | 'improvementsLevel'
  | 'codeRepo'
  | 'codeBaseBranch'
  | 'codeUpstreamRepo'
  | 'devLocalCodeRepo'
  | 'deployedCommit'
  | 'canaryWorkspaceHostUrl'
  | 'developerUrl'
  | 'buildsDir'
  | 'developerModel'
  | 'developerTriageModel'
  | 'developerReviewModel'
  | 'developerDailyCapUsd'
  | 'developerRunE2e'
> {
  const rawLevel = (env.HALLEY_IMPROVEMENTS || 'off').trim().toLowerCase();
  const level = ImprovementsLevelSchema.safeParse(rawLevel);
  if (!level.success) {
    throw new ConfigError(
      `Invalid HALLEY_IMPROVEMENTS=${JSON.stringify(env.HALLEY_IMPROVEMENTS)}: expected off, reports, or full`,
    );
  }
  const optionalUrl = (name: string) => {
    const raw = (env[name] || '').trim();
    return raw ? validateHttpUrl(name, raw) : '';
  };
  const upstream = (env.HALLEY_CODE_UPSTREAM_REPO || '').trim();
  const developerModel = (env.HALLEY_DEVELOPER_MODEL || 'opencode-go/glm-5.3').trim();
  const developerTriageModel = (env.HALLEY_DEVELOPER_TRIAGE_MODEL || '').trim();
  const developerReviewModel = (env.HALLEY_DEVELOPER_REVIEW_MODEL || '').trim();
  for (const [envName, val] of [
    ['HALLEY_DEVELOPER_MODEL', developerModel],
    ['HALLEY_DEVELOPER_TRIAGE_MODEL', developerTriageModel],
    ['HALLEY_DEVELOPER_REVIEW_MODEL', developerReviewModel],
  ] as const) {
    if (!val) continue;
    try {
      parseModelRef(val, opts.fallbackProvider);
    } catch (err) {
      throw new ConfigError(
        `Invalid ${envName}=${JSON.stringify(val)}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return {
    improvementsLevel: level.data,
    codeRepo: validateRepoSlug('HALLEY_CODE_REPO', env.HALLEY_CODE_REPO || 'vrwarp/halley'),
    codeBaseBranch: (env.HALLEY_CODE_BASE_BRANCH || 'main').trim(),
    codeUpstreamRepo: upstream ? validateRepoSlug('HALLEY_CODE_UPSTREAM_REPO', upstream) : '',
    devLocalCodeRepo: (env.HALLEY_DEV_LOCAL_CODE_REPO || '').trim(),
    deployedCommit: (env.HALLEY_DEPLOYED_COMMIT || env.HALLEY_BUILD_SHA || '').trim(),
    canaryWorkspaceHostUrl: optionalUrl('HALLEY_CANARY_WORKSPACE_HOST_URL'),
    developerUrl: optionalUrl('HALLEY_DEVELOPER_URL'),
    buildsDir: path.resolve((env.HALLEY_BUILDS_DIR || '').trim() || path.join(opts.dataDir, 'builds')),
    developerModel,
    developerTriageModel,
    developerReviewModel,
    developerDailyCapUsd: envNumber('HALLEY_DEVELOPER_DAILY_CAP_USD', 5, { min: 0 }, env),
    developerRunE2e: envBoolean('HALLEY_DEVELOPER_RUN_E2E', false, env),
  };
}

export function loadConfig(): HalleyConfig {
  const port = envNumber('PORT', 3000, { min: 0, max: 65535, integer: true });
  const workspaceHostUrl = (process.env.WORKSPACE_HOST_URL || '').trim().replace(/\/+$/, '');
  const warmPoolSize = Math.min(
    3,
    envNumber('HALLEY_WARM_POOL_SIZE', workspaceHostUrl ? 1 : 0, { min: 0, integer: true }),
  );
  const rawProvider = (process.env.HALLEY_MODEL_PROVIDER || 'anthropic').trim();
  if (!isLlmProvider(rawProvider)) {
    throw new ConfigError(
      `Invalid HALLEY_MODEL_PROVIDER=${JSON.stringify(rawProvider)}: expected "anthropic" or "opencode-go"`,
    );
  }
  const modelProvider: LlmProvider = rawProvider;

  const rawThinking = (process.env.HALLEY_THINKING_LEVEL || 'high').trim();
  if (!isThinkingLevel(rawThinking)) {
    throw new ConfigError(
      `Invalid HALLEY_THINKING_LEVEL=${JSON.stringify(rawThinking)}: expected off, low, medium, or high`,
    );
  }
  const rawEscalationThinking = (process.env.HALLEY_ESCALATION_THINKING || 'medium').trim();
  if (!isThinkingLevel(rawEscalationThinking)) {
    throw new ConfigError(
      `Invalid HALLEY_ESCALATION_THINKING=${JSON.stringify(rawEscalationThinking)}: expected off, low, medium, or high`,
    );
  }

  const anthropicBaseUrl = validateHttpUrl(
    'ANTHROPIC_BASE_URL',
    process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com',
  );
  const opencodeGoBaseUrl = validateHttpUrl(
    'OPENCODE_GO_BASE_URL',
    process.env.OPENCODE_GO_BASE_URL || 'https://opencode.ai/inference/go',
  );

  const modelId = (process.env.HALLEY_MODEL_ID || DEFAULT_MODEL_ID).trim();
  const conflictModelId = (process.env.HALLEY_CONFLICT_MODEL || process.env.HALLEY_MODEL_ID || DEFAULT_MODEL_ID).trim();
  const escalationModelId = (process.env.HALLEY_ESCALATION_MODEL || DEFAULT_ESCALATION_MODEL_ID).trim();

  for (const [envName, val] of [
    ['HALLEY_MODEL_ID', modelId],
    ['HALLEY_CONFLICT_MODEL', conflictModelId],
    ['HALLEY_ESCALATION_MODEL', escalationModelId],
  ] as const) {
    try {
      parseModelRef(val, modelProvider);
    } catch (err) {
      throw new ConfigError(
        `Invalid ${envName}=${JSON.stringify(val)}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  const dataDir = path.resolve(process.env.DATA_DIR || './data');

  return {
    port,
    publicUrl: (process.env.HALLEY_PUBLIC_URL || `http://localhost:${port}`).replace(/\/$/, ''),
    dataDir,
    repo: process.env.HALLEY_REPO || 'vrwarp/thecrossing.website',
    baseBranch: process.env.HALLEY_BASE_BRANCH || 'main',
    deployWorkflow: (process.env.HALLEY_DEPLOY_WORKFLOW || '').trim(),
    publishSkipCi: ['1', 'true', 'yes', 'on'].includes((process.env.HALLEY_PUBLISH_SKIP_CI || '').trim().toLowerCase()),
    liveSiteUrl: (process.env.HALLEY_LIVE_SITE_URL || '').trim().replace(/\/+$/, ''),
    githubAppId: process.env.GITHUB_APP_ID || '',
    githubAppPrivateKey: (process.env.GITHUB_APP_PRIVATE_KEY || '').replace(/\\n/g, '\n'),
    githubAppInstallationId: process.env.GITHUB_APP_INSTALLATION_ID || '',
    githubToken: process.env.GITHUB_TOKEN || '',
    workflowGithubToken: (process.env.HALLEY_WORKFLOW_GITHUB_TOKEN || '').trim(),
    actionsGithubToken: (process.env.HALLEY_ACTIONS_GITHUB_TOKEN || '').trim(),
    gitBotName: process.env.HALLEY_GIT_BOT_NAME || 'Halley Bot',
    gitBotEmail: process.env.HALLEY_GIT_BOT_EMAIL || 'halley-bot@users.noreply.github.com',
    googleClientId: process.env.GOOGLE_CLIENT_ID || '',
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    adminEmails: splitCsv(process.env.HALLEY_ADMIN_EMAILS),
    allowedEmails: splitCsv(process.env.HALLEY_ALLOWED_EMAILS),
    allowedDomains: splitCsv(process.env.HALLEY_ALLOWED_DOMAINS).map((d) => d.replace(/^@/, '')),
    sessionSecret: process.env.SESSION_SECRET || 'halley-dev-insecure-secret',
    anthropicApiKey: process.env.ANTHROPIC_API_KEY || '',
    anthropicBaseUrl,
    opencodeApiKey: (process.env.OPENCODE_API_KEY || '').trim(),
    opencodeGoBaseUrl,
    githubApiBaseUrl: (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, ''),
    modelProvider,
    // Concrete ids by default (aliases like 'haiku-latest' still work when configured explicitly on anthropic)
    modelId,
    thinkingLevel: rawThinking,
    conflictModelId,
    escalationModelId,
    escalationThinkingLevel: rawEscalationThinking,
    escalationMaxUsd: envNumber('HALLEY_ESCALATION_MAX_USD', 2, { min: 0 }),
    dailyCostCapUsd: envNumber('HALLEY_DAILY_COST_CAP_USD', 10, { min: 0 }),
    workspaceHostUrl,
    workspaceHostSecret: (process.env.WORKSPACE_HOST_SECRET || '').trim(),
    maxActiveWorkspaces: envNumber('MAX_ACTIVE_WORKSPACES', 5, { min: 1, integer: true }),
    controlPlaneInternalUrl:
      process.env.CONTROL_PLANE_INTERNAL_URL || `http://127.0.0.1:${port}`,
    workspaceIdleTimeoutMs: envNumber('WORKSPACE_IDLE_TIMEOUT_MS', 20 * 60_000, { min: 1000 }),
    browserIdleTimeoutMs: envNumber('HALLEY_BROWSER_IDLE_TIMEOUT_MS', 60 * 60_000, { min: 1000 }),
    archiveRetentionDays: envNumber('ARCHIVE_RETENTION_DAYS', 420, { min: 1 }),
    nodeModulesPruneDays: envNumber('NODE_MODULES_PRUNE_DAYS', 7, { min: 1 }),
    browseRetentionDays: envNumber('HALLEY_BROWSE_RETENTION_DAYS', 30, { min: 1 }),
    browseExpiringWarningDays: envNumber('HALLEY_BROWSE_WARNING_DAYS', 10, { min: 1 }),
    browseEmptyCleanupMinutes: envNumber('HALLEY_BROWSE_EMPTY_CLEANUP_MINUTES', 30, { min: 1 }),
    warmPoolSize,
    spendEventRetentionDays: envNumber('HALLEY_SPEND_EVENT_RETENTION_DAYS', 90, { min: 1, integer: true }),
    dbBackupIntervalMs: envNumber('HALLEY_DB_BACKUP_INTERVAL_MS', 24 * 60 * 60_000, { min: 0 }),
    dbBackupKeep: envNumber('HALLEY_DB_BACKUP_KEEP', 7, { min: 1, integer: true }),
    apiBodyLimitBytes: envNumber('HALLEY_API_BODY_LIMIT_BYTES', 1024 * 1024, { min: 1024, integer: true }),
    // Same knob and default as the runner's /internal/uploads cap, so both reject at the same size
    uploadBodyLimitBytes: envNumber('HALLEY_MAX_UPLOAD_MB', 25, { min: 1 }) * 1024 * 1024,
    devLoginEnabled: process.env.HALLEY_DEV_LOGIN === 'true',
    devLocalRepo: process.env.HALLEY_DEV_LOCAL_REPO || '',
    webDistDir: path.resolve(process.env.HALLEY_WEB_DIST || '../web/dist'),
    ...loadImprovementsConfig(process.env, { dataDir, fallbackProvider: modelProvider }),
  };
}
