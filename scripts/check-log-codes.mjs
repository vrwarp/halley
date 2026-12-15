#!/usr/bin/env node
// Fails when a server error-level log line has no `code` field.
//
//   node scripts/check-log-codes.mjs            # check
//   node scripts/check-log-codes.mjs --verbose  # also list every error log and its code
//
// Halley Help exports only structured fields of log lines (never `msg` or `err.message`), so every
// error line needs a stable code (`PREVIEW_READY_TIMEOUT`) to be useful outside the church.
// Checked: `logger.error(…)` and `log('error', …)` calls in packages/control-plane/src and
// packages/workspace-runner/src (tests and the loggers themselves excluded). A call passes when its arguments contain
// `code: '<UPPER_SNAKE>'` or `code: <identifier>` (a constant).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { findErrorLogCalls } from './log-codes-detect.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const verbose = process.argv.includes('--verbose');
const PACKAGES = ['control-plane', 'workspace-runner'];
const isTestFile = (rel) =>
  /\.(test|spec)\.[cm]?[jt]sx?$/.test(rel) || /(^|\/)(__tests__|__mocks__|test|tests)\//.test(rel);

function* walk(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === 'dist') continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) yield* walk(abs);
    else if (/\.[cm]?tsx?$/.test(ent.name) && !ent.name.endsWith('.d.ts')) yield abs;
  }
}

const missing = [];
const codes = new Map();
let total = 0;
for (const pkg of PACKAGES) {
  const srcDir = path.join(root, 'packages', pkg, 'src');
  for (const abs of walk(srcDir)) {
    const rel = path.relative(srcDir, abs).split(path.sep).join('/');
    // The loggers themselves only forward calls
    if (isTestFile(rel) || rel === 'log.ts') continue;
    for (const call of findErrorLogCalls(fs.readFileSync(abs, 'utf8'))) {
      total++;
      const where = `${path.relative(root, abs)}:${call.line}`;
      if (!call.code) missing.push(`${where}  ${call.snippet}`);
      else {
        if (verbose) console.log(`${where}  ${call.code}`);
        codes.set(call.code, (codes.get(call.code) ?? 0) + 1);
      }
    }
  }
}

if (missing.length > 0) {
  console.error(`Error-level log lines without a code (${missing.length} of ${total}):`);
  for (const m of missing) console.error(`  ${m}`);
  console.error("Add a stable code, e.g. logger.error('…', { code: 'PREVIEW_READY_TIMEOUT', … }).");
  process.exit(1);
}
console.log(`OK: all ${total} error-level log lines have a code (${codes.size} distinct).`);
