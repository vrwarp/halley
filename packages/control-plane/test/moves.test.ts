/**
 * Draft moves between the normal and the improved side, on fake workspaces hosts: the order of the
 * steps, the single database transition, what happens to each copy when a step fails, and the
 * move drill.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type { ControlPlaneDb, SessionRecord } from '../src/db.js';
import type { CanaryReachability } from '../src/drivers/routing-driver.js';
import type { WorkspaceDriver, WorkspaceEndpoint } from '../src/drivers/workspace-driver.js';
import { canMoveSession, DraftMoveService, DRILL_USER_EMAIL, MoveError, priorThreadFromHandoff, type MoveHosts } from '../src/moves.js';
import { FakeClock } from './helpers/fake-clock.js';
import { cleanupTestDbs, makeTestDb, makeTestSession } from './helpers/safety-fixtures.js';

afterEach(cleanupTestDbs);

const HEAD = 'a1'.repeat(20);
const OTHER = 'b2'.repeat(20);

type Fail = Partial<Record<'export' | 'import' | 'create' | 'backup' | 'remove', string>>;

/** One workspaces host: which drafts it holds and at which commit. Both hosts share one mirror. */
function fakeHost(name: 'normal' | 'canary', calls: string[], mirror: Map<string, string>, db: ControlPlaneDb) {
  const workspaces = new Map<string, string>();
  const notes = new Map<string, string>();
  const state: { fail: Fail; importHead: string | null; store: 'ok' | 'missing' } = { fail: {}, importHead: null, store: 'ok' };
  const note = (method: string, id: string) => calls.push(`${name}:${method}:${id}`);
  const endpoint: WorkspaceEndpoint = { runnerUrl: `http://${name}.test`, astroUrl: '', astroBase: '/', baseSha: 'base' };
  const failIf = (what: keyof Fail) => {
    if (state.fail[what]) throw new Error(state.fail[what]);
  };
  const driver: WorkspaceDriver = {
    setRawWorkspaceToken: (id) => note('token', id),
    ensureRunning: async (s) => {
      note('ensureRunning', s.id);
      if (!workspaces.has(s.id)) workspaces.set(s.id, HEAD); // a fresh draft from the base branch
      db.updateSession(s.id, { status: 'running', runner_url: endpoint.runnerUrl });
      return endpoint;
    },
    stop: async (s) => {
      note('stop', s.id);
      db.updateSession(s.id, { status: 'sleeping', runner_url: null });
    },
    destroy: async (s) => note('destroy', s.id),
    duplicateWorkspace: async () => {},
    pushSessionBranch: async () => {},
    fetchIntoSession: async () => {},
    backupSessionBranch: async (s) => {
      note('backup', s.id);
      failIf('backup');
      const head = workspaces.get(s.id);
      if (head) mirror.set(s.working_branch, head);
    },
    removeSessionBranchBackup: async (s) => {
      note('removeBackup', s.id);
      mirror.delete(s.working_branch);
    },
    backedUpBranchHead: async (s) => mirror.get(s.working_branch) ?? null,
    describeBackedUpBranch: async () => ({ checkpoints: ['Added the Easter times'], changedFiles: ['M\tsrc/pages/easter.md'] }),
    exportWorkspace: async (id) => {
      note('export', id);
      failIf('export');
      const head = workspaces.get(id);
      if (!head) throw new Error('no such workspace');
      return {
        headSha: head,
        body: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('tar'));
            controller.close();
          },
        }),
      };
    },
    importWorkspace: async (id, _body, opts) => {
      note('import', id);
      workspaces.set(id, 'partial');
      failIf('import');
      workspaces.set(id, state.importHead ?? opts.headSha);
      return { ok: true, headSha: state.importHead ?? opts.headSha, conversationStore: state.store };
    },
    createWorkspaceFromBranch: async (s, opts) => {
      note('create', s.id);
      workspaces.set(s.id, 'partial');
      failIf('create');
      workspaces.set(s.id, opts.sha);
      if (opts.handoffNote) notes.set(s.id, opts.handoffNote);
      return { ok: true, headSha: opts.sha };
    },
    removeWorkspace: async (id) => {
      note('remove', id);
      failIf('remove');
      workspaces.delete(id);
    },
  };
  return { driver, workspaces, notes, state };
}

