export type GoogleResourceKind = 'doc' | 'sheet' | 'slide' | 'form' | 'drive_file';

export type ParsedGoogleUrl =
  | {
      supported: true;
      kind: GoogleResourceKind;
      /** Unique canonical key for deduplicating chips (e.g. `doc:1abc...` or `form:e/1FAIpQL...`). */
      canonicalKey: string;
      /** Drive file ID, published `/d/e/` ID, or `forms.gle` short code. */
      id: string;
      /** True when the URL is a published-to-web `/d/e/2PACX-...` URL (not a Drive file ID). */
      isPublishedUrl: boolean;
      /** True when a Google Form URL is the `/forms/d/{id}/edit` editor link rather than a responder link. */
      isFormEditorUrl: boolean;
      /** True when the URL is a `forms.gle` shortlink requiring server-side redirect resolution. */
      isShortLink: boolean;
      /** Optional spreadsheet tab ID (`gid=...` in query or hash). */
      gid?: string;
      /** Optional Google Drive `resourcekey` query parameter. */
      resourceKey?: string;
      /** Original trimmed HTTPS URL. */
      originalUrl: string;
      /** Clean canonical view/open URL. */
      viewUrl: string;
    }
  | {
      supported: false;
      reason: 'drive_folder';
      originalUrl: string;
      message: string;
    };

/**
 * A Drive folder link is refused. Where the link was typed, the one-sentence `message` of the
 * parse result is shown next to the field. A pasted link has no such place, so the message box
 * shows a notice with this heading and body.
 */
export const DRIVE_FOLDER_NOTICE_TITLE = "Google Drive folders aren't supported";
export const DRIVE_FOLDER_NOTICE_BODY = 'Paste a link to a single file instead.';

const GOOGLE_ID_RE = /^[a-zA-Z0-9_-]{8,200}$/;
const FORMS_SHORT_RE = /^[a-zA-Z0-9_-]{4,64}$/;

