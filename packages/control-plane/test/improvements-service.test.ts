import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { deriveDeveloperToken } from '@halley/shared/auth';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { FixturesMailDriver } from '../src/email/drivers.js';
import { createControlPlane } from '../src/index.js';
import { FakeClock } from './helpers/fake-clock.js';
import { FakeCodeHost, FakeDeveloper, okReviewer } from './helpers/improvements-fixture.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

const SECRET = 'test-secret-improvements-service';
const DAY = 24 * 60 * 60_000;
const driver = (): WorkspaceDriver => ({
  ensureRunning: async () => ({ runnerUrl: 'http://127.0.0.1:1', astroUrl: 'http://127.0.0.1:2', astroBase: '/', baseSha: 'abc' }),
  stop: async () => {},
  destroy: async () => {},
  duplicateWorkspace: async () => {},
  pushSessionBranch: async () => {},
  fetchIntoSession: async () => {},
});

async function setup(opts: { mail?: boolean; level?: 'reports' | 'full' } = {}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-improvements-service-'));
  const mail = new FixturesMailDriver(path.join(tmp, 'mail'));
  await mail.init();
  const clock = new FakeClock({ start: Date.parse('2026-03-02T12:00:00Z') });
  const developer = new FakeDeveloper();
  const codeHost = new FakeCodeHost();
  const cfg = {
    ...loadConfig(),
    dataDir: path.join(tmp, 'data'),
    buildsDir: path.join(tmp, 'builds'),
    publicUrl: 'https://halley.church.org',
    adminEmails: ['it@church.org'],
    allowedDomains: ['church.org'],
    allowedEmails: [],
    devLoginEnabled: true,
    sessionSecret: SECRET,
    dbBackupIntervalMs: 0,
    improvementsLevel: opts.level ?? 'full',
    devLocalCodeRepo: path.join(tmp, 'no-code-here'),
  };
  const cp = createControlPlane(cfg, driver(), undefined, {
    clock,
    ...(opts.mail === false ? {} : { mailDriver: mail }),
    improvements: { developer, codeHost, reviewer: okReviewer },
  });
  cleanups.push(async () => {
    await cp.improvements?.orchestrator.idle();
    cp.dispose();
    cp.db.close();
    await fs.rm(tmp, { recursive: true, force: true });
  });
  const login = async (email: string, name: string) => {
    const res = await cp.app.request('/api/auth/dev-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, name }) });
    return res.headers.get('set-cookie')!.split(';')[0]!;
  };
  const admin = await login('it@church.org', 'IT Admin');
  const linda = await login('linda@church.org', 'Linda Office');
  const service = cp.improvements!;
  const file = async (cookie: string, title = 'The save button does nothing') => {
    const res = await cp.app.request('/api/improvements/reports', {
      method: 'POST',
      headers: { Cookie: cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'bug', title, body: 'It just sits there.' }),
    });
    expect(res.status).toBe(201);
    await service.orchestrator.idle();
    return ((await res.json()) as { report: { id: string; number: number } }).report;
  };
  const token = deriveDeveloperToken(SECRET);
  const emit = async (body: Record<string, unknown>) => {
    const res = await cp.app.request('/internal/developer/events', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jobId: developer.current, ...body }),
    });
    expect(res.status).toBe(200);
    await service.orchestrator.idle();
  };
  const done = async () => {
    const id = developer.current!;
    const type = developer.jobs.find((j) => j.id === id)!.type;
    developer.current = null;
    await emit({ type: 'job_done', jobId: id, jobType: type });
  };
  /** Sent emails, oldest first, as `{ to, subject, text }`. */
  const outbox = async () => {
    const dir = path.join(tmp, 'mail', 'outbox');
    const mails: Array<{ to: string; subject: string; text: string }> = [];
    for (const name of (await fs.readdir(dir)).sort()) {
      const raw = await fs.readFile(path.join(dir, name), 'utf8');
      const [head = '', ...rest] = raw.split(/\r?\n\r?\n/);
      const text = Buffer.from(rest.join(''), 'base64').toString('utf8').replace(/\r\n/g, '\n');
      mails.push({ to: head.match(/^To: .*?<?([^\s<>]+@[^\s<>]+)>?\s*$/m)?.[1] ?? '', subject: head.match(/^Subject: (.*)$/m)?.[1]?.trim() ?? '', text });
    }
    return mails;
  };
  return { cp, tmp, cfg, clock, developer, codeHost, service, admin, linda, file, emit, done, outbox };
}

