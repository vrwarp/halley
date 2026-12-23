// @vitest-environment happy-dom
import type { SiteRouteEntryDto } from '@halley/shared';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const setPageVisibility = vi.fn();
const getPageOptions = vi.fn();
const renamePage = vi.fn();

vi.mock('../api.js', () => ({
  api: {
    setPageVisibility: (...args: unknown[]) => setPageVisibility(...args),
    getPageOptions: (...args: unknown[]) => getPageOptions(...args),
    renamePage: (...args: unknown[]) => renamePage(...args),
  },
}));

const { PreviewToolbar } = await import('./PreviewToolbar.js');

const ROUTES: SiteRouteEntryDto[] = [
  { route: '/', label: 'Home', unlisted: false },
  { route: '/get-connected/discipleship', label: 'Discipleship', unlisted: false },
  { route: '/sermons/the-gospel-of-matthew', label: 'The Gospel of Matthew', visibility: 'unlisted', unlisted: true },
  // A record from before the three-state model: `unlisted: true` alone meant today's "hidden".
  { route: '/spring-retreat', label: 'Spring Retreat', unlisted: true },
];

function Harness(
  props: Partial<React.ComponentProps<typeof PreviewToolbar>> & { initialOpen?: boolean } = {},
) {
  const [open, setOpen] = useState(props.initialOpen ?? false);
  return (
    <PreviewToolbar
      sessionId="s1"
      currentRoute={props.currentRoute ?? '/'}
      siteRoutes={props.siteRoutes ?? ROUTES}
      canEdit={props.canEdit ?? true}
      mode={props.mode ?? 'browse'}
      viewport={props.viewport ?? 'desktop'}
      showPageSwitcher={open}
      onShowPageSwitcherChange={setOpen}
      onRefreshRoutes={props.onRefreshRoutes ?? vi.fn().mockResolvedValue(undefined)}
      onNavigateRoute={props.onNavigateRoute ?? vi.fn()}
      onOpenNewPage={props.onOpenNewPage ?? vi.fn()}
      onReloadPreview={props.onReloadPreview ?? vi.fn()}
      liveRefreshOff={props.liveRefreshOff}
      onChangeMode={props.onChangeMode ?? vi.fn()}
      onChangeViewport={props.onChangeViewport ?? vi.fn()}
      onVisibilityChanged={props.onVisibilityChanged ?? vi.fn().mockResolvedValue(undefined)}
      onRenamed={props.onRenamed ?? vi.fn().mockResolvedValue(undefined)}
    />
  );
}

beforeEach(() => {
  setPageVisibility.mockReset().mockResolvedValue({ ok: true });
  getPageOptions.mockReset().mockResolvedValue({
    sections: [{ section: '/', label: 'Top level (/)' }, { section: '/get-connected', label: '/get-connected' }],
    routes: ROUTES,
    dynamicPatterns: [],
    generatedRoutes: [],
  });
  renamePage.mockReset().mockResolvedValue({ toRoute: '/get-connected/growth' });
});

afterEach(() => {
  cleanup();
});

