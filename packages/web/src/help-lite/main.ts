/**
 * Halley Help's own small bundle (`/help-lite/help.js`): the error card and the device layer (cards,
 * the scripted brain, the recorder, the waiting tray, Text / Call a contact, Copy report), built on
 * its own with no chunks shared with the main app, and precached by the Service Worker next to the
 * offline page. It opens:
 *
 * - on the layer-2 help page (`/offline.html`, an element `#halley-help-page`), by itself;
 * - from `index.html`'s boot check when the main app's scripts didn't load;
 * - from the app's error boundary, and when Help's own sheet fails (`window.HalleyHelpLite.open`).
 */
import { closeOverlay, openOverlay, type LiteOpenOptions } from './overlay.js';
import { startHelpPage } from './page.js';

declare global {
  interface Window {
    HalleyHelpLite?: { open: (opts: LiteOpenOptions) => Promise<void>; close: () => void; version: string };
  }
}

window.HalleyHelpLite = { open: openOverlay, close: closeOverlay, version: '1' };

const pageRoot = document.getElementById('halley-help-page');
if (pageRoot) {
  void startHelpPage(pageRoot).catch((err) => {
    // The page's plain words (in the HTML) stay: the person can still read who to contact
    console.error('[halley] help: the help page could not start', err);
  });
}
// The boot check asked for help before this bundle arrived
const pending = (window as unknown as { __halleyHelpPending?: LiteOpenOptions }).__halleyHelpPending;
if (pending) void openOverlay(pending);
