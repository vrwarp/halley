#!/usr/bin/env node
// Compiles the app-help documents in docs/help/*.md into the module the Halley agent's
// `halley_help` tool reads (packages/workspace-runner/src/help-docs.generated.ts).
//
//   node scripts/build-help-docs.mjs            # rewrite the generated module
//   node scripts/build-help-docs.mjs --check    # fail if it is out of date or a doc is malformed
//   node scripts/build-help-docs.mjs --stale    # list docs whose sources changed since last reviewed
//
// Pictures written as ![caption](images/name.jpg) are compiled into help-images.generated.ts and
// handed to the agent as image blocks; scripts/capture-help-screenshots.ts takes them.
//
// Each doc starts with frontmatter: topic, title, summary, `reviewed` (the commit it was last
// checked against) and `sources` (the repo files it was written from). The last two never reach
// the agent; --stale uses them to say which docs to revisit. See docs/help/README.md.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const docsDir = path.join(root, 'docs', 'help');
const outPath = path.join(root, 'packages', 'workspace-runner', 'src', 'help-docs.generated.ts');
const imagesOutPath = path.join(root, 'packages', 'workspace-runner', 'src', 'help-images.generated.ts');
// The same documents (text only) for Halley Help's agent in the control plane (`@halley/shared/help-docs`).
const sharedOutPath = path.join(root, 'packages', 'shared', 'src', 'help-docs.generated.ts');
const SUMMARY_MAX = 200;
const IMAGE_MAX_BYTES = 150_000;
const IMAGE_REF = /!\[([^\]]*)\]\(images\/([a-z0-9-]+\.jpg)\)/g;

/** Parses one help doc. Throws with the file name on any malformed frontmatter. */
export function parseHelpDoc(file, text) {
  const fail = (msg) => {
    throw new Error(`${file}: ${msg}`);
  };
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text.replace(/\r\n/g, '\n'));
  if (!m) fail('missing frontmatter block');
  const meta = { sources: [] };
  let inSources = false;
  for (const line of m[1].split('\n')) {
    const item = /^\s+-\s+(.+)$/.exec(line);
    if (inSources && item) {
      meta.sources.push(item[1].trim());
      continue;
    }
    const kv = /^([a-z]+):\s*(.*)$/.exec(line);
    if (!kv) fail(`unreadable frontmatter line: ${line}`);
    inSources = kv[1] === 'sources';
    if (!inSources) meta[kv[1]] = kv[2].trim();
  }
  for (const key of ['topic', 'title', 'summary']) if (!meta[key]) fail(`frontmatter needs "${key}"`);
  if (!/^[a-z][a-z0-9-]*$/.test(meta.topic)) fail(`topic "${meta.topic}" must be lowercase-with-dashes`);
  if (`${meta.topic}.md` !== path.basename(file)) fail(`topic "${meta.topic}" must match the file name`);
  if (meta.summary.length > SUMMARY_MAX) fail(`summary is over ${SUMMARY_MAX} characters`);
  if (meta.sources.length === 0) fail('frontmatter needs at least one entry under "sources"');
  if (!m[2].trim()) fail('document has no body');
  if (/!\[[^\]]*\]\((?!images\/[a-z0-9-]+\.jpg\))/.test(m[2])) fail('pictures must be written ![caption](images/name.jpg)');
  // The agent gets pictures as separate image blocks, so the text keeps a numbered marker in place.
  const images = [];
  const body = m[2]
    .replace(IMAGE_REF, (_all, caption, file) => {
      if (!caption.trim()) fail(`picture ${file} needs a caption`);
      images.push({ file, caption: caption.trim() });
      return `[Screenshot ${images.length}: ${caption.trim()}]`;
    })
    .trim();
  if (meta.reviewed && !/^[0-9a-f]{7,40}$/.test(meta.reviewed)) fail('"reviewed" must be a commit id from `git rev-parse --short HEAD`');
  return { topic: meta.topic, title: meta.title, summary: meta.summary, reviewed: meta.reviewed, sources: meta.sources, body, images };
}

function loadDocs() {
  return fs
    .readdirSync(docsDir)
    .filter((f) => f.endsWith('.md') && f !== 'README.md')
    .sort()
    .map((f) => parseHelpDoc(`docs/help/${f}`, fs.readFileSync(path.join(docsDir, f), 'utf8')));
}

export function renderModule(docs) {
  const entries = docs
    .map(
      (d) =>
        `  {\n    topic: ${JSON.stringify(d.topic)},\n    title: ${JSON.stringify(d.title)},\n` +
        `    summary: ${JSON.stringify(d.summary)},\n    body: ${JSON.stringify(d.body)},\n` +
        `    images: ${JSON.stringify(d.images)},\n  },\n`,
    )
    .join('');
  return (
    '// GENERATED from docs/help/*.md by scripts/build-help-docs.mjs. Do not edit by hand:\n' +
    '// change the markdown and run `pnpm help:build`.\n\n' +
    'export interface HelpDoc {\n  topic: string;\n  title: string;\n  summary: string;\n  body: string;\n' +
    '  /** Screenshots in the order the body\'s `[Screenshot N: …]` markers refer to them. */\n' +
    '  images: ReadonlyArray<{ file: string; caption: string }>;\n}\n\n' +
    `export const HELP_DOCS: readonly HelpDoc[] = [\n${entries}];\n`
  );
}

