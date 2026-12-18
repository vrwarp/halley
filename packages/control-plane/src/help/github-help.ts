/**
 * Halley Help's GitHub client: issues in **Halley's own code repository** (decision 7: `vrwarp/halley`
 * unless an admin sets another), with the install's GitHub credentials (the GitHub App's installation
 * token, or `GITHUB_TOKEN`), or `HALLEY_HELP_GITHUB_TOKEN` when the App is not installed on the help
 * repository. Only the outbox and the tracker call it; whatever they send has passed the export gate.
 */
import type { ControlPlaneContext } from '../control-plane-context.js';
import { noteServiceOutcome } from './outcomes.js';
import { practiceFails } from './practice.js';

export const DEFAULT_HELP_REPO = 'vrwarp/halley';

export class HelpGitHubError extends Error {
  constructor(
    readonly status: number,
    readonly githubMessage: string,
  ) {
    super(`GitHub said ${status || 'nothing'}${githubMessage ? `: ${githubMessage}` : ''}`);
  }
}

/**
 * A 403 says GitHub's own words, which tell a rate limit from a missing permission: the install's
 * GitHub App token only reaches the repositories the App is installed on, and the help repository is
 * usually not one of them ("Resource not accessible by integration").
 */
function forbidden(githubMessage: string): string {
  const said = githubMessage.trim().slice(0, 80);
  if (!said) return 'not allowed (rate limit or permissions)';
  if (/not accessible by/i.test(said)) {
    return `not allowed (“${said}”): Halley’s GitHub access can’t write issues there. Install Halley’s GitHub App on the help repository, or set HALLEY_HELP_GITHUB_TOKEN`;
  }
  return `not allowed (“${said}”)`;
}

/** The outbox's plain reason for a GitHub answer: "GitHub said 401: token expired". */
export function githubReason(err: unknown): string {
  if (err instanceof HelpGitHubError) {
    const plain =
      err.status === 401
        ? 'token expired or not accepted'
        : err.status === 403
          ? forbidden(err.githubMessage)
          : err.status === 404
            ? 'repository not found or not reachable'
            : err.status === 422
              ? 'it refused the content'
              : err.status === 0
                ? 'no answer'
                : err.githubMessage.slice(0, 80) || 'an error';
    return `GitHub said ${err.status || 'nothing'}: ${plain}`;
  }
  return `GitHub could not be reached: ${err instanceof Error ? err.message.slice(0, 80) : 'unknown'}`;
}

export interface GhIssue {
  number: number;
  html_url: string;
  state: 'open' | 'closed';
  state_reason: string | null;
  title: string;
  labels: Array<{ name: string } | string>;
  closed_at: string | null;
}

export interface GhComment {
  id: number;
  body: string;
  created_at: string;
  user: { login: string; type?: string } | null;
}

export class HelpGitHub {
  constructor(
    private readonly ctx: ControlPlaneContext,
    private readonly repoSetting: () => string | null,
  ) {}

  get repo(): string {
    return (this.repoSetting() || process.env.HALLEY_HELP_REPO || DEFAULT_HELP_REPO).trim();
  }

  private async token(): Promise<string> {
    const own = (process.env.HALLEY_HELP_GITHUB_TOKEN || '').trim();
    if (own) return own;
    return this.ctx.github.getAccessToken();
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    let token: string;
    try {
      token = await this.token();
    } catch (err) {
      throw new HelpGitHubError(401, err instanceof Error ? err.message.slice(0, 80) : 'no token');
    }
    // The practice switch: GitHub refuses Halley's token
    if (practiceFails('github_401')) {
      noteServiceOutcome('github', 401, this.ctx.clock.now());
      throw new HelpGitHubError(401, 'Bad credentials (practice)');
    }
    let res: Response;
    try {
      res = await (this.ctx.deps.fetch ?? fetch)(`${this.ctx.config.githubApiBaseUrl}/repos/${this.repo}${path}`, {
        method,
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${token}`,
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'halley-help',
          ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        signal: this.ctx.clock.timeoutSignal(15_000),
      });
    } catch (err) {
      noteServiceOutcome('github', 0, this.ctx.clock.now());
      throw new HelpGitHubError(0, err instanceof Error ? err.message.slice(0, 80) : 'no answer');
    }
    noteServiceOutcome('github', res.status, this.ctx.clock.now());
    const text = await res.text();
    if (!res.ok) {
      let msg = '';
      try {
        msg = String((JSON.parse(text) as { message?: unknown }).message ?? '');
      } catch (err) {
        if (!(err instanceof SyntaxError)) throw err;
        msg = text.slice(0, 80);
      }
      throw new HelpGitHubError(res.status, msg);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }

  createIssue(input: { title: string; body: string; labels: string[] }): Promise<GhIssue> {
    return this.call('POST', '/issues', input);
  }

  updateIssue(n: number, patch: { title?: string; body?: string; labels?: string[]; state?: 'open' | 'closed'; state_reason?: 'completed' | 'not_planned' }): Promise<GhIssue> {
    return this.call('PATCH', `/issues/${n}`, patch);
  }

  addComment(n: number, body: string): Promise<GhComment> {
    return this.call('POST', `/issues/${n}/comments`, { body });
  }

  getIssue(n: number): Promise<GhIssue> {
    return this.call('GET', `/issues/${n}`);
  }

  listComments(n: number, since: string | null): Promise<GhComment[]> {
    return this.call('GET', `/issues/${n}/comments?per_page=100${since ? `&since=${encodeURIComponent(since)}` : ''}`);
  }

  /** Pull requests that mention the issue (timeline cross-references). */
  async linkedPulls(n: number): Promise<number[]> {
    const events = await this.call<Array<{ event: string; source?: { issue?: { number: number; pull_request?: unknown } } }>>('GET', `/issues/${n}/timeline?per_page=100`);
    return [...new Set(events.filter((e) => e.event === 'cross-referenced' && e.source?.issue?.pull_request).map((e) => e.source!.issue!.number))];
  }

  getPull(n: number): Promise<{ number: number; state: string; merged: boolean; merge_commit_sha: string | null; merged_at: string | null; body: string | null; title: string }> {
    return this.call('GET', `/pulls/${n}`);
  }

  /** Whether `head` contains `base` (the running build contains the fix commit). */
  async contains(head: string, base: string): Promise<boolean> {
    const r = await this.call<{ status: string }>('GET', `/compare/${encodeURIComponent(base)}...${encodeURIComponent(head)}`);
    return r.status === 'ahead' || r.status === 'identical';
  }
}
