/**
 * Word documents for the agent: .docx (and .docm/.dotx, the same format) converted to semantic HTML
 * with mammoth. HTML keeps what a document is made of (headings, lists, tables with merged cells,
 * links, footnotes, images) and is close to what the agent writes for the site; Word's layout,
 * fonts and page design are not kept (a PDF of the document shows those).
 *
 * Files come from email senders, so the conversion is bounded before mammoth reads anything:
 * compressed and uncompressed size, entry count, and time. Links are limited to safe schemes,
 * because the agent may copy this HTML onto the site.
 */
import mammoth from 'mammoth';

export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const DOCX_EXT = /\.(docx|docm|dotx|dotm)$/i;
/** Older or other word-processor formats mammoth can't read: the sender is asked for .docx or PDF. */
export const UNSUPPORTED_DOC_EXT = /\.(doc|dot|odt|rtf|pages|wpd)$/i;

const MAX_DOCX_BYTES = 25 * 1024 * 1024;
const MAX_UNCOMPRESSED_BYTES = 150 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 5_000;
const CONVERT_TIMEOUT_MS = 30_000;
/** Images taken out of one document; the rest are noted as not extracted. */
export const MAX_DOCX_IMAGES = 30;
/** Image types the agent can view and process_image can convert. EMF/WMF clip art is not. */
const VIEWABLE_IMAGE = /^image\/(png|jpe?g|gif|webp|bmp|tiff)$/i;

export function isDocx(filename: string, mimeType: string): boolean {
  return mimeType.toLowerCase() === DOCX_MIME || mimeType.toLowerCase().startsWith('application/vnd.ms-word.document') || DOCX_EXT.test(filename);
}

export interface DocxImage {
  /** Placeholder id used in the HTML until the caller stages the image. */
  ref: string;
  contentType: string;
  bytes: Buffer;
  alt: string;
}

export interface DocxConversion {
  html: string;
  images: DocxImage[];
  /** Images not extracted (over the cap, or a type the agent can't view such as EMF clip art). */
  skippedImages: number;
  warnings: string[];
}

/**
 * Reads a zip's central directory (the end of the file) to bound what unzipping would produce, before
 * any decompression. Rejects ZIP64 (no real .docx needs it) and anything that isn't a zip.
 */
