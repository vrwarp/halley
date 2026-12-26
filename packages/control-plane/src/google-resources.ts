import {
  friendlyGoogleKind,
  parseGoogleUrl,
  type GoogleResourceAttachment,
  type GoogleResourceDownloadStatus,
  type GoogleResourceIntent,
  type GoogleResourceKind,
  type GoogleResourceVisibility,
  type ParsedGoogleUrl,
} from '@halley/shared';
import { realClock, type Clock, type FetchFn } from './clock.js';
import { ignore } from './log.js';

const MAX_REDIRECT_HOPS = 5;
const MAX_PROBE_HTML_BYTES = 160 * 1024; // 160 KB is plenty for <title> and access markers
const DEFAULT_MAX_DOWNLOAD_BYTES = 25 * 1024 * 1024; // 25 MB (matches Halley's upload limit)
const PROBE_TIMEOUT_MS = 15_000;
const DOWNLOAD_TIMEOUT_MS = 25_000;

const ALLOWED_EXACT_HOSTS = new Set([
  'docs.google.com',
  'drive.google.com',
  'forms.gle',
  'drive.usercontent.google.com',
]);

const GOOGLEUSERCONTENT_RE = /^[a-z0-9-]+\.googleusercontent\.com$/i;

function isAllowedGoogleHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return ALLOWED_EXACT_HOSTS.has(lower) || GOOGLEUSERCONTENT_RE.test(lower);
}

function isSignInHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return lower === 'accounts.google.com' || lower === 'accounts.youtube.com';
}

export interface DownloadedGoogleFile {
  filename: string;
  mimeType: string;
  bytes: Buffer;
}

export type GoogleInspectResult =
  | {
      ok: true;
      resource: GoogleResourceAttachment;
      downloadedFile?: DownloadedGoogleFile;
    }
  | {
      ok: false;
      reason: 'drive_folder' | 'unsupported_url';
      error: string;
    };

interface SafeFetchOutcome {
  kind: 'response' | 'sign_in' | 'drive_folder' | 'blocked_host' | 'too_many_redirects' | 'network_error';
  res?: Response;
  finalUrl: string;
  error?: string;
}

