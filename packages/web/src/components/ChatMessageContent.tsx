import { cleanEmailForDisplay, friendlyElementKind, splitReplyMarks } from '@halley/shared';
import { ArrowUpRight, ExternalLink } from 'lucide-react';
import React, { memo } from 'react';

const IGNORED_PATH_PREFIXES = ['/images/', '/api/', '/p/', '/src/', '/public/', '/node_modules/', '/internal/', '/ws/'];
const FILE_EXT_RE = /\.(?:astro|tsx?|jsx?|mjs|cjs|json|css|scss|html|md|mdx|webp|png|jpe?g|gif|svg|pdf|yml|yaml|sh|lock|txt)$/i;

function isNavigableSiteRoute(raw: string, knownRoutes?: Set<string>): boolean {
  if (!raw.startsWith('/') || raw.startsWith('//')) return false;
  const clean = raw.split(/[?#]/)[0] || '/';
  if (knownRoutes?.has(clean)) return true;
  if (clean === '/') return false; // only link bare `/` if explicitly in knownRoutes or markdown link
  if (IGNORED_PATH_PREFIXES.some((p) => clean.startsWith(p))) return false;
  if (FILE_EXT_RE.test(clean)) return false;
  return /^\/[a-z0-9][a-z0-9/_-]*$/i.test(clean);
}

interface InlineProps {
  text: string;
  /** Without it (no preview to open), links to pages of the site show as plain text. */
  onNavigateRoute?: (route: string) => void;
  knownRoutes?: Set<string>;
  astroBase?: string;
}

function extractPreviewRouteFromUrl(rawUrl: string, astroBase?: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const normalizedBase = astroBase && astroBase !== '/' ? astroBase.replace(/\/$/, '') : '';
    if (normalizedBase && (parsed.pathname === normalizedBase || parsed.pathname.startsWith(normalizedBase + '/'))) {
      return parsed.pathname.slice(normalizedBase.length) || '/';
    }
  } catch (err) {
    // Expected for relative / malformed URLs (new URL throws TypeError): not a preview link.
    if (!(err instanceof TypeError)) throw err;
  }
  return null;
}

function renderInline({ text, onNavigateRoute, knownRoutes, astroBase }: InlineProps): React.ReactNode[] {
  // Matches: [label](href) | `code` | **bold** | *italic* | bare https:// URL | bare /route
  const tokenRe =
    /\[([^\]]+)\]\(([^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|\*([^*\n]+)\*|(https?:\/\/[^\s)<>]+)|(?<![a-zA-Z0-9:/._-])(\/[a-zA-Z0-9][a-zA-Z0-9/_-]*)/g;

  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let key = 0;

  while ((match = tokenRe.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }

    const [full, linkLabel, linkHref, codeText, boldText, italicText, bareUrl, bareRoute] = match;

    if (linkLabel && linkHref) {
      const previewFromExternal = /^https?:\/\//i.test(linkHref)
        ? extractPreviewRouteFromUrl(linkHref, astroBase)
        : null;
      if (!onNavigateRoute && linkHref.startsWith('/')) {
        nodes.push(linkLabel);
      } else if (onNavigateRoute && (linkHref.startsWith('/') || previewFromExternal)) {
        const cleanRoute = previewFromExternal ?? (linkHref.split(/[?#]/)[0] || '/');
        nodes.push(
          <button
            key={key++}
            type="button"
            onClick={() => onNavigateRoute(cleanRoute)}
            title={`Open ${cleanRoute} in preview`}
            className="inline-flex items-center gap-0.5 rounded bg-amber-50 px-1.5 py-0.5 font-medium text-amber-800 underline decoration-amber-400/70 underline-offset-2 transition hover:bg-amber-100 hover:text-amber-950"
          >
            <span>{linkLabel}</span>
            <ArrowUpRight className="h-3 w-3 shrink-0" />
          </button>,
        );
      } else if (/^https?:\/\//i.test(linkHref)) {
        nodes.push(
          <a
            key={key++}
            href={linkHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-0.5 font-medium text-amber-800 underline decoration-amber-400/70 underline-offset-2 hover:text-amber-950"
          >
            <span>{linkLabel}</span>
            <ExternalLink className="h-3 w-3 shrink-0" />
          </a>,
        );
      } else {
        nodes.push(full);
      }
    } else if (codeText !== undefined) {
      const trimmed = codeText.trim();
      if (onNavigateRoute && isNavigableSiteRoute(trimmed, knownRoutes)) {
        const cleanRoute = trimmed.split(/[?#]/)[0] || '/';
        nodes.push(
          <button
            key={key++}
            type="button"
            onClick={() => onNavigateRoute(cleanRoute)}
            title={`Open ${cleanRoute} in preview`}
            className="inline-flex items-center gap-0.5 rounded bg-amber-50 px-1.5 py-0.5 font-mono text-xs font-medium text-amber-800 transition hover:bg-amber-100 hover:text-amber-950"
          >
            <span>{cleanRoute}</span>
            <ArrowUpRight className="h-3 w-3 shrink-0" />
          </button>,
        );
      } else {
        nodes.push(
          <code
            key={key++}
            className="rounded bg-stone-100 px-1 py-0.5 font-mono text-[12px] text-stone-800"
          >
            {codeText}
          </code>,
        );
      }
    } else if (boldText !== undefined) {
      nodes.push(
        <strong key={key++} className="font-semibold text-stone-900">
          {renderInline({ text: boldText, onNavigateRoute, knownRoutes, astroBase })}
        </strong>,
      );
    } else if (italicText !== undefined) {
      nodes.push(
        <em key={key++} className="italic">
          {italicText}
        </em>,
      );
    } else if (bareUrl !== undefined) {
      const cleanUrl = bareUrl.replace(/[.,;:!?]+$/, '');
      const trailing = bareUrl.slice(cleanUrl.length);
      const previewRoute = extractPreviewRouteFromUrl(cleanUrl, astroBase);
      if (previewRoute && onNavigateRoute) {
        nodes.push(
          <button
            key={key++}
            type="button"
            onClick={() => onNavigateRoute(previewRoute)}
            title={`Open ${previewRoute} in preview`}
            className="inline-flex items-center gap-0.5 rounded bg-amber-50 px-1.5 py-0.5 font-mono text-xs font-medium text-amber-800 transition hover:bg-amber-100 hover:text-amber-950"
          >
            <span>{previewRoute}</span>
            <ArrowUpRight className="h-3 w-3 shrink-0" />
          </button>,
        );
      } else {
        nodes.push(
          <a
            key={key++}
            href={cleanUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-0.5 font-medium text-amber-800 underline decoration-amber-400/70 underline-offset-2 hover:text-amber-950 break-all"
          >
            <span>{cleanUrl}</span>
            <ExternalLink className="h-3 w-3 shrink-0" />
          </a>,
        );
      }
      if (trailing) nodes.push(trailing);
    } else if (bareRoute !== undefined) {
      if (onNavigateRoute && isNavigableSiteRoute(bareRoute, knownRoutes)) {
        nodes.push(
          <button
            key={key++}
            type="button"
            onClick={() => onNavigateRoute(bareRoute)}
            title={`Open ${bareRoute} in preview`}
            className="inline-flex items-center gap-0.5 rounded bg-amber-50 px-1.5 py-0.5 font-mono text-xs font-medium text-amber-800 transition hover:bg-amber-100 hover:text-amber-950"
          >
            <span>{bareRoute}</span>
            <ArrowUpRight className="h-3 w-3 shrink-0" />
          </button>,
        );
      } else {
        nodes.push(bareRoute);
      }
    } else {
      nodes.push(full);
    }

    lastIndex = match.index + full.length;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }

  return nodes;
}

/** Memoized: re-parses only when its text / routes / handler identity change. */
export const ChatMessageContent = memo(function ChatMessageContent({
  text,
  onNavigateRoute,
  knownRoutes,
  astroBase,
}: {
  text: string;
  onNavigateRoute?: (route: string) => void;
  knownRoutes?: Set<string>;
  astroBase?: string;
}) {
  const lines = splitReplyMarks(text).text.split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }

    // Bullet list
    if (/^\s*[-*•]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*[-*•]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul key={blocks.length} className="list-disc space-y-1 pl-4">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline({ text: item, onNavigateRoute, knownRoutes, astroBase })}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Numbered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*\d+\.\s+/, ''));
        i++;
      }
      blocks.push(
        <ol key={blocks.length} className="list-decimal space-y-1 pl-4">
          {items.map((item, idx) => (
            <li key={idx}>{renderInline({ text: item, onNavigateRoute, knownRoutes, astroBase })}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph (group consecutive non-empty, non-list lines)
    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i]!.trim() !== '' &&
      !/^\s*[-*•]\s+/.test(lines[i]!) &&
      !/^\s*\d+\.\s+/.test(lines[i]!)
    ) {
      paraLines.push(lines[i]!);
      i++;
    }
    blocks.push(
      <p key={blocks.length} className="whitespace-pre-wrap">
        {renderInline({ text: paraLines.join('\n'), onNavigateRoute, knownRoutes, astroBase })}
      </p>,
    );
  }

  return <div className="space-y-2 text-sm leading-relaxed text-stone-800">{blocks}</div>;
});

export interface ParsedStagedImage {
  stagedId: string | null;
  filename: string;
}

const STAGED_UUID_RE = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const UPLOADED_IMAGE_LINE_RE = new RegExp(
  `^\\[Uploaded Image\\](?:.*?stagedId=(${STAGED_UUID_RE}))?.*?filename=("(?:\\\\.|[^"\\\\])*")`,
  'i',
);
const UPLOADED_FILE_LINE_RE = /^\[Uploaded File\].*?filename=("(?:\\.|[^"\\])*")/i;
const TOOL_STAGED_IMAGE_RE = new RegExp(
  `\\[stagedId=(${STAGED_UUID_RE})\\s+filename=("(?:\\\\.|[^"\\\\])*")\\]`,
  'gi',
);

function parseJsonStringOrRaw(raw: string, fallback: string): string {
  try {
    return JSON.parse(raw) as string;
  } catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    return raw || fallback;
  }
}

/** Extracts staged screenshot references emitted by `screenshot_page` tool outputs. */
export function parseStagedImagesFromToolOutput(output: string): Array<{ stagedId: string; filename: string }> {
  const images: Array<{ stagedId: string; filename: string }> = [];
  for (const match of output.matchAll(TOOL_STAGED_IMAGE_RE)) {
    const stagedId = match[1];
    const rawFilename = match[2];
    if (!stagedId || !rawFilename) continue;
    images.push({
      stagedId,
      filename: parseJsonStringOrRaw(rawFilename, 'screenshot.jpg'),
    });
  }
  return images;
}

/**
 * Strips internal `[Selected Element N] ...` and `[Uploaded Image] ...` lines from user transcript bubbles
 * so non-technical editors see clean context tags, clickable image thumbnails, and their actual prompt.
 */
export function parseUserMessageDisplay(raw: string): {
  badges: string[];
  images: ParsedStagedImage[];
  body: string;
  /** Set for an email turn: what the email tags open. */
  email?: EmailThreadDisplay;
} {
  const badges: string[] = [];
  const images: ParsedStagedImage[] = [];
  const bodyLines: string[] = [];
  const thread = summarizeEmailThread(raw);
  if (thread) raw = thread.text;
  const scheduled = SCHEDULED_RE.exec(raw);
  if (scheduled) {
    badges.push(`Scheduled by ${scheduled[1]}`.slice(0, 60));
    raw = raw.slice(scheduled[0].length);
  }
  for (const line of raw.split('\n')) {
    if (line.startsWith('[Current Preview] ')) {
      continue;
    }
    const elMatch = line.match(
      /^\[Selected Element \d+\].*?tag=<([^>]+)>\s+text=("(?:\\.|[^"\\])*")(?:\s+highlighted=("(?:\\.|[^"\\])*"))?$/,
    );
    if (elMatch) {
      const kind = friendlyElementKind(elMatch[1] ?? 'div');
      const snippet = parseJsonStringOrRaw(elMatch[3] ?? elMatch[2] ?? '', '');
      badges.push(
        elMatch[3]
          ? `"${snippet.slice(0, 42)}"`
          : snippet
            ? `${kind}: ${snippet.slice(0, 42)}`
            : kind,
      );
      continue;
    }
    const imgMatch = line.match(UPLOADED_IMAGE_LINE_RE);
    if (imgMatch) {
      const stagedId = imgMatch[1] ?? null;
      const name = parseJsonStringOrRaw(imgMatch[2] ?? '"Image"', 'Image');
      images.push({ stagedId, filename: name });
      continue;
    }
    if (line.startsWith('[Google Resource Detail] ') || line.startsWith('[Uploaded File Detail] ')) {
      continue;
    }
    // A PDF or Word document: the agent's preview text is not for the editor; the file name is a tag
    const fileMatch = line.match(UPLOADED_FILE_LINE_RE);
    if (fileMatch) {
      const name = parseJsonStringOrRaw(fileMatch[1] ?? '"file"', 'file');
      const earlier = /^Earlier edit - (.+)\.md$/.exec(name);
      badges.push((earlier ? `Earlier edit: ${earlier[1]}` : `File: ${name}`).slice(0, 60));
      continue;
    }
    const gMatch = line.match(
      /^\[Google Resource \d+\]\s+kind=([a-z_]+)\s+title=("(?:\\.|[^"\\])*")/,
    );
    if (gMatch) {
      const kindMap: Record<string, string> = {
        doc: 'Doc',
        sheet: 'Sheet',
        slide: 'Slides',
        form: 'Form',
        drive_file: 'Drive',
      };
      const label = kindMap[gMatch[1] ?? ''] ?? 'Google';
      let title = gMatch[2] ?? '';
      try {
        title = JSON.parse(title) as string;
      } catch (err) {
        if (!(err instanceof SyntaxError)) throw err;
      }
      badges.push(`${label}: ${title.slice(0, 42)}`);
      continue;
    }
    bodyLines.push(line);
  }
  return {
    badges,
    images,
    body: bodyLines.join('\n').trim() || raw,
    ...(thread ? { email: thread.email } : {}),
  };
}

/** A follow-up an editor scheduled from an email (control-plane email/service.ts). */
const SCHEDULED_RE = /^\[Scheduled ref=[^\]]*\] Scheduled by (.+?) for [^\n]*? UTC on "[^\n]*":\n/;

const EMAIL_THREAD_RE =
  /(?:<standing_instructions\b[\s\S]*?<\/standing_instructions>\s*)?<email_thread\b[^>]*>([\s\S]*?)<\/email_thread>(?:\s*<(if_nothing_to_do|watched_list|reply_by_email)>[\s\S]*?<\/\2>)*/;
const EMAIL_REQUEST_RE = /<(?:request|list_post)\b([^>]*)>\n?([\s\S]*?)\n?<\/(?:request|list_post)>/g;
const NO_TEXT = '(no text of their own)';

function emailAttr(attrs: string, name: string): string | null {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(attrs);
  return m ? m[1]! : null;
}

/**
 * An email turn reaches the agent as an <email_thread> prompt (see control-plane thread-format.ts).
 * Editors see the sender's own words, with who sent it and how many earlier messages came along as tags.
 */
export interface EmailThreadMessage {
  from: string | null;
  role: string | null;
  sent: string | null;
  subject: string | null;
  forwarded: boolean;
  /** One of Halley's own earlier replies, shown as a line (its text is already in the chat). */
  halley: boolean;
  text: string;
}

export interface EmailThreadDisplay {
  /** Sender names, for the "Email from …" tag. */
  senders: string[];
  /** The emails that were passed on in this turn: shown with the email itself, not as history. */
  forwarded: EmailThreadMessage[];
  /** Earlier messages in the thread (without the forwarded ones), oldest first. */
  earlier: EmailThreadMessage[];
  /** The emails that make up this turn, with the sender's own words. */
  requests: EmailThreadMessage[];
}

const unescapeEmail = (text: string) => text.replace(/&lt;/g, '<');
const EARLIER_RE = /<(message|halley_reply)\b([^>]*)>([\s\S]*?)<\/\1>/g;

function emailMessage(attrs: string, text: string, halley: boolean): EmailThreadMessage {
  return {
    from: emailAttr(attrs, 'from'),
    role: emailAttr(attrs, 'role'),
    sent: emailAttr(attrs, 'sent'),
    subject: emailAttr(attrs, 'subject'),
    forwarded: emailAttr(attrs, 'forwarded') === 'yes',
    halley,
    text: halley ? '' : cleanEmailForDisplay(unescapeEmail(text).trim()),
  };
}

function summarizeEmailThread(raw: string): { email: EmailThreadDisplay; text: string } | null {
  const thread = EMAIL_THREAD_RE.exec(raw);
  if (!thread) return null;
  const inner = thread[1] ?? '';
  const parts: string[] = [];
  const senders = new Set<string>();
  const requests: EmailThreadMessage[] = [];
  for (const m of inner.matchAll(EMAIL_REQUEST_RE)) {
    const req = emailMessage(m[1] ?? '', m[2] ?? '', false);
    if (req.text === NO_TEXT) req.text = '';
    requests.push(req);
    if (req.from) senders.add(req.from.replace(/\s*\([^)]*@[^)]*\)\s*$/, '').trim() || req.from);
    parts.push(req.text || (req.subject ? `Forwarded an email: ${req.subject}` : 'Forwarded an email'));
  }
  if (parts.length === 0) return null;
  const history = [...inner.matchAll(EARLIER_RE)].map((m) => emailMessage(m[2] ?? '', m[3] ?? '', m[1] === 'halley_reply'));
  let forwarded = history.filter((m) => m.forwarded);
  // Some mail apps forward without marking it, so it reads as a quote. When the sender wrote
  // nothing, the newest message beneath is what they sent.
  if (!forwarded.some((m) => m.text) && requests.some((r) => !r.text)) {
    const newest = history.filter((m) => !m.halley && m.text).at(-1);
    if (newest) forwarded = [...forwarded, newest];
  }
  const earlier = history.filter((m) => !forwarded.includes(m));
  const before = raw.slice(0, thread.index).trim();
  const after = raw.slice(thread.index + thread[0].length).trim();
  return { email: { senders: [...senders], forwarded, earlier, requests }, text: [before, parts.join('\n\n'), after].filter(Boolean).join('\n') };
}
