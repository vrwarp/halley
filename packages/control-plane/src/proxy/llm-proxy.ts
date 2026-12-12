import {
  OPENCODE_GO_QUOTA_EXCEEDED_TEXT,
  RUN_CEILING_REACHED_MARKER,
  DEVELOPER_REPORT_ID_HEADER,
  DEVELOPER_SPEND_PURPOSE,
  parseModelRef,
  type LlmProvider,
  type RuntimeModelConfigDto,
  type SpendPurpose,
} from '@halley/shared';
import { safeEqualToken } from '@halley/shared/auth';
import type { Context } from 'hono';
import { realClock, timeoutSignal, type Clock, type FetchFn } from '../clock.js';
import type { HalleyConfig } from '../config.js';
import type { ControlPlaneDb } from '../db.js';
import { ignore, logger } from '../log.js';
import { ModelCatalogService, RuntimeModelConfigStore, isBlockedFreeGoModel } from './model-catalog.js';
import {
  applyUsagePayload,
  createUsageAccumulator,
  isOpenCodeGoQuotaError,
  isPlainObject,
  prepareUpstreamJsonBody,
  processSseChunk,
  resolveEffectiveCostUsd,
  validateProxyRoute,
} from './opencode-proxy-usage.js';

// Per-million-token pricing (USD) for Anthropic models, aligned with @earendil-works/pi-ai
export const MODEL_RATES: Record<
  string,
  { input: number; output: number; cacheWrite: number; cacheRead: number }