function formatBytesShort(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function decodeHtmlEntities(raw: string): string {
  return raw
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&#x27;/gi, "'")
    .replace(/&#(\d+);/g, (_, num: string) => {
      const cp = Number(num);
      return Number.isFinite(cp) && cp > 0 && cp < 0x10ffff ? String.fromCodePoint(cp) : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function extractTitleFromHtml(html: string, kind: GoogleResourceKind): string | null {
  const m = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  if (!m?.[1]) return null;
  let title = decodeHtmlEntities(m[1]);
  title = title
    .replace(/\s*[-–—]\s*Google\s+(Docs|Sheets|Slides|Forms|Drive)\s*$/i, '')
    .trim();
  if (
    !title ||
    /^(Google\s+(Docs|Sheets|Slides|Forms|Drive)|Sign in|Error|404|Access Denied|You need access|Meet Google Drive)/i.test(
      title,
    )
  ) {
    return null;
  }
  // Avoid generic Drive preview titles
  if (kind === 'drive_file' && /^Google Drive\b/i.test(title)) return null;
  return title.slice(0, 140);
}

function htmlLooksPrivate(html: string): boolean {
  return (
    /accounts\.google\.com\/(?:v3\/signin|ServiceLogin)/i.test(html) ||
    /\bYou need access\b/i.test(html) ||
    /\bRequest access\b/i.test(html) ||
    /\bYou need permission\b/i.test(html) ||
    /can only be viewed by users in the owner'?s organization/i.test(html) ||
    /\bSign in to continue\b/i.test(html)
  );
}

function htmlLooksClosedForm(html: string): boolean {
  return /no longer accepting responses|not accepting responses/i.test(html);
}

function htmlLooksFormHasFileUpload(html: string): boolean {
  return /Sign in to Google to save your progress/i.test(html) && /Add file/i.test(html);
}

function escapeHtmlAttr(val: string): string {
  return val.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function sanitizeFilenameBase(title: string, fallback: string): string {
  const cleaned = title
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80);
  return cleaned || fallback;
}

function extractDispositionFilename(header: string | null): string | null {
  if (!header) return null;
  const star = header.match(/filename\*\s*=\s*UTF-8''([^;\r\n]+)/i);
  if (star?.[1]) {
    try {
      return decodeURIComponent(star[1].trim());
    } catch (err) {
      if (!(err instanceof URIError)) throw err;
    }
  }
  const quoted = header.match(/filename\s*=\s*"([^"]+)"/i);
  if (quoted?.[1]) return quoted[1].trim();
  const bare = header.match(/filename\s*=\s*([^;\r\n]+)/i);
  if (bare?.[1]) return bare[1].trim();
  return null;
}

function extensionForMime(mime: string): string {
  const base = mime.split(';')[0]!.trim().toLowerCase();
  const map: Record<string, string> = {
    'application/pdf': '.pdf',
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'image/gif': '.gif',
    'image/svg+xml': '.svg',
    'image/heic': '.heic',
    'text/markdown': '.md',
    'text/csv': '.csv',
    'text/plain': '.txt',
    'application/json': '.json',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '.docx',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': '.xlsx',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation': '.pptx',
  };
  return map[base] ?? '.bin';
}

function buildEmbedHtml(kind: GoogleResourceKind, embedUrl: string, title: string): string {
  const safeSrc = escapeHtmlAttr(embedUrl);
  const safeTitle = escapeHtmlAttr(title);
  if (kind === 'slide') {
    return [
      '<iframe',
      `  src="${safeSrc}"`,
      `  title="${safeTitle}"`,
      '  width="100%" height="480"',
      '  allowfullscreen="true"',
      '  loading="lazy" style="border:0;"',
      '></iframe>',
    ].join('\n');
  }
  const height = kind === 'sheet' ? 480 : kind === 'drive_file' ? 640 : 680;
  return [
    '<iframe',
    `  src="${safeSrc}"`,
    `  title="${safeTitle}"`,
    `  width="100%" height="${height}"`,
    '  loading="lazy" style="border:0;"',
    '></iframe>',
  ].join('\n');
}

function fixStepsFor(kind: GoogleResourceKind, isFormEditorUrl: boolean): string[] {
  if (kind === 'form') {
    if (isFormEditorUrl) {
      return [
        'Open the form in Google Forms and click Publish (or Send).',
        'Copy the responder link (forms.gle/… or /viewform) instead of the /edit link.',
        'Make sure Settings → Responses does not restrict access to your organization.',
      ];
    }
    return [
      'Open the form in Google Forms and go to Settings → Responses.',
      'Turn off "Restrict to users in your organization" and "Limit to 1 response".',
      'Come back here and click Recheck access.',
    ];
  }
  const noun =
    kind === 'doc'
      ? 'doc'
      : kind === 'sheet'
        ? 'spreadsheet'
        : kind === 'slide'
          ? 'presentation'
          : 'file';
  return [
    `Open the ${noun} in Google and click Share.`,
    'Under General access, choose Anyone with the link (Viewer).',
    'Come back here and click Recheck access.',
  ];
}

async function readBoundedBytes(
  res: Response,
  maxBytes: number,
): Promise<{ bytes: Buffer; truncated: boolean; exceededLimit: boolean }> {
  const contentLength = Number(res.headers.get('content-length') || '');
  if (Number.isFinite(contentLength) && contentLength > maxBytes) {
    try {
      await res.body?.cancel();
    } catch (err) {
      ignore(err, 'google-resources: cancel oversized body', {}, 'debug');
    }
    return { bytes: Buffer.alloc(0), truncated: true, exceededLimit: true };
  }

  if (!res.body) {
    const ab = await res.arrayBuffer();
    if (ab.byteLength > maxBytes) {
      return { bytes: Buffer.alloc(0), truncated: true, exceededLimit: true };
    }
    return { bytes: Buffer.from(ab), truncated: false, exceededLimit: false };
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  let exceeded = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        exceeded = true;
        await reader.cancel();
        break;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return {
    bytes: exceeded ? Buffer.alloc(0) : Buffer.concat(chunks),
    truncated: exceeded,
    exceededLimit: exceeded,
  };
}

export class GoogleResourceService {
  private readonly clock: Clock;
  private readonly fetchImpl: FetchFn;
  private readonly maxDownloadBytes: number;

  constructor(
    deps: {
      clock?: Clock;
      fetch?: FetchFn;
      maxDownloadBytes?: number;
    } = {},
  ) {
    this.clock = deps.clock ?? realClock;
    this.fetchImpl = deps.fetch ?? ((input, init) => fetch(input, init));
    this.maxDownloadBytes = deps.maxDownloadBytes ?? DEFAULT_MAX_DOWNLOAD_BYTES;
  }

  private formatDownloadLimit(): string {
    return formatBytesShort(this.maxDownloadBytes).replace(/\.0 MB$/, ' MB');
  }

  private async fetchGoogleSafe(
    initialUrl: string,
    opts: { timeoutMs?: number; accept?: string } = {},
  ): Promise<SafeFetchOutcome> {
    let currentUrl = initialUrl;
    const timeoutMs = opts.timeoutMs ?? PROBE_TIMEOUT_MS;

    for (let hop = 0; hop <= MAX_REDIRECT_HOPS; hop++) {
      let parsed: URL;
      try {
        parsed = new URL(currentUrl);
      } catch (err) {
        if (!(err instanceof TypeError)) throw err;
        return { kind: 'blocked_host', finalUrl: currentUrl, error: 'That link does not look like a valid URL.' };
      }
      if (parsed.protocol !== 'https:') {
        return { kind: 'blocked_host', finalUrl: currentUrl, error: 'Only HTTPS Google links are allowed.' };
      }
      if (isSignInHost(parsed.hostname)) {
        return { kind: 'sign_in', finalUrl: currentUrl };
      }
      if (!isAllowedGoogleHost(parsed.hostname)) {
        return {
          kind: 'blocked_host',
          finalUrl: currentUrl,
          error: 'This link redirected outside Google, so Halley could not check it.',
        };
      }
      if (
        parsed.hostname.toLowerCase() === 'drive.google.com' &&
        /^\/drive\/(?:u\/\d+\/)?folders\//i.test(parsed.pathname)
      ) {
        return { kind: 'drive_folder', finalUrl: currentUrl };
      }

      let res: Response;
      try {
        res = await this.fetchImpl(currentUrl, {
          method: 'GET',
          redirect: 'manual',
          headers: {
            'User-Agent': 'HalleySiteEditor/1.0 (+https://github.com/vrwarp/halley)',
            ...(opts.accept ? { Accept: opts.accept } : {}),
          },
          signal: this.clock.timeoutSignal(timeoutMs),
        });
      } catch (err) {
        ignore(err, 'google-resources: fetch failed', { url: currentUrl }, 'debug');
        return {
          kind: 'network_error',
          finalUrl: currentUrl,
          error: 'Could not reach Google to verify this link right now.',
        };
      }

      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) {
          return { kind: 'response', res, finalUrl: currentUrl };
        }
        try {
          currentUrl = new URL(loc, currentUrl).toString();
        } catch (err) {
          if (!(err instanceof TypeError)) throw err;
          return { kind: 'blocked_host', finalUrl: currentUrl, error: 'Google returned an unreadable redirect link.' };
        }
        continue;
      }

      return { kind: 'response', res, finalUrl: currentUrl };
    }

    return { kind: 'too_many_redirects', finalUrl: currentUrl, error: 'This link redirected too many times to verify.' };
  }

  async inspect(rawUrl: string): Promise<GoogleInspectResult> {
    const initial = parseGoogleUrl(rawUrl);
    if (!initial) {
      return {
        ok: false,
        reason: 'unsupported_url',
        error: 'Please paste a Google Docs, Sheets, Slides, Forms, or Drive file link.',
      };
    }
    if (!initial.supported) {
      return {
        ok: false,
        reason: 'drive_folder',
        error: initial.message,
      };
    }

    let parsed: Extract<ParsedGoogleUrl, { supported: true }> = initial;

    // Resolve forms.gle shortlinks or drive.google.com/open?id=... redirects first
    const probeTarget = this.buildProbeUrl(parsed);
    const probe = await this.fetchGoogleSafe(probeTarget, {
      timeoutMs: PROBE_TIMEOUT_MS,
      accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
    });

    if (probe.kind === 'drive_folder') {
      return {
        ok: false,
        reason: 'drive_folder',
        error: "Google Drive folders aren't supported. Please paste a link to a single file instead.",
      };
    }

    // If a shortlink (forms.gle) or /open?id= redirected to a canonical Google URL, upgrade our parsed record
    if (probe.finalUrl && probe.finalUrl !== probeTarget) {
      const reparsed = parseGoogleUrl(probe.finalUrl);
      if (reparsed) {
        if (!reparsed.supported) {
          return { ok: false, reason: 'drive_folder', error: reparsed.message };
        }
        parsed = {
          ...reparsed,
          originalUrl: initial.originalUrl,
          gid: reparsed.gid ?? parsed.gid,
          resourceKey: reparsed.resourceKey ?? parsed.resourceKey,
        };
      }
    }

    let visibility: GoogleResourceVisibility = 'public';
    let title = friendlyGoogleKind(parsed.kind);
    const warnings: string[] = [];

    if (probe.kind === 'sign_in') {
      visibility = 'private';
    } else if (probe.kind === 'network_error' || probe.kind === 'blocked_host' || probe.kind === 'too_many_redirects') {
      visibility = 'error';
      warnings.push(probe.error || 'Could not reach Google to verify this link right now.');
    } else if (probe.res) {
      const status = probe.res.status;
      if (status === 401 || status === 403) {
        visibility = 'private';
      } else if (status === 404) {
        visibility = 'not_found';
      } else if (status >= 400) {
        visibility = 'error';
        warnings.push('Google could not verify this link right now. Please try again in a moment.');
      } else {
        const ct = (probe.res.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('text/html') || ct.includes('application/xhtml')) {
          const { bytes } = await readBoundedBytes(probe.res, MAX_PROBE_HTML_BYTES);
          const html = bytes.toString('utf8');
          const extracted = extractTitleFromHtml(html, parsed.kind);
          if (extracted) title = extracted;
          if (htmlLooksPrivate(html)) {
            visibility = 'private';
          } else if (parsed.kind === 'form' && htmlLooksClosedForm(html)) {
            visibility = 'closed';
            warnings.push('This Google Form is currently closed to new responses.');
          } else if (parsed.kind === 'form' && htmlLooksFormHasFileUpload(html)) {
            warnings.push(
              'Forms with a file-upload question require visitors to sign in with Google before uploading.',
            );
          }
        }
      }
    }

    // If Private and no real title was found, use a clear plain-English title
    if (visibility === 'private' && title === friendlyGoogleKind(parsed.kind)) {
      title = `Private ${friendlyGoogleKind(parsed.kind)}`;
    }

    const embedUrl = this.buildEmbedUrl(parsed);
    const embedHtml =
      visibility === 'public' || visibility === 'closed'
        ? buildEmbedHtml(parsed.kind, embedUrl, title)
        : undefined;

    // Attempt automatic download/export when public & applicable
    let downloadedFile: DownloadedGoogleFile | undefined;
    let downloadStatus: GoogleResourceDownloadStatus =
      parsed.kind === 'form' ? 'not_applicable' : visibility === 'public' ? 'not_applicable' : 'skipped_private';
    let downloadLabel: string | undefined;
    let mimeType: string | undefined;
    let sizeBytes: number | undefined;

    if (visibility === 'public' && parsed.kind !== 'form') {
      const dl = await this.downloadIfApplicable(parsed, title);
      downloadStatus = dl.status;
      downloadLabel = dl.label;
      if (dl.file) {
        downloadedFile = dl.file;
        mimeType = dl.file.mimeType;
        sizeBytes = dl.file.bytes.length;
        // If Drive file had a better filename from Content-Disposition and title was generic, adopt it
        if (
          parsed.kind === 'drive_file' &&
          title === friendlyGoogleKind('drive_file') &&
          dl.file.filename
        ) {
          title = dl.file.filename;
        }
      }
      if (dl.warning) warnings.push(dl.warning);
    }

    const isDriveImage = Boolean(mimeType?.toLowerCase().startsWith('image/'));
    const availableIntents = this.computeAvailableIntents(parsed.kind, visibility, downloadStatus, isDriveImage);
    const defaultIntent = this.computeDefaultIntent(parsed.kind, visibility, isDriveImage);
    const fixSteps = visibility === 'private' ? fixStepsFor(parsed.kind, parsed.isFormEditorUrl) : [];
    const instructions = this.buildInstructions(parsed.kind, visibility, downloadStatus, isDriveImage);

    // Rebuild embedHtml if Drive filename refined the title
    const finalEmbedHtml =
      embedHtml && (visibility === 'public' || visibility === 'closed')
        ? buildEmbedHtml(parsed.kind, embedUrl, title)
        : embedHtml;

    return {
      ok: true,
      resource: {
        canonicalKey: parsed.canonicalKey,
        kind: parsed.kind,
        id: parsed.id,
        title,
        originalUrl: parsed.originalUrl,
        viewUrl: parsed.viewUrl,
        embedUrl,
        embedHtml: finalEmbedHtml,
        visibility,
        instructions,
        fixSteps,
        warnings,
        intent: defaultIntent,
        availableIntents,
        downloadStatus,
        downloadLabel,
        mimeType,
        sizeBytes,
      },
      downloadedFile,
    };
  }

  private buildProbeUrl(parsed: Extract<ParsedGoogleUrl, { supported: true }>): string {
    const rk = parsed.resourceKey ? `?resourcekey=${encodeURIComponent(parsed.resourceKey)}` : '';
    switch (parsed.kind) {
      case 'form':
        if (parsed.isShortLink) return parsed.originalUrl;
        return `${parsed.viewUrl}?embedded=true`;
      case 'doc':
        return parsed.isPublishedUrl
          ? parsed.viewUrl
          : `https://docs.google.com/document/d/${parsed.id}/preview${rk}`;
      case 'sheet':
        if (parsed.isPublishedUrl) return parsed.viewUrl;
        return `https://docs.google.com/spreadsheets/d/${parsed.id}/htmlembed${
          parsed.gid ? `?gid=${parsed.gid}` : ''
        }`;
      case 'slide':
        return parsed.isPublishedUrl
          ? parsed.viewUrl
          : `https://docs.google.com/presentation/d/${parsed.id}/embed?start=false&loop=false&delayms=3000`;
      case 'drive_file':
        // Preserve /open?id= so Google tells us if it's actually a Doc/Sheet/Folder
        if (/drive\.google\.com\/open\b/i.test(parsed.originalUrl)) {
          return parsed.originalUrl;
        }
        return `https://drive.google.com/file/d/${parsed.id}/view${rk}`;
    }
  }

  private buildEmbedUrl(parsed: Extract<ParsedGoogleUrl, { supported: true }>): string {
    const rk = parsed.resourceKey ? `?resourcekey=${encodeURIComponent(parsed.resourceKey)}` : '';
    switch (parsed.kind) {
      case 'form':
        return parsed.isShortLink ? parsed.viewUrl : `${parsed.viewUrl}?embedded=true`;
      case 'doc':
        return parsed.isPublishedUrl
          ? `https://docs.google.com/document/d/e/${parsed.id}/pub?embedded=true`
          : `https://docs.google.com/document/d/${parsed.id}/preview${rk}`;
      case 'sheet':
        if (parsed.isPublishedUrl) {
          return `https://docs.google.com/spreadsheets/d/e/${parsed.id}/pubhtml?widget=true&headers=false${
            parsed.gid ? `&gid=${parsed.gid}` : ''
          }`;
        }
        return `https://docs.google.com/spreadsheets/d/${parsed.id}/htmlembed${
          parsed.gid ? `?gid=${parsed.gid}` : ''
        }`;
      case 'slide':
        return parsed.isPublishedUrl
          ? `https://docs.google.com/presentation/d/e/${parsed.id}/pubembed?start=false&loop=false&delayms=3000`
          : `https://docs.google.com/presentation/d/${parsed.id}/embed?start=false&loop=false&delayms=3000`;
      case 'drive_file':
        return `https://drive.google.com/file/d/${parsed.id}/preview${rk}`;
    }
  }

  private async downloadIfApplicable(
    parsed: Extract<ParsedGoogleUrl, { supported: true }>,
    title: string,
  ): Promise<{
    status: GoogleResourceDownloadStatus;
    file?: DownloadedGoogleFile;
    label?: string;
    warning?: string;
  }> {
    // Published `/d/e/2PACX-...` URLs don't support `/export?format=...`
    if (parsed.isPublishedUrl) {
      return { status: 'not_applicable' };
    }

    const limitLabel = this.formatDownloadLimit();

    if (parsed.kind === 'doc') {
      const mdUrl = `https://docs.google.com/document/d/${parsed.id}/export?format=md`;
      const outcome = await this.fetchGoogleSafe(mdUrl, { timeoutMs: DOWNLOAD_TIMEOUT_MS });
      if (outcome.kind === 'response' && outcome.res?.ok) {
        const read = await readBoundedBytes(outcome.res, this.maxDownloadBytes);
        if (read.exceededLimit) {
          return { status: 'skipped_too_large', warning: `Document export exceeded the ${limitLabel} limit.` };
        }
        const ct = (outcome.res.headers.get('content-type') || '').toLowerCase();
        if (!ct.includes('text/html') && read.bytes.length > 0) {
          return {
            status: 'downloaded',
            file: {
              filename: `${sanitizeFilenameBase(title, 'google-doc')}.md`,
              mimeType: 'text/markdown',
              bytes: read.bytes,
            },
            label: `Text saved (${formatBytesShort(read.bytes.length)})`,
          };
        }
      }
      // Fallback to plain text export
      const txtUrl = `https://docs.google.com/document/d/${parsed.id}/export?format=txt`;
      const txtOutcome = await this.fetchGoogleSafe(txtUrl, { timeoutMs: DOWNLOAD_TIMEOUT_MS });
      if (txtOutcome.kind === 'response' && txtOutcome.res?.ok) {
        const read = await readBoundedBytes(txtOutcome.res, this.maxDownloadBytes);
        if (!read.exceededLimit && read.bytes.length > 0) {
          return {
            status: 'downloaded',
            file: {
              filename: `${sanitizeFilenameBase(title, 'google-doc')}.txt`,
              mimeType: 'text/plain',
              bytes: read.bytes,
            },
            label: `Text saved (${formatBytesShort(read.bytes.length)})`,
          };
        }
      }
      return { status: 'failed' };
    }

    if (parsed.kind === 'sheet') {
      const csvUrl = `https://docs.google.com/spreadsheets/d/${parsed.id}/export?format=csv${
        parsed.gid ? `&gid=${parsed.gid}` : ''
      }`;
      const outcome = await this.fetchGoogleSafe(csvUrl, { timeoutMs: DOWNLOAD_TIMEOUT_MS });
      if (outcome.kind === 'response' && outcome.res?.ok) {
        const read = await readBoundedBytes(outcome.res, this.maxDownloadBytes);
        if (read.exceededLimit) {
          return { status: 'skipped_too_large', warning: `Spreadsheet export exceeded the ${limitLabel} limit.` };
        }
        const ct = (outcome.res.headers.get('content-type') || '').toLowerCase();
        if (!ct.includes('text/html') && read.bytes.length > 0) {
          return {
            status: 'downloaded',
            file: {
              filename: `${sanitizeFilenameBase(title, 'google-sheet')}.csv`,
              mimeType: 'text/csv',
              bytes: read.bytes,
            },
            label: `Table saved (${formatBytesShort(read.bytes.length)})`,
          };
        }
      }
      return { status: 'failed' };
    }

    if (parsed.kind === 'slide') {
      const txtUrl = `https://docs.google.com/presentation/d/${parsed.id}/export?format=txt`;
      const outcome = await this.fetchGoogleSafe(txtUrl, { timeoutMs: DOWNLOAD_TIMEOUT_MS });
      if (outcome.kind === 'response' && outcome.res?.ok) {
        const read = await readBoundedBytes(outcome.res, this.maxDownloadBytes);
        if (!read.exceededLimit && read.bytes.length > 0) {
          const ct = (outcome.res.headers.get('content-type') || '').toLowerCase();
          if (!ct.includes('text/html')) {
            return {
              status: 'downloaded',
              file: {
                filename: `${sanitizeFilenameBase(title, 'google-slides')}.txt`,
                mimeType: 'text/plain',
                bytes: read.bytes,
              },
              label: `Slide text saved (${formatBytesShort(read.bytes.length)})`,
            };
          }
        }
      }
      return { status: 'not_applicable' };
    }

    if (parsed.kind === 'drive_file') {
      const rk = parsed.resourceKey ? `&resourcekey=${encodeURIComponent(parsed.resourceKey)}` : '';
      const dlUrl = `https://drive.usercontent.google.com/download?id=${parsed.id}&export=download&confirm=t${rk}`;
      const outcome = await this.fetchGoogleSafe(dlUrl, { timeoutMs: DOWNLOAD_TIMEOUT_MS });
      if (outcome.kind !== 'response' || !outcome.res?.ok) {
        return { status: 'failed' };
      }
      const rawCt = outcome.res.headers.get('content-type') || 'application/octet-stream';
      const ct = rawCt.split(';')[0]!.trim().toLowerCase();
      // Skip video/audio streaming files or HTML virus-scan/login interstitials
      if (ct.startsWith('video/') || ct.startsWith('audio/')) {
        try {
          await outcome.res.body?.cancel();
        } catch (err) {
          ignore(err, 'google-resources: cancel media stream', {}, 'debug');
        }
        return {
          status: 'skipped_unsupported',
          label: 'Ready to embed',
          warning: 'Video and audio files are embedded from Google Drive rather than copied into your site.',
        };
      }
      if (ct === 'text/html') {
        try {
          await outcome.res.body?.cancel();
        } catch (err) {
          ignore(err, 'google-resources: cancel html download interstitial', {}, 'debug');
        }
        return { status: 'skipped_unsupported', label: 'Ready to embed' };
      }

      const read = await readBoundedBytes(outcome.res, this.maxDownloadBytes);
      if (read.exceededLimit) {
        return {
          status: 'skipped_too_large',
          label: 'Too large to copy · Embed ready',
          warning: `This file is larger than ${limitLabel}, so it will be embedded or linked from Google Drive.`,
        };
      }
      if (read.bytes.length === 0) {
        return { status: 'failed' };
      }

      const dispName = extractDispositionFilename(outcome.res.headers.get('content-disposition'));
      const ext = extensionForMime(ct);
      const filename = dispName || `${sanitizeFilenameBase(title, 'drive-file')}${ext}`;
      const shortSize = formatBytesShort(read.bytes.length);
      const kindLabel = ct.startsWith('image/')
        ? `Image saved (${shortSize})`
        : ct === 'application/pdf'
          ? `PDF saved (${shortSize})`
          : `File saved (${shortSize})`;

      return {
        status: 'downloaded',
        file: { filename, mimeType: ct, bytes: read.bytes },
        label: kindLabel,
      };
    }

    return { status: 'not_applicable' };
  }

  private computeAvailableIntents(
    kind: GoogleResourceKind,
    visibility: GoogleResourceVisibility,
    downloadStatus: GoogleResourceDownloadStatus,
    isDriveImage: boolean,
  ): GoogleResourceIntent[] {
    if (visibility === 'private') return ['link'];
    if (kind === 'form') return ['embed', 'link'];
    if (downloadStatus === 'downloaded') {
      return isDriveImage ? ['extract', 'embed', 'link'] : ['embed', 'extract', 'link'];
    }
    return ['embed', 'link'];
  }

  private computeDefaultIntent(
    kind: GoogleResourceKind,
    visibility: GoogleResourceVisibility,
    isDriveImage: boolean,
  ): GoogleResourceIntent {
    if (visibility === 'private') return 'link';
    if (kind === 'drive_file' && isDriveImage) return 'extract';
    return 'embed';
  }

  private buildInstructions(
    kind: GoogleResourceKind,
    visibility: GoogleResourceVisibility,
    downloadStatus: GoogleResourceDownloadStatus,
    isDriveImage: boolean,
  ): string {
    if (visibility === 'private') {
      return 'Website visitors cannot view this yet. Update sharing in Google and click Recheck access, or add it as a link button for signed-in visitors.';
    }
    if (visibility === 'not_found') {
      return 'Google could not find this item. Check that the link is complete and the file has not been deleted.';
    }
    if (visibility === 'error') {
      return 'Could not verify this link right now. You can recheck access or still attach it as a link.';
    }
    switch (kind) {
      case 'form':
        return visibility === 'closed'
          ? 'This form is currently closed to new responses. Reopen it in Google Forms before embedding if you want visitors to submit.'
          : 'Anyone can submit this form without signing in. Copy the embed code above, or click Send below for Halley to add it to your page.';
      case 'sheet':
        return downloadStatus === 'downloaded'
          ? 'Edits in Google Sheets sync automatically when embedded. Or choose Import table to turn the spreadsheet into a mobile-friendly table.'
          : 'Edits you make in Google Sheets appear automatically on your website when embedded.';
      case 'doc':
        return downloadStatus === 'downloaded'
          ? 'Document text is saved and ready. Embed the live doc, or choose Import text so Halley writes it directly into your page design.'
          : 'Visitors can read this document right on your page without leaving your website.';
      case 'slide':
        return 'Visitors can click through your slides directly on the page in a 16:9 viewer.';
      case 'drive_file':
        if (isDriveImage) {
          return 'Image downloaded and ready. Halley will optimize and add it cleanly to your site images instead of linking to Google Drive.';
        }
        return downloadStatus === 'downloaded'
          ? 'File downloaded and verified. Embed the Google Drive preview, host the file directly on your site, or add a download button.'
          : 'Verified for public viewing. Embed the Google Drive preview or add a download button.';
    }
  }
}
