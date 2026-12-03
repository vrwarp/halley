// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parseUserMessageDisplay } from './ChatMessageContent.js';

const api = {
  searchSessions: vi.fn(),
  earlierEditPreview: vi.fn(),
  attachEarlierEdit: vi.fn(),
};
vi.mock('../api.js', () => ({ api }));

const { EarlierEditPicker } = await import('./EarlierEditPicker.js');
const flush = (ms = 0) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

describe('Earlier edit picker', () => {
  afterEach(() => {
    cleanup();
    vi.clearAllMocks();
  });

  it('lists recent published edits, searches, previews and attaches one', async () => {
    api.searchSessions.mockImplementation(async (q: string) => ({
      results: [
        { sessionId: 'p1', title: 'Sunday Worship Thread 11/29', ownerName: 'Linda', status: 'merged', publishedAt: '2026-11-29T18:00:00Z', pages: ['sermons'], match: q ? { field: 'request', snippet: '…Rev. Lee…' } : null },
        { sessionId: 'self', title: 'This session', ownerName: 'Linda', status: 'merged', publishedAt: null, pages: [], match: null },
      ],
    }));
    api.earlierEditPreview.mockResolvedValue({ earlierEdit: { sessionId: 'p1', title: 'Sunday Worship Thread 11/29', ownerName: 'Linda', publishedAt: null, pages: [], request: 'Add the Nov 29 sermon', summary: 'Added it to Kingdom Come.' } });
    api.attachEarlierEdit.mockResolvedValue({ attachment: { stagedId: 'st1', filename: 'Earlier edit - Sunday Worship Thread 11 29.md', mimeType: 'text/markdown', sizeBytes: 100 } });
    const attached: unknown[] = [];
    const onClose = vi.fn();
    render(<EarlierEditPicker sessionId="self" onAttach={(a) => attached.push(a)} onClose={onClose} />);
    await flush();
    expect(api.searchSessions).toHaveBeenCalledWith('', { publishedOnly: true }); // the recent list
    expect(screen.getByText('Sunday Worship Thread 11/29')).toBeTruthy();
    expect(screen.queryByText('This session')).toBeNull(); // not the session you're in

    fireEvent.change(screen.getByPlaceholderText(/Search by title/), { target: { value: 'lee' } });
    await flush(300);
    expect(api.searchSessions).toHaveBeenLastCalledWith('lee', { publishedOnly: true });
    expect(screen.getByText('…Rev. Lee…')).toBeTruthy();

    fireEvent.click(screen.getByText('Sunday Worship Thread 11/29'));
    await flush();
    expect(screen.getByText('Add the Nov 29 sermon')).toBeTruthy();
    expect(screen.getByText('Added it to Kingdom Come.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Attach' }));
    await flush();
    expect(api.attachEarlierEdit).toHaveBeenCalledWith('self', 'p1');
    expect(attached).toEqual([expect.objectContaining({ stagedId: 'st1' })]);
    expect(onClose).toHaveBeenCalled();
  });

  it('shows an attached earlier edit as a tag in the chat, not as a file name', () => {
    const parsed = parseUserMessageDisplay(
      '[Uploaded File] stagedId=11111111-1111-4111-8111-111111111111 filename="Earlier edit - Sunday Worship Thread 11 29.md" mime=text/markdown\n[Uploaded File Detail] contentPreview="# Earlier edit"\n\nSame layout as last week please',
    );
    expect(parsed.badges).toEqual(['Earlier edit: Sunday Worship Thread 11 29']);
    expect(parsed.body).toBe('Same layout as last week please');
  });
});
