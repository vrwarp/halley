#!/usr/bin/env node
/**
 * `pnpm repro --case HLP-XXXX-XXXX`: replays a Halley Help case against your own Halley.
 *
 * 1. Finds the case's JSON bundle: `--bundle case-<code>.json`, else `repro/cases/case-<code>.json`,
 *    else the GitHub issue that carries it (`GITHUB_TOKEN`; `--repo`, default `HALLEY_HELP_REPO` or
 *    `vrwarp/halley`; `--github-api`, default `GITHUB_API_URL` or https://api.github.com).
 * 2. Writes `repro/out/case-<code>.mjs` (`--out <dir>`): a Playwright script built only from the
 *    bundle's checked steps (typed text is `<typed text n>`).
 * 3. Runs it (unless `--no-run`) against `--base` (or `HALLEY_REPRO_BASE`, default
 *    http://localhost:5173), signing in with dev login when `--email` is given; `--session <draft id>`
 *    fills in draft screens. Chromium: `HALLEY_REPRO_CHROMIUM` or `HALLEY_E2E_CHROMIUM_PATH`, else
 *    Playwright's own.
 * 4. Says "Reproduced" (exit 1), "Replay now passes ✓" (exit 0) or "not reached" (exit 2). With
 *    `--report` it comments `/replay passes <commit>` or `/replay fails <commit>` on the issue, and
 *    Halley shows it before the "fixed" message is approved.
 *
 * Halley Help never reproduces problems itself (owner decision 4): the developer runs this.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { EXIT, extractBundle, generateScript, issueIsCase, parseArgs, readBundle, reportComment, verdict } from './lib.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function github(api, token, method, url, body) {
  const res = await fetch(`${api}${url}`, {
    method,
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'halley-repro', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!res.ok) throw new Error(`GitHub said ${res.status} for ${method} ${url}`);
  return res.json();
}

async function findOnGitHub(opts, api, token, repo) {
  if (opts.issue) {
    const issue = await github(api, token, 'GET', `/repos/${repo}/issues/${opts.issue}`);
    return issueIsCase(issue.body, opts.case) ? issue : null;
  }
  for (let page = 1; page <= 10; page++) {
    const list = await github(api, token, 'GET', `/repos/${repo}/issues?state=all&labels=help&per_page=100&page=${page}`);
    const hit = list.find((i) => issueIsCase(i.body, opts.case));
    if (hit) return hit;
    if (list.length < 100) break;
  }
  return null;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const code = opts.case;
  const api = (opts.githubApi || process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, '');
  const repo = opts.repo || process.env.HALLEY_HELP_REPO || 'vrwarp/halley';
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '';
  let bundle = null;
  let issueNumber = opts.issue;
  const local = opts.bundle ? path.resolve(opts.bundle) : path.join(root, 'repro', 'cases', `case-${code}.json`);
  const text = await fs.readFile(local, 'utf8').catch((err) => {
    if (err.code === 'ENOENT' && !opts.bundle) return null;
    throw err;
  });
  if (text !== null) bundle = text.trimStart().startsWith('{') ? JSON.parse(text) : extractBundle(text);
  else {
    const issue = await findOnGitHub(opts, api, token, repo);
    if (!issue) throw new Error(`No issue in ${repo} carries ${code}. Pass --bundle case-${code}.json or --issue <number>.`);
    issueNumber = issue.number;
    bundle = extractBundle(issue.body);
  }
  const read = readBundle(bundle, code);
  const outDir = path.resolve(opts.out || path.join(root, 'repro', 'out'));
  await fs.mkdir(outDir, { recursive: true });
  const file = path.join(outDir, `case-${code}.mjs`);
  await fs.writeFile(file, generateScript(code, read));
  console.log(`Wrote ${path.relative(process.cwd(), file) || file} (${read.steps.length} steps${read.failing ? `; it failed at ${read.failing.method} ${read.failing.route}` : ''}).`);
  for (const n of read.notes) console.log(`Note: ${n}`);
  if (!opts.run) return 0;

  const require = createRequire(path.join(root, 'packages', 'control-plane', 'package.json'));
  const { chromium } = require('playwright');
  const script = await import(`${pathToFileURL(file).href}?t=${Date.now()}`);
  const base = opts.base || process.env.HALLEY_REPRO_BASE || 'http://localhost:5173';
  const run = await script.reproduce({
    chromium,
    base,
    email: opts.email,
    session: opts.session,
    executablePath: process.env.HALLEY_REPRO_CHROMIUM || process.env.HALLEY_E2E_CHROMIUM_PATH || undefined,
    log: (l) => console.log(`  ${l}`),
  });
  for (const n of run.notes) console.log(`Note: ${n}`);
  const v = verdict(read.failing, run.seen);
  console.log(v.line);
  if (opts.report) {
    const commit = opts.commit || (() => {
      try {
        return execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
      } catch (err) {
        console.log(`Note: no commit to report (${err instanceof Error ? err.message.split('\n')[0] : String(err)}).`);
        return null;
      }
    })();
    const comment = reportComment(v, commit);
    if (!comment) console.log('Nothing to report on the issue for this result.');
    else if (!issueNumber) console.log('Not reported: pass --issue <number> (the bundle came from a file).');
    else {
      await github(api, token, 'POST', `/repos/${repo}/issues/${issueNumber}/comments`, { body: comment });
      console.log(`Reported on #${issueNumber}: ${comment}`);
    }
  }
  return EXIT[v.state] ?? 2;
}

main().then(
  (code) => process.exit(code),
  (err) => {
    console.error(`pnpm repro: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(3);
  },
);
