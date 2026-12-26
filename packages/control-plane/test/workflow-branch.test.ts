import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AstroAuditReportDto, OptimizationFindingDto, UserDto } from '@halley/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { ControlPlaneDb } from '../src/db.js';
import type { WorkspaceDriver } from '../src/drivers/workspace-driver.js';
import { GitHubService } from '../src/github/client.js';
import { OptimizeService } from '../src/routes/optimize.js';
import type { FetchFn } from '../src/clock.js';

const SHA = 'a'.repeat(40);
const CI = '.github/workflows/ci.yml';

function finding(id: string, targetPath: string, yamlContent: string): OptimizationFindingDto {
  return {
    id,
    pillar: 'speed_and_ci',
    severity: 'medium',
    actionKind: 'workflow_yaml',
    source: 'static',
    title: `Call 1 \`verify:*\` script from \`${path.basename(targetPath)}\``,
    description: 'Keeps CI and Halley on one implementation.',
    impactLabel: 'Unblocks skipping the CI wait',
    files: [{ path: targetPath, line: 1 }],
    scorePenalty: 4,
    workflowSuggestion: { targetPath, githubEditUrl: 'https://github.com/o/r/edit/main/x', yamlContent },
  };
}

describe('optimizer workflow branch (admin, branch only)', () => {
  const cleanups: Array<() => Promise<void>> = [];
  afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()?.();
  });

  async function setup(opts: {
    findings: OptimizationFindingDto[];
    currentCi?: string;
    refStatus?: number;
    workflowToken?: string;
  }) {
    const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'halley-wf-branch-'));
    const cfg = {
      ...loadConfig(),
      dataDir: tmp,
      repo: 'o/r',
      baseBranch: 'main',
      githubApiBaseUrl: 'https://gh.test',
      githubToken: 'main-token',
      workflowGithubToken: opts.workflowToken ?? 'workflow-token',
      githubAppId: '',
      githubAppPrivateKey: '',
      githubAppInstallationId: '',
    };
    const db = new ControlPlaneDb(path.join(tmp, 'halley.db'), cfg);
    cleanups.push(async () => {
      db.db.close();
      await fs.rm(tmp, { recursive: true, force: true });
    });
    const report = {
      id: 'audit-1',
      sha: SHA,
      shortSha: SHA.slice(0, 7),
      baseBranch: 'main',
      score: 90,
      pillarScores: {},
      metrics: { inlineEditablePct: 100 },
      findings: opts.findings,
      aiReviewedAt: null,
      aiSummary: null,
      aiCostUsd: 0,
      createdAt: new Date().toISOString(),
    } as unknown as AstroAuditReportDto;
    db.upsertStaticAuditReport({ sha: SHA, baseBranch: 'main', report, digest: 'digest' });

    const calls: Array<{ method: string; path: string; body: any; auth: string }> = [];
    const json = (status: number, payload: unknown) =>
      new Response(JSON.stringify(payload), { status, headers: { 'Content-Type': 'application/json' } });
    const ghFetch: FetchFn = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
      const method = init?.method ?? 'GET';
      const p = decodeURIComponent(url.pathname);
      const auth = new Headers(init?.headers).get('authorization') ?? '';
      calls.push({ method, path: p, body: init?.body ? JSON.parse(String(init.body)) : undefined, auth });
      if (method === 'GET' && p.endsWith(`/contents/${CI}`)) {
        const text = url.searchParams.get('ref') === SHA ? 'old ci\n' : (opts.currentCi ?? 'old ci\n');
        return json(200, { encoding: 'base64', content: Buffer.from(text).toString('base64') });
      }
      if (method === 'GET' && p.endsWith('/git/ref/heads/main')) return json(200, { object: { sha: 'base111' } });
      if (method === 'GET' && p.endsWith('/git/commits/base111')) return json(200, { tree: { sha: 'tree111' } });
      if (method === 'POST' && p.endsWith('/git/trees')) return json(201, { sha: 'tree222' });
      if (method === 'POST' && p.endsWith('/git/commits')) return json(201, { sha: 'commit222' });
      if (method === 'POST' && p.endsWith('/git/refs')) return json(opts.refStatus ?? 201, { message: 'refused' });
      if (method === 'GET' && p.includes('/compare/')) {
        return json(200, { files: [{ filename: CI, status: 'modified', additions: 1, deletions: 9 }] });
      }
      return json(404, { message: 'Not found' });
    };
    const svc = new OptimizeService(
      cfg,
      db,
      {} as WorkspaceDriver,
      () => {
        throw new Error('not used');
      },
      undefined,
      undefined,
      { github: new GitHubService(cfg, { maxAttempts: 1 }, { fetch: ghFetch }), randomUUID: () => 'abcdef12-0000' },
    );
    const user = { id: 'u1', email: 'admin@example.com', name: 'Admin', picture: null, isAdmin: true } as UserDto;
    return { svc, calls, user };
  }

  it('creates one commit on a halley-infra/* branch and returns a prefilled compare link, without any PR or merge call', async () => {
    const t = await setup({ findings: [finding('f1', CI, 'new ci\n')] });
    const r = await t.svc.createWorkflowBranch(t.user, { sha: SHA, findingIds: ['f1'] });

    expect(r.branch).toMatch(/^halley-infra\/[a-z0-9-]+-abcdef$/);
    const tree = t.calls.find((c) => c.path.endsWith('/git/trees'))!;
    expect(tree.body).toEqual({
      base_tree: 'tree111',
      tree: [{ path: CI, mode: '100644', type: 'blob', content: 'new ci\n' }],
    });
    expect(t.calls.find((c) => c.path.endsWith('/git/commits') && c.method === 'POST')!.body.parents).toEqual(['base111']);
    expect(t.calls.find((c) => c.path.endsWith('/git/refs'))!.body).toEqual({
      ref: `refs/heads/${r.branch}`,
      sha: 'commit222',
    });

    const link = new URL(r.createPrUrl);
    expect(link.origin + link.pathname).toBe(`https://github.com/o/r/compare/main...${r.branch}`);
    expect(link.searchParams.get('expand')).toBe('1');
    expect(link.searchParams.get('title')).toBe(r.title);
    expect(link.searchParams.get('body')).toContain('`.github/workflows/ci.yml` (modified, +1 / -9)');
    expect(r.body).toContain('Keeps CI and Halley on one implementation.');

    // The dedicated token is used for every Git Data call and nowhere else
    for (const c of t.calls) {
      expect(c.auth).toBe(c.path.includes('/git/') ? 'Bearer workflow-token' : 'Bearer main-token');
    }

    // Branch only: never touches the pull request, merge or GraphQL (auto-merge) APIs
    expect(t.calls.some((c) => /\/pulls(\/|$)|\/merge$|\/graphql$/.test(c.path))).toBe(false);
    // ...and the only writes are the tree, the commit and the new ref
    expect(t.calls.filter((c) => c.method !== 'GET').map((c) => c.path.split('/git/')[1])).toEqual([
      'trees',
      'commits',
      'refs',
    ]);
  });

  it('refuses when the workflow changed on the base branch since the scan', async () => {
    const t = await setup({ findings: [finding('f1', CI, 'new ci\n')], currentCi: 'someone edited ci\n' });
    await expect(t.svc.createWorkflowBranch(t.user, { sha: SHA, findingIds: ['f1'] })).rejects.toThrow(/changed on main since this scan/);
    expect(t.calls.some((c) => c.method !== 'GET')).toBe(false);
  });

  it('refuses targets outside .github/workflows, two rewrites of one file, and non-workflow findings', async () => {
    const outside = await setup({ findings: [finding('f1', 'src/pages/index.astro', 'x')] });
    await expect(outside.svc.createWorkflowBranch(outside.user, { sha: SHA, findingIds: ['f1'] })).rejects.toThrow(/outside \.github\/workflows/);

    const twice = await setup({ findings: [finding('f1', CI, 'a'), finding('f2', CI, 'b')] });
    await expect(twice.svc.createWorkflowBranch(twice.user, { sha: SHA, findingIds: ['f1', 'f2'] })).rejects.toThrow(/Two selected suggestions/);

    const other = await setup({ findings: [{ ...finding('f1', CI, 'a'), actionKind: 'agent_refactor' }] });
    await expect(other.svc.createWorkflowBranch(other.user, { sha: SHA, findingIds: ['f1'] })).rejects.toThrow(/Select at least one workflow suggestion/);
    for (const t of [outside, twice, other]) expect(t.calls.some((c) => c.method !== 'GET')).toBe(false);
  });

  it('is disabled without HALLEY_WORKFLOW_GITHUB_TOKEN: no fallback to the main credential', async () => {
    const t = await setup({ findings: [finding('f1', CI, 'new ci\n')], workflowToken: '' });
    await expect(t.svc.createWorkflowBranch(t.user, { sha: SHA, findingIds: ['f1'] })).rejects.toThrow(/HALLEY_WORKFLOW_GITHUB_TOKEN/);
    expect(t.calls).toEqual([]);
  });

  it('explains the missing Workflows permission when GitHub refuses the branch', async () => {
    const t = await setup({ findings: [finding('f1', CI, 'new ci\n')], refStatus: 403 });
    await expect(t.svc.createWorkflowBranch(t.user, { sha: SHA, findingIds: ['f1'] })).rejects.toThrow(/"Workflows" "Read and write"/);
  });
});
