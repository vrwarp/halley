/**
 * Email covers the app (concept §7): an email that says Halley is broken becomes a help case, with
 * the server's snapshot from the time it came in. A Copy report pasted into an email (or a code read
 * off a screen) carries the device's reference code: the email joins that case, and the full case from the device
 * links up with it when the device's waiting tray is sent.
 */
import { normalizeReferenceCode } from '@halley/shared';

/** Words that say Halley itself is in trouble (not a request to change the website). */
const BROKEN = /\b(broken|down|not working|isn'?t working|is not working|won'?t (?:load|open|work|start)|can'?t (?:get in|sign in|log in|load|open|reach)|cannot (?:sign in|log in|load|open|reach)|keeps? crashing|crash(?:ed|es)?|error page|blank (?:page|screen)|offline|stuck|bad gateway|502)\b/i;

export interface HelpEmailSignal {
  /** A reference code the email carries (from Copy report, or read off a screen). */
  code: string | null;
}

/** Null when the email is not about Halley being broken (it goes on as an editing request, as before). */
export function helpEmailSignal(subject: string, text: string): HelpEmailSignal | null {
  const head = `${subject}\n${text.slice(0, 4000)}`;
  const codeMatch = /HLP[\s-]?[2-9A-Y]{4}[\s-]?[2-9A-Y]{4}/i.exec(head);
  const code = codeMatch ? normalizeReferenceCode(codeMatch[0]) : null;
  if (code) return { code };
  const about = `${subject}\n${text.slice(0, 600)}`;
  if (/\bhalley\b/i.test(about) && BROKEN.test(about)) return { code: null };
  return null;
}
