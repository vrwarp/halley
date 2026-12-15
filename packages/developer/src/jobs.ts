/**
 * The developer's job runner: one job at a time, each reported to the control plane as events.
 *
 * State machine: `idle` -> `running` (job accepted, id persisted in `DATA_DIR/current-job.json`)
 * -> `idle`. Every job ends with exactly one terminal event: `job_done` or `job_failed`. A job
 * found in the state file at startup was cut off by a restart and is reported `job_failed`.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  type ChangedFile,
  type DeveloperEvent,
  type DeveloperJobReport,
  type DeveloperJobRequest,
  type EnabledBranch,
} from '@halley/shared';
import type { CompleteRequest, TurnRequest, TurnResult } from './agent.js';
import { TRIAGE_SYSTEM_PROMPT } from './agent.js';
import { BuildError, combinedBuild, pruneBuilds, removeWorkDirs, runCommand } from './build.js';
import { runChecks } from './checks.js';
import { EVIDENCE_WITHOUT_STEP, runTestEvidence } from './evidence.js';
import type { ProjectCommands } from './commands.js';
import { checkCompatibility } from './compat.js';
import type { CodeRepo } from './git.js';
import { errCode, errMessage, ignore, logger } from './log.js';
import {
  buildCommitMessage,
  buildRepairMessage,
  buildTriagePrompt,
  buildWorkMessage,
  fixBranchName,
  parseFinalMessage,
  parseTriageAnswer,
  plainLanguage,
  type FinalMessage,
} from './messages.js';
import { CancelledError, readJsonFile, throwIfAborted, writeFileAtomic } from './proc.js';
import { classifyChange, isPackageJson, LOCKFILE_PATH, parseNameStatusZ, type FileContentChange } from './rules.js';

export const CURRENT_JOB_FILE = 'current-job.json';
export const KEEP_FIX_WORKTREES = 6;

/** A job that ends in `job_failed` with a message fit for people. */
export class JobFailure extends Error {
  constructor(
    readonly plainMessage: string,
    readonly detail: string,
    readonly conflict?: { reports: number[] },
  ) {
    super(detail || plainMessage);
    this.name = 'JobFailure';
  }
}

export interface AgentLike {
  complete(req: CompleteRequest): Promise<{ ok: boolean; text: string; error?: string }>;
  runTurn(req: TurnRequest): Promise<TurnResult>;
}

export interface JobRunnerDeps {
  dataDir: string;
  buildsDir: string;
  repo: CodeRepo;
  agent: AgentLike;
  emit: (event: DeveloperEvent) => unknown;
  commands: ProjectCommands;
  runE2e: boolean;
  /** `HALLEY_DEPLOYED_COMMIT`; a job's own `deployedCommit` wins. */
  deployedCommit?: string;
  /** Protocol version a built supervisor must report. */
  expectedProtocol: number;
  /**
   * Fetches a screen capture a job names from the control plane; null when it cannot be had (the
   * work goes on without it).
   */
  fetchAttachment?: (id: string, signal: AbortSignal) => Promise<Buffer | null>;
  /** Minimum time between two `progress` events caused by agent activity. */
  activityIntervalMs?: number;
}

export type SubmitResult = 'accepted' | 'duplicate' | 'busy';

interface RunningJob {
  job: DeveloperJobRequest;
  controller: AbortController;
  done: Promise<void>;
}

