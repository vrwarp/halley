import fs from 'node:fs/promises';
import path from 'node:path';
import { ignoreMissingPath, warnUnexpected } from './diagnostics.js';

export interface ResolvedFontPreset {
  id: string;
  label: string;
  className: string;
  cssFamily?: string;
}

export interface ResolvedTextSizePreset {
  id: string;
  label: string;
  className: string;
}

export interface ResolvedTextColorPreset {
  id: string;
  label: string;
  className: string;
  swatch: string;
}

export interface ResolvedStylePresets {
  hasTailwind: boolean;
  source: 'halley-json' | 'auto-discovered' | 'none';
  fonts: ResolvedFontPreset[];
  textSizes: ResolvedTextSizePreset[];
  textColors: ResolvedTextColorPreset[];
}

export interface ScopedStyleLocks {
  fontLocked: boolean;
  sizeLocked: boolean;
  colorLocked: boolean;
}

const SAFE_CLASS_TOKEN_RE = /^[a-zA-Z0-9_:/[\]().%#-]+$/;
const SAFE_CSS_COLOR_RE = /^(?:#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla|oklch|oklab)\([^;{}<>]+\)|[a-zA-Z]{3,24})$/;

const STANDARD_TAILWIND_FONTS: ResolvedFontPreset[] = [
  { id: 'sans', label: 'Sans', className: 'font-sans', cssFamily: 'ui-sans-serif, system-ui, sans-serif' },
  { id: 'serif', label: 'Serif', className: 'font-serif', cssFamily: 'ui-serif, Georgia, serif' },
  { id: 'mono', label: 'Mono', className: 'font-mono', cssFamily: 'ui-monospace, SFMono-Regular, monospace' },
];

export const DEFAULT_TEXT_SIZE_PRESETS: ResolvedTextSizePreset[] = [
  { id: 'sm', label: 'Small', className: 'text-sm' },
  { id: 'base', label: 'Normal', className: 'text-base' },
  { id: 'lg', label: 'Large', className: 'text-lg' },
  { id: '2xl', label: 'Heading', className: 'text-2xl' },
  { id: '4xl', label: 'Display', className: 'text-4xl' },
];

const NON_COLOR_TEXT_UTILITIES = new Set([
  'text-left',
  'text-center',
  'text-right',
  'text-justify',
  'text-start',
  'text-end',
  'text-wrap',
  'text-nowrap',
  'text-balance',
  'text-pretty',
  'text-ellipsis',
  'text-clip',
  'text-xs',
  'text-sm',
  'text-base',
  'text-lg',
  'text-xl',
  'text-2xl',
  'text-3xl',
  'text-4xl',
  'text-5xl',
  'text-6xl',
  'text-7xl',
  'text-8xl',
  'text-9xl',
]);

const FONT_WEIGHT_OR_VARIANT_UTILITIES = new Set([
  'font-thin',
  'font-extralight',
  'font-light',
  'font-normal',
  'font-medium',
  'font-semibold',
  'font-bold',
  'font-extrabold',
  'font-black',
  'font-stretch-ultra-condensed',
  'font-stretch-extra-condensed',
  'font-stretch-condensed',
  'font-stretch-semi-condensed',
  'font-stretch-normal',
  'font-stretch-semi-expanded',
  'font-stretch-expanded',
  'font-stretch-extra-expanded',
  'font-stretch-ultra-expanded',
]);

const TEXT_SIZE_TOKEN_RE = /^(?:[a-z0-9-]+:)*text-(?:xs|sm|base|lg|xl|[2-9]xl)$/;
const ARBITRARY_SIZE_TOKEN_RE = /^(?:[a-z0-9-]+:)*text-\[(?:[0-9.]+(?:px|rem|em|vw|vh|ch|%)|clamp\([^[\]]+\)|length:[^[\]]+)\]$/i;
const ARBITRARY_COLOR_TOKEN_RE = /^(?:[a-z0-9-]+:)*text-\[(?:#[0-9a-fA-F]{3,8}|(?:rgb|rgba|hsl|hsla|oklch|oklab|color|var)\([^[\]]+\))\]$/i;
const STANDARD_TEXT_COLOR_RE = /^(?:[a-z0-9-]+:)*text-(?:white|black|current|inherit|transparent|[a-z][a-z0-9-]*(?:-\d{2,3})?(?:\/\d{1,3})?)$/;

export function sanitizeClassList(raw: string): string[] {
  return raw
    .trim()
    .split(/\s+/)
    .filter((tok) => tok.length > 0 && SAFE_CLASS_TOKEN_RE.test(tok));
}

export function isFontFamilyClass(token: string, knownFontClasses?: ReadonlySet<string>): boolean {
  const base = token.includes(':') ? token.slice(token.lastIndexOf(':') + 1) : token;
  if (knownFontClasses?.has(token) || knownFontClasses?.has(base)) return true;
  if (!base.startsWith('font-')) return false;
  if (FONT_WEIGHT_OR_VARIANT_UTILITIES.has(base)) return false;
  if (/^font-\[\d+\]$/.test(base)) return false;
  return base === 'font-sans' || base === 'font-serif' || base === 'font-mono' || /^font-[a-z][a-z0-9-]*$/.test(base);
}

export function isTextSizeClass(token: string, knownSizeClasses?: ReadonlySet<string>): boolean {
  if (knownSizeClasses?.has(token)) return true;
  return TEXT_SIZE_TOKEN_RE.test(token) || ARBITRARY_SIZE_TOKEN_RE.test(token);
}

export function isTextColorClass(token: string, knownColorClasses?: ReadonlySet<string>): boolean {
  if (knownColorClasses?.has(token)) return true;
  const base = token.includes(':') ? token.slice(token.lastIndexOf(':') + 1) : token;
  if (!base.startsWith('text-')) return false;
  if (NON_COLOR_TEXT_UTILITIES.has(base)) return false;
  if (isTextSizeClass(token)) return false;
  if (ARBITRARY_COLOR_TOKEN_RE.test(token)) return true;
  return STANDARD_TEXT_COLOR_RE.test(token);
}

function normalizeFontStackKey(stack: string): string {
  return stack
    .replace(/["']/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function humanizeFontLabel(tokenSuffix: string, cssFamily: string): string {
  const first = cssFamily.split(',')[0]?.trim().replace(/^["']|["']$/g, '') ?? '';
  const generic = new Set(['ui-sans-serif', 'ui-serif', 'ui-monospace', 'system-ui', 'sans-serif', 'serif', 'monospace']);
  if (first && !generic.has(first.toLowerCase()) && !first.startsWith('-apple-')) {
    return first;
  }
  return tokenSuffix
    .split(/[-_]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

/**
 * Extracts `@theme` / `@theme inline` `--font-*` definitions from CSS source.
 * Collapses duplicate font stacks (e.g. `--font-display` === `--font-sans`), preferring
 * canonical Tailwind names (`sans`, `serif`, `mono`) over aliases.
 */
export function extractThemeFontsFromCss(cssSources: string[]): ResolvedFontPreset[] {
  const rawTokens: Array<{ id: string; className: string; cssFamily: string; label: string; normStack: string }> = [];

  for (const css of cssSources) {
    const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
    const themeBlockRe = /@theme(?:\s+inline)?\s*\{([\s\S]*?)\}/g;
    let blockMatch: RegExpExecArray | null;
    while ((blockMatch = themeBlockRe.exec(clean)) !== null) {
      const body = blockMatch[1] ?? '';
      const propRe = /--font-([a-zA-Z0-9_-]+)\s*:\s*([^;]+);/g;
      let propMatch: RegExpExecArray | null;
      while ((propMatch = propRe.exec(body)) !== null) {
        const suffix = propMatch[1]!.trim();
        const cssFamily = propMatch[2]!.trim();
        if (!suffix || !cssFamily || /--/.test(suffix)) continue;
        // Skip Tailwind v4 font sub-tokens like `--font-sans--font-feature-settings`
        if (suffix.includes('--')) continue;
        const className = `font-${suffix}`;
        if (!SAFE_CLASS_TOKEN_RE.test(className)) continue;
        rawTokens.push({
          id: suffix,
          className,
          cssFamily,
          label: humanizeFontLabel(suffix, cssFamily),
          normStack: normalizeFontStackKey(cssFamily),
        });
      }
    }
  }

  if (rawTokens.length === 0) return [];

  // Prefer canonical names (`sans`, `serif`, `mono`) when two tokens map to the exact same stack
  const canonicalRank = (id: string) => (id === 'sans' ? 0 : id === 'serif' ? 1 : id === 'mono' ? 2 : 10);
  rawTokens.sort((a, b) => canonicalRank(a.id) - canonicalRank(b.id));

  const seenStacks = new Set<string>();
  const seenIds = new Set<string>();
  const deduped: ResolvedFontPreset[] = [];
  for (const tok of rawTokens) {
    if (seenIds.has(tok.id) || seenStacks.has(tok.normStack)) continue;
    seenIds.add(tok.id);
    seenStacks.add(tok.normStack);
    deduped.push({
      id: tok.id,
      label: tok.label,
      className: tok.className,
      cssFamily: tok.cssFamily,
    });
    if (deduped.length >= 8) break;
  }
  return deduped;
}

async function listCssFilesUnder(dir: string, depth = 0): Promise<string[]> {
  if (depth > 4) return [];
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    ignoreMissingPath(`style-presets: readdir ${dir}`, err);
    return [];
  }
  const out: string[] = [];
  for (const e of entries) {
    if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'dist') continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...(await listCssFilesUnder(full, depth + 1)));
    } else if (/\.css$/i.test(e.name)) {
      out.push(full);
    }
  }
  return out;
}

function parseCuratedFonts(raw: unknown): ResolvedFontPreset[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ResolvedFontPreset[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const label = typeof rec.label === 'string' ? rec.label.trim() : '';
    const classTokens = typeof rec.className === 'string' ? sanitizeClassList(rec.className) : [];
    const cssFamily = typeof rec.cssFamily === 'string' ? rec.cssFamily.trim().slice(0, 200) : undefined;
    if (!id || !label || classTokens.length === 0 || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label, className: classTokens.join(' '), cssFamily });
    if (out.length >= 12) break;
  }
  return out;
}

function parseCuratedTextSizes(raw: unknown): ResolvedTextSizePreset[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ResolvedTextSizePreset[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const label = typeof rec.label === 'string' ? rec.label.trim() : '';
    const classTokens = typeof rec.className === 'string' ? sanitizeClassList(rec.className) : [];
    if (!id || !label || classTokens.length === 0 || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label, className: classTokens.join(' ') });
    if (out.length >= 12) break;
  }
  return out;
}

function parseCuratedTextColors(raw: unknown): ResolvedTextColorPreset[] | null {
  if (!Array.isArray(raw)) return null;
  const out: ResolvedTextColorPreset[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const label = typeof rec.label === 'string' ? rec.label.trim() : '';
    const classTokens = typeof rec.className === 'string' ? sanitizeClassList(rec.className) : [];
    const swatch = typeof rec.swatch === 'string' ? rec.swatch.trim() : '';
    if (!id || !label || classTokens.length === 0 || !SAFE_CSS_COLOR_RE.test(swatch) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, label, className: classTokens.join(' '), swatch });
    if (out.length >= 16) break;
  }
  return out;
}

/**
 * Resolves curated typography presets for a repository:
 * - Reads `.halley.json` `editor.{fonts,textSizes,textColors}` leniently when present.
 * - Auto-discovers Tailwind v4 `@theme` `--font-*` tokens (collapsing identical stacks) and
 *   standard text sizes when Tailwind is installed.
 * - Never auto-exposes raw `@theme` colors (brand text colors appear only once curated in `.halley.json`).
 * - Degrades gracefully when a repo doesn't use Tailwind or has malformed `.halley.json`.
 */
export async function resolveRepoStylePresets(repoRoot: string): Promise<ResolvedStylePresets> {
  const cssPaths = await listCssFilesUnder(path.join(repoRoot, 'src'));
  const cssSources: string[] = [];
  let hasTailwind = false;

  for (const cp of cssPaths.slice(0, 20)) {
    try {
      const text = await fs.readFile(cp, 'utf8');
      cssSources.push(text);
      if (/@import\s+['"]tailwindcss['"]|@tailwind\s+utilities\b/.test(text)) {
        hasTailwind = true;
      }
    } catch (err) {
      ignoreMissingPath(`style-presets: read ${cp}`, err);
    }
  }

  if (!hasTailwind) {
    try {
      const pkgText = await fs.readFile(path.join(repoRoot, 'package.json'), 'utf8');
      if (/"(?:@tailwindcss\/vite|tailwindcss|@astrojs\/tailwind)"/.test(pkgText)) {
        hasTailwind = true;
      }
    } catch (err) {
      ignoreMissingPath('style-presets: read package.json', err);
    }
  }

  let halleyEditor: Record<string, unknown> | null = null;
  try {
    const raw = await fs.readFile(path.join(repoRoot, '.halley.json'), 'utf8');
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (parsed && typeof parsed === 'object' && parsed.editor && typeof parsed.editor === 'object') {
      halleyEditor = parsed.editor as Record<string, unknown>;
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code !== 'ENOENT') {
      warnUnexpected('style-presets: unreadable .halley.json; falling back to auto-discovery', err);
    }
  }

  const curatedFonts = halleyEditor ? parseCuratedFonts(halleyEditor.fonts) : null;
  const curatedSizes = halleyEditor ? parseCuratedTextSizes(halleyEditor.textSizes) : null;
  const curatedColors = halleyEditor ? parseCuratedTextColors(halleyEditor.textColors) : null;

  const discoveredFonts = extractThemeFontsFromCss(cssSources);
  const autoFonts = discoveredFonts.length > 0 ? discoveredFonts : hasTailwind ? STANDARD_TAILWIND_FONTS : [];
  const autoSizes = hasTailwind ? DEFAULT_TEXT_SIZE_PRESETS : [];

  const fonts = curatedFonts !== null ? curatedFonts : autoFonts;
  const textSizes = curatedSizes !== null ? curatedSizes : autoSizes;
  const textColors = curatedColors !== null ? curatedColors : [];

  const hasAnyHalleyConfig = curatedFonts !== null || curatedSizes !== null || curatedColors !== null;
  const hasAnyPresets = fonts.length > 0 || textSizes.length > 0 || textColors.length > 0;

  return {
    hasTailwind,
    source: hasAnyHalleyConfig ? 'halley-json' : hasAnyPresets ? 'auto-discovered' : 'none',
    fonts,
    textSizes,
    textColors,
  };
}

/**
 * Strips `@layer ... { ... }` blocks from CSS so only unlayered rules remain.
 * In Tailwind v4, unlayered `<style>` rules always override `@layer utilities` regardless of specificity.
 */
function stripLayeredCssBlocks(css: string): string {
  let out = '';
  let i = 0;
  while (i < css.length) {
    const idx = css.indexOf('@layer', i);
    if (idx === -1) {
      out += css.slice(i);
      break;
    }
    out += css.slice(i, idx);
    const brace = css.indexOf('{', idx);
    const semi = css.indexOf(';', idx);
    if (semi !== -1 && (brace === -1 || semi < brace)) {
      i = semi + 1;
      continue;
    }
    if (brace === -1) break;
    let depth = 1;
    let j = brace + 1;
    while (j < css.length && depth > 0) {
      if (css[j] === '{') depth++;
      else if (css[j] === '}') depth--;
      j++;
    }
    i = j;
  }
  return out;
}

function selectorMatchesElement(selectorGroup: string, tagLower: string, classSet: ReadonlySet<string>): boolean {
  const selectors = selectorGroup.split(',');
  for (const rawSel of selectors) {
    const sel = rawSel.trim();
    if (!sel || sel.startsWith('@')) continue;
    // Focus on the rightmost compound selector (the subject of the rule)
    const subject = sel
      .replace(/:(?:hover|focus|focus-visible|active|visited|disabled|first-child|last-child|nth-child\([^)]*\)|before|after|where\([^)]*\)|is\([^)]*\))/gi, '')
      .split(/[\s>+~]+/)
      .filter(Boolean)
      .pop();
    if (!subject) continue;
    if (subject === '*') return true;
    const tagMatch = /^([a-zA-Z][a-zA-Z0-9-]*)/.exec(subject);
    const classMatches = [...subject.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map((m) => m[1]!);
    if (tagMatch && tagMatch[1]!.toLowerCase() !== tagLower) continue;
    if (classMatches.length > 0 && !classMatches.every((c) => classSet.has(c))) continue;
    if (tagMatch || classMatches.length > 0) return true;
  }
  return false;
}

/**
 * Inspects `<style>` blocks in an `.astro` file for unlayered CSS rules that set `font-family`,
 * `font-size`, or `color` on the given element (by tag or class). Those rules override Tailwind
 * `@layer utilities`, so the Style popover flags them as locked instead of applying no-op classes.
 */
export function detectScopedStyleLocks(
  source: string,
  tagName?: string,
  classList: string[] = [],
): ScopedStyleLocks {
  const locks: ScopedStyleLocks = { fontLocked: false, sizeLocked: false, colorLocked: false };
  const styleBlockRe = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  const tagLower = tagName ? tagName.toLowerCase() : null;
  const classSet = new Set(classList);

  let match: RegExpExecArray | null;
  while ((match = styleBlockRe.exec(source)) !== null) {
    const rawCss = (match[1] ?? '').replace(/\/\*[\s\S]*?\*\//g, '');
    const unlayered = stripLayeredCssBlocks(rawCss);
    const ruleRe = /([^{}@]+)\{([^{}]+)\}/g;
    let ruleMatch: RegExpExecArray | null;
    while ((ruleMatch = ruleRe.exec(unlayered)) !== null) {
      const selector = ruleMatch[1] ?? '';
      const decls = ruleMatch[2] ?? '';
      if (tagLower !== null && !selectorMatchesElement(selector, tagLower, classSet)) continue;
      if (/(?:^|[;\s])font-family\s*:/i.test(decls)) locks.fontLocked = true;
      if (/(?:^|[;\s])font-size\s*:/i.test(decls)) locks.sizeLocked = true;
      if (/(?:^|[;\s])color\s*:/i.test(decls)) locks.colorLocked = true;
    }
  }
  return locks;
}
