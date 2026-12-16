/**
 * Telling someone when Halley can't: **Copy report** (plain words with the reference code) and a
 * pre-filled **Email …** (`mailto:`) with the code, what they were doing and the time (decision 51:
 * contacts are email only). Decision 70 cut the HLPD1 digest line and the admins' GitHub link.
 */
import { verdictLine, type HelpContact, type HelpDeviceKind, type HelpVerdict } from '@halley/shared';

export interface ReportFacts {
  code: string;
  /** Device time when it happened. */
  at: number;
  verdict: HelpVerdict;
  /** A situation id (`server_unreachable`). */
  situation: string;
  /** What they were doing, in plain words ("Posting the announcement"), or null. */
  doing: string | null;
  route: string | null;
  device: HelpDeviceKind;
}

/** "Mon 15 Dec, 09:14" in the phone's own time. */
export function whenLine(at: number): string {
  return new Date(at).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

/** The text Copy report puts on the clipboard (it stays in the church: words are fine here). */
export function reportText(f: ReportFacts): string {
  return [
    `Halley help report ${f.code}`,
    `When: ${whenLine(f.at)}`,
    ...(f.doing ? [`What I was doing: ${f.doing}`] : []),
    `What Help found: ${verdictLine(f.verdict)}`,
    `Device: ${f.device}`,
  ].join('\n');
}

/** The email to a contact: the code, what they were doing and the time (decision 51: email only). */
export function emailBody(f: ReportFacts): string {
  return `Halley isn't working for me. Code ${f.code}. ${f.doing ? `I was ${f.doing.charAt(0).toLowerCase()}${f.doing.slice(1)}. ` : ''}${whenLine(f.at)}.\n\n${reportText(f)}`;
}

/** `mailto:` link to a contact with the report (null when they have no email). */
export function mailtoHref(contact: HelpContact, f: ReportFacts): string | null {
  const to = (contact.email ?? '').trim();
  if (!/^[^\s@]+@[^\s@]+$/.test(to)) return null;
  return `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(`Halley help ${f.code}`)}&body=${encodeURIComponent(emailBody(f))}`;
}

/** The kind of device, from the user agent (as the recorder says it). */
export function deviceKind(ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''): HelpDeviceKind {
  if (/iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return 'tablet';
  if (/iPhone|Android|Mobile/i.test(ua)) return 'phone';
  if (ua) return 'desktop';
  return 'unknown';
}
