/** Shared by the improvement screens' tests: canned API answers and a `fetch` that serves them. */
import type { ImprovementReport, ImprovementReportDetail, ImprovementsStatus } from '@halley/shared';

export interface Call {
  method: string;
  path: string;
  /** The query string, without the question mark ('' when there is none). */
  query: string;
  body: unknown;
  contentType: string | null;
}

type Answer = { status?: number; body?: unknown } | ((call: Call) => { status?: number; body?: unknown });

/**
 * Replaces `fetch` with one that answers from `routes` (`"METHOD /path"`, the query string is
 * ignored) and records every call. A request without a route answers 404, as a Halley with the
 * feature off does.
 */
export function serveApi(routes: Record<string, Answer>): { calls: Call[]; restore: () => void; set: (key: string, answer: Answer) => void } {
  const calls: Call[] = [];
  const table = { ...routes };
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const path = url.replace(/^https?:\/\/[^/]+/, '').split('?')[0]!;
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    let body: unknown = init?.body ?? null;
    if (typeof body === 'string') {
      const text = body;
      if (/^\s*[\[{"]/.test(text)) body = JSON.parse(text);
    }
    const query = url.includes('?') ? url.slice(url.indexOf('?') + 1) : '';
    const call: Call = { method, path, query, body, contentType: headers.get('content-type') };
    calls.push(call);
    const route = table[`${method} ${path}`];
    const answer = typeof route === 'function' ? route(call) : route;
    const status = answer?.status ?? (answer ? 200 : 404);
    const payload = answer ? answer.body : { error: 'Not found' };
    return new Response(payload === undefined ? '' : JSON.stringify(payload), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
  return {
    calls,
    restore: () => {
      globalThis.fetch = original;
    },
    set: (key, answer) => {
      table[key] = answer;
    },
  };
}

export const person = (name: string) => ({ name, email: `${name.toLowerCase().replace(/\s+/g, '.')}@church.example` });

export function statusOf(over: Partial<ImprovementsStatus> = {}): ImprovementsStatus {
  return {
    level: 'reports',
    role: 'contributor',
    ...over,
  };
}

export function reportOf(over: Partial<ImprovementReport> = {}): ImprovementReport {
  return {
    id: 'r1',
    number: 12,
    kind: 'bug',
    title: 'The photo I added does not show up',
    status: 'filed',
    statusLabel: 'Received',
    reporter: person('Linda Park'),
    filedBy: null,
    onBehalfOf: null,
    sessionId: null,
    mine: true,
    createdAt: '2026-12-01T10:00:00.000Z',
    updatedAt: '2026-12-01T10:00:00.000Z',
    ...over,
  };
}

export function detailOf(over: Partial<ImprovementReportDetail> = {}): ImprovementReportDetail {
  return {
    ...reportOf(over),
    body: 'I added a photo to the Easter page and it stays grey.',
    attachments: [],
    thread: [],
    ...over,
  };
}
