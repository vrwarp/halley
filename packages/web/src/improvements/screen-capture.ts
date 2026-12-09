/**
 * A picture for a report, without any extra library: either one frame of this browser tab (the
 * browser asks the person first, and only some browsers can do it), or an image file the person
 * chooses. Nothing is uploaded here; the report dialog uploads only what is still ticked.
 */

export const REPORT_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
const MAX_WIDTH = 1600;

type DisplayMediaFn = (options?: Record<string, unknown>) => Promise<MediaStream>;

function displayMedia(): DisplayMediaFn | null {
  if (typeof navigator === 'undefined' || typeof window === 'undefined') return null;
  if (window.isSecureContext === false) return null;
  const fn = navigator.mediaDevices?.getDisplayMedia;
  return typeof fn === 'function' ? (fn.bind(navigator.mediaDevices) as unknown as DisplayMediaFn) : null;
}

/** Whether this browser can take a picture of the tab (desktop browsers; not phones). */
export function canCaptureScreen(): boolean {
  if (!displayMedia()) return false;
  // Phone browsers expose the call but cannot share a tab
  return !/Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
}

function canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob((b) => resolve(b), 'image/jpeg', 0.86));
}

function drawScaled(source: CanvasImageSource, width: number, height: number): HTMLCanvasElement | null {
  if (!width || !height) return null;
  const scale = Math.min(1, MAX_WIDTH / width);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

/**
 * One frame of this tab. Resolves to null when the person said no in the browser's own prompt or
 * the browser could not do it; the caller then offers "choose a picture" instead.
 */
export async function captureThisScreen(): Promise<Blob | null> {
  const getDisplayMedia = displayMedia();
  if (!getDisplayMedia) return null;
  let stream: MediaStream;
  try {
    stream = await getDisplayMedia({ video: true, audio: false, preferCurrentTab: true, selfBrowserSurface: 'include' });
  } catch (err) {
    console.debug('[halley] screen capture was not allowed', err);
    return null;
  }
  try {
    const video = document.createElement('video');
    video.muted = true;
    video.playsInline = true;
    video.srcObject = stream;
    await video.play();
    // Let the browser's "sharing" bar settle and our dialog disappear before the frame is taken
    await new Promise((r) => setTimeout(r, 350));
    const canvas = drawScaled(video, video.videoWidth, video.videoHeight);
    return canvas ? await canvasToBlob(canvas) : null;
  } catch (err) {
    console.debug('[halley] screen capture failed', err);
    return null;
  } finally {
    for (const track of stream.getTracks()) track.stop();
  }
}

/**
 * An image file as something the report can carry (PNG, JPEG or WebP). Other pictures the browser
 * can show (a phone's HEIC, a GIF) are redrawn as JPEG; anything else is refused with null.
 */
export async function imageFileForReport(file: File): Promise<Blob | null> {
  if ((REPORT_IMAGE_TYPES as readonly string[]).includes(file.type)) return file;
  if (!file.type.startsWith('image/') || typeof createImageBitmap !== 'function') return null;
  try {
    const bitmap = await createImageBitmap(file);
    const canvas = drawScaled(bitmap, bitmap.width, bitmap.height);
    bitmap.close?.();
    return canvas ? await canvasToBlob(canvas) : null;
  } catch (err) {
    console.debug('[halley] picture could not be read', err);
    return null;
  }
}
