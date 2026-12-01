/**
 * Splits an email's text into the sender's own words ("request") and the earlier messages quoted
 * or forwarded beneath it. Halley passes the whole email to the agent, but labels each part so the
 * email skill can tell the agent which words are the request and which are other people's content.
 */

import { allQuoted, tidyEmailText, unquote } from '@halley/shared';

export { tidyEmailText };

export interface EarlierMessage {
  kind: 'quoted' | 'forwarded';
  /** The attribution line or header block ("On Tue, Jen wrote:" / "From: Jen <...>"), if found. */
  attribution: string;
  text: string;
}

export interface SplitBody {
  request: string;
  signature: string;
  earlier: EarlierMessage[];
}

const FORWARD_MARKERS = [
  /^-{2,}\s*Forwarded message\s*-{2,}\s*$/i,
  /^Begin forwarded message:\s*$/i,
  /^-{2,}\s*Original Message\s*-{2,}\s*$/i,
  /^_{10,}\s*$/,
];

const ATTRIBUTION = /^(On\b.{0,200}\bwrote:|Le\b.{0,200}\ba écrit\s?:|Am\b.{0,200}\bschrieb\b.{0,80}:)\s*$/i;

function isHeaderBlockStart(lines: string[], i: number): boolean {
  if (!/^\*?From:\*?\s+\S/i.test(lines[i] ?? '')) return false;
  let hits = 0;
  for (let j = i + 1; j < Math.min(lines.length, i + 6); j++) {
    if (/^\*?(Sent|Date|To|Subject|Cc):\*?\s/i.test(lines[j] ?? '')) hits++;
  }
  return hits >= 2;
}

function trimBlock(s: string): string {
  return s.replace(/^\s*\n/, '').replace(/\s+$/, '');
}

/** Gmail wraps a long "On … <address> wrote:" line inside the angle brackets. */
function normalizeAttribution(a: string): string {
  return a.replace(/<\s+/g, '<').replace(/\s+>/g, '>').replace(/\s{2,}/g, ' ').trim();
}

export function splitEmailBody(text: string, opts: { subject?: string } = {}): SplitBody {
  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const isForwardSubject = /^\s*(fwd?|fw)\s*:/i.test(opts.subject ?? '');
  let cut = lines.length;
  let kind: EarlierMessage['kind'] = 'quoted';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!.trim();
    if (FORWARD_MARKERS.some((re) => re.test(line))) {
      cut = i;
      kind = /original message|^_{10,}/i.test(line) && !isForwardSubject ? 'quoted' : 'forwarded';
      break;
    }
    if (ATTRIBUTION.test(line) || (i + 1 < lines.length && ATTRIBUTION.test(`${line} ${lines[i + 1]!.trim()}`) && /^On\b/i.test(line))) {
      cut = i;
      kind = 'quoted';
      break;
    }
    if (isHeaderBlockStart(lines, i)) {
      cut = i;
      kind = isForwardSubject ? 'forwarded' : 'quoted';
      break;
    }
    if (/^>/.test(lines[i]!) && allQuoted(lines, i)) {
      cut = i;
      kind = 'quoted';
      break;
    }
  }

  const own = lines.slice(0, cut);
  const rest = lines.slice(cut);
  // Signature: the last "-- " delimiter, or a short mobile sign-off at the end
  let sigStart = -1;
  for (let i = own.length - 1; i >= 0; i--) {
    if (/^--\s?$/.test(own[i]!)) {
      sigStart = i;
      break;
    }
  }
  if (sigStart < 0) {
    for (let i = own.length - 1; i >= Math.max(0, own.length - 3); i--) {
      if (/^(Sent from my \w+|Get Outlook for \w+)/i.test(own[i]!.trim())) {
        sigStart = i;
        break;
      }
    }
  }
  const request = tidyEmailText(trimBlock((sigStart >= 0 ? own.slice(0, sigStart) : own).join('\n')));
  const signature = sigStart >= 0 ? trimBlock(own.slice(sigStart).join('\n')) : '';

  const earlier: EarlierMessage[] = [];
  if (rest.length > 0) {
    const first = rest[0]!.trim();
    let attribution = '';
    let bodyLines = rest;
    if (FORWARD_MARKERS.some((re) => re.test(first))) {
      bodyLines = rest.slice(1);
      // Apple Mail leaves a blank line between "Begin forwarded message:" and the headers
      while (bodyLines.length && !bodyLines[0]!.trim()) bodyLines = bodyLines.slice(1);
    }
    if (ATTRIBUTION.test(bodyLines[0]?.trim() ?? '')) {
      attribution = normalizeAttribution(bodyLines[0]!);
      bodyLines = bodyLines.slice(1);
    } else if (/^On\b/i.test(bodyLines[0]?.trim() ?? '') && ATTRIBUTION.test(`${bodyLines[0]!.trim()} ${bodyLines[1]?.trim() ?? ''}`)) {
      attribution = normalizeAttribution(`${bodyLines[0]!} ${bodyLines[1]!}`);
      bodyLines = bodyLines.slice(2);
    } else {
      const headerEnd = bodyLines.findIndex((l, idx) => idx > 0 && l.trim() === '');
      if (bodyLines.length > 0 && /^\*?From:/i.test(bodyLines[0]!.trim())) {
        const end = headerEnd > 0 ? headerEnd : Math.min(bodyLines.length, 5);
        attribution = bodyLines.slice(0, end).map((l) => l.trim()).join(' · ');
        bodyLines = bodyLines.slice(end);
      }
    }
    const quotedStyle = allQuoted(bodyLines);
    const body = trimBlock(quotedStyle ? unquote(bodyLines) : bodyLines.join('\n'));
    if (body || attribution) earlier.push({ kind, attribution, text: body });
  }
  return { request, signature, earlier };
}
