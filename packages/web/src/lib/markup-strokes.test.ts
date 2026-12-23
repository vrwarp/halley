import { describe, expect, it, vi } from 'vitest';
import {
  arrowHeadPoints,
  boxGeometry,
  buildScreenshotFilename,
  clampUnit,
  ellipseGeometry,
  isMeaningfulStroke,
  renderMarkupStroke,
} from './markup-strokes.js';

describe('markup-strokes helpers', () => {
  it('clamps normalized coordinates to [0, 1]', () => {
    expect(clampUnit(-0.4)).toBe(0);
    expect(clampUnit(1.8)).toBe(1);
    expect(clampUnit(0.42)).toBe(0.42);
    expect(clampUnit(Number.NaN)).toBe(0);
  });

  it('filters accidental tiny clicks via isMeaningfulStroke', () => {
    expect(isMeaningfulStroke({ tool: 'arrow', x1: 0.5, y1: 0.5, x2: 0.505, y2: 0.505 }, 400, 800)).toBe(false);
    expect(isMeaningfulStroke({ tool: 'arrow', x1: 0.5, y1: 0.5, x2: 0.6, y2: 0.55 }, 400, 800)).toBe(true);
  });

  it('computes ellipse geometry from drag bounds', () => {
    expect(ellipseGeometry({ tool: 'circle', x1: 0.2, y1: 0.2, x2: 0.6, y2: 0.4 }, 100, 200)).toEqual({
      cx: 40,
      cy: 60,
      rx: 20,
      ry: 20,
    });
  });

  it('computes the same box whichever corner the drag starts from', () => {
    const box = { x: 25, y: 50, width: 50, height: 100 };
    expect(boxGeometry({ tool: 'box', x1: 0.25, y1: 0.25, x2: 0.75, y2: 0.75 }, 100, 200)).toEqual(box);
    expect(boxGeometry({ tool: 'box', x1: 0.75, y1: 0.75, x2: 0.25, y2: 0.25 }, 100, 200)).toEqual(box);
  });

  it('computes arrow head triangle anchored at tip (x2, y2)', () => {
    const [tip, wingA, wingB] = arrowHeadPoints(0, 0, 100, 0, 20);
    expect(tip).toEqual({ x: 100, y: 0 });
    expect(wingA.x).toBeLessThan(100);
    expect(wingB.x).toBeLessThan(100);
    expect(wingA.y).toBeCloseTo(-wingB.y, 4);
  });

  it('builds clean filenames for routes and viewports', () => {
    expect(buildScreenshotFilename('/', 'mobile')).toBe('screenshot-mobile-home.jpg');
    expect(buildScreenshotFilename('/im-new/our-staff', 'desktop')).toBe('screenshot-desktop-im-new-our-staff.jpg');
  });

  it('renders both halo and foreground passes for every tool', () => {
    const ctx = {
      save: vi.fn(),
      restore: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      ellipse: vi.fn(),
      rect: vi.fn(),
      stroke: vi.fn(),
      fill: vi.fn(),
      lineCap: 'butt',
      lineJoin: 'miter',
      strokeStyle: '',
      fillStyle: '',
      lineWidth: 1,
    } as unknown as CanvasRenderingContext2D;

    renderMarkupStroke(ctx, { tool: 'circle', x1: 0.2, y1: 0.2, x2: 0.5, y2: 0.4 }, 400, 800);
    expect(ctx.ellipse).toHaveBeenCalledTimes(1);
    expect(ctx.stroke).toHaveBeenCalledTimes(2); // halo + red

    renderMarkupStroke(ctx, { tool: 'arrow', x1: 0.8, y1: 0.2, x2: 0.4, y2: 0.5 }, 400, 800);
    expect(ctx.fill).toHaveBeenCalledTimes(1);

    vi.mocked(ctx.stroke).mockClear();
    renderMarkupStroke(ctx, { tool: 'box', x1: 0.25, y1: 0.25, x2: 0.5, y2: 0.5 }, 400, 800);
    expect(ctx.rect).toHaveBeenCalledWith(100, 200, 100, 200);
    expect(ctx.stroke).toHaveBeenCalledTimes(2); // halo + red
  });
});