function setup(opts: { level?: 'off' | 'reports' | 'full'; reachability?: CanaryReachability } = {}) {
  const clock = new FakeClock({ autoAdvance: true });
  const { db } = makeTestDb(clock);
  const calls: string[] = [];
  const mirror = new Map<string, string>();
  const normal = fakeHost('normal', calls, mirror, db);
  const canary = fakeHost('canary', calls, mirror, db);
  const world = { reachability: opts.reachability ?? ('ok' as CanaryReachability), busy: false, transcript: '{"entries":[]}' };
  const held = new Set<string>();
  const runnerCalls: string[] = [];
  const hosts: MoveHosts = {
    driverFor: (side) => (side === 'improved' ? canary.driver : normal.driver),
    getCanaryReachability: async () => world.reachability,
    holdSession: (id) => {
      if (held.has(id)) return false;
      held.add(id);
      return true;
    },
    releaseSession: (id) => void held.delete(id),
    ensureRunning: async (s) => {
      if (held.has(s.id)) throw new Error('held');
      const row = db.getSession(s.id)!;
      return (row.side === 'improved' ? canary.driver : normal.driver).ensureRunning(row);
    },
  };
  const captured: string[] = [];
  const changed: string[] = [];
  const service = new DraftMoveService({
    config: { improvementsLevel: opts.level ?? 'full', sessionSecret: 'secret', repo: 'church/site', baseBranch: 'main' },
    db,
    routing: (opts.level ?? 'full') === 'full' ? hosts : null,
    clock,
    runnerFetch: async (url) => {
      const u = String(url);
      runnerCalls.push(u);
      if (u.startsWith('http://canary.test') && world.reachability !== 'ok') throw new Error('fetch failed');
      if (u.endsWith('/internal/transcript')) {
        const parsed = JSON.parse(world.transcript) as Record<string, unknown>;
        return Response.json({ ...parsed, live: { busy: world.busy, queuedCount: 0 } });
      }
      return Response.json({ ok: true });
    },
    captureTranscript: async (id) => void captured.push(id),
    onSessionChanged: (id) => void changed.push(id),
  });
  /** A draft with a workspace on the host of its side, saved in the mirror. */
  const draft = (side: 'normal' | 'improved' = 'normal') => {
    const s = makeTestSession(db, side === 'improved' ? { side } : {});
    db.updateSession(s.id, { status: 'sleeping' });
    (side === 'improved' ? canary : normal).workspaces.set(s.id, HEAD);
    mirror.set(s.working_branch, HEAD);
    return db.getSession(s.id)!;
  };
  const settle = async () => {
    for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
  };
  return { clock, db, calls, mirror, normal, canary, world, hosts, held, service, draft, settle, captured, changed, runnerCalls };
}

const moveError = async (p: Promise<unknown>): Promise<MoveError> => {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(MoveError);
  return err as MoveError;
};

