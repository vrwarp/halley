/**
 * Disabled things explain themselves. Each important control carries `data-help-id` (and, when it
 * knows, `data-help-reason` with why it is disabled right now). Tapping it while it is disabled
 * shows a one-line answer drawn from Halley's help documents beside it.
 *
 * Every line here is taken from a help document; `docPhrase` is the passage it comes from, and a
 * test checks that the document still says it (so the two cannot drift apart).
 */

/** The one-line answer for a disabled control. */
export interface DisabledAnswer {
  helpId: string;
  reason: string | null;
  /** The one-line answer, from Halley's help documents. */
  line: string;
  /** The help document it comes from, and its title. */
  doc: { topic: string; title: string } | null;
}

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

/** The one-line answer for a disabled control, or null when Help has none for it. */
export function disabledAnswer(helpId: string | null | undefined, reason?: string | null): DisabledAnswer | null {
  if (!helpId) return null;
  const control = DISABLED_CONTROLS[helpId];
  if (!control) return null;
  const r = (reason && control.reasons[reason]) || control.reasons.default;
  return { helpId, reason: reason && control.reasons[reason] ? reason : null, line: r.line, doc: control.doc };
}

const CONTROL = 'button, input, select, textarea, [role="button"], [aria-disabled]';

function isDisabled(el: Element): boolean {
  return (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true';
}

/** The answer for a disabled control under (x, y), or null (Help's own screens are skipped). */
export function disabledAnswerAt(doc: Document, target: EventTarget | null, x: number, y: number): DisabledAnswer | null {
  // Disabled controls receive no click, and in some browsers no pointer events either: look under the
  // finger. Only the top layer counts: the first control found wins (an open menu's item over a greyed-out
  // button is a tap on the menu), and a disabled control must be the top element, hold it, or sit in it
  // (a menu or backdrop covering it is not a tap on it)
  const under = typeof doc.elementsFromPoint === 'function' ? doc.elementsFromPoint(x, y) : [];
  const top = under[0] ?? null;
  const first = under.find((e) => e.matches(CONTROL)) ?? null;
  const onTop = first && isDisabled(first) && top && (first === top || first.contains(top) || top.contains(first)) ? first : null;
  const el = under.length > 0 ? onTop : target instanceof Element ? target.closest(CONTROL) : null;
  if (!el || !isDisabled(el) || el.closest('[data-help-ui]')) return null;
  const labelled = el.closest('[data-help-id]');
  return disabledAnswer(labelled?.getAttribute('data-help-id'), labelled?.getAttribute('data-help-reason'));
}

/** Listens for taps on disabled controls. Returns a function that stops listening. */
export function installDisabledTaps(onAnswer: (a: DisabledAnswer, at: { x: number; y: number }) => void, doc: Document = document): () => void {
  const onUp = (e: PointerEvent) => {
    if (e.button !== undefined && e.button > 0) return;
    const a = disabledAnswerAt(doc, e.target, e.clientX, e.clientY);
    if (a) onAnswer(a, { x: e.clientX, y: e.clientY });
  };
  doc.addEventListener('pointerup', onUp, { capture: true, passive: true });
  return () => doc.removeEventListener('pointerup', onUp, { capture: true });
}
