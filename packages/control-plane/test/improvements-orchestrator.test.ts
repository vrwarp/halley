import { afterEach, describe, expect, it } from 'vitest';
import { MAX_JOB_SENDS, MAX_REPAIR_ATTEMPTS, TEXT, withinWorkingHours } from '../src/improvements/orchestrator.js';
import { makeHarness, okReviewer, toLive } from './helpers/improvements-fixture.js';
import { cleanupTestDbs } from './helpers/safety-fixtures.js';

afterEach(cleanupTestDbs);

const SHA_A = 'a'.repeat(40);
const SHA_B = 'b'.repeat(40);
const passed = { type: 'checks_result' as const, passed: true, steps: [{ name: 'test', ok: true, detail: '' }] };
const notPassed = { type: 'checks_result' as const, passed: false, steps: [{ name: 'test', ok: false, detail: 'save.test.ts: expected 1, got 2' }] };

const bodies = (h: ReturnType<typeof makeHarness>, reportId: string) => h.store.listMessages(reportId).map((m) => m.body);

describe('improvements orchestrator: from report to ready', () => {
  it('walks a bug through triage, work, live, checks and the reviewer', async () => {
    const h = makeHarness();
    const report = await h.file();
    expect(h.store.getReport(report.id)!.status).toBe('triage');
    expect(h.developer.last().type).toBe('triage');
    expect(h.developer.last().models).toEqual({ triage: 'claude-triage', developer: 'opencode-go/glm-5.3', review: 'claude-review' });

    await h.emit({ type: 'progress', message: 'Reading the report' });
    expect(h.store.getReport(report.id)!.progress_text).toBe('Reading the report');
    await h.emit({ type: 'triage_result', outcome: 'ready', message: 'I can fix this.' });
    expect(h.store.getReport(report.id)!.status).toBe('queued');
    // The developer is still on triage: nothing new is sent until it says it is done
    expect(h.developer.jobs).toHaveLength(1);
    await h.done();
    expect(h.developer.last().type).toBe('work');
    expect(h.store.getReport(report.id)!.status).toBe('working');

    const change = h.store.getChangeByReport(report.id)!;
    expect(h.developer.last().change).toEqual({ id: change.id });
    await h.emit({
      type: 'change_built',
      branch: 'halley-fix/1',
      headSha: SHA_A,
      summary: 'Make the save button work again.',
      files: [{ path: 'packages/web/src/save.ts', status: 'M' }],
      slowLane: false,
    });
    expect(h.store.getChange(change.id)!.state).toBe('building');
    expect(h.prs.calls).toContain(`publish:${change.id}`);
    // Fast lane: the reviewer waits until the change is live
    expect(h.reviewerCalls.n).toBe(0);

    await h.emit({ type: 'build_live', buildId: 'build-1', commit: 'c'.repeat(40), changes: [change.id] });
    expect(h.store.getChange(change.id)!.state).toBe('checking');
    expect(h.store.getReport(report.id)!.status).toBe('checking');
    expect(bodies(h, report.id)).toContain(TEXT.live);
    expect(h.emails).toContain('readyToTry');
    expect(h.store.pendingInvitation('ann@example.com')?.change_id).toBe(change.id);
    expect(h.reviewerCalls.n).toBe(1);
    expect(h.store.currentBuild()?.id).toBe('build-1');

    await h.done();
    expect(h.developer.last().type).toBe('checks');
    // The build is pinned to the commit the control plane knows, not to wherever the branch is
    expect(h.developer.last().enabledBranches).toEqual([{ changeId: change.id, branch: 'halley-fix/1', reportNumber: 1, sha: SHA_A }]);
    await h.emit(passed);
    await h.done();
    expect(h.store.getChange(change.id)!.state).toBe('ready');
    expect(h.store.getReport(report.id)!.status).toBe('ready');
    expect(bodies(h, report.id)).toContain(TEXT.ready);
    expect(h.prs.calls).toContain(`ready:${change.id}`);
    // The reviewer's cost counts toward the day
    expect(h.store.spentOn()).toBeCloseTo(0.01);
  });

  it('ignores repeated events and events of finished jobs; refuses unknown and malformed ones', async () => {
    const h = makeHarness();
    const report = await h.file();
    const triageId = h.developer.current!;
    await h.emit({ type: 'triage_result', outcome: 'ready', message: 'I can fix this.' });
    await h.emit({ type: 'triage_result', outcome: 'site_content', message: 'Changed my mind.' });
    expect(h.store.getReport(report.id)!.status).toBe('queued');
    expect(h.store.listJobs('queued').filter((j) => j.type === 'work')).toHaveLength(1);
    await h.done();
    // A late retry of an event of the finished triage job
    expect(await h.emit({ type: 'triage_result', outcome: 'site_content', message: 'Late.', jobId: triageId })).toBe('ok');
    expect(h.store.getReport(report.id)!.status).toBe('working');
    expect(await h.orchestrator.handleEvent({ type: 'job_done', jobId: 'nobody-knows', jobType: 'work' })).toBe('unknown_job');
    expect(await h.orchestrator.handleEvent({ type: 'triage_result', jobId: triageId })).toBe('invalid');
    expect(await h.orchestrator.handleEvent('nonsense')).toBe('invalid');
  });

  it('handles each triage outcome', async () => {
    const h = makeHarness();
    const first = await h.file('bug', 'ann@example.com', 'Save does nothing');
    await toLive(h, first);
    await h.emit(passed);
    await h.done();

    // Duplicate: closed, the reporter follows the first report and is invited to its live change
    const dup = await h.file('bug', 'bob@example.com', 'Saving is broken');
    await h.emit({ type: 'triage_result', outcome: 'duplicate', message: 'Same as report 1.', duplicateOf: first.id });
    await h.done();
    expect(h.store.getReport(dup.id)).toMatchObject({ status: 'closed', duplicate_of: first.id });
    expect(h.store.listFollowers(first.id)).toContain('bob@example.com');
    expect(h.store.pendingInvitation('bob@example.com')?.report_id).toBe(first.id);

    // Website content: closed with directions
    const site = await h.file('bug', 'bob@example.com', 'Typo on the home page');
    await h.emit({ type: 'triage_result', outcome: 'site_content', message: 'This is website text.' });
    await h.done();
    expect(h.store.getReport(site.id)!.status).toBe('closed');
    expect(bodies(h, site.id)).toContain(TEXT.siteContentNoDraft);

    // Needs the control plane: the admins are told, in plain words
    const cp = await h.file('feature', 'bob@example.com', 'A new login screen');
    await h.emit({ type: 'triage_result', outcome: 'needs_control_plane', message: 'This needs the control plane.' });
    await h.done();
    expect(h.store.getReport(cp.id)!.status).toBe('needs_maintainer');
    expect(bodies(h, cp.id)).toContain(TEXT.notToday);
    expect(h.emails).toContain('needsMaintainer');

    // Contradicts a live change: the editors choose; a contributor's message is not an answer
    const contra = await h.file('feature', 'bob@example.com', 'Remove the save button');
    await h.emit({ type: 'triage_result', outcome: 'contradicts', message: 'This undoes report 1.', duplicateOf: first.id });
    await h.done();
    expect(h.store.getReport(contra.id)).toMatchObject({ status: 'question', question_audience: 'editors' });
    expect(h.store.listMessages(contra.id).find((m) => m.kind === 'question')?.audience).toBe('editors');
    // What it goes against is either live or only asked for; the words say which
    const question = h.store.listMessages(contra.id).find((m) => m.kind === 'question')!.body;
    const firstIsLive = Boolean(h.store.getChangeByReport(first.id)?.live_at);
    expect(question).toContain(firstIsLive ? 'which is already live' : 'which someone else asked for');
    expect(bodies(h, contra.id)).toContain(firstIsLive ? TEXT.contradicts : TEXT.contradictsOpen);

    // A duplicate of nothing known is treated as ready
    const lone = await h.file('bug', 'bob@example.com', 'Something else');
    await h.emit({ type: 'triage_result', outcome: 'duplicate', message: 'Hm.', duplicateOf: 'no-such-report' });
    expect(h.store.getReport(lone.id)!.status).toBe('queued');
  });

  it('asks the reporter, resumes on the answer, and goes ahead on its best guess after the timeout', async () => {
    const h = makeHarness();
    const report = await h.file();
    await h.emit({ type: 'triage_result', outcome: 'cannot_reproduce', message: 'Which page were you on?' });
    await h.done();
    expect(h.store.getReport(report.id)).toMatchObject({ status: 'question', question_stage: 'triage' });
    expect(h.emails).toContain('question');
    expect(h.developer.jobs).toHaveLength(1);

    await h.orchestrator.postMessage(report.id, 'ann@example.com', 'On the events page.');
    await h.orchestrator.idle();
    expect(h.store.getReport(report.id)!.status).toBe('triage');
    expect(h.developer.last().type).toBe('triage');
    expect(h.developer.last().thread?.map((m) => m.kind)).toEqual(['question', 'answer']);

    // A question during the work; nobody answers
    await h.emit({ type: 'triage_result', outcome: 'ready', message: 'Thanks.' });
    await h.done();
    await h.emit({ type: 'question', message: 'Should it also save drafts?' });
    await h.emit({ type: 'question', message: 'Should it also save drafts?' });
    expect(h.store.listMessages(report.id).filter((m) => m.kind === 'question')).toHaveLength(2);
    await h.done();
    expect(h.store.getReport(report.id)).toMatchObject({ status: 'question', question_stage: 'work' });
    await h.clock.advance(8 * 24 * 60 * 60_000);
    await h.orchestrator.tick();
    await h.orchestrator.idle();
    expect(h.store.getReport(report.id)).toMatchObject({ status: 'working', best_guess: 1 });
    expect(bodies(h, report.id)).toContain(TEXT.bestGuess);
    expect(h.developer.last().type).toBe('work');
  });

  it('closes an unanswered question when the setting says so', async () => {
    const h = makeHarness();
    h.store.updateSettings({ questionTimeoutAction: 'close', questionTimeoutDays: 2 });
    const report = await h.file();
    await h.emit({ type: 'question', message: 'Which page?' });
    await h.done();
    await h.clock.advance(3 * 24 * 60 * 60_000);
    await h.orchestrator.tick();
    expect(h.store.getReport(report.id)!.status).toBe('closed');
    expect(bodies(h, report.id)).toContain(TEXT.closedNoAnswer);
    // Answering opens it again
    await h.orchestrator.postMessage(report.id, 'ann@example.com', 'The events page.');
    await h.orchestrator.idle();
    expect(h.store.getReport(report.id)!.status).toBe('triage');
  });
});

