/**
 * `pnpm repro --case <code>`: the pure parts (no network, no browser), shared by the command and its
 * tests.
 *
 * The reproduction is built only from a Halley Help case bundle: the JSON that Halley composed through
 * its export gate (`packages/control-plane/src/help/gate.ts`) and put on the GitHub issue. Nothing
 * else goes in: every step is checked against a strict shape here as well (Halley's own labels, route
 * templates, `<typed text n>` placeholders), and anything else is dropped, never run. No code from the
 * issue is ever executed: the steps are data, and this file writes the script from them.
 */

export const STEP_KINDS = ['open', 'tap', 'type', 'intent', 'request'];
const ROUTE_RE = /^\/[A-Za-z0-9/:._*?=&-]{0,199}$/;
const LABEL_RE = /^[a-z0-9][a-z0-9_.:-]{0,79}$/;
const ACTION_RE = /^[a-z][a-z0-9_]*(\.[a-z][a-z0-9_]*){1,3}$/;
const SCREEN_RE = /^[a-z][a-z0-9_-]{0,39}$/;
const TYPED_RE = /^<typed text \d{1,4}>$/;
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS']);
const OUTCOMES = new Set(['ok', 'http_error', 'network_error', 'timeout', 'aborted', 'hanging']);
export const CODE_RE = /^HLP-[2-9A-Y]{4}-[2-9A-Y]{4}$/;

/**
 * Command-line options: `--case HLP-…`, `--bundle file`, `--base url`, `--before-base url` (the
 * reported build; without it the recorded failure is replayed), `--email`, `--session`, `--out dir`,
 * `--report`, `--no-run`.
 */