function extractGid(parsed: URL): string | undefined {
  const qGid = parsed.searchParams.get('gid');
  if (qGid && /^\d+$/.test(qGid)) return qGid;
  const hashMatch = parsed.hash.match(/(?:^|[#&])gid=(\d+)/);
  return hashMatch?.[1];
}

function extractResourceKey(parsed: URL): string | undefined {
  const rk = parsed.searchParams.get('resourcekey');
  if (rk && /^[a-zA-Z0-9_-]{4,120}$/.test(rk)) return rk;
  return undefined;
}

/**
 * Parses a Google Docs, Sheets, Slides, Forms, or Drive (file-only) URL.
 * Returns `{ supported: false, reason: 'drive_folder', ... }` for Google Drive folder links,
 * or `null` for non-Google / unrecognized URLs.
 */
export function parseGoogleUrl(raw: string): ParsedGoogleUrl | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch (err) {
    if (!(err instanceof TypeError)) throw err;
    return null;
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname;

  // 1. forms.gle shortlinks
  if (host === 'forms.gle') {
    const code = pathname.replace(/^\/+|\/+$/g, '').split('/')[0] ?? '';
    if (!FORMS_SHORT_RE.test(code)) return null;
    const canonical = `https://forms.gle/${code}`;
    return {
      supported: true,
      kind: 'form',
      canonicalKey: `form:gle/${code}`,
      id: code,
      isPublishedUrl: false,
      isFormEditorUrl: false,
      isShortLink: true,
      originalUrl: canonical,
      viewUrl: canonical,
    };
  }

  // 2. docs.google.com (Docs, Sheets, Slides, Forms)
  if (host === 'docs.google.com') {
    // Strip optional multi-account prefix `/u/0`
    const normalizedPath = pathname.replace(/^\/(document|spreadsheets|presentation|forms)\/u\/\d+\//, '/$1/');

    // Published-to-web or Form responder URL: /<app>/d/e/<id>/...
    const pubMatch = normalizedPath.match(/^\/(document|spreadsheets|presentation|forms)\/d\/e\/([^/]+)(?:\/(.*))?$/);
    if (pubMatch) {
      const app = pubMatch[1]!;
      const id = pubMatch[2]!;
      if (!GOOGLE_ID_RE.test(id)) return null;
      const gid = app === 'spreadsheets' ? extractGid(parsed) : undefined;
      if (app === 'forms') {
        const viewUrl = `https://docs.google.com/forms/d/e/${id}/viewform`;
        return {
          supported: true,
          kind: 'form',
          canonicalKey: `form:e/${id}`,
          id,
          isPublishedUrl: true,
          isFormEditorUrl: false,
          isShortLink: false,
          originalUrl: trimmed,
          viewUrl,
        };
      }
      const kind: GoogleResourceKind =
        app === 'document' ? 'doc' : app === 'spreadsheets' ? 'sheet' : 'slide';
      const suffix = app === 'spreadsheets' ? 'pubhtml' : app === 'presentation' ? 'pub' : 'pub';
      const viewUrl = `https://docs.google.com/${app}/d/e/${id}/${suffix}${gid ? `?gid=${gid}` : ''}`;
      return {
        supported: true,
        kind,
        canonicalKey: `${kind}:e/${id}${gid ? `#${gid}` : ''}`,
        id,
        isPublishedUrl: true,
        isFormEditorUrl: false,
        isShortLink: false,
        gid,
        originalUrl: trimmed,
        viewUrl,
      };
    }

    // Standard Drive-backed Doc/Sheet/Slide/Form URL: /<app>/d/<id>/...
    const stdMatch = normalizedPath.match(/^\/(document|spreadsheets|presentation|forms)\/d\/([^/]+)(?:\/(.*))?$/);
    if (stdMatch) {
      const app = stdMatch[1]!;
      const id = stdMatch[2]!;
      const rest = stdMatch[3] ?? '';
      if (!GOOGLE_ID_RE.test(id)) return null;
      const gid = app === 'spreadsheets' ? extractGid(parsed) : undefined;
      const resourceKey = extractResourceKey(parsed);
      if (app === 'forms') {
        const isFormEditorUrl = /^edit(\b|\/|$)/i.test(rest) || rest === '';
        const viewUrl = `https://docs.google.com/forms/d/${id}/viewform`;
        return {
          supported: true,
          kind: 'form',
          canonicalKey: `form:${id}`,
          id,
          isPublishedUrl: false,
          isFormEditorUrl,
          isShortLink: false,
          resourceKey,
          originalUrl: trimmed,
          viewUrl,
        };
      }
      const kind: GoogleResourceKind =
        app === 'document' ? 'doc' : app === 'spreadsheets' ? 'sheet' : 'slide';
      const rkSuffix = resourceKey ? `?resourcekey=${encodeURIComponent(resourceKey)}` : '';
      const gidHash = gid ? `#gid=${gid}` : '';
      const viewUrl = `https://docs.google.com/${app}/d/${id}/view${rkSuffix}${gidHash}`;
      return {
        supported: true,
        kind,
        canonicalKey: `${kind}:${id}${gid ? `#${gid}` : ''}`,
        id,
        isPublishedUrl: false,
        isFormEditorUrl: false,
        isShortLink: false,
        gid,
        resourceKey,
        originalUrl: trimmed,
        viewUrl,
      };
    }

    return null;
  }

  // 3. drive.google.com (Files supported; Folders explicitly rejected)
  if (host === 'drive.google.com') {
    if (/^\/drive\/(?:u\/\d+\/)?folders\//i.test(pathname) || /^\/folderview\/?$/i.test(pathname)) {
      return {
        supported: false,
        reason: 'drive_folder',
        originalUrl: trimmed,
        message: `${DRIVE_FOLDER_NOTICE_TITLE} — please paste a link to a single file instead.`,
      };
    }

    const fileMatch = pathname.match(/^\/file\/(?:u\/\d+\/)?d\/([^/]+)/);
    const idFromPath = fileMatch?.[1];
    const idFromQuery =
      pathname === '/open' || pathname === '/uc' || pathname === '/file/d'
        ? parsed.searchParams.get('id') ?? undefined
        : undefined;
    const id = idFromPath ?? idFromQuery;
    if (!id || !GOOGLE_ID_RE.test(id)) return null;
    const resourceKey = extractResourceKey(parsed);
    const rkSuffix = resourceKey ? `?resourcekey=${encodeURIComponent(resourceKey)}` : '';
    return {
      supported: true,
      kind: 'drive_file',
      canonicalKey: `drive_file:${id}`,
      id,
      isPublishedUrl: false,
      isFormEditorUrl: false,
      isShortLink: false,
      resourceKey,
      originalUrl: trimmed,
      viewUrl: `https://drive.google.com/file/d/${id}/view${rkSuffix}`,
    };
  }

  // 4. drive.usercontent.google.com/download?id=...
  if (host === 'drive.usercontent.google.com' && pathname === '/download') {
    const id = parsed.searchParams.get('id') ?? '';
    if (!GOOGLE_ID_RE.test(id)) return null;
    const resourceKey = extractResourceKey(parsed);
    const rkSuffix = resourceKey ? `?resourcekey=${encodeURIComponent(resourceKey)}` : '';
    return {
      supported: true,
      kind: 'drive_file',
      canonicalKey: `drive_file:${id}`,
      id,
      isPublishedUrl: false,
      isFormEditorUrl: false,
      isShortLink: false,
      resourceKey,
      originalUrl: trimmed,
      viewUrl: `https://drive.google.com/file/d/${id}/view${rkSuffix}`,
    };
  }

  return null;
}

const URL_IN_TEXT_RE = /https?:\/\/[^\s<>"']+/gi;

function stripTrailingPunctuation(raw: string): string {
  return raw.replace(/[.,;:!?)\]>]+$/, '');
}

export interface ExtractedGoogleUrls {
  supported: Array<Extract<ParsedGoogleUrl, { supported: true }>>;
  rejectedFolders: Array<Extract<ParsedGoogleUrl, { supported: false }>>;
  /** True when the entire text consisted exclusively of Google URLs and whitespace. */
  isOnlyGoogleUrls: boolean;
}

/**
 * Extracts and deduplicates all Google Docs/Sheets/Slides/Forms/Drive URLs from pasted text.
 */
export function extractGoogleUrlsFromText(text: string): ExtractedGoogleUrls {
  const supported: Array<Extract<ParsedGoogleUrl, { supported: true }>> = [];
  const rejectedFolders: Array<Extract<ParsedGoogleUrl, { supported: false }>> = [];
  const seenKeys = new Set<string>();
  const seenFolders = new Set<string>();

  let remainder = text;
  let foundAnyGoogle = false;

  for (const match of text.matchAll(URL_IN_TEXT_RE)) {
    const raw = stripTrailingPunctuation(match[0]);
    const parsed = parseGoogleUrl(raw);
    if (!parsed) continue;
    foundAnyGoogle = true;
    remainder = remainder.replace(match[0], ' ');
    if (parsed.supported) {
      if (!seenKeys.has(parsed.canonicalKey)) {
        seenKeys.add(parsed.canonicalKey);
        supported.push(parsed);
      }
    } else {
      if (!seenFolders.has(parsed.originalUrl)) {
        seenFolders.add(parsed.originalUrl);
        rejectedFolders.push(parsed);
      }
    }
  }

  return {
    supported,
    rejectedFolders,
    isOnlyGoogleUrls: foundAnyGoogle && remainder.trim().length === 0,
  };
}

/** Plain-English label for a Google resource kind. */
export function friendlyGoogleKind(kind: GoogleResourceKind): string {
  switch (kind) {
    case 'doc':
      return 'Google Doc';
    case 'sheet':
      return 'Google Sheet';
    case 'slide':
      return 'Google Slides';
    case 'form':
      return 'Google Form';
    case 'drive_file':
      return 'Drive File';
  }
}
