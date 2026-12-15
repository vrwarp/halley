# Self-improvement: how it is built

This is the implementation reference for the feature designed in
[`self-improvement-plan.md`](./self-improvement-plan.md). The plan says what and why; this file
says where the code is and which contracts the parts share. Keep it up to date when the code
changes.

Terms: **normal** = production workspaces. **improved** = the canary workspaces, running the
developer's latest build. **developer** = the agent that changes Halley's own code. **code
repository** = the repository holding Halley's source (not the church's site repository).

## Levels

`HALLEY_IMPROVEMENTS` selects how much is on:

| Value | Meaning |
|---|---|
| `off` (default) | Nothing is shown, no routes do anything, no extra processes start. |
| `reports` | People can file reports and admins read them. No developer, no canary. |
| `full` | Reports, developer, canary workspaces, improved version. |

Everything below must be inert when the level is `off`, so existing installs and tests are
unaffected.

## Configuration (control plane)

| Variable | Default | Meaning |
|---|---|---|
| `HALLEY_IMPROVEMENTS` | `off` | Level, above. |
| `HALLEY_CODE_REPO` | `vrwarp/halley` | Code repository the developer pushes to and opens PRs on (a fork for other installs). |
| `HALLEY_CODE_BASE_BRANCH` | `main` | Its base branch. |
| `HALLEY_CODE_UPSTREAM_REPO` | empty | Optional main repository a fix may also be offered to. |
| `HALLEY_DEV_LOCAL_CODE_REPO` | empty | Tests and local development: a local git repository used in place of GitHub for the code repository (same idea as `HALLEY_DEV_LOCAL_REPO`). |
| `HALLEY_DEPLOYED_COMMIT` | build SHA | Commit of the code repository that production runs. |
| `HALLEY_CANARY_WORKSPACE_HOST_URL` | empty | Remote canary workspaces host. Empty in local mode: the control plane starts a second local supervisor under `DATA_DIR/canary`. |
| `HALLEY_DEVELOPER_URL` | empty | Remote developer service. Empty in local mode: the control plane starts one under `DATA_DIR/developer`. |
| `HALLEY_BUILDS_DIR` | `DATA_DIR/builds` | Shared volume the developer writes builds to; read by the canary and by the control plane (static files only). |
| `HALLEY_DEVELOPER_MODEL` | `opencode-go/glm-5.3` | Model for the developer. This and the two below are defaults: an admin's choice in Halley (`PUT /settings` `developerModel`, `triageModel`, `reviewModel`) wins. |
| `HALLEY_DEVELOPER_TRIAGE_MODEL` | chat default | Model for triage. Empty in the parsed config (`developerTriageModel: ''`) means "use the chat model"; the developer wiring resolves it. |
| `HALLEY_DEVELOPER_REVIEW_MODEL` | escalation model | Model for the reviewer and for salvage. Empty (`developerReviewModel: ''`) means "use the escalation model". |
| `HALLEY_DEVELOPER_DAILY_CAP_USD` | `5` | Daily cap across all users; editable in the admin screen. |
| `HALLEY_DEVELOPER_RUN_E2E` | `false` | Whether background checks include the browser tests. |

All of these are parsed by `loadImprovementsConfig` in `packages/control-plane/src/config.ts`
(part of `loadConfig`), which also gives `improvementsLevel: 'off' | 'reports' | 'full'`. An
unknown level, a repository that is not `owner/name`, a URL that is not `http(s)`, a bad model
reference, a negative cap or an unreadable boolean stop the control plane at startup with a
`ConfigError`. `HALLEY_DEPLOYED_COMMIT` falls back to `HALLEY_BUILD_SHA`, then to empty.

## Data (control plane SQLite)

- `editor_sessions.side` and `users.side` (`normal` or `improved`, default `normal`; migration
  13). The side belongs to the draft; the user's side decides where new drafts start and which
  UI address they land on. Accessors: `getUserSide`, `setUserSide`, `resetAllUserSides`. The
  session and user DTOs carry an optional `side` that is only present when it is `improved`
  (absent means `normal`), so nothing changes for installs with the level `off`.
- The `improvement_*` tables are created by migration 14 (`improvements/schema.ts`); all access
  goes through `ImprovementsStore` (`improvements/store.ts`).
- `improvement_reports`: `id`, `number` (shown to people as "Report 12"), `kind`
  (`bug`/`feature`), `title`, `body`, `reporter_email`, `filed_by_email`, `on_behalf_of`,
  `inbound_email_id`, `session_id`, `attachments_json`, `status`, `triage_outcome`,
  `duplicate_of`, `spend_usd`, the open question (`question_stage` `triage`/`work`,
  `question_audience` `all`/`editors`, `question_asked_at`), `best_guess`, `progress_text`,
  `feedback` (`fixed`/`not_quite`), `hold_note_day`, `attachments_removed_at`, timestamps.
  - `status`: `filed`, `triage`, `question`, `queued`, `working`, `live`, `checking`, `ready`,
    `reworking`, `released`, `withdrawn`, `closed`, and `needs_maintainer` (the developer cannot
    fix it on a running install, or gave up; the admins were told and the report stays open for
    the maintainer). People are never shown the word `withdrawn`; the label reads "Taken back for
    now".
  - `triage_outcome`: `site_content`, `duplicate`, `cannot_reproduce`, `needs_control_plane`,
    `contradicts`, `ready`.
- `improvement_followers`: people who hear about a report besides its reporter (the reporters of
  duplicates joined to it).
- `improvement_messages`: the report's thread. `author` is `user:<email>`, `developer` or
  `system`; `kind` is `message`, `question`, `answer` or `status`; `audience` is `all` or
  `editors` (a choice between two contradicting requests is shown to editors only).
- `improvement_changes`: one per report that produced code. `branch`, `head_sha`, `summary`,
  `problem`, `files_json`, `changed_tests_json`, `stats_json`, `state` (`building`, `live`,
  `checking`, `ready`, `reworking`, `withdrawn`, `released`, and `blocked`: written, but it
  touches files a running install may not change, so it only exists as a pull request),
  `slow_lane`, `blocked_json`, `disabled_at`, `disabled_by`, `pr_number`, `pr_url`,
  `pr_node_id`, `pr_draft`, `pr_head_sha`, `pr_review_seen`, `upstream_pr_url`, `merge_sha`,
  `in_deployed`, `repair_attempts`, `checks_json`, `reviewer_json`, `live_at`.
- `improvement_builds`: combined builds the developer reported live. `id`, `commit_sha`,
  `changes_json`, `status` (`current`, `retired`, `rolled_back`, `failed`). Rows older than 30
  days that are not current are pruned.
- `improvement_jobs`: the queue. `type` (`triage`, `work`, `repair`, `rebuild`, `checks`),
  `report_id`, `change_id`, `status` (`queued`, `sent`, `done`, `failed`, `cancelled`),
  `payload_json`, `attempts`, `events_json` (the event types already applied, which is what
  makes a repeated event harmless), `missing_checks`. The queue is in the database so a
  restarted control plane continues where it was.
- `improvement_spend`: one row per developer or reviewer model call: `report_id`,
  `reporter_email`, `utc_date`, `purpose` (`developer`, `developer-review`), `provider`,
  `model`, `cost_usd` (list price), tokens. The daily cap is the sum for the UTC day. This is
  separate from people's own `daily_spend`: the developer never uses a person's allowance.
- `improvement_audit`: who did what (turned a change off or on, paused, changed settings,
  restarted the canary, restored a snapshot), and what Halley did by itself (emails sent or
  skipped, a change held back by the privacy scan, a change taken off).
- `improvement_invitations` (one per person and change: "what you asked for is ready, switch to
  the improved version?"), `improvement_user_state` (when a person last looked at the list of
  changes), `improvement_answer_tokens` (hashed one-use tokens of the emailed "answer this
  question" links, valid 30 days), `improvement_uploads` (screen captures; the files are in
  `DATA_DIR/improvements/uploads`, mode 0600).
- `transcript_captures`: the transcript at the end of each agent turn, last 5 per draft
  (`session_id`, `transcript_json` = the runner's `/internal/transcript` body verbatim,
  `captured_at`). Rows go when the draft's row is deleted. Accessors: `saveTranscriptCapture`
  (skips a transcript identical to the latest one), `getLatestTranscriptCapture`,
  `listTranscriptCaptures`.
- Settings (pause-until date, developer paused, daily cap, working hours, subscription share,
  how long a question waits and what happens then) live in the existing settings store under
  `improvements.*` keys, as do an admin's choice of the developer's three models
  (`improvements.developer_model`, `.triage_model`, `.review_model`; absent: the default), the
  "frozen" state of the improved version, the admin's
  switch (`improvements.switched_off`: since when and by whom, absent while on) and a few
  once-a-day/once-a-week markers (`improvements.flag.*`).
- `draft_handoffs` (migration 15): the handoff note a draft received when it left the improved
  side, and the earlier conversation where one could be read. `session_id` (the draft that
  received the note; rows go with it), `from_session_id`, `from_title`, `reason` (`move`,
  `canary_down`, `drill`, `switched_off`), `source` (`capture`, `export`, `salvage`, `git`), `note`,
  `transcript_json` (nullable), `head_sha` (nullable), `created_at`. Accessors:
  `saveDraftHandoff`, `getLatestDraftHandoff`, `listDraftHandoffsFrom`.
- Settings (pause-until date, developer paused, daily cap, working hours, subscription share)
  live in the existing settings store.

## Parts

### Control plane

- `improvements/` module: reports, queue, changes, builds, settings, privacy scan, pull
  requests on the code repository, emails, reconcile pass. Described under "Improvements
  module" below.
- `drivers/routing-driver.ts` (`RoutingWorkspaceDriver`): one `WorkspaceDriver` that sends each
  call to the normal or the canary `WorkspaceHostDriver` by `session.side` (read fresh from the
  database, so a moved draft is routed correctly). Built only at level `full`; otherwise the
  control plane uses its single driver exactly as before.
  - Host-wide calls (health, doctor, reconcile, warm pool, model broadcast, mirror notices) go to
    both hosts. The normal host's answer is the answer; the canary is waited for at most 3 s and
    can only add a doctor *warning* and `details.canary` (`ok`/`down`/`unknown`). Readiness
    (`getSupervisorReadiness`) is the normal host's alone.
  - `getCanaryReachability()` → `ok` or `down`, for the improvements status later.
  - `driverFor(side)` gives one host's driver (used by draft moves).
  - `holdSession(id)` / `releaseSession(id)`: while a draft is being moved, `ensureRunning` and
    `restart` for it are refused with `DraftMoveInProgressError`.
  - `backedUpBranchHead`, `pushBackedUpBranch`, `protectedPathsInCommit` and
    `describeBackedUpBranch` read or push the control plane's mirror and never contact a
    workspaces host.
  - Site checks for a commit, the repository scan, mirror housekeeping and backup removal always
    use the normal host. Copying a draft's files across hosts is refused (moves go through the
    backed-up branch).
  - Warm workspaces are taken from the asked side only (`reserveWarmWorkspace({ side })`).
  - The canary driver uses `HALLEY_CANARY_WORKSPACE_HOST_URL`, or starts a second local
    supervisor whose workspaces directory is `DATA_DIR/canary`, on its own free port. Its entry
    script is `ControlPlaneDeps.canarySupervisorEntry`, by default the canary launcher
    (`packages/workspace-runner/dist/canary-launcher.js`), started with `HALLEY_BUILDS_DIR`.
  - With two hosts each `WorkspaceHostDriver` is given its `side` and only reconciles its own
    drafts.
