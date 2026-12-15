import { anthropicProvider } from '@earendil-works/pi-ai/providers/anthropic';
import { opencodeGoProvider } from '@earendil-works/pi-ai/providers/opencode-go';
import {
  parseModelRef,
  type CatalogModelCostTierDto,
  type CatalogModelDto,
  type LlmProvider,
  type ModelRef,
  type RuntimeModelConfigDto,
  type UpdateRuntimeModelConfigRequestDto,
} from '@halley/shared';
import { realClock, timeoutSignal, type Clock, type FetchFn } from '../clock.js';
import type { HalleyConfig } from '../config.js';
import type { ControlPlaneDb } from '../db.js';
import { ignore } from '../log.js';

export interface ModelRates {
  input: number;
  output: number;
  cacheWrite: number;
  cacheRead: number;
}

const DEFAULT_VISION_IMAGE_LIMITS: NonNullable<CatalogModelDto['inputLimits']> = {
  images: {
    resize: {
      maxWidth: 2000,
      maxHeight: 2000,
      maxBytes: 4_718_592,
      jpegQuality: 80,
    },
  },
};

const CATALOG_TTL_MS = 15 * 60_000;
const CATALOG_FETCH_TIMEOUT_MS = 8_000;
const GRACE_WINDOW_MS = 5 * 60_000;

/** Free OpenCode Go models (their terms allow training on what is sent): never used in Halley. */
export function isBlockedFreeGoModel(id: string): boolean {
  const lower = id.toLowerCase();
  return lower.endsWith('-free') || lower === 'big-pickle';
}

/**
 * A catalog entry from pi-ai's model data. Null for a model that cannot be used, and for one that
 * does not read images unless `textOnly` asks for those (the developer's models need no images).
 */
function toCatalogModelDto(raw: Record<string, unknown>, provider: LlmProvider, opts: { textOnly?: boolean } = {}): CatalogModelDto | null {
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id) return null;
  const inputArr = Array.isArray(raw.input) ? raw.input.filter((x): x is 'text' | 'image' => x === 'text' || x === 'image') : [];
  if (opts.textOnly ? inputArr.includes('image') || !inputArr.includes('text') : !inputArr.includes('image')) return null;

  const api = raw.api;
  if (
    api !== 'anthropic-messages' &&
    api !== 'openai-completions' &&
    api !== 'openai-responses' &&
    api !== 'google-generative-ai'
  ) {
    return null;
  }

  const costObj = (raw.cost ?? {}) as Record<string, unknown>;
  const rawTiers = Array.isArray(costObj.tiers) ? costObj.tiers : undefined;
  const tiers: CatalogModelCostTierDto[] | undefined = rawTiers
    ?.map((t) => {
      const tier = t as Record<string, unknown>;
      const inputTokensAbove = Number(tier.inputTokensAbove);
      if (!Number.isFinite(inputTokensAbove) || inputTokensAbove <= 0) return null;
      return {
        inputTokensAbove,
        input: Number(tier.input ?? costObj.input ?? 0),
        output: Number(tier.output ?? costObj.output ?? 0),
        cacheRead: Number(tier.cacheRead ?? costObj.cacheRead ?? 0),
        cacheWrite: Number(tier.cacheWrite ?? costObj.cacheWrite ?? 0),
      };
    })
    .filter((t): t is CatalogModelCostTierDto => t !== null);

  return {
    provider,
    id,
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : id,
    api,
    baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : '',
    contextWindow: Number(raw.contextWindow) || 200_000,
    maxTokens: Number(raw.maxTokens) || 16_384,
    reasoning: Boolean(raw.reasoning),
    input: inputArr,
    cost: {
      input: Number(costObj.input ?? 0),
      output: Number(costObj.output ?? 0),
      cacheRead: Number(costObj.cacheRead ?? 0),
      cacheWrite: Number(costObj.cacheWrite ?? 0),
      ...(tiers && tiers.length > 0 ? { tiers } : {}),
    },
    ...(raw.compat && typeof raw.compat === 'object' ? { compat: raw.compat as Record<string, unknown> } : {}),
    ...(raw.thinkingLevelMap && typeof raw.thinkingLevelMap === 'object'
      ? { thinkingLevelMap: raw.thinkingLevelMap as Record<string, string | null> }
      : {}),
    inputLimits:
      raw.inputLimits && typeof raw.inputLimits === 'object'
        ? (raw.inputLimits as CatalogModelDto['inputLimits'])
        : DEFAULT_VISION_IMAGE_LIMITS,
  };
}

