# Halley self-improvement: revised plan

Status: design, nothing built. This revision folds in the gaps found by walking 18 user journeys
and six persona interviews, and the decision that the canary never publishes.

How to read it:

- **Decided** items were settled in discussion.
- **New** items are proposed in this revision to close a gap. They need a yes or no.
- Section 14 records the decisions on the points that were open.

Terms: the **canary** is the second workspaces container. Users see it as the **improved
version**; production is the **normal version**. The **developer** is the AI agent that changes
Halley's own code.

## 1. Goal

A signed-in user reports a problem or asks for a feature. The developer changes Halley, the user
tries the change on the improved version (minutes for a simple fix, about an hour for a feature),
and a pull request waits for the maintainer. Success is measured by whether users can make
tangible improvements.

Context that shapes every trade-off: a small church, high trust between users, few technical
people, and a website that must be right on Sunday.

## 2. Containers

| Container | Image | Runs | Secrets |
|---|---|---|---|
| Control plane | existing | Gateway, database, GitHub, model proxy, publishing | All |
| Workspaces (normal) | existing | Production supervisor and runners | None |
| Canary workspaces (improved) | same as workspaces | Supervisor and runners from the developer's latest build | None |
| Developer | new, with toolchain and Chromium | The developer agent, builds, tests | None |

Decided:

- The control plane is never changed live. The developer can read it and open PRs against it.
- The developer cannot change the Pi package versions, or its own code, prompts and rules, live.
- The developer hands builds to the canary through a shared volume. The canary keeps the last
  good build and the image's own code as fallbacks.

New:

- If a new canary build fails its health check, the canary returns to the last good build by
  itself. No person is needed.
- Memory limits for both new containers are set in the compose file, and the developer has
  configurable working hours so it does not build while the office is editing.

## 3. Normal and improved versions

Decided:

- Normal is the default for everyone.
- A reporter is invited to the improved version when their change is ready. Anyone can opt in.
- People who switch stay switched, including after their fix is released.
- The improved version always runs head of `main` plus every outstanding developer PR.
- Moving a draft to the improved version carries its whole conversation. Moving it back carries
  the files and a handoff note written by the control plane; the old thread stays readable.

New:

- **The side belongs to the draft.** A person's setting only decides where their new drafts start
  and which screen they land on. This settles review across versions (section 5).
- **The improved UI lives at its own address** (for example `/next/`), not as a per-user swap of
  the same page. A draft's link says which side it is on. Needs a check of the service worker.
- **A way back exists and is in the account menu.** It changes where new drafts start. Existing
  improved drafts stay where they are unless the person moves each one.
- **The invitation says what accepting means:** you get every change people have asked for, not
  only yours; it reloads the screen; you can go back. It offers "Not now", never interrupts
  typing, and is shown inside Halley. The email only says to open Halley; it carries no
  action link.

## 4. Life of a report

1. **Filed** from the account menu, the error screen, or by the site agent after asking the user.
   New: an editor can file on behalf of someone who does not sign in, attaching the email log
   entry.
2. **Triage (new).** Before any code is written the developer answers one of:
   - a problem with the site's content, handed to the site agent
   - a duplicate, joined to the existing report
   - cannot reproduce, with a question to the reporter
   - needs the control plane
   - contradicts a change that is already live
   - ready to work on
3. **Work.** One job at a time. Bugs go ahead of queued features and do not interrupt work in
   progress.
4. **Live on the improved version** as soon as the instant rules pass and it builds.
5. **Background checks:** full test suite, reviewer, move drill. On failure the developer gets
   two repair attempts, then the change is withdrawn.
6. **Pull request,** opened as a draft and marked ready when the checks pass.
7. **Released** when the maintainer merges and production is updated.

New, on honesty and absence:

- The developer may say "I could not reproduce this" or "this needs the maintainer".
- A control plane fix says, in plain words: this will not be fixed today, here is what to do
  meanwhile, and the admin has been told. The admin gets an email.
- Reporters are often gone for days. The thread waits, a question can be answered from a link in
  the email without opening a draft, and an unanswered question times out with the developer's
  best guess clearly labelled.
- Contradicting requests are not both built. The developer asks the editors to choose.
- User-facing wording avoids "budget", "withdrawn" and "failed checks". A paused job says "We
  will pick this up tomorrow morning".

## 5. Publishing and review

Decided in this revision: **the canary never publishes. Publish is always handed to production.**

How it works:

1. The user presses Publish in an improved draft.
2. The canary pushes the draft's latest checkpoint to the control plane's mirror. Workspaces may
   already push `halley/*` branches there.
