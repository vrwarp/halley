/**
 * Rewrites root-relative addresses in the HTML and CSS the preview proxy serves to the draft's
 * keyed base (docs/support-plan.md, "The same-origin preview"): `<img src="/images/x.png">` in a
 * page under `/p/<draft>~<key>/` becomes `<img src="/p/<draft>~<key>/images/x.png">`, so it loads
 * without the Service Worker or a `Referer` (a sandboxed preview sends neither).
 *
 * When the site has its own Astro `base` (say `/church`), the preview is served at
 * `/p/<draft>~<key>/church/`, and a root-relative address is mapped the way the `Referer` routing
 * maps it: `/church/x.png` and `/x.png` both become `/p/<draft>~<key>/church/x.png`.
 *
 * Every rewrite only inserts the base in front of an address; nothing else in the response
 * changes. Left alone: absolute and protocol-relative addresses (`https://`, `//`), `data:`,
 * `#fragments`, `mailto:`, relative addresses, addresses already under a keyed base, and
 * JavaScript (`<script>` contents and event-handler attributes). Addresses a site builds in its
 * JavaScript at run time are not rewritten.
 *
 * It streams: text between tags passes straight through, and only the tag being read (up to
 * `MAX_TAG_CHARS`) or a few hundred characters of CSS are held back at a chunk boundary. A tag
 * longer than that (a huge inline `data:` image, say) passes through unrewritten. Text is handled
 * as latin1 (one character per byte), so every byte that is not rewritten comes out unchanged,
 * whatever the page's ASCII-compatible encoding, and a chunk boundary in the middle of a
 * multi-byte character does no harm.
 */
import { Transform, type TransformCallback } from 'node:stream';

/** The longest tag held whole to rewrite its attributes; longer ones pass through as they are. */
export const MAX_TAG_CHARS = 64 * 1024;

/**
 * A root-relative address starts here: a single `/`, not `//`, and not already a keyed preview
 * address (`/p/<draft>~<key>…`, this draft's or another's). A site's own `/p/…` pages are rewritten.
 */
const ROOT_RELATIVE_AHEAD = String.raw`\/(?!\/|\\|p\/[^\/~\s"'()<>]{0,128}~)`;
const ROOT_RELATIVE_RE = new RegExp(`^${ROOT_RELATIVE_AHEAD}`);

/** An optional quote before a CSS address: a real one, or an HTML-escaped one inside `style=""`. */
const CSS_QUOTE = String.raw`(?:["']|&quot;|&#0*34;|&#x0*22;|&#0*39;|&#x0*27;|&apos;)`;

/** `url(` and `@import "`, each followed by a root-relative address (capture 1 is kept as is). */
const CSS_ADDRESS_RE = new RegExp(
  String.raw`(url\(\s{0,64}${CSS_QUOTE}?|@import\s{0,64}${CSS_QUOTE})(?=${ROOT_RELATIVE_AHEAD})`,
  'gi',
);

/** More than the longest text `CSS_ADDRESS_RE` (with its look-ahead) can need to decide a match. */
const CSS_MATCH_CHARS = 512;

/**
 * Where a draft's preview lives: `keyed` is `/p/<draft>~<key>`, and `site` the site's own Astro
 * `base` (`/` for most sites, or e.g. `/church`). Astro serves the preview at `keyed + site`.
 */
export interface PreviewRebase {
  keyed: string;
  site: string;
}

/** A base given as a string is the keyed base of a site whose own base is `/`. */
export type RebaseInput = string | PreviewRebase;

function normalize(base: RebaseInput): { keyed: string; site: string } {
  const b = typeof base === 'string' ? { keyed: base, site: '/' } : base;
  const site = b.site.replace(/^\/+|\/+$/g, '');
  return { keyed: b.keyed.replace(/\/+$/, ''), site: site ? `/${site}` : '' };
}

/**
 * What to put in front of the root-relative address `path`: the keyed base, plus the site's own
 * base when `path` does not already start with it. The same mapping as the `Referer` routing, so
 * `/images/x.png` and `/church/images/x.png` both reach the site's `public/images/x.png`.
 */
