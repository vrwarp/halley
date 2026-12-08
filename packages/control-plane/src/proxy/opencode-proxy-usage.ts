import type { LlmProvider } from '@halley/shared';

export type ProxyWireProtocol =
  | 'anthropic-messages'
  | 'openai-completions'
  | 'openai-responses'
  | 'google-generative-ai';

export type RouteValidationResult =
  | {
      ok: true;
      protocol: ProxyWireProtocol;
      canonicalPath: string;
      upstreamUrl: string;
      isCountTokens: boolean;
      pathModelId?: string;
    }
  | {
      ok: false;
      status: 400 | 404 | 405;
      message: string;
    };

const FORBIDDEN_RAW_PATH_PATTERN = /%2e|%2f|%5c|\\|\/\/|%00|\0/i;
const GEMINI_PATH_RE = /^\/google\/v1beta\/models\/([A-Za-z0-9._-]+):(streamGenerateContent|generateContent)$/;

function extractRawPathname(rawUrl: string): string | null {
  // rawUrl may be full URL (http://host/path?q=1) or path-only (/internal/...)
  const schemeIdx = rawUrl.indexOf('://');
  let rest = rawUrl;
  if (schemeIdx !== -1) {
    const pathStart = rawUrl.indexOf('/', schemeIdx + 3);
    rest = pathStart === -1 ? '/' : rawUrl.slice(pathStart);
  }
  const qIdx = rest.indexOf('?');
  const hashIdx = rest.indexOf('#');
  const cut =
    qIdx === -1 ? hashIdx : hashIdx === -1 ? qIdx : Math.min(qIdx, hashIdx);
  return cut === -1 ? rest : rest.slice(0, cut);
}

function decodeAndCheckTraversal(rawSubPath: string): string | null {
  if (!rawSubPath || !rawSubPath.startsWith('/')) return null;
  if (FORBIDDEN_RAW_PATH_PATTERN.test(rawSubPath)) return null;

  let decoded1: string;
  let decoded2: string;
  try {
    decoded1 = decodeURIComponent(rawSubPath);
    decoded2 = decodeURIComponent(decoded1);
  } catch (err) {
    if (err instanceof URIError) return null;
    throw err;
  }
  // Reject double-encoded paths
  if (decoded1 !== decoded2) return null;
  if (FORBIDDEN_RAW_PATH_PATTERN.test(decoded1)) return null;

  const segments = decoded1.split('/');
  for (const seg of segments) {
    if (seg === '.' || seg === '..') return null;
  }
  return decoded1;
}

function buildSafeUpstreamUrl(
  upstreamBaseUrl: string,
  canonicalPath: string,
  allowedQuery: string,
): string | null {
  try {
    const base = new URL(upstreamBaseUrl.replace(/\/+$/, '') + '/');
    const joined = new URL(canonicalPath.slice(1), base);
    const expectedPath = `${base.pathname.replace(/\/+$/, '')}${canonicalPath}`;
    if (joined.origin !== base.origin || joined.pathname !== expectedPath) {
      return null;
    }
    return `${joined.origin}${joined.pathname}${allowedQuery}`;
  } catch (err) {
    if (err instanceof TypeError) return null;
    throw err;
  }
}

/**
 * Validates and canonicalizes an incoming proxy request path & query against strict
 * per-provider `(method, route)` and query-parameter allowlists, inspecting `rawUrl`
 * before Hono's URI pre-decoding.
 */
