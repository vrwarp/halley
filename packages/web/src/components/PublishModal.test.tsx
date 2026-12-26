// @vitest-environment happy-dom
import type { EditorSessionDto } from '@halley/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const signals: AbortSignal[] = [];
const getReview = vi.fn();
const getReviewScreenshot = vi.fn();
const syncSession = vi.fn();
const dismissSyncReview = vi.fn();
const publish = vi.fn();
const runVerify = vi.fn();
const submitProposal = vi.fn();
vi.mock('../api.js', () => ({
  api: {
    getReview: (...a: unknown[]) => getReview(...a),
    getReviewScreenshot: (...a: unknown[]) => getReviewScreenshot(...a),
    syncSession: (...a: unknown[]) => syncSession(...a),
    dismissSyncReview: (...a: unknown[]) => dismissSyncReview(...a),
    publish: (...a: unknown[]) => publish(...a),
    runVerify: (...a: unknown[]) => runVerify(...a),
    submitProposal: (...a: unknown[]) => submitProposal(...a),
    requestHistory: async () => ({ owner: null, originalOwner: null, requestedBy: null, provenance: null, emails: [], publishedBy: null, publishedAt: null, reverts: [], parentSessionId: null }),
    headsUps: async () => ({ headsUps: [] }),
  },
}));

const { PublishModal } = await import('./PublishModal.js');
const { HelpContext, HELP_OFF } = await import('../help/HelpProvider.js');

type ModalProps = Parameters<typeof PublishModal>[0];
const homeCard = { id: 'c1', path: 'src/pages/index.astro', status: 'modified', title: 'Home', summary: 'Updated 1 line', attribution: 'User', diff: '', included: true };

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
  publishProgress: ModalProps['publishProgress'] = null,
  extra: Partial<ModalProps> = {},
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
      {...extra}
    />,
  );
}

/** The buttons in the window's bottom bar (the last row of the window). */
const footerLabels = (view: ReturnType<typeof render>) =>
  [...view.container.firstElementChild!.firstElementChild!.lastElementChild!.querySelectorAll('button')].map((b) => b.textContent);

