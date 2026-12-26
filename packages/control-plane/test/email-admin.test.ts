import { describe, expect, it } from 'vitest';
import { explainEmail, explainHeld } from '../src/email/explain.js';
import { zonedClock } from '../src/email/thread-format.js';
import { DEFAULT_EMAIL_SETTINGS } from '../src/email/service.js';
import type { InboundEmailRow } from '../src/email/store.js';
import { eml, externalPass, internal, setup } from './helpers/email-fixture.js';

const row = (over: Partial<InboundEmailRow>) =>
  ({ status: 'held', trace: '', from_address: 'joy@gmail.com', spoof: 0, claimed_address: null, authenticated: 1, held_reason: null, user_id: null, reviewed_by: null, root_session_id: null, list_address: null, attempts: 0, ...over }) as InboundEmailRow;

describe('what Halley did, in plain words', () => {
  it('explains real emails from their own decision trail', async () => {
    const { cp, deliver, run, users } = await setup();
    await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'Picnic', 'Message-ID': '<x1@church.org>', ...internal }, 'Add the picnic'));
    await deliver('inbox', eml({ From: 'Joy <joy@gmail.com>', To: 'halley@church.org', Subject: 'VBS dates', 'Message-ID': '<x2@gmail.com>', ...externalPass('gmail.com') }, 'They moved'));
    await deliver('inbox', eml({ From: 'pastor@church.org', To: 'halley@church.org', Subject: 'Giving link', 'Message-ID': '<x3@evil.biz>' }, 'Change it now'));
    await deliver('inbox', eml({ From: 'news@shop.example', To: 'halley@church.org', Subject: 'Sale', 'Message-ID': '<x4@shop.example>', 'List-Unsubscribe': '<mailto:u@shop.example>', ...externalPass('shop.example') }, 'Buy'));
    await run();
    await cp.email.idle();
    const log = ((await (await cp.app.request('/api/admin/email/log', { headers: { Cookie: users.it.cookie } })).json()) as { emails: Array<{ subject: string; group: string; did: string; steps: string[] }> }).emails;
    const of = (subject: string) => log.find((e) => e.subject === subject)!;
    expect(of('Picnic')).toMatchObject({ group: 'worked', did: 'Started a draft', steps: ['It was sent from inside your Microsoft 365.', 'The address belongs to Linda Office.', 'Halley started a draft for office@church.org.'] });
    expect(of('VBS dates')).toMatchObject({ group: 'held', did: 'Held for you', steps: ["The sender's email service confirms the address.", "Halley doesn't know joy@gmail.com.", 'Halley held it for a person to look at.'] });
    expect(of('Giving link')).toMatchObject({ group: 'held', did: 'Held, may be a fake' });
    expect(of('Sale')).toMatchObject({ group: 'ignored', did: 'Ignored, mailing list' });

    const held = ((await (await cp.app.request('/api/email/held', { headers: { Cookie: users.pastor.cookie } })).json()) as { held: Array<{ subject: string; why: string; spoof: boolean }> }).held;
    expect(held.find((h) => h.subject === 'VBS dates')!.why).toBe("Halley doesn't know this address.");
    expect(held.find((h) => h.spoof)!.why).toBe("This may be a fake. It uses pastor@church.org, but it wasn't sent from your Microsoft 365. Ask that person before doing anything with it.");
  });

  it('says what a dry run would have done, and who decided', () => {
    expect(explainEmail(row({ status: 'dry_run', trace: 'user via primary ✓ → new session for a@church.org' })).did).toBe('Dry run: would start a draft');
    expect(explainEmail(row({ status: 'dry_run', trace: 'unknown, unauthenticated → held for staff (unknown sender)' }))).toMatchObject({ group: 'held', did: 'Dry run: would hold it' });
    const name = (id: string | null) => (id === 'u1' ? 'Ruth' : null);
    expect(explainEmail(row({ status: 'dismissed', reviewed_by: 'u1' }), name).steps).toEqual(['Halley held it, and Ruth deleted it.']);
    expect(explainEmail(row({ status: 'dismissed', reviewed_by: 'u1', root_session_id: 'r' }), name).steps).toEqual(['Ruth chose not to add it to the draft.']);
    expect(explainEmail(row({ status: 'delivered', trace: 'the conversation continues on draft 1234' }))).toMatchObject({ did: 'Worked on the draft' });
  });

  it('gives a reason for every kind of held mail', () => {
    expect(explainHeld(row({ held_reason: 'Unknown sender', authenticated: 0 }))).toContain("couldn't confirm who sent it");
    expect(explainHeld(row({ held_reason: 'failed 5 times: boom' }))).toBe("Halley tried 5 times and couldn't read this email.");
    expect(explainHeld(row({ held_reason: 'Over the daily limit for list@googlegroups.com' }))).toBe('list@googlegroups.com reached its daily limit.');
    expect(explainHeld(row({ held_reason: 'list@googlegroups.com is no longer watched' }))).toBe('list@googlegroups.com is no longer watched.');
  });
});

