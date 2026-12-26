import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  detectScopedStyleLocks,
  extractThemeFontsFromCss,
  inspectAstroElement,
  mutateAstroElement,
  PerFileMutex,
  resolveRepoStylePresets,
  type ResolvedStylePresets,
} from '../src/index.js';
import { buildClientBridgeScript } from '../src/client-bridge.js';

async function withTempRepo(
  files: Record<string, string>,
  fn: (root: string) => Promise<void>,
): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-style-presets-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const abs = path.join(root, rel);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, content, 'utf8');
    }
    await fn(root);
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

const CURATED_PRESETS: ResolvedStylePresets = {
  hasTailwind: true,
  source: 'halley-json',
  fonts: [
    { id: 'sans', label: 'Sans', className: 'font-sans', cssFamily: '"Plus Jakarta Sans", sans-serif' },
    { id: 'serif', label: 'Editorial Serif', className: 'font-serif', cssFamily: '"Instrument Serif", serif' },
    { id: 'mono', label: 'Mono', className: 'font-mono', cssFamily: '"JetBrains Mono", monospace' },
  ],
  textSizes: [
    { id: 'sm', label: 'Small', className: 'text-sm' },
    { id: 'base', label: 'Body', className: 'text-base' },
    { id: 'display', label: 'Display', className: 'text-3xl md:text-5xl' },
  ],
  textColors: [
    { id: 'ink', label: 'Ink', className: 'text-stone-900', swatch: '#1C1917' },
    { id: 'accent', label: 'Amber', className: 'text-amber-700', swatch: '#B45309' },
    { id: 'light', label: 'Light', className: 'text-white', swatch: '#FFFFFF' },
  ],
};

