/**
 * Recognises a preview page that astro dev could not render, and reads what went wrong.
 *
 * astro dev answers with an almost empty page that only loads Vite's client, or, when a component
 * fails after the page was started, with a page that stops there and loads that client once more.
 * The error itself arrives a moment later, in an overlay element Vite's client adds.
 */

export interface PreviewPageError {
  /** The page that is broken, e.g. `/about`. */
  route: string;
  /** What went wrong, for Halley and for "technical details"; '' while (or when) not known. */
  message: string;
  /** Not known yet whether the page is broken or the preview server just stopped while rendering it. */
  checking: boolean;
}

const MAX_MESSAGE = 400;

export function isBrokenPreviewPage(doc: Document): boolean {
  if (doc.querySelector('vite-error-overlay')) return true;
  const viteClients = doc.querySelectorAll('script[src$="/@vite/client"]').length;
  if (viteClients > 1) return true;
  return viteClients === 1 && !doc.getElementById('__halley-bridge-host') && !(doc.body?.textContent ?? '').trim();
}

/** The error shown in the overlay, e.g. `ReferenceError: x is not defined (components/Hero.astro:3:5)`. */
export function readPreviewError(doc: Document): string {
  const root = doc.querySelector('vite-error-overlay')?.shadowRoot;
  if (!root) return '';
  const text = (selector: string) => (root.querySelector(selector)?.textContent ?? '').replace(/\s+/g, ' ').trim();
  // Astro's overlay, then Vite's own
  const name = text('#name');
  const message = text('#message-content') || text('.message-body');
  const file = text('#code > header > h2') || text('.file');
  const what = [name, message].filter(Boolean).join(': ');
  return `${what.slice(0, MAX_MESSAGE)}${file ? ` (${file.slice(-200)})` : ''}`.trim();
}

/** What "Ask Halley to fix it" sends. */
export function fixPagePrompt(error: PreviewPageError): string {
  return error.message
    ? `The page ${error.route} shows an error in the preview instead of the page. Please find the cause and fix it. The error: ${error.message}`
    : `The page ${error.route} shows an error in the preview instead of the page. Please find the cause and fix it.`;
}
