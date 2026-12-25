import { describe, expect, it } from 'vitest';
import { ModelCatalogService, RuntimeModelConfigStore } from '../src/proxy/model-catalog.js';
import type { ControlPlaneDb } from '../src/db.js';
import type { HalleyConfig } from '../src/config.js';

function makeConfig(overrides: Partial<HalleyConfig> = {}): HalleyConfig {
  return {
    anthropicApiKey: 'test-anthropic-key',
    opencodeApiKey: 'test-opencode-key',
    opencodeGoBaseUrl: 'https://opencode.ai/inference/go',
    modelProvider: 'anthropic',
    modelId: 'sonnet-latest',
    conflictModelId: 'sonnet-latest',
    escalationModelId: 'opus-latest',
    thinkingLevel: 'medium',
    conflictThinkingLevel: 'medium',
    escalationThinkingLevel: 'medium',
    ...overrides,
  } as HalleyConfig;
}

describe('ModelCatalogService', () => {
  it('filters out text-only and blocked free Go models, synthesizes compat & thinkingLevelMap, and computes rates', async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          data: [
            {
              id: 'custom-vision-go',
              name: 'Custom Vision Go',
              type: 'chat',
              api: { 'chat-completions': {} },
              modalities: { input: ['text', 'image'] },
              capabilities: {
                tools: { supported: true },
                reasoning: { supported: true, effort: ['low', 'medium', 'high'] },
              },
              limit: { context: 262144, output: 32768 },
              cost: {
                text: {
                  input: { price: 0.6, cache: { read: 0.1, write: 0 } },
                  output: { price: 3.0 },
                },
              },
            },
            {
              id: 'text-only-model',
              name: 'Text Only',
              type: 'chat',
              api: { 'chat-completions': {} },
              modalities: { input: ['text'] },
              capabilities: { tools: { supported: true } },
              limit: { context: 128000, output: 8192 },
            },
            {
              id: 'big-pickle',
              name: 'Big Pickle',
              type: 'chat',
              api: { 'chat-completions': {} },
              modalities: { input: ['text', 'image'] },
              capabilities: { tools: { supported: true } },
              limit: { context: 128000, output: 8192 },
            },
            {
              id: 'promo-free',
              name: 'Promo Free',
              type: 'chat',
              api: { 'chat-completions': {} },
              modalities: { input: ['text', 'image'] },
              capabilities: { tools: { supported: true } },
              limit: { context: 128000, output: 8192 },
            },
          ],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    const catalog = new ModelCatalogService(makeConfig(), { fetch: fakeFetch });
    const goState = await catalog.ensureGoCatalogFresh({ force: true });

    expect(goState.catalogSource).toBe('live');
    expect(goState.models.map((m) => m.id)).toEqual(['custom-vision-go']);
    const custom = goState.models[0]!;
    expect(custom.input).toContain('image');
    expect(custom.inputLimits?.images?.resize?.maxWidth).toBe(2000);
    expect(custom.thinkingLevelMap).toEqual({
      off: null,
      low: 'low',
      medium: 'medium',
      high: 'high',
    });
    expect(custom.compat).toMatchObject({
      supportsStore: false,
      supportsStrictMode: true,
      maxTokensField: 'max_tokens',
    });

    const rates = catalog.getModelRates('opencode-go', 'custom-vision-go', 10_000);
    expect(rates.input).toBe(0.6);
    expect(rates.output).toBe(3.0);
    expect(rates.cacheRead).toBe(0.1);
  });

  it('falls back cleanly to static opencodeGoProvider catalog when live /v1/models fails', async () => {
    const failingFetch: typeof fetch = async () => {
      throw new Error('network unreachable');
    };

    const catalog = new ModelCatalogService(makeConfig(), { fetch: failingFetch });
    const goState = await catalog.ensureGoCatalogFresh({ force: true });

    expect(goState.catalogSource).toBe('static-fallback');
    expect(goState.models.length).toBeGreaterThan(0);
    for (const m of goState.models) {
      expect(m.input).toContain('image');
      expect(m.id.toLowerCase().endsWith('-free')).toBe(false);
      expect(m.id.toLowerCase()).not.toBe('big-pickle');
    }
  });

  it('returns only vision-capable Anthropic models', () => {
    const catalog = new ModelCatalogService(makeConfig());
    const anthropicModels = catalog.getAnthropicModels();
    expect(anthropicModels.length).toBeGreaterThan(0);
    for (const m of anthropicModels) {
      expect(m.input).toContain('image');
    }
  });
});

describe('RuntimeModelConfigStore: conflict thinking', () => {
  function makeStore(saved: Record<string, unknown> | null, config: Partial<HalleyConfig> = {}) {
    let row = saved;
    const db = {
      getModelConfigOverride: () => row,
      setModelConfigOverride: (cfg: Record<string, unknown>) => {
        row = cfg;
      },
      clearModelConfigOverride: () => {
        row = null;
      },
    } as unknown as ControlPlaneDb;
    return { store: new RuntimeModelConfigStore(makeConfig(config), db), saved: () => row };
  }
  const choice = {
    modelProvider: 'anthropic' as const,
    modelId: 'sonnet-latest',
    conflictModelId: 'sonnet-latest',
    escalationModelId: 'opus-latest',
    thinkingLevel: 'high' as const,
    escalationThinkingLevel: 'medium' as const,
  };

  it('has its own level, and a choice saved before the setting keeps thinking as chat does', () => {
    // No admin choice: the install's level
    expect(makeStore(null, { conflictThinkingLevel: 'low' }).store.getActive().conflictThinkingLevel).toBe('low');
    // Saved before conflict thinking had a setting: conflicts thought at the chat level then
    expect(makeStore(choice, { conflictThinkingLevel: 'low' }).store.getActive().conflictThinkingLevel).toBe('high');

    const { store, saved } = makeStore(null);
    expect(store.update({ ...choice, conflictThinkingLevel: 'off' }).conflictThinkingLevel).toBe('off');
    // A caller that names no level means "as chat"
    expect(store.update(choice).conflictThinkingLevel).toBe('high');
    expect(saved()).toMatchObject({ conflictThinkingLevel: 'high' });
    expect(store.reset().conflictThinkingLevel).toBe('medium');
  });
});
