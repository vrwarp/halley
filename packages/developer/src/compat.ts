/**
 * Compatibility rule (docs/self-improvement.md, "Developer" item 6; plan section 11).
 *
 * The canary's supervisor and runners talk to the production control plane. A build may be handed
 * over only if nothing between the commit production runs and the base head
 *   - touches `packages/control-plane/src`,
 *   - changes `WORKSPACE_HOST_PROTOCOL_VERSION` or `RUNNER_PROTOCOL_VERSION`,
 *   - changes an `@earendil-works/*` (Pi) version.
 * Otherwise the canary stays on its current build ("frozen") until production is updated.
 *
 * `evaluateCompat` is pure; `checkCompatibility` gathers its input from a git repository.
 */
import type { CodeRepo } from './git.js';
import { isPackageJson, LOCKFILE_PATH, piLockfileChanged, piVersionsOfPackageJson } from './rules.js';

export type CompatReason =
  | 'unknown_deployed_commit'
  | 'control_plane_changed'
  | 'protocol_changed'
  | 'pi_versions_changed';

export type CompatResult =
  | { ok: true }
  | { ok: false; reason: CompatReason; detail: string; message: string };

export const CONTROL_PLANE_SRC = 'packages/control-plane/src/';
export const PROTOCOL_CONSTANTS: ReadonlyArray<{ name: string; file: string }> = [
  { name: 'WORKSPACE_HOST_PROTOCOL_VERSION', file: 'packages/shared/src/protocol.ts' },
  { name: 'RUNNER_PROTOCOL_VERSION', file: 'packages/workspace-runner/src/runner-protocol.ts' },
];

export interface CompatSide {
  /** Protocol constant name -> value (`null` when it could not be read). */
  protocols: Record<string, string | null>;
  /** package.json path -> its `@earendil-works/*` pins (`null` when unparsable). */
  piVersions: Record<string, Record<string, string> | null>;
  lockfile: string | null;
}

export interface CompatInput {
  /** Paths that differ between the deployed commit and the base head. */
  changedPaths: readonly string[];
  deployed: CompatSide;
  head: CompatSide;
}

/** Plain-language reason shown to people when the improved version is frozen. */
const FROZEN_MESSAGE =
  'The improved version is waiting for the next update of Halley itself. ' +
  'Changes that are already there keep working; new ones will appear after the update.';

function frozen(reason: CompatReason, detail: string): CompatResult {
  return { ok: false, reason, detail, message: FROZEN_MESSAGE };
}

/** Reads `export const NAME = <number>` (or a quoted value) from TypeScript source. */
export function readProtocolConstant(source: string | null, name: string): string | null {
  if (!source) return null;
  const m = source.match(new RegExp(`\\b${name}\\s*(?::[^=]+)?=\\s*([^;\\n]+)`));
  return m ? m[1]!.trim() : null;
}

function flatten(side: CompatSide): string[] {
  const out: string[] = [];
  for (const [file, pins] of Object.entries(side.piVersions)) {
    if (pins === null) out.push(`${file}\0<unparsable>`);
    else for (const [k, v] of Object.entries(pins)) out.push(`${file}\0${k}\0${v}`);
  }
  return out.sort();
}

export function evaluateCompat(input: CompatInput): CompatResult {
  const cp = input.changedPaths.filter((p) => p.startsWith(CONTROL_PLANE_SRC));
  if (cp.length > 0) {
    return frozen('control_plane_changed', `control plane source changed: ${cp.slice(0, 5).join(', ')}`);
  }
  for (const { name } of PROTOCOL_CONSTANTS) {
    const a = input.deployed.protocols[name] ?? null;
    const b = input.head.protocols[name] ?? null;
    if (a === null || b === null || a !== b) {
      return frozen('protocol_changed', `${name}: ${a ?? 'unknown'} -> ${b ?? 'unknown'}`);
    }
  }
  const a = flatten(input.deployed);
  const b = flatten(input.head);
  if (a.length !== b.length || a.some((line, i) => line !== b[i])) {
    return frozen('pi_versions_changed', 'an @earendil-works/* version differs in a package.json');
  }
  if (piLockfileChanged(input.deployed.lockfile, input.head.lockfile)) {
    return frozen('pi_versions_changed', 'the lockfile entries for @earendil-works/* differ');
  }
  return { ok: true };
}

async function readSide(repo: CodeRepo, commit: string): Promise<CompatSide> {
  const protocols: Record<string, string | null> = {};
  for (const { name, file } of PROTOCOL_CONSTANTS) {
    protocols[name] = readProtocolConstant(await repo.show(commit, file), name);
  }
  const listing = await repo.git(repo.cloneDir, ['ls-tree', '-r', '--name-only', '-z', commit]);
  const piVersions: CompatSide['piVersions'] = {};
  for (const file of listing.split('\0')) {
    if (!file || !isPackageJson(file) || file.includes('node_modules/')) continue;
    const pins = piVersionsOfPackageJson(await repo.show(commit, file));
    if (pins === null || Object.keys(pins).length > 0) piVersions[file] = pins;
  }
  return { protocols, piVersions, lockfile: await repo.show(commit, LOCKFILE_PATH) };
}

/**
 * Applies the compatibility rule to the developer's clone. `deployedCommit` must be a commit the
 * clone has; an empty or unknown one freezes (it cannot be verified).
 */
export async function checkCompatibility(
  repo: CodeRepo,
  deployedCommit: string | undefined,
  baseHead: string,
): Promise<CompatResult> {
  const wanted = (deployedCommit || '').trim();
  if (!wanted) {
    return frozen('unknown_deployed_commit', 'no deployed commit was given (HALLEY_DEPLOYED_COMMIT)');
  }
  const deployed = await repo.revParse(wanted);
  if (!deployed) {
    return frozen('unknown_deployed_commit', `deployed commit ${wanted.slice(0, 12)} is not in the code repository`);
  }
  if (deployed === baseHead) return { ok: true };
  const diff = await repo.git(repo.cloneDir, ['diff', '--name-only', '-z', '--no-renames', deployed, baseHead]);
  return evaluateCompat({
    changedPaths: diff.split('\0').filter(Boolean),
    deployed: await readSide(repo, deployed),
    head: await readSide(repo, baseHead),
  });
}