/** The pictures the docs reference, base64-encoded so they ship inside the runner's compiled output. */
export function renderImagesModule(docs, readImage) {
  const files = [...new Set(docs.flatMap((d) => d.images.map((i) => i.file)))].sort();
  const entries = files.map((f) => `  ${JSON.stringify(f)}:\n    ${JSON.stringify(readImage(f).toString('base64'))},\n`).join('');
  return (
    '// GENERATED from docs/help/images by scripts/build-help-docs.mjs. Do not edit by hand.\n\n' +
    "export const HELP_IMAGE_MIME = 'image/jpeg';\n\n" +
    `export const HELP_IMAGES: Readonly<Record<string, string>> = {\n${entries}};\n`
  );
}

/**
 * The commit a doc was last checked against: its `reviewed` frontmatter when that commit still
 * exists (it may not after a squash or rebase), otherwise the doc's own last commit.
 */
function reviewedCommit(doc) {
  if (doc.reviewed) {
    try {
      execFileSync('git', ['cat-file', '-e', `${doc.reviewed}^{commit}`], { cwd: root, stdio: 'ignore' });
      return doc.reviewed;
    } catch (err) {
      console.warn(`docs/help/${doc.topic}.md: reviewed commit ${doc.reviewed} not found, using the doc's last commit (${err.status})`);
    }
  }
  const last = execFileSync('git', ['log', '-1', '--format=%h', '--', `docs/help/${doc.topic}.md`], { cwd: root, encoding: 'utf8' }).trim();
  return last || 'HEAD';
}

function main() {
  const args = new Set(process.argv.slice(2));
  const docs = loadDocs();
  if (docs.length === 0) throw new Error('docs/help has no help documents');

  const missing = docs.flatMap((d) =>
    d.sources.filter((s) => !fs.existsSync(path.join(root, s))).map((s) => `docs/help/${d.topic}.md lists a missing source: ${s}`),
  );

  if (args.has('--stale')) {
    let stale = 0;
    for (const d of docs) {
      const since = reviewedCommit(d);
      const changed = execFileSync('git', ['diff', '--name-only', since, 'HEAD', '--', ...d.sources], { cwd: root, encoding: 'utf8' })
        .split('\n')
        .filter(Boolean);
      if (changed.length === 0) continue;
      stale += 1;
      console.log(`${d.topic}: sources changed since the doc was last reviewed (${since})`);
      for (const s of changed) console.log(`  ${s}`);
      console.log(`  see what changed: git diff ${since} HEAD -- ${changed.join(' ')}`);
      if (d.images.length > 0) console.log(`  its screenshots: ${d.images.map((i) => `docs/help/images/${i.file}`).join(' ')}`);
    }
    for (const line of missing) console.log(line);
    console.log(stale === 0 ? 'No help doc has sources changed since it was reviewed.' : `\n${stale} doc(s) to review. See docs/help/README.md.`);
    return;
  }

  const imageProblems = [];
  const readImage = (file) => {
    const abs = path.join(docsDir, 'images', file);
    if (!fs.existsSync(abs)) {
      imageProblems.push(`docs/help/images/${file} is referenced but missing: run \`pnpm help:screenshots\``);
      return Buffer.alloc(0);
    }
    const buf = fs.readFileSync(abs);
    if (buf.length > IMAGE_MAX_BYTES) imageProblems.push(`docs/help/images/${file} is over ${IMAGE_MAX_BYTES} bytes`);
    return buf;
  };
  const rendered = renderModule(docs);
  const renderedImages = renderImagesModule(docs, readImage);
  const used = new Set(docs.flatMap((d) => d.images.map((i) => i.file)));
  const imagesDir = path.join(docsDir, 'images');
  for (const f of fs.existsSync(imagesDir) ? fs.readdirSync(imagesDir) : []) {
    if (!used.has(f)) imageProblems.push(`docs/help/images/${f} is not used by any help document`);
  }
  if (imageProblems.length > 0 && !args.has('--check')) throw new Error(imageProblems.join('\n'));
  if (args.has('--check')) {
    const current = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : '';
    const currentImages = fs.existsSync(imagesOutPath) ? fs.readFileSync(imagesOutPath, 'utf8') : '';
    const problems = [...missing, ...imageProblems];
    if (currentImages !== renderedImages) problems.push('help-images.generated.ts is out of date: run `pnpm help:build` and commit the result');
    if (current !== rendered) problems.push('help-docs.generated.ts is out of date: run `pnpm help:build` and commit the result');
    const currentShared = fs.existsSync(sharedOutPath) ? fs.readFileSync(sharedOutPath, 'utf8') : '';
    if (currentShared !== rendered) problems.push('packages/shared/src/help-docs.generated.ts is out of date: run `pnpm help:build` and commit the result');
    if (problems.length > 0) {
      for (const p of problems) console.error(p);
      process.exit(1);
    }
    console.log(`Help docs OK (${docs.length} topics).`);
    return;
  }
  fs.writeFileSync(outPath, rendered);
  fs.writeFileSync(sharedOutPath, rendered);
  fs.writeFileSync(imagesOutPath, renderedImages);
  for (const line of missing) console.warn(`warning: ${line}`);
  console.log(`Wrote ${path.relative(root, outPath)} (${docs.length} topics) and ${path.relative(root, imagesOutPath)} (${used.size} screenshots).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
