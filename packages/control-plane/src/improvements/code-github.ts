/**
 * GitHub calls on the code repository (`config.codeRepo`, and optionally the upstream
 * repository): draft pull requests, marking them ready, reading their state and reviews, and
 * keeping a fork in step. Uses the control plane's existing GitHub credential and
 * `GITHUB_API_URL`, so the tests' fake GitHub sees these calls too.
 */
import { realClock, type Clock, type FetchFn } from '../clock.js';
import type { HalleyConfig } from '../config.js';
import { GitHubApiError, type GitHubService } from '../github/client.js';
import { ignore, orDefault } from '../log.js';

export interface CodePr {
  number: number;
  url: string;
  nodeId: string | null;
  headSha: string;
  draft: boolean;
}

export interface CodePrState extends CodePr {
  state: 'open' | 'closed';
  merged: boolean;
  mergeSha: string | null;
}

export interface CodePrReview {
  id: string;
  /** GitHub's review state: `APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`, `DISMISSED`, `PENDING`. */
  state: string;
  body: string;
  submittedAt: string | null;
}

/** What the pull-request service needs from GitHub (faked in unit tests). */
export interface CodeHost {
  openDraftPr(input: { branch: string; title: string; body: string }): Promise<CodePr>;
  updatePr(number: number, patch: { title?: string; body?: string }): Promise<void>;
  markReady(pr: { number: number; nodeId: string | null }): Promise<boolean>;
  getPr(number: number): Promise<CodePrState>;
  listReviews(number: number): Promise<CodePrReview[]>;
  /** Opens a pull request on the upstream repository from this install's fork. */
  offerUpstream(input: { branch: string; title: string; body: string }): Promise<CodePr>;
  /** Asks GitHub to bring the fork's base branch up to its parent. */
  syncFork(): Promise<{ ok: boolean; detail: string }>;
}

interface RawPr {
  number: number;
  html_url: string;
  node_id?: string;
  head?: { sha?: string };
  draft?: boolean;
  state?: 'open' | 'closed';
  merged?: boolean;
  merge_commit_sha?: string | null;
}

function toPr(pr: RawPr): CodePr {
  return {
    number: pr.number,
    url: pr.html_url,
    nodeId: pr.node_id ?? null,
    headSha: pr.head?.sha ?? '',
    draft: pr.draft !== false,
  };
}

export class CodeGitHub implements CodeHost {
  private readonly fetchImpl: FetchFn;
  private readonly clock: Clock;

  constructor(
    private readonly config: HalleyConfig,
    private readonly github: Pick<GitHubService, 'getAccessToken'>,
    deps: { fetch?: FetchFn; clock?: Clock } = {},
  ) {
    this.fetchImpl = deps.fetch ?? ((...args) => fetch(...args));
    this.clock = deps.clock ?? realClock;
  }

  private async call<T>(method: string, apiPath: string, body?: unknown): Promise<T> {
    const token = await this.github.getAccessToken();
    const res = await this.fetchImpl(`${this.config.githubApiBaseUrl}${apiPath}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'User-Agent': 'halley-editor',
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: this.clock.timeoutSignal(20_000),
    });
    if (!res.ok) {
      const text = await orDefault(res.text(), '', 'code github: reading error body failed', { apiPath }, 'debug');
      throw new GitHubApiError(res.status, apiPath, `GitHub API ${apiPath} failed (${res.status}): ${text.slice(0, 500)}`);
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  private get owner(): string {
    return this.config.codeRepo.split('/')[0] ?? '';
  }

  private async findOpenPr(repo: string, head: string): Promise<RawPr | null> {
    const list = await this.call<RawPr[]>('GET', `/repos/${repo}/pulls?state=open&head=${encodeURIComponent(head)}`);
    return list[0] ?? null;
  }

  private async openOrUpdate(repo: string, head: string, input: { title: string; body: string }, draft: boolean): Promise<CodePr> {
    // Look first: a pull request whose creation answer was lost must be adopted, not duplicated
    const existing = await this.findOpenPr(repo, head.includes(':') ? head : `${this.owner}:${head}`);
    if (existing) {
      const updated = await this.call<RawPr>('PATCH', `/repos/${repo}/pulls/${existing.number}`, { title: input.title, body: input.body });
      return toPr({ ...existing, ...updated });
    }
    const created = await this.call<RawPr>('POST', `/repos/${repo}/pulls`, {
      title: input.title,
      body: input.body,
      head,
      base: this.config.codeBaseBranch,
      draft,
    });
    return { ...toPr(created), draft: created.draft ?? draft };
  }

  openDraftPr(input: { branch: string; title: string; body: string }): Promise<CodePr> {
    return this.openOrUpdate(this.config.codeRepo, input.branch, input, true);
  }

  async updatePr(number: number, patch: { title?: string; body?: string }): Promise<void> {
    await this.call('PATCH', `/repos/${this.config.codeRepo}/pulls/${number}`, patch);
  }

  /** Draft to "ready for review" exists only in GitHub's GraphQL API. False when GitHub refused. */
  async markReady(pr: { number: number; nodeId: string | null }): Promise<boolean> {
    let nodeId = pr.nodeId;
    if (!nodeId) nodeId = (await this.getPr(pr.number)).nodeId;
    if (!nodeId) return false;
    const res = await this.call<{ errors?: Array<{ message?: string }> }>('POST', '/graphql', {
      query: 'mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }',
      variables: { id: nodeId },
    });
    if (res?.errors?.length) {
      ignore(new Error(res.errors.map((e) => e.message).join('; ')), 'code github: marking the pull request ready was refused', {
        number: pr.number,
      });
      return false;
    }
    return true;
  }

  async getPr(number: number): Promise<CodePrState> {
    const pr = await this.call<RawPr>('GET', `/repos/${this.config.codeRepo}/pulls/${number}`);
    return {
      ...toPr(pr),
      draft: pr.draft === true,
      state: pr.state === 'closed' ? 'closed' : 'open',
      merged: pr.merged === true,
      mergeSha: pr.merge_commit_sha ?? null,
    };
  }

  async listReviews(number: number): Promise<CodePrReview[]> {
    const list = await this.call<Array<{ id: number | string; state?: string; body?: string | null; submitted_at?: string | null }>>(
      'GET',
      `/repos/${this.config.codeRepo}/pulls/${number}/reviews?per_page=100`,
    );
    return (Array.isArray(list) ? list : []).map((r) => ({
      id: String(r.id),
      state: String(r.state ?? '').toUpperCase(),
      body: r.body ?? '',
      submittedAt: r.submitted_at ?? null,
    }));
  }

  async offerUpstream(input: { branch: string; title: string; body: string }): Promise<CodePr> {
    if (!this.config.codeUpstreamRepo) throw new Error('No upstream repository is configured (HALLEY_CODE_UPSTREAM_REPO).');
    return this.openOrUpdate(this.config.codeUpstreamRepo, `${this.owner}:${input.branch}`, input, false);
  }

  async syncFork(): Promise<{ ok: boolean; detail: string }> {
    try {
      const res = await this.call<{ message?: string; merge_type?: string }>('POST', `/repos/${this.config.codeRepo}/merge-upstream`, {
        branch: this.config.codeBaseBranch,
      });
      return { ok: true, detail: res?.message || res?.merge_type || 'in step' };
    } catch (err) {
      // 409: the fork's base branch has changes of its own; 422: not a fork. Both are answers, not faults.
      if (err instanceof GitHubApiError && (err.status === 409 || err.status === 422)) {
        return { ok: false, detail: err.message };
      }
      throw err;
    }
  }
}
