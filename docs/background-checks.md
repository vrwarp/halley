# Background site checks

After Halley changes the site, the site checks (`astro check`, build, built-page links, SEO) run in
the background so the user can keep working. The coordinator is
`packages/workspace-runner/src/background-checks.ts`; the notice above the composer is
`packages/web/src/components/SiteChecksNotice.tsx`.

## Behavior

- **Pass:** no completion notice. A subtle "Checking the site in the background" line shows while they run.
- **Files change during a run:** the run is stopped and one new run starts on the final state.
- **Failure while Halley is idle:** a notice counts down (`HALLEY_CHECKS_AUTOFIX_DELAY_MS`, default
  20 s), then Halley starts a fix turn. Typing, sending a message, or **Not now** cancels the
  countdown; the fix then waits for **Fix it**.
- **Failure while Halley is busy:** held until the turn ends and nothing is queued. If that turn
  changed files, the failure is dropped and the new state is checked instead.
- **The user edits by hand during a failure:** the state is checked again after
  `HALLEY_SPECULATIVE_IDLE_MS` (default 15 s) and a failure is reported again without a countdown.
- **Fix turns:** `run_checks` blocks inside them. After two automatic attempts in a row, Halley stops
  and offers **Try again**. Fix turns are recorded with spend purpose `check-repair` and are not
  refused by the daily cap.
- **Publish:** always runs the same checks itself, so nothing unverified can go live.

## Tests

- `packages/workspace-runner/test/background-checks.test.ts`: coordinator, fake clock.
- `packages/web/src/components/SiteChecksNotice.dom.test.tsx`: notice states.
- `tests/background-checks.e2e.test.ts`: 17 user journeys on the real stack with a scripted model.
  Set `HALLEY_CUJ_SHOTS_DIR` to save a screenshot of each step.

## Known gaps

- **A runner restart loses a pending failure.** The failure, the countdown, and the attempt count
  are held in memory. If the session runner is restarted, crashes, or is evicted while a failure is
  waiting, the notice does not come back and no fix starts. The site is still protected: the next
  edit by Halley checks again, and Publish blocks on the same failure. A runner with checks in
  flight, a countdown running, or a failure held for a busy turn counts as busy and is not evicted;
  a failure the user has put on hold does not, so an idle session can lose it. Fixing this means
  persisting the state (or rechecking pending changes when the runner starts).
- **No verify sandbox.** Without `HALLEY_VERIFY_SANDBOX_DIR`, `run_checks` blocks the turn as it
  did before. The supervisor always sets it, so this path has no direct test.
- **`run_checks` mode selection** (background in chat turns; blocking in fix, optimize, and
  no-sandbox turns) is covered only through the E2E journeys, not by a unit test of the runtime.
- **Two sessions building at once** (a foreground build preempting background checks) is covered
  by unit tests only.
- **Cap exemption has no ceiling of its own.** The only limit on spend past the daily cap is the
  two-attempt limit per failure; a user can ask for more attempts with **Try again**.