describe('PublishModal', () => {
  it('when publishing does not start, the window itself says so calmly, with Get help one tap away (fix round 1)', async () => {
    getReview.mockResolvedValue({
      cards: [{ id: 'c1', path: 'src/pages/index.astro', status: 'modified', title: 'Home', summary: 'Updated 1 line', attribution: 'User', diff: '', included: true }],
      targetRoutes: ['/'],
      mergeReview: null,
    });
    publish.mockRejectedValueOnce(new Error('Request failed (HTTP 502)'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const view = renderModal();
    await act(async () => {});
    fireEvent.click(await screen.findByText('Publish to live site'));
    const card = await screen.findByTestId('publish-error-card');
    // The card's Try again is the one way to publish again: the bottom bar does not repeat it
    expect(screen.queryByText('Publish to live site')).toBeNull();
    expect(footerLabels(view)).toEqual(['Close']);
    expect(card.textContent).toContain("That didn't work.");
    expect(card.textContent).toContain("You didn't break anything.");
    expect(card.textContent).toContain("Publishing didn't finish. Your changes are still in your draft.");
    expect(card.textContent).not.toMatch(/502|HTTP/);
    expect(screen.getByText('Get help')).toBeTruthy();
    // Try again that works takes the card away. (Publishing stopped the screenshots that were still
    // loading, so the review has a "Try again" of its own for those: this is the card's.)
    publish.mockResolvedValueOnce({ ok: true });
    await act(async () => {
      fireEvent.click(within(card).getByText('Try again'));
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

  it('does not show the list of file names under the title, and still sends it as the publish summary', async () => {
    getReview.mockResolvedValue({ cards: [homeCard], targetRoutes: ['/'], mergeReview: null });
    renderModal();
    await act(async () => {});
    expect(screen.getByText('What changed (1)')).toBeTruthy();
    expect(screen.queryByText(/Updated 1 file/)).toBeNull();
    await act(async () => {
      fireEvent.click(screen.getByText('Publish to live site'));
    });
    expect(publish).toHaveBeenCalledWith('s1', 'Homepage tweaks', 'Updated 1 file: index.astro.', { excludePaths: undefined, background: true });
    // While publishing, the title stands alone too
    expect(screen.getByText('Changes being published (1)')).toBeTruthy();
    expect(screen.queryByText(/Updated 1 file/)).toBeNull();
  });

  it('still says so under the title when nothing is selected', async () => {
    renderModal();
    await act(async () => {});
    expect(screen.getByText('No changes selected yet.')).toBeTruthy();
  });

  it('a failed publish has one button to publish again, in the failure card, with Get help beside it', async () => {
    getReview.mockResolvedValue({ cards: [homeCard], targetRoutes: ['/'], mergeReview: null });
    const open = vi.fn();
    const view = render(
      <HelpContext.Provider value={{ ...HELP_OFF, open }}>
        <PublishModal
          session={session}
          currentRoute="/"
          publishProgress={{ state: 'failed_checks' }}
          onClose={() => {}}
          onAskHalleyToFix={async () => {}}
          onStartNewEdit={() => {}}
          onChangedFilesUpdated={async () => {}}
        />
      </HelpContext.Provider>,
    );
    await act(async () => {});
    expect(screen.getByText("That didn't work. Your changes are still in your draft. Choose Get help to look into it.")).toBeTruthy();
    expect(screen.getAllByText('Try publishing again')).toHaveLength(1);
    expect(screen.queryByText('Publish to live site')).toBeNull();
    expect(footerLabels(view)).toEqual(['Close']);

    fireEvent.click(screen.getByRole('button', { name: 'Get help' }));
    expect(open).toHaveBeenCalledWith({ source: 'error_card', situation: 'publish_failed' });
  });

  it('sending a proposal uses its own words: no publishing wording, and closing is "Continue in background"', async () => {
    getReview.mockResolvedValue({ cards: [homeCard], targetRoutes: ['/'], mergeReview: null });
    // The page checks hang, like a slow run, so the window stays on "sending"
    runVerify.mockReturnValue(new Promise(() => {}));
    const onClose = vi.fn();
    const view = renderModal(onClose, null, { mode: 'propose' });
    await act(async () => {});
    // The process is explained once, by the note at the bottom
    expect(screen.queryByText(/Checks your pages just like publishing/)).toBeNull();
    expect(screen.getByText(/won't go live until an editor approves and publishes them/)).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByText('Send for review'));
    });
    expect(screen.getByText('Changes being sent (1)')).toBeTruthy();
    expect(screen.queryByText(/Changes being published/)).toBeNull();
    expect(screen.getByText('Usually takes about a minute. Every page and link is checked before your proposal is sent.')).toBeTruthy();
    expect(screen.queryByText(/before updating the live site/)).toBeNull();
    expect(footerLabels(view)).toEqual(['Continue in background', 'Checking…']);
    fireEvent.click(screen.getByText('Continue in background'));
    expect(onClose).toHaveBeenCalled();
  });

  it('an undo draft closes with "Close", and says how to undo only part of a page', async () => {
    getReview.mockResolvedValue({ cards: [homeCard], targetRoutes: ['/'], mergeReview: null });
    const undo = { ...session, kind: 'revert', revertReason: 'Wrong Easter date', title: 'Undo: Easter banner' } as unknown as EditorSessionDto;
    const onClose = vi.fn();
    const view = renderModal(onClose, null, { session: undo });
    await act(async () => {});
    expect(screen.getByText('Undo publication: Wrong Easter date')).toBeTruthy();
    expect(screen.getByText('Want to undo only part of a page? Close this window and tell Halley in the chat what to keep.')).toBeTruthy();
    expect(screen.queryByText(/Edit \/ partial undo in chat/)).toBeNull();
    expect(footerLabels(view)).toEqual(['Close', 'Publish undo to live site']);
    fireEvent.click(screen.getByText('Close'));
    expect(onClose).toHaveBeenCalled();
  });

  it('calls both the GitHub link disclosure and a stuck update\'s error "Update details", hiding branch names outside developer mode', async () => {
    const withPr = { ...session, prUrl: 'https://github.com/org/site/pull/7' } as unknown as EditorSessionDto;
    const first = renderModal(vi.fn(), null, { session: withPr });
    await act(async () => {});
    expect(screen.queryByText('Technical details')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Update details' }));
    expect(screen.queryByText('Branch: halley/s1')).toBeNull();
    expect(screen.getByText('View on GitHub')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Hide update details' })).toBeTruthy();
    first.unmount();

    const dev = renderModal(vi.fn(), null, { session: withPr, persona: 'developer' });
    await act(async () => {});
    fireEvent.click(screen.getByRole('button', { name: 'Update details' }));
    expect(screen.getByText('Branch: halley/s1')).toBeTruthy();
    dev.unmount();

    renderModal(vi.fn(), { state: 'failed_deploy', error: 'Pages build timed out' }, { session: withPr });
    await act(async () => {});
    expect(screen.getByText('Pages build timed out').closest('details')!.querySelector('summary')!.textContent).toBe('Update details');
    expect(screen.queryByText('Technical details')).toBeNull();
  });

  it('a page whose screenshots did not load says so, and Try again asks for them again', async () => {
    vi.spyOn(console, 'debug').mockImplementation(() => {});
    getReview.mockResolvedValue({ cards: [homeCard], targetRoutes: ['/'], mergeReview: null });
    getReviewScreenshot.mockReset();
    getReviewScreenshot.mockRejectedValueOnce(Object.assign(new Error('no'), { status: 500 }));
    getReviewScreenshot.mockReturnValue(new Promise(() => {}));
    renderModal();
    await act(async () => {});
    expect(screen.getByText("Couldn't load the screenshots of this page.")).toBeTruthy();
    expect(getReviewScreenshot).toHaveBeenCalledTimes(1);

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    });
    expect(getReviewScreenshot).toHaveBeenCalledTimes(2);
    expect((getReviewScreenshot.mock.calls[1]![1] as { route: string }).route).toBe('/');
    // Asking again shows the loading placeholder in the page's place
    expect(screen.queryByText("Couldn't load the screenshots of this page.")).toBeNull();
    expect(screen.getByText(/Capturing desktop/)).toBeTruthy();
  });

  it('tells the conflict box who is reading: page source in the options only for a developer', async () => {
    const review = {
      mergeId: 'm3',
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
          modelUsed: 'deterministic',
          options: [
            { id: 'theirs', label: 'Keep live', description: 'halley-checkpoint: Inline edit in src/pages/index.astro', previewText: '<h1>Welcome home</h1>', recommended: true, source: 'theirs' as const },
          ],
        },
      ],
      upstreamCommits: [],
      touchedUserFiles: ['src/pages/index.astro'],
    };
    syncSession.mockResolvedValue({ review });
    getReview.mockResolvedValue({ cards: [homeCard], targetRoutes: ['/'], mergeReview: review });

    const everyday = renderModal();
    await act(async () => {});
    expect(screen.getByText('Direct edit to the Homepage')).toBeTruthy();
    expect(screen.queryByText('<h1>Welcome home</h1>')).toBeNull();
    everyday.unmount();

    renderModal(vi.fn(), null, { persona: 'developer' });
    await act(async () => {});
    expect(screen.getByText('halley-checkpoint: Inline edit in src/pages/index.astro')).toBeTruthy();
    expect(screen.getByText('<h1>Welcome home</h1>')).toBeTruthy();
  });
});
