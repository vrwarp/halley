import type {
  EditorSessionDto,
  ElementContext,
  LiveRefreshState,
  PostMessageFromPreview,
  PostMessageToPreview,
  PreviewLoadCause,
  PreviewMode,
  PreviewRect,
} from '@halley/shared';
import { useEffect, useRef, useState } from 'react';
import { reportIgnored, useStableCallback } from '../lib/retry.js';
import { getRecorder } from '../help/instance.js';
import { tracedFetch } from '../help/traced-fetch.js';
import { isBrokenPreviewPage, readPreviewError, type PreviewPageError } from '../lib/preview-error.js';

export type PreviewPin = { key: string; n: number };

export interface UsePreviewBridgeOptions {
  session: EditorSessionDto | null;
  mode: PreviewMode;
  persona: 'non-technical' | 'developer';
  isMobile: boolean;
  /** "Ask AI" pressed in the preview; `from` is the element rect in page coords (clipped). */
  onElementContext: (ctx: ElementContext, from: PreviewRect | null) => void;
  /** The user tapped/clicked inside the preview. */
  onPreviewPointerDown: () => void;
  /**
   * The preview asks for a mode: Edit ("Edit it" on the offer shown at a click in Browse), or
   * Browse (Esc pressed in the page in Edit with nothing selected and no panel open).
   */
  onRequestMode?: (mode: PreviewMode) => void;
  /** An inline edit was saved to disk by the preview bridge. */
  onPatchSaved: () => void;
  /**
   * The preview reported its route. `shellInitiated`: the result of a navigation the editor started
   * (page switcher, Back/Forward, first load), so a different route is a redirect, not a new step.
   */
  onRouteReport?: (route: string, shellInitiated: boolean) => void;
  /** A link inside the preview was clicked; `route` is relative to the preview base (may carry `?query`). */
  onNavigateRequest?: (route: string) => void;
}

/**
 * Navigates the preview iframe without adding a session-history entry. Setting `iframe.src` (or a
 * plain link click inside a same-origin frame) pushes onto the tab's joint history, which made Back
 * step through preview pages and then leave the app; the editor mirrors the page into its own URL.
 */
function replaceFrameLocation(frame: HTMLIFrameElement, url: string): void {
  try {
    const win = frame.contentWindow;
    if (win) {
      win.location.replace(new URL(url, window.location.href).href);
      return;
    }
  } catch (err) {
    reportIgnored(err, 'replacing preview frame location failed; falling back to src');
  }
  frame.src = url;
}

function previewPath(session: EditorSessionDto, route: string): string {
  const baseSuffix = session.astroBase === '/' ? '' : session.astroBase.replace(/\/$/, '');
  const clean = route.startsWith('/') ? route : `/${route}`;
  return `/p/${session.id}${baseSuffix}${clean}`;
}

function measureSafeAreaBottom(): number {
  if (typeof document === 'undefined' || !document.body) return 0;
  let probe = document.getElementById('__halley-safe-area-probe');
  if (!probe) {
    probe = document.createElement('div');
    probe.id = '__halley-safe-area-probe';
    probe.style.cssText =
      'position:fixed;bottom:0;left:0;width:0;height:0;padding-bottom:env(safe-area-inset-bottom,0px);visibility:hidden;pointer-events:none;';
    document.body.appendChild(probe);
  }
  const px = parseFloat(window.getComputedStyle(probe).paddingBottom || '0');
  return Number.isFinite(px) && px > 0 ? Math.round(px) : 0;
}

/** Whether two addresses are the same page (ignoring the query and a trailing slash). */
function samePath(a: string, b: string): boolean {
  const path = (url: string) => new URL(url, window.location.href).pathname.replace(/\/+$/, '');
  return path(a) === path(b);
}

/** Longer than the page's own request for the change list may take (8 s in hot-client.ts). */
const REFRESH_ANSWER_TIMEOUT_MS = 10_000;

/** Reloads of a page that keeps failing as if the preview server had just stopped. */
const MAX_RESTART_RELOADS = 3;