export function inspectZip(buf: Buffer): { entries: number; uncompressed: number } {
  if (buf.length < 22 || buf.readUInt32LE(0) !== 0x04034b50) throw new Error('This is not a .docx file (it is not a zip archive). Save it as .docx or PDF.');
  // End of central directory: signature 0x06054b50, within the last 64 KB + 22 bytes
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('This .docx file is damaged (no zip directory).');
  const entries = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (entries === 0xffff || cdOffset === 0xffffffff) throw new Error('This .docx file is too large to read.');
  if (entries > MAX_ZIP_ENTRIES) throw new Error('This .docx file has too many parts to read.');
  let uncompressed = 0;
  let p = cdOffset;
  for (let n = 0; n < entries; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('This .docx file is damaged (bad zip directory).');
    const size = buf.readUInt32LE(p + 24);
    if (size === 0xffffffff) throw new Error('This .docx file is too large to read.');
    uncompressed += size;
    p += 46 + buf.readUInt16LE(p + 28) + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  if (uncompressed > MAX_UNCOMPRESSED_BYTES) throw new Error('This .docx file is too large to read.');
  return { entries, uncompressed };
}

const SAFE_HREF = /^(https?:|mailto:|tel:|#)/i;

/** Mammoth's one-line HTML, made safe and readable for the agent (and for line-based file reading). */
export function tidyDocxHtml(html: string): string {
  return (
    html
      // Links: only safe schemes survive (a javascript: link must never reach the site)
      .replace(/<a\b([^>]*?)\bhref="([^"]*)"([^>]*)>/gi, (_m, pre: string, href: string, post: string) => {
        const decoded = href.replace(/&amp;/g, '&').trim();
        return SAFE_HREF.test(decoded) ? `<a${pre}href="${href}"${post}>` : `<a${pre}${post}>`.replace(/<a\s+>/, '<a>');
      })
      // A table cell holding a single paragraph doesn't need the <p>
      .replace(/<(td|th)((?:\s[^>]*)?)><p>((?:(?!<\/?p>).)*)<\/p><\/\1>/g, '<$1$2>$3</$1>')
      // One block per line
      .replace(/<(ul|ol|table|thead|tbody)>/g, '<$1>\n')
      .replace(/(<\/(?:p|h[1-6]|li|tr|table|thead|tbody|ul|ol|blockquote)>)/g, '$1\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  );
}

/** Mammoth's document model, as much of it as the heading rule reads (plain objects, see mammoth/lib/documents.js). */
interface MammothElement {
  type: string;
  children?: MammothElement[];
  value?: string;
  styleId?: string | null;
  styleName?: string | null;
  numbering?: unknown;
  alignment?: string | null;
  isBold?: boolean;
  fontSize?: number | null;
}

function textOf(el: MammothElement): string {
  if (el.type === 'text') return el.value ?? '';
  return (el.children ?? []).map(textOf).join('');
}

function runsOf(el: MammothElement): MammothElement[] {
  if (el.type === 'run') return [el];
  return (el.children ?? []).flatMap(runsOf);
}

function unbold(el: MammothElement): MammothElement {
  const out: MammothElement = { ...el, ...(el.type === 'run' ? { isBold: false } : {}) };
  if (el.children) out.children = el.children.map(unbold);
  return out;
}

/**
 * "Fake headings": a short paragraph on its own, all bold and set larger by hand instead of with
 * Word's heading styles (very common in bulletins). Returns the heading level, or null.
 *   centred and 20 pt or more -> 1; 14 pt or more -> 2; bold at body size, a few words -> 3.
 * Paragraphs with a style other than Normal, list items and anything in a table are left alone.
 */
export function fakeHeadingLevel(p: MammothElement): 1 | 2 | 3 | null {
  if (p.numbering) return null;
  if (p.styleName && !/^(normal|default paragraph style|body text)$/i.test(p.styleName)) return null;
  const text = textOf(p).replace(/\s+/g, ' ').trim();
  if (!text || text.length > 80) return null;
  const words = text.split(' ').length;
  if (words > 12 || /[.,;!?]$/.test(text)) return null;
  const runs = runsOf(p).filter((r) => textOf(r).trim());
  if (!runs.length || !runs.every((r) => r.isBold)) return null;
  const size = Math.max(0, ...runs.map((r) => r.fontSize ?? 0));
  if (size >= 20 && p.alignment === 'center') return 1;
  if (size >= 14) return 2;
  if (words <= 6 && (size === 0 || size >= 11)) return 3;
  return null;
}

/** Turns fake headings into real ones (outside tables), so the HTML has <h1>-<h3> for them. */
export function promoteFakeHeadings(el: MammothElement, inTable = false): MammothElement {
  if (el.type === 'paragraph' && !inTable) {
    const level = fakeHeadingLevel(el);
    if (level) return { ...unbold(el), styleId: `Heading${level}`, styleName: `Heading ${level}` };
    return el;
  }
  if (!el.children) return el;
  const nowInTable = inTable || el.type === 'table';
  return { ...el, children: el.children.map((c) => promoteFakeHeadings(c, nowInTable)) };
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    p.finally(() => clearTimeout(timer)),
    new Promise<T>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Reading this .docx file took too long.')), ms);
      timer.unref?.();
    }),
  ]);
}

/** Converts a .docx buffer to tidy HTML; images come back separately with `data-staged-ref` placeholders. */
export async function convertDocx(buf: Buffer): Promise<DocxConversion> {
  if (buf.length > MAX_DOCX_BYTES) throw new Error('This .docx file is too large to read (over 25 MB).');
  inspectZip(buf);
  const images: DocxImage[] = [];
  let skippedImages = 0;
  const result = await withTimeout(
    mammoth.convertToHtml(
      { buffer: buf },
      {
        externalFileAccess: false,
        transformDocument: (doc: MammothElement) => promoteFakeHeadings(doc),
        convertImage: mammoth.images.imgElement(async (image) => {
          // altText exists at runtime (mammoth docs) but is missing from its typings
          const alt = ((image as { altText?: string }).altText ?? '').trim();
          if (images.length >= MAX_DOCX_IMAGES || !VIEWABLE_IMAGE.test(image.contentType)) {
            skippedImages++;
            return { src: 'about:blank', alt: alt || 'image not extracted' };
          }
          const ref = `img${images.length + 1}`;
          images.push({ ref, contentType: image.contentType, bytes: await image.readAsBuffer(), alt });
          return { src: `halley-ref:${ref}`, alt };
        }),
      },
    ),
    CONVERT_TIMEOUT_MS,
  );
  // Mammoth may write alt before src: replace the src attribute wherever it is
  let html = tidyDocxHtml(result.value)
    .replace(/(<img\b[^>]*?)\ssrc="about:blank"/g, '$1 data-not-extracted="true"')
    .replace(/(<img\b[^>]*?)\ssrc="halley-ref:(img\d+)"/g, '$1 data-staged-ref="$2"');
  if (!html.trim()) html = '<p>(This document has no text.)</p>';
  // Unrecognised Word styles are normal and not useful to the agent
  const warnings = result.messages.filter((m) => !/^Unrecognised (paragraph|run|table) style/.test(m.message)).map((m) => m.message);
  return { html, images, skippedImages, warnings };
}

