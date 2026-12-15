// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reportOf, serveApi, statusOf } from './improvements/test-helpers.js';

const me = vi.fn();
const listSessions = vi.fn();
vi.mock('./api.js', () => ({
  api: {
    me: (...a: unknown[]) => me(...a),
    listSessions: (...a: unknown[]) => listSessions(...a),
    listHistory: vi.fn(async () => ({ entries: [] })),
    searchSessions: vi.fn(async () => ({ results: [] })),
    emailLog: vi.fn(async () => ({ emails: [] })),
    logout: vi.fn(),
    devLogin: vi.fn(),
  },
}));
vi.mock('./components/EmailDashboardCard.js', () => ({ EmailDashboardCard: () => null }));
vi.mock('./components/PendingDeploysCard.js', () => ({ PendingDeploysCard: () => null }));

const { App } = await import('./App.js');

const user = { id: 'u1', name: 'Linda Park', email: 'linda@church.example', isAdmin: false, isStaffEditor: false, role: 'contributor', persona: 'non-technical', picture: null };
const spend = { spentTodayUsd: 0, dailyCapUsd: 5, extraGrantedUsd: 0, capped: false };
const draft = (over: object) => ({
  id: 'd1',
  title: 'Easter page',
  isOwner: true,
  status: 'sleeping',
  kind: 'edit',
  changedFilesCount: 0,
  lastActiveAt: '2026-12-01T10:00:00Z',
  ownerName: 'Linda Park',
  ...over,
});

let server: ReturnType<typeof serveApi>;
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => {});
};
const at = (href: string) => window.history.replaceState(null, '', href);

beforeEach(() => {
  me.mockReset();
  listSessions.mockReset();
  me.mockResolvedValue({ authenticated: true, repo: 'church/site', user, spend });
  listSessions.mockResolvedValue({ sessions: [draft({}), draft({ id: 'd2', title: 'Picnic' })], spend });
});
afterEach(() => {
  cleanup();
  server.restore();
  at('/');
});

describe('the app with reporting off (status answers 404)', () => {
  it('shows the dashboard exactly as before, also at the new addresses', async () => {
    server = serveApi({});
    at('/?view=reports');
    render(<App />);
    await flush();
    expect(server.calls.filter((c) => c.path === '/api/improvements/status').length).toBeGreaterThan(0);
    expect(server.calls.every((c) => c.path === '/api/improvements/status')).toBe(true);
    // The dashboard, not a reports page
    expect(screen.getByText('Easter page')).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'My reports' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Sign out']);
    expect(document.body.textContent).not.toMatch(/Report a problem/i);
  });
});

describe('the app with reporting on', () => {
  it('/?view=reports is "My reports"; nothing about versions on the dashboard', async () => {
    server = serveApi({
      'GET /api/improvements/status': { body: statusOf() },
      'GET /api/improvements/reports': { body: { reports: [reportOf()] } },
    });
    at('/?view=reports');
    render(<App />);
    await flush();
    expect(screen.getByRole('heading', { name: 'My reports' })).toBeTruthy();
    expect(await screen.findByTestId('report-row-12')).toBeTruthy();
    cleanup();

    at('/');
    render(<App />);
    await flush();
    expect(screen.getByText('Easter page')).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/improved version/i);
    // The removed "What changed" address shows the dashboard, as any unknown address does
    cleanup();
    at('/?view=changes');
    render(<App />);
    await flush();
    expect(screen.queryByRole('heading', { name: 'What changed' })).toBeNull();
    expect(screen.getByText('Easter page')).toBeTruthy();
  });
});
