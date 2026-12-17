/**
 * Halley Help's agent runs on whichever provider the install is configured for (Anthropic or
 * OpenCode Go), on the model an admin picked for Help, always on Help's own allowance, and falls back
 * to the scripted brain when no provider has a key.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HelpAgentResponseSchema, makeReferenceCode, type HelpAgentRequest } from '@halley/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { FetchFn } from '../src/clock.js';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { resetServiceOutcomes } from '../src/help/outcomes.js';
import { createControlPlane } from '../src/index.js';

const tmpDirs: string[] = [];
const planes: Array<ReturnType<typeof createControlPlane>> = [];

afterEach(async () => {
  resetServiceOutcomes();
  for (const cp of planes.splice(0)) {
    cp.dispose();
    cp.db.close();
  }
  for (const dir of tmpDirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
});

const driver: WorkspaceDriver = {
  ensureRunning: async () => ({ runnerUrl: 'http://runner.test', astroUrl: 'http://astro.test', astroBase: '/', baseSha: 'abc1234' }),
  stop: async () => {},
  destroy: async () => {},
  duplicateWorkspace: async () => {},
  pushSessionBranch: async () => {},
  fetchIntoSession: async () => {},
};

const CARD = { rhythm: 'hoping', line: 'What were you hoping to do?', answers: [{ label: 'Post the notice', do: { kind: 'goal', goalId: 'publish', words: 'post the notice' } }] };

/** An OpenAI chat-completions stream that calls `show_card`, as OpenCode Go sends it. */
function openAiToolStream(): Response {
  const args = JSON.stringify(CARD);
  const chunks = [
    { id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'kimi-k3', choices: [{ index: 0, delta: { role: 'assistant', tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'show_card', arguments: args.slice(0, 20) } }] } }] },
    { id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'kimi-k3', choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: args.slice(20) } }] } }] },
    { id: 'c1', object: 'chat.completion.chunk', created: 1, model: 'kimi-k3', choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 2000, completion_tokens: 60, total_tokens: 2060 } },
  ];
  const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

async function setup(opts: { provider: 'anthropic' | 'opencode-go'; anthropicKey?: string; goKey?: string; goAnswer?: () => Response }) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-help-providers-'));
  tmpDirs.push(tmp);
  const calls: string[] = [];
  const fakeFetch: FetchFn = async (input) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    calls.push(url);
    if (url.startsWith('http://go.test/') && url.includes('/chat/completions')) return (opts.goAnswer ?? openAiToolStream)();
    if (url.startsWith('http://go.test/')) return new Response('not here', { status: 404 });
    return new Response('{}', { status: 529 });
  };
  const cfg = {
    ...loadConfig(),
    dataDir: tmp,
    logDir: path.join(tmp, 'logs'),
    devLoginEnabled: true,
    adminEmails: ['admin@church.org'],
    allowedEmails: [],
    allowedDomains: ['church.org'],
    sessionSecret: 'test-secret-help-providers',
    dbBackupIntervalMs: 0,
    anthropicApiKey: opts.anthropicKey ?? '',
    anthropicBaseUrl: 'http://ai.test',
    opencodeApiKey: opts.goKey ?? '',
    opencodeGoBaseUrl: 'http://go.test',
    modelProvider: opts.provider,
    modelId: opts.provider === 'anthropic' ? 'claude-haiku-5-5' : 'kimi-k3',
    conflictModelId: opts.provider === 'anthropic' ? 'claude-haiku-5-5' : 'kimi-k3',
    escalationModelId: opts.provider === 'anthropic' ? 'claude-opus-5-5' : 'kimi-k3.1-pro',
  };
  const cp = createControlPlane(cfg, driver, undefined, { fetch: fakeFetch });
  planes.push(cp);
  const login = async (email: string) => {
    const res = await cp.app.request('/api/auth/dev-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, name: email.split('@')[0] }) });
    return (res.headers.get('set-cookie') || '').split(';')[0]!;
  };
  const admin = await login('admin@church.org');
  const call = (cookie: string, method: string, url: string, body?: unknown) =>
    cp.app.request(`/api/help${url}`, { method, headers: { Cookie: cookie, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { cp, admin, call, calls };
}

const agentReq = (code: string): HelpAgentRequest => ({
  code,
  from: 'start',
  context: { source: 'button', screen: 'dashboard', route: '/', sessionId: null, situation: 'general', matchedKnown: false, failure: null, action: null, trail: [], goalGuesses: [], lights: null, taps: 0, answers: [], tried: [] },
});

describe('Halley Help: the agent on every provider', () => {
  it('runs on OpenCode Go when the install is configured for it, on Help’s own allowance', async () => {
    const t = await setup({ provider: 'opencode-go', goKey: 'go-key' });
    expect(t.cp.help.settings().modelInUse).toBe('opencode-go/kimi-k3');
    const code = makeReferenceCode({ atMs: Date.now(), deviceId: '7K' });
    const res = await t.call(t.admin, 'POST', '/agent', agentReq(code));
    const answer = HelpAgentResponseSchema.parse(await res.json());
    expect(answer).toMatchObject({ ok: true, card: { line: 'What were you hoping to do?' } });
    expect(t.calls.some((u) => u === 'http://go.test/openai/v1/chat/completions')).toBe(true);
    expect(t.calls.some((u) => u.startsWith('http://ai.test'))).toBe(false);
    // Paid from Help's allowance, not the editing allowance
    expect(t.cp.help.allowance(null).help.spentTodayUsd).toBeGreaterThan(0);
  });

  it('uses the model an admin picked for Help in Admin → Models', async () => {
    const t = await setup({ provider: 'opencode-go', goKey: 'go-key' });
    const put = await t.call(t.admin, 'PUT', '/settings', { helpDailyCapUsd: 0.5, developerName: null, model: 'opencode-go/glm-5.3-flash' });
    expect(put.status).toBe(200);
    expect(((await put.json()) as { modelInUse: string }).modelInUse).toBe('opencode-go/glm-5.3-flash');
    expect((await t.call(t.admin, 'PUT', '/settings', { helpDailyCapUsd: 0.5, developerName: null, model: 'openai/gpt-1' })).status).toBe(400);
  });

  it('falls back to the scripted brain when no provider has a key, and when the provider fails', async () => {
    const none = await setup({ provider: 'opencode-go' });
    expect(none.cp.help.settings().modelInUse).toBe('none');
    const code = makeReferenceCode({ atMs: Date.now(), deviceId: '7K' });
    expect(HelpAgentResponseSchema.parse(await (await none.call(none.admin, 'POST', '/agent', agentReq(code))).json())).toEqual({ ok: false, reason: 'no_ai' });
    const failing = await setup({ provider: 'opencode-go', goKey: 'go-key', goAnswer: () => new Response('{"error":{"message":"overloaded"}}', { status: 529, headers: { 'content-type': 'application/json' } }) });
    const r = HelpAgentResponseSchema.parse(await (await failing.call(failing.admin, 'POST', '/agent', agentReq(code))).json());
    expect(r.ok).toBe(false);
  });

  it('with Anthropic only, Help follows the install onto a small Anthropic model', async () => {
    const t = await setup({ provider: 'anthropic', anthropicKey: 'k' });
    expect(t.cp.help.settings().modelInUse).toBe('anthropic/haiku-latest');
  });
});