export function validateProxyRoute(opts: {
  target: LlmProvider;
  method: string;
  rawUrl: string;
  mountPrefix: string;
  upstreamBaseUrl: string;
}): RouteValidationResult {
  if (opts.method.toUpperCase() !== 'POST') {
    return { ok: false, status: 405, message: 'Only POST inference requests are allowed.' };
  }

  const rawPathname = extractRawPathname(opts.rawUrl);
  if (!rawPathname || !rawPathname.startsWith(opts.mountPrefix)) {
    return { ok: false, status: 400, message: 'Invalid proxy path.' };
  }
  const rawSubPath = rawPathname.slice(opts.mountPrefix.length) || '';
  const canonicalPath = decodeAndCheckTraversal(rawSubPath);
  if (!canonicalPath) {
    return { ok: false, status: 400, message: 'Invalid or unsafe proxy path.' };
  }

  let parsedSearchParams: URLSearchParams;
  try {
    parsedSearchParams = new URL(opts.rawUrl, 'http://localhost').searchParams;
  } catch {
    return { ok: false, status: 400, message: 'Malformed request URL.' };
  }

  let protocol: ProxyWireProtocol;
  let isCountTokens = false;
  let pathModelId: string | undefined;
  const outParams = new URLSearchParams();

  if (opts.target === 'anthropic') {
    if (canonicalPath === '/v1/messages') {
      protocol = 'anthropic-messages';
      if (parsedSearchParams.get('beta') === 'true') outParams.set('beta', 'true');
    } else if (canonicalPath === '/v1/messages/count_tokens') {
      protocol = 'anthropic-messages';
      isCountTokens = true;
      if (parsedSearchParams.get('beta') === 'true') outParams.set('beta', 'true');
    } else {
      return { ok: false, status: 404, message: `Unsupported Anthropic proxy route: ${canonicalPath}` };
    }
  } else {
    if (canonicalPath === '/anthropic/v1/messages') {
      protocol = 'anthropic-messages';
      if (parsedSearchParams.get('beta') === 'true') outParams.set('beta', 'true');
    } else if (canonicalPath === '/openai/v1/chat/completions') {
      protocol = 'openai-completions';
    } else if (canonicalPath === '/openai/v1/responses') {
      protocol = 'openai-responses';
    } else {
      const gemMatch = GEMINI_PATH_RE.exec(canonicalPath);
      if (gemMatch) {
        protocol = 'google-generative-ai';
        pathModelId = gemMatch[1]!;
        if (gemMatch[2] === 'streamGenerateContent' && parsedSearchParams.get('alt') === 'sse') {
          outParams.set('alt', 'sse');
        }
      } else {
        return { ok: false, status: 404, message: `Unsupported OpenCode Go proxy route: ${canonicalPath}` };
      }
    }
  }

  const queryStr = outParams.toString();
  const upstreamUrl = buildSafeUpstreamUrl(opts.upstreamBaseUrl, canonicalPath, queryStr ? `?${queryStr}` : '');
  if (!upstreamUrl) {
    return { ok: false, status: 400, message: 'Upstream URL validation failed.' };
  }

  return {
    ok: true,
    protocol,
    canonicalPath,
    upstreamUrl,
    isCountTokens,
    pathModelId,
  };
}

