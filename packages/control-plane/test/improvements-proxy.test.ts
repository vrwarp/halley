import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deriveDeveloperToken, hashWorkspaceToken } from '@halley/shared/auth';
import { afterEach, describe, expect, it } from 'vitest';
import type { FetchFn } from '../src/clock.js';
import { loadConfig } from '../src/config.js';

import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { createControlPlane } from '../src/index.js';
import { isModelAllowedForDeveloper } from '../src/proxy/llm-proxy.js';
import { FakeCodeHost, FakeDeveloper, okReviewer } from './helpers/improvements-fixture.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

const SECRET = 'test-secret-developer-proxy';
const driver = (): WorkspaceDriver => ({
  ensureRunning: async () => ({ runnerUrl: 'http://127.0.0.1:1', astroUrl: 'http://127.0.0.1:2', astroBase: '/', baseSha: 'abc' }),
  stop: async () => {},
  destroy: async () => {},
  duplicateWorkspace: async () => {},
  pushSessionBranch: async () => {},
  fetchIntoSession: async () => {},
});

async function setup(level: 'off' | 'reports' | 'full' = 'full') {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-developer-proxy-'));
  const upstreamCalls: Array<{ url: string; model: string }> = [];
  const upstream: FetchFn = async (input, init) => {
    const url = String(input);
    if (!url.startsWith('https://llm.test/')) return new Response('not here', { status: 404 });
    const raw = init?.body;
    const text = typeof raw === 'string' ? raw : raw instanceof Uint8Array ? new TextDecoder().decode(raw) : '{}';
    const body = JSON.parse(text) as { model?: string };
    upstreamCalls.push({ url, model: body.model ?? '' });
    return new Response(JSON.stringify({ id: 'msg_1', type: 'message', model: body.model, content: [], usage: { input_tokens: 100_000, output_tokens: 1_000 } }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  const cfg = {
    ...loadConfig(),
    dataDir: dir,
    sessionSecret: SECRET,
    dbBackupIntervalMs: 0,
    modelId: 'sonnet-latest',
    anthropicApiKey: 'sk-ant-test',
    anthropicBaseUrl: 'https://llm.test',
    improvementsLevel: level,
    developerModel: 'claude-sonnet-4-5',
    developerTriageModel: 'claude-haiku-4-5',
    developerReviewModel: '',
    developerDailyCapUsd: 5,
    devLocalCodeRepo: path.join(dir, 'nowhere'),
  };
  const cp = createControlPlane(cfg, driver(), undefined, {
    fetch: upstream,
    improvements: { developer: new FakeDeveloper(), codeHost: new FakeCodeHost(), reviewer: okReviewer },
  });
  cleanups.push(async () => {
    cp.drainInFlight();
    cp.dispose();
    cp.db.close();
    await fs.rm(dir, { recursive: true, force: true });
  });
  const token = deriveDeveloperToken(SECRET);
  const messages = (headers: Record<string, string>, model = 'claude-sonnet-4-5') =>
    cp.app.request('/internal/llm/anthropic/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify({ model, max_tokens: 100, messages: [{ role: 'user', content: 'hi' }] }),
    });
  const asDeveloper = (extra: Record<string, string> = {}, model?: string) =>
    messages({ Authorization: `Bearer ${token}`, 'x-halley-purpose': 'developer', ...extra }, model);
  return { cp, cfg, token, upstreamCalls, messages, asDeveloper };
}

describe('model proxy: the developer', () => {
  it('lets the developer call its own models, billed to its own cap and to the report', async () => {
    const t = await setup();
    const store = t.cp.improvements!.store;
    t.cp.db.upsertUser({ email: 'ann@example.com', name: 'Ann', picture: null });
    const report = store.createReport({ kind: 'bug', title: 'Save', body: 'x', reporterEmail: 'ann@example.com' });

    const res = await t.asDeveloper({ 'x-halley-report-id': report.id, 'x-halley-job-id': 'job-1' });
    expect(res.status).toBe(200);
    await res.text();
    expect(t.upstreamCalls).toEqual([{ url: 'https://llm.test/v1/messages', model: 'claude-sonnet-4-5' }]);
    const spent = store.spentOn();
    expect(spent).toBeGreaterThan(0.1);
    const month = store.today().slice(0, 7);
    expect(store.spendByReport(month)).toEqual([{ report_id: report.id, usd: spent }]);
    expect(store.spendByPerson(month)[0]).toMatchObject({ reporter_email: 'ann@example.com' });
    // Nobody's own allowance was touched
    const user = t.cp.db.getUserByEmail('ann@example.com')!;
    expect(t.cp.db.getSpendStatus(user.id).spentTodayUsd).toBe(0);

    // The triage model too; a call without a report is still counted
    expect((await t.asDeveloper({}, 'claude-haiku-4-5')).status).toBe(200);
    expect(store.spentOn()).toBeGreaterThan(spent);
  });

  it('refuses the developer token without the developer purpose, and any model that is not the developer\'s', async () => {
    const t = await setup();
    expect((await t.messages({ Authorization: `Bearer ${t.token}` })).status).toBe(401);
    expect((await t.messages({ Authorization: `Bearer ${t.token}`, 'x-halley-purpose': 'chat' })).status).toBe(401);
    expect((await t.messages({ Authorization: 'Bearer wrong', 'x-halley-purpose': 'developer' })).status).toBe(401);
    const other = await t.asDeveloper({}, 'some-other-model');
    expect(other.status).toBe(403);
    expect(t.upstreamCalls).toEqual([]);
    expect(t.cp.improvements!.store.spentOn()).toBe(0);
  });

  it('never lets the developer use a free (training) model, whatever is configured', () => {
    expect(isModelAllowedForDeveloper('glm-5.3', 'opencode-go', ['opencode-go/glm-5.3'])).toBe(true);
    expect(isModelAllowedForDeveloper('glm-5.3-free', 'opencode-go', ['opencode-go/glm-5.3-free'])).toBe(false);
    expect(isModelAllowedForDeveloper('big-pickle', 'opencode-go', ['opencode-go/big-pickle'])).toBe(false);
    expect(isModelAllowedForDeveloper('glm-5.3', 'opencode-go', ['claude-sonnet-4-5'])).toBe(false);
    expect(isModelAllowedForDeveloper('claude-sonnet-4-5', 'anthropic', ['opencode-go/glm-5.3', 'claude-sonnet-4-5'])).toBe(true);
  });

  it('stops at the daily cap with an answer that is not retried, and tells the admins once', async () => {
    const t = await setup();
    const { store, orchestrator } = t.cp.improvements!;
    store.recordSpend({ reportId: null, purpose: 'developer', provider: 'anthropic', model: 'm', costUsd: 5, inputTokens: 0, outputTokens: 0 });
    for (let i = 0; i < 2; i++) {
      const res = await t.asDeveloper();
      expect(res.status).toBe(429);
      expect(res.headers.get('x-should-retry')).toBe('false');
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('developer_cap_reached');
    }
    await orchestrator.idle();
    expect(t.upstreamCalls).toEqual([]);
    expect(store.listAudit().filter((a) => a.action === 'cap.reached')).toHaveLength(1);
    // An admin raises the cap: the developer may call again
    store.updateSettings({ dailyCapUsd: 50 });
    expect((await t.asDeveloper()).status).toBe(200);
  });

  it('a draft cannot pass itself off as the developer', async () => {
    const t = await setup();
    const user = t.cp.db.upsertUser({ email: 'ann@example.com', name: 'Ann', picture: null });
    t.cp.db.createSession({
      id: 'sess-1',
      title: 'Draft',
      slug: 'draft',
      ownerUserId: user.id,
      repo: 'o/r',
      baseBranch: 'main',
      workingBranch: 'halley/sess-1',
      volumeName: 'v-1',
      workspaceTokenHash: hashWorkspaceToken('ws-token'),
    });
    t.cp.improvements!.store.recordSpend({ reportId: null, purpose: 'developer', provider: 'anthropic', model: 'm', costUsd: 5, inputTokens: 0, outputTokens: 0 });
    // The developer's cap is reached, but this is a person's draft: its own allowance counts
    const res = await t.messages({ Authorization: 'Bearer ws-token', 'x-halley-purpose': 'developer' });
    expect(res.status).toBe(200);
    await res.text();
    expect(t.cp.db.getSpendStatus(user.id).spentTodayUsd).toBeGreaterThan(0);
    expect(t.cp.improvements!.store.spentOn()).toBe(5);
  });

  it('the developer may read the model catalog; below level full its token opens nothing', async () => {
    const t = await setup();
    const catalog = await t.cp.app.request('/internal/llm/catalog', { headers: { Authorization: `Bearer ${t.token}` } });
    expect(catalog.status).toBe(200);
    for (const level of ['off', 'reports'] as const) {
      const lower = await setup(level);
      expect((await lower.asDeveloper()).status).toBe(401);
      expect((await lower.cp.app.request('/internal/llm/catalog', { headers: { Authorization: `Bearer ${lower.token}` } })).status).toBe(401);
    }
  });
});
