import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Help's own bundle must open when the main app's scripts don't: it is built on its own (no chunks
// shared with the main app) and pulls in nothing of the app's UI (no React, no app styles).
const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(here, '../..');

function importsOf(file: string): string[] {
  const src = fs.readFileSync(file, 'utf8');
  return [...src.matchAll(/^import\s+(?!type\b)[^'"]*['"]([^'"]+)['"]/gm)].map((m) => m[1]!);
}

function graph(entry: string): Map<string, string[]> {
  const seen = new Map<string, string[]>();
  const walk = (file: string) => {
    if (seen.has(file)) return;
    const deps = importsOf(file);
    seen.set(file, deps);
    for (const d of deps) {
      if (!d.startsWith('.')) continue;
      const base = path.resolve(path.dirname(file), d).replace(/\.js$/, '');
      const next = ['.ts', '.tsx'].map((ext) => base + ext).find((f) => fs.existsSync(f));
      if (next) walk(next);
    }
  };
  walk(entry);
  return seen;
}

describe('the help bundle', () => {
  it('is built on its own, as one file, from its own entry', () => {
    const cfg = fs.readFileSync(path.join(webDir, 'vite.help.config.ts'), 'utf8');
    expect(cfg).toContain("src/help-lite/main.ts");
    expect(cfg).toContain('inlineDynamicImports: true');
    expect(cfg).toContain("entryFileNames: 'help.js'");
    expect(cfg).toContain("outDir: 'dist/help-lite'");
    const pkg = JSON.parse(fs.readFileSync(path.join(webDir, 'package.json'), 'utf8')) as { scripts: { build: string } };
    expect(pkg.scripts.build).toContain('vite build --config vite.help.config.ts');
  });

  it('pulls in nothing of the app’s UI: no React, no icons, no app screens', () => {
    const g = graph(path.join(here, 'main.ts'));
    const external = new Set([...g.values()].flat().filter((d) => !d.startsWith('.')));
    for (const banned of ['react', 'react-dom', 'react-dom/client', 'lucide-react']) expect(external.has(banned), banned).toBe(false);
    const files = [...g.keys()].map((f) => path.relative(here, f));
    expect(files.some((f) => f.endsWith('.tsx'))).toBe(false);
    // It carries the device layer: the cards and scripted brain, the recorder, the tray, telling someone
    for (const part of ['../help/brain/cards.ts', '../help/engine/engine.ts', '../help/recorder.ts', '../help/tray.ts', '../help/broken/report.ts']) expect(files).toContain(part);
  });

  it('the help page loads it, and the app’s boot check opens it when the app’s scripts fail', () => {
    expect(fs.readFileSync(path.join(webDir, 'public/offline.html'), 'utf8')).toContain('<script src="/help-lite/help.js" defer></script>');
    const index = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
    expect(index).toContain("s.src = '/help-lite/help.js'");
    expect(index).toContain("window.__halleyHelpPending = { mode: 'app_failed'");
  });
});
