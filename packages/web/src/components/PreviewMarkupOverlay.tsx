import { ArrowUpRight, Circle, CornerDownLeft, Undo2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  MARKUP_HALO_COLOR,
  MARKUP_STROKE_COLOR,
  type MarkupStroke,
  type MarkupTool,
  arrowHeadPoints,
  clampUnit,
  compositeAnnotatedScreenshot,
  ellipseGeometry,
  isMeaningfulStroke,
} from '../lib/markup-strokes.js';
import type { CapturedFrame } from '../lib/preview-capture.js';
import { reportIgnored } from '../lib/retry.js';

export interface PreviewMarkupOverlayProps {
  frame: CapturedFrame;
  route: string;
  viewport: 'desktop' | 'tablet' | 'mobile';
  onAttach: (file: File) => Promise<void>;
  onCancel: () => void;
}

const SVG_VIEW_W = 1000;

function StrokeSvg({ stroke, viewHeight }: { stroke: MarkupStroke; viewHeight: number }) {
  const baseUnit = Math.max(4, Math.min(SVG_VIEW_W, viewHeight) * 0.0085);
  const haloWidth = baseUnit + 3.5;

  if (stroke.tool === 'circle') {
    const { cx, cy, rx, ry } = ellipseGeometry(stroke, SVG_VIEW_W, viewHeight);
    return (
      <g>
        <ellipse
          cx={cx}
          cy={cy}
          rx={rx}
          ry={ry}
          fill="none"
          stroke={MARKUP_HALO_COLOR}
          strokeWidth={haloWidth}
        />
        <ellipse
          cx={cx}
          cy={cy}
          rx={rx}
          ry={ry}
          fill="none"
          stroke={MARKUP_STROKE_COLOR}
          strokeWidth={baseUnit}
        />
      </g>
    );
  }

  const x1 = stroke.x1 * SVG_VIEW_W;
  const y1 = stroke.y1 * viewHeight;
  const x2 = stroke.x2 * SVG_VIEW_W;
  const y2 = stroke.y2 * viewHeight;
  const headLen = Math.max(18, baseUnit * 4.2);
  const angle = Math.atan2(y2 - y1, x2 - x1);
  const shaftEndX = x2 - headLen * 0.55 * Math.cos(angle);
  const shaftEndY = y2 - headLen * 0.55 * Math.sin(angle);
  const [tip, wingA, wingB] = arrowHeadPoints(x1, y1, x2, y2, headLen);
  const poly = `${tip.x},${tip.y} ${wingA.x},${wingA.y} ${wingB.x},${wingB.y}`;

  return (
    <g strokeLinecap="round" strokeLinejoin="round">
      <line x1={x1} y1={y1} x2={shaftEndX} y2={shaftEndY} stroke={MARKUP_HALO_COLOR} strokeWidth={haloWidth} />
      <polygon points={poly} fill={MARKUP_HALO_COLOR} stroke={MARKUP_HALO_COLOR} strokeWidth={3} />
      <line x1={x1} y1={y1} x2={shaftEndX} y2={shaftEndY} stroke={MARKUP_STROKE_COLOR} strokeWidth={baseUnit} />
      <polygon points={poly} fill={MARKUP_STROKE_COLOR} />
    </g>
  );
}

/**
 * Preview-anchored Capture-into-Draw overlay.
 *
 * Freezes the captured preview frame, lets the user draw arrows/circles directly on top,
 * and attaches the composited JPEG via `Enter` or the amber `Attach` pill without hijacking
 * the left chat composer.
 */