- New drafts start on the creating user's side when the level is `full`, the user's side is
  `improved` and the canary is reachable; in every other case on `normal`
  (`resolveNewDraftSide` in `session-factory.ts`). A branched-off draft stays on its source's
  side. Revert drafts and optimize drafts always start on `normal`.
- `drivers/control-plane-mirror.ts` (`ControlPlaneMirror`): the site repository's bare mirror,
  shared by both host drivers. Its `MirrorGate` lets git housekeeping run only while no push,
  fetch or internal git request is using the mirror.

General hardening that applies at every level (it does not depend on `HALLEY_IMPROVEMENTS`):

- **Branch backup** (`session-safety.ts`, `SessionSafetyService.noteCheckpoint`): the runner
  already notifies `/internal/session/diverged` after every checkpoint; that now also schedules
  `driver.backupSessionBranch(session)`, which has the draft's host push the branch to the
  control plane's mirror. Debounced 2 s per draft, one run at a time per draft, never on the
  request path, failures logged and retried at the next checkpoint. A backup does not talk to
  GitHub at all (the mirror is created if missing, never refreshed for a push into it):
  `pushSessionBranch` (publish) is now "push to mirror" + `ControlPlaneMirror.pushBranchToOrigin`,
  and publish pushes the verified commit itself. A backup is skipped while a publish is in
  flight. Checkpoints the control plane itself asks for (restore, exclude paths) are backed up
  with the next runner-notified checkpoint.
- **Transcript capture** (`SessionSafetyService.noteTurnEnded`): the runner posts
  `/internal/session/turn-ended` (workspace token) when its agent goes from busy to idle; the
  control plane then fetches `/internal/transcript` and stores it in `transcript_captures`.
- **Checks for an exact commit** (`verify-commit.ts`, `verifyCommitOnNormal(driver, session, sha)`):
  makes sure the commit is the draft branch's head in the mirror (`backupSessionBranch` with
  `sha`), then calls `driver.verifyCommit`, which is the supervisor's
  `POST /api/verify-commit { branch, sha }` on the normal host
  (`packages/workspace-runner/src/supervisor/verify-commit.ts`): a throwaway clone under
  `<workspaces dir>/verify-commit/` at that commit, packages through the nm-cache, the same
  checks as `/internal/verify` under the build lock, result `{ allPassed, results, headSha }`,
  and the clone is always removed (leftovers are swept at supervisor start). Publish of an
  improved draft calls it (see "Publish hand-off").
- **Mirror housekeeping**: a draft's branch is removed from the mirror when the draft is deleted
  or its workspace is reaped (`removeSessionBranchBackup`); the reaper's maintenance pass runs
  `git maintenance run --auto` (falling back to `git gc --auto`) on the mirror about hourly,
  skipped while a publish is in flight or the mirror is in use.
- **Checkpoint messages**: an agent turn's checkpoint is named after what it changed
  (`describeCheckpointChanges` in `checkpoints-and-git.ts`: `Update page /about and 2 files`,
  at most 72 characters, deterministic) instead of a fixed text. The `halley-checkpoint: `
  prefix is unchanged.
- A second bare mirror for the code repository, served at `/git/code.git`. The developer may
  fetch anything and push only `refs/heads/halley-fix/*` and `refs/heads/halley-build/*`.
- `/next/` serves the web bundle of the current build from `HALLEY_BUILDS_DIR`. This is static
  file serving only; no code from a build ever runs in the control plane. See "The improved UI
  at `/next/`".

### Draft moves (`moves.ts`, `routes/moves.ts`)

Only at level `full` (both routes answer `404` otherwise). A draft may be moved by its owner
(also its original owner after a takeover) and by any editor, staff editor or admin
(`canMoveSession`); not by another contributor. Browse & Ask chats, published drafts and drafts
that are being published are refused, and so is a draft whose agent is in the middle of a turn.

- `POST /api/sessions/:id/move` `{ "to": "improved" | "normal" }` → `200 { session }` (the
  draft's DTO after the move). Errors are `{ error, canContinueOnNormal? }` with a plain-language
  `error`: `400` bad request or a Browse & Ask chat, `403`, `404`, `409` (already there, being
  published, agent busy, already being moved), `502` (the move failed and was undone), `503`
  (the improved side cannot be reached; `canContinueOnNormal: true` for an improved draft).
- `POST /api/sessions/:id/continue-on-normal` (no body) → `201 { session, continuedFrom }` where
  `session` is the new draft and `continuedFrom` the improved draft's id.

**To improved** (`DraftMoveService.moveToImproved`): the whole conversation travels.

1. Checkpoint pending edits, back the branch up, stop the draft on the normal host. The routing
   driver holds the draft for the whole move.
2. The control plane streams `GET /api/sessions/:id/export` of the normal supervisor into
   `POST /api/sessions/:id/import?headSha=<sha>&replace=1` of the canary supervisor. The export
   is one tar of `workspace/` and `state/` (git repository with all checkpoints, uploads, page
   requests and the Pi conversation store, whose write-ahead log is folded in first), without
   `node_modules`, `nm-mode.json` and git-ignored build output. Its HEAD is in the
   `x-halley-head-sha` response header and in an `export-complete` marker that is the last entry
   of the tar, so a truncated stream is never accepted. The import unpacks beside the sessions
   directory, checks the marker, that HEAD is the announced commit and its tree can be read,
   and `PRAGMA quick_check` on the store, and only then renames it into place; it answers
   `{ ok, headSha, conversationStore: 'ok' | 'missing' }`. Packages are installed by the next
   start of the draft, as for any draft.
3. If the imported HEAD equals the exported one, one `transitionSession` (epoch checked and
   bumped) sets `side = 'improved'`, `status = 'sleeping'` and clears the runner address.
4. Only after that the workspace on the normal host is removed (`DELETE /api/sessions/:id`), and
   the draft is started on the canary.

If anything fails before step 3, whatever reached the canary is removed, the draft stays on
`normal` exactly as it was and is started again there, and the person gets
"Your draft could not be moved and stays on the normal version, unchanged."

**Back to normal** (`moveToNormal`, needs the canary to be reachable): only the files travel.
The draft keeps its id, title, owner, branch and address. Its branch is backed up from the
canary, a handoff note is written, the normal supervisor creates the workspace with
`POST /api/sessions/:id/create-from-branch` `{ branch, sha, workingBranch, baseBranch,
handoffNote?, replace? }` → `{ ok, headSha }` (a clone of the branch from the control plane's
mirror at exactly `sha`, the note stored as `state/handoff-context.txt`, which the agent runtime
reads at its first start), the side is flipped in one transition together with the
`draft_handoffs` row, and then the canary's workspace is removed. The conversation starts new
from the note; the old thread is served as `priorThread` of `GET /api/sessions/:id/transcript`
(with `handoff: { reason, source }`). On failure the draft stays on `improved`.

**Continue on normal** (`continueOnNormal`): works while the canary cannot be reached at all,
and never changes the improved draft. It creates a **new** draft: kind `continuation`,
`parent_session_id` = the improved draft, same owner and title, its own branch
`halley/<slug>-<6 chars>` created at the head of the improved draft's backed-up branch in the
mirror, the handoff note and a `draft_handoffs` row. When the canary still answers the backup is
refreshed first (at most 20 s). A draft with changes but no backup is refused with `409`.

**Handoff note** (`move-handoff.ts`, `resolveHandoffNote`): written from the first source that
works; the source is recorded in `draft_handoffs.source`.

1. `capture`: the newest readable row of `transcript_captures`.
2. `export`: the runner's `/internal/transcript`, read-only (skipped when the canary is down).
3. `salvage`: when only damaged captures exist, one call to the escalation model
   (`handoff-salvage.ts`) reconstructs a summary from at most 24 000 characters of fragments. At
   most $0.25, not made without an API key or when the owner's daily cap is reached, recorded as
   spend of the draft's owner with purpose `handoff`. The note says that it was reconstructed
   and may be imprecise.
4. `git`: checkpoint messages and changed files of the backed-up branch.

**Move drill** (`runMoveDrill(ctx)` in `routes/moves.ts`, also `createControlPlane(...).runMoveDrill()`;
`DraftMoveService.runMoveDrill()`): for the orchestrator to run after a build goes live. Returns
`{ ok, steps: [{ name, ok, detail }] }` and never rejects. Steps: `hosts`, `create` (a scratch
draft from the base branch, of kind `browse`, owned by the system user
`move-drill@halley.invalid`, so no person sees it), `move to improved` (HEAD equal, conversation
store arrived), `open on improved` (the build's agent runtime opens the store), `move back`
(files at the same HEAD, a handoff note written), `clean up` (both workspaces, the mirror
branch, the row and the system user are removed whatever happened). `hosts` gives the improved
host up to 20 seconds to answer: the drill starts moments after that host was restarted with the
new build, and a health check that failed during the restart is remembered for a few seconds.

### Publish hand-off (`routes/publish.ts`)

The canary never decides a publish. For a draft whose side is `improved`
(`PublishService.publishesFromNormal`):

1. Checkpoint, excluded paths and the sync with the base branch happen in the draft's workspace
   as for any draft.
2. The draft's HEAD is handed to `verifyCommitOnNormal(driver, session, sha)`: the canary pushes
   the commit to the control plane's mirror and the normal host checks exactly that commit. The
   draft's own runner is not asked to run checks (`/internal/verify` on the canary is advisory:
   it serves the agent and the "check" button, never a publish). A failed check fails the
   publish with the same payload as today, so the errors go back to the draft's agent.
3. The `.github/**` gate reads the mirror (`protectedPathsInCommit`), not the canary.
4. The push to GitHub comes from the mirror (`pushBackedUpBranch`), and is refused unless the
   mirror still holds exactly the checked commit. PR, CI, merge and deploy tracking continue from
   the control plane as for any draft.

If the canary stops answering after step 2, the publish goes on: nothing later needs it. The
archive then takes the conversation from the latest transcript capture. If it stops answering
before, the publish fails with the usual "lost connection" message and can be retried. Normal
drafts are published exactly as before. Reviewing and proposing work through the routing driver
unchanged; a contributor's "checks passed" mark (`proposal_verified_sha`) for an improved draft
comes from the canary and is advisory, because the publish itself checks on normal.

### The improved UI at `/next/` (`next-static.ts`)

- `GET /next/*` serves `<HALLEY_BUILDS_DIR>/<path from current.json>/packages/web/dist`.
  `current.json` is re-read when its `stat` changes, so a new build is served without a restart.
  The build path must stay inside the builds directory and requests cannot leave the bundle
  (encoded dot segments, backslashes, NUL and links pointing outside are refused with `404`).
  `assets/` is immutable for a year, icons a day, everything else `no-cache`. A missing asset is
  a `404`, any other address is the bundle's `index.html`. `manifest.webmanifest` is rewritten
  so `id`, `start_url`, `scope` and icon addresses are under `/next/`.
- No build, an unreadable `current.json`, or a level other than `full`: every `/next` address
  redirects to the same address under `/`.
- The bundle follows what the improved version runs. `canary-state.json` is read the same way:
  when the launcher has marked the build of `current.json` as failed, the bundle of the build it
  is running instead is served (found through that build's `halley-build.json`), and none at all
  when it is back on `image`. Otherwise a rejected build would leave people with its user
  interface in front of the supervisor of the build before it.
- `/next` is not in the preview proxy's reserved paths on purpose: a previewed site may have its
  own `/next/` pages. Requests whose Referer is a preview go to the preview as before; in the
  Service Worker the preview rewrite runs before the `/next/assets/` cache.
- **Landing.** The side belongs to the draft. For a document request with `?session=<id>` of a
  draft the person may see, `/` redirects to `/next/` when the draft is `improved` and `/next/`
  redirects to `/` when it is `normal`. Without a draft, the person's own side decides: `/`
  redirects an `improved` person to `/next/` (only when a build exists and the canary answers
  within 1.5 s), and `/next/` redirects a `normal` or signed-out person to `/`.
- **Web bundle.** `packages/web` builds for a base address (`HALLEY_WEB_BASE=/next/`, Vite's
  `base`). App addresses come from `lib/app-route.ts` (`APP_BASE`, `createAppUrls(base)`), and
  Vite puts the manifest and icon links of `index.html` under the base itself. `/api`, `/ws`, `/p` and the Service
  Worker stay at the root of the origin for both bundles. Opening a draft of the other side from
  inside the app is a full page load to that side's address (`otherSideEditorUrl`, used in
  `App.tsx`).
- **Service Worker.** One worker at `/halley-preview-sw.js` with scope `/` serves both bundles.
  Its version hashes the worker source, the root `index.html` and the improved bundle's
  `index.html` (`renderHalleyServiceWorker(indexHtml, nextIndexHtml)`), so a new build rolls the
  cache. It caches `/next/assets/`, treats `/next/` icons and manifest like the root ones, and
  answers an offline navigation under `/next/` with `/next/offline.html` (precached best
  effort; the root offline page otherwise).

### Improvements module (`packages/control-plane/src/improvements/`)

Built by `ImprovementsService` (`service.ts`) when the level is not `off`; `createControlPlane`
returns it as `improvements` (null at `off`) and puts it on the context. At `off` nothing is
constructed, no timer runs, no directory is created and every `/api/improvements` path answers
`404`. At `reports` only filing and reading reports work. `start()` (called by the process
entry, level `full` only) prepares the code mirror, starts the local developer when
`HALLEY_DEVELOPER_URL` is empty, and starts a one-minute tick. Test seams are in
`ControlPlaneDeps.improvements` (`developer`, `codeHost`, `reviewer`).

- **Queue** (`orchestrator.ts`, `ImprovementsOrchestrator`). The control plane owns the queue
  and gives the developer one job at a time. Order: rebuilds, repairs, checks, triage, then work
  on problems before work on features; a job in progress is never interrupted. Nothing is sent
  while an admin has switched improvements off, the developer is paused, improvements are paused until a date, or the daily cap is
  reached. Outside the working hours triage and rebuilds still run; work, repairs and checks
  wait. Every state change runs one at a time (`serial`); pull requests, the reviewer and
  emails run in the background and re-enter to record their result.
- **The switch** (`service.ts` `switchOff`/`switchOn`, `POST /switch`). One admin control for
  everything at level *full*. Off: the queue's gate is closed (a job in progress finishes),
  every person's side is reset to `normal`, announcements of new changes are held (the same
  `uninvited` list a failed move drill uses) and `GET /status` carries no invitation. Every
  draft still on the improved side (not Browse & Ask, not published or merged) is moved back
  with `moveToNormal(…, 'switched_off')`; the first pass starts at once in the background and
  the one-minute tick repeats it while the switch is off, so a draft that is busy now
  (`MoveError`) is tried again. `POST /side` to `improved`, accepting an invitation and
  `POST /api/sessions/:id/move` to `improved` answer `409`; the move drill is not refused, so
  it keeps checking the route. Reports can still be filed. On again: the held announcements
  are sent unless a failed drill holds them, the queue resumes, and nobody's side changes.
  Pauses set separately stay as they are. Both directions are in the audit log
  (`switch.off`, `switch.on`).
