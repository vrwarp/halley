// @vitest-environment happy-dom
import type { EditorSessionDto } from '@halley/shared';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const signals: AbortSignal[] = [];
const getReview = vi.fn();
const getReviewScreenshot = vi.fn();
const syncSession = vi.fn();
const dismissSyncReview = vi.fn();
const publish = vi.fn();
vi.mock('../api.js', () => ({
  api: {
    getReview: (...a: unknown[]) => getReview(...a),
    getReviewScreenshot: (...a: unknown[]) => getReviewScreenshot(...a),
    syncSession: (...a: unknown[]) => syncSession(...a),
    dismissSyncReview: (...a: unknown[]) => dismissSyncReview(...a),
    publish: (...a: unknown[]) => publish(...a),
    requestHistory: async () => ({ owner: null, originalOwner: null, requestedBy: null, provenance: null, emails: [], publishedBy: null, publishedAt: null, reverts: [], parentSessionId: null }),
    headsUps: async () => ({ headsUps: [] }),
  },
}));

const { PublishModal } = await import('./PublishModal.js');

const session = {
  id: 's1',
  title: 'Homepage tweaks',
  canEdit: true,
  kind: 'edit',
  status: 'ready',
  publishState: 'idle',
  publishError: null,
  prUrl: null,
  revertReason: null,
  workingBranch: 'halley/s1',
} as unknown as EditorSessionDto;

