import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BuildError, combinedBuild, newBuildId, pruneBuilds, selectBuildsToDelete, smokeTest } from '../src/build.js';
import { CodeRepo } from '../src/git.js';
import { FIXTURE_COMMANDS, FIXTURE_PROTOCOL, makeFixtureRepo, tmpDir, writeFiles, type FixtureRepo } from './helpers.js';

function fakeBuild(buildsDir: string, id: string, createdAt: string): void {
  writeFiles(path.join(buildsDir, id), {
    'halley-build.json': JSON.stringify({ buildId: id, commit: 'c', path: id, changes: [], createdAt }),
    'packages/web/dist/index.html': 'x',
  });
}

describe('hand-over pruning', () => {
  it('selects everything past the newest three, except protected builds', () => {
    const builds = ['a', 'b', 'c', 'd', 'e', 'f'].map((id, i) => ({ id, createdAt: 1000 + i }));
    expect(selectBuildsToDelete(builds, new Set())).toEqual(['c', 'b', 'a']);
    expect(selectBuildsToDelete(builds, new Set(['a', 'c']))).toEqual(['b']);
    expect(selectBuildsToDelete(builds.slice(0, 3), new Set())).toEqual([]);
  });

  it('keeps the newest three plus current, running and last good; leaves foreign directories alone', async () => {
    const buildsDir = tmpDir('prune');
    try {
      for (let i = 1; i <= 7; i++) fakeBuild(buildsDir, `b${i}`, `2026-01-0${i}T00:00:00.000Z`);
      fs.mkdirSync(path.join(buildsDir, 'not-a-build'));
      fs.mkdirSync(path.join(buildsDir, '.work', 'half'), { recursive: true });
      fs.writeFileSync(path.join(buildsDir, 'current.json'), JSON.stringify({ buildId: 'b7', commit: 'c', path: 'b7', changes: [], createdAt: '2026-01-07T00:00:00.000Z' }));
      fs.writeFileSync(path.join(buildsDir, 'canary-state.json'), JSON.stringify({ running: 'b3', lastGood: 'b1', failed: ['b4'], since: '2026-01-07T00:00:00.000Z' }));
      const deleted = await pruneBuilds(buildsDir);
      expect(deleted.sort()).toEqual(['b2', 'b4']);
      expect(fs.readdirSync(buildsDir).sort()).toEqual(['.work', 'b1', 'b3', 'b5', 'b6', 'b7', 'canary-state.json', 'current.json', 'not-a-build']);
    } finally {
      fs.rmSync(buildsDir, { recursive: true, force: true });
    }
  });

  it('makes sortable, branch-safe build ids', () => {
    expect(newBuildId(new Date('2026-12-09T10:15:00.123Z'), 'abcdef0123456789')).toBe('20261209T101500Z-abcdef01');
  });
});

describe('combined build', () => {
  let root: string;
  let fixture: FixtureRepo;
  let repo: CodeRepo;
  let buildsDir: string;

  beforeAll(async () => {
    root = tmpDir('build');
    fixture = makeFixtureRepo(root);
    repo = new CodeRepo({ cloneDir: path.join(root, 'clone'), remoteUrl: fixture.bare, baseBranch: 'main' });
    buildsDir = path.join(root, 'builds');
    await repo.ensureClone();
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  const ctx = () => ({ repo, buildsDir, commands: FIXTURE_COMMANDS, expectedProtocol: FIXTURE_PROTOCOL });
  const current = () => (fs.existsSync(path.join(buildsDir, 'current.json')) ? fs.readFileSync(path.join(buildsDir, 'current.json'), 'utf8') : null);

  it('hands over a build of the base alone, runnable from its final location', async () => {
    const result = await combinedBuild(ctx(), []);
    expect(result.dir).toBe(path.join(buildsDir, result.buildId));
    expect(JSON.parse(current()!)).toMatchObject({ buildId: result.buildId, path: result.buildId, commit: fixture.initial, changes: [] });
    expect(JSON.parse(fs.readFileSync(path.join(result.dir, 'halley-build.json'), 'utf8')).buildId).toBe(result.buildId);
    // the smoke test passes again from where the canary will start it
    expect(await smokeTest(result.dir, FIXTURE_COMMANDS.smoke, FIXTURE_PROTOCOL)).toMatchObject({ ok: true });
    expect(await repo.listLocalBranches('halley-build')).toEqual([`halley-build/${result.buildId}`]);
  });

  it('does not hand over a build whose supervisor reports another protocol, or does not start', async () => {
    const before = current();
    await expect(combinedBuild({ ...ctx(), expectedProtocol: 99 }, [])).rejects.toMatchObject({ name: 'BuildError', step: 'smoke' });
    await expect(
      combinedBuild({ ...ctx(), commands: { ...FIXTURE_COMMANDS, smoke: { entry: 'packages/workspace-runner/dist/missing.js', timeoutMs: 2_000 } } }, []),
    ).rejects.toMatchObject({ step: 'smoke' });
    expect(current()).toBe(before);
    const left = fs.readdirSync(buildsDir).filter((n) => !n.startsWith('.') && !n.endsWith('.json'));
    expect(left).toHaveLength(1);
    expect(fs.readdirSync(path.join(buildsDir, '.work'))).toEqual([]);
    expect(await repo.listLocalBranches('halley-build')).toHaveLength(1);
  });

  it('reports a failing build step with a plain message and its output', async () => {
    const before = current();
    fixture.commitToMain({ 'packages/web/src/BROKEN': 'x' }, 'Break the build');
    await repo.fetch();
    const err = await combinedBuild(ctx(), []).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(BuildError);
    expect((err as BuildError).step).toBe('build');
    expect((err as BuildError).detail).toContain('web build broke');
    expect((err as BuildError).plainMessage).toMatch(/stays as it was/);
    expect(current()).toBe(before);
  });

  it('fails for a branch that does not exist', async () => {
    await expect(combinedBuild(ctx(), [{ changeId: 'c1', branch: 'halley-fix/1-bug' }])).rejects.toMatchObject({ step: 'merge' });
  });
});
