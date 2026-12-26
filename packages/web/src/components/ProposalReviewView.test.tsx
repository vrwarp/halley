// @vitest-environment happy-dom
import type { EditorSessionDto } from '@halley/shared';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const getReview = vi.fn();
const getReviewScreenshot = vi.fn();
vi.mock('../api.js', () => ({
  api: {
    getReview: (...a: unknown[]) => getReview(...a),
    getReviewScreenshot: (...a: unknown[]) => getReviewScreenshot(...a),
  },
}));
// The review notes have their own requests and tests; this screen's are about the comparison.
vi.mock('./ProposalThread.js', () => ({ ProposalThread: () => null }));

const { ProposalReviewView } = await import('./ProposalReviewView.js');

const session = {
  id: 's1',
  title: 'Easter banner',
  ownerName: 'Ruth',
  canEdit: true,
  status: 'ready',
  changedFilesCount: 5,
  proposalSubmittedAt: null,
  proposalCommentCount: 0,
  lastActiveAt: '2026-12-20T10:00:00Z',
} as unknown as EditorSessionDto;

const card = (id: string) => ({ id, path: `src/pages/${id}.astro`, status: 'modified', title: id, summary: 'Updated 1 line', attribution: 'Ruth', diff: '', included: true });

function show(isMobile = false, onApproveAndPublish = vi.fn()) {
  return render(
    <ProposalReviewView
      session={session}
      isMobile={isMobile}
      onBack={() => {}}
      onBrowseAndEdit={() => {}}
      onRequestChanges={() => {}}
      onApproveAndPublish={onApproveAndPublish}
    />,
  );
}

beforeEach(() => {
  // Screenshots hang, like a slow render: these tests are about the words around them
  getReviewScreenshot.mockReturnValue(new Promise(() => {}));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ProposalReviewView', () => {
  it('the header shows the same number of changes as the list once the list has loaded', async () => {
    let finish: (v: unknown) => void = () => {};
    getReview.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    show();
    // Before the list arrives, the draft's own count is all there is
    expect(screen.getByText(/Proposed by Ruth · 5 page changes/)).toBeTruthy();

    // Five files changed, shown as two changes (files that belong together are one change)
    await act(async () => {
      finish({ cards: [card('index'), card('about')], targetRoutes: ['/'] });
    });
    expect(screen.getByText('What changed (2)')).toBeTruthy();
    expect(screen.getByText(/Proposed by Ruth · 2 page changes/)).toBeTruthy();
    expect(screen.queryByText(/5 page changes/)).toBeNull();
  });

  it('names the two sides Live and Draft, as the comparison under it does', async () => {
    getReview.mockResolvedValue({ cards: [card('index')], targetRoutes: ['/'] });
    const view = show();
    await act(async () => {});
    expect(screen.getByText('Live vs. Draft')).toBeTruthy();
    expect(view.container.textContent).toContain("What this proposal changes: Live is the current site; Draft is Ruth's proposed edit.");
    expect(view.container.textContent).not.toMatch(/before|after/i);
  });

  it('says "Live vs. Draft" when the comparison cannot be loaded, too', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    getReview.mockRejectedValue(new Error('no'));
    const view = show();
    await act(async () => {});
    expect(screen.getByText("Couldn't load the Live vs. Draft comparison")).toBeTruthy();
    expect(view.container.textContent).not.toMatch(/before|after/i);
    // The list did not load, so the header keeps the draft's own count
    expect(screen.getByText(/5 page changes/)).toBeTruthy();
  });

  it.each([false, true])('the main button opens the publish window and says so: "Review & publish…" (phone layout: %s)', async (isMobile) => {
    getReview.mockResolvedValue({ cards: [card('index')], targetRoutes: ['/'] });
    const onApproveAndPublish = vi.fn();
    show(isMobile, onApproveAndPublish);
    await act(async () => {});
    expect(screen.queryByText(/Approve/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Review & publish…' }));
    expect(onApproveAndPublish).toHaveBeenCalledTimes(1);
  });
});
