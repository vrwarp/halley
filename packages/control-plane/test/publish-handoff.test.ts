/**
 * Publishing an improved draft: the decision is made on the normal side. The commit is checked by
 * the normal host (`verifyCommitOnNormal`), the protected-path gate reads the control plane's
 * mirror, and the push comes from the mirror. What the canary's own runner says about checks is
 * never asked, and the canary may go away once the commit has been handed over.
 */
import fs from 'node:fs/promises';
import http from 'node:http';
import type net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { PublishProgressPayload } from '@halley/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { ControlPlaneDb, type SessionRecord } from '../src/db.js';
import type { CommitVerification, WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { GitHubService } from '../src/github/client.js';
import { PublishService } from '../src/routes/publish.js';
import { FakeClock } from './helpers/fake-clock.js';

const HEAD = 'd4'.repeat(20);
const MERGED = 'e5'.repeat(20);

type Reply = { status: number; body: unknown };

async function startServer(handler: (req: http.IncomingMessage, body: string, url: URL) => Reply) {
  const sockets = new Set<net.Socket>();
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const out = handler(req, body, new URL(req.url || '/', 'http://127.0.0.1'));
      res.writeHead(out.status, { 'Content-Type': 'application/json' });
      res.end(out.status === 204 ? '' : JSON.stringify(out.body));
    });
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
  const { port } = server.address() as net.AddressInfo;
  let closed = false;
  return {
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      if (closed) return;
      closed = true;
      for (const s of sockets) s.destroy();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}

