/**
 * Long-press on any control → "This isn't working" (the control's `data-help-id` and role become
 * the case's subject), and a tap or long-press on a disabled control → its one-line answer.
 *
 * Disabled controls receive no click, and in some browsers no pointer events either, so a press is
 * also checked against the controls under the finger (`elementsFromPoint`).
 */
import type { HelpSubject } from '@halley/shared';

export interface PressTarget {
  subject: HelpSubject;
  disabled: boolean;
  /** Where on screen (for the little "This isn't working" bubble). */
  x: number;
  y: number;
}

const CONTROL = 'button, a, input, select, textarea, summary, [role="button"], [role="menuitem"], [role="tab"], [data-help-id]';
const ROLE_BY_TAG: Record<string, string> = { BUTTON: 'button', A: 'link', INPUT: 'textbox', TEXTAREA: 'textbox', SELECT: 'listbox', SUMMARY: 'button' };

export const LONG_PRESS_MS = 600;
const MOVE_TOLERANCE = 10;

function isDisabled(el: Element): boolean {
  return (el as HTMLButtonElement).disabled === true || el.getAttribute('aria-disabled') === 'true';
}

/** The control a press at (x, y) on `target` is about, or null (Help's own screens are skipped). */
export function controlAt(target: EventTarget | null, x: number, y: number): PressTarget | null {
  let el = target instanceof Element ? target.closest(CONTROL) : null;
  // A disabled control under the finger wins (the event may have gone to its parent)
  if (typeof document !== 'undefined' && typeof document.elementsFromPoint === 'function') {
    const under = document.elementsFromPoint(x, y).find((e) => e.matches(CONTROL) && isDisabled(e));
    if (under) el = under;
  }
  if (!el || el.closest('[data-help-ui]')) return null;
  const labelled = el.closest('[data-help-id]');
  const rawId = labelled?.getAttribute('data-help-id') ?? el.closest('[data-testid]')?.getAttribute('data-testid') ?? null;
  const helpId = rawId && /^[a-z0-9][a-z0-9_.:-]{0,79}$/.test(rawId) ? rawId : undefined;
  const reasonRaw = labelled?.getAttribute('data-help-reason') ?? null;
  const reason = reasonRaw && /^[a-z][a-z0-9_.-]{0,79}$/.test(reasonRaw) ? reasonRaw : undefined;
  const roleAttr = el.getAttribute('role');
  const role = roleAttr && /^[a-z]{1,24}$/.test(roleAttr) ? roleAttr : (ROLE_BY_TAG[el.tagName] ?? 'other');
  return { subject: { ...(helpId ? { helpId } : {}), role, ...(reason ? { reason } : {}) }, disabled: isDisabled(el), x, y };
}

export interface PressHandlers {
  onLongPress: (t: PressTarget) => void;
  onDisabledTap: (t: PressTarget) => void;
}

/** Listens on the document. Returns a function that stops listening. */
export function installPressGestures(h: PressHandlers, doc: Document = document, longPressMs = LONG_PRESS_MS): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let start: { x: number; y: number; target: EventTarget | null; at: number } | null = null;
  let fired = false;

  const clear = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };
  /** The click that ends a long press must not also press the control (only that control's). */
  const swallowClickOn = (control: Element | null) => {
    if (!control) return;
    const stop = (e: Event) => {
      if (!(e.target instanceof Node) || !control.contains(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      doc.removeEventListener('click', stop, { capture: true });
    };
    doc.addEventListener('click', stop, { capture: true });
    setTimeout(() => doc.removeEventListener('click', stop, { capture: true }), 800);
  };

  const onDown = (e: PointerEvent) => {
    if (e.button !== undefined && e.button > 0) return;
    clear();
    fired = false;
    start = { x: e.clientX, y: e.clientY, target: e.target, at: Date.now() };
    timer = setTimeout(() => {
      timer = null;
      if (!start) return;
      const t = controlAt(start.target, start.x, start.y);
      if (!t) return;
      fired = true;
      swallowClickOn(start.target instanceof Element ? start.target.closest(CONTROL) : null);
      h.onLongPress(t);
    }, longPressMs);
  };
  const onMove = (e: PointerEvent) => {
    if (start && Math.hypot(e.clientX - start.x, e.clientY - start.y) > MOVE_TOLERANCE) {
      clear();
      start = null;
    }
  };
  const onUp = (e: PointerEvent) => {
    const s = start;
    clear();
    start = null;
    if (!s || fired) return;
    const t = controlAt(s.target ?? e.target, s.x, s.y);
    if (t?.disabled) h.onDisabledTap(t);
  };
  const onCancel = () => {
    clear();
    start = null;
  };
  const onContextMenu = (e: Event) => {
    if (fired) e.preventDefault();
  };
  doc.addEventListener('pointerdown', onDown, { capture: true, passive: true });
  doc.addEventListener('pointermove', onMove, { capture: true, passive: true });
  doc.addEventListener('pointerup', onUp, { capture: true, passive: true });
  doc.addEventListener('pointercancel', onCancel, { capture: true, passive: true });
  doc.addEventListener('contextmenu', onContextMenu, { capture: true });
  return () => {
    clear();
    doc.removeEventListener('pointerdown', onDown, { capture: true });
    doc.removeEventListener('pointermove', onMove, { capture: true });
    doc.removeEventListener('pointerup', onUp, { capture: true });
    doc.removeEventListener('pointercancel', onCancel, { capture: true });
    doc.removeEventListener('contextmenu', onContextMenu, { capture: true });
  };
}
