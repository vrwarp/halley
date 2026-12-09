/**
 * Combined build and hand-over (docs/self-improvement.md, "Developer" items 5 and 7).
 *
 * A combined build is the base branch head merged with every enabled change branch, on
 * `halley-build/<id>`. It is put together inside `HALLEY_BUILDS_DIR/.work/<id>` (a worktree of the
 * developer's clone), installed and built there, then *renamed* to `HALLEY_BUILDS_DIR/<id>` (same
 * filesystem: instant, and pnpm's relative node_modules links keep working), smoke-tested from
 * that final location, and only then named in `current.json`.
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  BUILD_BRANCH_PREFIX,
  BUILD_META_FILE,
  CANARY_STATE_FILE,
  CanaryStateSchema,
  CURRENT_BUILD_FILE,
  CurrentBuildSchema,
  type CanaryState,
  type CurrentBuild,
  type EnabledBranch,
} from '@halley/shared';
import { toolEnv, type CommandSpec, type ProjectCommands, type SmokeSpec } from './commands.js';
import type { CodeRepo } from './git.js';
import { errCode, errMessage, ignore, ignoreExpected, logger } from './log.js';
import {
  freePort,
  killProcessGroup,
  pathExists,
  readJsonFile,
  run,
  sleep,
  tail,
  throwIfAborted,
  writeFileAtomic,
} from './proc.js';

export const WORK_DIR_NAME = '.work';
export const KEEP_NEWEST_BUILDS = 3;

export type BuildStep = 'merge' | 'install' | 'build' | 'smoke' | 'handover';

/** A build that could not be produced. `plainMessage` is fit to show to people. */
export class BuildError extends Error {
  constructor(
    readonly step: BuildStep,
    readonly plainMessage: string,
    readonly detail: string,
    readonly conflict?: { reports: number[] },
  ) {
    super(`${step}: ${detail}`);
    this.name = 'BuildError';
  }
}

export interface BuildContext {
  repo: CodeRepo;
  buildsDir: string;
  commands: ProjectCommands;
  /** Protocol version the built supervisor must report in its health answer. */
  expectedProtocol: number;
  onProgress?: (message: string) => void;
  now?: () => Date;
}

export interface BuildResult {
  buildId: string;
  commit: string;
  changes: string[];
  dir: string;
}

function reportNumberOf(b: EnabledBranch): number | undefined {
  if (b.reportNumber) return b.reportNumber;
  const m = b.branch.match(/^halley-fix\/(\d+)(?:-|$)/);
  return m ? Number(m[1]) : undefined;
}

function nameOf(b: EnabledBranch): string {
  const n = reportNumberOf(b);
  return n ? `Report ${n}` : 'one of the changes';
}

export function newBuildId(now: Date, commit: string): string {
  const stamp = now.toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  return `${stamp}-${commit.slice(0, 8)}`;
}

/** Runs one project command in `cwd`; resolves its outcome with the output tail. */
export async function runCommand(
  spec: CommandSpec,
  cwd: string,
  signal?: AbortSignal,
  extraEnv: Record<string, string> = {},
): Promise<{ ok: boolean; detail: string }> {
  const [file, ...args] = spec.cmd;
  const r = await run(file!, args, {
    cwd,
    env: toolEnv({ ...(spec.env ?? {}), ...extraEnv }),
    timeoutMs: spec.timeoutMs ?? 15 * 60_000,
    signal,
    maxOutputBytes: 512 * 1024,
  });
  throwIfAborted(signal);
  if (r.spawnError) return { ok: false, detail: `could not start ${file}: ${r.spawnError.message}` };
  if (r.timedOut) return { ok: false, detail: `${tail(r.output)}\n[timed out]` };
  return { ok: r.code === 0, detail: tail(r.output) };
}

/**
 * Smoke test: start the supervisor of a build on a spare port with a temporary data directory,
 * require its health endpoint to answer with the expected protocol version, then stop it.
 */
