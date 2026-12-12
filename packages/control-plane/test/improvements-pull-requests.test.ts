import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { GitHubService } from '../src/github/client.js';
import { CodeMirror } from '../src/improvements/code-mirror.js';
import { PullRequestService } from '../src/improvements/pull-requests.js';
import { ImprovementsStore } from '../src/improvements/store.js';
import { FakeClock } from './helpers/fake-clock.js';
import { FakeCodeHost, improvementsConfig } from './helpers/improvements-fixture.js';
import { cleanupTestDbs, makeTestDb } from './helpers/safety-fixtures.js';

afterEach(cleanupTestDbs);

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.com',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.com',
  GIT_CONFIG_GLOBAL: '/dev/null',
};
const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-c', 'safe.directory=*', ...args], { cwd, env: GIT_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

const PRIVATE = 'the funeral of Margarethe Oppenheimer next Thursday at eleven';

/** A local code repository, its mirror, and a working copy that pushes into the mirror as the developer would. */
async function setup(over: Parameters<typeof improvementsConfig>[1] = {}) {
  const clock = new FakeClock();
  const { db, dir } = makeTestDb(clock);
  const origin = path.join(dir, 'origin');
  fs.mkdirSync(origin);
  git(origin, 'init', '-q', '-b', 'main');
  fs.writeFileSync(path.join(origin, 'save.ts'), 'export const save = () => {};\n');
  git(origin, 'add', '.');
  git(origin, 'commit', '-q', '-m', 'base');
  const config = improvementsConfig(dir, { devLocalCodeRepo: origin, ...over });
  let n = 0;
  const store = new ImprovementsStore(db, clock, () => `id-${++n}`);
  const github = { getAccessToken: async () => 'token' } as Pick<GitHubService, 'getAccessToken'>;
  const mirror = new CodeMirror(config, github, { clock });
  await mirror.ensure();
  const host = new FakeCodeHost();
  const prs = new PullRequestService({ config, db, store, mirror, host });
  const work = path.join(dir, 'work');
  git(dir, 'clone', '-q', mirror.dir, work);

  /** Commits `content` on a branch of the working copy and pushes it into the mirror. */
  const pushBranch = (branch: string, file: string, content: string) => {
    git(work, 'checkout', '-q', '-B', branch, 'origin/main');
    fs.writeFileSync(path.join(work, file), content);
    git(work, 'add', '.');
    git(work, 'commit', '-q', '-m', `change on ${branch}`);
    git(work, 'push', '-q', '--force', 'origin', `HEAD:refs/heads/${branch}`);
    return git(work, 'rev-parse', 'HEAD');
  };

  const makeChange = (title: string, branch: string, sha: string) => {
    db.upsertUser({ email: 'greta@example.com', name: 'Greta Holm', picture: null });
    const report = store.createReport({ kind: 'bug', title, body: `When I paste ${PRIVATE} the save button does nothing.`, reporterEmail: 'greta@example.com' });
    const change = store.updateChange(store.ensureChange(report.id).id, {
      branch,
      head_sha: sha,
      summary: 'Make the save button work again.',
      problem: 'Saving did nothing.',
      files_json: JSON.stringify([{ path: 'save.ts', status: 'M' }]),
      state: 'live',
      live_at: store.nowIso(),
    });
    return { report, change };
  };

  return { clock, db, dir, config, store, mirror, host, prs, work, pushBranch, makeChange };
}

