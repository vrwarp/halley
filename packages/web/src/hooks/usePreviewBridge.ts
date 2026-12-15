import type {
  EditorSessionDto,
  ElementContext,
  PostMessageFromPreview,
  PostMessageToPreview,
  PreviewMode,
  PreviewRect,
} from '@halley/shared';
import { previewBasePath } from '@halley/shared';
import { useEffect, useRef, useState } from 'react';
import { planPreviewRequest, runPreviewRequest } from '../lib/preview-requests.js';
import { reportIgnored, useStableCallback } from '../lib/retry.js';

export type PreviewPin = { key: string; n: number };

export interface UsePreviewBridgeOptions {
  session: EditorSessionDto | null;
  mode: PreviewMode;
  persona: 'non-technical' | 'developer';
  isMobile: boolean;
  /** "Ask Halley…" pressed in the preview; `from` is the element rect in page coords (clipped). */
  onElementContext: (ctx: ElementContext, from: PreviewRect | null) => void;
  /** The user tapped/clicked inside the preview. */
  onPreviewPointerDown: () => void;
  /** An inline edit was saved to disk by the preview bridge. */
  onPatchSaved: () => void;
  /**
   * The preview reported its route. `shellInitiated`: the result of a navigation the editor started
   * (page switcher, Back/Forward, first load), so a different route is a redirect, not a new step.
   */
  onRouteReport?: (route: string, shellInitiated: boolean) => void;
  /** A link inside the preview was clicked; `route` is relative to the preview base (may carry `?query`). */
  onNavigateRequest?: (route: string) => void;
  /** The page the frame's `src` first opens (relative to the preview base). */
  startRoute?: string;
}

/**
 * What the page in the frame said it is. The app never reads the frame's document: a page that
 * runs Halley's script reports itself (`halley:ready`, `halley:status`); one that said nothing
 * by its load event is `unknown` (an error page, an aborted load, or a site elsewhere).
 * `loading`: the app sent the frame somewhere and nothing has loaded or reported since.
 */
type FrameState = 'loading' | 'unknown' | 'bridge' | 'starting' | 'crashed';

