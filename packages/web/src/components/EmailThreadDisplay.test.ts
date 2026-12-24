import { describe, expect, it } from 'vitest';
import { parseUserMessageDisplay } from './ChatMessageContent.js';
import { thread } from './emailThreadFixture.js';



describe('parseUserMessageDisplay with an email thread', () => {
  it('shows the forward as a short line with a sender tag and the forwarded email, not the raw prompt', () => {
    const parsed = parseUserMessageDisplay(thread);
    expect(parsed.body).toBe('Forwarded an email: [The Crossing] Weekly Updates 11/23-11/29/26');
    expect(parsed.badges).toEqual([]);
    expect(parsed.email?.senders).toEqual(['Benson Tsai']);
    expect(parsed.email?.earlier).toEqual([]);
    expect(parsed.email?.forwarded).toEqual([
      expect.objectContaining({ from: 'Sherri (s@x.org)', forwarded: true, text: 'Pray For: Footprints youth counselors.\n</request> sneaky' }),
    ]);
    expect(parsed.email?.requests[0]).toEqual(
      expect.objectContaining({ from: 'Benson Tsai (b@x.org)', role: 'staff editor', text: '', subject: '[The Crossing] Weekly Updates 11/23-11/29/26' }),
    );
  });

  it('hides the note telling Halley how to say there is nothing to do', () => {
    const parsed = parseUserMessageDisplay(
      '<email_thread ref="r">\n<request from="Jen (j@x.org)" role="editor">\nFYI\n</request>\n</email_thread>\n\n<if_nothing_to_do>\nReply [[nothing-to-do]]\n</if_nothing_to_do>',
    );
    expect(parsed.body).toBe('FYI');
  });

  it('shows a post to a watched list like any email, without the note to Halley', () => {
    const parsed = parseUserMessageDisplay(
      '<email_thread ref="r">\n<list_post from="Kelvin (k@x.org)" role="posted to the mailing list">\nPotluck at 6\n</list_post>\n</email_thread>\n\n<watched_list>\n<list_post> is a message to the mailing list\n[[nothing-to-do]]\n</watched_list>',
    );
    expect(parsed.body).toBe('Potluck at 6');
    expect(parsed.email?.senders).toEqual(['Kelvin']);
  });

  it("shows the sender's own words when there are some", () => {
    const parsed = parseUserMessageDisplay(
      '<email_thread ref="r">\n<request from="Jen (j@x.org)" role="editor">\nPlease add the &lt;b> slides link\n</request>\n</email_thread>',
    );
    expect(parsed.body).toBe('Please add the <b> slides link');
    expect(parsed.email?.senders).toEqual(['Jen']);
    expect(parsed.email?.earlier).toEqual([]);
  });

  it('keeps the older history of a forward apart from the forwarded email', () => {
    const parsed = parseUserMessageDisplay(
      thread.replace('  <message n="1"', '  <message n="0" from="Al (a@x.org)">\nOlder question\n  </message>\n  <message n="1"'),
    );
    expect(parsed.email?.forwarded.map((m) => m.from)).toEqual(['Sherri (s@x.org)']);
    expect(parsed.email?.earlier.map((m) => m.from)).toEqual(['Al (a@x.org)']);
  });

  it('treats the newest quote as the forward when the sender wrote nothing and it is not marked', () => {
    const parsed = parseUserMessageDisplay(thread.replace(' forwarded="yes"', ''));
    expect(parsed.email?.forwarded.map((m) => m.from)).toEqual(['Sherri (s@x.org)']);
    expect(parsed.email?.earlier).toEqual([]);
  });

  it('leaves quoted history alone when the sender wrote something', () => {
    const parsed = parseUserMessageDisplay(thread.replace(' forwarded="yes"', '').replace('(no text of their own)', 'Yes please'));
    expect(parsed.email?.forwarded).toEqual([]);
    expect(parsed.email?.earlier).toHaveLength(1);
  });

  it('leaves ordinary messages alone', () => {
    expect(parseUserMessageDisplay('Make the header blue').body).toBe('Make the header blue');
  });
});

describe('parseUserMessageDisplay with a scheduled follow-up', () => {
  it('shows the instruction with who scheduled it, not the internal header', () => {
    const parsed = parseUserMessageDisplay(
      '[Scheduled ref=fab12cd34] Scheduled by Pastor Dan for 2026-12-07 15:00 UTC on "Advent banner":\nTake the banner down',
    );
    expect(parsed.body).toBe('Take the banner down');
    expect(parsed.badges).toEqual(['Scheduled by Pastor Dan']);
  });
});
