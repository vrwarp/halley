/**
 * The commands the developer runs inside a checkout of the code repository. The defaults are the
 * real ones for Halley; tests (and unusual installs) replace them through
 * `createDeveloperService({ commands })` or a JSON file named by `HALLEY_DEVELOPER_COMMANDS_FILE`.
 * They are never read from the repository being built, so a change cannot rewrite its own gate.
 */
import { z } from 'zod';
import { BUILD_SUPERVISOR_ENTRY, IMPROVED_WEB_BASE } from '@halley/shared';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonFile, run } from './proc.js';

const CommandSpecSchema = z.object({
  /** Program and arguments; no shell. */
  cmd: z.array(z.string()).min(1),
  env: z.record(z.string()).optional(),
  timeoutMs: z.number().int().positive().optional(),
});
export type CommandSpec = z.infer<typeof CommandSpecSchema>;

const SmokeSpecSchema = z.object({
  /** Supervisor entry point, relative to the build directory; started with this Node. */
  entry: z.string().min(1),
  env: z.record(z.string()).optional(),
  /** How long the supervisor has to answer its health endpoint. */
  timeoutMs: z.number().int().positive(),
});
export type SmokeSpec = z.infer<typeof SmokeSpecSchema>;

export const ProjectCommandsSchema = z.object({
  install: CommandSpecSchema,
  build: CommandSpecSchema,
  typecheck: CommandSpecSchema,
  test: CommandSpecSchema,
  e2e: CommandSpecSchema,
  /**
   * Runs chosen test files of one package: started in the package's directory (the nearest
   * `package.json` above the files), with the files' paths relative to it appended.
   */
  testFiles: CommandSpecSchema,
  /** Added to the build step's environment for a combined build (the improved web bundle's base path). */
  improvedBuildEnv: z.record(z.string()),
  smoke: SmokeSpecSchema,
});
export type ProjectCommands = z.infer<typeof ProjectCommandsSchema>;

export const DEFAULT_COMMANDS: ProjectCommands = {
  install: { cmd: ['pnpm', 'install', '--offline', '--frozen-lockfile'], timeoutMs: 10 * 60_000 },
  build: { cmd: ['pnpm', 'build'], timeoutMs: 15 * 60_000 },
  typecheck: { cmd: ['pnpm', 'typecheck'], timeoutMs: 15 * 60_000 },
  test: { cmd: ['pnpm', 'test'], timeoutMs: 30 * 60_000 },
  e2e: { cmd: ['pnpm', 'test:e2e'], timeoutMs: 30 * 60_000 },
  testFiles: { cmd: ['pnpm', 'exec', 'vitest', 'run'], timeoutMs: 10 * 60_000 },
  improvedBuildEnv: { HALLEY_WEB_BASE: IMPROVED_WEB_BASE },
  smoke: { entry: BUILD_SUPERVISOR_ENTRY, timeoutMs: 60_000 },
};

/** Defaults overlaid with the top-level keys of `overrides`. */
export function resolveCommands(overrides?: Partial<ProjectCommands>): ProjectCommands {
  return ProjectCommandsSchema.parse({ ...DEFAULT_COMMANDS, ...(overrides ?? {}) });
}

export async function loadCommandsFile(file: string | undefined): Promise<ProjectCommands> {
  if (!file) return DEFAULT_COMMANDS;
  const json = await readJsonFile(file);
  if (!json || typeof json !== 'object') {
    throw new Error(`HALLEY_DEVELOPER_COMMANDS_FILE (${file}) is missing or not a JSON object.`);
  }
  return resolveCommands(ProjectCommandsSchema.partial().parse(json));
}

/**
 * Extra variables every tool process gets, set once at start-up (`configureToolEnv`): the pnpm
 * store to install from and a marker naming the developer's data directory.
 */
let fixedToolEnv: Record<string, string> = {};

/** Sets the variables added to every tool environment. Replaces what was set before. */
export function configureToolEnv(vars: { pnpmStoreDir?: string; dataDir?: string }): void {
  fixedToolEnv = {
    // Without this pnpm picks a store per filesystem (`<mount point>/.pnpm-store` when the
    // checkout is not on the disk that holds HOME). The developer's worktrees and the builds
    // volume are on other disks than the image's warm store, so an offline install found an
    // empty store there and failed with ERR_PNPM_NO_OFFLINE_TARBALL.
    ...(vars.pnpmStoreDir ? { npm_config_store_dir: vars.pnpmStoreDir } : {}),
    // Lets an operator (and the tests' clean-up) tell which processes belong to this developer.
    ...(vars.dataDir ? { HALLEY_DEVELOPER_DATA_DIR: vars.dataDir } : {}),
  };
}

/** `pnpm store path` prints `<store-dir>/v10`; the setting wants the directory above. */
export function storeDirFromStorePath(storePath: string): string {
  const trimmed = storePath.trim().replace(/[\\/]+$/, '');
  return /^v\d+$/.test(path.basename(trimmed)) ? path.dirname(trimmed) : trimmed;
}

/**
 * The pnpm store the developer installs from: `HALLEY_DEVELOPER_PNPM_STORE`, or an explicit
 * pnpm setting already in the environment (then nothing is added), or the store this service's
 * own packages were installed from (the one the image, or the checkout, has warm). Empty when it
 * cannot be found; pnpm then uses its own default.
 */
export async function resolvePnpmStoreDir(env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const explicit = (env.HALLEY_DEVELOPER_PNPM_STORE || '').trim();
  if (explicit) return path.resolve(explicit);
  if (Object.keys(env).some((k) => k.toLowerCase() === 'npm_config_store_dir' && env[k])) return '';
  const ownDir = path.dirname(fileURLToPath(import.meta.url));
  const r = await run('pnpm', ['store', 'path'], { cwd: ownDir, env: { ...env, CI: '1' }, timeoutMs: 30_000 });
  const line = r.code === 0 ? (r.stdout.trim().split('\n').pop() ?? '').trim() : '';
  return line && path.isAbsolute(line) ? storeDirFromStorePath(line) : '';
}

const ENV_ALLOW = [
  'PATH',
  'HOME',
  'LANG',
  'LC_ALL',
  'TMPDIR',
  'TERM',
  'TZ',
  'PNPM_HOME',
  'COREPACK_HOME',
  'XDG_CACHE_HOME',
  'XDG_DATA_HOME',
  'XDG_CONFIG_HOME',
  'PLAYWRIGHT_BROWSERS_PATH',
  'NODE_EXTRA_CA_CERTS',
];
const ENV_ALLOW_PREFIXES = ['HALLEY_E2E_', 'npm_config_'];

/**
 * Environment for everything that runs repository code (installs, builds, tests, the agent's
 * shell, the smoke test): an allowlist of the developer's own environment. In particular the
 * developer token and control plane address are not passed on. `npm_config_offline` keeps package
 * managers from reaching the network; the store they install from is named explicitly (see
 * `configureToolEnv`), so an install works wherever the checkout lies.
 */
export function toolEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue;
    if (ENV_ALLOW.includes(k) || ENV_ALLOW_PREFIXES.some((p) => k.startsWith(p))) env[k] = v;
  }
  return { ...fixedToolEnv, ...env, CI: '1', npm_config_offline: 'true', ...extra };
}
