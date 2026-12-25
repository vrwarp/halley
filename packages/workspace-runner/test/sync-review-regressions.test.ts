import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createRunner,
  loadRunnerConfig,
  type AstroManagerLike,
  type PiRuntimeLike,
} from '../src/index.js';

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) =>
  (await exec('git', args, { cwd })).stdout.trim();

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!();
  }
});

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const a = srv.address();
      srv.close(() => (a && typeof a === 'object' ? resolve(a.port) : reject(new Error('no port'))));
    });
  });
}

function fakeAstro(): AstroManagerLike {
  const status = { ready: true, state: 'running', port: 4321, previewBase: '/', originalBase: '/' };
  return {
    start: async () => status,
    stop: async () => undefined,
    pause: async () => undefined,
    resume: async () => undefined,
    restart: async () => undefined,
    getStatus: () => status,
  } as unknown as AstroManagerLike;
}

function fakePi(): PiRuntimeLike {
  return {
    start: async () => undefined,
    stop: async () => undefined,
    isBusy: () => false,
    reloadAgentsMd: async () => undefined,
    addSystemContextNote: () => undefined,
    getResolvedModelId: () => 'claude-haiku-5-5',
    resolveModelAlias: (m: string) => m,
    submitPageCreationRequest: async () => undefined,
    submitUserInput: async () => undefined,
    submitOptimizationRequest: async () => undefined,
    abort: async () => undefined,
    continueRun: async () => undefined,
    getDebugTrace: () => ({}),
  } as unknown as PiRuntimeLike;
}

