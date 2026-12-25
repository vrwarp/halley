// @vitest-environment happy-dom
import type { EditorSessionDto } from '@halley/shared';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const getPublishSnapshot = vi.fn();
vi.mock('../api.js', () => ({
  api: { getPublishSnapshot: (...a: unknown[]) => getPublishSnapshot(...a) },
}));

const { ArchiveChangesView } = await import('./ArchiveChangesView.js');

const session = {
  id: 's1',
  title: 'Easter banner',
  ownerName: 'Ruth',
  status: 'published',
  mergedAt: '2026-12-20T10:00:00Z',
  proposalCommentCount: 0,
} as unknown as EditorSessionDto;

const show = (isMobile = false) =>
  render(<ArchiveChangesView session={session} isMobile={isMobile} onBack={() => {}} onBrowse={() => {}} onContinueEditing={() => {}} />);

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ArchiveChangesView without screenshots', () => {
  it.each([false, true])('has "Browse this version" once, in the header, when no screenshots were recorded (phone layout: %s)', async (isMobile) => {
    getPublishSnapshot.mockResolvedValue({ snapshot: null, capturing: false });
    show(isMobile);
    await act(async () => {});
    expect(screen.getByText('No before/after screenshots for this edit')).toBeTruthy();
    expect(screen.getByText(/You can still browse the site exactly as it was published\./)).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Browse this version' })).toHaveLength(1);
  });

  it('has it once when the screenshots could not be loaded, too', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    getPublishSnapshot.mockRejectedValue(new Error('no'));
    show();
    await act(async () => {});
    expect(screen.getByText("Couldn't load the before/after screenshots")).toBeTruthy();
    expect(screen.getByText('You can still browse the site exactly as it was published.')).toBeTruthy();
    expect(screen.getAllByRole('button', { name: 'Browse this version' })).toHaveLength(1);
  });
});