- **Events** (`handleEvent`). Idempotent: an event of a finished job, or one the job already
  had (other than `progress` and `question`), changes nothing. `400` for a malformed event,
  `404` for a job this control plane never queued.
  - `triage_result`: `ready` queues the work; `duplicate` closes the report, makes its people
    followers of the other one and invites them if that change is live; `cannot_reproduce` asks
    the reporter; `site_content` closes with directions to the site's own assistant;
    `needs_control_plane` sets `needs_maintainer` and emails the admins; `contradicts` asks the
    editors to choose (that question never times out).
  - `question`: the report waits, and the reporter and followers are emailed a link
    (`<public URL>/?improvementAnswer=<token>`) that answers it once without signing in. An
    answer in the thread or by link sends the job again. After the question timeout (7 days by
    default) the developer goes ahead on its best guess, which the report, the list of changes
    and the pull request say; or the report is closed, if the setting says so.
  - `change_built`: the change is stored and the pull request published (below). With
    `blocked` the change gets the state `blocked`, the report `needs_maintainer`, and the pull
    request is still opened for the maintainer.
  - `build_live` means the developer handed a build over, not yet that anyone runs it. The
    control plane then watches `canary-state.json` (`CanaryControl.buildState`, every 500 ms,
    for at most three minutes):
    - *taken*: the launcher runs the build and has declared it the last good one (healthy for
      the settle period). Only now do the changes in the build go `live`. The
      change the job was about then gets a `checks` job and the reviewer, and the move drill runs
      (`runMoveDrill`: a scratch draft moved to the improved version and back). The thread
      says "this is now live", and the people who asked are invited and emailed "ready to
      try" (no link), only when the drill has passed (audit row `drill.passed`): nobody is invited to a build that
      drafts cannot be moved to. A failed drill (`drill.failed`) keeps the invitations back
      (flag `invitations_held`; `GET /status` and the overview say so with `invitationsHeld`),
      emails the admins once per build ("A test move to the improved version did not work")
      and leaves the build running for the people who are already there. The next build whose
      drill passes sends the invitations that were kept back.
    - *refused*: the launcher marked the build failed and returned to an earlier one. Nothing
      goes live, nobody is invited, the build row becomes `rolled_back`, the audit log gets
      `canary.build_rejected`. Who is to blame is everything in the build that the improved
      version has not kept running before (flag `good_build_changes` lists what the last
      build it kept contained). One such change: it gets a `repair` (reason `checks`) saying
      that the supervisor did not stay up with it, and it is kept out of builds until the
      developer has changed it (flag `held_changes`). Several: nobody is blamed yet. All of
      them are kept out, and one `rebuild` per change (`BisectPlan` in the job's payload,
      audit `canary.bisect_started`) adds them back one at a time on top of what runs. A
      change whose own build is taken goes live; one whose build is refused goes back to the
      developer as above; `canary.bisect_done` says how it ended. A `rebuild` without a plan
      whose build is refused is searched the same way. Two repairs that end with a refused
      build take the change off like any other.
    - no answer in three minutes: logged, and treated as taken (without the drill; the
      invitations go out at once).
    With no canary to watch (a custom driver, as in unit tests) a reported build counts as taken.
  - `build_frozen`: recorded once, the admins are emailed once, the report waits. At start-up
    after production was updated a rebuild is queued, and the next `build_live` clears it.
  - `checks_result` and the reviewer's verdict are weighed for the change's current commit:
    either one failing asks for a `repair` (the change stays on meanwhile). After two repairs
    that did not help the change is taken off: its people are emailed first, with the reason,
    then the admins. Both passing on a live change makes it `ready` and marks the pull request
    ready for review.
  - `job_failed`: with `conflict`, the newest of the clashing changes gets a `repair`
    (`reason: conflict`); otherwise the job is sent once more, then given up on
    (`needs_maintainer` for triage and work; a change whose repair cannot be made is taken off).
  - Slow lane (`slowLane: true`): nothing of the change is live before both its checks and the
    reviewer passed. The developer's `work` or `repair` job runs the full checks and ends
    without a build; the reviewer starts at `change_built`. When both passed for the change's
    current commit, that commit is stored as `improvement_changes.verified_sha` and a `rebuild`
    is queued; `enabledBranches` lists a slow-lane change only with its `verified_sha`, as
    `sha`, and the developer merges exactly that commit. A later commit of the same change
    (a repair) that is still being checked therefore does not replace the checked one in a
    build. Either one failing asks for a repair, as in the fast lane, and nothing was built.
- **Restart recovery** (`recover`, every tick). A job the developer twice says it is not running
  was lost: it is sent again, and given up on after the second loss. The events of a job whose
  hand-over answer was lost are accepted.