/** Images from a Word document attached to the message as images; the rest are listed with their stagedIds. */
export const DOCX_IMAGES_SHOWN = 3;
const MAX_PREVIEW_CHARS = 4000;

function extForImage(contentType: string): string {
  const sub = contentType.toLowerCase().split('/')[1] ?? 'png';
  return `.${sub === 'jpeg' ? 'jpg' : sub.replace(/[^a-z0-9]/g, '') || 'png'}`;
}

/** The parts of UploadManager this needs (a structural type keeps tests free of the real class). */
export interface DocxStager {
  resolveStagedFile(stagedId: string): Promise<{ path: string; bytes: Buffer } | null>;
  resolveStagedPath(stagedId: string): Promise<string | null>;
  stageImage(
    filename: string,
    mimeType: string,
    bytes: Buffer,
  ): Promise<{ stagedId: string; filename: string; mimeType: string; width?: number; height?: number }>;
  stageFile(filename: string, mimeType: string, bytes: Buffer): Promise<{ stagedId: string; sizeBytes: number }>;
}

/**
 * Converts a staged .docx to HTML for the agent, the way a Google Doc is shown: the HTML is staged as
 * a file (to read in full) with a preview in the message; the document's images are staged so
 * process_image can put them on the site, and the first few are returned to attach as images.
 */
export async function prepareDocxForAgent(
  stager: DocxStager,
  label: string,
  stagedId: string,
  filename: string,
): Promise<{ lines: string[]; showImages: Array<{ bytes: Buffer; mimeType: string }> }> {
  const resolved = await stager.resolveStagedFile(stagedId);
  if (!resolved) return { lines: [`${label} (this file is no longer available: ask the user to attach it again.)`], showImages: [] };
  let doc: DocxConversion;
  try {
    doc = await convertDocx(resolved.bytes);
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return { lines: [`${label} (this Word document couldn't be read: ${why} Don't guess its contents; ask the user for a .docx or PDF copy.)`], showImages: [] };
  }
  const base = filename.replace(/\.[^.]+$/, '') || 'document';
  const imageLines: string[] = [];
  const showImages: Array<{ bytes: Buffer; mimeType: string }> = [];
  let html = doc.html;
  for (const img of doc.images) {
    const staged = await stager.stageImage(`${base}-${img.ref}${extForImage(img.contentType)}`, img.contentType, img.bytes);
    html = html.replace(`data-staged-ref="${img.ref}"`, `data-staged-id="${staged.stagedId}"`);
    const dims = staged.width && staged.height ? ` width=${staged.width} height=${staged.height}` : '';
    imageLines.push(`[Uploaded File Detail] image stagedId=${staged.stagedId} filename=${JSON.stringify(staged.filename)}${dims}${img.alt ? ` alt=${JSON.stringify(img.alt)}` : ''}`);
    if (showImages.length < DOCX_IMAGES_SHOWN) {
      const bytes = (await stager.resolveStagedFile(staged.stagedId))?.bytes ?? img.bytes;
      showImages.push({ bytes, mimeType: staged.mimeType });
    }
  }
  const header = `<!-- Converted from ${filename.replace(/--/g, '-')} by Halley: the document's structure and text; Word's layout, fonts and page design are not kept. -->\n`;
  const htmlFile = await stager.stageFile(`${base}.html`, 'text/html', Buffer.from(header + html, 'utf8'));
  const htmlPath = await stager.resolveStagedPath(htmlFile.stagedId);
  const preview = html.length > MAX_PREVIEW_CHARS ? `${html.slice(0, MAX_PREVIEW_CHARS)}\n... [truncated; read the full HTML at ${htmlPath}]` : html;
  const n = doc.images.length;
  const notes = [
    n ? `${n} image${n === 1 ? '' : 's'} (<img data-staged-id>; ${showImages.length === n ? (n === 1 ? 'attached below' : 'all attached below') : `the first ${showImages.length} attached below`}; process_image puts one on the site)` : '',
    doc.skippedImages ? `${doc.skippedImages} image${doc.skippedImages === 1 ? '' : 's'} not extracted (over the limit, or a type such as EMF clip art; marked data-not-extracted)` : '',
    ...doc.warnings.slice(0, 5).map((w) => `conversion note: ${w}`),
  ].filter(Boolean);
  return {
    lines: [
      `${label} converted to HTML (structure and text only, not Word's layout): stagedId=${htmlFile.stagedId} path=${JSON.stringify(htmlPath)} sizeBytes=${htmlFile.sizeBytes}${notes.length ? ` · ${notes.join(' · ')}` : ''}`,
      `[Uploaded File Detail] contentPreview=${JSON.stringify(preview)}`,
      ...imageLines,
    ],
    showImages,
  };
}