export function parseArgs(argv) {
  const opts = { case: null, bundle: null, base: null, beforeBase: null, email: null, session: null, out: null, report: false, run: true, repo: null, githubApi: null, commit: null, issue: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} needs a value`);
      return v;
    };
    if (a === '--') continue;
    else if (a === '--case') opts.case = next().toUpperCase();
    else if (a === '--bundle') opts.bundle = next();
    else if (a === '--base') opts.base = next();
    else if (a === '--before-base') opts.beforeBase = next();
    else if (a === '--email') opts.email = next();
    else if (a === '--session') opts.session = next();
    else if (a === '--out') opts.out = next();
    else if (a === '--repo') opts.repo = next();
    else if (a === '--github-api') opts.githubApi = next();
    else if (a === '--commit') opts.commit = next();
    else if (a === '--issue') opts.issue = Number(next());
    else if (a === '--report') opts.report = true;
    else if (a === '--no-run') opts.run = false;
    else throw new Error(`Unknown option ${a}`);
  }
  if (!opts.case || !CODE_RE.test(opts.case)) throw new Error('Give the case: pnpm repro --case HLP-XXXX-XXXX');
  return opts;
}

/** The JSON bundle from an issue's body (the `case-<code>.json` block), or null. */
export function extractBundle(body) {
  const m = /```json\n([\s\S]+?)\n```/.exec(body ?? '');
  if (!m) return null;
  try {
    return JSON.parse(m[1]);
  } catch (err) {
    if (err instanceof SyntaxError) return null;
    throw err;
  }
}

/** True when an issue body belongs to the case (Halley's marker on the first line). */
export function issueIsCase(body, code) {
  return typeof body === 'string' && body.includes(`<!-- halley-help case=${code} `);
}

/**
 * Checks a bundle and keeps only steps of the exact shapes Halley writes. Returns the steps, the
 * failing request it expects, and notes for anything dropped.
 */
export function readBundle(bundle, code) {
  if (!bundle || typeof bundle !== 'object') throw new Error('That is not a Halley Help case bundle.');
  if (typeof bundle.schemaVersion !== 'number') throw new Error('The bundle has no schemaVersion.');
  if (bundle.code !== code) throw new Error(`The bundle is for ${String(bundle.code)}, not ${code}.`);
  const rep = bundle.reproduction ?? {};
  const notes = [];
  if (rep.heldBack) notes.push(String(rep.heldBack).slice(0, 200));
  const steps = [];
  for (const s of Array.isArray(rep.steps) ? rep.steps : []) {
    const ok = cleanStep(s);
    if (ok) steps.push(ok);
    else notes.push('A step of an unknown shape was left out.');
  }
  let failing = null;
  const f = rep.failing;
  if (f && METHODS.has(f.method) && ROUTE_RE.test(f.route) && OUTCOMES.has(f.outcome)) {
    failing = { method: f.method, route: f.route, outcome: f.outcome, ...(Number.isInteger(f.status) ? { status: f.status } : {}) };
  }
  // A failure that came from in front of Halley (no server line) can't be fixed in Halley's code
  const transient = rep.transient === true;
  // The build the problem was reported on (fix round 4): a pass there proves nothing
  const commit = bundle.versions && typeof bundle.versions === 'object' ? bundle.versions['Halley commit'] : null;
  const reported = typeof commit === 'string' && /^[0-9a-f]{7,40}$/i.test(commit) ? commit : null;
  return { steps, failing, notes, schemaVersion: bundle.schemaVersion, transient, reported };
}

function cleanStep(s) {
  if (!s || typeof s !== 'object' || !STEP_KINDS.includes(s.do)) return null;
  if (s.do === 'open') return ROUTE_RE.test(s.route) && (s.screen === undefined || SCREEN_RE.test(s.screen)) ? { do: 'open', route: s.route, ...(s.screen ? { screen: s.screen } : {}) } : null;
  if (s.do === 'tap') return LABEL_RE.test(s.label) ? { do: 'tap', label: s.label, ...(s.disabled === true ? { disabled: true } : {}) } : null;
  if (s.do === 'type') return TYPED_RE.test(s.text) ? { do: 'type', text: s.text } : null;
  if (s.do === 'intent') return ACTION_RE.test(s.action) ? { do: 'intent', action: s.action } : null;
  if (s.do === 'request') {
    if (!METHODS.has(s.method) || !ROUTE_RE.test(s.route) || !OUTCOMES.has(s.outcome)) return null;
    return { do: 'request', method: s.method, route: s.route, outcome: s.outcome, ...(Number.isInteger(s.status) ? { status: s.status } : {}) };
  }
  return null;
}

/** A route template as a path to open: `:x` is the draft given with `--session`; null when it can't be opened. */
export function routeToPath(route, session) {
  if (route.startsWith('/p/')) return null;
  if (!route.includes(':x')) return route;
  if (!session || !/^[A-Za-z0-9_-]{1,80}$/.test(session)) return null;
  return route.replace(/:x/g, session);
}

/** A matcher for real paths against a route template (`:x` one segment, `*` anything). */
export function routeMatcher(route) {
  const pathPart = route.split('?')[0];
  const re = pathPart
    .split('/')
    .map((seg) => (seg === ':x' ? '[^/]+' : seg === '*' ? '.*' : seg.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('/');
  return new RegExp(`^${re}/?$`);
}

/**
 * The verdict from what the browser saw: `reproduced` (the failing request failed the same way),
 * `passes` (it answered otherwise: "Replay passes"), `not_reached` (it was never sent), or
 * `no_failure` (the case had no failing request to compare).
 */
export function verdict(failing, seen) {
  if (!failing) return { state: 'no_failure', line: 'The replay ran. The case had no failing request to compare.' };
  const match = routeMatcher(failing.route);
  const same = seen.filter((r) => r.method === failing.method && match.test(r.path));
  const what = `${failing.method} ${failing.route}`;
  if (same.length === 0) return { state: 'not_reached', line: `The failing step wasn't reached: ${what} was never sent.` };
  const failedSame = same.find((r) =>
    failing.outcome === 'network_error' || failing.outcome === 'hanging' || failing.outcome === 'timeout'
      ? r.status === 0
      : failing.status !== undefined
        ? r.status === failing.status
        : r.status >= 500,
  );
  // One half never says "Reproduced": that is the pair's verdict (fix round 9: the flaky pair's before half did)
  if (failedSame) return { state: 'reproduced', line: `Failed here: ${what} answered ${failedSame.status || failing.outcome}, as in the case.` };
  return { state: 'passes', status: same.at(-1).status, line: `Replay passes (${what} answered ${same.at(-1).status}).` };
}

/**
 * The pair that proves a fix (fix round 1): the replay must fail before (on the reported build, or by
 * replaying the recorded failure) and pass after. A pass that never saw it fail is "couldn't
 * reproduce", never "passes".
 */
