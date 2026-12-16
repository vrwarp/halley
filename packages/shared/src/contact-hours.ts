/**
 * Decision 35: outside office hours "Ask Joy now" still goes to Joy, and the person is told honestly
 * when she'll see it, from the hours an admin wrote for her ("Mon to Fri, 9 to 1"). The hours are
 * free text: the common ways of writing them are read; anything else is quoted back as written.
 */

export interface ContactHours {
  /** Days of the week (0 = Sunday). */
  days: number[];
  /** Minutes after midnight. */
  from: number;
  to: number;
}

const DAY_WORDS: Array<[RegExp, number]> = [
  [/^sun(day)?$/, 0],
  [/^mon(day)?$/, 1],
  [/^tue(s|sday)?$/, 2],
  [/^wed(nesday)?$/, 3],
  [/^thu(r|rs|rsday)?$/, 4],
  [/^fri(day)?$/, 5],
  [/^sat(urday)?$/, 6],
];

function dayOf(word: string): number | null {
  const w = word.toLowerCase().replace(/\.$/, '');
  for (const [re, d] of DAY_WORDS) if (re.test(w)) return d;
  return null;
}

function timeOf(text: string): { min: number; meridiem: 'am' | 'pm' | null } | null {
  const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|a\.m\.|p\.m\.)?$/i.exec(text.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = m[2] ? Number(m[2]) : 0;
  if (h > 23 || min > 59) return null;
  const mer = m[3] ? (m[3].toLowerCase().startsWith('a') ? 'am' : 'pm') : null;
  let hh = h;
  if (mer === 'pm' && h < 12) hh = h + 12;
  if (mer === 'am' && h === 12) hh = 0;
  return { min: hh * 60 + min, meridiem: mer };
}

/** Reads "Mon to Fri, 9 to 1", "Mon-Fri 9am-5pm", "Weekdays 9:30 to 13:00", "Tue, Thu 10 to 2". */
export function parseContactHours(text: string | null | undefined): ContactHours | null {
  if (!text) return null;
  const t = text.trim().toLowerCase().replace(/[–—]/g, '-');
  const timeRe = /(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?)\s*(?:-|to|until|till)\s*(\d{1,2}(?:[:.]\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?)/;
  const tm = timeRe.exec(t);
  if (!tm) return null;
  const a = timeOf(tm[1]!);
  const b = timeOf(tm[2]!);
  if (!a || !b) return null;
  let from = a.min;
  let to = b.min;
  // "9 to 1" and "9 to 5": the end is in the afternoon
  if (b.meridiem === null && to <= from && to < 12 * 60) to += 12 * 60;
  if (a.meridiem === null && b.meridiem === 'pm' && from + 12 * 60 < to && from < 7 * 60) from += 12 * 60;
  if (to <= from) return null;
  const dayPart = t.slice(0, tm.index).replace(/[,;:]/g, ' ').trim();
  let days: number[] = [];
  if (!dayPart || /every ?day|daily/.test(dayPart)) days = [0, 1, 2, 3, 4, 5, 6];
  else if (/weekdays?/.test(dayPart)) days = [1, 2, 3, 4, 5];
  else if (/weekends?/.test(dayPart)) days = [0, 6];
  else {
    const range = /([a-z.]+)\s*(?:-|to|through|until)\s*([a-z.]+)/.exec(dayPart);
    if (range) {
      const s = dayOf(range[1]!);
      const e = dayOf(range[2]!);
      if (s === null || e === null) return null;
      for (let d = s; ; d = (d + 1) % 7) {
        days.push(d);
        if (d === e) break;
      }
    } else {
      for (const w of dayPart.split(/\s+|and/)) {
        if (!w) continue;
        const d = dayOf(w);
        if (d === null) return null;
        days.push(d);
      }
    }
  }
  if (days.length === 0) return null;
  return { days: [...new Set(days)].sort(), from, to };
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

function clock(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${h}:${String(m).padStart(2, '0')}`;
}

/**
 * When the contact next sees it: null while they are within their hours; otherwise "later today
 * from 9:00", "tomorrow from 9:00" or "on Monday from 9:00". `now` is the person's local time.
 */
export function nextSeen(hours: ContactHours, now: Date): string | null {
  const minute = now.getHours() * 60 + now.getMinutes();
  const today = now.getDay();
  if (hours.days.includes(today) && minute >= hours.from && minute < hours.to) return null;
  for (let ahead = 0; ahead < 8; ahead++) {
    const d = (today + ahead) % 7;
    if (!hours.days.includes(d)) continue;
    if (ahead === 0 && minute >= hours.from) continue;
    const at = clock(hours.from);
    if (ahead === 0) return `later today from ${at}`;
    if (ahead === 1) return `tomorrow from ${at}`;
    return `on ${DAY_NAMES[d]} from ${at}`;
  }
  return null;
}

/**
 * The line after "Ask Joy now": who has it and, honestly, when they'll see it. With no hours set:
 * "Joy usually replies within a day."; with hours Halley can't read: the hours as written.
 */
export function askedPersonLine(name: string, hours: string | null | undefined, now: Date): string {
  const parsed = parseContactHours(hours);
  if (!hours?.trim()) return `${name} has it. ${name} usually replies within a day.`;
  if (!parsed) return `${name} has it. ${name}'s hours are ${hours.trim()}; ${name} will see it then.`;
  const when = nextSeen(parsed, now);
  if (!when) return `${name} has it. ${name} usually replies within a day.`;
  return `${name} has it. ${name} isn't in just now and will see it ${when}.`;
}