beforeEach(() => {
  signals.length = 0;
  syncSession.mockResolvedValue({ review: null });
  dismissSyncReview.mockResolvedValue({ ok: true });
  publish.mockResolvedValue({ ok: true });
  getReview.mockResolvedValue({ cards: [], targetRoutes: ['/', '/about'], mergeReview: null });
  // Screenshot requests hang until aborted, like a slow server render.
  getReviewScreenshot.mockImplementation(
    (_id: string, opts: { signal: AbortSignal }) =>
      new Promise((_resolve, reject) => {
        signals.push(opts.signal);
        opts.signal.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      }),
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function renderModal(
  onClose = vi.fn(),
  publishProgress: Parameters<typeof PublishModal>[0]['publishProgress'] = null,
) {
  return render(
    <PublishModal
      session={session}
      currentRoute="/"
      publishProgress={publishProgress}
      onClose={onClose}
      onAskHalleyToFix={async () => {}}
      onStartNewEdit={() => {}}
      onChangedFilesUpdated={async () => {}}
    />,
  );
}

describe('PublishModal', () => {
  it('when publishing does not start, the window itself says so calmly, with Get help one tap away (fix round 1)', async () => {
    getReview.mockResolvedValue({
      cards: [{ id: 'c1', path: 'src/pages/index.astro', status: 'modified', title: 'Home', summary: 'Updated 1 line', attribution: 'User', diff: '', included: true }],
      targetRoutes: ['/'],
      mergeReview: null,
    });
    publish.mockRejectedValueOnce(new Error('Request failed (HTTP 502)'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    renderModal();
    await act(async () => {});
    fireEvent.click(await screen.findByText('Publish to Live Site'));
    const card = await screen.findByTestId('publish-error-card');
    expect(card.textContent).toContain("That didn't work.");
    expect(card.textContent).toContain("You didn't break anything.");
    expect(card.textContent).toContain("Publishing didn't finish. Your changes are still in your draft.");
    expect(card.textContent).not.toMatch(/502|HTTP/);
    expect(screen.getByText('Get help')).toBeTruthy();
    // Try again that works takes the card away
    publish.mockResolvedValueOnce({ ok: true });
    await act(async () => {
      fireEvent.click(screen.getByText('Try again'));
    });
    expect(screen.queryByTestId('publish-error-card')).toBeNull();
  });

  it('aborts in-flight screenshot requests when closed (unmounted), without reporting them', async () => {
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => {});
    const view = renderModal();
    await act(async () => {});
    expect(getReview).toHaveBeenCalledTimes(1);
    expect(getReviewScreenshot).toHaveBeenCalledTimes(2);
    expect(signals).toHaveLength(2);
    expect(signals.every((s) => !s.aborted)).toBe(true);

    view.unmount();
    expect(signals.every((s) => s.aborted)).toBe(true);
    await act(async () => {});
    // Aborts are expected on close: not reported as screenshot failures.
    expect(debug.mock.calls.some((c) => String(c[0]).includes('screenshot diff failed'))).toBe(false);
  });

  it('keeps asking for pictures while the preview of a woken draft is still starting (503), not after other errors', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(console, 'debug').mockImplementation(() => {});
      getReviewScreenshot.mockReset();
      const asked = (route: string) => getReviewScreenshot.mock.calls.filter((c) => (c[1] as { route: string }).route === route).length;
      getReviewScreenshot.mockImplementation(async (_id: string, opts: { route: string }) => {
        throw Object.assign(new Error('no'), { status: opts.route === '/' && asked('/') < 3 ? 503 : 500 });
      });
      renderModal();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(20_000);
      });
      expect(asked('/')).toBe(3);
      expect(asked('/about')).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the close button calls onClose', async () => {
    const onClose = vi.fn();
    renderModal(onClose);
    await act(async () => {});
    const closeButtons = screen
      .getAllByRole('button')
      .filter((b) => /close|cancel|not now/i.test(`${b.getAttribute('aria-label') ?? ''} ${b.textContent ?? ''}`));
    expect(closeButtons.length).toBeGreaterThan(0);
    fireEvent.click(closeButtons[0]!);
    expect(onClose).toHaveBeenCalled();
  });

  it('does not show Ask Halley to fix on failed_conflict and supports Looks good dismissal', async () => {
    const readyReview = {
      mergeId: 'm1',
      kind: 'publish' as const,
      status: 'ready_for_review' as const,
      preSyncSha: 'aaa',
      prevBaseSha: 'bbb',
      newBaseSha: 'ccc',
      summary: 'Merged 1 live update into 1 file you edited — please review.',
      records: [],
      upstreamCommits: [],
      touchedUserFiles: ['src/pages/index.astro'],
    };
    syncSession.mockResolvedValue({ review: readyReview });
    getReview.mockResolvedValue({
      cards: [{ id: 'c1', path: 'src/pages/index.astro', status: 'modified', title: 'Home', summary: 'Updated 1 line', attribution: 'User', diff: '', included: true }],
      targetRoutes: ['/'],
      mergeReview: readyReview,
    });

    renderModal(vi.fn(), {
      state: 'failed_conflict',
      error: 'Someone just published an update to a page you edited. Please double-check Live vs Draft and click Publish again.',
    });
    await act(async () => {});

    expect(screen.queryByText(/Ask Halley to fix/i)).toBeNull();
    expect(screen.getByText(/Try publishing again/i)).toBeTruthy();

    const looksGood = screen.getByRole('button', { name: /Looks good/i });
    await act(async () => {
      fireEvent.click(looksGood);
    });
    expect(dismissSyncReview).toHaveBeenCalledWith('s1');
  });

  it('offers Combine automatically when preflight deferred AI conflict resolution', async () => {
    const deferredReview = {
      mergeId: 'm2',
      kind: 'publish' as const,
      status: 'needs_choices' as const,
      preSyncSha: 'aaa',
      prevBaseSha: 'bbb',
      newBaseSha: 'ccc',
      summary: '1 conflict needs your choice.',
      records: [
        {
          id: 'r1',
          path: 'src/pages/index.astro',
          category: 'true_contradiction' as const,
          confidence: 'low' as const,
          status: 'needs_choice' as const,
          explanation: 'Both your draft and the live site changed this section.',
          evidenceUsed: [],
          modelUsed: 'deferred',
          options: [
            { id: 'theirs', label: 'Keep live', description: 'Live', recommended: true, source: 'theirs' as const },
            { id: 'ours', label: 'Keep yours', description: 'Draft', source: 'ours' as const },
          ],
        },
      ],
      upstreamCommits: [],
      touchedUserFiles: ['src/pages/index.astro'],
    };
    syncSession.mockResolvedValueOnce({ review: deferredReview });
    getReview.mockResolvedValue({
      cards: [{ id: 'c1', path: 'src/pages/index.astro', status: 'modified', title: 'Home', summary: 'Updated 1 line', attribution: 'User', diff: '', included: true }],
      targetRoutes: ['/'],
      mergeReview: deferredReview,
    });

    renderModal();
    await act(async () => {});

    const combineBtn = screen.getByRole('button', { name: /Combine automatically/i });
    expect(combineBtn).toBeTruthy();

    syncSession.mockResolvedValueOnce({
      review: { ...deferredReview, status: 'ready_for_review', records: [] },
    });
    await act(async () => {
      fireEvent.click(combineBtn);
    });
    expect(syncSession).toHaveBeenLastCalledWith('s1', { kind: 'publish' });
  });
});