export async function smokeTest(
  buildDir: string,
  spec: SmokeSpec,
  expectedProtocol: number,
  signal?: AbortSignal,
): Promise<{ ok: boolean; detail: string }> {
  const entry = path.join(buildDir, spec.entry);
  if (!(await pathExists(entry))) return { ok: false, detail: `the build has no ${spec.entry}` };
  const port = await freePort();
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-smoke-'));
  const logs: string[] = [];
  const child = spawn(process.execPath, [entry], {
    cwd: buildDir,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: toolEnv({
      SUPERVISOR_PORT: String(port),
      SUPERVISOR_BIND_HOST: '127.0.0.1',
      WORKSPACES_DIR: dataDir,
      HALLEY_WARM_POOL_SIZE: '0',
      // Nothing may be reached from a smoke test; the supervisor only talks to it on demand.
      CONTROL_PLANE_INTERNAL_URL: 'http://127.0.0.1:9',
      ...(spec.env ?? {}),
    }),
  });
  const keep = (c: Buffer) => {
    logs.push(c.toString('utf8'));
    if (logs.length > 200) logs.shift();
  };
  child.stdout?.on('data', keep);
  child.stderr?.on('data', keep);
  let exited: string | null = null;
  child.on('error', (err) => {
    exited = `could not start: ${err.message}`;
  });
  child.on('exit', (code, sig) => {
    exited = `exited early (${sig ?? code})`;
  });
  const deadline = Date.now() + spec.timeoutMs;
  let outcome: { ok: boolean; detail: string } | null = null;
  try {
    while (!outcome) {
      if (signal?.aborted) break;
      if (exited) {
        outcome = { ok: false, detail: `the supervisor ${exited}\n${tail(logs.join(''), 2000)}` };
        break;
      }
      if (Date.now() > deadline) {
        outcome = { ok: false, detail: `no healthy answer within ${spec.timeoutMs} ms\n${tail(logs.join(''), 2000)}` };
        break;
      }
      try {
        const res = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(2_000) });
        if (res.ok) {
          const body = (await res.json()) as { ok?: boolean; protocolVersion?: number };
          if (body.ok && body.protocolVersion === expectedProtocol) {
            outcome = { ok: true, detail: `healthy, protocol ${expectedProtocol}` };
          } else {
            outcome = {
              ok: false,
              detail: `unexpected health answer (ok=${String(body.ok)}, protocol=${String(body.protocolVersion)}, expected ${expectedProtocol})`,
            };
          }
          break;
        }
      } catch (err) {
        ignoreExpected(err, 'smoke: supervisor not answering yet');
      }
      await sleep(150, signal);
    }
  } finally {
    if (child.exitCode === null && child.signalCode === null) {
      killProcessGroup(child, 'SIGTERM');
      const gone = new Promise<void>((resolve) => child.once('exit', () => resolve()));
      const forced = sleep(8_000).then(() => {
        if (child.exitCode === null && child.signalCode === null) killProcessGroup(child, 'SIGKILL');
      });
      await Promise.race([gone, forced]);
    }
    await fs.rm(dataDir, { recursive: true, force: true }).catch((e) => ignore(e, 'smoke: remove temp data dir'));
  }
  throwIfAborted(signal);
  return outcome ?? { ok: false, detail: 'cancelled' };
}

export async function readCurrentBuild(buildsDir: string): Promise<CurrentBuild | null> {
  const parsed = CurrentBuildSchema.safeParse(await readJsonFile(path.join(buildsDir, CURRENT_BUILD_FILE)));
  return parsed.success ? parsed.data : null;
}

export async function readCanaryState(buildsDir: string): Promise<CanaryState | null> {
  const parsed = CanaryStateSchema.safeParse(await readJsonFile(path.join(buildsDir, CANARY_STATE_FILE)));
  return parsed.success ? parsed.data : null;
}

/**
 * Which earlier change (or the base itself) `incoming` cannot be combined with. Uses
 * `git merge-tree`, which touches no working tree.
 */
async function findClash(
  repo: CodeRepo,
  baseHead: string,
  merged: ReadonlyArray<{ branch: EnabledBranch; sha: string }>,
  incomingSha: string,
): Promise<EnabledBranch | 'base' | null> {
  const clashes = async (a: string, b: string) => {
    const r = await repo.raw(repo.cloneDir, ['merge-tree', '--write-tree', '--no-messages', a, b]);
    return r.code === 1;
  };
  if (await clashes(baseHead, incomingSha)) return 'base';
  for (const m of merged) if (await clashes(m.sha, incomingSha)) return m.branch;
  return null;
}

/**
 * Produces a combined build of the base head and `branches` (in order) and hands it over.
 * Throws BuildError when it cannot; nothing is handed over then and `current.json` is untouched.
 */
