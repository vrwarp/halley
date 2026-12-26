import crypto from 'node:crypto';
import { createModels } from '@earendil-works/pi-ai/models';
import { opencodeGoProvider } from '@earendil-works/pi-ai/providers/opencode-go';
import type {
  AstroAuditReportDto,
  EditorSessionDto,
  OptimizationFindingDto,
  OptimizationPillar,
  OptimizeAiEstimateDto,
  UserDto,
  WorkflowBranchDto,
} from '@halley/shared';
import {
  formatModelRef,
  formatRunFailureMessage,
  parseModelRef,
  slugifyRouteSegment,
} from '@halley/shared';
import { deriveWorkspaceToken } from '@halley/shared/auth';
import { realClock, type Clock, type FetchFn, type IdGenerator } from '../clock.js';
import type { HalleyConfig } from '../config.js';
import { GitHubApiError, WorkflowTokenMissingError, type GitHubService } from '../github/client.js';
import { createRunnerClient, type RunnerClient } from '../runner-client.js';
import { ignore, logger, orDefault } from '../log.js';
import type { ControlPlaneDb, SessionRecord } from '../db.js';
import type { WorkspaceDriver } from '../drivers/workspace-driver.js';
import { computeCostUsd, getModelRate, hashWorkspaceToken } from '../proxy/llm-proxy.js';
import { ModelCatalogService, type RuntimeModelConfigStore } from '../proxy/model-catalog.js';

export const DEEP_AI_CEILING_USD = 0.5;

const WORKFLOW_PATH_RE = /^\.github\/workflows\/[\w.-]+\.ya?ml$/;

const PILLAR_SET = new Set<OptimizationPillar>([
  'inline_edit',
  'agent_context',
  'source_mapping',
  'guardrails',
  'speed_and_ci',
]);

function recomputeScoreWithAiFindings(findings: OptimizationFindingDto[]): number {
  const caps: Record<OptimizationPillar, number> = {
    inline_edit: 25,
    agent_context: 25,
    source_mapping: 15,
    guardrails: 20,
    speed_and_ci: 25,
  };
  const deductions: Record<OptimizationPillar, number> = {
    inline_edit: 0,
    agent_context: 0,
    source_mapping: 0,
    guardrails: 0,
    speed_and_ci: 0,
  };
  for (const f of findings) {
    deductions[f.pillar] = Math.min(caps[f.pillar], deductions[f.pillar] + Math.max(0, f.scorePenalty));
  }
  const total = Object.values(deductions).reduce((s, n) => s + n, 0);
  return Math.max(0, Math.min(100, Math.round(100 - total)));
}

function buildDeepAiPrompts(digest: string): { system: string; user: string } {
  const system = [
    'You are an expert Astro 5 & Halley Web Editor architecture reviewer.',
    'Halley provides two ways for church/team maintainers to edit Astro websites:',
    '1. $0 Inline Editing (`contenteditable`): works only on static HTML elements whose children are plain text + `{strong, b, em, i, br, span, a}`.',
    '2. Conversational AI Agent (default: Haiku-class model with a 64K–80K active context cliff): excels at 1–2 hop edits, modular Content Collections, concise `<500` line files, and explicit `AGENTS.md` + Zod schemas.',
    '',
    'Inspect the repository digest and identify 0 to 5 HIGH-VALUE semantic optimization opportunities that static regex/AST rules could NOT catch (for example: copy-pasted multi-section card blocks that belong in a Content Collection, contradictory or missing rules in AGENTS.md vs actual code, deep multi-hop data indirection that confuses Haiku, or subtle layout/SEO maintainability traps).',
    'Do NOT repeat findings already listed under "Already Detected Static Findings", and do NOT suggest `.github/workflows` edits.',
    '',
    'Respond ONLY with valid JSON matching this exact shape (no markdown fences):',
    '{"summary":"1-2 sentence executive takeaway","findings":[{"pillar":"inline_edit|agent_context|source_mapping|guardrails|speed_and_ci","severity":"high|medium|low","title":"Short actionable title","description":"Clear explanation of why this hurts inline editing or Haiku reliability","impactLabel":"Short badge e.g. Cuts 3-file edits to 1 file","files":[{"path":"src/...","line":1,"detail":"optional"}],"scorePenalty":3,"agentInstructions":"Precise, pixel-safe refactoring instructions for an engineer agent"}]}',
  ].join('\n');

  return {
    system,
    user: digest,
  };
}