/** A GitHub where CI passes at once and the deploy of the merge commit succeeds. */
function fakeGitHub() {
  const calls: string[] = [];
  let prCreated = false;
  let merged = false;
  const pr = () => ({
    number: 7,
    html_url: 'https://github.com/o/site/pull/7',
    node_id: 'PR_7',
    head: { sha: HEAD },
    state: merged ? 'closed' : 'open',
    merged,
    merge_commit_sha: merged ? MERGED : null,
    mergeable: true,
    mergeable_state: 'clean',
  });
  const handler = (req: http.IncomingMessage, _body: string, url: URL): Reply => {
    const m = req.method ?? 'GET';
    const p = url.pathname.replace(/^\/repos\/o\/site/, '');
    calls.push(`${m} ${p}`);
    if (p === '/pulls' && m === 'GET') return { status: 200, body: prCreated && !merged ? [pr()] : [] };
    if (p === '/pulls' && m === 'POST') {
      prCreated = true;
      return { status: 201, body: pr() };
    }
    if (url.pathname === '/graphql') return { status: 200, body: { errors: [{ message: 'auto-merge is not allowed' }] } };
    if (p === '/pulls/7') return { status: 200, body: pr() };
    if (p === '/pulls/7/merge' && m === 'PUT') {
      merged = true;
      return { status: 200, body: { sha: MERGED } };
    }
    if (p.endsWith('/check-runs')) {
      return { status: 200, body: { total_count: 1, check_runs: [{ id: 1, name: 'build', status: 'completed', conclusion: 'success' }] } };
    }
    if (p.endsWith('/status')) return { status: 200, body: { state: 'success', statuses: [] } };
    if (p === '/actions/workflows') {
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
    if (p === '/actions/runs') {
      const sha = url.searchParams.get('head_sha');
      const run =
        sha === MERGED
          ? { id: 900, name: 'Deploy to GitHub Pages', path: '.github/workflows/deploy.yml', event: 'push', status: 'completed', conclusion: 'success' }
          : { id: 50, name: 'CI', path: '.github/workflows/ci.yml', event: 'pull_request', status: 'completed', conclusion: 'success' };
      return { status: 200, body: { workflow_runs: sha ? [run] : [] } };
    }
    if (/^\/compare\//.test(p)) return { status: 200, body: { status: 'behind', files: [] } };
    if (p === '/commits') {
      return { status: 200, body: [{ sha: MERGED, commit: { message: 'x', author: { name: 'a', date: '2026-12-01T00:00:00Z' } } }] };
    }
    return { status: 404, body: { message: 'Not Found' } };
  };
  return { handler, calls, prCreated: () => prCreated, merged: () => merged };
}

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

interface World {
  /** What the draft's own runner would answer for checks (must not matter for an improved draft). */
  runnerVerify: { allPassed: boolean; results: Array<{ name: string; passed: boolean }> };
  runnerProtected: { clean: boolean; protectedFiles: string[] };
  normalVerify: (sha: string) => CommitVerification | Promise<CommitVerification>;
  mirrorProtected: string[];
  mirrorHead: string | null;
}

async function setup(side: 'normal' | 'improved', over: Partial<World> = {}) {
  const world: World = {
    runnerVerify: { allPassed: true, results: [] },
    runnerProtected: { clean: true, protectedFiles: [] },
    normalVerify: (sha) => ({ allPassed: true, results: [], headSha: sha }),
    mirrorProtected: [],
    mirrorHead: null,
    ...over,
  };
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-publish-handoff-'));
  const gh = fakeGitHub();
  const ghServer = await startServer(gh.handler);
  const runnerCalls: string[] = [];
  const runner = await startServer((_req, _body, url) => {
    runnerCalls.push(url.pathname);
    switch (url.pathname) {
      case '/internal/sync/start':
        return { status: 200, body: { heldForUser: false, review: { status: 'clean', alreadyUpToDate: true } } };
      case '/internal/verify':
        return { status: 200, body: world.runnerVerify };
      case '/internal/git/protected-diff':
        return { status: 200, body: world.runnerProtected };
      case '/internal/git/changes':
        return { status: 200, body: { changes: [], headSha: HEAD, checkpoints: [{ sha: HEAD }] } };
      case '/internal/transcript':
        return { status: 200, body: { entries: [{ role: 'user', text: 'from the runner' }], usageUsd: 0 } };
      default:
        return { status: 200, body: { ok: true } };
    }
  });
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
    actionsGithubToken: '',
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
    id: 'sess-h',
    title: 'Edit',
    slug: 'edit',
    ownerUserId: user.id,
    repo: cfg.repo,
    baseBranch: 'main',
    workingBranch: 'halley/edit',
    volumeName: 'vol',
    workspaceTokenHash: 'hash',
    ...(side === 'improved' ? { side } : {}),
  });
  const clock = new FakeClock({ autoAdvance: true });
  const calls: string[] = [];
  const driver: WorkspaceDriver = {
    ensureRunning: async () => ({ runnerUrl: runner.url, astroUrl: '', astroBase: '', baseSha: 'base0001' }),
    stop: async () => {},
    destroy: async () => {},
    duplicateWorkspace: async () => {},
    fetchIntoSession: async () => {},
    pushSessionBranch: async (_s, _token, opts) => void calls.push(`pushFromWorkspace:${opts?.sha}`),
    backupSessionBranch: async (_s: SessionRecord, opts) => {
      calls.push(`backup:${opts?.sha}`);
      world.mirrorHead = opts?.sha ?? HEAD;
    },
    verifyCommit: async (_s, sha) => {
      calls.push(`verifyOnNormal:${sha}`);
      return world.normalVerify(sha);
    },
    protectedPathsInCommit: async (_s, sha) => {
      calls.push(`protectedInMirror:${sha}`);
      return world.mirrorProtected;
    },
    pushBackedUpBranch: async (_s, _token, opts) => {
      calls.push(`pushFromMirror:${opts.sha}`);
      if (world.mirrorHead !== opts.sha) throw new Error('The saved copy is at another commit; refusing to publish unverified changes.');
    },
  };
  const broadcasts: PublishProgressPayload[] = [];
  const publish = new PublishService(
    cfg,
    db,
    driver,
    new GitHubService(cfg, { jitterRatio: 0 }, { clock }),
    (_id, payload) => broadcasts.push(payload),
    undefined,
    { initialDelayMs: 0, pollIntervalMs: 1000, runRegistrationGraceMs: 30_000, timeoutMs: 120_000, autoRetryDelaysMs: [] },
    { clock },
  );
  const actor = { id: user.id, email: user.email, name: user.name, picture: null, isAdmin: false, persona: 'non-technical' as const };
  return {
    db,
    world,
    gh,
    runner,
    runnerCalls,
    calls,
    broadcasts,
    session,
    run: () => publish.publish(session, actor, { title: 'Edit', summary: 'Updated a page.' }),
  };
}