3. The normal workspaces container checks out that exact commit and runs the site checks. The
   supervisor already has a verify sandbox for running checks on a copy.
4. On a pass, the existing publish flow continues from the control plane: push to GitHub, PR, CI,
   merge, deploy tracking.
5. On a failure, the errors go back to the draft's own agent to fix, as today.

Consequences:

- No canary code decides whether a page is fit for the live site. Site checks on the canary are
  advisory.
- The draft stays on the improved version; only the commit travels.
- Publishing from an improved draft is slower by one checkout and one check run.
- Review needs nothing from the reviewer. An editor on the normal version reviews and publishes a
  volunteer's improved draft without switching. Only editing someone else's improved draft opens
  it in the improved UI.

## 6. Keeping work safe

A lost conversation is a disaster; the improved version being unavailable is not.

New:

- **Branch backup.** Every checkpoint on either side is pushed to the control plane's mirror, not
  only at publish. A draft's files are then never stuck on a dead container. This is also what
  makes section 5 work.
- **Conversation capture.** The control plane saves the transcript at the end of each agent turn
  and keeps the last few (decided earlier; restated because it is now the only source of
  conversation text outside the store).
- **Snapshots** of the conversation store before a new canary build first opens a draft
  (decided), with a restore screen for admins and a retention rule (new).
- **When the improved version is down,** the user sees: "Your page is safe. Continue it on the
  normal version?" Production clones the backed-up branch and starts from the handoff note. The
  user does this alone; no admin is needed. When the improved version returns, the original
  draft and conversation are still there.

Sources for the handoff note, in order (decided): latest capture, read-only export from the
store, salvage of fragments by the escalation model, git history.

Guardrails (decided): no Pi version changes by the developer; the canary freezes if Pi versions
differ from production; conversation formats change additively only; a move drill runs on each
canary build.

## 7. Rules and gates

Instant rules, before anything goes live. A change is blocked from the improved version if it
touches:

- control plane source
- Pi package versions
- the developer's own code, prompts or rules, or the definition of these rules (new)
- CI configuration (new)

New, a slow lane: changes to dependencies, the lockfile or existing tests go live only after the
reviewer and the full suite pass. Everything else goes live first and is checked after.

New, combinations: a new combined build is smoke-tested before it replaces the running canary,
so an interaction between two fixes cannot reach users untested.

Each PR must show (new):

- a test that fails without the change and passes with it, run by the pipeline
- the reported problem restated in plain words
- every modified or deleted test, listed at the top
- the reviewer's concerns in full

## 8. What people can see and control

New:

- **"What changed" list.** Everyone on the improved version sees changes since their last visit:
  what, who asked, when.
- **Turning a change off happens from that list, per change.** Any user may do it (decided). It
  is logged with their name, and an editor or admin can put it back. The prompt to the reporter
  becomes "Is your problem fixed? Yes / Not quite".
- **Editors can pause the developer and turn changes off;** admins can also restart the canary,
  roll it back, and move everyone to the normal version.
- **"Pause improvements until" a date,** for weeks when nothing should change.
- **Email to admins** for a frozen canary, an outage, a withdrawn change and a reached cap.
  Email to reporters before a change they use is removed, with the reason. This depends on
  outbound email being configured.
- **A "being reworked" state.** The maintainer can ask for changes without the feature leaving
  the improved version.
- Improved-only features carry a "trial, may change" label.

## 9. Privacy

Drafts contain prayer requests, memorial notices and children's names. New rules:

- The report and its attachments stay on the church's own Halley. The developer reads them; they
  are never posted anywhere.
- The reporter sees what will be attached and can untick the screen capture.
- PR text is written from a template and refers to a report number, never a person.
- Before a branch is pushed to GitHub, a scan blocks it if the diff or PR text contains text from
  the report, the draft or the session. Test data must be invented.
- The reviewer checks the same thing.

## 10. Cost and resources

Decided: one daily cap for the developer across all users; no per-report limit; iterate later.
Developer on `opencode-go/glm-5.3`, reviewer on the escalation model, no training models.

New:

- The admin screen shows spend per report and per person, and a monthly total.
- A setting limits how much of the shared subscription window the developer may use, so it
  cannot lock editors out.
- Builds and snapshots are cleaned up on a schedule.

## 11. Maintainer workflow

- **Compatibility (decided):** the canary takes a new build only if nothing between the deployed
  commit and head touches control plane source, the protocol number is unchanged and Pi versions
  match. Otherwise it stays on its current build.
- **New:** updating production becomes one command with a backup first, since the freeze makes
  the update routine everyone's dependency.
