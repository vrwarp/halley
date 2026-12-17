/**
 * A fake of the GitHub issues API for Halley Help's repository, in memory: issues, comments, labels,
 * linked pull requests (timeline cross-references), merges, and which commits the running build
 * contains (`compare`). Used by the server tests (through a fake `fetch`) and the e2e harness (over
 * HTTP). Every call is recorded with its body, so tests can check exactly what left.
 */
export interface FakeIssue {
  number: number;
  title: string;
  body: string;
  labels: string[];
  state: 'open' | 'closed';
  state_reason: string | null;
  comments: Array<{ id: number; body: string; created_at: string; user: { login: string } }>;
  prs: number[];
}

export interface FakePull {
  number: number;
  state: 'open' | 'closed';
  merged: boolean;
  merge_commit_sha: string | null;
  merged_at: string | null;
  title: string;
  body: string;
}

export class FakeHelpRepo {
  issues = new Map<number, FakeIssue>();
  pulls = new Map<number, FakePull>();
  /** Fix commits the running build contains. */
  contains = new Set<string>();
  /** The next calls fail with these answers (the outbox's retries). */
  failNext: Array<{ status: number; message: string }> = [];
  calls: Array<{ method: string; path: string; body: unknown }> = [];
  private n = 0;
  private commentId = 1000;
  private t = Date.parse('2026-12-15T09:00:00Z');

  constructor(readonly repo = 'vrwarp/halley') {}

  private ts(): string {
    this.t += 1000;
    return new Date(this.t).toISOString();
  }

  /** Everything that left for GitHub, as text (for the gate's seeded tests). */
  outwardText(): string {
    return this.calls.filter((c) => c.method !== 'GET').map((c) => JSON.stringify(c.body)).join('\n');
  }

  comment(issue: number, body: string, login = 'the-developer'): void {
    this.issues.get(issue)!.comments.push({ id: ++this.commentId, body, created_at: this.ts(), user: { login } });
  }

  openPr(issue: number): number {
    const number = 500 + this.pulls.size + 1;
    this.pulls.set(number, { number, state: 'open', merged: false, merge_commit_sha: null, merged_at: null, title: 'Fix it', body: `Fixes #${issue}` });
    this.issues.get(issue)!.prs.push(number);
    return number;
  }

  mergePr(pr: number, sha: string): void {
    const p = this.pulls.get(pr)!;
    Object.assign(p, { state: 'closed', merged: true, merge_commit_sha: sha, merged_at: this.ts() });
  }

  close(issue: number, reason: 'completed' | 'not_planned' | 'duplicate'): void {
    Object.assign(this.issues.get(issue)!, { state: 'closed', state_reason: reason });
  }

  addLabel(issue: number, label: string): void {
    this.issues.get(issue)!.labels.push(label);
  }

  /** Handles one API call (`path` after `/repos/<owner>/<repo>`), or null when it is not this repo's. */
  handle(method: string, fullPath: string, body: unknown): { status: number; json: unknown } {
    const prefix = `/repos/${this.repo}`;
    const [pathOnly] = fullPath.split('?');
    if (!pathOnly!.startsWith(prefix)) return { status: 404, json: { message: 'Not Found' } };
    const path = pathOnly!.slice(prefix.length);
    this.calls.push({ method, path, body });
    const fail = this.failNext.shift();
    if (fail) return { status: fail.status, json: { message: fail.message } };
    const view = (i: FakeIssue) => ({ number: i.number, html_url: `https://github.com/${this.repo}/issues/${i.number}`, state: i.state, state_reason: i.state_reason, title: i.title, body: i.body, labels: i.labels.map((name) => ({ name })), closed_at: i.state === 'closed' ? this.ts() : null });
    let m: RegExpExecArray | null;
    if (method === 'POST' && path === '/issues') {
      const b = body as { title: string; body: string; labels?: string[] };
      const i: FakeIssue = { number: ++this.n, title: b.title, body: b.body, labels: b.labels ?? [], state: 'open', state_reason: null, comments: [], prs: [] };
      this.issues.set(i.number, i);
      return { status: 201, json: view(i) };
    }
    // The issue list (`pnpm repro` looks for its case's issue): every issue with the `help` label
    if (method === 'GET' && path === '/issues') return { status: 200, json: [...this.issues.values()].filter((i) => i.labels.includes('help')).map(view) };
    if ((m = /^\/issues\/(\d+)$/.exec(path))) {
      const i = this.issues.get(Number(m[1]));
      if (!i) return { status: 404, json: { message: 'Not Found' } };
      if (method === 'PATCH') {
        const b = body as Partial<FakeIssue>;
        if (b.title) i.title = b.title;
        if (b.body) i.body = b.body;
        if (b.labels) i.labels = b.labels;
        if (b.state) {
          i.state = b.state;
          i.state_reason = b.state === 'open' ? null : (b.state_reason ?? 'completed');
        }
      }
      return { status: 200, json: view(i) };
    }
    if ((m = /^\/issues\/(\d+)\/comments$/.exec(path))) {
      const i = this.issues.get(Number(m[1]));
      if (!i) return { status: 404, json: { message: 'Not Found' } };
      if (method === 'POST') {
        const c = { id: ++this.commentId, body: (body as { body: string }).body, created_at: this.ts(), user: { login: 'halley-bot' } };
        i.comments.push(c);
        return { status: 201, json: c };
      }
      return { status: 200, json: i.comments };
    }
    if ((m = /^\/issues\/(\d+)\/timeline$/.exec(path))) {
      const i = this.issues.get(Number(m[1]));
      return { status: 200, json: (i?.prs ?? []).map((pr) => ({ event: 'cross-referenced', source: { issue: { number: pr, pull_request: {} } } })) };
    }
    if ((m = /^\/pulls\/(\d+)$/.exec(path))) {
      const p = this.pulls.get(Number(m[1]));
      return p ? { status: 200, json: p } : { status: 404, json: { message: 'Not Found' } };
    }
    if ((m = /^\/compare\/([^.]+)\.\.\.(.+)$/.exec(path))) {
      const fix = decodeURIComponent(m[1]!);
      return { status: 200, json: { status: this.contains.has(fix) ? 'ahead' : 'behind' } };
    }
    return { status: 404, json: { message: `Unhandled fake help GitHub route: ${method} ${path}` } };
  }

  /** A `fetch` for the server tests: answers GitHub's base URL, and passes anything else to `next`. */
  fetch(baseUrl: string, next?: typeof fetch): typeof fetch {
    return (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (!url.startsWith(baseUrl)) {
        if (next) return next(input, init);
        return new Response('not found', { status: 404 });
      }
      const r = this.handle((init?.method ?? 'GET').toUpperCase(), url.slice(baseUrl.length), init?.body ? JSON.parse(String(init.body)) : null);
      return new Response(JSON.stringify(r.json), { status: r.status, headers: { 'Content-Type': 'application/json' } });
    }) as typeof fetch;
  }
}