interface RawLiveGoModel {
  id?: unknown;
  name?: unknown;
  type?: unknown;
  modalities?: { input?: unknown };
  capabilities?: {
    tools?: { supported?: unknown };
    reasoning?: { supported?: unknown; effort?: unknown };
  };
  limit?: { context?: unknown; output?: unknown };
  cost?: {
    text?: {
      input?: { price?: unknown; cache?: { read?: unknown; write?: unknown } };
      output?: { price?: unknown };
    };
  };
  api?: Record<string, { base_url?: unknown }>;
}

/** A catalog entry for a model from OpenCode Go's live list (`vision`: it reads images). */
function liveGoModel(
  item: RawLiveGoModel,
  id: string,
  proto: { api: CatalogModelDto['api']; baseUrl: string },
  staticMatch: CatalogModelDto | undefined,
  vision: boolean,
): CatalogModelDto {
  const textCost = item.cost?.text;
  const inputPrice = Number(textCost?.input?.price ?? staticMatch?.cost.input ?? 0);
  const outputPrice = Number(textCost?.output?.price ?? staticMatch?.cost.output ?? 0);
  const cacheRead = Number(textCost?.input?.cache?.read ?? staticMatch?.cost.cacheRead ?? 0);
  const cacheWrite = Number(textCost?.input?.cache?.write ?? staticMatch?.cost.cacheWrite ?? 0);

  const reasoningSupported =
    typeof item.capabilities?.reasoning?.supported === 'boolean'
      ? item.capabilities.reasoning.supported
      : (staticMatch?.reasoning ?? false);

  const compat = staticMatch?.compat ?? synthesizeDynamicGoCompat(proto.api);
  const thinkingLevelMap =
    staticMatch?.thinkingLevelMap ??
    synthesizeDynamicThinkingLevelMap(item.capabilities?.reasoning?.effort, reasoningSupported);

  return {
    provider: 'opencode-go',
    id,
    name: typeof item.name === 'string' && item.name.trim() ? item.name.trim() : (staticMatch?.name ?? id),
    api: proto.api,
    baseUrl: proto.baseUrl,
    contextWindow: Number(item.limit?.context ?? staticMatch?.contextWindow ?? 200_000),
    maxTokens: Number(item.limit?.output ?? staticMatch?.maxTokens ?? 16_384),
    reasoning: reasoningSupported,
    input: vision ? ['text', 'image'] : ['text'],
    cost: {
      input: Number.isFinite(inputPrice) ? inputPrice : 0,
      output: Number.isFinite(outputPrice) ? outputPrice : 0,
      cacheRead: Number.isFinite(cacheRead) ? cacheRead : 0,
      cacheWrite: Number.isFinite(cacheWrite) ? cacheWrite : 0,
      ...(staticMatch?.cost.tiers ? { tiers: staticMatch.cost.tiers } : {}),
    },
    ...(compat ? { compat } : {}),
    ...(thinkingLevelMap ? { thinkingLevelMap } : {}),
    ...(vision ? { inputLimits: staticMatch?.inputLimits ?? DEFAULT_VISION_IMAGE_LIMITS } : {}),
  };
}

