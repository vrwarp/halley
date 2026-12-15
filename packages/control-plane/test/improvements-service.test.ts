import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { FixturesMailDriver } from '../src/email/drivers.js';
import { createControlPlane } from '../src/index.js';
import { FakeClock } from './helpers/fake-clock.js';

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

/** Lets the background email of a new report finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

async function setup(opts: { mail?: boolean } = {}) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-improvements-service-'));
  const mail = new FixturesMailDriver(path.join(tmp, 'mail'));
  await mail.init();
  const clock = new FakeClock({ start: Date.parse('2026-03-02T12:00:00Z') });
  const cfg = {
    ...loadConfig(),
    dataDir: path.join(tmp, 'data'),
    publicUrl: 'https://halley.church.org',
    adminEmails: ['it@church.org'],
    allowedDomains: ['church.org'],
    allowedEmails: [],
    devLoginEnabled: true,
    sessionSecret: SECRET,
    dbBackupIntervalMs: 0,
    improvementsLevel: 'reports' as const,
  };
  const cp = createControlPlane(cfg, driver(), undefined, {
    clock,
    ...(opts.mail === false ? {} : { mailDriver: mail }),
  });
  cleanups.push(async () => {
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
    await settle();
    return ((await res.json()) as { report: { id: string; number: number } }).report;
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
  return { cp, tmp, cfg, clock, service, admin, linda, file, outbox };
}

describe('improvements: emails', () => {
  it('level reports: a new report is emailed to the admins', async () => {
    const t = await setup();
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
    expect(t.service.store.listAudit().find((a) => a.action === 'email.skipped')?.summary).toBe('No email was sent (new report): outbound email is not set up.');
  });
});

describe('improvements: maintenance', () => {
  it('clean-up removes orphaned uploads after a day and the screen captures of closed reports after ninety', async () => {
    const t = await setup();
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
    t.service.closeReport(report.id, 'linda@church.org');
    await t.clock.advance(91 * DAY);
    expect(await t.service.cleanup()).toMatchObject({ attachments: 1 });
    expect(await files()).toHaveLength(0);
    // The report itself stays; its picture is gone for good
    expect(t.service.store.getReport(report.id)).toMatchObject({ status: 'closed' });
    expect(t.service.store.getReport(report.id)!.attachments_removed_at).not.toBeNull();
    expect(t.service.store.listUploadsForReport(report.id)).toEqual([]);
  });
});
