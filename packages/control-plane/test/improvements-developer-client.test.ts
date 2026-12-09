import { deriveDeveloperToken } from '@halley/shared/auth';
import { describe, expect, it } from 'vitest';
import type { FetchFn } from '../src/clock.js';
import { HttpDeveloperClient } from '../src/improvements/developer.js';
import { FakeClock } from './helpers/fake-clock.js';

const SECRET = 'developer-client-secret';
const job = { id: 'job-1', type: 'rebuild' as const };

function client(answer: (path: string, init: RequestInit | undefined) => Response | Promise<Response>, base: string | null = 'http://developer.test') {
  const calls: Array<{ path: string; auth: string | null; body: unknown }> = [];
  const fetchImpl: FetchFn = async (input, init) => {
    const path = String(input).replace('http://developer.test', '');
    calls.push({
      path,
      auth: new Headers(init?.headers).get('authorization'),
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
    });
    return answer(path, init);
  };
  return { calls, dev: new HttpDeveloperClient({ sessionSecret: SECRET }, async () => base, { fetch: fetchImpl, clock: new FakeClock() }) };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

describe('developer client', () => {
  it('hands over its token once, then sends jobs with it', async () => {
    const { dev, calls } = client((path) => (path === '/handshake' ? json({ ok: true }) : json({ ok: true, jobId: 'job-1' }, 202)));
    expect(await dev.submit(job)).toEqual({ status: 'accepted' });
    expect(await dev.submit(job)).toEqual({ status: 'accepted' });
    expect(calls.map((c) => c.path)).toEqual(['/handshake', '/jobs', '/jobs']);
    const token = deriveDeveloperToken(SECRET);
    expect(calls[0]).toMatchObject({ auth: null, body: { developerToken: token } });
    expect(calls[1]).toMatchObject({ auth: `Bearer ${token}`, body: job });
  });

  it('tells busy, invalid and unreachable apart', async () => {
    const answers: Record<string, Response> = {};
    const { dev } = client((path) => (path === '/handshake' ? json({ ok: true }) : answers.next!.clone()));
    answers.next = json({ error: 'Busy with another job', jobId: 'job-0' }, 409);
    expect(await dev.submit(job)).toEqual({ status: 'busy', jobId: 'job-0' });
    answers.next = json({ error: 'Invalid job', issues: ['type: bad'] }, 400);
    expect(await dev.submit(job)).toEqual({ status: 'invalid', error: 'Invalid job (type: bad)' });
    answers.next = new Response('oops', { status: 500 });
    expect(await dev.submit(job)).toEqual({ status: 'unreachable', error: 'HTTP 500' });
    const down = client(() => {
      throw new Error('connect ECONNREFUSED');
    });
    expect(await down.dev.submit(job)).toEqual({ status: 'unreachable', error: 'connect ECONNREFUSED' });
    expect(await down.dev.health()).toBeNull();
    expect(await down.dev.cancel('job-1')).toBe(false);
    const notUp = client(() => json({}), null);
    expect(await notUp.dev.submit(job)).toMatchObject({ status: 'unreachable' });
    expect(notUp.calls).toEqual([]);
  });

  it('shakes hands again after the developer forgot the token', async () => {
    let known = false;
    const { dev, calls } = client((path) => {
      if (path === '/handshake') {
        known = true;
        return json({ ok: true });
      }
      if (!known) return json({ error: 'Unauthorized' }, 401);
      return json({ ok: true }, 202);
    });
    expect(await dev.submit(job)).toEqual({ status: 'accepted' });
    known = false; // the developer restarted
    expect(await dev.submit(job)).toEqual({ status: 'unreachable', error: 'HTTP 401' });
    expect(await dev.submit(job)).toEqual({ status: 'accepted' });
    expect(calls.map((c) => c.path)).toEqual(['/handshake', '/jobs', '/jobs', '/handshake', '/jobs']);
  });

  it('reads health and cancels', async () => {
    const { dev, calls } = client((path) => {
      if (path === '/health') return json({ ok: true, protocol: 1, busy: true, jobId: 'job-1' });
      return json({ ok: true, cancelled: true });
    });
    expect(await dev.health()).toEqual({ ok: true, protocol: 1, busy: true, jobId: 'job-1' });
    expect(await dev.cancel('job/1')).toBe(true);
    expect(calls.at(-1)!.path).toBe('/jobs/job%2F1/cancel');
    const odd = client(() => json({ hello: 'world' }));
    expect(await odd.dev.health()).toBeNull();
  });
});
