import type { ChangeCardDto, EditorSessionDto, VisualDiffPageDto } from '@halley/shared';
import {
  ArrowLeft,
  Camera,
  Check,
  CheckCircle2,
  Eye,
  Loader2,
  MessageSquare,
  Pencil,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api.js';
import {
  processVisualDiffPageClient,
  renderFullDiffClient,
  revokeObjectUrls,
} from '../lib/perceptual-diff-client.js';
import { reportIgnored } from '../lib/retry.js';
import { ImprovedLabel } from '../improvements/ImprovedLabel.js';
import { ProposalThread } from './ProposalThread.js';
import { VisualReview } from './VisualReview.js';

interface Props {
  session: EditorSessionDto;
  isMobile: boolean;
  onBack: () => void;
  onBrowseAndEdit: () => void;
  onRequestChanges: () => void;
  onApproveAndPublish: () => void;
}

/**
 * First screen for a Reviewer opening a submitted Contributor proposal — modeled directly on
 * ArchiveChangesView: shows Desktop/Mobile Before/After visual diffs right away, with immediate
 * Approve & Publish, Request changes, and Browse & edit actions.
 */
export function ProposalReviewView({
  session,
  isMobile,
  onBack,
  onBrowseAndEdit,
  onRequestChanges,
  onApproveAndPublish,
}: Props) {
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>(isMobile ? 'mobile' : 'desktop');
  const [cards, setCards] = useState<ChangeCardDto[]>([]);
  const [targetRoutes, setTargetRoutes] = useState<string[]>([]);
  const [pagesByViewport, setPagesByViewport] = useState<
    Record<'mobile' | 'desktop', Record<string, VisualDiffPageDto>>
  >({ mobile: {}, desktop: {} });
  const [fullPagesByViewport, setFullPagesByViewport] = useState<
    Record<'mobile' | 'desktop', Record<string, VisualDiffPageDto>>
  >({ mobile: {}, desktop: {} });
  const [loadingRoutesByViewport, setLoadingRoutesByViewport] = useState<
    Record<'mobile' | 'desktop', Record<string, boolean>>
  >({ mobile: {}, desktop: {} });
  const [loadingReview, setLoadingReview] = useState(true);
  const [waking, setWaking] = useState(session.status === 'sleeping');
  const [reviewError, setReviewError] = useState(false);
  const [showThread, setShowThread] = useState(true);
  const [threadCount, setThreadCount] = useState(session.proposalCommentCount ?? 0);

  const abortRef = useRef<AbortController | null>(null);
  const generationRef = useRef(0);
  const objectUrlsRef = useRef<string[]>([]);
  const rawUrlsRef = useRef<
    Record<'mobile' | 'desktop', Record<string, { draft?: string; live?: string }>>
  >({ mobile: {}, desktop: {} });

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      revokeObjectUrls(objectUrlsRef.current);
      objectUrlsRef.current = [];
    };
  }, []);

  const fetchRoutesForViewport = (vp: 'mobile' | 'desktop', routes: string[]) => {
    if (routes.length === 0) return;
    const gen = generationRef.current;
    if (!abortRef.current || abortRef.current.signal.aborted) {
      abortRef.current = new AbortController();
    }
    const signal = abortRef.current.signal;

    setLoadingRoutesByViewport((prev) => {
      const nextVp = { ...prev[vp] };
      for (const r of routes) nextVp[r] = true;
      return { ...prev, [vp]: nextVp };
    });

    for (const route of routes) {
      void api
        .getReviewScreenshot(session.id, { route, viewport: vp, signal })
        .then(async ({ page }) => {
          if (generationRef.current !== gen || signal.aborted) return;
          const processed = await processVisualDiffPageClient(page, vp);
          if (generationRef.current !== gen || signal.aborted) {
            revokeObjectUrls(processed.objectUrls);
            return;
          }
          objectUrlsRef.current.push(...processed.objectUrls);
          rawUrlsRef.current[vp][route] = {
            draft: processed.rawDraftUrl,
            live: processed.rawLiveUrl,
          };
          setPagesByViewport((prev) => ({
            ...prev,
            [vp]: { ...prev[vp], [route]: processed.croppedPage },
          }));
          setFullPagesByViewport((prev) => ({
            ...prev,
            [vp]: { ...prev[vp], [route]: processed.fullPage },
          }));
        })
        .catch((err) => {
          if (!(err instanceof DOMException && err.name === 'AbortError')) {
            reportIgnored(err, `proposal review screenshot failed for ${route}`);
          }
        })
        .finally(() => {
          if (generationRef.current !== gen) return;
          setLoadingRoutesByViewport((prev) => ({
            ...prev,
            [vp]: { ...prev[vp], [route]: false },
          }));
        });
    }
  };

  const handleRequestFullDiff = (route: string) => {
    const vp = viewport;
    const existing = fullPagesByViewport[vp][route];
    if (existing?.shots?.[vp]?.diffScreenshotDataUrl) return;
    const raw = rawUrlsRef.current[vp][route];
    if (!raw?.draft || !raw?.live) return;

    const gen = generationRef.current;
    void renderFullDiffClient(raw.draft, raw.live).then((res) => {
      if (!res) return;
      if (generationRef.current !== gen) {
        URL.revokeObjectURL(res.objectUrl);
        return;
      }
      objectUrlsRef.current.push(res.objectUrl);
      setFullPagesByViewport((prev) => {
        const cur = prev[vp][route];
        if (!cur) return prev;
        const curShot = cur.shots?.[vp];
        return {
          ...prev,
          [vp]: {
            ...prev[vp],
            [route]: {
              ...cur,
              shots: {
                ...cur.shots,
                [vp]: {
                  ...(curShot ?? { highlights: cur.highlights }),
                  diffScreenshotDataUrl: res.diffUrl,
                },
              },
            },
          },
        };
      });
    });
  };

  useEffect(() => {
    let active = true;
    generationRef.current += 1;
    setLoadingReview(true);
    setReviewError(false);

    (async () => {
      try {
        if (session.status === 'sleeping') {
          setWaking(true);
          try {
            await api.wakeSession(session.id);
          } catch (err) {
            reportIgnored(err, 'waking sleeping proposal workspace failed');
          }
          if (!active) return;
          setWaking(false);
        }

        const rev = await api.getReview(session.id, false, viewport);
        if (!active) return;
        setCards(rev.cards);
        const resolvedRoutes =
          rev.targetRoutes && rev.targetRoutes.length > 0
            ? rev.targetRoutes
            : [...new Set(rev.cards.map((c) => c.route || '/'))].slice(0, 6);
        setTargetRoutes(resolvedRoutes);
        if (resolvedRoutes.length > 0) {
          fetchRoutesForViewport(viewport, resolvedRoutes);
        }
      } catch (err) {
        reportIgnored(err, 'loading proposal review failed');
        if (active) setReviewError(true);
      } finally {
        if (active) setLoadingReview(false);
      }
    })();

    return () => {
      active = false;
    };
  }, [session.id]);

  const handleSelectViewport = (vp: 'mobile' | 'desktop') => {
    setViewport(vp);
    const missing = targetRoutes.filter(
      (r) => !pagesByViewport[vp][r] && !loadingRoutesByViewport[vp][r],
    );
    if (missing.length > 0) {
      fetchRoutesForViewport(vp, missing);
    }
  };

  const activePagesMap = pagesByViewport[viewport];
  const activeLoadingRoutes = loadingRoutesByViewport[viewport];
  const activeFullPagesMap = fullPagesByViewport[viewport];
  const activePages = targetRoutes
    .map((r) => activePagesMap[r])
    .filter((p): p is VisualDiffPageDto => Boolean(p));
  const anyScreenshotsLoading = Object.values(activeLoadingRoutes).some(Boolean);

  const authorName = session.ownerName || 'Contributor';
  const submittedAt = session.proposalSubmittedAt
    ? new Date(session.proposalSubmittedAt).toLocaleString()
    : null;
  const pageChangeCount = Math.max(session.changedFilesCount, cards.length);
  const canApprove = pageChangeCount > 0;
  const browseLabel = session.canEdit ? 'Browse & edit' : 'Browse draft';

  const meta = [
    `Proposed by ${authorName}`,
    submittedAt,
    `${pageChangeCount} ${pageChangeCount === 1 ? 'page change' : 'page changes'}`,
  ].filter(Boolean);

  return (
    <div className="fixed inset-0 z-[45] flex flex-col bg-[#FAF9F7]">
      <header className="shrink-0 border-b border-[#E7E5E4] bg-white px-3 py-2.5 sm:px-4">
        <div className="flex items-center gap-2 sm:gap-3">
          <button
            type="button"
            onClick={onBack}
            className="rounded-lg p-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-900"
            title="Back to dashboard"
            aria-label="Back to dashboard"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="truncate text-sm font-semibold text-stone-900">{session.title}</h1>
              <span className="shrink-0 rounded-full border border-sky-200 bg-sky-50 px-2 py-0.5 text-[11px] font-medium text-sky-800">
                Pending review
              </span>
              <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                <Check className="h-3 w-3" />
                Checks passed
              </span>
              {/* Renders only in the improved app: a reviewer who opened this from the normal version sees where they are */}
              <ImprovedLabel variant="pill" />
            </div>
            <p className="truncate text-xs text-stone-500">{meta.join(' · ')}</p>
          </div>
          {!isMobile && (
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={onBrowseAndEdit}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-stone-800 hover:bg-stone-50"
              >
                {session.canEdit ? <Pencil className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                {browseLabel}
              </button>
              <button
                type="button"
                onClick={onRequestChanges}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-stone-700 hover:border-amber-300 hover:bg-amber-50 hover:text-amber-900"
              >
                Request changes
              </button>
              <button
                type="button"
                disabled={!canApprove}
                onClick={onApproveAndPublish}
                title={canApprove ? 'Approve and publish to live site' : 'No file changes to publish'}
                className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-40"
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Approve &amp; Publish
              </button>
            </div>
          )}
        </div>

        {isMobile && (
          <div className="mt-2.5 space-y-2">
            <button
              type="button"
              disabled={!canApprove}
              onClick={onApproveAndPublish}
              className="inline-flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-xl bg-stone-900 px-3 py-2 text-sm font-semibold text-white hover:bg-stone-800 disabled:opacity-40"
            >
              <CheckCircle2 className="h-4 w-4" />
              Approve &amp; Publish
            </button>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={onRequestChanges}
                className="inline-flex min-h-[44px] items-center justify-center rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-stone-700"
              >
                Request changes
              </button>
              <button
                type="button"
                onClick={onBrowseAndEdit}
                className="inline-flex min-h-[44px] items-center justify-center gap-1.5 rounded-xl border border-stone-200 bg-white px-3 py-2 text-xs font-semibold text-stone-800"
              >
                {session.canEdit ? <Pencil className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                {browseLabel}
              </button>
            </div>
          </div>
        )}
      </header>

      <main className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-5xl px-4 py-5 space-y-4">
          {/* Review conversation thread (collapsible) */}
          {showThread ? (
            <ProposalThread
              sessionId={session.id}
              refreshKey={`${session.proposalCommentCount ?? 0}:${session.proposalLastComment?.createdAt ?? ''}:${session.lastActiveAt}`}
              isContributorView={false}
              readOnly={session.status === 'published' || session.status === 'merged'}
              onHide={() => setShowThread(false)}
              onCountChange={setThreadCount}
              authorName={authorName}
              emptySubtitle={`Review the visual changes below, approve & publish directly, or click ${browseLabel} to inspect the live preview.`}
            />
          ) : (
            <button
              type="button"
              onClick={() => setShowThread(true)}
              className="inline-flex items-center gap-2 rounded-xl border border-[#E7E5E4] bg-white px-3.5 py-2 text-xs font-medium text-stone-700 hover:bg-stone-50"
            >
              <MessageSquare className="h-3.5 w-3.5 text-stone-500" />
              Show review thread{threadCount > 0 ? ` (${threadCount})` : ''}
            </button>
          )}

          {waking ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-stone-500">
              <Loader2 className="h-4 w-4 animate-spin text-amber-600" />
              Waking preview to render visual diffs…
            </div>
          ) : loadingReview ? (
            <div className="flex items-center justify-center gap-2 py-16 text-sm text-stone-500">
              <Loader2 className="h-4 w-4 animate-spin text-amber-600" />
              Loading what changed…
            </div>
          ) : reviewError ? (
            <div className="mx-auto max-w-md rounded-2xl border border-stone-200 bg-white p-6 text-center">
              <Camera className="mx-auto h-6 w-6 text-stone-400" />
              <h2 className="mt-3 text-sm font-semibold text-stone-900">
                Couldn&apos;t load the before/after screenshots
              </h2>
              <p className="mt-1.5 text-xs leading-relaxed text-stone-500">
                You can still open the full live preview to inspect or edit this proposal, or send feedback right away.
              </p>
              <div className="mt-4 flex justify-center">
                <button
                  type="button"
                  onClick={onBrowseAndEdit}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-stone-800"
                >
                  {session.canEdit ? <Pencil className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  {browseLabel}
                </button>
              </div>
            </div>
          ) : !canApprove ? (
            <div className="mx-auto max-w-md rounded-2xl border border-stone-200 bg-white p-6 text-center">
              <Camera className="mx-auto h-6 w-6 text-stone-400" />
              <h2 className="mt-3 text-sm font-semibold text-stone-900">No page changes in this proposal</h2>
              <p className="mt-1.5 text-xs leading-relaxed text-stone-500">
                All file changes have been reverted. Open {browseLabel} to make updates or request changes from {authorName}.
              </p>
            </div>
          ) : (
            <>
              <p className="text-xs text-stone-500">
                What this proposal changes: <span className="font-medium text-stone-700">Before</span> is the
                current live site, <span className="font-medium text-stone-700">After</span> is {authorName}&apos;s
                proposed edit.
              </p>
              <VisualReview
                cards={cards}
                pages={activePages}
                targetRoutes={targetRoutes}
                loadingRoutes={activeLoadingRoutes}
                fullPagesByRoute={activeFullPagesMap}
                onRequestFullDiff={handleRequestFullDiff}
                isUndoMode={false}
                excludedPaths={{}}
                onRequestScreenshots={() => fetchRoutesForViewport(viewport, targetRoutes)}
                loadingScreenshots={anyScreenshotsLoading}
                screenshotViewport={viewport}
                onSelectScreenshotViewport={handleSelectViewport}
                screenshotsEnabled={true}
              />
            </>
          )}
        </div>
      </main>
    </div>
  );
}