describe('PreviewToolbar', () => {
  it('renders friendly "Home Page" on / without inline eye/pencil or Current Page dropdown band', () => {
    const onOpenNewPage = vi.fn();
    render(<Harness currentRoute="/" onOpenNewPage={onOpenNewPage} />);

    // Far-left + Page button
    const addPageBtn = screen.getByRole('button', { name: 'Page' });
    fireEvent.click(addPageBtn);
    expect(onOpenNewPage).toHaveBeenCalledTimes(1);

    // Home Page URL bar without inline visibility/rename triggers
    const routeBtn = screen.getByRole('button', { name: 'Switch page' });
    expect(routeBtn.textContent).toContain('Home Page');
    expect(screen.queryByRole('button', { name: /Page visibility/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rename URL' })).toBeNull();

    // Open dropdown: should omit Current Page band on /
    fireEvent.click(routeBtn);
    expect(screen.queryByText('Current Page')).toBeNull();
    expect(screen.getByPlaceholderText('Filter pages…')).toBeTruthy();
  });

  it('supports 3-zone URL bar actions and Current Page dropdown band on inner routes', () => {
    render(<Harness currentRoute="/get-connected/discipleship" />);

    // 1. Clicking inline Eye opens Visibility popover
    fireEvent.click(screen.getByRole('button', { name: 'Page visibility: Public' }));
    expect(screen.getByText('This page is currently public')).toBeTruthy();

    // 2. Clicking inline Pencil closes Visibility and opens Rename URL popover
    fireEvent.click(screen.getByRole('button', { name: 'Rename URL' }));
    expect(screen.queryByText('This page is currently public')).toBeNull();
    expect(screen.getByText('Change page URL')).toBeTruthy();

    // 3. Clicking route opens Page Switcher with Current Page band (status + pure action verbs)
    fireEvent.click(screen.getByRole('button', { name: 'Switch page' }));
    expect(screen.queryByText('Change page URL')).toBeNull();
    expect(screen.getByText('Current Page')).toBeTruthy();
    expect(screen.getByText('Public')).toBeTruthy();

    // 4. Clicking "Change visibility" inside dropdown transitions cleanly into Visibility popover
    fireEvent.click(screen.getByRole('button', { name: 'Change visibility' }));
    expect(screen.queryByPlaceholderText('Filter pages…')).toBeNull();
    expect(screen.getByText('This page is currently public')).toBeTruthy();
  });

  it('shows Unlisted status and the change-visibility action for unlisted pages', () => {
    render(<Harness currentRoute="/sermons/the-gospel-of-matthew" />);

    expect(screen.getByRole('button', { name: 'Page visibility: Unlisted' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Switch page' }));
    const dialog = screen.getByRole('dialog', { name: 'Switch page' });
    expect(within(dialog).getByRole('button', { name: 'Change visibility' })).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rename URL' }));
    expect(screen.getByText('Change page URL')).toBeTruthy();
  });

  it('offers public, unlisted and hidden, and sends the chosen state', async () => {
    setPageVisibility.mockResolvedValue({ ok: true });
    render(<Harness currentRoute="/get-connected/discipleship" />);

    fireEvent.click(screen.getByRole('button', { name: 'Page visibility: Public' }));
    const group = screen.getByRole('radiogroup', { name: 'Page visibility' });
    expect(within(group).getByRole('radio', { name: 'Public' }).getAttribute('aria-checked')).toBe('true');
    expect(within(group).getByRole('radio', { name: 'Hidden' })).toBeTruthy();
    expect(within(group).getByText(/can still be linked from menus/)).toBeTruthy();

    await act(async () => {
      fireEvent.click(within(group).getByRole('radio', { name: 'Unlisted' }));
    });
    expect(setPageVisibility).toHaveBeenCalledWith('s1', '/get-connected/discipleship', 'unlisted', 'desktop');
  });

  it('shows a page stored with only the legacy unlisted flag as Hidden', () => {
    render(<Harness currentRoute="/spring-retreat" />);
    expect(screen.getByRole('button', { name: 'Page visibility: Hidden' })).toBeTruthy();
  });

  it('closes open dropdown on Escape and prevents default so Edit mode shortcut does not also fire', () => {
    render(<Harness currentRoute="/get-connected/discipleship" initialOpen />);
    expect(screen.getByPlaceholderText('Filter pages…')).toBeTruthy();

    const event = new KeyboardEvent('keydown', { key: 'Escape', cancelable: true });
    act(() => {
      window.dispatchEvent(event);
    });

    expect(event.defaultPrevented).toBe(true);
    expect(screen.queryByPlaceholderText('Filter pages…')).toBeNull();
  });

  it('switches Browse/Edit mode and viewport, and hides edit-only controls in read-only sessions', () => {
    const onChangeMode = vi.fn();
    const onChangeViewport = vi.fn();
    const { rerender } = render(
      <Harness
        currentRoute="/get-connected/discipleship"
        mode="browse"
        viewport="desktop"
        onChangeMode={onChangeMode}
        onChangeViewport={onChangeViewport}
      />,
    );

    const browseBtn = screen.getByRole('button', { name: 'Browse' });
    const editBtn = screen.getByRole('button', { name: 'Edit' });
    expect(browseBtn.getAttribute('aria-pressed')).toBe('true');
    expect(editBtn.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(editBtn);
    expect(onChangeMode).toHaveBeenCalledWith('edit');

    fireEvent.click(screen.getByRole('button', { name: 'Mobile view' }));
    expect(onChangeViewport).toHaveBeenCalledWith('mobile');

    // Read-only hides + Page, inline eye/pencil, and Browse/Edit
    rerender(<Harness currentRoute="/get-connected/discipleship" canEdit={false} />);
    expect(screen.queryByRole('button', { name: 'Page' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Browse' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Page visibility/i })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Rename URL' })).toBeNull();
  });

  it('says when the preview no longer refreshes by itself, and offers to reload it', () => {
    const onReloadPreview = vi.fn();
    const { rerender } = render(<Harness onReloadPreview={onReloadPreview} />);
    expect(screen.queryByText('Live refresh off')).toBeNull();
    rerender(<Harness onReloadPreview={onReloadPreview} liveRefreshOff />);
    fireEvent.click(screen.getByText('Live refresh off'));
    expect(onReloadPreview).toHaveBeenCalledTimes(1);
  });
});
