#!/usr/bin/env node
// Compiles the app-help documents in docs/help/*.md into the module the Halley agent's
// `halley_help` tool reads (packages/workspace-runner/src/help-docs.generated.ts).
//
//   node scripts/build-help-docs.mjs            # rewrite the generated module
//   node scripts/build-help-docs.mjs --check    # fail if it is out of date or a doc is malformed
//   node scripts/build-help-docs.mjs --stale    # list docs whose sources changed since the doc did
//
// Each doc starts with frontmatter: topic, title, summary and `sources` (the repo files it was
// written from). `sources` never reaches the agent; it exists so --stale can say which docs to
// regenerate. See docs/help/README.md.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const docsDir = path.join(root, 'docs', 'help');
const outPath = path.join(root, 'packages', 'workspace-runner', 'src', 'help-docs.generated.ts');
const SUMMARY_MAX = 200;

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
  const body = m[2].trim();
  if (!body) fail('document has no body');
  return { topic: meta.topic, title: meta.title, summary: meta.summary, sources: meta.sources, body };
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
        `    summary: ${JSON.stringify(d.summary)},\n    body: ${JSON.stringify(d.body)},\n  },\n`,
    )
    .join('');
  return (
    '// GENERATED from docs/help/*.md by scripts/build-help-docs.mjs. Do not edit by hand:\n' +
    '// change the markdown and run `pnpm help:build`.\n\n' +
    'export interface HelpDoc {\n  topic: string;\n  title: string;\n  summary: string;\n  body: string;\n}\n\n' +
    `export const HELP_DOCS: readonly HelpDoc[] = [\n${entries}];\n`
  );
}

function lastCommitTime(paths) {
  const out = execFileSync('git', ['log', '-1', '--format=%ct', '--', ...paths], { cwd: root, encoding: 'utf8' });
  return Number(out.trim() || 0);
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
      const docTime = lastCommitTime([`docs/help/${d.topic}.md`]);
      const changed = d.sources.filter((s) => fs.existsSync(path.join(root, s)) && lastCommitTime([s]) > docTime);
      if (changed.length === 0) continue;
      stale += 1;
      console.log(`${d.topic}: sources changed since the doc was last updated`);
      for (const s of changed) console.log(`  ${s}`);
    }
    for (const line of missing) console.log(line);
    console.log(stale === 0 ? 'All help docs are newer than their sources.' : `\n${stale} doc(s) to review. See docs/help/README.md.`);
    return;
  }

  const rendered = renderModule(docs);
  if (args.has('--check')) {
    const current = fs.existsSync(outPath) ? fs.readFileSync(outPath, 'utf8') : '';
    const problems = [...missing];
    if (current !== rendered) problems.push('help-docs.generated.ts is out of date: run `pnpm help:build` and commit the result');
    if (problems.length > 0) {
      for (const p of problems) console.error(p);
      process.exit(1);
    }
    console.log(`Help docs OK (${docs.length} topics).`);
    return;
  }
  fs.writeFileSync(outPath, rendered);
  for (const line of missing) console.warn(`warning: ${line}`);
  console.log(`Wrote ${path.relative(root, outPath)} (${docs.length} topics).`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
