#!/usr/bin/env node
// Lists the **bold** phrases in docs/help/*.md that do not appear in the app's source. Bold means
// "this exact wording is on screen", so a phrase listed here is either mistyped, invented, or
// wording the app no longer uses.
//
//   node scripts/check-help-labels.mjs               # every document
//   node scripts/check-help-labels.mjs publishing    # one topic
//
// Variable parts are allowed: write them as … or <name> or (name) or N or a number, and only the
// fixed words around them are checked. The "Common questions" section is skipped. Exits 1 when
// anything is listed, so it can be used as a gate while editing; it is not part of CI.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const docsDir = path.join(root, 'docs', 'help');
const only = process.argv[2];

const normalize = (s) =>
  s
    .replace(/&apos;|&#39;|’|‘|\\'/g, "'")
    .replace(/&quot;|“|”/g, '"')
    .replace(/&mdash;/g, '—')
    .replace(/&middot;/g, '·')
    .replace(/&amp;/g, '&')
    .replace(/\\([*_`<>])/g, '$1')
    .replace(/\s+/g, ' ');

const tracked = execFileSync('git', ['ls-files', 'packages', 'README.md', 'docs'], { cwd: root, encoding: 'utf8' })
  .split('\n')
  .filter((f) => /\.(tsx?|mjs|md|astro|ps1|html)$/.test(f))
  .filter((f) => !/\.test\.|\/test\/|\.generated\.|^docs\/help\//.test(f));
const haystack = normalize(tracked.map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('\n'));

const VARIABLE = /…|\.\.\.|<[^>]*>|\([^)]*\)|\{[^}]*\}|\$?\b[NXY]\b|\$?\d[\d.,:/]*/g;
let total = 0;
for (const file of fs.readdirSync(docsDir).filter((f) => f.endsWith('.md') && f !== 'README.md').sort()) {
  if (only && file !== `${only}.md`) continue;
  // questions in the closing section are bold for readability, not on-screen wording
  const text = fs.readFileSync(path.join(docsDir, file), 'utf8').split(/^## Common questions/m)[0];
  const labels = [...new Set([...text.matchAll(/\*\*(.+?)\*\*/g)].map((m) => m[1]))];
  const unknown = labels.filter((label) => {
    const fragments = normalize(label)
      .split(VARIABLE)
      .map((p) => p.replace(/^[\s.:;,·"'-]+|[\s.:;,·"'-]+$/g, ''))
      .filter((p) => p.length >= 3);
    return fragments.some((p) => !haystack.includes(p));
  });
  console.log(`${file}: ${labels.length} bold phrases, ${unknown.length} not found in the app's source`);
  for (const u of unknown) console.log(`  ${u}`);
  total += unknown.length;
}
process.exit(total > 0 ? 1 : 0);
