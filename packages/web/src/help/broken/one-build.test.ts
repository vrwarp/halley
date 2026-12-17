import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// Changed by design (decision 58, "one build only", owner): the broken-day page at /help is an entry
// of the app's own Vite build. There is no separate help bundle, no second build and no copy of Help's
// cards drawn without React; /help shares the app's build and can break with it.
const here = path.dirname(fileURLToPath(import.meta.url));
const webDir = path.resolve(here, '../../..');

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

describe('one build (decision 58)', () => {
  it('has no separate help build: /help is a second entry of the one Vite build, with a manifest for the Service Worker', () => {
    expect(fs.existsSync(path.join(webDir, 'vite.help.config.ts'))).toBe(false);
    expect(fs.existsSync(path.join(webDir, 'src/help-lite'))).toBe(false);
    expect(fs.existsSync(path.join(webDir, 'public/offline.html'))).toBe(false);
    const pkg = JSON.parse(fs.readFileSync(path.join(webDir, 'package.json'), 'utf8')) as { scripts: { build: string } };
    expect(pkg.scripts.build).toBe('tsc -p tsconfig.json --noEmit && vite build');
    const cfg = fs.readFileSync(path.join(webDir, 'vite.config.ts'), 'utf8');
    expect(cfg).toContain("help: path.join(here, 'help.html')");
    expect(cfg).toContain('manifest: true');
  });

  it('the page at /help loads its entry from the build and keeps plain words for when its script fails', () => {
    const html = fs.readFileSync(path.join(webDir, 'help.html'), 'utf8');
    expect(html).toContain('<script type="module" src="/src/help/broken/main.ts"></script>');
    expect(html).toContain('<div id="halley-help-page">');
    expect(html).toContain("You didn't break anything.");
    expect(html).not.toContain('help-lite/help.js');
  });

  it('draws with plain DOM and carries no second copy of Help: no React, no scripted cards', () => {
    const g = graph(path.join(here, 'main.ts'));
    const external = new Set([...g.values()].flat().filter((d) => !d.startsWith('.')));
    for (const banned of ['react', 'react-dom', 'react-dom/client', 'lucide-react']) expect(external.has(banned), banned).toBe(false);
    const files = [...g.keys()].map((f) => path.relative(path.join(here, '..'), f));
    expect(files.some((f) => f.endsWith('.tsx'))).toBe(false);
    for (const gone of ['brain/cards.ts', 'engine/engine.ts']) expect(files).not.toContain(gone);
    // It carries the device layer it needs: the recorder, the tray, telling someone, the case form
    for (const part of ['recorder.ts', 'tray.ts', 'broken/report.ts', 'broken/case-form.ts']) expect(files).toContain(part);
  });

  it("the app's boot check sends the person to /help when the app's scripts fail", () => {
    const index = fs.readFileSync(path.join(webDir, 'index.html'), 'utf8');
    expect(index).toContain("window.location.replace('/help?from=boot')");
    expect(index).not.toContain('help-lite');
    expect(index).not.toContain('__halleyHelpPending');
  });
});
