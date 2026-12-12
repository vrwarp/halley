/**
 * Test evidence for the pull request (plan section 7): the tests a change adds or alters are run
 * against the code without the change, where they must fail, and against the change, where they
 * must pass.
 *
 * "Without the change" is made in the fix worktree itself: every changed file that is not a test
 * is put back to its state at the merge base, the tests of the change stay. That reuses the
 * installed packages; the worktree is always returned to the change's commit afterwards.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import type { ChangedFile, CheckStep } from '@halley/shared';
import { runCommand } from './build.js';
import type { CommandSpec } from './commands.js';
import type { CodeRepo } from './git.js';
import { pathExists } from './proc.js';
import { isTestPath } from './rules.js';

/** Names the pull request text looks for (`evidenceSteps` in the control plane). */
export const EVIDENCE_WITHOUT_STEP = 'new tests fail without the change';
export const EVIDENCE_WITH_STEP = 'new tests pass with the change';

/** Browser suites are not unit tests of one package: they are left to the full checks. */
function isUnitTestOfAPackage(p: string): boolean {
  return isTestPath(p) && !/^(?:tests|e2e)\//.test(p) && !/(?:^|\/)e2e\//.test(p) && !/\.e2e\.test\./.test(p);
}

/**
 * Splits the files of a change into the tests the evidence run uses (added or modified, still
 * present) and everything else. Pure.
 */
export function planEvidence(files: readonly ChangedFile[]): { tests: string[]; others: ChangedFile[] } {
  const tests: string[] = [];
  const others: ChangedFile[] = [];
  for (const f of files) {
    const status = f.status.charAt(0);
    if (isUnitTestOfAPackage(f.path) && status !== 'D') tests.push(f.path);
    else if (!isTestPath(f.path)) others.push(f);
  }
  return { tests: tests.sort(), others };
}

/** The nearest directory above `file` (inside `root`) that holds a `package.json`. */
async function packageDirOf(root: string, file: string): Promise<string> {
  let dir = path.dirname(file);
  while (dir && dir !== '.' && dir !== '/') {
    if (await pathExists(path.join(root, dir, 'package.json'))) return dir;
    dir = path.dirname(dir);
  }
  return '';
}

async function groupByPackage(root: string, tests: readonly string[]): Promise<Map<string, string[]>> {
  const groups = new Map<string, string[]>();
  for (const t of tests) {
    const pkg = await packageDirOf(root, t);
    const rel = pkg ? path.posix.relative(pkg, t) : t;
    groups.set(pkg, [...(groups.get(pkg) ?? []), rel]);
  }
  return groups;
}

async function runGroups(
  root: string,
  groups: Map<string, string[]>,
  command: CommandSpec,
  signal: AbortSignal | undefined,
): Promise<Array<{ pkg: string; files: string[]; ok: boolean; detail: string }>> {
  const out: Array<{ pkg: string; files: string[]; ok: boolean; detail: string }> = [];
  for (const [pkg, files] of groups) {
    const r = await runCommand({ ...command, cmd: [...command.cmd, ...files] }, path.join(root, pkg), signal);
    out.push({ pkg, files, ok: r.ok, detail: r.detail });
  }
  return out;
}

function describe(runs: Array<{ pkg: string; files: string[]; ok: boolean; detail: string }>, wanted: boolean): string {
  const lines = runs.map((r) => `${r.pkg || '.'}: ${r.files.join(', ')} -> ${r.ok ? 'passed' : 'failed'}`);
  const surprising = runs.filter((r) => r.ok !== wanted);
  const tail = surprising.map((r) => `\n--- ${r.pkg || '.'} ---\n${r.detail.slice(-1500)}`).join('');
  return `${lines.join('\n')}${tail}`;
}

export interface EvidenceOptions {
  repo: CodeRepo;
  /** The fix worktree, at `head`, with packages installed. */
  dir: string;
  mergeBase: string;
  head: string;
  files: readonly ChangedFile[];
  command: CommandSpec;
  signal?: AbortSignal;
}

/**
 * Runs the evidence and returns its two steps, or nothing when the change has no test of its own
 * to run (or consists of tests only, so there is no "without").
 */
export async function runTestEvidence(opts: EvidenceOptions): Promise<CheckStep[]> {
  const { repo, dir, mergeBase, head, command, signal } = opts;
  const { tests, others } = planEvidence(opts.files);
  if (tests.length === 0 || others.length === 0) return [];
  const groups = await groupByPackage(dir, tests);

  let without: Awaited<ReturnType<typeof runGroups>>;
  try {
    for (const f of others) {
      const status = f.status.charAt(0);
      if (status === 'A' || status === 'C') {
        await fs.rm(path.join(dir, f.path), { force: true });
      } else if (status === 'R') {
        await fs.rm(path.join(dir, f.path), { force: true });
        if (f.oldPath) await repo.git(dir, ['checkout', mergeBase, '--', f.oldPath], { signal });
      } else {
        await repo.git(dir, ['checkout', mergeBase, '--', f.path], { signal });
      }
    }
    without = await runGroups(dir, groups, command, signal);
  } finally {
    // Back to the change's commit whatever happened; ignored files (packages, build output) stay
    await repo.git(dir, ['reset', '--hard', '--quiet', head]);
    await repo.git(dir, ['clean', '-fd', '--quiet']);
  }
  const withChange = await runGroups(dir, groups, command, signal);

  return [
    // Every group must fail without the change: a test that passes either way proves nothing
    { name: EVIDENCE_WITHOUT_STEP, ok: without.every((r) => !r.ok), detail: describe(without, false) },
    { name: EVIDENCE_WITH_STEP, ok: withChange.every((r) => r.ok), detail: describe(withChange, true) },
  ];
}
