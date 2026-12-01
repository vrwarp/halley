import fs from 'node:fs/promises';
import path from 'node:path';
import { parse } from '@astrojs/compiler';
import { ignoreMissingPath } from './diagnostics.js';
import type { PageSectionOptionDto, PageVisibility, SiteRouteEntryDto } from '@halley/shared';

export type SiteRouteEntry = SiteRouteEntryDto;

export interface SiteStructureDiscovery {
  routes: SiteRouteEntry[];
  sections: PageSectionOptionDto[];
  dynamicPatterns: string[];
  generatedRoutes: string[];
}

const PAGE_EXTS = new Set(['.astro', '.md', '.mdx']);

interface AstAttr {
  type: string;
  name?: string;
  kind?: string;
  value?: string;
}

interface AstNode {
  type: string;
  name?: string;
  value?: string;
  attributes?: AstAttr[];
  children?: AstNode[];
}

function hasNoindexInAst(node: AstNode): boolean {
  if (node.type === 'component' || node.type === 'element') {
    const attrs = node.attributes ?? [];
    for (const a of attrs) {
      if (a.name === 'indexable') {
        const v = (a.value ?? '').trim();
        if (v === 'false' || v === "'false'" || v === '"false"') {
          return true;
        }
      }
    }
    if (node.type === 'element' && node.name?.toLowerCase() === 'meta') {
      const nameAttr = attrs.find((a) => a.name?.toLowerCase() === 'name')?.value?.toLowerCase();
      const contentAttr = attrs.find((a) => a.name?.toLowerCase() === 'content')?.value?.toLowerCase() ?? '';
      if (nameAttr === 'robots' && contentAttr.includes('noindex')) {
        return true;
      }
    }
  }
  for (const child of node.children ?? []) {
    if (hasNoindexInAst(child)) return true;
  }
  return false;
}

/** True when the page is hidden from search (noindex): `unlisted` and `hidden` pages alike. */
export async function isPageSourceUnlisted(src: string, ext: string): Promise<boolean> {
  if (ext === '.astro') {
    // Fast-path: hasNoindexInAst only matches an `indexable` attribute or `noindex` meta content.
    // Skipping @astrojs/compiler Go WASM for all other files cuts route discovery from ~1.5s to ~5ms.
    if (!/\bindexable\b|noindex/i.test(src)) {
      return false;
    }
    try {
      const parsed = await parse(src, { position: false });
      return hasNoindexInAst(parsed.ast as AstNode);
    } catch {
      // Fallback to conservative attribute/meta check if AST parse fails
      return /\bindexable\s*=\s*\{\s*false\s*\}|<meta\b[^>]*name=["']robots["'][^>]*content=["'][^"']*noindex/i.test(
        src,
      );
    }
  }
  // Markdown/MDX frontmatter
  const fm = src.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  if (fm) {
    return /\bindexable\s*:\s*false\b|\bnoindex\s*:\s*true\b/i.test(fm[1]!);
  }
  return false;
}

/** Matches the leading `---` frontmatter fence of an Astro, Markdown or MDX page (body in group 1). */
export const LEADING_FRONTMATTER_RE = /^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^---[ \t]*$/m;

