/**
 * Background checks of one change, run in its fix worktree: install, build, typecheck, unit tests
 * and, only when enabled, the browser tests. Steps run in order and stop at the first failure.
 * A failed browser run is repeated once before it counts (the suite is sensitive to load; plan
 * section 16).
 */
import type { CheckStep } from '@halley/shared';
import { runCommand } from './build.js';
import type { ProjectCommands } from './commands.js';

export interface ChecksOptions {
  cwd: string;
  commands: ProjectCommands;
  runE2e: boolean;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
  /** Characters of output kept per step. */
  detailChars?: number;
}

export interface ChecksResult {
  passed: boolean;
  steps: CheckStep[];
}

const STEP_LABELS: Record<string, string> = {
  install: 'Installing packages',
  build: 'Building',
  typecheck: 'Checking types',
  test: 'Running the tests',
  e2e: 'Running the browser tests',
};

function cap(detail: string, max: number): string {
  return detail.length > max ? `[...]\n${detail.slice(detail.length - max)}` : detail;
}

export async function runChecks(opts: ChecksOptions): Promise<ChecksResult> {
  const { commands, cwd, signal } = opts;
  const max = opts.detailChars ?? 4000;
  const plan: Array<{ name: keyof typeof STEP_LABELS & string; retries: number }> = [
    { name: 'install', retries: 0 },
    { name: 'build', retries: 0 },
    { name: 'typecheck', retries: 0 },
    { name: 'test', retries: 0 },
  ];
  if (opts.runE2e) plan.push({ name: 'e2e', retries: 1 });

  const steps: CheckStep[] = [];
  for (const { name, retries } of plan) {
    opts.onProgress?.(STEP_LABELS[name] ?? name);
    const spec = commands[name as 'install' | 'build' | 'typecheck' | 'test' | 'e2e'];
    let result = await runCommand(spec, cwd, signal);
    for (let attempt = 0; !result.ok && attempt < retries; attempt++) {
      const first = result.detail;
      result = await runCommand(spec, cwd, signal);
      result = {
        ok: result.ok,
        detail: result.ok
          ? `Passed on the second run. The first run failed:\n${first}`
          : `Failed twice. Second run:\n${result.detail}`,
      };
    }
    steps.push({ name, ok: result.ok, detail: cap(result.detail, max) });
    if (!result.ok) return { passed: false, steps };
  }
  return { passed: true, steps };
}
