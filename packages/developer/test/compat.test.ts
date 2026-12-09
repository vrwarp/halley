import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkCompatibility, evaluateCompat, readProtocolConstant, type CompatSide } from '../src/compat.js';
import { CodeRepo } from '../src/git.js';
import { git, makeFixtureRepo, tmpDir, type FixtureRepo } from './helpers.js';

const side = (over: Partial<CompatSide> = {}): CompatSide => ({
  protocols: { WORKSPACE_HOST_PROTOCOL_VERSION: '2', RUNNER_PROTOCOL_VERSION: '2' },
  piVersions: { 'packages/workspace-runner/package.json': { 'dependencies:@earendil-works/pi-ai': '1.6.0' } },
  lockfile: "'@earendil-works/pi-ai@1.6.0':\n  resolution: {integrity: a}\n",
  ...over,
});

describe('compatibility rule (pure)', () => {
  it('passes when nothing relevant differs', () => {
    expect(evaluateCompat({ changedPaths: ['packages/web/src/App.tsx', 'packages/control-plane/test/a.test.ts'], deployed: side(), head: side() })).toEqual({ ok: true });
  });

  it('freezes on control plane source', () => {
    const r = evaluateCompat({ changedPaths: ['packages/control-plane/src/db.ts'], deployed: side(), head: side() });
    expect(r).toMatchObject({ ok: false, reason: 'control_plane_changed' });
    expect(!r.ok && r.message).not.toMatch(/control plane|protocol|commit/i);
  });

  it('freezes on either protocol number, or when one cannot be read', () => {
    for (const protocols of [
      { WORKSPACE_HOST_PROTOCOL_VERSION: '3', RUNNER_PROTOCOL_VERSION: '2' },
      { WORKSPACE_HOST_PROTOCOL_VERSION: '2', RUNNER_PROTOCOL_VERSION: '3' },
      { WORKSPACE_HOST_PROTOCOL_VERSION: '2', RUNNER_PROTOCOL_VERSION: null },
    ]) {
      expect(evaluateCompat({ changedPaths: [], deployed: side(), head: side({ protocols }) })).toMatchObject({
        ok: false,
        reason: 'protocol_changed',
      });
    }
  });

  it('freezes on Pi versions in a manifest or in the lockfile', () => {
    expect(
      evaluateCompat({
        changedPaths: [],
        deployed: side(),
        head: side({ piVersions: { 'packages/workspace-runner/package.json': { 'dependencies:@earendil-works/pi-ai': '1.7.0' } } }),
      }),
    ).toMatchObject({ ok: false, reason: 'pi_versions_changed' });
    expect(
      evaluateCompat({ changedPaths: [], deployed: side(), head: side({ lockfile: "'@earendil-works/pi-ai@1.6.0':\n  resolution: {integrity: b}\n" }) }),
    ).toMatchObject({ ok: false, reason: 'pi_versions_changed' });
  });

  it('reads protocol constants from source', () => {
    expect(readProtocolConstant('export const WORKSPACE_HOST_PROTOCOL_VERSION = 2;\n', 'WORKSPACE_HOST_PROTOCOL_VERSION')).toBe('2');
    expect(readProtocolConstant('export const RUNNER_PROTOCOL_VERSION: number = 12;', 'RUNNER_PROTOCOL_VERSION')).toBe('12');
    expect(readProtocolConstant('export const OTHER = 2;', 'RUNNER_PROTOCOL_VERSION')).toBeNull();
    expect(readProtocolConstant(null, 'RUNNER_PROTOCOL_VERSION')).toBeNull();
  });
});

describe('compatibility rule (git repository)', () => {
  let root: string;
  let fixture: FixtureRepo;
  let repo: CodeRepo;

  beforeAll(async () => {
    root = tmpDir('compat');
    fixture = makeFixtureRepo(root);
    repo = new CodeRepo({ cloneDir: path.join(root, 'clone'), remoteUrl: fixture.bare, baseBranch: 'main' });
    await repo.ensureClone();
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  const check = async (deployed: string | undefined) => {
    await repo.fetch();
    return checkCompatibility(repo, deployed, await repo.baseHead());
  };

  it('passes for the same commit and for unrelated changes', async () => {
    expect(await check(fixture.initial)).toEqual({ ok: true });
    fixture.commitToMain({ 'packages/web/src/index.html': '<!doctype html><base href="%BASE%"><title>two</title>\n', 'packages/control-plane/README.md': 'x\n' }, 'Unrelated');
    expect(await check(fixture.initial)).toEqual({ ok: true });
  });

  it('freezes without a known deployed commit', async () => {
    expect(await check(undefined)).toMatchObject({ ok: false, reason: 'unknown_deployed_commit' });
    expect(await check('0123456789abcdef0123456789abcdef01234567')).toMatchObject({ ok: false, reason: 'unknown_deployed_commit' });
  });

  it('freezes on each kind of change, and thaws when production catches up', async () => {
    const start = git(fixture.work, 'rev-parse', 'HEAD');
    const afterRunner = fixture.commitToMain({ 'packages/workspace-runner/src/runner-protocol.ts': 'export const RUNNER_PROTOCOL_VERSION = 3;\n' }, 'Runner protocol');
    expect(await check(start)).toMatchObject({ ok: false, reason: 'protocol_changed' });
    expect(await check(afterRunner)).toEqual({ ok: true });

    const afterHost = fixture.commitToMain({ 'packages/shared/src/protocol.ts': 'export const WORKSPACE_HOST_PROTOCOL_VERSION = 3;\n' }, 'Host protocol');
    expect(await check(afterRunner)).toMatchObject({ ok: false, reason: 'protocol_changed' });

    const afterPi = fixture.commitToMain(
      { 'package.json': JSON.stringify({ name: 'fixture-monorepo', private: true, type: 'module', dependencies: { '@earendil-works/pi-durable': '1.7.0' } }) },
      'Pi version',
    );
    expect(await check(afterHost)).toMatchObject({ ok: false, reason: 'pi_versions_changed' });

    const afterLock = fixture.commitToMain({ 'pnpm-lock.yaml': "lockfileVersion: '9.0'\n\nimporters:\n\n  .:\n    dependencies:\n      '@earendil-works/pi-durable':\n        specifier: 1.7.0\n        version: 1.7.0\n" }, 'Lockfile');
    expect(await check(afterPi)).toMatchObject({ ok: false, reason: 'pi_versions_changed' });

    fixture.commitToMain({ 'packages/control-plane/src/index.js': "export const controlPlane = 'v9';\n" }, 'Control plane');
    expect(await check(afterLock)).toMatchObject({ ok: false, reason: 'control_plane_changed' });
    expect(await check(git(fixture.work, 'rev-parse', 'HEAD'))).toEqual({ ok: true });
  });
});