function mapLiveGoProtocol(
  apiObj: RawLiveGoModel['api'],
  staticMatch?: CatalogModelDto,
): { api: CatalogModelDto['api']; baseUrl: string } | null {
  if (apiObj && typeof apiObj === 'object') {
    if ('messages' in apiObj) {
      return { api: 'anthropic-messages', baseUrl: 'https://opencode.ai/inference/go/anthropic' };
    }
    if ('responses' in apiObj) {
      return { api: 'openai-responses', baseUrl: 'https://opencode.ai/inference/go/openai/v1' };
    }
    if ('chat-completions' in apiObj) {
      return { api: 'openai-completions', baseUrl: 'https://opencode.ai/inference/go/openai/v1' };
    }
    if ('generate-content' in apiObj) {
      return { api: 'google-generative-ai', baseUrl: 'https://opencode.ai/inference/go/google/v1beta' };
    }
  }
  if (staticMatch) {
    return { api: staticMatch.api, baseUrl: staticMatch.baseUrl };
  }
  return null;
}

function synthesizeDynamicGoCompat(api: CatalogModelDto['api']): Record<string, unknown> | undefined {
  if (api === 'openai-completions') {
    return {
      supportsStore: false,
      supportsStrictMode: true,
      maxTokensField: 'max_tokens',
    };
  }
  if (api === 'openai-responses') {
    return {
      sessionAffinityFormat: 'openai-nosession',
    };
  }
  return undefined;
}

function synthesizeDynamicThinkingLevelMap(
  efforts: unknown,
  reasoningSupported: boolean,
): Record<string, string | null> | undefined {
  if (!reasoningSupported || !Array.isArray(efforts) || efforts.length === 0) return undefined;
  const set = new Set(efforts.filter((e): e is string => typeof e === 'string').map((e) => e.toLowerCase()));
  const map: Record<string, string | null> = {
    off: set.has('none') ? 'none' : null,
  };
  for (const level of ['minimal', 'low', 'medium', 'high', 'xhigh', 'max']) {
    if (set.has(level)) map[level] = level;
  }
  return map;
}

function hasImageModality(rawInput: unknown): boolean {
  if (!Array.isArray(rawInput)) return false;
  return rawInput.some(
    (item) =>
      typeof item === 'string' &&
      (item.toLowerCase() === 'image' || item.toLowerCase().startsWith('image/')),
  );
}

export interface GoCatalogState {
  /** Chat models that read images: the only ones Halley's chat may use. */
  models: CatalogModelDto[];
  /**
   * Chat models with tools that read text only. Never offered for chat; the developer, which reads
   * code, may use them (its default model is one).
   */
  textModels: CatalogModelDto[];
  catalogSource: 'live' | 'static-fallback';
  fetchedAt: number | null;
  lastError?: string;
}

export class ModelCatalogService {
  private readonly staticAnthropic: CatalogModelDto[];
  private readonly staticAnthropicTextOnlyIds: Set<string>;
  private readonly staticGoById: Map<string, CatalogModelDto>;
  private readonly staticGoVision: CatalogModelDto[];
  private readonly staticGoText: CatalogModelDto[] = [];
  private readonly knownTextOnlyGoIds = new Set<string>();
  private goState: GoCatalogState;
  private inflightRefresh: Promise<GoCatalogState> | null = null;

