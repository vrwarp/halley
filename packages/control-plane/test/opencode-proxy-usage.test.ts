import { describe, expect, it } from 'vitest';
import {
  applyUsagePayload,
  createUsageAccumulator,
  isOpenCodeGoQuotaError,
  prepareUpstreamJsonBody,
  processSseChunk,
  resolveEffectiveCostUsd,
  validateProxyRoute,
} from '../src/proxy/opencode-proxy-usage.js';

describe('validateProxyRoute', () => {
  it('allows valid Anthropic Messages and count_tokens routes', () => {
    const msg = validateProxyRoute({
      target: 'anthropic',
      method: 'POST',
      rawUrl: 'http://localhost:8080/internal/llm/anthropic/v1/messages?beta=true',
      mountPrefix: '/internal/llm/anthropic',
      upstreamBaseUrl: 'https://api.anthropic.com',
    });
    expect(msg.ok).toBe(true);
    if (msg.ok) {
      expect(msg.protocol).toBe('anthropic-messages');
      expect(msg.isCountTokens).toBe(false);
      expect(msg.upstreamUrl).toBe('https://api.anthropic.com/v1/messages?beta=true');
    }

    const cnt = validateProxyRoute({
      target: 'anthropic',
      method: 'POST',
      rawUrl: '/internal/llm/anthropic/v1/messages/count_tokens',
      mountPrefix: '/internal/llm/anthropic',
      upstreamBaseUrl: 'https://api.anthropic.com',
    });
    expect(cnt.ok).toBe(true);
    if (cnt.ok) {
      expect(cnt.isCountTokens).toBe(true);
      expect(cnt.upstreamUrl).toBe('https://api.anthropic.com/v1/messages/count_tokens');
    }
  });

  it('allows valid OpenCode Go routes across all 4 wire protocols and preserves base path', () => {
    const base = 'https://opencode.ai/inference/go';

    const r1 = validateProxyRoute({
      target: 'opencode-go',
      method: 'POST',
      rawUrl: '/internal/llm/opencode-go/openai/v1/chat/completions',
      mountPrefix: '/internal/llm/opencode-go',
      upstreamBaseUrl: base,
    });
    expect(r1.ok).toBe(true);
    if (r1.ok) {
      expect(r1.protocol).toBe('openai-completions');
      expect(r1.upstreamUrl).toBe('https://opencode.ai/inference/go/openai/v1/chat/completions');
    }

    const r2 = validateProxyRoute({
      target: 'opencode-go',
      method: 'POST',
      rawUrl: '/internal/llm/opencode-go/openai/v1/responses',
      mountPrefix: '/internal/llm/opencode-go',
      upstreamBaseUrl: base,
    });
    expect(r2.ok).toBe(true);
    if (r2.ok) {
      expect(r2.protocol).toBe('openai-responses');
      expect(r2.upstreamUrl).toBe('https://opencode.ai/inference/go/openai/v1/responses');
    }

    const r3 = validateProxyRoute({
      target: 'opencode-go',
      method: 'POST',
      rawUrl: '/internal/llm/opencode-go/anthropic/v1/messages',
      mountPrefix: '/internal/llm/opencode-go',
      upstreamBaseUrl: base,
    });
    expect(r3.ok).toBe(true);
    if (r3.ok) {
      expect(r3.protocol).toBe('anthropic-messages');
      expect(r3.upstreamUrl).toBe('https://opencode.ai/inference/go/anthropic/v1/messages');
    }

    const r4 = validateProxyRoute({
      target: 'opencode-go',
      method: 'POST',
      rawUrl: '/internal/llm/opencode-go/google/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse&key=leaked',
      mountPrefix: '/internal/llm/opencode-go',
      upstreamBaseUrl: base,
    });
    expect(r4.ok).toBe(true);
    if (r4.ok) {
      expect(r4.protocol).toBe('google-generative-ai');
      expect(r4.pathModelId).toBe('gemini-2.5-pro');
      // Only alt=sse is allowed; unknown query params like key=leaked are stripped
      expect(r4.upstreamUrl).toBe(
        'https://opencode.ai/inference/go/google/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse',
      );
    }
  });

  it('rejects non-POST methods, traversal, encoded slashes/dots, and non-inference routes', () => {
    const getReq = validateProxyRoute({
      target: 'opencode-go',
      method: 'GET',
      rawUrl: '/internal/llm/opencode-go/v1/models',
      mountPrefix: '/internal/llm/opencode-go',
      upstreamBaseUrl: 'https://opencode.ai/inference/go',
    });
    expect(getReq.ok).toBe(false);
    if (!getReq.ok) expect(getReq.status).toBe(405);

    const traversal = validateProxyRoute({
      target: 'opencode-go',
      method: 'POST',
      rawUrl: '/internal/llm/opencode-go/openai/v1/../../admin',
      mountPrefix: '/internal/llm/opencode-go',
      upstreamBaseUrl: 'https://opencode.ai/inference/go',
    });
    expect(traversal.ok).toBe(false);
    if (!traversal.ok) expect(traversal.status).toBe(400);

    const encodedTraversal = validateProxyRoute({
      target: 'opencode-go',
      method: 'POST',
      rawUrl: '/internal/llm/opencode-go/openai/%2e%2e/v1/chat/completions',
      mountPrefix: '/internal/llm/opencode-go',
      upstreamBaseUrl: 'https://opencode.ai/inference/go',
    });
    expect(encodedTraversal.ok).toBe(false);
    if (!encodedTraversal.ok) expect(encodedTraversal.status).toBe(400);

    const unknownRoute = validateProxyRoute({
      target: 'opencode-go',
      method: 'POST',
      rawUrl: '/internal/llm/opencode-go/openai/v1/embeddings',
      mountPrefix: '/internal/llm/opencode-go',
      upstreamBaseUrl: 'https://opencode.ai/inference/go',
    });
    expect(unknownRoute.ok).toBe(false);
    if (!unknownRoute.ok) expect(unknownRoute.status).toBe(404);
  });
});

