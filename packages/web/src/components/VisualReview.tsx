import type {
  ChangeCardDto,
  VisualDiffHighlightDto,
  VisualDiffHunkDto,
  VisualDiffPageDto,
} from '@halley/shared';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronsLeftRight,
  Code2,
  Loader2,
  Maximize2,
  Monitor,
  RefreshCw,
  RotateCcw,
  Scissors,
  Smartphone,
  ZoomIn,
} from 'lucide-react';
import { createContext, useContext, useRef, useState } from 'react';
import { ImageLightbox } from './ImageLightbox.js';

interface Props {
  cards: ChangeCardDto[];
  pages: VisualDiffPageDto[];
  targetRoutes?: string[];
  loadingRoutes?: Record<string, boolean>;
  /** Pages whose screenshots did not arrive: their place says so, with "Try again". */
  failedRoutes?: Record<string, boolean>;
  /** Asks for one page's screenshots again (the "Try again" of a page in `failedRoutes`). */
  onRetryRoute?: (route: string) => void;
  fullPagesByRoute?: Record<string, VisualDiffPageDto>;
  onRequestFullDiff?: (route: string) => void;
  isUndoMode: boolean;
  defaultShowTechnical?: boolean;
  excludedPaths: Record<string, boolean>;
  onToggleInclude?: (filePath: string, included: boolean) => void;
  onRevertFile?: (filePath: string) => void;
  screenshotViewport?: 'mobile' | 'desktop';
  /** Shows the Mobile/Desktop switch. */
  onSelectScreenshotViewport?: (vp: 'mobile' | 'desktop') => void;
  /** Overrides the Live/Draft wording (e.g. Before/After for a published archive). */
  labels?: ReviewLabels;
  /** Hides the per-file "What changed" list (e.g. when only stored screenshots exist). */
  hideChangeCards?: boolean;
}

export interface ReviewLabels {
  heading: string;
  live: string;
  draft: string;
  liveAsOf: (timestamp: string) => string;
  draftOnly: string;
}

const DEFAULT_LABELS: ReviewLabels = {
  heading: 'Live vs. Draft',
  live: 'Live',
  draft: 'Draft',
  liveAsOf: (t) => `Live as of ${t}`,
  draftOnly: 'Draft preview',
};

/** Wording for a published archive: the screenshots were taken just before the change went live. */
export const ARCHIVE_REVIEW_LABELS: ReviewLabels = {
  heading: 'Before vs. After',
  live: 'Before',
  draft: 'After',
  liveAsOf: (t) => `Captured ${t}`,
  draftOnly: 'After (no earlier screenshot)',
};

const ReviewLabelsContext = createContext<ReviewLabels>(DEFAULT_LABELS);

function UnchangedDivider({ px, label }: { px: number; label?: string }) {
  if (px <= 0) return null;
  return (
    <div className="my-1.5 flex items-center gap-2 text-[11px] text-stone-400 select-none">
      <span className="h-px flex-1 border-t border-dashed border-stone-300" />
      <span>{label ?? 'Unchanged section'}</span>
      <span className="h-px flex-1 border-t border-dashed border-stone-300" />
    </div>
  );
}