describe('improvements orchestrator: the queue', () => {
  it('orders rebuilds, repairs, checks, triage, then bugs before features', async () => {
    const h = makeHarness();
    const live = await h.file('bug', 'ann@example.com', 'First');
    const changeId = await toLive(h, live);
    // The developer now has the checks job of the first report. Queue one of everything behind it.
    const feature = await h.file('feature', 'ann@example.com', 'A feature');
    const bug = await h.file('bug', 'ann@example.com', 'A bug');
    h.store.cancelQueuedJobs(feature.id);
    h.store.cancelQueuedJobs(bug.id);
    h.store.enqueueJob({ type: 'work', reportId: feature.id });
    h.store.enqueueJob({ type: 'work', reportId: bug.id });
    const fresh = await h.file('bug', 'ann@example.com', 'Needs triage');
    await h.orchestrator.setChangeEnabled(changeId, false, 'ann@example.com');
    await h.orchestrator.setChangeEnabled(changeId, true, 'ann@example.com');
    await h.emit(notPassed);
    expect(h.store.listJobs('queued').map((j) => j.type).sort()).toEqual(['rebuild', 'repair', 'triage', 'work', 'work']);

    const order: string[] = [];
    for (let i = 0; i < 5; i++) {
      await h.done();
      const job = h.developer.last();
      order.push(job.type === 'work' ? `work:${job.report?.id === bug.id ? 'bug' : 'feature'}` : job.type);
      if (job.type === 'triage') expect(job.report?.id).toBe(fresh.id);
    }
    expect(order).toEqual(['rebuild', 'repair', 'triage', 'work:bug', 'work:feature']);
  });

  it('sends nothing while paused, and resumes', async () => {
    const h = makeHarness();
    h.store.updateSettings({ developerPaused: true });
    const report = await h.file();
    expect(h.developer.jobs).toHaveLength(0);
    expect(h.orchestrator.developerStatus()).toMatchObject({ state: 'paused', queued: 1 });
    h.store.updateSettings({ developerPaused: false, pausedUntil: new Date(h.clock.now() + 60 * 60_000).toISOString() });
    await h.orchestrator.settingsChanged();
    expect(h.developer.jobs).toHaveLength(0);
    await h.clock.advance(61 * 60_000);
    await h.orchestrator.tick();
    expect(h.developer.last().report?.id).toBe(report.id);
    expect(h.orchestrator.developerStatus()).toMatchObject({ state: 'working', currentReportNumber: 1 });
  });

  it('holds the queue at the daily cap, tells the reporter once, and starts again the next day', async () => {
    const h = makeHarness();
    h.store.recordSpend({ reportId: null, purpose: 'developer', provider: 'anthropic', model: 'm', costUsd: 10, inputTokens: 1, outputTokens: 1 });
    expect(h.orchestrator.allowanceFor('anthropic').allowed).toBe(false);
    const report = await h.file();
    await h.orchestrator.tick();
    await h.orchestrator.idle();
    expect(h.developer.jobs).toHaveLength(0);
    expect(bodies(h, report.id).filter((b) => b === TEXT.tomorrow)).toHaveLength(1);
    expect(h.emails.filter((e) => e === 'capReached')).toHaveLength(1);
    expect(h.orchestrator.developerStatus()).toMatchObject({ state: 'held', message: TEXT.tomorrow });
    for (const text of Object.values(TEXT)) expect(text).not.toMatch(/budget|withdrawn|failed checks/i);

    await h.clock.advance(24 * 60 * 60_000);
    await h.orchestrator.tick();
    expect(h.developer.last().type).toBe('triage');
  });

  it('keeps the developer to its share of the subscription', async () => {
    const h = makeHarness();
    h.store.updateSettings({ subscriptionShare: 0.5 });
    h.store.recordSpend({ reportId: null, purpose: 'developer', provider: 'opencode-go', model: 'm', costUsd: 5, inputTokens: 1, outputTokens: 1 });
    expect(h.orchestrator.allowanceFor('opencode-go').allowed).toBe(false);
    expect(h.orchestrator.allowanceFor('anthropic').allowed).toBe(true);
  });

  it('outside the working hours only triage and rebuilds run', async () => {
    const h = makeHarness();
    // The fake clock starts at midnight UTC
    h.store.updateSettings({ workingHours: { start: '08:00', end: '18:00', timeZone: 'UTC' } });
    const report = await h.file();
    expect(h.developer.last().type).toBe('triage');
    await h.emit({ type: 'triage_result', outcome: 'ready', message: 'ok' });
    await h.done();
    expect(h.developer.jobs).toHaveLength(1);
    expect(h.orchestrator.developerStatus().state).toBe('held');
    await h.clock.advance(9 * 60 * 60_000);
    await h.orchestrator.tick();
    expect(h.developer.last()).toMatchObject({ type: 'work', report: { id: report.id } });

    expect(withinWorkingHours({ start: '22:00', end: '06:00', timeZone: 'UTC' }, Date.parse('2026-01-01T23:30:00Z'))).toBe(true);
    expect(withinWorkingHours({ start: '22:00', end: '06:00', timeZone: 'UTC' }, Date.parse('2026-01-01T12:00:00Z'))).toBe(false);
    expect(withinWorkingHours({ start: '08:00', end: '18:00', timeZone: 'Not/AZone' }, 0)).toBe(true);
  });

  it('does nothing with the queue at level reports, and emails the admins about a new report', async () => {
    const h = makeHarness({ level: 'reports' });
    const report = await h.file();
    expect(h.store.getReport(report.id)!.status).toBe('filed');
    expect(h.store.listJobs('queued')).toHaveLength(0);
    expect(h.emails).toEqual(['newReport']);
    await h.orchestrator.tick();
    expect(h.developer.jobs).toHaveLength(0);
  });
});

