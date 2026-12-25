// @vitest-environment happy-dom
import type { ChangeCardDto, VisualDiffPageDto } from '@halley/shared';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ARCHIVE_REVIEW_LABELS, VisualReview } from './VisualReview.js';

afterEach(cleanup);

const card = (over: Partial<ChangeCardDto> = {}): ChangeCardDto => ({
  id: 'c1',
  path: 'src/pages/index.astro',
  status: 'modified',
  title: 'Home',
  summary: 'Updated 1 line',
  attribution: 'Ruth',
  diff: '-old line\n+new line',
  included: true,
  ...over,
});

const page = (route: string): VisualDiffPageDto => ({
  route,
  title: 'Home',
  draftScreenshotDataUrl: 'blob:draft',
  highlights: [],
  liveTimestamp: 'today',
});

describe('VisualReview: what changed', () => {
  it('hides each change\'s "Code" switch while "Show technical details" is on, because it would do nothing', () => {
    render(<VisualReview cards={[card(), card({ id: 'c2', path: 'src/pages/about.astro', title: 'About' })]} pages={[]} isUndoMode={false} excludedPaths={{}} />);
    expect(screen.getAllByRole('button', { name: 'Code' })).toHaveLength(2);
    expect(screen.queryByText(/new line/)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Show technical details' }));
    expect(screen.queryByRole('button', { name: 'Code' })).toBeNull();
    expect(screen.getAllByText(/new line/)).toHaveLength(2);

    fireEvent.click(screen.getByRole('button', { name: 'Hide technical details' }));
    expect(screen.getAllByRole('button', { name: 'Code' })).toHaveLength(2);
    expect(screen.queryByText(/new line/)).toBeNull();
  });

  it('starts with the code open and no "Code" switches for a developer', () => {
    render(<VisualReview cards={[card()]} pages={[]} isUndoMode={false} excludedPaths={{}} defaultShowTechnical />);
    expect(screen.queryByRole('button', { name: 'Code' })).toBeNull();
    expect(screen.getByText(/new line/)).toBeTruthy();
  });

  it('"Discard" asks first, in the button\'s place: Keep leaves the change, Discard removes it', () => {
    const onRevertFile = vi.fn();
    render(<VisualReview cards={[card()]} pages={[]} isUndoMode={false} excludedPaths={{}} onRevertFile={onRevertFile} />);
    // The button is no longer called "Undo"
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onRevertFile).not.toHaveBeenCalled();
    expect(screen.getByText('Discard these changes?')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Keep' }));
    expect(onRevertFile).not.toHaveBeenCalled();
    expect(screen.queryByText('Discard these changes?')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard' }));
    expect(onRevertFile).toHaveBeenCalledTimes(1);
    expect(onRevertFile).toHaveBeenCalledWith('src/pages/index.astro');
    expect(screen.queryByText('Discard these changes?')).toBeNull();
  });

  it('offers no "Discard" for a change that stands for several files, or while undoing a publication', () => {
    const { unmount } = render(<VisualReview cards={[card({ grouped: true })]} pages={[]} isUndoMode={false} excludedPaths={{}} onRevertFile={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
    unmount();
    render(<VisualReview cards={[card()]} pages={[]} isUndoMode excludedPaths={{}} onRevertFile={() => {}} />);
    expect(screen.queryByRole('button', { name: 'Discard' })).toBeNull();
  });
});

describe('VisualReview: the page comparison', () => {
  it('says so and offers "Try again" in the place of a page whose screenshots did not arrive', () => {
    const onRetryRoute = vi.fn();
    render(
      <VisualReview
        cards={[]}
        pages={[page('/')]}
        targetRoutes={['/', '/about']}
        failedRoutes={{ '/about': true }}
        onRetryRoute={onRetryRoute}
        isUndoMode={false}
        excludedPaths={{}}
      />,
    );
    expect(screen.getByText("Couldn't load the screenshots of this page.")).toBeTruthy();
    expect(screen.getByText('/about')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(onRetryRoute).toHaveBeenCalledWith('/about');
  });

  it('shows the loading placeholder, not the failure, while a page is being asked for again', () => {
    render(
      <VisualReview
        cards={[]}
        pages={[]}
        targetRoutes={['/about']}
        loadingRoutes={{ '/about': true }}
        failedRoutes={{ '/about': true }}
        onRetryRoute={() => {}}
        isUndoMode={false}
        excludedPaths={{}}
      />,
    );
    expect(screen.getByText(/Capturing desktop/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('leaves a page without stored screenshots out when there is nothing to ask again (a published edit)', () => {
    render(<VisualReview cards={[]} hideChangeCards pages={[page('/')]} targetRoutes={['/', '/about']} isUndoMode={false} excludedPaths={{}} labels={ARCHIVE_REVIEW_LABELS} />);
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    expect(screen.queryByText('/about')).toBeNull();
  });

  it('shows the Mobile/Desktop switch whenever the screen can switch, and never a "Show visual screenshots" button', () => {
    const onSelect = vi.fn();
    const { unmount } = render(<VisualReview cards={[]} pages={[]} targetRoutes={['/']} isUndoMode={false} excludedPaths={{}} screenshotViewport="desktop" onSelectScreenshotViewport={onSelect} />);
    fireEvent.click(screen.getByRole('button', { name: 'Mobile' }));
    expect(onSelect).toHaveBeenCalledWith('mobile');
    expect(screen.queryByText('Show visual screenshots')).toBeNull();
    unmount();
    render(<VisualReview cards={[]} pages={[]} targetRoutes={['/']} isUndoMode={false} excludedPaths={{}} />);
    expect(screen.queryByRole('button', { name: 'Mobile' })).toBeNull();
    expect(screen.queryByText('Show visual screenshots')).toBeNull();
  });
});
