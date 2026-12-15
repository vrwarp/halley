/**
 * Fakes for the self-improvement tests: a developer that records the jobs it is given and lets
 * the test send its events, a pull-request service that records calls, and silent emails.
 */
import type {
  MoveDrillResult, DeveloperEvent, DeveloperHealth, DeveloperJobRequestInput } from '@halley/shared';
import type { HalleyConfig } from '../../src/config.js';
import type { ControlPlaneDb } from '../../src/db.js';
import type { CodeHost, CodePr, CodePrReview, CodePrState } from '../../src/improvements/code-github.js';
import type { DeveloperClient, SubmitResult } from '../../src/improvements/developer.js';
import type { ImprovementEmails } from '../../src/improvements/emails.js';
import { ImprovementsOrchestrator, type PullRequests } from '../../src/improvements/orchestrator.js';
import type { PublishOutcome, ReconcileAction } from '../../src/improvements/pull-requests.js';
import type { ModelCaller } from '../../src/improvements/reviewer.js';
import { ImprovementsStore, type ReportRecord } from '../../src/improvements/store.js';
import { FakeClock } from './fake-clock.js';
import { makeTestDb } from './safety-fixtures.js';

/** A developer that takes one job at a time, as the real one does. */
export class FakeDeveloper implements DeveloperClient {
  jobs: DeveloperJobRequestInput[] = [];
  cancelled: string[] = [];
  current: string | null = null;
  reachable = true;
  /** What `submit` answers instead of accepting (one shot). */
  nextSubmit: SubmitResult | null = null;

  /** What `logs` answers (the developer's recent log lines). */
  logLines: string[] = [];

  async logs(): Promise<string[] | null> {
    return this.reachable ? [...this.logLines] : null;
  }

  async health(): Promise<DeveloperHealth | null> {
    if (!this.reachable) return null;
    return { ok: true, protocol: 1, busy: this.current !== null, jobId: this.current };
  }

  async submit(job: DeveloperJobRequestInput): Promise<SubmitResult> {
    if (!this.reachable) return { status: 'unreachable', error: 'down' };
    if (this.nextSubmit) {
      const r = this.nextSubmit;
      this.nextSubmit = null;
      return r;
    }
    if (this.current && this.current !== job.id) return { status: 'busy', jobId: this.current };
    this.current = job.id;
    this.jobs.push(job);
    return { status: 'accepted' };
  }

  async cancel(jobId: string): Promise<boolean> {
    this.cancelled.push(jobId);
    return true;
  }

  /** The newest job the developer was given. */
  last(): DeveloperJobRequestInput {
    const job = this.jobs.at(-1);
    if (!job) throw new Error('the developer has no job');
    return job;
  }

  types(): string[] {
    return this.jobs.map((j) => j.type);
  }
}

export class FakePullRequests implements PullRequests {
  calls: string[] = [];
  publishOutcome: PublishOutcome = { status: 'published', prNumber: 7, prUrl: 'https://github.test/pr/7' };
  reconcileActions: ReconcileAction[] = [];
  async publish(change: { id: string }): Promise<PublishOutcome> {
    this.calls.push(`publish:${change.id}`);
    return this.publishOutcome;
  }
  async refresh(changeId: string): Promise<boolean> {
    this.calls.push(`refresh:${changeId}`);
    return true;
  }
  async markReady(changeId: string): Promise<boolean> {
    this.calls.push(`ready:${changeId}`);
    return true;
  }
  async reconcile(): Promise<ReconcileAction[]> {
    return this.reconcileActions;
  }
}

/** Records which emails would have gone out, by method name. */
export function fakeEmails(sent: string[]): ImprovementEmails {
  const note = (name: string) => async () => {
    sent.push(name);
    return 1;
  };
  return {
    newReport: note('newReport'),
    canaryFrozen: note('canaryFrozen'),
    canaryDown: note('canaryDown'),
    changeRemoved: note('changeRemoved'),
    capReached: note('capReached'),
    needsMaintainer: note('needsMaintainer'),
    weeklyDigest: note('weeklyDigest'),
    readyToTry: note('readyToTry'),
    question: note('question'),
    beforeRemoval: note('beforeRemoval'),
    moveDrillFailed: note('moveDrillFailed'),
  } as unknown as ImprovementEmails;
}

