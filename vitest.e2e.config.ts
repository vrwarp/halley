import os from 'node:os';
import { defineConfig } from 'vitest/config';

const BACKGROUND_CHECKS = 'tests/background-checks.e2e.test.ts';

export default defineConfig({
  test: {
    testTimeout: 120_000,
    hookTimeout: 60_000,
    // Each E2E test boots control-plane + supervisor + 1-2 Astro dev servers + sandboxed astro builds;
    // cap concurrency to CPU count (2 on 2-vCPU devboxes, 4 on 4-vCPU CI runners) to avoid CPU starvation.
    maxConcurrency: Math.max(2, Math.min(4, os.availableParallelism())),
    // a worker that does not exit after its tests is a leak, not a slow test: fail fast with diagnostics
    teardownTimeout: 30_000,
    globalSetup: ['tests/e2e-watchdog.ts'],
    // The background site-check journeys run in their own project, two at a time, next to the
    // browser suites.
    projects: [
      {
        extends: true,
        test: {
          name: 'e2e',
          include: ['tests/**/*.test.ts'],
          exclude: [BACKGROUND_CHECKS],
          sequence: { groupOrder: 0 },
        },
      },
      {
        extends: true,
        test: {
          name: 'background-checks',
          include: [BACKGROUND_CHECKS],
          // Every journey here boots a whole stack and runs a full site build; four at once next to
          // the browser suites took 56-58 s of a 60 s wait on a CI runner, and over it on a slower one
          // (every package's tests 1.6x slower). Two at a time keeps the same waits honest.
          maxConcurrency: 2,
          sequence: { groupOrder: 0 },
        },
      },
    ],
  },
});