describe('improvements orchestrator: when a change does not hold up', () => {
  it('asks for a repair twice, then takes the change off, emailing its users first', async () => {
    const h = makeHarness();
    const report = await h.file();
    const changeId = await toLive(h, report);
    for (let attempt = 1; attempt <= MAX_REPAIR_ATTEMPTS; attempt++) {
      await h.emit(notPassed);
      await h.done();
      const repair = h.developer.last();
      expect(repair).toMatchObject({ type: 'repair', repair: { reason: 'checks' } });
      expect(repair.repair?.detail).toContain('expected 1, got 2');
      // The change stays on the improved version while it is corrected
      expect(h.store.getChange(changeId)!.state).toBe('checking');
      expect(repair.enabledBranches).toHaveLength(1);
      const sha = String(attempt).repeat(40);
      await h.emit({ type: 'change_built', branch: 'halley-fix/1', headSha: sha, summary: 'Second try.', files: [], slowLane: false });
      expect(h.store.getChange(changeId)).toMatchObject({ head_sha: sha, checks_json: null });
      await h.emit({ type: 'build_live', buildId: `b-${attempt}`, commit: sha, changes: [changeId] });
      await h.done();
      expect(h.developer.last().type).toBe('checks');
    }
    expect(bodies(h, report.id).filter((b) => b === TEXT.fixing)).toHaveLength(2);
    h.emails.length = 0;
    await h.emit(notPassed);
    expect(h.store.getChange(changeId)!.state).toBe('withdrawn');
    expect(h.store.getReport(report.id)!.status).toBe('withdrawn');
    expect(h.emails.indexOf('beforeRemoval')).toBe(0);
    expect(h.emails).toContain('changeRemoved');
    expect(bodies(h, report.id).at(-1)).toMatch(/taken off the improved version\. Why: /);
    // The next build no longer contains it
    await h.done();
    expect(h.developer.last()).toMatchObject({ type: 'rebuild', enabledBranches: [] });
  });

  it('asks for a repair when the reviewer has concerns, and ignores a verdict on an older commit', async () => {
    let verdict = '{"ok": false, "concerns": ["The new test never calls the changed function."]}';
    const h = makeHarness({
      reviewer: async () => ({ text: verdict, provider: 'anthropic', model: 'claude-review', costUsd: 0, inputTokens: 0, outputTokens: 0 }),
    });
    const report = await h.file();
    const changeId = await toLive(h, report);
    // The repair goes ahead of the checks that were waiting
    expect(h.store.listJobs('queued').map((j) => j.type)).toEqual(['checks']);
    expect(h.developer.last().repair).toMatchObject({ reason: 'reviewer' });
    expect(h.developer.last().repair?.detail).toContain('never calls the changed function');
    verdict = '{"ok": true, "concerns": []}';
    await h.emit({ type: 'change_built', branch: 'halley-fix/1', headSha: SHA_B, summary: 'Better test.', files: [], slowLane: false });
    await h.emit({ type: 'build_live', buildId: 'b2', commit: SHA_B, changes: [changeId] });
    await h.done();
    await h.emit(passed);
    await h.done();
    expect(h.store.getChange(changeId)!.state).toBe('ready');
  });

  it('holds back a change with private text and asks the developer to redo it', async () => {
    const h = makeHarness();
    const report = await h.file();
    h.prs.publishOutcome = {
      status: 'private',
      scan: { ok: false, findings: [{ kind: 'passage', where: 'the diff', source: 'the report', excerpt: 'my daughter is ill' }] },
    } as never;
    await h.emit({ type: 'triage_result', outcome: 'ready', message: 'ok' });
    await h.done();
    await h.emit({ type: 'change_built', branch: 'halley-fix/1', headSha: SHA_A, summary: 's', files: [], slowLane: false });
    expect(h.store.listAudit().map((a) => a.action)).toContain('privacy.blocked');
    const repair = h.store.listJobs('queued').find((j) => j.type === 'repair');
    expect(repair?.payload_json).toContain('reviewer');
    expect(h.store.getReport(report.id)!.status).toBe('working');
  });

  it('keeps a blocked change for the maintainer and tells the reporter it will not be fixed today', async () => {
    const h = makeHarness();
    const report = await h.file();
    await h.emit({ type: 'triage_result', outcome: 'ready', message: 'ok' });
    await h.done();
    const change = h.store.getChangeByReport(report.id)!;
    await h.emit({
      type: 'change_built',
      branch: 'halley-fix/1',
      headSha: SHA_A,
      summary: 'Touches the control plane.',
      files: [{ path: 'packages/control-plane/src/index.ts', status: 'M' }],
      slowLane: true,
      blocked: { rule: 'control_plane', paths: ['packages/control-plane/src/index.ts'] },
    });
    await h.done();
    expect(h.store.getChange(change.id)!.state).toBe('blocked');
    expect(h.store.getReport(report.id)!.status).toBe('needs_maintainer');
    expect(bodies(h, report.id)).toContain(TEXT.blocked);
    expect(h.prs.calls).toContain(`publish:${change.id}`);
    expect(h.orchestrator.enabledBranches()).toEqual([]);
    // The change is written and waits for the maintainer: trying again would only redo it
    expect(h.store.canRetryReport(h.store.getReport(report.id)!)).toBe(false);
    expect((await h.orchestrator.retryReport(report.id, { email: 'admin@church.org', name: 'Pastor Mark' })).ok).toBe(false);
  });

  it('slow lane: reviewed when built, in a build only after its checks and the reviewer, ready when live', async () => {
    const h = makeHarness();
    const report = await h.file();
    await h.emit({ type: 'triage_result', outcome: 'ready', message: 'ok' });
    await h.done();
    const change = h.store.getChangeByReport(report.id)!;
    await h.emit({ type: 'change_built', branch: 'halley-fix/1', headSha: SHA_A, summary: 's', files: [], slowLane: true });
    expect(h.reviewerCalls.n).toBe(1);
    expect(h.orchestrator.enabledBranches()).toEqual([]);
    // The developer checks it in the same job and does not build it
    await h.emit(passed);
    expect(h.store.getChange(change.id)).toMatchObject({ state: 'building', verified_sha: SHA_A });
    expect(h.orchestrator.enabledBranches()).toEqual([{ changeId: change.id, branch: 'halley-fix/1', reportNumber: 1, sha: SHA_A }]);
    await h.done();
    // Both passed: now the control plane asks for a build that names the checked commit
    const rebuild = h.developer.last();
    expect(rebuild).toMatchObject({ type: 'rebuild', enabledBranches: [{ changeId: change.id, sha: SHA_A }] });
    expect(h.store.pendingInvitation('ann@example.com')).toBeNull();
    await h.emit({ type: 'build_live', buildId: 'b1', commit: SHA_A, changes: [change.id] });
    await h.done();
    expect(h.store.getChange(change.id)!.state).toBe('ready');
    expect(h.store.pendingInvitation('ann@example.com')?.change_id).toBe(change.id);
    expect(h.store.listJobs('queued')).toHaveLength(0);
    // No second round of checks for a change that was checked before it went live
    expect(h.developer.jobs.filter((j) => j.type === 'checks')).toHaveLength(0);
  });

  it('slow lane: checks alone do not put it in a build; the reviewer has to pass it too', async () => {
    let release!: (text: string) => void;
    const held = new Promise<string>((resolve) => (release = resolve));
    const h = makeHarness({ reviewer: async (req) => ({ ...(await okReviewer(req)), text: await held }) });
    const report = await h.file();
    await h.emit({ type: 'triage_result', outcome: 'ready', message: 'ok' });
    await h.done();
    const change = h.store.getChangeByReport(report.id)!;
    const built = h.orchestrator.handleEvent({
      type: 'change_built',
      jobId: h.developer.current!,
      branch: 'halley-fix/1',
      headSha: SHA_A,
      summary: 's',
      files: [],
      slowLane: true,
    });
    await built;
    await h.orchestrator.handleEvent({ ...passed, jobId: h.developer.current! });
    // Checks passed, the reviewer has not answered: still in no build
    expect(h.orchestrator.enabledBranches()).toEqual([]);
    expect(h.store.getChange(change.id)!.verified_sha).toBeNull();
    release('{"ok": true, "concerns": []}');
    await h.orchestrator.idle();
    expect(h.orchestrator.enabledBranches()).toEqual([{ changeId: change.id, branch: 'halley-fix/1', reportNumber: 1, sha: SHA_A }]);
    await h.done();
    expect(h.developer.last().type).toBe('rebuild');
  });

  it('slow lane: a later commit is not built until it has been checked and reviewed itself', async () => {
    const h = makeHarness();
    const report = await h.file();
    await h.emit({ type: 'triage_result', outcome: 'ready', message: 'ok' });
    await h.done();
    const change = h.store.getChangeByReport(report.id)!;
    await h.emit({ type: 'change_built', branch: 'halley-fix/1', headSha: SHA_A, summary: 's', files: [], slowLane: true });
    await h.emit(passed);
    await h.done();
    await h.emit({ type: 'build_live', buildId: 'b1', commit: SHA_A, changes: [change.id] });
    await h.done();
    // The maintainer asks for more; the developer commits again on the branch
    await h.orchestrator.requestRework(change.id, 'maintainer@example.com', 'Please rename the helper.');
    await h.orchestrator.idle();
    expect(h.developer.last().type).toBe('repair');
    await h.emit({ type: 'change_built', branch: 'halley-fix/1', headSha: SHA_B, summary: 's2', files: [], slowLane: true });
    // Until the new commit has passed, builds keep the commit that was checked
    expect(h.orchestrator.enabledBranches()).toEqual([{ changeId: change.id, branch: 'halley-fix/1', reportNumber: 1, sha: SHA_A }]);
    await h.emit(passed);
    expect(h.orchestrator.enabledBranches()).toEqual([{ changeId: change.id, branch: 'halley-fix/1', reportNumber: 1, sha: SHA_B }]);
  });

  it('a frozen improved version: one email, the report waits, and a later build clears it', async () => {
    const h = makeHarness({ config: { deployedCommit: 'd'.repeat(40) } });
    const report = await h.file();
    await h.emit({ type: 'triage_result', outcome: 'ready', message: 'ok' });
    await h.done();
    await h.emit({ type: 'build_frozen', reason: 'Production is older than the change needs.' });
    await h.done();
    expect(h.store.getFrozen()?.reason).toContain('Production is older');
    expect(bodies(h, report.id)).toContain(TEXT.frozen);
    expect(h.emails.filter((e) => e === 'canaryFrozen')).toHaveLength(1);
    // After an update of production the start-up pass asks for a fresh build, once
    await h.orchestrator.onStart();
    await h.orchestrator.pump();
    expect(h.developer.last().type).toBe('rebuild');
    await h.orchestrator.onStart();
    expect(h.store.listJobs('queued')).toHaveLength(0);
    await h.emit({ type: 'build_live', buildId: 'b9', commit: SHA_A, changes: [] });
    expect(h.store.getFrozen()).toBeNull();
  });

  it('a conflict asks the newest of the clashing changes to adapt', async () => {
    const h = makeHarness();
    const one = await h.file('bug', 'ann@example.com', 'One');
    const firstChange = await toLive(h, one);
    await h.emit(passed);
    await h.done();
    await h.clock.advance(1000);
    const two = await h.file('bug', 'ann@example.com', 'Two');
    const secondChange = await toLive(h, two, SHA_B);
    await h.emit(passed);
    await h.done();
    await h.orchestrator.setChangeEnabled(firstChange, false, 'ann@example.com');
    expect(h.developer.last().type).toBe('rebuild');
    const id = h.developer.current!;
    h.developer.current = null;
    await h.emit({ type: 'job_failed', message: 'merge conflict', conflict: { reports: [1, 2] }, jobId: id });
    expect(h.developer.last()).toMatchObject({ type: 'repair', repair: { reason: 'conflict' }, change: { id: secondChange } });
  });
});

