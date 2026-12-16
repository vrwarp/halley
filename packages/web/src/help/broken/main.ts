/**
 * The broken-day page at `/help` (decision 58): one page, an entry of the app's own build
 * (`help.html`), so it shares the app's build and can break with it ("one build only", owner). The
 * Service Worker keeps it and serves it when Halley can't be reached; the app sends people here when
 * its own scripts or Help's sheet fail.
 */
import { startHelpPage } from './page.js';

const pageRoot = document.getElementById('halley-help-page');
if (pageRoot) {
  void startHelpPage(pageRoot).catch((err) => {
    // The page's plain words (in the HTML) stay: the person can still read who to contact
    console.error('[halley] help: the help page could not start', err);
  });
}
