import type {
  ChangeCardDto,
  EditorSessionDto,
  MergeReviewStateDto,
  PublishProgressPayload,
  VerificationCheckResult,
  VisualDiffPageDto,
} from '@halley/shared';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Loader2,
  Lock,
  RefreshCw,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { RequestHistoryCard } from './EmailReview.js';
import { api } from '../api.js';
import {
  processVisualDiffPageClient,
  renderFullDiffClient,
  revokeObjectUrls,
} from '../lib/perceptual-diff-client.js';
import { isTransientPublishError, resolvePublishedSiteUrl } from '../lib/publish-helpers.js';
import { ConflictCards } from './ConflictCards.js';
import { VisualReview } from './VisualReview.js';
import { useVisualViewport } from '../hooks/useVisualViewport.js';
import { reportIgnored } from '../lib/retry.js';
import { useIntentOnMount } from '../help/use-intent.js';
import { ErrorCard } from '../help/error-card/ErrorCard.js';
import { useHelp } from '../help/HelpProvider.js';
import { getRecorder } from '../help/instance.js';
import type { FrozenCase } from '@halley/shared';

interface Props {
  session: EditorSessionDto;
  mode?: 'publish' | 'propose';
  persona?: 'non-technical' | 'developer';
  currentRoute?: string;
  publishProgress: PublishProgressPayload | null;
  onClose: () => void;
  onAskHalleyToFix: (summary: string, logs?: string) => Promise<void>;
  onStartNewEdit: () => void;
  onChangedFilesUpdated: () => Promise<void>;
  onSubmittedProposal?: (session: EditorSessionDto) => void;
}

// A step's detail shows only while that step is running; the last step never runs (reaching it
// is "published"), so it has none.
const STEPS: Array<{ key: string; label: string; detail?: string }> = [
  {
    key: 'rebasing',
    label: 'Updating with latest live site',
    detail: 'Making sure your draft includes any recent updates to the live site.',
  },
  {
    key: 'verifying',
    label: 'Checking links & pages',
    detail: "Checking every page's links, images, and search details.",
  },
  {
    key: 'waiting_ci',
    label: 'Running final checks',
    detail: 'Completing final automated checks before updating the live site.',
  },
  {
    key: 'deploying_pages',
    label: 'Publishing to your website (~1 min)',
    detail: 'Updating your live site so visitors see your changes.',
  },
  {
    key: 'published',
    label: 'Live on your website',
  },
];

const PROPOSE_STEPS: Array<{ key: string; label: string; detail?: string }> = [
  {
    key: 'syncing',
    label: 'Updating with latest live site',
    detail: 'Making sure your proposal includes any recent updates to the live site.',
  },
  {
    key: 'verifying',
    label: 'Checking links & pages',
    detail: "Checking every page's links, images, and search details.",
  },
  {
    key: 'sending',
    label: 'Sending proposal for review',
    detail: 'Locking your preview so editors see a stable version to review.',
  },
];

/**
 * A route's screenshots. The server answers 503 while the preview of a draft that was asleep is still
 * starting (normal when this window opens from an email link) or all browsers are busy: ask again for a while.
 */
async function screenshotWhenReady(sessionId: string, route: string, viewport: 'mobile' | 'desktop', signal: AbortSignal) {
  const giveUpAt = Date.now() + 90_000;
  for (;;) {
    try {
      return await api.getReviewScreenshot(sessionId, { route, viewport, signal });
    } catch (err) {
      if ((err as { status?: number }).status !== 503 || signal.aborted || Date.now() > giveUpAt) throw err;
    }
    await new Promise((resolve) => window.setTimeout(resolve, 2_500));
    signal.throwIfAborted();
  }
}

