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
import { createControlPlane } from '../src/index.js';
import { PublishService } from '../src/routes/publish.js';
import { FakeClock } from './helpers/fake-clock.js';

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function startServer(
  handler: (req: http.IncomingMessage, res: http.ServerResponse, url: URL, body: string) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const srv = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      handler(req, res, new URL(req.url || '/', 'http://127.0.0.1'), raw);
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()));
  const port = (srv.address() as net.AddressInfo).port;
  const close = () => new Promise<void>((r) => srv.close(() => r()));
  cleanups.push(close);
  return { url: `http://127.0.0.1:${port}`, close };
}

describe('control-plane sync & publish state machine regressions', () => {
  it('pauses once on unreviewed mid-publish overlap, then publishes cleanly on the next click via acknowledgeReviewed', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-pub-ack-'));
    cleanups.push(() => fs.rm(tmp, { recursive: true, force: true }));

    let mergedAlready = false;
    const syncBodies: Array<Record<string, unknown>> = [];
    const runner = await startServer((_req, res, url, raw) => {
      res.setHeader('Content-Type', 'application/json');
      if (url.pathname === '/internal/sync/start') {
        const parsed = JSON.parse(raw || '{}') as { acknowledgeReviewed?: boolean };
        syncBodies.push(parsed);
        if (!mergedAlready) {
          mergedAlready = true;
          res.end(
            JSON.stringify({
              review: {
                status: 'ready_for_review',
                alreadyUpToDate: false,
                prevBaseSha: 'base0',
                newBaseSha: 'base1',
                touchedUserFiles: ['src/pages/index.astro'],
              },
            }),
          );
          return;
        }
        // Second publish attempt: runner sees alreadyUpToDate + acknowledgeReviewed and clears review
        res.end(
          JSON.stringify({
            review: {
              status: parsed.acknowledgeReviewed ? 'clean' : 'ready_for_review',
              alreadyUpToDate: true,
              prevBaseSha: 'base0',
              newBaseSha: 'base1',
              touchedUserFiles: [],
            },
          }),
        );
        return;
      }
      if (url.pathname === '/internal/verify') {
        res.end(JSON.stringify({ allPassed: true, results: [], headSha: 'a'.repeat(40) }));
        return;
      }
      if (url.pathname === '/internal/git/protected-diff') {
        res.end(JSON.stringify({ clean: true, protectedFiles: [] }));
        return;
      }
      if (url.pathname === '/internal/git/changes') {
        res.end(JSON.stringify({ changes: [], checkpoints: [{ sha: 'a'.repeat(40) }], headSha: 'a'.repeat(40) }));
        return;
      }
      if (url.pathname === '/internal/transcript') {
        res.end(JSON.stringify({ entries: [], usageUsd: 0 }));
        return;
      }
      res.end(JSON.stringify({ ok: true }));
    });

    let prMerged = false;
    const gh = await startServer((req, res, url) => {
      res.setHeader('Content-Type', 'application/json');
      if (url.pathname.endsWith('/pulls') && req.method === 'GET') return res.end('[]');
      if (url.pathname.endsWith('/pulls') && req.method === 'POST') {
        return res.end(
          JSON.stringify({
            number: 42,
            html_url: 'https://github.com/o/r/pull/42',
            node_id: 'PR_42',
            head: { sha: 'a'.repeat(40) },
          }),
        );
      }
      if (url.pathname === '/graphql') return res.end(JSON.stringify({ errors: [{ message: 'disabled' }] }));
      if (url.pathname.endsWith('/pulls/42') && req.method === 'GET') {
        return res.end(
          JSON.stringify({
            merged: prMerged,
            merge_commit_sha: prMerged ? 'b'.repeat(40) : null,
            state: prMerged ? 'closed' : 'open',
            mergeable: true,
            mergeable_state: 'clean',
            head: { sha: 'a'.repeat(40) },
          }),
        );
      }
      if (url.pathname.endsWith('/check-runs')) {
        return res.end(
          JSON.stringify({
            total_count: 1,
            check_runs: [{ id: 1, name: 'verify', status: 'completed', conclusion: 'success' }],
          }),
        );
      }
      if (url.pathname.endsWith('/status')) return res.end(JSON.stringify({ statuses: [] }));
      if (url.pathname.endsWith('/pulls/42/merge') && req.method === 'PUT') {
        prMerged = true;
        return res.end(JSON.stringify({ sha: 'b'.repeat(40) }));
      }
      if (url.pathname.includes('/actions/runs')) {
        return res.end(
          JSON.stringify({
            workflow_runs: [
              {
                id: 9,
                name: 'Deploy',
                status: 'completed',
                conclusion: 'success',
                html_url: 'https://github.com/o/r/actions/runs/9',
              },
            ],
          }),
        );
      }
      res.writeHead(404);
      res.end('{}');
    });

    const clock = new FakeClock({ autoAdvance: true });
    const cfg = {
      ...loadConfig(),
      dataDir: tmp,
      repo: 'o/r',
      githubApiBaseUrl: gh.url,
      githubToken: 'tok',
      publishSkipCi: false,
    };
    const db = new ControlPlaneDb(path.join(tmp, 'cp.db'), cfg, { clock });
    cleanups.push(() => db.close());
    const user = db.upsertUser({ email: 'e@x.test', name: 'Editor', picture: null });
    const session = db.createSession({
      id: 'sess-ack',
      title: 'Mobile tweaks',
      slug: 'mobile-tweaks',
      ownerUserId: user.id,
      repo: 'o/r',
      baseBranch: 'main',
      workingBranch: 'halley/mobile-tweaks',
      baseSha: 'base0',
      volumeName: 'v-ack',
      workspaceTokenHash: 'h-ack',
    });

    const broadcasts: PublishProgressPayload[] = [];
    const driver: WorkspaceDriver = {
      ensureRunning: async () => ({ runnerUrl: runner.url, astroUrl: '', astroBase: '/', baseSha: 'base0' }),
      stop: async () => undefined,
      destroy: async () => undefined,
      duplicateWorkspace: async () => undefined,
      pushSessionBranch: async () => undefined,
      fetchIntoSession: async () => undefined,
    };
    const pub = new PublishService(
      cfg,
      db,
      driver,
      new GitHubService(cfg, { jitterRatio: 0, maxRetries: 0 }, { clock }),
      (_id, p) => broadcasts.push(p),
      undefined,
      { initialDelayMs: 0, pollIntervalMs: 5, ciPollIntervalMs: 5 },
      { clock },
    );
    const actor = {
      id: user.id,
      email: user.email,
      name: user.name,
      picture: null,
      isAdmin: true,
      persona: 'non-technical' as const,
    };

    // Attempt 1: surprise overlap merged during publish -> pauses once with failed_conflict
    await pub.publish(session, actor, { title: 'Mobile tweaks', summary: 'Updated 1 file' });
    expect(broadcasts.at(-1)?.state).toBe('failed_conflict');
    expect(db.getSession('sess-ack')?.base_sha).toBe('base1');

    // Attempt 2: user reviewed Live vs Draft and clicked Publish again -> publishes cleanly!
    await pub.publish(db.getSession('sess-ack')!, actor, { title: 'Mobile tweaks', summary: 'Updated 1 file' });
    expect(syncBodies[1]?.acknowledgeReviewed).toBe(true);
    expect(broadcasts.at(-1)?.state).toBe('published');
    expect(db.getSession('sess-ack')?.publish_state).toBe('published');
  });

  it('fails fast into failed_conflict, disarms native auto-merge, and pre-syncs runner when PR becomes dirty mid-CI', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-dirty-pr-'));
    cleanups.push(() => fs.rm(tmp, { recursive: true, force: true }));

    const syncCalls: Array<Record<string, unknown>> = [];
    const runner = await startServer((_req, res, url, raw) => {
      res.setHeader('Content-Type', 'application/json');
      if (url.pathname === '/internal/sync/start') {
        const parsed = JSON.parse(raw || '{}') as Record<string, unknown>;
        syncCalls.push(parsed);
        res.end(
          JSON.stringify({
            review: {
              status: syncCalls.length === 1 ? 'clean' : 'needs_choices',
              alreadyUpToDate: syncCalls.length === 1,
              newBaseSha: 'base2',
            },
          }),
        );
        return;
      }
      if (url.pathname === '/internal/verify') {
        res.end(JSON.stringify({ allPassed: true, results: [], headSha: 'a'.repeat(40) }));
        return;
      }
      if (url.pathname === '/internal/git/protected-diff') {
        res.end(JSON.stringify({ clean: true, protectedFiles: [] }));
        return;
      }
      if (url.pathname === '/internal/git/changes') {
        res.end(JSON.stringify({ changes: [], checkpoints: [{ sha: 'a'.repeat(40) }], headSha: 'a'.repeat(40) }));
        return;
      }
      res.end(JSON.stringify({ ok: true }));
    });

    let disabledAutoMerge = false;
    let mergePutAttempts = 0;
    const gh = await startServer((req, res, url, raw) => {
      res.setHeader('Content-Type', 'application/json');
      if (url.pathname.endsWith('/pulls') && req.method === 'GET') return res.end('[]');
      if (url.pathname.endsWith('/pulls') && req.method === 'POST') {
        return res.end(
          JSON.stringify({
            number: 55,
            html_url: 'https://github.com/o/r/pull/55',
            node_id: 'PR_55',
            head: { sha: 'a'.repeat(40) },
          }),
        );
      }
      if (url.pathname === '/graphql') {
        if (raw.includes('disablePullRequestAutoMerge')) {
          disabledAutoMerge = true;
        }
        return res.end(JSON.stringify({ data: { ok: true } }));
      }
      if (url.pathname.endsWith('/pulls/55') && req.method === 'GET') {
        return res.end(
          JSON.stringify({
            merged: false,
            merge_commit_sha: null,
            state: 'open',
            node_id: 'PR_55',
            mergeable: false,
            mergeable_state: 'dirty',
            head: { sha: 'a'.repeat(40) },
          }),
        );
      }
      if (url.pathname.endsWith('/pulls/55/merge') && req.method === 'PUT') {
        mergePutAttempts += 1;
        res.writeHead(405);
        return res.end(JSON.stringify({ message: 'Pull Request is not mergeable' }));
      }
      res.writeHead(404);
      res.end('{}');
    });

    const clock = new FakeClock({ autoAdvance: true });
    const startMs = clock.now();
    const cfg = {
      ...loadConfig(),
      dataDir: tmp,
      repo: 'o/r',
      githubApiBaseUrl: gh.url,
      githubToken: 'tok',
      publishSkipCi: false,
    };
    const db = new ControlPlaneDb(path.join(tmp, 'cp.db'), cfg, { clock });
    cleanups.push(() => db.close());
    const user = db.upsertUser({ email: 'e@x.test', name: 'Editor', picture: null });
    const session = db.createSession({
      id: 'sess-dirty',
      title: 'Dirty PR',
      slug: 'dirty-pr',
      ownerUserId: user.id,
      repo: 'o/r',
      baseBranch: 'main',
      workingBranch: 'halley/dirty',
      volumeName: 'v-dirty',
      workspaceTokenHash: 'h-dirty',
    });

    const broadcasts: PublishProgressPayload[] = [];
    const driver: WorkspaceDriver = {
      ensureRunning: async () => ({ runnerUrl: runner.url, astroUrl: '', astroBase: '/', baseSha: 'base1' }),
      stop: async () => undefined,
      destroy: async () => undefined,
      duplicateWorkspace: async () => undefined,
      pushSessionBranch: async () => undefined,
      fetchIntoSession: async () => undefined,
    };
    const pub = new PublishService(
      cfg,
      db,
      driver,
      new GitHubService(cfg, { jitterRatio: 0, maxRetries: 0 }, { clock }),
      (_id, p) => broadcasts.push(p),
      undefined,
      undefined,
      { clock },
    );

    await pub.publish(
      session,
      { id: user.id, email: user.email, name: user.name, picture: null, isAdmin: true, persona: 'non-technical' },
      { title: 'Dirty PR', summary: 'Updated 1 file' },
    );

    expect(clock.now() - startMs).toBeLessThan(5_000); // Immediate fail-fast, not 15 minutes
    expect(mergePutAttempts).toBe(0);
    expect(disabledAutoMerge).toBe(true);
    expect(syncCalls).toHaveLength(2); // Pre-publish sync + post-conflict sync
    expect(syncCalls[1]?.autoSyncOnly).toBe(false);
    expect(broadcasts.at(-1)?.state).toBe('failed_conflict');
    expect(db.getPublishRun('sess-dirty')).toBeNull();
  });

  it('keeps SQLite base_sha accurate across sync/undo, alreadyUpToDate self-healing, and revert sync/choose', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-cp-basesha-'));
    cleanups.push(() => fs.rm(tmp, { recursive: true, force: true }));

    let syncReply: Record<string, unknown> = {};
    let chooseReply: Record<string, unknown> = {};
    let undoReply: Record<string, unknown> = {};
    const runner = await startServer((_req, res, url) => {
      res.setHeader('Content-Type', 'application/json');
      if (url.pathname === '/internal/sync/start') return res.end(JSON.stringify(syncReply));
      if (url.pathname === '/internal/sync/choose') return res.end(JSON.stringify(chooseReply));
      if (url.pathname === '/internal/sync/undo') return res.end(JSON.stringify(undoReply));
      if (url.pathname === '/internal/sync/dismiss') return res.end(JSON.stringify({ ok: true }));
      res.end(JSON.stringify({ ok: true }));
    });

    const cfg = {
      ...loadConfig(),
      dataDir: tmp,
      devLoginEnabled: true,
      allowedDomains: ['x.test'],
    };
    const driver: WorkspaceDriver = {
      ensureRunning: async () => ({ runnerUrl: runner.url, astroUrl: '', astroBase: '/', baseSha: 'sha0' }),
      stop: async () => undefined,
      destroy: async () => undefined,
      duplicateWorkspace: async () => undefined,
      pushSessionBranch: async () => undefined,
      fetchIntoSession: async () => undefined,
    };
    const cp = createControlPlane(cfg, driver, { prewarm: () => undefined, close: async () => undefined } as never);
    cleanups.push(() => {
      cp.dispose();
      cp.db.close();
    });

    const login = await cp.app.request('/api/auth/dev-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'a@x.test', name: 'A' }),
    });
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
    const user = cp.db.listUsers()[0]!;

    // 1. Edit session: sync shaA -> prev_base_sha=sha0, base_sha=shaA; virtual undo keeps shaA
    cp.db.createSession({
      id: 's-edit',
      title: 'Edit',
      slug: 'edit',
      ownerUserId: user.id,
      repo: 'o/r',
      baseBranch: 'main',
      workingBranch: 'halley/edit',
      baseSha: 'sha0',
      volumeName: 'v1',
      workspaceTokenHash: 'h1',
    });
    cp.db.updateSession('s-edit', { status: 'running', prev_base_sha: 'sha0', base_sha: 'shaA' });

    undoReply = { ok: true, changedFilesCount: 1, baseSha: 'shaA', prevBaseSha: 'sha0' };
    await cp.app.request('/api/sessions/s-edit/sync/undo', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: '{}',
    });
    expect(cp.db.getSession('s-edit')?.base_sha).toBe('shaA');

    // Drifted SQLite base_sha self-heals when runner reports alreadyUpToDate at shaB
    cp.db.updateSession('s-edit', { base_sha: 'sha0' });
    syncReply = { review: { kind: 'sync', status: 'clean', alreadyUpToDate: true, newBaseSha: 'shaB' } };
    await cp.app.request('/api/sessions/s-edit/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ kind: 'sync' }),
    });
    expect(cp.db.getSession('s-edit')?.base_sha).toBe('shaB');

    // Dismiss endpoint proxies cleanly
    const dismissRes = await cp.app.request('/api/sessions/s-edit/sync/dismiss', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: '{}',
    });
    expect(dismissRes.status).toBe(200);

    // 2. Revert session: sync/choose does NOT overwrite base_sha with targetParentSha
    cp.db.createSession({
      id: 's-rev',
      title: 'Undo',
      slug: 'undo',
      kind: 'revert',
      ownerUserId: user.id,
      repo: 'o/r',
      baseBranch: 'main',
      workingBranch: 'halley/undo',
      baseSha: 'shaMainLatest',
      volumeName: 'v2',
      workspaceTokenHash: 'h2',
    });
    cp.db.updateSession('s-rev', { status: 'running' });
    chooseReply = {
      review: { kind: 'revert', status: 'ready_for_review', newBaseSha: 'shaOldParent', prevBaseSha: 'shaMainLatest' },
    };
    await cp.app.request('/api/sessions/s-rev/sync/choose', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ choices: [] }),
    });
    expect(cp.db.getSession('s-rev')?.base_sha).toBe('shaMainLatest');
  });

  it('gracefully handles HTTP 404 on sync/dismiss when halley-workspace is running an older runner build and warns on build SHA skew', async () => {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-skew-dismiss-'));
    cleanups.push(() => fs.rm(tmp, { recursive: true, force: true }));

    let activeMergeBaseSha = 'shaMain1';
    const legacyRunner = await startServer((_req, res, url) => {
      if (url.pathname === '/internal/sync/dismiss') {
        // Simulate pre-PR-#54 Hono workspace-runner with plain-text 404 Not Found
        res.statusCode = 404;
        res.setHeader('Content-Type', 'text/plain; charset=UTF-8');
        res.end('404 Not Found');
        return;
      }
      res.setHeader('Content-Type', 'application/json');
      if (url.pathname === '/internal/review') {
        res.end(
          JSON.stringify({
            cards: [{ id: 'c1', path: 'src/pages/index.astro', title: 'Home', summary: 'Edited', route: '/' }],
            pages: [],
            targetRoutes: ['/'],
            mergeReview: {
              mergeId: 'm-legacy',
              kind: 'publish',
              status: 'ready_for_review',
              preSyncSha: 'shaPre',
              prevBaseSha: 'shaMain0',
              newBaseSha: activeMergeBaseSha,
              summary: 'Merged 2 live updates into 4 files you edited — please review.',
              records: [],
              upstreamCommits: [],
              touchedUserFiles: ['.github/workflows/ci.yml'],
            },
          }),
        );
        return;
      }
      if (url.pathname === '/internal/sync/start') {
        res.end(
          JSON.stringify({
            review: {
              kind: 'publish',
              status: 'ready_for_review',
              alreadyUpToDate: activeMergeBaseSha === 'shaMain1',
              prevBaseSha: 'shaMain0',
              newBaseSha: activeMergeBaseSha,
            },
          }),
        );
        return;
      }
      res.end(JSON.stringify({ ok: true }));
    });

    const supervisor = await startServer((_req, res, url) => {
      res.setHeader('Content-Type', 'application/json');
      if (url.pathname === '/api/handshake') {
        res.end(JSON.stringify({ ok: true, protocolVersion: 2, instanceId: 'sup-skew', buildSha: '1111111abcdef' }));
        return;
      }
      if (url.pathname === '/health') {
        res.end(
          JSON.stringify({
            ok: true,
            protocolVersion: 2,
            instanceId: 'sup-skew',
            buildSha: '1111111abcdef',
            activeSessionIds: ['s-skew'],
            astroReadySessionIds: ['s-skew'],
            activeCount: 1,
            maxActiveWorkspaces: 5,
            warmPool: { enabled: false, target: 0, ready: 0, warming: 0 },
            buildQueue: { activeSessionId: null, queueLength: 0, queuedSessionIds: [] },
            diskUsage: null,
          }),
        );
        return;
      }
      res.end(JSON.stringify({ ok: true }));
    });

    const prevSha = process.env.HALLEY_BUILD_SHA;
    process.env.HALLEY_BUILD_SHA = '2222222fedcba';
    cleanups.push(() => {
      if (prevSha === undefined) delete process.env.HALLEY_BUILD_SHA;
      else process.env.HALLEY_BUILD_SHA = prevSha;
    });

    const cfg = {
      ...loadConfig(),
      dataDir: path.join(tmp, 'data'),
      sessionSecret: 's'.repeat(40),
      devLoginEnabled: true,
      repo: 'o/r',
      workspaceHostUrl: supervisor.url,
    };
    // Check doctor warning via real WorkspaceHostDriver first
    const stubScreenshots = { prewarm: () => undefined, close: async () => undefined } as never;
    const cpWithHost = createControlPlane(cfg, undefined, stubScreenshots);
    cleanups.push(async () => {
      cpWithHost.dispose();
      await cpWithHost.driver.close?.();
      cpWithHost.db.close();
    });
    const docRes = await cpWithHost.app.request('/api/health/doctor');
    expect(docRes.status).toBe(200);
    const docJson = (await docRes.json()) as { ok: boolean; warnings: string[] };
    expect(docJson.ok).toBe(true);
    expect(docJson.warnings.some((w) => w.includes('Container build mismatch'))).toBe(true);

    // Now verify sync/dismiss 404 fallback + review suppression against the legacy runner
    const cfg2 = {
      ...loadConfig(),
      dataDir: path.join(tmp, 'data2'),
      sessionSecret: 's'.repeat(40),
      devLoginEnabled: true,
      repo: 'o/r',
    };
    const driver = {
      ensureRunning: async () => ({ runnerUrl: legacyRunner.url, astroUrl: legacyRunner.url, astroBase: '/' }),
      stop: async () => {},
      remove: async () => {},
      fetchIntoSession: async () => undefined,
    } as unknown as WorkspaceDriver;
    const cp = createControlPlane(cfg2, driver, stubScreenshots);
    cleanups.push(() => {
      cp.dispose();
      cp.db.close();
    });

    const loginRes = await cp.app.request('/api/auth/dev-login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ed@example.com', name: 'Editor' }),
    });
    const cookie = (loginRes.headers.get('set-cookie') || '').split(';')[0]!;
    const user = cp.db.listUsers()[0]!;
    cp.db.createSession({
      id: 's-skew',
      title: 'Mobile',
      slug: 'mobile',
      ownerUserId: user.id,
      repo: 'o/r',
      baseBranch: 'main',
      workingBranch: 'halley/mobile',
      baseSha: 'shaMain1',
      volumeName: 'v1',
      workspaceTokenHash: 'h1',
    });
    cp.db.updateSession('s-skew', { status: 'running' });

    // Tapping "Looks good" against legacy runner returns 200 (never Request failed HTTP 404!)
    const dismissRes = await cp.app.request('/api/sessions/s-skew/sync/dismiss', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: '{}',
    });
    expect(dismissRes.status).toBe(200);
    expect(await dismissRes.json()).toEqual({ ok: true, legacyRunner: true });

    // Subsequent /review suppresses the already-dismissed ready_for_review card
    const revRes = await cp.app.request('/api/sessions/s-skew/review', {
      headers: { Cookie: cookie },
    });
    expect(revRes.status).toBe(200);
    expect(((await revRes.json()) as { mergeReview: unknown }).mergeReview).toBeNull();

    // Subsequent /sync at the same baseSha reports clean instead of re-showing the dismissed banner
    const syncSame = await cp.app.request('/api/sessions/s-skew/sync', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ kind: 'publish', autoApplyCleanOnly: true }),
    });
    expect(((await syncSame.json()) as { review: { status: string } }).review.status).toBe('clean');

    // Once upstream advances to shaMain2, a fresh ready_for_review is surfaced again
    activeMergeBaseSha = 'shaMain2';
    const revNew = await cp.app.request('/api/sessions/s-skew/review', {
      headers: { Cookie: cookie },
    });
    expect(((await revNew.json()) as { mergeReview: { newBaseSha: string } | null }).mergeReview?.newBaseSha).toBe(
      'shaMain2',
    );
  });
});