function prefixFor(path: string, base: { keyed: string; site: string }): string {
  const { keyed, site } = base;
  if (!site || !path.startsWith(site)) return keyed + site;
  const next = path.charAt(site.length);
  return next === '' || /[\/?#"'()\s&;]/.test(next) ? keyed : keyed + site;
}

/** `value` with the preview base put in front of it when it is a root-relative address (leading spaces kept). */
export function rewriteRootRelativeUrl(value: string, base: RebaseInput): string {
  const lead = value.length - value.trimStart().length;
  const rest = value.slice(lead);
  return ROOT_RELATIVE_RE.test(rest) ? `${value.slice(0, lead)}${prefixFor(rest, normalize(base))}${rest}` : value;
}

/** `Location` on a redirect: a root-relative address gets the preview base. */
export function rewriteLocationHeader(location: string, base: RebaseInput): string {
  return rewriteRootRelativeUrl(location, base);
}

/** CSS text (a whole stylesheet, a `<style>` block or a `style=""` value) with its addresses rewritten. */
export function rewriteCss(css: string, base: RebaseInput): string {
  const b = normalize(base);
  return css.replace(CSS_ADDRESS_RE, (m: string, lead: string, offset: number) => {
    const at = offset + m.length;
    return `${lead}${prefixFor(css.slice(at, at + b.site.length + 1), b)}`;
  });
}

/** Each candidate address of a `srcset` (`/a.png 1x, /b.png 2x`). */
export function rewriteSrcset(value: string, base: RebaseInput): string {
  const b = normalize(base);
  let out = '';
  let i = 0;
  while (i < value.length) {
    // Spaces and commas before a candidate
    const sep = /^[\s,]*/.exec(value.slice(i))![0];
    out += sep;
    i += sep.length;
    if (i >= value.length) break;
    // The address runs to the next space (a trailing comma ends the candidate too)
    const url = /^\S*/.exec(value.slice(i))![0];
    if (ROOT_RELATIVE_RE.test(url)) out += prefixFor(url, b);
    out += url;
    i += url.length;
    if (url.endsWith(',')) continue;
    // Descriptors up to the next comma, not inside parentheses
    let depth = 0;
    let j = i;
    for (; j < value.length; j++) {
      const ch = value[j];
      if (ch === '(') depth++;
      else if (ch === ')') depth = Math.max(0, depth - 1);
      else if (ch === ',' && depth === 0) break;
    }
    out += value.slice(i, j);
    i = j;
  }
  return out;
}

/** `content` of `<meta http-equiv="refresh">`: `5; url=/next`. */
export function rewriteMetaRefresh(value: string, base: RebaseInput): string {
  const m = /^(\s*[\d.]*\s*[;,]?\s*(?:url\s*=\s*)?(?:["']|&quot;|&#0*39;)?)(.*)$/is.exec(value);
  if (!m || !m[2] || !/[;,]|url\s*=/i.test(m[1]!)) return value;
  return `${m[1]}${rewriteRootRelativeUrl(m[2], base)}`;
}

const URL_ATTRIBUTES = new Set(['src', 'href', 'action', 'formaction', 'poster', 'background']);
const SRCSET_ATTRIBUTES = new Set(['srcset', 'imagesrcset']);

/** One attribute: name, then `=` and a double-quoted, single-quoted or bare value (or no value). */
const ATTRIBUTE_RE = /([^\s"'>\/=]+)(?:(\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;

/** A start tag (`<img …>`, the whole tag) with its addresses rewritten. */
export function rewriteStartTag(tag: string, base: RebaseInput): string {
  const nameMatch = /^<([a-zA-Z][^\s\/>]*)/.exec(tag);
  if (!nameMatch) return tag;
  const tagName = nameMatch[1]!.toLowerCase();
  const head = nameMatch[0];
  const body = tag.slice(head.length);

  // meta's content is an address only on a refresh
  let isRefresh = false;
  if (tagName === 'meta') {
    for (const m of body.matchAll(ATTRIBUTE_RE)) {
      if (m[1]!.toLowerCase() === 'http-equiv' && (m[3] ?? m[4] ?? m[5] ?? '').trim().toLowerCase() === 'refresh') {
        isRefresh = true;
      }
    }
  }

  const rewritten = body.replace(
    ATTRIBUTE_RE,
    (whole, rawName: string, eq: string | undefined, dq?: string, sq?: string, bare?: string) => {
      if (eq === undefined) return whole;
      const value = dq ?? sq ?? bare ?? '';
      const name = rawName.toLowerCase();
      let next = value;
      if (URL_ATTRIBUTES.has(name) || (name === 'data' && tagName === 'object')) {
        next = rewriteRootRelativeUrl(value, base);
      } else if (SRCSET_ATTRIBUTES.has(name)) {
        next = rewriteSrcset(value, base);
      } else if (name === 'style') {
        next = rewriteCss(value, base);
      } else if (name === 'content' && isRefresh) {
        next = rewriteMetaRefresh(value, base);
      }
      if (next === value) return whole;
      const quoted = dq !== undefined ? `"${next}"` : sq !== undefined ? `'${next}'` : next;
      return `${rawName}${eq}${quoted}`;
    },
  );
  return head + rewritten;
}

/** Streams CSS text: holds back only enough at the end to finish a match at a chunk boundary. */
export class CssRewriter {
  private carry = '';
  private readonly base: { keyed: string; site: string };
  private readonly carryChars: number;
  constructor(base: RebaseInput) {
    this.base = normalize(base);
    this.carryChars = CSS_MATCH_CHARS + this.base.site.length;
  }

  push(text: string): string {
    const buf = this.carry + text;
    if (buf.length <= this.carryChars) {
      this.carry = buf;
      return '';
    }
    let cut = buf.length - this.carryChars;
    let out = '';
    let last = 0;
    CSS_ADDRESS_RE.lastIndex = 0;
    for (let m = CSS_ADDRESS_RE.exec(buf); m; m = CSS_ADDRESS_RE.exec(buf)) {
      if (m.index >= cut) break;
      const end = m.index + m[0].length;
      out += buf.slice(last, end) + prefixFor(buf.slice(end, end + this.base.site.length + 1), this.base);
      last = end;
      if (end > cut) cut = end;
    }
    CSS_ADDRESS_RE.lastIndex = 0;
    out += buf.slice(last, cut);
    this.carry = buf.slice(cut);
    return out;
  }

  end(): string {
    const out = rewriteCss(this.carry, this.base);
    this.carry = '';
    return out;
  }
}

/** Elements whose contents are not markup: passed through untouched (`style` is rewritten as CSS). */
const RAW_TEXT_ELEMENTS = new Set(['script', 'style', 'textarea', 'title', 'xmp', 'noembed', 'noframes']);

type HtmlMode = 'text' | 'tag' | 'tag-overflow' | 'comment' | 'markup' | 'raw';

/** Streams HTML: rewrites start tags, `<style>` blocks as CSS, and leaves everything else as it is. */
export class HtmlRewriter {
  private buf = '';
  private mode: HtmlMode = 'text';
  /** In `tag`/`tag-overflow`: how far the current tag has been scanned, and the open quote. */
  private scanPos = 1;
  private quote: string | null = null;
  private tagName = '';
  /** In `raw`: the element whose end tag ends it, and the CSS rewriter when it is `<style>`. */
  private rawName = '';
  private css: CssRewriter | null = null;
  /** Tags too long to rewrite (passed through as they are). */
  overflowedTags = 0;

  constructor(private readonly base: RebaseInput) {}

  push(text: string): string {
    this.buf += text;
    return this.run(false);
  }

  end(): string {
    return this.run(true);
  }

  private run(final: boolean): string {
    let out = '';
    for (;;) {
      const buf = this.buf;
      if (buf.length === 0) return out;
      switch (this.mode) {
        case 'text': {
          const lt = buf.indexOf('<');
          if (lt < 0) {
            this.buf = '';
            return out + buf;
          }
          out += buf.slice(0, lt);
          const rest = buf.slice(lt);
          if (rest.length < 4 && !final && '<!--'.startsWith(rest)) {
            this.buf = rest;
            return out;
          }
          if (rest.startsWith('<!--')) {
            out += '<!--';
            this.buf = rest.slice(4);
            this.mode = 'comment';
          } else if (/^<[!?\/]/.test(rest)) {
            this.buf = rest;
            this.mode = 'markup';
          } else if (/^<[a-zA-Z]/.test(rest)) {
            this.buf = rest;
            this.mode = 'tag';
            this.scanPos = 1;
            this.quote = null;
            this.tagName = '';
          } else {
            out += '<';
            this.buf = rest.slice(1);
          }
          break;
        }
        case 'comment': {
          const close = buf.indexOf('-->');
          if (close < 0) {
            const keep = final ? 0 : Math.min(2, buf.length);
            out += buf.slice(0, buf.length - keep);
            this.buf = buf.slice(buf.length - keep);
            return out;
          }
          out += buf.slice(0, close + 3);
          this.buf = buf.slice(close + 3);
          this.mode = 'text';
          break;
        }
        case 'markup': {
          // End tags, doctype, `<!…>` and `<?…>`: passed through to the next `>`
          const close = buf.indexOf('>');
          if (close < 0) {
            this.buf = '';
            return out + buf;
          }
          out += buf.slice(0, close + 1);
          this.buf = buf.slice(close + 1);
          this.mode = 'text';
          break;
        }
        case 'tag':
        case 'tag-overflow': {
          if (!this.tagName) {
            const name = /^<?([a-zA-Z][^\s\/>]*)[\s\/>]/.exec(buf);
            if (name) this.tagName = name[1]!.toLowerCase();
          }
          const close = this.scanTag(buf);
          if (close < 0) {
            if (this.mode === 'tag-overflow' || final || buf.length > MAX_TAG_CHARS) {
              if (this.mode === 'tag') this.overflowedTags++;
              this.mode = 'tag-overflow';
              this.scanPos = 0;
              this.buf = '';
              return out + buf;
            }
            return out;
          }
          const tag = buf.slice(0, close + 1);
          out += this.mode === 'tag' ? rewriteStartTag(tag, this.base) : tag;
          this.buf = buf.slice(close + 1);
          const selfClosing = /\/\s*>$/.test(tag) && this.mode === 'tag';
          if (RAW_TEXT_ELEMENTS.has(this.tagName) && !selfClosing) {
            this.mode = 'raw';
            this.rawName = this.tagName;
            this.css = this.tagName === 'style' ? new CssRewriter(this.base) : null;
          } else {
            this.mode = 'text';
          }
          break;
        }
        case 'raw': {
          const endTag = `</${this.rawName}`;
          const close = buf.toLowerCase().indexOf(endTag);
          if (close < 0) {
            const keep = final ? 0 : Math.min(endTag.length, buf.length);
            const body = buf.slice(0, buf.length - keep);
            this.buf = buf.slice(buf.length - keep);
            out += this.css ? (final ? this.css.push(body) + this.css.end() : this.css.push(body)) : body;
            return out;
          }
          const body = buf.slice(0, close);
          out += this.css ? this.css.push(body) + this.css.end() : body;
          this.css = null;
          this.buf = buf.slice(close);
          this.mode = 'markup';
          break;
        }
      }
    }
  }

  /** The index of the `>` that ends the tag in `buf` (outside quotes), or -1, keeping scan state. */
  private scanTag(buf: string): number {
    let i = this.scanPos;
    let quote = this.quote;
    for (; i < buf.length; i++) {
      const ch = buf[i];
      if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        // A quote opens a value only after `=` (`<a title=x'y>` has none)
        if (/=\s*$/.test(buf.slice(Math.max(0, i - 64), i))) quote = ch;
      } else if (ch === '>') {
        this.scanPos = 1;
        this.quote = null;
        return i;
      }
    }
    this.scanPos = i;
    this.quote = quote;
    return -1;
  }
}

export type RewriteKind = 'html' | 'css';

/**
 * What to rewrite in a response with this `Content-Type`, or null to pass it through: HTML and CSS
 * in an ASCII-compatible encoding (UTF-16 is passed through).
 */
export function rewriteKindFor(contentType: string | undefined | null): RewriteKind | null {
  if (!contentType) return null;
  const ct = contentType.toLowerCase();
  const charset = /charset\s*=\s*"?([^";\s]+)/.exec(ct)?.[1];
  if (charset && /^utf-?16|^ucs-?2|^utf-?32/.test(charset)) return null;
  const type = ct.split(';')[0]!.trim();
  if (type === 'text/html') return 'html';
  if (type === 'text/css') return 'css';
  return null;
}

/** A stream that rewrites HTML or CSS bytes on their way to the browser. */
export function createRewriteStream(kind: RewriteKind, base: RebaseInput, onEnd?: (overflowedTags: number) => void): Transform {
  const html = kind === 'html' ? new HtmlRewriter(base) : null;
  const css = kind === 'css' ? new CssRewriter(base) : null;
  const encode = (s: string) => Buffer.from(s, 'latin1');
  return new Transform({
    transform(chunk: Buffer, _enc, cb: TransformCallback) {
      const text = Buffer.isBuffer(chunk) ? chunk.toString('latin1') : String(chunk);
      const out = html ? html.push(text) : css!.push(text);
      cb(null, out.length ? encode(out) : undefined);
    },
    flush(cb: TransformCallback) {
      const out = html ? html.end() : css!.end();
      onEnd?.(html?.overflowedTags ?? 0);
      cb(null, out.length ? encode(out) : undefined);
    },
  });
}
