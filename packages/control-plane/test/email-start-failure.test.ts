/**
 * The workspace cannot start (here: its git fetch from the control plane fails) when the first
 * email of a thread arrives. The email must not be lost: it waits in the draft, and adding it from
 * Review new emails hands it to the agent once the workspace works again.
 */
import { describe, expect, it } from 'vitest';
import { eml, internal, setup } from './helpers/email-fixture.js';

describe('email: workspace fails to start on the first email', () => {
  it('keeps the email waiting in the draft so it can be run again', async () => {
    const { cp, mail, runner, driver, deliver, run, users } = await setup();
    const realEnsure = driver.ensureRunning;
    driver.ensureRunning = async () => {
      throw new Error("Command failed: git fetch origin: exited with 128\nfatal: unable to access 'http://control-plane:3000/internal/git/repo.git/': Could not resolve host: control-plane");
    };

    await deliver('inbox', eml({ From: 'Linda Office <office@church.org>', To: 'halley@church.org', Subject: 'Sunday Worship Thread', 'Message-ID': '<w1@church.org>', ...internal }, 'Please add the sermon title "Hope" to Sunday.'));
    await run();

    const [session] = cp.db.listSessions();
    expect(session).toBeTruthy();
    expect(runner.prompts).toHaveLength(0); // the agent never got the email
    const status = (await mail.sent()).find((m) => m.to[0]!.address === 'office@church.org')!;
    expect(status.subject).toBe('Re: Sunday Worship Thread');
    expect(status.text).toMatch(/^I couldn't start on this\./);
    expect(status.text).toContain('Reply "try again"');
    expect(status.text).toContain(`Open the draft in Halley: https://halley.church.org/?session=${session!.id}\n`);

    // The draft shows the email as waiting, instead of opening blank
    const dto = (await (await cp.app.request(`/api/sessions/${session!.id}`, { headers: { Cookie: users.office.cookie } })).json()) as { session: { pendingEmailCount: number } };
    expect(dto.session.pendingEmailCount).toBe(1);
    const { emails } = (await (await cp.app.request(`/api/sessions/${session!.id}/emails/pending`, { headers: { Cookie: users.office.cookie } })).json()) as { emails: Array<{ id: string; text: string }> };
    expect(emails).toHaveLength(1);
    expect(emails[0]!.text).toContain('sermon title "Hope"');

    // The workspace works again; adding the email runs it
    driver.ensureRunning = realEnsure;
    const review = await cp.app.request(`/api/sessions/${session!.id}/emails/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: users.office.cookie },
      body: JSON.stringify({ addIds: [emails[0]!.id], dismissIds: [] }),
    });
    expect(review.status).toBe(200);
    await cp.email.idle();
    expect(runner.prompts).toHaveLength(1);
    expect(runner.prompts[0]!.text).toContain('sermon title "Hope"');
    expect(cp.email.store.getInbound(emails[0]!.id)!.status).toBe('added');
  });

  it('runs the first email too when its sender answers "try again"', async () => {
    const { cp, mail, runner, driver, deliver, run } = await setup();
    const realEnsure = driver.ensureRunning;
    driver.ensureRunning = async () => { throw new Error('workspace did not start'); };
    await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'Easter', 'Message-ID': '<t1@church.org>', ...internal }, 'Add Easter brunch.'));
    await run();
    driver.ensureRunning = realEnsure;
    const [note] = await mail.sent();
    await deliver('inbox', eml({ From: 'office@church.org', To: 'halley@church.org', Subject: 'Re: Easter', 'Message-ID': '<t2@church.org>', 'In-Reply-To': note!.messageId!, ...internal }, 'Try again'));
    await run();
    expect(runner.prompts).toHaveLength(1);
    expect(runner.prompts[0]!.text).toMatch(/Add Easter brunch\.[\s\S]*Try again/);
    expect(cp.email.store.listInbound({ limit: 5 }).map((r) => r.status)).toEqual(['delivered', 'delivered']);
    expect((await mail.sent()).at(-1)!.text).toContain('Review and publish: ');
  });

  it('keeps emails added from review when the workspace fails to start', async () => {
    const { cp, runner, driver, deliver, run, users } = await setup();
    await deliver('inbox', eml({ From: 'Linda Office <office@church.org>', To: 'halley@church.org', Subject: 'Easter', 'Message-ID': '<e1@church.org>', ...internal }, 'Add Easter brunch.'));
    await run();
    const [session] = cp.db.listSessions();
    await deliver('inbox', eml({ From: 'pastor@church.org', To: 'office@church.org', Cc: 'halley@church.org', Subject: 'Re: Easter', 'Message-ID': '<e2@church.org>', 'In-Reply-To': '<e1@church.org>', References: '<e1@church.org>', ...internal }, 'Make it 10:45'));
    await run();
    const { emails } = (await (await cp.app.request(`/api/sessions/${session!.id}/emails/pending`, { headers: { Cookie: users.office.cookie } })).json()) as { emails: Array<{ id: string }> };
    expect(emails).toHaveLength(1);

    driver.ensureRunning = async () => {
      throw new Error('workspace did not start');
    };
    await cp.app.request(`/api/sessions/${session!.id}/emails/review`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: users.office.cookie },
      body: JSON.stringify({ addIds: [emails[0]!.id], dismissIds: [] }),
    });
    await cp.email.idle();
    expect(runner.prompts).toHaveLength(1); // only the first email
    expect(cp.email.store.getInbound(emails[0]!.id)!.status).toBe('pending_review');
  });
});