  constructor(
    private readonly config: Pick<HalleyConfig, 'opencodeApiKey' | 'opencodeGoBaseUrl'>,
    private readonly deps: { clock?: Clock; fetch?: FetchFn } = {},
  ) {
    const rawAnthropic = anthropicProvider().getModels() as unknown as Array<Record<string, unknown>>;
    this.staticAnthropic = [];
    this.staticAnthropicTextOnlyIds = new Set();
    for (const m of rawAnthropic) {
      const dto = toCatalogModelDto(m, 'anthropic');
      if (dto) {
        this.staticAnthropic.push(dto);
      } else if (typeof m.id === 'string') {
        this.staticAnthropicTextOnlyIds.add(m.id);
      }
    }

    const rawGo = opencodeGoProvider().getModels() as unknown as Array<Record<string, unknown>>;
    this.staticGoById = new Map();
    this.staticGoVision = [];
    for (const m of rawGo) {
      const id = typeof m.id === 'string' ? m.id.trim() : '';
      if (!id) continue;
      if (isBlockedFreeGoModel(id)) continue;
      const dto = toCatalogModelDto(m, 'opencode-go');
      if (dto) {
        // Ensure canonical Go baseUrl prefix regardless of environment
        this.staticGoById.set(dto.id, dto);
        this.staticGoVision.push(dto);
      } else {
        this.knownTextOnlyGoIds.add(id);
        const text = toCatalogModelDto(m, 'opencode-go', { textOnly: true });
        if (text) this.staticGoText.push(text);
      }
    }

    this.goState = {
      models: [...this.staticGoVision],
      textModels: [...this.staticGoText],
      catalogSource: 'static-fallback',
      fetchedAt: null,
    };
  }

  private get clock(): Clock {
    return this.deps.clock ?? realClock;
  }

  private get fetchImpl(): FetchFn {
    return this.deps.fetch ?? ((input, init) => fetch(input, init));
  }

  getAnthropicModels(): CatalogModelDto[] {
    return this.staticAnthropic;
  }

  getGoState(): GoCatalogState {
    return this.goState;
  }

  async ensureGoCatalogFresh(opts: { force?: boolean } = {}): Promise<GoCatalogState> {
    const now = this.clock.now();
    if (
      !opts.force &&
      this.goState.catalogSource === 'live' &&
      this.goState.fetchedAt !== null &&
      now - this.goState.fetchedAt < CATALOG_TTL_MS
    ) {
      return this.goState;
    }
    if (this.inflightRefresh) return this.inflightRefresh;

    this.inflightRefresh = this.fetchLiveGoCatalog().finally(() => {
      this.inflightRefresh = null;
    });
    return this.inflightRefresh;
  }

  private async fetchLiveGoCatalog(): Promise<GoCatalogState> {
    const url = `${this.config.opencodeGoBaseUrl.replace(/\/+$/, '')}/v1/models`;
    const headers: Record<string, string> = { Accept: 'application/json' };
    if (this.config.opencodeApiKey) {
      headers.Authorization = `Bearer ${this.config.opencodeApiKey}`;
    }

    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        headers,
        signal: timeoutSignal(this.clock, CATALOG_FETCH_TIMEOUT_MS),
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }
      const json = (await res.json()) as { data?: unknown };
      const items = Array.isArray(json.data) ? (json.data as RawLiveGoModel[]) : [];
      const visionModels: CatalogModelDto[] = [];
      const textModels: CatalogModelDto[] = [];

      for (const item of items) {
        const id = typeof item.id === 'string' ? item.id.trim() : '';
        if (!id || isBlockedFreeGoModel(id)) continue;
        const type = typeof item.type === 'string' ? item.type.toLowerCase() : 'chat';
        if (type !== 'chat') continue;
        if (item.capabilities?.tools?.supported === false) continue;

        const staticMatch = this.staticGoById.get(id);
        const isVision = item.modalities?.input !== undefined ? hasImageModality(item.modalities.input) : Boolean(staticMatch);
        if (!isVision) {
          this.knownTextOnlyGoIds.add(id);
          const staticText = this.staticGoText.find((m) => m.id === id);
          const textProto = mapLiveGoProtocol(item.api, staticText);
          if (textProto) {
            textModels.push(liveGoModel(item, id, textProto, staticText, false));
          }
          continue;
        }
        this.knownTextOnlyGoIds.delete(id);

        const proto = mapLiveGoProtocol(item.api, staticMatch);
        if (!proto) continue;

        visionModels.push(liveGoModel(item, id, proto, staticMatch, true));
      }

