/** Talking with Halley by email: who it answers, when it stays quiet, and when a card with the draft is shown. */
import { describe, expect, it } from 'vitest';
import { eml, externalPass, internal, setup } from './helpers/email-fixture.js';

const CARD = 'Not live yet';

async function talk() {
  const t = await setup();
  t.runner.agent.review = { cards: ['Events page'] };
  const pictures: string[] = [];
  Object.assign(t.cp.email['ctx'].readySnapshots, {
    start: () => {},
    waitFor: async () => {},
    changePicture: async (_id: string, key: string) => (pictures.push(key), Buffer.from('JPEG')),
  });
  let n = 0;
  /** Sends an email, runs Halley, and returns what Halley sent back. */
  const say = async (body: string, opts: { from?: string; to?: string; cc?: string; answer?: { says: string; changes?: boolean }; again?: { says: string; changes?: boolean }; outside?: boolean } = {}) => {
    for (const a of [opts.answer, opts.again]) if (a) t.runner.agent.script.push(a);
    const before = (await t.mail.sent()).length;
    n++;
    const h: Record<string, string> = { From: opts.from ?? 'office@church.org', To: opts.to ?? 'halley@church.org', Subject: n > 1 ? 'Re: Picnic' : 'Picnic', 'Message-ID': `<c${n}@church.org>`, ...(opts.outside ? externalPass('gmail.com') : internal) };
    if (opts.cc) h.Cc = opts.cc;
    if (n > 1) h.References = '<c1@church.org>';
    await t.deliver('inbox', eml(h, body));
    await t.run();
    return (await t.mail.sent()).slice(before);
  };
  const row = () => t.cp.email.store.listInbound({ limit: 1 })[0]!;
  return { ...t, say, row, pictures };
}