describe('curated typography & style presets', () => {
  it('extracts @theme fonts and collapses duplicate stacks (preferring canonical sans/serif/mono)', () => {
    const css = `
      @import "tailwindcss";
      @theme inline {
        --font-display: "Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif;
        --font-sans: "Plus Jakarta Sans", ui-sans-serif, system-ui, sans-serif;
        --font-serif: "Instrument Serif", Georgia, serif;
        --font-mono: "JetBrains Mono", ui-monospace, monospace;
        --font-sans--font-feature-settings: "cv02";
      }
    `;
    const fonts = extractThemeFontsFromCss([css]);
    expect(fonts.map((f) => ({ id: f.id, label: f.label, className: f.className }))).toEqual([
      { id: 'sans', label: 'Plus Jakarta Sans', className: 'font-sans' },
      { id: 'serif', label: 'Instrument Serif', className: 'font-serif' },
      { id: 'mono', label: 'JetBrains Mono', className: 'font-mono' },
    ]);
  });

  it('gracefully disables typography presets for non-Tailwind repos', async () => {
    await withTempRepo(
      {
        'package.json': JSON.stringify({ name: 'plain-astro', dependencies: { astro: '^5.0.0' } }),
        'src/styles/main.css': 'body { font-family: Georgia, serif; }',
      },
      async (root) => {
        const presets = await resolveRepoStylePresets(root);
        expect(presets.hasTailwind).toBe(false);
        expect(presets.source).toBe('none');
        expect(presets.fonts).toEqual([]);
        expect(presets.textSizes).toEqual([]);
        expect(presets.textColors).toEqual([]);
      },
    );
  });

  it('auto-discovers @theme fonts and keeps brand textColors hidden until curated in .halley.json', async () => {
    await withTempRepo(
      {
        'package.json': JSON.stringify({
          name: 'tw-site',
          dependencies: { astro: '^5.0.0', '@tailwindcss/vite': '^4.0.0' },
        }),
        'src/styles/global.css': `
          @import "tailwindcss";
          @theme {
            --font-sans: "Inter", sans-serif;
            --font-serif: "Newsreader", serif;
            --color-obsidian: #0B0D10;
            --color-accent: #D97706;
          }
        `,
      },
      async (root) => {
        const presets = await resolveRepoStylePresets(root);
        expect(presets.hasTailwind).toBe(true);
        expect(presets.source).toBe('auto-discovered');
        expect(presets.fonts.map((f) => f.id)).toEqual(['sans', 'serif']);
        expect(presets.textSizes.length).toBeGreaterThan(0);
        // Never auto-expose raw surface/border/brand tokens as text color swatches
        expect(presets.textColors).toEqual([]);
      },
    );
  });

  it('loads curated .halley.json presets leniently while dropping malformed entries', async () => {
    await withTempRepo(
      {
        'package.json': JSON.stringify({
          name: 'curated-site',
          dependencies: { astro: '^5.0.0', tailwindcss: '^4.0.0' },
        }),
        '.halley.json': JSON.stringify({
          editor: {
            fonts: [
              { id: 'serif', label: 'Editorial', className: 'font-serif', cssFamily: '"Instrument Serif", serif' },
              { id: '', label: 'Broken', className: 'font-bad' },
              { id: 'evil', label: 'Injected', className: 'font-sans" onclick="alert(1)' },
            ],
            textSizes: [
              { id: 'hero', label: 'Hero', className: 'text-4xl md:text-6xl' },
            ],
            textColors: [
              { id: 'amber', label: 'Amber', className: 'text-amber-700', swatch: '#B45309' },
              { id: 'badswatch', label: 'Bad', className: 'text-red-500', swatch: 'javascript:alert(1)' },
            ],
          },
        }),
      },
      async (root) => {
        const presets = await resolveRepoStylePresets(root);
        expect(presets.source).toBe('halley-json');
        expect(presets.fonts).toEqual([
          { id: 'serif', label: 'Editorial', className: 'font-serif', cssFamily: '"Instrument Serif", serif' },
        ]);
        expect(presets.textSizes).toEqual([
          { id: 'hero', label: 'Hero', className: 'text-4xl md:text-6xl' },
        ]);
        expect(presets.textColors).toEqual([
          { id: 'amber', label: 'Amber', className: 'text-amber-700', swatch: '#B45309' },
        ]);
      },
    );
  });

  it('scopes typography capabilities to text & leaf CTA elements, excluding layout containers and composite cards', async () => {
    const src = `---
---
<section class="py-12">
  <h1 class="font-sans font-bold text-3xl md:text-5xl text-stone-900">Welcome</h1>
  <a href="/visit" class="inline-block text-sm text-amber-700">Plan a visit</a>
  <a href="/card" class="block rounded-xl border">
    <div class="p-4">Card body</div>
  </a>
</section>
`;
    const findLoc = (needle: string) => {
      const idx = src.indexOf(needle);
      const before = src.slice(0, idx);
      const line = before.split('\n').length;
      const col = idx - before.lastIndexOf('\n');
      return `${line}:${col}`;
    };

    const sectionInfo = await inspectAstroElement(src, findLoc('<section'), {
      file: 'src/pages/index.astro',
      stylePresets: CURATED_PRESETS,
    });
    expect(sectionInfo).not.toBeNull();
    expect(sectionInfo!.capabilities.style.supportsFont).toBe(false);
    expect(sectionInfo!.capabilities.style.supportsSize).toBe(false);
    expect(sectionInfo!.capabilities.style.supportsColor).toBe(false);
    expect(sectionInfo!.capabilities.style.supportsSpacing).toBe(true);

    const h1Info = await inspectAstroElement(src, findLoc('<h1'), {
      file: 'src/pages/index.astro',
      stylePresets: CURATED_PRESETS,
    });
    expect(h1Info).not.toBeNull();
    expect(h1Info!.capabilities.style.supportsFont).toBe(true);
    expect(h1Info!.capabilities.style.supportsSize).toBe(true);
    expect(h1Info!.capabilities.style.supportsColor).toBe(true);
    expect(h1Info!.capabilities.style.font).toBe('sans');
    expect(h1Info!.capabilities.style.textSize).toBe('display');
    expect(h1Info!.capabilities.style.textColor).toBe('ink');

    const leafLinkInfo = await inspectAstroElement(src, findLoc('<a href="/visit"'), {
      file: 'src/pages/index.astro',
      stylePresets: CURATED_PRESETS,
    });
    expect(leafLinkInfo).not.toBeNull();
    expect(leafLinkInfo!.capabilities.style.supportsFont).toBe(true);
    expect(leafLinkInfo!.capabilities.style.textColor).toBe('accent');

    const cardLinkInfo = await inspectAstroElement(src, findLoc('<a href="/card"'), {
      file: 'src/pages/index.astro',
      stylePresets: CURATED_PRESETS,
    });
    expect(cardLinkInfo).not.toBeNull();
    expect(cardLinkInfo!.capabilities.style.supportsFont).toBe(false);
    expect(cardLinkInfo!.capabilities.style.supportsSize).toBe(false);
    expect(cardLinkInfo!.capabilities.style.supportsColor).toBe(false);
  });

  it('replaces font, responsive text sizes, and colors cleanly while preserving font-bold, alignment, and custom classes', async () => {
    const src = `---
---
<h1 class="font-sans font-bold text-center text-[clamp(2rem,4vw,3.5rem)] text-stone-500 tracking-tight">Hello</h1>
`;
    await withTempRepo(
      {
        'package.json': JSON.stringify({ name: 'site', dependencies: { tailwindcss: '^4.0.0' } }),
        '.halley.json': JSON.stringify({
          editor: {
            fonts: CURATED_PRESETS.fonts,
            textSizes: CURATED_PRESETS.textSizes,
            textColors: CURATED_PRESETS.textColors,
          },
        }),
        'src/pages/index.astro': src,
      },
      async (root) => {
        const h1Info = await inspectAstroElement(src, '3:1', {
          file: 'src/pages/index.astro',
          stylePresets: CURATED_PRESETS,
        });
        expect(h1Info).not.toBeNull();
        expect(h1Info!.capabilities.style.font).toBe('sans');
        expect(h1Info!.capabilities.style.textSize).toBeNull();
        expect(h1Info!.capabilities.style.textSizeCustom).toBe(true);
        expect(h1Info!.capabilities.style.textColor).toBeNull();
        expect(h1Info!.capabilities.style.textColorCustom).toBe(true);

        const fileLock = new PerFileMutex();
        // Changing font preserves font-bold, text-center, custom clamp size, custom stone-500, and tracking-tight
        const res1 = await mutateAstroElement({
          repoRoot: root,
          relFile: 'src/pages/index.astro',
          loc: '3:1',
          expectedOuterHash: h1Info!.outerSnapshotHash!,
          fileLock,
          mutation: { kind: 'set-style', font: 'serif' },
        });
        expect(res1.ok).toBe(true);
        if (!res1.ok) return;
        expect(res1.appliedClass).toBe(
          'font-bold text-center text-[clamp(2rem,4vw,3.5rem)] text-stone-500 tracking-tight font-serif',
        );

        // Changing textSize replaces the custom clamp size with curated responsive display classes
        const res2 = await mutateAstroElement({
          repoRoot: root,
          relFile: 'src/pages/index.astro',
          loc: '3:1',
          expectedOuterHash: res1.newOuterHash,
          fileLock,
          mutation: { kind: 'set-style', textSize: 'display' },
        });
        expect(res2.ok).toBe(true);
        if (!res2.ok) return;
        expect(res2.appliedClass).toBe(
          'font-bold text-center text-stone-500 tracking-tight font-serif text-3xl md:text-5xl',
        );

        // Resetting textSize to null removes both base and responsive size classes
        const res3 = await mutateAstroElement({
          repoRoot: root,
          relFile: 'src/pages/index.astro',
          loc: '3:1',
          expectedOuterHash: res2.newOuterHash,
          fileLock,
          mutation: { kind: 'set-style', textSize: null, textColor: 'accent' },
        });
        expect(res3.ok).toBe(true);
        if (!res3.ok) return;
        expect(res3.appliedClass).toBe('font-bold text-center tracking-tight font-serif text-amber-700');
      },
    );
  });

  it('detects unlayered <style> typography overrides, ignores @layer blocks, and blocks locked mutations with 422', async () => {
    const lockedSrc = `---
---
<h1 class="font-sans text-2xl text-stone-900">Locked Heading</h1>
<style>
  h1 {
    font-family: Georgia, serif;
    color: #111;
  }
</style>
`;
    expect(detectScopedStyleLocks(lockedSrc)).toEqual({
      fontLocked: true,
      sizeLocked: false,
      colorLocked: true,
    });

    const layeredSrc = `---
---
<h1 class="font-sans text-2xl">Layered Heading</h1>
<style>
  @layer base {
    h1 { font-family: Georgia, serif; font-size: 2rem; color: #111; }
  }
</style>
`;
    expect(detectScopedStyleLocks(layeredSrc)).toEqual({
      fontLocked: false,
      sizeLocked: false,
      colorLocked: false,
    });

    await withTempRepo(
      {
        'package.json': JSON.stringify({ name: 'site', dependencies: { tailwindcss: '^4.0.0' } }),
        '.halley.json': JSON.stringify({
          editor: {
            fonts: CURATED_PRESETS.fonts,
            textSizes: CURATED_PRESETS.textSizes,
            textColors: CURATED_PRESETS.textColors,
          },
        }),
        'src/pages/locked.astro': lockedSrc,
      },
      async (root) => {
        const fileLock = new PerFileMutex();
        const info = await inspectAstroElement(lockedSrc, '3:1', {
          file: 'src/pages/locked.astro',
          stylePresets: CURATED_PRESETS,
        });
        expect(info).not.toBeNull();
        expect(info!.capabilities.style.fontLocked).toBe(true);
        expect(info!.capabilities.style.textSizeLocked).toBe(false);
        expect(info!.capabilities.style.textColorLocked).toBe(true);

        const blocked = await mutateAstroElement({
          repoRoot: root,
          relFile: 'src/pages/locked.astro',
          loc: '3:1',
          expectedOuterHash: info!.outerSnapshotHash!,
          fileLock,
          mutation: { kind: 'set-style', font: 'serif' },
        });
        expect(blocked.ok).toBe(false);
        if (!blocked.ok) {
          expect(blocked.code).toBe(422);
          expect(blocked.error).toContain('page stylesheet');
        }

        // Unlocked property (textSize) still succeeds
        const allowed = await mutateAstroElement({
          repoRoot: root,
          relFile: 'src/pages/locked.astro',
          loc: '3:1',
          expectedOuterHash: info!.outerSnapshotHash!,
          fileLock,
          mutation: { kind: 'set-style', textSize: 'display' },
        });
        expect(allowed.ok).toBe(true);
      },
    );
  });

  it('generates syntactically valid client bridge JavaScript with halley:viewport keyboard sync and Iteration 3 style popover', () => {
    const script = buildClientBridgeScript('/preview-base');
    expect(() => new Function(script)).not.toThrow();
    expect(script).toContain('data-cmd="inline-style"');
    expect(script).toContain('applyInlineTypography');
    expect(script).toContain("msg.type === 'halley:viewport'");
    expect(script).toContain('ensureActiveVisibleAboveKeyboard');
    expect(script).toContain('class="style-lbl"');
    expect(script).toContain('data-style-reset="1"');
    expect(script).toContain('data-size-step');
    expect(script).toContain('data-size-drill');
    expect(script).toContain('data-color-readout="1"');
    expect(script).toContain('style-locked-row');
    expect(script).toContain('coalesceKey');
    expect(script).toContain('isNarrowLayout');
    expect(script).toContain('handleViewportResize');
  });
});
