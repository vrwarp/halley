/**
 * The developer service end to end against fakes: a bare git repository seeded with a small
 * fixture monorepo, and a fake control plane that captures events and answers model requests in
 * the protocol the Pi harness speaks. Nothing here touches the real Halley repository or network.
 */
import fs from 'node:fs';
import path from 'node:path';
import { serve, type ServerType } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CurrentBuildSchema,
  type DeveloperEvent,
  type DeveloperJobRequestInput,
} from '@halley/shared';
import { createDeveloperService, loadConfig } from '../src/service.js';
import {
  FIXTURE_COMMANDS,
  FIXTURE_PROTOCOL,
  git,
  makeFixtureRepo,
  startFakeControlPlane,
  tmpDir,
  type FakeBlock,
  type FakeControlPlane,
  type FixtureRepo,
  type ModelRequest,
} from './helpers.js';

const TOKEN = 'developer-token-for-tests';
const MODELS = { triage: 'claude-haiku-5-5', developer: 'claude-haiku-5-5', thinkingLevel: 'off' as const };

const finalMessage = (status: string, commit: string, summary: string) =>
  [`STATUS: ${status}`, `COMMIT: ${commit}`, 'PROBLEM: The greeting on the page was spelled wrong.', `SUMMARY: ${summary}`].join('\n');

/** A model that makes one tool call, then finishes. */
function oneToolThenDone(tool: FakeBlock, final: string) {
  return (req: ModelRequest): FakeBlock[] => (req.toolResultsInTurn === 0 ? [tool] : [{ type: 'text', text: final }]);
}

