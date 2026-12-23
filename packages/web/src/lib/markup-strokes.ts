/**
 * Pure geometry, rendering, and JPEG compositing helpers for Halley's quick screenshot markup.
 *
 * All stroke coordinates are normalized to `[0, 1]` relative to the captured frame so
 * drawn shapes never drift across viewport resizes or DPR scaling.
 */

export type MarkupTool = 'arrow' | 'circle' | 'box';

export interface MarkupStroke {
  tool: MarkupTool;
  /** Normalized start X in [0, 1]. */
  x1: number;
  /** Normalized start Y in [0, 1]. */
  y1: number;
  /** Normalized end X in [0, 1]. */
  x2: number;
  /** Normalized end Y in [0, 1]. */
  y2: number;
}

export const MARKUP_STROKE_COLOR = '#EF4444';
export const MARKUP_HALO_COLOR = 'rgba(255, 255, 255, 0.78)';

/** Clamps a normalized coordinate to [0, 1]. */
export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.min(1, Math.max(0, value));
}

/** True when a dragged stroke is large enough to be intentional (not an accidental click). */
export function isMeaningfulStroke(stroke: MarkupStroke, width: number, height: number): boolean {
  const dx = (stroke.x2 - stroke.x1) * width;
  const dy = (stroke.y2 - stroke.y1) * height;
  return Math.hypot(dx, dy) >= 10;
}

/** Computes ellipse center & radii in pixel space from a normalized bounding drag. */
export function ellipseGeometry(stroke: MarkupStroke, width: number, height: number) {
  const x1 = stroke.x1 * width;
  const y1 = stroke.y1 * height;
  const x2 = stroke.x2 * width;
  const y2 = stroke.y2 * height;
  return {
    cx: (x1 + x2) / 2,
    cy: (y1 + y2) / 2,
    rx: Math.max(2, Math.abs(x2 - x1) / 2),
    ry: Math.max(2, Math.abs(y2 - y1) / 2),
  };
}

/** Computes a rectangle in pixel space from a normalized bounding drag, whichever way it was dragged. */
export function boxGeometry(stroke: MarkupStroke, width: number, height: number) {
  return {
    x: Math.min(stroke.x1, stroke.x2) * width,
    y: Math.min(stroke.y1, stroke.y2) * height,
    width: Math.max(4, Math.abs(stroke.x2 - stroke.x1) * width),
    height: Math.max(4, Math.abs(stroke.y2 - stroke.y1) * height),
  };
}

/** Computes triangular arrowhead wing points in pixel space for an arrow from (x1,y1) to (x2,y2). */
export function arrowHeadPoints(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  headLength: number,
): [{ x: number; y: number }, { x: number; y: number }, { x: number; y: number }] {
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const spread = Math.PI / 6.5;
  return [
    { x: x2, y: y2 },
    { x: x2 - headLength * Math.cos(angle - spread), y: y2 - headLength * Math.sin(angle - spread) },
    { x: x2 - headLength * Math.cos(angle + spread), y: y2 - headLength * Math.sin(angle + spread) },
  ];
}

/** Renders a single stroke (with light outer halo for dark/light contrast) onto a Canvas 2D context. */
export function renderMarkupStroke(
  ctx: CanvasRenderingContext2D,
  stroke: MarkupStroke,
  width: number,
  height: number,
): void {
  const baseUnit = Math.max(3, Math.min(width, height) * 0.0085);
  const haloWidth = baseUnit + 3;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  if (stroke.tool === 'circle' || stroke.tool === 'box') {
    ctx.beginPath();
    if (stroke.tool === 'circle') {
      const { cx, cy, rx, ry } = ellipseGeometry(stroke, width, height);
      ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
    } else {
      const box = boxGeometry(stroke, width, height);
      ctx.rect(box.x, box.y, box.width, box.height);
    }
    ctx.strokeStyle = MARKUP_HALO_COLOR;
    ctx.lineWidth = haloWidth;
    ctx.stroke();

    ctx.strokeStyle = MARKUP_STROKE_COLOR;
    ctx.lineWidth = baseUnit;
    ctx.stroke();
  } else {
    const x1 = stroke.x1 * width;
    const y1 = stroke.y1 * height;
    const x2 = stroke.x2 * width;
    const y2 = stroke.y2 * height;
    const headLen = Math.max(14, baseUnit * 4.2);
    const angle = Math.atan2(y2 - y1, x2 - x1);
    // Shorten shaft slightly so the rounded shaft end doesn't poke past the arrowhead tip
    const shaftEndX = x2 - headLen * 0.55 * Math.cos(angle);
    const shaftEndY = y2 - headLen * 0.55 * Math.sin(angle);
    const [tip, wingA, wingB] = arrowHeadPoints(x1, y1, x2, y2, headLen);

    // Outer halo pass (shaft + head)
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(shaftEndX, shaftEndY);
    ctx.strokeStyle = MARKUP_HALO_COLOR;
    ctx.lineWidth = haloWidth;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(tip.x, tip.y);
    ctx.lineTo(wingA.x, wingA.y);
    ctx.lineTo(wingB.x, wingB.y);
    ctx.closePath();
    ctx.strokeStyle = MARKUP_HALO_COLOR;
    ctx.lineWidth = 3;
    ctx.stroke();

    // Foreground red pass (shaft + head)
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(shaftEndX, shaftEndY);
    ctx.strokeStyle = MARKUP_STROKE_COLOR;
    ctx.lineWidth = baseUnit;
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(tip.x, tip.y);
    ctx.lineTo(wingA.x, wingA.y);
    ctx.lineTo(wingB.x, wingB.y);
    ctx.closePath();
    ctx.fillStyle = MARKUP_STROKE_COLOR;
    ctx.fill();
  }

  ctx.restore();
}

/** Builds a clean, human-readable filename for a captured preview screenshot. */
export function buildScreenshotFilename(route: string, viewport: 'desktop' | 'tablet' | 'mobile'): string {
  const slug =
    route === '/'
      ? 'home'
      : route
          .replace(/^\/+|\/+$/g, '')
          .replace(/[^a-zA-Z0-9]+/g, '-')
          .toLowerCase() || 'page';
  return `screenshot-${viewport}-${slug}.jpg`;
}

/** Composites base captured frame + markup strokes into a JPEG File ready for `api.uploadImage`. */
export async function compositeAnnotatedScreenshot(
  baseCanvas: HTMLCanvasElement,
  strokes: readonly MarkupStroke[],
  opts: { route: string; viewport: 'desktop' | 'tablet' | 'mobile'; quality?: number },
): Promise<File> {
  const width = baseCanvas.width;
  const height = baseCanvas.height;
  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D context unavailable');

  ctx.drawImage(baseCanvas, 0, 0, width, height);
  for (const stroke of strokes) {
    renderMarkupStroke(ctx, stroke, width, height);
  }

  const quality = opts.quality ?? 0.9;
  const blob = await new Promise<Blob>((resolve, reject) => {
    out.toBlob(
      (b) => (b ? resolve(b) : reject(new Error('Failed to encode screenshot JPEG'))),
      'image/jpeg',
      quality,
    );
  });

  return new File([blob], buildScreenshotFilename(opts.route, opts.viewport), {
    type: 'image/jpeg',
  });
}