describe('moving a draft to the improved side', () => {
  it('copies the whole workspace, flips the side once, and only then removes the old workspace', async () => {
    const t = setup();
    const s = t.draft();
    const moved = await t.service.moveToImproved(s);
    await t.settle();
    expect(moved.id).toBe(s.id);
    expect(t.db.getSession(s.id)!.side).toBe('improved');
    expect(t.db.getSession(s.id)!.lease_epoch).toBeGreaterThan(s.lease_epoch);
    const order = t.calls.filter((c) => !c.includes('ensureRunning'));
    expect(order).toEqual([
      `normal:backup:${s.id}`,
      `normal:stop:${s.id}`,
      `normal:export:${s.id}`,
      `canary:import:${s.id}`,
      `normal:remove:${s.id}`,
    ]);
    expect(t.normal.workspaces.has(s.id)).toBe(false);
    expect(t.canary.workspaces.get(s.id)).toBe(HEAD);
    // Opened on the improved host afterwards, and the hold is gone
    expect(t.calls).toContain(`canary:ensureRunning:${s.id}`);
    expect(t.held.size).toBe(0);
    expect(t.changed).toContain(s.id);
    // The conversation came along: no handoff note is written in this direction
    expect(t.db.getLatestDraftHandoff(s.id)).toBeNull();
  });

  it('a failed import leaves the draft on normal, removes the partial copy and keeps the old workspace', async () => {
    const t = setup();
    const s = t.draft();
    t.canary.state.fail.import = 'disk full';
    const err = await moveError(t.service.moveToImproved(s));
    await t.settle();
    expect(err.status).toBe(502);
    expect(err.message).toMatch(/stays on the normal version, unchanged/);
    expect(err.message).toContain('disk full');
    expect(t.db.getSession(s.id)!.side ?? 'normal').toBe('normal');
    expect(t.normal.workspaces.get(s.id)).toBe(HEAD);
    expect(t.canary.workspaces.has(s.id)).toBe(false);
    expect(t.calls).toContain(`canary:remove:${s.id}`);
    expect(t.calls).not.toContain(`normal:remove:${s.id}`);
    expect(t.held.size).toBe(0);
    // The draft is opened again where it was
    expect(t.calls).toContain(`normal:ensureRunning:${s.id}`);
  });

  it('a copy that arrives at a different commit is not accepted', async () => {
    const t = setup();
    const s = t.draft();
    t.canary.state.importHead = OTHER;
    const err = await moveError(t.service.moveToImproved(s));
    expect(err.status).toBe(502);
    expect(t.db.getSession(s.id)!.side ?? 'normal').toBe('normal');
    expect(t.normal.workspaces.get(s.id)).toBe(HEAD);
    expect(t.canary.workspaces.has(s.id)).toBe(false);
  });

  it('a failed export changes nothing on either host', async () => {
    const t = setup();
    const s = t.draft();
    t.normal.state.fail.export = 'tar failed';
    await moveError(t.service.moveToImproved(s));
    expect(t.calls).not.toContain(`canary:import:${s.id}`);
    expect(t.calls).not.toContain(`canary:remove:${s.id}`);
    expect(t.normal.workspaces.get(s.id)).toBe(HEAD);
    expect(t.db.getSession(s.id)!.side ?? 'normal').toBe('normal');
  });

  it('keeps the move when only removing the old workspace fails', async () => {
    const t = setup();
    const s = t.draft();
    t.normal.state.fail.remove = 'busy';
    const moved = await t.service.moveToImproved(s);
    expect(moved.side).toBe('improved');
    expect(t.canary.workspaces.get(s.id)).toBe(HEAD);
  });

  it('refuses while the improved side is unreachable, while Halley is working, and for a second move', async () => {
    const down = setup({ reachability: 'down' });
    const s1 = down.draft();
    expect((await moveError(down.service.moveToImproved(s1))).status).toBe(503);
    expect(down.calls).toEqual([]);

    const busy = setup();
    const s2 = busy.draft();
    busy.db.updateSession(s2.id, { status: 'running', runner_url: 'http://normal.test' });
    busy.world.busy = true;
    const err = await moveError(busy.service.moveToImproved(busy.db.getSession(s2.id)!));
    expect(err.status).toBe(409);
    expect(err.message).toMatch(/still working/);
    expect(busy.calls).toEqual([]);

    const twice = setup();
    const s3 = twice.draft();
    twice.held.add(s3.id);
    expect((await moveError(twice.service.moveToImproved(s3))).message).toMatch(/already being moved/);
    expect(twice.calls).toEqual([]);

    const already = setup();
    const s4 = already.draft('improved');
    expect((await moveError(already.service.moveToImproved(s4))).status).toBe(409);
  });

  it('refuses published drafts, Browse & Ask chats and drafts that are being published', async () => {
    const t = setup();
    const published = t.draft();
    t.db.updateSession(published.id, { status: 'published' });
    expect((await moveError(t.service.moveToImproved(published))).status).toBe(409);
    const publishing = t.draft();
    t.db.updateSession(publishing.id, { publish_state: 'verifying' });
    expect((await moveError(t.service.moveToImproved(publishing))).message).toMatch(/being published/);
    const browse = makeTestSession(t.db, { kind: 'browse' });
    expect((await moveError(t.service.moveToImproved(browse))).status).toBe(400);
    expect(t.calls).toEqual([]);
  });

  it('does nothing unless the level is full', async () => {
    for (const level of ['off', 'reports'] as const) {
      const t = setup({ level });
      expect(t.service.enabled).toBe(false);
      const s = t.draft();
      expect((await moveError(t.service.moveToImproved(s))).status).toBe(404);
      expect((await moveError(t.service.moveToNormal(s))).status).toBe(404);
      expect((await moveError(t.service.continueOnNormal(s))).status).toBe(404);
      expect(await t.service.runMoveDrill()).toMatchObject({ ok: false, steps: [{ name: 'available', ok: false }] });
      expect(t.calls).toEqual([]);
    }
  });
});

