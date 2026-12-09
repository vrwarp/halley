/** Which files of a change the "fails without, passes with" run uses. */
import { describe, expect, it } from 'vitest';
import { EVIDENCE_WITH_STEP, EVIDENCE_WITHOUT_STEP, planEvidence } from '../src/evidence.js';

describe('planEvidence', () => {
  it('runs the added and altered unit tests, and puts everything else back', () => {
    const plan = planEvidence([
      { status: 'A', path: 'packages/web/src/lib/note.ts' },
      { status: 'A', path: 'packages/web/src/lib/note.test.ts' },
      { status: 'M', path: 'packages/web/src/main.tsx' },
      { status: 'M', path: 'packages/shared/src/auth.test.ts' },
      { status: 'D', path: 'packages/shared/src/old.test.ts' },
      { status: 'R100', path: 'packages/web/src/lib/new-name.ts', oldPath: 'packages/web/src/lib/old-name.ts' },
    ]);
    expect(plan.tests).toEqual(['packages/shared/src/auth.test.ts', 'packages/web/src/lib/note.test.ts']);
    expect(plan.others.map((f) => f.path)).toEqual([
      'packages/web/src/lib/note.ts',
      'packages/web/src/main.tsx',
      'packages/web/src/lib/new-name.ts',
    ]);
  });

  it('leaves browser suites to the full checks', () => {
    const plan = planEvidence([
      { status: 'A', path: 'tests/new-flow.e2e.test.ts' },
      { status: 'M', path: 'tests/e2e.test.ts' },
      { status: 'M', path: 'packages/web/src/App.tsx' },
    ]);
    expect(plan.tests).toEqual([]);
    expect(plan.others.map((f) => f.path)).toEqual(['packages/web/src/App.tsx']);
  });

  it('names its steps so that the pull request text finds them', () => {
    // packages/control-plane/src/improvements/pull-requests.ts, `evidenceSteps`
    const re = /without|with the change|fails?[-_ ]?first|regression|before[-_ ]?change/i;
    expect(EVIDENCE_WITHOUT_STEP).toMatch(re);
    expect(EVIDENCE_WITH_STEP).toMatch(re);
  });
});
