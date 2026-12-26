import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { eml, externalPass, internal, setup } from './helpers/email-fixture.js';

const memo = { name: 'memo.m4a', type: 'audio/mp4', data: Buffer.from('fake-audio') };

describe('email intake: phase 2 and 3 behaviour', () => {
  it('adds standing instructions; audio attachments are not used and the sender is told', async () => {
    const { cp, mail, runner, deliver, run } = await setup();
    cp.email.updateSettings({ standingInstructions: 'Bulletins replace public/bulletin.pdf.' });
    await deliver('inbox', eml({ From: 'pastor@church.org', To: 'halley@church.org', Subject: 'grief group', 'Message-ID': '<v1@church.org>', ...internal }, 'Add the grief group, see memo', [memo]));
    await run();
    const p = runner.prompts[0]!.text;
    expect(p.startsWith(`<standing_instructions from="the church's Halley admin">\nBulletins replace public/bulletin.pdf.\n</standing_instructions>`)).toBe(true);
    expect(p).not.toContain('memo.m4a');
    expect(runner.uploads).toEqual([]);
    expect((await mail.sent()).at(-1)!.text).toContain("Couldn't use: memo.m4a (only images, PDFs, and Word .docx files)");
  });

  it('forwards of messages from the same outside conversation join the first draft', async () => {
    const { cp, mail, runner, deliver, run } = await setup();
    const root = '<group-root@mail.gmail.com>';
    // A Gmail forward carries the forwarded message's References/In-Reply-To (here a Google Groups thread)
    await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'Fwd: Weekly Updates', 'Message-ID': '<f1@church.org>', 'In-Reply-To': root, References: root, ...internal }, 'Please post these updates'));
    await run();
    await cp.email.idle();
    expect(cp.db.listSessions()).toHaveLength(1);
    const s1 = cp.db.listSessions()[0]!;

    // Later forwards of replies in that group thread: same root in References, nothing Halley sent
    await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'Fwd: Re: Weekly Updates', 'Message-ID': '<f2@church.org>', 'In-Reply-To': '<reply-1@mail.gmail.com>', References: `${root} <reply-1@mail.gmail.com>`, ...internal }, 'And this reply'));
    await run();
    await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'Fwd: Re: Weekly Updates', 'Message-ID': '<f3@church.org>', 'In-Reply-To': '<reply-2@mail.gmail.com>', References: `${root} <reply-1@mail.gmail.com> <reply-2@mail.gmail.com>`, ...internal }, 'And this one'));
    await run();
    expect(cp.db.listSessions()).toHaveLength(1); // no new sessions
    const rows = cp.email.store.listInbound({ limit: 5 }).reverse();
    expect(rows.map((r) => [r.status, r.session_id])).toEqual(Array(3).fill(['delivered', s1.id]));
    expect(rows[1]!.trace).toContain('linked through the conversation it was forwarded or replied from');
    expect(runner.prompts[2]!.text).toContain('And this one');
    expect((await mail.sent()).map((m) => m.inReplyTo[0])).toEqual(['<f1@church.org>', '<f2@church.org>', '<f3@church.org>']);
  });

  it('over the daily limit: held for staff and the sender is told', async () => {
    const { cp, mail, runner, deliver, run } = await setup();
    cp.email.updateSettings({ maxSessionsPerUserPerDay: 1 });
    await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'one', 'Message-ID': '<l1@church.org>', ...internal }, 'first'));
    await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'two', 'Message-ID': '<l2@church.org>', ...internal }, 'second'));
    await run();
    expect(runner.prompts).toHaveLength(1);
    expect(cp.email.store.listHeld(null).map((h) => h.held_reason)).toEqual(['Over the daily limit']);
    expect((await mail.sent()).some((m) => m.subject === 'Re: two' && m.text.includes("Halley reached today's limit of 1 new draft by email."))).toBe(true);
  });

  it('published thread: an outsider waits for review (adding starts a follow-up, same owner); an editor writing To Halley starts their own follow-up; thread expiry', async () => {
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

    // An outsider's reply waits on the published session and shows on the dashboard list
    await deliver('inbox', eml({ From: 'Jen <jen@gmail.com>', To: 'halley@church.org', Subject: 'Re: Easter brunch', 'Message-ID': '<j1@gmail.com>', 'In-Reply-To': '<e1@church.org>', References: '<e1@church.org>', ...externalPass('gmail.com') }, 'can we bring kids?'));
    await run();
    expect(runner.prompts).toHaveLength(1);
    const waiting = (await (await cp.app.request('/api/email/waiting', { headers: { Cookie: users.office.cookie } })).json()) as { waiting: Array<{ sessionId: string; status: string; count: number; outsiders: number }> };
    expect(waiting.waiting).toEqual([expect.objectContaining({ sessionId: s1.id, status: 'merged', count: 1, outsiders: 1 })]);
    expect(((await (await cp.app.request('/api/email/waiting', { headers: { Cookie: users.youth.cookie } })).json()) as { waiting: unknown[] }).waiting).toEqual([]); // not theirs to review
    const pending = (await (await cp.app.request(`/api/sessions/${s1.id}/emails/pending`, { headers: { Cookie: users.office.cookie } })).json()) as { emails: Array<{ id: string }> };
    const res = await cp.app.request(`/api/sessions/${s1.id}/emails/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: users.office.cookie },
      body: JSON.stringify({ addIds: [pending.emails[0]!.id], dismissIds: [] }),
    });
    const { sessionId } = (await res.json()) as { sessionId: string };
    await cp.email.idle();
    const s2 = cp.db.getSession(sessionId)!;
    expect(s2.kind).toBe('continuation');
    expect(s2.parent_session_id).toBe(s1.id);
    expect(s2.owner_user_id).toBe(users.office.id);
    expect(s2.email_thread_root).toBe(s1.id);
    expect(runner.prompts[1]!.text).toContain('can we bring kids?');

    // s2 is published too; now the pastor (an editor) replies To Halley: a follow-up of their own,
    // with its one email
    cp.db.updateSession(s2.id, { status: 'merged', merged_at: new Date().toISOString(), merged_sha: 'def' });
    const sentBefore = (await mail.sent()).length;
    await deliver('inbox', eml({ From: 'pastor@church.org', To: 'halley@church.org', Subject: 'Re: Easter brunch', 'Message-ID': '<e2@church.org>', 'In-Reply-To': '<e1@church.org>', References: '<e1@church.org>', ...internal }, 'actually 10:45'));
    await run();
    await cp.email.idle();
    const s3 = cp.db.listSessions().find((x) => x.id !== s1.id && x.id !== s2.id)!;
    expect(s3.kind).toBe('continuation');
    expect(s3.parent_session_id).toBe(s2.id);
    expect(s3.owner_user_id).toBe(users.pastor.id);
    expect(s3.requested_by_email).toBe('pastor@church.org');
    expect(s3.email_thread_root).toBe(s1.id);
    expect(runner.prompts[2]!.text).toContain('actually 10:45');
    const sent = (await mail.sent()).slice(sentBefore);
    expect(sent.map((m) => m.to[0]!.address)).toEqual(['pastor@church.org']);
    expect(cp.email.store.listInbound({ limit: 50 }).find((r) => r.internet_message_id === '<e2@church.org>')!.trace).toContain('is published: follow-up session for pastor@church.org');

    // a later reply attaches to the newest session (s3); after 30 days idle the link expires
    cp.db.prepared('UPDATE email_threads SET last_activity_at = ? WHERE root_session_id = ?').run(new Date(Date.now() - 31 * 86_400_000).toISOString(), s1.id);
    await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'Re: Easter brunch', 'Message-ID': '<e3@church.org>', References: '<e1@church.org> <e2@church.org>', ...internal }, 'new idea'));
    await run();
    expect(cp.db.listSessions()).toHaveLength(4); // started fresh
  });

  it("Halley's email quotes the original, so a reply that starts a follow-up still carries it; the follow-up sees Halley's earlier reply", async () => {
    const { cp, mail, runner, deliver, run, users } = await setup();
    await deliver('inbox', eml({ From: 'Linda Office <office@church.org>', To: 'halley@church.org', Subject: 'Fwd: Sunday Worship Thread 12/06', 'Message-ID': '<sw1@church.org>', Date: 'Tue, 01 Dec 2026 18:41:00 +0000', ...internal },
      'Please add this to the sermon page\n\n---------- Forwarded message ---------\nFrom: Admin <admin@gmail.com>\nDate: Tue, Dec 1, 2026 at 10:37 AM\nSubject: Sunday Worship Thread 12/06\nTo: <list@gmail.com>\n\nDetails for Thanksgiving Service:\nSpeaker: Rev. Daniel Tai\nPassage: Matt. 24:1-14'));
    await run();
    await cp.email.idle();
    const s1 = cp.db.listSessions()[0]!;
    const status = (await mail.sent()).find((m) => m.subject === 'Re: Sunday Worship Thread 12/06')!;
    // Quoted the way mail clients do, below the signature, in both versions
    expect(status.text).toMatch(/— Halley AI[\s\S]*\nOn (Mon|Tue), (Nov 30|Dec 1), 2026 at \d{1,2}:41 [AP]M, Linda Office <office@church\.org> wrote:\n/);
    expect(status.text).toContain('> Speaker: Rev. Daniel Tai');
    expect(status.html).toContain('<blockquote');
    expect(status.html).toContain('Passage: Matt. 24:1-14');

    // Published; then the editor replies to Halley's email (Gmail quotes it, original included)
    cp.db.updateSession(s1.id, { status: 'merged', merged_at: new Date().toISOString(), merged_sha: 'abc' });
    const callsBefore = runner.calls.length;
    const quotedHalley = status.text.trim().split('\n').map((l) => (l ? `> ${l}` : '>')).join('\n');
    await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: `Re: ${status.subject}`, 'Message-ID': '<sw2@church.org>', 'In-Reply-To': status.messageId!, References: `<sw1@church.org> ${status.messageId}`, ...internal },
      `It is the service for this Sunday. The thanksgiving part is a copy and paste error.\n\nOn Tue, Dec 1, 2026 at 10:42 AM Halley AI <halley@church.org> wrote:\n\n${quotedHalley}`));
    await run();
    await cp.email.idle();
    expect(cp.db.listSessions()).toHaveLength(2); // a follow-up of the published session
    // The earlier session's summary reached the agent before the follow-up's first prompt
    const later = runner.calls.slice(callsBefore);
    expect(later).toContain('/internal/context-note');
    expect(later.indexOf('/internal/context-note')).toBeLessThan(later.lastIndexOf('/internal/prompt'));
    const prompt = runner.prompts.at(-1)!.text;
    expect(prompt).toContain('It is the service for this Sunday.');
    expect(prompt).toContain('Speaker: Rev. Daniel Tai'); // the original travelled with the reply
    expect(prompt).toMatch(/<halley_reply n="\d+"[^>]*note="From an earlier session; not in this conversation">/);
    expect(prompt).not.toContain('it is already in this conversation');
    expect(users.office).toBeTruthy();
  });

  it('only mail with Halley in To starts work: Cc and list or Bcc copies go to the held list, or wait in a thread', async () => {
    const { cp, runner, deliver, run, mail } = await setup();
    await deliver('inbox', eml({ From: 'office@church.org', To: 'pastor@church.org', Cc: 'halley@church.org', Subject: 'Lunch', 'Message-ID': '<c1@church.org>', ...internal }, 'Lunch is at noon'));
    await deliver('inbox', eml({ From: 'office@church.org', To: 'staff@church.org', Subject: 'Staff meeting', 'Message-ID': '<l1@church.org>', ...internal }, 'Meeting moved'));
    await run();
    expect(cp.db.listSessions()).toHaveLength(0);
    expect(runner.prompts).toHaveLength(0);
    expect(cp.email.store.listHeld(null).map((h) => h.held_reason)).toEqual(['Halley was only copied (Cc)', 'Not addressed to Halley directly (distribution list or Bcc)']);
    expect(await mail.sent()).toEqual([]); // quiet: the held list shows it

    // In a Halley thread, a Cc'd editor's reply waits for review like any other
    await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'Picnic', 'Message-ID': '<p1@church.org>', ...internal }, 'Picnic page'));
    await run();
    await cp.email.idle();
    const s1 = cp.db.listSessions()[0]!;
    await deliver('inbox', eml({ From: 'pastor@church.org', To: 'office@church.org', Cc: 'halley@church.org', Subject: 'Re: Picnic', 'Message-ID': '<p2@church.org>', 'In-Reply-To': '<p1@church.org>', References: '<p1@church.org>', ...internal }, 'Also add parking'));
    await run();
    expect(cp.email.store.listPendingForThread(s1.id).map((p) => p.internet_message_id)).toEqual(['<p2@church.org>']);
  });

  it('replies from outsiders wait for review without any email; retention dismisses unreviewed mail after 30 days', async () => {
    const { cp, mail, deliver, run } = await setup();
    await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'Picnic', 'Message-ID': '<w1@church.org>', ...internal }, 'Picnic page'));
    await run();
    for (const n of [2, 3, 4]) {
      await deliver('inbox', eml({ From: `p${n}@gmail.com`, To: 'halley@church.org', Subject: 'Re: Picnic', 'Message-ID': `<w${n}@gmail.com>`, References: '<w1@church.org>', ...externalPass('gmail.com') }, `idea ${n}`));
      await run();
    }
    expect(cp.email.store.listInbound({ status: ['pending_review'], limit: 10 })).toHaveLength(3);
    await cp.email.housekeeping();
    // Only Halley's answer to the first email; the daily digest (sent if housekeeping runs after digestHour) is not about it
    expect((await mail.sent()).map((m) => m.subject).filter((s) => !s.startsWith('[Halley: Digest]'))).toEqual(['Re: Picnic']);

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

  it('daily digest only when something is new: new held mail, a draft newly stale (to its owner, once)', async () => {
    const { cp, mail, deliver, run, users } = await setup();
    cp.email.updateSettings({ digestHour: 0 });
    const digests = async () => (await mail.sent()).filter((m) => m.subject.startsWith('[Halley: Digest]'));
    const nextDay = () => cp.email.store.setSetting('email_digest_date', '2000-01-01');
    await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'Picnic', 'Message-ID': '<d1@church.org>', ...internal }, 'Picnic page'));
    await deliver('inbox', eml({ From: 'Preschool <director@preschool.org>', To: 'halley@church.org', Subject: 'Open enrollment', 'Message-ID': '<d2@preschool.org>', ...externalPass('preschool.org') }, 'Post our dates'));
    await run();
    await cp.email.idle();
    const s1 = cp.db.listSessions()[0]!;
    cp.db.prepared('UPDATE editor_sessions SET last_active_at = ? WHERE id = ?').run(new Date(Date.now() - 2 * 86_400_000).toISOString(), s1.id);
    await cp.email.housekeeping();
    let d = await digests();
    const toOffice = d.filter((m) => m.to[0]!.address === 'office@church.org');
    expect(toOffice).toHaveLength(1);
    expect(toOffice[0]!.text).toContain('1 email waiting on the held list');
    expect(toOffice[0]!.text).toContain('Your unpublished email drafts (more than a day old):');
    const toPastor = d.find((m) => m.to[0]!.address === 'pastor@church.org')!;
    expect(toPastor.text).not.toContain('Your unpublished email drafts'); // stale drafts go to their owner only
    expect(d.some((m) => m.to[0]!.address === users.youth.email)).toBe(false);

    // Next day, nothing new: no digest at all
    const before = d.length;
    nextDay();
    await cp.email.housekeeping();
    expect((await digests()).length).toBe(before);

    // New held mail: staff hear about it again; the stale draft is not repeated
    await deliver('inbox', eml({ From: 'Choir <choir@music.org>', To: 'halley@church.org', Subject: 'Concert', 'Message-ID': '<d3@music.org>', ...externalPass('music.org') }, 'Post our concert'));
    await run();
    nextDay();
    await cp.email.housekeeping();
    d = (await digests()).slice(before);
    const again = d.find((m) => m.to[0]!.address === 'office@church.org')!;
    expect(again.text).toContain('2 emails waiting on the held list');
    expect(again.text).not.toContain('Your unpublished email drafts');
  });
});