describe('publishing an improved draft', () => {
  it('is decided by the normal side: checks for the exact commit there, gate and push from the mirror', async () => {
    // The canary's own runner would fail the checks and report protected files: it is not asked
    const t = await setup('improved', {
      runnerVerify: { allPassed: false, results: [{ name: 'astro build', passed: false }] },
      runnerProtected: { clean: false, protectedFiles: ['.github/workflows/ci.yml'] },
    });
    await t.run();
    expect(t.calls).toEqual([`backup:${HEAD}`, `verifyOnNormal:${HEAD}`, `protectedInMirror:${HEAD}`, `pushFromMirror:${HEAD}`]);
    expect(t.runnerCalls).not.toContain('/internal/verify');
    expect(t.runnerCalls).not.toContain('/internal/git/protected-diff');
    expect(t.gh.merged()).toBe(true);
    expect(t.db.getSession('sess-h')).toMatchObject({ status: 'published', publish_state: 'published', side: 'improved' });
  });

  it('is refused when the normal side fails the checks, whatever the canary says', async () => {
    const t = await setup('improved', {
      runnerVerify: { allPassed: true, results: [{ name: 'astro build', passed: true }] },
      normalVerify: (sha) => ({
        allPassed: false,
        results: [{ name: 'astro build', passed: false, output: 'Broken link on /easter' }] as CommitVerification['results'],
        headSha: sha,
      }),
    });
    await t.run();
    expect(t.calls).toEqual([`backup:${HEAD}`, `verifyOnNormal:${HEAD}`]);
    expect(t.gh.prCreated()).toBe(false);
    const s = t.db.getSession('sess-h')!;
    expect(s.publish_state).toBe('failed_checks');
    expect(s.publish_error).toMatch(/Checks failed: astro build/);
    // The failed checks go back to the draft, as for any draft
    expect(t.broadcasts.at(-1)?.checks?.[0]).toMatchObject({ name: 'astro build', passed: false });
  });

  it('is refused when the checked commit touches protected files, read from the mirror', async () => {
    const t = await setup('improved', { mirrorProtected: ['.github/workflows/deploy.yml'] });
    await t.run();
    expect(t.calls).toEqual([`backup:${HEAD}`, `verifyOnNormal:${HEAD}`, `protectedInMirror:${HEAD}`]);
    expect(t.gh.prCreated()).toBe(false);
    expect(t.db.getSession('sess-h')!.publish_error).toMatch(/protected \.github\/\*\* files were modified \(\.github\/workflows\/deploy\.yml\)/);
  });

  it('is refused when the checks ran on another commit than the one handed over', async () => {
    const t = await setup('improved', { normalVerify: () => ({ allPassed: true, results: [], headSha: 'f6'.repeat(20) }) });
    await t.run();
    expect(t.calls.some((c) => c.startsWith('push'))).toBe(false);
    expect(t.gh.prCreated()).toBe(false);
    expect(t.db.getSession('sess-h')!.publish_state).toBe('failed_checks');
  });

  it('is refused when the mirror no longer holds the checked commit at push time', async () => {
    const t = await setup('improved');
    t.world.normalVerify = (sha) => {
      t.world.mirrorHead = 'f6'.repeat(20); // a later checkpoint was saved while the checks ran
      return { allPassed: true, results: [], headSha: sha };
    };
    await t.run();
    expect(t.calls.at(-1)).toBe(`pushFromMirror:${HEAD}`);
    expect(t.gh.prCreated()).toBe(false);
    expect(t.db.getSession('sess-h')!.publish_error).toMatch(/refusing to publish unverified changes/);
  });

  it('goes through when the canary stops answering after the commit was handed over', async () => {
    const t = await setup('improved');
    t.db.saveTranscriptCapture('sess-h', JSON.stringify({ entries: [{ role: 'user', text: 'saved before the canary died' }] }));
    t.world.normalVerify = async (sha) => {
      await t.runner.close(); // the improved host dies while the normal host runs the checks
      return { allPassed: true, results: [], headSha: sha };
    };
    await t.run();
    expect(t.calls).toEqual([`backup:${HEAD}`, `verifyOnNormal:${HEAD}`, `protectedInMirror:${HEAD}`, `pushFromMirror:${HEAD}`]);
    expect(t.gh.merged()).toBe(true);
    expect(t.db.getSession('sess-h')).toMatchObject({ status: 'published', publish_state: 'published' });
    // The archive keeps the conversation from the last capture
    expect(t.db.getSessionArchive('sess-h')?.transcriptJson).toContain('saved before the canary died');
    expect(t.db.getSessionArchive('sess-h')?.mergedSha).toBe(MERGED);
  });
});

describe('publishing a normal draft', () => {
  it('is unchanged: checked in its own workspace and pushed from it', async () => {
    const t = await setup('normal');
    await t.run();
    expect(t.calls).toEqual([`pushFromWorkspace:${HEAD}`]);
    expect(t.runnerCalls).toContain('/internal/verify');
    expect(t.runnerCalls).toContain('/internal/git/protected-diff');
    expect(t.db.getSession('sess-h')).toMatchObject({ status: 'published', publish_state: 'published' });
    expect(t.db.getSessionArchive('sess-h')?.transcriptJson).toContain('from the runner');
  });

  it('still fails on its own runner checks', async () => {
    const t = await setup('normal', { runnerVerify: { allPassed: false, results: [{ name: 'astro build', passed: false }] } });
    await t.run();
    expect(t.calls).toEqual([]);
    expect(t.db.getSession('sess-h')!.publish_state).toBe('failed_checks');
  });
});