describe('code mirror', () => {
  it("takes the developer's branches and refuses every other push", async () => {
    const t = await setup();
    const sha = t.pushBranch('halley-fix/1', 'save.ts', 'export const save = () => 1;\n');
    expect(await t.mirror.branchHead('halley-fix/1')).toBe(sha);
    t.pushBranch('halley-build/abc', 'save.ts', 'export const save = () => 2;\n');
    expect(await t.mirror.branchHead('halley-build/abc')).not.toBeNull();

    const before = await t.mirror.branchHead('main');
    for (const ref of ['refs/heads/main', 'refs/heads/halley/draft-1', 'refs/heads/other', 'refs/tags/v1']) {
      expect(() => git(t.work, 'push', '-q', '--force', 'origin', `HEAD:${ref}`), ref).toThrow(/only halley-fix\/\* and halley-build\/\* may be pushed/);
    }
    expect(await t.mirror.branchHead('main')).toBe(before);
    expect(await t.mirror.branchHead('other')).toBeNull();
  });

  it('reads the diff and size of a change, and what contains what', async () => {
    const t = await setup();
    const sha = t.pushBranch('halley-fix/1', 'save.ts', 'export const save = () => 1;\nexport const more = 2;\n');
    const base = (await t.mirror.branchHead('main'))!;
    expect(await t.mirror.diff(sha)).toContain('+export const more = 2;');
    expect(await t.mirror.stats(sha)).toEqual({ files: 1, additions: 2, deletions: 1 });
    expect(await t.mirror.contains(sha, base)).toBe(true);
    expect(await t.mirror.contains(base, sha)).toBe(false);
    expect(await t.mirror.contains(base, 'f'.repeat(40))).toBeNull();
  });

  it('pushes only developer branches onward, and nothing at all with a local code repository', async () => {
    const t = await setup();
    await expect(t.mirror.pushBranchToGitHub('main', 'a'.repeat(40))).rejects.toThrow(/not the developer's/);
    await expect(t.mirror.pushBranchToGitHub('halley-fix/../main', 'a'.repeat(40))).rejects.toThrow(/not the developer's/);
    expect(await t.mirror.pushBranchToGitHub('halley-fix/1', 'a'.repeat(40))).toBe('local');
    // A refresh keeps the developer's branches
    t.pushBranch('halley-fix/1', 'save.ts', 'x\n');
    await t.mirror.ensure({ force: true });
    expect(await t.mirror.branchHead('halley-fix/1')).not.toBeNull();
  });
});

describe('pull requests', () => {
  it('opens a draft pull request for a change, and updates the same one later', async () => {
    const t = await setup();
    const sha = t.pushBranch('halley-fix/1', 'save.ts', 'export const save = () => 1;\n');
    const { report, change } = t.makeChange('Save does nothing', 'halley-fix/1', sha);
    const outcome = await t.prs.publish(change, report);
    expect(outcome).toMatchObject({ status: 'published', prNumber: 1 });
    const stored = t.store.getChange(change.id)!;
    expect(stored).toMatchObject({ pr_number: 1, pr_draft: 1, pr_head_sha: sha });
    expect(JSON.parse(stored.stats_json!)).toEqual({ files: 1, additions: 1, deletions: 1 });
    const pr = t.host.prs.get(1)!;
    expect(pr.title).toBe('Report 1: Make the save button work again');
    expect(pr.body).toContain('### Existing tests modified or deleted\nNone.');
    expect(pr.body).toContain('Live since');
    // The report's own words never travel
    expect(pr.body).not.toContain('Margarethe');

    t.store.updateChange(change.id, { checks_json: JSON.stringify({ passed: true, headSha: sha, steps: [{ name: 'test', ok: true, detail: '' }] }) });
    expect(await t.prs.refresh(change.id)).toBe(true);
    expect(t.host.prs.get(1)!.body).toContain('**passed**');
    expect(await t.prs.markReady(change.id)).toBe(true);
    expect(t.store.getChange(change.id)!.pr_draft).toBe(0);
    expect(t.host.prs.get(1)!.draft).toBe(false);
  });

  it('sends nothing when the change carries the reporter\'s words, name or address', async () => {
    const t = await setup();
    const sha = t.pushBranch('halley-fix/1', 'save.test.ts', `const text = '${PRIVATE}';\n`);
    const { report, change } = t.makeChange('Save does nothing', 'halley-fix/1', sha);
    const outcome = await t.prs.publish(change, report);
    expect(outcome.status).toBe('private');
    if (outcome.status === 'private') expect(outcome.scan.findings[0]).toMatchObject({ kind: 'phrase' });
    expect(t.host.calls).toEqual([]);
    expect(t.store.getChange(change.id)!.pr_number).toBeNull();

    // A clean diff, but the summary names the reporter
    const clean = t.pushBranch('halley-fix/1', 'save.ts', 'export const save = () => 3;\n');
    const named = t.store.updateChange(change.id, { head_sha: clean, summary: 'Fix saving for Greta Holm.' });
    expect((await t.prs.publish(named, report)).status).toBe('private');
    const fine = t.store.updateChange(change.id, { summary: 'Fix saving.' });
    expect((await t.prs.publish(fine, report)).status).toBe('published');
    // Later text that would leak is held back and logged
    t.store.updateChange(change.id, { summary: 'Write to greta@example.com.' });
    expect(await t.prs.refresh(change.id)).toBe(false);
    expect(t.store.listAudit().map((a) => a.action)).toContain('pr.text_held');
  });

  it('does not publish a commit the mirror does not hold', async () => {
    const t = await setup();
    const { report, change } = t.makeChange('x', 'halley-fix/9', 'e'.repeat(40));
    expect(await t.prs.publish(change, report)).toMatchObject({ status: 'missing' });
    expect(t.host.calls).toEqual([]);
  });

  it('reconcile: merged, closed, changes requested (once, unless approved since), deployed', async () => {
    const t = await setup({ deployedCommit: '' });
    const shas = [1, 2, 3, 4].map((i) => t.pushBranch(`halley-fix/${i}`, `f${i}.ts`, `export const v = ${i};\n`));
    const made = shas.map((sha, i) => t.makeChange(`Report ${i + 1}`, `halley-fix/${i + 1}`, sha));
    for (const m of made) expect((await t.prs.publish(m.change, m.report)).status).toBe('published');
    expect(await t.prs.reconcile()).toEqual([]);

    Object.assign(t.host.prs.get(1)!, { merged: true, state: 'closed', mergeSha: shas[0] });
    Object.assign(t.host.prs.get(2)!, { state: 'closed' });
    t.host.reviews.set(3, [
      { id: 'r1', state: 'COMMENTED', body: 'hm', submittedAt: null },
      { id: 'r2', state: 'CHANGES_REQUESTED', body: 'Please rename it.', submittedAt: null },
    ]);
    t.host.reviews.set(4, [
      { id: 'r3', state: 'CHANGES_REQUESTED', body: 'No.', submittedAt: null },
      { id: 'r4', state: 'APPROVED', body: '', submittedAt: null },
    ]);
    expect(await t.prs.reconcile()).toEqual([
      { type: 'merged', changeId: made[0]!.change.id, mergeSha: shas[0] },
      { type: 'closed', changeId: made[1]!.change.id },
      { type: 'changes_requested', changeId: made[2]!.change.id, reviewId: 'r2', detail: 'Please rename it.' },
    ]);
    t.store.updateChange(made[2]!.change.id, { pr_review_seen: 'r2' });
    t.store.updateChange(made[1]!.change.id, { state: 'withdrawn' });
    t.store.updateChange(made[0]!.change.id, { state: 'released', merge_sha: shas[0]! });
    expect(await t.prs.reconcile()).toEqual([]);
    // One unreadable pull request does not stop the pass
    t.host.prs.delete(3);
    expect(await t.prs.reconcile()).toEqual([]);

    // Production now runs a commit that contains the merged change
    const deployed = new PullRequestService({ config: { ...t.config, deployedCommit: shas[0]! }, db: t.db, store: t.store, mirror: t.mirror, host: t.host });
    expect(await deployed.reconcile()).toEqual([{ type: 'deployed', changeId: made[0]!.change.id }]);
    const older = new PullRequestService({
      config: { ...t.config, deployedCommit: (await t.mirror.branchHead('main'))! },
      db: t.db,
      store: t.store,
      mirror: t.mirror,
      host: t.host,
    });
    expect(await older.reconcile()).toEqual([]);
  });

  it('offers a change upstream only when a main repository is set, and syncs a fork only on GitHub', async () => {
    const t = await setup();
    const sha = t.pushBranch('halley-fix/1', 'save.ts', 'export const save = () => 1;\n');
    const { report, change } = t.makeChange('Save does nothing', 'halley-fix/1', sha);
    expect(await t.prs.offerUpstream(change.id)).toEqual({ ok: false, reason: 'No main repository is set up for this Halley.' });
    expect(await t.prs.syncFork()).toBe('skipped');

    const forked = new PullRequestService({ config: { ...t.config, codeUpstreamRepo: 'vrwarp/halley' }, db: t.db, store: t.store, mirror: t.mirror, host: t.host });
    expect(await forked.offerUpstream(change.id)).toMatchObject({ ok: false });
    await forked.publish(change, report);
    expect(await forked.offerUpstream(change.id)).toEqual({ ok: true, url: 'https://github.test/upstream/pull/900' });
    expect(t.store.getChange(change.id)!.upstream_pr_url).toBe('https://github.test/upstream/pull/900');
    expect(t.host.calls).toContain('upstream:halley-fix/1');
  });
});