describe('moving a draft back to the normal side', () => {
  const said = JSON.stringify({ entries: [{ role: 'user', text: 'Add the Easter service times' }, { role: 'assistant', text: 'Done.' }] });

  it('keeps the same draft: files from the saved branch, a handoff note, the old thread readable', async () => {
    const t = setup();
    const s = t.draft('improved');
    t.db.saveTranscriptCapture(s.id, said);
    const moved = await t.service.moveToNormal(s);
    await t.settle();
    expect(moved.id).toBe(s.id);
    expect(t.db.getSession(s.id)!.side).toBe('normal');
    const order = t.calls.filter((c) => !c.includes('ensureRunning'));
    expect(order).toEqual([
      `canary:backup:${s.id}`,
      `canary:stop:${s.id}`,
      `normal:create:${s.id}`,
      `canary:remove:${s.id}`,
    ]);
    expect(t.normal.workspaces.get(s.id)).toBe(HEAD);
    expect(t.canary.workspaces.has(s.id)).toBe(false);
    expect(t.normal.notes.get(s.id)).toMatch(/^HANDOFF NOTE: /);
    expect(t.normal.notes.get(s.id)).toContain('Easter service times');
    const handoff = t.db.getLatestDraftHandoff(s.id)!;
    expect(handoff).toMatchObject({ sessionId: s.id, fromSessionId: s.id, reason: 'move', source: 'capture', headSha: HEAD });
    const prior = priorThreadFromHandoff(t.db, t.db.getSession(s.id)!)!;
    expect(prior.parentSessionId).toBe(s.id);
    expect(prior.entries).toHaveLength(2);
    expect(prior.handoff).toMatchObject({ reason: 'move', source: 'capture' });
    // The readable part of the note is served too, without the opening lines meant for the assistant
    expect(prior.handoff.summary).toContain('Easter service times');
    expect(prior.handoff.summary).not.toMatch(/HANDOFF NOTE|commit/);
    expect(t.held.size).toBe(0);
  });

  it('a failure while creating the normal workspace leaves the draft on improved and removes the partial copy', async () => {
    const t = setup();
    const s = t.draft('improved');
    t.normal.state.fail.create = 'clone failed';
    const err = await moveError(t.service.moveToNormal(s));
    await t.settle();
    expect(err.status).toBe(502);
    expect(err.message).toMatch(/stays on the improved version, unchanged/);
    expect(t.db.getSession(s.id)!.side).toBe('improved');
    expect(t.canary.workspaces.get(s.id)).toBe(HEAD);
    expect(t.normal.workspaces.has(s.id)).toBe(false);
    expect(t.calls).not.toContain(`canary:remove:${s.id}`);
    expect(t.db.getLatestDraftHandoff(s.id)).toBeNull();
    expect(t.held.size).toBe(0);
  });

  it('points to "continue on normal" when the improved side cannot be reached', async () => {
    const t = setup({ reachability: 'down' });
    const s = t.draft('improved');
    const err = await moveError(t.service.moveToNormal(s));
    expect(err.status).toBe(503);
    expect(err.canContinueOnNormal).toBe(true);
    expect(t.calls).toEqual([]);
    expect(t.db.getSession(s.id)!.side).toBe('improved');
  });
});