      if (visionModels.length === 0) {
        throw new Error('Live Go catalog returned 0 vision chat models');
      }

      this.goState = {
        models: visionModels,
        textModels,
        catalogSource: 'live',
        fetchedAt: this.clock.now(),
      };
      return this.goState;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ignore(err, 'model-catalog: live opencode-go /v1/models fetch failed; using static fallback', { url }, 'debug');
      this.goState = {
        models: [...this.staticGoVision],
        textModels: [...this.staticGoText],
        catalogSource: 'static-fallback',
        fetchedAt: this.goState.fetchedAt,
        lastError: msg,
      };
      return this.goState;
    }
  }

  isKnownTextOnly(ref: ModelRef): boolean {
    if (ref.provider === 'anthropic') {
      return this.staticAnthropicTextOnlyIds.has(ref.modelId);
    }
    return this.knownTextOnlyGoIds.has(ref.modelId);
  }

  /**
   * The catalog entry of a model, including OpenCode Go models that read text only (for prices
   * and for the developer). Whether chat may use it is `isVisionModel`'s answer.
   */
  findModel(ref: ModelRef): CatalogModelDto | undefined {
    const list = ref.provider === 'anthropic' ? this.staticAnthropic : this.goState.models;
    const exact = list.find((m) => m.id === ref.modelId);
    if (exact) return exact;
    if (ref.provider === 'opencode-go') {
      const text = this.goState.textModels.find((m) => m.id === ref.modelId);
      if (text) return text;
    }
    if (ref.provider === 'anthropic') {
      const lower = ref.modelId.toLowerCase();
      const family = lower.includes('opus')
        ? 'opus'
        : lower.includes('sonnet')
          ? 'sonnet'
          : lower.includes('haiku')
            ? 'haiku'
            : null;
      if (family) {
        return list.find((m) => m.id.includes(family));
      }
    }
    return undefined;
  }

  isVisionModel(ref: ModelRef): boolean {
    if (ref.provider === 'opencode-go' && isBlockedFreeGoModel(ref.modelId)) return false;
    const found = this.findModel(ref);
    if (found) return found.input.includes('image');
    // For Anthropic, allow known Claude family IDs (e.g. dated snapshots) unless explicitly text-only
    if (ref.provider === 'anthropic' && !this.staticAnthropicTextOnlyIds.has(ref.modelId)) {
      const lower = ref.modelId.toLowerCase();
      if (lower.includes('haiku') || lower.includes('sonnet') || lower.includes('opus')) {
        return true;
      }
    }
    return false;
  }

  /**
   * Returns per-million-token USD pricing for `billedModel` (falling back to `requestedModel`),
   * evaluating tiered prompt-length pricing (`cost.tiers`) when `inputTokens` is provided.
   */
  getModelRates(
    provider: LlmProvider,
    billedModel: string,
    requestedModel?: string,
    inputTokens?: number,
  ): ModelRates | null {
    const model =
      this.findModel({ provider, modelId: billedModel }) ??
      (requestedModel ? this.findModel({ provider, modelId: requestedModel }) : undefined);
    if (!model) return null;

    let rate: ModelRates = {
      input: model.cost.input,
      output: model.cost.output,
      cacheRead: model.cost.cacheRead,
      cacheWrite: model.cost.cacheWrite,
    };

    if (typeof inputTokens === 'number' && inputTokens > 0 && model.cost.tiers && model.cost.tiers.length > 0) {
      const sorted = [...model.cost.tiers].sort((a, b) => a.inputTokensAbove - b.inputTokensAbove);
      for (const tier of sorted) {
        if (inputTokens > tier.inputTokensAbove) {
          rate = {
            input: tier.input,
            output: tier.output,
            cacheRead: tier.cacheRead,
            cacheWrite: tier.cacheWrite,
          };
        }
      }
    }

    return rate;
  }
}