export class OptimizeService {
  private cachedResolvedModels = new Map<string, string>();

  constructor(
    private config: HalleyConfig,
    private db: ControlPlaneDb,
    private driver: WorkspaceDriver,
    private enrichSessionDto: (row: SessionRecord, viewer: UserDto) => EditorSessionDto,
    private onSessionMetaUpdated?: (sessionId: string) => void,
    private onSpendUpdated?: (userId: string) => void,
    deps: {
      fetch?: FetchFn;
      randomUUID?: IdGenerator;
      clock?: Clock;
      github?: GitHubService;
      modelCatalog?: ModelCatalogService;
      modelConfigStore?: RuntimeModelConfigStore;
    } = {},
  ) {
    this.github = deps.github ?? null;
    this.fetchImpl = deps.fetch ?? ((input, init) => fetch(input, init));
    this.randomUUID = deps.randomUUID ?? (() => crypto.randomUUID());
    this.clock = deps.clock ?? realClock;
    this.runner = createRunnerClient(deps.fetch, this.clock);
    this.modelCatalog = deps.modelCatalog ?? new ModelCatalogService(config, { clock: this.clock, fetch: this.fetchImpl });
    this.modelConfigStore = deps.modelConfigStore ?? null;
  }

  private readonly clock: Clock;
  private readonly github: GitHubService | null;
  private readonly fetchImpl: FetchFn;
  private readonly randomUUID: IdGenerator;
  private readonly runner: RunnerClient;
  private readonly modelCatalog: ModelCatalogService;
  private readonly modelConfigStore: RuntimeModelConfigStore | null;

  private getActiveModels() {
    if (this.modelConfigStore) return this.modelConfigStore.getActive();
    return {
      configVersion: 1,
      modelProvider: this.config.modelProvider,
      modelId: this.config.modelId,
      thinkingLevel: this.config.thinkingLevel,
      conflictModelId: this.config.conflictModelId,
      conflictThinkingLevel: this.config.conflictThinkingLevel,
      escalationModelId: this.config.escalationModelId,
      escalationThinkingLevel: this.config.escalationThinkingLevel,
    };
  }

  async resolveConcreteAnthropicModel(aliasOrId: string): Promise<string> {
    const cached = this.cachedResolvedModels.get(aliasOrId);
    if (cached) return cached;

    const family =
      aliasOrId === 'opus-latest'
        ? 'opus'
        : aliasOrId === 'sonnet-latest'
          ? 'sonnet'
          : aliasOrId === 'haiku-latest'
            ? 'haiku'
            : null;
    if (!family) return aliasOrId;

    const fallback =
      family === 'opus'
        ? 'claude-opus-5-5'
        : family === 'sonnet'
          ? 'claude-sonnet-5-5'
          : 'claude-haiku-5-5';

    if (!this.config.anthropicApiKey) {
      return fallback;
    }

    try {
      const res = await this.fetchImpl(`${this.config.anthropicBaseUrl}/v1/models`, {
        headers: {
          'x-api-key': this.config.anthropicApiKey,
          'anthropic-version': '2023-06-01',
        },
        signal: this.clock.timeoutSignal(4000),
      });
      if (res.ok) {
        const json = (await res.json()) as { data?: Array<{ id: string }> };
        const ids = (json.data ?? []).map((m) => m.id).filter((id) => id.includes(family));
        if (ids.length > 0) {
          const parseVer = (id: string) => {
            const clean = id.replace(/-\d{8}$/, '');
            const nums = clean.match(/\d+/g)?.map(Number) ?? [0];
            return [...nums, clean === id ? 1 : 0];
          };
          ids.sort((a, b) => {
            const va = parseVer(a);
            const vb = parseVer(b);
            const len = Math.max(va.length, vb.length);
            for (let i = 0; i < len; i++) {
              const d = (vb[i] ?? 0) - (va[i] ?? 0);
              if (d !== 0) return d;
            }
            return 0;
          });
          const picked = ids[0]!;
          this.cachedResolvedModels.set(aliasOrId, picked);
          return picked;
        }
      }
    } catch (err) {
      // Model list unavailable: fall back to the configured alias/default
      ignore(err, 'optimize: resolving model alias failed; using fallback', { aliasOrId, fallback }, 'debug');
    }

    return fallback;
  }

