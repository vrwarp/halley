// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { UserDto } from '@halley/shared';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminSection, EmailPart } from '../lib/app-route.js';
import { AdminPage } from './AdminPage.js';

const original = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input).split('?')[0]!;
    const body = routes[path];
    return new Response(JSON.stringify(body ?? { error: 'Not found' }), {
      status: body ? 200 : 404,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  globalThis.fetch = original;
});

const user = (id: string, name: string, over: object = {}) => ({
  id,
  name,
  email: `${id}@church.example`,
  isAdmin: false,
  isStaffEditor: false,
  role: 'editor',
  ...over,
});

const routes: Record<string, unknown> = {
  '/api/admin/overview': {
      allowlist: [{ id: 'a1', kind: 'domain', value: 'church.example', role: 'editor' }],
      dailyCapUsd: 10,
      users: [user('sam', 'Sam Lee', { isAdmin: true }), user('linda', 'Linda Park')],
      todaySpend: [
        { userId: 'sam', email: 'sam@church.example', name: 'Sam Lee', isAdmin: 1, costUsd: 1.5, inputTokens: 0, outputTokens: 0, extraGrantedUsd: 0 },
        { userId: 'linda', email: 'linda@church.example', name: 'Linda Park', isAdmin: 0, costUsd: 0.25, inputTokens: 0, outputTokens: 0, extraGrantedUsd: 0 },
      ],
      spendByPurpose: [],
      sessions: [],
  },
  '/api/help/board': { cases: [], outbox: [], repo: 'vrwarp/halley' },
  '/api/help/settings': { helpDailyCapUsd: 0.5, developerName: null, model: null, modelInUse: 'anthropic/haiku-latest', repo: null, repoInUse: 'vrwarp/halley', helpCapMb: 2048 },
  '/api/admin/email/status': {
    configured: true,
    mode: 'dry_run',
    heldCount: 1,
    warnings: [],
    issues: [{ kind: 'certificate', severity: 'problem', text: 'The certificate expires in 9 days.' }],
    cert: { active: { thumbprint: 'A', notAfter: '2027-01-01T00:00:00Z', daysLeft: 9 }, pending: null },
    settings: { mode: 'dry_run', mailbox: 'halley@church.example', internalDomains: ['church.example'], canaryMailbox: '', tenantId: 't', clientId: 'c', webhookEnabled: false, orgMonthlyBudgetUsd: 50, watchedLists: [], timeZone: 'America/Los_Angeles', digestHour: 6, maxSessionsPerUserPerDay: 15, standingInstructions: '' },
    staffEditors: [{ id: 'sam', name: 'Sam Lee', email: 'sam@church.example', isAdmin: true }],
    alertRecipients: [],
    lastListPosts: {},
    lastPollOkAt: null,
    lastError: null,
    webhook: { enabled: false, subscriptionId: null, expiresAt: null, lastNotificationAt: null, lastValidationAt: null, url: '', error: null },
    canary: null,
    selfTest: null,
    selfTestSentAt: null,
  },
  '/api/email/waiting': { waiting: [{ sessionId: 's1', title: 'Picnic', count: 1 }] },
  '/api/email/people': { users: [] },
  '/api/admin/email/aliases': { aliases: [] },
  '/api/admin/email/events': { events: [] },
  '/api/admin/optimize/latest': { report: null, defaultModelId: 'm', escalationModelId: 'm', aiCeilingUsd: 1 },
};

/** The page with the open tab kept the way the app keeps it: outside, from the address. */
function Routed({ start = 'overview' as AdminSection, part = null as EmailPart | null }) {
  const [at, setAt] = useState<{ section: AdminSection; part: EmailPart | null }>({ section: start, part });
  return (
    <AdminPage
      onBack={() => {}}
      onOpenSession={() => {}}
      user={user('sam', 'Sam Lee', { isAdmin: true }) as UserDto}
      section={at.section}
      onSection={(section) => setAt({ section, part: null })}
      emailPart={at.part}
      onEmailPart={(p) => setAt({ section: 'email', part: p })}
    />
  );
}

const selectedTab = () => screen.getAllByRole('tab').find((t) => t.getAttribute('aria-selected') === 'true')?.textContent;

