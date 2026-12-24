// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminModelsPanel } from './AdminModelsPanel.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const model = (id: string) => ({ provider: 'anthropic', id, name: id, api: 'anthropic-messages', baseUrl: '', contextWindow: 200_000, maxTokens: 8192, reasoning: true, input: ['text', 'image'], cost: { input: 1, output: 5, cacheRead: 0, cacheWrite: 0 } });
const active = { configVersion: 1, modelProvider: 'anthropic', modelId: 'claude-haiku-5-5', thinkingLevel: 'high', conflictModelId: 'claude-haiku-5-5', escalationModelId: 'claude-opus-5-5', escalationThinkingLevel: 'medium' };
const models = (a: Record<string, unknown>) => ({
  active: a,
  envDefaults: a,
  isOverridden: false,
  providers: { anthropic: { configured: true, models: [model('claude-haiku-5-5'), model('claude-opus-5-5')] }, 'opencode-go': { configured: false, catalogSource: 'static-fallback', models: [] } },
});
const helpSettings = { helpDailyCapUsd: 0.5, developerName: null, model: null, modelInUse: 'anthropic/haiku-latest', thinkingLevel: 'medium', repo: null, repoInUse: 'vrwarp/halley', helpCapMb: 2048 };

describe('AI models: a thinking level for every model', () => {
  it('shows conflict and Help thinking beside their models, and saves what is picked', async () => {
    const puts: Array<{ url: string; body: Record<string, unknown> }> = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        puts.push({ url, body });
        return ok(url.startsWith('/api/help/settings') ? { ...helpSettings, ...body } : models({ ...active, ...body, configVersion: 2 }));
      }
      if (url.startsWith('/api/help/settings')) return ok(helpSettings);
      if (url.startsWith('/api/admin/models')) return ok(models(active));
      return new Response(JSON.stringify({ error: 'Not found' }), { status: 404, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
    render(<AdminModelsPanel />);

    // A choice saved before conflict thinking had its own setting shows the chat level (what it did then)
    const conflict = (await screen.findByLabelText('Conflict Thinking')) as HTMLSelectElement;
    expect(conflict.value).toBe('high');
    const help = (await screen.findByLabelText('Help Thinking')) as HTMLSelectElement;
    expect(help.value).toBe('medium');

    fireEvent.change(conflict, { target: { value: 'low' } });
    fireEvent.change(help, { target: { value: 'high' } });
    fireEvent.click(screen.getByText(/Save & Apply Live/));
    await waitFor(() => expect(puts).toHaveLength(2));
    expect(puts.find((p) => p.url.startsWith('/api/admin/models'))!.body).toMatchObject({ thinkingLevel: 'high', conflictThinkingLevel: 'low' });
    expect(puts.find((p) => p.url.startsWith('/api/help/settings'))!.body).toMatchObject({ model: null, thinkingLevel: 'high' });
  });
});