  getLatestOverview(): {
    report: AstroAuditReportDto | null;
    defaultModelId: string;
    escalationModelId: string;
    aiCeilingUsd: number;
  } {
    const latest = this.db.getLatestAuditReport(this.config.baseBranch);
    const active = this.getActiveModels();
    return {
      report: latest?.report ?? null,
      defaultModelId: active.modelId,
      escalationModelId: active.escalationModelId,
      aiCeilingUsd: DEEP_AI_CEILING_USD,
    };
  }

  async runStaticScan(opts?: { force?: boolean }): Promise<AstroAuditReportDto> {
    if (!this.driver.scanRepository) {
      throw new Error('The current workspace driver does not support repository optimization scanning.');
    }
    const scanned = await this.driver.scanRepository(this.config.baseBranch);
    if (!opts?.force) {
      const existing = this.db.getAuditReport(scanned.sha);
      if (existing) {
        return existing.report;
      }
    }
    return this.db.upsertStaticAuditReport({
      sha: scanned.sha,
      baseBranch: this.config.baseBranch,
      report: scanned.report,
      digest: scanned.digest,
    });
  }

  async estimateDeepAiReview(sha: string, user: UserDto): Promise<OptimizeAiEstimateDto> {
    const entry = this.db.getAuditReport(sha);
    if (!entry) {
      throw new Error('Scan report not found. Run a static scan first.');
    }

    const active = this.getActiveModels();
    const escRef = parseModelRef(active.escalationModelId, active.modelProvider);
    const modelId =
      escRef.provider === 'anthropic'
        ? await this.resolveConcreteAnthropicModel(escRef.modelId)
        : escRef.modelId;
    if (escRef.provider === 'opencode-go') {
      await this.modelCatalog.ensureGoCatalogFresh();
    }
    const { system, user: userPrompt } = buildDeepAiPrompts(entry.digest);

    let inputTokens = Math.ceil((system.length + userPrompt.length) / 3.8);
    if (escRef.provider === 'anthropic' && this.config.anthropicApiKey) {
      try {
        const ctRes = await this.fetchImpl(`${this.config.anthropicBaseUrl}/v1/messages/count_tokens`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-api-key': this.config.anthropicApiKey,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: modelId,
            system,
            messages: [{ role: 'user', content: userPrompt }],
          }),
          signal: this.clock.timeoutSignal(8000),
        });
        if (ctRes.ok) {
          const ctJson = (await ctRes.json()) as { input_tokens?: number };
          if (typeof ctJson.input_tokens === 'number' && ctJson.input_tokens > 0) {
            inputTokens = ctJson.input_tokens;
          }
        }
      } catch (err) {
        // use character heuristic fallback
        ignore(err, 'optimize: token count request failed; estimating from characters', {}, 'debug');
      }
    }

    const expectedOutputTokens = 1800;
    const catalogRate = this.modelCatalog.getModelRates(escRef.provider, modelId, modelId, inputTokens);
    const rawEst = computeCostUsd(
      modelId,
      {
        input_tokens: inputTokens,
        output_tokens: expectedOutputTokens,
      },
      catalogRate,
    );
    const estimatedUsd = Number(Math.min(DEEP_AI_CEILING_USD, Math.max(0.005, rawEst)).toFixed(3));

    const spend = this.db.getSpendStatus(user.id);
    const remainingBudgetUsd = Number(
      Math.max(0, spend.dailyCapUsd + spend.extraGrantedUsd - spend.spentTodayUsd).toFixed(3),
    );

    return {
      sha,
      modelId: formatModelRef({ provider: escRef.provider, modelId }, active.modelProvider),
      inputTokens,
      estimatedUsd,
      ceilingUsd: DEEP_AI_CEILING_USD,
      remainingBudgetUsd,
      alreadyReviewed: Boolean(entry.report.aiReviewedAt),
    };
  }

  async runDeepAiReview(sha: string, user: UserDto): Promise<AstroAuditReportDto> {
    const entry = this.db.getAuditReport(sha);
    if (!entry) {
      throw new Error('Scan report not found. Run a static scan first.');
    }

    const active = this.getActiveModels();
    const escRef = parseModelRef(active.escalationModelId, active.modelProvider);

    if (escRef.provider === 'anthropic' && !this.config.anthropicApiKey) {
      throw new Error('ANTHROPIC_API_KEY is not configured on the server.');
    }
    if (escRef.provider === 'opencode-go' && !this.config.opencodeApiKey) {
      throw new Error('OPENCODE_API_KEY is not configured on the server.');
    }

    const spend = this.db.getSpendStatus(user.id);
    if (spend.capped) {
      throw new Error('Daily AI spend cap reached. Grant extra budget above to run a deep AI review.');
    }

    const modelId =
      escRef.provider === 'anthropic'
        ? await this.resolveConcreteAnthropicModel(escRef.modelId)
        : escRef.modelId;
    if (escRef.provider === 'opencode-go') {
      await this.modelCatalog.ensureGoCatalogFresh();
    }
    const { system, user: userPrompt } = buildDeepAiPrompts(entry.digest);

    const approxInputTokens = Math.ceil((system.length + userPrompt.length) / 3.6);
    const rate =
      this.modelCatalog.getModelRates(escRef.provider, modelId, modelId, approxInputTokens) ??
      getModelRate(modelId);
    const approxInputUsd = (approxInputTokens / 1_000_000) * rate.input;
    const remainingCeilingUsd = DEEP_AI_CEILING_USD - approxInputUsd;
    if (remainingCeilingUsd < 0.02) {
      throw new Error(
        `Repository digest exceeds the $${DEEP_AI_CEILING_USD.toFixed(2)} deep AI review ceiling.`,
      );
    }

    const maxOutputByCeiling =
      rate.output > 0 ? Math.floor((remainingCeilingUsd / rate.output) * 1_000_000) : 3000;
    const maxTokens = Math.max(512, Math.min(3000, maxOutputByCeiling));

    let rawText = '';
    let costUsd = 0;

    if (escRef.provider === 'anthropic') {
      const res = await this.fetchImpl(`${this.config.anthropicBaseUrl}/v1/messages`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-api-key': this.config.anthropicApiKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model: modelId,
          max_tokens: maxTokens,
          system,
          messages: [{ role: 'user', content: userPrompt }],
        }),
        signal: this.clock.timeoutSignal(90_000),
      });

      if (!res.ok) {
        const errBody = await orDefault(
          res.text(),
          res.statusText,
          'optimize: reading Anthropic error body failed',
          { status: res.status },
          'debug',
        );
        throw new Error(`Could not run the Anthropic deep AI review (${res.status}): ${errBody.slice(0, 300)}`);
      }

      const data = (await res.json()) as {
        content?: Array<{ type: string; text?: string }>;
        usage?: {
          input_tokens?: number;
          output_tokens?: number;
          cache_creation_input_tokens?: number;
          cache_read_input_tokens?: number;
        };
      };

      const usage = data.usage ?? {};
      costUsd = computeCostUsd(modelId, usage, rate);
      this.db.recordSpend(
        user.id,
        costUsd,
        (usage.input_tokens ?? 0) +
          (usage.cache_creation_input_tokens ?? 0) +
          (usage.cache_read_input_tokens ?? 0),
        usage.output_tokens ?? 0,
        undefined,
        { purpose: 'optimize', model: modelId },
      );
      this.onSpendUpdated?.(user.id);

      rawText = (data.content ?? [])
        .filter((b) => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text!)
        .join('')
        .trim();
    } else {
      const catalogModel = this.modelCatalog.findModel(escRef);
      if (!catalogModel) {
        throw new Error(`OpenCode Go model "${modelId}" was not found in the active vision catalog.`);
      }
      const baseGo = opencodeGoProvider();
      const rewrittenModel = {
        ...catalogModel,
        baseUrl: catalogModel.baseUrl.replace(
          /^https:\/\/opencode\.ai\/inference\/go/,
          this.config.opencodeGoBaseUrl,
        ),
      };
      const models = createModels();
      models.setProvider({
        ...baseGo,
        getModels: () => [rewrittenModel as never],
        auth: {
          apiKey: {
            name: 'OpenCode Go API Key',
            login: async () => ({ type: 'api_key' as const, key: this.config.opencodeApiKey }),
            resolve: async () => ({
              auth: {
                apiKey: this.config.opencodeApiKey,
                headers: {
                  Authorization: `Bearer ${this.config.opencodeApiKey}`,
                  'x-opencode-session': `optimize-${sha}`,
                  'x-opencode-client': 'pi',
                },
              },
              source: 'OPENCODE_API_KEY',
            }),
          },
        },
      });
      const piModel = models.getModel('opencode-go', rewrittenModel.id);
      if (!piModel) {
        throw new Error(`Could not resolve OpenCode Go model "${modelId}".`);
      }
      // Omit `reasoning` (never pass 'off') so pi-ai doesn't trigger adaptive high thinking or NaN budget
      const msg = await models.completeSimple(
        piModel,
        {
          systemPrompt: system,
          messages: [{ role: 'user', content: userPrompt, timestamp: this.clock.now() }],
        },
        {
          maxTokens,
          sessionId: `optimize-${sha}`,
          signal: this.clock.timeoutSignal(90_000),
        },
      );
      if (msg.stopReason === 'error') {
        throw new Error(formatRunFailureMessage(msg.errorMessage || 'Could not run the OpenCode Go deep AI review.'));
      }
      costUsd = computeCostUsd(
        modelId,
        {
          input_tokens: msg.usage.input,
          output_tokens: msg.usage.output,
          cache_read_input_tokens: msg.usage.cacheRead,
          cache_creation_input_tokens: msg.usage.cacheWrite,
        },
        rate,
      );
      this.db.recordSpend(
        user.id,
        costUsd,
        msg.usage.input + msg.usage.cacheRead + msg.usage.cacheWrite,
        msg.usage.output,
        undefined,
        { purpose: 'optimize', model: modelId },
      );
      this.onSpendUpdated?.(user.id);

      rawText = msg.content
        .filter((b): b is { type: 'text'; text: string } => b.type === 'text' && typeof b.text === 'string')
        .map((b) => b.text)
        .join('')
        .trim();
    }

    let summary = 'Completed deep architecture review.';
    const aiFindings: OptimizationFindingDto[] = [];

    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      try {
        const parsed = JSON.parse(jsonMatch[0]) as {
          summary?: string;
          findings?: Array<{
            pillar?: string;
            severity?: string;
            title?: string;
            description?: string;
            impactLabel?: string;
            files?: Array<{ path?: string; line?: number; detail?: string }>;
            scorePenalty?: number;
            agentInstructions?: string;
          }>;
        };
        if (parsed.summary?.trim()) {
          summary = parsed.summary.trim();
        }
        for (const item of (parsed.findings ?? []).slice(0, 5)) {
          if (!item.title?.trim() || !item.description?.trim()) continue;
          const pillar: OptimizationPillar = PILLAR_SET.has(item.pillar as OptimizationPillar)
            ? (item.pillar as OptimizationPillar)
            : 'agent_context';
          const severity =
            item.severity === 'high' || item.severity === 'medium' || item.severity === 'low'
              ? item.severity
              : 'medium';
          const files = (item.files ?? [])
            .filter((f): f is { path: string; line?: number; detail?: string } => Boolean(f?.path))
            .filter((f) => !f.path.startsWith('.github/'))
            .slice(0, 6);
          const id = crypto
            .createHash('sha1')
            .update(`ai:${sha}:${item.title}`, 'utf8')
            .digest('hex')
            .slice(0, 12);
          aiFindings.push({
            id,
            pillar,
            severity,
            actionKind: 'agent_refactor',
            source: 'ai',
            title: item.title.trim(),
            description: item.description.trim(),
            impactLabel: item.impactLabel?.trim() || 'AI architecture improvement',
            files,
            scorePenalty: Math.max(1, Math.min(6, Number(item.scorePenalty) || 3)),
            agentInstructions: item.agentInstructions?.trim() || item.description.trim(),
          });
        }
      } catch (err) {
        // keep default empty findings if model returned malformed JSON
        ignore(err, 'optimize: AI review returned malformed findings JSON', { sha });
      }
    }

    const staticFindings = entry.report.findings.filter((f) => f.source !== 'ai');
    const updatedScore = recomputeScoreWithAiFindings([...staticFindings, ...aiFindings]);

    const updated = this.db.saveAiAuditReview({
      sha,
      summary,
      findings: aiFindings,
      costUsd,
      updatedScore,
    });
    if (!updated) {
      throw new Error('Could not save the deep AI review.');
    }
    return updated;
  }

  /**
   * Admin-only: applies the selected workflow suggestions on a fresh `halley-infra/*` branch and
   * returns a prefilled "open pull request" link. Halley stops there: a person opens, reviews and
   * merges the pull request on GitHub. Editing sessions still cannot touch `.github/**`.
   */
  async createWorkflowBranch(
    user: UserDto,
    input: { sha: string; findingIds: string[] },
  ): Promise<WorkflowBranchDto> {
    if (!this.github) throw new Error('GitHub is not configured.');
    if (!this.config.workflowGithubToken) throw new WorkflowTokenMissingError();
    const entry = this.db.getAuditReport(input.sha);
    if (!entry) throw new Error('Scan report not found. Run a static scan first.');

    const wanted = new Set(input.findingIds ?? []);
    const selected = entry.report.findings.filter(
      (f) => wanted.has(f.id) && f.actionKind === 'workflow_yaml' && f.workflowSuggestion,
    );
    if (selected.length === 0) throw new Error('Select at least one workflow suggestion.');

    const files = new Map<string, string>();
    for (const f of selected) {
      const target = f.workflowSuggestion!.targetPath;
      if (!WORKFLOW_PATH_RE.test(target)) throw new Error(`Refusing to write outside .github/workflows: ${target}.`);
      if (files.has(target)) {
        throw new Error(
          `Two selected suggestions rewrite ${target}. Apply one, merge it, rescan, and then apply the other.`,
        );
      }
      files.set(target, f.workflowSuggestion!.yamlContent);
    }

    const baseBranch = this.config.baseBranch;
    // Suggestions were generated from the scanned commit: never overwrite a newer workflow
    for (const target of files.keys()) {
      const [scanned, current] = await Promise.all([
        this.github.readRepoFile(target, input.sha),
        this.github.readRepoFile(target, baseBranch),
      ]);
      if (scanned !== current) {
        throw new Error(`${target} changed on ${baseBranch} since this scan. Rescan and try again.`);
      }
    }

    const title =
      selected.length === 1 ? selected[0]!.title.replace(/`/g, '') : `Apply ${selected.length} Halley workflow suggestions`;
    const slug = slugifyRouteSegment(title).slice(0, 40).replace(/-+$/, '') || 'workflows';
    const branch = `halley-infra/${slug}-${this.randomUUID().slice(0, 6)}`;
    const commitMessage = [
      `ci: ${title}`,
      '',
      ...selected.map((f) => `- ${f.title.replace(/`/g, '')}`),
      '',
      `Suggested by the Halley optimizer; branch created by ${user.name} (${user.email}).`,
    ].join('\n');

    try {
      await this.github.createBranchWithFiles({
        baseBranch,
        branch,
        message: commitMessage,
        files: [...files].map(([path, content]) => ({ path, content })),
      });
    } catch (err) {
      if (err instanceof GitHubApiError && [403, 404, 422].includes(err.status)) {
        throw new Error(
          `GitHub refused to create the branch (${err.status}). HALLEY_WORKFLOW_GITHUB_TOKEN needs "Contents" and "Workflows" "Read and write" on this repository; otherwise copy the YAML and apply it on GitHub instead.`,
        );
      }
      throw err;
    }

    // Describe what the branch actually changes relative to the base branch
    const changed = await this.github.compareRefs(baseBranch, branch).catch((err) => {
      ignore(err, 'optimize: comparing the workflow branch with the base branch failed', { branch });
      return [...files.keys()].map((path) => ({ path, status: 'modified', additions: 0, deletions: 0 }));
    });
    const body = [
      '## Summary',
      '',
      ...selected.flatMap((f) => [`### ${f.title}`, '', f.description, '', `Impact: ${f.impactLabel}`, '']),
      `## Changes (\`${baseBranch}\`...\`${branch}\`)`,
      '',
      ...changed.map((c) => `- \`${c.path}\` (${c.status}, +${c.additions} / -${c.deletions})`),
      '',
      `Suggested by the Halley optimizer from a scan of \`${input.sha.slice(0, 7)}\`. Review the workflow diff before merging.`,
    ].join('\n');

    const repoUrl = `https://github.com/${this.config.repo}`;
    const branchRef = branch.split('/').map(encodeURIComponent).join('/');
    const query = new URLSearchParams({ expand: '1', title: `ci: ${title}`, body: body.slice(0, 5000) });
    logger.info('optimize: created workflow branch (no pull request opened)', {
      branch,
      files: [...files.keys()],
      userId: user.id,
    });
    return {
      branch,
      branchUrl: `${repoUrl}/tree/${branchRef}`,
      createPrUrl: `${repoUrl}/compare/${encodeURIComponent(baseBranch)}...${branchRef}?${query.toString()}`,
      title: `ci: ${title}`,
      body,
      files: changed,
    };
  }

  async createOptimizationDraft(
    user: UserDto,
    input: {
      sha: string;
      findingIds: string[];
      useEscalationModel?: boolean;
      title?: string;
    },
  ): Promise<EditorSessionDto> {
    const entry = this.db.getAuditReport(input.sha);
    if (!entry) {
      throw new Error('Scan report not found. Run a static scan first.');
    }

    const wantedIds = new Set(input.findingIds ?? []);
    const selected = entry.report.findings.filter(
      (f) => wantedIds.has(f.id) && f.actionKind !== 'workflow_yaml',
    );
    if (selected.length === 0) {
      throw new Error('Select at least one site or asset optimization to create a draft.');
    }

    const hasAgentRefactors = selected.some((f) => f.actionKind === 'agent_refactor');
    const useEscalation = Boolean(input.useEscalationModel ?? true) && hasAgentRefactors;

    let sessionId: string = this.randomUUID();
    let volumeName = `halley-ws-${sessionId}`;
    let warmId: string | null = null;

    if (this.driver.reserveWarmWorkspace) {
      const warm = await this.driver.reserveWarmWorkspace();
      if (warm) {
        sessionId = warm.id;
        volumeName = warm.volumeName;
        warmId = warm.id;
      }
    }

    const rawToken = deriveWorkspaceToken(this.config.sessionSecret, sessionId, 0);

    const title =
      input.title?.trim() ||
      (selected.length === 1
        ? `Optimize: ${selected[0]!.title.slice(0, 60)}`
        : `Optimize Astro (${selected.length} improvements)`);
    const slug = slugifyRouteSegment(title) || 'optimize-astro';
    const short = sessionId.slice(0, 6);

    let session: SessionRecord;
    try {
      // One transaction: never leave a half-configured optimize session (e.g. missing escalation flag)
      session = this.db.transaction(() => {
        const created = this.db.createSession({
          id: sessionId,
          title,
          slug,
          kind: 'edit',
          ownerUserId: user.id,
          repo: this.config.repo,
          baseBranch: this.config.baseBranch,
          workingBranch: `halley/${slug}-${short}`,
          volumeName,
          workspaceTokenHash: hashWorkspaceToken(rawToken),
        });
        const activeModels = this.getActiveModels();
        if (useEscalation) {
          this.db.updateSession(created.id, {
            optimize_escalation_allowed: 1,
            active_model_label: activeModels.escalationModelId,
          });
        } else if (hasAgentRefactors) {
          this.db.updateSession(created.id, {
            active_model_label: activeModels.modelId,
          });
        }
        return created;
      });
    } catch (err) {
      if (warmId) {
        await this.driver
          .releaseWarmWorkspace?.(warmId)
          .catch((releaseErr) => ignore(releaseErr, 'optimize: releasing warm workspace failed', { warmId }));
      }
      throw err;
    }

    this.driver.setRawWorkspaceToken?.(session.id, rawToken);

    const freshSession = this.db.getSession(session.id)!;
    const activeModels = this.getActiveModels();
    const targetRef = parseModelRef(
      useEscalation ? activeModels.escalationModelId : activeModels.modelId,
      activeModels.modelProvider,
    );
    const defaultRef = parseModelRef(activeModels.modelId, activeModels.modelProvider);
    const targetModelId = useEscalation ? activeModels.escalationModelId : activeModels.modelId;
    const targetThinking = useEscalation
      ? activeModels.escalationThinkingLevel
      : activeModels.thinkingLevel;

    // Boot workspace & trigger pre-pass + initial optimization turn in background
    void (async () => {
      try {
        const ep = await this.driver.ensureRunning(freshSession);
        const res = await this.runner.runnerFetch(`${ep.runnerUrl}/internal/optimize/start`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            findings: selected,
            modelProvider: targetRef.provider,
            modelId: targetModelId,
            defaultModelProvider: defaultRef.provider,
            defaultModelId: activeModels.modelId,
            thinkingLevel: targetThinking,
            defaultThinkingLevel: activeModels.thinkingLevel,
          }),
        });
        if (!res.ok) {
          this.db.updateSession(session.id, {
            optimize_escalation_allowed: 0,
            active_model_label: null,
          });
          this.onSessionMetaUpdated?.(session.id);
        }
      } catch (err) {
        logger.warn('optimize: starting optimization draft failed', { sessionId: session.id, err });
        try {
          this.db.setSessionStatus(session.id, 'error', {
            publish_error: err instanceof Error ? err.message : 'Could not start the optimization draft.',
            optimize_escalation_allowed: 0,
            active_model_label: null,
          });
          this.onSessionMetaUpdated?.(session.id);
        } catch (dbErr) {
          logger.error('optimize: recording start failure failed', { code: 'OPTIMIZE_START_FAILURE_RECORD_FAILED', sessionId: session.id, err: dbErr });
        }
      }
    })();

    return this.enrichSessionDto(this.db.getSession(session.id)!, user);
  }
}
