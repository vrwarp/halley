// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdminSection } from '../lib/app-route.js';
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
  '/api/admin/email/status': { mode: 'dry_run', warnings: ['The certificate expires soon.'] },
  '/api/admin/optimize/latest': { report: null, defaultModelId: 'm', escalationModelId: 'm', aiCeilingUsd: 1 },
};

/** The page with the open tab kept the way the app keeps it: outside, from the address. */
function Routed({ start = 'overview' as AdminSection }) {
  const [section, setSection] = useState<AdminSection>(start);
  return <AdminPage onBack={() => {}} onOpenSession={() => {}} section={section} onSection={setSection} />;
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
    expect(within(overview).getByText('1 warning')).toBeTruthy();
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
