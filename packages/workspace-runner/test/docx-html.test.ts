import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import os from 'node:os';
import { convertDocx, fakeHeadingLevel, inspectZip, isDocx, prepareDocxForAgent, tidyDocxHtml } from '../src/docx-html.js';
import { UploadManager } from '../src/uploads.js';

const fixture = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'bulletin.docx'));

describe('Word documents as semantic HTML', () => {
  it('keeps structure: headings, emphasis, lists, tables (merged cells), text boxes; one block per line', async () => {
    const { html } = await convertDocx(fixture);
    expect(html).toContain('<h1>Weekly Bulletin</h1>\n');
    expect(html).toContain('The <strong>Thanksgiving dinner</strong> is <em>this Saturday</em>.');
    expect(html).toContain('<ul>\n<li>Set up chairs</li>\n<li>Bring a dish</li>\n</ul>');
    expect(html).toContain('<tr><td>11/22</td><td>Rev. Daniel Tai</td></tr>'); // no <p> inside single-paragraph cells
    expect(html).toContain('<td colspan="2">Advent</td>'); // merged cell kept
    expect(html).toContain('<p>Youth retreat Dec 12</p>'); // text box
  });

  it('turns "fake headings" (bold, set larger by hand) into real headings, but not sentences or table cells', async () => {
    const { html } = await convertDocx(fixture);
    expect(html).toContain('<h1>Weekly Bulletin</h1>\n<h2>Announcements</h2>\n<h3>Fellowship Schedule</h3>\n');
    expect(html).toContain('<p><strong>Please sign up by Friday.</strong></p>'); // a sentence stays a paragraph
    expect(html).toContain('<td><strong>Week 1</strong></td>'); // bold and large inside a table: still a cell
  });

  it('a marked header row becomes <thead>, each part on its own line', async () => {
    const { html } = await convertDocx(fixture);
    expect(html).toContain('<table>\n<thead>\n<tr><th>Date</th><th>Speaker</th></tr>\n</thead>\n<tbody>\n<tr><td>11/22</td><td>Rev. Daniel Tai</td></tr>\n</tbody>\n</table>');
  });

  it('fake-heading rule: levels and exclusions', () => {
    const run = (text: string, isBold: boolean, fontSize: number | null = null) => ({ type: 'run', isBold, fontSize, children: [{ type: 'text', value: text }] });
    const para = (runs: ReturnType<typeof run>[], extra: Record<string, unknown> = {}) => ({ type: 'paragraph', styleName: null, children: runs, ...extra });
    expect(fakeHeadingLevel(para([run('Christmas Eve', true, 24)], { alignment: 'center' }))).toBe(1);
    expect(fakeHeadingLevel(para([run('Christmas Eve', true, 24)]))).toBe(2);
    expect(fakeHeadingLevel(para([run('Prayer ', true), run('Requests', true)]))).toBe(3);
    expect(fakeHeadingLevel(para([run('Prayer ', true), run('requests', false)]))).toBeNull(); // not all bold
    expect(fakeHeadingLevel(para([run('Bring a dish to share!', true, 16)]))).toBeNull(); // ends like a sentence
    expect(fakeHeadingLevel(para([run('Youth', true, 16)], { numbering: { level: 0 } }))).toBeNull(); // a list item
    expect(fakeHeadingLevel(para([run('Quote', true, 16)], { styleName: 'Quote' }))).toBeNull(); // has its own style
    expect(fakeHeadingLevel(para([run('A long bold line of seven words here', true)]))).toBeNull(); // too long for h3
  });

  it('keeps safe links and strips unsafe ones (the HTML may be copied onto the site)', async () => {
    const { html } = await convertDocx(fixture);
    expect(html).toContain('<a href="https://forms.example.org/potluck?a=1&amp;b=2">Sign up here</a>');
    expect(html).toContain('Bad link: <a>click me</a>');
    expect(html).not.toMatch(/javascript:/i);
  });

  it('takes images out with their alt text, leaving a placeholder for the caller to stage', async () => {
    const { html, images, skippedImages } = await convertDocx(fixture);
    expect(images).toHaveLength(1);
    expect(images[0]).toMatchObject({ ref: 'img1', contentType: 'image/png', alt: 'Youth group photo' });
    expect(images[0]!.bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(html).toMatch(/<img alt="Youth group photo" data-staged-ref="img1" \/>/);
    expect(html).not.toContain('base64');
    expect(skippedImages).toBe(0);
  });

  it('tidy: link schemes, cell paragraphs, line breaks', () => {
    expect(tidyDocxHtml('<p><a href="mailto:a@b.org">mail</a> <a href="vbscript:x">x</a> <a href="#fn-1">1</a></p>')).toBe('<p><a href="mailto:a@b.org">mail</a> <a>x</a> <a href="#fn-1">1</a></p>');
    expect(tidyDocxHtml('<table><tr><td><p>a</p><p>b</p></td></tr></table>')).toBe('<table>\n<tr><td><p>a</p>\n<p>b</p>\n</td></tr>\n</table>'); // two paragraphs stay
  });

  it('recognises Word formats by name or type', () => {
    expect(isDocx('notes.docx', 'application/octet-stream')).toBe(true);
    expect(isDocx('notes.DOCM', '')).toBe(true);
    expect(isDocx('x', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document')).toBe(true);
    expect(isDocx('notes.doc', 'application/msword')).toBe(false);
    expect(isDocx('notes.pdf', 'application/pdf')).toBe(false);
  });

  it('refuses non-zips, damaged zips and zip bombs before unzipping anything', async () => {
    await expect(convertDocx(Buffer.from('{\\rtf1 hello}'))).rejects.toThrow(/not a \.docx file/);
    const truncated = fixture.subarray(0, 3000);
    await expect(convertDocx(truncated)).rejects.toThrow(/damaged/);
    // A central directory claiming 200 MB uncompressed
    const bomb = Buffer.from(fixture);
    const eocd = bomb.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
    const cd = bomb.readUInt32LE(eocd + 16);
    bomb.writeUInt32LE(200 * 1024 * 1024, cd + 24);
    expect(() => inspectZip(bomb)).toThrow(/too large/);
    expect(inspectZip(fixture).entries).toBeGreaterThan(5);
  });

  it('prepares a staged .docx for the agent: HTML file + preview line, images staged with stagedIds', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docx-'));
    try {
      const uploads = new UploadManager(dir);
      const src = await uploads.stageFile('bulletin.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', fixture);
      const { lines, showImages } = await prepareDocxForAgent(uploads, '[Uploaded File] stagedId=x filename="bulletin.docx"', src.stagedId, 'bulletin.docx');
      expect(lines[0]).toMatch(/^\[Uploaded File\] stagedId=x filename="bulletin\.docx" converted to HTML \(structure and text only, not Word's layout\): stagedId=[0-9a-f-]{36} path="[^"]+\.html" sizeBytes=\d+ · /);
      expect(lines[0]).toContain('1 image (<img data-staged-id>; attached below; process_image puts one on the site)');
      const htmlId = /converted to HTML[^:]*: stagedId=([0-9a-f-]{36})/.exec(lines[0]!)![1]!;
      const htmlFile = await uploads.resolveStagedFile(htmlId);
      expect(htmlFile!.path.endsWith('.html')).toBe(true);
      const html = htmlFile!.bytes.toString('utf8');
      expect(html.startsWith('<!-- Converted from bulletin.docx by Halley')).toBe(true);
      const imgId = /data-staged-id="([0-9a-f-]{36})"/.exec(html)![1]!;
      expect(lines[2]).toMatch(
        new RegExp(
          `^\\[Uploaded File Detail\\] image stagedId=${imgId} filename="bulletin-img1\\.png" width=\\d+ height=\\d+ alt="Youth group photo"$`,
        ),
      );
      expect((await uploads.resolveStagedFile(imgId))!.bytes.subarray(1, 4).toString('latin1')).toBe('PNG');
      expect(JSON.parse(lines[1]!.replace('[Uploaded File Detail] contentPreview=', ''))).toContain('<h1>Weekly Bulletin</h1>');
      expect(showImages).toHaveLength(1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('a file that is not really a .docx gives a line telling the agent not to guess', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docx-'));
    try {
      const uploads = new UploadManager(dir);
      const src = await uploads.stageFile('notes.docx', 'application/octet-stream', Buffer.from('plain text pretending'));
      const { lines, showImages } = await prepareDocxForAgent(uploads, '[Uploaded File] notes.docx', src.stagedId, 'notes.docx');
      expect(lines).toEqual(["[Uploaded File] notes.docx (this Word document couldn't be read: This is not a .docx file (it is not a zip archive). Save it as .docx or PDF. Don't guess its contents; ask the user for a .docx or PDF copy.)"]);
      expect(showImages).toEqual([]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
