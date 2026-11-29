/**
 * Desktop Chromium native tab-capture session for Halley's live preview pane.
 *
 * Uses `getDisplayMedia({ preferCurrentTab: true })` + Region Capture (`CropTarget`)
 * + `ImageCapture.grabFrame()` to grab pixel-accurate frames of the preview container
 * without OS-level Screen Recording prompts on macOS.
 */

import { reportIgnored } from './retry.js';

interface CropTargetLike {
  readonly __brand?: 'CropTarget';
}

interface CropTargetConstructor {
  fromElement(element: Element): Promise<CropTargetLike>;
}

interface CaptureControllerLike {
  setFocusBehavior(behavior: 'focus-captured-surface' | 'no-focus-change'): void;
}

interface CaptureControllerConstructor {
  new (): CaptureControllerLike;
}

interface BrowserCaptureTrack extends MediaStreamTrack {
  cropTo?: (target: CropTargetLike | null) => Promise<void>;
}

interface ImageCaptureLike {
  grabFrame(): Promise<ImageBitmap>;
}

interface ImageCaptureConstructor {
  new (track: MediaStreamTrack): ImageCaptureLike;
}

interface ChromiumCaptureWindow {
  isSecureContext?: boolean;
  navigator?: {
    mediaDevices?: {
      getDisplayMedia?: (options?: Record<string, unknown>) => Promise<MediaStream>;
    };
  };
  CropTarget?: CropTargetConstructor;
  CaptureController?: CaptureControllerConstructor;
  ImageCapture?: ImageCaptureConstructor;
}

/**
 * Feature-detects Desktop Chromium's Region Capture + ImageCapture stack.
 * Returns `false` on Safari, Firefox, mobile browsers, and insecure origins.
 */
export function supportsDesktopTabCapture(win: unknown = typeof window !== 'undefined' ? window : undefined): boolean {
  const w = win as ChromiumCaptureWindow | undefined;
  if (!w || !w.isSecureContext) return false;
  if (typeof w.navigator?.mediaDevices?.getDisplayMedia !== 'function') return false;
  if (typeof w.CropTarget?.fromElement !== 'function') return false;
  if (typeof w.ImageCapture !== 'function') return false;
  return true;
}

export type StreamStartResult = 'ready' | 'cancelled' | 'wrong-surface' | 'unsupported';

export interface CapturedFrame {
  canvas: HTMLCanvasElement;
  previewDataUrl: string;
  width: number;
  height: number;
}

export const DEFAULT_MAX_CAPTURE_WIDTH = 1400;

/** Computes target dimensions capped at `maxWidth` while preserving aspect ratio. */
export function fitCaptureDimensions(
  sourceWidth: number,
  sourceHeight: number,
  maxWidth: number = DEFAULT_MAX_CAPTURE_WIDTH,
): { width: number; height: number } {
  const safeW = Math.max(1, Math.round(sourceWidth));
  const safeH = Math.max(1, Math.round(sourceHeight));
  if (safeW <= maxWidth) return { width: safeW, height: safeH };
  const scale = maxWidth / safeW;
  return {
    width: Math.max(1, Math.round(safeW * scale)),
    height: Math.max(1, Math.round(safeH * scale)),
  };
}

/**
 * Manages a single warm, cropped tab-capture MediaStream for the lifetime of an editor session.
 *
 * - Keeps frameRate low (`ideal: 1, max: 5`) so idle CPU/battery impact is negligible.
 * - Listens to `track.onended` (e.g. user clicked Chrome's "Stop sharing" bar) to silently
 *   clear the warm reference so the next capture cleanly re-prompts.
 */
export class PreviewCaptureSession {
  private stream: MediaStream | null = null;
  private track: BrowserCaptureTrack | null = null;
  private croppedElement: Element | null = null;
  private readonly win: ChromiumCaptureWindow | undefined;
  private readonly onEnded?: () => void;

  constructor(opts?: { win?: unknown; onEnded?: () => void }) {
    this.win = (opts?.win ?? (typeof window !== 'undefined' ? window : undefined)) as
      | ChromiumCaptureWindow
      | undefined;
    this.onEnded = opts?.onEnded;
  }

  /** True when a live, cropped tab-capture track is ready for instant `grabFrame()` calls. */
  isWarm(): boolean {
    return Boolean(this.track && this.track.readyState === 'live');
  }

