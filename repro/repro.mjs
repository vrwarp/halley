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
 * 4. Runs it twice. **Before**: against the reported build (`--before-base`), or, without one, against
 *    `--base` with the failing request answering as recorded in the case; it must fail there. **After**:
 *    against `--base`. Says "failed before ✓ · passes after ✓" (exit 0), "Reproduced: … still fails"
 *    (exit 1), "not reached" (exit 2) or "Couldn't reproduce" (exit 4): a run that never saw it fail
 *    never says it passes. A failure from in front of Halley that answers now is "Not proof" (exit 6,
 *    reported as `/replay passes <commit> in-front`), and a `--commit` that isn't what the Halley at
 *    `--base` runs exits 7 (fix round 3). A pass "after" on the reported build (the bundle's Halley commit)
 *    is "Not proof: this is the reported build" (exit 8, fix round 4). With `--report`, a fail on the
 *    reported build after an earlier `/replay passes` there is flaky: "Not proof" (exit 9, decision 86). The commit named is each Halley's own (read from it), never what was typed.
 *    With `--report` it comments `/replay fails <commit>` and `/replay passes <commit>` on the issue
 *    (one comment for the pair),
 *    and Halley shows the pair before the message is approved.
 *
 * Halley Help never reproduces problems itself (owner decision 4): the developer runs this.
 */
import fs from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { EXIT, extractBundle, generateScript, issueIsCase, pairVerdict, parseArgs, passedOnReported, readBundle, reportComment, sameCommit, verdict } from './lib.mjs';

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
  const executablePath = process.env.HALLEY_REPRO_CHROMIUM || process.env.HALLEY_E2E_CHROMIUM_PATH || undefined;
  const runOn = async (target, replayFailure) => {
    const run = await script.reproduce({ chromium, base: target, email: opts.email, session: opts.session, executablePath, replayFailure, log: (l) => console.log(`  ${l}`) });
    for (const n of run.notes) console.log(`Note: ${n}`);
    return verdict(read.failing, run.seen);
  };
  // The commit each Halley runs, read from it (never what was typed, unless it doesn't say)
  const buildOf = async (target) => {
    try {
      const res = await fetch(`${target.replace(/\/$/, '')}/api/help/status`);
      const body = res.ok ? await res.json() : null;
      if (body && typeof body.build === 'string' && body.build) return body.build;
    } catch (err) {
      console.log(`Note: ${target} didn't say its build (${err instanceof Error ? err.message.split('\n')[0] : String(err)}).`);
    }
    if (opts.commit) console.log(`Note: ${target} didn't say its build; using --commit ${opts.commit}.`);
    return opts.commit || null;
  };

  console.log(opts.beforeBase ? `Before: the reported build at ${opts.beforeBase}` : 'Before: replaying the recorded failure (pass --before-base <address> to run the reported build itself)');
  const before = await runOn(opts.beforeBase || base, !opts.beforeBase);
  // Fix round 5: a replayed recording didn't run anything, so it never reads "Reproduced"
  console.log(`  ${opts.beforeBase ? before.line : `Simulated from the recording (not run): ${before.line.replace(/^Failed here: /, '')}`}`);
  console.log(`After: ${base}`);
  const after = await runOn(base, false);
  console.log(`  ${after.line}`);
  const beforeCommit = opts.beforeBase ? await buildOf(opts.beforeBase) : 'recorded';
  const afterCommit = await buildOf(base);
  const v = pairVerdict(read.failing, before, after, { transient: read.transient, beforeName: opts.beforeBase ? 'on the reported build' : 'when the recorded failure was replayed', afterName: base });
  // Fix round 3: the commit you named is not the one that ran, so this run doesn't test it
  const wrongCommit = Boolean(opts.commit && afterCommit && !sameCommit(opts.commit, afterCommit));
  // Fix round 4: "after" ran on the build the problem was reported on, so passing there shows the
  // replay doesn't catch the failure; Halley is told the commit and keeps it as not proof
  const onReported = v.state === 'fixed' && Boolean(afterCommit && read.reported && sameCommit(afterCommit, read.reported));
  // Decision 86 (fix round 6): it already passed on the reported build, so its fail there is flaky
  let flaky = false;
  if (opts.report && issueNumber && v.state === 'fixed' && opts.beforeBase && read.reported) {
    const earlier = await github(api, token, 'GET', `/repos/${repo}/issues/${issueNumber}/comments?per_page=100`);
    flaky = passedOnReported((earlier ?? []).map((c) => c.body), read.reported);
  }
  // Fix round 5: the ticks print only when they are the answer (exit 0)
  if (!(v.state === 'fixed' && (wrongCommit || onReported || flaky))) console.log(v.line);
  if (afterCommit) console.log(`The Halley at ${base} runs ${afterCommit.slice(0, 12)}.`);
  if (wrongCommit) console.log(`Not the commit you named: you passed --commit ${String(opts.commit).slice(0, 12)}, but ${base} runs ${afterCommit.slice(0, 12)}. This run says nothing about ${String(opts.commit).slice(0, 12)}; Halley is told what really ran.`);
  if (opts.report) {
    const comments = [before.state === 'reproduced' ? reportComment(before, beforeCommit) : null, reportComment(v.state === 'not_reproduced' ? after : v, afterCommit)].filter(Boolean);
    if (comments.length === 0) console.log('Nothing to report on the issue for this result.');
    else if (!issueNumber) console.log('Not reported: pass --issue <number> (the bundle came from a file).');
    else {
      // One comment for the pair (fix round 5): Halley reads both lines in order and tells the person once
      const comment = comments.join('\n');
      await github(api, token, 'POST', `/repos/${repo}/issues/${issueNumber}/comments`, { body: comment });
      console.log(`Reported on #${issueNumber}: ${comments.join(' · ')}`);
    }
  }
  if (wrongCommit && v.state === 'fixed') return EXIT.wrong_commit;
  if (flaky) {
    console.log(`Not proof: the replay both failed and passed on the reported build (${read.reported.slice(0, 12)}) (flaky), so it doesn't show a fix.`);
    return EXIT.flaky;
  }
  if (onReported) {
    console.log(`Not proof: this is the reported build (${read.reported.slice(0, 12)}). The replay passes on the build the problem happened on, so it doesn't catch this failure.`);
    return EXIT.reported_build;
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
