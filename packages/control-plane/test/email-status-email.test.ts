import { describe, expect, it } from 'vitest';
import { markdownToPlain, quoteDate, quotePlain, statusEmail } from '../src/email/mailer.js';
import { parseAttribution } from '../src/email/thread-format.js';

describe('the one status email per session', () => {
  it('leads with what happened and the link, then what Halley said in plain text, then where to reply', () => {
    const { subject, body } = statusEmail({
      outcome: { status: 'question', summary: 'I added a **new** [Pastor\'s Corner](/pastors-corner) page.\n\n- **Menus:** unlisted or in the menu?' },
      title: 'Weekly Updates',
      link: 'https://halley.church.org/?session=s1',
      skipped: [],
    });
    expect(subject).toBe('[Halley: Question] Weekly Updates');
    const lines = body.split('\n');
    expect(lines[0]).toBe('Halley has a question before going further. Answer it in Halley.');
    expect(lines[2]).toBe('Open in Halley: https://halley.church.org/?session=s1');
    expect(body).toContain("What Halley said:\n\nI added a new Pastor's Corner page.\n\n- Menus: unlisted or in the menu?");
    expect(body).toContain('Halley does not read replies to this email');
    expect(body).not.toMatch(/\*\*|\]\(/);
  });

  it('markdownToPlain keeps full links, drops site-relative ones and formatting marks', () => {
    expect(markdownToPlain('## Done\nSee [the guide](https://x.org/g), [Events](/events), `nav.ts`, *this* and __that__.\n* one')).toBe(
      'Done\nSee the guide (https://x.org/g), Events, nav.ts, this and that.\n- one',
    );
    expect(markdownToPlain('a snake_case_name and 2 * 3 * 4')).toBe('a snake_case_name and 2 * 3 * 4');
  });

  it('HTML version is email-client safe: tables, inline styles, no <style>, Outlook width fallback, escaped content', () => {
    const { html } = statusEmail({
      outcome: { status: 'ready', summary: 'Added <b>x</b> & **bold** [link](https://x.org/?a=1&b=2)' },
      title: 'Picnic <script>',
      link: 'https://halley.church.org/?session=s1',
      skipped: [],
      takeOverLink: 'https://halley.church.org/?session=s1&takeover=1',
      request: { from: 'Linda', text: 'Please add <the picnic>' },
    });
    expect(html).not.toMatch(/<style|<script|class=/i);
    expect(html).toContain('<!--[if mso]><table role="presentation" width="640"');
    expect(html).not.toMatch(/<div[^>]*width:/); // Gmail ignores div sizes
    expect(html).toContain('Picnic &lt;script&gt;');
    expect(html).toContain('Please add &lt;the picnic&gt;');
    expect(html).toContain('Added &lt;b&gt;x&lt;/b&gt; &amp; <strong>bold</strong> <a href="https://x.org/?a=1&amp;b=2"');
    expect(html).toContain('>Open in Halley</a>');
    expect(html).toContain('>Take over</a>');
  });

  it('quotes the answered email Gmail-style; the attribution parses back to sender and time', () => {
    const sent = quoteDate(new Date('2026-12-01T18:41:00Z'), 'America/Los_Angeles');
    expect(sent).toBe('Tue, Dec 1, 2026 at 10:41 AM');
    const q = quotePlain({ sent, fromName: 'Linda Office', fromAddress: 'office@church.org', text: 'Speaker: Rev. Tai\n\nPassage: Matt. 24' });
    expect(q).toBe('On Tue, Dec 1, 2026 at 10:41 AM, Linda Office <office@church.org> wrote:\n\n> Speaker: Rev. Tai\n>\n> Passage: Matt. 24');
    expect(parseAttribution(q.split('\n')[0]!)).toEqual({ fromName: 'Linda Office', fromAddress: 'office@church.org', sent: 'Tue, Dec 1, 2026, 10:41 AM', subject: null });
  });
});