interface ExpectedLoad {
  cause: PreviewLoadCause;
  files?: string[];
  at: number;
  /** The page being left: it may still finish loading before the new one does. */
  leaving: Document | null;
  /** Why the page being left was loaded, while its own load has not been recorded. */
  before: ExpectedLoad | null;
}

/** A load this long after someone asked for one has another cause. */
const LOAD_CAUSE_TTL_MS = 30_000;

const TRANSIENT_PREVIEW_ERROR_RE =
  /transport was disconnected|The service (?:is no longer running|was stopped)|Preview upstream temporarily unavailable|502 Bad Gateway|503 Service Temporarily Unavailable|504 Gateway Time-out/i;

/**
 * The editor side of the preview iframe's postMessage bridge: current route tracking, navigation,
 * (throttled) reloads, mode/pins/highlight messages, inbound `halley:*` message handling, and
 * automatic recovery when a preview load lands on a transient server-restart / mid-SSR abort page.
 */
export function usePreviewBridge({
  session,
  mode,
  persona,
  isMobile,
  onElementContext,
  onPreviewPointerDown,
  onRequestMode,
  onPatchSaved,
  onRouteReport,
  onNavigateRequest,
}: UsePreviewBridgeOptions) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [currentRoute, setCurrentRoute] = useState('/');
  const currentRouteRef = useRef(currentRoute);
  currentRouteRef.current = currentRoute;
  const [previewSelectionActive, setPreviewSelectionActive] = useState(false);
  /** Whether the page in the preview refreshes by itself; null until it said so. */
  const [liveRefresh, setLiveRefresh] = useState<LiveRefreshState | null>(null);
  /** Set while the preview holds a page that could not be rendered. */
  const [pageError, setPageError] = useState<PreviewPageError | null>(null);
  const errorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const loadCauseRef = useRef<ExpectedLoad | null>(null);
  const lastLoadRef = useRef<{ session: string; at: number; starting: boolean } | null>(null);
  const refreshSeqRef = useRef(0);
  const refreshTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPreviewReloadAtRef = useRef(0);
  const lastNavigationAtRef = useRef(0);
  const pendingRouteRef = useRef<string | null>(null);
  const pendingRouteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recoveryAttemptsRef = useRef(0);
  /** How often a broken page was loaded again to see whether only a restart was to blame. */
  const brokenReloadsRef = useRef(0);
  /** One of those failures said that the preview server had stopped. */
  const restartSeenRef = useRef(false);
  /**
   * Where the editor last sent the preview, until a page reports in. Unlike `pendingRouteRef` it does
   * not run out, because a page can take long to render.
   */
  const navigationRef = useRef<{ path: string; retried: boolean } | null>(null);
  const pinsRef = useRef<PreviewPin[]>([]);
  const pendingHighlightKeyRef = useRef<string | null>(null);
  const onElementContextStable = useStableCallback(onElementContext);
  const onPreviewPointerDownStable = useStableCallback(onPreviewPointerDown);
  const onRequestModeStable = useStableCallback((requested: PreviewMode) => onRequestMode?.(requested));
  const onPatchSavedStable = useStableCallback(onPatchSaved);
  const onNavigateRequestStable = useStableCallback((route: string) => onNavigateRequest?.(route));
  const onRouteReportStable = useStableCallback((route: string, shellInitiated: boolean) =>
    onRouteReport?.(route, shellInitiated),
  );
  /** The first report after mount answers the editor's own initial load. */
  const firstRouteReportRef = useRef(true);
  const reportRoute = (route: string, shellInitiated: boolean) => {
    const initial = firstRouteReportRef.current;
    firstRouteReportRef.current = false;
    onRouteReportStable(route, shellInitiated || initial);
  };

  const previewDocument = (): Document | null => {
    try {
      return iframeRef.current?.contentDocument ?? null;
    } catch (err) {
      reportIgnored(err, 'preview frame cross-origin while noting a load');
      return null;
    }
  };

  /** The next load of the preview is for this reason (Help shows it: a reload nobody expected is a bug). */
  const expectLoad = (cause: PreviewLoadCause, files?: string[]) => {
    const leaving = previewDocument();
    const pending = loadCauseRef.current;
    const before = pending && pending.leaving === leaving ? pending.before : pending;
    loadCauseRef.current = { cause, files, at: Date.now(), leaving, before: before && { ...before, before: null } };
  };

  const recordLoad = (sessionId: string, starting: boolean) => {
    const now = Date.now();
    const last = lastLoadRef.current?.session === sessionId ? lastLoadRef.current : null;
    let expected = loadCauseRef.current;
    if (expected?.leaving && expected.leaving === previewDocument()) {
      // the page being left only now finished loading; the one asked for is still to come
      const own = expected.before;
      loadCauseRef.current = { ...expected, before: null };
      expected = own;
    } else {
      loadCauseRef.current = null;
    }
    lastLoadRef.current = { session: sessionId, at: now, starting };
    const known = expected && now - expected.at < LOAD_CAUSE_TTL_MS ? expected : null;
    const cause: PreviewLoadCause = starting
      ? 'starting'
      : !last
        ? 'open'
        : (known?.cause ?? (last.starting ? 'server_ready' : 'unexplained'));
    getRecorder().record({
      kind: 'preview_load',
      cause,
      ...(last ? { sinceMs: Math.min(now - last.at, 24 * 3600_000) } : {}),
      ...(known?.files?.length ? { inside: { detail: known.files.join(', ').slice(0, 2000) } } : {}),
    });
  };

  const clearRecoveryTimer = () => {
    if (recoveryTimerRef.current) {
      clearTimeout(recoveryTimerRef.current);
      recoveryTimerRef.current = null;
    }
  };

  const clearErrorTimer = () => {
    if (errorTimerRef.current) {
      clearTimeout(errorTimerRef.current);
      errorTimerRef.current = null;
    }
  };

  const clearRefreshTimer = () => {
    if (refreshTimerRef.current) {
      clearTimeout(refreshTimerRef.current);
      refreshTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearErrorTimer();
      clearRecoveryTimer();
      clearRefreshTimer();
      if (pendingRouteTimerRef.current) clearTimeout(pendingRouteTimerRef.current);
    };
  }, []);

  const postToPreview = (payload: PostMessageToPreview) => {
    try {
      iframeRef.current?.contentWindow?.postMessage(payload, window.location.origin);
    } catch (err) {
      // Cross-origin frame navigated externally; nothing to deliver the message to.
      reportIgnored(err, 'postMessage to preview iframe failed');
    }
  };

  const reloadPreview = (force = false, cause: PreviewLoadCause = 'other') => {
    const now = Date.now();
    if (!force) {
      if (pendingRouteRef.current !== null) return;
      if (now - lastNavigationAtRef.current < 3000) return;
      if (now - lastPreviewReloadAtRef.current < 1200) return;
    }
    clearRecoveryTimer();
    lastPreviewReloadAtRef.current = now;
    const frame = iframeRef.current;
    if (!frame) return;
    if (session && pendingRouteRef.current !== null) {
      // A navigation is still on its way: the frame may still hold the page being left, and
      // reloading that page would cancel the navigation (the preview then stays on the old page).
      // Loading the target afresh is the reload that was asked for.
      expectLoad(cause);
      replaceFrameLocation(frame, previewPath(session, pendingRouteRef.current));
      return;
    }
    if (session) {
      try {
        const win = frame.contentWindow;
        const doc = frame.contentDocument;
        const href = win?.location?.href;
        if (!href || href === 'about:blank' || !href.includes(`/p/${session.id}`)) {
          if (force || href === 'about:blank') {
            expectLoad(cause);
            replaceFrameLocation(frame, previewPath(session, currentRouteRef.current));
          }
          return;
        }
        const hasBridge = Boolean(doc?.getElementById('__halley-bridge-host'));
        if (!hasBridge) {
          if (force || doc?.readyState === 'complete') {
            expectLoad(cause);
            if (typeof win?.location?.reload === 'function') {
              win.location.reload();
            } else {
              replaceFrameLocation(frame, previewPath(session, currentRouteRef.current));
            }
          }
          return;
        }
      } catch (err) {
        // Cross-origin frame navigated to external link in Browse mode (or browser error page):
        // reset src back to preview when forced.
        reportIgnored(err, 'preview frame cross-origin during reload');
        if (force) {
          expectLoad(cause);
          replaceFrameLocation(frame, previewPath(session, currentRouteRef.current));
        }
        return;
      }
    }
    postToPreview({ type: 'halley:reload', force, cause });
  };

  /**
   * Makes sure the preview shows the latest version, without reloading a page that live refresh
   * already brought up to date. If the page does not answer in time it is reloaded regardless.
   */
  const refreshPreview = () => {
    let bridged = false;
    try {
      const doc = iframeRef.current?.contentDocument;
      // a page that failed halfway has a bridge too, but only a reload can tell whether it works now
      bridged = Boolean(doc?.getElementById('__halley-bridge-host')) && !isBrokenPreviewPage(doc!);
    } catch (err) {
      reportIgnored(err, 'preview frame cross-origin during refresh');
    }
    if (!bridged || pendingRouteRef.current !== null) {
      reloadPreview(true, 'turn_end');
      return;
    }
    clearRefreshTimer();
    refreshSeqRef.current += 1;
    postToPreview({ type: 'halley:refresh', id: refreshSeqRef.current });
    refreshTimerRef.current = setTimeout(() => {
      refreshTimerRef.current = null;
      // not forced: the page may be slow, and someone may be typing in it
      reloadPreview(false, 'turn_end');
    }, REFRESH_ANSWER_TIMEOUT_MS);
  };

  /**
   * Detects when an iframe load completed without the Halley client bridge due to a transient
   * mid-SSR Astro restart (`transport was disconnected`), reverse-proxy 502/504, or aborted empty
   * stream, and polls `/__editor/health` until `astro dev` is ready to reload cleanly.
   */
  const handlePreviewLoad = () => {
    clearRecoveryTimer();
    clearErrorTimer();
    if (!session) return;
    const frame = iframeRef.current;
    if (!frame) return;
    let broken: PreviewPageError | null = null;
    try {
      const win = frame.contentWindow;
      const doc = frame.contentDocument;
      const href = win?.location?.href;
      if (!href || href === 'about:blank' || !href.includes(`/p/${session.id}`)) return;
      recordLoad(session.id, doc?.title === 'Preview starting…');
      const navigation = navigationRef.current;
      if (navigation) {
        const arrived = samePath(href, navigation.path);
        if (arrived || navigation.retried) navigationRef.current = null;
        if (!arrived && !navigation.retried) {
          // The page being left reloaded itself and so cancelled the navigation. After a rename that
          // page no longer exists: the preview would stay on its 404.
          navigation.retried = true;
          expectLoad('navigate');
          replaceFrameLocation(frame, navigation.path);
          return;
        }
      }
      if (doc && isBrokenPreviewPage(doc)) {
        const path = win.location.pathname.split('/').slice(3).join('/');
        const base = (session.astroBase || '').replace(/^\/+|\/+$/g, '');
        const inSite = base && (path === base || path.startsWith(`${base}/`)) ? path.slice(base.length) : path;
        const route = `/${decodeURIComponent(inSite).replace(/^\/+|\/+$/g, '')}`;
        broken = { route, message: '', checking: true };
        // the error itself follows a moment after the page
        let tries = 0;
        const readLater = () => {
          errorTimerRef.current = setTimeout(() => {
            errorTimerRef.current = null;
            if (frame.contentDocument !== doc) return;
            const message = readPreviewError(doc);
            if (!message && (tries += 1) < 30) return readLater();
            // The dev server stopped while it rendered the page, or cut it off without a reason: probably
            // nothing is wrong with it. When it keeps failing, the message is all there is to show.
            // One restart can cut the page off more than once, the second time without a reason.
            if (TRANSIENT_PREVIEW_ERROR_RE.test(message)) restartSeenRef.current = true;
            const reloads = message && !TRANSIENT_PREVIEW_ERROR_RE.test(message) ? 0 : restartSeenRef.current ? MAX_RESTART_RELOADS : 1;
            if (brokenReloadsRef.current >= reloads) {
              setPageError({ route, message, checking: false });
              return;
            }
            brokenReloadsRef.current += 1;
            setPageError({ route, message, checking: true });
            recoverWhenReady();
          }, 100);
        };
        readLater();
        return;
      }
      if (doc?.getElementById('__halley-bridge-host')) {
        recoveryAttemptsRef.current = 0;
        brokenReloadsRef.current = 0;
        restartSeenRef.current = false;
        return;
      }
      const contentType = doc?.contentType || '';
      if (contentType && !contentType.includes('html')) return;
      // `STARTING_STATUS_HTML` (`Preview starting…`) already runs its own inline health poller.
      if (doc?.title === 'Preview starting…') return;

      const bodyText = doc?.body?.textContent || '';
      const isEmptyAbortedDoc = Boolean(
        doc && (doc.body?.innerHTML.trim() ?? '') === '' && (doc.head?.innerHTML.trim() ?? '') === '',
      );
      if (!TRANSIENT_PREVIEW_ERROR_RE.test(bodyText) && !isEmptyAbortedDoc) return;
      recoverWhenReady();
    } catch (err) {
      // Cross-origin navigation in Browse mode: leave untouched.
      reportIgnored(err, 'preview load inspection skipped (cross-origin)');
    } finally {
      setPageError(broken);
    }

    function recoverWhenReady() {
      const giveUp = () => setPageError((e) => e && { ...e, checking: false });
      if (!session || recoveryAttemptsRef.current >= 20) return giveUp();
      const sid = session.id;
      const schedulePoll = (delayMs: number) => {
        clearRecoveryTimer();
        recoveryTimerRef.current = setTimeout(async () => {
          recoveryTimerRef.current = null;
          if (recoveryAttemptsRef.current >= 20) return giveUp();
          recoveryAttemptsRef.current += 1;
          try {
            // Polling a preview that is recovering: failures are expected, so no case is frozen
            const res = await tracedFetch(
              `/p/${encodeURIComponent(sid)}/__editor/health`,
              { cache: 'no-store', headers: { Accept: 'application/json' } },
              { expectFailures: true },
            );
            if (res.ok) {
              const data = (await res.json()) as { astroReady?: boolean; astroState?: string };
              if (data.astroState === 'crashed') return giveUp();
              if (data.astroReady) {
                reloadPreview(true, 'recovery');
                return;
              }
            }
          } catch (err) {
            reportIgnored(err, 'transient preview recovery poll failed');
          }
          schedulePoll(Math.min(5_000, Math.round(delayMs * 1.3)));
        }, delayMs);
      };
      schedulePoll(1_200);
    }
  };

  /** Navigates the iframe; returns false (doing nothing) before the session is loaded. */
  const navigatePreview = (route: string): boolean => {
    if (!session) return false;
    clearRecoveryTimer();
    clearErrorTimer();
    setPageError(null);
    recoveryAttemptsRef.current = 0;
    brokenReloadsRef.current = 0;
    restartSeenRef.current = false;
    const clean = route.startsWith('/') ? route : `/${route}`;
    lastNavigationAtRef.current = Date.now();
    pendingRouteRef.current = clean;
    if (pendingRouteTimerRef.current) clearTimeout(pendingRouteTimerRef.current);
    pendingRouteTimerRef.current = setTimeout(() => {
      pendingRouteRef.current = null;
      pendingRouteTimerRef.current = null;
    }, 5_000);
    if (iframeRef.current) {
      expectLoad('navigate');
      const path = previewPath(session, clean);
      navigationRef.current = { path, retried: false };
      replaceFrameLocation(iframeRef.current, path);
    }
    setCurrentRoute(clean);
    return true;
  };

  const highlightInPreview = (key: string | null) => {
    postToPreview({ type: 'halley:highlight', key });
  };

  /** Numbered chat-attachment markers for the current route (re-sent on every `halley:ready`). */
  const setPreviewPins = (pins: PreviewPin[]) => {
    pinsRef.current = pins;
    postToPreview({ type: 'halley:pins', pins });
  };

  /** Temporarily hides transient Edit-mode chrome (toolbar/popovers/selection box) while keeping pins visible. */
  const setCaptureMode = (active: boolean) => {
    postToPreview({ type: 'halley:capture-mode', active });
  };

  /** Flash-highlight `key` once the preview reports ready (after a navigation). */
  const highlightOnNextReady = (key: string) => {
    pendingHighlightKeyRef.current = key;
  };

  const sendViewportMetrics = () => {
    const frame = iframeRef.current;
    if (!frame || typeof window === 'undefined') return;
    const rect = frame.getBoundingClientRect();
    const vv = window.visualViewport;
    const vvTop = vv ? vv.offsetTop : 0;
    const vvBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    const occludedBottom = Math.max(0, Math.round(rect.bottom - vvBottom));
    const visibleTop = Math.max(rect.top, vvTop);
    const visibleBottom = Math.min(rect.bottom, vvBottom);
    const visibleHeight = Math.max(120, Math.round(visibleBottom - visibleTop));
    postToPreview({
      type: 'halley:viewport',
      occludedBottom,
      visibleHeight,
    });
  };

  useEffect(() => {
    if (!session) return;
    const sendMode = () => {
      postToPreview({
        type: 'halley:set-mode',
        mode,
        readOnly: !session.canEdit,
        persona,
        touchLayout: isMobile,
        safeAreaBottom: isMobile ? measureSafeAreaBottom() : 0,
      });
      sendViewportMetrics();
    };
    sendMode();
    if (!isMobile) return;
    window.addEventListener('orientationchange', sendMode);
    window.addEventListener('resize', sendMode);
    window.visualViewport?.addEventListener('resize', sendViewportMetrics);
    window.visualViewport?.addEventListener('scroll', sendViewportMetrics);
    return () => {
      window.removeEventListener('orientationchange', sendMode);
      window.removeEventListener('resize', sendMode);
      window.visualViewport?.removeEventListener('resize', sendViewportMetrics);
      window.visualViewport?.removeEventListener('scroll', sendViewportMetrics);
    };
  }, [mode, session?.canEdit, persona, isMobile]);

  // Ctrl/Cmd+Z pressed while keyboard focus is in the app chrome (not in a text field) still means
  // "undo my last inline edit": the preview only hears the shortcut when focus is inside the iframe.
  useEffect(() => {
    if (!session?.canEdit || mode === 'browse') return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.altKey || e.defaultPrevented) return;
      const key = e.key.toLowerCase();
      if (key !== 'z' && key !== 'y') return;
      const target = e.target as HTMLElement | null;
      if (target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) return;
      e.preventDefault();
      postToPreview({ type: key === 'y' || e.shiftKey ? 'halley:redo' : 'halley:undo' });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, session?.canEdit]);

  useEffect(() => {
    const onMsg = (e: MessageEvent) => {
      if (e.source !== iframeRef.current?.contentWindow || e.origin !== window.location.origin) {
        return;
      }
      const data = e.data as PostMessageFromPreview;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'halley:ready') {
        try {
          // a page that failed halfway reports in as well
          const doc = iframeRef.current?.contentDocument;
          if (doc && !isBrokenPreviewPage(doc)) {
            clearErrorTimer();
            setPageError(null);
          }
        } catch (err) {
          reportIgnored(err, 'preview frame cross-origin when it reported ready');
        }
        reportRoute(data.route, pendingRouteRef.current !== null);
        clearRecoveryTimer();
        clearRefreshTimer();
        recoveryAttemptsRef.current = 0;
        pendingRouteRef.current = null;
        navigationRef.current = null;
        if (pendingRouteTimerRef.current) {
          clearTimeout(pendingRouteTimerRef.current);
          pendingRouteTimerRef.current = null;
        }
        setCurrentRoute(data.route);
        setPreviewSelectionActive(false);
        if (session) {
          postToPreview({
            type: 'halley:set-mode',
            mode,
            readOnly: !session.canEdit,
            persona,
            touchLayout: isMobile,
            safeAreaBottom: isMobile ? measureSafeAreaBottom() : 0,
          });
          sendViewportMetrics();
        }
        postToPreview({ type: 'halley:pins', pins: pinsRef.current });
        if (pendingHighlightKeyRef.current) {
          const k = pendingHighlightKeyRef.current;
          pendingHighlightKeyRef.current = null;
          postToPreview({ type: 'halley:highlight', key: k });
          setTimeout(() => {
            postToPreview({ type: 'halley:highlight', key: null });
          }, 1400);
        }
      } else if (data.type === 'halley:refresh-current') {
        if (data.id === refreshSeqRef.current) clearRefreshTimer();
      } else if (data.type === 'halley:reloading') {
        expectLoad(data.cause, data.files);
      } else if (data.type === 'halley:hot-status') {
        setLiveRefresh(data.state);
      } else if (data.type === 'halley:navigate-request') {
        const frame = iframeRef.current;
        let target: URL | null = null;
        try {
          target = new URL(data.href, window.location.href);
        } catch (err) {
          reportIgnored(err, 'preview navigate-request with an unparsable href');
        }
        if (!frame || !target || target.origin !== window.location.origin) return;
        const prefix = session ? previewPath(session, '/').replace(/\/$/, '') : null;
        const inPreview = prefix !== null && (target.pathname === prefix || target.pathname.startsWith(`${prefix}/`));
        if (!inPreview || !onNavigateRequest) {
          expectLoad('navigate');
          replaceFrameLocation(frame, target.href);
          return;
        }
        const route = `${target.pathname.slice(prefix.length) || '/'}${target.search}`;
        onNavigateRequestStable(route);
      } else if (data.type === 'halley:route-changed') {
        reportRoute(data.route, pendingRouteRef.current !== null);
        pendingRouteRef.current = null;
        navigationRef.current = null;
        if (pendingRouteTimerRef.current) {
          clearTimeout(pendingRouteTimerRef.current);
          pendingRouteTimerRef.current = null;
        }
        lastNavigationAtRef.current = Date.now();
        setCurrentRoute(data.route);
      } else if (data.type === 'halley:selection-changed') {
        setPreviewSelectionActive(Boolean(data.active));
      } else if (data.type === 'halley:preview-pointerdown') {
        onPreviewPointerDownStable();
      } else if (data.type === 'halley:request-mode') {
        if (data.mode === 'edit' || data.mode === 'browse') onRequestModeStable(data.mode);
      } else if (data.type === 'halley:element-context') {
        // Only sent when the user explicitly presses "Ask AI" in the preview.
        const frame = iframeRef.current?.getBoundingClientRect();
        let from: PreviewRect | null = null;
        if (data.rect && frame) {
          // Convert iframe-viewport coords to page coords, clipped to the visible frame.
          const left = Math.max(frame.left, frame.left + data.rect.left);
          const top = Math.max(frame.top, frame.top + data.rect.top);
          const right = Math.min(frame.right, frame.left + data.rect.left + data.rect.width);
          const bottom = Math.min(frame.bottom, frame.top + data.rect.top + data.rect.height);
          if (right > left && bottom > top) from = { left, top, width: right - left, height: bottom - top };
        }
        onElementContextStable(data.context, from);
      } else if (data.type === 'halley:patch-saved') {
        onPatchSavedStable();
      }
    };
    window.addEventListener('message', onMsg);
    return () => window.removeEventListener('message', onMsg);
  }, [mode, session, persona, isMobile]);

  return {
    iframeRef,
    currentRoute,
    currentRouteRef,
    lastNavigationAtRef,
    previewSelectionActive,
    liveRefresh,
    pageError,
    postToPreview,
    reloadPreview,
    refreshPreview,
    handlePreviewLoad,
    navigatePreview,
    highlightInPreview,
    setPreviewPins,
    setCaptureMode,
    highlightOnNextReady,
  };
}
