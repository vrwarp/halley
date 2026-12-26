/**
 * Review-page heads-ups: informational notes about risky-looking changes. They never block
 * Publish; they make sure a person notices a changed Give link or code from another site.
 */

export interface HeadsUp {
  kind: 'giving_link' | 'external_code' | 'new_domain';
  message: string;
  file: string;
}

const GIVING = /(give|giving|donat|tithe|offering|paypal|stripe|venmo|pushpay|tithe\.ly|tithely|givelify|square\.link|cash\.app|zelle|planningcenteronline\.com\/giving|subsplash)/i;
const URL_RE = /https?:\/\/([a-z0-9.-]+\.[a-z]{2,})(?::\d+)?[^\s"'<>)]*/gi;

function domainOf(host: string): string {
  return host.toLowerCase().replace(/^www\./, '');
}

/** Computes heads-ups from unified diffs keyed by file path. */
export function computeHeadsUps(changes: Array<{ path: string; diff?: string }>, siteHosts: string[] = []): HeadsUp[] {
  const out: HeadsUp[] = [];
  const own = new Set(siteHosts.map(domainOf));
  const addedDomains = new Map<string, string>();
  const removedDomains = new Set<string>();
  for (const ch of changes) {
    const diff = ch.diff ?? '';
    const added: string[] = [];
    for (const line of diff.split('\n')) {
      if (line.startsWith('+++') || line.startsWith('---')) continue;
      if (line.startsWith('+')) added.push(line.slice(1));
      else if (line.startsWith('-')) for (const m of line.matchAll(URL_RE)) removedDomains.add(domainOf(m[1]!));
    }
    const text = added.join('\n');
    if (!text) continue;
    for (const m of text.matchAll(URL_RE)) {
      const url = m[0];
      const d = domainOf(m[1]!);
      if (GIVING.test(url)) out.push({ kind: 'giving_link', file: ch.path, message: `This changes a giving or payment link: ${url}` });
      if (!own.has(d) && !addedDomains.has(d)) addedDomains.set(d, ch.path);
    }
    if (/<script\b[^>]*\bsrc\s*=\s*["']?https?:/i.test(text) || /<iframe\b/i.test(text) || /<embed\b|<object\b/i.test(text)) {
      out.push({ kind: 'external_code', file: ch.path, message: 'This adds code or an embedded frame from another site.' });
    } else if (/\son[a-z]+\s*=\s*["']/i.test(text) || /javascript:/i.test(text)) {
      out.push({ kind: 'external_code', file: ch.path, message: 'This adds code that runs when visitors click or interact with the page.' });
    }
  }
  for (const [d, file] of addedDomains) {
    if (removedDomains.has(d)) continue;
    out.push({ kind: 'new_domain', file, message: `This adds a link to another site: ${d}` });
  }
  // One message per kind+text
  const seen = new Set<string>();
  return out.filter((h) => {
    const k = `${h.kind}:${h.message}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}
