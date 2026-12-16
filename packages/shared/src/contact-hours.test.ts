import { describe, expect, it } from 'vitest';
import { askedPersonLine, nextSeen, parseContactHours } from './contact-hours.js';

// Local times (the person's clock): Wednesday 16 December 2026
const at = (day: number, h: number, m = 0) => new Date(2026, 11, 13 + day, h, m);

describe('contact hours (decision 35)', () => {
  it('reads the usual ways of writing hours', () => {
    expect(parseContactHours('Mon to Fri, 9 to 1')).toEqual({ days: [1, 2, 3, 4, 5], from: 540, to: 780 });
    expect(parseContactHours('Mon-Fri 9am-5pm')).toEqual({ days: [1, 2, 3, 4, 5], from: 540, to: 1020 });
    expect(parseContactHours('Weekdays 9:30 to 13:00')).toEqual({ days: [1, 2, 3, 4, 5], from: 570, to: 780 });
    expect(parseContactHours('Tue, Thu 10 to 2')).toEqual({ days: [2, 4], from: 600, to: 840 });
    expect(parseContactHours('Sat 9 to 12')).toEqual({ days: [6], from: 540, to: 720 });
    expect(parseContactHours('evenings')).toBeNull();
    expect(parseContactHours('')).toBeNull();
  });

  it('says honestly when they will see it, from the person\'s own clock', () => {
    const h = parseContactHours('Mon to Fri, 9 to 1')!;
    expect(at(3, 10).getDay()).toBe(3);
    expect(nextSeen(h, at(3, 10))).toBeNull();
    expect(nextSeen(h, at(3, 7))).toBe('later today from 9:00');
    expect(nextSeen(h, at(3, 23, 30))).toBe('tomorrow from 9:00');
    expect(nextSeen(h, at(5, 15))).toBe('on Monday from 9:00');
    expect(nextSeen(h, at(6, 10))).toBe('on Monday from 9:00');
  });

  it('"Ask Joy now" still goes to Joy at midnight, and says when she will see it', () => {
    expect(askedPersonLine('Joy', 'Mon to Fri, 9 to 1', at(3, 23, 59))).toBe("Joy has it. Joy isn't in just now and will see it tomorrow from 9:00.");
    expect(askedPersonLine('Joy', 'Mon to Fri, 9 to 1', at(3, 10))).toBe('Joy has it. Joy usually replies within a day.');
    expect(askedPersonLine('Joy', null, at(3, 23))).toBe('Joy has it. Joy usually replies within a day.');
    expect(askedPersonLine('Joy', 'evenings and weekends', at(3, 23))).toBe("Joy has it. Joy's hours are evenings and weekends; Joy will see it then.");
  });
});
