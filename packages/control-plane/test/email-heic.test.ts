import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { prepareAttachments } from '../src/email/agent-bridge.js';
import { parseMail } from '../src/email/mime.js';

const heic = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures', 'real-photo.heic'));

describe('HEIC attachments', () => {
  it('converts a real HEIC photo sent the way iPhone Mail sends it to JPEG', async () => {
    expect(heic.subarray(4, 8).toString('latin1')).toBe('ftyp');
    const b64 = heic.toString('base64').replace(/.{76}/g, '$&\r\n');
    const raw = [
      'From: Pastor Dan <pastor@church.org>',
      'To: halley@church.org',
      'Subject: photo for the homepage',
      'Message-ID: <heic1@church.org>',
      'MIME-Version: 1.0',
      'Content-Type: multipart/mixed; boundary="Apple-Mail=_B1"',
      '',
      '--Apple-Mail=_B1',
      'Content-Type: text/plain; charset=us-ascii',
      '',
      'Use this one\r\n\r\nSent from my iPhone',
      '--Apple-Mail=_B1',
      'Content-Disposition: inline; filename=IMG_4821.HEIC',
      'Content-Type: image/heic; name="IMG_4821.HEIC"',
      'Content-Transfer-Encoding: base64',
      '',
      b64,
      '--Apple-Mail=_B1--',
      '',
    ].join('\r\n');
    const mail = parseMail(raw);
    expect(mail.attachments).toHaveLength(1);
    const out = await prepareAttachments(mail);
    expect(out.skipped).toEqual([]);
    expect(out.files).toHaveLength(1);
    const f = out.files[0]!;
    expect(f.filename).toBe('IMG_4821.jpg');
    expect(f.contentType).toBe('image/jpeg');
    expect(f.data.subarray(0, 3).toString('hex')).toBe('ffd8ff');
    expect(f.data.length).toBeGreaterThan(50_000);
  }, 30_000);
});
