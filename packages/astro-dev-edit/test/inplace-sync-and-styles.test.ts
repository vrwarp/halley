import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  compileFreshViteStyles,
  createContentConfigInvalidator,
  halleyDevEdit,
  inspectAstroElement,
  mutateAstroElement,
  PerFileMutex,
  type ViteServerLike,
} from '../src/index.js';
import { buildClientBridgeScript } from '../src/client-bridge.js';

const temps: string[] = [];

async function makeTempSite(files: Record<string, string>) {
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-inplace-sync-'));
  temps.push(tmp);
  await fs.mkdir(path.join(tmp, 'src/lib'), { recursive: true });
  await fs.writeFile(path.join(tmp, 'src/lib/url.ts'), 'export const url = (p: string) => p;\n');
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(tmp, rel);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content, 'utf8');
  }
  return tmp;
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((t) => fs.rm(t, { recursive: true, force: true })));
});

describe('in-place structural guards, subtree loc remapping, and Vite CSS hot-swap', () => {
  it('blocks Duplicate and Delete on containers wrapping <slot /> in both inspect and mutate', async () => {
    const layoutSrc = `<div class="page-shell">
  <section class="slot-wrapper">
    <h2>Section Title</h2>
    <slot />
  </section>
</div>
`;
    const tmp = await makeTempSite({ 'src/components/SlotWrap.astro': layoutSrc });
    const lock = new PerFileMutex();

    const inspected = await inspectAstroElement(layoutSrc, '2:3', 'src/components/SlotWrap.astro');
    expect(inspected).not.toBeNull();
    expect(inspected!.capabilities.structural.canDuplicate).toBe(false);
    expect(inspected!.capabilities.structural.canDelete).toBe(false);
    expect(inspected!.capabilities.structural.blockReason).toContain('Shared layout area');

    const dupRes = await mutateAstroElement({
      repoRoot: tmp,
      relFile: 'src/components/SlotWrap.astro',
      loc: '2:3',
      expectedOuterHash: inspected!.outerSnapshotHash,
      mutation: { kind: 'duplicate' },
      previewBase: '/',
      originalBase: '/',
      fileLock: lock,
    });
    expect(dupRes.ok).toBe(false);
    if (!dupRes.ok) expect(dupRes.code).toBe(422);

    const delRes = await mutateAstroElement({
      repoRoot: tmp,
      relFile: 'src/components/SlotWrap.astro',
      loc: '2:3',
      expectedOuterHash: inspected!.outerSnapshotHash,
      mutation: { kind: 'delete' },
      previewBase: '/',
      originalBase: '/',
      fileLock: lock,
    });
    expect(delRes.ok).toBe(false);
    if (!delRes.ok) expect(delRes.code).toBe(422);
  });

  it('returns exact prevSubtreeLocs -> subtreeLocs bijections on duplicate and move across child components and loops', async () => {
    const pageSrc = `---
import InfoCard from '../components/InfoCard.astro';
const items = ['A', 'B', 'C'];
---
<main>
  <section id="first-sec">
    <h2>Before Card</h2>
    <InfoCard />
    <div>{items.map((x) => <p class="loop">{x}</p>)}</div>
    <h3 class="after-card">After Card</h3>
  </section>
  <section id="second-sec">
    <h2>Second Section</h2>
  </section>
</main>
`;
    const tmp = await makeTempSite({ 'src/pages/index.astro': pageSrc });
    const lock = new PerFileMutex();

    const firstInspect = (await inspectAstroElement(pageSrc, '6:3', 'src/pages/index.astro'))!;
    expect(firstInspect.capabilities.structural.canDuplicate).toBe(true);
    expect(firstInspect.capabilities.structural.canMoveDown).toBe(true);

    // Move down swaps first-sec and second-sec and returns matching prev/new loc arrays for both
    const moved = await mutateAstroElement({
      repoRoot: tmp,
      relFile: 'src/pages/index.astro',
      loc: '6:3',
      expectedOuterHash: firstInspect.outerSnapshotHash,
      mutation: { kind: 'move', direction: 'down' },
      previewBase: '/',
      originalBase: '/',
      fileLock: lock,
    });
    expect(moved.ok).toBe(true);
    if (!moved.ok) return;
    expect(moved.prevSubtreeLocs).toBeDefined();
    expect(moved.subtreeLocs).toBeDefined();
    expect(moved.prevSubtreeLocs!.length).toBe(moved.subtreeLocs!.length);
    expect(moved.prevSwappedSubtreeLocs!.length).toBe(moved.swappedSubtreeLocs!.length);

    // Inspecting the final <h3> via its mapped loc in the moved section resolves to <h3> (never shifted by <InfoCard />)
    const movedAfterH3Loc = moved.subtreeLocs![moved.subtreeLocs!.length - 1]!;
    const h3AfterMove = await inspectAstroElement(moved.afterSource, movedAfterH3Loc, 'src/pages/index.astro');
    expect(h3AfterMove?.tagName).toBe('h3');
    expect(h3AfterMove?.editability).toBe('editable-static');

    // Duplicate the moved section and verify prevSubtreeLocs -> subtreeLocs bijection again
    const reInspected = (await inspectAstroElement(moved.afterSource, moved.newLoc, 'src/pages/index.astro'))!;
    const dup = await mutateAstroElement({
      repoRoot: tmp,
      relFile: 'src/pages/index.astro',
      loc: moved.newLoc,
      expectedOuterHash: reInspected.outerSnapshotHash,
      mutation: { kind: 'duplicate' },
      previewBase: '/',
      originalBase: '/',
      fileLock: lock,
    });
    expect(dup.ok).toBe(true);
    if (!dup.ok) return;
    expect(dup.prevSubtreeLocs!.length).toBe(dup.subtreeLocs!.length);
    const clonedH3Loc = dup.subtreeLocs![dup.subtreeLocs!.length - 1]!;
    const h3AfterDup = await inspectAstroElement(dup.afterSource, clonedH3Loc, 'src/pages/index.astro');
    expect(h3AfterDup?.tagName).toBe('h3');
    expect(h3AfterDup?.editability).toBe('editable-static');
  });

  it('compileFreshViteStyles invalidates template + CSS modules, reloads known ?inline CSS, and ignores unknown IDs', async () => {
    const tmp = await makeTempSite({
      'src/pages/index.astro': '<p class="text-right">Aligned</p>\n',
      'src/styles/global.css': '@import "tailwindcss";\n',
    });

    const absPage = path.resolve(tmp, 'src/pages/index.astro');
    const absCss = path.resolve(tmp, 'src/styles/global.css');
    const scopedStyleId = `${absPage}?astro&type=style&index=0&lang.css`;
    const virtualCssId = '\0astro:styles.css';
    const wrappedVirtualId = '/@id/__x00__astro:styles.css';

    const pageMod = { url: absPage };
    const scopedStyleMod = { url: scopedStyleId };
    const cssMod = { url: '/src/styles/global.css' };
    const cssInlineMod = { url: '/src/styles/global.css?inline' };
    const virtMod = { url: virtualCssId };

    const invalidated = new Set<unknown>();
    const loadedUrls: string[] = [];

    const idToModuleMap = new Map([
      [absPage, pageMod],
      [scopedStyleId, scopedStyleMod],
      [absCss, cssMod],
      ['/src/styles/global.css?inline', cssInlineMod],
      [virtualCssId, virtMod],
    ]);

    const fakeVite: ViteServerLike = {
      moduleGraph: {
        idToModuleMap,
        getModuleById: (id) => idToModuleMap.get(id),
        getModulesByFile: (file) => (file === absPage ? new Set([pageMod]) : undefined),
        invalidateModule: (mod) => {
          invalidated.add(mod);
        },
      },
      ssrLoadModule: async (url) => {
        loadedUrls.push(url);
        if (url === '/src/styles/global.css?inline') {
          return { default: '.text-right { text-align: right; }' };
        }
        if (url === `${scopedStyleId.replace('?', '?inline&')}`) {
          return { default: 'p[data-astro-cid-1] { color: gold; }' };
        }
        if (url === `${virtualCssId}?inline`) {
          return { default: 'body { margin: 0; }' };
        }
        return {};
      },
    };

    const styles = await compileFreshViteStyles(fakeVite, tmp, 'src/pages/index.astro', [
      absCss,
      scopedStyleId,
      wrappedVirtualId,
      '/etc/passwd', // non-CSS + unknown -> ignored
      '/src/styles/not-in-graph.css', // unknown module -> ignored
    ]);

    expect(invalidated.has(pageMod)).toBe(true);
    expect(invalidated.has(cssMod)).toBe(true);
    expect(invalidated.has(cssInlineMod)).toBe(true);
    expect(invalidated.has(virtMod)).toBe(true);
    // Owning .astro module is re-evaluated BEFORE its `?inline&astro&type=style...` virtual CSS module
    expect(loadedUrls).toEqual([
      '/src/styles/global.css?inline',
      absPage,
      scopedStyleId.replace('?', '?inline&'),
      `${virtualCssId}?inline`,
    ]);
    expect(styles).toEqual([
      { id: absCss, css: '.text-right { text-align: right; }' },
      { id: scopedStyleId, css: 'p[data-astro-cid-1] { color: gold; }' },
      { id: wrappedVirtualId, css: 'body { margin: 0; }' },
    ]);
  });

  it('createContentConfigInvalidator invalidates content.config.ts across moduleGraph + SSR environment when stat changes on a data-file event', async () => {
    const tmp = await makeTempSite({
      'src/content.config.ts': 'export const collections = {};\n',
      'src/content/sermons/s1.json': '{"title":"V1"}\n',
    });
    const absConfig = path.resolve(tmp, 'src/content.config.ts');
    const absJson = path.resolve(tmp, 'src/content/sermons/s1.json');

    const legacyMod = { url: '/src/content.config.ts' };
    const ssrMod = { url: '/src/content.config.ts' };
    const queriedMod = { url: '/src/content.config.ts?t=1' };
    const legacyInvalidated: unknown[] = [];
    const ssrInvalidated: unknown[] = [];

    const fakeVite: ViteServerLike = {
      moduleGraph: {
        idToModuleMap: new Map([
          [absConfig, legacyMod],
          [`${absConfig}?t=1`, queriedMod],
        ]),
        getModulesByFile: (f) => (f === absConfig ? new Set([legacyMod]) : undefined),
        invalidateModule: (m) => legacyInvalidated.push(m),
      },
      environments: {
        ssr: {
          moduleGraph: {
            idToModuleMap: new Map([[absConfig, ssrMod]]),
            getModuleById: (id) => (id === absConfig ? ssrMod : undefined),
            invalidateModule: (m) => ssrInvalidated.push(m),
          },
        },
      },
    };

    const syncConfig = createContentConfigInvalidator(fakeVite, tmp);
    // Unchanged content.config.ts on a data-file event -> 0 invalidations
    expect(syncConfig(absJson)).toBe(0);
    expect(legacyInvalidated).toHaveLength(0);
    expect(ssrInvalidated).toHaveLength(0);

    // Parallel write updates content.config.ts on disk, then Chokidar fires the JSON data-file event FIRST:
    await fs.writeFile(
      absConfig,
      'export const collections = { sermons: { upcoming: true } };\n',
      'utf8',
    );
    expect(syncConfig(absJson)).toBe(3);
    expect(legacyInvalidated).toEqual([legacyMod, queriedMod]);
    expect(ssrInvalidated).toEqual([ssrMod]);

    // Subsequent data-file event without further content.config.ts edits -> 0 invalidations
    expect(syncConfig(absJson)).toBe(0);
  });

  it('prevents Astro 5 ContentLayer digest poisoning when content.config.ts and a content JSON file are written in parallel during live astro dev', async () => {
    const { dev } = await import('astro');
    const port = await new Promise<number>((resolve, reject) => {
      const srv = net.createServer();
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        srv.close(() => (addr && typeof addr === 'object' ? resolve(addr.port) : reject(new Error('no port'))));
      });
    });

    const pkgNm = path.resolve(import.meta.dirname, '../node_modules');
    const tmp = await makeTempSite({
      'package.json': JSON.stringify({ name: 'content-race-repro', type: 'module', private: true }, null, 2),
      'astro.config.mjs': 'export default {};\n',
      'src/content.config.ts': `import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';
const sermons = defineCollection({
  loader: glob({ pattern: '*.json', base: './src/content/sermons' }),
  schema: z.object({
    title: z.string(),
    episodes: z.array(z.object({
      title: z.string(),
      youtubeId: z.string().optional(),
    })),
  }),
});
export const collections = { sermons };
`,
      'src/content/sermons/kingdom-come-matthew.json': JSON.stringify(
        {
          title: 'Kingdom Come',
          episodes: [{ title: 'Kingdom Hope' }],
        },
        null,
        2,
      ),
      'src/pages/sermons/[slug].astro': `---
import { getCollection, getEntry } from 'astro:content';
export async function getStaticPaths() {
  const all = await getCollection('sermons');
  return all.map((s) => ({ params: { slug: s.id } }));
}
const entry = await getEntry('sermons', Astro.params.slug!);
---
<html><body>
{entry?.data.episodes.map((ep) => (
  <div data-ep={ep.title}>{ep.youtubeId ? 'VIDEO' : 'TEXT-ONLY'}</div>
))}
</body></html>
`,
    });
    await fs.symlink(pkgNm, path.join(tmp, 'node_modules'), 'dir');

    const devServer = await dev({
      root: tmp,
      logLevel: 'silent',
      server: { port, host: '127.0.0.1' },
      integrations: [
        halleyDevEdit({
          repoRoot: tmp,
          previewBase: '/',
          originalBase: '/',
          enableLocalEndpoints: false,
        }),
      ],
    });

    try {
      const url = `http://127.0.0.1:${port}/sermons/kingdom-come-matthew`;
      const res1 = await fetch(url);
      expect(res1.status).toBe(200);
      expect(await res1.text()).toContain('TEXT-ONLY');

      // Reproduce Turn 2 Round 4: parallel write to content JSON + content.config.ts + [slug].astro
      await Promise.all([
        fs.writeFile(
          path.join(tmp, 'src/content/sermons/kingdom-come-matthew.json'),
          JSON.stringify(
            {
              title: 'Kingdom Come',
              episodes: [{ title: 'Kingdom Hope', upcoming: true }],
            },
            null,
            2,
          ),
          'utf8',
        ),
        fs.writeFile(
          path.join(tmp, 'src/content.config.ts'),
          `import { defineCollection, z } from 'astro:content';
import { glob } from 'astro/loaders';
const sermons = defineCollection({
  loader: glob({ pattern: '*.json', base: './src/content/sermons' }),
  schema: z.object({
    title: z.string(),
    episodes: z.array(z.object({
      title: z.string(),
      youtubeId: z.string().optional(),
      upcoming: z.boolean().optional(),
    })),
  }),
});
export const collections = { sermons };
`,
          'utf8',
        ),
        fs.writeFile(
          path.join(tmp, 'src/pages/sermons/[slug].astro'),
          `---
import { getCollection, getEntry } from 'astro:content';
export async function getStaticPaths() {
  const all = await getCollection('sermons');
  return all.map((s) => ({ params: { slug: s.id } }));
}
const entry = await getEntry('sermons', Astro.params.slug!);
---
<html><body>
{entry?.data.episodes.map((ep) => (
  <div data-ep={ep.title}>{(ep.youtubeId || ep.upcoming) ? 'UPCOMING-CARD' : 'TEXT-ONLY'}</div>
))}
</body></html>
`,
          'utf8',
        ),
      ]);

      // Poll up to 4s (covering Astro's 500ms MutableDataStore debounce + Chokidar reload)
      let renderedHtml = '';
      const deadline = Date.now() + 4_000;
      while (Date.now() < deadline) {
        const res2 = await fetch(url);
        renderedHtml = await res2.text();
        if (renderedHtml.includes('UPCOMING-CARD')) break;
        await new Promise((r) => setTimeout(r, 100));
      }

      expect(renderedHtml).toContain('UPCOMING-CARD');
      const dataStoreRaw = await fs.readFile(path.join(tmp, '.astro/data-store.json'), 'utf8');
      expect(dataStoreRaw).toContain('"upcoming"');
    } finally {
      await devServer.stop();
    }
  }, 20_000);

  it('client-bridge script parses cleanly as JS and includes multi-instance, sourceMap clone, /__editor/styles, and inspect-cache/prefetch support', () => {
    const script = buildClientBridgeScript('/p/sess-1/thecrossing.website');
    expect(() => new Function(script)).not.toThrow();
    expect(script).toContain('findAllMatchingElements');
    expect(script).toContain('cloneWithSourceMap');
    expect(script).toContain('remapSubtreeByLocMap');
    expect(script).toContain('/__editor/styles');
    expect(script).toContain('invalidateInspectCache');
    expect(script).toContain('selInspectPending');
    expect(script).toContain('resolveClickTarget');
    expect(script).toContain('prefetchParent');
    expect(script).toContain('INSPECT_GRACE_MS');
  });
});
