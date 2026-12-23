/**
 * Installs fonts into a site for the agent's `add_font` tool, from Google Fonts or from font files
 * attached in chat. Both end the same way: files plus their `@font-face` rules under
 * `src/fonts/<slug>/`, a `--font-<slug>` token and `font-<slug>` class, and an Edit Mode preset in
 * `.halley.json`.
 *
 * Fonts are installed whole (every weight, italic and alphabet) and never trimmed: Google already
 * splits each font by `unicode-range`, so a visitor only downloads the pieces a page uses.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { resolveRepoStylePresets, type ResolvedFontPreset } from '@halley/astro-dev-edit';
import { pathExists, readFileOr, writeFileAtomic } from './fs-util.js';
import { ignoreExpected } from './log.js';

const GOOGLE_METADATA_URL = 'https://fonts.google.com/metadata/fonts';
const GOOGLE_CSS_URL = 'https://fonts.googleapis.com/css2';
/** Google serves woff2 with unicode-range pieces only to browsers it recognises as modern. */
const BROWSER_UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const FETCH_TIMEOUT_MS = 30_000;
const DOWNLOAD_CONCURRENCY = 12;
const MAX_FAMILY_BYTES = 40 * 1024 * 1024;
const MAX_FAMILIES_PER_CALL = 4;
/** Visitors download an uploaded font file whole, so a very large one (usually Chinese) is refused. */
export const MAX_UPLOADED_FONT_BYTES = 4 * 1024 * 1024;
/** `@font-face` rules larger than this are kept off pages that don't use the font (Chinese: ~110 KB). */
const SITE_WIDE_CSS_MAX_BYTES = 48 * 1024;
/** Edit Mode reads at most this many font presets (see `parseCuratedFonts`). */
const MAX_FONT_PRESETS = 12;

export const FONT_FILE_RE = /\.(?:woff2|woff|ttf|otf)$/i;

/** A problem to tell the user about, as opposed to a bug. */
export class FontInstallError extends Error {}

export type FontCategory = 'sans' | 'serif' | 'mono' | 'display' | 'handwriting';

const FALLBACK_STACK: Record<FontCategory, string> = {
  sans: 'ui-sans-serif, system-ui, sans-serif',
  serif: 'ui-serif, Georgia, serif',
  mono: 'ui-monospace, SFMono-Regular, monospace',
  display: 'ui-sans-serif, system-ui, sans-serif',
  handwriting: 'cursive',
};

interface FontFace {
  file: string;
  format: 'woff2' | 'woff';
  /** "400", or "100 900" for a variable font. */
  weight: string;
  style: 'normal' | 'italic';
  unicodeRange?: string;
}

interface FontFamily {
  family: string;
  category: FontCategory;
  source: string;
  faces: FontFace[];
  files: Map<string, Uint8Array>;
}

export interface InstalledFont {
  family: string;
  slug: string;
  className: string;
  cssFile: string;
  fileCount: number;
  totalBytes: number;
  /** "400", "700 italic", "100–900" ... */
  styles: string[];
  /** The stylesheet that now loads the font on every page; null when a page or layout must import `cssFile`. */
  loadedBy: string | null;
  /** The font is too large to load on every page. */
  perPage: boolean;
  inPicker: boolean;
  pairedWith?: { className: string; lang: string };
  notes: string[];
}