export function PreviewMarkupOverlay({
  frame,
  route,
  viewport,
  onAttach,
  onCancel,
}: PreviewMarkupOverlayProps) {
  const [tool, setTool] = useState<MarkupTool>('arrow');
  const [strokes, setStrokes] = useState<MarkupStroke[]>([]);
  const [draft, setDraft] = useState<MarkupStroke | null>(null);
  const [attaching, setAttaching] = useState(false);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const attachingRef = useRef(false);

  const viewHeight = Math.max(1, Math.round((frame.height / Math.max(1, frame.width)) * SVG_VIEW_W));

  const pointFromEvent = (e: React.PointerEvent<HTMLDivElement>): { x: number; y: number } | null => {
    const rect = surfaceRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    return {
      x: clampUnit((e.clientX - rect.left) / rect.width),
      y: clampUnit((e.clientY - rect.top) / rect.height),
    };
  };

  const handleAttach = useCallback(async () => {
    if (attachingRef.current) return;
    attachingRef.current = true;
    setAttaching(true);
    try {
      const file = await compositeAnnotatedScreenshot(frame.canvas, strokes, { route, viewport });
      await onAttach(file);
    } catch (err) {
      reportIgnored(err, 'compositing or attaching preview screenshot failed');
      attachingRef.current = false;
      setAttaching(false);
    }
  }, [frame.canvas, strokes, route, viewport, onAttach]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (!attachingRef.current) onCancel();
      } else if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        e.stopPropagation();
        void handleAttach();
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        setStrokes((prev) => prev.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [handleAttach, onCancel]);

  const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (attaching || e.button !== 0) return;
    const pt = pointFromEvent(e);
    if (!pt) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    setDraft({ tool, x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y });
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draft) return;
    const pt = pointFromEvent(e);
    if (!pt) return;
    setDraft((prev) => (prev ? { ...prev, x2: pt.x, y2: pt.y } : null));
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!draft) return;
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId);
    }
    const rect = surfaceRef.current?.getBoundingClientRect();
    const w = rect?.width ?? frame.width;
    const h = rect?.height ?? frame.height;
    if (isMeaningfulStroke(draft, w, h)) {
      setStrokes((prev) => [...prev, draft]);
    }
    setDraft(null);
  };

  const allStrokes = draft ? [...strokes, draft] : strokes;

  return (
    <div
      role="dialog"
      aria-label="Screenshot quick markup"
      className="absolute inset-0 z-30 flex flex-col bg-[#0B0D10] ring-2 ring-inset ring-amber-600"
    >
      {/* Preview-anchored floating markup bar (inset top-3 so it never clips in desktop or mobile frames) */}
      <div className="pointer-events-none absolute inset-x-0 top-3 z-40 flex justify-center px-2">
        <div
          role="toolbar"
          aria-label="Screenshot markup tools"
          onPointerDown={(e) => e.stopPropagation()}
          className="pointer-events-auto inline-flex max-w-full items-center gap-1 rounded-full border border-white/15 bg-zinc-900/95 px-1.5 py-1 text-xs text-zinc-200 shadow-[0_10px_28px_rgba(0,0,0,0.42)] backdrop-blur"
        >
          <button
            type="button"
            onClick={() => setTool('arrow')}
            aria-pressed={tool === 'arrow'}
            title="Draw arrow"
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] transition ${
              tool === 'arrow'
                ? 'bg-white font-semibold text-zinc-900'
                : 'text-zinc-300 hover:bg-white/10 hover:text-white'
            }`}
          >
            <ArrowUpRight className="h-3.5 w-3.5" />
            <span>Arrow</span>
          </button>
          <button
            type="button"
            onClick={() => setTool('circle')}
            aria-pressed={tool === 'circle'}
            title="Draw circle"
            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11.5px] transition ${
              tool === 'circle'
                ? 'bg-white font-semibold text-zinc-900'
                : 'text-zinc-300 hover:bg-white/10 hover:text-white'
            }`}
          >
            <Circle className="h-3 w-3" />
            <span>Circle</span>
          </button>

          <button
            type="button"
            disabled={strokes.length === 0 || attaching}
            onClick={() => setStrokes((prev) => prev.slice(0, -1))}
            title="Undo last stroke (Ctrl/Cmd+Z)"
            aria-label="Undo last stroke"
            className="inline-flex h-6 w-6 items-center justify-center rounded-full text-zinc-300 transition hover:bg-white/10 hover:text-white disabled:opacity-35"
          >
            <Undo2 className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            disabled={strokes.length === 0 || attaching}
            onClick={() => setStrokes([])}
            title="Clear all markup"
            className="rounded-full px-2 py-1 text-[11.5px] text-zinc-300 transition hover:bg-white/10 hover:text-white disabled:opacity-35"
          >
            Clear
          </button>

          <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-white/15" />

          <button
            type="button"
            disabled={attaching}
            onClick={onCancel}
            title="Cancel screenshot (Esc)"
            className="rounded-full px-2 py-1 text-[11.5px] text-zinc-400 transition hover:bg-white/10 hover:text-white disabled:opacity-40"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={attaching}
            onClick={() => void handleAttach()}
            title="Attach screenshot to chat (Enter)"
            className="inline-flex items-center gap-1 rounded-full bg-amber-600 px-3 py-1 text-[11.5px] font-semibold text-white transition hover:bg-amber-500 disabled:opacity-60"
          >
            <span>{attaching ? 'Attaching…' : 'Attach'}</span>
            {!attaching && <CornerDownLeft className="h-3 w-3 opacity-90" />}
          </button>
        </div>
      </div>

      {/* Frozen screenshot + interactive drawing surface */}
      <div
        ref={surfaceRef}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        className="relative h-full w-full cursor-crosshair select-none touch-none"
      >
        <img
          src={frame.previewDataUrl}
          alt="Captured preview screenshot"
          draggable={false}
          className="h-full w-full object-fill pointer-events-none"
        />
        <svg
          viewBox={`0 0 ${SVG_VIEW_W} ${viewHeight}`}
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          {allStrokes.map((s, idx) => (
            <StrokeSvg key={idx} stroke={s} viewHeight={viewHeight} />
          ))}
        </svg>
      </div>
    </div>
  );
}
