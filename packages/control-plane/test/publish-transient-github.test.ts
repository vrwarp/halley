/**
 * Publishing through GitHub's transient problems: CI that never starts (a lost pull_request event),
 * CI that sits queued, CI that fails because a GitHub machine or npm went away, a failure left over
 * from an earlier attempt on the same commit, and deploys that fail, never start or are replaced by
 * a later deploy. Everything runs on a scripted fake GitHub in virtual time.
 */
import fs from 'node:fs/promises';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { PublishProgressPayload } from '@halley/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { ControlPlaneDb } from '../src/db.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { GitHubService } from '../src/github/client.js';
import { NO_CHECKS_NOTE, PublishService, withNoChecksNote, type DeployPollOptions } from '../src/routes/publish.js';
import { FakeClock } from './helpers/fake-clock.js';

type Json = Record<string, unknown>;
type CheckRun = { id: number; name: string; status: string; conclusion: string | null };
type WfRun = { id: number; name: string; path: string; event: string; status: string; conclusion: string | null; head_sha?: string; html_url?: string };

const HEAD = 'head0001';
const MERGED = 'merged0001';

interface Script {
  /** Check runs on the PR head (called on every read). */
  checkRuns: () => CheckRun[];
  /** Workflow runs for `head_sha=`. */
  runsForSha: (sha: string) => WfRun[];
  /** Workflow runs for `branch=main` (later deploys). */
  branchRuns: () => WfRun[];
  jobs: (runId: number) => Json[];
  compare: (base: string, head: string) => string;
  mainHead: () => string;
  merge: (body: Json) => { status: number; body: Json };
}

interface Calls {
  all: string[];
  prStates: string[];
  mergeBodies: Json[];
  reruns: number[];
  dispatches: Json[];
  tokens: Record<string, string>;
}