  /**
   * Ensures a warm, cropped capture stream exists.
   * Must be called synchronously inside a user `click` handler when `!isWarm()`.
   */
  async ensureStream(targetEl: Element): Promise<StreamStartResult> {
    if (!supportsDesktopTabCapture(this.win)) return 'unsupported';
    if (this.isWarm()) {
      if (this.croppedElement !== targetEl) {
        const recropped = await this.applyCrop(targetEl);
        if (!recropped) {
          this.stop();
          return 'wrong-surface';
        }
      }
      return 'ready';
    }

    const w = this.win!;
    const controller = w.CaptureController ? new w.CaptureController() : undefined;
    const options: Record<string, unknown> = {
      video: {
        displaySurface: 'browser',
        frameRate: { ideal: 1, max: 5 },
        cursor: 'never',
      },
      audio: false,
      preferCurrentTab: true,
      selfBrowserSurface: 'include',
      surfaceSwitching: 'exclude',
      monitorTypeSurfaces: 'exclude',
      systemAudio: 'exclude',
      ...(controller ? { controller } : {}),
    };

    let stream: MediaStream;
    try {
      stream = await w.navigator!.mediaDevices!.getDisplayMedia!(options);
    } catch (err) {
      const name = err instanceof Error ? err.name : '';
      if (name === 'NotAllowedError' || name === 'AbortError') {
        return 'cancelled';
      }
      reportIgnored(err, 'preview capture getDisplayMedia failed');
      return 'cancelled';
    }

    // Must be called synchronously right after getDisplayMedia resolves so Chrome doesn't jump focus.
    if (controller) {
      try {
        controller.setFocusBehavior('no-focus-change');
      } catch (err) {
        reportIgnored(err, 'CaptureController.setFocusBehavior failed');
      }
    }

    const [videoTrack] = stream.getVideoTracks() as BrowserCaptureTrack[];
    if (!videoTrack) {
      stream.getTracks().forEach((t) => t.stop());
      return 'cancelled';
    }

    this.stream = stream;
    this.track = videoTrack;
    videoTrack.addEventListener('ended', this.handleTrackEnded, { once: true });

    const cropped = await this.applyCrop(targetEl);
    if (!cropped) {
      this.stop();
      return 'wrong-surface';
    }

    return 'ready';
  }

  /** Grabs a single Retina-crisp frame from the warm cropped track. */
  async grabFrame(targetEl: Element, maxWidth: number = DEFAULT_MAX_CAPTURE_WIDTH): Promise<CapturedFrame> {
    if (!this.isWarm() || !this.track || !this.win?.ImageCapture) {
      throw new Error('Preview capture stream is not active');
    }
    if (this.croppedElement !== targetEl) {
      const ok = await this.applyCrop(targetEl);
      if (!ok) {
        this.stop();
        throw new Error('Could not crop preview capture to target element');
      }
    }

    const capturer = new this.win.ImageCapture(this.track);
    const bitmap = await capturer.grabFrame();
    try {
      const { width, height } = fitCaptureDimensions(bitmap.width, bitmap.height, maxWidth);
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas 2D context unavailable');
      ctx.drawImage(bitmap, 0, 0, width, height);
      const previewDataUrl = canvas.toDataURL('image/jpeg', 0.9);
      return { canvas, previewDataUrl, width, height };
    } finally {
      bitmap.close();
    }
  }

  /** Stops the active MediaStream and resets internal state cleanly. */
  stop(): void {
    const track = this.track;
    const stream = this.stream;
    this.track = null;
    this.stream = null;
    this.croppedElement = null;
    if (track) {
      track.removeEventListener('ended', this.handleTrackEnded);
    }
    if (stream) {
      for (const t of stream.getTracks()) {
        try {
          t.stop();
        } catch (err) {
          reportIgnored(err, 'stopping preview capture track failed');
        }
      }
    }
  }

  private readonly handleTrackEnded = () => {
    this.track = null;
    this.stream = null;
    this.croppedElement = null;
    this.onEnded?.();
  };

  private async applyCrop(targetEl: Element): Promise<boolean> {
    if (!this.track?.cropTo || !this.win?.CropTarget) return false;
    try {
      const cropTarget = await this.win.CropTarget.fromElement(targetEl);
      await this.track.cropTo(cropTarget);
      this.croppedElement = targetEl;
      return true;
    } catch (err) {
      reportIgnored(err, 'CropTarget.cropTo failed (user may have selected a different tab)');
      return false;
    }
  }
}

/** Waits two animation frames so DOM/iframe visibility updates paint before `grabFrame()`. */
export function waitForNextPaint(): Promise<void> {
  return new Promise((resolve) => {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => resolve());
    });
  });
}