/** A code host that keeps pull requests in memory. */
export class FakeCodeHost implements CodeHost {
  calls: string[] = [];
  prs = new Map<number, CodePrState & { title: string; body: string }>();
  reviews = new Map<number, CodePrReview[]>();
  forkSync = { ok: true, detail: '' };
  private next = 1;

  async openDraftPr(input: { branch: string; title: string; body: string }): Promise<CodePr> {
    this.calls.push(`open:${input.branch}`);
    for (const pr of this.prs.values()) {
      if (pr.url.endsWith(`#${input.branch}`)) {
        pr.title = input.title;
        pr.body = input.body;
        return pr;
      }
    }
    const number = this.next++;
    const pr = {
      number,
      url: `https://github.test/pull/${number}#${input.branch}`,
      nodeId: `node-${number}`,
      headSha: '',
      draft: true,
      state: 'open' as const,
      merged: false,
      mergeSha: null,
      title: input.title,
      body: input.body,
    };
    this.prs.set(number, pr);
    return pr;
  }
  async updatePr(number: number, patch: { title?: string; body?: string }): Promise<void> {
    this.calls.push(`update:${number}`);
    const pr = this.prs.get(number);
    if (pr) Object.assign(pr, patch);
  }
  async markReady(pr: { number: number }): Promise<boolean> {
    this.calls.push(`ready:${pr.number}`);
    const found = this.prs.get(pr.number);
    if (found) found.draft = false;
    return true;
  }
  async getPr(number: number): Promise<CodePrState> {
    const pr = this.prs.get(number);
    if (!pr) throw new Error(`no pull request ${number}`);
    return pr;
  }
  async listReviews(number: number): Promise<CodePrReview[]> {
    return this.reviews.get(number) ?? [];
  }
  async offerUpstream(input: { branch: string; title: string; body: string }): Promise<CodePr> {
    this.calls.push(`upstream:${input.branch}`);
    return { number: 900, url: 'https://github.test/upstream/pull/900', nodeId: 'node-900', headSha: '', draft: false };
  }
  async syncFork(): Promise<{ ok: boolean; detail: string }> {
    this.calls.push('syncFork');
    return this.forkSync;
  }
}

export const okReviewer: ModelCaller = async () => ({
  text: '{"ok": true, "concerns": []}',
  provider: 'anthropic',
  model: 'claude-test',
  costUsd: 0.01,
  inputTokens: 100,
  outputTokens: 10,
});

export function improvementsConfig(dir: string, over: Partial<HalleyConfig> = {}): HalleyConfig {
  return {
    dataDir: dir,
    adminEmails: ['admin@example.com'],
    publicUrl: 'https://halley.test',
    developerDailyCapUsd: 10,
    deployedCommit: '',
    codeRepo: 'church/halley',
    codeUpstreamRepo: '',
    codeBaseBranch: 'main',
    devLocalCodeRepo: '',
    improvementsLevel: 'full',
    ...over,
  } as unknown as HalleyConfig;
}

export interface Harness {
  clock: FakeClock;
  db: ControlPlaneDb;
  dir: string;
  store: ImprovementsStore;
  developer: FakeDeveloper;
  prs: FakePullRequests;
  emails: string[];
  reviewerCalls: { n: number };
  orchestrator: ImprovementsOrchestrator;
  /** A second orchestrator over the same database: the control plane after a restart. */
  restart(): ImprovementsOrchestrator;
  file(kind?: 'bug' | 'feature', reporter?: string, title?: string): Promise<ReportRecord>;
  /** Sends a developer event for the job the developer currently has. */
  emit(event: DistributiveOmit<DeveloperEvent, 'jobId'> & { jobId?: string }): Promise<'ok' | 'invalid' | 'unknown_job'>;
  /** `job_done` for the current job; the developer is then free. */
  done(): Promise<void>;
}

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;

