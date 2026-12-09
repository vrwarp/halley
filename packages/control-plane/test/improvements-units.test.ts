import { describe, expect, it } from 'vitest';
import { addedLinesOfDiff, privacyRepairDetail, scanForPrivateText, transcriptText } from '../src/improvements/privacy-scan.js';
import { buildPrBody, buildPrTitle, type PrBodyInput } from '../src/improvements/pull-requests.js';
import { buildReviewerPrompt, parseReviewerVerdict, runReviewer, type ReviewerInput } from '../src/improvements/reviewer.js';

const REPORT =
  'When I paste the notice about the funeral of Margarethe Oppenheimer next Thursday at eleven into the events page, the save button does nothing. Write to me at greta.holm@stmarks.example if you need more.';

describe('privacy scan', () => {
  const sources = [{ label: 'the report', text: REPORT }];

  it('finds a passage of the report that was copied into a test fixture', () => {
    const diff = [
      'diff --git a/test/save.test.ts b/test/save.test.ts',
      '+++ b/test/save.test.ts',
      "+const text = 'the funeral of Margarethe Oppenheimer next Thursday at eleven';",
    ].join('\n');
    const result = scanForPrivateText({ outgoing: [{ where: 'the diff', text: diff }], sources });
    expect(result.ok).toBe(false);
    expect(result.findings[0]).toMatchObject({ kind: 'phrase', where: 'the diff', source: 'the report' });
    expect(privacyRepairDetail(result)).toContain('wording copied from the report or the draft');
  });

  it('sees through case, punctuation and line breaks', () => {
    const result = scanForPrivateText({
      outgoing: [{ where: 'the summary', text: 'FUNERAL of\nMargarethe   Oppenheimer, next-Thursday' }],
      sources,
    });
    expect(result.ok).toBe(false);
  });

  it('lets invented test data and ordinary wording through', () => {
    const diff = [
      'diff --git a/src/save.ts b/src/save.ts',
      '+++ b/src/save.ts',
      "+const sample = 'Harvest supper for the whole village on Saturday';",
      '+// the save button does nothing when the page is in this state',
      '-the funeral of Margarethe Oppenheimer next Thursday at eleven',
    ].join('\n');
    // "the save button does nothing" is in the report too, but it is five everyday words, and
    // the removed line is not something this change adds
    expect(scanForPrivateText({ outgoing: [{ where: 'the diff', text: diff }], sources }).findings).toEqual([]);
  });

  it('finds email addresses from the sources and the people involved, and full names only', () => {
    const result = scanForPrivateText({
      outgoing: [{ where: 'the diff', text: 'mail Greta.Holm@stmarks.example or ann@example.com; ask Ann  Baker. Grace is welcome.' }],
      sources,
      emails: ['ann@example.com'],
      names: ['Ann Baker', 'Grace'],
    });
    expect(result.findings.map((f) => `${f.kind}:${f.excerpt}`).sort()).toEqual([
      'email:ann@example.com',
      'email:greta.holm@stmarks.example',
      'name:Ann Baker',
    ]);
    expect(scanForPrivateText({ outgoing: [{ where: 'x', text: 'Joann Bakerfield' }], sources: [], names: ['Ann Baker'] }).ok).toBe(true);
  });

  it('caps the number of findings and reports an overlapping stretch once', () => {
    const result = scanForPrivateText({ outgoing: [{ where: 'the diff', text: REPORT }], sources, maxFindings: 3 });
    expect(result.findings).toHaveLength(3);
  });

  it('reads only what a diff adds, and all text of a transcript', () => {
    expect(addedLinesOfDiff('diff --git a/x b/x\n--- a/x\n+++ b/x\n+new\n-old\n same')).toBe('new');
    expect(addedLinesOfDiff('just a summary')).toBe('just a summary');
    const transcript = JSON.stringify({ messages: [{ role: 'user', content: [{ type: 'text', text: 'Please move the harvest notice.' }] }] });
    expect(transcriptText(transcript)).toContain('Please move the harvest notice.');
    expect(transcriptText('not json at all')).toBe('not json at all');
  });
});

