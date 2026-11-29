import { useEffect, useState } from 'react';

export interface VisualViewportMetrics {
  /** Height of the visible viewport (shrinks when mobile soft keyboard opens). */
  height: number;
  /** Top offset of the visual viewport relative to the layout viewport (non-zero when iOS pans). */
  offsetTop: number;
  /** Pixels of the layout viewport occluded at the bottom by the soft keyboard / browser bars. */
  offsetBottom: number;
}

function readVisualViewport(): VisualViewportMetrics {
  if (typeof window === 'undefined') {
    return { height: 800, offsetTop: 0, offsetBottom: 0 };
  }
  const vv = window.visualViewport;
  if (!vv) {
    return { height: window.innerHeight, offsetTop: 0, offsetBottom: 0 };
  }
  const height = Math.round(vv.height);
  const offsetTop = Math.max(0, Math.round(vv.offsetTop));
  const offsetBottom = Math.max(0, Math.round(window.innerHeight - (vv.offsetTop + vv.height)));
  return { height, offsetTop, offsetBottom };
}

/**
 * Tracks the top-level `window.visualViewport` across both iOS Safari and Android Chrome so
 * full-screen modals, floating cards, and the child preview `<iframe>` stay above the soft keyboard.
 */
export function useVisualViewport(): VisualViewportMetrics {
  const [metrics, setMetrics] = useState<VisualViewportMetrics>(readVisualViewport);

  useEffect(() => {
    const update = () => {
      const next = readVisualViewport();
      setMetrics((prev) =>
        prev.height === next.height &&
        prev.offsetTop === next.offsetTop &&
        prev.offsetBottom === next.offsetBottom
          ? prev
          : next,
      );
    };
    update();
    window.visualViewport?.addEventListener('resize', update);
    window.visualViewport?.addEventListener('scroll', update);
    window.addEventListener('resize', update);
    window.addEventListener('orientationchange', update);
    return () => {
      window.visualViewport?.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('orientationchange', update);
    };
  }, []);

  return metrics;
}
