// @vitest-environment happy-dom
import type { UserDto } from '@halley/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailLogRowDto, EmailSettingsDto, EmailStatusDto, HeldEmailDto } from '../api.js';
import type { EmailPart } from '../lib/app-route.js';

const names = ['emailStatus', 'emailPeople', 'waitingEmails', 'heldEmails', 'emailLog', 'emailEvents', 'adminAliases', 'adminAddAlias', 'adminRemoveAlias', 'updateEmailSettings', 'claimHeld', 'dismissHeld', 'emailDeleteNow', 'emailSelfTest', 'emailPollNow', 'testEmailConnection', 'activateEmailCert', 'generateEmailCert', 'uploadEmailSetupReport'] as const;
const api = Object.fromEntries(names.map((n) => [n, vi.fn()])) as Record<(typeof names)[number], ReturnType<typeof vi.fn>>;
vi.mock('../api.js', () => ({ api: { ...api, heldHtmlUrl: () => '', emailFixtureUrl: () => '/fixture', emailDiagnosticsUrl: () => '/diagnostics' } }));

const { EmailAdminTab } = await import('./EmailAdminTab.js');
const { emailOverview, MonthlyBudget } = await import('./EmailSummary.js');
const { clearUnsaved } = await import('./unsaved.js');

const person = (id: string, name: string) => ({ id, name, email: `${id}@church.org`, isAdmin: id === 'ruth', isStaffEditor: false }) as UserDto;
const people = [person('ruth', 'Ruth'), person('dan', 'Dan'), person('linda', 'Linda')];
const settings: EmailSettingsDto = {
  mode: 'on', mailbox: 'halley@church.org', tenantId: 't', clientId: 'c', internalDomains: ['church.org'], canaryMailbox: 'office@church.org', webhookEnabled: true,
  maxSessionsPerUserPerDay: 15, orgMonthlyBudgetUsd: 0, digestHour: 6, standingInstructions: 'Be brief.', watchedLists: [], timeZone: 'America/Los_Angeles',
};
const status = (over: Partial<EmailStatusDto> = {}): EmailStatusDto => ({
  configured: true, mode: 'on', driver: 'graph', settings, cert: { active: { thumbprint: 'A', notAfter: '2028-01-01T00:00:00Z', daysLeft: 400 }, pending: null },
  lastPollAt: new Date().toISOString(), lastPollOkAt: new Date().toISOString(), lastError: null, oldestUnprocessedMinutes: null, heldCount: 0, pendingReviewCount: 0, junkCount: 0,
  webhook: { enabled: true, subscriptionId: 's', expiresAt: null, lastNotificationAt: null, lastValidationAt: null, url: 'https://h.test/api/email/notifications', error: null },
  canary: { ok: true, detail: 'denied', checkedAt: new Date().toISOString() }, selfTest: null, selfTestSentAt: null, lastListPosts: {}, issues: [],
  alertRecipients: [{ id: 'ruth', email: '', name: 'Ruth' }], staffEditors: [{ id: 'ruth', email: '', name: 'Ruth', isAdmin: true }],
  ...over,
});
const held = (over: Partial<HeldEmailDto> = {}): HeldEmailDto =>
  ({ id: 'h1', from: 'joy@gmail.com', fromName: 'Joy', subject: 'VBS dates', receivedAt: new Date().toISOString(), why: "Halley doesn't know this address.", spoof: false, text: 'They moved', quoted: '', attachments: [], hasHtml: false, canSuggestAlias: true, ...over }) as HeldEmailDto;
const row = (over: Partial<EmailLogRowDto> = {}): EmailLogRowDto =>
  ({ id: 'l1', from: 'linda@church.org', fromName: 'Linda', subject: 'Picnic', receivedAt: new Date().toISOString(), folder: 'inbox', status: 'delivered', group: 'worked', did: 'Started a draft', steps: ['It was sent from inside your Microsoft 365.'], sessionId: 's1', trace: 'raw trail', attempts: 1, lastError: null, purged: false, ...over }) as EmailLogRowDto;