describe('developer service', () => {
  let root: string;
  let fixture: FixtureRepo;
  let cp: FakeControlPlane;
  let service: ReturnType<typeof createDeveloperService>;
  let server: ServerType;
  let base: string;
  let buildsDir: string;
  let dataDir: string;
  const savedToken = process.env.HALLEY_DEVELOPER_TOKEN;

  const post = (urlPath: string, body: unknown, token = TOKEN) =>
    fetch(`${base}${urlPath}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });

  async function runJob(job: DeveloperJobRequestInput): Promise<DeveloperEvent[]> {
    const res = await post('/jobs', job);
    expect(res.status).toBe(202);
    const events = await cp.waitForEnd(job.id);
    await service.jobs.idle();
    return events;
  }

  const types = (events: DeveloperEvent[]) => events.map((e) => e.type).filter((t) => t !== 'progress');
  const find = <T extends DeveloperEvent['type']>(events: DeveloperEvent[], type: T) =>
    events.find((e): e is Extract<DeveloperEvent, { type: T }> => e.type === type);
  const readCurrent = () => CurrentBuildSchema.parse(JSON.parse(fs.readFileSync(path.join(buildsDir, 'current.json'), 'utf8')));

  beforeAll(async () => {
    root = tmpDir('service');
    fixture = makeFixtureRepo(root);
    cp = await startFakeControlPlane();
    dataDir = path.join(root, 'data');
    buildsDir = path.join(root, 'builds');
    // The token must never reach anything that runs repository code (the fixture's supervisor
    // exits when it sees it).
    process.env.HALLEY_DEVELOPER_TOKEN = TOKEN;
    const config = loadConfig({
      DATA_DIR: dataDir,
      HALLEY_BUILDS_DIR: buildsDir,
      HALLEY_CONTROL_PLANE_URL: cp.url,
      HALLEY_CODE_GIT_URL: fixture.bare,
      HALLEY_CODE_BASE_BRANCH: 'main',
      HALLEY_DEPLOYED_COMMIT: fixture.initial,
      HALLEY_DEVELOPER_TOKEN: TOKEN,
    });
    service = createDeveloperService({
      config,
      commands: FIXTURE_COMMANDS,
      expectedProtocol: FIXTURE_PROTOCOL,
      events: { baseDelayMs: 10, maxDelayMs: 50 },
    });
    await service.recover();
    server = serve({ fetch: service.app.fetch, port: 0, hostname: '127.0.0.1' });
    await new Promise<void>((resolve) => server.once('listening', () => resolve()));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await service?.stop();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await cp?.close();
    if (savedToken === undefined) delete process.env.HALLEY_DEVELOPER_TOKEN;
    else process.env.HALLEY_DEVELOPER_TOKEN = savedToken;
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('answers health and requires the token for jobs', async () => {
    const health = await (await fetch(`${base}/health`)).json();
    expect(health).toEqual({ ok: true, protocol: 1, busy: false, jobId: null });
    const res = await post('/jobs', { id: 'x', type: 'rebuild' }, 'wrong');
    expect(res.status).toBe(401);
    expect((await post('/jobs', { id: 'x', type: 'work' })).status).toBe(400);
    expect((await post('/handshake', { developerToken: 'someone-else' })).status).toBe(401);
    expect((await post('/handshake', { developerToken: TOKEN })).status).toBe(200);
    // Its recent log, for the admin's download in Halley: only with the token
    expect((await fetch(`${base}/logs`, { headers: { Authorization: 'Bearer wrong' } })).status).toBe(401);
    const logs = await fetch(`${base}/logs`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(logs.status).toBe(200);
    expect(Array.isArray(((await logs.json()) as { lines: unknown }).lines)).toBe(true);
  });

  it('a model it cannot find fails the job with a plain message and the technical cause for admins', async () => {
    const events = await runJob({
      id: 'job-work-model',
      type: 'work',
      report: { id: 'rep-8', number: 8, kind: 'feature', title: 'Split screen', body: 'Two parts of the site side by side.' },
      change: { id: 'chg-8' },
      enabledBranches: [],
      models: { ...MODELS, developer: 'opencode-go/no-such-model' },
    });
    const failed = events.at(-1)!;
    expect(failed).toMatchObject({ type: 'job_failed', message: 'Something went wrong while working on this. It will be tried again.' });
    expect((failed as { detail?: string }).detail).toBe('Error: Model "opencode-go/no-such-model" is not in the model catalog.');
  });

  it('triage: one model call, a plain message, duplicate mapped to the report id', async () => {
    cp.setModel((req) => {
      expect(req.system).toContain('You sort incoming reports');
      expect(req.lastUserText).toContain('Report 5');
      expect(req.lastUserText).toContain('Report 3 [open report]: Greeting is misspelled');
      return [
        {
          type: 'text',
          text: '```json\n{"outcome":"duplicate","message":"Someone already asked for this. It was withdrawn from the budget.","duplicateOf":3}\n```',
        },
      ];
    });
    const events = await runJob({
      id: 'job-triage',
      type: 'triage',
      report: { id: 'rep-5', number: 5, kind: 'bug', title: 'Hello is spelled wrong', body: 'The page says helo.' },
      thread: [{ author: 'user:someone@example.invalid', body: 'It is on the first page.' }],
      openItems: [{ id: 'rep-3', number: 3, title: 'Greeting is misspelled', summary: 'helo instead of hello' }],
      models: MODELS,
    });
    expect(types(events)).toEqual(['triage_result', 'job_done']);
    const result = find(events, 'triage_result')!;
    expect(result.outcome).toBe('duplicate');
    expect(result.duplicateOf).toBe('rep-3');
    expect(result.message).not.toMatch(/budget|withdrawn|failed checks/i);

    const req = cp.modelRequests.at(-1)!;
    expect(req.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(req.headers['x-halley-purpose']).toBe('developer');
    expect(req.headers['x-halley-report-id']).toBe('rep-5');
    expect(req.headers['x-halley-job-id']).toBe('job-triage');
    expect(cp.eventHeaders.at(-1)!.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('work: commits on the fix branch, reports the change, builds, hands over and goes live', async () => {
    cp.failEvents(2); // the first deliveries fail; the client retries in order
    cp.setModel(
      oneToolThenDone(
        {
          type: 'tool_use',
          id: 'toolu_1',
          name: 'edit',
          input: { path: 'packages/workspace-runner/src/greeting.js', edits: [{ oldText: "'helo'", newText: "'hello'" }] },
        },
        finalMessage('done', 'Correct the spelling of the greeting', 'The greeting now reads correctly.'),
      ),
    );
    const events = await runJob({
      id: 'job-work-7',
      type: 'work',
      report: { id: 'rep-7', number: 7, kind: 'bug', title: 'Hello is spelled wrong', body: 'The page says helo.' },
      change: { id: 'chg-7' },
      enabledBranches: [],
      models: MODELS,
    });
    expect(types(events)).toEqual(['change_built', 'build_live', 'job_done']);
    expect(events[0]!.type).toBe('progress');

    // the agent saw its rules and was given the report
    const first = cp.modelRequests.find((r) => r.headers['x-halley-job-id'] === 'job-work-7')!;
    expect(first.system).toContain('What you may not change');
    expect(first.lastUserText).toContain('Report 7');
    expect(first.headers['x-halley-report-id']).toBe('rep-7');
    expect(first.body.tools!.map((t) => t.name).filter((n) => !n.startsWith('__')).sort()).toEqual(['bash', 'edit', 'grep', 'list_files', 'read', 'write']);

    // a commit on halley-fix/..., pushed
    const change = find(events, 'change_built')!;
    expect(change.branch).toBe('halley-fix/7-bug');
    expect(change.blocked).toBeUndefined();
    expect(change.slowLane).toBe(false);
    expect(change.files).toEqual([{ status: 'M', path: 'packages/workspace-runner/src/greeting.js' }]);
    expect(change.summary).toBe('The greeting now reads correctly.');
    expect(change.problem).toBe('The greeting on the page was spelled wrong.');
    expect(fixture.branchHead('halley-fix/7-bug')).toBe(change.headSha);
    expect(fixture.fileAt(change.headSha, 'packages/workspace-runner/src/greeting.js')).toBe("export const greeting = 'hello';");
    const message = git(fixture.bare, 'log', '-1', '--format=%an|%s|%b', change.headSha);
    expect(message).toContain('Halley Developer|Correct the spelling of the greeting (Report 7)|Report 7');

    // a build directory, current.json, build_live
    const live = find(events, 'build_live')!;
    expect(live.changes).toEqual(['chg-7']);
    const current = readCurrent();
    expect(current).toMatchObject({ buildId: live.buildId, commit: live.commit, path: live.buildId, changes: ['chg-7'] });
    const buildDir = path.join(buildsDir, live.buildId);
    expect(fs.existsSync(path.join(buildDir, '.git'))).toBe(false);
    expect(fs.readFileSync(path.join(buildDir, 'packages/workspace-runner/dist/greeting.js'), 'utf8')).toContain("'hello'");
    expect(fs.readFileSync(path.join(buildDir, 'packages/web/dist/index.html'), 'utf8')).toContain('<base href="/next/">');
    expect(fs.existsSync(path.join(buildDir, 'node_modules/.installed'))).toBe(true);
    expect(fixture.branchHead(`halley-build/${live.buildId}`)).toBe(live.commit);
    expect(fs.existsSync(path.join(buildsDir, '.work', live.buildId))).toBe(false);

    // the conversation is durable per report
    expect(fs.existsSync(path.join(dataDir, 'conversations', 'rep-7', 'pi.sqlite'))).toBe(true);
    expect(fs.existsSync(path.join(dataDir, 'current-job.json'))).toBe(false);
  });

  it('work: a change to control plane source is reported blocked and never built', async () => {
    const before = readCurrent();
    cp.setModel(
      oneToolThenDone(
        { type: 'tool_use', id: 'toolu_2', name: 'write', input: { path: 'packages/control-plane/src/index.js', content: "export const controlPlane = 'v2';\n" } },
        finalMessage('done', 'Change the control plane', 'Changed how sign-in works.'),
      ),
    );
    const events = await runJob({
      id: 'job-work-8',
      type: 'work',
      report: { id: 'rep-8', number: 8, kind: 'feature', title: 'Sign-in', body: 'Please change sign-in.' },
      enabledBranches: [{ changeId: 'chg-7', branch: 'halley-fix/7-bug', reportNumber: 7 }],
      models: MODELS,
    });
    expect(types(events)).toEqual(['change_built', 'job_done']);
    const change = find(events, 'change_built')!;
    expect(change.branch).toBe('halley-fix/8-feature');
    expect(change.blocked).toEqual({ rule: 'control_plane', paths: ['packages/control-plane/src/index.js'] });
    expect(fixture.branchHead('halley-fix/8-feature')).toBe(change.headSha); // still pushed, for the maintainer
    expect(readCurrent()).toEqual(before);
  });

  it('work: the shell cannot push or reach outside, and a question leaves no change behind', async () => {
    const seen: string[] = [];
    cp.setModel((req) => {
      const lastMessage = req.body.messages!.at(-1)!;
      if (req.toolResultsInTurn > 0) seen.push(JSON.stringify(lastMessage.content));
      if (req.toolResultsInTurn === 0) {
        return [{ type: 'tool_use', id: 'toolu_a', name: 'bash', input: { command: 'git push origin HEAD:main' } }];
      }
      if (req.toolResultsInTurn === 1) {
        return [{ type: 'tool_use', id: 'toolu_b', name: 'write', input: { path: '../../escape.txt', content: 'x' } }];
      }
      if (req.toolResultsInTurn === 2) {
        return [{ type: 'tool_use', id: 'toolu_c', name: 'bash', input: { command: 'echo scratch > notes.txt && echo "token=[$HALLEY_DEVELOPER_TOKEN]"' } }];
      }
      return [{ type: 'text', text: 'STATUS: question\nCOMMIT:\nPROBLEM: Unclear.\nSUMMARY: Which page do you mean?' }];
    });
    const mainBefore = fixture.branchHead('main');
    const events = await runJob({
      id: 'job-work-9',
      type: 'work',
      report: { id: 'rep-9', number: 9, kind: 'bug', title: 'Something', body: 'It is wrong.' },
      models: MODELS,
    });
    expect(types(events)).toEqual(['question', 'job_done']);
    expect(find(events, 'question')!.message).toBe('Which page do you mean?');
    expect(seen[0]).toContain('git push');
    expect(seen[1]).toContain('off limits');
    expect(seen[2]).toContain('token=[]');
    expect(fixture.branchHead('main')).toBe(mainBefore);
    expect(fixture.branchHead('halley-fix/9-bug')).toBeNull();
    expect(fs.existsSync(path.join(root, 'escape.txt'))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'worktrees', 'fix-9', 'notes.txt'))).toBe(false);
  });

  it('work: changing an existing test takes the slow lane, checks first', async () => {
    fixture.commitToMain({ 'tests/greeting.test.js': '// an existing test\n' }, 'Add a test');
    const deployed = fixture.branchHead('main')!;
    cp.setModel(
      oneToolThenDone(
        { type: 'tool_use', id: 'toolu_3', name: 'write', input: { path: 'tests/greeting.test.js', content: '// changed\n' } },
        finalMessage('done', 'Adjust the greeting test', 'Adjusted a test.'),
      ),
    );
    const events = await runJob({
      id: 'job-work-10',
      type: 'work',
      report: { id: 'rep-10', number: 10, kind: 'bug', title: 'Test', body: 'The test is wrong.' },
      change: { id: 'chg-10' },
      enabledBranches: [{ changeId: 'chg-7', branch: 'halley-fix/7-bug', reportNumber: 7 }],
      deployedCommit: deployed,
      models: MODELS,
    });
    // the fixture's unit test fails on this branch (greeting is still misspelled there): no build
    expect(types(events)).toEqual(['change_built', 'checks_result', 'job_done']);
    const change = find(events, 'change_built')!;
    expect(change.slowLane).toBe(true);
    expect(change.changedTests).toEqual(['tests/greeting.test.js']);
    const checks = find(events, 'checks_result')!;
    expect(checks.passed).toBe(false);
    expect(checks.steps.map((s) => [s.name, s.ok])).toEqual([['install', true], ['build', true], ['typecheck', true], ['test', false]]);
    expect(checks.steps.at(-1)!.detail).toContain('greeting test failed');
    expect(readCurrent().changes).toEqual(['chg-7']);
  });

  it('checks: runs the steps on an existing change', async () => {
    const events = await runJob({
      id: 'job-checks-7',
      type: 'checks',
      report: { id: 'rep-7', number: 7, kind: 'bug', title: 'Hello is spelled wrong', body: '' },
      change: { id: 'chg-7', branch: 'halley-fix/7-bug' },
    });
    expect(types(events)).toEqual(['checks_result', 'job_done']);
    const checks = find(events, 'checks_result')!;
    expect(checks.passed).toBe(true);
    expect(checks.steps.map((s) => s.name)).toEqual(['install', 'build', 'typecheck', 'test']);
  });

  it('repair: continues the conversation on the same branch and rebuilds', async () => {
    const deployed = fixture.branchHead('main')!;
    cp.setModel((req) => {
      if (req.toolResultsInTurn === 0) {
        // the earlier turn of this report is still in the conversation
        expect(JSON.stringify(req.body.messages)).toContain('Please resolve this report.');
        expect(req.lastUserText).toContain('greeting test failed in the full run');
        return [{ type: 'tool_use', id: 'toolu_4', name: 'write', input: { path: 'docs/greeting.md', content: '# Greeting\n' } }];
      }
      return [{ type: 'text', text: finalMessage('done', 'Document the greeting', 'Added a note.') }];
    });
    const headBefore = fixture.branchHead('halley-fix/7-bug');
    const events = await runJob({
      id: 'job-repair-7',
      type: 'repair',
      report: { id: 'rep-7', number: 7, kind: 'bug', title: 'Hello is spelled wrong', body: 'The page says helo.' },
      change: { id: 'chg-7', branch: 'halley-fix/7-bug' },
      enabledBranches: [{ changeId: 'chg-7', branch: 'halley-fix/7-bug', reportNumber: 7 }],
      repair: { reason: 'checks', detail: 'greeting test failed in the full run' },
      deployedCommit: deployed,
      models: MODELS,
    });
    expect(types(events)).toEqual(['change_built', 'build_live', 'job_done']);
    const change = find(events, 'change_built')!;
    expect(change.headSha).not.toBe(headBefore);
    expect(change.files.map((f) => f.path).sort()).toEqual(['docs/greeting.md', 'packages/workspace-runner/src/greeting.js']);
    expect(git(fixture.bare, 'rev-list', '--count', `main..${change.headSha}`)).toBe('2');
    expect(find(events, 'build_live')!.changes).toEqual(['chg-7']);
  });

  it('work: a slow-lane change that passes its checks is still not built; the pinned commit is, later', async () => {
    const deployed = fixture.branchHead('main')!;
    const unitTest = [
      "import { greeting } from './greeting.js';",
      "if (greeting !== 'hello') { console.error('greeting unit test failed'); process.exit(1); }",
      '',
    ].join('\n');
    cp.setModel((req) =>
      req.toolResultsInTurn === 0
        ? [
            { type: 'tool_use', id: 'toolu_s1', name: 'write', input: { path: 'packages/workspace-runner/src/greeting.js', content: "export const greeting = 'hello';\n" } },
            { type: 'tool_use', id: 'toolu_s2', name: 'write', input: { path: 'packages/workspace-runner/src/greeting.test.js', content: unitTest } },
            // an existing test is altered: the slow lane
            { type: 'tool_use', id: 'toolu_s3', name: 'write', input: { path: 'tests/greeting.test.js', content: '// altered\n' } },
          ]
        : [{ type: 'text', text: finalMessage('done', 'Spell the greeting right', 'The greeting is spelled right now.') }],
    );
    const before = readCurrent().buildId;
    const events = await runJob({
      id: 'job-work-21',
      type: 'work',
      report: { id: 'rep-21', number: 21, kind: 'bug', title: 'Greeting', body: 'The greeting is wrong.' },
      change: { id: 'chg-21' },
      enabledBranches: [],
      deployedCommit: deployed,
      models: MODELS,
    });
    // Checked in full, with the proof that the new test fails without the change; nothing built
    expect(types(events)).toEqual(['change_built', 'checks_result', 'job_done']);
    const change = find(events, 'change_built')!;
    expect(change.slowLane).toBe(true);
    const checks = find(events, 'checks_result')!;
    expect(checks.steps.map((s) => [s.name, s.ok])).toEqual([
      ['install', true],
      ['build', true],
      ['typecheck', true],
      ['test', true],
      ['new tests fail without the change', true],
      ['new tests pass with the change', true],
    ]);
    expect(checks.steps.at(-2)!.detail).toContain('src/greeting.test.js -> failed');
    expect(checks.passed).toBe(true);
    expect(readCurrent().buildId).toBe(before);
    // the evidence run left the worktree at the change's commit
    expect(git(path.join(dataDir, 'worktrees', 'fix-21'), 'status', '--porcelain')).toBe('');
    expect(git(path.join(dataDir, 'worktrees', 'fix-21'), 'rev-parse', 'HEAD')).toBe(change.headSha);

    // The branch moves on (another commit), but the control plane names the commit it checked
    const checked = change.headSha;
    cp.setModel(
      oneToolThenDone(
        { type: 'tool_use', id: 'toolu_s4', name: 'write', input: { path: 'docs/later.md', content: '# Later\n' } },
        finalMessage('done', 'Add a note', 'Added a note.'),
      ),
    );
    const repair = await runJob({
      id: 'job-repair-21',
      type: 'repair',
      report: { id: 'rep-21', number: 21, kind: 'bug', title: 'Greeting', body: 'The greeting is wrong.' },
      change: { id: 'chg-21', branch: change.branch },
      enabledBranches: [],
      repair: { reason: 'reviewer', detail: 'Please add a note.' },
      deployedCommit: deployed,
      models: MODELS,
    });
    expect(types(repair)).toEqual(['change_built', 'checks_result', 'job_done']);
    expect(find(repair, 'change_built')!.headSha).not.toBe(checked);

    const rebuilt = await runJob({
      id: 'job-rebuild-21',
      type: 'rebuild',
      enabledBranches: [{ changeId: 'chg-21', branch: change.branch, reportNumber: 21, sha: checked }],
      deployedCommit: deployed,
    });
    expect(types(rebuilt)).toEqual(['build_live', 'job_done']);
    const live = find(rebuilt, 'build_live')!;
    expect(live.changes).toEqual(['chg-21']);
    expect(fs.readFileSync(path.join(buildsDir, live.buildId, 'packages/workspace-runner/dist/greeting.js'), 'utf8')).toContain("'hello'");
    // what came after the checked commit is not in the build
    expect(fs.existsSync(path.join(buildsDir, live.buildId, 'docs/later.md'))).toBe(false);
  });

  it('rebuild: a build without a branch excludes its change', async () => {
    const deployed = fixture.branchHead('main')!;
    const events = await runJob({ id: 'job-rebuild-1', type: 'rebuild', enabledBranches: [], deployedCommit: deployed });
    expect(types(events)).toEqual(['build_live', 'job_done']);
    const live = find(events, 'build_live')!;
    expect(live.changes).toEqual([]);
    expect(live.commit).toBe(deployed);
    expect(readCurrent().buildId).toBe(live.buildId);
    const built = fs.readFileSync(path.join(buildsDir, live.buildId, 'packages/workspace-runner/dist/greeting.js'), 'utf8');
    expect(built).toContain("'helo'");
    expect(fs.existsSync(path.join(buildsDir, live.buildId, 'docs/greeting.md'))).toBe(false);
  });

  it('rejects a second job while busy, cancels, and leaves the clone usable', async () => {
    const deployed = fixture.branchHead('main')!;
    cp.setModel((req) =>
      req.toolResultsInTurn === 0
        ? [{ type: 'tool_use', id: 'toolu_5', name: 'bash', input: { command: 'echo half > half.txt; sleep 60', timeout: 120 } }]
        : [{ type: 'text', text: finalMessage('done', 'x', 'x') }],
    );
    const job: DeveloperJobRequestInput = {
      id: 'job-work-11',
      type: 'work',
      report: { id: 'rep-11', number: 11, kind: 'bug', title: 'Slow', body: 'Slow.' },
      models: MODELS,
    };
    expect((await post('/jobs', job)).status).toBe(202);
    const health = (await (await fetch(`${base}/health`)).json()) as { busy: boolean; jobId: string };
    expect(health).toMatchObject({ busy: true, jobId: 'job-work-11' });

    const second = await post('/jobs', { id: 'job-other', type: 'rebuild' });
    expect(second.status).toBe(409);
    expect((await post('/jobs', job)).status).toBe(202); // the same job again is accepted as a duplicate
    expect((await post('/jobs/job-other/cancel', {})).status).toBe(404);

    // wait until the shell command is running, then cancel
    const marker = path.join(dataDir, 'worktrees', 'fix-11', 'half.txt');
    for (let i = 0; i < 300 && !fs.existsSync(marker); i++) await new Promise((r) => setTimeout(r, 50));
    expect(fs.existsSync(marker)).toBe(true);
    expect(JSON.parse(fs.readFileSync(path.join(dataDir, 'current-job.json'), 'utf8')).id).toBe('job-work-11');
    expect((await post('/jobs/job-work-11/cancel', {})).status).toBe(200);
    const events = await cp.waitForEnd('job-work-11');
    await service.jobs.idle();
    expect(events.at(-1)).toMatchObject({ type: 'job_failed', cancelled: true });
    expect(fixture.branchHead('halley-fix/11-bug')).toBeNull();
    expect(fs.existsSync(path.join(dataDir, 'current-job.json'))).toBe(false);

    const after = await runJob({
      id: 'job-rebuild-2',
      type: 'rebuild',
      enabledBranches: [{ changeId: 'chg-7', branch: 'halley-fix/7-bug' }],
      deployedCommit: deployed,
    });
    expect(types(after)).toEqual(['build_live', 'job_done']);
  });

  it('compatibility: a control plane change since the deployed commit freezes the canary', async () => {
    const before = readCurrent();
    const deployed = fixture.branchHead('main')!;
    fixture.commitToMain({ 'packages/control-plane/src/index.js': "export const controlPlane = 'v3';\n" }, 'Control plane change');
    const events = await runJob({
      id: 'job-rebuild-3',
      type: 'rebuild',
      enabledBranches: [{ changeId: 'chg-7', branch: 'halley-fix/7-bug' }],
      deployedCommit: deployed,
    });
    expect(types(events)).toEqual(['build_frozen', 'job_done']);
    expect(find(events, 'build_frozen')!.reason).toMatch(/next update of Halley/);
    expect(readCurrent()).toEqual(before);

    // once production runs the new commit, builds are handed over again
    const thawed = await runJob({
      id: 'job-rebuild-4',
      type: 'rebuild',
      enabledBranches: [{ changeId: 'chg-7', branch: 'halley-fix/7-bug' }],
      deployedCommit: fixture.branchHead('main')!,
    });
    expect(types(thawed)).toEqual(['build_live', 'job_done']);
  });

  it('rebuild: two changes that clash are named, and nothing is handed over', async () => {
    const before = readCurrent();
    git(fixture.work, 'checkout', '--quiet', '-b', 'halley-fix/20-bug', 'main');
    fs.writeFileSync(path.join(fixture.work, 'packages/workspace-runner/src/greeting.js'), "export const greeting = 'howdy';\n");
    git(fixture.work, 'commit', '--quiet', '-am', 'Other greeting (Report 20)');
    git(fixture.work, 'push', '--quiet', 'origin', 'halley-fix/20-bug');
    git(fixture.work, 'checkout', '--quiet', 'main');
    const events = await runJob({
      id: 'job-rebuild-5',
      type: 'rebuild',
      enabledBranches: [
        { changeId: 'chg-7', branch: 'halley-fix/7-bug', reportNumber: 7 },
        { changeId: 'chg-20', branch: 'halley-fix/20-bug', reportNumber: 20 },
      ],
      deployedCommit: fixture.branchHead('main')!,
    });
    expect(types(events)).toEqual(['job_failed']);
    const failed = find(events, 'job_failed')!;
    expect(failed.conflict).toEqual({ reports: [7, 20] });
    expect(failed.message).toContain('Report 7 and Report 20');
    expect(readCurrent()).toEqual(before);
    expect(fs.readdirSync(buildsDir).filter((n) => n === '.work').flatMap((n) => fs.readdirSync(path.join(buildsDir, n)))).toEqual([]);
  });

  it('keeps only the newest builds plus what the canary runs or last ran well', async () => {
    const all = fs.readdirSync(buildsDir).filter((n) => !n.startsWith('.') && fs.statSync(path.join(buildsDir, n)).isDirectory());
    expect(all.length).toBeLessThanOrEqual(3);
    expect(all).toContain(readCurrent().buildId);
  });
});