describe('a conversation with Halley by email', () => {
  it('goes back and forth on one draft, and shows the card when the draft changed or it is asked for', async () => {
    const { cp, runner, say, row, pictures } = await talk();
    runner.agent.review = { cards: [] };
    let [m] = await say('Add the picnic', { answer: { says: 'What day is it?\n[[question]]' } });
    expect(m).toMatchObject({ subject: 'Re: Picnic', inReplyTo: ['<c1@church.org>'] });
    expect(m!.text).toMatch(/^What day is it\?\n\n---/);

    runner.agent.review = { cards: ['Events page', 'Home page', 'Menu'] };
    [m] = await say('Saturday', { answer: { says: 'Added it.\n[[changed]]', changes: true } });
    expect(m!.text).toContain(`Picnic · ${CARD}\nChanges: Events page, Home page and 1 more\nReview and publish: `);
    expect(m!.text).not.toContain('[[');
    expect(m!.html).toContain('src="cid:change.');
    expect(m!.attachments.map((a) => a.contentType)).toEqual(['image/jpeg']);
    expect(pictures).toHaveLength(1);

    // An answer about something else: no card. The same draft again only when Halley asks for it
    [m] = await say('Is parking free?', { answer: { says: 'The site says so.\n[[nothing-to-do]]' } });
    expect(m!.text).not.toContain(CARD);
    [m] = await say('Publish it please', { answer: { says: "I can't publish by email, but it's one click here.\n[[show-draft]]\n[[nothing-to-do]]" } });
    expect(m!.text).toContain('Review and publish: ');

    // Someone edited the draft in Halley meanwhile: the card is shown although this turn changed nothing
    runner.agent.script.push({ says: 'in the chat', changes: true });
    await runner.fetchImpl('http://runner.test/internal/prompt', { method: 'POST', body: JSON.stringify({ text: 'x', attachments: [] }) });
    [m] = await say('What time is it?', { answer: { says: 'At noon.\n[[nothing-to-do]]' } });
    expect(m!.text).toContain(CARD);

    expect(await say('Thanks!', { answer: { says: '[[no-reply]]' } })).toEqual([]);
    expect(row()).toMatchObject({ status: 'no_reply' });
    expect(row().trace).toContain('no email sent');
    // Changes undone: nothing to look at
    runner.agent.review = { cards: [] };
    [m] = await say('Undo all of it', { answer: { says: 'Everything is back.\n[[changed]]', changes: true } });
    expect(m!.text).not.toContain('http');
    expect(cp.db.listSessions()).toHaveLength(1);
    expect(runner.prompts).toHaveLength(8);
  });

  it('never passes on a change that did not happen', async () => {
    const { runner, say } = await talk();
    let [m] = await say('Add the picnic', { answer: { says: 'Done!\n[[changed]]' }, again: { says: 'Added it.\n[[changed]]', changes: true } });
    expect(runner.prompts[1]!.text).toContain('no file in this draft changed');
    expect(m!.text).toMatch(/^Added it\./);
    [m] = await say('Make it noon', { answer: { says: 'Done!\n[[changed]]' }, again: { says: 'Done!\n[[changed]]' } });
    expect(m!.text).toMatch(/^I tried to make this change, but nothing on the website changed\./);
    expect(runner.prompts).toHaveLength(4);
  });

  it('always answers a first email sent to Halley alone', async () => {
    const { say, cp } = await talk();
    const [m] = await say('Thanks for all you do', { answer: { says: '[[no-reply]]' } });
    expect(m!.text).toMatch(/^Thanks for your email\./);
    expect(cp.db.listSessions()).toHaveLength(0);
  });

  it('with several people on the email: answers Halley users only, stays out of their talk, lets staff steer', async () => {
    const { say, row, runner, cp, users } = await talk();
    const who = (m: { to: Array<{ address: string }>; cc: Array<{ address: string }> }) => [...m.to, ...m.cc].map((a) => a.address);
    const all = { cc: 'youth@church.org, jen@gmail.com' };
    let [m] = await say('Please add the picnic', { ...all });
    expect(who(m!)).toEqual(['office@church.org', 'youth@church.org']);
    expect(runner.prompts[0]!.text).toContain('talking to each other');

    // Staff editor: updates the owner's draft, and both hear
    [m] = await say('Make it 11', { from: 'pastor@church.org', to: 'halley@church.org, office@church.org' });
    expect(who(m!)).toEqual(['pastor@church.org', 'office@church.org']);
    expect(cp.db.listSessions().map((s) => s.owner_user_id)).toEqual([users.office.id]);
    // Someone who can't edit this draft, and an outsider: behind Review
    for (const p of [{ from: 'youth@church.org' }, { from: 'jen@gmail.com', outside: true }]) {
      expect((await say('Make it 12', p)).filter((x) => x.subject === 'Re: Picnic')).toEqual([]);
      expect(row().status).toBe('pending_review');
    }
    expect(await say('Linda, are you bringing chairs?', { from: 'pastor@church.org', to: 'office@church.org, halley@church.org', answer: { says: '[[no-reply]]' } })).toEqual([]);
    expect(runner.prompts).toHaveLength(3);
  });

  it('after publishing: points at what is live, and a change becomes a follow-up', async () => {
    const { say, runner, cp } = await talk();
    await say('Add the picnic');
    const first = cp.db.listSessions()[0]!;
    cp.db.updateSession(first.id, { status: 'published', merged_at: '2026-12-01T18:00:00Z' });
    runner.agent.review = { cards: [] };
    let [m] = await say('Is it up?', { answer: { says: 'Yes.\n[[show-draft]]\n[[nothing-to-do]]' } });
    expect(m!.text).toContain('Picnic · Live on the website\nPublished Tuesday, December 1\n');
    expect(m!.text).toContain(`Open in Halley: https://halley.church.org/?session=${first.id}\n`);
    expect(await say('Thank you!', { answer: { says: '[[no-reply]]' } })).toEqual([]);
    expect(cp.db.listSessions()).toHaveLength(1); // no empty follow-ups left behind
    runner.agent.review = { cards: ['Events page'] };
    [m] = await say('Actually Sunday');
    expect(m!.text).toContain(`Follow-up: Picnic · ${CARD}`);
    expect(cp.db.listSessions()).toHaveLength(2);
  });

  it('picks up emails that were waiting for their turn when Halley restarts', async () => {
    const { say, cp, runner, row } = await talk();
    await say('Add the picnic');
    cp.email['enqueue'] = () => {};
    await say('Make it noon');
    expect(row().status).toBe('queued');
    delete (cp.email as unknown as Record<string, unknown>).enqueue;
    cp.email.start();
    await cp.email.idle();
    expect(row().status).toBe('delivered');
    expect(runner.prompts).toHaveLength(2);
  });
});
