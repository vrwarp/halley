import { describe, expect, it } from 'vitest';
import { markdownToPlain, quoteDate, quotePlain, replyEmail } from '../src/email/mailer.js';
import { parseAttribution } from '../src/email/thread-format.js';

describe("Halley's answer", () => {
  const card = { kind: 'draft' as const, title: 'Picnic <script>', detail: 'Changes: Events page', link: 'https://halley.church.org/?session=s1&publish=1' };

  it('reads like a normal reply: the words, then the card, then small print', () => {
    const { text } = replyEmail({ words: "I added a **new** [Pastor's Corner](/pastors-corner) page.", card, notes: ['Also open: x'] });
    expect(text).toBe(
      "I added a new Pastor's Corner page.\n\nPicnic <script> · Not live yet\nChanges: Events page\nReview and publish: https://halley.church.org/?session=s1&publish=1\n\nAlso open: x\n\n---\nReply to this email to keep going. Nothing goes on the website until someone publishes it in Halley.",
    );
    expect(replyEmail({ words: 'Hi', card: { ...card, canPublish: false } }).text).toContain('Open in Halley: ');
    expect(replyEmail({ words: 'Hi', card: { ...card, kind: 'live' } }).text).toContain('Live on the website');
    expect(replyEmail({ words: 'Yes, at 10.' }).text).not.toContain('http');
  });

  it('markdownToPlain keeps full links, drops site-relative ones and formatting marks', () => {
    expect(markdownToPlain('## Done\nSee [the guide](https://x.org/g), [Events](/events), `nav.ts`, *this* and __that__.\n* one')).toBe(
      'Done\nSee the guide (https://x.org/g), Events, nav.ts, this and that.\n- one',
    );
    expect(markdownToPlain('a snake_case_name and 2 * 3 * 4')).toBe('a snake_case_name and 2 * 3 * 4');
  });

  it('HTML version is email-client safe: tables, inline styles, no <style>, Outlook width fallback, escaped content', () => {
    const { html, images } = replyEmail({
      words: 'Added <b>x</b> & **bold** [link](https://x.org/?a=1&b=2)',
      card: { ...card, picture: { contentId: 'p@halley', contentType: 'image/jpeg', data: Buffer.from('x') } },
    });
    expect(html).not.toMatch(/<style|<script|class=/i);
    expect(html).toContain('<!--[if mso]><table role="presentation" width="640"');
    expect(html).not.toMatch(/<div[^>]*width:/); // Gmail ignores div sizes
    expect(html).toContain('Picnic &lt;script&gt;');
    expect(html).toContain('Added &lt;b&gt;x&lt;/b&gt; &amp; <strong>bold</strong> <a href="https://x.org/?a=1&amp;b=2"');
    expect(html).toContain('>Review and publish</a>');
    expect(html).toContain('src="cid:p@halley"');
    expect(images).toHaveLength(1);
  });

  it('quotes the answered email Gmail-style; the attribution parses back to sender and time', () => {
    const sent = quoteDate(new Date('2026-12-01T18:41:00Z'), 'America/Los_Angeles');
    expect(sent).toBe('Tue, Dec 1, 2026 at 10:41 AM');
    const q = quotePlain({ sent, fromName: 'Linda Office', fromAddress: 'office@church.org', text: 'Speaker: Rev. Tai\n\nPassage: Matt. 24' });
    expect(q).toBe('On Tue, Dec 1, 2026 at 10:41 AM, Linda Office <office@church.org> wrote:\n\n> Speaker: Rev. Tai\n>\n> Passage: Matt. 24');
    expect(parseAttribution(q.split('\n')[0]!)).toEqual({ fromName: 'Linda Office', fromAddress: 'office@church.org', sent: 'Tue, Dec 1, 2026, 10:41 AM', subject: null });
  });
});