export class RuntimeModelConfigStore {
  private active: RuntimeModelConfigDto;
  private isOverridden: boolean;
  private graceSnapshots: Array<{ config: RuntimeModelConfigDto; expiresAt: number }> = [];

  constructor(
    private readonly envConfig: Pick<
      HalleyConfig,
      'modelProvider' | 'modelId' | 'thinkingLevel' | 'conflictModelId' | 'escalationModelId' | 'escalationThinkingLevel'
    >,
    private readonly db: ControlPlaneDb,
    private readonly clock: Clock = realClock,
  ) {
    const override = this.db.getModelConfigOverride();
    const merged = this.mergeWithDefaults(override);
    this.isOverridden = Boolean(override);
    this.active = {
      configVersion: 1,
      ...merged,
    };
  }

  private mergeWithDefaults(
    override: Partial<UpdateRuntimeModelConfigRequestDto> | null,
  ): UpdateRuntimeModelConfigRequestDto {
    const modelProvider = override?.modelProvider ?? this.envConfig.modelProvider;
    const modelId = override?.modelId?.trim() || this.envConfig.modelId;
    const thinkingLevel = override?.thinkingLevel ?? this.envConfig.thinkingLevel;
    const conflictModelId = override?.conflictModelId?.trim() || this.envConfig.conflictModelId;
    const escalationModelId = override?.escalationModelId?.trim() || this.envConfig.escalationModelId;
    const escalationThinkingLevel = override?.escalationThinkingLevel ?? this.envConfig.escalationThinkingLevel;
    return {
      modelProvider,
      modelId,
      thinkingLevel,
      conflictModelId,
      escalationModelId,
      escalationThinkingLevel,
    };
  }

  getEnvDefaults(): UpdateRuntimeModelConfigRequestDto {
    return {
      modelProvider: this.envConfig.modelProvider,
      modelId: this.envConfig.modelId,
      thinkingLevel: this.envConfig.thinkingLevel,
      conflictModelId: this.envConfig.conflictModelId,
      escalationModelId: this.envConfig.escalationModelId,
      escalationThinkingLevel: this.envConfig.escalationThinkingLevel,
    };
  }

  getActive(): RuntimeModelConfigDto {
    return { ...this.active };
  }

  getIsOverridden(): boolean {
    return this.isOverridden;
  }

  /** Returns active non-expired grace snapshots (populated ONLY on live PUT/DELETE, never at startup). */
  getGraceSnapshots(): RuntimeModelConfigDto[] {
    const now = this.clock.now();
    this.graceSnapshots = this.graceSnapshots.filter((s) => s.expiresAt > now);
    return this.graceSnapshots.map((s) => s.config);
  }

  update(next: UpdateRuntimeModelConfigRequestDto): RuntimeModelConfigDto {
    const prev = this.active;
    this.graceSnapshots.push({
      config: prev,
      expiresAt: this.clock.now() + GRACE_WINDOW_MS,
    });
    this.db.setModelConfigOverride(next);
    this.isOverridden = true;
    this.active = {
      configVersion: prev.configVersion + 1,
      ...next,
    };
    return this.getActive();
  }

  reset(): RuntimeModelConfigDto {
    const prev = this.active;
    this.graceSnapshots.push({
      config: prev,
      expiresAt: this.clock.now() + GRACE_WINDOW_MS,
    });
    this.db.clearModelConfigOverride();
    this.isOverridden = false;
    this.active = {
      configVersion: prev.configVersion + 1,
      ...this.getEnvDefaults(),
    };
    return this.getActive();
  }

  getRequiredProviders(): Set<LlmProvider> {
    const active = this.active;
    const providers = new Set<LlmProvider>();
    for (const raw of [active.modelId, active.conflictModelId, active.escalationModelId]) {
      try {
        providers.add(parseModelRef(raw, active.modelProvider).provider);
      } catch {
        providers.add(active.modelProvider);
      }
    }
    return providers;
  }
}