describe('pull request text', () => {
  const base: PrBodyInput = {
    reportNumber: 12,
    kind: 'bug',
    problem: 'Saving did nothing on the events page.',
    summary: 'Make the save button work again.\n\nIt lost its handler.',
    files: [
      { path: 'packages/web/src/save.ts', status: 'M' },
      { path: 'packages/web/test/old.test.ts', status: 'D' },
      { path: 'packages/web/src/b.ts', status: 'R100', oldPath: 'packages/web/src/a.ts' },
    ],
    changedTests: ['packages/web/test/old.test.ts'],
    checks: null,
    reviewer: null,
    live: { kind: 'not_yet' },
  };

  it('has a title from the first line of the summary', () => {
    expect(buildPrTitle(12, base.summary)).toBe('Report 12: Make the save button work again');
    expect(buildPrTitle(3, '')).toBe('Report 3');
    expect(buildPrTitle(3, 'x'.repeat(200)).length).toBeLessThanOrEqual(72 + 'Report 3: '.length);
  });

  it('lists modified and deleted tests before anything else, and every section even when empty', () => {
    const body = buildPrBody(base);
    const order = ['### Existing tests modified or deleted', '### The problem', '### What changed', '### Files', '### Test evidence', "### Reviewer's concerns", '### On the improved version'];
    const at = order.map((h) => body.indexOf(h));
    expect(at.every((i) => i >= 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(body).toContain('- `packages/web/test/old.test.ts` (deleted)');
    expect(body).toContain('- renamed: `packages/web/src/b.ts` (was `packages/web/src/a.ts`)');
    expect(body).toContain('The full checks have not finished yet');
    expect(body).toContain('The reviewer has not finished yet');
    expect(body).toContain('Not live yet.');
    expect(buildPrBody({ ...base, changedTests: [] })).toContain('### Existing tests modified or deleted\nNone.');
  });

  it('shows the checks, the output of a step that did not pass, the reviewer and whether it is live', () => {
    const body = buildPrBody({
      ...base,
      bestGuess: true,
      checks: {
        passed: false,
        headSha: 'abcdef1234567890',
        steps: [
          { name: 'typecheck', ok: true, detail: '' },
          { name: 'test', ok: false, detail: 'save.test.ts: expected 1, got 2' },
        ],
      },
      reviewer: { ok: false, concerns: ['The test never calls\nthe changed function.'], headSha: 'abcdef1234567890' },
      live: { kind: 'live', since: '2026-03-04T10:00:00.000Z' },
    });
    expect(body).toContain('**Best guess.**');
    expect(body).toContain('Checks on `abcdef1234`: **did not pass**');
    expect(body).toContain('| typecheck | passed |');
    expect(body).toContain('save.test.ts: expected 1, got 2');
    expect(body).toContain('no recorded "fails without, passes with" run');
    expect(body).toContain('**The reviewer would not let this through:**\n- The test never calls the changed function.');
    expect(body).toContain('Live since 2026-03-04.');
  });

  it('says so when the reviewer could not run, and why a blocked change is not live', () => {
    const body = buildPrBody({
      ...base,
      reviewer: { ok: true, concerns: [], unavailable: 'The model did not answer.', headSha: 'abc' },
      live: { kind: 'blocked', rule: 'control_plane', paths: ['packages/control-plane/src/index.ts'] },
    });
    expect(body).toContain('The reviewer could not run: The model did not answer.');
    expect(body).toContain('rule `control_plane`');
    expect(body).toContain('- `packages/control-plane/src/index.ts`');
  });
});

describe('reviewer', () => {
  const input: ReviewerInput = {
    reportNumber: 4,
    kind: 'feature',
    reportTitle: 'A print button',
    reportBody: 'I want to print the page.',
    problem: 'There is no way to print.',
    summary: 'Adds a print button.',
    diff: 'diff --git a/x b/x\n+print()',
    changedTests: ['test/x.test.ts'],
  };

  it('reads a verdict, with or without text around it', () => {
    expect(parseReviewerVerdict('{"ok": true, "concerns": []}')).toEqual({ ok: true, concerns: [] });
    expect(parseReviewerVerdict('Here you go:\n```json\n{"ok": false, "concerns": [" a ", 3, ""]}\n```')).toEqual({ ok: false, concerns: ['a'] });
    expect(parseReviewerVerdict('{"ok": true, "concerns": ["a remark"]}')).toEqual({ ok: true, concerns: ['a remark'] });
  });

  it('has no verdict in anything else', () => {
    expect(parseReviewerVerdict('looks good to me')).toBeNull();
    expect(parseReviewerVerdict('{"ok": "yes"}')).toBeNull();
    expect(parseReviewerVerdict('{broken')).toBeNull();
    expect(parseReviewerVerdict('{"ok": false, "concerns": []}')).toBeNull();
  });

  it('gives the reviewer the request, the summary, the changed tests and the diff', () => {
    const prompt = buildReviewerPrompt({ ...input, diff: 'x'.repeat(200_000) });
    expect(prompt.user).toContain('Report 4 (a new feature)');
    expect(prompt.user).toContain('- test/x.test.ts');
    expect(prompt.user).toContain('the rest was left out');
    expect(prompt.user.length).toBeLessThan(130_000);
  });

  it('never throws: an unreachable model or an unreadable answer is "could not run"', async () => {
    const spend: number[] = [];
    const ok = await runReviewer(
      input,
      async () => ({ text: '{"ok":false,"concerns":["x"]}', provider: 'anthropic', model: 'm', costUsd: 0.2, inputTokens: 1, outputTokens: 1 }),
      (r) => spend.push(r.costUsd),
    );
    expect(ok).toEqual({ ok: false, concerns: ['x'] });
    expect(spend).toEqual([0.2]);
    const down = await runReviewer(input, async () => {
      throw new Error('503 from the model');
    });
    expect(down).toEqual({ ok: true, concerns: [], unavailable: '503 from the model' });
    const garbled = await runReviewer(input, async () => ({ text: 'hm', provider: 'anthropic', model: 'm', costUsd: 0, inputTokens: 0, outputTokens: 0 }));
    expect(garbled.unavailable).toMatch(/could not be read/);
  });
});
