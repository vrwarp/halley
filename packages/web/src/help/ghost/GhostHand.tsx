/**
 * The ghost hand: a soft glowing outline on the real button to press next. It only outlines (its
 * middle is empty and it takes no taps), so it never covers its target; the words go in the strip,
 * which moves to the other end of the screen when the button is near it (small screens).
 */
import { useEffect, useState } from 'react';

export interface TargetBox {
  top: number;
  left: number;
  width: number;
  height: number;
}

const PAD = 6;

/** The visible box of Halley's control `data-help-id="<target>"`, or null when it isn't on screen. */
export function findTarget(target: string): TargetBox | null {
  const els = Array.from(document.querySelectorAll<HTMLElement>(`[data-help-id="${CSS.escape(target)}"]`));
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && !el.closest('[data-help-ui]')) return { top: r.top, left: r.left, width: r.width, height: r.height };
  }
  return null;
}

/** The outline around a target box (never inside it). */
export function outlineBox(t: TargetBox): TargetBox {
  return { top: t.top - PAD, left: t.left - PAD, width: t.width + PAD * 2, height: t.height + PAD * 2 };
}

/** Where the strip goes so it never covers the target: the other half of the screen. */
export function stripPlacement(t: TargetBox | null, viewportHeight: number): 'top' | 'bottom' {
  if (!t) return 'bottom';
  return t.top + t.height / 2 > viewportHeight / 2 ? 'top' : 'bottom';
}

/** Follows the target as the page moves (scrolls, resizes, re-renders). */
export function useTargetBox(target: string | null): TargetBox | null {
  const [box, setBox] = useState<TargetBox | null>(null);
  useEffect(() => {
    if (!target) {
      setBox(null);
      return;
    }
    let raf = 0;
    const update = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const next = findTarget(target);
        setBox((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next));
      });
    };
    update();
    const timer = setInterval(update, 400);
    window.addEventListener('scroll', update, true);
    window.addEventListener('resize', update);
    return () => {
      cancelAnimationFrame(raf);
      clearInterval(timer);
      window.removeEventListener('scroll', update, true);
      window.removeEventListener('resize', update);
    };
  }, [target]);
  return box;
}

export function GhostHand({ target, box }: { target: string; box: TargetBox | null }) {
  if (!box) return null;
  const o = outlineBox(box);
  return (
    <div
      data-help-ui
      data-testid="help-ghost-hand"
      data-target={target}
      aria-hidden
      className="halley-help-ghost pointer-events-none fixed z-[390] rounded-2xl"
      style={{
        top: o.top,
        left: o.left,
        width: o.width,
        height: o.height,
        border: '3px solid rgba(47, 93, 74, 0.85)',
        boxShadow: '0 0 0 4px rgba(47, 93, 74, 0.18), 0 0 18px 6px rgba(47, 93, 74, 0.35)',
        background: 'transparent',
      }}
    />
  );
}
