// @vitest-environment happy-dom
import type { EditorSessionDto } from '@halley/shared';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdminSessionsPanel } from './AdminSessionsPanel.js';

afterEach(cleanup);

const session = (over: Partial<EditorSessionDto>) =>
  ({
    id: 's1',
    title: 'Sample',
    kind: 'edit',
    ownerName: 'Ruth',
    workingBranch: 'halley/sample-123456',
    status: 'sleeping',
    prNumber: null,
    prUrl: null,
    mergedAt: null,
    lastActiveAt: '2026-11-28T10:00:00Z',
    ...over,
  }) as EditorSessionDto;

const draft = session({ id: 'd1', title: 'Easter notice' });
const chat = session({ id: 'c1', title: 'Service times question', kind: 'browse' });
const published = Array.from({ length: 6 }, (_, i) =>
  session({ id: `p${i}`, title: `Published ${i}`, status: 'published', mergedAt: `2026-11-2${i}T10:00:00Z` }),
);

function show(sessions: EditorSessionDto[], onDeleteSession = vi.fn(async () => {})) {
  const onOpenSession = vi.fn();
  render(<AdminSessionsPanel sessions={sessions} onOpenSession={onOpenSession} onSleepSession={async () => {}} onDeleteSession={onDeleteSession} />);
  return { onOpenSession, onDeleteSession };
}

/** Opens the row's "…" menu and returns it. */
function openMenu(title: string) {
  fireEvent.click(screen.getByRole('button', { name: `Actions for ${title}` }));
  return screen.getByRole('menu', { name: `Actions for ${title}` });
}

describe("the admin list of everyone's drafts and chats", () => {
  it('calls them drafts, never sessions or workspaces', () => {
    show([draft, chat, ...published]);
    expect(screen.getByRole('heading', { level: 2 }).textContent).toBe('All drafts (8)');
    expect(screen.getByText('Active drafts')).toBeTruthy();
    expect(screen.getByText('Published history')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Show all 6 published edits' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show all 6 published edits' }));
    expect(screen.getByRole('button', { name: 'Show fewer published edits' })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/session|workspace/i);
  });

  it('says so when there are none, or none in progress', () => {
    show([]);
    expect(screen.getByText('No drafts yet.')).toBeTruthy();
    cleanup();
    show(published.slice(0, 1));
    expect(screen.getByText('No active drafts.')).toBeTruthy();
  });

  it('opens and deletes a draft as a draft', async () => {
    const { onOpenSession, onDeleteSession } = show([draft, chat]);
    fireEvent.click(within(openMenu('Easter notice')).getByRole('menuitem', { name: 'Open draft' }));
    expect(onOpenSession).toHaveBeenCalledWith('d1');

    fireEvent.click(within(openMenu('Easter notice')).getByRole('menuitem', { name: 'Delete draft…' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete draft?' });
    expect(dialog.textContent).toContain(
      'This removes Easter notice for good: its conversation and any changes that were not published. Changes already published stay on your live site.',
    );
    expect(dialog.textContent).not.toMatch(/session|workspace/i);
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete draft' }));
    await waitFor(() => expect(onDeleteSession).toHaveBeenCalledWith('d1'));
  });

  it('opens and deletes a Browse & Ask chat as a chat', async () => {
    const { onOpenSession, onDeleteSession } = show([draft, chat]);
    fireEvent.click(within(openMenu('Service times question')).getByRole('menuitem', { name: 'Open chat' }));
    expect(onOpenSession).toHaveBeenCalledWith('c1');

    fireEvent.click(within(openMenu('Service times question')).getByRole('menuitem', { name: 'Delete chat…' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete chat?' });
    expect(dialog.textContent).toContain('This removes Service times question and its conversation for good. Your live site won’t be affected.');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete chat' }));
    await waitFor(() => expect(onDeleteSession).toHaveBeenCalledWith('c1'));
  });
});