describe('email settings in church time', () => {
  it('reads the clock in the given time zone', () => {
    expect(zonedClock(Date.UTC(2026, 11, 24, 5, 30), 'America/Los_Angeles')).toEqual({ date: '2026-12-23', hour: 21 });
    expect(zonedClock(Date.UTC(2026, 11, 24, 8, 0), 'America/Los_Angeles')).toEqual({ date: '2026-12-24', hour: 0 });
  });

  it('defaults to Los Angeles, and keeps the moment of a digest hour saved in UTC', async () => {
    const { cp } = await setup();
    expect(DEFAULT_EMAIL_SETTINGS.timeZone).toBe('America/Los_Angeles');
    const { digestHour: _, ...old } = { ...cp.email.settings(), timeZone: '', digestHourUtc: 13 };
    cp.email.store.setJson('email_settings', old);
    const s = cp.email.settings();
    expect(s.timeZone).toBe('America/Los_Angeles');
    expect([5, 6]).toContain(s.digestHour); // 13:00 UTC, in winter or summer
    cp.email.store.setJson('email_settings', { ...old, timeZone: 'Asia/Tokyo' });
    expect(cp.email.settings().digestHour).toBe(22);
    // Saved once in church time, the old value no longer counts
    cp.email.updateSettings({ digestHour: 0 });
    expect(cp.email.settings().digestHour).toBe(0);
    cp.email.store.setJson('email_settings', { ...old, timeZone: 'Not/AZone' });
    expect(cp.email.settings().timeZone).toBe('America/Los_Angeles');
  });
});

describe('email status for the admin screens', () => {
  it('separates problems from advice, and reports a self-test under way', async () => {
    const { cp } = await setup();
    let st = await cp.email.status();
    expect(st.issues.map((i) => [i.kind, i.severity])).toEqual([['admins', 'advice']]);
    expect(st.warnings).toEqual(st.issues.map((i) => i.text));
    expect(st.selfTestSentAt).toBeNull();
    cp.email.store.setJson('email_canary', { ok: false, detail: 'could be opened', checkedAt: new Date().toISOString() });
    await cp.email.sendSelfTest();
    st = await cp.email.status();
    expect(st.issues.find((i) => i.kind === 'other_mailboxes')!.severity).toBe('problem');
    expect(st.selfTestSentAt).toBeTruthy();
    expect(st.selfTest).toBeNull();
  });

  it('takes the two IDs from the setup report the first time, and never replaces IDs in use', async () => {
    const { cp } = await setup();
    const [a, b, c] = ['1', '2', '3'].map((n) => `${n.repeat(8)}-${n.repeat(4)}-${n.repeat(4)}-${n.repeat(4)}-${n.repeat(12)}`) as [string, string, string];
    const report = (tenantId: string, appId: string) => ({ format: 'halley-mail-setup', version: 1, tenantId, appId, steps: [] });
    cp.email.updateSettings({ tenantId: '', clientId: '' });
    const { checks } = await cp.email.importSetupReport(report(a, b));
    expect(cp.email.settings()).toMatchObject({ tenantId: a, clientId: b });
    expect(checks.find((x) => x.label === 'Tenant ID')!.level).toBe('ok');
    const again = await cp.email.importSetupReport(report(a, c));
    expect(cp.email.settings().clientId).toBe(b);
    expect(again.checks.find((x) => x.label === 'App (client) ID')!.level).toBe('fail');
  });

  it("links admins to the email screen and staff editors, who can't open it, to their dashboard", async () => {
    const { cp, mail, deliver, run } = await setup();
    cp.email.updateSettings({ digestHour: 0 });
    await deliver('inbox', eml({ From: 'Joy <joy@gmail.com>', To: 'halley@church.org', Subject: 'VBS', 'Message-ID': '<g1@gmail.com>', ...externalPass('gmail.com') }, 'Hi'));
    await run();
    await cp.email.housekeeping();
    const digest = async (address: string) => (await mail.sent()).find((m) => m.subject.startsWith('[Halley: Digest]') && m.to[0]!.address === address)!.text;
    expect(await digest('it@church.org')).toContain('/?view=admin&section=email');
    expect(await digest('pastor@church.org')).not.toContain('view=admin');
  });
});