describe('improvements: emails', () => {
  it('emails a question with a link that answers it, "ready to try" without a link, and the admins when the cap is reached', async () => {
    const t = await setup();
    const report = await t.file(t.linda);
    await t.emit({ type: 'triage_result', outcome: 'cannot_reproduce', message: 'Which page were you on?' });
    await t.done();
    let mails = await t.outbox();
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: 'linda@church.org', subject: '[Halley] A question about Report 1: The save button does nothing' });
    expect(mails[0]!.text).toContain('Which page were you on?');
    const link = mails[0]!.text.match(/https:\/\/halley\.church\.org\/\?improvementAnswer=([A-Za-z0-9_-]+)/)?.[1];
    expect(link).toBeTruthy();
    const answered = await t.cp.app.request(`/api/improvements/answer/${link}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'The events page.' }) });
    expect(answered.status).toBe(200);
    await t.service.orchestrator.idle();

    await t.emit({ type: 'triage_result', outcome: 'ready', message: 'Thanks.' });
    await t.done();
    const changeId = t.service.store.getChangeByReport(report.id)!.id;
    await t.emit({ type: 'change_built', branch: 'halley-fix/1', headSha: 'a'.repeat(40), summary: 'Make saving work.', files: [], slowLane: false });
    await t.emit({ type: 'build_live', buildId: 'b1', commit: 'c'.repeat(40), changes: [changeId] });
    mails = await t.outbox();
    const ready = mails.find((m) => m.subject.startsWith('[Halley] Ready to try'))!;
    expect(ready.to).toBe('linda@church.org');
    expect(ready.text).toContain('Open Halley to try it.');
    expect(ready.text).not.toMatch(/https?:\/\//);

    // The cap: one email to the admins, however often the queue is looked at
    t.service.store.recordSpend({ reportId: null, purpose: 'developer', provider: 'anthropic', model: 'm', costUsd: 1000, inputTokens: 0, outputTokens: 0 });
    await t.done();
    await t.service.tick();
    await t.service.tick();
    await t.service.orchestrator.idle();
    const cap = (await t.outbox()).filter((m) => m.to === 'it@church.org');
    expect(cap).toHaveLength(1);
    expect(cap[0]!.text).not.toMatch(/budget/i);
    expect(t.service.store.listAudit().map((a) => a.action)).toEqual(expect.arrayContaining(['email.sent', 'cap.reached']));
  });

  it('level reports: a new report is emailed to the admins', async () => {
    const t = await setup({ level: 'reports' });
    await t.file(t.linda, 'Please add a print button');
    const mails = await t.outbox();
    expect(mails).toHaveLength(1);
    expect(mails[0]).toMatchObject({ to: 'it@church.org', subject: '[Halley] Report 1: Please add a print button' });
    // The report's own text stays on this Halley
    expect(mails[0]!.text).not.toContain('It just sits there.');
  });

  it('without outbound email nothing is sent and the audit log says so', async () => {
    const t = await setup({ mail: false });
    await t.file(t.linda);
    await t.emit({ type: 'question', message: 'Which page?' });
    expect(t.service.store.listAudit().find((a) => a.action === 'email.skipped')?.summary).toBe('No email was sent (question): outbound email is not set up.');
  });
});

describe('improvements: maintenance', () => {
  it('the reconcile pass sees a merged pull request, at most every five minutes', async () => {
    const t = await setup();
    const report = await t.file(t.linda);
    await t.emit({ type: 'triage_result', outcome: 'ready', message: 'ok' });
    await t.done();
    const change = t.service.store.getChangeByReport(report.id)!;
    await t.emit({ type: 'change_built', branch: 'halley-fix/1', headSha: 'a'.repeat(40), summary: 'Make saving work.', files: [], slowLane: false });
    await t.emit({ type: 'build_live', buildId: 'b1', commit: 'c'.repeat(40), changes: [change.id] });
    await t.done();
    const pr = await t.codeHost.openDraftPr({ branch: 'halley-fix/1', title: 't', body: 'b' });
    t.service.store.updateChange(change.id, { pr_number: pr.number, pr_url: pr.url });

    await t.service.maintenancePass();
    expect(t.service.store.getChange(change.id)!.state).toBe('checking');
    Object.assign(t.codeHost.prs.get(pr.number)!, { merged: true, state: 'closed', mergeSha: 'd'.repeat(40) });
    await t.service.maintenancePass();
    expect(t.service.store.getChange(change.id)!.state).toBe('checking');
    await t.clock.advance(5 * 60_000);
    await t.service.maintenancePass();
    await t.service.orchestrator.idle();
    expect(t.service.store.getChange(change.id)).toMatchObject({ state: 'released', merge_sha: 'd'.repeat(40) });
    expect(t.service.store.getReport(report.id)!.status).toBe('released');
    // Its checks are no longer wanted; the build is made again
    expect(t.service.store.listJobs('queued').map((j) => j.type)).toEqual(['rebuild']);
    // A local code repository has no fork to keep in step
    expect(t.codeHost.calls).not.toContain('syncFork');
  });

  it('the weekly digest lists what is live and not merged, once a week, and only when there is something', async () => {
    const t = await setup();
    expect(await t.service.weeklyDigest()).toBe(false);
    const report = await t.file(t.linda);
    await t.emit({ type: 'triage_result', outcome: 'ready', message: 'ok' });
    await t.done();
    const change = t.service.store.getChangeByReport(report.id)!;
    await t.emit({ type: 'change_built', branch: 'halley-fix/1', headSha: 'a'.repeat(40), summary: 'Make saving work.', files: [], slowLane: false });
    await t.emit({ type: 'build_live', buildId: 'b1', commit: 'c'.repeat(40), changes: [change.id] });
    expect(await t.service.weeklyDigest()).toBe(false);
    await t.clock.advance(7 * DAY);
    expect(await t.service.weeklyDigest()).toBe(true);
    expect(await t.service.weeklyDigest()).toBe(false);
    const digest = (await t.outbox()).filter((m) => m.to === 'it@church.org').at(-1)!;
    expect(digest.text).toContain('Report 1');
    expect(digest.text).toContain('Make saving work.');
  });

  it('clean-up removes orphaned uploads after a day and the screen captures of closed reports after ninety', async () => {
    const t = await setup({ level: 'reports' });
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32, 1)]);
    const upload = async () => {
      const res = await t.cp.app.request('/api/improvements/uploads', { method: 'POST', headers: { Cookie: t.linda, 'Content-Type': 'image/png' }, body: new Uint8Array(png) });
      return ((await res.json()) as { uploadId: string }).uploadId;
    };
    const orphan = await upload();
    const attached = await upload();
    const res = await t.cp.app.request('/api/improvements/reports', {
      method: 'POST',
      headers: { Cookie: t.linda, 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'bug', title: 'With a picture', body: 'See the picture.', screenCaptureId: attached }),
    });
    const { report } = (await res.json()) as { report: { id: string; attachments: Array<{ url: string | null }> } };
    const files = () => fs.readdir(t.service.uploadsDir);
    expect(await files()).toHaveLength(2);

    expect(await t.service.cleanup()).toMatchObject({ uploads: 0, attachments: 0 });
    await t.clock.advance(DAY + 60_000);
    expect(await t.service.cleanup()).toMatchObject({ uploads: 1, attachments: 0 });
    expect(t.service.store.getUpload(orphan)).toBeNull();
    expect(await files()).toHaveLength(1);

    // Still open after a hundred days: kept. Closed for ninety days: removed.
    await t.clock.advance(100 * DAY);
    expect(await t.service.cleanup()).toMatchObject({ attachments: 0 });
    await t.service.orchestrator.closeReport(report.id, 'linda@church.org');
    await t.clock.advance(91 * DAY);
    expect(await t.service.cleanup()).toMatchObject({ attachments: 1 });
    expect(await files()).toHaveLength(0);
    // The report itself stays; its picture is gone for good
    expect(t.service.store.getReport(report.id)).toMatchObject({ status: 'closed' });
    expect(t.service.store.getReport(report.id)!.attachments_removed_at).not.toBeNull();
    expect(t.service.store.listUploadsForReport(report.id)).toEqual([]);
  });
});
