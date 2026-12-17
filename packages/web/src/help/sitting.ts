/**
 * One sitting, one case (fix round 1). When someone opens Help again in the same sitting (this tab,
 * within half an hour of the last time Help filed something), what they say joins the first case
 * instead of starting a new one: Joy sees one case with each moment as its own entry, not five.
 * A new failure that froze its own case (an error card) keeps its own code; Help opened afterwards
 * from the Help button joins it.
 */
const KEY = 'halley.help.sitting';
export const SITTING_MS = 30 * 60_000;

interface Sitting {
  code: string;
  at: number;
}

function read(): Sitting | null {
  try {
    const raw = window.sessionStorage.getItem(KEY);
    return raw ? (JSON.parse(raw) as Sitting) : null;
  } catch (err) {
    console.warn('[halley] help: the sitting could not be read', err);
    return null;
  }
}

/** The case this sitting already filed, if it is still the same sitting. */
export function sittingCode(now = Date.now()): string | null {
  const s = read();
  return s && now - s.at <= SITTING_MS ? s.code : null;
}

/** Help filed (or added to) this case: it is the sitting's case until the sitting ends. */
export function noteSitting(code: string, now = Date.now()): void {
  const s = read();
  // The first case of the sitting stays its case; later activity only keeps the sitting going
  const keep = s && now - s.at <= SITTING_MS ? s.code : code;
  try {
    window.sessionStorage.setItem(KEY, JSON.stringify({ code: keep, at: now }));
  } catch (err) {
    console.warn('[halley] help: the sitting could not be kept', err);
  }
}

/** Sources that start a fresh conversation (not a failure with its own frozen case). */
export function joinsSitting(source: string): boolean {
  return source === 'button' || source === 'struggle' || source === 'menu' || source === 'nudge' || source === 'long_press';
}
