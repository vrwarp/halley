/**
 * Halley Help on the server: the one repair and its rules, and the agent's boundary and fallbacks.
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HelpAgentResponseSchema, HelpCaseResponseSchema, makeReferenceCode, type HelpAgentRequest } from '@halley/shared';
import { afterEach, describe, expect, it } from 'vitest';
import type { FetchFn } from '../src/clock.js';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { HELP_AGENT_READ_TOOLS, HELP_AGENT_SUPPORT_TOOLS, HELP_AGENT_TOOLS, isHelpAgentTool, parseModelAnswer, runHelpAgentTool } from '../src/help/agent.js';
import { anthropicThinkingParams, HELP_THINKING_ROOM_TOKENS, usesThinkingBudget } from '../src/help/model.js';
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

function mockDriver(extra: Partial<WorkspaceDriver> = {}): WorkspaceDriver {
  return {
    ensureRunning: async () => ({ runnerUrl: 'http://runner.test', astroUrl: 'http://astro.test', astroBase: '/', baseSha: 'abc1234' }),
    stop: async () => {},
    destroy: async () => {},
    duplicateWorkspace: async () => {},
    pushSessionBranch: async () => {},
    fetchIntoSession: async () => {},
    ...extra,
  };
}

let codeCounter = 100;
const newCode = () => makeReferenceCode({ atMs: Date.now(), deviceId: '7K', random: () => ((codeCounter++ * 37) % 576) / 576 });

type Answer = {
  status?: number;
  blocks: Array<{ type: 'text'; text: string } | { type: 'thinking'; signature: string } | { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }>;
};

/** A Messages answer as a stream, as the real provider and the e2e fake send it. */
function sse(a: Answer): Response {
  const lines: string[] = [];
  const emit = (event: string, data: unknown) => lines.push(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  emit('message_start', { type: 'message_start', message: { usage: { input_tokens: 1000, output_tokens: 1 } } });
  a.blocks.forEach((b, index) => {
    if (b.type === 'text') {
      emit('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } });
      emit('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: b.text } });
    } else if (b.type === 'thinking') {
      // As the API sends it by default: the thinking text left out, only the signature
      emit('content_block_start', { type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } });
      emit('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: b.signature } });
    } else {
      emit('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } });
      const json = JSON.stringify(b.input);
      emit('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json.slice(0, 10) } });
      emit('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: json.slice(10) } });
    }
    emit('content_block_stop', { type: 'content_block_stop', index });
  });
  emit('message_delta', { type: 'message_delta', usage: { output_tokens: 80 } });
  return new Response(lines.join(''), { status: a.status ?? 200, headers: { 'content-type': 'text/event-stream' } });
}

interface Fakes {
  ai: Answer[];
  aiCalls: Array<{ tools: Array<{ name: string }>; system: string; body: Record<string, unknown> }>;
  runnerCalls: string[];
  afterRestart: () => void;
}

async function setup(driver: Partial<WorkspaceDriver> = {}, opts: { aiKey?: boolean } = {}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-help-along-'));
  tmpDirs.push(tmp);
  const fakes: Fakes = { ai: [], aiCalls: [], runnerCalls: [], afterRestart: () => {} };
  const fakeFetch: FetchFn = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith('http://ai.test/')) {
      if (url.endsWith('/v1/models')) return new Response(JSON.stringify({ data: [] }), { status: 200 });
      const body = JSON.parse(String(init?.body)) as { tools: Array<{ name: string }>; system: string };
      fakes.aiCalls.push({ tools: body.tools, system: body.system, body: body as unknown as Record<string, unknown> });
      const next = fakes.ai.shift();
      return next ? sse(next) : new Response('{}', { status: 529 });
    }
    if (url.startsWith('http://runner.test/')) {
      fakes.runnerCalls.push(url.replace('http://runner.test', ''));
      if (url.endsWith('/internal/astro/restart')) fakes.afterRestart();
      return new Response(JSON.stringify({ ok: true, entries: [{ role: 'user', text: 'Please post the Sunday notice' }] }), { status: 200 });
    }
    return new Response('not found', { status: 404 });
  };
  const cfg = {
    ...loadConfig(),
    dataDir: tmp,
    logDir: path.join(tmp, 'logs'),
    devLoginEnabled: true,
    adminEmails: ['admin@church.org'],
    allowedEmails: [],
    allowedDomains: ['church.org'],
    sessionSecret: 'test-secret-help-suite',
    dbBackupIntervalMs: 0,
    anthropicApiKey: opts.aiKey === false ? '' : 'test-key',
    anthropicBaseUrl: 'http://ai.test',
  };
  const cp = createControlPlane(cfg, mockDriver(driver), undefined, { fetch: fakeFetch });
  planes.push(cp);
  const app = cp.app;
  const login = async (email: string, name: string) => {
    const res = await app.request('/api/auth/dev-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, name }) });
    expect(res.status).toBe(200);
    return (res.headers.get('set-cookie') || '').split(';')[0]!;
  };
  const admin = await login('admin@church.org', 'Pastor Mark');
  // Ruth and Tom are contributors (they see only their own cases)
  const allow = await app.request('/api/admin/allowlist', {
    method: 'POST',
    headers: { Cookie: admin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'domain', value: 'volunteers.org', role: 'contributor' }),
  });
  expect(allow.status).toBe(201);
  const ruth = await login('ruth@volunteers.org', 'Ruth');
  const ruthPhone = await login('ruth@volunteers.org', 'Ruth');
  const tom = await login('tom@volunteers.org', 'Tom');
  const call = (cookie: string | null, method: string, url: string, body?: unknown, headers: Record<string, string> = {}) =>
    app.request(`/api/help${url}`, {
      method,
      headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
  const file = async (cookie: string, extra: Record<string, unknown> = {}) => {
    const code = newCode();
    const res = await call(cookie, 'POST', '/cases', { code, moment: 'broken', source: 'menu', situation: 'general', ...extra });
    expect(res.status).toBe(201);
    return code;
  };
  const draft = async (cookie: string) => {
    const created = await app.request('/api/sessions', { method: 'POST', headers: { Cookie: cookie, 'Content-Type': 'application/json' }, body: JSON.stringify({ title: 'Easter' }) });
    const id = ((await created.json()) as { session: { id: string } }).session.id;
    cp.db.updateSession(id, { status: 'running', runner_url: 'http://runner.test' });
    return id;
  };
  return { cp, app, admin, ruth, ruthPhone, tom, call, file, draft, fakes };
}

describe('Halley Help: the repair (Restart my draft)', () => {
  /** A draft whose restart brings its preview back. */
  async function restartable(readyBefore = false) {
    let ready = readyBefore;
    let t: Awaited<ReturnType<typeof setup>> | null = null;
    t = await setup({
      isSessionAstroReady: () => ready,
      restart: async (s) => {
        t!.cp.db.updateSession(s.id, { status: 'running', runner_url: 'http://runner.test' });
        ready = true;
      },
    });
    return t;
  }

  it('runs at once with no confirm, answers with how it went, and runs once per case', async () => {
    const t = await restartable();
    const sessionId = await t.draft(t.ruth);
    const code = await t.file(t.ruth, { sessionId });
    const res = await t.call(t.ruth, 'POST', `/cases/${code}/repairs/restart_workspace`, {});
    expect(res.status).toBe(200);
    expect(((await res.json()) as { repair: unknown }).repair).toMatchObject({ repair: 'restart_workspace', outcome: 'fixed', before: { state: 'degraded', code: 'preview_not_ready' }, after: { state: 'ok' } });
    const again = await t.call(t.ruth, 'POST', `/cases/${code}/repairs/restart_workspace`, {});
    expect(((await again.json()) as { repair: { outcome: string } }).repair.outcome).toBe('already_tried');
    // On the case, and the developer's brief says it was tried
    const d = HelpCaseResponseSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}`)).json()).case;
    expect(d.repairs.map((r) => r.outcome)).toEqual(['fixed']);
    const dev = (await (await t.call(t.admin, 'GET', `/cases/${code}/developer`)).json()) as { brief: { alreadyTried: string[]; severity: { level: string } } };
    expect(dev.brief.alreadyTried).toEqual(['Restart my draft: fixed it.']);
    expect(dev.brief.severity.level).toBe('low');
  });

  it('a draft that was already working before the restart is never "fixed it"', async () => {
    const t = await restartable(true);
    const sessionId = await t.draft(t.ruth);
    const code = await t.file(t.ruth, { sessionId });
    const rec = ((await (await t.call(t.ruth, 'POST', `/cases/${code}/repairs/restart_workspace`, {})).json()) as { repair: unknown }).repair;
    expect(rec).toMatchObject({ outcome: 'not_fixed', before: { state: 'ok' }, reportQuietly: false });
  });

  it('is skipped when the cause is upstream, is not possible without a draft, and only the repairs Help has exist', async () => {
    const t = await setup({ getSupervisorReadiness: async () => ({ ok: false }) } as Partial<WorkspaceDriver>);
    const sessionId = await t.draft(t.ruth);
    const code = await t.file(t.ruth, { sessionId });
    const res = await t.call(t.ruth, 'POST', `/cases/${code}/repairs/restart_workspace`, {});
    expect(((await res.json()) as { repair: { outcome: string; note: string } }).repair).toMatchObject({ outcome: 'skipped_upstream', note: 'supervisor_not_ready' });
    const noDraft = await t.file(t.ruth);
    expect(((await (await t.call(t.ruth, 'POST', `/cases/${noDraft}/repairs/restart_workspace`, {})).json()) as { repair: { outcome: string } }).repair.outcome).toBe('not_available');
    for (const gone of ['restart_preview', 'clear_cache', 'retry_save', 'retry_github', 'resend_email']) expect((await t.call(t.ruth, 'POST', `/cases/${code}/repairs/${gone}`, {})).status).toBe(404);
    // Someone else's draft is not theirs to restart
    const tomCase = await t.file(t.tom, { sessionId });
    expect((await t.call(t.tom, 'POST', `/cases/${tomCase}/repairs/restart_workspace`, {})).status).toBe(200);
    expect(t.fakes.runnerCalls).toHaveLength(0);
  });

  it('old cases with repairs that are gone still load', async () => {
    const t = await setup();
    const code = await t.file(t.ruth);
    const row = t.cp.help.store.getCaseByCode(code)!;
    t.cp.help.store.updateCase(row.id, { repairs_json: JSON.stringify([{ repair: 'clear_cache', at: '2026-12-01T00:00:00Z', where: 'device', outcome: 'fixed', before: null, after: null, note: null, reportQuietly: true }]) });
    t.cp.db.prepared('UPDATE help_cases SET source = ? WHERE id = ?').run('long_press', row.id);
    const d = HelpCaseResponseSchema.parse(await (await t.call(t.ruth, 'GET', `/cases/${code}`)).json()).case;
    expect(d.repairs).toEqual([]);
    expect(d.source).toBeNull();
  });
});

describe('Halley Help: the agent', () => {
  const context = (over: Partial<HelpAgentRequest['context']> = {}): HelpAgentRequest['context'] => ({
    source: 'chat',
    route: '/?session=:x',
    sessionId: null,
    failure: null,
    trail: ['screen:editor', 'intent:publish.open'],
    summary: 'Publish failed twice',
    turns: [],
    tried: [],
    ...over,
  });
  const card = {
    line: 'Publishing stopped before it finished. Your changes are still in your draft.',
    answers: [
      { label: 'Tell the developer', do: { kind: 'send' } },
      { label: 'Restart my draft', do: { kind: 'repair', repair: 'restart_workspace' } },
    ],
  };
  const ask = async (t: Awaited<ReturnType<typeof setup>>, code: string, ctx = context()) =>
    HelpAgentResponseSchema.parse(await (await t.call(t.ruth, 'POST', '/agent', { code, context: ctx })).json());

  it('its tool list holds only read-only lenses and show_card: nothing that edits', () => {
    const names = HELP_AGENT_TOOLS.map((t) => t.name);
    expect(new Set(names)).toEqual(new Set([...HELP_AGENT_READ_TOOLS, ...HELP_AGENT_SUPPORT_TOOLS]));
    expect(HELP_AGENT_SUPPORT_TOOLS).toEqual(['show_card']);
    for (const n of names) expect(n).not.toMatch(/write|edit|bash|publish|submit|prompt|delete|upload|patch|send|commit|push/);
    for (const forbidden of ['write', 'edit', 'bash', 'submit_input', 'restart_preview', 'publish']) expect(isHelpAgentTool(forbidden)).toBe(false);
    // A card's answers can only ask again, run the one repair, send or close
    const show = HELP_AGENT_TOOLS.find((t) => t.name === 'show_card')!;
    expect(JSON.stringify(show.input_schema)).not.toMatch(/goal|point|prepare_request|watch|situation/);
  });

  it('answers with a card, after looking through a read-only lens, on Help’s own allowance; it is told the conversation and the chat summary', async () => {
    const t = await setup();
    const code = await t.file(t.ruth);
    t.fakes.ai.push({ blocks: [{ type: 'tool_use', id: 't1', name: 'check_lens', input: { lens: 'health' } }] }, { blocks: [{ type: 'tool_use', id: 't2', name: 'show_card', input: card }] });
    const r = await ask(t, code, context({ turns: [{ line: 'What happened?', reply: 'The button did nothing' }] }));
    expect(r).toMatchObject({ ok: true, card: { line: card.line }, tools: ['check_lens', 'show_card'] });
    expect(t.fakes.aiCalls[0]!.tools.map((x) => x.name).sort()).toEqual([...HELP_AGENT_READ_TOOLS, ...HELP_AGENT_SUPPORT_TOOLS].sort());
    expect(t.cp.help.store.helpSpend(new Date().toISOString().slice(0, 10)).costUsd).toBeGreaterThan(0);
    expect(t.cp.db.getSpendStatus(t.cp.db.getUserByEmail('ruth@volunteers.org')!.id).spentTodayUsd).toBe(0);
    expect(t.fakes.aiCalls[0]!.system).not.toMatch(/remember/i);
  });

  it('refuses any tool that is not on its list, and runs nothing it asked for', async () => {
    const t = await setup();
    const code = await t.file(t.ruth);
    t.fakes.ai.push({ blocks: [{ type: 'tool_use', id: 't1', name: 'write', input: { path: 'src/pages/index.astro', content: 'x' } }, { type: 'tool_use', id: 't2', name: 'show_card', input: card }] });
    expect(await ask(t, code)).toEqual({ ok: false, reason: 'refused_tool' });
    await expect(runHelpAgentTool({ ctx: t.cp.ctx, help: t.cp.help }, 'submit_input', {}, { user: t.cp.db.getUserByEmail('ruth@volunteers.org')!, sessionId: null, code })).rejects.toThrow('refused_tool');
  });

  it('never prose: a text answer, an answer that does something it cannot, or developer words are refused', async () => {
    const t = await setup();
    const code = await t.file(t.ruth);
    // With thinking on the tool cannot be forced: prose is asked once for the card, then refused
    t.fakes.ai.push({ blocks: [{ type: 'text', text: 'Hello! How can I help you today?' }] }, { blocks: [{ type: 'text', text: 'Of course. What do you need?' }] });
    expect(await ask(t, code)).toEqual({ ok: false, reason: 'not_a_card' });
    expect(t.fakes.aiCalls).toHaveLength(2);
    expect((t.fakes.aiCalls[1]!.body.messages as Array<{ role: string; content: unknown }>).at(-1)).toEqual({ role: 'user', content: 'Answer by calling the show_card tool.' });
    t.fakes.ai.push({ blocks: [{ type: 'text', text: 'Hello!' }] }, { blocks: [{ type: 'tool_use', id: 't', name: 'show_card', input: card }] });
    expect(await ask(t, code)).toMatchObject({ ok: true });
    for (const gone of [{ kind: 'goal', goalId: 'publish', words: 'publish' }, { kind: 'point', goalId: 'publish' }, { kind: 'watch' }, { kind: 'prepare_request', text: 'x' }, { kind: 'edit_file' }]) {
      t.fakes.ai.push({ blocks: [{ type: 'tool_use', id: 't', name: 'show_card', input: { ...card, answers: [{ label: 'Do it', do: gone }] } }] });
      expect(await ask(t, code)).toEqual({ ok: false, reason: 'not_a_card' });
    }
    t.fakes.ai.push({ blocks: [{ type: 'tool_use', id: 't', name: 'show_card', input: { ...card, line: 'The server answered with error 502!' } }] });
    expect(await ask(t, code)).toEqual({ ok: false, reason: 'not_a_card' });
  });

  it('thinks at the level an admin picked (medium unless changed), and sends thinking back unchanged', async () => {
    const t = await setup();
    const code = await t.file(t.ruth);
    expect(t.cp.help.settings().thinkingLevel).toBe('medium');
    t.fakes.ai.push(
      { blocks: [{ type: 'thinking', signature: 'sig-1' }, { type: 'tool_use', id: 't1', name: 'check_lens', input: { lens: 'health' } }] },
      { blocks: [{ type: 'thinking', signature: 'sig-2' }, { type: 'tool_use', id: 't2', name: 'show_card', input: card }] },
    );
    expect(await ask(t, code)).toMatchObject({ ok: true });
    const [first, second] = t.fakes.aiCalls.map((c) => c.body);
    // Thinking on: adaptive with the level as effort, room for it in the output cap, and no forced tool (that would skip thinking)
    expect(first).toMatchObject({ thinking: { type: 'adaptive' }, output_config: { effort: 'medium' }, max_tokens: 700 + HELP_THINKING_ROOM_TOKENS.medium });
    expect(first).not.toHaveProperty('tool_choice');
    expect((second!.messages as Array<{ role: string; content: unknown[] }>)[1]).toEqual({
      role: 'assistant',
      content: [{ type: 'thinking', thinking: '', signature: 'sig-1' }, { type: 'tool_use', id: 't1', name: 'check_lens', input: { lens: 'health' } }],
    });

    // Off: as before the setting, the tool is forced and nothing asks for thinking
    const put = await t.call(t.admin, 'PUT', '/settings', { helpDailyCapUsd: 0.5, developerName: null, thinkingLevel: 'off' });
    expect(((await put.json()) as { thinkingLevel: string }).thinkingLevel).toBe('off');
    t.fakes.aiCalls.length = 0;
    t.fakes.ai.push({ blocks: [{ type: 'tool_use', id: 't', name: 'show_card', input: card }] });
    expect(await ask(t, code)).toMatchObject({ ok: true });
    expect(t.fakes.aiCalls[0]!.body).toMatchObject({ tool_choice: { type: 'any' }, max_tokens: 700 });
    expect(t.fakes.aiCalls[0]!.body).not.toHaveProperty('thinking');
    // A save that names no level keeps it
    await t.call(t.admin, 'PUT', '/settings', { helpDailyCapUsd: 0.5, developerName: null });
    expect(t.cp.help.settings().thinkingLevel).toBe('off');

    // Older models take a budget in tokens; later ones refuse one
    expect(anthropicThinkingParams('claude-haiku-4-5-20251001', 'low')).toEqual({ thinking: { type: 'enabled', budget_tokens: HELP_THINKING_ROOM_TOKENS.low } });
    expect(anthropicThinkingParams('claude-haiku-5-5', 'high')).toEqual({ thinking: { type: 'adaptive' }, output_config: { effort: 'high' } });
    expect(usesThinkingBudget('claude-sonnet-4-6')).toBe(false);
    expect(usesThinkingBudget('claude-opus-4-20250514')).toBe(true);
  });

  it('falls back when the AI is away, the allowance is used, or nobody is signed in', async () => {
    const t = await setup();
    const code = await t.file(t.ruth);
    expect(await ask(t, code)).toEqual({ ok: false, reason: 'ai_failed' }); // the fake answers 529
    await t.call(t.admin, 'PUT', '/settings', { helpDailyCapUsd: 0, developerName: null });
    t.fakes.ai.push({ blocks: [{ type: 'tool_use', id: 't', name: 'show_card', input: card }] });
    const calls = t.fakes.aiCalls.length;
    expect(await ask(t, code)).toEqual({ ok: false, reason: 'allowance_used' });
    expect(t.fakes.aiCalls.length).toBe(calls);
    expect(HelpAgentResponseSchema.parse(await (await t.call(null, 'POST', '/agent', { code, context: context() })).json())).toEqual({ ok: false, reason: 'signed_out' });
    const noKey = await setup({}, { aiKey: false });
    const c2 = await noKey.file(noKey.ruth);
    expect(await ask(noKey, c2)).toEqual({ ok: false, reason: 'no_ai' });
  });

  it('reads a streamed answer and a plain one alike', () => {
    const plain = parseModelAnswer(JSON.stringify({ content: [{ type: 'tool_use', id: 'x', name: 'show_card', input: { a: 1 } }], usage: { input_tokens: 3 } }), 'application/json');
    expect(plain.content[0]).toMatchObject({ name: 'show_card', input: { a: 1 } });
  });
});
