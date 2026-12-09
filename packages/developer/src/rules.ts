/**
 * Instant rules: decide from a diff alone whether a change may go live on the improved version.
 * Pure (no I/O) so it can be unit-tested and reasoned about. This file defines the rules, so it is
 * itself inside a blocked path (`packages/developer/`): the developer cannot change them live.
 *
 * See docs/self-improvement.md ("Developer", items 3 and 4) and the plan, section 7.
 */
import type { ChangedFile, InstantRule } from '@halley/shared';

export interface FileContentChange {
  path: string;
  /** Content at the base; `null` when the file did not exist. */
  before: string | null;
  /** Content on the fix branch; `null` when the file was deleted. */
  after: string | null;
}

export interface RulesInput {
  /** Every changed path (`git diff --name-status -M base...head`). */
  files: readonly ChangedFile[];
  /** Before/after content of every changed `package.json`. */
  packageJsons?: readonly FileContentChange[];
  /** Before/after content of `pnpm-lock.yaml` when it changed. */
  lockfile?: FileContentChange | null;
}

export type RulesResult =
  | { lane: 'blocked'; rule: InstantRule; paths: string[] }
  | { lane: 'slow_lane'; reasons: SlowLaneReason[]; changedTests: string[] }
  | { lane: 'fast' };

export type SlowLaneReason = 'dependencies' | 'lockfile' | 'existing_tests';

const PI_SCOPE = '@earendil-works/';
export const LOCKFILE_PATH = 'pnpm-lock.yaml';

/** Path prefixes a live change must not touch, with the rule each belongs to. Order = precedence. */
const BLOCKED_PREFIXES: ReadonlyArray<{ rule: InstantRule; test: (p: string) => boolean }> = [
  { rule: 'control_plane', test: (p) => p.startsWith('packages/control-plane/') },
  { rule: 'developer', test: (p) => p.startsWith('packages/developer/') },
  { rule: 'ci', test: (p) => p.startsWith('.github/') },
  { rule: 'rules_definition', test: (p) => /^docs\/self-improvement[^/]*\.md$/.test(p) },
];

function normalize(p: string): string {
  return p.replace(/\\/g, '/').replace(/^\.\//, '');
}

export function isPackageJson(p: string): boolean {
  const n = normalize(p);
  return n === 'package.json' || n.endsWith('/package.json');
}

/** A path following the repository's test conventions. */
export function isTestPath(p: string): boolean {
  const n = normalize(p);
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(n)) return true;
  return /(^|\/)(tests?|__tests__|e2e)\//.test(n);
}

/** Dependency configuration other than package.json and the lockfile. */
function isDependencyConfig(p: string): boolean {
  const n = normalize(p);
  return n === 'pnpm-workspace.yaml' || n === '.npmrc' || n.endsWith('/.npmrc');
}

const DEP_FIELDS = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const;

/**
 * Every `@earendil-works/*` version a package.json pins, wherever it may appear: the dependency
 * fields, `overrides`/`resolutions`, and pnpm's `overrides`/`patchedDependencies`. Keys are
 * `<field>:<name>`. Unparsable JSON yields `null` (treated as a change).
 */
export function piVersionsOfPackageJson(content: string | null): Record<string, string> | null {
  if (content === null) return {};
  let json: unknown;
  try {
    json = JSON.parse(content) as unknown;
  } catch (err) {
    void err; // unparsable manifest: reported to the caller as "cannot tell", which blocks
    return null;
  }
  const out: Record<string, string> = {};
  if (!json || typeof json !== 'object') return out;
  const root = json as Record<string, unknown>;
  const collect = (field: string, value: unknown) => {
    if (!value || typeof value !== 'object') return;
    for (const [name, version] of Object.entries(value as Record<string, unknown>)) {
      if (name.includes(PI_SCOPE) || (typeof version === 'string' && version.includes(PI_SCOPE))) {
        out[`${field}:${name}`] = typeof version === 'string' ? version : JSON.stringify(version);
      }
    }
  };
  for (const f of DEP_FIELDS) collect(f, root[f]);
  collect('overrides', root.overrides);
  collect('resolutions', root.resolutions);
  const pnpm = root.pnpm;
  if (pnpm && typeof pnpm === 'object') {
    const p = pnpm as Record<string, unknown>;
    collect('pnpm.overrides', p.overrides);
    collect('pnpm.patchedDependencies', p.patchedDependencies);
    collect('pnpm.packageExtensions', p.packageExtensions);
  }
  return out;
}

function sameRecord(a: Record<string, string>, b: Record<string, string>): boolean {
  const ak = Object.keys(a).sort();
  const bk = Object.keys(b).sort();
  if (ak.length !== bk.length) return false;
  return ak.every((k, i) => k === bk[i] && a[k] === b[k]);
}