export function fontSlug(family: string): string {
  return family
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

// ---------------------------------------------------------------------------------------------
// Google Fonts
// ---------------------------------------------------------------------------------------------

/**
 * Family names in what the user sent: a specimen page, a share link, embed code, a css2 URL, or
 * just a name. Weights in the link are ignored, because the whole font is installed.
 */
export function parseGoogleFontRequest(input: string): string[] {
  const names: string[] = [];
  const add = (raw: string) => {
    const name = raw.split(':')[0]!.replace(/\+/g, ' ').replace(/\s+/g, ' ').trim();
    if (name && !names.some((n) => n.toLowerCase() === name.toLowerCase())) names.push(name);
  };
  const urls = input.match(/https?:\/\/fonts\.(?:google|googleapis)\.com\/[^\s"'<>)]+/gi) ?? [];
  for (const raw of urls) {
    let url: URL;
    try {
      url = new URL(raw.replace(/&amp;/g, '&'));
    } catch (err) {
      ignoreExpected(err, 'fonts: malformed Google Fonts link');
      continue;
    }
    const specimen = /\/specimen\/([^/]+)/.exec(url.pathname);
    if (specimen) {
      try {
        add(decodeURIComponent(specimen[1]!));
      } catch (err) {
        ignoreExpected(err, 'fonts: malformed Google Fonts specimen name');
      }
    }
    for (const key of ['family', 'selection.family']) {
      for (const value of url.searchParams.getAll(key)) value.split('|').forEach(add);
    }
  }
  if (urls.length === 0 && !/[<>{}]|:\/\//.test(input)) add(input);
  return names;
}

interface GoogleFamilyMeta {
  family: string;
  category: string;
  fonts: Record<string, unknown>;
  axes?: Array<{ tag: string; min: number; max: number }>;
}

/** The css2 `family` value asking for every weight and italic the font has. */
export function googleFamilyQuery(meta: GoogleFamilyMeta): string {
  const keys = Object.keys(meta.fonts);
  const weights = (italic: boolean) =>
    keys
      .filter((k) => k.endsWith('i') === italic)
      .map((k) => Number.parseInt(k, 10))
      .sort((a, b) => a - b);
  const axis = meta.axes?.find((a) => a.tag === 'wght');
  const values = (italic: boolean): Array<string | number> =>
    weights(italic).length === 0 ? [] : axis ? [`${axis.min}..${axis.max}`] : weights(italic);
  const upright = values(false);
  const italic = values(true);
  const name = encodeURIComponent(meta.family).replace(/%20/g, '+');
  if (italic.length === 0) return `${name}:wght@${upright.join(';')}`;
  return `${name}:ital,wght@${[...upright.map((w) => `0,${w}`), ...italic.map((w) => `1,${w}`)].join(';')}`;
}

function googleCategory(raw: string): FontCategory {
  const c = raw.toLowerCase();
  if (c.includes('sans')) return 'sans';
  if (c.includes('serif')) return 'serif';
  if (c.includes('mono')) return 'mono';
  return c.includes('hand') ? 'handwriting' : 'display';
}

async function fetchOk(fetchFn: typeof fetch, url: string, what: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetchFn(url, { headers: { 'User-Agent': BROWSER_UA }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (err) {
    throw new FontInstallError(`Could not reach Google Fonts to get ${what} (${(err as Error).message}). Nothing was changed; try again in a moment.`);
  }
  if (!res.ok) throw new FontInstallError(`Google Fonts returned an error (${res.status}) for ${what}. Nothing was changed.`);
  return res;
}

async function mapLimit<T>(items: T[], limit: number, fn: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) await fn(items[next++]!);
    }),
  );
}

export function parseGoogleCss(css: string): Array<{ url: string; subset: string; weight: string; style: 'normal' | 'italic'; unicodeRange?: string }> {
  const out: ReturnType<typeof parseGoogleCss> = [];
  // A comment names the alphabet of a rule (`/* latin */`); the many pieces of a Chinese font have none
  const re = /(?:\/\*\s*([a-z0-9-]+)\s*\*\/\s*)?@font-face\s*\{([^}]*)\}/gi;
  for (const m of css.matchAll(re)) {
    const body = m[2]!;
    const prop = (name: string) => new RegExp(`${name}\\s*:\\s*([^;]+);`).exec(body)?.[1]?.trim();
    const url = /url\((https:\/\/fonts\.gstatic\.com\/[^)\s]+\.woff2)\)/.exec(body)?.[1];
    if (!url) continue;
    const range = prop('unicode-range');
    out.push({
      url,
      subset: m[1]?.toLowerCase() ?? 'part',
      weight: /^\d+(?: \d+)?$/.test(prop('font-weight') ?? '') ? prop('font-weight')! : '400',
      style: prop('font-style') === 'italic' ? 'italic' : 'normal',
      ...(range && /^[U+0-9A-Fa-f?,\s-]+$/.test(range) ? { unicodeRange: range } : {}),
    });
  }
  return out;
}

