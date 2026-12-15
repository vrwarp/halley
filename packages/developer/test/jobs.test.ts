import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { DeveloperJobRequestSchema, type DeveloperEvent, type DeveloperJobRequestInput } from '@halley/shared';
import type { CompleteRequest, TurnRequest, TurnResult } from '../src/agent.js';
import { CodeRepo } from '../src/git.js';
import { JobRunner } from '../src/jobs.js';
import { CancelledError } from '../src/proc.js';
import { FIXTURE_COMMANDS, FIXTURE_PROTOCOL, makeFixtureRepo, tmpDir, type FixtureRepo } from './helpers.js';

const MODELS = { triage: 'claude-haiku-5-5', developer: 'claude-haiku-5-5' };
const REPORT = { id: 'rep-1', number: 1, kind: 'bug' as const, title: 'T', body: 'B' };

describe('job runner', () => {
  let root: string;
  let fixture: FixtureRepo;
  let dataDir: string;
  let buildsDir: string;
  let events: DeveloperEvent[];
  let complete: (req: CompleteRequest) => Promise<{ ok: boolean; text: string; error?: string }>;
  let runTurn: (req: TurnRequest) => Promise<TurnResult>;
  let runner: JobRunner;

  const make = () =>
    new JobRunner({
      dataDir,
      buildsDir,
      repo: new CodeRepo({ cloneDir: path.join(dataDir, 'clone'), remoteUrl: fixture.bare, baseBranch: 'main' }),
      agent: { complete: (r) => complete(r), runTurn: (r) => runTurn(r) },
      emit: (e) => events.push(e),
      commands: FIXTURE_COMMANDS,
      runE2e: false,
      deployedCommit: fixture.initial,
      expectedProtocol: FIXTURE_PROTOCOL,
      activityIntervalMs: 0,
    });

  async function run(input: DeveloperJobRequestInput): Promise<DeveloperEvent[]> {
    expect(runner.submit(DeveloperJobRequestSchema.parse(input))).toBe('accepted');
    await runner.idle();
    return events.filter((e) => e.jobId === input.id && e.type !== 'progress');
  }
  const final = (status: string, summary = 'S') => `STATUS: ${status}\nCOMMIT: Change a thing\nPROBLEM: P\nSUMMARY: ${summary}`;
  const wt = () => path.join(dataDir, 'worktrees', 'fix-1');

  beforeAll(() => {
    root = tmpDir('jobs');
    fixture = makeFixtureRepo(root);
    dataDir = path.join(root, 'data');
    buildsDir = path.join(root, 'builds');
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));
  beforeEach(() => {
    events = [];
    complete = async () => ({ ok: true, text: '{"outcome":"ready","message":"Soon."}' });
    runTurn = async () => ({ ok: true, text: final('done') });
    runner = make();
  });

  it('reports a job that was in flight when the service stopped, once', async () => {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'current-job.json'), JSON.stringify({ id: 'job-lost', type: 'work' }));
    fs.mkdirSync(path.join(buildsDir, '.work', 'half-made'), { recursive: true });
    await runner.recover();
    expect(events).toEqual([{ type: 'job_failed', jobId: 'job-lost', message: expect.stringMatching(/restarted/) }]);
    expect(fs.existsSync(path.join(dataDir, 'current-job.json'))).toBe(false);
    expect(fs.readdirSync(path.join(buildsDir, '.work'))).toEqual([]);
    events = [];
    await make().recover();
    expect(events).toEqual([]);
  });

  it('runs one job at a time: accepted, duplicate, busy, then idle again', async () => {
    let release: (() => void) | null = null;
    complete = () => new Promise((resolve) => (release = () => resolve({ ok: true, text: '{"outcome":"ready","message":"Soon."}' })));
    const job = DeveloperJobRequestSchema.parse({ id: 'j1', type: 'triage', report: REPORT, models: MODELS });
    expect(runner.busy).toBe(false);
    expect(runner.submit(job)).toBe('accepted');
    expect(runner.busy).toBe(true);
    expect(runner.jobId).toBe('j1');
    expect(runner.submit(job)).toBe('duplicate');
    expect(runner.submit({ ...job, id: 'j2' })).toBe('busy');
    expect(runner.cancel('j2')).toBe(false);
    while (!release) await new Promise((r) => setTimeout(r, 5));
    (release as () => void)();
    await runner.idle();
    expect(runner.busy).toBe(false);
    expect(runner.jobId).toBeNull();
    expect(events.map((e) => e.type)).toEqual(['triage_result', 'job_done']);
    complete = async () => ({ ok: true, text: '{"outcome":"ready","message":"Soon."}' });
    expect(runner.submit({ ...job, id: 'j3' })).toBe('accepted');
    await runner.idle();
  });

  it('is free for the next job by the time the last event of a job goes out', async () => {
    // The control plane sends the next job the moment it hears `job_done`: it must be taken
    const job = DeveloperJobRequestSchema.parse({ id: 'j1', type: 'triage', report: REPORT, models: MODELS });
    const taken: string[] = [];
    const first = new JobRunner({
      dataDir,
      buildsDir,
      repo: new CodeRepo({ cloneDir: path.join(dataDir, 'clone'), remoteUrl: fixture.bare, baseBranch: 'main' }),
      agent: { complete: (r) => complete(r), runTurn: (r) => runTurn(r) },
      emit: (e) => {
        events.push(e);
        if (e.type === 'job_done' && e.jobId === 'j1') taken.push(first.submit({ ...job, id: 'j2' }));
      },
      commands: FIXTURE_COMMANDS,
      runE2e: false,
      deployedCommit: fixture.initial,
      expectedProtocol: FIXTURE_PROTOCOL,
      activityIntervalMs: 0,
    });
    expect(first.submit(job)).toBe('accepted');
    await first.idle();
    expect(taken).toEqual(['accepted']);
    expect(events.filter((e) => e.type === 'job_done').map((e) => e.jobId)).toEqual(['j1', 'j2']);
  });

  it('triage: asks again after an unreadable answer, then takes the report on', async () => {
    const prompts: string[] = [];
    complete = async (req) => {
      prompts.push(req.userPrompt);
      return { ok: true, text: 'I think this is fine.' };
    };
    const out = await run({ id: 'j-t1', type: 'triage', report: REPORT, models: MODELS });
    expect(prompts).toHaveLength(2);
    expect(prompts[1]).toContain('JSON object only');
    expect(out).toEqual([
      { type: 'triage_result', jobId: 'j-t1', outcome: 'ready', message: expect.any(String) },
      { type: 'job_done', jobId: 'j-t1', jobType: 'triage' },
    ]);
  });

  it('triage: a model that cannot be reached fails the job; a question is passed on; an unknown duplicate becomes ready', async () => {
    complete = async () => ({ ok: false, text: '', error: 'HTTP 429 over the cap' });
    expect(await run({ id: 'j-t2', type: 'triage', report: REPORT, models: MODELS })).toEqual([
      // The plain sentence for people, the model's own error for admins
      { type: 'job_failed', jobId: 'j-t2', message: expect.stringMatching(/tried again/), detail: expect.stringContaining('HTTP 429 over the cap') },
    ]);
    complete = async () => ({ ok: true, text: '{"outcome":"question","message":"Which page was it?"}' });
    expect((await run({ id: 'j-t3', type: 'triage', report: REPORT, models: MODELS })).map((e) => e.type)).toEqual(['question', 'job_done']);
    complete = async () => ({ ok: true, text: '{"outcome":"duplicate","message":"Already asked.","duplicateOf":99}' });
    expect((await run({ id: 'j-t4', type: 'triage', report: REPORT, models: MODELS }))[0]).toMatchObject({ type: 'triage_result', outcome: 'ready' });
    complete = async () => ({ ok: true, text: '{"outcome":"needs_control_plane","message":"This will not be fixed today."}' });
    expect((await run({ id: 'j-t5', type: 'triage', report: REPORT, models: MODELS }))[0]).toMatchObject({
      type: 'triage_result',
      outcome: 'needs_control_plane',
      message: 'This will not be fixed today.',
    });
  });

  it('work: nothing changed is a question, or a hand-off to the maintainer when the agent says so', async () => {
    expect((await run({ id: 'j-w1', type: 'work', report: REPORT, models: MODELS })).map((e) => e.type)).toEqual(['question', 'job_done']);
    runTurn = async () => ({ ok: true, text: final('needs_maintainer', 'This will not be fixed today.') });
    expect(await run({ id: 'j-w2', type: 'work', report: REPORT, models: MODELS })).toEqual([
      { type: 'triage_result', jobId: 'j-w2', outcome: 'needs_control_plane', message: 'This will not be fixed today.' },
      { type: 'job_done', jobId: 'j-w2', jobType: 'work' },
    ]);
    runTurn = async () => ({ ok: true, text: final('cannot_reproduce', 'What did you click?') });
    expect((await run({ id: 'j-w3', type: 'work', report: REPORT, models: MODELS }))[0]).toMatchObject({ type: 'triage_result', outcome: 'cannot_reproduce' });
    expect(fixture.branchHead('halley-fix/1-bug')).toBeNull();
  });

  it('work: a change its own author calls incomplete is not put live', async () => {
    runTurn = async (req) => {
      fs.writeFileSync(path.join(req.cwd, 'docs/notes.md'), '# Half done\n');
      return { ok: true, text: final('needs_maintainer', 'Needs more.') };
    };
    const out = await run({ id: 'j-w4', type: 'work', report: REPORT, models: MODELS });
    expect(out.map((e) => e.type)).toEqual(['triage_result', 'job_done']);
    expect(fs.readFileSync(path.join(wt(), 'docs/notes.md'), 'utf8')).toBe('# Notes\n');
    expect(fixture.branchHead('halley-fix/1-bug')).toBeNull();
    expect(fs.existsSync(path.join(buildsDir, 'current.json'))).toBe(false);
  });

  it('work: a failed turn fails the job and leaves the worktree clean', async () => {
    runTurn = async (req) => {
      fs.writeFileSync(path.join(req.cwd, 'half.txt'), 'x');
      return { ok: false, text: '', error: 'model_error' };
    };
    const out = await run({ id: 'j-w5', type: 'work', report: REPORT, models: MODELS });
    expect(out).toEqual([
      { type: 'job_failed', jobId: 'j-w5', message: expect.not.stringMatching(/model_error/), detail: expect.stringContaining('model_error') },
    ]);
    expect(fs.existsSync(path.join(wt(), 'half.txt'))).toBe(false);
    expect(fs.existsSync(path.join(dataDir, 'current-job.json'))).toBe(false);
  });

  it('work: cancelling mid-turn ends in one cancelled job_failed, and the next job runs', async () => {
    runTurn = (req) =>
      new Promise((_resolve, reject) => {
        req.signal?.addEventListener('abort', () => reject(new CancelledError()), { once: true });
      });
    const job = DeveloperJobRequestSchema.parse({ id: 'j-w6', type: 'work', report: REPORT, models: MODELS });
    expect(runner.submit(job)).toBe('accepted');
    for (let i = 0; i < 200 && !fs.existsSync(wt()); i++) await new Promise((r) => setTimeout(r, 25));
    await new Promise((r) => setTimeout(r, 50));
    expect(runner.cancel('j-w6')).toBe(true);
    await runner.idle();
    expect(events.filter((e) => e.type !== 'progress')).toEqual([
      { type: 'job_failed', jobId: 'j-w6', message: expect.any(String), cancelled: true },
    ]);
    events = [];
    runTurn = async (req) => {
      fs.writeFileSync(path.join(req.cwd, 'packages/workspace-runner/src/greeting.js'), "export const greeting = 'hello';\n");
      return { ok: true, text: final('done', 'Fixed.') };
    };
    const out = await run({ id: 'j-w7', type: 'work', report: REPORT, change: { id: 'chg-1' }, models: MODELS });
    expect(out.map((e) => e.type)).toEqual(['change_built', 'build_live', 'job_done']);
    expect(fixture.branchHead('halley-fix/1-bug')).not.toBeNull();
  });

  it('emits activity as progress and passes the models through', async () => {
    let seen: TurnRequest | null = null;
    runTurn = async (req) => {
      seen = req;
      req.onActivity?.('Reading the code');
      return { ok: true, text: final('question', 'Which one?') };
    };
    await run({ id: 'j-w8', type: 'work', report: REPORT, models: { ...MODELS, developer: 'opencode-go/glm-5.3', thinkingLevel: 'high' } });
    expect(seen).toMatchObject({ jobId: 'j-w8', reportId: 'rep-1', model: 'opencode-go/glm-5.3', thinkingLevel: 'high', cwd: wt() });
    expect(seen!.message).toContain('Report 1');
    expect(events.filter((e) => e.type === 'progress').map((e) => e.message)).toContain('Reading the code');
  });
});
