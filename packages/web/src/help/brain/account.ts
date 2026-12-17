/**
 * Plain account answers, from the real allowance: "The assistant has done its work for today; it
 * comes back at 7pm."
 */
import type { HelpAllowance } from '@halley/shared';

/** A plain clock time on this device: `7pm`, `7:30pm`. */
export function clockTime(iso: string): string | null {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return null;
  const d = new Date(t);
  const h = d.getHours();
  const m = d.getMinutes();
  const h12 = h % 12 === 0 ? 12 : h % 12;
  const suffix = h >= 12 ? 'pm' : 'am';
  if (h === 0 && m === 0) return 'midnight';
  if (h === 12 && m === 0) return 'midday';
  return m === 0 ? `${h12}${suffix}` : `${h12}:${String(m).padStart(2, '0')}${suffix}`;
}

/** The sentence about the assistant's allowance, or null when it isn't used up. */
export function allowanceLine(allowance: HelpAllowance | null): string | null {
  if (!allowance?.assistant.capped) return null;
  const at = clockTime(allowance.assistant.resetsAt);
  return at ? `The assistant has done its work for today; it comes back at ${at}.` : 'The assistant has done its work for today; it comes back tomorrow.';
}
