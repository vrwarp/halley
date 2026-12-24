/**
 * classify(): the only gate between the internet and agent runs. Fails closed.
 *
 * - Mail from one of the church's own domains must prove it was sent by a signed-in user of OUR
 *   Microsoft 365 tenant (Exchange's internal-auth headers + our tenant id). It can never pass via
 *   DMARC, because every service authorised to send as the church (Mailchimp, a donation tool,
 *   Direct Send) can produce a passing DMARC result for any church address.
 * - Mail from other domains must pass the TOPMOST Authentication-Results header (the one Exchange
 *   Online Protection added on arrival): dmarc=pass aligned with From, and compauth=pass (1xx).
 *   Headers further down were written by whoever sent the message and are ignored.
 */
import type { ParsedMail } from './mime.js';

export interface ClassifyConfig {
  /** The shared mailbox address (mail from it is Halley talking to itself). */
  mailbox: string;
  /** The church's own (accepted) domains; mail claiming these must pass the internal path. */
  internalDomains: string[];
  /** Microsoft 365 tenant id (GUID) used to check X-MS-Exchange-CrossTenant-Id. */
  tenantId: string;
}

export interface UserMatch {
  userId: string;
  via: 'primary' | 'alias';
}

export type Verdict =
  | { kind: 'drop'; reason: string; trace: string[] }
  | { kind: 'user'; userId: string; via: 'primary' | 'alias'; trace: string[] }
  | { kind: 'unknown'; authenticated: boolean; trace: string[] }
  | { kind: 'spoof'; claimedUserId: string | null; claimedAddress: string; trace: string[] };

export interface ClassifyDeps {
  /** Looks up a Halley user by primary email or CONFIRMED alias. */
  findUser: (address: string) => UserMatch | null;
}

function domainOf(address: string): string {
  return address.split('@')[1]?.toLowerCase() ?? '';
}

/** Parses `key=value` results from an Authentication-Results value. */
export function parseAuthResults(value: string): { dmarc: string | null; headerFrom: string | null; compauth: string | null; compauthReason: string | null } {
  const lower = value.toLowerCase();
  const dmarc = /\bdmarc=([a-z]+)/.exec(lower)?.[1] ?? null;
  const dmarcSection = /\bdmarc=[^;]*/.exec(lower)?.[0] ?? '';
  const headerFrom = /header\.from=([a-z0-9.-]+)/.exec(dmarcSection)?.[1] ?? null;
  const compauth = /\bcompauth=([a-z]+)/.exec(lower)?.[1] ?? null;
  const compauthReason = /\bcompauth=[a-z]+\s+reason=(\d+)/.exec(lower)?.[1] ?? null;
  return { dmarc, headerFrom, compauth, compauthReason };
}

/** One value (`name=value`) of a method's result in an Authentication-Results header, e.g. dkim=pass … header.d=x. */
function passedFor(topmost: string, method: 'dkim' | 'spf', property: 'header.d' | 'smtp.mailfrom', domain: string): boolean {
  return topmost
    .toLowerCase()
    .split(';')
    .some((part) => {
      if (!new RegExp(`(^|\\s)${method}=pass\\b`).test(part)) return false;
      const value = new RegExp(`(^|\\s)${property.replace('.', '\\.')}=([^\\s;]+)`).exec(part)?.[2] ?? '';
      return (value.split('@').pop() ?? '') === domain;
    });
}

/**
 * True when a message really came through the mailing list `address` (Google Groups): the list service
 * itself is authenticated in the topmost Authentication-Results, and the headers it sets name exactly
 * this list. Who may post there is up to the list's own settings; Halley trusts the list, not the
 * sender: a list that adds a footer breaks the sender's own signature.
 */
export function cameThroughList(mail: ParsedMail, address: string): boolean {
  const [local, domain] = address.trim().toLowerCase().split('@');
  if (!local || !domain) return false;
  const ids = mail.headerAll('list-id');
  if (ids.length !== 1) return false;
  const id = (/<([^<>]+)>\s*$/.exec(ids[0]!.trim())?.[1] ?? ids[0]!).trim().toLowerCase();
  if (id !== `${local}.${domain}`) return false;
  if (mail.sender && mail.sender.address !== `${local}@${domain}`) return false;
  const topmost = mail.headerAll('authentication-results')[0] ?? '';
  return passedFor(topmost, 'dkim', 'header.d', domain) || passedFor(topmost, 'spf', 'smtp.mailfrom', domain);
}

/**
 * Whether Microsoft vouches for the From address of a list post: it passed by itself (reason 100), or
 * the list's signed record of the original check was accepted (ARC, reason 130).
 */
export function listSenderVerified(mail: ParsedMail): boolean {
  const ar = parseAuthResults(mail.headerAll('authentication-results')[0] ?? '');
  return ar.compauth === 'pass' && Boolean(ar.compauthReason?.startsWith('1'));
}

