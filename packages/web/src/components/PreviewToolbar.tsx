import type { PageVisibility, PreviewMode, SiteRouteEntryDto } from '@halley/shared';
import { entryVisibility, VISIBILITY_LABEL } from '../lib/pageVisibility.js';
import {
  Check,
  Eye,
  EyeOff,
  FilePlus,
  Monitor,
  Pencil,
  PenLine,
  Plus,
  RefreshCw,
  Smartphone,
  Tablet,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { PageRenamePopover, PageVisibilityPopover } from './PageToolbarControls.js';

export type PreviewViewport = 'desktop' | 'tablet' | 'mobile';

interface PreviewToolbarProps {
  sessionId: string;
  currentRoute: string;
  siteRoutes: SiteRouteEntryDto[];
  canEdit: boolean;
  isBrowseOnly?: boolean;
  onRequireEdit?: (contextHint: string, afterPromote?: 'edit-mode' | 'new-page') => void;
  mode: PreviewMode;
  viewport: PreviewViewport;
  /** False when the window is too narrow for a second screen size to look any different. */
  showViewportSwitcher?: boolean;
  showPageSwitcher: boolean;
  onShowPageSwitcherChange: (open: boolean) => void;
  onRefreshRoutes: () => Promise<void>;
  onNavigateRoute: (route: string) => void;
  onOpenNewPage: (prefill?: string) => void;
  onReloadPreview: () => void;
  /** The preview noticed that it no longer refreshes by itself as files change. */
  liveRefreshOff?: boolean;
  onChangeMode: (mode: PreviewMode) => void;
  onChangeViewport: (viewport: PreviewViewport) => void;
  onVisibilityChanged: (route: string, visibility: PageVisibility) => Promise<void>;
  onRenamed: (newRoute: string) => Promise<void>;
}

export function PreviewToolbar({
  sessionId,
  currentRoute,
  siteRoutes,
  canEdit,
  isBrowseOnly = false,
  onRequireEdit,
  mode,
  viewport,
  showViewportSwitcher = true,
  showPageSwitcher,
  onShowPageSwitcherChange,
  onRefreshRoutes,
  onNavigateRoute,
  onOpenNewPage,
  onReloadPreview,
  liveRefreshOff = false,
  onChangeMode,
  onChangeViewport,
  onVisibilityChanged,
  onRenamed,
}: PreviewToolbarProps) {
  const [routeQuery, setRouteQuery] = useState('');
  const [activeToolPopover, setActiveToolPopover] = useState<'visibility' | 'rename' | null>(null);
  const urlClusterRef = useRef<HTMLDivElement>(null);

  const isHome = currentRoute === '/';
  const currentRouteEntry = siteRoutes.find((r) => r.route === currentRoute);
  const visibility = entryVisibility(currentRouteEntry);
  const isUnlisted = visibility !== 'public';
  const showWriteControls = canEdit || isBrowseOnly;
  const hasInlinePageActions = showWriteControls && !isHome;
  const editing = mode === 'edit';

  // Close inline popovers when route changes
  useEffect(() => {
    setActiveToolPopover(null);
  }, [currentRoute]);

  // Close switcher/popovers on outside click or Escape
  useEffect(() => {
    if (!showPageSwitcher && !activeToolPopover) return;

    const onPointerDown = (e: MouseEvent) => {
      if (urlClusterRef.current && !urlClusterRef.current.contains(e.target as Node)) {
        onShowPageSwitcherChange(false);
        setActiveToolPopover(null);
      }
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onShowPageSwitcherChange(false);
        setActiveToolPopover(null);
      }
    };

    document.addEventListener('mousedown', onPointerDown);
    // On the way down (capture), so this runs before the editor's own Esc shortcut whichever of the
    // two was registered first: Esc on an open panel closes the panel and does not also leave Edit.
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [showPageSwitcher, activeToolPopover, onShowPageSwitcherChange]);

  const toggleSwitcher = () => {
    const next = !showPageSwitcher;
    setActiveToolPopover(null);
    onShowPageSwitcherChange(next);
    if (next) {
      void onRefreshRoutes();
    }
  };

  const toggleToolPopover = (which: 'visibility' | 'rename') => {
    if (isBrowseOnly && onRequireEdit) {
      onShowPageSwitcherChange(false);
      onRequireEdit(
        which === 'visibility'
          ? 'Start an edit to change page visibility.'
          : "Start an edit to change this page's URL.",
      );
      return;
    }
    onShowPageSwitcherChange(false);
    setActiveToolPopover((cur) => (cur === which ? null : which));
  };

  const normalizedQuery = routeQuery.trim().toLowerCase();
  const filteredRoutes = siteRoutes.filter((r) => {
    if (!normalizedQuery) return true;
    if (r.route.toLowerCase().includes(normalizedQuery)) return true;
    if (r.route === '/' && 'home page'.includes(normalizedQuery)) return true;
    return false;
  });

  return (
    <div className="@container hidden h-11 shrink-0 border-b border-[#E7E5E4] bg-[#FAF9F7] sm:block">
      {/*
        One row: + Page | page picker, Reload | Edit this page ... screen sizes.
        Only the page picker gives way when the row is tight, and only down to its own minimum
        width (then the "Live refresh off" chip, which may shrink away); everything else keeps its
        size. So no control can be drawn over another: the page picker used to cover the mode
        switch between 640 and 900 px. Labels shorten by the toolbar's own width (@[..px]), which
        depends on the chat panel beside it. The steps are set so that the minimum sizes fit from
        the narrowest toolbar (340 px, a 640 px window) up; tests/toolbar-layout.e2e.test.ts
        checks every width.
      */}
      <div className="flex h-full items-center gap-1.5 px-3.5">
        {showWriteControls && (
          <>
            <button
              type="button"
              onClick={() => {
                onShowPageSwitcherChange(false);
                setActiveToolPopover(null);
                if (isBrowseOnly && onRequireEdit) {
                  onRequireEdit('Start an edit to create a new page on the site.', 'new-page');
                } else {
                  onOpenNewPage();
                }
              }}
              title={isBrowseOnly ? 'Start an edit to create a new page' : 'Create a new page'}
              className="inline-flex h-7 shrink-0 items-center gap-1 rounded-[7px] px-2 text-xs font-medium text-stone-700 transition hover:bg-stone-200/60 hover:text-stone-900"
            >
              <Plus className="h-3.5 w-3.5" />
              <span className={showViewportSwitcher ? 'hidden @[500px]:inline' : 'hidden @[408px]:inline'}>Page</span>
            </button>
            <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-[#E2DFDA]" />
          </>
        )}

        <div ref={urlClusterRef} className="relative flex min-w-[144px] items-center gap-1 @[568px]:min-w-[208px]">
          <div
            className={`inline-flex h-[30px] min-w-[112px] max-w-full items-stretch overflow-hidden rounded-lg border bg-white shadow-[0_1px_1px_rgba(0,0,0,0.02)] transition @[568px]:min-w-[176px] ${
              showPageSwitcher || activeToolPopover
                ? 'border-[#C7C2BA] ring-2 ring-stone-900/[0.05]'
                : 'border-[#E2DFDA] hover:border-stone-300'
            }`}
          >
            {hasInlinePageActions && (
              <button
                type="button"
                onClick={() => toggleToolPopover('visibility')}
                title={`Visibility: ${VISIBILITY_LABEL[visibility]} — click to change`}
                aria-label={`Page visibility: ${VISIBILITY_LABEL[visibility]}`}
                aria-expanded={activeToolPopover === 'visibility'}
                className={`inline-flex w-7 shrink-0 items-center justify-center border-r border-[#EFECE7] transition ${
                  isUnlisted
                    ? 'bg-[#EFECE7] text-stone-700 hover:bg-stone-200/80 hover:text-stone-900'
                    : activeToolPopover === 'visibility'
                      ? 'bg-[#F5F3F0] text-stone-900'
                      : 'text-stone-500 hover:bg-stone-100 hover:text-stone-900'
                }`}
              >
                {isUnlisted ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
            )}

            <button
              type="button"
              onClick={toggleSwitcher}
              data-help-id="page.switcher"
              title={isHome ? 'Home page (/) — click to switch pages' : `${currentRoute} — click to switch pages`}
              aria-label="Switch page"
              aria-expanded={showPageSwitcher}
              className={`inline-flex min-w-0 flex-1 items-center px-2.5 text-left transition max-w-[215px] xl:max-w-[265px] ${
                showPageSwitcher ? 'bg-[#F5F3F0]' : 'hover:bg-stone-50'
              }`}
            >
              {isHome ? (
                <span className="truncate text-xs font-medium text-stone-800">Home page</span>
              ) : (
                <span className="truncate font-mono text-[11.5px] text-stone-800">{currentRoute}</span>
              )}
            </button>

            {hasInlinePageActions && (
              <button
                type="button"
                onClick={() => toggleToolPopover('rename')}
                title="Change page URL"
                aria-label="Change page URL"
                aria-expanded={activeToolPopover === 'rename'}
                className={`inline-flex w-7 shrink-0 items-center justify-center border-l border-[#EFECE7] transition ${
                  activeToolPopover === 'rename'
                    ? 'bg-[#F5F3F0] text-stone-900'
                    : 'text-stone-500 hover:bg-stone-100 hover:text-stone-900'
                }`}
              >
                <Pencil className="h-3.5 w-3.5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={onReloadPreview}
            title="Reload preview"
            aria-label="Reload preview"
            className="inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-[7px] text-stone-500 transition hover:bg-stone-200/60 hover:text-stone-900"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>

          {/* De-boxed Page Switcher Dropdown */}
          {showPageSwitcher && (
            <div
              role="dialog"
              aria-label="Switch page"
              className="absolute left-0 top-9 z-40 w-[336px] max-w-[calc(100cqw-74px)] overflow-hidden rounded-xl border border-stone-300 bg-white shadow-xl @[408px]:max-w-[calc(100cqw-110px)]"
            >
              {hasInlinePageActions && (
                <div className="border-b border-[#E7E5E4] bg-[#FAF9F7] px-3 py-2.5">
                  <div className="mb-0.5 flex items-center justify-between gap-2">
                    <span className="text-[10px] font-semibold uppercase tracking-[0.06em] text-stone-400">
                      Current page
                    </span>
                    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-stone-600">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          isUnlisted ? 'bg-stone-400' : 'bg-emerald-500'
                        }`}
                      />
                      {VISIBILITY_LABEL[visibility]}
                    </span>
                  </div>
                  <p className="mb-2 truncate font-mono text-[11.5px] font-semibold text-stone-900">
                    {currentRoute}
                  </p>
                  <div className="grid grid-cols-2 gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        onShowPageSwitcherChange(false);
                        setActiveToolPopover('visibility');
                      }}
                      className="inline-flex h-7 items-center justify-center gap-1.5 rounded-[7px] border border-[#E2DFDA] bg-white px-2 text-[11px] font-medium text-stone-800 shadow-[0_1px_1px_rgba(0,0,0,0.02)] transition hover:border-stone-300 hover:bg-stone-50"
                    >
                      {isUnlisted ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                      <span>Change visibility</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        onShowPageSwitcherChange(false);
                        setActiveToolPopover('rename');
                      }}
                      className="inline-flex h-7 items-center justify-center gap-1.5 rounded-[7px] border border-[#E2DFDA] bg-white px-2 text-[11px] font-medium text-stone-800 shadow-[0_1px_1px_rgba(0,0,0,0.02)] transition hover:border-stone-300 hover:bg-stone-50"
                    >
                      <Pencil className="h-3.5 w-3.5" />
                      <span>Change URL</span>
                    </button>
                  </div>
                </div>
              )}

              <div className="p-2">
                <input
                  type="text"
                  value={routeQuery}
                  onChange={(e) => setRouteQuery(e.target.value)}
                  placeholder="Filter pages…"
                  className="w-full rounded-[7px] border border-[#E7E5E4] bg-[#FAF9F7] px-2.5 py-1.5 text-xs text-stone-900 outline-none placeholder:text-stone-400 focus:border-stone-400 focus:bg-white"
                />
                <div className="mt-1.5 max-h-60 space-y-0.5 overflow-y-auto">
                  {filteredRoutes.map((r) => {
                    const isActive = currentRoute === r.route;
                    const isRouteHome = r.route === '/';
                    return (
                      <button
                        key={r.route}
                        type="button"
                        onClick={() => {
                          setRouteQuery('');
                          onNavigateRoute(r.route);
                        }}
                        className={`flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-[11.5px] transition ${
                          isActive
                            ? 'bg-[#F5F3F0] font-semibold text-stone-900'
                            : 'text-stone-600 hover:bg-stone-50 hover:text-stone-900'
                        }`}
                      >
                        <span className={isRouteHome ? 'truncate font-medium' : 'truncate font-mono'}>
                          {isRouteHome ? 'Home page' : r.route}
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5">
                          {isRouteHome && (
                            <span className="rounded-full bg-stone-100 px-1.5 py-0.5 font-mono text-[10px] font-normal text-stone-500">
                              /
                            </span>
                          )}
                          {r.unlisted && (
                            <span className="rounded-full bg-stone-100 px-1.5 py-0.5 text-[10px] font-medium text-stone-500">
                              {VISIBILITY_LABEL[entryVisibility(r)]}
                            </span>
                          )}
                          {isActive && <Check className="h-3.5 w-3.5 text-stone-800" />}
                        </span>
                      </button>
                    );
                  })}
                  {siteRoutes.length === 0 && (
                    <p className="px-2 py-3 text-xs text-stone-400">Loading pages…</p>
                  )}
                  {siteRoutes.length > 0 && filteredRoutes.length === 0 && (
                    <p className="px-2 py-3 text-xs text-stone-400">No matching pages.</p>
                  )}
                </div>

                {canEdit && (
                  <div className="mt-1.5 border-t border-stone-100 pt-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const prefill = filteredRoutes.length === 0 ? routeQuery.trim() : '';
                        setRouteQuery('');
                        onShowPageSwitcherChange(false);
                        onOpenNewPage(prefill);
                      }}
                      data-help-id="page.new"
                      className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-100 hover:text-stone-900"
                    >
                      <FilePlus className="h-3.5 w-3.5" />
                      {routeQuery.trim() && filteredRoutes.length === 0
                        ? `New page "${routeQuery.trim()}"…`
                        : 'New page…'}
                    </button>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Inline Visibility Popover */}
          {activeToolPopover === 'visibility' && hasInlinePageActions && (
            <PageVisibilityPopover
              sessionId={sessionId}
              currentRoute={currentRoute}
              visibility={visibility}
              viewport={viewport}
              onClose={() => setActiveToolPopover(null)}
              onVisibilityChanged={onVisibilityChanged}
            />
          )}

          {/* Inline Rename URL Popover */}
          {activeToolPopover === 'rename' && hasInlinePageActions && (
            <PageRenamePopover
              sessionId={sessionId}
              currentRoute={currentRoute}
              onClose={() => setActiveToolPopover(null)}
              onRenamed={onRenamed}
            />
          )}
        </div>

        {liveRefreshOff && (
          <button
            type="button"
            onClick={onReloadPreview}
            title="Changes still appear in the preview, a little later than usual. Click to reload it now."
            aria-label="Live refresh off"
            className="inline-flex h-6 min-w-0 shrink items-center gap-1.5 overflow-hidden rounded-full bg-amber-50 px-2 text-[11px] font-medium whitespace-nowrap text-amber-800 ring-1 ring-amber-600/30 transition hover:bg-amber-100"
          >
            <span aria-hidden="true" className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500" />
            <span className="hidden @[700px]:inline">Live refresh off</span>
          </button>
        )}

        {/*
          The mode: one button that says what you can do next, beside the page it applies to.
          Browse (the default) = links work; Edit = clicks select things.
        */}
        {showWriteControls && (
          <>
            <span aria-hidden="true" className="mx-0.5 h-4 w-px shrink-0 bg-[#E2DFDA]" />
            <button
              data-help-id={editing ? 'preview.edit-done' : 'preview.edit-mode'}
              type="button"
              onClick={() => {
                if (isBrowseOnly && onRequireEdit) {
                  onRequireEdit('Start a draft to edit text directly on the page.', 'edit-mode');
                } else {
                  onChangeMode(editing ? 'browse' : 'edit');
                }
              }}
              aria-label={editing ? 'Done editing' : 'Edit this page'}
              title={
                editing
                  ? 'Stop editing so links work again (Esc)'
                  : isBrowseOnly
                    ? 'Start an edit to edit this page directly'
                    : 'Edit page directly (E)'
              }
              className={`inline-flex h-[30px] shrink-0 items-center gap-1.5 rounded-lg border px-2.5 text-[12.5px] font-semibold whitespace-nowrap transition ${
                editing
                  ? 'border-amber-800 bg-amber-700 text-white shadow-[0_1px_2px_rgba(180,83,9,0.25)] hover:bg-amber-800'
                  : 'border-amber-600/80 bg-amber-50 text-amber-800 shadow-[0_1px_2px_rgba(180,83,9,0.14)] hover:bg-amber-100'
              }`}
            >
              {editing ? <Check className="h-3.5 w-3.5" strokeWidth={2.6} /> : <PenLine className="h-3.5 w-3.5" strokeWidth={2.2} />}
              <span>
                {editing ? 'Done' : 'Edit'}
                <span className="hidden @[372px]:inline">{editing ? ' editing' : ' this page'}</span>
              </span>
              {!isBrowseOnly && (
                <span
                  aria-hidden="true"
                  className="hidden h-[17px] min-w-[17px] items-center justify-center rounded border border-current px-1 text-[10px] leading-none font-semibold opacity-60 @[608px]:inline-flex pointer-coarse:hidden!"
                >
                  {editing ? 'Esc' : 'E'}
                </span>
              )}
            </button>
          </>
        )}

        {showViewportSwitcher && (
          <div role="group" aria-label="Preview screen size" className="ml-auto inline-flex shrink-0 items-center gap-0.5">
            {(
              [
                { id: 'desktop', label: 'Desktop view', Icon: Monitor },
                { id: 'tablet', label: 'Tablet view', Icon: Tablet },
                { id: 'mobile', label: 'Mobile view', Icon: Smartphone },
              ] as const
            ).map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => onChangeViewport(id)}
                aria-pressed={viewport === id}
                aria-label={label}
                title={label}
                className={`inline-flex h-7 w-7 items-center justify-center rounded-[7px] transition ${
                  viewport === id
                    ? 'bg-[#E8E4DE] text-stone-900'
                    : 'text-stone-400 hover:bg-stone-200/50 hover:text-stone-700'
                }`}
              >
                <Icon className="h-3.5 w-3.5" />
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