async function downloadGoogleFamily(meta: GoogleFamilyMeta, fetchFn: typeof fetch): Promise<FontFamily> {
  const css = await (await fetchOk(fetchFn, `${GOOGLE_CSS_URL}?family=${googleFamilyQuery(meta)}&display=swap`, meta.family)).text();
  const parsed = parseGoogleCss(css);
  if (parsed.length === 0) throw new FontInstallError(`Google Fonts returned no usable files for ${meta.family}. Nothing was changed.`);

  const slug = fontSlug(meta.family);
  const nameByUrl = new Map<string, string>();
  const taken = new Set<string>();
  const faces = parsed.map((p): FontFace => {
    let file = nameByUrl.get(p.url);
    if (!file) {
      const base = `${slug}-${p.subset}-${p.weight.replace(' ', '-')}${p.style === 'italic' ? '-italic' : ''}`;
      file = `${base}.woff2`;
      for (let n = 2; taken.has(file); n++) file = `${base}-${n}.woff2`;
      taken.add(file);
      nameByUrl.set(p.url, file);
    }
    return { file, format: 'woff2', weight: p.weight, style: p.style, unicodeRange: p.unicodeRange };
  });

  const files = new Map<string, Uint8Array>();
  let total = 0;
  await mapLimit([...nameByUrl], DOWNLOAD_CONCURRENCY, async ([url, file]) => {
    const bytes = new Uint8Array(await (await fetchOk(fetchFn, url, meta.family)).arrayBuffer());
    if (detectFontFormat(bytes) !== 'woff2') throw new FontInstallError(`Google Fonts sent a damaged file for ${meta.family}. Nothing was changed.`);
    total += bytes.length;
    if (total > MAX_FAMILY_BYTES) throw new FontInstallError(`${meta.family} is too large to install (over ${MAX_FAMILY_BYTES / 1024 / 1024} MB). Nothing was changed.`);
    files.set(file, bytes);
  });
  return {
    family: meta.family,
    category: googleCategory(meta.category),
    source: `https://fonts.google.com/specimen/${encodeURIComponent(meta.family).replace(/%20/g, '+')}`,
    faces,
    files,
  };
}

function closeNames(wanted: string, all: GoogleFamilyMeta[]): string[] {
  const words = wanted.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
  return all
    .map((f) => ({ name: f.family, hits: words.filter((w) => f.family.toLowerCase().includes(w)).length }))
    .filter((f) => f.hits > 0)
    .sort((a, b) => b.hits - a.hits || a.name.length - b.name.length)
    .slice(0, 5)
    .map((f) => f.name);
}