/** `viaList`: the message came through a list Halley watches, so being list mail is fine. */
export function isAutomated(mail: ParsedMail, cfg: Pick<ClassifyConfig, 'mailbox'>, viaList = false): string | null {
  const from = mail.from?.address ?? '';
  if (!from) return 'no From address';
  if (from === cfg.mailbox.toLowerCase()) return 'sent by Halley itself';
  if (/^(mailer-daemon|postmaster|no-?reply|noreply)@/i.test(from)) return `automated sender ${from}`;
  const autoSubmitted = (mail.header('auto-submitted') ?? '').trim().toLowerCase();
  if (autoSubmitted && autoSubmitted !== 'no') return `Auto-Submitted: ${autoSubmitted}`;
  const precedence = (mail.header('precedence') ?? '').trim().toLowerCase();
  if (['bulk', 'list', 'junk', 'auto_reply'].includes(precedence) && !(viaList && precedence === 'list')) return `Precedence: ${precedence}`;
  if (!viaList && (mail.header('list-id') || mail.header('list-unsubscribe'))) return 'mailing-list message';
  const returnPath = (mail.header('return-path') ?? '').trim();
  if (returnPath === '<>') return 'bounce (empty Return-Path)';
  const ct = (mail.header('content-type') ?? '').toLowerCase();
  if (ct.startsWith('multipart/report')) return 'delivery report';
  if (mail.header('x-ms-exchange-generated-message-source') || mail.header('x-auto-response-suppress')?.toLowerCase() === 'all') {
    return 'generated by Exchange';
  }
  if (/^(automatic reply|auto(matic)?[- ]?reply|out of office)\s*:/i.test(mail.subject)) return 'auto-reply subject';
  return null;
}

export function classify(mail: ParsedMail, cfg: ClassifyConfig, deps: ClassifyDeps): Verdict {
  const trace: string[] = [];
  const automated = isAutomated(mail, cfg);
  if (automated) {
    trace.push(`dropped: ${automated}`);
    return { kind: 'drop', reason: automated, trace };
  }
  const from = mail.from!.address;
  const fromDomain = domainOf(from);
  const internal = cfg.internalDomains.map((d) => d.toLowerCase()).includes(fromDomain);
  const match = deps.findUser(from);

  if (internal) {
    const authAs = (mail.header('x-ms-exchange-organization-authas') ?? '').trim().toLowerCase();
    const tenant = (mail.header('x-ms-exchange-crosstenant-id') ?? '').trim().toLowerCase();
    const sender = mail.sender?.address ?? null;
    const okAuth = authAs === 'internal';
    const okTenant = Boolean(cfg.tenantId) && tenant === cfg.tenantId.trim().toLowerCase();
    const okSender = !sender || sender === from;
    trace.push(
      `internal path: AuthAs=${authAs || 'missing'} ${okAuth ? '✓' : '✗'}, tenant ${okTenant ? '✓' : '✗'}, From=Sender ${okSender ? '✓' : '✗'}`,
    );
    if (!(okAuth && okTenant && okSender)) {
      trace.push(`spoof: claimed ${from}`);
      return { kind: 'spoof', claimedUserId: match?.userId ?? null, claimedAddress: from, trace };
    }
    if (!match) {
      trace.push(`unknown: ${from} is not a Halley user`);
      return { kind: 'unknown', authenticated: true, trace };
    }
    trace.push(`user via ${match.via} ✓`);
    return { kind: 'user', userId: match.userId, via: match.via, trace };
  }

  const topmost = mail.headerAll('authentication-results')[0] ?? '';
  const ar = parseAuthResults(topmost);
  const dmarcOk = ar.dmarc === 'pass' && ar.headerFrom === fromDomain;
  const compOk = ar.compauth === 'pass' && (ar.compauthReason === null || ar.compauthReason.startsWith('1'));
  trace.push(
    `external path: dmarc=${ar.dmarc ?? 'missing'}${ar.headerFrom ? ` (${ar.headerFrom})` : ''} ${dmarcOk ? '✓' : '✗'}, compauth=${ar.compauth ?? 'missing'}${ar.compauthReason ? ` ${ar.compauthReason}` : ''} ${compOk ? '✓' : '✗'}`,
  );
  const authenticated = dmarcOk && compOk;
  if (!authenticated) {
    if (match) {
      trace.push(`spoof: claimed Halley user address ${from}`);
      return { kind: 'spoof', claimedUserId: match.userId, claimedAddress: from, trace };
    }
    trace.push('unknown, unauthenticated');
    return { kind: 'unknown', authenticated: false, trace };
  }
  if (!match) {
    trace.push(`unknown: ${from} is not a Halley user or confirmed alias`);
    return { kind: 'unknown', authenticated: true, trace };
  }
  trace.push(`user via ${match.via} ✓`);
  return { kind: 'user', userId: match.userId, via: match.via, trace };
}