export function isPlainObject(val: unknown): val is Record<string, unknown> {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

/**
 * Ensures streaming OpenAI Chat Completions requests include `stream_options.include_usage = true`
 * so OpenCode emits the final usage + `usage.opencode.list_cost` chunk.
 */
export function prepareUpstreamJsonBody(
  protocol: ProxyWireProtocol,
  parsedBody: Record<string, unknown>,
  requestedModel: string,
): string {
  const next: Record<string, unknown> = { ...parsedBody };
  if (protocol !== 'google-generative-ai') {
    next.model = requestedModel;
  }
  if (protocol === 'openai-completions' && next.stream === true) {
    const existingOpts = isPlainObject(next.stream_options) ? next.stream_options : {};
    next.stream_options = { ...existingOpts, include_usage: true };
  }
  return JSON.stringify(next);
}

export interface AccumulatedUsage {
  billedModel: string;
  inputTokens: number;
  outputTokens: number;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  /** Exact USD charged by OpenCode (`usage.cost`), if reported (`0` is preserved as `0`). */
  reportedCostUsd: number | null;
  /** Notional USD list cost (`usage.opencode.list_cost`), used on OpenCode Go when `cost === 0`. */
  reportedListCostUsd: number | null;
}

export function createUsageAccumulator(initialModel: string): AccumulatedUsage {
  return {
    billedModel: initialModel,
    inputTokens: 0,
    outputTokens: 0,
    cacheWriteTokens: 0,
    cacheReadTokens: 0,
    reportedCostUsd: null,
    reportedListCostUsd: null,
  };
}

function captureOpenCodeCostFields(usage: Record<string, unknown>, acc: AccumulatedUsage): void {
  if (typeof usage.cost === 'number' && Number.isFinite(usage.cost) && usage.cost >= 0) {
    acc.reportedCostUsd = usage.cost;
  }
  const oc = isPlainObject(usage.opencode) ? usage.opencode : null;
  if (oc && typeof oc.list_cost === 'number' && Number.isFinite(oc.list_cost) && oc.list_cost >= 0) {
    acc.reportedListCostUsd = oc.list_cost;
  }
}

/**
 * Applies a parsed JSON payload (either a non-streaming response body or a single SSE `data:` JSON event)
 * to `acc` according to `protocol`.
 */
export function applyUsagePayload(
  protocol: ProxyWireProtocol,
  payload: unknown,
  acc: AccumulatedUsage,
): void {
  if (!isPlainObject(payload)) return;

  if (protocol === 'anthropic-messages') {
    if (typeof payload.model === 'string' && payload.model.trim()) {
      acc.billedModel = payload.model.trim();
    }
    // Streaming `message_start`
    if (payload.type === 'message_start' && isPlainObject(payload.message)) {
      if (typeof payload.message.model === 'string' && payload.message.model.trim()) {
        acc.billedModel = payload.message.model.trim();
      }
      if (isPlainObject(payload.message.usage)) {
        const u = payload.message.usage;
        if (typeof u.input_tokens === 'number') acc.inputTokens = u.input_tokens;
        if (typeof u.output_tokens === 'number') acc.outputTokens = u.output_tokens;
        if (typeof u.cache_creation_input_tokens === 'number') acc.cacheWriteTokens = u.cache_creation_input_tokens;
        if (typeof u.cache_read_input_tokens === 'number') acc.cacheReadTokens = u.cache_read_input_tokens;
        captureOpenCodeCostFields(u, acc);
      }
      return;
    }
    // Streaming `message_delta` OR non-streaming Messages response
    if (isPlainObject(payload.usage)) {
      const u = payload.usage;
      if (typeof u.input_tokens === 'number') acc.inputTokens = u.input_tokens;
      if (typeof u.output_tokens === 'number') acc.outputTokens = u.output_tokens;
      if (typeof u.cache_creation_input_tokens === 'number') acc.cacheWriteTokens = u.cache_creation_input_tokens;
      if (typeof u.cache_read_input_tokens === 'number') acc.cacheReadTokens = u.cache_read_input_tokens;
      captureOpenCodeCostFields(u, acc);
    }
    return;
  }

  if (protocol === 'openai-responses') {
    const resp =
      (payload.type === 'response.completed' || payload.type === 'response.incomplete') &&
      isPlainObject(payload.response)
        ? payload.response
        : payload;
    if (typeof resp.model === 'string' && resp.model.trim()) {
      acc.billedModel = resp.model.trim();
    }
    if (isPlainObject(resp.usage)) {
      const u = resp.usage;
      const cached =
        isPlainObject(u.input_tokens_details) && typeof u.input_tokens_details.cached_tokens === 'number'
          ? u.input_tokens_details.cached_tokens
          : 0;
      if (typeof u.input_tokens === 'number') {
        acc.inputTokens = Math.max(0, u.input_tokens - cached);
        acc.cacheReadTokens = cached;
      }
      if (typeof u.output_tokens === 'number') acc.outputTokens = u.output_tokens;
      captureOpenCodeCostFields(u, acc);
    }
    return;
  }

  if (protocol === 'openai-completions') {
    if (typeof payload.model === 'string' && payload.model.trim()) {
      acc.billedModel = payload.model.trim();
    }
    const choices = Array.isArray(payload.choices) ? payload.choices : null;
    const firstChoice = choices && choices.length > 0 && isPlainObject(choices[0]) ? choices[0] : null;
    const u = isPlainObject(payload.usage)
      ? payload.usage
      : firstChoice && isPlainObject(firstChoice.usage)
        ? firstChoice.usage
        : null;
    if (u) {
      const cached =
        isPlainObject(u.prompt_tokens_details) && typeof u.prompt_tokens_details.cached_tokens === 'number'
          ? u.prompt_tokens_details.cached_tokens
          : 0;
      if (typeof u.prompt_tokens === 'number') {
        acc.inputTokens = Math.max(0, u.prompt_tokens - cached);
        acc.cacheReadTokens = cached;
      }
      if (typeof u.completion_tokens === 'number') acc.outputTokens = u.completion_tokens;
      captureOpenCodeCostFields(u, acc);
    }
    return;
  }

  if (protocol === 'google-generative-ai') {
    if (typeof payload.modelVersion === 'string' && payload.modelVersion.trim()) {
      acc.billedModel = payload.modelVersion.trim();
    }
    if (isPlainObject(payload.usageMetadata)) {
      const u = payload.usageMetadata;
      const prompt = typeof u.promptTokenCount === 'number' ? u.promptTokenCount : 0;
      const cached = typeof u.cachedContentTokenCount === 'number' ? u.cachedContentTokenCount : 0;
      const candidates = typeof u.candidatesTokenCount === 'number' ? u.candidatesTokenCount : 0;
      const thoughts = typeof u.thoughtsTokenCount === 'number' ? u.thoughtsTokenCount : 0;
      // Gemini chunks report cumulative totals: always overwrite, never accumulate
      acc.inputTokens = Math.max(0, prompt - cached);
      acc.cacheReadTokens = cached;
      acc.outputTokens = candidates + thoughts;
      captureOpenCodeCostFields(u, acc);
    }
  }
}

/**
 * Splits SSE text handling `\r\n`, `\r`, and `\n` endings and `data:` with or without a trailing space.
 * Returns any incomplete trailing line to carry over into the next chunk.
 */
export function processSseChunk(
  buffer: string,
  protocol: ProxyWireProtocol,
  acc: AccumulatedUsage,
  opts: { eof?: boolean } = {},
): { remainder: string; unparsedEvents: number } {
  const normalized = buffer.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const lines = normalized.split('\n');
  const remainder = opts.eof ? '' : (lines.pop() ?? '');
  let unparsedEvents = 0;

  for (const line of lines) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const parsed = JSON.parse(payload) as unknown;
      applyUsagePayload(protocol, parsed, acc);
    } catch {
      unparsedEvents += 1;
    }
  }

  return { remainder, unparsedEvents };
}

