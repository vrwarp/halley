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
  listSessions.mockResolvedValue({ sessions: [draft({}), draft({ id: 'd2', title: 'Picnic', side: 'improved' })], spend });
});
afterEach(() => {
  cleanup();
  server.restore();
  at('/');
});

describe('the app with self-improvement off (status answers 404)', () => {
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
    expect(screen.queryByTestId('improved-label')).toBeNull();
    expect(screen.queryByTestId('draft-side')).toBeNull();
    expect(screen.queryByRole('button', { name: /Move this draft|Move back/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Sign out']);
    expect(document.body.textContent).not.toMatch(/improved version|Report a problem|What changed/i);
  });
});

describe('the app with self-improvement on', () => {
  it('level reports: /?view=reports is "My reports"; nothing about versions on the dashboard', async () => {
    server = serveApi({
      'GET /api/improvements/status': { body: statusOf({ level: 'reports', canary: null, developer: null }) },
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
    expect(screen.queryByTestId('draft-side')).toBeNull();
    expect(screen.queryByRole('button', { name: /Move this draft|Move back/ })).toBeNull();
    // "What changed" needs the improved version
    cleanup();
    at('/?view=changes');
    render(<App />);
    await flush();
    expect(screen.queryByRole('heading', { name: 'What changed' })).toBeNull();
    expect(screen.getByText('Easter page')).toBeTruthy();
  });

  it('level full: drafts on the other version say so and can be moved from the dashboard', async () => {
    server = serveApi({ 'GET /api/improvements/status': { body: statusOf() } });
    at('/');
    render(<App />);
    await flush();
    const badges = screen.getAllByTestId('draft-side');
    expect(badges).toHaveLength(1);
    expect(badges[0]!.textContent).toBe('On the improved version');
    expect(screen.getByRole('button', { name: 'Move back to the normal version' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Move this draft to the improved version' }));
    expect(screen.getByRole('dialog', { name: 'Move this draft to the improved version?' }).textContent).toContain('Easter page');
  });
});

describe('the emailed answer link', () => {
  it('works signed out: no sign-in page, the question and an answer box', async () => {
    me.mockResolvedValue({ authenticated: false, repo: 'church/site' });
    server = serveApi({
      'GET /api/improvements/answer/tok-1': { body: { reportNumber: 12, reportTitle: 'The photo', question: 'Which page was it on?', open: true } },
      'POST /api/improvements/answer/tok-1': { body: { ok: true } },
    });
    at('/?improvementAnswer=tok-1');
    render(<App />);
    await flush();
    expect(screen.getByTestId('answer-link-page')).toBeTruthy();
    expect(screen.getByText('Which page was it on?')).toBeTruthy();
    // No signed-in call was needed for it
    expect(server.calls.some((c) => c.path === '/api/improvements/status')).toBe(false);
    fireEvent.change(screen.getByLabelText('Your answer'), { target: { value: 'The Easter page.' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Send answer' }));
    });
    expect(screen.getByRole('heading', { name: 'Thank you, your answer was sent' })).toBeTruthy();
  });
});
