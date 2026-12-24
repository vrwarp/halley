import { describe, expect, it } from 'vitest';
import { classify } from '../src/email/classify.js';
import { buildMail, parseAddressList, parseMail } from '../src/email/mime.js';
import { splitEmailBody } from '../src/email/split.js';

const TENANT = '11111111-2222-3333-4444-555555555555';
const cfg = { mailbox: 'halley@church.org', internalDomains: ['church.org'], tenantId: TENANT };
const users: Record<string, string> = { 'pastor@church.org': 'u-pastor', 'jen.personal@gmail.com': 'u-jen' };
const deps = { findUser: (a: string) => (users[a] ? { userId: users[a]!, via: 'primary' as const } : null) };

function eml(headers: Record<string, string | string[]>, body = 'Hello'): string {
  const lines: string[] = [];
  for (const [k, v] of Object.entries(headers)) for (const vv of Array.isArray(v) ? v : [v]) lines.push(`${k}: ${vv}`);
  return lines.join('\r\n') + '\r\n\r\n' + body;
}

describe('mime', () => {
  it('parses multipart with attachments, encoded words and threading headers', () => {
    const raw = [
      'From: =?UTF-8?B?Sm9zw6k=?= <Jose@Church.org>',
      'To: "Halley" <halley@church.org>, b@x.org',
      'Subject: =?utf-8?Q?Caf=C3=A9_night?=',
      'Message-ID: <ABC@mail>',
      'In-Reply-To: <x1@y>',
      'References: <x0@y>',
      '  <x1@y>',
      'Content-Type: multipart/mixed; boundary="b1"',
      '',
      '--b1',
      'Content-Type: multipart/alternative; boundary=b2',
      '',
      '--b2',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: quoted-printable',
      '',
      'Please post =E2=80=94 thanks',
      '--b2',
      'Content-Type: text/html',
      '',
      '<p>Please post</p>',
      '--b2--',
      '--b1',
      'Content-Type: image/png; name="flyer.png"',
      'Content-Disposition: attachment; filename="flyer.png"',
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from('PNGDATA').toString('base64'),
      '--b1--',
      '',
    ].join('\r\n');
    const m = parseMail(raw);
    expect(m.from).toEqual({ name: 'José', address: 'jose@church.org' });
    expect(m.to.map((a) => a.address)).toEqual(['halley@church.org', 'b@x.org']);
    expect(m.subject).toBe('Café night');
    expect(m.messageId).toBe('<abc@mail>');
    expect(m.references).toEqual(['<x0@y>', '<x1@y>']);
    expect(m.text.trim()).toBe('Please post — thanks');
    expect(m.attachments).toHaveLength(1);
    expect(m.attachments[0]!.filename).toBe('flyer.png');
    expect(m.attachments[0]!.data.toString()).toBe('PNGDATA');
  });

  it('round-trips a built message', () => {
    const raw = buildMail({
      from: { name: 'Halley AI', address: 'halley@church.org' },
      to: [{ name: 'Pastor Dan', address: 'pastor@church.org' }],
      subject: '[Halley: Ready] Easter — brunch',
      text: 'Line one\nLine two ✓',
      messageId: '<m1@halley>',
      inReplyTo: '<a@b>',
      references: ['<a@b>'],
      headers: { 'Auto-Submitted': 'auto-replied' },
    });
    const m = parseMail(raw);
    expect(m.subject).toBe('[Halley: Ready] Easter — brunch');
    expect(m.text.trim()).toBe('Line one\nLine two ✓');
    expect(m.inReplyTo).toEqual(['<a@b>']);
    expect(m.header('auto-submitted')).toBe('auto-replied');
  });

  it('round-trips Cc and a picture shown inside the HTML', () => {
    const m = parseMail(
      buildMail({
        from: { name: '', address: 'halley@church.org' },
        to: [{ name: '', address: 'a@church.org' }],
        cc: [{ name: 'Pastor Dan', address: 'pastor@church.org' }],
        subject: 'Hi',
        text: 'plain words',
        html: '<p>rich</p><img src="cid:pic@halley">',
        images: [{ contentId: 'pic@halley', contentType: 'image/jpeg', data: Buffer.from('JPEG') }],
        messageId: '<m1@halley>',
      }),
    );
    expect(m.cc.map((a) => a.address)).toEqual(['pastor@church.org']);
    expect(m.text.trim()).toBe('plain words');
    expect(m.html).toContain('cid:pic@halley');
    expect(m.attachments).toMatchObject([{ contentId: 'pic@halley', contentType: 'image/jpeg' }]);
    expect(m.attachments[0]!.data.toString()).toBe('JPEG');
  });

  it('parses tricky address lists', () => {
    expect(parseAddressList('"Doe, Jane" <JANE@x.org>, bob@y.org (Bob)')).toEqual([
      { name: 'Doe, Jane', address: 'jane@x.org' },
      { name: '', address: 'bob@y.org' },
    ]);
  });
});