describe('the admin page', () => {
  it('opens on an overview that sums up each area and leads into it', async () => {
    render(<Routed />);
    expect(screen.getAllByRole('tab').map((t) => t.textContent)).toEqual([
      'Overview',
      'People & access',
      'AI & budget',
      'Sessions',
      'Email requests',
      'Help',
      'Site & server',
    ]);
    expect(selectedTab()).toBe('Overview');
    const overview = screen.getByRole('tabpanel');
    expect(await within(overview).findByText('2 people')).toBeTruthy();
    expect(within(overview).getByText('1 allowed email or domain')).toBeTruthy();
    expect(within(overview).getByText('$1.75 spent today')).toBeTruthy();
    expect(await within(overview).findByText('Dry run')).toBeTruthy();
    expect(within(overview).getByText('2 emails need you')).toBeTruthy();
    expect(within(overview).getByText('Certificate expires in 9 days')).toBeTruthy();
    expect(within(overview).getByText('Not checked yet')).toBeTruthy();
    expect(within(overview).getByText('0 reports')).toBeTruthy();
    // Nothing of the other areas is on the page yet
    expect(screen.queryByText('Team Access Levels')).toBeNull();

    fireEvent.click(within(overview).getByRole('button', { name: /People & access/ }));
    expect(selectedTab()).toBe('People & access');
    const people = screen.getByRole('tabpanel');
    expect(within(people).getByText('Team Access Levels')).toBeTruthy();
    expect(within(people).getByText('Allowed People & Domains')).toBeTruthy();
    expect(within(people).queryByText('Daily AI Spend & Budget')).toBeNull();
  });

  it('keeps what was typed in one tab while another is looked at', async () => {
    render(<Routed start="people" />);
    const box = await screen.findByPlaceholderText('editor@thecrossing.website');
    fireEvent.change(box, { target: { value: 'new@church.example' } });
    fireEvent.click(screen.getByRole('tab', { name: 'AI & budget' }));
    expect(within(screen.getByRole('tabpanel')).getByText('Daily AI Spend & Budget')).toBeTruthy();
    fireEvent.click(screen.getByRole('tab', { name: 'People & access' }));
    expect((screen.getByPlaceholderText('editor@thecrossing.website') as HTMLInputElement).value).toBe('new@church.example');
  });

  it('opens email at what needs attention, and goes from its settings to the access levels', async () => {
    const scrolled: string[] = [];
    HTMLElement.prototype.scrollIntoView = function (this: HTMLElement) {
      scrolled.push(this.querySelector('h2')?.textContent ?? '');
    };
    render(<Routed />);
    await screen.findByText('Certificate expires in 9 days');
    fireEvent.click(screen.getByTestId('admin-overview-email'));
    expect(selectedTab()).toBe('Email requests');
    const parts = await screen.findByRole('navigation', { name: 'Email sections' });
    expect(within(parts).getByRole('button', { name: /Connection/ }).getAttribute('aria-current')).toBe('page');
    fireEvent.click(within(parts).getByRole('button', { name: 'Settings' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Change this in Team Access Levels' }));
    expect(selectedTab()).toBe('People & access');
    expect(scrolled).toEqual(['Team Access Levels']);
  });

  it('has the monthly AI budget with the daily one', async () => {
    render(<Routed start="budget" />);
    const budget = screen.getByRole('tabpanel');
    await waitFor(() => expect((within(budget).getByPlaceholderText('No limit') as HTMLInputElement).value).toBe('50'));
  });

  it('has the Help board and Help settings together on the Help tab', async () => {
    render(<Routed start="help" />);
    const help = screen.getByRole('tabpanel');
    expect(within(help).getByTestId('help-board')).toBeTruthy();
    expect(await within(help).findByText('Save Help settings')).toBeTruthy();
    // The board is right there, so there is no button to go to it
    expect(within(help).queryByText('Open the Help board')).toBeNull();
    // Help's model is picked with the other models, on the AI & budget tab
    fireEvent.click(await within(help).findByText("Change Help's model"));
    expect(selectedTab()).toBe('AI & budget');
  });
});