export async function combinedBuild(
  ctx: BuildContext,
  branches: readonly EnabledBranch[],
  signal?: AbortSignal,
): Promise<BuildResult> {
  const { repo, buildsDir, commands } = ctx;
  const progress = ctx.onProgress ?? (() => undefined);
  const baseHead = await repo.baseHead();
  const createdAt = (ctx.now?.() ?? new Date());
  let buildId = newBuildId(createdAt, baseHead);
  // Two builds in the same second: never reuse the address of a build that may be running.
  for (let n = 2; await pathExists(path.join(buildsDir, buildId)); n++) buildId = `${newBuildId(createdAt, baseHead)}-${n}`;
  const buildBranch = `${BUILD_BRANCH_PREFIX}${buildId}`;
  const workDir = path.join(buildsDir, WORK_DIR_NAME, buildId);
  const finalDir = path.join(buildsDir, buildId);
  let handedOver = false;

  try {
    await repo.addWorktree(workDir, buildBranch, baseHead, signal);

    const merged: Array<{ branch: EnabledBranch; sha: string }> = [];
    for (const b of branches) {
      throwIfAborted(signal);
      // The control plane names the commit (a slow-lane change is built at its last checked one)
      const sha = b.sha ? await repo.revParse(b.sha) : await repo.resolveBranch(b.branch);
      if (!sha) {
        throw new BuildError(
          'merge',
          `The change for ${nameOf(b)} could not be found, so the improved version stays as it was.`,
          b.sha ? `commit ${b.sha} of ${b.branch} is not in the code repository` : `branch ${b.branch} does not exist`,
        );
      }
      const r = await repo.raw(workDir, ['merge', '--no-ff', '--no-edit', '-m', `Merge ${b.branch}`, sha], { signal });
      throwIfAborted(signal);
      if (r.code !== 0) {
        await repo.raw(workDir, ['merge', '--abort']);
        const clash = await findClash(repo, baseHead, merged, sha);
        const n = reportNumberOf(b);
        if (clash === 'base') {
          throw new BuildError(
            'merge',
            `The change for ${nameOf(b)} no longer fits the current version of Halley and needs to be redone.`,
            tail(r.output, 1500),
            { reports: n ? [n] : [] },
          );
        }
        const other = clash ? reportNumberOf(clash) : undefined;
        const reports = [other, n].filter((x): x is number => typeof x === 'number');
        const who = clash ? `${nameOf(clash)} and ${nameOf(b)}` : `${nameOf(b)} and the other changes that are switched on`;
        throw new BuildError(
          'merge',
          `The changes for ${who} alter the same part of Halley and cannot be switched on together. One of them has to be adjusted first.`,
          tail(r.output, 1500),
          { reports },
        );
      }
      merged.push({ branch: b, sha });
    }
    const commit = (await repo.revParse('HEAD', workDir)) ?? baseHead;

    progress('Installing packages for the new improved version');
    const install = await runCommand(commands.install, workDir, signal);
    if (!install.ok) {
      throw new BuildError(
        'install',
        'The improved version could not be put together from the current changes, so it stays as it was.',
        install.detail,
      );
    }
    progress('Building the new improved version');
    const build = await runCommand(commands.build, workDir, signal, commands.improvedBuildEnv);
    if (!build.ok) {
      throw new BuildError(
        'build',
        'The improved version could not be put together from the current changes, so it stays as it was.',
        build.detail,
      );
    }

    // Hand over, part 1: the worktree becomes a plain directory at its final address.
    const current: CurrentBuild = {
      buildId,
      commit,
      path: buildId,
      changes: branches.map((b) => b.changeId),
      createdAt: createdAt.toISOString(),
    };
    await fs.rm(path.join(workDir, '.git'), { force: true, recursive: true });
    await writeFileAtomic(path.join(workDir, BUILD_META_FILE), `${JSON.stringify(current, null, 2)}\n`);
    await fs.rename(workDir, finalDir);
    await repo.git(repo.cloneDir, ['worktree', 'prune']).catch((e) => ignore(e, 'build: worktree prune'));

    // Part 2: the trial run happens where the canary will run it from.
    progress('Trying out the new improved version');
    const smoke = await smokeTest(finalDir, commands.smoke, ctx.expectedProtocol, signal);
    if (!smoke.ok) {
      throw new BuildError(
        'smoke',
        'The new improved version did not start properly in a trial run, so it was not put in place. The improved version stays as it was.',
        smoke.detail,
      );
    }
    throwIfAborted(signal);

    // Part 3: name it.
    await writeFileAtomic(path.join(buildsDir, CURRENT_BUILD_FILE), `${JSON.stringify(current, null, 2)}\n`);
    handedOver = true;
    logger.info('build: handed over', { buildId, commit, changes: current.changes });
    await pruneBuilds(buildsDir, repo).catch((e) => ignore(e, 'build: prune old builds'));
    return { buildId, commit, changes: current.changes, dir: finalDir };
  } finally {
    if (!handedOver) {
      await repo.removeWorktree(workDir).catch((e) => ignore(e, 'build: remove work dir'));
      await fs.rm(finalDir, { recursive: true, force: true }).catch((e) => ignore(e, 'build: remove rejected build'));
      await repo.deleteLocalBranch(buildBranch).catch((e) => ignore(e, 'build: delete build branch'));
    }
  }
}

