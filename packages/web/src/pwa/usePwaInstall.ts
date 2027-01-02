import { useCallback, useEffect, useState } from 'react';
import { reportIgnored } from '../lib/retry.js';
import { ANDROID_GUIDE_QUERY, hasInstallGuide, hideInstallGuide, showInstallGuide } from './install-guide.js';

interface BeforeInstallPromptEvent extends Event {
  readonly platforms: string[];
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
  prompt(): Promise<void>;
}

export interface PwaInstallState {
  /** Not installed yet, and this browser can prompt for it or has steps to show. */
  canInstall: boolean;
  /** The install steps could not be loaded (offline, or a new version was deployed). */
  guideFailed: boolean;
  /** Opens the browser's own prompt, or the install steps. False when neither opened. */
  triggerInstall: () => Promise<boolean>;
}

export const INSTALL_GUIDE_FAILED = "Couldn't load the install steps. Check your connection, then reload the page and try again.";

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  const mq = window.matchMedia?.('(display-mode: standalone)')?.matches ?? false;
  const nav = window.navigator as Navigator & { standalone?: boolean };
  return mq || nav.standalone === true;
}

/**
 * Tracks PWA installability: captures beforeinstallprompt on Chromium/Android/Desktop
 * and offers step-by-step install instructions in the browsers that never fire it.
 */
export function usePwaInstall(): PwaInstallState {
  const [isStandalone, setIsStandalone] = useState(detectStandalone);
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [hasGuide, setHasGuide] = useState(hasInstallGuide);
  const [guideFailed, setGuideFailed] = useState(false);

  useEffect(() => {
    if (typeof window === 'undefined') return;

    const onBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const onAppInstalled = () => {
      setDeferredPrompt(null);
      setIsStandalone(true);
    };

    const mq = window.matchMedia?.('(display-mode: standalone)');
    const onMqChange = (e: MediaQueryListEvent) => setIsStandalone(e.matches);

    // Turning an Android phone changes whether the steps can be shown
    const guideMq = window.matchMedia?.(ANDROID_GUIDE_QUERY);
    const onGuideMqChange = () => setHasGuide(hasInstallGuide());

    window.addEventListener('beforeinstallprompt', onBeforeInstallPrompt);
    window.addEventListener('appinstalled', onAppInstalled);
    mq?.addEventListener?.('change', onMqChange);
    guideMq?.addEventListener?.('change', onGuideMqChange);

    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstallPrompt);
      window.removeEventListener('appinstalled', onAppInstalled);
      mq?.removeEventListener?.('change', onMqChange);
      guideMq?.removeEventListener?.('change', onGuideMqChange);
      hideInstallGuide();
    };
  }, []);

  const triggerInstall = useCallback(async () => {
    if (deferredPrompt) {
      await deferredPrompt.prompt();
      await deferredPrompt.userChoice;
      setDeferredPrompt(null);
      return true;
    }
    try {
      setGuideFailed(false);
      await showInstallGuide();
      return true;
    } catch (err) {
      reportIgnored(err, 'install-guide-load');
      setGuideFailed(true);
      return false;
    }
  }, [deferredPrompt]);

  return {
    canInstall: !isStandalone && (Boolean(deferredPrompt) || hasGuide),
    guideFailed,
    triggerInstall,
  };
}