const flush = () => act(async () => void (await new Promise((r) => setTimeout(r, 0))));
const click = async (el: HTMLElement) => {
  fireEvent.click(el);
  await flush();
};
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const onOpenSession = vi.fn();
/** The tab with its address bar. */
function Page({ start = null }: { start?: EmailPart | null }) {
  const [part, setPart] = useState(start);
  return <EmailAdminTab part={part} active user={people[0]!} onOpen={setPart} onOpenSession={onOpenSession} onOpenTeamAccess={() => {}} />;
}
const open = async (start: EmailPart | null = null) => {
  const view = render(<Page start={start} />);
  await flush();
  await flush();
  return view;
};
/** The server keeps what is saved. */
const keep = (st = status()) => {
  let now = st;
  api.emailStatus.mockImplementation(async () => now);
  api.updateEmailSettings.mockImplementation(async (patch: Partial<EmailSettingsDto>) => {
    now = { ...now, settings: { ...now.settings, ...patch }, mode: patch.mode ?? now.mode };
    return { settings: now.settings };
  });
};

beforeEach(() => {
  keep();
  api.emailPeople.mockResolvedValue({ users: people });
  api.waitingEmails.mockResolvedValue({ waiting: [] });
  api.heldEmails.mockResolvedValue({ held: [] });
  api.emailLog.mockResolvedValue({ emails: [row()] });
  api.emailEvents.mockResolvedValue({ events: [] });
  api.adminAliases.mockResolvedValue({ aliases: [] });
});
afterEach(() => {
  cleanup();
  clearUnsaved();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

describe('Mail', () => {
  it('starts a draft from held mail, for the admin or for someone else', async () => {
    api.heldEmails.mockResolvedValue({ held: [held()] });
    api.claimHeld.mockResolvedValue({ sessionId: 's9' });
    await open();
    const who = screen.getByLabelText('Start a draft for') as HTMLSelectElement;
    expect([...who.options].map((o) => o.text)).toEqual(['Me', 'Dan', 'Linda']);
    expect(screen.queryByRole('checkbox')).toBeNull();
    fireEvent.change(who, { target: { value: 'dan' } });
    fireEvent.click(screen.getByRole('checkbox', { name: /joy@gmail.com belongs to Dan/ }));
    await click(button('Start draft'));
    expect(api.claimHeld).toHaveBeenCalledWith('h1', { forUserId: 'dan', suggestAlias: true });
    expect(onOpenSession).toHaveBeenCalledWith('s9');
  });

  it('deletes held mail only after saying that it is gone for good', async () => {
    api.heldEmails.mockResolvedValue({ held: [held()] });
    await open();
    await click(button('Delete'));
    expect(screen.getByText("Delete it from Halley and the mailbox? This can't be undone.")).toBeTruthy();
    expect(api.dismissHeld).not.toHaveBeenCalled();
    await click(button('Keep'));
    expect(api.dismissHeld).not.toHaveBeenCalled();
    await click(button('Delete'));
    api.dismissHeld.mockRejectedValueOnce(new Error('Mailbox is busy'));
    await click(button('Delete'));
    expect(screen.getByRole('alert').textContent).toContain('Mailbox is busy');
    await click(button('Delete'));
    expect(api.dismissHeld).toHaveBeenCalledTimes(2);
  });

  it('never offers a possible fake as a normal request', async () => {
    api.heldEmails.mockResolvedValue({ held: [held({ spoof: true, fromName: 'Dan', from: 'dan@church.org', why: 'This may be a fake.' })] });
    api.claimHeld.mockResolvedValue({ sessionId: 's9' });
    await open();
    expect(screen.getByText("Says it's Dan")).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Start draft' })).toBeNull();
    expect(button('Delete').className).toContain('bg-stone-900');
    await click(button("It's real, start a draft as me"));
    expect(api.claimHeld).toHaveBeenCalledWith('h1', { forUserId: null, suggestAlias: false });
  });

  it('filters and searches the mail, and tells what happened to one', async () => {
    api.emailLog.mockResolvedValue({ emails: [row(), row({ id: 'l2', subject: 'Sale', fromName: 'Shop', from: 'news@shop.example', group: 'ignored', did: 'Ignored, mailing list', status: 'dropped', sessionId: null })] });
    await open();
    await click(button('Ignored'));
    expect(screen.queryByText('Picnic')).toBeNull();
    expect(screen.getByText('Sale')).toBeTruthy();
    await click(button('All'));
    fireEvent.change(screen.getByLabelText('Search mail'), { target: { value: 'linda' } });
    expect(screen.queryByText('Sale')).toBeNull();
    await click(button(/Picnic/));
    const dialog = within(screen.getByRole('dialog'));
    expect(dialog.getByText('It was sent from inside your Microsoft 365.')).toBeTruthy();
    await click(dialog.getByRole('button', { name: 'Delete this email' }));
    expect(dialog.getByText("Delete it from Halley and the mailbox? The draft stays. This can't be undone.")).toBeTruthy();
    await click(dialog.getByRole('button', { name: 'Delete' }));
    expect(api.emailDeleteNow).toHaveBeenCalledWith('l1');
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('opens the waiting emails of a draft for review', async () => {
    api.waitingEmails.mockResolvedValue({ waiting: [{ sessionId: 's4', title: 'Easter', count: 2 }] });
    await open();
    await click(button('Review the emails for Easter'));
    expect(onOpenSession).toHaveBeenCalledWith('s4', { openEmailReview: true });
  });
});

describe('Settings', () => {
  it('saves a new mailing list with the button in its form, and says what is missing', async () => {
    await open('settings');
    await click(button('Add a mailing list'));
    // The button that opens the form is gone, so it can't be mistaken for Save
    expect(screen.queryByRole('button', { name: 'Add a mailing list' })).toBeNull();
    await click(button('Save mailing list'));
    expect(screen.getByRole('alert').textContent).toBe('Enter the mailing list address.');
    fireEvent.change(screen.getByLabelText('Mailing list address'), { target: { value: 'Updates@googlegroups.com' } });
    await click(button('Save mailing list'));
    expect(screen.getByRole('alert').textContent).toBe('Choose who looks after it.');
    fireEvent.change(screen.getByLabelText('Who looks after it'), { target: { value: 'linda' } });
    await click(button('Save mailing list'));
    await flush();
    expect(api.updateEmailSettings).toHaveBeenCalledWith({ watchedLists: [{ address: 'updates@googlegroups.com', ownerUserId: 'linda', instructions: '' }] });
    expect(screen.getByText('updates@googlegroups.com')).toBeTruthy();
    expect(screen.getByText('Saved')).toBeTruthy();
    expect(screen.getByText('No posts yet. Is halley@church.org a member of the group?')).toBeTruthy();
  });

  it('edits and stops reading a mailing list', async () => {
    keep(status({ settings: { ...settings, watchedLists: [{ address: 'a@g.org', ownerUserId: 'dan', instructions: 'x' }, { address: 'b@g.org', ownerUserId: 'gone', instructions: '' }] } }));
    await open('settings');
    expect(screen.getByText('Nobody looks after it any more. Choose someone.')).toBeTruthy();
    await click(button('Edit a@g.org'));
    fireEvent.change(screen.getByLabelText('Mailing list address'), { target: { value: 'b@g.org' } });
    await click(button('Save mailing list'));
    expect(screen.getByRole('alert').textContent).toBe('Halley already reads this mailing list.');
    await click(button('Stop reading it'));
    await click(button('Stop reading'));
    expect(api.updateEmailSettings).toHaveBeenCalledWith({ watchedLists: [{ address: 'b@g.org', ownerUserId: 'gone', instructions: '' }] });
  });

  it("offers time zones by name and sets this device's with one button", async () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ timeZone: 'America/Chicago' } as Intl.ResolvedDateTimeFormatOptions);
    await open('settings');
    const zone = screen.getByLabelText('Church time zone') as HTMLSelectElement;
    expect(zone.value).toBe('America/Los_Angeles');
    expect(zone.selectedOptions[0]!.text).toBe('Los Angeles (Pacific Time)');
    await click(button("Use this device's time zone"));
    await flush();
    expect(api.updateEmailSettings).toHaveBeenCalledWith({ timeZone: 'America/Chicago' });
    expect(screen.getByText("Set to this device's time zone: Chicago (Central Time)")).toBeTruthy();
    expect((screen.getByLabelText('Church time zone') as HTMLSelectElement).value).toBe('America/Chicago');
  });

  it('keeps unsaved instructions when the person looks at another tab', async () => {
    await open('settings');
    expect(screen.queryByRole('button', { name: 'Save instructions' })).toBeNull();
    fireEvent.change(screen.getByLabelText('Instructions for every email'), { target: { value: 'Be kind.' } });
    await click(button('Connection'));
    await click(button('Settings'));
    expect((screen.getByLabelText('Instructions for every email') as HTMLTextAreaElement).value).toBe('Be kind.');
    const leaving = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(leaving);
    expect(leaving.defaultPrevented).toBe(true);
    await click(button('Save instructions'));
    await flush();
    expect(api.updateEmailSettings).toHaveBeenCalledWith({ standingInstructions: 'Be kind.' });
    expect(screen.queryByRole('button', { name: 'Save instructions' })).toBeNull();
  });

  it('saves the daily limit when it is left, and puts back one that makes no sense', async () => {
    await open('settings');
    const limit = screen.getByLabelText('New drafts per person per day') as HTMLInputElement;
    fireEvent.change(limit, { target: { value: '' } });
    fireEvent.blur(limit);
    expect(limit.value).toBe('15');
    fireEvent.change(limit, { target: { value: '20' } });
    fireEvent.blur(limit);
    await flush();
    expect(api.updateEmailSettings.mock.calls).toEqual([[{ maxSessionsPerUserPerDay: 20 }]]);
  });
});

describe('Connection and setup', () => {
  it('shows how the self-test went', async () => {
    api.emailSelfTest.mockImplementation(async () => {
      api.emailStatus.mockResolvedValue(status({ selfTestSentAt: new Date().toISOString() }));
    });
    await open('connection');
    await click(button('Send a self-test'));
    await flush();
    expect(screen.getByText(/waiting for it to arrive/)).toBeTruthy();
    expect((button('Send a self-test') as HTMLButtonElement).disabled).toBe(true);
    api.emailStatus.mockResolvedValue(status({ selfTest: { ok: true, detail: 'Sent, received and processed in 4 s', at: new Date().toISOString() } }));
    api.testEmailConnection.mockResolvedValue({ access: { ok: true, detail: '' }, canary: null });
    await click(button('Check now'));
    await flush();
    expect(screen.getByText('Passed just now. Sent, received and processed in 4 s.')).toBeTruthy();
  });

  it('switches email off and on from the menu at the top', async () => {
    await open();
    await click(button(/^Email requests: On/));
    await click(within(screen.getByRole('group', { name: 'Email requests' })).getByRole('button', { name: /^Off/ }));
    await flush();
    expect(api.updateEmailSettings).toHaveBeenCalledWith({ mode: 'off' });
    expect(screen.getByRole('heading', { name: 'Email is switched off' })).toBeTruthy();
    await click(button('Switch on'));
    expect(api.updateEmailSettings).toHaveBeenLastCalledWith({ mode: 'on' });
  });

  it('stays in the setup when the connection starts to work halfway through', async () => {
    const cert = { thumbprint: 'B', notAfter: '2028-01-01T00:00:00Z', daysLeft: 700 };
    api.emailStatus.mockResolvedValue(status({ configured: false, mode: 'off', canary: null, cert: { active: null, pending: cert } }));
    await open('mail');
    expect(screen.getByRole('heading', { name: 'Set up email requests' })).toBeTruthy();
    api.activateEmailCert.mockResolvedValue({ ok: true, detail: '' });
    api.testEmailConnection.mockResolvedValue({ access: { ok: true, detail: 'Opened it' }, canary: { ok: true, detail: 'Refused' } });
    api.emailStatus.mockResolvedValue(status({ mode: 'off', cert: { active: cert, pending: null } }));
    await click(button('Test the connection'));
    await flush();
    expect(screen.getByText('Opened it')).toBeTruthy();
    await click(button('Continue'));
    await click(button('Start a dry run'));
    await flush();
    expect(screen.getByRole('heading', { name: 'Email requests' })).toBeTruthy();
  });

  it('keeps the old certificate when the new one does not work yet', async () => {
    const st = status({ cert: { ...status().cert, pending: { thumbprint: 'B', notAfter: '2029-01-01T00:00:00Z', daysLeft: 700 } } });
    api.emailStatus.mockResolvedValue(st);
    api.activateEmailCert.mockResolvedValue({ ok: false, detail: 'Microsoft refused it' });
    await open('renew');
    await click(button('Continue'));
    await click(button('Test the connection'));
    await flush();
    expect(screen.getByText('Microsoft refused it')).toBeTruthy();
    expect(screen.getByText(/can take up to 2 hours/)).toBeTruthy();
    expect(api.testEmailConnection).not.toHaveBeenCalled();
  });

  it('says when the page could not load, and tries again', async () => {
    api.emailStatus.mockRejectedValueOnce(new Error('No connection'));
    await open();
    expect(screen.getByRole('alert').textContent).toContain('No connection');
    await click(button('Try again'));
    await flush();
    expect(screen.getByText('Picnic')).toBeTruthy();
  });
});

describe('beside the other admin tabs', () => {
  /** The tab as the admin page holds it: the address has a part only while the tab is shown. */
  const tab = (part: EmailPart | null, active: boolean, onOpen = vi.fn()) => ({ onOpen, el: <EmailAdminTab part={part} active={active} user={people[0]!} onOpen={onOpen} onOpenSession={onOpenSession} onOpenTeamAccess={() => {}} /> });

  it('comes back to the part that was open, with fresh facts', async () => {
    const view = render(tab('settings', true).el);
    await flush();
    expect(button('Settings').getAttribute('aria-current')).toBe('page');
    view.rerender(tab(null, false).el);
    await flush();
    const before = api.emailStatus.mock.calls.length;
    view.rerender(tab(null, true).el);
    await flush();
    expect(button('Settings').getAttribute('aria-current')).toBe('page');
    expect(api.emailStatus.mock.calls.length).toBe(before + 1);
  });

  it('never pulls the person away from another tab, even when email is not set up', async () => {
    keep(status({ configured: false, mode: 'off' }));
    const hidden = tab(null, false);
    const view = render(hidden.el);
    await flush();
    expect(hidden.onOpen).not.toHaveBeenCalled();
    const shown = tab(null, true);
    view.rerender(shown.el);
    await flush();
    expect(shown.onOpen).toHaveBeenCalledWith('setup');
  });
});

describe('the rest of the admin page', () => {
  it('says on the overview how email is doing, and which part to open for it', () => {
    const over = (st: EmailStatusDto, needsYou = 0) => emailOverview({ status: st, needsYou });
    expect(over(status(), 2)).toEqual({ stats: ['On', '2 emails need you'], part: 'mail' });
    expect(over(status({ mode: 'off' }))).toEqual({ stats: ['Off'], part: 'mail' });
    const issue = (kind: 'certificate' | 'mailbox' | 'admins', severity: 'problem' | 'advice' = 'problem') => ({ issues: [{ kind, severity, text: 'x' }] });
    const cert = (daysLeft: number) => ({ active: { thumbprint: 'A', notAfter: '2028-01-01T00:00:00Z', daysLeft }, pending: null });
    expect(over(status({ ...issue('certificate'), cert: cert(5) }), 1)).toEqual({ stats: ['On', '1 email needs you'], alert: 'Certificate expires in 5 days', part: 'connection' });
    expect(over(status({ ...issue('certificate'), cert: cert(-1) })).alert).toBe('Certificate has expired');
    expect(over(status(issue('mailbox')))).toMatchObject({ alert: 'Needs attention', part: 'connection' });
    // Advice (only one admin) is on the Connection part; the overview stays calm
    expect(over(status(issue('admins', 'advice'))).alert).toBeUndefined();
    expect(over(status({ configured: false, mode: 'off', settings: { ...settings, mailbox: '' } }))).toEqual({ stats: ['Not set up'], alert: undefined });
    expect(emailOverview(null)).toEqual({ stats: [] });
  });

  it('keeps the monthly AI budget with the other spending limits', async () => {
    const onSaved = vi.fn();
    render(<MonthlyBudget summary={{ status: status(), needsYou: 0 }} error={null} onSaved={onSaved} />);
    fireEvent.change(screen.getByRole('spinbutton'), { target: { value: '80' } });
    await click(button('Save'));
    expect(api.updateEmailSettings).toHaveBeenCalledWith({ orgMonthlyBudgetUsd: 80 });
    expect(onSaved).toHaveBeenCalled();
  });
});