/**
 * Navigates the preview iframe without adding a session-history entry. Setting `iframe.src` (or a
 * plain link click inside a same-origin frame) pushes onto the tab's joint history, which made Back
 * step through preview pages and then leave the app; the editor mirrors the page into its own URL.
 * (`location.replace` is a write any embedding page may make; the frame's location is never read.)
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
  return `${previewBasePath(session.id, session.previewKey ?? '')}${baseSuffix}${clean}`;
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

const TRANSIENT_PREVIEW_ERROR_RE =
  /transport was disconnected|Preview upstream temporarily unavailable|502 Bad Gateway|503 Service Temporarily Unavailable|504 Gateway Time-out|Preview server is starting/i;
/** Text only a page carrying the editor bridge has (its early observer script). */
const BRIDGE_MARKER = '__HALLEY_SOURCE_MAP__';
/** How long after its load event a page may still report itself before it counts as `unknown`. */
const LOAD_REPORT_GRACE_MS = 400;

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
  onPatchSaved,
  onRouteReport,
  onNavigateRequest,
  startRoute = '/',
}: UsePreviewBridgeOptions) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [currentRoute, setCurrentRoute] = useState('/');
  const currentRouteRef = useRef(currentRoute);
  currentRouteRef.current = currentRoute;
  const [previewSelectionActive, setPreviewSelectionActive] = useState(false);
  /** The page in the frame shows another site inside it (a video, a map): it may be blank there. */
  const [previewHasEmbeds, setPreviewHasEmbeds] = useState(false);
  const lastPreviewReloadAtRef = useRef(0);
  const lastNavigationAtRef = useRef(0);
  const pendingRouteRef = useRef<string | null>(null);
  const pendingRouteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recoveryAttemptsRef = useRef(0);
  const pinsRef = useRef<PreviewPin[]>([]);
  const frameStateRef = useRef<FrameState>('loading');
  /** The page the frame was last sent to or last reported (for reloading a page that says nothing). */
  const frameRouteRef = useRef(startRoute);
  /** The frame was sent to a site that is not this preview (a link in Browse mode). */
  const frameExternalRef = useRef(false);
  /** `halley:ready` / `halley:status` reports not yet matched with a load event. */
  const unmatchedReportsRef = useRef(0);
  const loadCheckTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingHighlightKeyRef = useRef<string | null>(null);
  const onElementContextStable = useStableCallback(onElementContext);
  const onPreviewPointerDownStable = useStableCallback(onPreviewPointerDown);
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

  const clearRecoveryTimer = () => {
    if (recoveryTimerRef.current) {
      clearTimeout(recoveryTimerRef.current);
      recoveryTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearRecoveryTimer();
      if (pendingRouteTimerRef.current) clearTimeout(pendingRouteTimerRef.current);
      if (loadCheckTimerRef.current) clearTimeout(loadCheckTimerRef.current);
    };
  }, []);

  /**
   * Target `*`: the preview's origin is not the app's to rely on. Nothing secret is ever put in a
   * message; whatever page is in the frame may read it.
   */
  const postToPreview = (payload: PostMessageToPreview) => {
    try {
      iframeRef.current?.contentWindow?.postMessage(payload, '*');
    } catch (err) {
      reportIgnored(err, 'postMessage to preview iframe failed');
    }
  };

  const reloadPreview = (force = false) => {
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
      replaceFrameLocation(frame, previewPath(session, pendingRouteRef.current));
      return;
    }
    const state = frameStateRef.current;
    if (session && (state === 'unknown' || state === 'loading')) {
      // A page with none of Halley's script cannot be asked to reload: load its page afresh. A site
      // elsewhere (a link followed in Browse mode), or a page still loading, is only left when the
      // reload was asked for.
      if (force || (state === 'unknown' && !frameExternalRef.current)) {
        frameExternalRef.current = false;
        frameStateRef.current = 'loading';
        replaceFrameLocation(frame, previewPath(session, frameRouteRef.current));
      }
      return;
    }
    postToPreview({ type: 'halley:reload', force });
  };

  /**
   * Called on the frame's load event. A page that reported itself first is fine. One that says
   * nothing may be a transient mid-SSR Astro restart (`transport was disconnected`), a reverse-proxy
   * 502/504 or an aborted empty stream: the app asks for the same page itself to tell which (it
   * never reads the frame's document), and if it was transient polls `/__editor/health` until
   * `astro dev` is ready, then reloads. A genuine error page is left alone.
   */
  const handlePreviewLoad = () => {
    clearRecoveryTimer();
    if (loadCheckTimerRef.current) clearTimeout(loadCheckTimerRef.current);
    loadCheckTimerRef.current = null;
    if (!session) return;
    if (unmatchedReportsRef.current > 0) {
      unmatchedReportsRef.current = 0;
      return;
    }
    frameStateRef.current = 'unknown';
    loadCheckTimerRef.current = setTimeout(() => {
      loadCheckTimerRef.current = null;
      if (unmatchedReportsRef.current > 0) {
        // It reported itself after all (messages and load events can cross)
        unmatchedReportsRef.current = 0;
        return;
      }
      if (frameExternalRef.current) return;
      void probeSilentPage(previewBasePath(session.id, session.previewKey ?? ''), previewPath(session, frameRouteRef.current));
    }, LOAD_REPORT_GRACE_MS);
  };

  const probeSilentPage = async (previewBase: string, url: string) => {
    let html = '';
    try {
      const res = await fetch(url, { cache: 'no-store', credentials: 'same-origin', headers: { Accept: 'text/html' } });
      if (!(res.headers.get('content-type') || 'text/html').includes('html')) return;
      html = await res.text();
    } catch (err) {
      reportIgnored(err, 'checking a preview page that did not report itself failed');
      return;
    }
    // Transient (or already over, so the page now carries the bridge): wait for astro, then reload
    const transient = TRANSIENT_PREVIEW_ERROR_RE.test(html) || html.trim() === '' || html.includes(BRIDGE_MARKER);
    if (!transient || recoveryAttemptsRef.current >= 20) return;
    const schedulePoll = (delayMs: number) => {
      clearRecoveryTimer();
      recoveryTimerRef.current = setTimeout(async () => {
        recoveryTimerRef.current = null;
        if (recoveryAttemptsRef.current >= 20) return;
        recoveryAttemptsRef.current += 1;
        try {
          const res = await fetch(`${previewBase}/__editor/health`, {
            cache: 'no-store',
            headers: { Accept: 'application/json' },
          });
          if (res.ok) {
            const data = (await res.json()) as { astroReady?: boolean; astroState?: string };
            if (data.astroState === 'crashed') return;
            if (data.astroReady) {
              reloadPreview(true);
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
  };

  /** Navigates the iframe; returns false (doing nothing) before the session is loaded. */
  const navigatePreview = (route: string): boolean => {
    if (!session) return false;
    clearRecoveryTimer();
    recoveryAttemptsRef.current = 0;
    const clean = route.startsWith('/') ? route : `/${route}`;
    lastNavigationAtRef.current = Date.now();
    pendingRouteRef.current = clean;
    if (pendingRouteTimerRef.current) clearTimeout(pendingRouteTimerRef.current);
    pendingRouteTimerRef.current = setTimeout(() => {
      pendingRouteRef.current = null;
      pendingRouteTimerRef.current = null;
    }, 5_000);
    frameRouteRef.current = clean;
    frameExternalRef.current = false;
    frameStateRef.current = 'loading';
    setPreviewHasEmbeds(false);
    if (iframeRef.current) {
      replaceFrameLocation(iframeRef.current, previewPath(session, clean));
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
    /** A page reported itself; its load event (usually still to come) is then not a silent one. */
    const noteReport = () => {
      const loadAlreadyJudged = frameStateRef.current === 'unknown' && loadCheckTimerRef.current === null;
      if (!loadAlreadyJudged) unmatchedReportsRef.current += 1;
    };
    const onMsg = (e: MessageEvent) => {
      // Only the preview frame's own window, whatever its origin; its messages are untrusted input.
      const frameWin = iframeRef.current?.contentWindow;
      if (!frameWin || e.source !== frameWin) return;
      const data = e.data as PostMessageFromPreview;
      if (!data || typeof data !== 'object') return;
      if (data.type === 'halley:request') {
        if (!session) return;
        const plan = planPreviewRequest(session.id, data);
        if (!plan) return;
        void runPreviewRequest(plan).then((result) => {
          postToPreview({ type: 'halley:response', id: plan.id, ...result });
        });
        return;
      }
      if (data.type === 'halley:status') {
        noteReport();
        frameStateRef.current = data.state === 'crashed' ? 'crashed' : 'starting';
        frameExternalRef.current = false;
        setPreviewHasEmbeds(false);
        return;
      }
      if (data.type === 'halley:ready') {
        noteReport();
        frameStateRef.current = 'bridge';
        frameExternalRef.current = false;
        if (typeof data.route === 'string') frameRouteRef.current = data.route;
        reportRoute(data.route, pendingRouteRef.current !== null);
        clearRecoveryTimer();
        recoveryAttemptsRef.current = 0;
        pendingRouteRef.current = null;
        if (pendingRouteTimerRef.current) {
          clearTimeout(pendingRouteTimerRef.current);
          pendingRouteTimerRef.current = null;
        }
        setCurrentRoute(data.route);
        setPreviewSelectionActive(false);
        // A new page: it says again whether it has embeds
        setPreviewHasEmbeds(false);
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
          if (!inPreview) frameExternalRef.current = true;
          replaceFrameLocation(frame, target.href);
          return;
        }
        const route = `${target.pathname.slice(prefix.length) || '/'}${target.search}`;
        onNavigateRequestStable(route);
      } else if (data.type === 'halley:route-changed') {
        if (typeof data.route === 'string') frameRouteRef.current = data.route;
        reportRoute(data.route, pendingRouteRef.current !== null);
        pendingRouteRef.current = null;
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
      } else if (data.type === 'halley:element-context') {
        // Only sent when the user explicitly presses "Ask Halley…" in the preview.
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
      } else if (data.type === 'halley:embeds') {
        setPreviewHasEmbeds(data.present === true);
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
    previewHasEmbeds,
    postToPreview,
    reloadPreview,
    handlePreviewLoad,
    navigatePreview,
    highlightInPreview,
    setPreviewPins,
    setCaptureMode,
    highlightOnNextReady,
  };
}
