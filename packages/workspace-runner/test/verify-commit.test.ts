import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { createWorkspaceSupervisor } from '../src/supervisor.js';
import { VERIFY_COMMIT_DIR } from '../src/supervisor/verify-commit.js';

const exec = promisify(execFile);
const git = async (cwd: string, ...args: string[]) => (await exec('git', args, { cwd })).stdout.trim();
const cleanup: string[] = [];
afterEach(async () => {
  for (const d of cleanup.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

const supOpts = (workspacesDir: string) => ({
  workspacesDir,
  controlPlaneInternalUrl: path.join(workspacesDir, 'cp'),
  repo: 'test/site',
  baseBranch: 'main',
  modelId: 'haiku-latest',
  thinkingLevel: 'off' as const,
  gitBotName: 'Bot',
  gitBotEmail: 'bot@x.test',
  warmPoolSize: 0,
  maxActiveWorkspaces: 5,
  bindHost: '127.0.0.1',
  runnerEntry: '/nonexistent.js',
});

const BRANCH = 'halley/easter-abc123';

/**
 * A control plane mirror (a bare repository where the supervisor expects the internal git server)
 * holding `main` and one draft branch with three commits: good, broken, good again. The site's
 * one check passes when the home page does not say BROKEN, and records each run in `logFile`.
 */
async function setup() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-verify-commit-'));
  cleanup.push(root);
  const logFile = path.join(root, 'checks.log');
  const cpMirror = path.join(root, 'cp', 'internal', 'git', 'repo.git');
  await fs.mkdir(cpMirror, { recursive: true });
  await git(cpMirror, 'init', '-q', '--bare', '-b', 'main');

  const author = path.join(root, 'author');
  await fs.mkdir(path.join(author, 'src/pages'), { recursive: true });
  await git(author, 'init', '-q', '-b', 'main');
  await git(author, 'config', 'user.name', 'T');
  await git(author, 'config', 'user.email', 't@x.test');
  await fs.writeFile(
    path.join(author, '.halley.json'),
    JSON.stringify({
      checks: [
        {
          name: 'Home page check',
          command: `pwd >> ${JSON.stringify(logFile)}; cat src/pages/index.astro >> ${JSON.stringify(logFile)}; ! grep -q BROKEN src/pages/index.astro`,
        },
      ],
    }),
  );
  const commit = async (content: string, message: string) => {
    await fs.writeFile(path.join(author, 'src/pages/index.astro'), content);
    await git(author, 'add', '-A');
    await git(author, 'commit', '-qm', message);
    return git(author, 'rev-parse', 'HEAD');
  };
  const mainSha = await commit('<p>live</p>\n', 'init');
  await git(author, 'checkout', '-q', '-b', BRANCH);
  const good = await commit('<p>draft one</p>\n', 'halley-checkpoint: Update page /');
  const broken = await commit('<p>BROKEN</p>\n', 'halley-checkpoint: Update page /');
  const head = await commit('<p>draft three</p>\n', 'halley-checkpoint: Update page /');
  // A commit that exists nowhere in the mirror
  await git(author, 'checkout', '-q', 'main');
  const unrelated = await commit('<p>elsewhere</p>\n', 'not pushed');
  await git(author, 'push', '-q', cpMirror, `${mainSha}:refs/heads/main`, `${BRANCH}:refs/heads/${BRANCH}`);

  const sup = createWorkspaceSupervisor(supOpts(root));
  await sup.startupSweep;
  const verify = (body: Record<string, unknown>) =>
    sup.app.request('/api/verify-commit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  const throwawayDirs = async () =>
    fs.readdir(path.join(root, VERIFY_COMMIT_DIR)).catch(() => [] as string[]);
  const readLog = async () => fs.readFile(logFile, 'utf8').catch(() => '');
  return { root, sup, verify, throwawayDirs, readLog, mainSha, good, broken, head, unrelated };
}

interface VerifyBody {
  allPassed: boolean;
  results: Array<{ name: string; passed: boolean }>;
  headSha: string;
  error?: string;
}

describe('POST /api/verify-commit (site checks for an exact commit in a throwaway workspace)', () => {
  it('checks exactly the commit asked for, not the branch head, and discards the workspace', async () => {
    const t = await setup();
    const res = await t.verify({ branch: BRANCH, sha: t.good });
    expect(res.status).toBe(200);
    const body = (await res.json()) as VerifyBody;
    expect(body.allPassed).toBe(true);
    expect(body.headSha).toBe(t.good);
    // The repository's own check ran next to the built-in ones, as in /internal/verify
    expect(body.results.find((r) => r.name === 'Home page check')?.passed).toBe(true);
    expect(body.results.every((r) => r.passed)).toBe(true);

    const log = await t.readLog();
    // The check saw the files of that commit, inside the throwaway workspace
    expect(log).toContain('<p>draft one</p>');
    expect(log).not.toContain('draft three');
    expect(log).toContain(path.join(t.root, VERIFY_COMMIT_DIR));
    expect(await t.throwawayDirs()).toEqual([]);
    // No draft workspace was created for it
    expect(await fs.readdir(path.join(t.root, 'sessions')).catch(() => [])).toEqual([]);
  }, 30_000);

  it('a failing check is a 200 with the same result shape, and the workspace is still discarded', async () => {
    const t = await setup();
    const res = await t.verify({ branch: BRANCH, sha: t.broken });
    expect(res.status).toBe(200);
    const body = (await res.json()) as VerifyBody;
    expect(body.allPassed).toBe(false);
    expect(body.headSha).toBe(t.broken);
    expect(body.results.filter((r) => !r.passed).map((r) => r.name)).toEqual(['Home page check']);
    expect(await t.throwawayDirs()).toEqual([]);

    // The head of the branch passes again: nothing is remembered between runs
    const again = (await (await t.verify({ branch: BRANCH, sha: t.head })).json()) as VerifyBody;
    expect(again.allPassed).toBe(true);
    expect(again.headSha).toBe(t.head);
  }, 30_000);

  it('refuses a commit that is not on the branch, or a branch the mirror does not have', async () => {
    const t = await setup();
    const notOnBranch = await t.verify({ branch: BRANCH, sha: t.unrelated });
    expect(notOnBranch.status).toBe(409);
    expect(((await notOnBranch.json()) as VerifyBody).error).toMatch(/is not on branch halley\/easter-abc123/);

    const noBranch = await t.verify({ branch: 'halley/nope', sha: t.good });
    expect(noBranch.status).toBe(409);
    expect(((await noBranch.json()) as VerifyBody).error).toMatch(/not in the control plane's mirror/);

    expect(await t.readLog()).toBe('');
    expect(await t.throwawayDirs()).toEqual([]);
  }, 30_000);

  it('validates the request', async () => {
    const t = await setup();
    for (const body of [
      {},
      { branch: BRANCH },
      { branch: BRANCH, sha: 'abc1234' },
      { branch: 'main', sha: t.good },
      { branch: 'halley/../main', sha: t.good },
      { branch: '--upload-pack=evil', sha: t.good },
    ]) {
      expect((await t.verify(body)).status).toBe(400);
    }
    expect(await t.readLog()).toBe('');
  });

  it('waits its turn behind a running build instead of running next to it', async () => {
    const t = await setup();
    const acquired = await t.sup.app.request('/internal/build-lock/acquire', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'some-draft', priority: 'foreground' }),
    });
    expect(acquired.status).toBe(200);
    // The lock is granted over a stream of JSON lines; the first one carries the lease
    const reader = acquired.body!.getReader();
    let streamed = '';
    while (!streamed.includes('leaseId')) {
      const chunk = await reader.read();
      if (chunk.done) break;
      streamed += new TextDecoder().decode(chunk.value);
    }
    const leaseId = /"leaseId":"([^"]+)"/.exec(streamed)?.[1];
    expect(leaseId).toBeTruthy();

    let done = false;
    const pending = t.verify({ branch: BRANCH, sha: t.good }).then((res) => {
      done = true;
      return res;
    });
    // The throwaway workspace gets prepared, then the checks wait for the build lock
    const deadline = Date.now() + 10_000;
    while ((await t.throwawayDirs()).length === 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 10));
    }
    await new Promise((r) => setTimeout(r, 300));
    expect(done).toBe(false);
    expect(await t.readLog()).toBe('');

    const released = await t.sup.app.request('/internal/build-lock/release', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId: 'some-draft', leaseId }),
    });
    expect(released.status).toBe(200);
    await reader.cancel().catch(() => {});
    const res = await pending;
    expect(res.status).toBe(200);
    expect(((await res.json()) as VerifyBody).allPassed).toBe(true);
    expect(await t.throwawayDirs()).toEqual([]);
  }, 30_000);

  it('leftovers of an interrupted check are swept when the supervisor starts', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-verify-sweep-'));
    cleanup.push(root);
    const leftover = path.join(root, VERIFY_COMMIT_DIR, 'verify-old', 'workspace');
    await fs.mkdir(leftover, { recursive: true });
    await fs.writeFile(path.join(leftover, 'file.txt'), 'x');
    const sup = createWorkspaceSupervisor(supOpts(root));
    await sup.startupSweep;
    await expect(fs.access(path.join(root, VERIFY_COMMIT_DIR))).rejects.toThrow();
  });
});