async function resolveGoogleFamilies(input: string, fetchFn: typeof fetch): Promise<FontFamily[]> {
  const wanted = parseGoogleFontRequest(input);
  if (wanted.length === 0) throw new FontInstallError('No font was found in that link. Send the link of a font page such as https://fonts.google.com/specimen/Lora, or the font name.');
  if (wanted.length > MAX_FAMILIES_PER_CALL) {
    throw new FontInstallError(`That link has ${wanted.length} fonts (${wanted.join(', ')}). Install at most ${MAX_FAMILIES_PER_CALL} at a time; ask the user which ones they want.`);
  }
  const text = await (await fetchOk(fetchFn, GOOGLE_METADATA_URL, 'the list of fonts')).text();
  let all: GoogleFamilyMeta[];
  try {
    // The response may start with the `)]}'` guard Google puts on some JSON
    all = (JSON.parse(text.slice(text.indexOf('{'))) as { familyMetadataList: GoogleFamilyMeta[] }).familyMetadataList;
    if (!Array.isArray(all)) throw new Error('no family list');
  } catch (err) {
    ignoreExpected(err, 'fonts: unreadable Google Fonts list');
    throw new FontInstallError('Google Fonts sent a font list Halley could not read. Nothing was changed.');
  }
  const metas = wanted.map((name) => {
    const meta = all.find((f) => f.family.toLowerCase() === name.toLowerCase());
    if (meta) return meta;
    const close = closeNames(name, all);
    throw new FontInstallError(
      `"${name}" is not on Google Fonts.${close.length ? ` Similar names there: ${close.join(', ')}.` : ''} If it is a commercial font, the user can attach the font file instead. Nothing was changed.`,
    );
  });
  const out: FontFamily[] = [];
  for (const meta of metas) out.push(await downloadGoogleFamily(meta, fetchFn));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Attached font files
// ---------------------------------------------------------------------------------------------

export function detectFontFormat(bytes: Uint8Array): 'woff2' | 'woff' | 'sfnt' | null {
  const tag = Buffer.from(bytes.subarray(0, 4)).toString('latin1');
  if (tag === 'wOF2') return 'woff2';
  if (tag === 'wOFF') return 'woff';
  return tag === '\0\x01\0\0' || tag === 'OTTO' || tag === 'true' ? 'sfnt' : null;
}

const WEIGHT_WORDS: Array<[string, string]> = [
  ['(?:extra|ultra)[-_ ]?light', '200'],
  ['(?:semi|demi)[-_ ]?bold', '600'],
  ['(?:extra|ultra)[-_ ]?bold', '800'],
  ['thin|hairline', '100'],
  ['light', '300'],
  ['regular|normal|roman|book', '400'],
  ['medium', '500'],
  ['bold', '700'],
  ['black|heavy', '900'],
  ['variablefont[_-]?[a-z,]*|variable|vf|\\[[a-z,]+\\]', '100 900'],
];
const WEIGHT_ALT = `${WEIGHT_WORDS.map(([re]) => re).join('|')}|[1-9]00`;
// "Brand-BoldItalic", "brand_sans-700", "Brand Sans Bold"
const SEPARATED_STYLE_RE = new RegExp(`^(.+?)[-_ ]+(${WEIGHT_ALT})?[-_ ]?(italic|oblique)?$`, 'i');
// "BrandSansBold": the style must start at a capital, so "Highlight" stays a name
const JOINED_STYLE_RE = new RegExp(`^(.*?[a-z0-9])(?=[A-Z\\[])(${WEIGHT_ALT})?(italic|oblique)?$`, 'i');

/** Font name, weight and style from a file name such as `BrandSans-BoldItalic.woff2`. */
export function parseFontFilename(filename: string): { family: string; weight: string; style: 'normal' | 'italic' } {
  const stem = path.basename(filename).replace(FONT_FILE_RE, '').replace(/[-_ ]?webfont$/i, '')
    // Google's own downloads: "Lora-Italic-VariableFont_wght"
    .replace(/[-_](italic)[-_](variablefont.*)$/i, '-$2-$1');
  let match = SEPARATED_STYLE_RE.exec(stem);
  if (!match || (!match[2] && !match[3])) {
    match = JOINED_STYLE_RE.exec(stem);
    // The `i` flag also applies to the lookahead, so check the capital here
    if (match && !/^[A-Z[]/.test(stem.slice(match[1]!.length))) match = null;
  }
  const word = match?.[2];
  const weight = word
    ? /^[1-9]00$/.test(word)
      ? word
      : WEIGHT_WORDS.find(([re]) => new RegExp(`^(?:${re})$`, 'i').test(word))![1]
    : '400';
  const family = (match && (match[2] || match[3]) ? match[1]! : stem)
    .replace(/[-_]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[a-z]/, (c) => c.toUpperCase());
  return { family, weight, style: match?.[3] ? 'italic' : 'normal' };
}

/** Compresses TTF/OTF to woff2 (no characters are dropped), off the main thread: it takes seconds. */
export function toWoff2(bytes: Uint8Array): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      `const { parentPort, workerData } = require('node:worker_threads');
       const { createRequire } = require('node:module');
       createRequire(workerData.from)('wawoff2').compress(workerData.bytes).then((out) => parentPort.postMessage(out));`,
      { eval: true, workerData: { bytes, from: import.meta.url } },
    );
    worker.once('message', (out: Uint8Array) => {
      resolve(out);
      void worker.terminate();
    });
    worker.once('error', reject);
    worker.once('exit', () => reject(new Error('font conversion stopped early')));
  });
}

export interface UploadedFontFile {
  filename: string;
  bytes: Uint8Array;
}

