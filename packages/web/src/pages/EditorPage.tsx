import {
  formatRunFailureMessage,
  type ChatServerMessage,
  type EditProposalMetadata,
  type EditorSessionDto,
  type ElementContext,
  type MergeReviewStateDto,
  type PreviewMode,
  type PreviewRect,
  type PublishProgressPayload,
  type SiteChecksStateDto,
  type SpendStatusDto,
  type UserDto,
} from '@halley/shared';
import {
  Activity,
  AlertTriangle,
  ArrowDownToLine,
  ArrowLeft,
  ArrowRight,
  Camera,
  Check,
  CheckCircle2,
  ChevronDown,
  Clock,
  Copy,
  Eye,
  EyeOff,
  FilePlus,
  History,
  LayoutGrid,
  LifeBuoy,
  Loader2,
  Lock,
  MessageSquare,
  MoreHorizontal,
  PenLine,
  RefreshCw,
  RotateCcw,
  Send,
  Sparkles,
  Undo2,
  X,
} from 'lucide-react';
import { elementKey } from '@halley/shared';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api } from '../api.js';
import { LoadErrorScreen } from '../components/ErrorBoundary.js';
import { useHelp } from '../help/HelpProvider.js';
import { ErrorNoticeBanner, WsConnectionIndicator } from '../components/EditorStatusOverlays.js';
import { fixPagePrompt, type PreviewPageError } from '../lib/preview-error.js';
import { errorMessage, reportIgnored, useStableCallback } from '../lib/retry.js';
import { errorFrameText } from '../lib/client-frames.js';
import {
  attachmentLabel,
  budgetUsedLine,
  chatStarters,
  newerUpdatesNotice,
  OVERLAP_ACTION,
  overlapNotice,
  plainChangeSummary,
  RUN_FAILED_LABEL,
} from '../lib/copy.js';
import type { ResyncReason } from '../lib/ws-sequencer.js';
import { chipKeyOf, chipLabelOf, useComposer } from '../hooks/useComposer.js';
import { useChatSocket } from '../hooks/useChatSocket.js';
import { usePreviewBridge } from '../hooks/usePreviewBridge.js';
import { useSessionMeta } from '../hooks/useSessionMeta.js';
import { useTranscript } from '../hooks/useTranscript.js';
import { setReplayState } from '../help/replay/capture.js';
import { flyToChip } from '../components/attachFlight.js';
import { ArchiveChangesView } from '../components/ArchiveChangesView.js';
import { ChatMessageContent, parseUserMessageDisplay } from '../components/ChatMessageContent.js';
import { CapturePrimerModal } from '../components/CapturePrimerModal.js';
import { ExpiredDraftView } from '../components/ExpiredDraftView.js';
import { MakeCopyModal } from '../components/MakeCopyModal.js';
import { UserMessageBadges } from '../components/UserMessageBadges.js';
import { ConflictCards } from '../components/ConflictCards.js';
import { EditProposalCard } from '../components/EditProposalCard.js';
import { OpenHelpCard } from '../components/OpenHelpCard.js';
import { UndoPublicationDialog } from '../components/UndoPublicationDialog.js';
import { DebugTraceDrawer } from '../components/DebugTraceDrawer.js';
import { DesktopComposer } from '../components/DesktopComposer.js';
import { EditableSessionTitle } from '../components/EditableSessionTitle.js';
import { EarlierEditPicker } from '../components/EarlierEditPicker.js';
import { EmailReviewChip, EmailReviewModal } from '../components/EmailReview.js';
import { ScheduleFollowUp } from '../components/ScheduleFollowUp.js';
import {
  AddGoogleLinkPopover,
  GoogleFolderNotice,
  GoogleResourceChipStrip,
  GoogleResourceInspector,
  type GoogleChipState,
} from '../components/GoogleResourceChips.js';
import {
  defaultBubblePos,
  MobileChatBubble,
  type BubblePos,
} from '../components/MobileChatBubble.js';
import { MobileChatCard, type MobileNotice } from '../components/MobileChatCard.js';
import { MobileFullSheet } from '../components/MobileFullSheet.js';
import { NewPageCard, pageStatusText } from '../components/NewPageCard.js';
import { NewPageModal } from '../components/NewPageModal.js';
import { PageToolbarControls } from '../components/PageToolbarControls.js';
import { PreviewToolbar } from '../components/PreviewToolbar.js';
import { PromoteToEditModal } from '../components/PromoteToEditModal.js';
import { ProposalReviewView } from '../components/ProposalReviewView.js';
import { ProposalThread } from '../components/ProposalThread.js';
import { PublishModal } from '../components/PublishModal.js';
import { RequestChangesModal } from '../components/RequestChangesModal.js';
import { PreviewMarkupOverlay } from '../components/PreviewMarkupOverlay.js';
import { PreviewErrorCover } from '../components/PreviewErrorCover.js';
import { PreviewVerifyingOverlay } from '../components/PreviewVerifyingOverlay.js';
import {
  PreviewCaptureSession,
  supportsDesktopTabCapture,
  waitForNextPaint,
  type CapturedFrame,
} from '../lib/preview-capture.js';
import { QueuedMessagesShelf } from '../components/QueuedMessagesShelf.js';
import { CheckRepairLine, SiteChecksNotice } from '../components/SiteChecksNotice.js';
import { DesktopTranscriptBlocks, friendlyToolLabel, groupTranscriptEntries } from '../components/TranscriptBlocks.js';
import { ImageLightbox } from '../components/ImageLightbox.js';
import { UserMessageAttachments, type LightboxImageTarget } from '../components/UserMessageAttachments.js';
import { WorkingStatusBar } from '../components/WorkingStatusBar.js';
import { WorkspaceLoadingScreen } from '../components/WorkspaceLoadingScreen.js';
import { getAppHistory, useBackDismiss } from '../lib/app-history.js';
import { canOpenPublishFromLink, wantsPublish, samePreviewPage } from '../lib/app-route.js';
import { entryVisibility, VISIBILITY_LABEL } from '../lib/pageVisibility.js';
import {
  dismissCoEditorNotice,
  formatCoEditorNotice,
  isCoEditorDismissed,
  readDismissedCoEditors,
  type CoEditorNotice,
  type DismissedCoEditorsMap,
} from '../lib/coeditor-dismissal.js';

interface Props {
  sessionId: string;
  user: UserDto;
  initialSpend: SpendStatusDto;
  /** Days a workspace is kept before it expires (server setting; 420 unless changed). */
  archiveRetentionDays?: number;
  initialOpenPublish?: boolean;
  /** Open the email Review window on load (the dashboard's waiting-emails Open). */
  initialOpenEmailReview?: boolean;
  /** Orientation toast info when arriving from Make a copy. */
  initialCopiedFrom?: { id: string; title: string } | null;
  /** Preview page from the app URL (`&page=`); changes on Back/Forward. */
  urlPage?: string;
  /** Mirror the preview page into the app URL: push for a new step, replace for a redirect/correction. */
  onUrlPageChange?: (page: string, replace: boolean) => void;
  onBack: () => void;
  onOpenSession: (
    id: string,
    opts?: {
      openPublish?: boolean;
      openEmailReview?: boolean;
      copiedFrom?: { id: string; title: string };
    },
  ) => void;
}

const MUTATING_TOOLS = new Set([
  'edit',
  'write',
  'bash',
  'process_image',
  'stage_to_public',
  'add_font',
  'create_page',
  'set_page_visibility',
  'restart_preview',
]);