describe('improvements orchestrator: the improved version takes or refuses a build', () => {
  const built = (h: ReturnType<typeof makeHarness>) =>
    h.emit({ type: 'change_built', branch: 'halley-fix/1', headSha: SHA_A, summary: 'Fix.', files: [], slowLane: false });

  it('a build is live once the launcher runs it and calls it good; then the move drill runs', async () => {
    const drills: string[] = [];
    const h = makeHarness({
      canaryBuildState: async () => 'running',
      moveDrill: async (buildId) => {
        drills.push(buildId);
        return { ok: true, steps: [{ name: 'move to improved', ok: true, detail: '' }] };
      },
    });
    const report = await h.file();
    await h.emit({ type: 'triage_result', outcome: 'ready', message: 'ok' });
    await h.done();
    const change = h.store.getChangeByReport(report.id)!;
    await built(h);
    await h.emit({ type: 'build_live', buildId: 'b1', commit: SHA_A, changes: [change.id] });
    expect(h.store.getChange(change.id)!.state).toBe('checking');
    expect(h.store.pendingInvitation('ann@example.com')?.change_id).toBe(change.id);
    expect(drills).toEqual(['b1']);
    expect(h.store.listAudit(50).map((a) => a.action)).toContain('drill.passed');
    await h.done();
    expect(h.developer.last().type).toBe('checks');
  });

  it('a failed drill holds the invitations and tells the admins once; a drill that passes later sends them', async () => {
    let drillOk = false;
    const h = makeHarness({
      canaryBuildState: async () => 'running',
      moveDrill: async () =>
        drillOk
          ? { ok: true, steps: [{ name: 'move back', ok: true, detail: '' }] }
          : { ok: false, steps: [{ name: 'move back', ok: false, detail: 'the copy differs' }] },
    });
    const report = await h.file();
    await h.emit({ type: 'triage_result', outcome: 'ready', message: 'ok' });
    await h.done();
    const change = h.store.getChangeByReport(report.id)!;
    await built(h);
    await h.emit({ type: 'build_live', buildId: 'b1', commit: SHA_A, changes: [change.id] });
    const row = h.store.listAudit(50).find((a) => a.action === 'drill.failed')!;
    expect(row.summary).toContain('step "move back"');
    // The change itself runs and is checked; what waits is asking people over
    expect(h.store.getChange(change.id)!.state).toBe('checking');
    expect(h.store.pendingInvitation('ann@example.com')).toBeNull();
    expect(bodies(h, report.id)).not.toContain(TEXT.live);
    expect(h.emails).not.toContain('readyToTry');
    expect(h.emails.filter((e) => e === 'moveDrillFailed')).toHaveLength(1);
    expect(h.orchestrator.invitationsHeld()).toBe(true);

    // A second report goes live in a build whose drill passes: both reporters are invited now
    drillOk = true;
    await h.done();
    await h.emit(passed);
    await h.done();
    const second = await h.file('bug', 'bea@example.com', 'The list is empty');
    await h.emit({ type: 'triage_result', outcome: 'ready', message: 'ok' });
    await h.done();
    const other = h.store.getChangeByReport(second.id)!;
    await h.emit({ type: 'change_built', branch: 'halley-fix/2', headSha: SHA_B, summary: 'Fix.', files: [], slowLane: false });
    await h.emit({ type: 'build_live', buildId: 'b2', commit: SHA_B, changes: [change.id, other.id] });
    expect(h.store.pendingInvitation('ann@example.com')?.change_id).toBe(change.id);
    expect(h.store.pendingInvitation('bea@example.com')?.change_id).toBe(other.id);
    expect(bodies(h, report.id)).toContain(TEXT.live);
    expect(h.emails.filter((e) => e === 'readyToTry')).toHaveLength(2);
    expect(h.emails.filter((e) => e === 'moveDrillFailed')).toHaveLength(1);
    expect(h.orchestrator.invitationsHeld()).toBe(false);
  });

  it('a build the launcher gave up on is not live: nobody is invited and the developer gets it back', async () => {
    const drills: string[] = [];
    const h = makeHarness({
      canaryBuildState: async () => 'failed',
      moveDrill: async (buildId) => {
        drills.push(buildId);
        return { ok: true, steps: [] };
      },
    });
    const report = await h.file();
    await h.emit({ type: 'triage_result', outcome: 'ready', message: 'ok' });
    await h.done();
    const change = h.store.getChangeByReport(report.id)!;
    await built(h);
    await h.emit({ type: 'build_live', buildId: 'b1', commit: SHA_A, changes: [change.id] });
    expect(h.store.getChange(change.id)!.live_at).toBeNull();
    expect(h.store.pendingInvitation('ann@example.com')).toBeNull();
    expect(h.emails).not.toContain('readyToTry');
    expect(drills).toEqual([]);
    expect(h.store.listAudit(50).map((a) => a.action)).toContain('canary.build_rejected');
    await h.done();
    const repair = h.developer.last();
    expect(repair).toMatchObject({ type: 'repair', repair: { reason: 'checks' } });
    expect(repair.repair?.detail).toContain('did not stay up');
  });
});

