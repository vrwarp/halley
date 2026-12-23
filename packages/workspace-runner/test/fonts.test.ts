import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FONT_SKILL_PROMPT, hasFontContent } from '../src/font-skill.js';
import {
  addCssImport,
  addFonts,
  describeInstalledFont,
  detectFontFormat,
  googleFamilyQuery,
  MAX_UPLOADED_FONT_BYTES,
  parseFontFilename,
  parseGoogleFontRequest,
} from '../src/fonts.js';

const TTF = path.join(import.meta.dirname, 'fixtures/tiny-font.ttf');
const WOFF2 = Buffer.from('wOF2 pretend font');

/** Google Fonts with three families; Noto Serif TC has enough rules to be too large for every page. */
function fakeGoogle(overrides: { failFiles?: boolean } = {}): { fetchFn: typeof fetch; urls: string[] } {
  const urls: string[] = [];
  const meta = {
    familyMetadataList: [
      { family: 'Lora', category: 'Serif', fonts: { '400': {}, '700': {}, '400i': {}, '700i': {} }, axes: [{ tag: 'wght', min: 400, max: 700 }] },
      { family: 'Poppins', category: 'Sans Serif', fonts: { '400': {}, '700': {} }, axes: [] },
      { family: 'Noto Serif TC', category: 'Serif', fonts: { '200': {}, '900': {} }, axes: [{ tag: 'wght', min: 200, max: 900 }] },
    ],
  };
  const face = (subset: string, slug: string, style: string, weight: string, range: string) =>
    `/* ${subset} */\n@font-face {\n  font-family: 'X';\n  font-style: ${style};\n  font-weight: ${weight};\n  font-display: swap;\n  src: url(https://fonts.gstatic.com/s/${slug}/${subset.replace(/\W/g, '')}${style}${weight.replace(' ', '')}.woff2) format('woff2');\n  unicode-range: ${range};\n}\n`;
  const fetchFn = (async (input: string) => {
    urls.push(input);
    if (input.includes('/metadata/fonts')) return new Response(`)]}'\n${JSON.stringify(meta)}`);
    if (input.includes('css2?family=Lora')) {
      return new Response(['normal', 'italic'].flatMap((s) => [face('latin-ext', 'lora', s, '400 700', 'U+0100-02BA'), face('latin', 'lora', s, '400 700', 'U+0000-00FF')]).join(''));
    }
    if (input.includes('css2?family=Poppins')) return new Response(face('latin', 'poppins', 'normal', '400', 'U+0000-00FF') + face('latin', 'poppins', 'normal', '700', 'U+0000-00FF'));
    if (input.includes('css2?family=Noto')) {
      const range = Array.from({ length: 60 }, (_, i) => `U+${(0x4e00 + i * 3).toString(16)}`).join(', ');
      return new Response(Array.from({ length: 101 }, (_, i) => face('', `tc${i}`, 'normal', '200 900', range).replace('/*  */\n', '')).join(''));
    }
    if (overrides.failFiles) return new Response('no', { status: 503 });
    return new Response(WOFF2);
  }) as unknown as typeof fetch;
  return { fetchFn, urls };
}

describe('reading what the user sent', () => {
  it.each([
    ['Lora', ['Lora']],
    ['https://fonts.google.com/specimen/Playfair+Display?query=play', ['Playfair Display']],
    ['here: https://fonts.google.com/noto/specimen/Noto+Serif+TC', ['Noto Serif TC']],
    ['https://fonts.google.com/share?selection.family=Lora:ital,wght@0,400..700|Open+Sans:wght@300', ['Lora', 'Open Sans']],
    ['<link href="https://fonts.googleapis.com/css2?family=Lora:wght@400&amp;family=Poppins&display=swap" rel="stylesheet">', ['Lora', 'Poppins']],
    ['https://fonts.google.com/', []],
    ['https://example.com/font', []],
  ])('%s', (input, names) => {
    expect(parseGoogleFontRequest(input)).toEqual(names);
  });

  it.each([
    ['BrandSans-BoldItalic.woff2', 'Brand Sans', '700', 'italic'],
    ['BrandSans-Bold.woff2', 'Brand Sans', '700', 'normal'],
    ['BrandSansSemiBold.ttf', 'Brand Sans', '600', 'normal'],
    ['brand_sans-300.otf', 'Brand sans', '300', 'normal'],
    ['Brand Sans Extra Light Italic.ttf', 'Brand Sans', '200', 'italic'],
    ['Lora-Italic-VariableFont_wght.ttf', 'Lora', '100 900', 'italic'],
    ['Lora[wght].ttf', 'Lora', '100 900', 'normal'],
    ['Highlight.ttf', 'Highlight', '400', 'normal'],
    ['Copperplate.woff', 'Copperplate', '400', 'normal'],
    ['brand-webfont.woff', 'Brand', '400', 'normal'],
  ])('file name %s', (file, family, weight, style) => {
    expect(parseFontFilename(file)).toEqual({ family, weight, style });
  });

  it('asks Google for every weight and italic', () => {
    expect(googleFamilyQuery({ family: 'Open Sans', category: '', fonts: { '400': {}, '400i': {} }, axes: [{ tag: 'wght', min: 300, max: 800 }] })).toBe('Open+Sans:ital,wght@0,300..800;1,300..800');
    expect(googleFamilyQuery({ family: 'Poppins', category: '', fonts: { '700': {}, '400': {} } })).toBe('Poppins:wght@400;700');
    expect(googleFamilyQuery({ family: 'Molle', category: '', fonts: { '400i': {} } })).toBe('Molle:ital,wght@1,400');
  });

  it('loads the skill for font requests only', () => {
    expect(hasFontContent(['Can you use a nicer font?'])).toBe(true);
    expect(hasFontContent(['https://fonts.google.com/specimen/Lora'])).toBe(true);
    expect(hasFontContent(['換一個字體'])).toBe(true);
    expect(hasFontContent(['[Uploaded File] stagedId=x filename="Brand.ttf" mime=font/ttf'])).toBe(true);
    expect(hasFontContent(['make <h1 class="font-bold"> shorter'])).toBe(false);
    expect(FONT_SKILL_PROMPT).toContain('add_font');
  });

  it('puts an import after the existing ones', () => {
    expect(addCssImport('@import "tailwindcss";\n/* x */\nbody{}', './a.css')).toBe('@import "tailwindcss";\n@import "./a.css";\n/* x */\nbody{}');
    expect(addCssImport('/* @import "no"; */\nbody{}', './a.css')).toBe('@import "./a.css";\n/* @import "no"; */\nbody{}');
    expect(addCssImport('@import "./a.css";', './a.css')).toBe('@import "./a.css";');
  });
});

