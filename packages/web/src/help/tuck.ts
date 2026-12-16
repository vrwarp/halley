/**
 * The Help tab tucks away when it sits over the page's content (fix round 1 leftover): it narrows to
 * a small "?" on the screen's edge, still one tap away (and the same "Help" for screen readers), and
 * comes back to full size when nothing is under it, or while it has the pointer or the focus.
 */

const CONTENT = 'a,button,input,textarea,select,label,img,svg,video,iframe,[role="button"],[contenteditable="true"],h1,h2,h3,h4,p,li,td,th';

/** True when something the person reads or taps lies under `rect` (Help's own UI and bare backgrounds don't count). */
export function overlapsContent(rect: { left: number; top: number; width: number; height: number }, elementsFromPoint: (x: number, y: number) => Element[]): boolean {
  const points: Array<[number, number]> = [
    [rect.left + rect.width * 0.5, rect.top + rect.height * 0.5],
    [rect.left + rect.width * 0.85, rect.top + rect.height * 0.3],
    [rect.left + rect.width * 0.85, rect.top + rect.height * 0.7],
  ];
  for (const [x, y] of points) {
    for (const el of elementsFromPoint(x, y)) {
      if (el.closest('[data-help-ui]')) continue;
      if (el.matches(CONTENT) || el.closest(CONTENT)) return true;
      // A text block with words of its own
      if ([...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? '').trim().length > 0)) return true;
    }
  }
  return false;
}
