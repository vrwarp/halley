import type {
  EditorSessionDto,
  ElementContext,
  PostMessageFromPreview,
  PostMessageToPreview,
  PreviewMode,
  PreviewRect,
} from '@halley/shared';
import { useEffect, useRef, useState } from 'react';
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

const TRANSIENT_PREVIEW_ERROR_RE =
  /transport was disconnected|Preview upstream temporarily unavailable|502 Bad Gateway|503 Service Temporarily Unavailable|504 Gateway Time-out/i;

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
}: UsePreviewBridgeOptions) {
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const [currentRoute, setCurrentRoute] = useState('/');
  const currentRouteRef = useRef(currentRoute);
  currentRouteRef.current = currentRoute;
  const [previewSelectionActive, setPreviewSelectionActive] = useState(false);
  const lastPreviewReloadAtRef = useRef(0);
  const lastNavigationAtRef = useRef(0);
  const pendingRouteRef = useRef<string | null>(null);
  const pendingRouteTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recoveryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const recoveryAttemptsRef = useRef(0);
  const pinsRef = useRef<PreviewPin[]>([]);
  const pendingHighlightKeyRef = useRef<string | null>(null);
  const onElementContextStable = useStableCallback(onElementContext);
  const onPreviewPointerDownStable = useStableCallback(onPreviewPointerDown);
  const onPatchSavedStable = useStableCallback(onPatchSaved);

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
    if (session) {
      try {
        const win = frame.contentWindow;
        const doc = frame.contentDocument;
        const href = win?.location?.href;
        if (!href || href === 'about:blank' || !href.includes(`/p/${session.id}`)) {
          if (force || href === 'about:blank') {
            frame.src = previewPath(session, currentRouteRef.current);
          }
          return;
        }
        const hasBridge = Boolean(doc?.getElementById('__halley-bridge-host'));
        if (!hasBridge) {
          if (force || doc?.readyState === 'complete') {
            if (typeof win?.location?.reload === 'function') {
              win.location.reload();
            } else {
              frame.src = previewPath(session, currentRouteRef.current);
            }
          }
          return;
        }
      } catch (err) {
        // Cross-origin frame navigated to external link in Browse mode (or browser error page):
        // reset src back to preview when forced.
        reportIgnored(err, 'preview frame cross-origin during reload');
        if (force) {
          frame.src = previewPath(session, currentRouteRef.current);
        }
        return;
      }
    }
    postToPreview({ type: 'halley:reload', force });
  };

  /**
   * Detects when an iframe load completed without the Halley client bridge due to a transient
   * mid-SSR Astro restart (`transport was disconnected`), reverse-proxy 502/504, or aborted empty
   * stream, and polls `/__editor/health` until `astro dev` is ready to reload cleanly.
   */
  const handlePreviewLoad = () => {
    clearRecoveryTimer();
    if (!session) return;
    const frame = iframeRef.current;
    if (!frame) return;
    try {
      const win = frame.contentWindow;
      const doc = frame.contentDocument;
      const href = win?.location?.href;
      if (!href || href === 'about:blank' || !href.includes(`/p/${session.id}`)) return;
      if (doc?.getElementById('__halley-bridge-host')) {
        recoveryAttemptsRef.current = 0;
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
      if (recoveryAttemptsRef.current >= 20) return;

      const sid = session.id;
      const schedulePoll = (delayMs: number) => {
        clearRecoveryTimer();
        recoveryTimerRef.current = setTimeout(async () => {
          recoveryTimerRef.current = null;
          if (recoveryAttemptsRef.current >= 20) return;
          recoveryAttemptsRef.current += 1;
          try {
            const res = await fetch(`/p/${encodeURIComponent(sid)}/__editor/health`, {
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
    } catch (err) {
      // Cross-origin navigation in Browse mode: leave untouched.
      reportIgnored(err, 'preview load inspection skipped (cross-origin)');
    }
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
    if (iframeRef.current) {
      iframeRef.current.src = previewPath(session, clean);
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

  /** Flash-highlight `key` once the preview reports ready (after a navigation). */
  const highlightOnNextReady = (key: string) => {
    pendingHighlightKeyRef.current = key;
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
    };
    sendMode();
    if (!isMobile) return;
    window.addEventListener('orientationchange', sendMode);
    window.addEventListener('resize', sendMode);
    return () => {
      window.removeEventListener('orientationchange', sendMode);
      window.removeEventListener('resize', sendMode);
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
        clearRecoveryTimer();
        recoveryAttemptsRef.current = 0;
        pendingRouteRef.current = null;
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
      } else if (data.type === 'halley:route-changed') {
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
    postToPreview,
    reloadPreview,
    handlePreviewLoad,
    navigatePreview,
    highlightInPreview,
    setPreviewPins,
    highlightOnNextReady,
  };
}
