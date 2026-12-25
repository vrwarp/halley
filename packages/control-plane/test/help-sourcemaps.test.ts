/**
 * Decision 25: the server keeps the web app's source maps and maps minified frames to Halley's real
 * files and functions for the brief, the triage line and the fingerprint. A fingerprint stays the
 * same across rebuilds of the same code (new file hashes, new minified names, moved columns).
 * The maps are never served (see help-sourcemaps-static below and the e2e test).
 */
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { HELP_EVENT_SCHEMA_VERSION, normalizeStack, type HelpEvent } from '@halley/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { caseFingerprint } from '../src/help/fingerprint.js';
import { SourceMaps, encodeVlq, halleySourcePath, parseSourceMap } from '../src/help/sourcemaps.js';

const tmpDirs: string[] = [];
afterEach(async () => {
  for (const d of tmpDirs.splice(0)) await fs.rm(d, { recursive: true, force: true });
});

async function tmp(): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-maps-'));
  tmpDirs.push(d);
  return d;
}

const errorEvent = (stack: string): HelpEvent => ({ v: HELP_EVENT_SCHEMA_VERSION, t: 1, seq: 1, kind: 'error', name: 'TypeError', frames: normalizeStack(stack) }) as HelpEvent;

describe('source maps on the server (decision 25)', () => {
  it('decodes VLQ mappings and maps a minified position to the real file, line and the caller-named function', async () => {
    expect(parseSourceMap({ sources: ['a'], names: [], mappings: encodeVlq([0, 0, 0, 0]) }).lines[0]![0]).toMatchObject({ col: 0, source: 0, line: 0, srcCol: 0 });
    const dir = await tmp();
    await fs.mkdir(path.join(dir, 'assets'));
    // Line 1 of the bundle: `function Te(){throw x}function Qa(){Te()}`
    //  col 0  → src/help/publish.ts 10:2 (inside publishNow)
    //  col 30 → src/help/sheet.tsx 4:6, the call `Te()` naming publishNow
    const mappings = [encodeVlq([0, 0, 9, 2]), encodeVlq([30, 1, -6, 4, 0])].join(',');
    await fs.writeFile(path.join(dir, 'assets/index-AAAA1111.js.map'), JSON.stringify({ version: 3, sources: ['../../src/help/publish.ts', '../../src/help/sheet.tsx'], names: ['publishNow'], mappings }));
    const maps = new SourceMaps(dir);
    const out = maps.symbolicate([
      { file: 'assets/index-AAAA1111.js', line: 1, col: 5, fn: 'Te' },
      { file: 'assets/index-AAAA1111.js', line: 1, col: 33, fn: 'Qa' },
    ]);
    expect(out[0]).toEqual({ file: 'web/src/help/publish.ts', line: 10, col: 3, fn: 'publishNow' });
    expect(out[1]).toMatchObject({ file: 'web/src/help/sheet.tsx', line: 4 });
    // No map on the server (an old bundle on a phone): the frame stays as it was
    expect(maps.symbolicate([{ file: 'assets/index-ZZZZ9999.js', line: 1, col: 5, fn: 'Te' }])).toEqual([{ file: 'assets/index-ZZZZ9999.js', line: 1, col: 5, fn: 'Te' }]);
    // Only Halley's own sources get a name; libraries are external
    expect(halleySourcePath('../../../../node_modules/.pnpm/react@19/node_modules/react/index.js')).toBeNull();
    expect(halleySourcePath('../../../shared/dist/help-events.js')).toBe('shared/dist/help-events.js');
    expect(halleySourcePath('../../src/App.tsx')).toBe('web/src/App.tsx');
  });

  it('a real minified build, rebuilt after unrelated code changed: new file hash, new minified names, the same fingerprint with real names', async () => {
    // Vite (the web app's own bundler) builds a small app twice, with hidden source maps like Halley's
    const vitePath = path.resolve(import.meta.dirname, '../../web/node_modules/vite/dist/node/index.js');
    const { build } = (await import(vitePath)) as typeof import('vite');
    // macOS's temp folder is a symlink, and Vite needs the real path
    const root = await fs.realpath(await tmp());
    await fs.mkdir(path.join(root, 'src'));
    await fs.writeFile(
      path.join(root, 'src/publish.ts'),
      ['export function publishNow(draft: { pages?: string[] }): number {', '  return draft.pages!.length;', '}', 'export function pressPublish(d: { pages?: string[] }): number {', '  return publishNow(d) + 1;', '}', ''].join('\n'),
    );
    const builds: Array<{ file: string; stack: string }> = [];
    for (const extra of ['', 'export const unrelated = [1, 2, 3].map((n) => n * 2).join(",");\nconsole.log(unrelated);\n']) {
      await fs.writeFile(path.join(root, 'src/main.ts'), `${extra}import { pressPublish } from './publish';\n(globalThis as any).run = () => pressPublish({});\n`);
      await fs.writeFile(path.join(root, 'index.html'), '<script type="module" src="/src/main.ts"></script>');
      const outDir = path.join(root, `dist-${builds.length}`);
      await build({ root, logLevel: 'silent', configFile: false, build: { outDir, sourcemap: 'hidden', minify: 'esbuild', modulePreload: false } });
      const file = (await fs.readdir(path.join(outDir, 'assets'))).find((f) => f.endsWith('.js'))!;
      const code = await fs.readFile(path.join(outDir, 'assets', file), 'utf8');
      // The built file never points at its map
      expect(code).not.toContain('sourceMappingURL');
      // The maps move beside the served folder, as Halley's build does
      const mapsDir = path.join(root, 'sourcemaps', 'assets');
      await fs.mkdir(mapsDir, { recursive: true });
      await fs.rename(path.join(outDir, 'assets', `${file}.map`), path.join(mapsDir, `${file}.map`));
      // Run it as a browser would load it, from Halley's address, and keep the real stack
      const sandbox: Record<string, unknown> = { console: { log: () => {} } };
      sandbox.globalThis = sandbox;
      vm.createContext(sandbox);
      new vm.Script(code.replace(/^import.*$/gm, ''), { filename: `https://halley.example.org/assets/${file}` }).runInContext(sandbox);
      let stack = '';
      try {
        (sandbox.run as () => unknown)();
      } catch (err) {
        stack = String((err as Error).stack);
      }
      builds.push({ file, stack });
    }
    expect(builds[0]!.file).not.toBe(builds[1]!.file);
    const maps = new SourceMaps(path.join(root, 'sourcemaps'));
    const fingerprints = builds.map((b) => {
      const events = maps.symbolicateEvents([errorEvent(b.stack)]);
      const frames = (events[0] as Extract<HelpEvent, { kind: 'error' }>).frames;
      return { frames, fp: caseFingerprint({ events, serverErrorCodes: [], situation: 'app_crashed', route: null }) };
    });
    // Real names: the function that threw, in its real file
    expect(fingerprints[0]!.frames[0]).toMatchObject({ file: 'web/src/publish.ts', fn: 'publishNow' });
    expect(fingerprints[0]!.frames[0]!.line).toBe(2);
    expect(fingerprints[0]!.fp.parts.frames[0]).toMatch(/:publishNow$/);
    // Stable across the rebuild
    expect(fingerprints[1]!.fp.hash).toBe(fingerprints[0]!.fp.hash);
    // Without the maps the minified frames differ by file only (the old behaviour, still stable by file)
    const raw = builds.map((b) => caseFingerprint({ events: [errorEvent(b.stack)], serverErrorCodes: [], situation: 'app_crashed', route: null }).parts.frames);
    expect(raw[0]!.join()).not.toMatch(/publishNow/);
  });
});