describe('improvements orchestrator: a refused build with several new changes', () => {
  /** Two changes that are live, turned off (a build without them is kept), and turned on again together. */
  async function twoTurnedOnAgain(states: Record<string, 'running' | 'failed'>) {
    const h = makeHarness({ canaryBuildState: async (buildId) => states[buildId] ?? 'running' });
    const first = await h.file();
    const a = await toLive(h, first);
    await h.emit(passed);
    await h.done();
    const second = await h.file('bug', 'bea@example.com', 'The list is empty');
    await h.emit({ type: 'triage_result', outcome: 'ready', message: 'ok' });
    await h.done();
    const b = h.store.getChangeByReport(second.id)!.id;
    await h.emit({ type: 'change_built', branch: 'halley-fix/2', headSha: SHA_B, summary: 'Fix.', files: [], slowLane: false });
    await h.emit({ type: 'build_live', buildId: 'both', commit: SHA_B, changes: [a, b] });
    await h.done();
    await h.emit(passed);
    await h.done();
    h.db.upsertUser({ email: 'bob@example.com', name: 'Bob', picture: null });
    await h.orchestrator.setChangeEnabled(a, false, 'bob@example.com');
    await h.orchestrator.setChangeEnabled(b, false, 'bob@example.com');
    // The first build still held the second change; the one after it holds neither
    await h.emit({ type: 'build_live', buildId: 'one', commit: SHA_B, changes: [b] });
    await h.done();
    await h.emit({ type: 'build_live', buildId: 'none', commit: SHA_A, changes: [] });
    // Both are turned on while the developer is still busy: one build brings both back
    await h.orchestrator.setChangeEnabled(a, true, 'bob@example.com');
    await h.orchestrator.setChangeEnabled(b, true, 'bob@example.com');
    await h.done();
    expect(h.developer.last()).toMatchObject({ type: 'rebuild' });
    expect(h.developer.last().enabledBranches.map((e) => e.changeId)).toEqual([a, b]);
    return { h, a, b, first, second };
  }

  it('tries each one on top of what runs, and gives only the one that is refused back to the developer', async () => {
    const { h, a, b, second } = await twoTurnedOnAgain({ again: 'failed', 'try-b': 'failed' });
    await h.emit({ type: 'build_live', buildId: 'again', commit: SHA_B, changes: [a, b] });
    // Nobody is blamed yet: both are kept out of ordinary builds and tried one at a time
    expect(h.developer.jobs.filter((j) => j.type === 'repair')).toHaveLength(0);
    expect([...h.orchestrator.heldChanges()].sort()).toEqual([a, b].sort());
    expect(h.store.listAudit(50).map((x) => x.action)).toContain('canary.bisect_started');
    await h.done();
    expect(h.developer.last()).toMatchObject({ type: 'rebuild' });
    expect(h.developer.last().enabledBranches.map((e) => e.changeId)).toEqual([a]);
    await h.emit({ type: 'build_live', buildId: 'try-a', commit: SHA_A, changes: [a] });
    expect(h.orchestrator.heldChanges().has(a)).toBe(false);
    await h.done();
    // The second is tried together with the first, which is known to run
    expect(h.developer.last()).toMatchObject({ type: 'rebuild' });
    expect(h.developer.last().enabledBranches.map((e) => e.changeId)).toEqual([a, b]);
    await h.emit({ type: 'build_live', buildId: 'try-b', commit: SHA_B, changes: [a, b] });
    await h.done();
    const done = h.store.listAudit(50).find((x) => x.action === 'canary.bisect_done')!;
    expect(done.summary).toContain(`Report ${second.number}`);
    expect(h.orchestrator.heldChanges().has(b)).toBe(true);
    expect(h.orchestrator.enabledBranches().map((e) => e.changeId)).toEqual([a]);
    const repairs = h.developer.jobs.filter((j) => j.type === 'repair');
    expect(repairs).toHaveLength(1);
    expect(repairs[0]!.repair?.detail).toContain('did not stay up');
    expect(h.store.getChange(a)!.repair_attempts).toBe(0);
    expect(h.store.getChange(b)!.repair_attempts).toBe(1);
    // The corrected commit is let into builds again
    await h.emit({ type: 'change_built', branch: 'halley-fix/2', headSha: 'd'.repeat(40), summary: 'Fix.', files: [], slowLane: false });
    expect(h.orchestrator.heldChanges().size).toBe(0);
  });

  it('blames nobody when each of them runs by itself and with the others', async () => {
    const { h, a, b } = await twoTurnedOnAgain({ again: 'failed' });
    await h.emit({ type: 'build_live', buildId: 'again', commit: SHA_B, changes: [a, b] });
    await h.done();
    await h.emit({ type: 'build_live', buildId: 'try-a', commit: SHA_A, changes: [a] });
    await h.done();
    await h.emit({ type: 'build_live', buildId: 'try-b', commit: SHA_B, changes: [a, b] });
    await h.done();
    expect(h.store.listAudit(50).find((x) => x.action === 'canary.bisect_done')!.summary).toContain('all of them are live now');
    expect(h.orchestrator.heldChanges().size).toBe(0);
    expect(h.developer.jobs.filter((j) => j.type === 'repair')).toHaveLength(0);
  });

  it('a candidate that cannot be built on top of what runs is the cause', async () => {
    const { h, a, b, first } = await twoTurnedOnAgain({ again: 'failed' });
    await h.emit({ type: 'build_live', buildId: 'again', commit: SHA_B, changes: [a, b] });
    await h.done();
    const trying = h.developer.current!;
    h.developer.current = null;
    await h.emit({ type: 'job_failed', message: 'merge conflict', conflict: { reports: [first.number] }, jobId: trying });
    expect(h.store.getChange(a)!.repair_attempts).toBe(1);
    expect(h.orchestrator.heldChanges().has(a)).toBe(true);
    // The search goes on with the next one, without the first
    const tries = h.developer.jobs.filter((j) => j.type === 'rebuild').at(-1)!;
    expect(tries.enabledBranches.map((e) => e.changeId)).toEqual([b]);
  });
});