export function pairVerdict(failing, before, after, opts = {}) {
  if (!failing) return { state: 'no_failure', line: 'The replay ran. The case had no failing request to compare.' };
  const what = `${failing.method} ${failing.route}`;
  if (before.state === 'not_reached') return { state: 'not_reproduced', line: `Couldn't reproduce: the steps never reach ${what}, so this replay can't show the failure.` };
  if (after.state === 'not_reached') return { state: 'not_reached', line: `The failing step wasn't reached on ${opts.afterName ?? 'this Halley'}: ${what} was never sent.` };
  if (after.state === 'reproduced') return { state: 'still_fails', line: `Reproduced: ${what} still fails on ${opts.afterName ?? 'this Halley'} (${after.line.replace(/^Failed here: /, '')})` };
  if (before.state !== 'reproduced') return { state: 'not_reproduced', line: `Couldn't reproduce: it never failed ${opts.beforeName ?? 'before'}, so passing proves nothing.` };
  // Fix round 3: a failure from in front of Halley passing now proves no code fix; it never counts as one
  if (opts.transient) return { state: 'not_proof', inFront: true, line: `${what} failed before and answers now. Not proof: it came from in front of Halley, so this doesn't show a code fix.` };
  return { state: 'fixed', line: `failed before ✓ · passes after ✓ (${what} answered ${after.status ?? 'fine'})` };
}

export const EXIT = { passes: 0, no_failure: 0, fixed: 0, reproduced: 1, still_fails: 1, not_reached: 2, not_reproduced: 4, not_proof: 6, wrong_commit: 7, reported_build: 8, flaky: 9 };

/**
 * Decision 86 (fix round 6): an earlier `/replay passes <reported build>` on the issue makes a fail on
 * that build flaky, so this pair is not proof (Halley says the same).
 */
export function passedOnReported(commentBodies, reported) {
  if (!reported) return false;
  return commentBodies.some((b) => [...String(b ?? '').matchAll(/^\/replay passes ([0-9a-f]{7,40})[^\S\n]*(in-front)?/gim)].some((m) => !m[2] && sameCommit(m[1], reported)));
}

/** Two commit ids name the same commit (one may be short). */
export function sameCommit(a, b) {
  if (!a || !b) return false;
  const x = String(a).toLowerCase();
  const y = String(b).toLowerCase();
  return x.length >= 7 && y.length >= 7 && (x.startsWith(y) || y.startsWith(x));
}

/** The comment `--report` leaves on the issue (Halley pairs them: "failed before ✓ · passes after ✓"). */
export function reportComment(v, commit) {
  const sha = commit === 'recorded' ? ' recorded' : commit && /^[0-9a-f]{7,40}$/.test(commit) ? ` ${commit.slice(0, 12)}` : '';
  // `in-front`: Halley must not take this pass as proof of a code fix (fix round 3)
  if (v.state === 'not_proof') return `/replay passes${sha} in-front`;
  if (v.state === 'passes' || v.state === 'fixed') return `/replay passes${sha}`;
  if (v.state === 'reproduced' || v.state === 'still_fails') return `/replay fails${sha}`;
  return null;
}

/**
 * The Playwright script for one case, from checked steps only. It runs on its own
 * (`node repro/out/case-<code>.mjs`) or from `pnpm repro`, which passes Playwright in.
 */
export function generateScript(code, read) {
  const lines = [];
  lines.push(`// Reproduction for ${code}, written by \`pnpm repro --case ${code}\` from the case's replay.`);
  lines.push('// Built only from the bundle Halley sent through its export gate: typed text is a placeholder,');
  lines.push("// routes are templates (`:x` is the draft passed with --session). Edit freely; it's yours.");
  lines.push(`// Schema version ${read.schemaVersion}.`);
  lines.push("import { createRequire } from 'node:module';");
  lines.push("import path from 'node:path';");
  lines.push("import { pathToFileURL } from 'node:url';");
  lines.push('');
  lines.push(`export const CODE = ${JSON.stringify(code)};`);
  lines.push(`export const STEPS = ${JSON.stringify(read.steps, null, 2)};`);
  lines.push(`export const FAILING = ${JSON.stringify(read.failing)};`);
  lines.push('');
  lines.push(RUNNER_SOURCE);
  return `${lines.join('\n')}\n`;
}