- **New:** a review page listing outstanding PRs in suggested merge order, with size, paths, age,
  and whether anyone turned the change off; chained PRs can be merged as one.
- **New:** a weekly digest of what is live and unreviewed.

## 12. Other installs

Decided: supported from the start, at two levels.

- **Reports only.** No extra containers. Reports go to that church's admin, who may forward a
  summary upstream.
- **Full.** The four-container setup above.

Decided: where a full install's fixes go is configurable, using forks.

- **Code repository setting.** Each install names the copy of Halley its developer pushes
  branches to and opens pull requests on. For the maintainer's own install this is the main
  repository. For another church it is that church's fork.
- **Upstream setting, optional.** If set, a fix can also be offered to the main repository as a
  pull request from the fork. The default is off: nothing reaches the main repository unless
  that church's admin chooses to send a specific fix.
- **What the canary runs.** Head of the install's own repository plus its outstanding fixes. A
  fork therefore has to be kept in step with the main repository, or its canary and its updates
  drift apart.
- The privacy scan in section 9 applies before anything is pushed to either place.

## 13. Gap to resolution

| Gap | Resolution |
|---|---|
| Private details reaching GitHub | Section 9 |
| Canary code in the path to the live site | Section 5 |
| Draft stuck when the canary is down | Branch backup, self-service continue (section 6) |
| Review across versions | Side belongs to the draft; review needs no switch (sections 3, 5) |
| Misleading invitation | Section 3 |
| "It's worse" aimed at the wrong thing | Per-change off switch (section 8) |
| Unannounced changes and withdrawals | "What changed" list, emails (section 8) |
| Admin only told by banner | Emails (section 8) |
| Developer starving editors | Subscription share, working hours (sections 2, 10) |
| Opposite requests | Triage asks editors to choose (section 4) |
| Email senders cannot report | Editors file on their behalf (section 4) |
| "Next update" says nothing | Plain message plus admin email (section 4) |
| No pause | Section 8 |
| No restore screen | Section 6 |
| Maintainer review load | Section 11 |
| Rejecting a feature in use | "Being reworked" state, trial label (section 8) |
| Two fixes break together | Combined smoke test (section 7) |

## 14. Decisions on the last open points

1. **Daily cap:** starts at 5 dollars a day for the developer, across all users, editable in the
   admin screen. Nothing is set aside for bugs. The cap counts usage at list price, including
   usage the subscription already covers. A large feature can still use a whole day's allowance,
   so spend per report is shown from the start.
2. **Features go live without an editor's approval.**
3. **No limit on outstanding changes,** by count or age.
4. **Dependency changes may go live,** through the slow lane in section 7: after the reviewer
   and the full suite pass.
5. **Host capacity:** not a concern for now. Memory and disk are still to be measured
   (section 16).

## 15. Build order

1. Groundwork in today's code: branch backup at every checkpoint, transcript capture per turn,
   site checks by commit on production, descriptive checkpoint messages.
2. Developer container, report filing, triage, instant rules, privacy scan, pull requests.
3. Canary workspaces, build handoff, compatibility rule, automatic return to the last good
   build, snapshots.
4. Draft moves in both directions, the improved UI address, publish handed to production.
5. Background checks, repair turns, reviewer, "what changed", off switches, pause, emails.
6. Maintainer review page, one-command update, the reports-only level for other installs.

## 16. Verified in the code

Checked against the code at the commit this plan was written on. Each item says what was found
and what it changes in the build order.

### Improved UI at its own address

Not free, but small. The web app is built for the root address only:

- `packages/web/vite.config.ts` sets no base path, and `packages/web/index.html` and the manifest
  use root addresses for icons and the manifest.
- `packages/web/src/lib/app-route.ts` writes links such as `/?session=…` and `/?view=admin`.
- `packages/control-plane/src/static.ts` serves one folder and falls back to its `index.html`.
- The service worker (`packages/control-plane/src/proxy/preview-proxy.ts`) only keeps files under
  `/assets/`, and its version covers only the one root `index.html`
  (`packages/control-plane/src/routes/health.ts`), so a new improved build would not raise the
  "update available" notice.

So the own-address design (section 3) stands, with this work in step 4:

- Build the improved UI with its base path set to the prefix, and make the links in
  `app-route.ts` and the icon and manifest addresses follow it.
- Give the control plane a second folder to serve under the prefix, with its own fallback page.
- In the service worker, keep files under the prefix's `/assets/` too, and make its version cover
  both `index.html` files so a new improved build raises the "update available" notice.

