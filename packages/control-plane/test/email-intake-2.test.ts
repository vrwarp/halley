import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { eml, externalPass, internal, setup } from './helpers/email-fixture.js';

const memo = { name: 'memo.m4a', type: 'audio/mp4', data: Buffer.from('fake-audio') };

describe('email intake: phase 2 and 3 behaviour', () => {
  it('transcribes voice memos when configured, adds standing instructions, and names unusable memos otherwise', async () => {
    const transcribed: string[] = [];
    const { cp, mail, runner, deliver, run } = await setup(async (url) => {
      if (url === 'https://whisper.local/v1/audio/transcriptions') {
        transcribed.push(url);
        return Response.json({ text: 'Add the grief group, Tuesdays at 7 in the fellowship hall.' });
      }
      return null;
    });
    await deliver('inbox', eml({ From: 'pastor@church.org', To: 'halley@church.org', Subject: 'grief group', 'Message-ID': '<v1@church.org>', ...internal }, '', [memo]));
    await run();
    let sent = await mail.sent();
    expect(runner.prompts[0]!.text).not.toContain('voice memo memo.m4a (transcript)');
    expect(sent.at(-1)!.text).toContain("Couldn't use voice memo: memo.m4a");

    cp.email.updateSettings({ transcriptionUrl: 'https://whisper.local/v1/audio/transcriptions', standingInstructions: 'Bulletins replace public/bulletin.pdf.' });
    await deliver('inbox', eml({ From: 'pastor@church.org', To: 'halley@church.org', Subject: 'grief group again', 'Message-ID': '<v2@church.org>', ...internal }, '', [memo]));
    await run();
    expect(transcribed).toHaveLength(1);
    const p = runner.prompts[1]!.text;
    expect(p).toContain('(voice memo memo.m4a, transcript:)\nAdd the grief group, Tuesdays at 7');
    expect(p.startsWith(`<standing_instructions from="the church's Halley admin">\nBulletins replace public/bulletin.pdf.\n</standing_instructions>`)).toBe(true);
    sent = await mail.sent();
    expect(sent.at(-1)!.text).not.toContain("Couldn't use voice memo");
  });

  it('over the daily limit: held for staff and the sender is told', async () => {
    const { cp, mail, runner, deliver, run } = await setup();
    cp.email.updateSettings({ maxSessionsPerUserPerDay: 1 });
    await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'one', 'Message-ID': '<l1@church.org>', ...internal }, 'first'));
    await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'two', 'Message-ID': '<l2@church.org>', ...internal }, 'second'));
    await run();
    expect(runner.prompts).toHaveLength(1);
    expect(cp.email.store.listHeld(null).map((h) => h.held_reason)).toEqual(['Over the daily limit']);
    expect((await mail.sent()).some((m) => m.subject === "[Halley: Couldn't run] two")).toBe(true);
  });

  it('reviewing after publish starts a follow-up from the live site with the same owner; Now-live email; thread expiry', async () => {
    const { cp, mail, runner, deliver, run, users } = await setup();
    await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'Easter brunch', 'Message-ID': '<e1@church.org>', ...internal }, 'Brunch at 10'));
    await run();
    const s1 = cp.db.listSessions()[0]!;
    // pastor (staff) publishes it
    cp.db.updateSession(s1.id, { status: 'merged', merged_at: new Date().toISOString(), merged_sha: 'abc', published_by_user_id: users.pastor.id });
    await cp.email.housekeeping();
    const live = (await mail.sent()).filter((m) => m.subject === '[Halley: Live] Easter brunch');
    expect(live.map((m) => m.to[0]!.address)).toEqual(['office@church.org']);
    expect(live[0]!.text).toContain('published by Pastor Dan');

    await deliver('inbox', eml({ From: 'pastor@church.org', To: 'halley@church.org', Subject: 'Re: Easter brunch', 'Message-ID': '<e2@church.org>', 'In-Reply-To': '<e1@church.org>', References: '<e1@church.org>', ...internal }, 'actually 10:45'));
    await run();
    expect(runner.prompts).toHaveLength(1);
    const pending = (await (await cp.app.request(`/api/sessions/${s1.id}/emails/pending`, { headers: { Cookie: users.pastor.cookie } })).json()) as { emails: Array<{ id: string }> };
    const res = await cp.app.request(`/api/sessions/${s1.id}/emails/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: users.pastor.cookie },
      body: JSON.stringify({ addIds: [pending.emails[0]!.id], dismissIds: [] }),
    });
    const { sessionId } = (await res.json()) as { sessionId: string };
    await cp.email.idle();
    expect(sessionId).not.toBe(s1.id);
    const s2 = cp.db.getSession(sessionId)!;
    expect(s2.kind).toBe('continuation');
    expect(s2.parent_session_id).toBe(s1.id);
    expect(s2.owner_user_id).toBe(users.office.id);
    expect(s2.requested_by_email).toBe('pastor@church.org');
    expect(s2.email_thread_root).toBe(s1.id);
    expect(runner.prompts[1]!.text).toContain('actually 10:45');

    // a later reply attaches to the newest session (s2); after 30 days idle the link expires
    cp.db.prepared('UPDATE email_threads SET last_activity_at = ? WHERE root_session_id = ?').run(new Date(Date.now() - 31 * 86_400_000).toISOString(), s1.id);
    await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'Re: Easter brunch', 'Message-ID': '<e3@church.org>', References: '<e1@church.org> <e2@church.org>', ...internal }, 'new idea'));
    await run();
    expect(cp.db.listSessions()).toHaveLength(3); // started fresh
  });

  it('waiting notices are leading-edge then hourly; retention dismisses unreviewed mail after 30 days', async () => {
    const { cp, mail, deliver, run } = await setup();
    await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'Picnic', 'Message-ID': '<w1@church.org>', ...internal }, 'Picnic page'));
    await run();
    for (const n of [2, 3, 4]) {
      await deliver('inbox', eml({ From: `p${n}@gmail.com`, To: 'halley@church.org', Subject: 'Re: Picnic', 'Message-ID': `<w${n}@gmail.com>`, References: '<w1@church.org>', ...externalPass('gmail.com') }, `idea ${n}`));
      await run();
    }
    const waiting = (await mail.sent()).filter((m) => m.subject.startsWith('[Halley: Waiting]'));
    expect(waiting).toHaveLength(1);
    expect(waiting[0]!.subject).toBe('[Halley: Waiting] 1 new email in Picnic');

    // an unknown sender's held mail, 31 days old
    await deliver('inbox', eml({ From: 'old@yahoo.com', To: 'halley@church.org', Subject: 'old', 'Message-ID': '<o1@yahoo.com>', ...externalPass('yahoo.com') }, 'old request'));
    const files = await fs.readdir(path.join(mail.root, 'inbox'));
    const old = new Date(Date.now() - 31 * 86_400_000);
    await fs.utimes(path.join(mail.root, 'inbox', files[0]!), old, old);
    await run();
    expect(cp.email.store.listHeld(null)).toHaveLength(1);
    await cp.email.housekeeping();
    expect(cp.email.store.listHeld(null)).toHaveLength(0);
    const row = cp.email.store.listInbound({ limit: 20 }).find((r) => r.from_address === 'old@yahoo.com')!;
    expect(row.status).toBe('dismissed');
    expect(row.content_purged_at).toBeTruthy();
  });

  it('scheduled follow-up creates a draft from the live site and runs the instruction', async () => {
    const { cp, runner, users } = await setup();
    const create = await cp.app.request('/api/sessions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: users.office.cookie },
      body: JSON.stringify({ title: 'Snow day banner' }),
    });
    const { session } = (await create.json()) as { session: { id: string } };
    cp.db.updateSession(session.id, { status: 'merged', merged_at: new Date().toISOString(), merged_sha: 'def' });
    const when = new Date(Date.now() + 60_000).toISOString();
    const sched = await cp.app.request(`/api/sessions/${session.id}/follow-ups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: users.office.cookie },
      body: JSON.stringify({ runAt: when, instruction: 'Remove the snow-day banner.' }),
    });
    expect(sched.status).toBe(200);
    expect((await cp.app.request(`/api/sessions/${session.id}/follow-ups`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: users.youth.cookie }, body: JSON.stringify({ runAt: when, instruction: 'x' }) })).status).toBe(403);
    await cp.email.runDueFollowUps();
    expect(runner.prompts).toHaveLength(0); // not due yet
    cp.db.prepared('UPDATE scheduled_followups SET run_at = ?').run(new Date(Date.now() - 1000).toISOString());
    await cp.email.runDueFollowUps();
    await cp.email.idle();
    expect(runner.prompts).toHaveLength(1);
    expect(runner.prompts[0]!.text).toContain('Remove the snow-day banner.');
    const list = (await (await cp.app.request(`/api/sessions/${session.id}/follow-ups`, { headers: { Cookie: users.office.cookie } })).json()) as { followUps: Array<{ status: string; resultSessionId: string }> };
    expect(list.followUps[0]!.status).toBe('done');
    expect(cp.db.getSession(list.followUps[0]!.resultSessionId)!.parent_session_id).toBe(session.id);
  });

  it('webhook subscription is created and notifications with the right clientState wake the poller; self-test round trip', async () => {
    const { cp, mail, run } = await setup();
    cp.email.updateSettings({ webhookEnabled: true });
    await cp.email.housekeeping();
    const st = await cp.email.status();
    expect(st.webhook.subscriptionId).toBeTruthy();
    const sub = cp.email.store.getJson<{ id: string; clientState: string }>('email_subscription', { id: '', clientState: '' });
    expect(cp.email.handleNotification({ value: [{ clientState: sub.clientState, subscriptionId: sub.id }] }).accepted).toBe(1);
    const res = await cp.app.request('/api/email/notifications', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ value: [{ clientState: 'wrong', subscriptionId: sub.id }] }) });
    expect(res.status).toBe(202);

    await cp.email.sendSelfTest();
    const out = await fs.readdir(path.join(mail.root, 'outbox'));
    await fs.copyFile(path.join(mail.root, 'outbox', out.at(-1)!), path.join(mail.root, 'inbox', '9999.eml'));
    await run();
    expect((await cp.email.status()).selfTest?.ok).toBe(true);
    expect(cp.db.listSessions()).toHaveLength(0);
  });
});