const UNLISTED_MARKER_RE = /^[ \t]*(?:\/\/|#)[ \t]*halley:visibility[ \t]+unlisted\b/m;

/**
 * True when the page's frontmatter carries the `halley:visibility unlisted` comment, which is what
 * separates an `unlisted` page (noindex, menu links allowed) from a `hidden` one (noindex, no menu
 * links). A noindex page without the marker is `hidden`, so pages that predate the marker keep the
 * stricter behaviour they were created with.
 */
export function hasUnlistedMarker(src: string): boolean {
  const fm = src.match(LEADING_FRONTMATTER_RE);
  return fm ? UNLISTED_MARKER_RE.test(fm[1]!) : false;
}

/** Reads a page's three-state visibility from its source. */
export async function getPageSourceVisibility(src: string, ext: string): Promise<PageVisibility> {
  if (!(await isPageSourceUnlisted(src, ext))) return 'public';
  return hasUnlistedMarker(src) ? 'unlisted' : 'hidden';
}

function sectionFromRoute(route: string, isIndexFile: boolean): string {
  if (route === '/') return '/';
  if (isIndexFile) return route;
  const idx = route.lastIndexOf('/');
  return idx <= 0 ? '/' : route.slice(0, idx);
}

function formatSectionLabel(section: string): string {
  if (section === '/') return 'Top level (/)';
  const seg = section.split('/').filter(Boolean).pop() ?? section;
  const titled = seg
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
  return `${titled} (${section})`;
}

function humanizeRouteSlug(route: string): string {
  if (route === '/') return 'Home';
  const seg = route.split('/').filter(Boolean).pop() ?? route;
  if (seg.toLowerCase() === 'im-new') return "I'm New";
  return seg
    .split(/[-_]+/)
    .filter(Boolean)
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

function decodeBasicEntities(str: string): string {
  return str
    .replace(/&amp;/g, '&')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&ndash;/g, '–')
    .replace(/&mdash;/g, '—');
}

function extractPageTitle(src: string, ext: string, route: string): string {
  if (route === '/') return 'Home';
  if (ext === '.md' || ext === '.mdx') {
    const fm = src.match(/^---\r?\n([\s\S]*?)\r?\n---/);
    if (fm) {
      const m = fm[1]!.match(/^\s*title\s*:\s*(?:['"]([^'"]+)['"]|([^\r\n#]+))/m);
      const raw = (m?.[1] ?? m?.[2] ?? '').trim();
      if (raw) return raw;
    }
  } else {
    // Match static title="..." or title={'...'} on Layout/BaseLayout/PageHeader
    const propMatch =
      /<(?:BaseLayout|Layout|PageHeader)\b[^>]*?\btitle\s*=\s*(?:"([^"]+)"|'([^']+)'|\{\s*['"]([^'"]+)['"]\s*\})/s.exec(
        src,
      );
    const fromProp = (propMatch?.[1] ?? propMatch?.[2] ?? propMatch?.[3] ?? '').trim();
    if (fromProp) {
      // Strip trailing " | Site Name" or " — Site Name" suffixes if present
      const cleaned = decodeBasicEntities(fromProp).split(/\s+[|—–-]\s+/)[0]!.trim();
      if (cleaned) return cleaned;
    }
    const h1Match = /<h1\b[^>]*>([^<{]+)<\/h1>/i.exec(src);
    if (h1Match?.[1]?.trim()) {
      return decodeBasicEntities(h1Match[1].trim());
    }
  }
  return humanizeRouteSlug(route);
}

async function walkPages(
  dir: string,
  pagesRoot: string,
  repoRoot: string,
  routes: SiteRouteEntry[],
  dynamicPatterns: string[],
  sectionDirs: Set<string>,
): Promise<void> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (err) {
    ignoreMissingPath(`reading pages directory ${dir}`, err);
    return;
  }

  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const relDir = path.relative(pagesRoot, full).split(path.sep).join('/');
      if (!relDir.includes('[')) {
        sectionDirs.add('/' + relDir);
      }
      await walkPages(full, pagesRoot, repoRoot, routes, dynamicPatterns, sectionDirs);
      continue;
    }
    const ext = path.extname(entry.name);
    if (!PAGE_EXTS.has(ext)) continue;
    if (entry.name === '404.astro' || entry.name === '500.astro') continue;

    const rel = path.relative(pagesRoot, full).split(path.sep).join('/');
    const fileRel = path.relative(repoRoot, full).split(path.sep).join('/');
    let route = '/' + rel.slice(0, -ext.length);
    let isIndexFile = false;
    if (route === '/index') {
      route = '/';
      isIndexFile = true;
    } else if (route.endsWith('/index')) {
      route = route.slice(0, -'/index'.length) || '/';
      isIndexFile = true;
    }

    if (rel.includes('[')) {
      dynamicPatterns.push(route);
      continue;
    }

    let visibility: PageVisibility = 'public';
    let mtimeMs: number | undefined;
    let pageTitle = humanizeRouteSlug(route);
    try {
      const [src, stat] = await Promise.all([fs.readFile(full, 'utf8'), fs.stat(full)]);
      visibility = await getPageSourceVisibility(src, ext);
      mtimeMs = stat.mtimeMs;
      pageTitle = extractPageTitle(src, ext, route);
    } catch (err) {
      // ENOENT: page removed between readdir and read — list it without metadata.
      ignoreMissingPath(`reading page metadata for ${full}`, err);
    }

    routes.push({
      route,
      label: `${pageTitle} (${route})`,
      file: fileRel,
      section: sectionFromRoute(route, isIndexFile),
      visibility,
      unlisted: visibility !== 'public',
      mtimeMs,
    });
  }
}

async function discoverGeneratedContentRoutes(
  repoRoot: string,
  dynamicPatterns: string[],
): Promise<string[]> {
  const generated: string[] = [];
  const contentRoot = path.join(repoRoot, 'src', 'content');
  for (const pattern of dynamicPatterns) {
    // Match single-param patterns like /sermons/[slug] or /blog/[id]
    const m = pattern.match(/^\/([a-z0-9/_-]+)\/\[[^.\]]+\]$/i);
    if (!m) continue;
    const prefix = m[1]!;
    const collectionDir = path.join(contentRoot, prefix);
    try {
      const files = await fs.readdir(collectionDir, { withFileTypes: true });
      for (const f of files) {
        if (!f.isFile()) continue;
        const ext = path.extname(f.name);
        if (!['.json', '.md', '.mdx', '.yaml', '.yml'].includes(ext)) continue;
        const slug = f.name.slice(0, -ext.length);
        generated.push(`/${prefix}/${slug}`);
      }
    } catch (err) {
      // collection directory doesn't match route prefix (ENOENT/ENOTDIR) — expected
      ignoreMissingPath(`listing content collection ${collectionDir}`, err);
    }
  }
  generated.sort();
  return generated;
}

export async function discoverSiteRoutes(repoRoot: string): Promise<SiteRouteEntry[]> {
  const { routes } = await discoverSiteStructure(repoRoot);
  return routes;
}

export async function discoverSiteStructure(repoRoot: string): Promise<SiteStructureDiscovery> {
  const pagesRoot = path.join(repoRoot, 'src', 'pages');
  const routes: SiteRouteEntry[] = [];
  const dynamicPatterns: string[] = [];
  const sectionDirs = new Set<string>(['/']);

  await walkPages(pagesRoot, pagesRoot, repoRoot, routes, dynamicPatterns, sectionDirs);
  routes.sort((a, b) => a.route.localeCompare(b.route));
  dynamicPatterns.sort();

  const generatedRoutes = await discoverGeneratedContentRoutes(repoRoot, dynamicPatterns);

  const sections: PageSectionOptionDto[] = Array.from(sectionDirs)
    .sort((a, b) => (a === '/' ? -1 : b === '/' ? 1 : a.localeCompare(b)))
    .map((sec) => {
      // Pick most recently modified non-index .astro sibling in this section as defaultStyleRoute
      const inSec = routes.filter((r) => r.section === sec && r.file?.endsWith('.astro'));
      const nonIndex = inSec.filter((r) => r.route !== sec);
      const candidates = nonIndex.length > 0 ? nonIndex : inSec;
      candidates.sort((a, b) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0));
      return {
        section: sec,
        label: formatSectionLabel(sec),
        defaultStyleRoute: candidates[0]?.route,
      };
    });

  return { routes, sections, dynamicPatterns, generatedRoutes };
}
