/**
 * PDF pages for the agent, rendered with poppler-utils (pdfinfo, pdftoppm, pdftotext) in the
 * workspace image. Pages are shown as images by default; the text layer is a separate, explicit
 * request (view_pdf_pages format="text") so the agent never pays for both or sees two versions of
 * the same page.
 */
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

/** Long edge of a rendered page: the largest image the model takes without downscaling. */
export const PDF_PAGE_LONG_EDGE = 1568;
/** Pages per view_pdf_pages call, and pages shown automatically when a PDF is attached. */
export const MAX_PAGES_PER_CALL = 5;
export const AUTO_PREVIEW_PAGES = 3;
/** Fewer non-space characters than this on a page counts as "no text layer" (scans, photos). */
const MIN_TEXT_CHARS = 20;
const TIMEOUT_MS = 30_000;

let available: Promise<boolean> | null = null;

/** Whether poppler-utils is installed (checked once). */
export function pdfToolsAvailable(): Promise<boolean> {
  // Older poppler exits non-zero for -v; only a missing binary (ENOENT) means unavailable
  available ??= run('pdftoppm', ['-v'], { timeout: 5_000 }).then(
    () => true,
    (err: NodeJS.ErrnoException) => err.code !== 'ENOENT',
  );
  return available;
}

/** For tests. */
export function resetPdfToolsCache(): void {
  available = null;
}

export async function pdfPageCount(file: string): Promise<number> {
  const { stdout } = await run('pdfinfo', [file], { timeout: TIMEOUT_MS });
  const m = /^Pages:\s+(\d+)/m.exec(stdout);
  if (!m) throw new Error('Could not read the number of pages');
  return Number(m[1]);
}

/**
 * Parses "3", "1-3", "2,5,7-8" into page numbers within 1..total. At most `max` pages; an empty
 * spec means the first `max` pages.
 */
export function parsePageSpec(spec: string | undefined, total: number, max = MAX_PAGES_PER_CALL): { pages: number[]; error?: string } {
  if (!spec?.trim()) return { pages: Array.from({ length: Math.min(max, total) }, (_, i) => i + 1) };
  const pages: number[] = [];
  for (const part of spec.split(',').map((p) => p.trim()).filter(Boolean)) {
    const m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part);
    if (!m) return { pages: [], error: `"${part}" is not a page or range (use e.g. "4", "2-5" or "1,3")` };
    const a = Number(m[1]);
    const b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b < a) return { pages: [], error: `"${part}" is not a valid range` };
    for (let p = a; p <= b; p++) if (!pages.includes(p)) pages.push(p);
  }
  const outOfRange = pages.filter((p) => p > total);
  if (outOfRange.length) return { pages: [], error: `This PDF has ${total} page${total === 1 ? '' : 's'}; page ${outOfRange[0]} does not exist` };
  if (pages.length > max) return { pages: [], error: `At most ${max} pages per call (asked for ${pages.length})` };
  return { pages };
}

/** One page as a JPEG, long edge PDF_PAGE_LONG_EDGE px. */
export async function renderPage(file: string, page: number): Promise<Buffer> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-pdf-'));
  try {
    const prefix = path.join(dir, 'page');
    await run('pdftoppm', ['-jpeg', '-jpegopt', 'quality=85', '-scale-to', String(PDF_PAGE_LONG_EDGE), '-f', String(page), '-l', String(page), '-singlefile', file, prefix], {
      timeout: TIMEOUT_MS,
    });
    return await fs.readFile(`${prefix}.jpg`);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

/** The page's text layer ('' when it has none). Layout mode keeps columns and tables apart. */
export async function pageText(file: string, page: number): Promise<string> {
  const { stdout } = await run('pdftotext', ['-layout', '-enc', 'UTF-8', '-f', String(page), '-l', String(page), file, '-'], {
    timeout: TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
  });
  const text = stdout.replace(/\f/g, '').replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
  return text.replace(/\s/g, '').length >= MIN_TEXT_CHARS ? text : '';
}

export async function hasTextLayer(file: string, page: number): Promise<boolean> {
  return (await pageText(file, page)) !== '';
}

export type PdfContentPart = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string };

/**
 * What view_pdf_pages returns. format "image": a header (page count, which of these pages have a
 * text layer: yes/no only) and one image per page. format "text": only the text layer, per page.
 */
export async function viewPdfPages(file: string, filename: string, opts: { pages?: string; format?: 'image' | 'text' }): Promise<{ parts: PdfContentPart[]; error?: string }> {
  const total = await pdfPageCount(file);
  const { pages, error } = parsePageSpec(opts.pages, total);
  if (error) return { parts: [], error };
  const range = describePages(pages);
  if (opts.format === 'text') {
    const blocks: string[] = [`${filename}: text layer of page${pages.length === 1 ? '' : 's'} ${range} (of ${total}). Text layers can jumble columns and tables; the page images are the reference.`];
    for (const p of pages) {
      const text = await pageText(file, p);
      blocks.push(`--- Page ${p} ---\n${text || '(no text layer on this page — it is a scan or an image; view it as an image)'}`);
    }
    return { parts: [{ type: 'text', text: blocks.join('\n\n') }] };
  }
  const parts: PdfContentPart[] = [];
  const layer: string[] = [];
  for (const p of pages) {
    const [img, hasText] = await Promise.all([renderPage(file, p), hasTextLayer(file, p)]);
    layer.push(`${p} ${hasText ? 'yes' : 'no'}`);
    parts.push({ type: 'image', data: img.toString('base64'), mimeType: 'image/jpeg' });
  }
  parts.unshift({ type: 'text', text: `${filename}: page${pages.length === 1 ? '' : 's'} ${range} of ${total}, shown as images in order. Text layer available: ${layer.join(', ')}.` });
  return { parts };
}

/**
 * What the agent gets when a PDF is attached: the first pages as images, and the line that
 * describes them (page count, text-layer yes/no per shown page, how to see more).
 */
export async function pdfPreview(file: string, filename: string): Promise<{ line: string; images: PdfContentPart[] }> {
  const total = await pdfPageCount(file);
  const shown = Math.min(AUTO_PREVIEW_PAGES, total);
  const res = await viewPdfPages(file, filename, { pages: `1-${shown}`, format: 'image' });
  const header = res.parts.find((p) => p.type === 'text');
  const layer = header?.type === 'text' ? (/Text layer available: (.*)\.$/.exec(header.text)?.[1] ?? '') : '';
  const rest = total - shown;
  const more = rest > 0 ? ` ${rest === 1 ? `Page ${total} is` : `Pages ${shown + 1}-${total} are`} not shown: use view_pdf_pages to see ${rest === 1 ? 'it' : 'them'}.` : '';
  return {
    line: `pages=${total}. ${shown === 1 ? 'Page 1 is shown below as an image' : `Pages 1-${shown} are shown below as images`} (text layer available: ${layer}).${more} For exact text, use view_pdf_pages with format="text".`,
    images: res.parts.filter((p) => p.type === 'image'),
  };
}

export function describePages(pages: number[]): string {
  const out: string[] = [];
  for (let i = 0; i < pages.length; i++) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j]! + 1) j++;
    out.push(j > i ? `${pages[i]}-${pages[j]}` : String(pages[i]));
    i = j;
  }
  return out.join(', ');
}