An alternative was considered and not taken: every screen lives at `/` with its state in the query
string, so the control plane could send a different `index.html` by side with no app changes. It
breaks the rule that a draft's link says which side it is on, and the app would have to reload
itself whenever someone opens a draft from the other side.

### Checking an exact commit on production

Not available as it stands. Checks run inside a draft's own process against its working files
(`packages/workspace-runner/src/routes/verify.ts`), and the shared sandbox borrows that draft's
installed packages (`syncVerifySandboxToTree` in `packages/workspace-runner/src/verify.ts`). The
pieces are there: the sandbox can check out any commit the mirror holds, and the mirror can fetch
any branch. **Step 1 of the build order uses the simple route:** production makes a short-lived
copy of the draft from the pushed branch (the same clone used for every draft), runs the existing
check there, and discards it. A check with no draft at all is a later refactor.

### A Pi conversation opened by an older build

Safe by default. The store refuses to open when its format is newer than the code
(`applySqliteMigrations` in `@earendil-works/chord`), so an older build cannot damage it. Halley
defines tools only, no Pi tasks or signals of its own, so the "task definition missing" cases in
the Pi docs do not arise from Halley's code. A run cut off mid-turn keeps its conversation and
continues on the next message. This matters only if Pi versions differ, which the developer is
barred from causing; the handoff note covers the rest.

### Mirror growth and pruning

A gap in today's code, to close in step 1. A draft's branch reaches the control plane's mirror
only at publish (`packages/control-plane/src/routes/publish.ts`), and nothing ever removes
`halley/*` branches from that mirror or packs it: deleting a draft removes its folder on the
workspace host only. The workspace host's own mirror is packed
(`packages/workspace-runner/src/supervisor/mirror.ts`); the control plane's is not. Each
checkpoint push adds only the changed files, so growth is slow, but it never stops. Step 1 adds:
remove a draft's branch from the mirror when the draft is deleted or its retention ends, and run
git's own housekeeping on the control plane's mirror on the existing maintenance pass.

### Memory and disk for the developer

Measured on a machine with 4 processors and 15 GB of memory, packages already downloaded:

| Step | Time | Peak memory |
| --- | --- | --- |
| Install | 5 s | 0.6 GB |
| Build | 24 s | 1.2 GB |
| Typecheck | 20 s | 1.2 GB |
| Unit tests (987 passed) | 45 s | 2.0 GB |

Browser tests (64 tests; memory here is what the whole machine used above idle):

| How they were run | Time | Peak memory | Result |
| --- | --- | --- | --- |
| As configured (up to 4 at once) | 2 min 15 s | 6.9 GB | 64 passed |
| One at a time | over 8 min | 1.5 GB | stopped by the suite's own 8-minute limit |

Disk: 0.5 GB for installed packages, 0.5 GB for the package store, under 10 MB of build output,
plus about 0.6 GB for the browser.

What this means for the developer:

- Without the browser tests it needs about 3 GB of memory, and a build and unit run takes a
  minute and a half. That fits "fix within minutes".
- With the browser tests at full speed it needs about 8 GB. On a small host, run them two at a
  time and raise the suite's time limit (`HALLEY_E2E_WATCHDOG_MS`); expect roughly 4 GB and 4 to 5
  minutes, to be measured on the real host.
- The browser tests are sensitive to load. In three runs under load, two had one or two tests
  time out and the third passed all 64. The developer should re-run a failed browser test once
  before treating it as a real failure, and the checks after go-live (section 4) are the place for
  the full suite, not the path before it.
- Two browsers are needed, not one: the tests drive one, and the screenshot feature starts its
  own, which must match the pinned Playwright version exactly (`packages/control-plane`
  pins 1.65.1). The image should install it with Playwright's own installer, as CI does.

### GitHub credential for installs that use a fork

Halley signs in to GitHub either as a GitHub App or with a token
(`packages/control-plane/src/config.ts`). For an install whose developer works in a fork:

- A GitHub App installed only on the fork cannot open a pull request on the main repository; it
  would have to be installed there as well.
- Fine-grained tokens are reported not to work for a pull request from a fork to a repository the
  token's owner does not own. This comes from user reports, not GitHub's documentation.
- A classic token with the `public_repo` scope works, and is the supported route for the optional
  "send upstream" setting.

Pull requests inside the fork itself, the default, need nothing new. Keeping a fork in step with
the main repository is one GitHub call ("sync fork") that Halley can make on the existing
maintenance pass; it only succeeds when the fork's main branch has no changes of its own, so
merged fixes should stay on their own branches until the admin updates.
