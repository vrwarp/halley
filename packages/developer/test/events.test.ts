import { describe, expect, it } from 'vitest';
import type { DeveloperEvent } from '@halley/shared';
import { backoffDelay, EventClient } from '../src/events.js';

interface Call {
  url: string;
  auth: string | null;
  body: DeveloperEvent;
}

function harness(responses: Array<number | Error>, opts: { maxAttempts?: number } = {}) {
  const calls: Call[] = [];
  const sleeps: number[] = [];
  let token = 'tok-1';
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    calls.push({ url: String(url), auth: headers.get('authorization'), body: JSON.parse(String(init?.body)) as DeveloperEvent });
    const next = responses.shift() ?? 200;
    if (next instanceof Error) throw next;
    return new Response('{}', { status: next });
  }) as typeof fetch;
  const client = new EventClient({
    controlPlaneUrl: 'http://cp.invalid/',
    getToken: () => token,
    fetch: fetchImpl,
    baseDelayMs: 100,
    maxDelayMs: 1000,
    maxAttempts: opts.maxAttempts ?? 5,
    sleep: async (ms) => {
      sleeps.push(ms);
      await new Promise((r) => setTimeout(r, 5));
    },
  });
  return { client, calls, sleeps, setToken: (t: string) => (token = t) };
}

const progress = (n: number): DeveloperEvent => ({ type: 'progress', jobId: 'j', message: `m${n}` });

describe('event client', () => {
  it('posts to the events endpoint with the bearer token', async () => {
    const h = harness([200]);
    expect(await h.client.emit(progress(1))).toBe('delivered');
    expect(h.calls).toEqual([{ url: 'http://cp.invalid/internal/developer/events', auth: 'Bearer tok-1', body: progress(1) }]);
    expect(h.sleeps).toEqual([]);
  });

  it('retries server errors and network failures with exponential backoff, capped', async () => {
    const h = harness([503, new Error('ECONNREFUSED'), 429, 502, 200], { maxAttempts: 6 });
    expect(await h.client.emit(progress(1))).toBe('delivered');
    expect(h.calls).toHaveLength(5);
    expect(h.sleeps).toEqual([100, 200, 400, 800]);
    expect(backoffDelay(9, 100, 1000)).toBe(1000);
  });

  it('reads the token at each attempt', async () => {
    const h = harness([503, 200]);
    const p = h.client.emit(progress(1));
    while (h.calls.length === 0) await new Promise((r) => setTimeout(r, 1));
    h.setToken('tok-2');
    await p;
    expect(h.calls.map((c) => c.auth)).toEqual(['Bearer tok-1', 'Bearer tok-2']);
  });

  it('gives up after the last attempt and moves on to the next event', async () => {
    const h = harness([500, 500, 500, 200], { maxAttempts: 3 });
    const first = h.client.emit(progress(1));
    const second = h.client.emit(progress(2));
    expect(await first).toBe('gave_up');
    expect(await second).toBe('delivered');
    expect(h.calls.map((c) => (c.body as { message: string }).message)).toEqual(['m1', 'm1', 'm1', 'm2']);
  });

  it('does not retry a rejection', async () => {
    const h = harness([400, 200]);
    expect(await h.client.emit(progress(1))).toBe('rejected');
    expect(h.calls).toHaveLength(1);
  });

  it('keeps events in order across retries', async () => {
    const h = harness([503, 200, 503, 503, 200, 200]);
    const outcomes = await Promise.all([1, 2, 3].map((n) => h.client.emit(progress(n))));
    expect(outcomes).toEqual(['delivered', 'delivered', 'delivered']);
    expect(h.calls.map((c) => (c.body as { message: string }).message)).toEqual(['m1', 'm1', 'm2', 'm2', 'm2', 'm3']);
    await h.client.flush();
  });

  it('refuses a malformed event without sending it', async () => {
    const h = harness([200]);
    expect(await h.client.emit({ type: 'progress', jobId: '', message: 'x' })).toBe('rejected');
    expect(h.calls).toHaveLength(0);
  });

  it('after stop, each queued event gets one attempt', async () => {
    const h = harness([503, 503]);
    h.client.stop();
    expect(await h.client.emit(progress(1))).toBe('gave_up');
    expect(h.calls).toHaveLength(1);
  });
});
