/**
 * The Help tab tucks away when it sits over the page's content (fix round 1 leftover): it narrows to
 * a small "?" on the screen's edge, still one tap away (and the same "Help" for screen readers), and
 * comes back to full size when nothing is under it, or while it has the pointer or the focus.
 */

const CONTENT = 'a,button,input,textarea,select,label,img,svg,video,iframe,[role="button"],[contenteditable="true"],h1,h2,h3,h4,p,li,td,th';

/** True when something the person reads or taps lies under `rect` (Help's own UI and bare backgrounds don't count). */
export function overlapsContent(rect: { left: number; top: number; width: number; height: number }, elementsFromPoint: (x: number, y: number) => Element[]): boolean {
  // A grid over the whole tab, to its right edge (fix round 3: on case pages a box's text began just
  // inside the tab's right edge, and three points in its middle missed it)
  const points: Array<[number, number]> = [];
  for (const fx of [0.25, 0.5, 0.85, 0.98]) for (const fy of [0.2, 0.5, 0.8]) points.push([rect.left + rect.width * fx, rect.top + rect.height * fy]);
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
