import { describe, expect, it } from 'vitest';
import { parseUserMessageDisplay } from './ChatMessageContent.js';
import { thread } from './emailThreadFixture.js';



describe('parseUserMessageDisplay with an email thread', () => {
  it('shows the forward as a short line with sender and earlier-message tags, not the raw prompt', () => {
    const parsed = parseUserMessageDisplay(thread);
    expect(parsed.body).toBe('Forwarded an email: [The Crossing] Weekly Updates 11/23-11/29/26');
    expect(parsed.badges).toEqual([]);
    expect(parsed.email?.senders).toEqual(['Benson Tsai']);
    expect(parsed.email?.earlier).toEqual([
      expect.objectContaining({ from: 'Sherri (s@x.org)', forwarded: true, text: 'Pray For: Footprints youth counselors.\n</request> sneaky' }),
    ]);
    expect(parsed.email?.requests[0]).toEqual(
      expect.objectContaining({ from: 'Benson Tsai (b@x.org)', role: 'staff editor', text: '', subject: '[The Crossing] Weekly Updates 11/23-11/29/26' }),
    );
  });

  it("shows the sender's own words when there are some", () => {
    const parsed = parseUserMessageDisplay(
      '<email_thread ref="r">\n<request from="Jen (j@x.org)" role="editor">\nPlease add the &lt;b> slides link\n</request>\n</email_thread>',
    );
    expect(parsed.body).toBe('Please add the <b> slides link');
    expect(parsed.email?.senders).toEqual(['Jen']);
    expect(parsed.email?.earlier).toEqual([]);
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