- **People**: `postMessage` (a message, or the answer to an open question), `feedback` ("not
  quite" sends the change back as a `repair` with reason `maintainer`), `closeReport`,
  `setChangeEnabled` (logged with the person's name, told in the thread, then a rebuild),
  `requestRework`.
- **Developer process** (`developer.ts`). `HttpDeveloperClient` speaks the contract below and
  shakes hands again after a `401`. `LocalDeveloperProcess` starts
  `packages/developer/dist/index.js` on a free loopback port with `DATA_DIR/developer`,
  `HALLEY_BUILDS_DIR`, the control plane's URL and the developer token, starts it again the next time
  it is needed after it exited (not more often than every ten seconds), and stops it with the
  control plane. If `packages/developer/dist` is not built, jobs stay queued.
- **Code mirror** (`code-mirror.ts`, `git-http.ts`). A second bare mirror under
  `DATA_DIR/code-mirror/repo.git`, served at `/git/code.git` to the developer token only. Its
  pre-receive hook accepts `refs/heads/halley-fix/*` and `refs/heads/halley-build/*` and nothing
  else. It is refreshed from GitHub before work is handed out and every five minutes, and the
  developer's branches survive a refresh. Only `pushBranchToGitHub` sends anything onward, and
  only a developer branch at an exact commit. With `HALLEY_DEV_LOCAL_CODE_REPO` nothing goes to
  GitHub.
- **Model proxy** (`proxy/llm-proxy.ts`, `DeveloperProxyAccess`). A request with the developer
  token and `x-halley-purpose: developer` is the developer's: it touches no draft and no
  person's allowance. It may only name the developer's own models (`models` of the job: triage,
  developer, review) and never a free OpenCode Go model. Its cost is written to
  `improvement_spend` with the report from `x-halley-report-id`. When today's sum has reached
  the cap the proxy answers `429` with `error.code: developer_cap_reached` and
  `x-should-retry: false`, and the admins are emailed once that day. The developer token
  without that purpose, and the purpose with any other token, are ordinary requests (the
  first is refused, the second is billed to the draft's owner).
  - **Subscription share.** The proxy has no figure for how much of the OpenCode Go
    subscription's rolling windows is used, so the share is applied to the developer's own
    spending: with a share of 0.4, at most 40% of the daily cap may go to `opencode-go` models
    in a day. Default 1 (no extra limit). The plan's "reserve a share of each window" is not
    built.
- **Reviewer** (`reviewer.ts`). One model call from the control plane itself
  (`HALLEY_DEVELOPER_REVIEW_MODEL`, default the escalation model), with a fixed prompt and no
  tools: the request, the developer's summary and the diff, answered as
  `{ ok, concerns }`. Its cost counts toward the daily cap, but the cap does not stop it (a
  change that is already live should still be judged). If the model cannot be reached or its
  answer cannot be read, the verdict is "could not run", which does not hold the change back
  and is said in the pull request.
- **Privacy scan** (`privacy-scan.ts`, pure). Compares what would be sent (the lines the diff
  adds, the summary, the pull request text) with the report, the user's messages in its thread
  and the draft's latest stored transcript: any run of five words that also occurs in those and
  holds at least three words that are not everyday English is a finding, as are the email
  addresses of the people involved or found in those texts, and their full names (two words or
  more; a single first name is too often an ordinary word). On a finding nothing is pushed, the
  audit log says so, and the developer gets a `repair` asking for invented test data.
- **Pull requests** (`pull-requests.ts`, `code-github.ts`). After a clean scan the branch is
  pushed and a draft pull request opened on `HALLEY_CODE_REPO` (found again by its head branch,
  so a second publish updates the same one). The text is rewritten when checks, the reviewer or
  the live state change, and scanned again each time. Template, in this order: existing tests
  modified or deleted; the problem; what changed; files; test evidence; the reviewer's
  concerns; whether it is live on the improved version. "Fails without, passes with" comes from
  the two evidence steps of the developer's checks (see "Test evidence" under "Developer"); when
  a change adds no test, or the install has no `testFiles` command, the text says it was not
  recorded.
  - `offerUpstream` (admins, `HALLEY_CODE_UPSTREAM_REPO`): one change, scanned again, opened as
    a pull request on the main repository from `owner:branch`.
  - `syncFork` (hourly, only with an upstream and GitHub): GitHub's `merge-upstream` on the
    base branch. A fork that has diverged is logged, not repaired.
  - `reconcile` (every five minutes, from the reaper's maintenance pass): a merged pull request
    makes the change `released` (it stays in the combined build until `HALLEY_DEPLOYED_COMMIT`
    contains it); a closed one takes the change off; a new "changes requested" review becomes a
    `repair` with the maintainer's text. One unreadable pull request does not stop the pass.
- **Emails** (`emails.ts`), through the outbound mail of the email feature. Admins: a new
  report (level `reports`), the improved version frozen, the improved version unreachable
  (three ticks in a row, once per outage), a change taken off, the cap reached (once a day),
  a report that needs the maintainer, a weekly digest of what is live and not merged. People:
  "ready to try", a question with the answer link, and "this change is being taken back"
  before it is. No report text is quoted to admins. With no outbound mail set up, nothing is
  sent and the audit log gets an `email.skipped` row.
- **Canary** (`canary.ts`). State is read from `canary-state.json`; restart and rollback are
  written to `canary-control.json` for the launcher. Snapshots are listed and restored through
  the canary supervisor (`GET /api/snapshots`, `POST /api/snapshots/restore`,
  `workspace-runner/src/supervisor/snapshots.ts`): the draft is stopped, the store in place is
  kept beside it as `pi.sqlite.before-restore-<time>`, and the snapshot's store is copied in.
- **Clean-up** (hourly): screen captures of reports closed for 90 days, uploads never attached
  to a report after a day, rows of old builds and finished jobs after 30 days, expired answer
  links, and `git gc --auto` on the code mirror.
- **Screen captures** are stored once on this Halley and shown to those who may see the report.
  A `work` or `repair` job names up to four of them in `attachments`; the developer fetches each
  with its token from `GET /internal/developer/attachments/:id` (only uploads attached to a
  report are served, at most 5 MB) and shows them to its model with the request. A model that
  does not take images gets a line saying a capture exists. Triage and checks get that line only.
  The capture never goes into the repository or the pull request.

### Developer (`packages/developer`)

A service with no secrets. It keeps a clone of the code repository (from `/git/code.git`), runs
one job at a time, and talks to models only through the control plane's model proxy with the
spend purpose `developer`.

Job types: `triage`, `work`, `repair`, `rebuild`, `checks`.

Work on a report:

1. Branch `halley-fix/<number>-<slug>` from the code base branch, in its own worktree.
2. The agent (Pi harness) edits, runs focused tests, commits.
3. **Instant rules** on the diff against the base branch. Blocked paths:
   `packages/control-plane/`, `packages/developer/`, `.github/`, `docs/self-improvement*.md`
   and any change to the `@earendil-works/*` versions. A blocked change is not built; the
   report gets triage outcome `needs_control_plane` (or a plain explanation) and a PR may still
   be opened for the maintainer.
4. **Slow lane** if the diff touches a `package.json`, `pnpm-lock.yaml`, or modifies or deletes
   an existing test: checks and reviewer run before go-live. Otherwise go live first.
5. **Combined build**: base branch head merged with every enabled outstanding change branch,
   on `halley-build/<id>`. Install, build (web with base `/next/`), then a smoke test: start the
   supervisor from the build on a spare port and require a healthy handshake.
6. **Compatibility rule**: if anything between `HALLEY_DEPLOYED_COMMIT` and the base head
   touches `packages/control-plane/src`, changes `WORKSPACE_HOST_PROTOCOL_VERSION` or
   `RUNNER_PROTOCOL_VERSION`, or changes Pi versions, no build is handed over. The canary stays
   on its current build and the status is `frozen`.
7. Hand over: write the build to `HALLEY_BUILDS_DIR/<id>/` and update
   `HALLEY_BUILDS_DIR/current.json` atomically.
8. Push the fix branch to `/git/code.git` and report to the control plane.

Details of the implementation:

- **Order.** The fix branch is pushed and `change_built` is sent as soon as the agent's commit
  passes the instant rules, before the combined build, so the maintainer's PR does not wait for
  a build. A blocked change is pushed and reported (`change_built.blocked`) and nothing more
  happens. In the slow lane the checks run, `checks_result` is sent and the job ends without a
  build either way: the control plane asks for the build with a `rebuild` once the reviewer has
  passed the change too.
- **Pinned commits.** An entry of `enabledBranches` with `sha` is merged at that commit, not at
  the branch head; a commit that is not in the code repository fails the build.
- **Test evidence** (`evidence.ts`). After the ordinary checks, a job that ran them (`checks`,
  and `work`/`repair` in the slow lane) looks at the test files the change adds or modifies. If
  there are any and a `testFiles` command exists, it runs them twice: in a throwaway worktree of
  the change with every non-test file put back to the base branch (step
  `new tests fail without the change`, which is "ok" when the run fails), and on the change
  itself (step `new tests pass with the change`). Only the second decides `passed`; the first is
  advisory, since a test that also passes without the change is weak evidence but not a broken
  change, and the pull request says "NOT as expected" for it. Both names are constants of
  `@halley/developer` and the pull request template finds them by name.
- **Branch name.** `<slug>` is the report kind (`halley-fix/12-bug`), never text from the report,
  so nothing a member wrote ends up in a branch name. The commit message is
  `<subject> (Report N)` with a `Report N` body line.
- **Slow lane** also covers `pnpm-workspace.yaml` and `.npmrc`. A test path is anything under
  `test/`, `tests/`, `__tests__/` or `e2e/`, or named `*.test.*` / `*.spec.*`. Adding a new
  test file is the fast lane.
- **Builds directory.** A build is made in `HALLEY_BUILDS_DIR/.work/<id>` (a git worktree),
  renamed to `HALLEY_BUILDS_DIR/<id>`, smoke-tested from that final location, and only then is
  `current.json` replaced (write to a temporary file, rename). `current.json.path` is relative
  to the builds directory, since the developer, the canary and the control plane each mount it
  at their own path. Every build holds `halley-build.json`, a copy of its `current.json` entry.
  The supervisor entry is `<build>/packages/workspace-runner/dist/supervisor.js` and the web
  bundle is `<build>/packages/web/dist`, built with `HALLEY_WEB_BASE=/next/`
  (`packages/web/vite.config.ts` reads it). Build ids look like `20261209T105927Z-1a2b3c4d`.
  The newest three builds are kept, plus the current one and whatever `canary-state.json`
  names as running or good. `.work/` is emptied at start-up.
- **Build branch.** `halley-build/<id>` is pushed after the hand-over; a failed push of it is
  logged and does not undo the build.
- **Merge conflicts.** If a change branch does not merge, the job fails with
  `job_failed.conflict.reports` naming the report numbers involved, and no build is handed
  over.
- **Compatibility.** An empty or unknown `deployedCommit` counts as incompatible (`frozen`):
  the developer cannot prove the canary would match the control plane.
- **Commands.** Install is `pnpm install --offline --frozen-lockfile`; then `pnpm build`,
  `pnpm typecheck`, `pnpm test`, and `pnpm test:e2e` only when `HALLEY_DEVELOPER_RUN_E2E=1`
  (one retry). `testFiles` (default `pnpm exec vitest run`, the test files appended) is the
  evidence run. They run with a short allowlisted environment (`PATH`, `HOME`, locale, proxy
  settings, `CI=1`), never with the developer token. `HALLEY_DEVELOPER_COMMANDS_FILE` may name a
  JSON file that replaces any of them (used by the tests and by unusual installs).
- **Package store.** An offline install only works against the store that holds the packages.
  A worktree under `DATA_DIR` is usually on another filesystem than the checkout the service
  was installed from, and pnpm then picks a new, empty store on that filesystem, so every
  install failed with `ERR_PNPM_NO_OFFLINE_TARBALL`. The service therefore resolves the store
  once at start-up (`HALLEY_DEVELOPER_PNPM_STORE`; else, unless the environment already sets
  `npm_config_store_dir`, what `pnpm store path` answers from the service's own directory,
  which is the store its packages were installed from) and passes it to every command as
  `npm_config_store_dir`.
- **Lifetime.** Started by the control plane (`HALLEY_EXIT_WITH_PARENT=1`), the service exits
  when its parent does, and the control plane waits for it when it shuts down, so no developer
  process is left behind.
- **Agent.** One durable Pi conversation per report at
  `DATA_DIR/conversations/<reportId>/pi.sqlite`, so a repair continues the earlier work. Tools:
  read, write, edit, bash, list_files, grep, all confined to the fix worktree. A guard refuses
  shell commands that reach the network, push, install from a registry or leave the worktree.
  It is a guard rail against mistakes, not a sandbox: the container's network and mounts are
  the real boundary.
- **One job at a time, crash-safe.** The running job is recorded in
  `DATA_DIR/current-job.json`. On start-up an unfinished job is reported as `job_failed`, its
  worktree locks are cleared and `.work/` is removed; `current.json` is never left half
  written. Cancelling kills the job's whole process group and sends
  `job_failed { cancelled: true }`.
- **Events** are sent in order with retries and back-off. They are held in memory only: if the
  developer restarts while the control plane is unreachable, undelivered events are lost and
  the control plane sees the job as failed at the next start.

Environment of the developer service:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `4100` | Port of the job API |
| `HALLEY_DEVELOPER_BIND_HOST` | `0.0.0.0` | Address to listen on |
| `DATA_DIR` | `/data/developer` | Clone, worktrees, conversations, job state |
| `HALLEY_BUILDS_DIR` | `DATA_DIR/builds` | Builds volume shared with canary and control plane |
| `HALLEY_CONTROL_PLANE_URL` | required | Internal address of the control plane |
| `HALLEY_DEVELOPER_TOKEN` | none | Bearer token; if absent it is adopted from `POST /handshake` |
| `HALLEY_CODE_GIT_URL` | `<control plane>/git/code.git` | Code repository |
| `HALLEY_CODE_BASE_BRANCH` | `main` | Base branch |
| `HALLEY_DEPLOYED_COMMIT` | `HALLEY_BUILD_SHA` | Fallback when a job carries no `deployedCommit` |
| `HALLEY_DEVELOPER_RUN_E2E` | off | `1` adds the end-to-end suite to the checks |
| `HALLEY_DEVELOPER_COMMANDS_FILE` | none | JSON file overriding install, build and check commands |
| `HALLEY_DEVELOPER_PNPM_STORE` | found at start-up | pnpm store the offline installs use |
| `HALLEY_EXIT_WITH_PARENT` | off | `1`: exit when the parent process is gone (set by the control plane for its local developer) |

### Canary launcher (`packages/workspace-runner/src/canary-launcher.ts`)

Entry point of the canary workspaces container (and of the local canary). Reads
`current.json`, starts the supervisor from that build, and health-checks it. If it does not
become healthy it returns to the last good build, then to the image's own code. It records what
it is running in `HALLEY_BUILDS_DIR/canary-state.json`.

`current.json`: `{ "buildId", "commit", "path", "changes": [ids], "createdAt" }`.
`canary-state.json`: `{ "running": buildId | "image", "lastGood": buildId | null,
"failed": [buildIds], "since" }`, plus `phase` (`starting`, `healthy`, `stopped`),
`goodHistory` (builds that served well, newest first) and `controlNonce` (below).

Details of the implementation:

- **Start.** `pnpm --filter @halley/workspace-runner start:canary`, or
  `node dist/canary-launcher.js`. The image's own supervisor is `dist/supervisor.js` next to it.
- **Switching.** The launcher polls `current.json`. On a new build id it stops the running
  supervisor (SIGTERM, then SIGKILL after a grace period; the whole process group), copies the
  conversation stores, and starts the new one. A build counts as good once `GET /health`
  answers with the expected `WORKSPACE_HOST_PROTOCOL_VERSION` and it has stayed up for a
  settle period. A build that fails to start, fails its health check, or crashes repeatedly
  within a short window is added to `failed` and is not tried again; the launcher then goes to
  `lastGood`, then to `image`.
- **Snapshots.** Before a different build starts, each session's conversation store
  (`pi.sqlite` and its `-wal`/`-shm` files) is copied to
  `<WORKSPACES_DIR>/snapshots/<buildId being started>/<sessionId>/`, with a `snapshot.json`
  saying which build was running before. The newest five snapshots are kept. A rollback does
  not restore them on its own; they are there for the maintainer.
- **Control.** The control plane asks for a restart or a rollback by writing
  `HALLEY_BUILDS_DIR/canary-control.json`: `{ "action": "restart" | "rollback", "nonce" }`.
  Each `nonce` is acted on once and recorded as `controlNonce` in the state file. `rollback`
  marks the running build as failed and returns to the last good one. `SIGHUP` to the launcher
  also restarts the supervisor.
- **Child environment.** The supervisor inherits the launcher's environment plus
  `HALLEY_CANARY_BUILD_ID`, `HALLEY_CANARY_BUILD_COMMIT` and `HALLEY_CANARY_LAUNCH_ID`.

Environment of the launcher: `HALLEY_BUILDS_DIR` (default `<WORKSPACES_DIR>/builds`),
`WORKSPACES_DIR`, `SUPERVISOR_PORT`, `WORKSPACE_HOST_SECRET`, `HALLEY_CANARY_SNAPSHOTS_DIR`,
and the timings `HALLEY_CANARY_POLL_MS`, `HALLEY_CANARY_HEALTH_TIMEOUT_MS`,
`HALLEY_CANARY_SETTLE_MS`, `HALLEY_CANARY_STOP_GRACE_MS`, `HALLEY_CANARY_MAX_CRASHES`.

### Contracts between control plane and developer

The schemas and constants of everything in this section are in
`packages/shared/src/improvements-protocol.ts` (exported from `@halley/shared`); both sides
parse with them.

Authentication both ways: one bearer token derived from the host secret,
`deriveDeveloperToken(sessionSecret)` in `packages/shared/src/auth.ts`. The developer takes it
from `HALLEY_DEVELOPER_TOKEN` or, with no configuration, adopts the first token the control
plane sends to `POST /handshake` `{ developerToken }` (a later handshake with a different token
is refused with `401`). The control plane must accept the token, as `Authorization: Bearer`,
on:

- `POST /internal/developer/events`
- `/git/code.git` (fetch and push of `halley-fix/*` and `halley-build/*`)
- `/internal/llm/anthropic`, `/internal/llm/opencode-go` and `GET /internal/llm/catalog`. The
  catalog lists OpenCode Go models that read text only apart, as `opencode-go-text`: chat may
  not use them (it needs images), the developer may, and its default model `glm-5.3` is one.
  Before this list existed the developer found no text-only model at all, so the default failed
  every job with `Model "opencode-go/glm-5.3" is not in the model catalog.` and its spend was
  counted as nothing (prices come from the same list).
- `GET /logs` on the developer (developer token): its recent log lines, credentials blanked,
  for `GET /api/admin/logs`
- `GET /internal/developer/attachments/:id` (`DEVELOPER_ATTACHMENTS_PATH`): the bytes of a
  screen capture named in a job, with its `content-type`; `404` for anything that is not an
  upload attached to a report

Model calls carry `x-halley-purpose: developer`, `x-halley-report-id: <report id>` when the
job has a report, and `x-halley-job-id: <job id>`, so spend can be recorded per report.

Control plane to developer:

- `GET /health` → `{ ok, protocol, busy, jobId }` (no authentication)
- `POST /handshake` `{ developerToken }`
- `POST /jobs` → `202`; `409` while another job runs; `400` for an invalid job. Sending the
  running job's id again is accepted and changes nothing. The control plane owns the queue and
  sends one job at a time. Body:
  - `id`, `type`
  - `report` `{ id, number, kind, title, body }` (all types except `rebuild`)
  - `thread` `[{ author, kind, body, createdAt? }]`
  - `change` `{ id, branch?, headSha? }` (for `work`, `repair`, `checks`)
  - `enabledBranches` `[{ changeId, branch, sha?, reportNumber? }]`: every enabled outstanding
    change to merge into the combined build, in merge order. `sha` pins the commit to merge
    (always sent by the control plane; without it the branch head is merged). For `work` and
    `repair` in the fast lane the developer adds the job's own change if it is missing; a
    slow-lane job builds nothing.
  - `attachments` `[{ id, kind: 'screen_capture', mimeType }]` (at most four; `work` and
    `repair` only), fetched from `DEVELOPER_ATTACHMENTS_PATH/<id>`
  - `deployedCommit`, `models` `{ triage, developer, review?, thinkingLevel? }`
  - `openItems` `[{ id, number, title, summary, state }]`: for triage, to spot duplicates
  - `repair` `{ reason: checks | reviewer | maintainer | conflict, detail }` (for `repair`)
- `POST /jobs/:id/cancel` → `200`, or `404` if that job is not running

Developer to control plane, `POST /internal/developer/events`, one event per request, body
`{ type, jobId, ... }`. A `2xx` acknowledges it; `5xx`, `408`, `425`, `429` and network errors are
retried in order; any other `4xx` drops the event.

- `triage_result` `{ jobId, outcome, message, duplicateOf? }` (`duplicateOf` is a report id)
- `question` `{ jobId, message }`
- `progress` `{ jobId, message }`
- `change_built` `{ jobId, branch, headSha, summary, problem?, files: [{ path, status,
  oldPath? }], slowLane, changedTests?, blocked?: { rule, paths } }`
- `build_live` `{ jobId, buildId, commit, changes }` or `build_frozen` `{ jobId, reason }`.
  `build_live` says the build was handed over (`current.json` names it); whether the improved
  version keeps it is the launcher's verdict, which the control plane reads itself
- `checks_result` `{ jobId, passed, steps: [{ name, ok, detail }] }`; the steps may include the
  two evidence steps
- `job_failed` `{ jobId, message, detail?, cancelled?, conflict?: { reports } }`. `message` is
  for people; `detail` is the technical cause (the error, shortened to 2000 characters) for
  editors and admins. The control plane records every failed attempt in the audit log
  (`job.failed`, and `job.gave_up` after the last), with `detail` as `technical`.
- `job_done` `{ jobId, jobType }`: always the last event of a job that did not fail, so the
  control plane knows when to send the next one

### Public API

All under `/api/improvements`; request and response schemas are in
`packages/shared/src/improvements-api.ts` (exported from `@halley/shared`). Everything answers
`404` when the level is `off`; routes marked *full* answer `404` at `reports`. A signed-in user
is needed except where noted. "Editors" means editors and admins (everyone who is not a
contributor).

Anyone signed in:

- `GET /status` → level, role, the user's side, canary state (`ok`, `frozen`, `down`; with
  `invitationsHeld: true` while a failed move drill keeps invitations back), developer state,
  pause, `switchedOff` (`{ since, byName, draftsLeft }` while an admin has switched
  improvements off, else `null`), a pending invitation if any, counts of unseen changes and of
  open questions.
- `POST /side` `{ side }` (*full*)
- `POST /invitations/:id/respond` `{ accept }` (*full*; one's own invitation; accepting switches
  the side)
- `POST /uploads` (the body is a PNG, JPEG or WebP image) → `{ uploadId }`
- `GET /reports` (one's own and followed; `?scope=all` for editors), `POST /reports`
  (`onBehalfOf` and `inboundEmailId` for editors only), `GET /reports/:id`,
  `GET /reports/:id/attachments/:attachmentId`, `POST /reports/:id/messages`. A report is
  visible to its reporter, its followers and editors; to anyone else it does not exist (`404`).
- `POST /reports/:id/feedback` `{ fixed, note? }` (the reporter or a follower)
- `POST /reports/:id/close` (the reporter, a follower, or an editor)
- `POST /reports/:id/retry` (*full*, editors and admins): a report the developer gave up on
  (`needs_maintainer` without a built change) starts over from the step that failed, `work` if
  the last job was work, else `triage`; `409` otherwise. `GET /reports/:id` gives editors
  `lastProblem` `{ at, detail }` (the newest technical cause) and `canRetry`; others get neither.
  Audit rows carry `technical` when there is one.
- `GET /changes` (what is on the improved version; `?scope=all` for editors: also changes
  that are being made, blocked, taken back or released), `POST /changes/seen`,
  `POST /changes/:id/off` (*full*)
- `POST /reports` takes `screenCaptureSource` (`capture` or `file`) next to
  `screenCaptureId`, and a picture attachment carries it: a picture chosen from the person's
  files is labelled as a picture they chose, not as a capture of their screen.

No sign-in (the token from the emailed link is the permission, once):

- `GET /answer/:token` → the question; `POST /answer/:token` `{ body }`

Editors and admins:

- `GET /audit`
- `GET /inbound-emails` → the latest emails Halley received (id, sender, subject, date), for
  the "The email it came in with" list of a report filed on someone's behalf. The email log
  itself stays admin-only.
- `POST /changes/:id/on`, `POST /changes/:id/rework` `{ note }`, `POST /pause`
  `{ developerPaused?, pausedUntil? }`, `GET /spend?month=YYYY-MM`, `GET /review` (*full*)
- `POST /review/refresh` (*full*): runs the pull request reconcile pass now instead of waiting
  up to five minutes (a merged pull request makes its change `released`) and answers with the
  same body as `GET /review`

Admins (*full*):

- `GET`/`PUT /settings`: also `models` (for `developer`, `triage` and `review`: the reference
  in use, its default, whether an admin chose it, and why it cannot be used, if it cannot) and
  `availableModels` (the models of the providers Halley has a key for). `PUT` takes
  `developerModel`, `triageModel`, `reviewModel` (null: back to the default) and refuses a model
  that cannot be used (`400`, "Developer model: … is not in the list of models Halley can
  use."). `GET /status` gives editors and admins `developer.modelProblems`, one sentence per
  model that cannot be used; the overview shows them. The same check is logged at start-up.
- `GET /api/admin/logs` (admins, every level): the most recent 1500 log lines of the control
  plane and, at *full*, of the developer, as a text file, with tokens, keys and `"…token"`,
  `"…secret"`, `"…password"` fields blanked.
- `POST /changes/:id/offer-upstream`, `POST /canary/restart`,
  `POST /canary/rollback`, `POST /canary/everyone-normal`, `GET /snapshots`,
  `POST /snapshots/:id/restore` `{ sessionId }`, `POST /switch` `{ off }` →
  `{ switchedOff }` (see "The switch")

Not under `/api/improvements`:

- Drafts: `POST /api/sessions/:id/move` `{ to }`, `POST /api/sessions/:id/continue-on-normal`.
  A draft on the improved version that cannot start because the improved version is down
  answers with `canContinueOnNormal: true` in the error, and the editor shows the calm screen
  from that, not from a guess. The transcript of a draft that was started from a hand-over
  note carries the note's `summary` for every source (`capture`, `export`, `salvage`, `git`).
- The developer (developer token, *full*): `POST /internal/developer/events`,
  `GET /internal/developer/attachments/:id`, `/git/code.git`

### Web UI (`packages/web/src/improvements/`)

Everything a person sees of self-improvement. The web app asks `GET /api/improvements/status`
(a `404` means `off`) about every 45 seconds while the tab is visible and again on focus; at
`off` nothing below is rendered and no layout changes. Wording for people lives in one file,
`wording.ts`: people see "the improved version" and "the normal version", never the internal
words (a test checks the lists).

- `ImprovementsContext.tsx`: the provider around the signed-in app. Holds the status, opens the
  report window, the switch confirmation and the invitation, and navigates. `useImprovements()`
  answers "off" when there is no provider.
- `ReportDialog.tsx`: "Report a problem or suggest an improvement" (account menu, the editor's
  draft menus, and "Report this" on the screens that show a load error). The picture is
  captured or chosen first, shown, and uploaded only on "Send report" with the tick box ticked.
- `ReportsPage.tsx`, `ReportPage.tsx`: `/?view=reports[&report=ID]`. "My reports", "All reports"
  for editors, the thread, the answer box, "Is your problem fixed?", closing, attachments, and
  the offer to hand a `site_content` report to the site assistant (the text is placed in the
  draft's prompt box; nothing is sent by itself).
- `AnswerLinkPage.tsx`: `/?improvementAnswer=<token>`, rendered before the sign-in check.
- `InvitationPrompt.tsx`: the invitation card. It appears only when no text box has focus, no
  key was pressed in the last 4 seconds and no turn is running; it is not modal.
- `SwitchSideDialog.tsx`, `ImprovedLabel.tsx`: the switch in the account menu (a full page load
  to `/next/` or back) and the label "Improved version · trial, may change" on the dashboard
  and in the editor, with the notes for a frozen or stopped canary.
- `WhatChangedPage.tsx`: `/?view=changes`, the per-change off switch and its confirmation.
- `DraftMove.tsx`, `HandoffNotice.tsx`: the move confirmation and progress, "Your page is safe.
  Continue it on the normal version?", and the note above a conversation that was started from
  a summary.
- `admin/`: `/?view=improvements[&section=NAME]` for editors and admins (overview and pause,
  reports, changes, review, spend, activity log; settings and the improved version's actions
  for admins). At `reports` only the reports and the activity log exist.

- A status answer the page cannot read (a newer or older control plane) keeps the last good
  one; editors and admins get a line that says so, nobody else is bothered.
- The invitation card steps aside while the account menu is open (`ACCOUNT_MENU_EVENT`), and
  on a phone it sits at the bottom of the screen with "What happens when I switch?" folded.
  It is not shown on the page of the report it is about (`setReadingReport`): that page asks
  "Is your problem fixed?" itself and has "Try the improved version" next to the answers.

Limits of the UI:

- For a handoff whose source is `salvage` or `git` the earlier thread is not served; the
  editor shows the summary and that the conversation was started from it.
- No help screenshots were taken for these screens. The walkthrough (below) takes its own.

### Seams for development and tests

Each is inert in production; none changes what a request returns.

- `POST /api/improvements/dev/advance-time` `{ hours }` (admins; registered only when
  `config.devLoginEnabled`, so on a production install the route does not exist and answers
  `404`): moves the clock of the improvements service forward (`advanceTimeForTesting`, in
  memory, gone after a restart) and runs its periodic pass. Waiting times that are days long
  (an unanswered question, "paused until", the next morning after the daily cap) are reached
  with it.
- `tests/e2e-harness.ts`: `restartControlPlane({ env })` restarts the control plane with
  changed variables (a new `HALLEY_DEPLOYED_COMMIT` is what an update of production looks
  like from inside); the scripted model may say how many tokens an answer used
  (`reply(blocks, usage)`), so the spend pages show amounts from the real price list.
- An email "from outside" is a file put into the mail directory's inbox followed by
  `POST /api/admin/email/poll`, as the email suites do it.
- "Halley's own code moved on" is a real commit on the base branch of the code repository
  the stack was started with.

### The walkthrough of the user journeys

`tests/self-improvement-cuj.e2e.test.ts` (with `tests/self-improvement-cuj-support.ts`) drives
eighteen journeys through the real web app in a browser, on a desktop screen (1280x800) and on
a phone (390x844, touch), against three stacks started one after another. Nothing is answered
by `page.route`: reports are filed in the dialog, the developer really builds each change, the
launcher really switches builds, emails are read from the mail directory and links in them are
opened. It is slow, so it runs only with

    HALLEY_E2E_SLOW=1 HALLEY_E2E_WATCHDOG_MS=3600000 pnpm exec vitest run -c vitest.e2e.config.ts tests/self-improvement-cuj.e2e.test.ts

With `HALLEY_E2E_SHOTS_DIR=<directory>` it also writes screenshots (`cuj<NN>-<step>-<slug>.png`,
two device pixels per CSS pixel; emails and pull request bodies rendered as plain pages) and a
`manifest.json` that lists, per journey, the persona, the steps with their captions, whether
it was reached for real, and what was not. The always-on suite
(`tests/self-improvement.e2e.test.ts`) does a short version of the same in the browser: the
report dialog, "My reports", the invitation card, the improved version's label, "What
changed", and the admin overview.
## Deployment

How the feature is switched on in a Docker Compose install. The files are `docker-compose.yml`
(build from source), `docker-compose.prod.yml` (prebuilt images), `docker/developer.Dockerfile`,
the entrypoints in `docker/`, and `scripts/update.sh`.

### The three levels and what each needs

| Level | What to set | Containers | GitHub access | Extra memory |
|---|---|---|---|---|
| `off` (default) | nothing | control plane, workspaces | as today | none |
| `reports` | `HALLEY_IMPROVEMENTS=reports` | the same two | as today | none |
| `full` | `HALLEY_IMPROVEMENTS=full`, `COMPOSE_PROFILES=improvements`, `HALLEY_CODE_REPO` | plus `canary-workspaces` and `developer` | the existing credential must also cover the code repository | about 8 GB (two limits of 4 GB) |

`HALLEY_IMPROVEMENTS` decides what the control plane does; `COMPOSE_PROFILES=improvements`
decides whether the two extra containers exist. They are separate on purpose: without the
profile an install starts exactly the containers it always did, whatever the level says. With
the level `full` and no profile the control plane looks for a developer and a canary that are
not there: reports are accepted and wait, and the improved version shows as unavailable. It
does not start them inside its own container instead, because Compose always gives it their
addresses.

**Reports only.** Add one line to `.env` and restart the control plane:

```bash
HALLEY_IMPROVEMENTS=reports
docker compose -f docker-compose.prod.yml up -d
```

People can file reports and admins read them (and get an email per report when outbound mail is
set up). Nothing else runs: no profile, no extra container, no access to the code repository.

**Full.** In `.env`:

```bash
HALLEY_IMPROVEMENTS=full
COMPOSE_PROFILES=improvements
HALLEY_CODE_REPO=your-org/halley   # your fork; see "An install that works from a fork"
```

then `docker compose -f docker-compose.prod.yml up -d`. The default developer model is an
OpenCode Go model, so either `OPENCODE_API_KEY` is set or `HALLEY_DEVELOPER_MODEL` names a
model the install has a key for. Check `GET /api/health/doctor` (it reports the canary as
`details.canary`).

### Services

| Service | Image | Started | Volumes (`docker-compose.prod.yml`; `docker-compose.yml` uses named volumes `halley-*`) | Memory limit | Secrets |
|---|---|---|---|---|---|
| `control-plane` | `halley-control-plane` | always | `./data:/data`, `./builds:/builds` | `CONTROL_PLANE_MEMORY_LIMIT` (3g) | all (`.env`) |
| `workspaces` | `halley-workspace` | always | `./workspaces:/workspaces` | `WORKSPACES_MEMORY_LIMIT` (8g) | none |
| `canary-workspaces` | `halley-workspace`, same tag | profile `improvements` | `./canary-workspaces:/workspaces`, `./builds:/builds` | `CANARY_WORKSPACES_MEMORY_LIMIT` (4g) | none |
| `developer` | `halley-developer` | profile `improvements` | `./developer:/data/developer`, `./builds:/builds` | `DEVELOPER_MEMORY_LIMIT` (4g) | none |

- **`canary-workspaces`** is declared with `extends: workspaces`, so every setting of the
  workspaces service applies to it and cannot drift. It differs in: `HALLEY_WORKSPACE_ROLE=canary`
  (the entrypoint `docker/workspace-entrypoint.sh` then runs `dist/canary-launcher.js` instead
  of `dist/supervisor.js`; a value other than `supervisor` or `canary` stops the container
  with a message), `HALLEY_BUILDS_DIR=/builds`, its own workspaces volume, its own caps
  (`CANARY_MAX_ACTIVE_WORKSPACES`, default 3; `CANARY_WARM_POOL_SIZE`, default 1) and a
  40-second stop grace period (the launcher gives the supervisor 25 s to stop its drafts). Its
  health check is the image's own: the supervisor's `/health` on port 4000, where any answer
  below 500 counts. The launcher does not listen itself; while it switches builds the port is
  closed for some seconds, and a container is only marked unhealthy after three failed checks
  (90 s).
- **`developer`** listens on 4100 (`GET /health`, the image's health check). It has no
  `env_file` and no credential in its environment: it adopts the token the control plane
  derives from `SESSION_SECRET` (`deriveDeveloperToken`) at the first `POST /handshake`, the
  same way the workspaces host adopts its token. `HALLEY_DEVELOPER_TOKEN` exists for installs
  that want it fixed, but it has to be that derived value, so leave it unset. The service gets
  1 GB of shared memory (`shm_size`) for Chromium and a 40-second stop grace period (it waits
  up to 30 s for a running job to stop).
- **Control plane.** Compose sets `HALLEY_CANARY_WORKSPACE_HOST_URL=http://canary-workspaces:4000`,
  `HALLEY_DEVELOPER_URL=http://developer:4100` and `HALLEY_BUILDS_DIR=/builds`, and mounts the
  builds volume. These three variables and one mount are the only change to the existing
  services; the control plane reads them only at level `full`. `HALLEY_DEPLOYED_COMMIT` is not
  set by Compose: the control plane and the developer both fall back to the `HALLEY_BUILD_SHA`
  their image was built with, which CI sets to the commit and `scripts/update.sh` sets when it
  builds from source. An image built by hand without that build argument has no commit, and the
  improved version then stays frozen (an unknown deployed commit counts as incompatible); set
  `HALLEY_DEPLOYED_COMMIT` in `.env` in that case.
- **Network.** All four are on `halley-net`, as before, and only the control plane publishes a
  port. The developer and the canary are placed exactly like the workspaces container. They
  need the control plane and nothing else, but `halley-net` is an ordinary bridge, so like the
  workspaces container they can open outbound connections (the canary needs the package
  registry for a site's packages).
- **The builds volume is writable in all three containers.** The developer writes builds and
  `current.json`. The canary launcher writes `canary-state.json` into the same directory, and
  the control plane writes `canary-control.json` there (restart, roll back), each by
  write-then-rename, which needs a writable directory. See "What is not built". Each
  entrypoint, started as root, makes the top level of the volume belong to `node` and then
  drops to `node` (uid 1000 in all three images).

### The developer image

`docker/developer.Dockerfile`: 2.9 GB on disk, about 0.7 GB to download. Node 22 and pnpm
10.0.0 as in the other images, the same tools as the workspaces image (git, ripgrep,
poppler-utils, python3, jq, curl), no compiler (the repository builds none of its
dependencies from source), and:

- **A warm pnpm store** at `/opt/pnpm-store` (`npm_config_store_dir`, which the developer
  passes on to its commands) holding every package of the image's own `pnpm-lock.yaml`. The
  image build proves it: it removes every `node_modules` and runs the developer's install
  command, `pnpm install --offline --frozen-lockfile`, with the offline setting the developer
  uses. A checkout on a volume is installed by copying from the store (about 0.5 GB each).
- **Both Chromium builds** of the Playwright version in the lockfile (1.65.1), installed by
  Playwright's own installer with their OS libraries into `/ms-playwright`
  (`PLAYWRIGHT_BROWSERS_PATH`, also passed on): the headless shell that `chromium.launch()`
  starts (browser tests and the screenshot service) and the full Chromium. The image build
  starts each once as `node`.
- The service itself (`packages/developer/dist`, its prompts, production packages only).

Because the store and the browsers belong to one lockfile, **a change that alters
`pnpm-lock.yaml` cannot be installed by this image**: the install step fails and the job with
it. A dependency change reaches the improved version only after the maintainer has merged it
and production (and with it the developer image) was updated. The same holds for a change of
the Playwright version.

### Variables for Compose

Besides the control plane's own variables ("Configuration (control plane)" above),
`.env.example` lists:

| Variable | Default | Meaning |
|---|---|---|
| `COMPOSE_PROFILES` | empty | `improvements` starts `canary-workspaces` and `developer`. |
| `DEVELOPER_MEMORY_LIMIT` | `4g` | Memory limit of the developer. |
| `DEVELOPER_CPUSET` | empty (all) | Processors the developer may use, such as `0-1`. |
| `HALLEY_E2E_WATCHDOG_MS` | 12 minutes | Time limit of one browser test run. |
| `CANARY_WORKSPACES_MEMORY_LIMIT` | `4g` | Memory limit of the canary. |
| `CANARY_MAX_ACTIVE_WORKSPACES` | `3` | Drafts awake at once on the canary. |
| `CANARY_WARM_POOL_SIZE` | `1` | Standby workspaces on the canary. |
| `HALLEY_DEVELOPER_TOKEN` | empty | Fixed developer token; leave unset. |
| `HALLEY_BUILD_SHA` | empty | Build from source: commit put into the developer image. |
| `HALLEY_UPDATE_BACKUP_DIR` | `./backups` | Where `scripts/update.sh` keeps its backups. |

### Memory and disk

The measurements are in the plan, section 16. What they mean for the limits:

- **Developer without browser tests** (`HALLEY_DEVELOPER_RUN_E2E=false`, the default): install,
  build, typecheck and unit tests peak at 2 GB. The default limit of 4 GB leaves room for the
  agent and a build's smoke test; about 3 GB is the least that works.
- **Developer with browser tests at full speed**: about 7 GB measured with four tests at once.
  Set `DEVELOPER_MEMORY_LIMIT=8g`. Tried once in the image itself, with no network, an 8 GB
  limit and four processors: the 64 tests took 3 minutes 26 seconds; 63 passed and one timed
  out, and passed when its file was run again alone (the suite is sensitive to load, as the
  plan says, and the developer retries the suite once).
- **Developer with browser tests on a small host**: `DEVELOPER_CPUSET=0-1` makes the suite run
  two tests at once (it runs as many as it sees processors, between 2 and 4; a processor set
  changes what it sees, a CPU quota does not). Keep `DEVELOPER_MEMORY_LIMIT=4g` and raise
  `HALLEY_E2E_WATCHDOG_MS` (for example `900000`). The plan expects roughly 4 GB and 4 to 5
  minutes; this has not been measured.
- **Canary**: 4 GB for three drafts awake at once. Each awake draft is an `astro dev` process,
  as on the normal side, where 8 GB serve five.
- **Disk**: the developer image 2.9 GB; the developer's volume about 1 GB plus about 0.5 GB per
  report being worked on; the builds volume about 0.5 GB per build with the newest few kept;
  the canary's volume like the workspaces volume, for fewer drafts.

The four default limits add up to 19 GB. They are ceilings, not reservations.

### An install that works from a fork

Another church runs its own Halley from its own fork of the code repository.

1. Fork the main repository on GitHub. Leave the fork's base branch alone: fixes live on
   `halley-fix/*` branches and in pull requests *inside the fork*.
2. In `.env`: `HALLEY_CODE_REPO=<their org>/halley`, and the level and profile as above.
3. Run images built from that fork (their own CI and registry, or `docker-compose.yml` on a
   checkout of the fork, updated with `scripts/update.sh`). The improved version runs the head
   of the fork's base branch plus the outstanding fixes, and the compatibility rule compares
   that with the commit production was built from, so production has to be built from the same
   repository.

Which GitHub credential is needed. The control plane uses its one credential (`GITHUB_APP_*`
or `GITHUB_TOKEN`) for the site repository and the code repository alike.

| What | Needs |
|---|---|
| Pull requests inside the fork (the default) | No new kind of credential. The existing one must also cover the fork, with Contents and Pull requests, read and write: add the fork to the GitHub App's installation, or to the fine-grained token's repositories. |
| Offering a fix to the main repository (`HALLEY_CODE_UPSTREAM_REPO`, an admin's choice per change) | A classic token with the `public_repo` scope as `GITHUB_TOKEN`, or the GitHub App installed on the main repository as well. An App installed only on the fork cannot open that pull request, and fine-grained tokens are reported not to work for a pull request into a repository their owner does not own. |
| Keeping the fork in step | The same credential. With `HALLEY_CODE_UPSTREAM_REPO` set, the control plane asks GitHub hourly to sync the fork's base branch. That only succeeds while the fork's base branch has no commits of its own; a fork that has diverged is logged and left alone. |

Do not give the credential the Workflows permission. Without it GitHub itself refuses a push
that touches `.github/`, which backs up the developer's instant rules.

With `HALLEY_CODE_UPSTREAM_REPO` empty nothing ever leaves the fork. The privacy scan runs
before a push to either place.

### Updating production: `scripts/update.sh`

The improved version takes no new build while production is behind the code it would run, so
updating production is routine. One command:

```bash
scripts/update.sh                 # back up, pull or build, restart in order, wait for health
scripts/update.sh --dry-run       # show every step, change nothing
scripts/update.sh --tag 1a2b3c4   # an install pinned with HALLEY_TAG: move to another tag
scripts/update.sh --rollback      # back to the images that ran before the last update
```

It needs bash and Docker with Compose v2, nothing else. It finds the install from the labels
of the `control-plane` container (project name, folder and Compose files), so it works for
`docker-compose.prod.yml`, a renamed copy and a build from source without options; `-f`, `-p`
and `--project-dir` override. If the `canary-workspaces` or `developer` containers exist it
includes the profile even when that was given on the command line and not in `.env`.

1. **Note.** `<project folder>/backups/update-<UTC time>/note.txt`: for each container the
   image name, image ID, registry digest and build commit, the value of `HALLEY_TAG`, and for a
   source build the commit of the checkout. Each running image also gets a second local name,
   `halley-rollback/<service>:<time>`, so it stays on the machine after `latest` has moved.
2. **Database.** The control plane's SQLite database is copied while in use with
   `VACUUM INTO` on a separate read-only connection, the mechanism of the daily backup
   (`db-backup.ts`), run with the Node inside the container. The copy is written under a
   temporary name, must pass `PRAGMA quick_check`, and is then renamed to
   `/data/backups/pre-update-<time>.sqlite`; a second copy goes to the backup folder on the
   host (sizes compared; `--no-host-copy` skips it). The daily backup's pruning does not touch
   these files. If the backup fails, the script stops before anything is changed.
3. **Images.** Prebuilt: `docker compose pull` (after writing `HALLEY_TAG` to `.env` for
   `--tag`). From source: a fast-forward pull of the checkout (refused when it has local
   changes; `--no-git-pull` builds it as it is), then `docker compose build --build-arg
   HALLEY_BUILD_SHA=<commit>`.
4. **Restart order.** Everything except the control plane first (`workspaces`,
   `canary-workspaces`, `developer`), wait for their health checks, then the control plane,
   and wait again. The reason is the compatibility rule: the new control plane is what
   announces the new deployed commit and queues the rebuild that unfreezes the improved
   version, and by then the supervisors it shakes hands with and the developer that receives
   the rebuild must already be the new version (new protocol number, new package store). In
   the other order the new control plane would talk to old supervisors and hand the rebuild to
   a developer whose store may not match the new lockfile. For the seconds in between, the old
   control plane talks to new hosts.
5. **Summary** in plain language: what each container runs now, where the backup is, and the
   rollback command.

`--rollback [folder]` reads the note (the newest by default), puts `HALLEY_TAG` back if
`--tag` changed it, points each image name back at the saved image (`docker image tag`;
fetched again by digest if it is gone), and restarts in the same order. It does not touch the
database. For the case that the older version does not start with the database as the newer
one left it, the script prints the commands that put the backup in place; they move the
current database aside into `/data/backups/before-restore-<time>/` first.

The script never removes a volume, a container's data, an image or a backup. Old
`backups/update-*` folders and `pre-update-*.sqlite` files are for the admin to delete.

### CI

- `ci.yml`, `docker-push` (pushes to `main` only): `halley-developer` is the third image of the
  matrix and of `docker-promote-latest`, so every tag that exists for the other two images
  exists for it, which `docker-compose.prod.yml` relies on. Its build cache is not exported:
  the store and browser layers would take a large part of the repository's cache allowance and
  push out the other images' caches.
- `ci.yml`, `deployment` (pull requests): checks that both Compose files are valid, that they
  list exactly `control-plane` and `workspaces` without the profile and all four services with
  it, and runs `bash -n` and shellcheck on `scripts/update.sh` and the entrypoints. It builds
  the developer image, without pushing, only when the pull request touches what the image is
  made from (`docker/developer*`, `packages/developer/`, `packages/shared/`, any
  `package.json`, `pnpm-lock.yaml`, `pnpm-workspace.yaml`, `tsconfig.base.json`,
  `.dockerignore`, `ci.yml` itself). Most pull requests cannot break the image, and building
  2.9 GB for each of them is minutes spent for nothing. The build is itself the test: it fails
  if the offline install or either browser does not work. The job then starts the container
  without a network, waits for its health check, and checks that it runs as `node` and has no
  credential in its environment.
- The two-container Docker smoke test (`tests/docker-smoke.ts`) does not start the profile.

## What is not built

Listed here so nobody assumes otherwise. Update as items land.

Built: configuration, sides in the database and DTOs, the routing driver, where new drafts
start, the general hardening listed under "Control plane", `/next/`, draft moves, the publish
hand-off, the developer service, the canary launcher, the control-plane side described under
"Improvements module" (tables, queue, `/api/improvements`, the code mirror, the developer's
model access, reviewer, privacy scan, pull requests, emails, snapshots, clean-up, the move
drill and what follows from its result, the search through a refused build, screen captures
for the developer, the slow-lane hold, test evidence), and the web UI (see "Web UI").

Proven end to end with real processes (the model, GitHub and mail are scripted, everything
else is the real control plane, developer, launcher and two supervisors working on a copy of
this repository):

- `tests/self-improvement.e2e.test.ts` (always on): a report filed in the dialog with a
  picture becoming a live change with its pull request; the invitation after the move drill
  and the switch of sides from the card; drafts on both sides, a move there and back,
  `continue-on-normal` with the canary stopped; publishing an improved draft through a check
  on normal; checks, evidence and reviewer making a change `ready`; a blocked change; a change
  switched off and on; a merged pull request.
- `tests/self-improvement-slow.e2e.test.ts` (`HALLEY_E2E_SLOW=1`): the slow-lane hold; a build
  the launcher refuses, and its repair; two failed repairs taking a change off.
- `tests/self-improvement-cuj.e2e.test.ts` (`HALLEY_E2E_SLOW=1`), through the web app in a
  browser: see "The walkthrough of the user journeys". Among them what the other two suites
  do not reach: the question email and its answer link without sign-in, the best guess after
  the waiting time, a contradiction decided by the editors, a report filed on someone's behalf
  with the email attached, the pause until a date, the daily cap, the frozen state through a
  restart and its end after an update, restoring a snapshot, rework, and the levels `reports`
  and `off`.

Not built:

- Reserving a share of the OpenCode Go subscription's rolling windows. The share is a fraction
  of the developer's daily cap instead (see "Model proxy").
- Sending a `site_content` report on to the draft's assistant by itself. The report page
  offers it and places the text in the draft's prompt box; the person sends it.
- Repairing a fork that has diverged from the main repository (logged only).
- Emails to people who use a change without having asked for it. "This change is being taken
  back" goes to the reporter and the followers of the report, not to everyone on the improved
  version.
- Undoing a build after a failed move drill. Invitations are kept back and the admins are
  emailed; the build stays for the people already on the improved version (the launcher
  counts it as good, so "Roll back to the last good build" does not leave it either).
- A search through a refused build tries the new changes one at a time, oldest first. Two
  changes that each run alone but not together are both let through one by one until the
  build that holds both is refused, and then the later one is blamed.

Not proven end to end (unit and integration tests only): a duplicate report found by triage
on its own, a privacy finding, a merge conflict between two changes, a failed move drill and a
refused build with several new changes (the search), `offerUpstream` and `syncFork`, the
developer running in its own container against a remote control plane, and real GitHub.

Built for moves and publish, with these limits:

- Moving back shows only the latest earlier thread (`getLatestDraftHandoff`); a draft that went
  back and forth several times keeps the older notes in `draft_handoffs` but they are not served.
- `continue-on-normal` does not copy email-thread links or co-editor state of the improved
  draft to the new draft.
- The new draft and the original change the same files, so the ordinary notice about another
  draft that touches the same file ("... also edited a file you're changing") appears in the
  new draft and names the person's own original draft.
- The conversation store is copied as files. Both hosts are assumed to mount workspaces at the
  same path inside their containers; a store that records absolute paths from a different mount
  has not been tried.
- The salvage call for a handoff note is covered with a faked provider only.
- Before the commit is handed over, publishing an improved draft still needs the canary (for the
  checkpoint and the sync with the base branch). If it is down then, publish fails and the way
  out is `continue-on-normal`.

Known gaps in what is built:

- If the level is lowered from `full` while drafts still have the side `improved`, those drafts
  are handled by the single (normal) driver. `POST /canary/everyone-normal` sets every person's
  side to `normal` (new drafts then start there); it does not move existing drafts.
  `POST /switch` `{ off: true }` does both.
- Snapshots need the routing driver (two hosts). With a custom driver (tests) the list is empty
  and a restore is refused.

Deployment (see "Deployment"), not built or not tried:

- A read-only builds volume for the canary and the control plane. The launcher writes
  `canary-state.json` and the control plane writes `canary-control.json` into the builds
  directory itself, so all three containers mount it writable. It needs a separate directory
  for those two files, read by `canary-launcher.ts` and `improvements/canary.ts`.
- A network without a way out for the developer. It sits on `halley-net` like the workspaces
  container and can open outbound connections; its shell guard is a guard rail only.
- Installing a change that alters `pnpm-lock.yaml` in the developer container: the image's
  package store is that of the commit it was built from, and the install is offline.
- The browser tests inside the developer container on a small host (`DEVELOPER_CPUSET`,
  `HALLEY_E2E_WATCHDOG_MS`): the settings exist, the timings are estimates.
- A Docker smoke test of the `improvements` profile (four containers, the handshake with the
  developer, a build handed to the canary). `tests/docker-smoke.ts` starts two containers.
- Restoring the database as part of `scripts/update.sh --rollback`. It prints the commands.
- Synology Container Manager with the profile: `COMPOSE_PROFILES` in the project's `.env` is
  expected to work as on the command line; it has not been tried there.
