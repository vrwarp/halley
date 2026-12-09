/**
 * Pull requests on the code repository for developer changes (plan sections 7, 9, 11, 12).
 *
 * A change's branch reaches GitHub only through `publish`, which first runs the privacy scan over
 * the diff and the pull request text. The text is written from a template and names a report
 * number, never a person. With `HALLEY_DEV_LOCAL_CODE_REPO` nothing is pushed, but the GitHub API
 * calls are still made (the tests' fake GitHub records them).
 */
import type { ChangedFile } from '@halley/shared';
import type { HalleyConfig } from '../config.js';
import type { ControlPlaneDb } from '../db.js';
import { ignore, logger } from '../log.js';
import type { CodeHost } from './code-github.js';
import type { CodeMirror } from './code-mirror.js';
import { scanForPrivateText, transcriptText, type PrivacyScanResult, type PrivateSource } from './privacy-scan.js';
import {
  OUTSTANDING_CHANGE_STATES,
  parseJson,
  type BlockedInfo,
  type ChangeRecord,
  type ChecksOutcome,
  type ImprovementsStore,
  type ReportRecord,
  type ReviewerVerdict,
} from './store.js';

export type LiveNote =
  | { kind: 'live'; since: string | null }
  | { kind: 'not_yet' }
  | { kind: 'off' }
  | { kind: 'removed' }
  | { kind: 'blocked'; rule: string; paths: string[] }
  | { kind: 'released' };

export interface PrBodyInput {
  reportNumber: number;
  kind: 'bug' | 'feature';
  problem: string;
  summary: string;
  files: ChangedFile[];
  changedTests: string[];
  checks: ChecksOutcome | null;
  reviewer: ReviewerVerdict | null;
  live: LiveNote;
  bestGuess?: boolean;
}

const STATUS_WORD: Record<string, string> = { A: 'added', M: 'modified', D: 'deleted', R: 'renamed', C: 'copied', T: 'type changed' };