/**
 * Resolves effective daily-cap USD cost:
 * - Prefer positive `usage.cost` (actual balance charged).
 * - When `usage.cost === 0` (OpenCode Go included allowance), bill notional `usage.opencode.list_cost`
 *   so no single user can exhaust a shared Go allowance.
 * - Fall back to catalog/token pricing when neither is reported (e.g. direct Anthropic or aborted stream).
 */
export function resolveEffectiveCostUsd(acc: AccumulatedUsage, fallbackCatalogCostUsd: number): number {
  if (acc.reportedCostUsd !== null && acc.reportedCostUsd > 0) {
    return acc.reportedCostUsd;
  }
  if (acc.reportedListCostUsd !== null && acc.reportedListCostUsd > 0) {
    return acc.reportedListCostUsd;
  }
  return fallbackCatalogCostUsd;
}

/**
 * Detects whether an upstream OpenCode Go HTTP 429 body indicates plan/quota exhaustion
 * (5-hour, weekly, or monthly allowance) vs. a transient burst rate limit.
 */
export function isOpenCodeGoQuotaError(bodyText: string): boolean {
  const lower = bodyText.toLowerCase();
  return (
    lower.includes('gousagelimiterror') ||
    lower.includes('freeusagelimiterror') ||
    lower.includes('usage limit') ||
    lower.includes('quota') ||
    lower.includes('allowance') ||
    lower.includes('balance') ||
    lower.includes('monthly limit') ||
    lower.includes('weekly limit') ||
    lower.includes('5-hour')
  );
}
