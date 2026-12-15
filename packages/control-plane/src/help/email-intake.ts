/**
 * Email covers the app (concept §7): an email that says Halley is broken becomes a help case, with
 * the server's snapshot from the time it came in. A Copy report or a QR digest pasted into an email
 * carries the device's reference code: the email joins that case, and the full case from the device
 * links up with it when the device's waiting tray is sent.
 */
import { normalizeReferenceCode, parseHelpDigest, type HelpDigest } from '@halley/shared';

/** Words that say Halley itself is in trouble (not a request to change the website). */
const BROKEN = /\b(broken|down|not working|isn'?t working|is not working|won'?t (?:load|open|work|start)|can'?t (?:get in|sign in|log in|load|open|reach)|cannot (?:sign in|log in|load|open|reach)|keeps? crashing|crash(?:ed|es)?|error page|blank (?:page|screen)|offline|stuck|bad gateway|502)\b/i;

export interface HelpEmailSignal {
  /** A reference code the email carries (from Copy report, the digest, or read off a screen). */
  code: string | null;
  digest: HelpDigest | null;
}

/** Null when the email is not about Halley being broken (it goes on as an editing request, as before). */
export function helpEmailSignal(subject: string, text: string): HelpEmailSignal | null {
  const head = `${subject}\n${text.slice(0, 4000)}`;
  const digest = parseHelpDigest(head);
  const codeMatch = /HLP[\s-]?[2-9A-Y]{4}[\s-]?[2-9A-Y]{4}/i.exec(head);
  const code = digest?.code ?? (codeMatch ? normalizeReferenceCode(codeMatch[0]) : null);
  if (digest || code) return { code, digest };
  const about = `${subject}\n${text.slice(0, 600)}`;
  if (/\bhalley\b/i.test(about) && BROKEN.test(about)) return { code: null, digest: null };
  return null;
}
