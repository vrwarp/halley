import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { discoverSiteRoutes, inspectAstroElement } from '../src/index.js';

// Real-site fixtures live outside the repo; override with HALLEY_CROSSING_ROOT. When absent these
// tests are reported as skipped (not silently passed).
const CROSSING_ROOT =
  process.env.HALLEY_CROSSING_ROOT || '/home/antigravity/vrwarp/thecrossing.website';
const CROSSING_EXISTS = existsSync(CROSSING_ROOT);

function findTagLoc(src: string, linePredicate: (line: string) => boolean, tagPrefix: string): string {
  const lines = src.split('\n');
  const idx = lines.findIndex(linePredicate);
  if (idx < 0) throw new Error(`Tag ${tagPrefix} not found in template`);
  const line = lines[idx]!;
  const charPos = line.indexOf(tagPrefix);
  if (charPos < 0) throw new Error(`Prefix ${tagPrefix} not found on matched line`);
  const col = Buffer.byteLength(line.slice(0, charPos), 'utf8') + 1;
  return `${idx + 1}:${col}`;
}

describe.skipIf(!CROSSING_EXISTS)('real thecrossing.website templates', () => {
  it('classifies hero h1 and static subtitle as editable-static in homepage templates', async () => {
    const indexSrc = await fs.readFile(path.join(CROSSING_ROOT, 'src/pages/index.astro'), 'utf8');
    const heroPath = path.join(CROSSING_ROOT, 'src/components/home/HomeHero.astro');
    const lifePath = path.join(CROSSING_ROOT, 'src/components/home/HomeLifeTogether.astro');
    const heroSrc = existsSync(heroPath) ? await fs.readFile(heroPath, 'utf8') : indexSrc;
    const lifeSrc = existsSync(lifePath) ? await fs.readFile(lifePath, 'utf8') : indexSrc;

    const h1Loc = findTagLoc(heroSrc, (l) => l.includes('<h1 '), '<h1 ');
    const h1 = await inspectAstroElement(heroSrc, h1Loc);
    expect(h1?.editability).toBe('editable-static');
    expect(h1?.usesUrlHelper).toBe(true);

    const pLoc = findTagLoc(heroSrc, (l) => l.includes('<p ') && l.includes('max-w-xl'), '<p ');
    const p = await inspectAstroElement(heroSrc, pLoc);
    expect(p?.editability).toBe('editable-static');

    const lifeH2Loc = findTagLoc(lifeSrc, (l) => l.includes('<h2 ') && l.includes('font-serif'), '<h2 ');
    const lifeH2Start = await inspectAstroElement(lifeSrc, lifeH2Loc);
    expect(lifeH2Start?.editability).toBe('editable-static');
    expect(lifeH2Start?.innerSource.trim()).toBe('A multi-generational family in the East Bay.');

    const baseLayoutLoc = findTagLoc(indexSrc, (l) => l.includes('<BaseLayout '), '<BaseLayout ');
    const comp = await inspectAstroElement(indexSrc, baseLayoutLoc);
    expect(comp?.editability).toBe('dynamic');
  });

  it('discovers internal routes from src/pages for bubble menu autocomplete', async () => {
    const routes = await discoverSiteRoutes(CROSSING_ROOT);
    const paths = routes.map((r) => r.route);
    expect(paths).toContain('/');
    expect(paths).toContain('/im-new');
    expect(paths).toContain('/get-connected/youth');
  });

  it('parses and round-trip patches static elements across every .astro page without byte drift', async () => {
    const { parse } = await import('@astrojs/compiler');
    const os = await import('node:os');
    const { PerFileMutex, patchStaticSpan } = await import('../src/index.js');

    async function collectAstroFiles(dir: string): Promise<string[]> {
      const entries = await fs.readdir(dir, { withFileTypes: true });
      const out: string[] = [];
      for (const e of entries) {
        const full = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...(await collectAstroFiles(full)));
        else if (e.isFile() && e.name.endsWith('.astro')) out.push(full);
      }
      return out;
    }

    const files = await collectAstroFiles(path.join(CROSSING_ROOT, 'src/pages'));
    expect(files.length).toBeGreaterThan(15);

    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-fullsite-ast-'));
    try {
      await fs.mkdir(path.join(tmp, 'src/lib'), { recursive: true });
      await fs.writeFile(path.join(tmp, 'src/lib/url.ts'), 'export const url = (p: string) => p;\n');
      const lock = new PerFileMutex();
      let checkedStaticCount = 0;

      for (const file of files) {
        const src = await fs.readFile(file, 'utf8');
        const parsed = await parse(src, { position: true });
        type NodeLike = {
          type?: string;
          name?: string;
          position?: { start?: { line: number; column: number } };
          children?: NodeLike[];
        };

        // Find the deepest static heading/paragraph on each page (maximizing preceding UTF-8 bytes)
        const candidates: Array<{ tag: string; loc: string }> = [];
        const walk = (n: NodeLike) => {
          if (
            n.type === 'element' &&
            n.name &&
            ['h1', 'h2', 'h3', 'p', 'blockquote'].includes(n.name) &&
            n.position?.start
          ) {
            candidates.push({
              tag: n.name,
              loc: `${n.position.start.line}:${n.position.start.column}`,
            });
          }
          for (const c of n.children ?? []) walk(c);
        };
        walk(parsed.ast as unknown as NodeLike);

        const lastCandidate = candidates[candidates.length - 1];
        if (!lastCandidate) continue;

        const info = await inspectAstroElement(src, lastCandidate.loc);
        expect(info).not.toBeNull();
        if (info?.editability === 'editable-static') {
          checkedStaticCount++;
          // Verify exact surrounding tags stay intact when patched
          expect(src.slice(info.innerEndOffset, info.innerEndOffset + lastCandidate.tag.length + 3)).toBe(
            `</${lastCandidate.tag}>`,
          );

          const rel = path.relative(CROSSING_ROOT, file);
          const dst = path.join(tmp, rel);
          await fs.mkdir(path.dirname(dst), { recursive: true });
          await fs.writeFile(dst, src, 'utf8');

          const res = await patchStaticSpan({
            repoRoot: tmp,
            relFile: rel.split(path.sep).join('/'),
            loc: lastCandidate.loc,
            expectedHash: info.snapshotHash,
            newHtml: 'Updated — test copy',
            previewBase: '/p/s1/thecrossing.website',
            originalBase: '/thecrossing.website',
            fileLock: lock,
          });
          expect(res.ok).toBe(true);
          const updated = await fs.readFile(dst, 'utf8');
          expect(updated).toContain(`>Updated — test copy</${lastCandidate.tag}>`);
        }
      }

      expect(checkedStaticCount).toBeGreaterThan(10);
    } finally {
      await fs.rm(tmp, { recursive: true, force: true });
    }
  }, 20_000);

  it('discovers public/images and detects shared components, clickable cards, and image focal styles on real templates', async () => {
    const exists = await fs.access(CROSSING_ROOT).then(() => true).catch(() => false);
    if (!exists) return;

    const { listSiteImages } = await import('../src/index.js');
    const images = await listSiteImages(CROSSING_ROOT);
    expect(images.length).toBeGreaterThan(10);
    expect(images.some((i) => i.path.startsWith('/images/') && i.path.endsWith('.webp'))).toBe(true);

    // Header.astro should report isSharedFile = true
    const headerPath = path.join(CROSSING_ROOT, 'src/components/Header.astro');
    const headerSrc = await fs.readFile(headerPath, 'utf8');
    const headerLines = headerSrc.split('\n');
    const headerLineIdx = headerLines.findIndex((l) => l.includes('<a ') && l.includes('href={url('));
    if (headerLineIdx >= 0) {
      const col = Buffer.byteLength(headerLines[headerLineIdx]!.slice(0, headerLines[headerLineIdx]!.indexOf('<a ')), 'utf8') + 1;
      const aInfo = await inspectAstroElement(headerSrc, `${headerLineIdx + 1}:${col}`, 'src/components/Header.astro');
      expect(aInfo?.context.isSharedFile).toBe(true);
      expect(aInfo?.capabilities.link?.canEdit).toBe(true);
      expect(aInfo?.capabilities.link?.isUrlHelper).toBe(true);
    }
  });
});