// The runner inside every generated script (kept as text so the script stands alone).
const RUNNER_SOURCE = String.raw`const LABEL = (l) => '[data-help-id="' + l + '"], [data-testid="' + l + '"]';

function routeToPath(route, session) {
  if (route.startsWith('/p/')) return null;
  if (!route.includes(':x')) return route;
  return session ? route.replace(/:x/g, session) : null;
}

/** Runs the steps in a fresh browser; returns what the browser saw and notes on skipped steps. */
export async function reproduce({ chromium, base, email = null, session = null, executablePath, log = console.log, replayFailure = false }) {
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const seen = [];
  const notes = [];
  try {
    const context = await browser.newContext({ baseURL: base });
    const page = await context.newPage();
    // "Before" without the reported build: the failing request answers as it did in the case
    if (replayFailure && FAILING) {
      const re = new RegExp('^' + FAILING.route.split('?')[0].split('/').map((s) => (s === ':x' ? '[^/]+' : s === '*' ? '.*' : s.replace(/[.*+?^\${}()|[\]\\]/g, '\\$&'))).join('/') + '/?$');
      await page.route((url) => re.test(new URL(url).pathname), (route) => {
        if (route.request().method() !== FAILING.method) return route.continue();
        if (FAILING.outcome === 'network_error' || FAILING.outcome === 'hanging' || FAILING.outcome === 'timeout') return route.abort('failed');
        return route.fulfill({ status: FAILING.status ?? 502, contentType: 'text/html', body: '<h1>Recorded failure (pnpm repro)</h1>' });
      });
    }
    page.on('response', (r) => seen.push({ method: r.request().method(), path: new URL(r.url()).pathname, status: r.status() }));
    page.on('requestfailed', (r) => seen.push({ method: r.method(), path: new URL(r.url()).pathname, status: 0 }));
    if (email) {
      const res = await context.request.post('/api/auth/dev-login', { data: { email } });
      if (!res.ok()) notes.push('Dev sign-in answered ' + res.status() + '; going on signed out.');
    }
    for (const step of STEPS) {
      if (step.do === 'open') {
        const p = routeToPath(step.route, session);
        if (!p) {
          notes.push('Skipped opening ' + step.route + ' (pass --session <draft id> for draft screens).');
          continue;
        }
        log('open ' + p);
        await page.goto(p, { waitUntil: 'domcontentloaded' });
        await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => notes.push('The page kept loading after ' + p + '.'));
      } else if (step.do === 'tap') {
        const target = page.locator(LABEL(step.label)).first();
        const found = await target.waitFor({ state: 'visible', timeout: 3000 }).then(() => true, () => false);
        if (!found) {
          notes.push('Skipped tapping ' + step.label + ' (not on screen).');
          continue;
        }
        log('tap ' + step.label);
        if (step.disabled) continue;
        await target.click({ timeout: 4000 }).catch(() => notes.push('Could not tap ' + step.label + '.'));
      } else if (step.do === 'type') {
        const editable = await page.evaluate(() => {
          const el = document.activeElement;
          return Boolean(el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable));
        });
        if (!editable) {
          notes.push('Skipped typing ' + step.text + ' (no text box in focus).');
          continue;
        }
        log('type ' + step.text);
        await page.keyboard.type(step.text);
      } else if (step.do === 'request') {
        log('expect ' + step.method + ' ' + step.route + ' (it answered ' + (step.status ?? step.outcome) + ' in the case)');
        await page.waitForTimeout(300);
      } else if (step.do === 'intent') {
        log('intent ' + step.action);
      }
    }
    await page.waitForLoadState('networkidle', { timeout: 10000 }).catch(() => notes.push('The page kept loading at the end.'));
  } finally {
    await browser.close();
  }
  return { seen, notes };
}

// Run on its own: node repro/out/case-<code>.mjs [base]
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const require = createRequire(path.resolve('packages/control-plane/package.json'));
  const { chromium } = require('playwright');
  const base = process.argv[2] || process.env.HALLEY_REPRO_BASE || 'http://localhost:5173';
  const out = await reproduce({ chromium, base, email: process.env.HALLEY_REPRO_EMAIL || null, session: process.env.HALLEY_REPRO_SESSION || null, executablePath: process.env.HALLEY_REPRO_CHROMIUM || process.env.HALLEY_E2E_CHROMIUM_PATH || undefined });
  console.log(JSON.stringify({ code: CODE, failing: FAILING, ...out }, null, 1));
}`;