async function familyFromFiles(uploads: UploadedFontFile[], name: string | undefined, category: FontCategory): Promise<FontFamily> {
  const parsed = uploads.map((u) => ({ ...u, ...parseFontFilename(u.filename) }));
  const family = (name?.trim() || parsed[0]!.family).replace(/["\\;{}<>\r\n]/g, '').slice(0, 80);
  const slug = fontSlug(family);
  if (!slug) throw new FontInstallError('The font needs a name with letters or numbers in it. Pass one as `name`. Nothing was changed.');
  if (!name) {
    const others = parsed.filter((p) => p.family.toLowerCase() !== family.toLowerCase());
    if (others.length > 0) {
      throw new FontInstallError(
        `These files look like different fonts (${[...new Set(parsed.map((p) => p.family))].join(', ')}). Install each font with its own call, or pass \`name\` if they are one font. Nothing was changed.`,
      );
    }
  }
  const faces: FontFace[] = [];
  const files = new Map<string, Uint8Array>();
  for (const p of parsed) {
    const format = detectFontFormat(p.bytes);
    if (!format) throw new FontInstallError(`${p.filename} is not a font file a website can use. Ask for a .woff2, .woff, .ttf or .otf file. Nothing was changed.`);
    if (p.bytes.length > MAX_UPLOADED_FONT_BYTES) {
      throw new FontInstallError(
        `${p.filename} is ${(p.bytes.length / 1024 / 1024).toFixed(1)} MB, and every visitor would have to download all of it (the limit is ${MAX_UPLOADED_FONT_BYTES / 1024 / 1024} MB). Offer a similar font from Google Fonts, which is delivered in small pieces. Nothing was changed.`,
      );
    }
    if (faces.some((f) => f.weight === p.weight && f.style === p.style)) {
      throw new FontInstallError(`Two of these files are both the ${p.weight}${p.style === 'italic' ? ' italic' : ''} style. Ask which one to use. Nothing was changed.`);
    }
    let bytes = p.bytes;
    if (format === 'sfnt') {
      try {
        bytes = await toWoff2(p.bytes);
      } catch (err) {
        ignoreExpected(err, 'fonts: uploaded font could not be converted');
        throw new FontInstallError(`${p.filename} could not be read; the file may be damaged. Nothing was changed.`);
      }
    }
    const ext = format === 'woff' ? 'woff' : 'woff2';
    const file = `${slug}-${p.weight.replace(' ', '-')}${p.style === 'italic' ? '-italic' : ''}.${ext}`;
    files.set(file, bytes);
    faces.push({ file, format: ext, weight: p.weight, style: p.style });
  }
  return { family, category, source: UPLOAD_SOURCE, faces, files };
}

// ---------------------------------------------------------------------------------------------
// Writing into the site
// ---------------------------------------------------------------------------------------------

/** Chinese, Japanese and Korean fonts draw shared characters differently, so each belongs to a language. */
export function cjkLanguage(family: string): { lang: string; selector: string } | null {
  const suffix = /\b(SC|TC|HK|JP|KR)$/.exec(family)?.[1];
  switch (suffix) {
    case 'SC':
      return { lang: 'zh-Hans', selector: ':lang(zh-Hans), :lang(zh-CN), :lang(zh-SG)' };
    case 'TC':
      return { lang: 'zh-Hant', selector: ':lang(zh-Hant), :lang(zh-TW)' };
    case 'HK':
      return { lang: 'zh-HK', selector: ':lang(zh-HK), :lang(zh-Hant-HK)' };
    case 'JP':
      return { lang: 'ja', selector: ':lang(ja)' };
    case 'KR':
      return { lang: 'ko', selector: ':lang(ko)' };
    default:
      return null;
  }
}

const UPLOAD_SOURCE = 'uploaded in chat';
const HALLEY_MARK = 'Added by Halley.';

/** What an earlier add_font wrote for this font; null when the folder is new or not Halley's. */
async function readInstalled(cssPath: string): Promise<{ faces: FontFace[]; pairings: string[] } | null> {
  const css = await readFileOr(cssPath, null, 'fonts: read an earlier install');
  if (!css?.includes(HALLEY_MARK)) return null;
  const faces: FontFace[] = [];
  for (const [, body] of css.matchAll(/@font-face \{([^}]*)\}/g)) {
    const m = /font-style: (normal|italic);[\s\S]*font-weight: ([\d ]+);[\s\S]*url\("\.\/([\w.-]+)"\) format\("(woff2|woff)"\)/.exec(body!);
    if (m) faces.push({ style: m[1] as FontFace['style'], weight: m[2]!, file: m[3]!, format: m[4] as FontFace['format'] });
  }
  return { faces, pairings: [...css.matchAll(/^:lang\([^{]*\{[^}]*\}\n/gm)].map((m) => m[0]) };
}

function fontFaceCss(font: FontFamily): string {
  const rules = font.faces.map((f) =>
    [
      '@font-face {',
      `  font-family: "${font.family}";`,
      `  font-style: ${f.style};`,
      `  font-weight: ${f.weight};`,
      '  font-display: swap;',
      `  src: url("./${f.file}") format("${f.format}");`,
      ...(f.unicodeRange ? [`  unicode-range: ${f.unicodeRange};`] : []),
      '}',
    ].join('\n'),
  );
  return `/* ${font.family} (${font.source}). ${HALLEY_MARK} */\n${rules.join('\n')}\n`;
}

async function listCss(dir: string, depth = 0): Promise<string[]> {
  if (depth > 4 || !(await pathExists(dir, 'fonts: probe css folder'))) return [];
  const out: string[] = [];
  for (const e of await fs.readdir(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.') || e.name === 'node_modules') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...(await listCss(full, depth + 1)));
    else if (/\.css$/i.test(e.name)) out.push(full);
  }
  return out;
}

const TAILWIND_V4_RE = /@import\s+['"]tailwindcss(?:\/[^'"]*)?['"]/;

/** The stylesheet every page loads: the one that sets up Tailwind, else one with a conventional name. */
async function findSiteCss(repoRoot: string): Promise<{ file: string; tailwindV4: boolean } | null> {
  const files = (await listCss(path.join(repoRoot, 'src'))).filter((f) => !f.includes(`${path.sep}src${path.sep}fonts${path.sep}`)).sort();
  const texts = await Promise.all(files.map((f) => fs.readFile(f, 'utf8')));
  const v4 = files.find((_, i) => TAILWIND_V4_RE.test(texts[i]!));
  if (v4) return { file: v4, tailwindV4: true };
  const file =
    files.find((_, i) => /@tailwind\s+(?:base|utilities)\b/.test(texts[i]!)) ??
    files.find((f) => /^(?:globals?|main|site|styles?|base|index|app)\.css$/i.test(path.basename(f)));
  return file ? { file, tailwindV4: false } : null;
}

/** Adds `@import` after the file's existing imports (CSS ignores an `@import` that follows other rules). */
export function addCssImport(css: string, specifier: string): string {
  if (css.includes(`"${specifier}"`) || css.includes(`'${specifier}'`)) return css;
  const line = `@import "${specifier}";\n`;
  // Blank out comments, keeping offsets, so a commented-out import is not matched
  const visible = css.replace(/\/\*[\s\S]*?\*\//g, (m) => ' '.repeat(m.length));
  let end = 0;
  for (const m of visible.matchAll(/@(?:import|charset)\s[^;{]*;/g)) end = m.index + m[0].length;
  if (end === 0) return line + css;
  return `${css.slice(0, end)}\n${line.trimEnd()}${css.slice(end)}`;
}

/** Adds or replaces the token (and, without Tailwind 4, the class) that names the font. */
export function addFontToken(css: string, slug: string, stack: string, tailwindV4: boolean): string {
  const existing = new RegExp(`(--font-${slug}\\s*:\\s*)[^;]+;`);
  if (existing.test(css)) return css.replace(existing, (_m, head: string) => `${head}${stack};`);
  const block = tailwindV4
    ? `@theme {\n  --font-${slug}: ${stack};\n}\n`
    : `:root {\n  --font-${slug}: ${stack};\n}\n.font-${slug} {\n  font-family: var(--font-${slug});\n}\n`;
  return `${css.trimEnd()}\n\n${block}`;
}

/** Adds the entry in place, so the file keeps its own formatting; null when that would not give `expected`. */
function appendFontPreset(raw: string, preset: ResolvedFontPreset, expected: string): string | null {
  const last = /("fonts"\s*:\s*\[[^\]]*\})(\s*\])/.exec(raw);
  if (!last) return null;
  const indent = /\n([ \t]*)\{[^{]*$/.exec(last[1]!)?.[1] ?? '      ';
  const entry = JSON.stringify(preset, null, 2).replace(/\n/g, `\n${indent}`);
  const at = last.index + last[1]!.length;
  const text = `${raw.slice(0, at)},\n${indent}${entry}${raw.slice(at)}`;
  try {
    return JSON.stringify(JSON.parse(text), null, 2) === expected ? text : null;
  } catch (err) {
    ignoreExpected(err, 'fonts: could not add the preset in place');
    return null;
  }
}

/** Adds the font to Edit Mode's picker. A first entry keeps the fonts the picker already offered. */
async function addPickerPreset(repoRoot: string, shown: ResolvedFontPreset[], preset: { id: string; label: string; className: string; cssFamily: string }): Promise<string | null> {
  const file = path.join(repoRoot, '.halley.json');
  const raw = await readFileOr(file, null, 'fonts: read .halley.json');
  let config: Record<string, unknown> = {};
  if (raw !== null) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
      config = parsed as Record<string, unknown>;
    } catch (err) {
      ignoreExpected(err, 'fonts: .halley.json is not valid JSON');
      return '`.halley.json` is not valid JSON, so the font was not added to the Font menu. Fix the file, then run add_font again.';
    }
  }
  const editor = config.editor && typeof config.editor === 'object' ? (config.editor as Record<string, unknown>) : {};
  // `editor.fonts` replaces the automatic list, so start it from what the picker shows today
  const current = Array.isArray(editor.fonts) ? (editor.fonts as ResolvedFontPreset[]) : shown;
  const fonts = current.filter((f) => f.id !== preset.id);
  if (fonts.length >= MAX_FONT_PRESETS) {
    return `The Font menu already has ${MAX_FONT_PRESETS} fonts, the most it can show, so this one was not added to it. Ask the user which font to take out of \`editor.fonts\` in \`.halley.json\`.`;
  }
  const at = current.findIndex((f) => f.id === preset.id);
  fonts.splice(at === -1 ? fonts.length : at, 0, preset);
  const next = JSON.stringify({ ...config, editor: { ...editor, fonts } }, null, 2);
  await writeFileAtomic(file, (raw !== null && at === -1 && appendFontPreset(raw, preset, next)) || `${next}\n`);
  return null;
}

function styleNames(faces: FontFace[]): string[] {
  return [...new Set(faces.map((f) => `${f.weight.replace(' ', '–')}${f.style === 'italic' ? ' italic' : ''}`))];
}

async function installFamily(repoRoot: string, font: FontFamily, pairWith: string | undefined): Promise<InstalledFont> {
  const slug = fontSlug(font.family);
  const className = `font-${slug}`;
  const notes: string[] = [];
  // Read before the CSS changes: a new token would replace the picker's automatic list
  const shownFonts = (await resolveRepoStylePresets(repoRoot)).fonts;
  const siteCss = await findSiteCss(repoRoot);
  const dirRel = `src/fonts/${slug}`;
  const dir = path.join(repoRoot, dirRel);
  const cssFile = `${dirRel}/${slug}.css`;
  const earlier = await readInstalled(path.join(repoRoot, cssFile));
  if (!earlier && (await pathExists(dir, 'fonts: probe font folder'))) {
    throw new FontInstallError(`${dirRel}/ already exists and was not made by this tool, so it was left alone. Look at what is in it before going on. Nothing was changed.`);
  }
  // Attached files add to the styles attached before (Bold today, Regular last week)
  if (earlier && font.source === UPLOAD_SOURCE) {
    font.faces.push(...earlier.faces.filter((e) => !font.faces.some((f) => f.weight === e.weight && f.style === e.style)));
  }
  let css = fontFaceCss(font);
  const perPage = css.length > SITE_WIDE_CSS_MAX_BYTES;
  const language = cjkLanguage(font.family);

  // A partner font adds its characters to another font's stack, only where the text is in its language.
  // The rule lives in the partner's own file, so pages without that language are unaffected.
  let pairedWith: InstalledFont['pairedWith'];
  if (pairWith) {
    if (!language) throw new FontInstallError(`pairWith is only for Chinese, Japanese and Korean fonts whose name ends in SC, TC, HK, JP or KR; ${font.family} is not one. Nothing was changed.`);
    const target = pairWith.trim().replace(/^font-/, '').toLowerCase();
    const preset = shownFonts.find((f) => f.className === `font-${target}` || f.id === target || f.label.toLowerCase() === target);
    if (!preset?.cssFamily || !/^font-[a-z0-9-]+$/i.test(preset.className)) {
      throw new FontInstallError(`No installed font called "${pairWith}" to pair with. Add that font first. Nothing was changed.`);
    }
    const [first, ...rest] = preset.cssFamily.split(',').map((s) => s.trim());
    const stack = [first, `"${font.family}"`, ...rest.filter((s) => s !== `"${font.family}"`)].join(', ');
    css += `\n${language.selector} {\n  --${preset.className}: ${stack};\n}\n`;
    pairedWith = { className: preset.className, lang: language.lang };
  }
  for (const rule of earlier?.pairings ?? []) {
    if (!pairedWith || !rule.includes(`--${pairedWith.className}:`)) css += `\n${rule}`;
  }

  await fs.mkdir(dir, { recursive: true });
  for (const [file, bytes] of font.files) await writeFileAtomic(path.join(dir, file), Buffer.from(bytes));
  // Files only the earlier install used
  for (const { file } of earlier?.faces ?? []) {
    if (!font.faces.some((f) => f.file === file)) await fs.rm(path.join(dir, file), { force: true });
  }
  const stack = `"${font.family}", ${FALLBACK_STACK[font.category]}`;
  // With no site stylesheet to hold the token, the font's own file carries it
  if (!siteCss) css = addFontToken(css, slug, stack, false);
  await writeFileAtomic(path.join(repoRoot, cssFile), css);

  if (siteCss) {
    let text = await fs.readFile(siteCss.file, 'utf8');
    if (!perPage) {
      const rel = path.relative(path.dirname(siteCss.file), path.join(repoRoot, cssFile)).split(path.sep).join('/');
      text = addCssImport(text, rel.startsWith('.') ? rel : `./${rel}`);
    }
    await writeFileAtomic(siteCss.file, addFontToken(text, slug, stack, siteCss.tailwindV4));
  }

  // A font that is not loaded on every page would look broken when picked on the others
  let inPicker = false;
  if (!perPage) {
    const problem = await addPickerPreset(repoRoot, shownFonts, { id: slug, label: font.family, className, cssFamily: stack });
    if (problem) notes.push(problem);
    inPicker = !problem;
  }

  return {
    family: font.family,
    slug,
    className,
    cssFile,
    fileCount: font.files.size,
    totalBytes: [...font.files.values()].reduce((n, b) => n + b.length, 0),
    styles: styleNames(font.faces),
    loadedBy: siteCss && !perPage ? path.relative(repoRoot, siteCss.file).split(path.sep).join('/') : null,
    perPage,
    inPicker,
    ...(pairedWith ? { pairedWith } : {}),
    notes,
  };
}

export interface AddFontRequest {
  /** A Google Fonts link, embed code or font name. */
  google?: string;
  files?: UploadedFontFile[];
  /** For files: the font's name, when the file names don't give a good one. */
  name?: string;
  category?: FontCategory;
  /** For a Chinese, Japanese or Korean font: an installed font whose missing characters it supplies. */
  pairWith?: string;
}

/** Everything is downloaded and checked before the first file is written. */
export async function addFonts(repoRoot: string, req: AddFontRequest, fetchFn: typeof fetch = fetch): Promise<InstalledFont[]> {
  const hasFiles = Boolean(req.files?.length);
  if (hasFiles === Boolean(req.google?.trim())) throw new FontInstallError('Give either a Google Fonts link or name, or attached font files.');
  const families = hasFiles
    ? [await familyFromFiles(req.files!, req.name, req.category ?? 'sans')]
    : await resolveGoogleFamilies(req.google!, fetchFn);
  const out: InstalledFont[] = [];
  for (const family of families) out.push(await installFamily(repoRoot, family, req.pairWith));
  return out;
}

/** What the agent is told after an install, including what it still has to do. */
export function describeInstalledFont(f: InstalledFont): string {
  const lines = [
    `Installed ${f.family}: ${f.fileCount} file${f.fileCount === 1 ? '' : 's'}, ${Math.max(1, Math.round(f.totalBytes / 1024))} KB in ${path.posix.dirname(f.cssFile)}/. Styles: ${f.styles.join(', ')}.`,
    `Use it with the class \`${f.className}\` or \`font-family: var(--${f.className})\`.`,
  ];
  if (f.perPage) {
    lines.push(
      `This font is large, so it is NOT loaded on every page and is not in the Font menu. On each page that uses it, add \`import '<relative path>/${f.cssFile}';\` to the frontmatter.`,
    );
  } else if (f.loadedBy) {
    lines.push(`It is loaded on every page through ${f.loadedBy}.`);
  } else {
    lines.push(`The site has no shared stylesheet, so nothing loads it yet: import ${f.cssFile} in the shared layout's frontmatter.`);
  }
  if (f.inPicker) lines.push('It is now in the Font menu in Edit mode.');
  if (f.pairedWith) {
    lines.push(`Text using \`${f.pairedWith.className}\` inside lang="${f.pairedWith.lang}" now uses ${f.family} for the characters that font lacks.`);
  }
  const language = cjkLanguage(f.family);
  if (language) lines.push(`Mark the page's <html> or section with lang="${language.lang}", so browsers draw the characters correctly.`);
  lines.push(...f.notes, 'No text has changed font yet. Apply it where the user asked, then check it with screenshot_page.');
  return lines.join('\n');
}
