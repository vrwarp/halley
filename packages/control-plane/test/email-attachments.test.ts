import { describe, expect, it } from 'vitest';
import { linkInlineImages, prepareAttachments, type StagedEmailFile } from '../src/email/agent-bridge.js';
import { htmlToText, parseMail } from '../src/email/mime.js';
import { internal, PNG, setup } from './helpers/email-fixture.js';

const staged = (over: Partial<StagedEmailFile>): StagedEmailFile => ({ stagedId: 'st-1', filename: 'image001.png', contentType: 'image/png', originalName: 'image001.png', contentId: null, ...over });

describe('inline images are linked to their staged files', () => {
  it('Outlook [cid:…] placeholders, by Content-ID', () => {
    const out = linkInlineImages('Put this in the header:\n[cid:image001.png@01DA1234.5678ABCD]\nThanks', [staged({ contentId: '<image001.png@01DA1234.5678ABCD>' })]);
    expect(out).toBe('Put this in the header:\n[image: image001.png, stagedId=st-1]\nThanks');
  });

  it('Gmail [image: …] and Apple Mail <name> placeholders, by file name', () => {
    expect(linkInlineImages('see [image: choir.jpg] here', [staged({ filename: 'choir.jpg', originalName: 'choir.jpg' })])).toBe('see [image: choir.jpg, stagedId=st-1] here');
    expect(linkInlineImages('photo:\n<IMG_0042.jpeg>\n', [staged({ filename: 'IMG_0042.jpeg', originalName: 'IMG_0042.jpeg' })])).toBe('photo:\n[image: IMG_0042.jpeg, stagedId=st-1]\n');
  });

  it('a HEIC converted to JPEG is found by its original name', () => {
    expect(linkInlineImages('<IMG_0042.HEIC>', [staged({ filename: 'IMG_0042.jpg', originalName: 'IMG_0042.HEIC' })])).toBe('[image: IMG_0042.jpg, stagedId=st-1]');
  });

  it('small inline images left out as logos say so; unknown placeholders and email addresses are untouched', () => {
    const out = linkInlineImages('[cid:logo.png@x] <pastor@church.org> [image: other.png]', [], [{ filename: 'logo.png', contentId: 'logo.png@x' }]);
    expect(out).toBe('[image: logo.png (small inline image, not attached)] <pastor@church.org> [image: other.png]');
  });

  it('HTML-only mail keeps <img src="cid:…"> as a placeholder', () => {
    expect(htmlToText('<p>Hero:</p><img width="600" src="cid:hero@abc" alt="hero"><p>thanks</p>')).toBe('Hero:\n[cid:hero@abc]thanks');
  });

  it('prepareAttachments reports dropped logos and keeps each file\'s original name and Content-ID', async () => {
    const mail = parseMail(
      [
        'From: a@church.org',
        'Content-Type: multipart/related; boundary="b"',
        '',
        '--b',
        'Content-Type: text/plain',
        '',
        'x',
        '--b',
        'Content-Type: image/png; name="image001.png"',
        'Content-Disposition: inline; filename="image001.png"',
        'Content-ID: <image001.png@01DA>',
        'Content-Transfer-Encoding: base64',
        '',
        PNG.toString('base64'),
        '--b',
        'Content-Type: image/png; name="logo.png"',
        'Content-Disposition: inline; filename="logo.png"',
        'Content-ID: <logo.png@01DA>',
        'Content-Transfer-Encoding: base64',
        '',
        PNG.subarray(0, 2000).toString('base64'),
        '--b--',
        '',
      ].join('\r\n'),
    );
    const prep = await prepareAttachments(mail);
    expect(prep.files.map((f) => [f.originalName, f.contentId])).toEqual([['image001.png', expect.stringContaining('image001.png@01DA')]]);
    expect(prep.droppedInline.map((d) => d.filename)).toEqual(['logo.png']);
  });
});

describe('the agent prompt for an email with inline images and a PDF', () => {
  it('links placeholders to stagedIds and says the PDF cannot be read', async () => {
    const { runner, deliver, run } = await setup();
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(2000, 32)]);
    const raw = [
      'From: Linda <office@church.org>',
      'To: halley@church.org',
      'Subject: Easter banner',
      'Message-ID: <att1@church.org>',
      ...Object.entries(internal).map(([k, v]) => `${k}: ${v}`),
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="mix"',
      '',
      '--mix',
      'Content-Type: multipart/related; boundary="rel"',
      '',
      '--rel',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Use this for the Easter banner:\r\n[cid:image001.png@01DA]\r\nEvents are in the flyer.\r\n\r\nLinda\r\n[cid:logo.png@01DA]',
      '--rel',
      'Content-Type: image/png; name="image001.png"',
      'Content-Disposition: inline; filename="image001.png"',
      'Content-ID: <image001.png@01DA>',
      'Content-Transfer-Encoding: base64',
      '',
      PNG.toString('base64'),
      '--rel',
      'Content-Type: image/png; name="logo.png"',
      'Content-Disposition: inline; filename="logo.png"',
      'Content-ID: <logo.png@01DA>',
      'Content-Transfer-Encoding: base64',
      '',
      PNG.subarray(0, 2000).toString('base64'),
      '--rel--',
      '--mix',
      'Content-Type: application/pdf; name="flyer.pdf"',
      'Content-Disposition: attachment; filename="flyer.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      pdf.toString('base64'),
      '--mix--',
      '',
    ].join('\r\n');
    await deliver('inbox', raw);
    await run();
    expect(runner.uploads).toEqual(['image001.png', 'flyer.pdf']);
    const text = runner.prompts[0]!.text;
    expect(text).toContain('Use this for the Easter banner:\n[image: image001.png, stagedId=st-1]');
    expect(text).toContain('[image: logo.png (small inline image, not attached)]');
    expect(text).toContain('Attachment flyer.pdf (PDF, stagedId=st-2): its contents are not available to you.');
    expect(runner.prompts[0]!.attachments).toHaveLength(2);
  });
});
