import { describe, expect, it } from 'vitest';
import {
  classifyChange,
  isTestPath,
  parseNameStatusZ,
  piLockfileChanged,
  piLockfileEntries,
  piVersionsOfPackageJson,
} from '../src/rules.js';

const M = (path: string) => ({ status: 'M', path });
const A = (path: string) => ({ status: 'A', path });
const D = (path: string) => ({ status: 'D', path });

const pkg = (deps: Record<string, string>, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ name: 'x', dependencies: deps, ...extra }, null, 2);

const LOCK = `lockfileVersion: '9.0'

importers:

  packages/workspace-runner:
    dependencies:
      '@earendil-works/pi-ai':
        specifier: 1.6.0
        version: 1.6.0
      hono:
        specifier: ^4.7.0
        version: 4.7.1

packages:

  '@earendil-works/pi-ai@1.6.0':
    resolution: {integrity: sha512-aaa}

  hono@4.7.1:
    resolution: {integrity: sha512-bbb}
`;

describe('instant rules', () => {
  it('lets an ordinary source change and a new test go live first', () => {
    expect(
      classifyChange({
        files: [M('packages/workspace-runner/src/pages.ts'), A('packages/workspace-runner/test/pages-new.test.ts'), M('docs/help/publish.md')],
      }),
    ).toEqual({ lane: 'fast' });
  });

  it.each([
    ['packages/control-plane/src/index.ts', 'control_plane'],
    ['packages/control-plane/package.json', 'control_plane'],
    ['packages/developer/src/rules.ts', 'developer'],
    ['packages/developer/prompts/developer.md', 'developer'],
    ['.github/workflows/ci.yml', 'ci'],
    ['docs/self-improvement.md', 'rules_definition'],
    ['docs/self-improvement-plan.md', 'rules_definition'],
  ])('blocks %s (%s)', (path, rule) => {
    const result = classifyChange({ files: [M('packages/web/src/App.tsx'), M(path)], packageJsons: [] });
    expect(result).toMatchObject({ lane: 'blocked', rule });
    expect(result.lane === 'blocked' && result.paths).toEqual([path]);
  });

  it('blocks a rename out of a blocked directory, and lists every blocked path', () => {
    const result = classifyChange({
      files: [
        { status: 'R', path: 'packages/web/src/moved.ts', oldPath: 'packages/control-plane/src/moved.ts' },
        D('packages/control-plane/src/gone.ts'),
      ],
    });
    expect(result).toEqual({
      lane: 'blocked',
      rule: 'control_plane',
      paths: ['packages/control-plane/src/gone.ts', 'packages/control-plane/src/moved.ts'],
    });
  });

  it('does not block look-alike paths', () => {
    expect(classifyChange({ files: [M('packages/control-plane-notes.md'), M('docs/self-improvement/extra.md'), M('docs/github.md')] })).toEqual({
      lane: 'fast',
    });
  });

  it('blocks a changed @earendil-works version in any package.json', () => {
    const before = pkg({ '@earendil-works/pi-ai': '1.6.0', hono: '^4.7.0' });
    for (const after of [
      pkg({ '@earendil-works/pi-ai': '1.7.0', hono: '^4.7.0' }),
      pkg({ hono: '^4.7.0' }),
      pkg({ '@earendil-works/pi-ai': '1.6.0', '@earendil-works/chord': '1.6.0', hono: '^4.7.0' }),
      pkg({ '@earendil-works/pi-ai': '1.6.0', hono: '^4.7.0' }, { pnpm: { overrides: { '@earendil-works/pi-ai': '1.5.0' } } }),
      pkg({ '@earendil-works/pi-ai': '1.6.0', hono: '^4.7.0' }, { pnpm: { patchedDependencies: { '@earendil-works/pi-ai@1.6.0': 'patches/x.patch' } } }),
      pkg({ '@earendil-works/pi-ai': '1.6.0', hono: '^4.7.0', alias: 'npm:@earendil-works/pi-ai@1.5.0' }),
      '{ not json',
    ]) {
      const result = classifyChange({
        files: [M('packages/workspace-runner/package.json')],
        packageJsons: [{ path: 'packages/workspace-runner/package.json', before, after }],
      });
      expect(result).toEqual({ lane: 'blocked', rule: 'pi_versions', paths: ['packages/workspace-runner/package.json'] });
    }
  });

  it('sends other dependency changes to the slow lane', () => {
    const before = pkg({ '@earendil-works/pi-ai': '1.6.0', hono: '^4.7.0' });
    const after = pkg({ '@earendil-works/pi-ai': '1.6.0', hono: '^4.8.0' });
    expect(
      classifyChange({
        files: [M('packages/workspace-runner/package.json'), M('pnpm-lock.yaml')],
        packageJsons: [{ path: 'packages/workspace-runner/package.json', before, after }],
        lockfile: { path: 'pnpm-lock.yaml', before: LOCK, after: LOCK.replace(/4\.7\.1/g, '4.8.0') },
      }),
    ).toEqual({ lane: 'slow_lane', reasons: ['dependencies', 'lockfile'], changedTests: [] });
  });

  it('blocks lockfile changes to the @earendil-works entries', () => {
    for (const after of [
      LOCK.replace('version: 1.6.0', 'version: 1.6.1'),
      LOCK.replace('sha512-aaa', 'sha512-zzz'),
      LOCK.replace("  '@earendil-works/pi-ai@1.6.0':\n    resolution: {integrity: sha512-aaa}\n", ''),
    ]) {
      expect(piLockfileChanged(LOCK, after)).toBe(true);
      expect(classifyChange({ files: [M('pnpm-lock.yaml')], lockfile: { path: 'pnpm-lock.yaml', before: LOCK, after } })).toEqual({
        lane: 'blocked',
        rule: 'pi_versions',
        paths: ['pnpm-lock.yaml'],
      });
    }
    expect(piLockfileEntries(LOCK)).toHaveLength(2);
  });

  it('refuses to clear a manifest or lockfile whose content was not supplied', () => {
    expect(classifyChange({ files: [M('packages/web/package.json')] })).toMatchObject({ lane: 'blocked', rule: 'pi_versions' });
    expect(classifyChange({ files: [M('pnpm-lock.yaml')] })).toMatchObject({ lane: 'blocked', rule: 'pi_versions' });
  });

  it('sends a modified or deleted existing test to the slow lane, but not a new one', () => {
    expect(classifyChange({ files: [M('packages/web/src/lib/app-route.test.ts')] })).toEqual({
      lane: 'slow_lane',
      reasons: ['existing_tests'],
      changedTests: ['packages/web/src/lib/app-route.test.ts'],
    });
    expect(classifyChange({ files: [D('tests/e2e-harness.ts'), M('packages/web/src/x.test.tsx')] })).toEqual({
      lane: 'slow_lane',
      reasons: ['existing_tests'],
      changedTests: ['packages/web/src/x.test.tsx', 'tests/e2e-harness.ts'],
    });
    expect(
      classifyChange({ files: [{ status: 'R', path: 'packages/web/src/b.test.ts', oldPath: 'packages/web/src/a.test.ts' }] }),
    ).toMatchObject({ lane: 'slow_lane', changedTests: ['packages/web/src/a.test.ts'] });
    expect(classifyChange({ files: [A('packages/web/src/new.test.ts'), A('tests/new-helper.ts')] })).toEqual({ lane: 'fast' });
  });

  it('knows the test conventions of the repository', () => {
    for (const p of ['a.test.ts', 'packages/web/src/x.test.tsx', 'tests/e2e.ts', 'packages/workspace-runner/test/fixtures/a.docx', 'scripts/tests/Setup.Tests.ps1']) {
      expect(isTestPath(p)).toBe(true);
    }
    for (const p of ['packages/web/src/latest.ts', 'packages/web/src/testing.ts', 'docs/tests.md', 'contest/a.ts']) {
      expect(isTestPath(p)).toBe(false);
    }
  });

  it('reads pins and name-status output', () => {
    expect(piVersionsOfPackageJson(pkg({ '@earendil-works/pi-ai': '1.6.0', zod: '3' }))).toEqual({
      'dependencies:@earendil-works/pi-ai': '1.6.0',
    });
    expect(piVersionsOfPackageJson(null)).toEqual({});
    expect(parseNameStatusZ('M\0a.ts\0R100\0old.ts\0new.ts\0D\0gone.ts\0')).toEqual([
      { status: 'M', path: 'a.ts' },
      { status: 'R', path: 'new.ts', oldPath: 'old.ts' },
      { status: 'D', path: 'gone.ts' },
    ]);
  });
});