async function startServer(handler: (req: http.IncomingMessage, body: string, url: URL) => { status: number; body: unknown }) {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const url = new URL(req.url || '/', 'http://127.0.0.1');
      const out = handler(req, body, url);
      res.writeHead(out.status, { 'Content-Type': 'application/json' });
      res.end(out.status === 204 ? '' : JSON.stringify(out.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as net.AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
}

function fakeGitHub(script: Partial<Script>) {
  const s: Script = {
    checkRuns: () => [],
    runsForSha: () => [],
    branchRuns: () => [],
    jobs: () => [],
    compare: () => 'behind',
    mainHead: () => MERGED,
    merge: () => ({ status: 200, body: { sha: MERGED } }),
    ...script,
  };
  const calls: Calls = { all: [], prStates: [], mergeBodies: [], reruns: [], dispatches: [], tokens: {} };
  let prCreated = false;
  let prOpen = true;
  let merged = false;
  const pr = () => ({
    number: 7,
    html_url: 'https://github.com/o/site/pull/7',
    node_id: 'PR_7',
    head: { sha: HEAD },
    state: prOpen ? 'open' : 'closed',
    merged,
    merge_commit_sha: merged ? MERGED : null,
    mergeable: true,
    mergeable_state: 'clean',
  });
  const handler = (req: http.IncomingMessage, body: string, url: URL): { status: number; body: unknown } => {
    const m = req.method ?? 'GET';
    const p = url.pathname.replace(/^\/repos\/o\/site/, '');
    calls.all.push(`${m} ${p}${url.search}`);
    calls.tokens[`${m} ${p}`] = String(req.headers.authorization ?? '');
    if (p === '/pulls' && m === 'GET') return { status: 200, body: prCreated && prOpen ? [pr()] : [] };
    if (p === '/pulls' && m === 'POST') {
      prCreated = true;
      return { status: 201, body: pr() };
    }
    if (url.pathname === '/graphql') return { status: 200, body: { errors: [{ message: 'auto-merge is not allowed' }] } };
    if (p === '/pulls/7' && m === 'PATCH') {
      const b = JSON.parse(body || '{}') as Json;
      if (b.state) {
        calls.prStates.push(String(b.state));
        prOpen = b.state === 'open';
      }
      return { status: 200, body: pr() };
    }
    if (p === '/pulls/7' && m === 'GET') return { status: 200, body: pr() };
    if (p === '/pulls/7/merge' && m === 'PUT') {
      const b = JSON.parse(body || '{}') as Json;
      calls.mergeBodies.push(b);
      const out = s.merge(b);
      if (out.status === 200) merged = true;
      return out;
    }
    if (p.endsWith('/check-runs')) {
      const runs = s.checkRuns();
      return { status: 200, body: { total_count: runs.length, check_runs: runs } };
    }
    if (p.endsWith('/status')) return { status: 200, body: { state: 'pending', statuses: [] } };
    if (p === '/actions/workflows' && m === 'GET') {
      return {
        status: 200,
        body: {
          workflows: [
            { id: 1, name: 'CI', path: '.github/workflows/ci.yml', state: 'active' },
            { id: 2, name: 'Deploy to GitHub Pages', path: '.github/workflows/deploy.yml', state: 'active' },
          ],
        },
      };
    }
    if (p === '/actions/runs' && m === 'GET') {
      if (url.searchParams.has('branch')) return { status: 200, body: { workflow_runs: s.branchRuns() } };
      const sha = url.searchParams.get('head_sha');
      if (sha) return { status: 200, body: { workflow_runs: s.runsForSha(sha) } };
      return { status: 200, body: { workflow_runs: [] } };
    }
    let mm = /^\/actions\/runs\/(\d+)\/jobs$/.exec(p);
    if (mm) return { status: 200, body: { jobs: s.jobs(Number(mm[1])) } };
    mm = /^\/actions\/runs\/(\d+)\/rerun-failed-jobs$/.exec(p);
    if (mm && m === 'POST') {
      calls.reruns.push(Number(mm[1]));
      return { status: 201, body: {} };
    }
    mm = /^\/actions\/workflows\/(\d+)\/dispatches$/.exec(p);
    if (mm && m === 'POST') {
      calls.dispatches.push({ workflow: Number(mm[1]), ...(JSON.parse(body || '{}') as Json) });
      return { status: 204, body: null };
    }
    mm = /^\/compare\/([^.]+)\.\.\.(.+)$/.exec(p);
    if (mm) return { status: 200, body: { status: s.compare(decodeURIComponent(mm[1]!), decodeURIComponent(mm[2]!)), files: [] } };
    if (p === '/commits' && m === 'GET') {
      return { status: 200, body: [{ sha: s.mainHead(), commit: { message: 'x', author: { name: 'a', date: '2026-12-01T00:00:00Z' } } }] };
    }
    return { status: 404, body: { message: 'Not Found' } };
  };
  return { handler, calls, script: s };
}

async function fakeRunner() {
  return startServer((_req, _body, url) => {
    switch (url.pathname) {
      case '/internal/sync/start':
        return { status: 200, body: { heldForUser: false, review: { status: 'clean', alreadyUpToDate: true } } };
      case '/internal/verify':
        return { status: 200, body: { allPassed: true, results: [] } };
      case '/internal/git/protected-diff':
        return { status: 200, body: { clean: true, protectedFiles: [] } };
      case '/internal/git/changes':
        return { status: 200, body: { changes: [], checkpoints: [{ sha: HEAD }] } };
      case '/internal/transcript':
        return { status: 200, body: { entries: [], usageUsd: 0 } };
      default:
        return { status: 200, body: { ok: true } };
    }
  });
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function setup(gh: ReturnType<typeof fakeGitHub>, opts: { actionsToken?: string; poll?: DeployPollOptions } = {}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-transient-'));
  const ghServer = await startServer(gh.handler);
  const runner = await fakeRunner();
  const cfg = {
    ...loadConfig(),
    dataDir: tmp,
    repo: 'o/site',
    liveSiteUrl: 'none',
    deployWorkflow: '',
    githubApiBaseUrl: ghServer.url,
    githubToken: 'main-token',
    githubAppId: '',
    githubAppPrivateKey: '',
    githubAppInstallationId: '',
    actionsGithubToken: opts.actionsToken ?? '',
  };
  const db = new ControlPlaneDb(path.join(tmp, 'halley.db'), cfg);
  cleanups.push(async () => {
    await ghServer.close();
    await runner.close();
    db.db.close();
    await fs.rm(tmp, { recursive: true, force: true });
  });
  const user = db.upsertUser({ email: 'e@example.org', name: 'Editor', picture: null });
  const session = db.createSession({
    id: 'sess-t',
    title: 'Edit',
    slug: 'edit',
    ownerUserId: user.id,
    repo: cfg.repo,
    baseBranch: 'main',
    workingBranch: 'halley/edit',
    volumeName: 'vol',
    workspaceTokenHash: 'hash',
  });
  const clock = new FakeClock({ autoAdvance: true });
  const driver: WorkspaceDriver = {
    ensureRunning: async () => ({ runnerUrl: runner.url, astroUrl: '', astroBase: '', baseSha: 'base0001' }),
    stop: async () => {},
    destroy: async () => {},
    duplicateWorkspace: async () => {},
    pushSessionBranch: async () => {},
    fetchIntoSession: async () => {},
  };
  const broadcasts: PublishProgressPayload[] = [];
  const publish = new PublishService(
    cfg,
    db,
    driver,
    new GitHubService(cfg, { jitterRatio: 0 }, { clock }),
    (_id, payload) => broadcasts.push(payload),
    undefined,
    { initialDelayMs: 0, pollIntervalMs: 1000, runRegistrationGraceMs: 30_000, timeoutMs: 120_000, autoRetryDelaysMs: [], ...opts.poll },
    { clock },
  );
  const actor = { id: user.id, email: user.email, name: user.name, picture: null, isAdmin: false, persona: 'non-technical' as const };
  const startedAt = clock.now();
  return { db, publish, session, actor, clock, broadcasts, startedAt, run: () => publish.publish(session, actor, { title: 'Edit', summary: 'Updated a page.' }) };
}

const deployOk: WfRun = { id: 900, name: 'Deploy to GitHub Pages', path: '.github/workflows/deploy.yml', event: 'push', status: 'completed', conclusion: 'success' };
const deploysFor = (sha: string) => (sha === MERGED ? [deployOk] : []);

describe('publishing through transient GitHub problems (CI)', () => {
  it('CI never starts (lost pull_request event): reopens the PR once at 5 min, then merges on Halley\'s checks with a note', async () => {
    const gh = fakeGitHub({ runsForSha: deploysFor });
    const t = await setup(gh);
    await t.run();
    expect(gh.calls.prStates).toEqual(['closed', 'open']);
    expect(gh.calls.mergeBodies).toHaveLength(1);
    const msg = String(gh.calls.mergeBodies[0]!.commit_message);
    expect(msg).toContain(NO_CHECKS_NOTE);
    expect(msg.trimEnd().endsWith('Co-authored-by: Editor <e@example.org>')).toBe(true); // trailer stays last
    expect(t.db.getSession('sess-t')).toMatchObject({ status: 'published', publish_state: 'published' });
    // ~5 min wait + ~10 min after reopening, not the 15-second merge of before
    expect(t.clock.now() - t.startedAt).toBeGreaterThanOrEqual(15 * 60_000);
    expect(t.broadcasts.some((b) => /asking it again/.test(b.stepNote ?? ''))).toBe(true);
  });

  it('CI starts after the reopen: merges on GitHub\'s result, without the note', async () => {
    const gh = fakeGitHub({ runsForSha: deploysFor });
    gh.script.checkRuns = () => (gh.calls.prStates.length >= 2 ? [{ id: 11, name: 'build', status: 'completed', conclusion: 'success' }] : []);
    const t = await setup(gh);
    await t.run();
    expect(gh.calls.prStates).toEqual(['closed', 'open']);
    expect(String(gh.calls.mergeBodies[0]!.commit_message)).not.toContain(NO_CHECKS_NOTE);
    expect(t.db.getSession('sess-t')!.publish_state).toBe('published');
  });

  it('CI queued for 8 minutes (GitHub slow): keeps waiting without reopening', async () => {
    const gh = fakeGitHub({});
    const t = await setup(gh);
    const ciRun = (status: string, conclusion: string | null): WfRun => ({ id: 50, name: 'CI', path: '.github/workflows/ci.yml', event: 'pull_request', status, conclusion });
    gh.script.runsForSha = (sha) => (sha === MERGED ? [deployOk] : [ciRun(t.clock.now() - t.startedAt < 8 * 60_000 ? 'queued' : 'completed', t.clock.now() - t.startedAt < 8 * 60_000 ? null : 'success')]);
    gh.script.checkRuns = () => (t.clock.now() - t.startedAt < 8 * 60_000 ? [] : [{ id: 12, name: 'build', status: 'completed', conclusion: 'success' }]);
    await t.run();
    expect(gh.calls.prStates).toEqual([]);
    expect(String(gh.calls.mergeBodies[0]!.commit_message)).not.toContain(NO_CHECKS_NOTE);
    expect(t.db.getSession('sess-t')!.publish_state).toBe('published');
  });

  it('CI fails in npm ci (GitHub/npm side): re-runs it once and publishes when it passes', async () => {
    const gh = fakeGitHub({ runsForSha: deploysFor });
    let reads = 0; // a fresh commit: in progress when Halley first looks, then the failure
    gh.script.checkRuns = () =>
      reads++ < 1
        ? [{ id: 19, name: 'build', status: 'in_progress', conclusion: null }]
        : gh.calls.prStates.length >= 2
          ? [{ id: 21, name: 'build', status: 'completed', conclusion: 'success' }]
          : [{ id: 20, name: 'build', status: 'completed', conclusion: 'failure' }];
    gh.script.runsForSha = (sha) =>
      sha === MERGED ? [deployOk] : [{ id: 60, name: 'CI', path: '.github/workflows/ci.yml', event: 'pull_request', status: 'completed', conclusion: gh.calls.prStates.length >= 2 ? 'success' : 'failure' }];
    gh.script.jobs = () => [{ name: 'build', conclusion: 'failure', steps: [{ name: 'Set up job', conclusion: 'success' }, { name: 'Run npm ci', conclusion: 'failure' }] }];
    const t = await setup(gh);
    await t.run();
    expect(gh.calls.prStates).toEqual(['closed', 'open']);
    expect(t.db.getSession('sess-t')!.publish_state).toBe('published');
    expect(t.broadcasts.some((b) => /unrelated to your edit/.test(b.stepNote ?? ''))).toBe(true);
  });

  it('CI fails in npm ci twice: stops with a "try again" message, not "Ask Halley to fix"', async () => {
    const gh = fakeGitHub({});
    let reads = 0;
    gh.script.checkRuns = () =>
      reads++ < 1
        ? [{ id: 29, name: 'build', status: 'in_progress', conclusion: null }]
        : [{ id: gh.calls.prStates.length >= 2 ? 31 : 30, name: 'build', status: 'completed', conclusion: 'failure' }];
    gh.script.runsForSha = () => [{ id: 61, name: 'CI', path: '.github/workflows/ci.yml', event: 'pull_request', status: 'completed', conclusion: 'failure' }];
    gh.script.jobs = () => [{ name: 'build', conclusion: 'failure', steps: [{ name: 'Run npm ci', conclusion: 'failure' }] }];
    const t = await setup(gh);
    await t.run();
    expect(gh.calls.prStates).toEqual(['closed', 'open']);
    const s = t.db.getSession('sess-t')!;
    expect(s.publish_state).toBe('failed_ci');
    expect(s.publish_error).toMatch(/unrelated to your edit/);
    expect(t.broadcasts.at(-1)?.retryable).toBe(true);
    expect(gh.calls.mergeBodies).toHaveLength(0);
  });

  it('a real check failure (the build step) fails right away, without re-running', async () => {
    const gh = fakeGitHub({});
    gh.script.checkRuns = () => [{ id: 40, name: 'build', status: 'completed', conclusion: 'failure' }];
    gh.script.runsForSha = () => [{ id: 62, name: 'CI', path: '.github/workflows/ci.yml', event: 'pull_request', status: 'completed', conclusion: 'failure' }];
    gh.script.jobs = () => [{ name: 'build', conclusion: 'failure', steps: [{ name: 'Run npm ci', conclusion: 'success' }, { name: 'Run npm run build', conclusion: 'failure' }] }];
    const t = await setup(gh);
    // The first look happens before this publish's wait: give the PR a moment of "in progress"
    let reads = 0;
    const real = gh.script.checkRuns;
    gh.script.checkRuns = () => (reads++ < 1 ? [{ id: 39, name: 'build', status: 'in_progress', conclusion: null }] : real());
    await t.run();
    expect(gh.calls.prStates).toEqual([]);
    expect(t.db.getSession('sess-t')).toMatchObject({ publish_state: 'failed_ci' });
    expect(t.broadcasts.at(-1)?.retryable).toBeUndefined();
  });

  it('"Try publishing again" on the same commit: the old failure is stale; with the Actions token it re-runs the failed jobs', async () => {
    const gh = fakeGitHub({ runsForSha: deploysFor });
    gh.script.checkRuns = () =>
      gh.calls.reruns.length ? [{ id: 71, name: 'build', status: 'completed', conclusion: 'success' }] : [{ id: 70, name: 'build', status: 'completed', conclusion: 'failure' }];
    const ciRuns = (): WfRun[] => [{ id: 63, name: 'CI', path: '.github/workflows/ci.yml', event: 'pull_request', status: 'completed', conclusion: gh.calls.reruns.length ? 'success' : 'failure' }];
    gh.script.runsForSha = (sha) => (sha === MERGED ? [deployOk] : ciRuns());
    gh.script.jobs = () => [{ name: 'build', conclusion: 'failure', steps: [{ name: 'Run npm run build', conclusion: 'failure' }] }];
    const t = await setup(gh, { actionsToken: 'actions-token' });
    await t.run();
    expect(gh.calls.reruns).toEqual([63]);
    expect(gh.calls.tokens['POST /actions/runs/63/rerun-failed-jobs']).toBe('Bearer actions-token');
    expect(gh.calls.tokens['PUT /pulls/7/merge']).toBe('Bearer main-token'); // the narrow token is used for nothing else
    expect(gh.calls.prStates).toEqual([]);
    expect(t.db.getSession('sess-t')!.publish_state).toBe('published');
  });

  it('stale failure without the Actions token: reopens the PR instead', async () => {
    const gh = fakeGitHub({ runsForSha: deploysFor });
    gh.script.checkRuns = () =>
      gh.calls.prStates.length >= 2 ? [{ id: 81, name: 'build', status: 'completed', conclusion: 'success' }] : [{ id: 80, name: 'build', status: 'completed', conclusion: 'failure' }];
    const t = await setup(gh);
    await t.run();
    expect(gh.calls.prStates).toEqual(['closed', 'open']);
    expect(gh.calls.reruns).toEqual([]);
    expect(t.db.getSession('sess-t')!.publish_state).toBe('published');
  });

  it('CI never starts and GitHub requires checks to merge: explains it and offers to try again', async () => {
    const gh = fakeGitHub({ merge: () => ({ status: 405, body: { message: 'Required status check "build" is expected.' } }) });
    const t = await setup(gh);
    await t.run();
    const s = t.db.getSession('sess-t')!;
    expect(s.publish_state).toBe('failed_ci');
    expect(s.publish_error).toMatch(/requires them before publishing/);
    expect(t.broadcasts.at(-1)?.retryable).toBe(true);
  });

  it('adds the note above the commit trailers', () => {
    expect(withNoChecksNote('Body\n\nCo-authored-by: A <a@x>')).toBe(`Body\n\n${NO_CHECKS_NOTE}\n\nCo-authored-by: A <a@x>`);
    expect(withNoChecksNote('Body only')).toBe(`Body only\n\n${NO_CHECKS_NOTE}`);
  });
});

describe('publishing through transient GitHub problems (deploy)', () => {
  const mergedSession = async (gh: ReturnType<typeof fakeGitHub>, actionsToken?: string) => {
    const t = await setup(gh, { actionsToken });
    t.db.updateSession('sess-t', { status: 'merged', publish_state: 'failed_deploy', merged_sha: MERGED, pr_number: 7, pr_url: 'https://github.com/o/site/pull/7', merged_at: new Date(t.clock.now()).toISOString() });
    return t;
  };

  it('a later deploy that includes the change counts (two publishes close together: GitHub cancelled ours)', async () => {
    const gh = fakeGitHub({
      runsForSha: (sha) => (sha === MERGED ? [{ ...deployOk, id: 901, status: 'completed', conclusion: 'cancelled' }] : []),
      branchRuns: () => [{ ...deployOk, id: 905, head_sha: 'later0001', html_url: 'https://github.com/o/site/actions/runs/905' }],
      compare: (base, head) => (base === MERGED && head === 'later0001' ? 'ahead' : 'behind'),
    });
    const t = await mergedSession(gh);
    await t.publish.retryDeployCheck(t.db.getSession('sess-t')!);
    expect(t.db.getSession('sess-t')).toMatchObject({ status: 'published', publish_state: 'published' });
    expect(gh.calls.reruns).toEqual([]);
  });

  it('a later deploy of an unrelated (older) commit does not count', async () => {
    const gh = fakeGitHub({
      runsForSha: () => [{ ...deployOk, id: 902, conclusion: 'failure' }],
      branchRuns: () => [{ ...deployOk, id: 899, head_sha: 'older0001' }],
      compare: () => 'behind',
    });
    const t = await mergedSession(gh);
    await t.publish.retryDeployCheck(t.db.getSession('sess-t')!);
    const s = t.db.getSession('sess-t')!;
    expect(s.publish_state).toBe('failed_deploy');
    expect(s.publish_error).toMatch(/click "Re-run jobs"/);
  });

  it('Retry deploy with the Actions token re-runs the failed deploy when the merge is still the newest commit', async () => {
    const gh = fakeGitHub({});
    gh.script.runsForSha = () => [{ ...deployOk, id: 903, conclusion: gh.calls.reruns.length ? 'success' : 'failure' }];
    const t = await mergedSession(gh, 'actions-token');
    await t.publish.retryDeployCheck(t.db.getSession('sess-t')!);
    expect(gh.calls.reruns).toEqual([903]);
    expect(gh.calls.dispatches).toEqual([]);
    expect(t.db.getSession('sess-t')!.publish_state).toBe('published');
    expect(t.broadcasts.some((b) => b.stepNote === 'Asked GitHub to run the deploy again…')).toBe(true);
  });

  it('Retry deploy with the Actions token starts the deploy on main when no run exists or main moved on', async () => {
    const gh = fakeGitHub({ mainHead: () => 'later0002', compare: (b, h) => (b === MERGED && h === 'later0002' ? 'ahead' : 'behind') });
    gh.script.branchRuns = () => (gh.calls.dispatches.length ? [{ ...deployOk, id: 906, event: 'workflow_dispatch', head_sha: 'later0002' }] : []);
    const t = await mergedSession(gh, 'actions-token');
    await t.publish.retryDeployCheck(t.db.getSession('sess-t')!);
    expect(gh.calls.dispatches).toEqual([{ workflow: 2, ref: 'main' }]);
    expect(gh.calls.tokens['POST /actions/workflows/2/dispatches']).toBe('Bearer actions-token');
    expect(gh.calls.reruns).toEqual([]);
    expect(t.db.getSession('sess-t')!.publish_state).toBe('published');
  });

  it('Retry deploy without the token only re-checks: nothing is started on GitHub', async () => {
    const gh = fakeGitHub({ runsForSha: () => [{ ...deployOk, id: 904, conclusion: 'failure' }] });
    const t = await mergedSession(gh);
    await t.publish.retryDeployCheck(t.db.getSession('sess-t')!);
    expect(gh.calls.all.filter((c) => c.startsWith('POST'))).toEqual([]);
    expect(t.db.getSession('sess-t')!.publish_state).toBe('failed_deploy');
  });

  it('the Actions token check: "not found" for a made-up run means it may re-run; "forbidden" means it lacks write', async () => {
    const gh = fakeGitHub({});
    // Run 1 is unknown to the fake -> 404 -> the token may re-run
    const ghServer = await startServer(gh.handler);
    cleanups.push(ghServer.close);
    const base = { ...loadConfig(), repo: 'o/site', githubApiBaseUrl: ghServer.url, githubToken: 'main-token', githubAppId: '', githubAppPrivateKey: '', githubAppInstallationId: '' };
    const ok = await new GitHubService({ ...base, actionsGithubToken: 'actions-token' }, { maxAttempts: 1 }).testActionsToken();
    expect(ok.ok).toBe(true);
    const missing = await new GitHubService({ ...base, actionsGithubToken: '' }, { maxAttempts: 1 }).testActionsToken();
    expect(missing).toMatchObject({ ok: false });
    const forbidden = await startServer((req, _b, url) =>
      req.method === 'POST' ? { status: 403, body: { message: 'Resource not accessible by personal access token' } } : gh.handler(req, '', url),
    );
    cleanups.push(forbidden.close);
    const no = await new GitHubService({ ...base, githubApiBaseUrl: forbidden.url, actionsGithubToken: 'actions-token' }, { maxAttempts: 1 }).testActionsToken();
    expect(no).toMatchObject({ ok: false, detail: expect.stringMatching(/Read and write/) });
  });
});