export function makeHarness(
  opts: {
    level?: 'reports' | 'full';
    reviewer?: ModelCaller;
    config?: Partial<HalleyConfig>;
    /** What the canary launcher made of a build; without it a handed-over build counts as live at once. */
    canaryBuildState?: (buildId: string) => Promise<'running' | 'failed' | 'pending'>;
    moveDrill?: (buildId: string) => Promise<MoveDrillResult>;
  } = {},
): Harness {
  const clock = new FakeClock();
  const { db, dir } = makeTestDb(clock);
  let n = 0;
  const store = new ImprovementsStore(db, clock, () => `id-${++n}`);
  const developer = new FakeDeveloper();
  const prs = new FakePullRequests();
  const emails: string[] = [];
  const reviewerCalls = { n: 0 };
  const reviewer: ModelCaller = async (req) => {
    reviewerCalls.n += 1;
    return (opts.reviewer ?? okReviewer)(req);
  };
  const make = () =>
    new ImprovementsOrchestrator({
      config: improvementsConfig(dir, opts.config),
      level: opts.level ?? 'full',
      db,
      store,
      clock,
      developer,
      emails: fakeEmails(emails),
      prs,
      mirror: { ensure: async () => 'ok', diff: async () => 'diff --git a/x b/x\n+++ b/x\n+const a = 1;\n' },
      reviewer,
      models: () => ({ triage: 'claude-triage', developer: 'opencode-go/glm-5.3', review: 'claude-review' }),
      canaryBuildState: opts.canaryBuildState,
      moveDrill: opts.moveDrill,
    });
  let orchestrator = make();
  const h: Harness = {
    clock,
    db,
    dir,
    store,
    developer,
    prs,
    emails,
    reviewerCalls,
    get orchestrator() {
      return orchestrator;
    },
    restart() {
      orchestrator = make();
      return orchestrator;
    },
    async file(kind = 'bug', reporter = 'ann@example.com', title = 'The save button does nothing') {
      db.upsertUser({ email: reporter, name: reporter.split('@')[0]!, picture: null });
      const report = store.createReport({ kind, title, body: `${title}. Please look at it.`, reporterEmail: reporter });
      await orchestrator.fileReport(report);
      await orchestrator.idle();
      return store.getReport(report.id)!;
    },
    async emit(event) {
      const jobId = event.jobId ?? developer.current;
      if (!jobId) throw new Error('the developer has no current job');
      const result = await orchestrator.handleEvent({ ...event, jobId });
      await orchestrator.idle();
      return result;
    },
    async done() {
      const id = developer.current;
      if (!id) throw new Error('the developer has no current job');
      const type = developer.jobs.find((j) => j.id === id)!.type;
      developer.current = null;
      await orchestrator.handleEvent({ type: 'job_done', jobId: id, jobType: type });
      await orchestrator.idle();
    },
  };
  return h;
}

/** Drives a report through triage and a fast-lane change that goes live; leaves the checks job with the developer. */
export async function toLive(h: Harness, report: ReportRecord, sha = 'a'.repeat(40)): Promise<string> {
  await h.emit({ type: 'triage_result', outcome: 'ready', message: 'I can fix this.' });
  await h.done();
  const change = h.store.getChangeByReport(report.id)!;
  await h.emit({
    type: 'change_built',
    branch: `halley-fix/${report.number}`,
    headSha: sha,
    summary: 'Make the save button work again.',
    problem: 'The save button did nothing.',
    files: [{ path: 'packages/web/src/save.ts', status: 'M' }],
    slowLane: false,
  });
  await h.emit({ type: 'build_live', buildId: `build-${report.number}`, commit: 'c'.repeat(40), changes: [change.id] });
  await h.done();
  return change.id;
}
