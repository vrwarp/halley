import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setRecorder } from './instance.js';
import { FlightRecorder } from './recorder.js';
import { MemoryRecorderStore } from './recorder-store.js';
import { serverTimeOf, tracedFetch } from './traced-fetch.js';

let recorder: FlightRecorder;
const realFetch = globalThis.fetch;

beforeEach(async () => {
  recorder = new FlightRecorder({ local: null, openStore: async () => new MemoryRecorderStore(), memoryUsage: () => null });
  await recorder.start();
  setRecorder(recorder);
});
afterEach(async () => {
  await recorder.stop();
  setRecorder(null);
  globalThis.fetch = realFetch;
  vi.useRealTimers();
});

const requests = () => recorder.snapshot().events.filter((e) => e.kind === 'request');

describe('tracedFetch', () => {
  it('sends X-Request-Id and records the request with the echoed id and the server clock', async () => {
    let sent: Headers | null = null;
    globalThis.fetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      sent = new Headers(init?.headers);
      return new Response('{}', {
        status: 200,
        headers: { 'X-Request-Id': sent.get('X-Request-Id')!, 'X-Halley-Time': String(Date.now() + 5_000) },
      });
    }) as typeof fetch;
    const res = await tracedFetch('/api/sessions/abc123/publish', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
    expect(res.status).toBe(200);
    const id = sent!.get('X-Request-Id');
    expect(id).toMatch(/^b-[a-z0-9]{6}-\d+$/);
    expect(sent!.get('Content-Type')).toBe('application/json');
    const [req] = requests();
    expect(req).toMatchObject({ requestId: id, echoedId: id, method: 'POST', route: '/api/sessions/:x/publish', outcome: 'ok', status: 200 });
    expect((req as { clockOffsetMs: number }).clockOffsetMs).toBeGreaterThan(4_000);
    // The action it carries out is recorded as an intent, linked by the request id
    expect(recorder.snapshot().events.find((e) => e.kind === 'intent')).toMatchObject({ action: 'publish.start', ref: id });
  });

  it('freezes a case on a server error and on a network error, and still behaves like fetch', async () => {
    globalThis.fetch = vi.fn(async () => new Response('bad gateway', { status: 502 })) as typeof fetch;
    const res = await tracedFetch('/api/sessions/abc/sync', { method: 'POST' });
    expect(res.status).toBe(502);
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }) as typeof fetch;
    await expect(tracedFetch('/api/sessions')).rejects.toThrow('Failed to fetch');
    const cases = await recorder.listFrozenCases();
    expect(cases.map((c) => c.trigger.kind).sort()).toEqual(['http_5xx', 'network_error']);
    expect(cases.find((c) => c.trigger.kind === 'http_5xx')!.trigger).toMatchObject({ status: 502, route: '/api/sessions/:x/sync', action: 'draft.sync' });
    expect(requests().map((r) => r.kind === 'request' && r.outcome)).toEqual(['http_error', 'network_error']);
  });

  it('marks a request hanging after 30 seconds and freezes a case', async () => {
    vi.useFakeTimers();
    let resolve!: (r: Response) => void;
    globalThis.fetch = vi.fn(() => new Promise<Response>((r) => (resolve = r))) as typeof fetch;
    const p = tracedFetch('/api/sessions/abc/publish', { method: 'POST' });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(requests().at(-1)).toMatchObject({ outcome: 'hanging' });
    expect((await recorder.listFrozenCases())[0]!.trigger).toMatchObject({ kind: 'request_hanging', action: 'publish.start' });
    resolve(new Response('{}', { status: 200 }));
    await p;
    expect(requests().at(-1)).toMatchObject({ outcome: 'ok' });
  });

  it('records but freezes nothing when failures are expected, and nothing for an abort', async () => {
    globalThis.fetch = vi.fn(async () => new Response('', { status: 503 })) as typeof fetch;
    await tracedFetch('/p/abc/__editor/health', {}, { expectFailures: true });
    globalThis.fetch = vi.fn(async () => {
      throw new DOMException('aborted', 'AbortError');
    }) as typeof fetch;
    await expect(tracedFetch('/api/sessions')).rejects.toThrow('aborted');
    expect(await recorder.listFrozenCases()).toEqual([]);
    expect(requests().map((r) => r.kind === 'request' && [r.route, r.outcome])).toEqual([
      ['/p/:x/*', 'http_error'],
      ['/api/sessions', 'aborted'],
    ]);
  });

  it('reads the server time from X-Halley-Time, else the Date header', () => {
    expect(serverTimeOf(new Headers({ 'X-Halley-Time': '1765000000123' }))).toBe(1765000000123);
    expect(serverTimeOf(new Headers({ Date: 'Mon, 15 Dec 2026 10:00:00 GMT' }))).toBe(Date.UTC(2026, 11, 15, 10));
    expect(serverTimeOf(new Headers())).toBeUndefined();
  });
});