export function PublishModal({
  session,
  mode = 'publish',
  persona = 'non-technical',
  currentRoute,
  publishProgress,
  onClose,
  onAskHalleyToFix,
  onStartNewEdit,
  onChangedFilesUpdated,
  onSubmittedProposal,
}: Props) {
  useIntentOnMount(mode === 'propose' ? 'proposal.open' : 'publish.open');
  const isProposeMode = mode === 'propose';
  const isResubmit = isProposeMode && session.proposalStatus === 'changes_requested';
  const isPhone = typeof window !== 'undefined' && window.matchMedia('(max-width: 639px)').matches;
  const [title, setTitle] = useState(session.title);
  const [titleDirty, setTitleDirty] = useState(false);
  const [proposalNote, setProposalNote] = useState(session.proposalNote ?? '');
  const [proposePhase, setProposePhase] = useState<
    'idle' | 'syncing' | 'verifying' | 'sending' | 'failed' | 'sent'
  >('idle');
  const [proposeError, setProposeError] = useState<string | null>(null);
  const [proposeChecks, setProposeChecks] = useState<VerificationCheckResult[]>([]);
  const [cards, setCards] = useState<ChangeCardDto[]>([]);
  const [targetRoutes, setTargetRoutes] = useState<string[]>([]);
  const [activeViewport, setActiveViewport] = useState<'mobile' | 'desktop'>(
    isPhone ? 'mobile' : 'desktop',
  );
  const [pagesByViewport, setPagesByViewport] = useState<
    Record<'mobile' | 'desktop', Record<string, VisualDiffPageDto>>
  >({ mobile: {}, desktop: {} });
  const [fullPagesByViewport, setFullPagesByViewport] = useState<
    Record<'mobile' | 'desktop', Record<string, VisualDiffPageDto>>
  >({ mobile: {}, desktop: {} });
  const [loadingRoutesByViewport, setLoadingRoutesByViewport] = useState<
    Record<'mobile' | 'desktop', Record<string, boolean>>
  >({ mobile: {}, desktop: {} });
  /** Pages whose screenshots did not arrive: the review offers "Try again" in their place. */
  const [failedRoutesByViewport, setFailedRoutesByViewport] = useState<
    Record<'mobile' | 'desktop', Record<string, boolean>>
  >({ mobile: {}, desktop: {} });
  const [mergeReview, setMergeReview] = useState<MergeReviewStateDto | null>(null);
  const [excludedPaths, setExcludedPaths] = useState<Record<string, boolean>>({});
  const [loadingChanges, setLoadingChanges] = useState(true);
  const [showDetails, setShowDetails] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  /** Publishing didn't start (Halley's server answered with a fault, or not at all): the calm card in this window. */
  const [startFailed, setStartFailed] = useState<{ frozen: FrozenCase | null } | null>(null);
  const help = useHelp();
  const [retryingDeploy, setRetryingDeploy] = useState(false);
  const [publishElapsedSec, setPublishElapsedSec] = useState(0);
  const abortRef = useRef<AbortController | null>(null);
  const generationRef = useRef(0);
  const objectUrlsRef = useRef<string[]>([]);
  const rawUrlsRef = useRef<
    Record<'mobile' | 'desktop', Record<string, { draft?: string; live?: string }>>
  >({ mobile: {}, desktop: {} });

  // Escape closes, like the X button (a lightbox on top handles its own Escape first).
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    if (!titleDirty) {
      setTitle(session.title);
    }
  }, [session.title, titleDirty]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      revokeObjectUrls(objectUrlsRef.current);
      objectUrlsRef.current = [];
    };
  }, []);

  const state = publishProgress?.state ?? session.publishState;
  const prUrl = publishProgress?.prUrl ?? session.prUrl;
  const deployUrl = publishProgress?.deployUrl ?? null;
  const errorMsg = publishProgress?.error ?? session.publishError;
  const checks: VerificationCheckResult[] = publishProgress?.checks ?? [];
  const isUndoMode = session.kind === 'revert';

  const resetScreenshotCache = () => {
    generationRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    revokeObjectUrls(objectUrlsRef.current);
    objectUrlsRef.current = [];
    rawUrlsRef.current = { mobile: {}, desktop: {} };
    setPagesByViewport({ mobile: {}, desktop: {} });
    setFullPagesByViewport({ mobile: {}, desktop: {} });
    setLoadingRoutesByViewport({ mobile: {}, desktop: {} });
    setFailedRoutesByViewport({ mobile: {}, desktop: {} });
  };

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
    setFailedRoutesByViewport((prev) => {
      const nextVp = { ...prev[vp] };
      for (const r of routes) delete nextVp[r];
      return { ...prev, [vp]: nextVp };
    });

    for (const route of routes) {
      void screenshotWhenReady(session.id, route, vp, signal)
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
          // Aborts (window closed, or publishing started) are expected: not reported as failures.
          if (!(err instanceof DOMException && err.name === 'AbortError')) {
            reportIgnored(err, `screenshot diff failed for ${route}`);
          }
          // Either way this page has no screenshots: its place in the review says so, with
          // "Try again" (unless the review was reloaded meanwhile and no longer wants them).
          if (generationRef.current !== gen) return;
          setFailedRoutesByViewport((prev) => ({
            ...prev,
            [vp]: { ...prev[vp], [route]: true },
          }));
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
    const vp = activeViewport;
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

  const loadReview = async (opts?: { invalidateScreenshots?: boolean }) => {
    try {
      const rev = await api.getReview(session.id, false, activeViewport, currentRoute);
      setCards(rev.cards);
      if (rev.mergeReview) setMergeReview(rev.mergeReview);
      const resolvedRoutes =
        rev.targetRoutes && rev.targetRoutes.length > 0
          ? rev.targetRoutes
          : [
              ...new Set([
                ...rev.cards.map((c) => c.route || '/'),
                ...(rev.cards.length === 0 ? [currentRoute || '/'] : []),
              ]),
            ].slice(0, 4);
      setTargetRoutes(resolvedRoutes);
      if (opts?.invalidateScreenshots) {
        resetScreenshotCache();
      }
      return { rev, routes: resolvedRoutes };
    } catch (err) {
      console.warn('[halley] loading publish review failed', err);
      return null;
    } finally {
      setLoadingChanges(false);
    }
  };

  // An Undo draft applies its revert in the background after opening: wait for it, then load
  const waitingForRevert = isUndoMode && Boolean(session.revertPending);
  useEffect(() => {
    let active = true;
    setLoadingChanges(true);
    if (waitingForRevert) return;
    (async () => {
      // Virtual $0 preflight: silently applies clean non-overlapping upstream merges without
      // spending AI tokens or writing conflict markers on disk before the user clicks Publish.
      if (session.canEdit && session.kind !== 'revert') {
        try {
          const syncRes = await api.syncSession(session.id, {
            kind: 'publish',
            autoApplyCleanOnly: true,
          });
          if (active && syncRes.review) {
            setMergeReview(syncRes.review);
            if (!syncRes.review.alreadyUpToDate) {
              void onChangedFilesUpdated();
            }
          }
        } catch (err) {
          // Non-fatal in offline/dev mode: the merge review is optional.
          reportIgnored(err, 'publish pre-sync review unavailable');
        }
      }
      if (!active) return;
      const loaded = await loadReview();
      // Auto-load cropped screenshots progressively on both mobile and desktop
      if (active && loaded && loaded.routes.length > 0) {
        fetchRoutesForViewport(isPhone ? 'mobile' : 'desktop', loaded.routes);
      }
    })();
    return () => {
      active = false;
    };
  }, [session.id, waitingForRevert]);

  useEffect(() => {
    if (state === 'failed_conflict') {
      void loadReview({ invalidateScreenshots: true }).then((loaded) => {
        if (loaded && loaded.routes.length > 0) {
          fetchRoutesForViewport(activeViewport, loaded.routes);
        }
      });
    }
  }, [state]);

  const includedCards = cards.filter((c) => !excludedPaths[c.path]);
  const hasExcludedFiles = isUndoMode && Object.values(excludedPaths).some(Boolean);
  const fileListSummary = `Updated ${includedCards.length} file${includedCards.length === 1 ? '' : 's'}: ${includedCards
    .slice(0, 4)
    .map((c) => (c.grouped ? c.title : c.path === '.halley.json' ? 'editor settings' : c.path).replace(/^src\/pages\//, '').replace(/^public\//, ''))
    .join(', ')}${includedCards.length > 4 ? ` and ${includedCards.length - 4} more` : ''}.`;
  // Shown under the title. The file list is not: "What changed" right below lists the same
  // changes in plain words. It is still what gets sent as the publish summary.
  const summaryNote =
    includedCards.length === 0
      ? 'No changes selected yet.'
      : isUndoMode && !hasExcludedFiles && session.revertReason
        ? `Undo publication: ${session.revertReason}`
        : null;
  const plainSummary = summaryNote ?? fileListSummary;

  const hasPendingChoices = mergeReview?.status === 'needs_choices';

  useEffect(() => {
    if (state !== 'idle') {
      setSubmitting(false);
    }
  }, [state]);

  const handleSubmitProposal = async () => {
    abortRef.current?.abort();
    setProposeError(null);
    setProposeChecks([]);
    setProposePhase('syncing');
    try {
      // 1. Sync with live site (same virtual $0 preflight as Publish)
      if (session.kind !== 'revert') {
        try {
          const syncRes = await api.syncSession(session.id, {
            kind: 'publish',
            autoApplyCleanOnly: true,
          });
          if (syncRes.review) {
            setMergeReview(syncRes.review);
            if (!syncRes.review.alreadyUpToDate) {
              void onChangedFilesUpdated();
            }
            if (syncRes.review.status === 'needs_choices') {
              setProposePhase('idle');
              return;
            }
          }
        } catch (err) {
          reportIgnored(err, 'propose pre-sync review unavailable');
        }
      }

      // 2. Run the exact same verification checks as Publish (Astro check, build, SEO/links)
      setProposePhase('verifying');
      const verifyRes = await api.runVerify(session.id);
      if (!verifyRes.allPassed) {
        setProposeChecks(verifyRes.results ?? []);
        const firstFailed = (verifyRes.results ?? []).find((r) => !r.passed);
        setProposeError(
          firstFailed
            ? `${firstFailed.name} found an issue. Fix it first so editors receive a clean, ready-to-publish proposal.`
            : 'A page check found an issue. Fix it first so editors receive a clean, ready-to-publish proposal.',
        );
        setProposePhase('failed');
        return;
      }

      // 3. Submit proposal for review (locks draft for Contributor)
      setProposePhase('sending');
      const { session: updated } = await api.submitProposal(session.id, {
        title: title.trim() || session.title,
        note: proposalNote.trim() || undefined,
      });
      setProposePhase('sent');
      onSubmittedProposal?.(updated);
      onClose();
    } catch (err) {
      setProposeError(
        err instanceof Error
          ? err.message
          : "Couldn't send your proposal for review. Try again.",
      );
      setProposePhase('failed');
    }
  };

  const handlePublish = async () => {
    if (isProposeMode) {
      await handleSubmitProposal();
      return;
    }
    abortRef.current?.abort();
    setSubmitting(true);
    try {
      let publishTitle = title.trim() || session.title;
      const toExclude = isUndoMode
        ? Object.entries(excludedPaths)
            .filter(([, excluded]) => excluded)
            .map(([p]) => p)
        : [];
      if (toExclude.length > 0 && !titleDirty && publishTitle.startsWith('Undo: ')) {
        const base = publishTitle.slice('Undo: '.length).trim() || 'Website update';
        publishTitle = session.parentSessionId ? `Continued: ${base}` : `Adjusted: ${base}`;
      }
      await api.publish(session.id, publishTitle, plainSummary, {
        excludePaths: toExclude.length > 0 ? toExclude : undefined,
        background: true,
      });
      setStartFailed(null);
      // Safety fallback if WS publish_state is delayed or state started non-idle
      setTimeout(() => setSubmitting(false), 3_000);
    } catch (err) {
      setSubmitting(false);
      // Every error is a doorway: the publish window itself says so, with Help one tap away (fix round 1).
      // The failed request already froze a case on this device; its code is the one Help uses.
      console.warn('[halley] publish did not start', err);
      setStartFailed({ frozen: getRecorder().latestFrozenCase(10_000) });
    }
  };

  const handleRevertFile = async (filePath: string) => {
    await api.revertFile(session.id, filePath);
    const loaded = await loadReview({ invalidateScreenshots: true });
    await onChangedFilesUpdated();
    if (loaded && loaded.routes.length > 0) {
      fetchRoutesForViewport(activeViewport, loaded.routes);
    }
  };

  const handleSelectViewport = (vp: 'mobile' | 'desktop') => {
    setActiveViewport(vp);
    const missing = targetRoutes.filter(
      (r) => !pagesByViewport[vp][r] && !loadingRoutesByViewport[vp][r],
    );
    if (missing.length > 0) {
      fetchRoutesForViewport(vp, missing);
    }
  };

  const handleRetryDeploy = async () => {
    setRetryingDeploy(true);
    try {
      await api.retryDeploy(session.id);
      await onChangedFilesUpdated();
    } finally {
      setRetryingDeploy(false);
    }
  };

  const isDeployingPages = !isProposeMode && state === 'deploying_pages';
  const isInFlight = isProposeMode
    ? proposePhase === 'syncing' || proposePhase === 'verifying' || proposePhase === 'sending'
    : submitting ||
      retryingDeploy ||
      ['verifying', 'rebasing', 'resolving_conflicts', 'pushing_pr', 'waiting_ci', 'deploying_pages'].includes(
        state,
      );
  const isDeployFailed =
    !isProposeMode &&
    (state === 'failed_deploy' ||
      (state === 'failed_ci' && (session.status === 'merged' || Boolean(session.mergedSha))));
  const isFailed = isProposeMode
    ? proposePhase === 'failed'
    : !isDeployFailed && ['failed_checks', 'failed_conflict', 'failed_ci'].includes(state);
  const isPublished = !isProposeMode && state === 'published';
  const activeChecks = isProposeMode ? proposeChecks : checks;
  const activeErrorMsg = isProposeMode ? proposeError : errorMsg;
  const activeSteps = isProposeMode ? PROPOSE_STEPS : STEPS;

  useEffect(() => {
    if (!isInFlight) {
      setPublishElapsedSec(0);
      return;
    }
    const started = Date.now();
    const timer = setInterval(() => {
      setPublishElapsedSec(Math.floor((Date.now() - started) / 1000));
    }, 1000);
    return () => clearInterval(timer);
  }, [isInFlight]);

  const activeStepIdx = (() => {
    if (isProposeMode) {
      if (proposePhase === 'syncing') return 0;
      if (proposePhase === 'verifying') return 1;
      if (proposePhase === 'sending') return 2;
      return -1;
    }
    if (state === 'rebasing' || state === 'resolving_conflicts') return 0;
    if (state === 'verifying') return 1;
    if (state === 'pushing_pr' || state === 'waiting_ci') return 2;
    if (state === 'deploying_pages') return 3;
    if (state === 'published') return 4;
    return -1;
  })();

  const changes = includedCards;
  const liveSiteUrl = publishProgress?.liveSiteUrl ?? session.liveSiteUrl ?? null;
  const changedCardRoutes = changes.map((c) => c.route).filter((r): r is string => Boolean(r));
  const publishedSiteUrl = resolvePublishedSiteUrl(
    liveSiteUrl,
    changedCardRoutes.length > 0 ? changedCardRoutes : targetRoutes,
  );
  const isTransientFailure = !isProposeMode && isTransientPublishError(publishProgress?.retryable, errorMsg);
  const activePagesMap = pagesByViewport[activeViewport];
  const activeLoadingRoutes = loadingRoutesByViewport[activeViewport];
  const activeFullPagesMap = fullPagesByViewport[activeViewport];
  const activePages = targetRoutes
    .map((r) => activePagesMap[r])
    .filter((p): p is VisualDiffPageDto => Boolean(p));
  // A failure card (a publish or proposal that failed, or one that could not start) carries its own
  // "try again": a second publish button in the footer would only repeat it.
  const retryIsInCard = isFailed || (startFailed !== null && !isProposeMode);
  const vv = useVisualViewport();
  const progressPct = isPublished
    ? 100
    : Math.min(95, Math.max(12, Math.round(((Math.max(0, activeStepIdx) + 0.5) / activeSteps.length) * 100)));

  return (
    <div
      style={vv.offsetBottom > 0 ? { top: `${vv.offsetTop}px`, height: `${vv.height}px` } : undefined}
      className="fixed inset-x-0 top-0 bottom-0 z-50 flex items-center justify-center bg-stone-950/35 sm:p-4 backdrop-blur-[2px]"
    >
      <div className="flex h-full w-full flex-col bg-white sm:h-auto sm:max-h-[92vh] sm:max-w-3xl sm:rounded-2xl sm:border sm:border-[#E7E5E4] sm:shadow-xl">
        <div
          className="flex shrink-0 items-center justify-between border-b border-stone-100 px-4 py-3 sm:px-6 sm:py-4"
          style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}
        >
          <div className="min-w-0 pr-3">
            <h2 className="text-base font-semibold text-stone-900">
              {isProposeMode
                ? isUndoMode
                  ? 'Review & send undo proposal'
                  : isResubmit
                    ? 'Review & resubmit proposal'
                    : 'Review & send proposal'
                : isPublished
                  ? 'Published to live site'
                  : isDeployFailed
                    ? 'Waiting for your website to update'
                    : isUndoMode
                      ? 'Review & undo publication'
                      : 'Review & publish changes'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-stone-400 hover:bg-stone-100 hover:text-stone-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-4 py-4 space-y-5 sm:max-h-[78vh] sm:px-6 sm:py-5">
          {!isInFlight && !isPublished && !isDeployFailed && <RequestHistoryCard sessionId={session.id} />}
          {!isInFlight && !isPublished && !isDeployFailed && (
            <>
              <div>
                <label
                  htmlFor="publish-modal-title"
                  className="block text-xs font-medium text-stone-700 mb-1.5"
                >
                  {isProposeMode ? 'Proposal title' : 'Update title'}
                </label>
                <input
                  id="publish-modal-title"
                  type="text"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    setTitleDirty(true);
                  }}
                  className="w-full rounded-xl border border-stone-300 bg-[#FAF9F7] px-3.5 py-2 text-sm text-stone-900 outline-none focus:border-amber-600 focus:bg-white"
                />
                {summaryNote && <p className="mt-2 text-xs text-stone-500">{summaryNote}</p>}
                {isUndoMode && (
                  <p className="mt-1.5 text-[11px] text-stone-500">
                    Want to undo only part of a page? Close this window and tell Halley in the chat
                    what to keep.
                  </p>
                )}
              </div>

              {mergeReview &&
                (mergeReview.status === 'needs_choices' ||
                  mergeReview.status === 'ready_for_review' ||
                  mergeReview.records.length > 0) && (
                  <ConflictCards
                    sessionId={session.id}
                    review={mergeReview}
                    persona={persona}
                    onUpdated={(next) => {
                      setMergeReview(next);
                      void onChangedFilesUpdated();
                      void loadReview({ invalidateScreenshots: true }).then((loaded) => {
                        if (loaded && loaded.routes.length > 0) {
                          fetchRoutesForViewport(activeViewport, loaded.routes);
                        }
                      });
                    }}
                    onUndone={() => {
                      setMergeReview(null);
                      void onChangedFilesUpdated();
                      void loadReview({ invalidateScreenshots: true }).then((loaded) => {
                        if (loaded && loaded.routes.length > 0) {
                          fetchRoutesForViewport(activeViewport, loaded.routes);
                        }
                      });
                    }}
                    onDismissed={() => {
                      setMergeReview(null);
                    }}
                  />
                )}

              {loadingChanges ? (
                <p className="flex items-center gap-2 text-xs text-stone-500">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />{' '}
                  {waitingForRevert
                    ? 'Preparing the undo (this can take a minute)…'
                    : 'Loading your changes…'}
                </p>
              ) : (
                <VisualReview
                  cards={cards}
                  pages={activePages}
                  targetRoutes={targetRoutes}
                  loadingRoutes={activeLoadingRoutes}
                  failedRoutes={failedRoutesByViewport[activeViewport]}
                  onRetryRoute={(route) => fetchRoutesForViewport(activeViewport, [route])}
                  fullPagesByRoute={activeFullPagesMap}
                  onRequestFullDiff={handleRequestFullDiff}
                  isUndoMode={isProposeMode ? false : isUndoMode}
                  defaultShowTechnical={persona === 'developer'}
                  excludedPaths={isProposeMode ? {} : excludedPaths}
                  onToggleInclude={
                    isProposeMode
                      ? undefined
                      : (filePath, inc) =>
                          setExcludedPaths((prev) => ({ ...prev, [filePath]: !inc }))
                  }
                  onRevertFile={(filePath) => void handleRevertFile(filePath)}
                  screenshotViewport={activeViewport}
                  onSelectScreenshotViewport={handleSelectViewport}
                />
              )}

              {isProposeMode && (
                <>
                  <div>
                    <label
                      htmlFor="proposal-reviewer-note"
                      className="block text-xs font-medium text-stone-700 mb-1.5"
                    >
                      Note for reviewers <span className="font-normal text-stone-500">(optional)</span>
                    </label>
                    <textarea
                      id="proposal-reviewer-note"
                      rows={2}
                      value={proposalNote}
                      onChange={(e) => setProposalNote(e.target.value)}
                      placeholder="Add context for the editor reviewing your changes…"
                      className="w-full rounded-xl border border-stone-300 bg-white px-3.5 py-2.5 text-sm text-stone-900 outline-none focus:border-amber-600"
                    />
                  </div>
                  <p className="border-l-2 border-stone-300 pl-3 text-xs leading-relaxed text-stone-600">
                    Your changes won&apos;t go live until an editor approves and publishes them. Your
                    draft is paused while under review, and you can withdraw it anytime to keep editing.
                  </p>
                </>
              )}
            </>
          )}

          {(isInFlight || isPublished) && (
            <div className="space-y-4">
              {/* Progress summary & always-visible checklist */}
              <div className="rounded-xl border border-stone-200 bg-[#FAF9F7] p-4 space-y-4">
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-stone-900 truncate">
                        {title.trim() || (isUndoMode ? 'Undo publication' : 'Site update')}
                      </p>
                      {summaryNote && <p className="mt-0.5 text-xs text-stone-500">{summaryNote}</p>}
                    </div>
                    {!isPublished && (
                      <span className="shrink-0 rounded-full border border-stone-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-stone-600 tabular-nums">
                        Step {Math.max(1, activeStepIdx + 1)}/{activeSteps.length} · {publishElapsedSec}s
                      </span>
                    )}
                  </div>

                  <div
                    role="progressbar"
                    aria-valuenow={progressPct}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    className="h-1.5 w-full overflow-hidden rounded-full bg-stone-200"
                  >
                    <div
                      className={`h-full rounded-full transition-all duration-500 ${
                        isPublished ? 'bg-emerald-600' : 'bg-amber-600'
                      }`}
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>

                {/* Full step checklist (always shown on both mobile & desktop) */}
                <div className="space-y-3 border-t border-stone-200/80 pt-3.5">
                  {activeSteps.map((step, idx) => {
                    const done = isPublished || idx < activeStepIdx;
                    const active = !isPublished && idx === activeStepIdx;
                    return (
                      <div key={step.key} className="flex items-start gap-3 text-sm">
                        <div className="mt-0.5 shrink-0">
                          {done ? (
                            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                          ) : active ? (
                            <Loader2 className="h-4 w-4 animate-spin text-amber-600" />
                          ) : (
                            <div className="h-4 w-4 rounded-full border border-stone-300 bg-white" />
                          )}
                        </div>
                        <div className="min-w-0">
                          <span className={done || active ? 'font-medium text-stone-900' : 'text-stone-500'}>
                            {step.label}
                          </span>
                          {active && (
                            <p className="mt-0.5 text-xs text-stone-500">
                              {!isProposeMode && step.key === 'verifying' && publishProgress?.queueMessage
                                ? publishProgress.queueMessage
                                : (!isProposeMode && publishProgress?.stepNote) || step.detail}
                            </p>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>

                {isPublished ? (
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-900">
                    <div className="flex items-center gap-2">
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-600" />
                      <span>Your changes are now live on the website.</span>
                    </div>
                    {publishedSiteUrl && (
                      <a
                        href={publishedSiteUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex shrink-0 items-center gap-1 font-semibold text-emerald-800 underline decoration-emerald-400 underline-offset-2 hover:text-emerald-950"
                      >
                        Visit website
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                ) : (
                  <p className="text-[11px] leading-relaxed text-stone-500">
                    {isProposeMode
                      ? 'Usually takes about a minute. Every page and link is checked before your proposal is sent.'
                      : 'Usually takes 1–2 minutes. Every page and link is checked before updating the live site.'}
                  </p>
                )}
              </div>

              {/* Summary of changes going live (or, for a proposal, going to an editor) */}
              {changes.length > 0 && (
                <div>
                  <h4 className="mb-2 text-xs font-semibold uppercase tracking-wider text-stone-500">
                    {isPublished
                      ? `Published changes (${changes.length})`
                      : isProposeMode
                        ? `Changes being sent (${changes.length})`
                        : `Changes being published (${changes.length})`}
                  </h4>
                  <div className="divide-y divide-stone-200 rounded-xl border border-stone-200 bg-white">
                    {changes.map((card) => (
                      <div key={card.id} className="px-3.5 py-2.5 text-xs">
                        <p className="font-semibold text-stone-900">{card.title}</p>
                        <p className="mt-0.5 text-[11px] text-stone-500">{card.summary}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {isDeployFailed && (
            <div className="rounded-xl border border-amber-200 bg-[#FFFDF7] p-4 space-y-3">
              <div className="flex items-start gap-2.5 text-sm text-amber-950">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" />
                <div>
                  <p className="font-semibold">Waiting for your website to update</p>
                  <p className="mt-1 text-xs text-stone-600">
                    Your changes are saved. Halley is confirming they appear on your live site.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-amber-200/60 pt-2.5">
                <details className="text-xs text-stone-600">
                  <summary className="cursor-pointer font-medium text-stone-500 hover:text-stone-800">
                    Update details
                  </summary>
                  <div className="mt-2 space-y-1.5 rounded-lg bg-amber-50/80 px-3 py-2 text-[11px] text-stone-600">
                    {errorMsg && <p>{errorMsg}</p>}
                    {(deployUrl || prUrl) && (
                      <a
                        href={deployUrl || prUrl || '#'}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 font-medium text-stone-800 underline underline-offset-2 hover:text-stone-950"
                      >
                        View on GitHub
                        <ExternalLink className="h-3 w-3" />
                      </a>
                    )}
                  </div>
                </details>
                <button
                  type="button"
                  disabled={retryingDeploy}
                  onClick={() => void handleRetryDeploy()}
                  className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg border border-stone-300 bg-white px-3.5 py-1.5 text-xs font-semibold text-stone-800 shadow-2xs hover:bg-stone-50 disabled:opacity-40"
                >
                  <RefreshCw className={`h-3.5 w-3.5 ${retryingDeploy ? 'animate-spin' : ''}`} />
                  {retryingDeploy ? 'Checking…' : 'Check again'}
                </button>
              </div>
            </div>
          )}

          {isFailed && (
            <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 p-4 space-y-3">
              <div className="flex items-start gap-2.5 text-sm text-amber-950">
                <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5 text-amber-700" />
                <div>
                  <p className="font-semibold">
                    {isProposeMode
                      ? "Couldn't send for review just yet"
                      : isTransientFailure
                        ? "Couldn't publish right now"
                        : "Couldn't publish just yet"}
                  </p>
                  <p className="mt-1 text-xs text-amber-900">
                    {activeErrorMsg ||
                      (isProposeMode
                        ? 'A page check found an issue. Fix it first so editors receive a clean, ready-to-publish proposal.'
                        : isTransientFailure
                          ? 'Your edits are safe — please try publishing again in a moment.'
                          : "That didn't work. Your changes are still in your draft. Choose Get help to look into it.")}
                  </p>
                </div>
              </div>

              {activeChecks.filter((c) => !c.passed).length > 0 && (
                <div className="space-y-2">
                  {activeChecks
                    .filter((c) => !c.passed)
                    .map((c) => (
                      <div key={c.name} className="rounded-lg border border-amber-200 bg-white p-2.5 text-xs">
                        <p className="font-semibold text-stone-800">{c.name}</p>
                        <pre className="mt-1 max-h-32 overflow-auto whitespace-pre-wrap font-mono text-[11px] text-stone-600">
                          {c.output}
                        </pre>
                      </div>
                    ))}
                </div>
              )}

              <div className="flex flex-wrap items-center gap-2">
                {!isProposeMode && state === 'failed_conflict' ? (
                  hasPendingChoices ? (
                    <p className="text-xs font-medium text-amber-950">
                      Resolve the overlapping changes above, then try publishing again.
                    </p>
                  ) : (
                    <button
                      type="button"
                      disabled={isInFlight || changes.length === 0}
                      onClick={() => void handlePublish()}
                      data-help-id="publish-confirm"
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-stone-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-40"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${isInFlight ? 'animate-spin' : ''}`} />
                      Try publishing again
                    </button>
                  )
                ) : isTransientFailure ? (
                  <>
                    <button
                      type="button"
                      disabled={isInFlight || changes.length === 0 || hasPendingChoices}
                      onClick={() => void handlePublish()}
                      data-help-id="publish-confirm"
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-stone-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-stone-800 disabled:opacity-40"
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${isInFlight ? 'animate-spin' : ''}`} />
                      Try publishing again
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        const logs =
                          publishProgress?.ciLogs ||
                          activeChecks
                            .filter((c) => !c.passed)
                            .map((c) => `${c.name}:\n${c.output}`)
                            .join('\n\n');
                        await onAskHalleyToFix(activeErrorMsg || 'Publish checks failed', logs);
                        onClose();
                      }}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-amber-300 bg-white px-3.5 py-2 text-xs font-semibold text-amber-950 hover:bg-amber-100/60"
                    >
                      Ask Halley to fix it
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      onClick={async () => {
                        const logs =
                          (!isProposeMode && publishProgress?.ciLogs) ||
                          activeChecks
                            .filter((c) => !c.passed)
                            .map((c) => `${c.name}:\n${c.output}`)
                            .join('\n\n');
                        await onAskHalleyToFix(
                          activeErrorMsg ||
                            (isProposeMode ? 'Proposal checks failed' : 'Publish checks failed'),
                          logs,
                        );
                        onClose();
                      }}
                      className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-stone-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-stone-800"
                    >
                      Ask Halley to fix it
                    </button>
                    <button
                      type="button"
                      disabled={isInFlight || changes.length === 0 || hasPendingChoices}
                      onClick={() => void handlePublish()}
                      data-help-id="publish-confirm"
                      className={`inline-flex min-h-[40px] items-center gap-1.5 rounded-lg bg-white px-3.5 py-2 text-xs font-semibold disabled:opacity-40 ${
                        isProposeMode
                          ? 'border border-[#E7E5E4] text-stone-700 hover:bg-stone-50'
                          : 'border border-amber-300 text-amber-950 hover:bg-amber-100/60'
                      }`}
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${isInFlight ? 'animate-spin' : ''}`} />
                      {isProposeMode ? 'Try again' : 'Try publishing again'}
                    </button>
                  </>
                )}
                {/* The card's own words point at Get help, so it is here, one tap away. It carries the
                    error card's id, so Help's replay reads the tap as its own step, not the person's. */}
                {!isProposeMode && (
                  <button
                    type="button"
                    data-help-id="error-card.get-help"
                    onClick={() => help.open({ source: 'error_card', situation: 'publish_failed' })}
                    className="inline-flex min-h-[40px] items-center gap-1.5 rounded-lg border border-[#CFE0D5] bg-[#F3F8F5] px-3.5 py-2 text-xs font-semibold text-[#2F5D4A] hover:bg-[#E3EEE7]"
                  >
                    Get help
                  </button>
                )}
              </div>
            </div>
          )}

          {prUrl && !isProposeMode && (
            <div className="text-xs text-stone-500">
              <button
                type="button"
                onClick={() => setShowDetails(!showDetails)}
                className="underline hover:text-stone-800"
              >
                {showDetails ? 'Hide update details' : 'Update details'}
              </button>
              {showDetails && (
                <div className="mt-2 flex flex-wrap items-center gap-2 rounded-lg border border-stone-200 bg-stone-50 px-3 py-2">
                  {persona === 'developer' && (
                    <>
                      <span className="truncate">Branch: {session.workingBranch}</span>
                      <span>·</span>
                    </>
                  )}
                  <a
                    href={prUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-medium text-amber-800 hover:underline"
                  >
                    View on GitHub <ExternalLink className="h-3 w-3" />
                  </a>
                </div>
              )}
            </div>
          )}
        </div>

        {startFailed && !isProposeMode && (
          <div className="shrink-0 border-t border-stone-100 bg-white px-4 py-3 sm:px-6" data-testid="publish-start-failed">
            <ErrorCard
              code={startFailed.frozen?.code ?? null}
              safety="server_kept"
              what="Publishing didn't finish. Your changes are still in your draft."
              onTryAgain={() => handlePublish()}
              onGetHelp={() => help.open({ source: 'error_card', frozen: startFailed.frozen, code: startFailed.frozen?.code ?? null, situation: 'publish_failed' })}
              onCarryOn={() => setStartFailed(null)}
              testId="publish-error-card"
            />
          </div>
        )}
        <div
          className="flex shrink-0 items-center justify-end gap-2.5 border-t border-stone-100 bg-white px-4 py-3 sm:px-6 sm:py-4"
          style={{
            paddingBottom: vv.offsetBottom > 0 ? '0.75rem' : 'max(0.75rem, env(safe-area-inset-bottom))',
          }}
        >
          {isPublished ? (
            <button
              type="button"
              onClick={onStartNewEdit}
              className="min-h-[42px] rounded-xl bg-stone-900 px-4 py-2 text-sm font-semibold text-white hover:bg-stone-800"
            >
              Start new edit
            </button>
          ) : isDeployingPages ? (
            <>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[42px] rounded-xl px-4 py-2 text-sm font-medium text-stone-600 hover:bg-stone-100"
              >
                Close
              </button>
              <button
                type="button"
                onClick={onStartNewEdit}
                className="min-h-[42px] rounded-xl bg-stone-900 px-4 py-2 text-sm font-semibold text-white hover:bg-stone-800"
              >
                Start new edit
              </button>
            </>
          ) : isDeployFailed ? (
            <>
              <button
                type="button"
                onClick={onClose}
                className="min-h-[42px] rounded-xl px-4 py-2 text-sm font-medium text-stone-600 hover:bg-stone-100"
              >
                Close
              </button>
              <button
                type="button"
                disabled={retryingDeploy}
                onClick={() => void handleRetryDeploy()}
                className="min-h-[42px] rounded-xl border border-stone-300 bg-white px-5 py-2 text-sm font-semibold text-stone-800 shadow-2xs transition hover:bg-stone-50 disabled:opacity-40"
              >
                {retryingDeploy ? 'Checking…' : 'Check again'}
              </button>
            </>
          ) : (
            <>
              {/* Closing while it runs does not stop it: the button says so, for a proposal too. */}
              <button
                type="button"
                onClick={onClose}
                className="min-h-[42px] rounded-xl px-4 py-2 text-sm font-medium text-stone-600 hover:bg-stone-100"
              >
                {isInFlight ? 'Continue in background' : 'Close'}
              </button>
              {!retryIsInCard && (
                <button
                  type="button"
                  disabled={isInFlight || changes.length === 0 || hasPendingChoices}
                  onClick={handlePublish}
                  data-help-id="publish-confirm"
                  data-help-reason={isInFlight ? 'running' : hasPendingChoices ? 'choice_needed' : changes.length === 0 ? 'no_changes' : undefined}
                  className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-stone-900 px-5 py-2 text-sm font-semibold text-white transition hover:bg-stone-800 disabled:opacity-40"
                >
                  {isProposeMode && !isInFlight && <Send className="h-3.5 w-3.5" />}
                  {isProposeMode
                    ? isInFlight
                      ? 'Checking…'
                      : isResubmit
                        ? 'Resubmit for review'
                        : 'Send for review'
                    : isInFlight
                      ? 'Publishing…'
                      : isUndoMode && !hasExcludedFiles
                        ? 'Publish undo to live site'
                        : isUndoMode && hasExcludedFiles
                          ? 'Publish selected changes'
                          : 'Publish to live site'}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