async function setupEnv(llmReply?: () => unknown) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-sync-reg-'));
  const bare = path.join(root, 'remote.git');
  const upstream = path.join(root, 'upstream');
  const wsRepo = path.join(root, 'workspace');
  const stateDir = path.join(root, 'state');
  await fs.mkdir(stateDir, { recursive: true });

  await exec('git', ['init', '--bare', '-b', 'main', bare]);
  await exec('git', ['clone', bare, upstream]);
  await git(upstream, 'config', 'user.name', 'Upstream Dev');
  await git(upstream, 'config', 'user.email', 'dev@example.com');
  await fs.mkdir(path.join(upstream, '.github/workflows'), { recursive: true });
  await fs.mkdir(path.join(upstream, 'scripts'), { recursive: true });
  await fs.mkdir(path.join(upstream, 'src/pages'), { recursive: true });
  await fs.writeFile(path.join(upstream, '.github/workflows/ci.yml'), 'name: CI v1\n');
  await fs.writeFile(path.join(upstream, 'package.json'), '{"name":"site","version":"1.0.0"}\n');
  await fs.writeFile(
    path.join(upstream, 'src/pages/index.astro'),
    '---\n---\n<h1>Line 1</h1>\n\n\n\n\n\n<p>Footer v1</p>\n',
  );
  await git(upstream, 'add', '-A');
  await git(upstream, 'commit', '-m', 'init');
  await git(upstream, 'push', 'origin', 'main');
  const initSha = await git(upstream, 'rev-parse', 'HEAD');

  await exec('git', ['clone', bare, wsRepo]);
  await git(wsRepo, 'config', 'user.name', 'Draft Editor');
  await git(wsRepo, 'config', 'user.email', 'editor@example.com');
  await git(wsRepo, 'checkout', '-b', 'halley/test-branch');

  let llmCalls = 0;
  const llmServer = http.createServer((req, res) => {
    req.resume();
    req.on('end', () => {
      if (req.url?.includes('/v1/messages')) {
        llmCalls += 1;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      const payload = llmReply
        ? llmReply()
        : {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  category: 'adjacent_disjoint',
                  confidence: 'high',
                  status: 'auto_resolved',
                  explanation: 'Combined both edits cleanly.',
                  resolvedContent: '---\n---\n<h1>Combined Headline</h1>\n',
                }),
              },
            ],
            usage: { input_tokens: 100, output_tokens: 50 },
          };
      res.end(JSON.stringify(payload));
    });
  });
  await new Promise<void>((r) => llmServer.listen(0, '127.0.0.1', () => r()));
  const llmPort = (llmServer.address() as net.AddressInfo).port;

  const port = await freePort();
  const rCfg = loadRunnerConfig({
    HALLEY_WORKSPACE_DIR: wsRepo,
    HALLEY_STATE_DIR: stateDir,
    HALLEY_SESSION_ID: 'sess-1',
    HALLEY_WORKSPACE_TOKEN: 'tok-1',
    CONTROL_PLANE_INTERNAL_URL: `http://127.0.0.1:${llmPort}`,
    RUNNER_PORT: String(port),
    RUNNER_BIND_HOST: '127.0.0.1',
  });
  const runner = await createRunner(rCfg, {
    createPiRuntime: () => fakePi(),
    createAstroManager: () => fakeAstro(),
  });
  const url = `http://127.0.0.1:${port}`;

  cleanups.push(async () => {
    await runner.shutdown();
    await new Promise<void>((r) => llmServer.close(() => r()));
    await fs.rm(root, { recursive: true, force: true });
  });

  const post = async <T = Record<string, unknown>>(route: string, body: unknown = {}) => {
    const res = await fetch(`${url}${route}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    return { status: res.status, json: (await res.json()) as T };
  };

  for (let i = 0; i < 100; i++) {
    const h = await fetch(`${url}/health`);
    if (h.status === 200) {
      const data = (await h.json()) as { astroReady?: boolean };
      if (data.astroReady) break;
    }
    await new Promise((r) => setImmediate(r));
  }

  return {
    root,
    upstream,
    wsRepo,
    stateDir,
    runner,
    initSha,
    url,
    post,
    getLlmCalls: () => llmCalls,
  };
}

describe('sync, conflict review & tree-mutation state machine regressions', () => {
  it('does not flag unrelated upstream files as touchedUserFiles on a clean merge and leaves activeMergeState null', async () => {
    const env = await setupEnv();
    await fs.writeFile(
      path.join(env.wsRepo, 'src/pages/index.astro'),
      '---\n---\n<h1>User Hero</h1>\n\n\n\n\n\n<p>Footer v1</p>\n',
    );
    await env.post('/internal/git/checkpoint', { summary: 'Hero edit' });

    // Upstream modifies 4 completely unrelated CI/config/script files
    await fs.writeFile(path.join(env.upstream, '.github/workflows/ci.yml'), 'name: CI v2\n');
    await fs.writeFile(path.join(env.upstream, 'package.json'), '{"name":"site","version":"1.0.1"}\n');
    await fs.writeFile(path.join(env.upstream, 'scripts/verify-a.mjs'), 'console.log(1);\n');
    await fs.writeFile(path.join(env.upstream, 'scripts/verify-b.mjs'), 'console.log(2);\n');
    await git(env.upstream, 'add', '-A');
    await git(env.upstream, 'commit', '-m', 'ci: add verify scripts');
    await git(env.upstream, 'push', 'origin', 'main');

    const syncRes = await env.post<{
      review: { status: string; touchedUserFiles: string[]; summary: string };
    }>('/internal/sync/start', { baseBranch: 'main', kind: 'publish', autoApplyCleanOnly: true });

    expect(syncRes.status).toBe(200);
    expect(syncRes.json.review.status).toBe('applied');
    expect(syncRes.json.review.touchedUserFiles).toEqual([]);

    const reviewRes = (await (await fetch(`${env.url}/internal/review`)).json()) as {
      mergeReview: unknown;
    };
    expect(reviewRes.mergeReview).toBeNull();
  });

  it('tracks overlapping disjoint clean merges as ready_for_review, omits false overwriteWarning, and exits cleanly via acknowledgeReviewed, dismiss, or revert-file', async () => {
    const env = await setupEnv();
    await fs.writeFile(
      path.join(env.wsRepo, 'src/pages/index.astro'),
      '---\n---\n<h1>User Top Edit</h1>\n\n\n\n\n\n<p>Footer v1</p>\n',
    );
    await env.post('/internal/git/checkpoint', { summary: 'Top edit' });

    await fs.writeFile(
      path.join(env.upstream, 'src/pages/index.astro'),
      '---\n---\n<h1>Line 1</h1>\n\n\n\n\n\n<p>Footer v2 from live</p>\n',
    );
    await git(env.upstream, 'add', '-A');
    await git(env.upstream, 'commit', '-m', 'Update footer');
    await git(env.upstream, 'push', 'origin', 'main');

    const sync1 = await env.post<{
      review: { status: string; touchedUserFiles: string[] };
    }>('/internal/sync/start', { baseBranch: 'main', kind: 'sync' });
    expect(sync1.json.review.status).toBe('ready_for_review');
    expect(sync1.json.review.touchedUserFiles).toEqual(['src/pages/index.astro']);

    // Disjoint 3-way merge preserved upstream's footer: no false overwriteWarning
    const rev1 = (await (await fetch(`${env.url}/internal/review`)).json()) as {
      cards: Array<{ path: string; overwriteWarning?: string }>;
      mergeReview: { status: string } | null;
    };
    expect(rev1.cards[0]?.overwriteWarning).toBeUndefined();
    expect(rev1.mergeReview?.status).toBe('ready_for_review');

    // If user later overwrites upstream's footer line, overwriteWarning DOES fire
    await fs.writeFile(
      path.join(env.wsRepo, 'src/pages/index.astro'),
      '---\n---\n<h1>User Top Edit</h1>\n\n\n\n\n\n<p>Footer v1</p>\n',
    );
    await env.post('/internal/git/checkpoint', { summary: 'Accidental footer overwrite' });
    const revOverwritten = (await (await fetch(`${env.url}/internal/review`)).json()) as {
      cards: Array<{ path: string; overwriteWarning?: string }>;
    };
    expect(revOverwritten.cards[0]?.overwriteWarning).toContain('also updated on the live site');

    // Without acknowledgeReviewed, sync/start preserves ready_for_review; with acknowledgeReviewed, it clears it
    const syncUnacked = await env.post<{ review: { status: string; alreadyUpToDate?: boolean } }>(
      '/internal/sync/start',
      { baseBranch: 'main', kind: 'publish', autoApplyCleanOnly: true, skipFetch: true },
    );
    expect(syncUnacked.json.review.status).toBe('ready_for_review');
    expect(syncUnacked.json.review.alreadyUpToDate).toBe(true);

    const syncAcked = await env.post<{ review: { status: string; alreadyUpToDate?: boolean } }>(
      '/internal/sync/start',
      { baseBranch: 'main', kind: 'publish', autoSyncOnly: true, skipFetch: true, acknowledgeReviewed: true },
    );
    expect(syncAcked.json.review.status).toBe('clean');
    expect(syncAcked.json.review.alreadyUpToDate).toBe(true);
  });

  it('supports deferred AI combine after autoApplyCleanOnly, explicit dismiss, and automatic clearing when conflicting file is reverted', async () => {
    const env = await setupEnv();
    await fs.writeFile(path.join(env.wsRepo, 'src/pages/index.astro'), '---\n---\n<h1>Draft v2</h1>\n');
    await env.post('/internal/git/checkpoint', { summary: 'Draft v2' });

    await fs.writeFile(path.join(env.upstream, 'src/pages/index.astro'), '---\n---\n<h1>Live v2</h1>\n');
    await git(env.upstream, 'add', '-A');
    await git(env.upstream, 'commit', '-m', 'Live v2');
    await git(env.upstream, 'push', 'origin', 'main');

    // 1. $0 preflight defers AI and leaves working tree untouched
    const pre = await env.post<{
      review: { status: string; records: Array<{ modelUsed?: string; explanation: string }> };
    }>('/internal/sync/start', { baseBranch: 'main', kind: 'publish', autoApplyCleanOnly: true });
    expect(pre.json.review.status).toBe('needs_choices');
    expect(pre.json.review.records[0]?.modelUsed).toBe('deferred');
    expect(pre.json.review.records[0]?.explanation).toContain('Combine automatically');
    expect(env.getLlmCalls()).toBe(0);

    // Dismissing while needs_choices is refused with 409
    const badDismiss = await env.post('/internal/sync/dismiss');
    expect(badDismiss.status).toBe(409);

    // 2. Undo on virtual needs_choices keeps baseSha at initSha (not rolled back)
    const undoVirtual = await env.post<{ baseSha: string }>('/internal/sync/undo', {
      targetSha: (await git(env.wsRepo, 'rev-parse', 'HEAD')),
    });
    expect(undoVirtual.json.baseSha).toBe(env.initSha);

    // 3. Re-trigger preflight, then revert the conflicting file -> mergeReview auto-clears!
    await env.post('/internal/sync/start', { baseBranch: 'main', kind: 'publish', autoApplyCleanOnly: true, skipFetch: true });
    await env.post('/internal/git/revert-file', { path: 'src/pages/index.astro', baseRef: 'origin/main' });
    const afterRevert = (await (await fetch(`${env.url}/internal/review`)).json()) as { mergeReview: unknown };
    expect(afterRevert.mergeReview).toBeNull();

    // 4. Re-introduce conflict, run deferred "Combine automatically" (`autoApplyCleanOnly: false`), then dismiss
    await fs.writeFile(path.join(env.wsRepo, 'src/pages/index.astro'), '---\n---\n<h1>Draft v3</h1>\n');
    await env.post('/internal/git/checkpoint', { summary: 'Draft v3' });
    await env.post('/internal/sync/start', { baseBranch: 'main', kind: 'publish', autoApplyCleanOnly: true, skipFetch: true });
    const combined = await env.post<{ review: { status: string } }>('/internal/sync/start', {
      baseBranch: 'main',
      kind: 'publish',
      skipFetch: true,
    });
    expect(env.getLlmCalls()).toBe(1);
    expect(combined.json.review.status).toBe('ready_for_review');
    expect(await fs.readFile(path.join(env.wsRepo, 'src/pages/index.astro'), 'utf8')).toContain('Combined Headline');

    const dismissed = await env.post<{ ok: boolean }>('/internal/sync/dismiss');
    expect(dismissed.status).toBe(200);
    expect(dismissed.json.ok).toBe(true);
    const afterDismiss = (await (await fetch(`${env.url}/internal/review`)).json()) as { mergeReview: unknown };
    expect(afterDismiss.mergeReview).toBeNull();
  });

  it('keeps an unanswered conflict answerable when the editor checks for live updates by itself', async () => {
    const env = await setupEnv();
    const page = 'src/pages/index.astro';
    await fs.writeFile(path.join(env.upstream, page), '---\n---\n<h1>Live headline</h1>\n');
    await git(env.upstream, 'add', '-A');
    await git(env.upstream, 'commit', '-m', 'Live headline');
    await git(env.upstream, 'push', 'origin', 'main');
    await git(env.wsRepo, 'fetch', 'origin', 'main');
    await fs.writeFile(path.join(env.wsRepo, page), '---\n---\n<h1>Draft headline</h1>\n');

    const asked = await env.post<{ review: { status: string; records: Array<{ id: string }> } }>(
      '/internal/sync/start',
      { baseBranch: 'main', kind: 'publish', autoApplyCleanOnly: true, skipFetch: true },
    );
    expect(asked.json.review.status).toBe('needs_choices');

    // An open editor sends this every minute, also while the question is on screen
    const held = await env.post<{ heldForUser?: boolean }>('/internal/sync/start', {
      baseBranch: 'main',
      kind: 'sync',
      autoSyncOnly: true,
      skipFetch: true,
    });
    expect(held.json.heldForUser).toBe(true);

    const chosen = await env.post<{ review: { status: string } }>('/internal/sync/choose', {
      choices: [{ recordId: asked.json.review.records[0]!.id, optionId: 'theirs' }],
    });
    expect(chosen.json.review.status).toBe('ready_for_review');
    expect(await fs.readFile(path.join(env.wsRepo, page), 'utf8')).toContain('Live headline');
  });

  it('linearizes revert conflict resolution in sync/choose and clears ready_for_review on publish acknowledgeReviewed', async () => {
    const env = await setupEnv(() => ({
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            category: 'true_contradiction',
            confidence: 'low',
            status: 'needs_choice',
            explanation: 'Conflict reverting C1',
          }),
        },
      ],
      usage: { input_tokens: 10, output_tokens: 10 },
    }));

    await fs.writeFile(path.join(env.wsRepo, 'src/pages/index.astro'), '---\n---\n<h1>C1</h1>\n');
    await git(env.wsRepo, 'add', '-A');
    await git(env.wsRepo, 'commit', '-m', 'C1');
    const shaC1 = await git(env.wsRepo, 'rev-parse', 'HEAD');

    await fs.writeFile(path.join(env.wsRepo, 'src/pages/index.astro'), '---\n---\n<h1>C2</h1>\n');
    await git(env.wsRepo, 'add', '-A');
    await git(env.wsRepo, 'commit', '-m', 'C2');
    const shaC2 = await git(env.wsRepo, 'rev-parse', 'HEAD');
    await git(env.wsRepo, 'update-ref', 'refs/remotes/origin/main', shaC2);

    const revStart = await env.post<{
      status: string;
      review: { status: string; records: Array<{ id: string }> };
    }>('/internal/git/revert-start', { shas: [shaC1] });
    expect(revStart.json.review.status).toBe('needs_choices');

    // Before choosing, sync/start must NOT report clean for an unresolved revert conflict
    const unchosenSync = await env.post<{ review: { status: string } }>('/internal/sync/start', {
      baseBranch: 'main',
      kind: 'publish',
      skipFetch: true,
      acknowledgeReviewed: true,
    });
    expect(unchosenSync.json.review.status).toBe('needs_choices');

    // Choose 'theirs' (force undo)
    const chosen = await env.post<{ review: { status: string } }>('/internal/sync/choose', {
      choices: [{ recordId: revStart.json.review.records[0]!.id, optionId: 'theirs' }],
    });
    expect(chosen.json.review.status).toBe('ready_for_review');

    // Commit on HEAD has 1 parent (linear) and Co-authored-by trailer
    const parents = (await git(env.wsRepo, 'log', '-1', '--format=%P', 'HEAD')).split(/\s+/);
    expect(parents).toEqual([shaC2]);
    const body = await git(env.wsRepo, 'log', '-1', '--format=%B', 'HEAD');
    expect(body).toContain('Co-authored-by:');

    // Publish sync with acknowledgeReviewed transitions cleanly to 'clean'
    const ackSync = await env.post<{ review: { status: string; alreadyUpToDate?: boolean } }>(
      '/internal/sync/start',
      { baseBranch: 'main', kind: 'publish', autoSyncOnly: true, skipFetch: true, acknowledgeReviewed: true },
    );
    expect(ackSync.json.review.status).toBe('clean');
    expect(ackSync.json.review.alreadyUpToDate).toBe(true);
  });

  /** A published edit to two pages, then a newer edit to one of them: undoing the first conflicts on `index.astro` only. */
  async function setupConflictingUndo() {
    // The conflict helper cannot decide, so the editor is asked
    const env = await setupEnv(() => ({ content: [{ type: 'text', text: 'not json' }], usage: { input_tokens: 1, output_tokens: 1 } }));
    const index = path.join(env.wsRepo, 'src/pages/index.astro');
    const about = path.join(env.wsRepo, 'src/pages/about.astro');
    const page = (h: string) => `---\n---\n<h1>${h}</h1>\n\n\n\n\n\n<p>Footer v1</p>\n`;
    const commit = async (msg: string) => {
      await git(env.wsRepo, 'add', '-A');
      await git(env.wsRepo, 'commit', '-m', msg);
      return git(env.wsRepo, 'rev-parse', 'HEAD');
    };
    await fs.writeFile(about, '<p>About v1</p>\n');
    await commit('about page');
    await fs.writeFile(index, page('Published'));
    await fs.writeFile(about, '<p>About published</p>\n');
    const published = await commit('published edit');
    await fs.writeFile(index, page('Newer'));
    await fs.writeFile(path.join(env.wsRepo, '.github/workflows/ci.yml'), 'name: CI newer\n');
    const newer = await commit('newer live edit');
    const revertInProgress = () =>
      fs.access(path.join(env.wsRepo, '.git/REVERT_HEAD')).then(
        () => true,
        () => false,
      );
    return { env, index, about, published, newer, revertInProgress };
  }
  type Asked = { review: { status: string; records: Array<{ id: string }> } };

  it('asks about a conflicting undo without putting conflict markers in the pages, and cancelling leaves the draft as it was', async () => {
    const { env, index, about, published, newer, revertInProgress } = await setupConflictingUndo();
    const asked = await env.post<Asked>('/internal/git/revert-start', { shas: [published] });
    expect(asked.json.review.status).toBe('needs_choices');
    expect(await fs.readFile(index, 'utf8')).toContain('<h1>Newer</h1>');
    expect(await fs.readFile(index, 'utf8')).not.toContain('<<<<<<<');
    expect(await revertInProgress()).toBe(false);

    expect((await env.post('/internal/sync/undo')).status).toBe(200);
    expect(await git(env.wsRepo, 'rev-parse', 'HEAD')).toBe(newer);
    expect(await git(env.wsRepo, 'status', '--porcelain')).toBe('');
    expect(await fs.readFile(about, 'utf8')).toContain('About published');
  });

  it('answering a conflicting undo after another edit still undoes the other pages, keeps that edit and leaves .github alone', async () => {
    const { env, index, about, published } = await setupConflictingUndo();
    const asked = await env.post<Asked>('/internal/git/revert-start', { shas: [published] });
    await fs.writeFile(path.join(env.wsRepo, 'src/pages/contact.astro'), '<p>Added meanwhile</p>\n');
    const chosen = await env.post<{ review: { status: string } }>('/internal/sync/choose', {
      choices: [{ recordId: asked.json.review.records[0]!.id, optionId: 'theirs' }],
    });
    expect(chosen.json.review.status).toBe('ready_for_review');
    expect(await fs.readFile(index, 'utf8')).toContain('<h1>Line 1</h1>');
    expect(await fs.readFile(about, 'utf8')).toContain('About v1');
    expect(await fs.readFile(path.join(env.wsRepo, 'src/pages/contact.astro'), 'utf8')).toContain('Added meanwhile');
    expect(await git(env.wsRepo, 'show', 'HEAD:.github/workflows/ci.yml')).toBe('name: CI newer');
    expect(await git(env.wsRepo, 'status', '--porcelain')).toBe('');
  });

  it('undoing several commits at once: cancelling a conflict restores the draft, answering it makes an ordinary checkpoint', async () => {
    const { env, index, published, newer, revertInProgress } = await setupConflictingUndo();
    await fs.writeFile(path.join(env.wsRepo, 'src/pages/extra.astro'), '<p>Extra</p>\n');
    await git(env.wsRepo, 'add', '-A');
    await git(env.wsRepo, 'commit', '-m', 'extra page');
    const extra = await git(env.wsRepo, 'rev-parse', 'HEAD');
    expect(extra).not.toBe(newer);

    const first = await env.post<Asked>('/internal/git/revert-start', { shas: [extra, published] });
    expect(first.json.review.status).toBe('needs_choices');
    expect((await env.post('/internal/sync/undo')).status).toBe(200);
    expect(await revertInProgress()).toBe(false);
    expect(await git(env.wsRepo, 'rev-parse', 'HEAD')).toBe(extra);
    expect(await git(env.wsRepo, 'status', '--porcelain')).toBe('');
    expect(await fs.readFile(index, 'utf8')).toContain('<h1>Newer</h1>');

    const again = await env.post<Asked>('/internal/git/revert-start', { shas: [extra, published] });
    const chosen = await env.post<{ review: { status: string } }>('/internal/sync/choose', {
      choices: [{ recordId: again.json.review.records[0]!.id, optionId: 'theirs' }],
    });
    expect(chosen.json.review.status).toBe('ready_for_review');
    const body = await git(env.wsRepo, 'log', '-1', '--format=%B');
    expect(body).toMatch(/^halley-checkpoint: Undo published edit/);
    expect(body).toContain('Co-authored-by:');
    expect(body).not.toContain('# Conflicts');
    expect(await revertInProgress()).toBe(false);
  });

  it('purges stale pre-fix merge-review.json on runner startup when touchedUserFiles were upstream-only changes', async () => {
    const env = await setupEnv();
    await env.runner.shutdown();

    // User edits index.astro; upstream edits ci.yml and package.json
    await fs.writeFile(path.join(env.wsRepo, 'src/pages/index.astro'), '---\n---\n<h1>Mobile Draft</h1>\n');
    await git(env.wsRepo, 'add', '-A');
    await git(env.wsRepo, 'commit', '-m', 'user mobile draft');
    const preSyncSha = await git(env.wsRepo, 'rev-parse', 'HEAD');

    await fs.writeFile(path.join(env.upstream, '.github/workflows/ci.yml'), 'name: CI v2\n');
    await fs.writeFile(path.join(env.upstream, 'package.json'), '{"name":"site","version":"1.0.1"}\n');
    await git(env.upstream, 'add', '-A');
    await git(env.upstream, 'commit', '-m', 'ci: verify scripts');
    await git(env.upstream, 'push', 'origin', 'main');
    const newBaseSha = await git(env.upstream, 'rev-parse', 'HEAD');

    await git(env.wsRepo, 'fetch', 'origin', 'main');
    await git(env.wsRepo, 'merge', '--no-edit', 'origin/main');

    // Write a stale pre-PR-#54 merge-review.json listing upstream-only files as touchedUserFiles
    await fs.writeFile(
      path.join(env.stateDir, 'merge-review.json'),
      JSON.stringify({
        review: {
          mergeId: 'stale-1',
          kind: 'publish',
          status: 'ready_for_review',
          preSyncSha,
          prevBaseSha: env.initSha,
          newBaseSha,
          summary: 'Merged 1 live update into 2 files you edited — please review.',
          records: [],
          upstreamCommits: [{ sha: newBaseSha.slice(0, 7), subject: 'ci: verify scripts', author: 'Dev' }],
          touchedUserFiles: ['.github/workflows/ci.yml', 'package.json'],
        },
        packs: [],
      }),
    );

    // Boot a fresh runner on the upgraded code against the existing workspace + stateDir
    const port2 = await freePort();
    const rCfg2 = loadRunnerConfig({
      HALLEY_WORKSPACE_DIR: env.wsRepo,
      HALLEY_STATE_DIR: env.stateDir,
      HALLEY_SESSION_ID: 'sess-1',
      HALLEY_BASE_BRANCH: 'main',
      HALLEY_BASE_SHA: newBaseSha,
      HALLEY_WORKSPACE_TOKEN: 'tok-1',
      RUNNER_PORT: String(port2),
      RUNNER_BIND_HOST: '127.0.0.1',
    });
    const runner2 = await createRunner(rCfg2, {
      createPiRuntime: () => fakePi(),
      createAstroManager: () => fakeAstro(),
    });
    cleanups.push(() => runner2.shutdown());

    const revRes = await fetch(`http://127.0.0.1:${port2}/internal/review`);
    const revJson = (await revRes.json()) as { mergeReview: unknown };
    expect(revJson.mergeReview).toBeNull();
    await expect(fs.stat(path.join(env.stateDir, 'merge-review.json'))).rejects.toThrow();
  });
});