interface BuildDirInfo {
  id: string;
  createdAt: number;
}

async function listBuildDirs(buildsDir: string): Promise<BuildDirInfo[]> {
  let entries: import('node:fs').Dirent[];
  try {
    entries = await fs.readdir(buildsDir, { withFileTypes: true });
  } catch (err) {
    if (errCode(err) === 'ENOENT') return [];
    throw err;
  }
  const out: BuildDirInfo[] = [];
  for (const e of entries) {
    if (!e.isDirectory() || e.name.startsWith('.')) continue;
    const dir = path.join(buildsDir, e.name);
    const meta = CurrentBuildSchema.safeParse(await readJsonFile(path.join(dir, BUILD_META_FILE)));
    // Only directories the developer handed over carry the meta file; anything else is left alone.
    if (!meta.success || meta.data.buildId !== e.name) continue;
    const t = Date.parse(meta.data.createdAt);
    out.push({ id: e.name, createdAt: Number.isFinite(t) ? t : (await fs.stat(dir)).mtimeMs });
  }
  return out.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
}

/** Which builds stay: the newest `keep`, plus `protectedIds`. Pure. */
export function selectBuildsToDelete(
  builds: ReadonlyArray<BuildDirInfo>,
  protectedIds: ReadonlySet<string>,
  keep = KEEP_NEWEST_BUILDS,
): string[] {
  const sorted = [...builds].sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1));
  return sorted.filter((b, i) => i >= keep && !protectedIds.has(b.id)).map((b) => b.id);
}

/**
 * Deletes old builds: keeps the newest three plus the one `current.json` names and whatever
 * `canary-state.json` says is running or last good. Also removes abandoned work directories and
 * the local build branches of deleted builds. Returns the deleted build ids.
 */
export async function pruneBuilds(buildsDir: string, repo?: CodeRepo, keep = KEEP_NEWEST_BUILDS): Promise<string[]> {
  const builds = await listBuildDirs(buildsDir);
  const protectedIds = new Set<string>();
  const current = await readCurrentBuild(buildsDir);
  if (current) protectedIds.add(current.buildId);
  const canary = await readCanaryState(buildsDir);
  if (canary) {
    protectedIds.add(canary.running);
    if (canary.lastGood) protectedIds.add(canary.lastGood);
    // what a rollback would return to
    for (const id of canary.goodHistory ?? []) if (!canary.failed.includes(id)) protectedIds.add(id);
  }
  const doomed = selectBuildsToDelete(builds, protectedIds, keep);
  for (const id of doomed) {
    await fs.rm(path.join(buildsDir, id), { recursive: true, force: true });
    logger.info('build: deleted old build', { buildId: id });
  }
  if (repo) {
    const kept = new Set(builds.map((b) => b.id).filter((id) => !doomed.includes(id)));
    const branches = await repo.listLocalBranches(BUILD_BRANCH_PREFIX.replace(/\/$/, '')).catch((e) => {
      ignore(e, 'build: list build branches');
      return [] as string[];
    });
    for (const branch of branches) {
      const id = branch.slice(BUILD_BRANCH_PREFIX.length);
      if (!kept.has(id)) await repo.deleteLocalBranch(branch);
    }
  }
  return doomed;
}

/** Removes every leftover work directory (called at startup and after a job; no build is in flight then). */
export async function removeWorkDirs(buildsDir: string, repo?: CodeRepo): Promise<void> {
  const workRoot = path.join(buildsDir, WORK_DIR_NAME);
  let names: string[];
  try {
    names = await fs.readdir(workRoot);
  } catch (err) {
    if (errCode(err) !== 'ENOENT') ignore(err, 'build: list work dirs', { workRoot });
    return;
  }
  for (const name of names) {
    await fs.rm(path.join(workRoot, name), { recursive: true, force: true }).catch((e) =>
      ignore(e, 'build: remove leftover work dir', { name, why: errMessage(e) }),
    );
  }
  if (repo) await repo.recover();
}