describe('continuing an improved draft on the normal side', () => {
  it('works with the improved host unreachable and leaves the original draft untouched', async () => {
    const t = setup({ reachability: 'down' });
    const s = t.draft('improved');
    t.db.updateSession(s.id, { changed_files_count: 1, changed_files_json: JSON.stringify(['src/pages/easter.md']) });
    t.db.saveTranscriptCapture(s.id, JSON.stringify({ entries: [{ role: 'user', text: 'Make the title bigger' }] }));
    const before = t.db.getSession(s.id)!;

    const copy = await t.service.continueOnNormal(before);
    await t.settle();

    // Nothing was asked of the improved host, and no runner on it either
    expect(t.calls.filter((c) => c.startsWith('canary:'))).toEqual([]);
    expect(t.runnerCalls.filter((u) => u.startsWith('http://canary.test'))).toEqual([]);
    // The original is exactly as it was
    expect(t.db.getSession(s.id)).toEqual(before);
    expect(t.canary.workspaces.get(s.id)).toBe(HEAD);

    expect(copy.id).not.toBe(s.id);
    expect(copy).toMatchObject({
      kind: 'continuation',
      parent_session_id: s.id,
      owner_user_id: s.owner_user_id,
      title: s.title,
      base_branch: 'main',
      changed_files_count: 1,
    });
    expect(copy.side ?? 'normal').toBe('normal');
    expect(copy.working_branch).toMatch(/^halley\/draft-\d+-[0-9a-f]{6}$/);
    expect(copy.working_branch).not.toBe(s.working_branch);
    expect(t.normal.workspaces.get(copy.id)).toBe(HEAD);
    expect(t.normal.notes.get(copy.id)).toContain('could not be reached');
    expect(t.normal.notes.get(copy.id)).toContain('Make the title bigger');
    expect(t.db.getLatestDraftHandoff(copy.id)).toMatchObject({ fromSessionId: s.id, reason: 'canary_down', source: 'capture', headSha: HEAD });
    expect(priorThreadFromHandoff(t.db, copy)).toMatchObject({ parentSessionId: s.id, parentTitle: s.title });
    expect(t.calls).toContain(`normal:ensureRunning:${copy.id}`);
  });

  it('falls back to what git remembers when no conversation was saved', async () => {
    const t = setup({ reachability: 'down' });
    const s = t.draft('improved');
    const copy = await t.service.continueOnNormal(s);
    const handoff = t.db.getLatestDraftHandoff(copy.id)!;
    expect(handoff.source).toBe('git');
    expect(handoff.note).toContain('Added the Easter times');
    expect(handoff.transcriptJson).toBeNull();
  });

  it('removes the new draft again when its workspace cannot be created', async () => {
    const t = setup({ reachability: 'down' });
    const s = t.draft('improved');
    const count = t.db.listSessions().length;
    t.normal.state.fail.create = 'clone failed';
    const err = await moveError(t.service.continueOnNormal(s));
    expect(err.status).toBe(502);
    expect(err.message).toMatch(/still on the improved version/);
    expect(t.db.listSessions()).toHaveLength(count);
    expect(t.normal.workspaces.size).toBe(0);
    expect(t.db.listDraftHandoffsFrom(s.id)).toEqual([]);
    expect(t.db.getSession(s.id)!.side).toBe('improved');
  });

  it('says so when a changed draft has no saved copy', async () => {
    const t = setup({ reachability: 'down' });
    const s = t.draft('improved');
    t.mirror.clear();
    t.db.updateSession(s.id, { changed_files_count: 2 });
    const err = await moveError(t.service.continueOnNormal(t.db.getSession(s.id)!));
    expect(err.status).toBe(409);
    expect(err.message).toMatch(/No saved copy/);
  });

  it('refreshes the saved copy first while the improved host still answers', async () => {
    const t = setup();
    const s = t.draft('improved');
    t.mirror.set(s.working_branch, OTHER); // stale
    const copy = await t.service.continueOnNormal(s, { reason: 'move' });
    expect(t.calls[0]).toBe(`canary:backup:${s.id}`);
    expect(t.normal.workspaces.get(copy.id)).toBe(HEAD);
    expect(t.canary.workspaces.get(s.id)).toBe(HEAD);
    expect(t.db.getSession(s.id)!.side).toBe('improved');
  });
});