describe('improvements orchestrator: people and pull requests', () => {
  it('logs who turned a change off and rebuilds without it', async () => {
    const h = makeHarness();
    const report = await h.file();
    const changeId = await toLive(h, report);
    await h.emit(passed);
    await h.done();
    h.db.upsertUser({ email: 'bob@example.com', name: 'Bob', picture: null });
    await h.orchestrator.setChangeEnabled(changeId, false, 'bob@example.com');
    expect(h.store.getChange(changeId)).toMatchObject({ disabled_by: 'bob@example.com' });
    expect(bodies(h, report.id)).toContain('Bob turned this change off.');
    expect(h.store.listAudit()[0]).toMatchObject({ action: 'change.off', actor_email: 'bob@example.com' });
    expect(h.developer.last()).toMatchObject({ type: 'rebuild', enabledBranches: [] });
    // Asking twice changes nothing
    await h.orchestrator.setChangeEnabled(changeId, false, 'bob@example.com');
    expect(h.store.listJobs('queued')).toHaveLength(0);
  });

  it('"not quite" and a rework request send the change back while it stays on', async () => {
    const h = makeHarness();
    const report = await h.file();
    const changeId = await toLive(h, report);
    await h.emit(passed);
    await h.done();
    await h.orchestrator.feedback(report.id, 'ann@example.com', false, 'It saves, but twice.');
    await h.orchestrator.idle();
    expect(h.store.getChange(changeId)!.state).toBe('reworking');
    expect(h.store.getReport(report.id)).toMatchObject({ status: 'reworking', feedback: 'not_quite' });
    expect(h.developer.last()).toMatchObject({ type: 'repair', repair: { reason: 'maintainer' } });
    expect(h.developer.last().repair?.detail).toContain('It saves, but twice.');
    expect(h.developer.last().enabledBranches).toHaveLength(1);
  });

  it('applies what the reconcile pass found: merged, deployed, changes requested, closed', async () => {
    const h = makeHarness();
    const report = await h.file();
    const changeId = await toLive(h, report);
    await h.emit(passed);
    await h.done();

    await h.orchestrator.applyReconcile([{ type: 'changes_requested', changeId, reviewId: 'r1', detail: 'Please rename the function.' }]);
    expect(h.store.getChange(changeId)!.state).toBe('reworking');
    expect(h.developer.last().repair?.detail).toContain('Please rename the function.');
    // The same review again changes nothing
    await h.done();
    await h.orchestrator.applyReconcile([{ type: 'changes_requested', changeId, reviewId: 'r1', detail: 'Please rename the function.' }]);
    expect(h.store.listJobs('queued')).toHaveLength(0);

    await h.orchestrator.applyReconcile([{ type: 'merged', changeId, mergeSha: 'm'.repeat(40) }]);
    expect(h.store.getChange(changeId)).toMatchObject({ state: 'released', merge_sha: 'm'.repeat(40) });
    expect(bodies(h, report.id)).toContain(TEXT.released);
    // Still in the build until production runs it
    expect(h.developer.last()).toMatchObject({ type: 'rebuild' });
    expect(h.developer.last().enabledBranches).toHaveLength(1);
    await h.orchestrator.applyReconcile([{ type: 'deployed', changeId }]);
    expect(h.orchestrator.enabledBranches()).toEqual([]);

    const other = await h.file('bug', 'ann@example.com', 'Other');
    await h.done();
    const otherChange = await toLive(h, other, SHA_B);
    await h.orchestrator.applyReconcile([{ type: 'closed', changeId: otherChange }]);
    expect(h.store.getChange(otherChange)!.state).toBe('withdrawn');
    expect(h.emails).toContain('beforeRemoval');
  });

  it('closing a report cancels its work', async () => {
    const h = makeHarness();
    const report = await h.file();
    const jobId = h.developer.current!;
    await h.orchestrator.closeReport(report.id, 'ann@example.com');
    expect(h.developer.cancelled).toEqual([jobId]);
    expect(h.store.getReport(report.id)!.status).toBe('closed');
    h.developer.current = null;
    await h.emit({ type: 'job_failed', message: 'cancelled', cancelled: true, jobId });
    expect(h.store.getJob(jobId)!.status).toBe('cancelled');
    expect(h.store.listJobs('queued')).toHaveLength(0);
  });
});