export function EditorPage({
  sessionId,
  user,
  initialSpend,
  archiveRetentionDays = 420,
  initialOpenPublish = false,
  initialOpenEmailReview = false,
  initialCopiedFrom = null,
  urlPage = '/',
  onUrlPageChange,
  onBack,
  onOpenSession,
}: Props) {
  /** The page the app URL shows (or is about to show); updated synchronously to dedupe reports. */
  const urlPageRef = useRef(urlPage);
  /** A new page the editor opened while it was still being written (see the page_request handler). */
  const autoNavigatedRouteRef = useRef<string | null>(null);
  /** A page the editor asked for whose URL change is still in flight (see onRouteReport). */
  const pendingUrlPageRef = useRef<{ page: string; at: number } | null>(null);
  /** The page shown when the app last went Back to close an overlay (see onRouteReport). */
  const overlayPopRef = useRef<{ page: string; at: number } | null>(null);
  /** Page the preview iframe first loads (frozen so React never re-navigates the iframe itself). */
  const previewStartPageRef = useRef(urlPage);
  const [publishProgress, setPublishProgress] = useState<PublishProgressPayload | null>(null);
  const [previewPaused, setPreviewPaused] = useState<{ paused: boolean; reason?: string }>({
    paused: false,
  });
  const prevPreviewPausedRef = useRef(false);
  const [syncing, setSyncing] = useState(false);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const [copiedFromToast, setCopiedFromToast] = useState<{ id: string; title: string } | null>(
    initialCopiedFrom,
  );
  useEffect(() => {
    if (!copiedFromToast) return;
    const t = window.setTimeout(() => setCopiedFromToast(null), 10_000);
    return () => window.clearTimeout(t);
  }, [copiedFromToast]);
  useEffect(() => {
    if (!showMoreMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setShowMoreMenu(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowMoreMenu(false);
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showMoreMenu]);
  // Links in Halley's emails: `&publish=1` opens the publish window (below), `&review=1` opens the Review screen, `&takeover=1` highlights Take over
  const [showEarlierEdit, setShowEarlierEdit] = useState(false);
  const [showEmailReview, setShowEmailReview] = useState(() => initialOpenEmailReview || new URLSearchParams(window.location.search).get('review') === '1');
  const [takeoverPrompt, setTakeoverPrompt] = useState(() => new URLSearchParams(window.location.search).get('takeover') === '1');
  const [syncToast, setSyncToast] = useState<string | null>(null);
  const [syncReview, setSyncReview] = useState<MergeReviewStateDto | null>(null);
  const [upstreamNotice, setUpstreamNotice] = useState<{
    behind: boolean;
    newerCount: number;
    heldOverlap?: number;
    coEditors: CoEditorNotice[];
  } | null>(null);
  const [dismissedCoEditors, setDismissedCoEditors] = useState<DismissedCoEditorsMap>(() =>
    readDismissedCoEditors(sessionId),
  );
  useEffect(() => {
    setDismissedCoEditors(readDismissedCoEditors(sessionId));
  }, [sessionId]);
  const visibleCoEditors = (upstreamNotice?.coEditors ?? []).filter(
    (c) => !isCoEditorDismissed(dismissedCoEditors, c),
  );
  const handleDismissCoEditor = (coEditor: CoEditorNotice) => {
    setDismissedCoEditors((prev) => dismissCoEditorNotice(sessionId, coEditor, prev));
  };

  const [isMobile, setIsMobile] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 639px)').matches,
  );
  const [mode, setMode] = useState<PreviewMode>('browse');
  const [viewport, setViewport] = useState<'desktop' | 'tablet' | 'mobile'>(() =>
    typeof window !== 'undefined' && window.matchMedia('(max-width: 639px)').matches
      ? 'mobile'
      : 'desktop',
  );
  /**
   * Under 820 px the preview beside the chat is about as wide as a phone, so another screen size
   * would look the same (or not fit): the preview fills its space and the toolbar leaves the
   * screen-size buttons out. The choice made in a wider window comes back when there is room.
   */
  const [tooNarrowForScreenSizes, setTooNarrowForScreenSizes] = useState(
    () => typeof window !== 'undefined' && window.matchMedia('(max-width: 819px)').matches,
  );
  const shownViewport = tooNarrowForScreenSizes && !isMobile ? 'desktop' : viewport;
  const [showPageSwitcher, setShowPageSwitcher] = useState(false);
  const [routeQuery, setRouteQuery] = useState('');
  const [showNewPageModal, setShowNewPageModal] = useState(false);
  const [newPageInitialTitle, setNewPageInitialTitle] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const [showPublish, setShowPublish] = useState(initialOpenPublish);
  const [showSubmitProposal, setShowSubmitProposal] = useState(false);
  const [showRequestChanges, setShowRequestChanges] = useState(false);
  const [withdrawingProposal, setWithdrawingProposal] = useState(false);
  const [showDebug, setShowDebug] = useState(false);

  // Mobile-specific UI state
  /** 'initial': nobody has opened or closed the chat card yet; it starts open wherever there is a chat box. */
  const [mobileChat, setMobileChatOpen] = useState<boolean | 'initial'>('initial');
  const [mobileBubblePos, setMobileBubblePos] = useState<BubblePos>(() => defaultBubblePos());
  const [mobileCompletionToast, setMobileCompletionToast] = useState<string | null>(null);
  const [mobileSheet, setMobileSheet] = useState<
    null | 'history' | 'review' | 'pages' | 'menu' | 'checkpoints'
  >(null);
  /** Published archives open on their before/after screenshots; this switches to the live preview. */
  const [browsingArchive, setBrowsingArchive] = useState(false);
  const [browsingProposalEditor, setBrowsingProposalEditor] = useState(false);
  const [showProposalThread, setShowProposalThread] = useState(false);
  const autoExpandedThreadRef = useRef<string | null>(null);
  useEffect(() => {
    setBrowsingArchive(false);
    setBrowsingProposalEditor(false);
    setShowProposalThread(false);
    autoExpandedThreadRef.current = null;
  }, [sessionId]);
  const [reviewPanelMode, setReviewPanelMode] = useState<'docked' | 'slideover' | 'sheet'>(() => {
    if (typeof window === 'undefined') return 'docked';
    if (window.innerWidth >= 1280) return 'docked';
    if (window.innerWidth >= 768) return 'slideover';
    return 'sheet';
  });
  useEffect(() => {
    const update = () => {
      if (window.innerWidth >= 1280) setReviewPanelMode('docked');
      else if (window.innerWidth >= 768) setReviewPanelMode('slideover');
      else setReviewPanelMode('sheet');
    };
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, []);
  useEffect(() => {
    if (!showProposalThread) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && reviewPanelMode !== 'docked') {
        setShowProposalThread(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [showProposalThread, reviewPanelMode]);
  const [showUndoPubModal, setShowUndoPubModal] = useState(false);
  const [showBranchOffModal, setShowBranchOffModal] = useState(false);
  const [showCapturePrimer, setShowCapturePrimer] = useState(false);
  const [capturePrimerHint, setCapturePrimerHint] = useState<string | null>(null);
  const [branchOffBusy, setBranchOffBusy] = useState(false);
  const [branchOffError, setBranchOffError] = useState<string | null>(null);

  const [expandedTool, setExpandedTool] = useState<string | null>(null);
  const [persona, setPersona] = useState<'non-technical' | 'developer'>(user.persona ?? 'non-technical');

  const chatEndRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const prevBusyRef = useRef(false);
  const hadMutatingToolRef = useRef(false);
  const runStartEntryCountRef = useRef(0);
  // Early reload when `run_checks` starts: the agent is usually done editing by then, so the user
  // sees the result while checks run instead of after. Tracks which entries the last reload covered,
  // whether the current run_checks call already triggered one, and whether nothing changed since.
  const reloadedEntryCountRef = useRef(0);
  const checksReloadDoneRef = useRef(false);
  const earlyReloadCleanRef = useRef(false);
  const runStartRoutesRef = useRef<Set<string> | null>(null);
  const runStartedAtRef = useRef(0);
  const chipRowRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const mobileChipRowRef = useRef<HTMLDivElement>(null);
  const mobileComposerRef = useRef<HTMLDivElement>(null);
  const mobileTextareaRef = useRef<HTMLTextAreaElement>(null);
  const completionToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingFlightRef = useRef<{ chipKey: string; from: PreviewRect | null; label: string } | null>(null);
  const [flightNonce, setFlightNonce] = useState(0);

  // Site checks running behind the conversation (see SiteChecksNotice). The server sends the time
  // left before it starts a fix on its own; it is kept as a local deadline for the countdown.
  const [siteChecks, setSiteChecks] = useState<{ checks: SiteChecksStateDto; autoFixAt: number | null } | null>(null);
  const applySiteChecks = (checks: SiteChecksStateDto) =>
    setSiteChecks({ checks, autoFixAt: checks.autoFixInMs !== undefined ? Date.now() + checks.autoFixInMs : null });

  const [errorNotice, setErrorNotice] = useState<{ id: number; text: string } | null>(null);
  const noticeIdRef = useRef(0);
  const showErrorNotice = (text: string) => setErrorNotice({ id: ++noticeIdRef.current, text });

  // Sync phone layout breakpoint (< 640px) and keep editorContext.viewport accurate on phones
  useEffect(() => {
    const mq = window.matchMedia('(max-width: 639px)');
    const onChange = () => {
      const mobile = mq.matches;
      setIsMobile(mobile);
      if (mobile) {
        setViewport('mobile');
      }
    };
    onChange();
    mq.addEventListener('change', onChange);
    const narrowMq = window.matchMedia('(max-width: 819px)');
    const onNarrowChange = () => setTooNarrowForScreenSizes(narrowMq.matches);
    onNarrowChange();
    narrowMq.addEventListener('change', onNarrowChange);
    return () => {
      mq.removeEventListener('change', onChange);
      narrowMq.removeEventListener('change', onNarrowChange);
    };
  }, []);

  const {
    session,
    setSession,
    bootProgress,
    setBootProgress,
    spend,
    setSpend,
    astroReady,
    setAstroReady,
    checkpoints,
    setCheckpoints,
    changedCount,
    setChangedCount,
    siteRoutes,
    setSiteRoutes,
    metaError,
    setMetaError,
    initialLoadError,
    retryInitialLoad,
    loadSessionMeta,
    applyWokenSession,
    crashLoopHaltedRef,
  } = useSessionMeta({
    sessionId,
    initialSpend,
    onReadOnly: () => setMode('browse'),
    onLoadStart: () => setPreviewPaused({ paused: false }),
  });
  /** Renames the thread (header title / mobile menu); rejects so the title can roll back. */
  const renameSession = async (title: string) => {
    const res = await api.renameSession(sessionId, title);
    setSession((prev) => (prev && prev.id === res.session.id ? { ...prev, title: res.session.title, titleSource: res.session.titleSource } : prev));
  };
  const sessionKindRef = useRef<string | null>(null);
  sessionKindRef.current = session?.kind ?? null;
  const sessionStatusRef = useRef<string | null>(null);
  sessionStatusRef.current = session?.status ?? null;

  const clearStaleFailedPublish = () => {
    setPublishProgress((prev) => {
      if (!prev) return prev;
      if (['failed_checks', 'failed_conflict', 'failed_ci'].includes(prev.state)) {
        return { state: 'idle' };
      }
      return prev;
    });
    setSession((prev) => {
      if (!prev) return prev;
      if (['failed_checks', 'failed_conflict', 'failed_ci'].includes(prev.publishState)) {
        return { ...prev, publishState: 'idle', publishError: null };
      }
      return prev;
    });
  };

  const {
    iframeRef,
    currentRoute,
    currentRouteRef,
    lastNavigationAtRef,
    previewSelectionActive,
    postToPreview,
    reloadPreview,
    refreshPreview,
    liveRefresh,
    pageError,
    handlePreviewLoad,
    navigatePreview: navigateBridge,
    highlightInPreview,
    setPreviewPins,
    setCaptureMode,
    highlightOnNextReady,
  } = usePreviewBridge({
    session,
    mode,
    persona,
    isMobile,
    onElementContext: (ctx, from) => {
      const chipKey = chipKeyOf(ctx);
      pendingFlightRef.current = { chipKey, from, label: chipLabelOf(ctx, persona) };
      addChip(ctx);
      if (isMobile) {
        setMobileChatOpen(true);
        setMobileCompletionToast(null);
      }
      setFlightNonce((n) => n + 1);
    },
    onPreviewPointerDown: () => {
      if (isMobile) {
        setMobileChatOpen(false);
      }
    },
    onRequestMode: (requested) => {
      // "Edit it" on the offer shown at a click in Browse; only drafts this person can edit have it.
      if (requested === 'browse' || (session?.canEdit && session.kind !== 'browse')) setMode(requested);
    },
    onPatchSaved: () => {
      clearStaleFailedPublish();
      void loadSessionMeta();
    },
    onRouteReport: (route, shellInitiated) => {
      // The preview never adds its own history entries (the bridge replaces in-frame navigations);
      // the editor URL carries the page instead, so Back/Forward and reload follow the preview.
      // Closing an overlay in-app goes Back over its history entry, and browsers then restore the
      // preview to the page it showed when that entry was made: a navigation made while the overlay
      // was open (e.g. to a page just created) is undone. The first report after such a pop that
      // disagrees with the URL is that restore: put the preview back on the URL's page.
      const popped = overlayPopRef.current;
      overlayPopRef.current = null;
      if (
        popped &&
        Date.now() - popped.at < 5_000 &&
        samePreviewPage(popped.page, urlPageRef.current) &&
        !samePreviewPage(route, popped.page)
      ) {
        pendingUrlPageRef.current = { page: popped.page, at: Date.now() };
        navigateBridge(popped.page);
        return;
      }
      // While the editor's own navigation is on its way (URL first, preview second), a report from
      // the page being left (e.g. the old page reloading as Astro picks up a new file) is stale:
      // following it would send the URL back and drop the navigation.
      const pending = pendingUrlPageRef.current;
      if (pending && Date.now() - pending.at < 5_000 && !samePreviewPage(route, pending.page)) return;
      pendingUrlPageRef.current = null;
      if (samePreviewPage(route, urlPageRef.current)) return;
      urlPageRef.current = route;
      onUrlPageChange?.(route, shellInitiated);
    },
    onNavigateRequest: (route) => navigatePreview(route),
  });

  const navigatePreview = (route: string) => {
    if (!session) return;
    // Any other navigation (the person moved on) cancels the pending "show the new page when ready"
    if (autoNavigatedRouteRef.current && !samePreviewPage(route, autoNavigatedRouteRef.current)) autoNavigatedRouteRef.current = null;
    setShowPageSwitcher(false);
    setMobileSheet(null);
    const clean = route.startsWith('/') ? route : `/${route}`;
    if (onUrlPageChange && !samePreviewPage(clean, urlPageRef.current)) {
      // URL first, preview second (in the effect below): browsers store the iframe's URL per history
      // entry, so navigating the frame before the new entry exists would rewrite the previous one.
      urlPageRef.current = clean;
      pendingUrlPageRef.current = { page: clean, at: Date.now() };
      onUrlPageChange(clean, false);
      return;
    }
    navigateBridge(clean);
  };

  // The URL's page changed (an app navigation, or Back/Forward): make the preview show it.
  useEffect(() => {
    urlPageRef.current = urlPage;
    // The URL has caught up (or Back/Forward moved it): from here the bridge tracks the navigation
    pendingUrlPageRef.current = null;
    if (samePreviewPage(urlPage, currentRouteRef.current)) return;
    navigateBridge(urlPage);
  }, [urlPage]);

  useEffect(
    () =>
      getAppHistory().onOverlayPop(() => {
        overlayPopRef.current = { page: urlPageRef.current, at: Date.now() };
      }),
    [],
  );

  // Back closes the top overlay (sheet, modal, chat card) instead of leaving the app. A chat card that
  // merely started open is not a step the person took, so Back leaves the draft as usual.
  useBackDismiss(isMobile && mobileChat === true && 'chat', () => setMobileChatOpen(false));
  useBackDismiss(isMobile && mobileSheet, (prev) =>
    setMobileSheet(prev as typeof mobileSheet),
  );
  // `&publish=1`: once the draft is known, take it off the URL (so a reload doesn't reopen it), then open
  const publishLinkRef = useRef(wantsPublish(window.location.href));
  useEffect(() => {
    if (!session || !publishLinkRef.current) return;
    publishLinkRef.current = false;
    onUrlPageChange?.(urlPageRef.current, true);
    if (canOpenPublishFromLink(session)) setShowPublish(true);
  }, [session]);
  useBackDismiss(showPublish && 'publish', () => setShowPublish(false));
  useBackDismiss(showNewPageModal && 'new-page', () => setShowNewPageModal(false));
  useBackDismiss(showDebug && 'debug-trace', () => setShowDebug(false));
  useBackDismiss(showBranchOffModal && 'branch-off', () => {
    if (!branchOffBusy) setShowBranchOffModal(false);
  });
  useBackDismiss(showHistory && 'version-history', () => setShowHistory(false));
  // The version history list closes like any menu: on Esc, on a click elsewhere, and when the
  // preview takes the focus (the preview is a separate frame, so a click in it never reaches
  // this page as a click)
  const historyMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!showHistory) return;
    const close = () => setShowHistory(false);
    const onPointerDown = (e: PointerEvent) => {
      if (!historyMenuRef.current?.contains(e.target as Node)) close();
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') close();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', close);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', close);
    };
  }, [showHistory]);
  useBackDismiss(browsingArchive && 'archive-browse', () => setBrowsingArchive(false));
  useBackDismiss(showPageSwitcher && 'page-switcher', () => setShowPageSwitcher(false));

  // Desktop keyboard shortcuts: E enters Edit mode, Esc returns to Browse mode
  // (yields to inputs, modals, popovers, and inline editing).
  useEffect(() => {
    if (isMobile || !session?.canEdit) return;
    const isBooting =
      session.status === 'starting' ||
      session.status === 'sleeping' ||
      session.status === 'error' ||
      (session.status === 'running' && session.astroReady === false && !astroReady);
    if (isBooting) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (
        showPublish ||
        showNewPageModal ||
        showDebug ||
        showBranchOffModal ||
        showUndoPubModal ||
        showCapturePrimer ||
        showHistory ||
        showPageSwitcher
      ) {
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) {
        return;
      }
      if ((e.key === 'e' || e.key === 'E') && mode === 'browse') {
        e.preventDefault();
        setMode('edit');
      } else if (e.key === 'Escape' && mode === 'edit') {
        e.preventDefault();
        setMode('browse');
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    isMobile,
    session?.canEdit,
    session?.status,
    session?.astroReady,
    astroReady,
    mode,
    showPublish,
    showNewPageModal,
    showDebug,
    showBranchOffModal,
    showUndoPubModal,
    showCapturePrimer,
    showHistory,
    showPageSwitcher,
  ]);

  const { wsConnected, wsStatus, reconnect, isOpen, dispatchClientMessage } = useChatSocket({
    sessionId,
    haltedRef: crashLoopHaltedRef,
    onMessage: (msg) => handleServerMessage(msg),
    onResync: (reason) => resyncFromServer(reason),
    onSendError: showErrorNotice,
  });

  const {
    entries,
    live,
    pageRequestsMap,
    setPageRequestsMap,
    priorThread,
    volumeExpired,
    applyTranscriptFrame,
    upsertPageRequest,
    replacePageRequests,
    refreshTranscript,
  } = useTranscript({
    sessionId,
    sessionStatus: session?.status ?? null,
    wsConnected,
    crashLoop: Boolean(bootProgress?.crashLoop),
  });

  const isBrowseOnly = session?.kind === 'browse';

  // Halley Help replay B: the draft's state as the person sees it (words stay inside the church)
  const replayTurns = useMemo(
    () =>
      entries
        .filter((e) => (e.role === 'user' || e.role === 'assistant') && !e.isIntermediate && e.text)
        .slice(-6)
        .map((e) => ({ who: e.role === 'user' ? ('person' as const) : ('assistant' as const), text: e.text.slice(0, 1000) })),
    [entries],
  );
  useEffect(() => {
    setReplayState({
      draft: {
        status: session?.status ?? null,
        preview: !session ? 'unknown' : session.status !== 'running' ? 'stopped' : astroReady || session.astroReady ? 'ready' : 'starting',
        changes: changedCount ?? undefined,
        publish: publishProgress?.state ?? null,
        busy: live.busy,
        mode,
      },
      title: session?.title ?? null,
      turns: replayTurns,
    });
  }, [session?.status, session?.astroReady, session?.title, astroReady, changedCount, publishProgress?.state, live.busy, mode, replayTurns, session]);
  useEffect(() => () => setReplayState({ draft: null, title: null, turns: null }), []);

  // Halley Help (Get help from the draft's menus)
  const help = useHelp();
  const canChat = Boolean(session?.canChat ?? session?.canEdit);
  const mobileChatOpen = mobileChat === 'initial' ? canChat && !showProposalThread : mobileChat;
  const [continuingRun, setContinuingRun] = useState(false);
  useEffect(() => {
    if (live.busy || !live.runFailure) setContinuingRun(false);
  }, [live.busy, live.runFailure]);
  const handleContinueRun = async (): Promise<boolean> => {
    if (continuingRun || live.busy) return false;
    setContinuingRun(true);
    const ok = await dispatchClientMessage({ type: 'continue_run' });
    if (ok === false) setContinuingRun(false);
    return ok !== false;
  };
  const {
    input,
    setInput,
    chips,
    setChips,
    addChip,
    attachments,
    setAttachments,
    googleChips,
    activeGoogleKey,
    setActiveGoogleKey,
    folderNotice,
    skippedFiles,
    skippedFileCount,
    setSkippedFiles,
    setFolderNotice,
    attachGoogleUrl,
    recheckGoogleChip,
    setGoogleIntent,
    removeGoogleChip,
    clearGoogleChips,
    handlePasteText,
    uploading,
    dragOver,
    setDragOver,
    sendingPrompt,
    sendPrompt,
    handleFiles,
    addImageFile,
  } = useComposer({
    sessionId,
    canEdit: canChat,
    editorContext: { currentRoute, viewport: shownViewport, mode },
    dispatch: dispatchClientMessage,
  });

  // A failed background check waits a few seconds before Halley fixes it on its own. Anything the
  // user does in the composer means they are here: stop the countdown and leave the choice to them.
  const holdSiteChecksFix = () => {
    setSiteChecks((prev) => (prev && prev.autoFixAt !== null ? { ...prev, autoFixAt: null } : prev));
    void dispatchClientMessage({ type: 'checks_action', action: 'hold' });
  };
  // Sent on its own: what is waiting in the message box (text, photos, selections) stays there.
  const askToFixPage = async (error: PreviewPageError): Promise<boolean> => {
    if (siteChecksCountingDown) holdSiteChecksFix();
    const ok = await dispatchClientMessage({
      type: 'submit_input',
      requestId: crypto.randomUUID(),
      text: fixPagePrompt(error),
      contextChips: [],
      attachments: [],
      googleResources: [],
      editorContext: { currentRoute: error.route, viewport: shownViewport, mode },
    });
    return ok !== false;
  };
  const siteChecksCountingDown = siteChecks?.checks.status === 'awaiting_user' && siteChecks.autoFixAt !== null;
  const inputAtCountdownStartRef = useRef<string | null>(null);
  useEffect(() => {
    if (!siteChecksCountingDown) {
      inputAtCountdownStartRef.current = null;
    } else if (inputAtCountdownStartRef.current === null) {
      inputAtCountdownStartRef.current = input;
    } else if (inputAtCountdownStartRef.current !== input) {
      holdSiteChecksFix();
    }
  }, [siteChecksCountingDown, input]);
  const siteChecksNotice = (
    <SiteChecksNotice
      checks={siteChecks?.checks ?? null}
      autoFixAt={siteChecks?.autoFixAt ?? null}
      onFixNow={() => void dispatchClientMessage({ type: 'checks_action', action: 'fix_now' })}
      onHold={holdSiteChecksFix}
    />
  );

  const [showAddGooglePopover, setShowAddGooglePopover] = useState(false);
  const activeGoogleChip = activeGoogleKey
    ? (googleChips.find(
        (c): c is Extract<GoogleChipState, { status: 'ready' }> =>
          c.status === 'ready' && c.canonicalKey === activeGoogleKey,
      ) ?? null)
    : null;

  // Desktop Chromium Capture-into-Draw preview screenshot state
  const previewFrameRef = useRef<HTMLDivElement>(null);
  const captureSessionRef = useRef<PreviewCaptureSession | null>(null);
  const [capturingScreenshot, setCapturingScreenshot] = useState(false);
  const [markupFrame, setMarkupFrame] = useState<CapturedFrame | null>(null);
  const [lightboxImage, setLightboxImage] = useState<LightboxImageTarget | null>(null);
  const canCapturePreview = useMemo(
    () => !isMobile && canChat && supportsDesktopTabCapture(),
    [isMobile, canChat],
  );

  useEffect(() => {
    captureSessionRef.current?.stop();
    captureSessionRef.current = new PreviewCaptureSession();
    setShowCapturePrimer(false);
    setCapturePrimerHint(null);
    setMarkupFrame(null);
    return () => {
      captureSessionRef.current?.stop();
      captureSessionRef.current = null;
    };
  }, [sessionId]);

  const grabPreviewIntoMarkup = async () => {
    const target = previewFrameRef.current;
    const cap = captureSessionRef.current;
    if (!target || !cap) return;
    setCapturingScreenshot(true);
    setCaptureMode(true);
    try {
      await waitForNextPaint();
      const frame = await cap.grabFrame(target);
      setMarkupFrame(frame);
    } catch (err) {
      reportIgnored(err, 'grabbing preview screenshot frame failed');
      cap.stop();
    } finally {
      setCaptureMode(false);
      setCapturingScreenshot(false);
    }
  };

  const handleScreenshotClick = () => {
    if (!canCapturePreview || capturingScreenshot || isPreviewPaused) return;
    const cap = captureSessionRef.current;
    if (cap?.isWarm()) {
      setShowCapturePrimer(false);
      setCapturePrimerHint(null);
      void grabPreviewIntoMarkup();
      return;
    }
    setCapturePrimerHint(null);
    setShowCapturePrimer(true);
  };

  const handleConfirmCapturePrimer = async () => {
    const target = previewFrameRef.current;
    const cap = captureSessionRef.current;
    if (!target || !cap) return;
    // Close before sharing starts: the modal covers the preview, so it could end up in the picture.
    setShowCapturePrimer(false);
    setCapturePrimerHint(null);
    // Must be called synchronously inside the click handler to satisfy Chrome transient user activation.
    const status = await cap.ensureStream(target);
    if (status === 'ready') {
      await grabPreviewIntoMarkup();
    } else if (status === 'wrong-surface') {
      setCapturePrimerHint('Please select this Halley tab so Halley can capture the preview.');
      setShowCapturePrimer(true);
    }
    // Otherwise the user dismissed Chrome's dialog: return quietly with draft text preserved.
  };

  const handleRetryBoot = async () => {
    crashLoopHaltedRef.current = false;
    setBootProgress(null);
    const shouldHardRestart = Boolean(bootProgress?.crashLoop) || session?.status === 'error';
    let woken: EditorSessionDto;
    try {
      ({ session: woken } = shouldHardRestart
        ? await api.restartSession(sessionId)
        : await api.wakeSession(sessionId));
    } catch (err) {
      showErrorNotice(`Couldn't restart your draft preview: ${errorMessage(err)}`);
      void loadSessionMeta();
      return;
    }
    applyWokenSession(woken);
    reconnect();
  };

  const [promoteModal, setPromoteModal] = useState<{
    initialTitle: string;
    contextMessage?: string;
    applyPrompt?: string;
    isApply?: boolean;
    afterPromote?: 'edit-mode' | 'new-page';
  } | null>(null);
  const [promoting, setPromoting] = useState(false);
  const [promoteError, setPromoteError] = useState<string | null>(null);
  const [refreshingBrowse, setRefreshingBrowse] = useState(false);

  const openPromoteModal = (opts?: {
    initialTitle?: string;
    contextMessage?: string;
    applyPrompt?: string;
    isApply?: boolean;
    afterPromote?: 'edit-mode' | 'new-page';
  }) => {
    setPromoteError(null);
    const fallbackTitle =
      session && session.title && session.title !== 'Browse & Ask' ? session.title : '';
    setPromoteModal({
      initialTitle: opts?.initialTitle ?? fallbackTitle,
      contextMessage: opts?.contextMessage,
      applyPrompt: opts?.applyPrompt,
      isApply: opts?.isApply,
      afterPromote: opts?.afterPromote,
    });
  };

  const handleConfirmPromote = async (newTitle: string) => {
    if (!session || !promoteModal || promoting) return;
    setPromoting(true);
    setPromoteError(null);
    try {
      const { applyPrompt, afterPromote } = promoteModal;
      await api.promoteSession(session.id, {
        title: newTitle,
        ...(applyPrompt ? { applyPrompt } : {}),
      });
      setPromoteModal(null);
      await loadSessionMeta();
      if (afterPromote === 'edit-mode') {
        setMode('edit');
      } else if (afterPromote === 'new-page') {
        openNewPageWizard();
      }
    } catch (err) {
      setPromoteError(err instanceof Error ? err.message : 'Could not start editing');
    } finally {
      setPromoting(false);
    }
  };

  const handleRefreshBrowse = async () => {
    if (!session || !isBrowseOnly || refreshingBrowse || live.busy) return;
    setRefreshingBrowse(true);
    setSyncToast(null);
    try {
      const res = await api.refreshBrowseSession(session.id);
      setUpstreamNotice((prev) => (prev ? { ...prev, behind: false, newerCount: 0 } : prev));
      await loadSessionMeta();
      if (!res.alreadyUpToDate) {
        reloadPreview(true, 'site_update');
        setSyncToast('Preview updated to match the live site.');
      } else {
        setSyncToast('Already up to date with the live site.');
      }
    } catch (err) {
      setSyncToast(err instanceof Error ? err.message : "Couldn't refresh the preview.");
    } finally {
      setRefreshingBrowse(false);
    }
  };

  // Q8 / Q12: Safe-moment auto-sync & proactive upstream/co-editor banner
  const handleManualSync = async () => {
    if (!session?.canEdit || syncing || live.busy) return;
    setSyncing(true);
    setSyncToast(null);
    try {
      const res = await api.syncSession(session.id, { kind: 'sync' });
      if (res.review) {
        if (res.review.alreadyUpToDate) {
          setSyncToast('Already up to date with the live site.');
        } else if (res.review.status === 'applied') {
          setSyncToast(res.review.summary);
          reloadPreview(true, 'site_update');
        } else {
          setSyncReview(res.review);
          reloadPreview(true, 'site_update');
        }
        setUpstreamNotice((prev) => (prev ? { ...prev, behind: false, heldOverlap: undefined } : prev));
        await loadSessionMeta();
      }
    } catch (err) {
      setSyncToast(err instanceof Error ? err.message : "Couldn't get the latest updates.");
    } finally {
      setSyncing(false);
    }
  };

  useEffect(() => {
    if (!session || !canChat || session.status !== 'running') return;
    let cancelled = false;
    const checkAndAutoSync = async () => {
      if (cancelled || live.busy || showPublish || syncing) return;
      try {
        const up = await api.getUpstreamStatus(session.id);
        if (cancelled) return;
        setUpstreamNotice({
          behind: up.behind,
          newerCount: up.newerCommits.length,
          coEditors: isBrowseOnly
            ? []
            : up.coEditors.map((c) => ({
                sessionId: c.sessionId,
                ownerName: c.ownerName,
                title: c.title,
                overlappingFiles: c.overlappingFiles ?? [],
              })),
        });
        // Auto-sync silently only for edit drafts — Browse & Ask waits for explicit user Refresh click
        if (up.behind && session.canEdit && !isBrowseOnly && !live.busy && !showPublish) {
          const res = await api.syncSession(session.id, { kind: 'sync', autoSyncOnly: true });
          if (cancelled) return;
          if (res.heldForUser) {
            setUpstreamNotice((prev) =>
              prev ? { ...prev, behind: true, heldOverlap: res.overlapCount ?? 1 } : prev,
            );
          } else if (res.review && !res.review.alreadyUpToDate) {
            if (res.review.status === 'ready_for_review') {
              setSyncReview(res.review);
            } else {
              setSyncToast(res.review.summary);
            }
            setUpstreamNotice((prev) =>
              prev ? { ...prev, behind: false, newerCount: 0, heldOverlap: undefined } : prev,
            );
            reloadPreview(true, 'site_update');
            await loadSessionMeta();
          } else if (res.review?.alreadyUpToDate) {
            setUpstreamNotice((prev) =>
              prev ? { ...prev, behind: false, newerCount: 0, heldOverlap: undefined } : prev,
            );
          }
        }
      } catch (err) {
        // non-fatal: the next focus/visibility change retries the sync check
        reportIgnored(err, 'base-branch sync check failed');
      }
    };
    void checkAndAutoSync();
    const timer = setInterval(() => void checkAndAutoSync(), 60_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [session?.id, session?.status, session?.canEdit, canChat, isBrowseOnly, live.busy, showPublish]);

  /**
   * Full resync after lost/out-of-order WS frames (gap, runner restart, reconnect): reloads session
   * meta (incl. changes + checkpoint list, so a `checkpoint_created` missed while disconnected is
   * recovered) and the transcript/live state.
   */
  async function resyncFromServer(reason: ResyncReason): Promise<void> {
    console.info(`[halley] resyncing session state from server (${reason})`);
    await Promise.all([loadSessionMeta(), refreshTranscript()]);
    if (reason === 'epoch-change' || reason === 'server-restart-close' || reason === 'reconnect') {
      reloadPreview(false, 'reconnect');
    }
  }

  const refreshRoutes = () =>
    void api
      .getRoutes(sessionId)
      .then((rt) => setSiteRoutes(rt.routes))
      .catch((err) => console.debug('[halley] route refresh failed', err));

  function handleServerMessage(msg: ChatServerMessage): void {
    if (msg.type === 'error') {
      showErrorNotice(errorFrameText(msg));
    } else if (msg.type === 'boot_progress') {
      setBootProgress(msg.progress);
      if (msg.progress.crashLoop) {
        crashLoopHaltedRef.current = true;
      }
      if (msg.progress.stage === 'ready') {
        setAstroReady(true);
      }
      if (
        (msg.progress.stage === 'ready' && sessionStatusRef.current !== 'running') ||
        (msg.progress.stage === 'error' && sessionStatusRef.current !== 'error')
      ) {
        void loadSessionMeta();
      }
    } else if (msg.type === 'session_state_sync') {
      setAstroReady(msg.astroReady);
      setPreviewPaused({ paused: msg.previewPaused, reason: msg.previewPauseReason });
      postToPreview({
        type: 'halley:lock',
        locked: msg.workspaceLocked,
        reason: msg.lockedFile,
      });
      if (msg.publishProgress) {
        setPublishProgress(msg.publishProgress);
      }
      if (msg.mergeReview) {
        setSyncReview(msg.mergeReview);
      }
      if (msg.checks) applySiteChecks(msg.checks);
    } else if (msg.type === 'preview_paused') {
      setPreviewPaused({ paused: msg.paused, reason: msg.reason });
    } else if (msg.type === 'checks_state') {
      applySiteChecks(msg.checks);
    } else if (msg.type === 'transcript_state') {
      applyTranscriptFrame(msg);
    } else if (msg.type === 'workspace_lock') {
      postToPreview({ type: 'halley:lock', locked: msg.locked, reason: msg.file });
    } else if (msg.type === 'checkpoint_created') {
      setChangedCount(msg.changedFilesCount);
      setCheckpoints((prev) => [msg.checkpoint, ...prev.filter((c) => c.sha !== msg.checkpoint.sha)]);
      clearStaleFailedPublish();
      if (msg.origin === 'inline' || msg.checkpoint.summary.startsWith('Inline edit in ')) {
        // Inline text, style, image, link, structural, and undo/redo mutations already updated the DOM in-place.
      } else if (msg.origin === 'ai' && earlyReloadCleanRef.current) {
        // The preview was already reloaded when run_checks started and nothing changed since:
        // this end-of-run checkpoint only commits what is already on screen.
        earlyReloadCleanRef.current = false;
      } else if (msg.origin === 'ai' && (live.busy || prevBusyRef.current)) {
        // Defer reload to the single post-turn completion handler so the iframe never reloads twice.
        hadMutatingToolRef.current = true;
      } else {
        reloadPreview(false, 'checkpoint');
      }
      if (sessionKindRef.current === 'revert') {
        void loadSessionMeta();
      }
    } else if (msg.type === 'session_meta_updated') {
      void loadSessionMeta();
    } else if (msg.type === 'publish_state') {
      setPublishProgress(msg.payload);
      if (msg.payload.state === 'published' || msg.payload.state === 'deploying_pages') {
        void loadSessionMeta();
      }
    } else if (msg.type === 'spend_status') {
      setSpend({
        spentTodayUsd: msg.spentTodayUsd,
        dailyCapUsd: msg.dailyCapUsd,
        extraGrantedUsd: msg.extraGrantedUsd,
        capped: msg.capped,
      });
    } else if (msg.type === 'page_request_state') {
      const pr = msg.pageRequest;
      upsertPageRequest(pr);
      postToPreview({
        type: 'halley:page-progress',
        route: pr.route,
        status: pr.status,
        message: pageStatusText(pr.status),
      });
      if (msg.autoNavigate) {
        navigatePreview(pr.route);
        autoNavigatedRouteRef.current = pr.route;
        refreshRoutes();
      } else if (pr.status === 'done') {
        refreshRoutes();
        if (autoNavigatedRouteRef.current === pr.route) {
          // We navigated here while the page was still being written: the preview can land back on
          // the previous page (the new file didn't exist yet), or still be on its way. Load it afresh
          // now that it is finished, rather than reloading whatever document the frame holds.
          navigatePreview(pr.route);
        } else if (pr.route === currentRouteRef.current) {
          reloadPreview(true, 'page_action');
        }
        if (autoNavigatedRouteRef.current === pr.route) autoNavigatedRouteRef.current = null;
      }
    } else if (msg.type === 'page_requests_sync') {
      replacePageRequests(msg.pageRequests);
    }
  }

  // Reload iframe smoothly once Astro dev resumes after a paused verification run
  const isPreviewPaused = previewPaused.paused;
  useEffect(() => {
    if (prevPreviewPausedRef.current && !isPreviewPaused) {
      reloadPreview(true, 'resumed');
    }
    prevPreviewPausedRef.current = isPreviewPaused;
  }, [isPreviewPaused]);

  // Track mutating tools during an agent run, refresh preview/metadata when the run completes,
  // and auto-navigate to a newly created single route if the user hasn't navigated away.
  useEffect(() => {
    if (live.busy) {
      if (!prevBusyRef.current) {
        runStartEntryCountRef.current = entries.length;
        runStartRoutesRef.current = siteRoutes.length > 0 ? new Set(siteRoutes.map((r) => r.route)) : null;
        runStartedAtRef.current = Date.now();
        reloadedEntryCountRef.current = entries.length;
        checksReloadDoneRef.current = false;
        earlyReloadCleanRef.current = false;
      }
      const mutatingActive = live.activeTools.some((t) => MUTATING_TOOLS.has(t.name));
      if (mutatingActive) {
        hadMutatingToolRef.current = true;
        earlyReloadCleanRef.current = false;
      }
      const checksActive = live.activeTools.some((t) => t.name === 'run_checks');
      if (!checksActive) {
        checksReloadDoneRef.current = false;
      } else if (!checksReloadDoneRef.current && !mutatingActive && !isPreviewPaused) {
        checksReloadDoneRef.current = true;
        const mutatedSinceReload =
          hadMutatingToolRef.current ||
          entries
            .slice(reloadedEntryCountRef.current)
            .some((e) => e.role === 'tool' && e.toolName && MUTATING_TOOLS.has(e.toolName));
        if (mutatedSinceReload) {
          refreshPreview();
          hadMutatingToolRef.current = false;
          reloadedEntryCountRef.current = entries.length;
          earlyReloadCleanRef.current = true;
        }
      }
    } else if (prevBusyRef.current) {
      const completedMutatingTool = entries
        .slice(reloadedEntryCountRef.current)
        .some((e) => e.role === 'tool' && e.toolName && MUTATING_TOOLS.has(e.toolName));
      const shouldReload = hadMutatingToolRef.current || completedMutatingTool || !wsConnected || pageError !== null;
      const beforeRoutes = runStartRoutesRef.current;
      const startedAt = runStartedAtRef.current;
      hadMutatingToolRef.current = false;
      runStartRoutesRef.current = null;

      void loadSessionMeta().then((updatedRoutes) => {
        if (beforeRoutes && updatedRoutes && lastNavigationAtRef.current < startedAt) {
          const added = updatedRoutes.filter((r) => !beforeRoutes.has(r.route));
          if (added.length === 1 && added[0] && added[0].route !== currentRoute) {
            navigatePreview(added[0].route);
            return;
          }
        }
        if (shouldReload) {
          refreshPreview();
        }
      });

      // On phones, if the chat card is closed when Halley finishes, show a 4s one-line toast next to the bubble.
      if (isMobile && !mobileChatOpen) {
        const lastReply = [...entries]
          .reverse()
          .find((e) => e.role === 'assistant' && !e.isIntermediate && e.text.trim());
        const firstLine = (lastReply?.text ?? '')
          .split('\n')
          .map((l) => l.replace(/[*_`#>-]/g, '').trim())
          .find(Boolean);
        const toastText = firstLine
          ? firstLine.length > 48
            ? `${firstLine.slice(0, 47)}…`
            : firstLine
          : 'Finished updating';
        setMobileCompletionToast(toastText);
        if (completionToastTimerRef.current) clearTimeout(completionToastTimerRef.current);
        completionToastTimerRef.current = setTimeout(() => {
          setMobileCompletionToast(null);
        }, 4200);
      }
    }
    prevBusyRef.current = live.busy;
  }, [live.busy, live.activeTools, entries.length, wsConnected, isMobile, mobileChatOpen, isPreviewPaused]);

  useEffect(() => {
    return () => {
      if (completionToastTimerRef.current) clearTimeout(completionToastTimerRef.current);
    };
  }, []);

  // Resync session, transcript, and WebSocket when returning from backgrounding the mobile browser
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      void loadSessionMeta();
      void refreshTranscript().catch((err) => reportIgnored(err, 'transcript refresh failed'));
      if (!crashLoopHaltedRef.current && !isOpen()) {
        reconnect();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [sessionId]);

  // Fallback dismissal if user taps the iframe before halley:ready registers our pointerdown listener
  useEffect(() => {
    if (!isMobile || !mobileChatOpen) return;
    const onBlur = () => {
      if (document.activeElement === iframeRef.current) {
        setMobileChatOpen(false);
      }
    };
    window.addEventListener('blur', onBlur);
    return () => window.removeEventListener('blur', onBlur);
  }, [isMobile, mobileChatOpen]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [entries.length, live.streamingText]);

  // Numbered markers in the preview for attached elements on the *current* route
  // (keeps global element group numbers sequential without skipping when multiple phrases share an element).
  useEffect(() => {
    const uniqueElements = [...new Set(chips.map((x) => elementKey(x)))];
    const seen = new Set<string>();
    const pins: Array<{ key: string; n: number }> = [];
    for (const c of chips) {
      if (c.route !== currentRoute) continue;
      const key = elementKey(c);
      if (seen.has(key)) continue;
      seen.add(key);
      pins.push({ key, n: uniqueElements.indexOf(key) + 1 });
    }
    setPreviewPins(pins);
  }, [chips, currentRoute]);

  // Play the fly-to-chat animation once the (new or existing) chip is in the DOM.
  useLayoutEffect(() => {
    const pending = pendingFlightRef.current;
    if (!pending) return;
    const activeChipRow = isMobile ? mobileChipRowRef.current : chipRowRef.current;
    const chipEl = activeChipRow?.querySelector<HTMLElement>(
      `[data-chip-key="${CSS.escape(pending.chipKey)}"]`,
    );
    if (!chipEl) return;
    pendingFlightRef.current = null;
    flyToChip({
      from: pending.from,
      chipEl,
      composerEl: isMobile ? mobileComposerRef.current : composerRef.current,
      label: pending.label,
      onLanded: () => (isMobile ? mobileTextareaRef.current : textareaRef.current)?.focus(),
    });
  }, [flightNonce, isMobile, mobileChatOpen]);

  // Keep placeholder progress synced whenever the preview lands on a newly created page
  useEffect(() => {
    const active = Object.values(pageRequestsMap)
      .filter((pr) => pr.route === currentRoute)
      .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))[0];
    if (!active) return;
    postToPreview({
      type: 'halley:page-progress',
      route: active.route,
      status: active.status,
      message: pageStatusText(active.status),
    });
  }, [currentRoute, pageRequestsMap]);

  const handleRetryPageRequest = async (pageRequestId: string) => {
    const res = await api.retryPageRequest(sessionId, pageRequestId, shownViewport);
    if (res.pageRequest) {
      upsertPageRequest(res.pageRequest);
    }
  };

  const handleDeletePage = async (route: string) => {
    await api.deletePage(sessionId, route);
    if (currentRoute === route) {
      navigatePreview('/');
    }
    await loadSessionMeta();
  };

  const openNewPageWizard = (initialTitle = '') => {
    setNewPageInitialTitle(initialTitle);
    setShowPageSwitcher(false);
    setShowNewPageModal(true);
  };

  const focusChipInPreview = (c: ElementContext) => {
    const key = elementKey(c);
    if (c.route !== currentRoute) {
      highlightOnNextReady(key);
      navigatePreview(c.route);
      return;
    }
    highlightInPreview(key);
    setTimeout(() => highlightInPreview(null), 1200);
  };

  const handleUndoLast = async () => {
    if (!session?.canEdit || checkpoints.length < 1) return;
    const result = await api.undoLast(sessionId);
    if (result.nothingToUndo) {
      setSyncToast('Nothing to undo.');
      return;
    }
    clearStaleFailedPublish();
    await loadSessionMeta();
    reloadPreview(true, 'undo');
  };

  const handleRestoreCheckpoint = async (sha: string) => {
    if (!session?.canEdit) return;
    await api.undoCheckpoint(sessionId, sha);
    setShowHistory(false);
    clearStaleFailedPublish();
    await loadSessionMeta();
    reloadPreview(true, 'undo');
  };

  // Memoized derived data (must stay above the early return below).
  const transcriptBlocks = useMemo(
    () => groupTranscriptEntries(entries, persona === 'non-technical'),
    [entries, persona],
  );
  const knownRoutes = useMemo(() => new Set(siteRoutes.map((r) => r.route)), [siteRoutes]);
  const liveVisibilityByRoute = useMemo(
    () => new Map(siteRoutes.map((r) => [r.route, entryVisibility(r)])),
    [siteRoutes],
  );
  const navigatePreviewStable = useStableCallback(navigatePreview);
  const handleRetryPageRequestStable = useStableCallback(handleRetryPageRequest);
  const handleDeletePageStable = useStableCallback(handleDeletePage);
  const noticeText = errorNotice?.text ?? metaError;
  const overlays = (
    <>
      {noticeText && (
        <ErrorNoticeBanner
          text={noticeText}
          onDismiss={() => {
            if (errorNotice) setErrorNotice(null);
            else setMetaError(null);
          }}
        />
      )}
      {session && (
        <WsConnectionIndicator status={wsStatus} onRetry={reconnect} />
      )}
    </>
  );

  if (!session) {
    if (initialLoadError) {
      const isNotFound = initialLoadError.status === 404 || /not found|404/i.test(initialLoadError.message);
      if (isNotFound) {
        const isContrib = !user.isAdmin && !user.isStaffEditor && user.role === 'contributor';
        return (
          <>
            {overlays}
            <div className="flex min-h-dvh flex-col items-center justify-center bg-[#FAF9F7] px-6 py-14 text-center">
              <div className="flex h-11 w-11 items-center justify-center rounded-full bg-stone-100 text-stone-600">
                <Lock className="h-5 w-5" />
              </div>
              <h1 className="mt-4 text-base font-semibold text-stone-900">
                This draft isn&apos;t available
              </h1>
              <p className="mt-1.5 max-w-md text-sm text-stone-600">
                It may have been removed, or it may be an unpublished draft you don&apos;t have access to.
                {isContrib ? ' You can view your own proposals and published pages anytime.' : ''}
              </p>
              <button
                type="button"
                onClick={onBack}
                className="mt-5 inline-flex items-center gap-2 rounded-xl bg-stone-900 px-4 py-2.5 text-xs font-semibold text-white hover:bg-stone-800"
              >
                <ArrowLeft className="h-3.5 w-3.5" />
                {isContrib ? 'Back to your proposals' : 'Back to dashboard'}
              </button>
            </div>
          </>
        );
      }
      return (
        <>
          {overlays}
          <LoadErrorScreen
            message="This draft didn't open."
            details={initialLoadError.message}
            retryInMs={initialLoadError.retryInMs}
            onRetry={retryInitialLoad}
            onCarryOn={onBack}
            carryOnLabel="Back to dashboard"
          />
        </>
      );
    }
    return (
      <>
        {overlays}
        <div className="flex h-dvh flex-col items-center justify-center gap-3 bg-[#FAF9F7] text-sm text-stone-500">
          <Loader2 className="h-5 w-5 animate-spin text-amber-600" />
          <span>Opening your draft…</span>
        </div>
      </>
    );
  }

  if (session.volumeExpired && session.status !== 'published' && session.status !== 'merged') {
    return (
      <>
        {overlays}
        <ExpiredDraftView
          session={session}
          retentionDays={archiveRetentionDays}
          onBack={onBack}
          onOpenSession={(id) => onOpenSession(id)}
        />
      </>
    );
  }

  const isWorkspaceBooting =
    session.status === 'starting' ||
    session.status === 'sleeping' ||
    session.status === 'error' ||
    (session.status === 'running' && session.astroReady === false && !astroReady);
  const effectivePublishState = publishProgress?.state ?? session.publishState;
  const isBackgroundPublishRunning = [
    'rebasing',
    'resolving_conflicts',
    'verifying',
    'pushing_pr',
    'waiting_ci',
    'deploying_pages',
  ].includes(effectivePublishState);
  const isBackgroundPublishFailed = [
    'failed_checks',
    'failed_conflict',
    'failed_ci',
    'failed_deploy',
  ].includes(effectivePublishState);
  const baseSuffix = session.astroBase === '/' ? '' : session.astroBase.replace(/\/$/, '');
  const previewSrc = `/p/${session.id}${baseSuffix}${previewStartPageRef.current === '/' ? '/' : previewStartPageRef.current}`;
  const spendPct = Math.min(100, (spend.spentTodayUsd / Math.max(0.01, spend.dailyCapUsd + spend.extraGrantedUsd)) * 100);
  const failedPageRequest = Object.values(pageRequestsMap).find(
    (pr) => pr.status === 'failed' || pr.status === 'capped',
  );
  // The phone chat card shows the new-page card of the latest turn. When that is the page that
  // failed, its card (with Retry and Delete) is already on screen and needs no notice above it.
  const latestTurnPageRequestId = (() => {
    let lastUser = -1;
    for (let i = entries.length - 1; i >= 0; i--) {
      if (entries[i]!.role === 'user') {
        lastUser = i;
        break;
      }
    }
    let id = lastUser >= 0 ? (entries[lastUser]!.pageRequest?.pageRequestId ?? null) : null;
    for (let i = lastUser + 1; i < entries.length; i++) {
      const e = entries[i]!;
      if (e.role === 'tool' && e.pageRequest) id = e.pageRequest.pageRequestId;
    }
    return id;
  })();
  const needsMobileAttention = Boolean(
    syncReview?.status === 'needs_choices' ||
      syncReview?.status === 'ready_for_review' ||
      upstreamNotice?.heldOverlap ||
      failedPageRequest,
  );
  const mobileNotice: MobileNotice | null = (() => {
    if (
      syncReview &&
      (syncReview.status === 'needs_choices' ||
        syncReview.status === 'ready_for_review' ||
        syncReview.records.length > 0)
    ) {
      return {
        text:
          syncReview.status === 'needs_choices'
            ? 'Choose how to combine live site updates'
            : syncReview.summary,
        actionLabel: 'Review',
        onAction: () => {
          setMobileChatOpen(false);
          setMobileSheet('review');
        },
        tone: 'amber',
      };
    }
    if (upstreamNotice?.heldOverlap) {
      return {
        text: overlapNotice(upstreamNotice.heldOverlap),
        actionLabel: syncing ? 'Combining…' : OVERLAP_ACTION,
        onAction: () => void handleManualSync(),
        tone: 'amber',
      };
    }
    if (upstreamNotice?.behind && !isBrowseOnly) {
      return {
        text: newerUpdatesNotice(upstreamNotice.newerCount),
        actionLabel: syncing ? 'Updating…' : 'Get latest',
        onAction: () => void handleManualSync(),
        tone: 'amber',
      };
    }
    if (failedPageRequest && failedPageRequest.pageRequestId !== latestTurnPageRequestId) {
      return {
        text: `Page "${failedPageRequest.title}" needs attention`,
        actionLabel: 'Review',
        onAction: () => {
          setMobileChatOpen(false);
          setMobileSheet('review');
        },
        tone: 'amber',
      };
    }
    if (visibleCoEditors.length > 0) {
      const other = visibleCoEditors[0]!;
      return {
        text: formatCoEditorNotice(other),
        actionLabel: 'Close',
        onAction: () => handleDismissCoEditor(other),
        tone: 'amber',
      };
    }
    if (syncToast) {
      return {
        text: syncToast,
        actionLabel: 'Close',
        onAction: () => setSyncToast(null),
        tone: 'teal',
      };
    }
    return null;
  })();

  const handleConfirmBranchOff = async (newTitle: string) => {
    if (branchOffBusy) return;
    setBranchOffBusy(true);
    setBranchOffError(null);
    try {
      const origin = { id: session.id, title: session.title };
      const { session: dup } = await api.duplicateSession(session.id, { title: newTitle });
      setShowBranchOffModal(false);
      onOpenSession(dup.id, { copiedFrom: origin });
    } catch (err) {
      setBranchOffError(err instanceof Error ? err.message : 'Could not make a copy of this draft');
    } finally {
      setBranchOffBusy(false);
    }
  };

  const isContributorViewer = !user.isAdmin && !user.isStaffEditor && user.role === 'contributor';
  const threadCount = session.proposalCommentCount ?? 0;
  const isReviewerOnChangesRequested =
    !isContributorViewer &&
    !session.isOwner &&
    session.proposalStatus === 'changes_requested';
  const isOwnerOrOriginalOnChangesRequested =
    (session.isOwner || isContributorViewer) &&
    session.proposalStatus === 'changes_requested';
  const isWithdrawnWithThread =
    (session.proposalStatus ?? 'none') === 'none' &&
    threadCount > 0 &&
    session.status !== 'published' &&
    session.status !== 'merged';
  const hasAnyProposalThread =
    !isWorkspaceBooting &&
    !isBrowseOnly &&
    (Boolean(session.lockedForReview) ||
      Boolean(session.canReviewProposal) ||
      isOwnerOrOriginalOnChangesRequested ||
      isReviewerOnChangesRequested ||
      isWithdrawnWithThread);
  const proposalNeedsAttention =
    isOwnerOrOriginalOnChangesRequested ||
    (isReviewerOnChangesRequested && session.proposalLastComment?.authorRole === 'contributor');

  if (
    hasAnyProposalThread &&
    isReviewerOnChangesRequested &&
    session.proposalLastComment?.authorRole === 'contributor' &&
    autoExpandedThreadRef.current !== session.id
  ) {
    autoExpandedThreadRef.current = session.id;
    queueMicrotask(() => setShowProposalThread(true));
  }

  const proposalPanelStatusBanner = (() => {
    if (isOwnerOrOriginalOnChangesRequested || isReviewerOnChangesRequested) {
      return (
        <div className="flex shrink-0 items-center gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-800" />
          <span className="min-w-0 flex-1">
            <strong className="font-semibold">Changes requested</strong> by{' '}
            {session.proposalReviewedByName || 'an editor'}
            {session.proposalReviewedAt
              ? ` · ${new Date(session.proposalReviewedAt).toLocaleString()}`
              : ''}
            {isReviewerOnChangesRequested &&
              session.proposalLastComment?.authorRole === 'contributor' && (
                <span className="ml-1.5 inline-block rounded-full border border-amber-300 bg-white px-2 py-0.5 text-[10px] font-semibold text-amber-900">
                  New reply
                </span>
              )}
          </span>
        </div>
      );
    }
    if (session.lockedForReview) {
      return (
        <div className="flex shrink-0 items-center gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-800">
          <Lock className="h-3.5 w-3.5 shrink-0 text-slate-600" />
          <span>
            <strong className="font-semibold">Submitted for review</strong> — edits paused while editors review.
          </span>
        </div>
      );
    }
    if (session.canReviewProposal) {
      return (
        <div className="flex shrink-0 items-center gap-2 border-b border-[#E7E5E4] bg-stone-50 px-4 py-2.5 text-xs text-stone-800">
          <span>
            Proposed by <strong className="font-semibold text-stone-900">{session.ownerName}</strong>
            {session.proposalSubmittedAt
              ? ` · ${new Date(session.proposalSubmittedAt).toLocaleString()}`
              : ''}
          </span>
        </div>
      );
    }
    if (isWithdrawnWithThread) {
      return (
        <div className="shrink-0 border-b border-[#E7E5E4] bg-stone-50 px-4 py-2 text-xs text-stone-700">
          Prior review notes are saved while you revise this draft.
        </div>
      );
    }
    return null;
  })();

  const proposalThreadElement = hasAnyProposalThread ? (
    <ProposalThread
      sessionId={session.id}
      variant="panel"
      statusBanner={proposalPanelStatusBanner}
      refreshKey={`${threadCount}:${session.proposalLastComment?.createdAt ?? ''}:${session.lastActiveAt}`}
      isContributorView={isContributorViewer}
      readOnly={session.status === 'published' || session.status === 'merged'}
      authorName={session.ownerName}
      onHide={() => setShowProposalThread(false)}
      onCommentPosted={() => void loadSessionMeta()}
    />
  ) : null;

  return (
    <div className="flex h-dvh w-full max-w-full flex-col overflow-x-clip bg-[#FAF9F7]">
      {overlays}
      {isMobile ? (
      /* Mobile Top Bar (< 640px): single compact 48px row guaranteed to fit >=320px without overflow */
      <header
        className="flex min-h-[48px] w-full max-w-full min-w-0 shrink-0 items-center justify-between gap-1 overflow-x-clip border-b border-[#E7E5E4] bg-white px-1.5"
        style={{ paddingTop: 'env(safe-area-inset-top)' }}
      >
        <button
          type="button"
          onClick={onBack}
          aria-label="All edits"
          title="All edits"
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-stone-100 text-stone-700 hover:bg-stone-200/80 hover:text-stone-900"
        >
          <LayoutGrid className="h-4 w-4" />
        </button>

        <span aria-hidden="true" className="mx-0.5 h-5 w-px shrink-0 bg-stone-200" />

        <button
          type="button"
          onClick={async () => {
            setMobileChatOpen(false);
            setMobileSheet('pages');
            try {
              const rt = await api.getRoutes(sessionId);
              setSiteRoutes(rt.routes);
            } catch (err) {
              reportIgnored(err, 'route list refresh failed; showing cached routes');
            }
          }}
          aria-label="Switch page"
          data-help-id="page.switcher"
          className="inline-flex min-h-[34px] min-w-0 flex-1 items-center justify-between gap-1 rounded-lg border border-stone-200 bg-[#FAF9F7] px-2 py-1 font-mono text-[11px] text-stone-800"
        >
          <span className="truncate">{currentRoute}</span>
          <ChevronDown className="h-3 w-3 shrink-0 text-stone-400" />
        </button>

        {session.canEdit && !isWorkspaceBooting && (
          <div
            role="group"
            aria-label="Preview mode"
            className="grid h-[30px] w-[120px] shrink-0 grid-cols-2 gap-0.5 rounded-lg bg-[#EFECE7] p-[2.5px]"
          >
            <button
              type="button"
              onClick={() => setMode('browse')}
              aria-pressed={mode === 'browse'}
              className={`inline-flex items-center justify-center rounded-md text-[11px] whitespace-nowrap transition ${
                mode === 'browse'
                  ? 'bg-white font-semibold text-stone-900 shadow-[0_1px_2px_rgba(28,25,23,0.08)] ring-1 ring-stone-900/[0.06]'
                  : 'font-medium text-stone-600'
              }`}
            >
              Browse
            </button>
            <button
              type="button"
              data-help-id="preview.edit-mode"
              onClick={() => setMode('edit')}
              aria-pressed={mode === 'edit'}
              className={`inline-flex items-center justify-center gap-1 rounded-md text-[11px] whitespace-nowrap transition ${
                mode === 'edit'
                  ? 'bg-white font-semibold text-amber-800 shadow-[0_1px_2px_rgba(180,83,9,0.12)] ring-1 ring-amber-600/50'
                  : 'font-medium text-stone-600'
              }`}
            >
              {mode === 'edit' && <span className="h-[5px] w-[5px] shrink-0 rounded-full bg-amber-600" />}
              <span>Edit</span>
            </button>
          </div>
        )}

        {hasAnyProposalThread && (
          <button
            type="button"
            onClick={() => {
              setMobileChatOpen(false);
              setShowProposalThread((v) => !v);
            }}
            aria-pressed={showProposalThread}
            aria-label={`Review notes${threadCount > 0 ? ` (${threadCount})` : ''}`}
            className={`inline-flex min-h-[34px] shrink-0 items-center gap-1 rounded-lg border px-2 py-1 text-[11px] font-semibold transition ${
              showProposalThread
                ? 'border-stone-300 bg-stone-100 text-stone-900 shadow-inner'
                : proposalNeedsAttention
                  ? 'border-amber-400/70 bg-amber-50 text-amber-900'
                  : 'border-stone-200 bg-white text-stone-700'
            }`}
          >
            {!showProposalThread && proposalNeedsAttention && (
              <span className="h-1.5 w-1.5 rounded-full bg-amber-600" aria-hidden="true" />
            )}
            <MessageSquare className="h-3.5 w-3.5" />
            {threadCount > 0 && <span>{threadCount}</span>}
          </button>
        )}

        {isBrowseOnly ? (
          <button
            type="button"
            disabled={live.busy}
            title={live.busy ? 'Wait for Halley to finish' : 'Start a website edit'}
            onClick={() => {
              setMobileChatOpen(false);
              openPromoteModal();
            }}
            className="inline-flex min-h-[34px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-stone-900 px-2.5 py-1 text-[11px] font-semibold text-white disabled:opacity-45"
          >
            Start editing
          </button>
        ) : session.canSubmitProposal ? (
          <button
            type="button"
            disabled={live.busy || changedCount === 0}
            title={
              live.busy
                ? 'Wait for Halley to finish'
                : changedCount === 0
                  ? 'Make at least one change before submitting for review'
                  : undefined
            }
            onClick={() => {
              setMobileChatOpen(false);
              setShowSubmitProposal(true);
            }}
            className="inline-flex min-h-[34px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-stone-900 px-2.5 py-1 text-[11px] font-semibold text-white disabled:opacity-45"
          >
            <Send className="h-3 w-3" />
            {session.proposalStatus === 'changes_requested' ? 'Resubmit' : 'Submit'}
          </button>
        ) : session.canWithdrawProposal ? (
          <button
            type="button"
            disabled={withdrawingProposal}
            onClick={async () => {
              setWithdrawingProposal(true);
              try {
                const { session: updated } = await api.withdrawProposal(session.id);
                setSession(updated);
              } catch (err) {
                setErrorNotice({ id: Date.now(), text: errorMessage(err, 'Could not withdraw proposal') });
              } finally {
                setWithdrawingProposal(false);
              }
            }}
            className="inline-flex min-h-[34px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-[11px] font-semibold text-stone-800 disabled:opacity-45"
          >
            {withdrawingProposal ? 'Withdrawing…' : 'Withdraw'}
          </button>
        ) : (session.canPublish ?? session.canEdit) ? (
          <button
            type="button"
            data-help-id="editor.publish"
            onClick={() => {
              setMobileChatOpen(false);
              setShowPublish(true);
            }}
            className={`inline-flex min-h-[34px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg px-2 py-1 text-[11px] font-semibold text-white ${
              isBackgroundPublishFailed ? 'bg-amber-700' : 'bg-stone-900'
            }`}
          >
            {effectivePublishState === 'published' ? (
              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
            ) : isBackgroundPublishRunning ? (
              <>
                <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-300" />
                {effectivePublishState === 'deploying_pages' ? 'Updating live site…' : 'Publishing…'}
              </>
            ) : isBackgroundPublishFailed ? (
              <>
                <AlertTriangle className="h-3.5 w-3.5 text-amber-200" />
                Review
              </>
            ) : (
              <>Publish{changedCount > 0 ? ` · ${changedCount}` : ''}</>
            )}
          </button>
        ) : session.status === 'merged' && isBackgroundPublishRunning ? (
          <button
            type="button"
            onClick={() => {
              setMobileChatOpen(false);
              setShowPublish(true);
            }}
            className="inline-flex min-h-[34px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-stone-900 px-2 py-1 text-[11px] font-semibold text-white"
          >
            <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-300" />
            Updating live site…
          </button>
        ) : session.status === 'published' || session.status === 'merged' ? (
          <>
          <button
            type="button"
            onClick={() => setBrowsingArchive(false)}
            className="inline-flex min-h-[34px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-stone-200 bg-white px-2 py-1 text-[11px] font-semibold text-stone-800"
          >
            <Camera className="h-3.5 w-3.5" />
            Changes
          </button>
          <button
            type="button"
            onClick={async () => {
              const { session: cont } = await api.duplicateSession(session.id);
              onOpenSession(cont.id);
            }}
            className="inline-flex min-h-[34px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-stone-900 px-2 py-1 text-[11px] font-semibold text-white"
          >
            Continue
          </button>
          </>
        ) : null}

        <button
          type="button"
          onClick={() => {
            setMobileChatOpen(false);
            setMobileSheet('menu');
          }}
          aria-label="More actions"
          data-help-id="editor.more"
          className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-stone-600 hover:bg-stone-100"
        >
          <MoreHorizontal className="h-5 w-5" />
        </button>
      </header>
      ) : (
      /* Desktop Top Bar (>= 640px) */
      <header className="flex h-[52px] shrink-0 items-center justify-between border-b border-[#E7E5E4] bg-white px-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBack}
            aria-label="All edits"
            className="rounded-lg p-1.5 text-stone-500 hover:bg-stone-100 hover:text-stone-900"
            title="All edits"
          >
            <ArrowLeft className="h-4 w-4" />
          </button>
          <EditableSessionTitle
            title={session.title}
            editable={canChat}
            onRename={renameSession}
            onError={(err) => showErrorNotice(`Couldn't rename ${isBrowseOnly ? 'this chat' : 'this draft'}: ${errorMessage(err)}`)}
          />
          {isBrowseOnly && (
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-stone-200 bg-stone-100 px-2.5 py-0.5 text-xs font-medium text-stone-700">
              <Eye className="h-3.5 w-3.5 text-stone-500" />
              Read-only
            </span>
          )}
          {session.activeModelLabel && (
            <span
              title="Using a deeper review mode while optimizing your site"
              className="inline-flex shrink-0 items-center gap-1 rounded-full border border-amber-200 bg-amber-50 px-2.5 py-0.5 text-[11px] font-semibold text-amber-900"
            >
              Site optimization in progress
            </span>
          )}
          {/* Not on your own proposal while it waits for review (the strip below says why editing
              is paused), and not while the live site updates (the button on the right says so) */}
          {!session.canEdit && !isBrowseOnly && !session.lockedForReview && session.status !== 'merged' && (
            <span className="rounded-full bg-stone-100 px-2.5 py-0.5 text-xs font-medium text-stone-600">
              {session.status === 'published' ? 'Published archive' : `Read-only (${session.ownerName})`}
            </span>
          )}
        </div>

        <div className="flex items-center gap-2">
          {isBrowseOnly && (
            <button
              type="button"
              disabled={live.busy}
              title={live.busy ? 'Wait for Halley to finish' : 'Start a website edit'}
              onClick={() => openPromoteModal()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-stone-900 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-stone-800 disabled:opacity-45"
            >
              Start editing
            </button>
          )}
          {(session.status === 'published' || session.status === 'merged') && (
            <>
              <button
                type="button"
                onClick={() => setBrowsingArchive(false)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-800 hover:bg-stone-50"
              >
                <Camera className="h-3.5 w-3.5" />
                What changed
              </button>
              <button
                type="button"
                onClick={async () => {
                  const { session: cont } = await api.duplicateSession(session.id);
                  onOpenSession(cont.id);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-800 hover:bg-stone-50"
              >
                <Copy className="h-3.5 w-3.5" />
                Continue editing
              </button>
              {session.canReviewEmails && <ScheduleFollowUp sessionId={session.id} onOpenSession={(id) => onOpenSession(id)} />}
              {session.mergedSha && (
                <button
                  type="button"
                  onClick={() => {
                    setShowUndoPubModal(true);
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-medium text-stone-700 hover:border-red-300 hover:text-red-700"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Undo publication
                </button>
              )}
              {session.status === 'merged' && (
                isBackgroundPublishRunning ? (
                  <button
                    type="button"
                    onClick={() => setShowPublish(true)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-stone-800"
                  >
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-300" />
                    Updating live site…
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={async () => {
                      await api.retryDeploy(session.id);
                      await loadSessionMeta();
                    }}
                    className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs font-semibold text-amber-900 hover:bg-amber-100"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    Check again
                  </button>
                )
              )}
            </>
          )}

          {!session.canEdit && !session.lockedForReview && !session.canReviewProposal && !isBrowseOnly && session.status !== 'published' && session.status !== 'merged' && (
            <>
              <button
                type="button"
                onClick={async () => {
                  const { session: dup } = await api.duplicateSession(session.id);
                  onOpenSession(dup.id);
                }}
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-3 py-1.5 text-xs font-semibold text-stone-800 hover:bg-stone-50"
              >
                <Copy className="h-3.5 w-3.5" />
                Copy to my drafts
              </button>
            </>
          )}

          {session.canTakeOver && session.canEdit && (
            <button
              type="button"
              onClick={async () => {
                await api.takeoverSession(session.id);
                setTakeoverPrompt(false);
                await loadSessionMeta();
              }}
              title={`Take over this draft from ${session.ownerName}: it becomes yours to finish and publish`}
              className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold ${
                takeoverPrompt ? 'bg-amber-600 text-white hover:bg-amber-700' : 'border border-stone-200 bg-white text-stone-800 hover:bg-stone-50'
              }`}
            >
              Take over
            </button>
          )}

          {session.canEdit && (
            <>
              {/* Under 768 px there is no room for its label, so there it moves into the … menu. */}
              <button
                type="button"
                disabled={syncing || live.busy}
                data-help-id="chat.get-latest"
                onClick={() => void handleManualSync()}
                title="Bring in the latest updates from the live site"
                className="hidden md:inline-flex items-center gap-1 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-40"
              >
                {syncing ? <RefreshCw className="h-3.5 w-3.5 animate-spin" /> : <ArrowDownToLine className="h-3.5 w-3.5" />}
                <span>{syncing ? 'Updating…' : 'Get latest'}</span>
              </button>

              <div ref={historyMenuRef} className="relative flex items-center">
                <button
                  type="button"
                  disabled={checkpoints.length < 1}
                  data-help-id="chat.undo"
                  onClick={handleUndoLast}
                  title="Undo last change"
                  aria-label="Undo last change"
                  className="inline-flex items-center gap-1 rounded-l-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-medium text-stone-700 hover:bg-stone-50 disabled:opacity-40"
                >
                  <Undo2 className="h-3.5 w-3.5" />
                  <span className="xl:hidden">Undo</span>
                  <span className="hidden xl:inline">Undo last change</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setShowMoreMenu(false);
                    setShowHistory(!showHistory);
                  }}
                  title="Version history"
                  className="rounded-r-lg border border-l-0 border-stone-200 bg-white px-2 py-1.5 text-stone-600 hover:bg-stone-50"
                >
                  <History className="h-3.5 w-3.5" />
                </button>

                {showHistory && (
                  <div className="absolute right-0 top-10 z-40 w-72 rounded-xl border border-stone-200 bg-white p-2 shadow-lg">
                    <p className="px-2 py-1 text-xs font-semibold text-stone-600">
                      Version history
                    </p>
                    <div className="max-h-64 overflow-y-auto divide-y divide-stone-100">
                      {checkpoints.length === 0 ? (
                        <p className="px-2 py-3 text-xs text-stone-500">No earlier versions yet.</p>
                      ) : (
                        checkpoints.map((c, idx) => (
                          <div key={c.sha} className="px-2 py-2 text-xs">
                            {c.isSyncBoundary && (
                              <p className="mb-1 text-[11px] font-medium text-teal-700">
                                Updated from live site · {new Date(c.timestamp).toLocaleDateString()}
                              </p>
                            )}
                            <div className="flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <p className="truncate font-medium text-stone-800">{plainChangeSummary(c.summary, persona)}</p>
                                <p className="text-[11px] text-stone-400">
                                  {new Date(c.timestamp).toLocaleTimeString()}
                                </p>
                              </div>
                              {idx > 0 && (
                                <button
                                  type="button"
                                  onClick={() => handleRestoreCheckpoint(c.sha)}
                                  className="shrink-0 rounded border border-stone-200 px-2 py-0.5 text-[11px] font-medium text-stone-700 hover:bg-stone-50"
                                >
                                  Restore
                                </button>
                              )}
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>
            </>
          )}

          <div ref={moreMenuRef} className="relative">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={showMoreMenu}
              aria-label="More actions"
              title="More actions"
              onClick={() => {
                setShowHistory(false);
                setShowMoreMenu((v) => !v);
              }}
              className={`inline-flex items-center justify-center rounded-lg border px-2 py-1.5 text-xs font-medium transition ${
                showMoreMenu
                  ? 'border-stone-300 bg-stone-200/80 text-stone-900 shadow-inner'
                  : 'border-stone-200 bg-white text-stone-600 hover:bg-stone-50 hover:text-stone-900'
              }`}
            >
              {syncing && <RefreshCw className="h-3.5 w-3.5 animate-spin md:hidden" />}
              <MoreHorizontal className={`h-3.5 w-3.5 ${syncing ? 'hidden md:block' : ''}`} />
            </button>

            {showMoreMenu && (
              <div
                role="menu"
                aria-label="More actions"
                className="absolute right-0 top-10 z-40 w-64 rounded-xl border border-stone-200 bg-white p-1.5 shadow-[0_14px_32px_rgba(28,25,23,0.12),0_2px_6px_rgba(28,25,23,0.04)]"
              >
                {session.canEdit && (
                  <div className="md:hidden">
                    <button
                      type="button"
                      role="menuitem"
                      disabled={syncing || live.busy}
                      data-help-id="chat.get-latest"
                      onClick={() => {
                        setShowMoreMenu(false);
                        void handleManualSync();
                      }}
                      className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition hover:bg-stone-100 disabled:opacity-40"
                    >
                      {syncing ? (
                        <RefreshCw className="mt-0.5 h-3.5 w-3.5 shrink-0 animate-spin text-stone-600" />
                      ) : (
                        <ArrowDownToLine className="mt-0.5 h-3.5 w-3.5 shrink-0 text-stone-600" />
                      )}
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold text-stone-900">
                          {syncing ? 'Updating…' : 'Get latest'}
                        </span>
                        <span className="mt-0.5 block text-[11px] text-stone-500">
                          Bring in the latest updates from the live site
                        </span>
                      </span>
                    </button>
                    <div className="my-1.5 h-px bg-stone-100" />
                  </div>
                )}
                {session.canEdit && !isContributorViewer && (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setShowMoreMenu(false);
                        setBranchOffError(null);
                        setShowBranchOffModal(true);
                      }}
                      className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition hover:bg-stone-100"
                    >
                      <Copy className="mt-0.5 h-3.5 w-3.5 shrink-0 text-stone-600" />
                      <span className="min-w-0">
                        <span className="block text-xs font-semibold text-stone-900">
                          Make a copy…
                        </span>
                        <span className="mt-0.5 block whitespace-nowrap text-[11px] text-stone-500">
                          Start a new draft from this one
                        </span>
                      </span>
                    </button>
                    <div className="my-1.5 h-px bg-stone-100" />
                  </>
                )}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setShowMoreMenu(false);
                    help.open({ source: 'menu' });
                  }}
                  className="flex w-full items-start gap-2.5 rounded-lg px-2.5 py-2 text-left transition hover:bg-stone-100"
                >
                  <LifeBuoy className="mt-0.5 h-3.5 w-3.5 shrink-0 text-stone-600" />
                  <span className="min-w-0">
                    <span className="block text-xs font-semibold text-stone-900">Help</span>
                    <span className="mt-0.5 block text-[11px] text-stone-500">With Halley itself, not the website</span>
                  </span>
                </button>
              </div>
            )}
          </div>

          {hasAnyProposalThread && (
            <>
              <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-stone-200" />
              <button
                type="button"
                onClick={() => setShowProposalThread((v) => !v)}
                aria-pressed={showProposalThread}
                className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                  showProposalThread
                    ? 'border-stone-300 bg-stone-100 text-stone-900 shadow-inner'
                    : proposalNeedsAttention
                      ? 'border-amber-400/70 bg-amber-50 text-amber-900 hover:bg-amber-100/70'
                      : 'border-stone-200 bg-white text-stone-700 hover:bg-stone-50'
                }`}
              >
                {!showProposalThread && proposalNeedsAttention && (
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-600" aria-hidden="true" />
                )}
                <MessageSquare className="h-3.5 w-3.5" />
                <span>Review notes{threadCount > 0 ? ` · ${threadCount}` : ''}</span>
              </button>
            </>
          )}

          {session.canSubmitProposal ? (
            <button
              type="button"
              disabled={live.busy || changedCount === 0}
              title={
                live.busy
                  ? 'Wait for Halley to finish'
                  : changedCount === 0
                    ? 'Make at least one change before submitting for review'
                    : `${changedCount} page change${changedCount === 1 ? '' : 's'} ready to submit`
              }
              onClick={() => setShowSubmitProposal(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-stone-900 px-3.5 py-1.5 text-xs font-semibold text-white transition hover:bg-stone-800 disabled:opacity-45"
            >
              <Send className="h-3.5 w-3.5" />
              {session.proposalStatus === 'changes_requested' ? 'Review & resubmit…' : 'Review & submit…'}
            </button>
          ) : session.canWithdrawProposal ? (
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-100 px-3 py-1 text-xs font-medium text-slate-800">
                <Clock className="h-3.5 w-3.5" /> Submitted for review
              </span>
              <button
                type="button"
                disabled={withdrawingProposal}
                onClick={async () => {
                  setWithdrawingProposal(true);
                  try {
                    const { session: updated } = await api.withdrawProposal(session.id);
                    setSession(updated);
                  } catch (err) {
                    setErrorNotice({ id: Date.now(), text: errorMessage(err, 'Could not withdraw proposal') });
                  } finally {
                    setWithdrawingProposal(false);
                  }
                }}
                className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-800 hover:bg-stone-50 disabled:opacity-45"
              >
                {withdrawingProposal ? 'Withdrawing…' : 'Withdraw to edit'}
              </button>
            </div>
          ) : session.canReviewProposal ? (
            <div className="flex items-center gap-2">
              {/* Back to the before/after review screen, as a published edit has. A reviewer's
                  top bar is the fullest one, so below xl only the icon shows. */}
              <button
                type="button"
                onClick={() => setBrowsingProposalEditor(false)}
                title="What changed"
                aria-label="What changed"
                className="inline-flex items-center gap-1.5 rounded-lg border border-stone-200 bg-white px-2.5 py-1.5 text-xs font-semibold text-stone-800 hover:bg-stone-50 xl:px-3"
              >
                <Camera className="h-3.5 w-3.5" />
                <span className="hidden xl:inline">What changed</span>
              </button>
              <button
                type="button"
                onClick={() => setShowRequestChanges(true)}
                className="rounded-lg border border-stone-300 bg-white px-3 py-1.5 text-xs font-semibold text-stone-700 hover:bg-stone-50"
              >
                Request changes
              </button>
              <button
                type="button"
                data-help-id="editor.publish"
                onClick={() => setShowPublish(true)}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold text-white transition ${
                  isBackgroundPublishFailed
                    ? 'bg-amber-700 hover:bg-amber-800'
                    : 'bg-stone-900 hover:bg-stone-800'
                }`}
              >
                <CheckCircle2 className="h-3.5 w-3.5" />
                Review &amp; publish{changedCount > 0 ? ` · ${changedCount}` : ''}
              </button>
            </div>
          ) : (session.canPublish ?? session.canEdit) ? (
            <button
              type="button"
              data-help-id="editor.publish"
              onClick={() => setShowPublish(true)}
              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold text-white transition ${
                isBackgroundPublishFailed
                  ? 'bg-amber-700 hover:bg-amber-800'
                  : 'bg-stone-900 hover:bg-stone-800'
              }`}
            >
              {effectivePublishState === 'published' ? (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" /> Published
                </>
              ) : isBackgroundPublishRunning ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-300" />
                  {effectivePublishState === 'deploying_pages' ? 'Updating live site…' : 'Publishing…'}
                </>
              ) : isBackgroundPublishFailed ? (
                <>
                  <AlertTriangle className="h-3.5 w-3.5 text-amber-200" />
                  Publish · Needs review
                </>
              ) : (
                <>
                  Publish{changedCount > 0 ? ` · ${changedCount}` : ''}
                </>
              )}
            </button>
          ) : null}
        </div>
      </header>
      )}

      {/* Slim single-row collapsed context strip (hidden while the right-side Review notes panel is open) */}
      {hasAnyProposalThread && !showProposalThread && (
        <>
          {session.lockedForReview && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50 px-4 py-2 text-xs text-slate-800">
              <div className="flex min-w-0 items-center gap-2">
                <Lock className="h-3.5 w-3.5 shrink-0 text-slate-600" />
                <span className="truncate">
                  <strong>Submitted for review</strong>
                  {session.proposalSubmittedAt
                    ? ` · ${new Date(session.proposalSubmittedAt).toLocaleString()}`
                    : ''}
                  {' — edits are paused so editors see a stable preview.'}
                </span>
              </div>
              {/* On a computer the top bar's Review notes button opens the same panel */}
              {isMobile && (
                <button
                  type="button"
                  onClick={() => setShowProposalThread(true)}
                  className="shrink-0 font-semibold text-slate-800 underline decoration-slate-400/60 underline-offset-2 hover:text-slate-950"
                >
                  Open notes →
                </button>
              )}
            </div>
          )}

          {(isOwnerOrOriginalOnChangesRequested || isReviewerOnChangesRequested) && (
            <div className="flex items-center justify-between gap-4 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
              <div className="flex min-w-0 items-center gap-2">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-amber-800" />
                <span className="shrink-0">
                  <strong className="font-semibold">Changes requested</strong> by{' '}
                  {session.proposalReviewedByName || 'an editor'}
                  {session.proposalReviewedAt
                    ? ` · ${new Date(session.proposalReviewedAt).toLocaleString()}`
                    : ''}
                </span>
                {session.proposalFeedback && (
                  <>
                    <span className="hidden text-amber-600 sm:inline" aria-hidden="true">—</span>
                    <span className="hidden truncate text-amber-950 sm:inline">
                      "{session.proposalFeedback}"
                    </span>
                  </>
                )}
              </div>
              {/* On a computer the top bar's Review notes button opens the same panel */}
              {isMobile && (
                <button
                  type="button"
                  onClick={() => setShowProposalThread(true)}
                  className="shrink-0 font-semibold text-amber-900 underline decoration-amber-700/40 underline-offset-2 hover:text-amber-950"
                >
                  Open notes →
                </button>
              )}
            </div>
          )}

          {session.canReviewProposal && (
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E7E5E4] bg-stone-50 px-4 py-2 text-xs text-stone-700">
              <div className="flex min-w-0 items-center gap-2">
                <span className="shrink-0">
                  Proposed by <strong className="text-stone-900">{session.ownerName}</strong>
                  {session.proposalSubmittedAt
                    ? ` · ${new Date(session.proposalSubmittedAt).toLocaleString()}`
                    : ''}
                </span>
                {session.proposalNote && (
                  <>
                    <span className="hidden text-stone-300 sm:inline" aria-hidden="true">·</span>
                    <span className="hidden truncate text-stone-700 sm:inline">
                      "{session.proposalNote}"
                    </span>
                  </>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-3">
                {/* On a computer the top bar's Review notes button opens the same panel */}
                {isMobile && (
                  <button
                    type="button"
                    onClick={() => setShowProposalThread(true)}
                    className="font-semibold text-stone-800 underline decoration-stone-400/60 underline-offset-2 hover:text-stone-950"
                  >
                    Open notes →
                  </button>
                )}
                {isMobile && (
                  <button
                    type="button"
                    onClick={() => setShowRequestChanges(true)}
                    className="min-h-[32px] rounded-lg border border-stone-300 bg-white px-2.5 py-1 text-xs font-medium text-stone-700"
                  >
                    Request changes
                  </button>
                )}
              </div>
            </div>
          )}

          {isWithdrawnWithThread && (
            <div className="flex items-center justify-between gap-3 border-b border-[#E7E5E4] bg-stone-50 px-4 py-2 text-xs text-stone-700">
              <span className="truncate">Prior review notes are saved while you revise this draft.</span>
              {/* On a computer the top bar's Review notes button opens the same panel */}
              {isMobile && (
                <button
                  type="button"
                  onClick={() => setShowProposalThread(true)}
                  className="shrink-0 font-semibold text-stone-800 underline decoration-stone-400/60 underline-offset-2 hover:text-stone-950"
                >
                  Open notes →
                </button>
              )}
            </div>
          )}
        </>
      )}

      {/* Full-width explicit Live-Site Freshness Strip for Browse & Ask */}
      {!isWorkspaceBooting && isBrowseOnly && upstreamNotice?.behind && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50/90 px-4 py-2 text-xs text-amber-950">
          <span>
            <strong>The live site was updated</strong> — {upstreamNotice.newerCount} newer update
            {upstreamNotice.newerCount === 1 ? '' : 's'} published since this chat started.
          </span>
          <button
            type="button"
            disabled={refreshingBrowse || live.busy}
            onClick={() => void handleRefreshBrowse()}
            className="shrink-0 rounded-lg bg-stone-900 px-3 py-1 text-xs font-semibold text-white transition hover:bg-stone-800 disabled:opacity-50"
          >
            {refreshingBrowse ? 'Refreshing…' : 'Refresh preview'}
          </button>
        </div>
      )}

      {/* Workspace Loading or Split Workspace */}
      {isWorkspaceBooting ? (
        <WorkspaceLoadingScreen
          session={session}
          bootProgress={bootProgress}
          onRetry={handleRetryBoot}
          onBack={onBack}
        />
      ) : (
      <div className="flex flex-1 min-h-0">
        {/* Left Chat Sidebar (desktop >= 640px) */}
        <aside
          onDragOver={(e) => {
            e.preventDefault();
            if (canChat) setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            void handleFiles(e.dataTransfer.files);
          }}
          className={`hidden sm:flex sm:w-[300px] md:w-[340px] ${
            showProposalThread && hasAnyProposalThread ? 'lg:w-[340px] xl:w-[320px]' : 'lg:w-[400px]'
          } shrink-0 flex-col border-r border-[#E7E5E4] bg-white transition ${
            dragOver ? 'ring-2 ring-inset ring-amber-500 bg-amber-50/30' : ''
          }`}
        >
          <div className="flex-1 overflow-y-auto px-4 py-4 space-y-4">
            {(volumeExpired || session.volumeExpired) && (
              <div className="rounded-xl border border-stone-200 bg-stone-50 px-3.5 py-2.5 text-xs text-stone-600">
                This draft&apos;s preview expired after {archiveRetentionDays} days, but your conversation history is still here. Use{' '}
                <strong>Continue editing</strong> or <strong>Undo publication</strong> above anytime.
              </div>
            )}

            {!isBrowseOnly && upstreamNotice && (upstreamNotice.heldOverlap || upstreamNotice.behind || visibleCoEditors.length > 0) && (
              <div className="rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-950 space-y-1.5">
                {upstreamNotice.heldOverlap ? (
                  <div className="flex items-center justify-between gap-2">
                    <span>{overlapNotice(upstreamNotice.heldOverlap)}</span>
                    <button
                      type="button"
                      disabled={syncing}
                      onClick={() => void handleManualSync()}
                      className="shrink-0 rounded-lg bg-stone-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-stone-800"
                    >
                      {OVERLAP_ACTION}
                    </button>
                  </div>
                ) : upstreamNotice.behind ? (
                  <div className="flex items-center justify-between gap-2">
                    <span>{newerUpdatesNotice(upstreamNotice.newerCount)}</span>
                    <button
                      type="button"
                      disabled={syncing}
                      onClick={() => void handleManualSync()}
                      className="shrink-0 rounded-lg bg-stone-900 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-stone-800 disabled:opacity-50"
                    >
                      {syncing ? 'Updating…' : 'Get latest'}
                    </button>
                  </div>
                ) : null}
                {visibleCoEditors.length > 0 && (
                  <div className="flex items-start justify-between gap-2 text-[11px] text-amber-800">
                    <p title={visibleCoEditors[0]!.overlappingFiles.join(', ')}>
                      {formatCoEditorNotice(visibleCoEditors[0]!, { prefix: true })}
                    </p>
                    <button
                      type="button"
                      aria-label="Close"
                      onClick={() => handleDismissCoEditor(visibleCoEditors[0]!)}
                      className="shrink-0 text-amber-700 hover:text-amber-950"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                )}
              </div>
            )}

            {syncToast && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-teal-200 bg-teal-50 px-3.5 py-2 text-xs text-teal-900">
                <span>{syncToast}</span>
                <button
                  type="button"
                  aria-label="Close"
                  onClick={() => setSyncToast(null)}
                  className="text-teal-700 hover:text-teal-950"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </div>
            )}

            {syncReview &&
              (syncReview.status === 'needs_choices' ||
                syncReview.status === 'ready_for_review' ||
                syncReview.records.length > 0) && (
                <ConflictCards
                  sessionId={session.id}
                  persona={persona}
                  review={syncReview}
                  onUpdated={(next) => {
                    setSyncReview(next);
                    reloadPreview(true, 'site_update');
                    void loadSessionMeta();
                  }}
                  onUndone={() => {
                    setSyncReview(null);
                    setSyncToast('Update undone.');
                    reloadPreview(true, 'undo');
                    void loadSessionMeta();
                  }}
                  onDismissed={() => {
                    setSyncReview(null);
                  }}
                />
              )}

            {/* Q2 / Q18: Unified Hybrid carry-over — read-only prior conversation above divider */}
            {priorThread && priorThread.entries.length > 0 && (
              <div className="space-y-3 opacity-75">
                {priorThread.entries.map((entry) => {
                  if (entry.role === 'user') {
                    const parsed = parseUserMessageDisplay(entry.text);
                    return (
                      <div key={`prior-${entry.id}`} className="flex flex-col items-end">
                        <div className="max-w-[85%] rounded-2xl rounded-tr-sm [overflow-wrap:anywhere] bg-stone-700 px-3.5 py-2 text-xs text-white whitespace-pre-wrap">
                          {parsed.body}
                        </div>
                      </div>
                    );
                  }
                  if (entry.role === 'assistant') {
                    return (
                      <div
                        key={`prior-${entry.id}`}
                        className="rounded-xl bg-stone-50 px-3 py-2 text-xs text-stone-700"
                      >
                        <ChatMessageContent text={entry.text} onNavigateRoute={navigatePreview} />
                      </div>
                    );
                  }
                  return null;
                })}
                <div className="flex items-center gap-2 py-1 text-[11px] font-medium text-stone-500">
                  <div className="h-px flex-1 bg-stone-200" />
                  <span className="truncate max-w-[85%]">
                    {session.kind === 'revert' ? (
                      <>
                        Undoing "{priorThread.parentTitle}"
                        {session.revertReason ? ` · ${session.revertReason}` : ''}
                      </>
                    ) : (
                      <>
                        Continued from "{priorThread.parentTitle}" ·{' '}
                        {new Date(priorThread.parentPublishedAt).toLocaleDateString()}
                      </>
                    )}
                  </span>
                  <div className="h-px flex-1 bg-stone-200" />
                </div>
              </div>
            )}

            {entries.length === 0 && Object.keys(pageRequestsMap).length === 0 && !live.busy && (
              session.kind === 'revert' ? (
                <div className="space-y-1.5 border-l-2 border-amber-400 pl-3 text-sm text-stone-700">
                  <p className="font-medium text-stone-900">
                    Undo draft ready to review or refine.
                  </p>
                  <p className="text-xs leading-relaxed text-stone-600">
                    All changes from this update are undone in the preview
                    {session.revertReason && !(priorThread && priorThread.entries.length > 0)
                      ? ` (Reason: "${session.revertReason}")`
                      : ''}
                    . Click{' '}
                    <strong>Publish</strong> to undo everything, or tell Halley here if you only
                    want to undo a specific part and keep the rest.
                  </p>
                </div>
              ) : (
                <div className="space-y-3 py-1 text-sm text-stone-600">
                  {session.canEdit ? (
                    <div>
                      <p className="mb-2 text-[11px] font-semibold tracking-[0.04em] text-stone-400 uppercase">
                        Two ways to change this page
                      </p>
                      <div className="grid gap-2">
                        <div className="flex items-start gap-2.5 rounded-xl border border-stone-200 bg-white px-3 py-2.5">
                          <Sparkles className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                          <div>
                            <p className="text-[13px] leading-tight font-semibold text-stone-900">Ask Halley</p>
                            <p className="mt-0.5 text-xs leading-snug text-stone-500">Describe the change in the box below.</p>
                          </div>
                        </div>
                        <button
                          type="button"
                          data-help-id="chat.edit-yourself"
                          onClick={() => setMode('edit')}
                          aria-pressed={mode === 'edit'}
                          className="flex items-start gap-2.5 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 text-left shadow-[0_1px_2px_rgba(180,83,9,0.08)] transition hover:bg-amber-100"
                        >
                          <PenLine className="mt-0.5 h-4 w-4 shrink-0 text-amber-600" />
                          <span className="min-w-0 flex-1">
                            <span className="block text-[13px] leading-tight font-semibold text-amber-900">Edit it yourself</span>
                            <span className="mt-0.5 block text-xs leading-snug text-amber-800">
                              Click any text or picture on the page and change it.
                            </span>
                          </span>
                          {mode === 'edit' ? (
                            <Check className="mt-2 h-4 w-4 shrink-0 text-amber-700" strokeWidth={2.6} />
                          ) : (
                            <ArrowRight className="mt-2 h-4 w-4 shrink-0 text-amber-700" />
                          )}
                        </button>
                      </div>
                    </div>
                  ) : isBrowseOnly ? (
                    <p className="text-xs leading-relaxed text-stone-500">
                      Ask Halley about this site. To change something, click <strong>Start editing</strong>.
                    </p>
                  ) : null}
                  {session.canEdit && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      <button
                        type="button"
                        onClick={() => openNewPageWizard()}
                        className="inline-flex items-center gap-1 rounded-lg border border-amber-300 bg-amber-50/70 px-2.5 py-1 text-left text-[11px] font-medium text-amber-900 transition hover:bg-amber-100"
                      >
                      <FilePlus className="h-3 w-3" />
                      Add a new page
                    </button>
                    {Object.values(chatStarters(currentRoute)).map((starter) => (
                      <button
                        key={starter}
                        type="button"
                        onClick={() => void sendPrompt(undefined, starter)}
                        className="rounded-lg border border-stone-200 bg-white px-2.5 py-1 text-left text-[11px] font-medium text-stone-700 transition hover:border-amber-300 hover:bg-amber-50 hover:text-amber-900"
                      >
                        {starter}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              )
            )}

            <DesktopTranscriptBlocks
              blocks={transcriptBlocks}
              expandedTool={expandedTool}
              setExpandedTool={setExpandedTool}
              pageRequestsMap={pageRequestsMap}
              liveVisibilityByRoute={liveVisibilityByRoute}
              knownRoutes={knownRoutes}
              persona={persona}
              canEdit={session.canEdit}
              isBrowseOnly={isBrowseOnly}
              spendCapped={spend.capped}
              astroBase={session.astroBase}
              sessionId={session.id}
              onOpenImage={setLightboxImage}
              onNavigateRoute={navigatePreviewStable}
              onRetry={handleRetryPageRequestStable}
              onDelete={handleDeletePageStable}
              onStartEditingFromProposal={(proposal: EditProposalMetadata) =>
                openPromoteModal({
                  initialTitle: proposal.suggestedTitle,
                  contextMessage: proposal.summary,
                  applyPrompt: proposal.applyPrompt,
                  isApply: true,
                })
              }
            />

            {(() => {
              const renderedIds = new Set(
                entries.map((e) => e.pageRequest?.pageRequestId).filter(Boolean) as string[],
              );
              const standalone = Object.values(pageRequestsMap)
                .filter((pr) => !renderedIds.has(pr.pageRequestId))
                .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));
              return standalone.map((pr) => (
                <NewPageCard
                  key={`standalone-${pr.pageRequestId}`}
                  pageRequest={pr}
                  liveVisibility={liveVisibilityByRoute.get(pr.route)}
                  persona={persona}
                  canEdit={session.canEdit}
                  spendCapped={spend.capped}
                  onNavigateRoute={navigatePreview}
                  onRetry={handleRetryPageRequest}
                  onDelete={handleDeletePage}
                />
              ));
            })()}

            <WorkingStatusBar
              entries={entries}
              live={live}
              sending={sendingPrompt}
              hideWhileStreaming
              onStop={
                canChat
                  ? () => void dispatchClientMessage({ type: 'abort' })
                  : undefined
              }
            />

            {live.streamingText && (
              <div>
                <ChatMessageContent
                  text={live.streamingText}
                  onNavigateRoute={navigatePreview}
                  knownRoutes={knownRoutes}
                  astroBase={session.astroBase}
                />
                <span className="inline-block h-3.5 w-1.5 ml-0.5 animate-pulse bg-amber-600 align-middle" />
              </div>
            )}

            {live.runFailure && (
              <div className="flex items-center justify-between gap-2.5 rounded-xl border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
                <div>
                  <strong>{RUN_FAILED_LABEL}</strong>{' '}
                  {formatRunFailureMessage(live.runFailure.detail || live.runFailure.reason)}
                </div>
                {canChat && !spend.capped && !live.busy && live.runFailure.reason !== 'nothing_to_answer' && (
                  <button
                    type="button"
                    disabled={continuingRun}
                    onClick={handleContinueRun}
                    className="shrink-0 rounded-lg border border-red-300 bg-white px-2.5 py-1 text-[11px] font-medium text-red-900 hover:bg-red-100 disabled:opacity-50 transition-colors"
                  >
                    {continuingRun ? 'Continuing…' : 'Continue'}
                  </button>
                )}
              </div>
            )}

            <div ref={chatEndRef} />
          </div>

          {session.canReviewEmails && (
            <EmailReviewChip count={session.pendingEmailCount ?? 0} onOpen={() => setShowEmailReview(true)} />
          )}

          {canChat && siteChecksNotice}

          {canChat && (
            <QueuedMessagesShelf
              queuedMessages={live.queuedMessages ?? []}
              onRemove={(submissionId) =>
                void dispatchClientMessage({ type: 'cancel_queued', submissionId })
              }
            />
          )}

          {/* Composer */}
          {canChat && (
            <div className="border-t border-stone-200 p-3 space-y-2 bg-white">
              {!spend.capped && spendPct >= 75 && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1.5 text-[11px] text-amber-900">
                  {budgetUsedLine(spendPct, spend.spentTodayUsd, spend.dailyCapUsd + spend.extraGrantedUsd)}
                </div>
              )}

              {chips.length > 0 && (
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px] text-stone-500">
                    <span>
                      {chips.length} {chips.length === 1 ? 'selection' : 'selections'} attached
                    </span>
                    {chips.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setChips([])}
                        className="font-medium text-stone-500 underline decoration-stone-300 underline-offset-2 hover:text-red-700"
                      >
                        Clear all
                      </button>
                    )}
                  </div>
                  <div ref={chipRowRef} className="flex flex-wrap gap-1.5">
                    {chips.map((c) => {
                      const onOtherPage = c.route !== currentRoute;
                      const tooltip =
                        persona === 'developer'
                          ? `${c.route} · <${c.tagName}> · ${c.file}`
                          : onOtherPage
                            ? `On ${c.route} — click to view on page`
                            : `On ${c.route}`;
                      return (
                        <span
                          key={chipKeyOf(c)}
                          data-chip-key={chipKeyOf(c)}
                          title={tooltip}
                          onMouseEnter={() => !onOtherPage && highlightInPreview(elementKey(c))}
                          onMouseLeave={() => highlightInPreview(null)}
                          className="inline-flex items-center gap-1 rounded-full border border-amber-200 bg-amber-50 py-0.5 pl-0.5 pr-2 text-[11px] font-medium text-amber-900"
                        >
                          <button
                            type="button"
                            onClick={() => focusChipInPreview(c)}
                            className="inline-flex items-center gap-1 hover:underline"
                          >
                            <span className="flex h-4 min-w-4 items-center justify-center rounded-full bg-amber-600 px-1 text-[10px] font-bold text-white">
                              {[...new Set(chips.map((x) => elementKey(x)))].indexOf(elementKey(c)) + 1}
                            </span>
                            <span className="truncate max-w-[170px]">{chipLabelOf(c, persona)}</span>
                            {onOtherPage && (
                              <span className="rounded bg-amber-100/80 px-1 text-[10px] text-amber-800">
                                {c.route}
                              </span>
                            )}
                          </button>
                          <button
                            type="button"
                            aria-label="Remove from chat"
                            onClick={() => {
                              highlightInPreview(null);
                              setChips((prev) => prev.filter((x) => chipKeyOf(x) !== chipKeyOf(c)));
                            }}
                            className="ml-0.5 hover:text-red-700"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                  {!input.trim() && !live.busy && !spend.capped && (
                    <div className="flex flex-wrap items-center gap-1 pt-0.5">
                      {(
                        [
                          {
                            label: 'Make clearer',
                            prompt:
                              chips.length === 1
                                ? 'Rewrite this so it reads more clearly and warmly while keeping all factual details.'
                                : 'Rewrite these selected sections so they read more clearly and warmly while keeping all factual details.',
                          },
                          {
                            label: chips.length === 1 ? 'Explain this' : 'Explain these',
                            prompt:
                              chips.length === 1
                                ? 'Explain where this content comes from and how it works.'
                                : 'Explain where these selected sections come from and how they work.',
                          },
                          {
                            label: chips.length === 1 ? 'Remove this' : 'Remove these',
                            prompt:
                              chips.length === 1
                                ? 'Remove this from the page cleanly.'
                                : 'Remove these selected items from the page cleanly.',
                          },
                        ] as const
                      ).map((q) => (
                        <button
                          key={q.label}
                          type="button"
                          onClick={() => void sendPrompt(undefined, q.prompt)}
                          className="rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 text-[11px] font-medium text-stone-600 transition hover:border-amber-300 hover:bg-amber-50 hover:text-amber-900"
                        >
                          {q.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {attachments.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  {attachments.map((a) => (
                    <div key={a.stagedId} className="relative group max-w-full">
                      {a.thumbnailDataUrl ? (
                        <img
                          src={a.thumbnailDataUrl}
                          alt={a.filename}
                          className="h-12 w-12 rounded-lg object-cover border border-stone-200"
                        />
                      ) : (
                        <div
                          title={a.filename}
                          className="flex h-9 max-w-[180px] items-center rounded-lg border border-stone-200 bg-[#FAF9F7] px-2.5 pr-3 text-[11px] font-medium text-stone-700"
                        >
                          <span className="truncate">{attachmentLabel(a.filename)}</span>
                        </div>
                      )}
                      <button
                        type="button"
                        aria-label={`Remove ${a.filename}`}
                        onClick={() =>
                          setAttachments((prev) => prev.filter((x) => x.stagedId !== a.stagedId))
                        }
                        className="absolute -right-2 -top-2 flex h-5 w-5 items-center justify-center rounded-full border-2 border-white bg-stone-900 text-white shadow transition hover:bg-red-700"
                      >
                        <X className="h-2.5 w-2.5" />
                      </button>
                    </div>
                  ))}
                  {canCapturePreview && !markupFrame && (
                    <button
                      type="button"
                      disabled={uploading || capturingScreenshot || isPreviewPaused}
                      onClick={handleScreenshotClick}
                      title="Add a preview screenshot"
                      aria-label="Add a preview screenshot"
                      className="flex h-12 w-10 flex-col items-center justify-center gap-0.5 rounded-lg border border-dashed border-stone-300 bg-[#FAF9F7] text-stone-500 transition hover:border-stone-400 hover:text-stone-800 disabled:opacity-40"
                    >
                      <Camera className="h-3.5 w-3.5" />
                      <span className="text-[9px] font-semibold leading-none">+</span>
                    </button>
                  )}
                  {attachments.length > 1 && (
                    <button
                      type="button"
                      onClick={() => setAttachments([])}
                      className="text-[11px] font-medium text-stone-500 underline decoration-stone-300 underline-offset-2 hover:text-red-700"
                    >
                      Clear all
                    </button>
                  )}
                </div>
              )}

              {folderNotice && (
                <GoogleFolderNotice
                  message={folderNotice}
                  onDismiss={() => setFolderNotice(null)}
                />
              )}

              {skippedFiles && (
                <GoogleFolderNotice
                  title={
                    skippedFileCount > 1
                      ? "These files can't be attached"
                      : "This file type can't be attached"
                  }
                  message={`${skippedFiles} ${skippedFileCount > 1 ? 'were' : 'was'} left out. Attach photos, PDFs, Word .docx files, or fonts (.woff2, .woff, .ttf, .otf).`}
                  onDismiss={() => setSkippedFiles(null)}
                />
              )}

              {googleChips.length > 0 && (
                <div className="space-y-1.5">
                  <GoogleResourceChipStrip
                    chips={googleChips}
                    activeKey={activeGoogleKey}
                    onSelect={(k) => {
                      setShowAddGooglePopover(false);
                      setActiveGoogleKey((prev) => (prev === k ? null : k));
                    }}
                    onRemove={removeGoogleChip}
                    onClearAll={clearGoogleChips}
                    variant="desktop"
                  />
                  {!input.trim() &&
                    !live.busy &&
                    !spend.capped &&
                    googleChips.some((c) => c.status === 'ready' && c.resource.visibility === 'public') && (
                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        {(
                          [
                            {
                              label: 'Embed on page',
                              prompt: 'Embed this Google file cleanly on the current page.',
                            },
                            {
                              label: 'Import content',
                              prompt: 'Import the content from this Google file into the current page.',
                            },
                            {
                              label: 'Add link button',
                              prompt: 'Add a link button for this Google file on the current page.',
                            },
                          ] as const
                        ).map((q) => (
                          <button
                            key={q.label}
                            type="button"
                            onClick={() => void sendPrompt(undefined, q.prompt)}
                            className="rounded-full border border-stone-200 bg-stone-50 px-2.5 py-0.5 text-[11px] font-medium text-stone-600 transition hover:border-amber-300 hover:bg-amber-50 hover:text-amber-900"
                          >
                            {q.label}
                          </button>
                        ))}
                      </div>
                    )}
                </div>
              )}

              <div className="relative">
                {activeGoogleChip && !markupFrame && (
                  <GoogleResourceInspector
                    chip={activeGoogleChip}
                    currentRoute={currentRoute}
                    onChangeIntent={setGoogleIntent}
                    onRecheck={recheckGoogleChip}
                    onClose={() => setActiveGoogleKey(null)}
                    variant="desktop"
                  />
                )}

                {showAddGooglePopover && !activeGoogleChip && !markupFrame && (
                  <AddGoogleLinkPopover
                    onSubmitUrl={attachGoogleUrl}
                    onClose={() => setShowAddGooglePopover(false)}
                  />
                )}

                <DesktopComposer
                  isBrowseOnly={isBrowseOnly}
                  composerRef={composerRef}
                  textareaRef={textareaRef}
                  fileInputRef={fileInputRef}
                  input={input}
                  onChangeInput={setInput}
                  onPasteText={handlePasteText}
                  onHandleFiles={(files) => void handleFiles(files)}
                  currentRoute={currentRoute}
                  chipsCount={chips.length}
                  googleChipsCount={googleChips.length}
                  attachmentsCount={attachments.length}
                  liveBusy={live.busy}
                  sendingPrompt={sendingPrompt}
                  uploading={uploading}
                  capturingScreenshot={capturingScreenshot}
                  spendCapped={spend.capped}
                  canCapturePreview={canCapturePreview}
                  isPreviewPaused={isPreviewPaused}
                  markupActive={Boolean(markupFrame)}
                  onOpenEarlierEdit={() => setShowEarlierEdit(true)}
                  onOpenAddGooglePopover={() => {
                    setActiveGoogleKey(null);
                    setShowAddGooglePopover(true);
                  }}
                  onTriggerScreenshot={handleScreenshotClick}
                  onCloseOtherPopovers={() => {
                    setActiveGoogleKey(null);
                    setShowAddGooglePopover(false);
                  }}
                  persona={persona}
                  onChangePersona={(next) => {
                    const prev = persona;
                    setPersona(next);
                    void api.updatePreferences(next).catch((err) => {
                      setPersona(prev);
                      reportIgnored(err, 'saving persona preference failed; reverted');
                    });
                  }}
                  onOpenDiagnostics={() => setShowDebug(true)}
                  onSend={(whenBusy) => void sendPrompt(whenBusy)}
                />
              </div>
            </div>
          )}
        </aside>

        {/* Right Preview Stage */}
        <main className="flex flex-1 flex-col min-w-0 bg-[#F3F1EE]">
          <div className={markupFrame ? 'pointer-events-none opacity-40 transition-opacity' : 'transition-opacity'}>
            <PreviewToolbar
              sessionId={session.id}
              currentRoute={currentRoute}
              siteRoutes={siteRoutes}
              canEdit={session.canEdit}
              isBrowseOnly={isBrowseOnly}
              onRequireEdit={(contextHint, afterPromote) =>
                openPromoteModal({ contextMessage: contextHint, afterPromote })
              }
              mode={mode}
              viewport={shownViewport}
              showViewportSwitcher={!tooNarrowForScreenSizes}
              showPageSwitcher={showPageSwitcher}
              onShowPageSwitcherChange={setShowPageSwitcher}
              onRefreshRoutes={async () => {
                try {
                  const rt = await api.getRoutes(sessionId);
                  setSiteRoutes(rt.routes);
                } catch (err) {
                  reportIgnored(err, 'route list refresh failed; showing cached routes');
                }
              }}
              onNavigateRoute={navigatePreview}
              onOpenNewPage={openNewPageWizard}
              onReloadPreview={() => reloadPreview(true, 'button')}
              liveRefreshOff={liveRefresh === 'degraded'}
              onChangeMode={setMode}
              onChangeViewport={setViewport}
              onVisibilityChanged={async () => {
                await loadSessionMeta();
                reloadPreview(true, 'page_action');
              }}
              onRenamed={async (newRoute) => {
                await loadSessionMeta();
                navigatePreview(newRoute);
              }}
            />
          </div>

          <div className="flex flex-1 items-center justify-center overflow-auto p-0 sm:p-4">
            <div
              ref={previewFrameRef}
              className={`relative h-full overflow-hidden bg-white transition-all duration-200 sm:rounded-xl sm:border sm:shadow-sm ${
                !isMobile && session.canEdit && mode === 'edit'
                  ? 'sm:border-amber-600 sm:ring-[1.5px] sm:ring-amber-600/80'
                  : 'sm:border-[#E7E5E4]'
              }`}
              style={{
                width: isMobile
                  ? '100%'
                  : shownViewport === 'mobile'
                    ? '390px'
                    : shownViewport === 'tablet'
                      ? '768px'
                      : '100%',
              }}
            >
              {!session.revertPending && (
                <iframe
                  ref={iframeRef}
                  src={previewSrc}
                  onLoad={handlePreviewLoad}
                  title="Live website preview"
                  data-help-id="preview.frame"
                  className="h-full w-full border-0"
                />
              )}
              {markupFrame && (
                <PreviewMarkupOverlay
                  frame={markupFrame}
                  route={currentRoute}
                  viewport={shownViewport}
                  onAttach={async (file) => {
                    await addImageFile(file);
                    setMarkupFrame(null);
                    requestAnimationFrame(() => textareaRef.current?.focus());
                  }}
                  onCancel={() => {
                    setMarkupFrame(null);
                    requestAnimationFrame(() => textareaRef.current?.focus());
                  }}
                />
              )}
              {pageError && !isPreviewPaused && !session.revertPending && (
                <PreviewErrorCover
                  key={pageError.route}
                  checking={pageError.checking}
                  working={live.busy && !isBrowseOnly}
                  isDraft={session.canEdit && !isBrowseOnly && session.status !== 'published' && session.status !== 'merged'}
                  hasDetails={pageError.message !== ''}
                  onAskFix={session.canEdit && canChat && !isBrowseOnly && !spend.capped ? () => askToFixPage(pageError) : undefined}
                />
              )}
              {(isPreviewPaused || session.revertPending) && (
                <PreviewVerifyingOverlay reason={previewPaused.reason || (session.revertPending ? 'Applying undo…' : undefined)} />
              )}
            </div>
          </div>
        </main>

        {/* Right-Side Docked Review Notes Panel (>= 1280px) */}
        {showProposalThread && reviewPanelMode === 'docked' && proposalThreadElement && (
          <aside
            aria-label="Review notes"
            className="flex w-[348px] shrink-0 flex-col border-l border-[#E7E5E4] bg-[#FCFBF9]"
          >
            {proposalThreadElement}
          </aside>
        )}
      </div>
      )}

      {/* Tablet / Narrow Desktop Slide-Over Drawer (768px–1279px) */}
      {showProposalThread && reviewPanelMode === 'slideover' && proposalThreadElement && (
        <div>
          <div
            aria-hidden="true"
            onClick={() => setShowProposalThread(false)}
            className="fixed inset-0 top-[52px] z-40 bg-stone-950/15"
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Review notes"
            className="fixed inset-y-0 top-[52px] right-0 z-50 flex w-[360px] max-w-[90vw] flex-col border-l border-[#E7E5E4] bg-[#FCFBF9] shadow-2xl"
          >
            {proposalThreadElement}
          </aside>
        </div>
      )}

      {/* Mobile Content-Fitted Bottom Sheet (< 768px) */}
      {showProposalThread && reviewPanelMode === 'sheet' && proposalThreadElement && (
        <div>
          <div
            aria-hidden="true"
            onClick={() => setShowProposalThread(false)}
            className="fixed inset-0 z-40 bg-stone-950/35 backdrop-blur-[2px]"
          />
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Review notes"
            className="fixed inset-x-0 bottom-0 z-50 flex min-h-[55dvh] max-h-[85dvh] flex-col overflow-hidden rounded-t-2xl border-t border-[#E7E5E4] bg-[#FCFBF9] shadow-2xl"
          >
            <div className="flex shrink-0 justify-center bg-[#FAF9F7] pt-2.5 pb-1">
              <span aria-hidden="true" className="h-1 w-9 rounded-full bg-stone-300" />
            </div>
            <div className="flex min-h-0 flex-1 flex-col">{proposalThreadElement}</div>
          </aside>
        </div>
      )}

      {/* Mobile Floating Chat Bubble + Compact Card (< 640px) */}
      {isMobile && !isWorkspaceBooting && (
        <>
          <MobileChatBubble
            visible={
              !mobileChatOpen &&
              !showProposalThread &&
              !previewSelectionActive &&
              !mobileSheet &&
              !showPublish &&
              !showNewPageModal &&
              !showDebug &&
              !showBranchOffModal &&
              !showUndoPubModal
            }
            pos={mobileBubblePos}
            onChangePos={setMobileBubblePos}
            onTap={() => {
              setMobileCompletionToast(null);
              setMobileChatOpen(true);
            }}
            busy={live.busy}
            chipCount={chips.length}
            needsAttention={needsMobileAttention}
            completionToast={mobileCompletionToast}
            onTapToast={() => {
              setMobileCompletionToast(null);
              setMobileChatOpen(true);
            }}
          />

          <MobileChatCard
            open={mobileChatOpen}
            onOpenEarlierEdit={() => setShowEarlierEdit(true)}
            emailReview={session.canReviewEmails ? { count: session.pendingEmailCount ?? 0, onOpen: () => setShowEmailReview(true) } : undefined}
            bubblePos={mobileBubblePos}
            canEdit={canChat}
            isBrowseOnly={isBrowseOnly}
            onStartEditingFromProposal={(proposal) =>
              openPromoteModal({
                initialTitle: proposal.suggestedTitle,
                contextMessage: proposal.summary,
                applyPrompt: proposal.applyPrompt,
                isApply: true,
              })
            }
          currentRoute={currentRoute}
          astroBase={session.astroBase}
          knownRoutes={knownRoutes}
          persona={persona}
          spend={spend}
          entries={entries}
          live={live}
          siteChecksNotice={siteChecksNotice}
          input={input}
          onChangeInput={setInput}
          chips={chips}
          onRemoveChip={(key) => {
            highlightInPreview(null);
            setChips((prev) => prev.filter((x) => chipKeyOf(x) !== key));
          }}
          onClearChips={() => setChips([])}
          onFocusChip={(c) => {
            setMobileChatOpen(false);
            focusChipInPreview(c);
          }}
          attachments={attachments}
          onRemoveAttachment={(stagedId) =>
            setAttachments((prev) => prev.filter((x) => x.stagedId !== stagedId))
          }
          googleChips={googleChips}
          activeGoogleKey={activeGoogleKey}
          folderNotice={folderNotice}
          onSelectGoogleChip={setActiveGoogleKey}
          onRemoveGoogleChip={removeGoogleChip}
          onChangeGoogleIntent={setGoogleIntent}
          onRecheckGoogleChip={recheckGoogleChip}
          onAttachGoogleUrl={attachGoogleUrl}
          onDismissFolderNotice={() => setFolderNotice(null)}
          skippedFiles={skippedFiles}
          onDismissSkippedFiles={() => setSkippedFiles(null)}
          onPasteText={handlePasteText}
          uploading={uploading}
          onTriggerPhotoUpload={() => fileInputRef.current?.click()}
          onSend={(whenBusy, overrideText) => sendPrompt(whenBusy, overrideText)}
          onAbort={() => void dispatchClientMessage({ type: 'abort' })}
          onContinueRun={handleContinueRun}
          onCancelQueued={(submissionId) =>
            void dispatchClientMessage({ type: 'cancel_queued', submissionId })
          }
          onOpenNewPage={() => {
            setMobileChatOpen(false);
            openNewPageWizard();
          }}
          onNavigateRouteAndClose={(route) => {
            setMobileChatOpen(false);
            navigatePreview(route);
          }}
          onRetryPageRequest={handleRetryPageRequest}
          onDeletePageRequest={handleDeletePage}
          liveVisibilityByRoute={liveVisibilityByRoute}
          pageRequestsMap={pageRequestsMap}
          onShowHistory={() => {
            setMobileChatOpen(false);
            setMobileSheet('history');
          }}
          onClose={() => setMobileChatOpen(false)}
          notice={mobileNotice}
          friendlyToolLabel={friendlyToolLabel}
          chipRowRef={mobileChipRowRef}
          composerRef={mobileComposerRef}
          textareaRef={mobileTextareaRef}
        />
        </>
      )}

      {/* Mobile Full-Screen Sheets */}
      {isMobile && mobileSheet === 'history' && (
        <MobileFullSheet
          title="Conversation history"
          subtitle={session.title}
          onClose={() => setMobileSheet(null)}
        >
          <div className="space-y-4">
            {priorThread && priorThread.entries.length > 0 && (
              <div className="space-y-3 opacity-75">
                {priorThread.entries.map((entry) => {
                  if (entry.role === 'user') {
                    const parsed = parseUserMessageDisplay(entry.text);
                    return (
                      <div key={`m-prior-${entry.id}`} className="flex flex-col items-end">
                        <div className="max-w-[85%] rounded-2xl rounded-tr-sm [overflow-wrap:anywhere] bg-stone-700 px-3.5 py-2 text-xs text-white whitespace-pre-wrap">
                          {parsed.body}
                        </div>
                      </div>
                    );
                  }
                  if (entry.role === 'assistant') {
                    return (
                      <div
                        key={`m-prior-${entry.id}`}
                        className="rounded-xl bg-stone-50 px-3 py-2 text-xs text-stone-700"
                      >
                        <ChatMessageContent
                          text={entry.text}
                          onNavigateRoute={(r) => {
                            setMobileSheet(null);
                            navigatePreview(r);
                          }}
                          knownRoutes={knownRoutes}
                          astroBase={session.astroBase}
                        />
                      </div>
                    );
                  }
                  return null;
                })}
                <div className="flex items-center gap-2 py-1 text-[11px] font-medium text-stone-500">
                  <div className="h-px flex-1 bg-stone-200" />
                  <span className="truncate max-w-[85%]">
                    {session.kind === 'revert'
                      ? `Undoing "${priorThread.parentTitle}"`
                      : `Continued from "${priorThread.parentTitle}"`}
                  </span>
                  <div className="h-px flex-1 bg-stone-200" />
                </div>
              </div>
            )}

            {entries.length === 0 && Object.keys(pageRequestsMap).length === 0 ? (
              session.kind === 'revert' ? (
                <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-3.5 text-xs text-stone-600">
                  <p className="font-medium text-stone-900">Undo draft ready to review or refine.</p>
                  <p className="mt-1 leading-relaxed">
                    All changes from this update are undone in the preview
                    {session.revertReason && !(priorThread && priorThread.entries.length > 0)
                      ? ` (Reason: "${session.revertReason}")`
                      : ''}
                    . Tap <strong>Publish</strong> to undo everything, or tell Halley here if you only
                    want to undo a specific part and keep the rest.
                  </p>
                </div>
              ) : (
                <p className="py-8 text-center text-xs text-stone-500">No messages yet.</p>
              )
            ) : (
              transcriptBlocks.map((block) => {
                if (block.kind === 'steps') {
                  const isOpen = expandedTool === `m-${block.id}`;
                  const toolSteps = block.items.filter((i) => i.role === 'tool');
                  const stepCount = toolSteps.length || block.items.length;
                  return (
                    <div
                      key={`m-${block.id}`}
                      className="rounded-lg border border-stone-200/80 bg-[#FAF9F7] px-3 py-2 text-xs"
                    >
                      <button
                        type="button"
                        onClick={() => setExpandedTool(isOpen ? null : `m-${block.id}`)}
                        className="flex w-full items-center justify-between text-stone-600"
                      >
                        <span className="font-medium">
                          {stepCount === 1
                            ? friendlyToolLabel(toolSteps[0]?.toolName)
                            : `Completed ${stepCount} steps`}
                        </span>
                        <ChevronDown className={`h-3.5 w-3.5 transition ${isOpen ? 'rotate-180' : ''}`} />
                      </button>
                      {isOpen && (
                        <div className="mt-2 space-y-1.5 border-t border-stone-200/70 pt-2 text-[11px] text-stone-500">
                          {block.items.map((step) =>
                            step.role === 'tool' ? (
                              <div key={step.id} className="font-medium text-stone-600">
                                {friendlyToolLabel(step.toolName)}
                              </div>
                            ) : (
                              <p key={step.id}>{step.text}</p>
                            ),
                          )}
                        </div>
                      )}
                    </div>
                  );
                }
                const entry = block.entry;
                if (entry.role === 'user') {
                  if (entry.checkRepair) {
                    return (
                      <CheckRepairLine
                        key={`m-${entry.id}`}
                        failedChecks={entry.checkRepair.failedChecks}
                        showDetail={persona === 'developer'}
                      />
                    );
                  }
                  if (entry.pageRequest) {
                    const livePr = pageRequestsMap[entry.pageRequest.pageRequestId] ?? entry.pageRequest;
                    return (
                      <NewPageCard
                        key={`m-${entry.id}`}
                        pageRequest={livePr}
                        liveVisibility={liveVisibilityByRoute.get(livePr.route)}
                        persona={persona}
                        canEdit={session.canEdit}
                        spendCapped={spend.capped}
                        onNavigateRoute={(r) => {
                          setMobileSheet(null);
                          navigatePreview(r);
                        }}
                        onRetry={handleRetryPageRequest}
                        onDelete={handleDeletePage}
                      />
                    );
                  }
                  const parsed = parseUserMessageDisplay(entry.text);
                  return (
                    <div key={`m-${entry.id}`} className="flex flex-col items-end gap-1">
                      <UserMessageBadges badges={parsed.badges} email={parsed.email} />
                      {parsed.images.length > 0 && (
                        <UserMessageAttachments
                          sessionId={session.id}
                          images={parsed.images}
                          align="end"
                          onOpenImage={setLightboxImage}
                        />
                      )}
                      <div className="max-w-[85%] rounded-2xl rounded-tr-sm [overflow-wrap:anywhere] bg-stone-900 px-3.5 py-2.5 text-sm text-white whitespace-pre-wrap">
                        {parsed.body}
                      </div>
                    </div>
                  );
                }
                if (entry.role === 'tool') {
                  // The same cards as the computer chat: an offer of Help, and an edit plan
                  if (entry.helpOffer) return <OpenHelpCard key={`m-${entry.id}`} summary={entry.helpOffer.summary} />;
                  if (entry.editProposal) {
                    return (
                      <EditProposalCard
                        key={`m-${entry.id}`}
                        proposal={entry.editProposal}
                        isBrowseOnly={isBrowseOnly}
                        onStartEditing={(proposal) => {
                          setMobileSheet(null);
                          openPromoteModal({
                            initialTitle: proposal.suggestedTitle,
                            contextMessage: proposal.summary,
                            applyPrompt: proposal.applyPrompt,
                            isApply: true,
                          });
                        }}
                      />
                    );
                  }
                  if (entry.pageRequest) {
                    const livePr = pageRequestsMap[entry.pageRequest.pageRequestId] ?? entry.pageRequest;
                    return (
                      <NewPageCard
                        key={`m-${entry.id}`}
                        pageRequest={livePr}
                        liveVisibility={liveVisibilityByRoute.get(livePr.route)}
                        persona={persona}
                        canEdit={session.canEdit}
                        spendCapped={spend.capped}
                        onNavigateRoute={(r) => {
                          setMobileSheet(null);
                          navigatePreview(r);
                        }}
                        onRetry={handleRetryPageRequest}
                        onDelete={handleDeletePage}
                      />
                    );
                  }
                  return (
                    <div
                      key={`m-${entry.id}`}
                      className="rounded-lg border border-stone-200/80 bg-[#FAF9F7] px-3 py-1.5 text-xs text-stone-600"
                    >
                      {friendlyToolLabel(entry.toolName)}
                    </div>
                  );
                }
                return (
                  <div key={`m-${entry.id}`}>
                    <ChatMessageContent
                      text={entry.text}
                      onNavigateRoute={(r) => {
                        setMobileSheet(null);
                        navigatePreview(r);
                      }}
                      knownRoutes={knownRoutes}
                      astroBase={session.astroBase}
                    />
                  </div>
                );
              })
            )}
          </div>
        </MobileFullSheet>
      )}

      {isMobile && mobileSheet === 'review' && (
        <MobileFullSheet
          title="Review updates"
          subtitle="Review live site updates and page issues"
          onClose={() => setMobileSheet(null)}
        >
          <div className="space-y-4">
            {syncReview &&
              (syncReview.status === 'needs_choices' ||
                syncReview.status === 'ready_for_review' ||
                syncReview.records.length > 0) && (
                <ConflictCards
                  sessionId={session.id}
                  persona={persona}
                  review={syncReview}
                  onUpdated={(next) => {
                    setSyncReview(next);
                    reloadPreview(true, 'site_update');
                    void loadSessionMeta();
                  }}
                  onUndone={() => {
                    setSyncReview(null);
                    setSyncToast('Update undone.');
                    setMobileSheet(null);
                    reloadPreview(true, 'undo');
                    void loadSessionMeta();
                  }}
                  onDismissed={() => {
                    setSyncReview(null);
                    if (!failedPageRequest) setMobileSheet(null);
                  }}
                />
              )}
            {Object.values(pageRequestsMap)
              .filter((pr) => pr.status === 'failed' || pr.status === 'capped')
              .map((pr) => (
                <NewPageCard
                  key={`review-${pr.pageRequestId}`}
                  pageRequest={pr}
                  liveVisibility={liveVisibilityByRoute.get(pr.route)}
                  persona={persona}
                  canEdit={session.canEdit}
                  spendCapped={spend.capped}
                  onNavigateRoute={(r) => {
                    setMobileSheet(null);
                    navigatePreview(r);
                  }}
                  onRetry={handleRetryPageRequest}
                  onDelete={handleDeletePage}
                />
              ))}
          </div>
        </MobileFullSheet>
      )}

      {isMobile && mobileSheet === 'pages' && (
        <MobileFullSheet
          title="Switch page"
          subtitle={`Currently on ${currentRoute}`}
          onClose={() => setMobileSheet(null)}
          footer={
            session.canEdit ? (
              <button
                type="button"
                onClick={() => {
                  const filtered = siteRoutes.filter((r) =>
                    r.route.toLowerCase().includes(routeQuery.toLowerCase()),
                  );
                  const prefill = filtered.length === 0 ? routeQuery.trim() : '';
                  setRouteQuery('');
                  setMobileSheet(null);
                  openNewPageWizard(prefill);
                }}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-stone-900 px-4 py-2.5 text-sm font-semibold text-white"
              >
                <FilePlus className="h-4 w-4" />
                New page…
              </button>
            ) : undefined
          }
        >
          <div className="space-y-3">
            <input
              type="text"
              value={routeQuery}
              onChange={(e) => setRouteQuery(e.target.value)}
              placeholder="Filter pages…"
              className="w-full rounded-xl border border-stone-300 bg-[#FAF9F7] px-3.5 py-2.5 text-sm outline-none focus:border-amber-600 focus:bg-white"
            />
            <div className="divide-y divide-stone-100 rounded-xl border border-stone-200 bg-white">
              {siteRoutes
                .filter((r) => r.route.toLowerCase().includes(routeQuery.toLowerCase()))
                .map((r) => (
                  <button
                    key={r.route}
                    type="button"
                    onClick={() => navigatePreview(r.route)}
                    className={`flex min-h-[44px] w-full items-center justify-between px-3.5 py-2.5 text-left text-sm ${
                      currentRoute === r.route ? 'bg-amber-50/60 font-semibold text-amber-900' : 'text-stone-800'
                    }`}
                  >
                    <span className="truncate font-mono text-xs">{r.route}</span>
                    {r.unlisted && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-stone-100 px-2 py-0.5 text-[10px] font-medium text-stone-500">
                        <EyeOff className="h-2.5 w-2.5" /> {VISIBILITY_LABEL[entryVisibility(r)]}
                      </span>
                    )}
                  </button>
                ))}
              {siteRoutes.length === 0 && (
                <p className="px-3.5 py-4 text-xs text-stone-400">Loading pages…</p>
              )}
            </div>
          </div>
        </MobileFullSheet>
      )}

      {isMobile && mobileSheet === 'menu' && (
        <MobileFullSheet
          title={isBrowseOnly ? 'Chat menu' : 'Draft menu'}
          subtitle={session.canEdit ? `Page: ${currentRoute}` : `${session.title} · Page: ${currentRoute}`}
          onClose={() => setMobileSheet(null)}
        >
          <div className="space-y-4">
            {session.canEdit && (
              <div className="rounded-xl border border-stone-200 bg-[#FAF9F7] p-3">
                <p className="mb-2 text-xs font-semibold text-stone-600">
                  Draft title
                </p>
                <EditableSessionTitle
                  title={session.title}
                  editable
                  onRename={renameSession}
                  onError={(err) => showErrorNotice(`Couldn't rename ${isBrowseOnly ? 'this chat' : 'this draft'}: ${errorMessage(err)}`)}
                  className="block truncate text-sm font-semibold text-stone-900"
                  inputClassName="min-h-[40px] w-full rounded-lg border border-stone-300 bg-white px-3 text-base font-semibold text-stone-900 outline-none focus:border-stone-500 focus:ring-2 focus:ring-stone-200"
                />
              </div>
            )}
            {session.canEdit && currentRoute !== '/' && (
              <div className="rounded-xl border border-stone-200 bg-[#FAF9F7] p-3">
                <p className="mb-2 text-xs font-semibold text-stone-600">
                  Current page
                </p>
                <PageToolbarControls
                  sessionId={session.id}
                  currentRoute={currentRoute}
                  currentRouteEntry={siteRoutes.find((r) => r.route === currentRoute)}
                  canEdit={session.canEdit}
                  viewport={shownViewport}
                  onVisibilityChanged={async () => {
                    await loadSessionMeta();
                    reloadPreview(true, 'page_action');
                    setMobileSheet(null);
                  }}
                  onRenamed={async (newRoute) => {
                    await loadSessionMeta();
                    navigatePreview(newRoute);
                  }}
                />
              </div>
            )}

            <div className="divide-y divide-stone-100 rounded-xl border border-stone-200 bg-white">
              <button
                type="button"
                onClick={() => {
                  setMobileSheet(null);
                  onBack();
                }}
                className="flex min-h-[48px] w-full items-center gap-3 px-4 text-left text-sm font-medium text-stone-800"
              >
                <LayoutGrid className="h-4 w-4 text-stone-500" />
                All edits
              </button>
              {session.canEdit && (
                <>
                  <button
                    type="button"
                    disabled={checkpoints.length < 1}
                    onClick={async () => {
                      setMobileSheet(null);
                      await handleUndoLast();
                    }}
                    className="flex min-h-[48px] w-full items-center gap-3 px-4 text-left text-sm font-medium text-stone-800 disabled:opacity-40"
                  >
                    <Undo2 className="h-4 w-4 text-stone-500" />
                    Undo last change
                  </button>
                  <button
                    type="button"
                    onClick={() => setMobileSheet('checkpoints')}
                    className="flex min-h-[48px] w-full items-center gap-3 px-4 text-left text-sm font-medium text-stone-800"
                  >
                    <History className="h-4 w-4 text-stone-500" />
                    Version history ({checkpoints.length})
                  </button>
                  <button
                    type="button"
                    disabled={syncing || live.busy}
                    onClick={async () => {
                      setMobileSheet(null);
                      await handleManualSync();
                    }}
                    className="flex min-h-[48px] w-full items-center gap-3 px-4 text-left text-sm font-medium text-stone-800 disabled:opacity-40"
                  >
                    {syncing ? (
                      <RefreshCw className="h-4 w-4 animate-spin text-stone-500" />
                    ) : (
                      <ArrowDownToLine className="h-4 w-4 text-stone-500" />
                    )}
                    {syncing ? 'Updating from live site…' : 'Get latest from live site'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileSheet(null);
                      openNewPageWizard();
                    }}
                    className="flex min-h-[48px] w-full items-center gap-3 px-4 text-left text-sm font-medium text-stone-800"
                  >
                    <FilePlus className="h-4 w-4 text-stone-600" />
                    New page…
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setMobileSheet(null);
                      setBranchOffError(null);
                      setShowBranchOffModal(true);
                    }}
                    className="flex min-h-[52px] w-full items-center gap-3 px-4 py-2 text-left text-sm font-medium text-stone-800"
                  >
                    <Copy className="h-4 w-4 shrink-0 text-stone-600" />
                    <span className="min-w-0">
                      <span className="block leading-tight">Make a copy…</span>
                      <span className="mt-0.5 block text-xs font-normal text-stone-500">
                        Start a new draft from this one
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      const next = persona === 'non-technical' ? 'developer' : 'non-technical';
                      setPersona(next);
                      await api.updatePreferences(next).catch((err) => {
                        setPersona(persona);
                        reportIgnored(err, 'saving persona preference failed; reverted');
                      });
                    }}
                    className="flex min-h-[48px] w-full items-center justify-between px-4 text-left text-sm font-medium text-stone-800"
                  >
                    <span>Editor wording</span>
                    <span className="text-xs text-stone-500">
                      {persona === 'non-technical' ? 'Everyday' : 'Developer'}
                    </span>
                  </button>
                </>
              )}

              <button
                type="button"
                onClick={() => {
                  setMobileSheet(null);
                  help.open({ source: 'menu' });
                }}
                className="flex min-h-[52px] w-full items-center gap-3 px-4 py-2 text-left text-sm font-medium text-stone-800"
              >
                <LifeBuoy className="h-4 w-4 shrink-0 text-stone-600" />
                <span className="min-w-0">
                  <span className="block leading-tight">Help</span>
                  <span className="mt-0.5 block text-xs font-normal text-stone-500">With Halley itself, not the website</span>
                </span>
              </button>

              {session.canReviewProposal && session.status !== 'published' && session.status !== 'merged' && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileSheet(null);
                    setBrowsingProposalEditor(false);
                  }}
                  className="flex min-h-[48px] w-full items-center gap-3 px-4 text-left text-sm font-medium text-stone-800"
                >
                  <Camera className="h-4 w-4 text-stone-500" />
                  What changed
                </button>
              )}

              {(session.status === 'published' || session.status === 'merged') && session.mergedSha && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileSheet(null);
                    setShowUndoPubModal(true);
                  }}
                  className="flex min-h-[48px] w-full items-center gap-3 px-4 text-left text-sm font-medium text-red-700"
                >
                  <RotateCcw className="h-4 w-4" />
                  Undo publication
                </button>
              )}

              {session.status === 'merged' && (
                <button
                  type="button"
                  onClick={async () => {
                    setMobileSheet(null);
                    await api.retryDeploy(session.id);
                    await loadSessionMeta();
                  }}
                  className="flex min-h-[48px] w-full items-center gap-3 px-4 text-left text-sm font-medium text-amber-900"
                >
                  <RefreshCw className="h-4 w-4" />
                  Check again
                </button>
              )}

              {session.canTakeOver && session.canEdit && (
                <button
                  type="button"
                  onClick={async () => {
                    setMobileSheet(null);
                    await api.takeoverSession(session.id);
                    setTakeoverPrompt(false);
                    await loadSessionMeta();
                  }}
                  className="flex min-h-[56px] w-full items-center gap-3 px-4 py-2 text-left text-sm font-medium text-stone-800"
                >
                  <PenLine className="h-4 w-4 shrink-0 text-stone-500" />
                  <span>
                    <span className="block">Take over draft</span>
                    <span className="block text-xs font-normal text-stone-500">
                      From {session.ownerName}: it becomes yours to finish and publish
                    </span>
                  </span>
                </button>
              )}

              {!session.canEdit && !isBrowseOnly && session.status !== 'published' && session.status !== 'merged' && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileSheet(null);
                    setBranchOffError(null);
                    setShowBranchOffModal(true);
                  }}
                  className="flex min-h-[48px] w-full items-center gap-3 px-4 text-left text-sm font-medium text-stone-800"
                >
                  <Copy className="h-4 w-4 text-stone-500" />
                  Copy to my drafts…
                </button>
              )}

              <button
                type="button"
                onClick={() => {
                  setMobileSheet(null);
                  reloadPreview(true, 'button');
                }}
                className="flex min-h-[48px] w-full items-center gap-3 px-4 text-left text-sm font-medium text-stone-800"
              >
                <RefreshCw className="h-4 w-4 text-stone-500" />
                Reload preview
              </button>

              <button
                type="button"
                onClick={() => {
                  setMobileSheet(null);
                  setShowDebug(true);
                }}
                className="flex min-h-[48px] w-full items-center gap-3 px-4 text-left text-sm font-medium text-stone-600"
              >
                <Activity className="h-4 w-4 text-stone-500" />
                Diagnostics (for Help)
              </button>
            </div>
          </div>
        </MobileFullSheet>
      )}

      {isMobile && mobileSheet === 'checkpoints' && (
        <MobileFullSheet
          title="Version history"
          subtitle="Restore an earlier version"
          onClose={() => setMobileSheet(null)}
        >
          {checkpoints.length === 0 ? (
            <p className="py-8 text-center text-xs text-stone-500">No earlier versions yet.</p>
          ) : (
            <div className="divide-y divide-stone-100 rounded-xl border border-stone-200 bg-white">
              {checkpoints.map((c, idx) => (
                <div key={c.sha} className="px-4 py-3 text-xs">
                  {c.isSyncBoundary && (
                    <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-teal-700">
                      Updated from live site · {new Date(c.timestamp).toLocaleDateString()}
                    </p>
                  )}
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="font-medium text-stone-900">{plainChangeSummary(c.summary, persona)}</p>
                      <p className="mt-0.5 text-[11px] text-stone-400">
                        {new Date(c.timestamp).toLocaleTimeString()}
                      </p>
                    </div>
                    {idx > 0 && (
                      <button
                        type="button"
                        onClick={async () => {
                          setMobileSheet(null);
                          await handleRestoreCheckpoint(c.sha);
                        }}
                        className="min-h-[36px] shrink-0 rounded-lg border border-stone-200 px-3 py-1.5 text-xs font-medium text-stone-700"
                      >
                        Restore
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </MobileFullSheet>
      )}

      {session.canReviewProposal &&
        !browsingProposalEditor &&
        session.status !== 'published' &&
        session.status !== 'merged' && (
          <ProposalReviewView
            session={session}
            isMobile={isMobile}
            onBack={onBack}
            onBrowseAndEdit={() => setBrowsingProposalEditor(true)}
            onRequestChanges={() => setShowRequestChanges(true)}
            onApproveAndPublish={() => setShowPublish(true)}
          />
        )}

      {(session.status === 'published' || session.status === 'merged') && !browsingArchive && (
        <ArchiveChangesView
          session={session}
          isMobile={isMobile}
          onBack={onBack}
          onBrowse={() => setBrowsingArchive(true)}
          onContinueEditing={async () => {
            const { session: cont } = await api.duplicateSession(session.id);
            onOpenSession(cont.id);
          }}
          onUndo={
            session.mergedSha
              ? () => {
                  setShowUndoPubModal(true);
                }
              : undefined
          }
        />
      )}

      {/* The same dialog as Published History on the dashboard */}
      {showUndoPubModal && session.mergedSha && (
        <UndoPublicationDialog
          target={{
            title: session.title,
            sha: session.mergedSha,
            sessionId: session.id,
            putBack: session.kind === 'revert',
          }}
          onCancel={() => setShowUndoPubModal(false)}
          onPrepared={(id) => {
            setShowUndoPubModal(false);
            onOpenSession(id, { openPublish: true });
          }}
        />
      )}

      {showNewPageModal && (
        <NewPageModal
          sessionId={session.id}
          initialTitle={newPageInitialTitle}
          currentRoute={currentRoute}
          editorContext={{ currentRoute, viewport: shownViewport, mode }}
          isBusy={live.busy}
          spendCapped={spend.capped}
          onClose={() => setShowNewPageModal(false)}
          onCreated={(result) => {
            setShowNewPageModal(false);
            setPageRequestsMap((prev) => ({
              ...prev,
              [result.pageRequest.pageRequestId]: result.pageRequest,
            }));
            navigatePreview(result.route);
            void loadSessionMeta();
          }}
          onOpenExistingRoute={(route) => navigatePreview(route)}
        />
      )}

      {showCapturePrimer && canCapturePreview && (
        <CapturePrimerModal
          hint={capturePrimerHint}
          onCancel={() => setShowCapturePrimer(false)}
          onContinue={() => void handleConfirmCapturePrimer()}
        />
      )}

      {showEarlierEdit && session && (
        <EarlierEditPicker
          sessionId={session.id}
          onAttach={(att) => setAttachments((prev) => [...prev, att])}
          onClose={() => setShowEarlierEdit(false)}
        />
      )}
      {showEmailReview && session && (
        <EmailReviewModal
          session={session}
          onClose={() => setShowEmailReview(false)}
          onDone={(res) => {
            setShowEmailReview(false);
            if (res.sessionId !== session.id) onOpenSession(res.sessionId);
            else void loadSessionMeta();
          }}
        />
      )}

      {showPublish && (
        <PublishModal
          session={session}
          persona={persona}
          currentRoute={currentRoute}
          publishProgress={publishProgress}
          onClose={() => setShowPublish(false)}
          onAskHalleyToFix={async (summary, logs) => {
            await api.fixWithPi(session.id, summary, logs);
            setPublishProgress(null);
          }}
          onStartNewEdit={onBack}
          onChangedFilesUpdated={async () => {
            reloadPreview(true, 'site_update');
            await loadSessionMeta();
          }}
        />
      )}

      {showSubmitProposal && (
        <PublishModal
          session={session}
          mode="propose"
          persona={persona}
          currentRoute={currentRoute}
          publishProgress={null}
          onClose={() => setShowSubmitProposal(false)}
          onAskHalleyToFix={async (summary, logs) => {
            await api.fixWithPi(session.id, summary, logs);
          }}
          onStartNewEdit={onBack}
          onChangedFilesUpdated={async () => {
            reloadPreview(true, 'site_update');
            await loadSessionMeta();
          }}
          onSubmittedProposal={(updated) => {
            setSession(updated);
            setShowSubmitProposal(false);
          }}
        />
      )}

      {showRequestChanges && (
        <RequestChangesModal
          session={session}
          onClose={() => setShowRequestChanges(false)}
          onSent={(updated) => {
            setSession(updated);
            setShowRequestChanges(false);
          }}
        />
      )}

      {copiedFromToast && (
        <div
          role="status"
          data-testid="copied-from-toast"
          className="fixed bottom-4 left-1/2 z-[160] flex w-[calc(100%-2rem)] max-w-lg -translate-x-1/2 items-center justify-between gap-3 rounded-xl bg-stone-900 px-3.5 py-2.5 text-xs text-stone-100 shadow-xl"
        >
          <div className="flex min-w-0 items-center gap-2">
            <Check className="h-3.5 w-3.5 shrink-0 text-stone-400" />
            <span className="truncate">
              You&apos;re now editing a new copy of{' '}
              <strong className="font-semibold text-white">{copiedFromToast.title}</strong>
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-2.5">
            <button
              type="button"
              onClick={() => {
                const origId = copiedFromToast.id;
                setCopiedFromToast(null);
                onOpenSession(origId);
              }}
              className="font-medium text-stone-300 underline underline-offset-2 hover:text-white"
            >
              Open original
            </button>
            <button
              type="button"
              aria-label="Close"
              onClick={() => setCopiedFromToast(null)}
              className="text-stone-400 hover:text-white"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}

      {showBranchOffModal && (
        <MakeCopyModal
          draftTitle={session.title}
          busy={branchOffBusy}
          error={branchOffError}
          onCancel={() => {
            if (!branchOffBusy) {
              setShowBranchOffModal(false);
              setBranchOffError(null);
            }
          }}
          onConfirm={(newTitle) => void handleConfirmBranchOff(newTitle)}
        />
      )}

      {showDebug && (
        <DebugTraceDrawer
          sessionId={session.id}
          sessionTitle={session.title}
          currentRoute={currentRoute}
          wsConnected={wsConnected}
          onClose={() => setShowDebug(false)}
        />
      )}

      {lightboxImage && (
        <ImageLightbox
          src={lightboxImage.src}
          alt={lightboxImage.filename}
          title={lightboxImage.filename}
          downloadUrl={lightboxImage.downloadUrl}
          downloadFilename={lightboxImage.filename}
          onClose={() => setLightboxImage(null)}
        />
      )}

      <PromoteToEditModal
        open={Boolean(promoteModal)}
        contributor={isContributorViewer}
        initialTitle={promoteModal?.initialTitle ?? ''}
        contextMessage={promoteModal?.contextMessage}
        isApply={promoteModal?.isApply}
        busy={promoting}
        error={promoteError}
        onCancel={() => {
          if (!promoting) {
            setPromoteModal(null);
            setPromoteError(null);
          }
        }}
        onConfirm={handleConfirmPromote}
      />
    </div>
  );
}