export function VisualReview({
  cards,
  pages,
  targetRoutes,
  loadingRoutes = {},
  failedRoutes = {},
  onRetryRoute,
  fullPagesByRoute = {},
  onRequestFullDiff,
  isUndoMode,
  defaultShowTechnical = false,
  excludedPaths,
  onToggleInclude,
  onRevertFile,
  screenshotViewport = 'desktop',
  onSelectScreenshotViewport,
  labels = DEFAULT_LABELS,
  hideChangeCards = false,
}: Props) {
  const L = labels;
  const [expandedDiff, setExpandedDiff] = useState<Record<string, boolean>>({});
  const [showAllCode, setShowAllCode] = useState(defaultShowTechnical);
  /** The change whose "Discard" was pressed and is waiting for a yes or no. */
  const [confirmingDiscard, setConfirmingDiscard] = useState<string | null>(null);
  const [fullModeByRoute, setFullModeByRoute] = useState<Record<string, boolean>>({});
  const [lightbox, setLightbox] = useState<{
    src: string;
    alt: string;
    title: string;
    highlights?: VisualDiffHighlightDto[];
  } | null>(null);

  const pagesByRoute = new Map(pages.map((p) => [p.route, p]));
  const orderedRoutes =
    targetRoutes && targetRoutes.length > 0
      ? targetRoutes
      : pages.map((p) => p.route);
  const frameClass = screenshotViewport === 'mobile' ? 'mx-auto max-w-[390px]' : '';

  const toggleFullPage = (route: string, nextFull: boolean) => {
    const key = `${screenshotViewport}:${route}`;
    setFullModeByRoute((prev) => ({ ...prev, [key]: nextFull }));
  };

  return (
    <ReviewLabelsContext.Provider value={L}>
    <div className="space-y-5">
      {/* Layer 1: Live vs Draft visual page comparison */}
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="text-xs font-semibold text-stone-700">
            {L.heading}
          </h4>

          {onSelectScreenshotViewport && (
            <div className="inline-flex rounded-lg border border-stone-200 bg-white p-0.5 text-xs">
              {(
                [
                  { id: 'mobile', label: 'Mobile', Icon: Smartphone },
                  { id: 'desktop', label: 'Desktop', Icon: Monitor },
                ] as const
              ).map(({ id, label, Icon }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => onSelectScreenshotViewport(id)}
                  className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                    screenshotViewport === id
                      ? 'bg-stone-900 text-white'
                      : 'text-stone-600 hover:text-stone-900'
                  }`}
                >
                  <Icon className="h-3 w-3" />
                  {label}
                </button>
              ))}
            </div>
          )}
        </div>

        {orderedRoutes.length > 0 && (
          <div className="mt-2.5 space-y-3">
            {orderedRoutes.map((route) => {
              const croppedPage = pagesByRoute.get(route);
              const isRouteLoading = Boolean(loadingRoutes[route]) && !croppedPage;

              if (isRouteLoading) {
                return (
                  <div
                    key={`${route}-${screenshotViewport}-skeleton`}
                    className="rounded-xl border border-stone-200 bg-stone-50 p-3"
                  >
                    <div className="mb-2 flex items-center justify-between text-xs">
                      <span className="font-semibold text-stone-700 truncate">{route}</span>
                      <span className="inline-flex items-center gap-1.5 text-[11px] text-stone-400">
                        <Loader2 className="h-3 w-3 animate-spin text-amber-600" />
                        Capturing {screenshotViewport}…
                      </span>
                    </div>
                    <div className={`h-36 animate-pulse rounded-lg bg-stone-200/70 ${frameClass}`} />
                  </div>
                );
              }

              // The screenshots did not arrive: say so in the page's place, with a way to ask again,
              // instead of leaving a gap.
              if (!croppedPage && failedRoutes[route] && onRetryRoute) {
                return (
                  <div
                    key={`${route}-${screenshotViewport}-failed`}
                    className="rounded-xl border border-stone-200 bg-stone-50 p-3"
                  >
                    <p className="mb-2 truncate text-xs font-semibold text-stone-700">{route}</p>
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-stone-200 bg-white px-3.5 py-3 text-xs text-stone-600">
                      <span>Couldn&apos;t load the screenshots of this page.</span>
                      <button
                        type="button"
                        onClick={() => onRetryRoute(route)}
                        className="inline-flex items-center gap-1 rounded-md border border-stone-200 bg-stone-50 px-2.5 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100"
                      >
                        <RefreshCw className="h-3 w-3" />
                        Try again
                      </button>
                    </div>
                  </div>
                );
              }

              if (!croppedPage) return null;

              const viewKey = `${screenshotViewport}:${route}`;
              const wantFull = Boolean(fullModeByRoute[viewKey]);
              const fullPage = fullPagesByRoute[route];
              const activePage = wantFull && fullPage ? fullPage : croppedPage;

              const croppedShot = croppedPage.shots?.[screenshotViewport];
              const shot = activePage.shots?.[screenshotViewport];
              const liveUrl =
                shot?.liveScreenshotDataUrl ??
                (screenshotViewport === 'mobile'
                  ? activePage.mobileLiveScreenshotDataUrl
                  : activePage.liveScreenshotDataUrl);
              const draftUrl =
                shot?.draftScreenshotDataUrl ??
                (screenshotViewport === 'mobile'
                  ? activePage.mobileDraftScreenshotDataUrl
                  : activePage.draftScreenshotDataUrl);
              const fullDiffUrl = shot?.diffScreenshotDataUrl;
              const hunks: VisualDiffHunkDto[] | undefined =
                !wantFull && croppedShot?.hunks ? croppedShot.hunks : undefined;
              const isIdentical = Boolean(!wantFull && croppedShot?.identical);
              const hasLive = Boolean(
                liveUrl || (hunks && hunks.some((h) => Boolean(h.liveScreenshotDataUrl))),
              );
              const canToggleFull = Boolean(croppedShot?.hasFullPage && fullPage);

              return (
                <div
                  key={`${route}-${screenshotViewport}`}
                  className="rounded-xl border border-stone-200 bg-stone-50 p-3"
                >
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="font-semibold text-stone-800 truncate">
                      {activePage.title} ({activePage.route})
                    </span>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-stone-500">
                        {hasLive ? L.liveAsOf(activePage.liveTimestamp) : L.draftOnly}
                      </span>
                      {canToggleFull && (
                        <div className="inline-flex rounded-md border border-stone-200 bg-white p-0.5 text-[10px]">
                          <button
                            type="button"
                            onClick={() => toggleFullPage(route, false)}
                            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium transition ${
                              !wantFull
                                ? 'bg-stone-900 text-white'
                                : 'text-stone-500 hover:text-stone-900'
                            }`}
                          >
                            <Scissors className="h-2.5 w-2.5" />
                            Cropped
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleFullPage(route, true)}
                            className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-medium transition ${
                              wantFull
                                ? 'bg-stone-900 text-white'
                                : 'text-stone-500 hover:text-stone-900'
                            }`}
                          >
                            <Maximize2 className="h-2.5 w-2.5" />
                            Full page
                          </button>
                        </div>
                      )}
                    </div>
                  </div>

                  {isIdentical ? (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-stone-200 bg-white px-3.5 py-3 text-xs text-stone-600">
                      <span className="inline-flex items-center gap-1.5">
                        <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                        This page looks the same.
                      </span>
                      {canToggleFull && (
                        <button
                          type="button"
                          onClick={() => toggleFullPage(route, true)}
                          className="rounded-md border border-stone-200 bg-stone-50 px-2.5 py-1 text-[11px] font-medium text-stone-700 hover:bg-stone-100"
                        >
                          View full page
                        </button>
                      )}
                    </div>
                  ) : hunks && hunks.length > 0 ? (
                    <div className={`space-y-2 ${frameClass}`}>
                      {hunks.map((hunk, hunkIdx) => {
                        const hunkHasLive = Boolean(hunk.liveScreenshotDataUrl);
                        return (
                          <div key={hunk.id}>
                            <UnchangedDivider
                              px={hunk.unchangedBeforePx}
                              label={
                                hunkIdx === 0
                                  ? 'Unchanged section above'
                                  : 'Unchanged section'
                              }
                            />
                            {hunkHasLive && hunk.liveScreenshotDataUrl ? (
                              <BeforeAfterWipe
                                liveUrl={hunk.liveScreenshotDataUrl}
                                draftUrl={hunk.draftScreenshotDataUrl}
                                diffUrl={hunk.diffScreenshotDataUrl}
                                route={activePage.route}
                                viewport={screenshotViewport}
                                onZoom={(side) =>
                                  setLightbox(
                                    side === 'diff' && hunk.diffScreenshotDataUrl
                                      ? {
                                          src: hunk.diffScreenshotDataUrl,
                                          alt: `${L.heading} ${activePage.title || activePage.route}`,
                                          title: `${L.heading} · ${activePage.title || activePage.route} (${screenshotViewport})`,
                                        }
                                      : side === 'live'
                                        ? {
                                            src: hunk.liveScreenshotDataUrl!,
                                            alt: `${L.live} ${activePage.title || activePage.route}`,
                                            title: `${L.live} · ${activePage.title || activePage.route} (${screenshotViewport})`,
                                          }
                                        : {
                                            src: hunk.draftScreenshotDataUrl,
                                            alt: `${L.draft} ${activePage.title || activePage.route}`,
                                            title: `${L.draft} · ${activePage.title || activePage.route} (${screenshotViewport})`,
                                          },
                                  )
                                }
                              />
                            ) : (
                              <div>
                                <div className="mb-1 flex items-center justify-between">
                                  <p className="text-[11px] font-medium text-stone-500">{L.draft}</p>
                                  <span className="inline-flex items-center gap-0.5 text-[10px] text-stone-400">
                                    <ZoomIn className="h-3 w-3" /> Click or tap to zoom
                                  </span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setLightbox({
                                      src: hunk.draftScreenshotDataUrl,
                                      alt: `${L.draft} ${activePage.title || activePage.route}`,
                                      title: `${L.draft} · ${activePage.title || activePage.route} (${screenshotViewport})`,
                                    })
                                  }
                                  className="relative block w-full overflow-hidden rounded-lg border border-stone-200 bg-white text-left focus:outline-none focus:ring-2 focus:ring-amber-500"
                                >
                                  <img
                                    src={hunk.draftScreenshotDataUrl}
                                    alt={`${L.draft} ${activePage.title || activePage.route}`}
                                    className="w-full block"
                                  />
                                </button>
                              </div>
                            )}
                          </div>
                        );
                      })}
                      <UnchangedDivider
                        px={croppedShot?.unchangedAfterPx ?? 0}
                        label={hasLive ? 'Unchanged section below' : 'More of this page below'}
                      />
                    </div>
                  ) : hasLive && liveUrl && draftUrl ? (
                    <div className={frameClass}>
                      <BeforeAfterWipe
                        liveUrl={liveUrl}
                        draftUrl={draftUrl}
                        diffUrl={fullDiffUrl}
                        onRequestDiff={
                          wantFull && onRequestFullDiff ? () => onRequestFullDiff(route) : undefined
                        }
                        route={activePage.route}
                        viewport={screenshotViewport}
                        onZoom={(side) =>
                          setLightbox(
                            side === 'diff' && fullDiffUrl
                              ? {
                                  src: fullDiffUrl,
                                  alt: `${L.heading} ${activePage.title || activePage.route}`,
                                  title: `${L.heading} · ${activePage.title || activePage.route} (${screenshotViewport})`,
                                }
                              : side === 'live'
                                ? {
                                    src: liveUrl,
                                    alt: `${L.live} ${activePage.title || activePage.route}`,
                                    title: `${L.live} · ${activePage.title || activePage.route} (${screenshotViewport})`,
                                  }
                                : {
                                    src: draftUrl,
                                    alt: `${L.draft} ${activePage.title || activePage.route}`,
                                    title: `${L.draft} · ${activePage.title || activePage.route} (${screenshotViewport})`,
                                  },
                          )
                        }
                      />
                    </div>
                  ) : (
                    <div className={frameClass}>
                      <div className="mb-1 flex items-center justify-between">
                        <p className="text-[11px] font-medium text-stone-500">{L.draft}</p>
                        {draftUrl && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] text-stone-400">
                            <ZoomIn className="h-3 w-3" /> Click or tap to zoom
                          </span>
                        )}
                      </div>
                      {draftUrl ? (
                        <button
                          type="button"
                          onClick={() =>
                            setLightbox({
                              src: draftUrl,
                              alt: `${L.draft} ${activePage.route}`,
                              title: `${L.draft} · ${activePage.route} (${screenshotViewport})`,
                            })
                          }
                          className="relative block w-full overflow-hidden rounded-lg border border-stone-200 bg-white text-left focus:outline-none focus:ring-2 focus:ring-amber-500"
                        >
                          <img
                            src={draftUrl}
                            alt={`${L.draft} ${activePage.route}`}
                            className="w-full block"
                          />
                        </button>
                      ) : (
                        <div className="flex h-32 items-center justify-center rounded-lg border border-dashed border-stone-300 bg-white text-[11px] text-stone-400">
                          {L.draft} screenshot unavailable
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Layer 2: Plain-language Change Cards */}
      {!hideChangeCards && (
      <div>
        <div className="mb-2 flex items-center justify-between">
          <h4 className="text-xs font-semibold text-stone-700">
            What changed ({cards.length})
          </h4>
          <button
            type="button"
            onClick={() => setShowAllCode((v) => !v)}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-stone-500 hover:text-stone-900"
          >
            <Code2 className="h-3 w-3" />
            {showAllCode ? 'Hide technical details' : 'Show technical details'}
          </button>
        </div>

        {cards.length === 0 ? (
          <div className="rounded-xl border border-stone-200 bg-stone-50 px-4 py-6 text-center text-xs text-stone-500">
            No unpublished changes yet.
          </div>
        ) : (
          <div className="divide-y divide-stone-200 rounded-xl border border-stone-200 bg-white">
            {cards.map((card) => {
              const isOpen = showAllCode || Boolean(expandedDiff[card.path]);
              const included = !excludedPaths[card.path];
              const canDiscard = !isUndoMode && Boolean(onRevertFile) && !card.grouped;
              const askingToDiscard = canDiscard && confirmingDiscard === card.path;
              return (
                <div key={card.id} className={`p-3.5 text-xs ${!included ? 'opacity-50' : ''}`}>
                  {/* The question is wider than the buttons it replaces: let it drop under the title. */}
                  <div className={`flex items-start justify-between gap-2 ${askingToDiscard ? 'flex-wrap' : ''}`}>
                    <div className="flex items-start gap-2.5 min-w-0">
                      {/* Include/exclude checkboxes ONLY during Undo a publication (Q16) */}
                      {isUndoMode && onToggleInclude && !card.grouped && (
                        <input
                          type="checkbox"
                          checked={included}
                          onChange={(e) => onToggleInclude(card.path, e.target.checked)}
                          className="mt-0.5 h-4 w-4 rounded border-stone-300"
                          title="Include in undo"
                        />
                      )}
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-semibold text-stone-900">{card.title}</span>
                          {card.conflictBadge === 'auto_resolved' && (
                            <span className="rounded-full bg-teal-50 px-2 py-0.5 text-[10px] font-medium text-teal-800 border border-teal-200">
                              Combined automatically
                            </span>
                          )}
                          {card.conflictBadge === 'needs_review' && (
                            <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-800 border border-amber-200">
                              Please double-check
                            </span>
                          )}
                          {card.conflictBadge === 'chosen' && (
                            <span className="rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-medium text-stone-700">
                              Your choice
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 text-[11px] text-stone-500">
                          {card.summary} · {card.attribution}
                        </p>
                      </div>
                    </div>

                    {askingToDiscard ? (
                      // Discarding takes the change out of the draft at once, so it asks first, in the
                      // button's place.
                      <div
                        role="group"
                        aria-label="Discard these changes?"
                        className="ml-auto flex shrink-0 items-center gap-1.5 text-[11px]"
                      >
                        <span className="font-medium text-stone-700">Discard these changes?</span>
                        <button
                          type="button"
                          onClick={() => {
                            setConfirmingDiscard(null);
                            onRevertFile?.(card.path);
                          }}
                          className="rounded border border-red-200 bg-white px-2 py-1 font-semibold text-red-700 hover:bg-red-50"
                        >
                          Discard
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmingDiscard(null)}
                          className="rounded border border-stone-200 bg-white px-2 py-1 font-medium text-stone-700 hover:bg-stone-50"
                        >
                          Keep
                        </button>
                      </div>
                    ) : (
                      <div className="flex items-center gap-2 shrink-0">
                        {/* "Show technical details" already opens every change's code, so the
                            per-change switch would do nothing while it is on. */}
                        {!showAllCode && (
                          <button
                            type="button"
                            onClick={() =>
                              setExpandedDiff((p) => ({ ...p, [card.path]: !p[card.path] }))
                            }
                            className="inline-flex items-center gap-0.5 rounded px-1.5 py-1 text-[11px] text-stone-500 hover:text-stone-900"
                          >
                            {isOpen ? (
                              <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronRight className="h-3.5 w-3.5" />
                            )}
                            Code
                          </button>
                        )}
                        {canDiscard && (
                          <button
                            type="button"
                            onClick={() => setConfirmingDiscard(card.path)}
                            title="Discard these changes"
                            className="inline-flex items-center gap-1 rounded px-1.5 py-1 text-stone-500 hover:bg-stone-100 hover:text-red-700"
                          >
                            <RotateCcw className="h-3 w-3" />
                            Discard
                          </button>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Upstream overwrite safety-net warning */}
                  {card.overwriteWarning && (
                    <div className="mt-2 flex items-start gap-1.5 rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                      <span>{card.overwriteWarning}</span>
                    </div>
                  )}

                  {/* Word-level inline diff */}
                  {card.wordDiff && card.wordDiff.length > 0 && (
                    <div className="mt-2 rounded-lg bg-stone-50 px-3 py-2 text-xs leading-relaxed text-stone-800 break-words">
                      {card.wordDiff.map((tok, i) =>
                        tok.type === 'del' ? (
                          <span
                            key={i}
                            className="mx-0.5 rounded bg-red-100 px-1 text-red-800 line-through"
                          >
                            {tok.value}
                          </span>
                        ) : tok.type === 'add' ? (
                          <span
                            key={i}
                            className="mx-0.5 rounded bg-emerald-100 px-1 font-medium text-emerald-900"
                          >
                            {tok.value}
                          </span>
                        ) : (
                          <span key={i}> {tok.value} </span>
                        ),
                      )}
                    </div>
                  )}

                  {/* Sermon / content JSON field table */}
                  {card.jsonFields && card.jsonFields.length > 0 && (
                    <div className="mt-2 overflow-x-auto rounded-lg border border-stone-200">
                      <table className="w-full min-w-[320px] text-left text-[11px]">
                        <thead className="bg-stone-50 text-stone-500">
                          <tr>
                            <th className="px-2.5 py-1.5 font-medium">Field</th>
                            <th className="px-2.5 py-1.5 font-medium">{L.live}</th>
                            <th className="px-2.5 py-1.5 font-medium">{L.draft}</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-stone-100">
                          {card.jsonFields.map((row) => (
                            <tr key={row.field}>
                              <td className="px-2.5 py-1.5 font-medium text-stone-700">
                                {row.field}
                              </td>
                              <td className="px-2.5 py-1.5 text-stone-500 line-through">
                                {row.before || '—'}
                              </td>
                              <td className="px-2.5 py-1.5 font-medium text-emerald-800">
                                {row.after || '—'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}

                  {/* Layer 3: Collapsed technical code diff */}
                  {isOpen && (
                    <pre className="mt-2 max-h-48 overflow-auto rounded-lg bg-stone-950 p-3 font-mono text-[11px] leading-relaxed text-stone-200">
                      {card.diff}
                    </pre>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
      )}

      {lightbox && (
        <ImageLightbox
          src={lightbox.src}
          alt={lightbox.alt}
          title={lightbox.title}
          highlights={lightbox.highlights}
          onClose={() => setLightbox(null)}
        />
      )}
    </div>
    </ReviewLabelsContext.Provider>
  );
}

interface BeforeAfterWipeProps {
  liveUrl: string;
  draftUrl: string;
  diffUrl?: string;
  onRequestDiff?: () => void;
  route: string;
  viewport: 'mobile' | 'desktop';
  onZoom: (side: 'live' | 'draft' | 'diff') => void;
}

function BeforeAfterWipe({
  liveUrl,
  draftUrl,
  diffUrl,
  onRequestDiff,
  route,
  onZoom,
}: BeforeAfterWipeProps) {
  const L = useContext(ReviewLabelsContext);
  const [splitPct, setSplitPct] = useState(50);
  const [showDiff, setShowDiff] = useState(false);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const canShowDiff = Boolean(diffUrl || onRequestDiff);

  const updateFromClientX = (clientX: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const pct = ((clientX - rect.left) / rect.width) * 100;
    setSplitPct(Math.max(0, Math.min(100, pct)));
  };

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1 text-[11px]">
          <button
            type="button"
            onClick={() => {
              setShowDiff(false);
              setSplitPct(100);
            }}
            className={`rounded px-1.5 py-0.5 font-medium transition ${
              !showDiff && splitPct >= 85
                ? 'bg-stone-900 text-white'
                : 'text-stone-500 hover:bg-stone-200/70 hover:text-stone-900'
            }`}
          >
            {L.live}
          </button>
          <button
            type="button"
            onClick={() => {
              setShowDiff(false);
              setSplitPct(50);
            }}
            className={`rounded px-1.5 py-0.5 font-medium transition ${
              !showDiff && splitPct > 15 && splitPct < 85
                ? 'bg-stone-200 text-stone-800'
                : 'text-stone-500 hover:bg-stone-200/70 hover:text-stone-900'
            }`}
          >
            50/50
          </button>
          <button
            type="button"
            onClick={() => {
              setShowDiff(false);
              setSplitPct(0);
            }}
            className={`rounded px-1.5 py-0.5 font-medium transition ${
              !showDiff && splitPct <= 15
                ? 'bg-amber-600 text-white'
                : 'text-stone-500 hover:bg-stone-200/70 hover:text-stone-900'
            }`}
          >
            {L.draft}
          </button>
          {canShowDiff && (
            <button
              type="button"
              onClick={() => {
                setShowDiff(true);
                if (!diffUrl) onRequestDiff?.();
              }}
              className={`rounded px-1.5 py-0.5 font-medium transition ${
                showDiff
                  ? 'bg-rose-600 text-white'
                  : 'text-stone-500 hover:bg-stone-200/70 hover:text-stone-900'
              }`}
            >
              Highlights
            </button>
          )}
          {!showDiff && (
            <span className="hidden sm:inline text-[10px] text-stone-400 ml-1">
              Drag to compare
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() =>
            onZoom(showDiff && diffUrl ? 'diff' : splitPct > 50 ? 'live' : 'draft')
          }
          className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-stone-500 hover:bg-stone-200/70 hover:text-stone-900"
        >
          <ZoomIn className="h-3 w-3" />
          Zoom {showDiff && diffUrl ? 'Highlights' : splitPct > 50 ? L.live : L.draft}
        </button>
      </div>

      {showDiff ? (
        <div className="relative overflow-hidden rounded-lg border border-stone-200 bg-white">
          {diffUrl ? (
            <>
              <img
                src={diffUrl}
                alt={`Highlighted changes on ${route}`}
                draggable={false}
                className="block w-full select-none"
              />
              <div className="pointer-events-none absolute top-2 left-2">
                <span className="inline-flex items-center gap-1 rounded-full bg-rose-600/90 px-2 py-0.5 text-[10px] font-semibold text-white shadow-sm backdrop-blur-sm">
                  Highlighted changes
                </span>
              </div>
            </>
          ) : (
            <div className="flex h-36 items-center justify-center gap-2 text-xs text-stone-500">
              <Loader2 className="h-4 w-4 animate-spin text-rose-600" />
              <span>Highlighting what changed…</span>
            </div>
          )}
        </div>
      ) : (
        <div
          ref={stageRef}
          role="slider"
          tabIndex={0}
          aria-label={`Compare ${L.live} and ${L.draft} screenshots for ${route}`}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(splitPct)}
          aria-valuetext={`${Math.round(splitPct)}% ${L.live}, ${Math.round(100 - splitPct)}% ${L.draft}`}
          onPointerDown={(e) => {
            draggingRef.current = true;
            e.currentTarget.setPointerCapture(e.pointerId);
            updateFromClientX(e.clientX);
          }}
          onPointerMove={(e) => {
            if (!draggingRef.current) return;
            updateFromClientX(e.clientX);
          }}
          onPointerUp={(e) => {
            draggingRef.current = false;
            if (e.currentTarget.hasPointerCapture(e.pointerId)) {
              e.currentTarget.releasePointerCapture(e.pointerId);
            }
          }}
          onPointerCancel={() => {
            draggingRef.current = false;
          }}
          onKeyDown={(e) => {
            const step = e.shiftKey ? 1 : 5;
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              setSplitPct((v) => Math.max(0, v - step));
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              setSplitPct((v) => Math.min(100, v + step));
            } else if (e.key === 'Home') {
              e.preventDefault();
              setSplitPct(0);
            } else if (e.key === 'End') {
              e.preventDefault();
              setSplitPct(100);
            }
          }}
          className="relative select-none rounded-lg border border-stone-200 bg-white touch-pan-y cursor-ew-resize focus:outline-none focus:ring-2 focus:ring-amber-500"
        >
          {/* Inner clipped frame for images and vertical divider line */}
          <div className="relative overflow-hidden rounded-[7px]">
            {/* Base layer: Draft screenshot */}
            <img
              src={draftUrl}
              alt={`${L.draft} ${route}`}
              draggable={false}
              className="block w-full pointer-events-none"
            />

            {/* Clipped overlay layer: Live screenshot on the left of the wipe */}
            <div
              className="pointer-events-none absolute inset-0"
              style={{ clipPath: `inset(0 ${100 - splitPct}% 0 0)` }}
            >
              <img
                src={liveUrl}
                alt={`${L.live} ${route}`}
                draggable={false}
                className="block w-full"
              />
            </div>

            {/* Vertical wipe divider line */}
            <div
              className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-white shadow-[0_0_0_1px_rgba(0,0,0,0.35),0_2px_8px_rgba(0,0,0,0.4)]"
              style={{ left: `${splitPct}%` }}
            />
          </div>

          {/* Sticky Live / Draft chips (stay visible while scrolling long screenshots) */}
          <div className="pointer-events-none absolute inset-0 z-10 py-2">
            <div className="sticky top-2 flex items-center justify-between px-2">
              <span
                className={`rounded-full bg-stone-900/80 px-2 py-0.5 text-[10px] font-semibold text-white shadow-sm backdrop-blur-sm transition-opacity ${
                  splitPct < 14 ? 'opacity-0' : 'opacity-100'
                }`}
              >
                {L.live}
              </span>
              <span
                className={`rounded-full bg-amber-600/90 px-2 py-0.5 text-[10px] font-semibold text-white shadow-sm backdrop-blur-sm transition-opacity ${
                  splitPct > 86 ? 'opacity-0' : 'opacity-100'
                }`}
              >
                {L.draft}
              </span>
            </div>
          </div>

          {/* Sticky wipe drag handle (stays vertically reachable while scrolling long screenshots) */}
          <div
            className="pointer-events-none absolute inset-y-0 z-10 -translate-x-1/2 py-12"
            style={{ left: `${splitPct}%` }}
          >
            <div className="sticky top-1/2 -translate-y-1/2 flex h-9 w-9 items-center justify-center rounded-full border border-stone-300 bg-white text-stone-800 shadow-[0_2px_10px_rgba(0,0,0,0.35)]">
              <ChevronsLeftRight className="h-4 w-4" />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