/** The technical cause sent with a failed job: for admins, so it is shortened and has no ANSI colours. */
function technical(detail: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = detail.replace(/\x1b\[[0-9;]*m/g, '').trim();
  return clean.length > 2000 ? `${clean.slice(0, 1000)}\n…\n${clean.slice(-990)}` : clean;
}

const MSG = {
  stopped: 'This job was stopped.',
  restarted: 'The developer was restarted while working on this. It will be picked up again.',
  generic: 'Something went wrong while working on this. It will be tried again.',
  model: 'The developer could not finish working on this just now. It will be tried again.',
  triage: 'We could not look at this report just now. It will be tried again.',
  noChange:
    'I looked into this but did not find anything I could change. Could you describe what you expected to happen, step by step?',
  ready: 'Thank you. Work on this will start soon.',
  push: 'The change was made but could not be saved to the code repository. It will be tried again.',
};

function need<T>(value: T | null | undefined, what: string): T {
  if (value === null || value === undefined) throw new JobFailure(MSG.generic, `the job has no ${what}`);
  return value;
}

export class JobRunner {
  private current: RunningJob | null = null;
  private readonly stateFile: string;

  constructor(private readonly deps: JobRunnerDeps) {
    this.stateFile = path.join(deps.dataDir, CURRENT_JOB_FILE);
  }

  get busy(): boolean {
    return this.current !== null;
  }

  get jobId(): string | null {
    return this.current?.job.id ?? null;
  }

  /**
   * Startup: report a job that was in flight when the service stopped, and leave the clone and
   * the builds directory clean (stale worktree records, lock files, half-made builds).
   */
  async recover(): Promise<void> {
    await fs.mkdir(this.deps.dataDir, { recursive: true });
    const stale = (await readJsonFile(this.stateFile)) as { id?: unknown } | null;
    if (stale && typeof stale.id === 'string' && stale.id) {
      logger.warn('jobs: a job was in flight at the last shutdown', { jobId: stale.id });
      this.deps.emit({ type: 'job_failed', jobId: stale.id, message: MSG.restarted });
    }
    await fs.rm(this.stateFile, { force: true });
    await this.deps.repo.recover().catch((e) => ignore(e, 'jobs: recover clone'));
    await removeWorkDirs(this.deps.buildsDir, this.deps.repo).catch((e) => ignore(e, 'jobs: remove work dirs'));
  }

  submit(job: DeveloperJobRequest): SubmitResult {
    if (this.current) return this.current.job.id === job.id ? 'duplicate' : 'busy';
    const controller = new AbortController();
    const running: RunningJob = { job, controller, done: Promise.resolve() };
    this.current = running;
    // The terminal event goes out only once this service is free again (clone recovered, work
    // directories gone, `current` cleared): the control plane sends the next job the moment it
    // hears `job_done`, and a "busy" answer to that would leave the queue waiting for its next
    // periodic pass (a minute) after every job.
    running.done = this.execute(job, controller.signal).then((terminal) => {
      if (this.current === running) this.current = null;
      this.emit(terminal);
    });
    return 'accepted';
  }

  /** Asks the running job to stop. Resolves `false` when `id` is not the running job. */
  cancel(id: string): boolean {
    if (!this.current || this.current.job.id !== id) return false;
    this.current.controller.abort();
    return true;
  }

  /** Resolves when no job is running. */
  async idle(): Promise<void> {
    while (this.current) await this.current.done;
  }

  /** Shutdown: stop the running job and wait for it to wind down. */
  async stop(): Promise<void> {
    this.current?.controller.abort();
    await this.idle();
  }

  private emit(event: DeveloperEvent): void {
    this.deps.emit(event);
  }

  private progress(jobId: string, message: string): void {
    this.emit({ type: 'progress', jobId, message });
  }

  /** Runs the job and cleans up after it. Resolves with the job's terminal event (never rejects). */
  private async execute(job: DeveloperJobRequest, signal: AbortSignal): Promise<DeveloperEvent> {
    const startedAt = Date.now();
    let terminal: DeveloperEvent;
    logger.info('jobs: started', { jobId: job.id, type: job.type, report: job.report?.number });
    try {
      await writeFileAtomic(this.stateFile, JSON.stringify({ id: job.id, type: job.type, startedAt: new Date().toISOString() }));
      switch (job.type) {
        case 'triage':
          await this.runTriage(job, signal);
          break;
        case 'work':
          await this.runWork(job, signal, 'work');
          break;
        case 'repair':
          await this.runWork(job, signal, 'repair');
          break;
        case 'checks':
          await this.runChecksJob(job, signal);
          break;
        case 'rebuild':
          await this.runRebuild(job, signal);
          break;
      }
      throwIfAborted(signal);
      terminal = { type: 'job_done', jobId: job.id, jobType: job.type };
      logger.info('jobs: done', { jobId: job.id, type: job.type, ms: Date.now() - startedAt });
    } catch (err) {
      if (err instanceof CancelledError || signal.aborted) {
        logger.info('jobs: cancelled', { jobId: job.id, type: job.type });
        terminal = { type: 'job_failed', jobId: job.id, message: MSG.stopped, cancelled: true };
      } else if (err instanceof JobFailure) {
        logger.warn('jobs: failed', { jobId: job.id, type: job.type, detail: err.detail.slice(0, 4000) });
        terminal = {
          type: 'job_failed',
          jobId: job.id,
          message: plainLanguage(err.plainMessage),
          ...(err.detail ? { detail: technical(err.detail) } : {}),
          ...(err.conflict ? { conflict: err.conflict } : {}),
        };
      } else {
        logger.error('jobs: failed unexpectedly', { jobId: job.id, type: job.type, err });
        const detail = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        terminal = { type: 'job_failed', jobId: job.id, message: MSG.generic, detail: technical(detail) };
      }
    } finally {
      // Whatever happened, the next job must find a usable clone and no half-made build.
      await this.deps.repo.recover().catch((e) => ignore(e, 'jobs: recover clone after job'));
      await removeWorkDirs(this.deps.buildsDir, this.deps.repo).catch((e) => ignore(e, 'jobs: remove work dirs after job'));
      await this.pruneFixWorktrees().catch((e) => ignore(e, 'jobs: prune fix worktrees'));
      await fs.rm(this.stateFile, { force: true }).catch((e) => ignore(e, 'jobs: remove state file'));
    }
    return terminal;
  }

  // ---------------------------------------------------------------- triage

  private async runTriage(job: DeveloperJobRequest, signal: AbortSignal): Promise<void> {
    const report = need(job.report, 'report');
    const models = need(job.models, 'models');
    const userPrompt = buildTriagePrompt(report, job.thread, job.openItems);
    let answer: ReturnType<typeof parseTriageAnswer> = null;
    let lastError = '';
    for (let attempt = 0; attempt < 2 && !answer; attempt++) {
      throwIfAborted(signal);
      const res = await this.deps.agent.complete({
        jobId: job.id,
        reportId: report.id,
        model: models.triage,
        systemPrompt: TRIAGE_SYSTEM_PROMPT,
        userPrompt:
          attempt === 0 ? userPrompt : `${userPrompt}\n\nAnswer with the JSON object only, exactly in the form described.`,
        signal,
      });
      if (!res.ok) {
        lastError = res.error ?? 'model call failed';
        continue;
      }
      lastError = '';
      answer = parseTriageAnswer(res.text);
    }
    throwIfAborted(signal);
    if (!answer) {
      if (lastError) throw new JobFailure(MSG.triage, lastError);
      // The model answered but not in a usable form: the developer takes the report on.
      logger.warn('jobs: triage answer could not be read; treating the report as ready', { jobId: job.id });
      answer = { outcome: 'ready', message: MSG.ready };
    }
    const message = plainLanguage(answer.message);
    if (answer.outcome === 'question') {
      this.emit({ type: 'question', jobId: job.id, message });
      return;
    }
    if (answer.outcome === 'duplicate' || answer.outcome === 'contradicts') {
      const target = job.openItems.find((i) => i.number === answer!.duplicateOfNumber && i.id !== report.id);
      if (!target) {
        logger.warn('jobs: triage named no known report; treating the report as ready', {
          jobId: job.id,
          outcome: answer.outcome,
        });
        this.emit({ type: 'triage_result', jobId: job.id, outcome: 'ready', message: MSG.ready });
        return;
      }
      this.emit({ type: 'triage_result', jobId: job.id, outcome: answer.outcome, message, duplicateOf: target.id });
      return;
    }
    this.emit({ type: 'triage_result', jobId: job.id, outcome: answer.outcome, message });
  }

  // ---------------------------------------------------------------- work / repair

  private fixWorktreeDir(key: string): string {
    return path.join(this.deps.dataDir, 'worktrees', `fix-${key.replace(/[^A-Za-z0-9_.-]/g, '_')}`);
  }

  private async runWork(job: DeveloperJobRequest, signal: AbortSignal, kind: 'work' | 'repair'): Promise<void> {
    const { repo, agent } = this.deps;
    const report = need(job.report, 'report');
    const models = need(job.models, 'models');
    const changeId = job.change?.id ?? `report-${report.id}`;

    this.progress(job.id, kind === 'work' ? `Starting work on Report ${report.number}` : `Returning to Report ${report.number}`);
    await repo.ensureClone(signal);
    const dir = this.fixWorktreeDir(String(report.number));
    let branch: string;
    if (kind === 'work') {
      branch = fixBranchName(report);
      await repo.addWorktree(dir, branch, repo.baseRef, signal);
    } else {
      branch = need(job.change?.branch, 'change branch');
      await repo.ensureBranchWorktree(dir, branch, signal);
    }
    const before = need(await repo.revParse('HEAD', dir), 'worktree head');
    await touch(dir);

    // Packages first, so the agent can run focused tests. A failure here is the agent's to see.
    const install = await runCommand(this.deps.commands.install, dir, signal);
    if (!install.ok) logger.warn('jobs: install in the fix worktree failed', { jobId: job.id, detail: install.detail.slice(-800) });

    const images = this.deps.fetchAttachment
      ? (
          await Promise.all(
            job.attachments.map(async (a) => {
              const data = await this.deps.fetchAttachment!(a.id, signal);
              return data ? { data: data.toString('base64'), mimeType: a.mimeType } : null;
            }),
          )
        ).filter((img): img is { data: string; mimeType: DeveloperJobRequest['attachments'][number]['mimeType'] } => img !== null)
      : [];
    throwIfAborted(signal);

    let lastActivity = 0;
    const turn = await agent.runTurn({
      jobId: job.id,
      reportId: report.id,
      cwd: dir,
      model: models.developer,
      thinkingLevel: models.thinkingLevel,
      images,
      message: kind === 'work' ? buildWorkMessage({ report, thread: job.thread }) : buildRepairMessage({ report, thread: job.thread, repair: job.repair }),
      signal,
      onActivity: (what) => {
        const now = Date.now();
        if (now - lastActivity < (this.deps.activityIntervalMs ?? 30_000)) return;
        lastActivity = now;
        this.progress(job.id, what);
      },
    });
    throwIfAborted(signal);
    if (!turn.ok) {
      await this.resetWorktree(dir, before);
      throw new JobFailure(MSG.model, turn.error ?? 'agent turn failed');
    }
    const final = parseFinalMessage(turn.text);
    const summary = plainLanguage(final.summary || turn.text);

    // A question or "could not find it" leaves nothing half-done behind.
    if (final.status === 'question' || final.status === 'cannot_reproduce') {
      await this.resetWorktree(dir, before);
      if (final.status === 'question') this.emit({ type: 'question', jobId: job.id, message: summary });
      else this.emit({ type: 'triage_result', jobId: job.id, outcome: 'cannot_reproduce', message: summary });
      return;
    }

    const head = await this.commitAll(dir, buildCommitMessage(report.number, final, kind), signal);
    if (head === before) {
      if (final.status === 'needs_maintainer') {
        this.emit({ type: 'triage_result', jobId: job.id, outcome: 'needs_control_plane', message: summary });
      } else {
        this.emit({ type: 'question', jobId: job.id, message: final.status === 'done' || !summary ? MSG.noChange : summary });
      }
      return;
    }

    const built = await this.describeChange(dir, branch, head, final, summary);
    if (final.status === 'needs_maintainer' && !built.blocked) {
      // The agent says this needs the maintainer, yet what it changed is not off limits: do not
      // put a change live that its own author calls incomplete.
      await this.resetWorktree(dir, before);
      this.emit({ type: 'triage_result', jobId: job.id, outcome: 'needs_control_plane', message: summary });
      return;
    }

    try {
      await repo.push(branch, signal);
    } catch (err) {
      throwIfAborted(signal);
      throw new JobFailure(MSG.push, errMessage(err));
    }
    this.emit({ type: 'change_built', jobId: job.id, ...built });
    if (built.blocked) return;

    if (built.slowLane) {
      // Slow lane: the full checks run now, and the job ends without a build. The control plane
      // holds the change until the reviewer has passed it too, then asks for a `rebuild` that
      // names the checked commit. Nobody sees a slow-lane change before both have passed.
      this.progress(job.id, 'This change is being checked in full before anyone sees it');
      const checks = await this.checksWithEvidence(dir, signal, (m) => this.progress(job.id, m));
      this.emit({ type: 'checks_result', jobId: job.id, passed: checks.passed, steps: checks.steps });
      return;
    }

    const others = job.enabledBranches.filter((b) => b.branch !== branch && b.changeId !== changeId);
    await this.buildAndHandOver(job, [...others, { changeId, branch, reportNumber: report.number }], signal);
  }

  private async resetWorktree(dir: string, sha: string): Promise<void> {
    const { repo } = this.deps;
    await repo.git(dir, ['reset', '--hard', '--quiet', sha]).catch((e) => ignore(e, 'jobs: reset fix worktree'));
    await repo.git(dir, ['clean', '-fd', '--quiet']).catch((e) => ignore(e, 'jobs: clean fix worktree'));
  }

  /** Stages and commits everything in the worktree; resolves the head afterwards. */
  private async commitAll(dir: string, message: string, signal: AbortSignal): Promise<string> {
    const { repo } = this.deps;
    await repo.git(dir, ['add', '-A'], { signal });
    const staged = await repo.raw(dir, ['diff', '--cached', '--quiet']);
    if (staged.code !== 0) {
      await repo.git(dir, ['commit', '--quiet', '--no-verify', '-F', '-'], { signal, input: message });
    }
    return need(await repo.revParse('HEAD', dir), 'head after commit');
  }

  /** The diff of a fix branch against the base, classified by the instant rules. */
  private async describeChange(dir: string, branch: string, head: string, final: FinalMessage, summary: string) {
    const { repo } = this.deps;
    const mergeBase = (await repo.git(dir, ['merge-base', repo.baseRef, head])).trim();
    const files: ChangedFile[] = parseNameStatusZ(
      await repo.git(dir, ['diff', '--name-status', '-z', '-M', mergeBase, head]),
    );
    const packageJsons: FileContentChange[] = [];
    let lockfile: FileContentChange | null = null;
    const seen = new Set<string>();
    for (const f of files) {
      for (const p of [f.path, f.oldPath].filter((x): x is string => Boolean(x))) {
        if (seen.has(p)) continue;
        seen.add(p);
        if (!isPackageJson(p) && p !== LOCKFILE_PATH) continue;
        const change = { path: p, before: await repo.show(mergeBase, p, dir), after: await repo.show(head, p, dir) };
        if (p === LOCKFILE_PATH) lockfile = change;
        else packageJsons.push(change);
      }
    }
    const verdict = classifyChange({ files, packageJsons, lockfile });
    return {
      branch,
      headSha: head,
      summary,
      ...(final.problem ? { problem: plainLanguage(final.problem) } : {}),
      files,
      slowLane: verdict.lane === 'slow_lane',
      ...(verdict.lane === 'slow_lane' && verdict.changedTests.length > 0 ? { changedTests: verdict.changedTests } : {}),
      ...(verdict.lane === 'blocked' ? { blocked: { rule: verdict.rule, paths: verdict.paths } } : {}),
    };
  }

  // ---------------------------------------------------------------- build

  /** Compatibility rule, combined build, hand-over. Emits `build_live` or `build_frozen`. */
  private async buildAndHandOver(job: DeveloperJobRequest, branches: EnabledBranch[], signal: AbortSignal): Promise<void> {
    const { repo } = this.deps;
    const baseHead = await repo.baseHead();
    const compat = await checkCompatibility(repo, job.deployedCommit || this.deps.deployedCommit, baseHead);
    if (!compat.ok) {
      logger.info('jobs: build frozen by the compatibility rule', { jobId: job.id, reason: compat.reason, detail: compat.detail });
      this.emit({ type: 'build_frozen', jobId: job.id, reason: plainLanguage(compat.message) });
      return;
    }
    this.progress(job.id, 'Putting the new improved version together');
    let result;
    try {
      result = await combinedBuild(
        {
          repo,
          buildsDir: this.deps.buildsDir,
          commands: this.deps.commands,
          expectedProtocol: this.deps.expectedProtocol,
          onProgress: (m) => this.progress(job.id, m),
        },
        branches,
        signal,
      );
    } catch (err) {
      if (err instanceof BuildError) throw new JobFailure(err.plainMessage, `${err.step}: ${err.detail}`, err.conflict);
      throw err;
    }
    this.emit({ type: 'build_live', jobId: job.id, buildId: result.buildId, commit: result.commit, changes: result.changes });
    // The build branch is a record for the maintainer; the build itself is already handed over.
    await repo.push(`halley-build/${result.buildId}`, signal).catch((e) => ignore(e, 'jobs: push build branch', { buildId: result.buildId }));
  }

  private async runRebuild(job: DeveloperJobRequest, signal: AbortSignal): Promise<void> {
    await this.deps.repo.ensureClone(signal);
    await this.buildAndHandOver(job, job.enabledBranches, signal);
    await pruneBuilds(this.deps.buildsDir, this.deps.repo).catch((e) => ignore(e, 'jobs: prune builds'));
  }

  // ---------------------------------------------------------------- checks

  private async runChecksJob(job: DeveloperJobRequest, signal: AbortSignal): Promise<void> {
    const { repo } = this.deps;
    const branch = need(job.change?.branch, 'change branch');
    const report: DeveloperJobReport | null | undefined = job.report;
    await repo.ensureClone(signal);
    const dir = this.fixWorktreeDir(report ? String(report.number) : need(job.change, 'change').id);
    await repo.ensureBranchWorktree(dir, branch, signal);
    await touch(dir);
    const checks = await this.checksWithEvidence(dir, signal, (m) => this.progress(job.id, m));
    this.emit({ type: 'checks_result', jobId: job.id, passed: checks.passed, steps: checks.steps });
  }

  /**
   * The full checks of a fix worktree, followed (when they passed) by the evidence run: the
   * tests the change adds or alters, run against the code without the change (they should fail)
   * and with it (they must pass).
   */
  private async checksWithEvidence(dir: string, signal: AbortSignal, onProgress: (m: string) => void) {
    const { repo } = this.deps;
    const checks = await runChecks({ cwd: dir, commands: this.deps.commands, runE2e: this.deps.runE2e, signal, onProgress });
    if (!checks.passed) return checks;
    const head = need(await repo.revParse('HEAD', dir), 'worktree head');
    const mergeBase = (await repo.git(dir, ['merge-base', repo.baseRef, head])).trim();
    const files = parseNameStatusZ(await repo.git(dir, ['diff', '--name-status', '-z', '-M', mergeBase, head]));
    onProgress('Checking that the new tests fail without the change');
    const evidence = await runTestEvidence({ repo, dir, mergeBase, head, files, command: this.deps.commands.testFiles, signal });
    // A new test that does not pass with the change is a failed check. One that also passes
    // without it is not: the step says so ("NOT as expected" in the pull request) and the
    // reviewer and the maintainer judge it; a test added next to a refactoring is no mistake.
    const decisive = evidence.filter((s) => s.name !== EVIDENCE_WITHOUT_STEP);
    return { passed: decisive.every((s) => s.ok), steps: [...checks.steps, ...evidence] };
  }

  // ---------------------------------------------------------------- housekeeping

  /** Keeps the most recently used fix worktrees; the branches themselves stay. */
  private async pruneFixWorktrees(): Promise<void> {
    const root = path.join(this.deps.dataDir, 'worktrees');
    let names: string[];
    try {
      names = await fs.readdir(root);
    } catch (err) {
      if (errCode(err) !== 'ENOENT') ignore(err, 'jobs: list fix worktrees');
      return;
    }
    const withTime: Array<{ dir: string; mtime: number }> = [];
    for (const name of names) {
      const dir = path.join(root, name);
      const st = await fs.stat(dir).catch((e) => ignore(e, 'jobs: stat fix worktree'));
      if (st) withTime.push({ dir, mtime: st.mtimeMs });
    }
    withTime.sort((a, b) => b.mtime - a.mtime);
    for (const { dir } of withTime.slice(KEEP_FIX_WORKTREES)) {
      logger.info('jobs: removing an old fix worktree', { dir });
      await this.deps.repo.removeWorktree(dir);
    }
  }
}

/** Marks a worktree as used now (its directory mtime orders the pruning). */
async function touch(dir: string): Promise<void> {
  const now = new Date();
  await fs.utimes(dir, now, now).catch((e) => ignore(e, 'jobs: touch worktree'));
}