function firstLine(text: string, max: number): string {
  const line = text.split('\n').map((l) => l.trim()).find(Boolean) ?? '';
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

export function buildPrTitle(reportNumber: number, summary: string): string {
  const line = firstLine(summary, 72).replace(/[.\s]+$/, '');
  return line ? `Report ${reportNumber}: ${line}` : `Report ${reportNumber}`;
}

function tail(text: string, max: number): string {
  const t = text.trim();
  return t.length > max ? `[...]\n${t.slice(t.length - max)}` : t;
}

/** Steps whose name says they ran the new test against the old code and the new code. */
function evidenceSteps(checks: ChecksOutcome): { without: ChecksOutcome['steps']; rest: ChecksOutcome['steps'] } {
  const without = checks.steps.filter((s) => /without|with the change|fails?[-_ ]?first|regression|before[-_ ]?change/i.test(s.name));
  return { without, rest: checks.steps.filter((s) => !without.includes(s)) };
}

/** The pull request text. Every section is always present so a maintainer knows what was not done. */
export function buildPrBody(input: PrBodyInput): string {
  const out: string[] = [];
  out.push(
    `Halley's developer made this change for **Report ${input.reportNumber}** (${input.kind === 'bug' ? 'a problem' : 'a new feature'}) on this church's Halley. The report and its conversation stay there.`,
  );
  if (input.bestGuess) {
    out.push('', '> **Best guess.** The developer asked a question, nobody answered in time, and it went ahead on its best guess.');
  }

  out.push('', '### Existing tests modified or deleted');
  if (input.changedTests.length === 0) out.push('None.');
  else {
    for (const t of input.changedTests) {
      const file = input.files.find((f) => f.path === t || f.oldPath === t);
      out.push(`- \`${t}\`${file ? ` (${STATUS_WORD[file.status.charAt(0)] ?? file.status})` : ''}`);
    }
  }

  out.push('', '### The problem', input.problem.trim() || '_The developer did not restate the problem._');
  out.push('', '### What changed', input.summary.trim() || '_No summary was given._');

  out.push('', '### Files');
  if (input.files.length === 0) out.push('_None listed._');
  for (const f of input.files.slice(0, 200)) {
    out.push(`- ${STATUS_WORD[f.status.charAt(0)] ?? f.status}: \`${f.path}\`${f.oldPath ? ` (was \`${f.oldPath}\`)` : ''}`);
  }
  if (input.files.length > 200) out.push(`- … and ${input.files.length - 200} more`);

  out.push('', '### Test evidence');
  if (!input.checks) {
    out.push('_The full checks have not finished yet. This section is filled in when they have._');
  } else {
    const { without, rest } = evidenceSteps(input.checks);
    if (without.length > 0) {
      out.push('Test that fails without the change and passes with it:');
      for (const s of without) out.push(`- ${s.name}: ${s.ok ? 'as expected' : 'NOT as expected'}`);
    } else {
      out.push(
        '_The pipeline did not run the new test against the code without the change, so there is no recorded "fails without, passes with" run. Please check this by hand._',
      );
    }
    out.push('', `Checks on \`${input.checks.headSha.slice(0, 10)}\`: **${input.checks.passed ? 'passed' : 'did not pass'}**`, '');
    out.push('| Step | Result |', '| --- | --- |');
    for (const s of rest) out.push(`| ${s.name} | ${s.ok ? 'passed' : 'did not pass'} |`);
    for (const s of input.checks.steps.filter((x) => !x.ok)) {
      out.push('', `<details><summary>Output of ${s.name}</summary>`, '', '```', tail(s.detail, 1500), '```', '', '</details>');
    }
  }

  out.push('', "### Reviewer's concerns");
  if (!input.reviewer) out.push('_The reviewer has not finished yet._');
  else if (input.reviewer.unavailable) out.push(`_The reviewer could not run: ${firstLine(input.reviewer.unavailable, 200)}_ Nothing was judged.`);
  else if (input.reviewer.concerns.length === 0) out.push(`None. The reviewer found nothing to hold this back (on \`${input.reviewer.headSha.slice(0, 10)}\`).`);
  else {
    out.push(input.reviewer.ok ? 'The reviewer would let this through, with these remarks:' : '**The reviewer would not let this through:**');
    for (const c of input.reviewer.concerns) out.push(`- ${c.replace(/\s+/g, ' ')}`);
  }

  out.push('', '### On the improved version');
  switch (input.live.kind) {
    case 'live':
      out.push(`Live${input.live.since ? ` since ${input.live.since.slice(0, 10)}` : ''}. People who chose the improved version are using it.`);
      break;
    case 'not_yet':
      out.push('Not live yet.');
      break;
    case 'off':
      out.push('Built, but a person turned it off on the improved version.');
      break;
    case 'removed':
      out.push('Not live: it was taken off the improved version.');
      break;
    case 'released':
      out.push('Part of normal Halley now.');
      break;
    case 'blocked':
      out.push(
        `Not live and it will not be: it touches files a change may not alter on a running install (rule \`${input.live.rule}\`). It can only be released by merging.`,
        ...input.live.paths.slice(0, 20).map((p) => `- \`${p}\``),
      );
      break;
  }
  return `${out.join('\n')}\n`;
}

export type ReconcileAction =
  | { type: 'merged'; changeId: string; mergeSha: string | null }
  | { type: 'closed'; changeId: string }
  | { type: 'changes_requested'; changeId: string; reviewId: string; detail: string }
  | { type: 'deployed'; changeId: string };

export type PublishOutcome =
  | { status: 'published'; prNumber: number; prUrl: string }
  | { status: 'private'; scan: PrivacyScanResult }
  | { status: 'missing'; reason: string };

export class PullRequestService {
  constructor(
    private readonly deps: {
      config: HalleyConfig;
      db: ControlPlaneDb;
      store: ImprovementsStore;
      mirror: CodeMirror;
      host: CodeHost;
    },
  ) {}

  private liveNote(change: ChangeRecord): LiveNote {
    const blocked = parseJson<BlockedInfo | null>(change.blocked_json, null);
    if (change.state === 'blocked' && blocked) return { kind: 'blocked', rule: blocked.rule, paths: blocked.paths };
    if (change.state === 'released') return { kind: 'released' };
    if (change.state === 'withdrawn') return { kind: 'removed' };
    if (change.disabled_at) return { kind: 'off' };
    if (change.live_at && change.state !== 'building') return { kind: 'live', since: change.live_at };
    return { kind: 'not_yet' };
  }

  /** Title and text of the change's pull request as it stands now. */
  prText(change: ChangeRecord, report: ReportRecord): { title: string; body: string } {
    return {
      title: buildPrTitle(report.number, change.summary),
      body: buildPrBody({
        reportNumber: report.number,
        kind: report.kind,
        problem: change.problem,
        summary: change.summary,
        files: parseJson<ChangedFile[]>(change.files_json, []),
        changedTests: parseJson<string[]>(change.changed_tests_json, []),
        checks: parseJson<ChecksOutcome | null>(change.checks_json, null),
        reviewer: parseJson<ReviewerVerdict | null>(change.reviewer_json, null),
        live: this.liveNote(change),
        bestGuess: report.best_guess === 1,
      }),
    };
  }

  /** Everything private around a report: its text, what people wrote in its thread, the draft's conversation. */
  privateSources(report: ReportRecord): { sources: PrivateSource[]; names: string[]; emails: string[] } {
    const { db, store } = this.deps;
    const sources: PrivateSource[] = [{ label: 'the report', text: `${report.title}\n${report.body}` }];
    const userMessages = store
      .listMessages(report.id)
      .filter((m) => m.author.startsWith('user:'))
      .map((m) => m.body);
    if (userMessages.length > 0) sources.push({ label: "the report's conversation", text: userMessages.join('\n') });
    if (report.session_id) {
      const capture = db.getLatestTranscriptCapture(report.session_id);
      if (capture) sources.push({ label: 'the draft', text: transcriptText(capture.transcriptJson) });
    }
    const emails = new Set<string>([report.reporter_email]);
    if (report.filed_by_email) emails.add(report.filed_by_email);
    for (const m of store.listMessages(report.id)) if (m.author.startsWith('user:')) emails.add(m.author.slice(5));
    for (const f of store.listFollowers(report.id)) emails.add(f);
    const names = new Set<string>();
    for (const email of emails) {
      const user = db.getUserByEmail(email);
      if (user?.name) names.add(user.name);
    }
    if (report.on_behalf_of) {
      if (report.on_behalf_of.includes('@')) emails.add(report.on_behalf_of.toLowerCase());
      else names.add(report.on_behalf_of);
    }
    return { sources, names: [...names], emails: [...emails] };
  }

  /** The privacy scan over the change's diff and its pull request text. */
  async scan(change: ChangeRecord, report: ReportRecord): Promise<PrivacyScanResult> {
    const text = this.prText(change, report);
    const diff = await this.deps.mirror.diff(change.head_sha);
    return scanForPrivateText({
      outgoing: [
        { where: 'the code change', text: diff },
        { where: 'the summary', text: `${text.title}\n${text.body}` },
      ],
      ...this.privateSources(report),
    });
  }

  /**
   * Scans, pushes the branch to GitHub and opens (or updates) the draft pull request. Nothing
   * leaves this machine when the scan finds private text.
   */
  async publish(change: ChangeRecord, report: ReportRecord): Promise<PublishOutcome> {
    const { mirror, host, store } = this.deps;
    if (!change.branch || !change.head_sha) return { status: 'missing', reason: 'the change has no branch yet' };
    await mirror.ensureExists();
    const head = await mirror.branchHead(change.branch);
    if (head !== change.head_sha) {
      return { status: 'missing', reason: `the code mirror holds ${head ?? 'no such branch'}, not ${change.head_sha}` };
    }
    const scan = await this.scan(change, report);
    if (!scan.ok) return { status: 'private', scan };
    const stats = await mirror.stats(change.head_sha).catch((err) => {
      ignore(err, 'improvements: measuring the change failed', { changeId: change.id });
      return null;
    });
    await mirror.pushBranchToGitHub(change.branch, change.head_sha);
    const pr = await host.openDraftPr({ branch: change.branch, ...this.prText(change, report) });
    store.updateChange(change.id, {
      pr_number: pr.number,
      pr_url: pr.url,
      pr_node_id: pr.nodeId,
      pr_draft: change.pr_number === pr.number ? change.pr_draft : pr.draft ? 1 : 0,
      pr_head_sha: change.head_sha,
      ...(stats ? { stats_json: JSON.stringify(stats) } : {}),
    });
    logger.info('improvements: pull request published', { report: report.number, pr: pr.number });
    return { status: 'published', prNumber: pr.number, prUrl: pr.url };
  }

  /**
   * Rewrites the pull request text after something changed (checks, reviewer, live or not). The
   * text is scanned again; text that would not pass is not sent. Returns whether it was updated.
   */
  async refresh(changeId: string): Promise<boolean> {
    const { store, host } = this.deps;
    const change = store.getChange(changeId);
    const report = change ? store.getReport(change.report_id) : null;
    if (!change || !report || !change.pr_number) return false;
    const text = this.prText(change, report);
    const scan = scanForPrivateText({
      outgoing: [{ where: 'the summary', text: `${text.title}\n${text.body}` }],
      ...this.privateSources(report),
    });
    if (!scan.ok) {
      store.addAudit({
        action: 'pr.text_held',
        summary: `The pull request text of Report ${report.number} was not updated: it would have carried private text.`,
        reportId: report.id,
      });
      return false;
    }
    await host.updatePr(change.pr_number, text);
    return true;
  }

  /** Marks the draft ready for review (after the checks and the reviewer passed). */
  async markReady(changeId: string): Promise<boolean> {
    const { store, host } = this.deps;
    const change = store.getChange(changeId);
    if (!change?.pr_number) return false;
    await this.refresh(changeId).catch((err) => ignore(err, 'improvements: updating the pull request text failed', { changeId }));
    const ok = await host.markReady({ number: change.pr_number, nodeId: change.pr_node_id });
    if (ok) store.updateChange(changeId, { pr_draft: 0 });
    return ok;
  }

  /** An admin sends one change to the main repository. Scanned again first. */
  async offerUpstream(changeId: string): Promise<{ ok: true; url: string } | { ok: false; reason: string }> {
    const { store, host, config } = this.deps;
    const change = store.getChange(changeId);
    const report = change ? store.getReport(change.report_id) : null;
    if (!change || !report) return { ok: false, reason: 'This change no longer exists.' };
    if (!config.codeUpstreamRepo) return { ok: false, reason: 'No main repository is set up for this Halley.' };
    if (!change.pr_number) return { ok: false, reason: 'This change has no pull request of its own yet.' };
    const scan = await this.scan(change, report);
    if (!scan.ok) return { ok: false, reason: 'This change still carries private text, so it cannot be sent.' };
    const pr = await host.offerUpstream({ branch: change.branch, ...this.prText(change, report) });
    store.updateChange(changeId, { upstream_pr_url: pr.url });
    return { ok: true, url: pr.url };
  }

  /** Keeps a fork in step with the main repository. Only when an upstream is set and GitHub is in use. */
  async syncFork(): Promise<'synced' | 'skipped' | 'not_possible'> {
    const { config, host, mirror } = this.deps;
    if (!config.codeUpstreamRepo || config.devLocalCodeRepo || config.codeUpstreamRepo === config.codeRepo) return 'skipped';
    const res = await host.syncFork();
    if (!res.ok) {
      logger.warn('improvements: the fork could not be brought up to date', { detail: res.detail.slice(0, 300) });
      return 'not_possible';
    }
    await mirror.ensure({ force: true, allowStale: true });
    return 'synced';
  }

  /**
   * Looks at every outstanding pull request and says what happened to it. The orchestrator acts
   * on the answer. One failing pull request does not stop the others.
   */
  async reconcile(): Promise<ReconcileAction[]> {
    const { store, host, mirror, config } = this.deps;
    const actions: ReconcileAction[] = [];
    for (const change of store.listChanges([...OUTSTANDING_CHANGE_STATES, 'blocked'])) {
      if (!change.pr_number) continue;
      try {
        const pr = await host.getPr(change.pr_number);
        if (pr.merged) {
          actions.push({ type: 'merged', changeId: change.id, mergeSha: pr.mergeSha });
          continue;
        }
        if (pr.state === 'closed') {
          actions.push({ type: 'closed', changeId: change.id });
          continue;
        }
        if (change.state === 'blocked') continue;
        const reviews = await host.listReviews(change.pr_number);
        // The newest decisive review counts: an approval after a request for changes clears it
        const decisive = reviews.filter((r) => r.state === 'CHANGES_REQUESTED' || r.state === 'APPROVED' || r.state === 'DISMISSED');
        const latest = decisive[decisive.length - 1];
        if (latest && latest.state === 'CHANGES_REQUESTED' && latest.id !== change.pr_review_seen) {
          actions.push({ type: 'changes_requested', changeId: change.id, reviewId: latest.id, detail: latest.body });
        }
      } catch (err) {
        ignore(err, 'improvements: reading a pull request failed', { changeId: change.id, pr: change.pr_number });
      }
    }
    // Released changes leave the combined build once production runs them
    if (config.deployedCommit) {
      for (const change of store.listChanges(['released'])) {
        if (change.in_deployed) continue;
        const sha = change.merge_sha || change.head_sha;
        const contained = await mirror.contains(config.deployedCommit, sha).catch((err) => {
          ignore(err, 'improvements: checking the deployed commit failed', { changeId: change.id });
          return null;
        });
        if (contained) actions.push({ type: 'deployed', changeId: change.id });
      }
    }
    return actions;
  }
}