describe('prepareUpstreamJsonBody', () => {
  it('injects stream_options.include_usage on streaming OpenAI Chat Completions and canonicalizes model', () => {
    const out = prepareUpstreamJsonBody(
      'openai-completions',
      { model: 'kimi-k2.5', stream: true, messages: [] },
      'kimi-k2.5',
    );
    const parsed = JSON.parse(out) as Record<string, unknown>;
    expect(parsed.model).toBe('kimi-k2.5');
    expect((parsed.stream_options as Record<string, unknown>).include_usage).toBe(true);
  });

  it('does not add model field to Gemini bodies', () => {
    const out = prepareUpstreamJsonBody(
      'google-generative-ai',
      { contents: [{ role: 'user', parts: [{ text: 'hi' }] }] },
      'gemini-2.5-pro',
    );
    const parsed = JSON.parse(out) as Record<string, unknown>;
    expect(parsed.model).toBeUndefined();
    expect(Array.isArray(parsed.contents)).toBe(true);
  });
});

describe('SSE framing & multi-protocol usage accounting', () => {
  it('handles CRLF, bare CR, data: without space, split chunks, and EOF without trailing newline', () => {
    const acc = createUsageAccumulator('kimi-k2.5');
    const chunk1 = 'data:{"model":"kimi-k2.5","choices":[]}\r\ndata: {"usage":{"prompt_tokens":1000,';
    const chunk2 = '"completion_tokens":200,"prompt_tokens_details":{"cached_tokens":400},"cost":0,"opencode":{"list_cost":0.0123}}}\rdata:[DONE]';

    const r1 = processSseChunk(chunk1, 'openai-completions', acc);
    expect(r1.remainder).toContain('prompt_tokens');
    const r2 = processSseChunk(r1.remainder + chunk2, 'openai-completions', acc, { eof: true });
    expect(r2.remainder).toBe('');

    expect(acc.inputTokens).toBe(600);
    expect(acc.cacheReadTokens).toBe(400);
    expect(acc.outputTokens).toBe(200);
    expect(acc.reportedCostUsd).toBe(0);
    expect(acc.reportedListCostUsd).toBe(0.0123);
    // When cost === 0 on OpenCode Go, notional list_cost is billed against daily cap
    expect(resolveEffectiveCostUsd(acc, 0.005)).toBe(0.0123);
  });

  it('parses OpenAI Responses response.incomplete usage', () => {
    const acc = createUsageAccumulator('glm-5');
    applyUsagePayload(
      'openai-responses',
      {
        type: 'response.incomplete',
        response: {
          model: 'glm-5',
          usage: {
            input_tokens: 1500,
            output_tokens: 350,
            input_tokens_details: { cached_tokens: 500 },
            cost: 0,
            opencode: { list_cost: 0.025 },
          },
        },
      },
      acc,
    );
    expect(acc.inputTokens).toBe(1000);
    expect(acc.cacheReadTokens).toBe(500);
    expect(acc.outputTokens).toBe(350);
    expect(resolveEffectiveCostUsd(acc, 0.01)).toBe(0.025);
  });

  it('overwrites cumulative Gemini usageMetadata including thoughtsTokenCount', () => {
    const acc = createUsageAccumulator('gemini-2.5-pro');
    applyUsagePayload(
      'google-generative-ai',
      {
        modelVersion: 'gemini-2.5-pro',
        usageMetadata: {
          promptTokenCount: 1000,
          cachedContentTokenCount: 200,
          candidatesTokenCount: 50,
          thoughtsTokenCount: 100,
        },
      },
      acc,
    );
    applyUsagePayload(
      'google-generative-ai',
      {
        modelVersion: 'gemini-2.5-pro',
        usageMetadata: {
          promptTokenCount: 1000,
          cachedContentTokenCount: 200,
          candidatesTokenCount: 120,
          thoughtsTokenCount: 250,
        },
      },
      acc,
    );
    expect(acc.inputTokens).toBe(800);
    expect(acc.cacheReadTokens).toBe(200);
    expect(acc.outputTokens).toBe(370);
  });

  it('classifies OpenCode Go quota errors distinctly from transient rate limits', () => {
    expect(isOpenCodeGoQuotaError('{"error":{"type":"GoUsageLimitError","message":"5-hour usage limit reached"}}')).toBe(true);
    expect(isOpenCodeGoQuotaError('Monthly limit exceeded for Go plan')).toBe(true);
    expect(isOpenCodeGoQuotaError('Too many concurrent requests, please slow down')).toBe(false);
  });
});