/**
 * The lockfile entries that concern `@earendil-works/*`: each line mentioning the scope together
 * with the more deeply indented lines below it (its specifier/version, resolution, dependencies).
 * Sorted, so reordering alone is not a change.
 */
export function piLockfileEntries(content: string | null): string[] {
  if (!content) return [];
  const lines = content.split(/\r?\n/);
  const indentOf = (line: string) => line.length - line.trimStart().length;
  const blocks: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (!line.includes(PI_SCOPE)) continue;
    const indent = indentOf(line);
    const block = [line.trim()];
    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j]!;
      if (next.trim() === '') break;
      if (indentOf(next) <= indent) break;
      block.push(next.trim());
    }
    blocks.push(block.join('\n'));
  }
  return blocks.sort();
}

export function piLockfileChanged(before: string | null, after: string | null): boolean {
  const a = piLockfileEntries(before);
  const b = piLockfileEntries(after);
  return a.length !== b.length || a.some((entry, i) => entry !== b[i]);
}

/** Paths of a change for path rules: the new path and, for renames and copies, the old one. */
function pathsOf(file: ChangedFile): string[] {
  const out = [normalize(file.path)];
  if (file.oldPath) out.push(normalize(file.oldPath));
  return out;
}

/** True when the change modifies, deletes, renames or retypes a file that existed at the base. */
function touchesExisting(file: ChangedFile): boolean {
  const s = file.status.charAt(0).toUpperCase();
  return s === 'M' || s === 'D' || s === 'R' || s === 'T';
}

/**
 * Classifies a diff.
 *
 * - `blocked`: touches control plane source, the developer's own code/prompts/rules, CI
 *   configuration or the definition of these rules, or changes an `@earendil-works/*` version in
 *   any package.json or in the lockfile. Never built.
 * - `slow_lane`: touches a package.json, the lockfile or other dependency configuration, or
 *   modifies/deletes an existing test. Checks run before it goes live.
 * - `fast`: everything else. Goes live first, checked after.
 */
export function classifyChange(input: RulesInput): RulesResult {
  const files = input.files;

  for (const { rule, test } of BLOCKED_PREFIXES) {
    const hits = new Set<string>();
    for (const f of files) for (const p of pathsOf(f)) if (test(p)) hits.add(p);
    if (hits.size > 0) return { lane: 'blocked', rule, paths: [...hits].sort() };
  }

  const piPaths = new Set<string>();
  for (const pj of input.packageJsons ?? []) {
    const before = piVersionsOfPackageJson(pj.before);
    const after = piVersionsOfPackageJson(pj.after);
    if (before === null || after === null || !sameRecord(before, after)) piPaths.add(normalize(pj.path));
  }
  if (input.lockfile && piLockfileChanged(input.lockfile.before, input.lockfile.after)) {
    piPaths.add(normalize(input.lockfile.path));
  }
  // A changed manifest or lockfile whose content was not supplied cannot be cleared.
  const supplied = new Set((input.packageJsons ?? []).map((p) => normalize(p.path)));
  for (const f of files) {
    for (const p of pathsOf(f)) {
      if (isPackageJson(p) && !supplied.has(p)) piPaths.add(p);
      if (p === LOCKFILE_PATH && !input.lockfile) piPaths.add(p);
    }
  }
  if (piPaths.size > 0) return { lane: 'blocked', rule: 'pi_versions', paths: [...piPaths].sort() };

  const reasons = new Set<SlowLaneReason>();
  const changedTests = new Set<string>();
  for (const f of files) {
    for (const p of pathsOf(f)) {
      if (isPackageJson(p) || isDependencyConfig(p)) reasons.add('dependencies');
      if (p === LOCKFILE_PATH) reasons.add('lockfile');
    }
    if (touchesExisting(f)) {
      const existing = normalize(f.oldPath ?? f.path);
      if (isTestPath(existing)) {
        reasons.add('existing_tests');
        changedTests.add(existing);
      }
    }
  }
  if (reasons.size > 0) {
    return { lane: 'slow_lane', reasons: [...reasons].sort(), changedTests: [...changedTests].sort() };
  }
  return { lane: 'fast' };
}

/** Parses `git diff --name-status -z` output (NUL separated; renames/copies carry two paths). */
export function parseNameStatusZ(raw: string): ChangedFile[] {
  const parts = raw.split('\0');
  const out: ChangedFile[] = [];
  let i = 0;
  while (i < parts.length) {
    const status = parts[i++];
    if (!status) continue;
    const letter = status.charAt(0);
    if (letter === 'R' || letter === 'C') {
      const oldPath = parts[i++];
      const newPath = parts[i++];
      if (oldPath !== undefined && newPath !== undefined) out.push({ status: letter, path: newPath, oldPath });
    } else {
      const p = parts[i++];
      if (p !== undefined) out.push({ status: letter, path: p });
    }
  }
  return out;
}
