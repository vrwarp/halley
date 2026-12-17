// @vitest-environment happy-dom
import type { EditorSessionDto, LiveHistoryEntryDto, SpendStatusDto, UserDto } from '@halley/shared';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const api = {
  listHistory: vi.fn(),
  searchSessions: vi.fn(),
  createSession: vi.fn(),
};
vi.mock('../api.js', () => ({ api }));
vi.mock('../components/EmailDashboardCard.js', () => ({ EmailDashboardCard: () => null }));

const { DashboardPage } = await import('./DashboardPage.js');

const session = (over: Partial<EditorSessionDto>) =>
  ({
    id: 's',
    title: 'x',
    isOwner: true,
    status: 'active',
    kind: 'edit',
    changedFilesCount: 0,
    lastActiveAt: '2026-12-01T10:00:00Z',
    ownerName: 'Linda',
    ...over,
  }) as EditorSessionDto;
const historyEntry = (over: Partial<LiveHistoryEntryDto>) =>
  ({ id: 'h', source: 'halley', sha: 'abc', shortSha: 'abc', title: 'x', authorName: 'Linda', timestamp: '2026-12-01T10:00:00Z', canUndo: false, ...over }) as LiveHistoryEntryDto;
const flush = (ms = 0) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

describe('dashboard filter', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('filters drafts and published history with the server search; counts show "N of M"; shows where a word matched', async () => {
    api.listHistory.mockResolvedValue({
      entries: [
        historyEntry({ id: 'h1', title: '[The Crossing] Sunday Worship Thread 11/29', sessionId: 'p1' }),
        historyEntry({ id: 'h2', title: 'Weekly Updates 11/23', sessionId: 'p2' }),
        historyEntry({ id: 'h3', title: 'Fix worship typo', source: 'github', authorName: 'Dev' }),
      ],
    });
    api.searchSessions.mockResolvedValue({
      results: [
        { sessionId: 'd1', title: 'Picnic', match: { field: 'request', snippet: '…the worship band at the picnic…' } },
        { sessionId: 'p1', title: '[The Crossing] Sunday Worship Thread 11/29', match: null },
      ],
    });
    render(
      <DashboardPage
        user={{ id: 'u1', name: 'Linda', email: 'l@x.org', isAdmin: false } as UserDto}
        repo="church/site"
        sessions={[session({ id: 'd1', title: 'Picnic' }), session({ id: 'd2', title: 'Easter' })]}
        spend={{ spentTodayUsd: 0, dailyCapUsd: 5, extraGrantedUsd: 0, capped: false } as SpendStatusDto}
        tab="drafts"
        onTabChange={() => {}}
        onOpenSession={() => {}}
        onOpenAdmin={() => {}}
        onOpenOptimize={() => {}}
        onRefresh={async () => {}}
        onLogout={async () => {}}
      />,
    );
    await flush();
    expect(screen.getByText('Active Drafts (2)')).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText(/Filter by title/), { target: { value: 'worship' } });
    await flush(300);
    expect(api.searchSessions).toHaveBeenCalledWith('worship');
    expect(screen.getByText('Active Drafts (1 of 2)')).toBeTruthy();
    expect(screen.getByText('Picnic')).toBeTruthy();
    expect(screen.queryByText('Easter')).toBeNull();
    expect(screen.getByText('Request:')).toBeTruthy(); // where it matched
    // History: p1 matched on the server; the GitHub-only commit matched here on its title
    expect(screen.getByText('Published History (2 of 3)')).toBeTruthy();

    fireEvent.change(screen.getByPlaceholderText(/Filter by title/), { target: { value: '' } });
    await flush();
    expect(screen.getByText('Active Drafts (2)')).toBeTruthy();
    expect(screen.getByText('Easter')).toBeTruthy();
  });

  it('fix round 5: New edit failing shows the same error card as Publish, never nothing', async () => {
    api.listHistory.mockResolvedValue({ entries: [] });
    api.createSession.mockRejectedValue(new Error('500'));
    render(
      <DashboardPage
        user={{ id: 'u1', name: 'Linda', email: 'l@x.org', isAdmin: false } as UserDto}
        repo="church/site"
        sessions={[]}
        spend={{ spentTodayUsd: 0, dailyCapUsd: 5, extraGrantedUsd: 0, capped: false } as SpendStatusDto}
        tab="drafts"
        onTabChange={() => {}}
        onOpenSession={() => {}}
        onOpenAdmin={() => {}}
        onOpenOptimize={() => {}}
        onRefresh={async () => {}}
        onLogout={async () => {}}
      />,
    );
    await flush();
    fireEvent.change(screen.getByPlaceholderText(/Update Easter service times/), { target: { value: 'Lent course sign-up' } });
    fireEvent.click(screen.getByText('New edit'));
    await flush();
    const card = screen.getByTestId('new-edit-error-card');
    expect(card.textContent).toContain("That didn't work.");
    expect(card.textContent).toContain("You didn't break anything.");
    fireEvent.click(screen.getByText('Keep working'));
    expect(screen.queryByTestId('new-edit-error-card')).toBeNull();
  });
});
