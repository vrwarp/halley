import { describe, expect, it } from 'vitest';
import { eml, internal, setup } from './helpers/email-fixture.js';

const REPLY = "The 12/27 message is already on the [Sermons](/sermons) page.\n\nIf you send the Spotify playlist, I'll swap it in.";
const MARKED = `${REPLY}\n\n[[nothing-to-do]]`;
const first = (extra: Record<string, string> = {}, body = 'Here is the final run sheet') =>
  eml({ From: 'Linda Office <office@church.org>', To: 'halley@church.org', Cc: 'pastor@church.org', Subject: 'Sunday Worship', 'Message-ID': '<m1@church.org>', ...internal, ...extra }, body);

describe('an email that needs no change to the website', () => {
  it('tells only the sender why, removes the empty draft, and starts a new one on a reply', async () => {
    const { cp, mail, runner, deliver, run } = await setup();
    runner.agent.noChange = MARKED;
    await deliver('inbox', first());
    await run();

    expect(runner.prompts[0]!.text).toContain('<if_nothing_to_do>');
    expect(cp.db.listSessions()).toHaveLength(0);
    const sent = await mail.sent();
    expect(sent.map((m) => m.to[0]!.address)).toEqual(['office@church.org']);
    const note = sent[0]!;
    expect(note.subject).toBe('[Halley: Nothing to do] Sunday Worship');
    expect(note.text).toContain('There was nothing to change on the website.');
    expect(note.text).toContain("If you send the Spotify playlist, I'll swap it in.");
    expect(note.text + note.html).not.toMatch(/nothing-to-do\]|Open in Halley|\?session=|Take over/);
    const row = cp.email.store.listInbound({ limit: 5 })[0]!;
    expect(row).toMatchObject({ status: 'nothing_to_do', session_id: null, root_session_id: null });

    runner.agent.noChange = null;
    await deliver('inbox', first({ Subject: 'Re: [Halley: Nothing to do] Sunday Worship', 'Message-ID': '<m2@church.org>', 'In-Reply-To': note.messageId!, References: `<m1@church.org> ${note.messageId}` }, 'Please add the songs anyway'));
    await run();
    expect(cp.db.listSessions()).toHaveLength(1);
    expect(runner.prompts).toHaveLength(2);
    expect(cp.email.store.listInbound({ limit: 5 }).some((r) => r.status === 'pending_review')).toBe(false);
  });

  it('removes only the follow-up draft of a published thread, which keeps working', async () => {
    const { cp, runner, deliver, run } = await setup();
    await deliver('inbox', first());
    await run();
    const published = cp.db.listSessions()[0]!;
    cp.db.updateSession(published.id, { status: 'published' });

    runner.agent.noChange = MARKED;
    for (const id of ['<m2@church.org>', '<m3@church.org>']) {
      await deliver('inbox', first({ 'Message-ID': id, 'In-Reply-To': '<m1@church.org>', References: '<m1@church.org>' }));
      await run();
      expect(cp.db.listSessions().map((s) => s.id)).toEqual([published.id]);
    }
    expect(runner.prompts).toHaveLength(3);
    expect(cp.email.store.listInbound({ limit: 5 }).filter((r) => r.status === 'nothing_to_do').map((r) => r.root_session_id)).toEqual([published.id, published.id]);
  });

  it.each([
    ['the agent did not say so', REPLY, []],
    ['an attachment could not be used', MARKED, [{ name: 'songs.doc', type: 'application/msword', data: Buffer.from('x') }]],
  ])('keeps the draft and the usual email when %s', async (_name, reply, attachments) => {
    const { cp, mail, runner, deliver, run } = await setup();
    runner.agent.noChange = reply;
    await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'Songs', 'Message-ID': '<k1@church.org>', ...internal }, 'See attached', attachments));
    await run();
    expect(cp.db.listSessions()).toHaveLength(1);
    const [note] = await mail.sent();
    expect(note!.subject).toBe('[Halley: No change] Songs');
    expect(note!.text).toContain('Open in Halley: ');
    expect(note!.text).not.toContain('publish=1');
    expect(note!.text).not.toContain('nothing-to-do');
  });

  it('keeps the draft while someone has it open', async () => {
    const { cp, mail, runner, deliver, run } = await setup();
    runner.agent.noChange = MARKED;
    const get = cp.email['ctx'].browserWsBySession;
    const original = get.get.bind(get);
    get.get = () => new Set([{ readyState: 3, close: () => {}, send: () => {} }]) as never;
    await deliver('inbox', first());
    await run();
    get.get = original;
    expect(cp.db.listSessions()).toHaveLength(1);
    expect((await mail.sent())[0]!.subject).toBe('[Halley: No change] Sunday Worship');
  });

  it('keeps the draft when the email to the sender fails', async () => {
    const { cp, mail, runner, deliver, run } = await setup();
    runner.agent.noChange = MARKED;
    mail.sendRaw = async () => { throw new Error('mailbox down'); };
    await deliver('inbox', first());
    await run();
    expect(cp.db.listSessions()).toHaveLength(1);
    expect(cp.email.store.listInbound({ limit: 5 })[0]!.status).toBe('delivered');
  });
});
