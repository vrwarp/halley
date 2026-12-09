/**
 * Site checks for one exact commit of a draft, on the normal workspaces host
 * (docs/self-improvement-plan.md, section 5): whichever side the draft lives on, the checks that
 * decide whether it may be published run on production code.
 */
import type { SessionRecord } from './db.js';
import type { CommitVerification, WorkspaceDriver } from './drivers/workspace-driver.js';

const FULL_SHA_RE = /^[0-9a-f]{40}$/;

/**
 * 1. Makes sure `sha` is what the draft's branch points at in the control plane's mirror (asking
 *    the draft's own host to push it when it is not there yet).
 * 2. Has the normal host clone the branch into a throwaway workspace at that commit, install
 *    packages as for any draft, run the same checks as `/internal/verify`, and discard the workspace.
 *
 * Returns the checks' result (same shape as `/internal/verify`); a failed check is a result, not
 * an error. Throws when the commit cannot be put in the mirror or the checks could not be run.
 */
export async function verifyCommitOnNormal(
  driver: Pick<WorkspaceDriver, 'backupSessionBranch' | 'verifyCommit'>,
  session: SessionRecord,
  sha: string,
): Promise<CommitVerification> {
  if (!FULL_SHA_RE.test(sha)) {
    throw new Error(`Cannot check ${JSON.stringify(sha)}: expected a full commit id`);
  }
  if (!driver.backupSessionBranch || !driver.verifyCommit) {
    throw new Error('Checking an exact commit is not available with this workspaces driver');
  }
  await driver.backupSessionBranch(session, { sha });
  return driver.verifyCommit(session, sha);
}