describe('improvements orchestrator: restarts and lost jobs', () => {
  it('a restarted control plane picks up where it was', async () => {
    const h = makeHarness();
    const report = await h.file();
    await h.emit({ type: 'triage_result', outcome: 'ready', message: 'ok' });
    // Restart while the developer still works on the triage job
    const again = h.restart();
    await again.recover();
    expect(h.developer.jobs).toHaveLength(1);
    await h.done();
    expect(h.developer.last()).toMatchObject({ type: 'work', report: { id: report.id } });
  });

  it('a job the developer lost is sent again, then given up on', async () => {
    const h = makeHarness();
    const report = await h.file();
    const jobId = h.developer.current!;
    // The developer restarted and knows nothing of the job
    h.developer.current = null;
    await h.orchestrator.recover();
    expect(h.developer.jobs).toHaveLength(1);
    await h.orchestrator.recover();
    expect(h.developer.jobs).toHaveLength(2);
    expect(h.developer.last().id).toBe(jobId);
    h.developer.current = null;
    await h.orchestrator.recover();
    await h.orchestrator.recover();
    await h.orchestrator.idle();
    expect(h.store.getJob(jobId)!.status).toBe('failed');
    expect(h.store.getReport(report.id)!.status).toBe('needs_maintainer');
    expect(bodies(h, report.id)).toContain(TEXT.gaveUp);
  });

  it('a failed job is tried once more; an unreachable developer leaves the queue alone', async () => {
    const h = makeHarness();
    h.developer.reachable = false;
    const report = await h.file();
    expect(h.store.listJobs('queued')).toHaveLength(1);
    expect(h.orchestrator.developerStatus().state).toBe('unavailable');
    h.developer.reachable = true;
    await h.orchestrator.tick();
    const first = h.developer.current!;
    h.developer.current = null;
    await h.emit({ type: 'job_failed', message: 'The model did not answer.', jobId: first });
    expect(h.developer.jobs).toHaveLength(2);
    const second = h.developer.current!;
    expect(second).not.toBe(first);
    h.developer.current = null;
    await h.emit({ type: 'job_failed', message: 'The model did not answer.', jobId: second });
    expect(h.store.getReport(report.id)!.status).toBe('needs_maintainer');
    expect(h.developer.jobs).toHaveLength(2);
  });

  it('keeps the technical cause of each failure for editors, and a report it gave up on can be tried again from the step that failed', async () => {
    const h = makeHarness();
    const report = await h.file();
    await h.emit({ type: 'triage_result', outcome: 'ready', message: 'Thanks for the idea.' });
    await h.done();
    expect(h.developer.last().type).toBe('work');
    // What happened on a real install: the developer's model was missing from the model list
    const cause = 'Error: Model "opencode-go/glm-5.3" is not in the model catalog.';
    for (let attempt = 1; attempt <= MAX_JOB_SENDS; attempt++) {
      const jobId = h.developer.current!;
      h.developer.current = null;
      await h.emit({ type: 'job_failed', message: 'Something went wrong while working on this. It will be tried again.', detail: cause, jobId });
    }
    expect(h.store.getReport(report.id)!.status).toBe('needs_maintainer');
    expect(bodies(h, report.id)).toContain(TEXT.gaveUp);
    const audit = h.store.listAudit().filter((r) => r.report_id === report.id && r.action.startsWith('job.'));
    expect(audit.map((r) => r.action)).toEqual(['job.gave_up', 'job.failed', 'job.failed']);
    expect(audit[2]!.summary).toBe(
      `A work job for Report ${report.number} failed (attempt 1 of ${MAX_JOB_SENDS}): Something went wrong while working on this. It will be tried again.`,
    );
    for (const row of audit) expect(JSON.parse(row.detail_json!)).toEqual({ technical: cause });
    expect(h.store.lastJobProblem(report.id)).toEqual({ at: audit[0]!.created_at, detail: cause });
    expect(h.store.canRetryReport(h.store.getReport(report.id)!)).toBe(true);

    // Tried again: the work starts over (not the triage, which went well)
    expect(await h.orchestrator.retryReport(report.id, { email: 'admin@church.org', name: 'Pastor Mark' })).toEqual({ ok: true });
    expect(h.store.getReport(report.id)!.status).toBe('working');
    expect(h.developer.last()).toMatchObject({ type: 'work', report: { id: report.id } });
    expect(bodies(h, report.id)).toContain('Pastor Mark asked the developer to try this again.');
    expect(h.store.listAudit()[0]).toMatchObject({ action: 'report.retry', actor_email: 'admin@church.org' });
    // Only a report it gave up on: not one that is being worked on
    expect(await h.orchestrator.retryReport(report.id, { email: 'admin@church.org', name: 'Pastor Mark' })).toEqual({
      ok: false,
      reason: 'Only a report the developer could not finish can be tried again.',
    });
  });

  it('a report whose reading failed is read again when tried again', async () => {
    const h = makeHarness();
    const report = await h.file();
    for (let attempt = 1; attempt <= MAX_JOB_SENDS; attempt++) {
      const jobId = h.developer.current!;
      h.developer.current = null;
      await h.emit({ type: 'job_failed', message: 'We could not look at this report just now. It will be tried again.', jobId });
    }
    expect(h.store.getReport(report.id)!.status).toBe('needs_maintainer');
    // No technical cause was sent: there is none to show
    expect(h.store.lastJobProblem(report.id)).toBeNull();
    expect(await h.orchestrator.retryReport(report.id, { email: 'edith@church.org', name: 'Edith' })).toEqual({ ok: true });
    expect(h.developer.last()).toMatchObject({ type: 'triage', report: { id: report.id } });
    expect(h.store.getReport(report.id)!.status).toBe('triage');
  });

  it('accepts the events of a job whose hand-over answer was lost', async () => {
    const h = makeHarness();
    h.developer.nextSubmit = { status: 'unreachable', error: 'timeout' };
    const report = await h.file();
    const job = h.store.listJobs('queued')[0]!;
    expect(await h.orchestrator.handleEvent({ type: 'triage_result', jobId: job.id, outcome: 'ready', message: 'ok' })).toBe('ok');
    expect(h.store.getJob(job.id)!.status).toBe('sent');
    expect(h.store.getReport(report.id)!.status).toBe('queued');
  });
});
