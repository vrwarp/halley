/**
 * Telling someone when Halley can't: **Copy report** (plain words plus the digest), a pre-filled
 * **Email …** (`mailto:`) with the reference code, what they were doing and the time (decision 51:
 * contacts are email only), and for admins and the developer a pre-filled GitHub
 * new-issue link carrying only the digest (it passes the same rule as the export gate: codes,
 * times, situations, verdicts, a route template and the kind of device; nothing typed, no names).
 */
import { encodeHelpDigest, verdictLine, type HelpContact, type HelpDigest, type HelpDigestDevice, type HelpVerdict } from '@halley/shared';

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
  device: HelpDigestDevice;
}

/** "Mon 15 Dec, 09:14" in the phone's own time. */
export function whenLine(at: number): string {
  return new Date(at).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
}

export function digestOf(f: ReportFacts): HelpDigest {
  return { code: f.code, at: f.at, situation: f.situation, verdict: f.verdict, route: f.route, device: f.device };
}

/** The text Copy report puts on the clipboard (it stays in the church: words are fine here). */
export function reportText(f: ReportFacts): string {
  return [
    `Halley help report ${f.code}`,
    `When: ${whenLine(f.at)}`,
    ...(f.doing ? [`What I was doing: ${f.doing}`] : []),
    `What Help found: ${verdictLine(f.verdict)}`,
    `Device: ${f.device}`,
    '',
    encodeHelpDigest(digestOf(f)),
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

/** For admins and the developer: a new GitHub issue carrying only the digest. */
export function githubIssueHref(repo: string, f: ReportFacts): string | null {
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) return null;
  const digest = encodeHelpDigest(digestOf(f));
  const title = `[help][most-broken] Halley unreachable (${f.code})`;
  const body = ['Filed by hand from the layer-2 help page while Halley was away.', '', '```', digest, '```', '', 'The full case arrives in Halley when the phone sends its waiting tray.'].join('\n');
  return `https://github.com/${repo}/issues/new?title=${encodeURIComponent(title)}&body=${encodeURIComponent(body)}&labels=${encodeURIComponent('help,help:most-broken,help:server-down')}`;
}

/** The kind of device, from the user agent (as the recorder says it). */
export function deviceKind(ua = typeof navigator !== 'undefined' ? navigator.userAgent : ''): HelpDigestDevice {
  if (/iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua))) return 'tablet';
  if (/iPhone|Android|Mobile/i.test(ua)) return 'phone';
  if (ua) return 'desktop';
  return 'unknown';
}
