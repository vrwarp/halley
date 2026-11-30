import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describePages, parsePageSpec, pdfPageCount, pdfPreview, pdfToolsAvailable, viewPdfPages } from '../src/pdf-pages.js';

/** A valid PDF: each page either draws text (has a text layer) or only a filled box (like a scan). */
function makePdf(pages: Array<string | null>): Buffer {
  const objs: string[] = [];
  const add = (body: string) => objs.push(body);
  add('<</Type/Catalog/Pages 2 0 R>>');
  const kids = pages.map((_, i) => `${3 + i * 2} 0 R`).join(' ');
  add(`<</Type/Pages/Kids[${kids}]/Count ${pages.length}>>`);
  const fontObj = 3 + pages.length * 2;
  pages.forEach((text, i) => {
    const stream = text ? `BT /F1 16 Tf 40 700 Td (${text}) Tj ET` : '0.2 0.4 0.8 rg 60 300 480 400 re f';
    add(`<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Contents ${4 + i * 2} 0 R/Resources<</Font<</F1 ${fontObj} 0 R>>>>>>`);
    add(`<</Length ${stream.length}>>\nstream\n${stream}\nendstream`);
  });
  add('<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>');
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objs.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  out += `trailer\n<</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}

describe('parsePageSpec', () => {
  it('parses pages and ranges, defaults to the first pages, and refuses out-of-range or too many', () => {
    expect(parsePageSpec(undefined, 12)).toEqual({ pages: [1, 2, 3, 4, 5] });
    expect(parsePageSpec(undefined, 2)).toEqual({ pages: [1, 2] });
    expect(parsePageSpec('2-4, 7', 12)).toEqual({ pages: [2, 3, 4, 7] });
    expect(parsePageSpec('13', 12).error).toBe('This PDF has 12 pages; page 13 does not exist');
    expect(parsePageSpec('1-6', 12).error).toBe('At most 5 pages per call (asked for 6)');
    expect(parsePageSpec('two', 12).error).toMatch(/not a page or range/);
    expect(describePages([1, 2, 3, 5, 7, 8])).toBe('1-3, 5, 7-8');
  });
});

const have = await pdfToolsAvailable();

describe.skipIf(!have)('view_pdf_pages (poppler)', () => {
  let dir: string;
  let file: string;
  beforeAll(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'pdf-test-'));
    file = path.join(dir, 'flyer.pdf');
    await fs.writeFile(file, makePdf(['Easter Brunch Sunday 10:30 Fellowship Hall', null, 'Kids eat free - call 555-0142']));
  });
  afterAll(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });

  it('counts pages', async () => {
    expect(await pdfPageCount(file)).toBe(3);
  });

  it('image format (default): one JPEG per page, says which pages have a text layer, no text content', async () => {
    const { parts, error } = await viewPdfPages(file, 'flyer.pdf', { pages: '1-2' });
    expect(error).toBeUndefined();
    expect(parts[0]).toEqual({ type: 'text', text: 'flyer.pdf: pages 1-2 of 3, shown as images in order. Text layer available: 1 yes, 2 no.' });
    const images = parts.filter((p) => p.type === 'image');
    expect(images).toHaveLength(2);
    for (const img of images) {
      const buf = Buffer.from((img as { data: string }).data, 'base64');
      expect(buf.subarray(0, 3).toString('hex')).toBe('ffd8ff');
      const meta = await sharp(buf).metadata();
      expect(Math.max(meta.width ?? 0, meta.height ?? 0)).toBe(1568);
    }
    expect(JSON.stringify(parts)).not.toContain('Easter Brunch');
  });

  it('text format: only the text layer; a page without one says so', async () => {
    const { parts } = await viewPdfPages(file, 'flyer.pdf', { pages: '1-3', format: 'text' });
    expect(parts).toHaveLength(1);
    expect(parts.every((p) => p.type === 'text')).toBe(true);
    const text = (parts[0] as { text: string }).text;
    expect(text).toContain('--- Page 1 ---\nEaster Brunch Sunday 10:30 Fellowship Hall');
    expect(text).toContain('--- Page 2 ---\n(no text layer on this page');
    expect(text).toContain('--- Page 3 ---\nKids eat free - call 555-0142');
  });

  it('attached PDF preview: first 3 pages as images and a line saying how to see the rest', async () => {
    const big = path.join(dir, 'bulletin.pdf');
    await fs.writeFile(big, makePdf(['Welcome to worship this morning', null, 'Announcements for the week ahead', 'Prayer list and contact numbers']));
    const p = await pdfPreview(big, 'bulletin.pdf');
    expect(p.images).toHaveLength(3);
    expect(p.line).toBe('pages=4. Pages 1-3 are shown below as images (text layer available: 1 yes, 2 no, 3 yes). Page 4 is not shown: use view_pdf_pages to see it. For exact text, use view_pdf_pages with format="text".');
    const one = path.join(dir, 'one.pdf');
    await fs.writeFile(one, makePdf([null]));
    expect((await pdfPreview(one, 'one.pdf')).line).toBe('pages=1. Page 1 is shown below as an image (text layer available: 1 no). For exact text, use view_pdf_pages with format="text".');
  });

  it('errors are returned, not thrown, for bad page requests', async () => {
    expect((await viewPdfPages(file, 'flyer.pdf', { pages: '9' })).error).toBe('This PDF has 3 pages; page 9 does not exist');
  });
});
