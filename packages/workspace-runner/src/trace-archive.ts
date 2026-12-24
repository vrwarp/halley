import type { DebugTraceDto, DebugTraceEntryDto } from '@halley/shared';
import JSZip from 'jszip';

export type TraceImageRef = NonNullable<DebugTraceEntryDto['images']>[number];

const EXTENSIONS: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
};

/** Gathers the images of a debug trace and gives each one a path inside the archive. */
export class TraceImageCollector {
  readonly files: Array<{ path: string; data: Buffer }> = [];

  /** `position` is the 1-based place of the entry in the trace, so that files sort in that order. */
  add(image: { data: string; mimeType: string }, position: number, source: string): TraceImageRef {
    const data = Buffer.from(image.data, 'base64');
    const n = String(this.files.length + 1).padStart(3, '0');
    const slug = source.replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 40) || 'image';
    const path = `images/${n}-entry${position}-${slug}.${EXTENSIONS[image.mimeType] ?? 'bin'}`;
    this.files.push({ path, data });
    return { path, mimeType: image.mimeType, bytes: data.length };
  }
}

/** The downloadable trace: `trace.json` plus the image files it refers to. */
export async function buildTraceArchive(trace: DebugTraceDto, images: TraceImageCollector): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('trace.json', JSON.stringify(trace, null, 2), { compression: 'DEFLATE' });
  // The images are already compressed: deflating them again costs time and saves nothing
  for (const f of images.files) zip.file(f.path, f.data, { compression: 'STORE', createFolders: false });
  return zip.generateAsync({ type: 'nodebuffer' });
}
