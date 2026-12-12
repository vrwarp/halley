import { afterEach, describe, expect, it } from 'vitest';
import type { FetchFn } from '../src/clock.js';
import { loadConfig } from '../src/config.js';
import type { SessionRecord } from '../src/db.js';
import { RoutingWorkspaceDriver } from '../src/drivers/routing-driver.js';
import type { CommitVerification, WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { WorkspaceHostDriver } from '../src/drivers/workspace-host-driver.js';
import { verifyCommitOnNormal } from '../src/verify-commit.js';
import { FakeClock } from './helpers/fake-clock.js';
import { cleanupTestDbs, makeTestDb, makeTestSession } from './helpers/safety-fixtures.js';

afterEach(cleanupTestDbs);

const SHA = '0123456789abcdef0123456789abcdef01234567';
const PASSED: CommitVerification = {
  allPassed: true,
  results: [{ name: 'astro build', passed: true, durationMs: 1200 }] as CommitVerification['results'],
  headSha: SHA,
};

describe('verifyCommitOnNormal', () => {
  it('puts the commit in the mirror first, then has it checked, and returns the checks result', async () => {
    const order: string[] = [];
    const session = { id: 's1', working_branch: 'halley/easter-abc123' } as SessionRecord;
    const result = await verifyCommitOnNormal(
      {
        backupSessionBranch: async (s, opts) => {
          order.push(`backup ${s.id} ${opts?.sha}`);
        },
        verifyCommit: async (s, sha) => {
          order.push(`verify ${s.id} ${sha}`);
          return PASSED;
        },
      },
      session,
      SHA,
    );
    expect(order).toEqual([`backup s1 ${SHA}`, `verify s1 ${SHA}`]);
    expect(result).toEqual(PASSED);
  });

  it('a failed check is a result, not an error', async () => {
    const failed: CommitVerification = {
      allPassed: false,
      results: [{ name: 'astro build', passed: false, output: 'Broken link' }] as CommitVerification['results'],
      headSha: SHA,
    };
    const result = await verifyCommitOnNormal(
      { backupSessionBranch: async () => {}, verifyCommit: async () => failed },
      {} as SessionRecord,
      SHA,
    );
    expect(result.allPassed).toBe(false);
    expect(result.results[0]!.passed).toBe(false);
  });

  it('does not check anything when the commit cannot be put in the mirror', async () => {
    let verified = false;
    await expect(
      verifyCommitOnNormal(
        {
          backupSessionBranch: async () => {
            throw new Error('Workspace git push to control-plane failed (502)');
          },
          verifyCommit: async () => {
            verified = true;
            return PASSED;
          },
        },
        {} as SessionRecord,
        SHA,
      ),
    ).rejects.toThrow(/push to control-plane failed/);
    expect(verified).toBe(false);
  });

  it('insists on a full commit id and a driver that can do it', async () => {
    const driver = { backupSessionBranch: async () => {}, verifyCommit: async () => PASSED };
    await expect(verifyCommitOnNormal(driver, {} as SessionRecord, 'abc1234')).rejects.toThrow(/full commit id/);
    await expect(verifyCommitOnNormal(driver, {} as SessionRecord, 'HEAD')).rejects.toThrow(/full commit id/);
    await expect(verifyCommitOnNormal({}, {} as SessionRecord, SHA)).rejects.toThrow(/not available/);
  });

  it('for a draft on the canary: its own host pushes the commit, the normal host checks it', async () => {
    const clock = new FakeClock();
    const { db } = makeTestDb(clock);
    const session = makeTestSession(db, { side: 'improved' });
    const calls: string[] = [];
    const host = (name: string): WorkspaceDriver =>
      ({
        backupSessionBranch: async (_s: SessionRecord, opts?: { sha?: string }) => {
          calls.push(`${name}: backup ${opts?.sha}`);
        },
        verifyCommit: async (_s: SessionRecord, sha: string) => {
          calls.push(`${name}: verify ${sha}`);
          return PASSED;
        },
      }) as unknown as WorkspaceDriver;
    const routing = new RoutingWorkspaceDriver(host('normal'), host('canary'), db, { clock });
    expect(await verifyCommitOnNormal(routing, session, SHA)).toEqual(PASSED);
    expect(calls).toEqual([`canary: backup ${SHA}`, `normal: verify ${SHA}`]);
  });
});

describe('WorkspaceHostDriver.verifyCommit', () => {
  function setup(respond: () => Response) {
    const clock = new FakeClock();
    const { db, dir } = makeTestDb(clock);
    const session = makeTestSession(db);
    const requests: Array<{ url: string; method?: string; body: unknown; authorization: string | null }> = [];
    const fetch: FetchFn = async (input, init) => {
      const href = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      requests.push({
        url: href,
        method: init?.method,
        body: JSON.parse(String(init?.body)),
        authorization: new Headers(init?.headers).get('authorization'),
      });
      return respond();
    };
    const driver = new WorkspaceHostDriver({ ...loadConfig(), dataDir: dir }, db, {} as never, {
      clock,
      fetch,
      hostUrl: 'http://supervisor.test/',
    });
    return { driver, session, requests };
  }

  it('asks the workspaces host to check the commit and returns its result unchanged', async () => {
    const { driver, session, requests } = setup(() => Response.json(PASSED));
    expect(await driver.verifyCommit(session, SHA)).toEqual(PASSED);
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe('http://supervisor.test/api/verify-commit');
    expect(requests[0]!.method).toBe('POST');
    expect(requests[0]!.body).toEqual({ branch: session.working_branch, sha: SHA });
    expect(requests[0]!.authorization).toMatch(/^Bearer .+/);
  });

  it("surfaces the workspaces host's own explanation when it cannot run the checks", async () => {
    const { driver, session } = setup(() =>
      Response.json({ error: 'Commit 0123456 is not on branch halley/draft' }, { status: 409 }),
    );
    await expect(driver.verifyCommit(session, SHA)).rejects.toThrow('Commit 0123456 is not on branch halley/draft');

    const plain = setup(() => new Response('Bad Gateway', { status: 502 }));
    await expect(plain.driver.verifyCommit(plain.session, SHA)).rejects.toThrow(/Checking commit 0123456 failed \(HTTP 502\)/);
  });

  it('rejects an answer about a different commit, or one that is not a checks result', async () => {
    const other = setup(() => Response.json({ ...PASSED, headSha: 'f'.repeat(40) }));
    await expect(other.driver.verifyCommit(other.session, SHA)).rejects.toThrow(/checked fffffff instead of 0123456/);

    const malformed = setup(() => Response.json({ ok: true }));
    await expect(malformed.driver.verifyCommit(malformed.session, SHA)).rejects.toThrow();
  });
});