describe('who may move a draft', () => {
  const s = { kind: 'edit', owner_user_id: 'u1', original_owner_user_id: 'u0' } as SessionRecord;
  it('the owner, the original owner, and any editor or admin; not another contributor', () => {
    expect(canMoveSession(s, { id: 'u1', isAdmin: false, role: 'contributor' })).toBe(true);
    expect(canMoveSession(s, { id: 'u0', isAdmin: false, role: 'contributor' })).toBe(true);
    expect(canMoveSession(s, { id: 'u9', isAdmin: false, role: 'editor' })).toBe(true);
    expect(canMoveSession(s, { id: 'u9', isAdmin: true })).toBe(true);
    expect(canMoveSession(s, { id: 'u9', isAdmin: false, role: 'contributor' })).toBe(false);
    expect(canMoveSession({ ...s, kind: 'browse' }, { id: 'u1', isAdmin: true })).toBe(false);
  });
});

describe('the move drill', () => {
  it('moves a scratch draft there and back and leaves nothing behind', async () => {
    const t = setup();
    const result = await t.service.runMoveDrill();
    expect(result.steps.map((s) => [s.name, s.ok])).toEqual([
      ['hosts', true],
      ['create', true],
      ['move to improved', true],
      ['open on improved', true],
      ['move back', true],
      ['clean up', true],
    ]);
    expect(result.ok).toBe(true);
    expect(result.steps.every((s) => typeof s.detail === 'string' && s.detail.length > 0)).toBe(true);
    // No draft, no saved branch, no workspace on either host, no user
    expect(t.db.listSessions()).toEqual([]);
    expect(t.mirror.size).toBe(0);
    expect(t.normal.workspaces.size).toBe(0);
    expect(t.canary.workspaces.size).toBe(0);
    expect(t.db.getUserByEmail(DRILL_USER_EMAIL)).toBeNull();
    expect(t.db.listDraftHandoffsFrom('anything')).toEqual([]);
  });

  it('reports the step that failed and still cleans up', async () => {
    const t = setup();
    t.canary.state.store = 'missing';
    const result = await t.service.runMoveDrill();
    expect(result.ok).toBe(false);
    const failed = result.steps.find((s) => !s.ok)!;
    expect(failed.name).toBe('move to improved');
    expect(failed.detail).toMatch(/conversation store/);
    expect(result.steps.at(-1)).toMatchObject({ name: 'clean up', ok: true });
    expect(t.db.listSessions()).toEqual([]);
    expect(t.normal.workspaces.size).toBe(0);
    expect(t.canary.workspaces.size).toBe(0);
    expect(t.mirror.size).toBe(0);
  });

  it('waits a moment for the improved side: a failed health check from the restart is not proof', async () => {
    const t = setup({ reachability: 'down' });
    let asked = 0;
    const real = t.hosts.getCanaryReachability;
    t.hosts.getCanaryReachability = async () => {
      asked += 1;
      if (asked === 3) t.world.reachability = 'ok';
      return real();
    };
    const result = await t.service.runMoveDrill();
    expect(result.steps[0]).toMatchObject({ name: 'hosts', ok: true });
    expect(result.ok).toBe(true);
    expect(asked).toBe(3);
  });

  it('fails at the first step when the improved side is not reachable', async () => {
    const t = setup({ reachability: 'down' });
    const result = await t.service.runMoveDrill();
    expect(result.ok).toBe(false);
    expect(result.steps[0]).toMatchObject({ name: 'hosts', ok: false });
    expect(result.steps.some((s) => s.name === 'create')).toBe(false);
    expect(t.db.listSessions()).toEqual([]);
  });
});
