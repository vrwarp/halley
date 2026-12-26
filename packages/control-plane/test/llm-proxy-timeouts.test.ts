import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { hashWorkspaceToken } from '@halley/shared/auth';
import { Hono } from 'hono';
import { afterEach, describe, expect, it } from 'vitest';
import type { FetchFn } from '../src/clock.js';
import { loadConfig } from '../src/config.js';
import { ControlPlaneDb } from '../src/db.js';
import { createLlmProxyHandler } from '../src/proxy/llm-proxy.js';
import { FakeClock } from './helpers/fake-clock.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function until(cond: () => boolean): Promise<void> {
  for (let i = 0; i < 2000 && !cond(); i++) {
    await new Promise((r) => setImmediate(r));
  }
  expect(cond()).toBe(true);
}

async function setupProxy(opts: {
  clock: FakeClock;
  upstream: FetchFn;
  headersTimeoutMs?: number;
  streamIdleTimeoutMs?: number;
  dailyCapUsd?: number;
}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-llm-timeout-'));
  cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
  const cfg = {
    ...loadConfig(),
    dataDir: dir,
    modelId: 'sonnet-latest',
    anthropicApiKey: 'sk-ant-test',
    anthropicBaseUrl: 'https://llm.test',
    dailySpendCapUsd: opts.dailyCapUsd ?? 10,
  };
  const db = new ControlPlaneDb(path.join(dir, 'cp.sqlite'), cfg);
  cleanups.push(() => db.close());

  const user = db.upsertUser({
    email: 'editor@example.test',
    name: 'Editor',
    picture: null,
  });
  const session = db.createSession({
    id: 'sess-timeout-1',
    title: 'Timeout Test',
    slug: 'timeout-test',
    ownerUserId: user.id,
    repo: 'o/r',
    baseBranch: 'main',
    workingBranch: 'halley/sess-timeout-1',
    volumeName: 'v-sess-timeout-1',
    workspaceTokenHash: hashWorkspaceToken('ws-tok-timeout'),
  });
  db.updateSession(session.id, { status: 'running' });

  const handler = createLlmProxyHandler(cfg, db, undefined, {
    clock: opts.clock,
    fetch: opts.upstream,
    headersTimeoutMs: opts.headersTimeoutMs,
    streamIdleTimeoutMs: opts.streamIdleTimeoutMs,
  });
  const app = new Hono();
  app.all('/internal/llm/anthropic/*', handler);

  const postMessages = (body: Record<string, unknown>) =>
    app.request('/internal/llm/anthropic/v1/messages', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ws-tok-timeout',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    });

  return { db, user, session, handler, postMessages };
}

describe('LLM proxy upstream headers & SSE idle watchdogs', () => {
  it('aborts hung upstream headers at headersTimeoutMs with retryable HTTP 504 and releases user reservation', async () => {
    const clock = new FakeClock();
    let upstreamAborted = false;
    let callCount = 0;

    const upstream: FetchFn = (_input, init) => {
      callCount += 1;
      if (callCount === 1) {
        return new Promise<Response>((_resolve, reject) => {
          const sig = init?.signal;
          sig?.addEventListener(
            'abort',
            () => {
              upstreamAborted = true;
              reject(sig.reason);
            },
            { once: true },
          );
        });
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            model: 'claude-sonnet-4-5',
            usage: { input_tokens: 100, output_tokens: 20 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
      );
    };

    // Tight $0.10 cap so a leaked $0.08 reservation from call #1 + $0.08 reservation on call #2 would fail 429
    const p = await setupProxy({
      clock,
      upstream,
      headersTimeoutMs: 90_000,
      dailyCapUsd: 0.1,
    });

    let settled: Response | null = null;
    const req1 = p
      .postMessages({ model: 'claude-sonnet-4-5', max_tokens: 1024, messages: [] })
      .then((res) => {
        settled = res;
        return res;
      });

    await until(() => callCount === 1 && clock.pendingTimeoutSignals() === 1);
    await clock.advance(89_999);
    expect(settled).toBeNull();
    expect(upstreamAborted).toBe(false);

    await clock.advance(1);
    const res1 = await req1;
    expect(upstreamAborted).toBe(true);
    expect(res1.status).toBe(504);
    const errBody = (await res1.json()) as { type: string; error: { type: string; message: string } };
    expect(errBody.type).toBe('error');
    expect(errBody.error.type).toBe('api_error');
    expect(errBody.error.message).toMatch(/took too long to respond/i);
    expect(p.db.getSpendStatus(p.user.id).spentTodayUsd).toBe(0);

    // Reservation was cleanly released, so immediate retry succeeds instead of 429
    const res2 = await p.postMessages({ model: 'claude-sonnet-4-5', max_tokens: 1024, messages: [] });
    expect(res2.status).toBe(200);
  });

  it('aborts a stalled SSE stream after streamIdleTimeoutMs, flushes partial spend, and emits retryable SSE error', async () => {
    const clock = new FakeClock();
    const enc = new TextEncoder();
    const dec = new TextDecoder();
    let readerCancelled = false;

    const upstream: FetchFn = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              enc.encode(
                `event: message_start\ndata: ${JSON.stringify({
                  type: 'message_start',
                  message: {
                    model: 'claude-sonnet-4-5',
                    usage: { input_tokens: 20_000, output_tokens: 50 },
                  },
                })}\n\n`,
              ),
            );
            // Stall forever without closing
          },
          cancel() {
            readerCancelled = true;
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      );

    const p = await setupProxy({
      clock,
      upstream,
      streamIdleTimeoutMs: 60_000,
    });

    const res = await p.postMessages({
      model: 'claude-sonnet-4-5',
      stream: true,
      max_tokens: 1024,
      messages: [],
    });
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();

    const first = await reader.read();
    expect(first.done).toBe(false);
    expect(dec.decode(first.value)).toContain('message_start');
    expect(p.handler.inFlightStreams()).toBe(1);

    // Start reading next chunk (which stalls until streamIdleTimeoutMs)
    let secondChunk: ReadableStreamReadResult<Uint8Array> | null = null;
    const nextRead = reader.read().then((r) => {
      secondChunk = r;
      return r;
    });

    await until(() => clock.pendingTimeoutSignals() >= 2);
    await clock.advance(59_999);
    expect(secondChunk).toBeNull();
    expect(p.handler.inFlightStreams()).toBe(1);

    await clock.advance(1);
    const errChunk = await nextRead;
    expect(errChunk.done).toBe(false);
    const errText = dec.decode(errChunk.value);
    expect(errText).toContain('event: error');
    expect(errText).toMatch(/stopped responding/i);

    const end = await reader.read();
    expect(end.done).toBe(true);
    expect(readerCancelled).toBe(true);
    expect(p.handler.inFlightStreams()).toBe(0);

    // Partial tokens from message_start were flushed into user spend
    expect(p.db.getSpendStatus(p.user.id).spentTodayUsd).toBeGreaterThan(0.05);
  });

  it('keeps long-running active SSE streams alive past total headersTimeoutMs when chunks arrive within streamIdleTimeoutMs', async () => {
    const clock = new FakeClock();
    const enc = new TextEncoder();
    const dec = new TextDecoder();
    let streamCtrl!: ReadableStreamDefaultController<Uint8Array>;
    let upstreamPulls = 0;

    const upstream: FetchFn = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            streamCtrl = controller;
          },
          pull() {
            upstreamPulls += 1;
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      );

    const p = await setupProxy({
      clock,
      upstream,
      headersTimeoutMs: 90_000,
      streamIdleTimeoutMs: 60_000,
    });

    const res = await p.postMessages({
      model: 'claude-sonnet-4-5',
      stream: true,
      max_tokens: 1024,
      messages: [],
    });
    const reader = res.body!.getReader();
    let expectedPulls = 0;

    const pushAndRead = async (advanceMs: number, ssePayload: string) => {
      expectedPulls += 1;
      const readPromise = reader.read();
      await until(() => upstreamPulls >= expectedPulls);
      await clock.advance(advanceMs);
      streamCtrl.enqueue(enc.encode(ssePayload));
      const chunk = await readPromise;
      expect(chunk.done).toBe(false);
      return dec.decode(chunk.value);
    };

    // 3 chunks spaced 45s apart = 135s total (> 60s idle & > 90s headers), never idle for 60s
    await pushAndRead(
      45_000,
      `event: message_start\ndata: ${JSON.stringify({
        type: 'message_start',
        message: { model: 'claude-sonnet-4-5', usage: { input_tokens: 10_000, output_tokens: 1 } },
      })}\n\n`,
    );
    await pushAndRead(
      45_000,
      `event: content_block_delta\ndata: ${JSON.stringify({
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'Working...' },
      })}\n\n`,
    );
    const finalChunk = await pushAndRead(
      45_000,
      `event: message_delta\ndata: ${JSON.stringify({
        type: 'message_delta',
        usage: { output_tokens: 400 },
      })}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n`,
    );
    expect(finalChunk).toContain('message_stop');
    expect(finalChunk).not.toContain('event: error');

    streamCtrl.close();
    const done = await reader.read();
    expect(done.done).toBe(true);
    expect(p.handler.inFlightStreams()).toBe(0);
    expect(p.db.getSpendStatus(p.user.id).spentTodayUsd).toBeGreaterThan(0.03);
  });

  it('releases user spend reservation when non-SSE upstream.text() rejects mid-body', async () => {
    const clock = new FakeClock();
    let callCount = 0;

    const upstream: FetchFn = async () => {
      callCount += 1;
      if (callCount === 1) {
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.error(new Error('ECONNRESET mid-body'));
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response(
        JSON.stringify({ model: 'claude-sonnet-4-5', usage: { input_tokens: 100, output_tokens: 20 } }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    };

    // Tight $0.10 cap so a leaked $0.05+ reservation would cause the retry to fail 429
    const p = await setupProxy({ clock, upstream, dailyCapUsd: 0.1 });

    const res1 = await p.postMessages({ model: 'claude-sonnet-4-5', max_tokens: 1024, messages: [] });
    expect(res1.status).toBe(500);

    // Reservation was released cleanly, so retry succeeds
    const res2 = await p.postMessages({ model: 'claude-sonnet-4-5', max_tokens: 1024, messages: [] });
    expect(res2.status).toBe(200);
  });

  it('flushes partial spend and cancels upstream immediately when client signal aborts a backpressured SSE stream', async () => {
    const clock = new FakeClock();
    const enc = new TextEncoder();
    let readerCancelled = false;

    const upstream: FetchFn = async () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(
              enc.encode(
                `event: message_start\ndata: ${JSON.stringify({
                  type: 'message_start',
                  message: {
                    model: 'claude-sonnet-4-5',
                    usage: { input_tokens: 25_000, output_tokens: 10 },
                  },
                })}\n\n`,
              ),
            );
          },
          cancel() {
            readerCancelled = true;
          },
        }),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
      );

    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-llm-abort-'));
    cleanups.push(() => fs.rm(dir, { recursive: true, force: true }));
    const cfg = {
      ...loadConfig(),
      dataDir: dir,
      modelId: 'sonnet-latest',
      anthropicApiKey: 'sk-ant-test',
      anthropicBaseUrl: 'https://llm.test',
    };
    const db = new ControlPlaneDb(path.join(dir, 'cp.sqlite'), cfg);
    cleanups.push(() => db.close());
    const user = db.upsertUser({ email: 'editor@example.test', name: 'Editor', picture: null });
    db.createSession({
      id: 'sess-abort-1',
      title: 'Abort Test',
      slug: 'abort-test',
      ownerUserId: user.id,
      repo: 'o/r',
      baseBranch: 'main',
      workingBranch: 'halley/sess-abort-1',
      volumeName: 'v-sess-abort-1',
      workspaceTokenHash: hashWorkspaceToken('ws-tok-abort'),
    });
    db.updateSession('sess-abort-1', { status: 'running' });

    const handler = createLlmProxyHandler(cfg, db, undefined, { clock, fetch: upstream });
    const app = new Hono();
    app.all('/internal/llm/anthropic/*', handler);

    const clientAc = new AbortController();
    const res = await app.request('/internal/llm/anthropic/v1/messages', {
      method: 'POST',
      headers: { Authorization: 'Bearer ws-tok-abort', 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'claude-sonnet-4-5', stream: true, max_tokens: 1024, messages: [] }),
      signal: clientAc.signal,
    });
    const reader = res.body!.getReader();
    await reader.read(); // receive message_start, then stop reading (backpressured)
    expect(handler.inFlightStreams()).toBe(1);

    clientAc.abort();
    await until(() => readerCancelled && handler.inFlightStreams() === 0);
    expect(db.getSpendStatus(user.id).spentTodayUsd).toBeGreaterThan(0.05);
  });
});
