#!/usr/bin/env node
/**
 * Live test of the self-improvement "fork + upstream" path against real GitHub, with Halley's own
 * code (packages/control-plane/dist/improvements/code-github.js). Nothing else of Halley runs.
 *
 * As the account the token belongs to (the install's account), it:
 *   1. checks who the token is and what scopes it has;
 *   2. finds that account's fork of the upstream repository, or creates it;
 *   3. syncs the fork's base branch with the upstream (Halley's hourly fork sync);
 *   4. puts one commit that only adds a test file on a new `halley-fix/live-test-*` branch in the fork;
 *   5. opens a draft pull request inside the fork (what the developer does for every change);
 *   6. offers the branch upstream (the admin's "Offer upstream"): a pull request into the upstream;
 *   7. cleans up: closes both pull requests and deletes the branch (the fork stays).
 *
 * Usage, from a checkout with the control plane built (`pnpm --filter @halley/control-plane build`):
 *   HALLEY_LIVE_TOKEN_FILE=church-token node scripts/live-upstream-test.mjs \
 *     --upstream vrwarp/halley [--fork owner/name] [--base main] [--keep]
 * --keep leaves the pull requests and the branch open to look at; close them by hand afterwards.
 * The token is read from the file and never printed. GITHUB_API_URL points it at another API (tests).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const opt = (name, fallback = '') => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const keep = args.includes('--keep');
const upstream = opt('upstream', 'vrwarp/halley');
const base = opt('base', 'main');
const api = (process.env.GITHUB_API_URL || 'https://api.github.com').replace(/\/$/, '');

const tokenFile = process.env.HALLEY_LIVE_TOKEN_FILE;
if (!tokenFile) {
  console.error('Set HALLEY_LIVE_TOKEN_FILE to the file that holds the token.');
  process.exit(2);
}
const token = fs.readFileSync(tokenFile, 'utf8').trim();
if (!token) {
  console.error(`${tokenFile} is empty.`);
  process.exit(2);
}

const codeGitHubPath = path.join(root, 'packages/control-plane/dist/improvements/code-github.js');
if (!fs.existsSync(codeGitHubPath)) {
  console.error('The control plane is not built: run  pnpm install && pnpm --filter @halley/control-plane build');
  process.exit(2);
}
const { CodeGitHub } = await import(pathToFileURL(codeGitHubPath).href);

const step = (n, text) => console.log(`\n[${n}] ${text}`);
const ok = (text) => console.log(`    ok: ${text}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function gh(method, apiPath, body, { allow = [] } = {}) {
  const res = await fetch(`${api}${apiPath}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'halley-live-upstream-test',
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  if (!res.ok && !allow.includes(res.status)) {
    throw new Error(`${method} ${apiPath} → ${res.status}: ${text.slice(0, 400)}`);
  }
  return { status: res.status, headers: res.headers, data: text ? JSON.parse(text) : null };
}

const cleanup = [];
let failed = false;
try {
  step(1, 'Who is the token?');
  const me = await gh('GET', '/user');
  const login = me.data.login;
  const scopes = me.headers.get('x-oauth-scopes');
  ok(`account ${login}; scopes: ${scopes === null ? '(not a classic token)' : scopes || '(none)'}`);
  if (scopes && /\bworkflow\b/.test(scopes)) console.log('    note: the token has the workflow scope; Halley should not be given it.');

  step(2, `The fork of ${upstream}`);
  let fork = opt('fork', '');
  if (!fork) {
    const forks = await gh('GET', `/repos/${upstream}/forks?per_page=100`);
    fork = (forks.data.find((f) => f.owner?.login?.toLowerCase() === login.toLowerCase()) || {}).full_name || '';
  }
  if (fork) {
    ok(`found ${fork}`);
  } else {
    const created = await gh('POST', `/repos/${upstream}/forks`, { default_branch_only: true });
    fork = created.data.full_name;
    for (let i = 0; i < 30; i++) {
      const r = await gh('GET', `/repos/${fork}/branches/${base}`, undefined, { allow: [404] });
      if (r.status === 200) break;
      await sleep(2000);
    }
    ok(`created ${fork}`);
  }

  const config = { githubApiBaseUrl: api, codeRepo: fork, codeUpstreamRepo: upstream, codeBaseBranch: base };
  const code = new CodeGitHub(config, { getAccessToken: async () => token });

  step(3, `Sync ${fork}:${base} with ${upstream} (Halley's fork sync)`);
  const sync = await code.syncFork();
  if (sync.ok) ok(sync.detail);
  else console.log(`    not synced: ${sync.detail}`);

  step(4, 'A test branch with one commit in the fork');
  const branch = `halley-fix/live-test-${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}`;
  const head = await gh('GET', `/repos/${fork}/git/ref/heads/${base}`);
  const parentSha = head.data.object.sha;
  const parent = await gh('GET', `/repos/${fork}/git/commits/${parentSha}`);
  const tree = await gh('POST', `/repos/${fork}/git/trees`, {
    base_tree: parent.data.tree.sha,
    tree: [
      {
        path: 'halley-live-test.md',
        mode: '100644',
        type: 'blob',
        content: `Live test of Halley's "Offer upstream" (${new Date().toISOString()}). Not meant to be merged.\n`,
      },
    ],
  });
  const commit = await gh('POST', `/repos/${fork}/git/commits`, {
    message: 'Live test of Offer upstream (do not merge)',
    tree: tree.data.sha,
    parents: [parentSha],
  });
  await gh('POST', `/repos/${fork}/git/refs`, { ref: `refs/heads/${branch}`, sha: commit.data.sha });
  cleanup.push(async () => {
    await gh('DELETE', `/repos/${fork}/git/refs/heads/${branch}`, undefined, { allow: [404, 422] });
    ok(`deleted branch ${branch}`);
  });
  ok(`${fork}:${branch} at ${commit.data.sha.slice(0, 7)} (parent ${parentSha.slice(0, 7)})`);

  const text = {
    title: 'Live test of Offer upstream (do not merge)',
    body: 'Opened by scripts/live-upstream-test.mjs to check that Halley can open this pull request. It is closed again by the same script.',
  };

  step(5, 'Draft pull request inside the fork (CodeGitHub.openDraftPr)');
  const inner = await code.openDraftPr({ branch, ...text });
  cleanup.unshift(async () => {
    await gh('PATCH', `/repos/${fork}/pulls/${inner.number}`, { state: 'closed' });
    ok(`closed ${inner.url}`);
  });
  ok(`${inner.url} (draft: ${inner.draft})`);
  const state = await code.getPr(inner.number);
  ok(`read back: ${state.state}, head ${state.headSha.slice(0, 7)}`);

  step(6, `Offer upstream: pull request into ${upstream} (CodeGitHub.offerUpstream)`);
  const up = await code.offerUpstream({ branch, ...text });
  cleanup.unshift(async () => {
    await gh('PATCH', `/repos/${upstream}/pulls/${up.number}`, { state: 'closed' });
    ok(`closed ${up.url}`);
  });
  ok(`${up.url}`);
  const again = await code.offerUpstream({ branch, ...text });
  ok(`offering again adopts the same pull request: ${again.number === up.number ? 'yes' : `NO (opened #${again.number})`}`);
  if (again.number !== up.number) {
    cleanup.unshift(async () => {
      await gh('PATCH', `/repos/${upstream}/pulls/${again.number}`, { state: 'closed' });
      ok(`closed ${again.url}`);
    });
  }
} catch (err) {
  failed = true;
  console.error(`\nFAILED: ${err instanceof Error ? err.message : String(err)}`);
} finally {
  if (keep && !failed) {
    console.log('\n--keep: the pull requests and the branch stay open. Close them by hand when done.');
  } else if (cleanup.length > 0) {
    step(7, 'Clean up');
    for (const undo of cleanup) {
      try {
        await undo();
      } catch (err) {
        console.error(`    clean-up step failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }
}
console.log(failed ? '\nResult: FAILED (see above).' : '\nResult: every step worked.');
process.exit(failed ? 1 : 0);