> = {
  'claude-haiku-5-5': { input: 0.1, output: 0.5, cacheWrite: 0.125, cacheRead: 0.01 },
  'claude-haiku-5': { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 },
  'claude-haiku-4-5': { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 },
  'claude-haiku-4-5-20251001': { input: 1, output: 5, cacheWrite: 1.25, cacheRead: 0.1 },
  'claude-sonnet-5-5': { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.1 },
  'claude-sonnet-5': { input: 2, output: 10, cacheWrite: 2.5, cacheRead: 0.2 },
  'claude-sonnet-4-6': { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  'claude-sonnet-4-5': { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  'claude-sonnet-4-5-20250929': { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  'claude-sonnet-4-20250514': { input: 3, output: 15, cacheWrite: 3.75, cacheRead: 0.3 },
  'claude-opus-5-5': { input: 4, output: 20, cacheWrite: 5, cacheRead: 0.2 },
  'claude-opus-5': { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  'claude-opus-4-8': { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  'claude-opus-4-7': { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  'claude-opus-4-6': { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  'claude-opus-4-5': { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  'claude-opus-4-5-20251101': { input: 5, output: 25, cacheWrite: 6.25, cacheRead: 0.5 },
  // Legacy Opus 4 / 4.1 pricing
  'claude-opus-4-1': { input: 15, output: 75, cacheWrite: 18.75, cacheRead: 1.5 },
  'claude-opus-4-20250514': { input: 15, output: 75, cacheWrite: 18.75, cacheRead: 1.5 },
};

export function getModelRate(model: string) {
  return (
    MODEL_RATES[model] ??
    (model.includes('opus')
      ? MODEL_RATES['claude-opus-5-5']!
      : model.includes('haiku')
        ? MODEL_RATES['claude-haiku-5-5']!
        : MODEL_RATES['claude-sonnet-5-5']!)
  );
}

export function computeCostUsd(
  model: string,
  usage: {
    input_tokens?: number;
    output_tokens?: number;
    cache_creation_input_tokens?: number;
    cache_read_input_tokens?: number;
  },
  overrideRate?: { input: number; output: number; cacheWrite: number; cacheRead: number } | null,
): number {
  const rate = overrideRate ?? getModelRate(model);
  const inp = (usage.input_tokens ?? 0) / 1_000_000;
  const out = (usage.output_tokens ?? 0) / 1_000_000;
  const cw = (usage.cache_creation_input_tokens ?? 0) / 1_000_000;
  const cr = (usage.cache_read_input_tokens ?? 0) / 1_000_000;
  return inp * rate.input + out * rate.output + cw * rate.cacheWrite + cr * rate.cacheRead;
}

function modelFamily(modelId: string): 'haiku' | 'sonnet' | 'opus' | null {
  const lower = modelId.toLowerCase();
  if (lower.includes('haiku')) return 'haiku';
  if (lower.includes('sonnet')) return 'sonnet';
  if (lower.includes('opus')) return 'opus';
  return null;
}

type AllowlistConfig = Pick<
  HalleyConfig,
  'modelId' | 'conflictModelId' | 'escalationModelId'
> & { modelProvider?: LlmProvider };

function matchesRefForProvider(
  targetProvider: LlmProvider,
  requestedModel: string,
  configuredRaw: string,
  defaultProvider: LlmProvider,
): boolean {
  let ref: { provider: LlmProvider; modelId: string };
  try {
    ref = parseModelRef(configuredRaw, defaultProvider);
  } catch (err) {
    ignore(err, 'llm-proxy: invalid configured model ref', { configuredRaw }, 'debug');
    return false;
  }
  if (ref.provider !== targetProvider) return false;
  if (ref.modelId === requestedModel) return true;
  if (targetProvider === 'anthropic') {
    const reqFamily = modelFamily(requestedModel);
    const refFamily = modelFamily(ref.modelId);
    if (reqFamily && refFamily && reqFamily === refFamily) return true;
  }
  return false;
}

/**
 * Provider- and purpose-scoped allowlist (F15): prevents workspaces or prompt-injected agents from
 * requesting arbitrary expensive models or crossing providers. Escalation models are only permitted
 * when `purpose === 'conflict-escalation'` (or `optimize` when `sessionEscalationAllowed`).
 */
export function isModelAllowedForPurpose(
  requestedModel: string,
  purpose: SpendPurpose,
  config: AllowlistConfig,
  opts?: { sessionEscalationAllowed?: boolean; targetProvider?: LlmProvider },
): boolean {
  const defaultProvider: LlmProvider = config.modelProvider ?? 'anthropic';
  const targetProvider: LlmProvider = opts?.targetProvider ?? 'anthropic';

  if (
    matchesRefForProvider(targetProvider, requestedModel, config.modelId, defaultProvider) ||
    matchesRefForProvider(targetProvider, requestedModel, config.conflictModelId, defaultProvider)
  ) {
    return true;
  }

  if (
    purpose === 'conflict-escalation' ||
    (purpose === 'optimize' && opts?.sessionEscalationAllowed)
  ) {
    if (matchesRefForProvider(targetProvider, requestedModel, config.escalationModelId, defaultProvider)) {
      return true;
    }
  }

  return false;
}

export { hashWorkspaceToken } from '@halley/shared/auth';

const VALID_PURPOSES = new Set<SpendPurpose>([
  'chat',
  'conflict',
  'conflict-escalation',
  'handoff',
  'optimize',
  'check-repair',
]);

// Tracks in-flight spend per escalation runId so streaming responses can abort at the ceiling (F16)
const activeRunSpendUsd = new Map<string, { spent: number; updatedAt: number }>();
// Tracks conservative in-flight USD reservations per user to prevent parallel TOCTOU cap bypass
const inFlightUserReservationsUsd = new Map<string, number>();

function addUserReservation(userId: string, amountUsd: number): () => void {
  if (amountUsd <= 0) return () => {};
  const prev = inFlightUserReservationsUsd.get(userId) ?? 0;
  inFlightUserReservationsUsd.set(userId, prev + amountUsd);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const cur = inFlightUserReservationsUsd.get(userId) ?? 0;
    const next = cur - amountUsd;
    if (next <= 1e-9) {
      inFlightUserReservationsUsd.delete(userId);
    } else {
      inFlightUserReservationsUsd.set(userId, next);
    }
  };
}

function pruneStaleRuns(nowMs: number) {
  const cutoff = nowMs - 30 * 60_000;
  for (const [k, v] of activeRunSpendUsd.entries()) {
    if (v.updatedAt < cutoff) activeRunSpendUsd.delete(k);
  }
}

const DEFAULT_LLM_HEADERS_TIMEOUT_MS = Number(process.env.HALLEY_LLM_HEADERS_TIMEOUT_MS || 90_000);
const DEFAULT_LLM_STREAM_IDLE_TIMEOUT_MS = Number(process.env.HALLEY_LLM_STREAM_IDLE_TIMEOUT_MS || 60_000);

/**
 * The AI developer of the self-improvement feature as a caller of the proxy. It has no draft and
 * no user: it signs in with the developer token and `x-halley-purpose: developer`, may only ask
 * for its own models, and is billed to its own daily cap (never to a person's).
 */
export interface DeveloperProxyAccess {
  token: string;
  /** Model references the developer may use (`claude-...` or `opencode-go/...`). */
  allowedModels: () => string[];
  /** Whether today's cap leaves room for a call to `provider`. */
  allowance: (provider: LlmProvider) => { allowed: boolean; message: string };
  /** Called when a call was refused because the cap is reached. */
  onCapReached: () => void;
  recordSpend: (input: {
    reportId: string | null;
    provider: LlmProvider;
    model: string;
    costUsd: number;
    inputTokens: number;
    outputTokens: number;
  }) => void;
}

/** Whether the developer may ask `target` for `requestedModel`: its configured models only, never a free (training) model. */
export function isModelAllowedForDeveloper(requestedModel: string, target: LlmProvider, allowedRefs: string[]): boolean {
  if (target === 'opencode-go' && isBlockedFreeGoModel(requestedModel)) return false;
  return allowedRefs.some((ref) => matchesRefForProvider(target, requestedModel, ref, 'anthropic'));
}

export interface LlmProxyDeps {
  /** Present when `HALLEY_IMPROVEMENTS=full`. */
  developer?: DeveloperProxyAccess;
  clock?: Clock;
  fetch?: FetchFn;
  target?: LlmProvider;
  modelConfigStore?: RuntimeModelConfigStore;
  modelCatalog?: ModelCatalogService;
  headersTimeoutMs?: number;
  streamIdleTimeoutMs?: number;
}

export function createLlmProxyHandler(
  config: HalleyConfig,
  db: ControlPlaneDb,
  onSpendUpdated?: (userId: string, sessionId: string) => void,
  deps: LlmProxyDeps = {},
): LlmProxyHandler {
  const target: LlmProvider = deps.target ?? 'anthropic';
  const mountPrefix = target === 'opencode-go' ? '/internal/llm/opencode-go' : '/internal/llm/anthropic';
  const clock = deps.clock ?? realClock;
  const fetchImpl: FetchFn = deps.fetch ?? ((input, init) => fetch(input, init));
  const headersTimeoutMs = deps.headersTimeoutMs ?? DEFAULT_LLM_HEADERS_TIMEOUT_MS;
  const streamIdleTimeoutMs = deps.streamIdleTimeoutMs ?? DEFAULT_LLM_STREAM_IDLE_TIMEOUT_MS;
  const sseEncoder = new TextEncoder();
  const modelCatalog = deps.modelCatalog ?? new ModelCatalogService(config, { clock, fetch: fetchImpl });
  /** In-flight SSE streams: each entry records the usage seen so far and aborts the upstream. */
  const inFlightStreams = new Set<() => void>();

  const getActiveConfig = (): AllowlistConfig =>
    deps.modelConfigStore ? deps.modelConfigStore.getActive() : config;

  const getGraceSnapshots = (): RuntimeModelConfigDto[] =>
    deps.modelConfigStore ? deps.modelConfigStore.getGraceSnapshots() : [];

  const handler = async (c: Context): Promise<Response> => {
    const authHeader = c.req.header('authorization') || '';
    const bearer = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    const xApiKey = c.req.header('x-api-key') || '';
    const xGoogApiKey = c.req.header('x-goog-api-key') || '';
    const rawToken = bearer || xApiKey || xGoogApiKey;

    if (!rawToken) {
      return c.json({ error: { message: 'Missing workspace token' } }, 401);
    }

    const developer =
      deps.developer &&
      c.req.header('x-halley-purpose') === DEVELOPER_SPEND_PURPOSE &&
      safeEqualToken(rawToken, deps.developer.token)
        ? deps.developer
        : null;
    // The developer has no draft: a stand-in carries the fields the rest of the handler reads
    const session: { id: string; owner_user_id: string; optimize_escalation_allowed?: number | null } | null = developer
      ? { id: 'halley-developer', owner_user_id: 'halley-developer', optimize_escalation_allowed: 0 }
      : db.resolveSessionByWorkspaceToken(rawToken);
    if (!session) {
      return c.json({ error: { message: 'Invalid workspace token' } }, 401);
    }
    const developerReportId = developer ? c.req.header(DEVELOPER_REPORT_ID_HEADER)?.trim() || null : null;

    if (target === 'anthropic' && !config.anthropicApiKey) {
      return c.json({ error: { message: 'Server ANTHROPIC_API_KEY is not configured' } }, 500);
    }
    if (target === 'opencode-go' && !config.opencodeApiKey) {
      return c.json({ error: { message: 'Server OPENCODE_API_KEY is not configured' } }, 500);
    }

    // An agent turn calling the model is session activity even when no browser tab is open:
    // keep the idle reaper from stopping a workspace mid-turn (throttled in memory, <=1 write/15s).
    try {
      if (!developer) db.touchSessionActivity(session.id);
    } catch (err) {
      ignore(err, 'llm-proxy: recording session activity failed', { sessionId: session.id });
    }

    const upstreamBaseUrl = target === 'opencode-go' ? config.opencodeGoBaseUrl : config.anthropicBaseUrl;
    const route = validateProxyRoute({
      target,
      method: c.req.method,
      rawUrl: c.req.raw.url || c.req.url,
      mountPrefix,
      upstreamBaseUrl,
    });
    if (!route.ok) {
      return c.json(
        {
          type: 'error',
          error: { type: 'invalid_request_error', message: route.message },
        },
        route.status,
      );
    }

    const rawPurpose = (c.req.header('x-halley-purpose') || 'chat') as SpendPurpose;
    const purpose: SpendPurpose = developer ? 'developer' : VALID_PURPOSES.has(rawPurpose) ? rawPurpose : 'chat';

    const bodyBytes = new Uint8Array(await c.req.arrayBuffer());
    const bodyText = bodyBytes.byteLength > 0 ? utf8.decode(bodyBytes) : '';
    if (!bodyText.trim()) {
      return c.json(
        {
          type: 'error',
          error: { type: 'invalid_request_error', message: 'Request body must be a JSON object.' },
        },
        400,
      );
    }

    let parsedBody: Record<string, unknown>;
    try {
      const parsed = JSON.parse(bodyText) as unknown;
      if (!isPlainObject(parsed)) {
        return c.json(
          {
            type: 'error',
            error: { type: 'invalid_request_error', message: 'Request body must be a JSON object.' },
          },
          400,
        );
      }
      parsedBody = parsed;
    } catch {
      return c.json(
        {
          type: 'error',
          error: { type: 'invalid_request_error', message: 'Malformed JSON request body.' },
        },
        400,
      );
    }

    const activeCfg = getActiveConfig();
    let requestedModel = '';
    let modelWasFilled = false;
    if (route.protocol === 'google-generative-ai') {
      requestedModel = route.pathModelId ?? '';
      if (typeof parsedBody.model === 'string' && parsedBody.model.trim() && parsedBody.model.trim() !== requestedModel) {
        return c.json(
          {
            type: 'error',
            error: { type: 'invalid_request_error', message: 'Conflicting model ID in request path and body.' },
          },
          400,
        );
      }
    } else {
      const rawModel = parsedBody.model;
      if (typeof rawModel === 'string' && rawModel.trim().length > 0) {
        requestedModel = rawModel.trim();
      } else if (target === 'anthropic' && activeCfg.modelProvider === 'anthropic' && activeCfg.modelId) {
        requestedModel = activeCfg.modelId;
        modelWasFilled = true;
      }
    }

    if (!requestedModel) {
      return c.json(
        {
          type: 'error',
          error: { type: 'invalid_request_error', message: 'Missing required model ID.' },
        },
        400,
      );
    }

    // Preserve original body bytes when clean; re-serialize when filling a missing model,
    // injecting `stream_options.include_usage`, or when the raw JSON contains unicode escapes
    // (`\u006dodel`) or duplicate `"model"` keys.
    const needsStreamOptions = route.protocol === 'openai-completions' && parsedBody.stream === true;
    const hasAmbiguousModelKey =
      bodyText.includes('\\u') || (bodyText.match(/"model"\s*:/g)?.length ?? 0) > 1;
    const upstreamBody: string | Uint8Array =
      modelWasFilled || needsStreamOptions || hasAmbiguousModelKey
        ? prepareUpstreamJsonBody(route.protocol, parsedBody, requestedModel)
        : bodyBytes;

    // F15: Enforce provider- & purpose-scoped model allowlist (including F15-safe 5m grace snapshots)
    const allowCheckPurpose: SpendPurpose = route.isCountTokens ? 'conflict-escalation' : purpose;
    const allowOpts = {
      sessionEscalationAllowed: Boolean(session.optimize_escalation_allowed),
      targetProvider: target,
    };
    const allowedByActive = developer
      ? isModelAllowedForDeveloper(requestedModel, target, developer.allowedModels())
      : isModelAllowedForPurpose(requestedModel, allowCheckPurpose, activeCfg, allowOpts);
    const allowedByGrace =
      !developer &&
      !allowedByActive &&
      getGraceSnapshots().some((snap) => isModelAllowedForPurpose(requestedModel, allowCheckPurpose, snap, allowOpts));

    if (!allowedByActive && !allowedByGrace) {
      return c.json(
        {
          type: 'error',
          error: {
            type: 'permission_error',
            message: `Model "${target}/${requestedModel}" is not allowed for purpose "${purpose}".`,
          },
        },
        403,
      );
    }

    // Vision-only enforcement everywhere (the developer reads code, not pictures: exempt)
    if (!developer && !modelCatalog.isVisionModel({ provider: target, modelId: requestedModel })) {
      return c.json(
        {
          type: 'error',
          error: {
            type: 'permission_error',
            message: `Model "${target}/${requestedModel}" does not support image input and is not permitted in Halley.`,
          },
        },
        403,
      );
    }

    // Reconstruct upstream headers from scratch (never forward workspace tokens or client affinity headers)
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };
    if (target === 'anthropic') {
      headers['x-api-key'] = config.anthropicApiKey;
      headers['anthropic-version'] = c.req.header('anthropic-version') || '2023-06-01';
      const beta = c.req.header('anthropic-beta');
      if (beta) headers['anthropic-beta'] = beta;
    } else {
      headers.Authorization = `Bearer ${config.opencodeApiKey}`;
      headers['x-opencode-session'] = session.id;
      headers['x-opencode-client'] = 'pi';
      if (route.protocol === 'anthropic-messages') {
        headers['anthropic-version'] = c.req.header('anthropic-version') || '2023-06-01';
        const beta = c.req.header('anthropic-beta');
        if (beta) headers['anthropic-beta'] = beta;
      }
    }

    if (route.isCountTokens) {
      const upstream = await fetchImpl(route.upstreamUrl, {
        method: 'POST',
        headers,
        body: upstreamBody,
        signal: timeoutSignal(clock, 20_000, c.req.raw.signal),
      });
      const txt = await upstream.text();
      return new Response(txt, {
        status: upstream.status,
        headers: { 'Content-Type': upstream.headers.get('content-type') || 'application/json' },
      });
    }

    if (developer) {
      // One daily cap for the developer across everyone, at list price; no person's allowance is touched
      const allowance = developer.allowance(target);
      if (!allowance.allowed) {
        developer.onCapReached();
        return c.json(
          { type: 'error', error: { type: 'rate_limit_error', code: 'developer_cap_reached', message: allowance.message } },
          429,
          { 'x-should-retry': 'false' },
        );
      }
    }
    /** Books the cost of this request: to the developer's cap, or to the draft owner's day. */
    const bookSpend = (cost: number, inputTokens: number, outputTokens: number, model: string) => {
      if (developer) {
        developer.recordSpend({ reportId: developerReportId, provider: target, model, costUsd: cost, inputTokens, outputTokens });
        return;
      }
      db.recordSpend(session.owner_user_id, cost, inputTokens, outputTokens, undefined, { sessionId: session.id, purpose, model });
      onSpendUpdated?.(session.owner_user_id, session.id);
    };

    const spend = developer
      ? { dailyCapUsd: Number.MAX_SAFE_INTEGER, extraGrantedUsd: 0, spentTodayUsd: 0, capped: false }
      : db.getSpendStatus(session.owner_user_id);
    const totalAllowanceUsd = spend.dailyCapUsd + spend.extraGrantedUsd;
    const inFlightReservedUsd = inFlightUserReservationsUsd.get(session.owner_user_id) ?? 0;
    // Halley's own fix of failed site checks runs past the cap: leaving the site broken because the
    // budget ran out mid-change is worse than the small overrun. The spend is still recorded.
    const capExempt = purpose === 'check-repair';
    if (!capExempt && (spend.capped || spend.spentTodayUsd + inFlightReservedUsd >= totalAllowanceUsd)) {
      return c.json(
        {
          type: 'error',
          error: {
            type: 'rate_limit_error',
            message: `Daily AI editing budget ($${totalAllowanceUsd.toFixed(2)}) reached for today. Ask an admin to grant extra allowance.`,
          },
        },
        429,
        { 'x-should-retry': 'false' },
      );
    }

    // F16: Per-run hard ceiling check (used by escalation runs, capped at config.escalationMaxUsd)
    pruneStaleRuns(clock.now());
    const runId = c.req.header('x-halley-run-id') || '';
    const requestedCeiling = Number(c.req.header('x-halley-run-ceiling-usd') || '0');
    const runCeilingUsd =
      runId && Number.isFinite(requestedCeiling) && requestedCeiling > 0
        ? Math.min(requestedCeiling, config.escalationMaxUsd)
        : purpose === 'conflict-escalation'
          ? config.escalationMaxUsd
          : 0;
    const effectiveRunKey = runId ? `${session.id}:${runId}` : '';
    const priorRunSpent = effectiveRunKey ? activeRunSpendUsd.get(effectiveRunKey)?.spent ?? 0 : 0;

    if (runCeilingUsd > 0 && priorRunSpent >= runCeilingUsd) {
      return c.json(
        {
          type: 'error',
          error: {
            type: 'run_ceiling_reached',
            message: `${RUN_CEILING_REACHED_MARKER} Stopped at $${priorRunSpent.toFixed(2)} to stay within the $${runCeilingUsd.toFixed(2)} estimate ceiling.`,
          },
        },
        429,
        { 'x-should-retry': 'false' },
      );
    }

    const approxPromptTokens = Math.ceil(upstreamBody.length / 4);
    const reservationRate = modelCatalog.getModelRates(target, requestedModel, requestedModel, approxPromptTokens);
    const reservationUsd = Math.min(
      0.05,
      Math.max(
        0.002,
        computeCostUsd(
          requestedModel,
          { input_tokens: approxPromptTokens, output_tokens: 256 },
          reservationRate,
        ),
      ),
    );
    const releaseReservation = addUserReservation(session.owner_user_id, reservationUsd);

    const abortController = new AbortController();
    const onClientAbort = () => abortController.abort();
    c.req.raw.signal?.addEventListener('abort', onClientAbort, { once: true });
    if (c.req.raw.signal?.aborted) onClientAbort();
    const headersSignal = headersTimeoutMs > 0 ? clock.timeoutSignal(headersTimeoutMs) : null;
    const onHeadersTimeout = () => abortController.abort(headersSignal?.reason);
    headersSignal?.addEventListener('abort', onHeadersTimeout, { once: true });

    let upstream: Response;
    try {
      upstream = await fetchImpl(route.upstreamUrl, {
        method: 'POST',
        headers,
        body: upstreamBody,
        signal: abortController.signal,
      });
    } catch (err) {
      headersSignal?.removeEventListener('abort', onHeadersTimeout);
      releaseReservation();
      c.req.raw.signal?.removeEventListener('abort', onClientAbort);
      if (headersSignal?.aborted && !c.req.raw.signal?.aborted) {
        logger.warn('llm-proxy: upstream response headers timed out', {
          sessionId: session.id,
          purpose,
          headersTimeoutMs,
        });
        return c.json(
          {
            type: 'error',
            error: {
              type: 'api_error',
              message: `Upstream LLM response headers timed out after ${Math.round(headersTimeoutMs / 1000)}s.`,
            },
          },
          504,
        );
      }
      throw err;
    }
    headersSignal?.removeEventListener('abort', onHeadersTimeout);

    const recordRunCost = (cost: number) => {
      if (!effectiveRunKey || cost <= 0) return priorRunSpent;
      const cur = activeRunSpendUsd.get(effectiveRunKey)?.spent ?? 0;
      const next = cur + cost;
      activeRunSpendUsd.set(effectiveRunKey, { spent: next, updatedAt: clock.now() });
      return next;
    };

    const computeEffectiveCost = (acc: ReturnType<typeof createUsageAccumulator>): number => {
      const totalIn = acc.inputTokens + acc.cacheReadTokens + acc.cacheWriteTokens;
      const rate = modelCatalog.getModelRates(target, acc.billedModel, requestedModel, totalIn);
      const fallbackCost = computeCostUsd(
        acc.billedModel,
        {
          input_tokens: acc.inputTokens,
          output_tokens: acc.outputTokens,
          cache_creation_input_tokens: acc.cacheWriteTokens,
          cache_read_input_tokens: acc.cacheReadTokens,
        },
        rate,
      );
      return resolveEffectiveCostUsd(acc, fallbackCost);
    };

    // Distinct non-retryable handling for OpenCode Go plan quota 429s
    if (target === 'opencode-go' && upstream.status === 429) {
      c.req.raw.signal?.removeEventListener('abort', onClientAbort);
      releaseReservation();
      const errTxt = await upstream.text();
      if (isOpenCodeGoQuotaError(errTxt)) {
        return c.json(
          {
            type: 'error',
            error: {
              type: 'rate_limit_error',
              code: 'opencode_go_quota_exceeded',
              message: `${OPENCODE_GO_QUOTA_EXCEEDED_TEXT} (5-hour, weekly, or monthly plan limit reached). Wait for the window to reset or ask an admin to switch models in Admin -> Models.`,
            },
          },
          429,
          { 'x-should-retry': 'false' },
        );
      }
      return new Response(errTxt, {
        status: 429,
        headers: { 'Content-Type': upstream.headers.get('content-type') || 'application/json' },
      });
    }

    const contentType = upstream.headers.get('content-type') || 'application/json';
    if (!contentType.includes('text/event-stream') || !upstream.body) {
      let txt: string;
      try {
        txt = await upstream.text();
      } catch (err) {
        c.req.raw.signal?.removeEventListener('abort', onClientAbort);
        releaseReservation();
        throw err;
      }
      c.req.raw.signal?.removeEventListener('abort', onClientAbort);
      try {
        let parsedJson: unknown = null;
        try {
          parsedJson = JSON.parse(txt);
        } catch (err) {
          ignore(
            err,
            'llm-proxy: upstream returned non-JSON body; no usage to bill',
            { sessionId: session.id, status: upstream.status },
            'debug',
          );
        }
        const acc = createUsageAccumulator(requestedModel);
        applyUsagePayload(route.protocol, parsedJson, acc);
        const totalIn = acc.inputTokens + acc.cacheWriteTokens + acc.cacheReadTokens;
        if (totalIn > 0 || acc.outputTokens > 0 || acc.reportedCostUsd !== null || acc.reportedListCostUsd !== null) {
          const cost = computeEffectiveCost(acc);
          recordRunCost(cost);
          bookSpend(cost, totalIn, acc.outputTokens, acc.billedModel);
        }
      } catch (err) {
        // Losing a spend record weakens the daily cap: make it loud.
        logger.error('llm-proxy: failed to record spend', { sessionId: session.id, purpose, err });
      } finally {
        releaseReservation();
      }
      return new Response(txt, {
        status: upstream.status,
        headers: { 'Content-Type': contentType },
      });
    }

    // Stream SSE while tapping usage events and enforcing in-flight per-run ceiling
    const acc = createUsageAccumulator(requestedModel);
    let spendRecorded = false;
    let lineBuf = '';
    let unparsedEvents = 0;
    const decoder = new TextDecoder();

    let reader: ReadableStreamDefaultReader<Uint8Array>;
    try {
      reader = upstream.body.getReader();
    } catch (err) {
      c.req.raw.signal?.removeEventListener('abort', onClientAbort);
      releaseReservation();
      throw err;
    }

    const flushSpendOnce = () => {
      if (spendRecorded) return;
      spendRecorded = true;
      inFlightStreams.delete(drainStream);
      c.req.raw.signal?.removeEventListener('abort', drainStream);
      if (lineBuf.trim().length > 0) {
        const res = processSseChunk(lineBuf, route.protocol, acc, { eof: true });
        unparsedEvents += res.unparsedEvents;
        lineBuf = '';
      }
      if (unparsedEvents > 0) {
        logger.warn('llm-proxy: some SSE events could not be parsed for usage accounting', {
          sessionId: session.id,
          unparsedEvents,
        });
      }
      try {
        const cost = computeEffectiveCost(acc);
        const totalIn = acc.inputTokens + acc.cacheWriteTokens + acc.cacheReadTokens;
        if (cost > 0 || totalIn > 0 || acc.outputTokens > 0) {
          recordRunCost(cost);
          bookSpend(cost, totalIn, acc.outputTokens, acc.billedModel);
        }
      } catch (err) {
        logger.error('llm-proxy: failed to record streamed spend', { sessionId: session.id, purpose, err });
      } finally {
        releaseReservation();
      }
    };

    // Shutdown or client disconnect: bill what was streamed so far and stop the upstream call
    const drainStream = () => {
      flushSpendOnce();
      abortController.abort();
      reader
        .cancel()
        .catch((err) =>
          ignore(err, 'llm-proxy: cancelling upstream on shutdown failed', { sessionId: session.id }, 'debug'),
        );
    };
    inFlightStreams.add(drainStream);
    c.req.raw.signal?.removeEventListener('abort', onClientAbort);
    c.req.raw.signal?.addEventListener('abort', drainStream, { once: true });
    if (c.req.raw.signal?.aborted) drainStream();
    const stream = new ReadableStream({
      async pull(controller) {
        const idleSignal = streamIdleTimeoutMs > 0 ? clock.timeoutSignal(streamIdleTimeoutMs) : null;
        let readTimedOut = false;
        let onIdleAbort: (() => void) | null = null;
        const readPromise = reader.read();
        if (idleSignal) {
          readPromise.catch((lateErr) =>
            ignore(
              lateErr,
              'llm-proxy: aborted upstream read settled after idle timeout',
              { sessionId: session.id },
              'debug',
            ),
          );
        }
        let readResult: Awaited<ReturnType<typeof reader.read>>;
        try {
          readResult = idleSignal
            ? await Promise.race([
                readPromise,
                new Promise<never>((_, reject) => {
                  onIdleAbort = () => {
                    readTimedOut = true;
                    reject(
                      idleSignal.reason ??
                        new DOMException('Upstream LLM stream idle timeout', 'TimeoutError'),
                    );
                  };
                  if (idleSignal.aborted) onIdleAbort();
                  else idleSignal.addEventListener('abort', onIdleAbort, { once: true });
                }),
              ])
            : await readPromise;
        } catch (err) {
          if (idleSignal && onIdleAbort) idleSignal.removeEventListener('abort', onIdleAbort);
          flushSpendOnce();
          if (readTimedOut && !c.req.raw.signal?.aborted) {
            logger.warn('llm-proxy: upstream SSE stream stalled; aborting stream', {
              sessionId: session.id,
              purpose,
              streamIdleTimeoutMs,
            });
            abortController.abort();
            reader
              .cancel()
              .catch((cancelErr) =>
                ignore(
                  cancelErr,
                  'llm-proxy: cancelling stalled upstream stream failed',
                  { sessionId: session.id },
                  'debug',
                ),
              );
            const errPayload = JSON.stringify({
              type: 'error',
              error: {
                type: 'api_error',
                message: `Upstream LLM stream timed out after ${Math.round(streamIdleTimeoutMs / 1000)}s of inactivity.`,
              },
            });
            const prefix = lineBuf.length > 0 ? '\n\n' : '';
            controller.enqueue(sseEncoder.encode(`${prefix}event: error\ndata: ${errPayload}\n\n`));
            controller.close();
            return;
          }
          throw err;
        }
        if (idleSignal && onIdleAbort) idleSignal.removeEventListener('abort', onIdleAbort);
        const { done, value } = readResult;
        if (done) {
          flushSpendOnce();
          controller.close();
          return;
        }
        controller.enqueue(value);
        lineBuf += decoder.decode(value, { stream: true });
        const processed = processSseChunk(lineBuf, route.protocol, acc);
        lineBuf = processed.remainder;
        unparsedEvents += processed.unparsedEvents;

        // In-flight ceiling guard: abort stream if run exceeds its ceiling
        if (runCeilingUsd > 0) {
          const currentCost = computeEffectiveCost(acc);
          if (priorRunSpent + currentCost > runCeilingUsd) {
            flushSpendOnce();
            abortController.abort();
            reader
              .cancel()
              .catch((err) =>
                ignore(err, 'llm-proxy: cancelling upstream after ceiling failed', { sessionId: session.id }, 'debug'),
              );
            controller.close();
            return;
          }
        }
      },
      cancel() {
        flushSpendOnce();
        abortController.abort();
        reader
          .cancel()
          .catch((err) =>
            ignore(err, 'llm-proxy: cancelling upstream after client abort failed', { sessionId: session.id }, 'debug'),
          );
      },
    });

    return new Response(stream, {
      status: upstream.status,
      headers: {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
      },
    });
  };

  return Object.assign(handler, {
    inFlightStreams: () => inFlightStreams.size,
    drain: () => {
      for (const drainOne of [...inFlightStreams]) drainOne();
    },
  });
}

const utf8 = new TextDecoder();

export interface LlmProxyHandler {
  (c: Context): Promise<Response>;
  /** Number of SSE responses still streaming. */
  inFlightStreams(): number;
  /** Records spend for every in-flight stream and aborts their upstream calls (graceful shutdown). */
  drain(): void;
}