describe('split', () => {
  it('separates the request from a Gmail-style quoted reply and signature', () => {
    const s = splitEmailBody('Make it 10:30\n\n-- \nPastor Dan\n\nOn Tue, Mar 3, 2026 at 9:00 AM Jen <j@x.org> wrote:\n> starts at 10\n> not 9');
    expect(s.request).toBe('Make it 10:30');
    expect(s.signature).toContain('Pastor Dan');
    expect(s.earlier[0]).toMatchObject({ kind: 'quoted', text: 'starts at 10\nnot 9' });
    expect(s.earlier[0]!.attribution).toContain('wrote:');
  });

  it('detects Outlook header blocks and forwards', () => {
    const s = splitEmailBody(
      'Please put the details below on Events.\n\nFrom: Jen Smith <jen@x.org>\nSent: Monday\nTo: Office\nSubject: Brunch\n\nBrunch is at 10.',
      { subject: 'Fwd: Brunch' },
    );
    expect(s.request).toBe('Please put the details below on Events.');
    expect(s.earlier[0]!.kind).toBe('forwarded');
    expect(s.earlier[0]!.text).toBe('Brunch is at 10.');
  });

  it('handles Gmail forward markers', () => {
    const s = splitEmailBody('fyi\n\n---------- Forwarded message ---------\nFrom: A <a@b>\nDate: x\nSubject: y\nTo: z\n\nBody text');
    expect(s.request).toBe('fyi');
    expect(s.earlier[0]).toMatchObject({ kind: 'forwarded', text: 'Body text' });
  });
});

describe('classify', () => {
  const internalOk = {
    From: 'Pastor <pastor@church.org>',
    'X-MS-Exchange-Organization-AuthAs': 'Internal',
    'X-MS-Exchange-CrossTenant-Id': TENANT,
  };

  it('accepts internal mail from our tenant', () => {
    const v = classify(parseMail(eml(internalOk)), cfg, deps);
    expect(v).toMatchObject({ kind: 'user', userId: 'u-pastor' });
  });

  it('treats church-domain mail without internal auth as a spoof, even with dmarc=pass', () => {
    const v = classify(
      parseMail(eml({ From: 'pastor@church.org', 'Authentication-Results': 'dmarc=pass action=none header.from=church.org;compauth=pass reason=100' })),
      cfg,
      deps,
    );
    expect(v).toMatchObject({ kind: 'spoof', claimedUserId: 'u-pastor' });
  });

  it('rejects a foreign tenant and send-on-behalf', () => {
    expect(classify(parseMail(eml({ ...internalOk, 'X-MS-Exchange-CrossTenant-Id': 'other' })), cfg, deps).kind).toBe('spoof');
    expect(classify(parseMail(eml({ ...internalOk, Sender: 'assistant@church.org' })), cfg, deps).kind).toBe('spoof');
  });

  it('only trusts the topmost Authentication-Results header for external mail', () => {
    const forged = parseMail(
      eml({
        From: 'jen.personal@gmail.com',
        'Authentication-Results': [
          'spf=fail smtp.mailfrom=gmail.com; dmarc=fail action=none header.from=gmail.com;compauth=fail reason=000',
          'dmarc=pass header.from=gmail.com; compauth=pass reason=100',
        ],
      }),
    );
    expect(classify(forged, cfg, deps)).toMatchObject({ kind: 'spoof', claimedUserId: 'u-jen' });
    const good = parseMail(
      eml({ From: 'jen.personal@gmail.com', 'Authentication-Results': 'spf=pass; dkim=pass;dmarc=pass action=none header.from=gmail.com;compauth=pass reason=100' }),
    );
    expect(classify(good, cfg, deps)).toMatchObject({ kind: 'user', userId: 'u-jen' });
  });

  it('marks unknown senders and drops automated mail', () => {
    const v = classify(parseMail(eml({ From: 'parent@yahoo.com', 'Authentication-Results': 'dmarc=pass header.from=yahoo.com;compauth=pass reason=100' })), cfg, deps);
    expect(v).toMatchObject({ kind: 'unknown', authenticated: true });
    expect(classify(parseMail(eml({ From: 'halley@church.org' })), cfg, deps).kind).toBe('drop');
    expect(classify(parseMail(eml({ From: 'a@b.org', 'Auto-Submitted': 'auto-replied' })), cfg, deps).kind).toBe('drop');
    expect(classify(parseMail(eml({ From: 'MAILER-DAEMON@x.org' })), cfg, deps).kind).toBe('drop');
  });
});
