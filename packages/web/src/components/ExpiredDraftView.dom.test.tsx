// @vitest-environment happy-dom
import type { EditorSessionDto } from '@halley/shared';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../api.js', () => ({ api: { getTranscript: vi.fn(), duplicateSession: vi.fn() } }));

import { api } from '../api.js';
import { ExpiredDraftView } from './ExpiredDraftView.js';

const session = { id: 'd1', title: 'Christmas Theme', status: 'sleeping', volumeExpired: true } as EditorSessionDto;
const transcript = (entries: unknown[]) =>
  vi.mocked(api.getTranscript).mockResolvedValue({ entries, live: {} } as unknown as Awaited<ReturnType<typeof api.getTranscript>>);
const show = () => {
  const onOpenSession = vi.fn();
  render(<ExpiredDraftView session={session} retentionDays={7} onBack={() => {}} onOpenSession={onOpenSession} />);
  return onOpenSession;
};

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

describe('ExpiredDraftView', () => {
  it('says the changes are gone and shows the saved chat', async () => {
    transcript([
      { id: 'e1', role: 'user', text: 'Make it Christmassy' },
      { id: 'e2', role: 'tool', text: 'edit index' },
      { id: 'e3', role: 'assistant', text: 'Added snow. See [the home page](/).' },
    ]);
    show();
    expect(await screen.findByText('Make it Christmassy')).toBeTruthy();
    expect(screen.getByText(/Added snow\. See the home page/)).toBeTruthy();
    expect(screen.getAllByRole('button').map((b) => b.textContent?.trim())).toEqual(['', 'Continue editing']); // no dead page links
    expect(screen.queryByText('edit index')).toBeNull();
    expect(screen.getByText(/Nobody used it for 7 days, so its unpublished changes were\s+deleted/)).toBeTruthy();
  });

  it('does not promise a chat that was never saved', async () => {
    transcript([]);
    show();
    expect(await screen.findByText('No chat was saved for this draft.')).toBeTruthy();
  });

  it('Continue editing opens a new draft, and says so when that fails', async () => {
    transcript([]);
    vi.mocked(api.duplicateSession).mockRejectedValueOnce(new Error('offline'));
    const onOpenSession = show();
    fireEvent.click(screen.getByRole('button', { name: 'Continue editing' }));
    expect(await screen.findByRole('alert')).toBeTruthy();
    vi.mocked(api.duplicateSession).mockResolvedValueOnce({ session: { id: 'd2' } } as Awaited<ReturnType<typeof api.duplicateSession>>);
    fireEvent.click(screen.getByRole('button', { name: 'Continue editing' }));
    await waitFor(() => expect(onOpenSession).toHaveBeenCalledWith('d2'));
  });
});
