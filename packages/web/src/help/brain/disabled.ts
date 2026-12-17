/**
 * Disabled things explain themselves. Each important control carries `data-help-id` (and, when it
 * knows, `data-help-reason` with why it is disabled right now). Tapping or long-pressing it while
 * it is disabled opens a one-line answer drawn from Halley's help documents, before any question.
 *
 * Every line here is taken from a help document; `docPhrase` is the passage it comes from, and a
 * test checks that the document still says it (so the two cannot drift apart).
 */
import type { DisabledAnswer } from '../engine/types.js';

export interface DisabledReason {
  /** The one line Help shows (VOICE.md: short, no blame, what happens next). */
  line: string;
  /** Words that appear in the help document this comes from. */
  docPhrase: string;
}

export interface DisabledControl {
  /** What the control is, for the card's title ("Publish to Live Site"). */
  name: string;
  doc: { topic: string; title: string };
  /** Why it can be disabled, by `data-help-reason`; `default` when the control doesn't say. */
  reasons: Record<string, DisabledReason> & { default: DisabledReason };
}

export const DISABLED_CONTROLS: Record<string, DisabledControl> = {
  'publish-confirm': {
    name: 'Publish to Live Site',
    doc: { topic: 'publishing', title: 'Publishing, site checks and going live' },
    reasons: {
      default: {
        line: 'Publish to Live Site waits until there are changes, no choice is waiting, and no publish is already running.',
        docPhrase: 'is greyed out when there are no changes',
      },
      no_changes: { line: 'There are no changes to publish yet. Make a change and it will light up.', docPhrase: 'No file changes selected yet.' },
      choice_needed: { line: 'A "Your choice needed" card is waiting. Choose on it, and Publish lights up.', docPhrase: 'when a **Your choice needed** card is waiting' },
      running: { line: 'A publish is already running. It lights up again when that one finishes.', docPhrase: 'or while a publish is already running' },
    },
  },
  'dashboard.new-edit': {
    name: 'New edit',
    doc: { topic: 'dashboard-and-drafts', title: 'The dashboard, drafts and your account' },
    reasons: {
      default: { line: 'Type a title first. The button lights up as soon as there is one.', docPhrase: 'The button is greyed out until you type a title.' },
    },
  },
  'chat.get-latest': {
    name: 'Get latest',
    doc: { topic: 'chat-and-editor', title: 'The editor screen and chatting with Halley' },
    reasons: {
      default: { line: 'Get latest waits while Halley is working. It comes back when Halley has finished.', docPhrase: 'Disabled while Halley is working.' },
    },
  },
  'chat.undo': {
    name: 'Undo',
    doc: { topic: 'chat-and-editor', title: 'The editor screen and chatting with Halley' },
    reasons: {
      default: { line: 'There is nothing to undo yet. Undo lights up after your first change.', docPhrase: 'It is greyed out when there are no restore points' },
    },
  },
  'chat.add': {
    name: 'Add',
    doc: { topic: 'chat-and-editor', title: 'The editor screen and chatting with Halley' },
    reasons: {
      default: { line: 'Add waits for a moment while a file uploads or a screenshot is taken.', docPhrase: 'While a file is uploading or a screenshot is being taken, **Add** is greyed out for a moment.' },
    },
  },
  'page.create': {
    name: 'Create page',
    doc: { topic: 'pages', title: 'Creating pages and page visibility' },
    reasons: {
      default: { line: 'Create page waits for a title and a page address, and for any photo to finish uploading.', docPhrase: '**Create page** stays disabled until there is a title and a valid Page URL, and while a photo is uploading.' },
    },
  },
  'page.retry-content': {
    name: 'Retry writing content',
    doc: { topic: 'pages', title: 'Creating pages and page visibility' },
    reasons: {
      default: { line: "This waits until your daily assistant allowance is back. You can still write the page yourself.", docPhrase: 'disabled while your daily AI budget is still used up' },
    },
  },
  'chat.start-editing': {
    name: 'Start editing',
    doc: { topic: 'chat-and-editor', title: 'The editor screen and chatting with Halley' },
    reasons: {
      default: { line: 'Start editing waits while Halley is answering. It lights up when the answer is done.', docPhrase: '**Start editing** is disabled while Halley is answering' },
    },
  },
};

/**
 * Where to look to make a greyed-out control light up (fix round 1: Help sat over the very box it
 * talked about): the title box for New edit; otherwise the control itself.
 */
export const DISABLED_SHOW: Record<string, string> = {
  'dashboard.new-edit': 'dashboard.title',
};

/** The one-line answer for a disabled control, or null when Help has none for it. */
export function disabledAnswer(helpId: string | null | undefined, reason?: string | null): DisabledAnswer | null {
  if (!helpId) return null;
  const control = DISABLED_CONTROLS[helpId];
  if (!control) return null;
  const r = (reason && control.reasons[reason]) || control.reasons.default;
  return { helpId, reason: reason && control.reasons[reason] ? reason : null, line: r.line, doc: control.doc };
}

/** True when the element (or the control it sits in) is disabled. */
export function isDisabledControl(el: Element | null): boolean {
  if (!el) return false;
  const control = el.closest('button, input, select, textarea, [role="button"], [aria-disabled]');
  if (!control) return false;
  return (control as HTMLButtonElement).disabled === true || control.getAttribute('aria-disabled') === 'true';
}
