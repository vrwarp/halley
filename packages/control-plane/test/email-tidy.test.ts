import { describe, expect, it } from 'vitest';
import { quotedSenders } from '../src/email/agent-bridge.js';
import { parseMail, unflow } from '../src/email/mime.js';
import { splitEmailBody, tidyEmailText } from '../src/email/split.js';
import { splitThread } from '../src/email/thread-format.js';

// Gmail's text/plain for a reply: hard-wrapped at ~76, the attribution wrapped inside <address>,
// and long quoted lines re-wrapped so the continuation lost its ">".
const gmailReply = [
  'Hello beloved family at The Crossing,',
  '',
  'When Melissa and I first moved into our home, we would often have silly,',
  'parallel conversations in front of our beloved housemates at the time. It',
  'would go something like this, and everyone laughed about it for weeks after.',
  '',
  'On Tue, Nov 17, 2026 at 11:48 AM The Crossing Admin <',
  'staff.thecrossing@gmail.com> wrote:',
  '',
  '> Hi everyone, just a reminder that the church Thanksgiving dinner is also coming',
  'up this Sat.',
  '> We only have 21 people signed up so far, so if you are intending to go, please',
  '> do so ASAP to help Bonnie plan. As a fellow procrastinator, I barely signed up.',
  '> *Fellowship Schedule*',
  '> Please refer to link week of 10/27',
  '> <https://docs.google.com/presentation/d/1M8OcG_tqrKcm8heyQjuAVXieSa5qL-Wa_bD70XPHznc/edit?usp=sharing>',
].join('\n');

describe('plain-text email artefacts', () => {
  it('reads a wrapped Gmail attribution: sender name and address, not the time', () => {
    const { messages } = splitThread(gmailReply, { subject: 'Re: Weekly Updates', mailbox: 'halley@church.org' });
    expect(messages).toHaveLength(1);
    expect(messages[0]!.fromName).toBe('The Crossing Admin');
    expect(messages[0]!.fromAddress).toBe('staff.thecrossing@gmail.com');
    expect(messages[0]!.sent).toBe('Tue, Nov 17, 2026, 11:48 AM');
  });

  it('strips quote marks even when a re-wrapped line lost its ">", and rejoins that line', () => {
    const { messages } = splitThread(gmailReply, { subject: 'Re: Weekly Updates', mailbox: 'halley@church.org' });
    const text = messages[0]!.text;
    expect(text).not.toMatch(/^>/m);
    expect(text).toContain('Thanksgiving dinner is also coming up this Sat.');
    expect(text).toContain('so if you are intending to go, please do so ASAP to help Bonnie plan.');
    expect(text).toContain('*Fellowship Schedule*\nPlease refer to link week of 10/27');
    expect(text).toContain('\nhttps://docs.google.com/presentation/d/1M8OcG_tqrKcm8heyQjuAVXieSa5qL-Wa_bD70XPHznc/edit?usp=sharing');
    expect(text).not.toContain('<https://');
  });

  it('rejoins hard-wrapped paragraphs in the request, keeping paragraphs apart', () => {
    const { request } = splitEmailBody(gmailReply, { subject: 'Re: Weekly Updates' });
    expect(request).toBe(
      'Hello beloved family at The Crossing,\n\nWhen Melissa and I first moved into our home, we would often have silly, parallel conversations in front of our beloved housemates at the time. It would go something like this, and everyone laughed about it for weeks after.',
    );
  });

  it('the provenance line names the quoted sender from a wrapped attribution', () => {
    const raw = `From: Jen <jen@church.org>\r\nTo: halley@church.org\r\nSubject: Re: Weekly Updates\r\nMessage-ID: <q1@church.org>\r\n\r\n${gmailReply.replace(/\n/g, '\r\n')}\r\n`;
    expect(quotedSenders(parseMail(raw))).toEqual(['The Crossing Admin']);
  });

  it('leaves short lines alone: addresses, poems, lists and sign-offs are not run together', () => {
    const t = ['Grace Church', '123 Main St', 'Hayward, CA', '', 'Thanks!', 'Linda'].join('\n');
    expect(tidyEmailText(t)).toBe(t);
    const list = [
      'Here are the changes for this week on the website, in the order I would like them:',
      '- Move the potluck to the fellowship hall because of the rain this weekend',
      '- Add the youth retreat sign-up link to the events page and the home page',
      '1. Then publish it before Friday so people can see it ahead of time please',
    ].join('\n');
    expect(tidyEmailText(list)).toBe(list);
  });

  it('keeps [image: …] placeholders on their own line and drops Gmail phone-link junk (from a real thread)', () => {
    const t = [
      'That is it. This is not a religious gimmick; it is simply a tool for us to',
      'practice loving and listening to God more deeply. I personally have been',
      '[image: 6060.jpg, stagedId=96a7f4cf-cc15-4efc-becd-982757ecc5e9]',
      'Blessings,',
      'Josh',
      '510.581.1630 <(510)%20581-1630> | thecrossing.website',
    ].join('\n');
    expect(tidyEmailText(t)).toBe(
      'That is it. This is not a religious gimmick; it is simply a tool for us to practice loving and listening to God more deeply. I personally have been\n[image: 6060.jpg, stagedId=96a7f4cf-cc15-4efc-becd-982757ecc5e9]\nBlessings,\nJosh\n510.581.1630 | thecrossing.website',
    );
  });

  it('decodes format=flowed (Apple Mail, Thunderbird): soft breaks joined, quote depth kept', () => {
    expect(unflow('This is a long line that \nwas flowed.\n> quoted part \n> continues\n-- \nSig', false)).toBe(
      'This is a long line that was flowed.\n> quoted part continues\n--\nSig',
    );
    expect(unflow('abc \ndef', true)).toBe('abcdef');
    const raw = 'From: a@b.org\r\nSubject: x\r\nContent-Type: text/plain; charset=utf-8; format=flowed\r\n\r\nPlease move the potluck \r\nto Sunday.\r\n';
    expect(parseMail(raw).text.trim()).toBe('Please move the potluck to Sunday.');
  });
});
