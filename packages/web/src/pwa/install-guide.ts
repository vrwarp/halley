import type { PWAInstallElement } from '@khmyznikov/pwa-install';

/**
 * Install steps for browsers that can install Halley but never prompt for it (Safari, every browser
 * on iPhone and iPad, Firefox on Android, in-app browsers). The steps are the `<pwa-install>`
 * element from `@khmyznikov/pwa-install`, which knows each browser's own menus. It is large, so it
 * loads on the first click and this file decides, without it, whether there is anything to show.
 */

/**
 * On Android the element shows steps only in its phone layout. Its wide layout has a single Install
 * button that needs the browser's prompt, so without one it would do nothing.
 */
export const ANDROID_GUIDE_QUERY = '(max-width: 767px) and (min-height: 496px)';

let safariHasAddToDock: boolean | null = null;

/** Safari 17 also runs on macOS versions without Add to Dock; this is the element's own test for it. */
function detectAddToDock(): boolean {
  safariHasAddToDock ??=
    document.createElement('audio').canPlayType('audio/wav; codecs="1"') !== '' &&
    typeof OffscreenCanvas !== 'undefined' &&
    new OffscreenCanvas(1, 1).getContext('webgl') !== null;
  return safariHasAddToDock;
}

/** Mirrors the platform checks in the element, so the button is never offered with nothing behind it. */
export function hasInstallGuide(): boolean {
  if (typeof window === 'undefined') return false;
  const { userAgent: ua, maxTouchPoints } = window.navigator;
  // iPhone and iPad: both say "Mac" ("like Mac OS X"), and no Mac has a touchscreen
  if (/Mac/.test(ua) && maxTouchPoints > 2) return true;
  if (/Android/i.test(ua)) {
    return !('BeforeInstallPromptEvent' in window) && (window.matchMedia?.(ANDROID_GUIDE_QUERY).matches ?? false);
  }
  const safari = /Macintosh.*Version\/(\d+)\./.exec(ua);
  return !maxTouchPoints && safari !== null && Number(safari[1]) >= 17 && detectAddToDock();
}

let element: PWAInstallElement | null = null;
let wanted = false;

/** Opens the steps. Rejects when the element's code cannot be loaded. */
export async function showInstallGuide(): Promise<void> {
  wanted = true;
  await import('@khmyznikov/pwa-install');
  if (!wanted) return; // the dashboard was left while it loaded
  if (!element) {
    element = document.createElement('pwa-install') as PWAInstallElement;
    element.manifestUrl = '/manifest.webmanifest';
    // Install was just clicked: go straight to the steps
    element.manualHowTo = true;
    // From iOS 26 and Safari 26 the element draws see-through glass, and the page's text shows behind
    // the steps. Same test as the element's own; its --base-color follows light and dark mode.
    if (CSS.supports('text-wrap', 'pretty')) {
      element.styles = { background: 'rgb(var(--base-color) / 95%)' };
    }
    document.body.append(element);
  }
  element.showDialog(true);
}

export function hideInstallGuide(): void {
  wanted = false;
  element?.hideDialog();
}