describe('addFonts', () => {
  let root: string;
  const read = (p: string) => fs.readFile(path.join(root, p), 'utf8');
  const write = async (p: string, text: string) => {
    await fs.mkdir(path.dirname(path.join(root, p)), { recursive: true });
    await fs.writeFile(path.join(root, p), text);
  };
  const snapshot = async () => ({ css: await read('src/styles/global.css'), files: (await fs.readdir(root, { recursive: true })).sort() });

  beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-fonts-'));
    await write('src/styles/global.css', '@import "tailwindcss";\n\nbody { margin: 0; }\n');
  });
  afterEach(() => fs.rm(root, { recursive: true, force: true }));

  it('installs a Google font whole, loads it everywhere and keeps the fonts the picker had', async () => {
    const [font] = await addFonts(root, { google: 'https://fonts.google.com/specimen/Lora' }, fakeGoogle().fetchFn);
    expect(font).toMatchObject({ family: 'Lora', className: 'font-lora', fileCount: 4, perPage: false, inPicker: true, loadedBy: 'src/styles/global.css', styles: ['400–700', '400–700 italic'] });
    expect((await fs.readdir(path.join(root, 'src/fonts/lora'))).sort()).toEqual([
      'lora-latin-400-700-italic.woff2', 'lora-latin-400-700.woff2', 'lora-latin-ext-400-700-italic.woff2', 'lora-latin-ext-400-700.woff2', 'lora.css',
    ]);
    const css = await read('src/fonts/lora/lora.css');
    expect(css).toContain('unicode-range: U+0100-02BA;');
    expect(css).not.toContain('gstatic');
    const site = await read('src/styles/global.css');
    expect(site.startsWith('@import "tailwindcss";\n@import "../fonts/lora/lora.css";\n')).toBe(true);
    expect(site).toContain('@theme {\n  --font-lora: "Lora", ui-serif, Georgia, serif;\n}');
    const fonts = JSON.parse(await read('.halley.json')).editor.fonts;
    expect(fonts.map((f: { id: string }) => f.id)).toEqual(['sans', 'serif', 'mono', 'lora']);
  });

  it('changes nothing the second time, and keeps other .halley.json settings', async () => {
    await write('.halley.json', JSON.stringify({ checks: ['npm test'], editor: { fonts: [], textSizes: [{ id: 'a' }] } }));
    await addFonts(root, { google: 'Lora' }, fakeGoogle().fetchFn);
    const before = [await snapshot(), await read('.halley.json')];
    await addFonts(root, { google: 'lora' }, fakeGoogle().fetchFn);
    expect([await snapshot(), await read('.halley.json')]).toEqual(before);
    expect(JSON.parse(await read('.halley.json'))).toMatchObject({ checks: ['npm test'], editor: { textSizes: [{ id: 'a' }], fonts: [{ id: 'lora' }] } });
  });

  it('adds its .halley.json entry without reformatting the file', async () => {
    const before = '{\n  "editor": {\n    "fonts": [\n      { "id": "a", "label": "A", "className": "font-a" }\n    ],\n    "textSizes": [{ "id": "x" }]\n  }\n}\n';
    await write('.halley.json', before);
    await addFonts(root, { google: 'Lora' }, fakeGoogle().fetchFn);
    const after = await read('.halley.json');
    expect(before.trimEnd().split('\n').every((line) => after.includes(line))).toBe(true);
    expect(JSON.parse(after).editor.fonts).toHaveLength(2);
  });

  it('keeps a Chinese font off other pages and pairs it by language', async () => {
    const { fetchFn } = fakeGoogle();
    await addFonts(root, { google: 'Lora' }, fetchFn);
    const [tc] = await addFonts(root, { google: 'Noto Serif TC', pairWith: 'font-lora' }, fetchFn);
    expect(tc).toMatchObject({ fileCount: 101, perPage: true, inPicker: false, loadedBy: null, pairedWith: { className: 'font-lora', lang: 'zh-Hant' } });
    expect(await read('src/styles/global.css')).not.toContain('noto-serif-tc.css');
    expect(await read('src/fonts/noto-serif-tc/noto-serif-tc.css')).toContain(
      ':lang(zh-Hant), :lang(zh-TW) {\n  --font-lora: "Lora", "Noto Serif TC", ui-serif, Georgia, serif;\n}',
    );
    const told = describeInstalledFont(tc!);
    expect(told).toContain('NOT loaded on every page');
    expect(told).toContain('lang="zh-Hant"');
    // Pairing with a second font keeps the first pairing
    await addFonts(root, { google: 'Noto Serif TC', pairWith: 'font-sans' }, fetchFn);
    const css = await read('src/fonts/noto-serif-tc/noto-serif-tc.css');
    expect(css).toContain('--font-lora: "Lora", "Noto Serif TC"');
    expect(css).toContain('--font-sans: ui-sans-serif, "Noto Serif TC"');
  });

  it('writes nothing when a font is unknown or a download fails', async () => {
    const before = await snapshot();
    await expect(addFonts(root, { google: 'Lora Pro' }, fakeGoogle().fetchFn)).rejects.toThrow(/not on Google Fonts.*Lora/);
    await expect(addFonts(root, { google: 'Lora' }, fakeGoogle({ failFiles: true }).fetchFn)).rejects.toThrow(/Nothing was changed/);
    await expect(addFonts(root, { google: 'Lora', pairWith: 'sans' }, fakeGoogle().fetchFn)).rejects.toThrow(/pairWith is only for/);
    expect(await snapshot()).toEqual(before);
  });

  it('converts an attached TTF and adds later styles to it', async () => {
    const bytes = await fs.readFile(TTF);
    await addFonts(root, { files: [{ filename: 'BrandSans-Regular.ttf', bytes }] });
    const [font] = await addFonts(root, { files: [{ filename: 'BrandSans-Bold.ttf', bytes }] });
    expect(font).toMatchObject({ family: 'Brand Sans', className: 'font-brand-sans', styles: ['700', '400'] });
    const out = await fs.readFile(path.join(root, 'src/fonts/brand-sans/brand-sans-700.woff2'));
    expect(detectFontFormat(out)).toBe('woff2');
    expect(await fs.readdir(path.join(root, 'src/fonts/brand-sans'))).toContain('brand-sans-400.woff2');
  });

  it('refuses files it cannot use well', async () => {
    const files = (filename: string, bytes: Buffer) => ({ files: [{ filename, bytes }] });
    await expect(addFonts(root, files('Fake.ttf', Buffer.from('not a font')))).rejects.toThrow(/not a font file/);
    await expect(addFonts(root, files('Broken.ttf', Buffer.concat([Buffer.from([0, 1, 0, 0]), Buffer.alloc(40, 7)])))).rejects.toThrow(/damaged/);
    await expect(addFonts(root, files('Ming.woff2', Buffer.concat([WOFF2, Buffer.alloc(MAX_UPLOADED_FONT_BYTES)])))).rejects.toThrow(/Google Fonts/);
    await expect(addFonts(root, { files: [{ filename: 'A.woff2', bytes: WOFF2 }, { filename: 'B.woff2', bytes: WOFF2 }] })).rejects.toThrow(/different fonts/);
  });

  it("leaves a font folder it didn't make alone", async () => {
    await write('src/fonts/lora/notes.txt', 'mine');
    await expect(addFonts(root, { google: 'Lora' }, fakeGoogle().fetchFn)).rejects.toThrow(/left alone/);
    expect(await read('src/fonts/lora/notes.txt')).toBe('mine');
  });

  it('works without Tailwind, and without any stylesheet', async () => {
    await write('src/styles/global.css', 'body { margin: 0; }\n');
    await addFonts(root, { files: [{ filename: 'Brand.woff2', bytes: WOFF2 }] });
    expect(await read('src/styles/global.css')).toContain('.font-brand {\n  font-family: var(--font-brand);\n}');
    await fs.rm(path.join(root, 'src/styles'), { recursive: true });
    const [other] = await addFonts(root, { files: [{ filename: 'Other.woff2', bytes: WOFF2 }] });
    expect(other!.loadedBy).toBeNull();
    expect(await read('src/fonts/other/other.css')).toContain('.font-other {');
  });
});
