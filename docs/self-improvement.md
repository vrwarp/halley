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
| `HALLEY_DEVELOPER_MODEL` | `opencode-go/glm-5.3` | Model for the developer. |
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
- `improvement_reports`: `id`, `number` (shown to people as "Report 12"), `kind`
  (`bug`/`feature`), `title`, `body`, `reporter_email`, `filed_by_email`, `on_behalf_of`,
  `session_id`, `attachments_json`, `status`, `triage_outcome`, `duplicate_of`, `spend_usd`,
  timestamps.
  - `status`: `filed`, `triage`, `question`, `queued`, `working`, `live`, `checking`, `ready`,
    `reworking`, `released`, `withdrawn`, `closed`.
  - `triage_outcome`: `site_content`, `duplicate`, `cannot_reproduce`, `needs_control_plane`,
    `contradicts`, `ready`.
- `improvement_messages`: the report's thread. `author` is `user:<email>`, `developer` or
  `system`; `kind` is `message`, `question`, `answer` or `status`.
- `improvement_changes`: one per report that produced code. `branch`, `head_sha`, `summary`,
  `files_json`, `state` (`building`, `live`, `checking`, `ready`, `reworking`, `withdrawn`,
  `released`), `slow_lane`, `disabled_at`, `disabled_by`, `pr_number`, `pr_url`, `pr_draft`,
  `repair_attempts`, `checks_json`, `reviewer_json`, `live_at`.
- `improvement_builds`: combined builds handed to the canary. `id`, `commit`, `changes_json`,
  `status` (`building`, `smoke`, `current`, `failed`, `retired`, `rolled_back`).
- `improvement_audit`: who did what (turned a change off or on, paused, restarted the canary).
- `transcript_captures`: the transcript at the end of each agent turn, last 5 per draft
  (`session_id`, `transcript_json` = the runner's `/internal/transcript` body verbatim,
  `captured_at`). Rows go when the draft's row is deleted. Accessors: `saveTranscriptCapture`
  (skips a transcript identical to the latest one), `getLatestTranscriptCapture`,
  `listTranscriptCaptures`.
- `draft_handoffs` (migration 14): the handoff note a draft received when it left the improved
  side, and the earlier conversation where one could be read. `session_id` (the draft that
  received the note; rows go with it), `from_session_id`, `from_title`, `reason` (`move`,
  `canary_down`, `drill`), `source` (`capture`, `export`, `salvage`, `git`), `note`,
  `transcript_json` (nullable), `head_sha` (nullable), `created_at`. Accessors:
  `saveDraftHandoff`, `getLatestDraftHandoff`, `listDraftHandoffsFrom`.
- Settings (pause-until date, developer paused, daily cap, working hours, subscription share)
  live in the existing settings store.

## Parts

### Control plane

- `improvements/` module: reports, queue, changes, builds, settings, privacy scan, pull
  requests on the code repository, emails, reconcile pass.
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
    script is `ControlPlaneDeps.canarySupervisorEntry` (default: the normal supervisor entry), the
    place the canary launcher plugs in.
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
branch, the row and the system user are removed whatever happened).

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
  happens. In the slow lane the checks run and `checks_result` is sent before the build; a
  failed check ends the job without a build.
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
  (one retry). They run with a short allowlisted environment (`PATH`, `HOME`, locale, proxy
  settings, `CI=1`), never with the developer token. `HALLEY_DEVELOPER_COMMANDS_FILE` may name a
  JSON file that replaces any of them (used by the tests and by unusual installs).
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
- `/internal/llm/anthropic`, `/internal/llm/opencode-go` and `GET /internal/llm/catalog`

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
  - `enabledBranches` `[{ changeId, branch, reportNumber? }]`: every enabled outstanding
    change to merge into the combined build, in merge order. For `work` and `repair` the
    developer adds the job's own change if it is missing.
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
- `build_live` `{ jobId, buildId, commit, changes }` or `build_frozen` `{ jobId, reason }`
- `checks_result` `{ jobId, passed, steps: [{ name, ok, detail }] }`
- `job_failed` `{ jobId, message, cancelled?, conflict?: { reports } }`
- `job_done` `{ jobId, jobType }`: always the last event of a job that did not fail, so the
  control plane knows when to send the next one

### Public API

All under `/api/improvements`, signed-in users only, `404` when the level is `off`.

- `GET /status` → level, the user's side, canary state (`ok`, `frozen`, `down`), developer
  state, pause, a pending invitation if any, count of unseen changes.
- `POST /side` `{ side }`
- `GET /reports`, `POST /reports`, `GET /reports/:id`, `POST /reports/:id/messages`,
  `POST /reports/:id/feedback` `{ fixed }`
- `GET /changes`, `POST /changes/seen`, `POST /changes/:id/off`, `POST /changes/:id/on`
  (editor or admin)
- Editors and admins: `POST /pause`, `GET /spend`, `GET /review`,
  `POST /changes/:id/rework`
- Admins: `GET`/`PUT /settings`, `POST /canary/restart`, `POST /canary/rollback`,
  `POST /canary/everyone-normal`, `GET /snapshots`, `POST /snapshots/:id/restore`
- Drafts: `POST /api/sessions/:id/move` `{ to }`, `POST /api/sessions/:id/continue-on-normal`
  (built; see "Draft moves")

## What is not built

Listed here so nobody assumes otherwise. Update as items land.

Built so far: configuration, sides in the database and DTOs, the routing driver, where new
drafts start, and the general hardening listed under "Control plane" above. Everything else in
this file is not built yet, in particular:

- The `improvements/` module, its tables other than `transcript_captures`, and every
  `/api/improvements` route (so nothing sets a user's side yet outside tests).
- The developer service and the code repository mirror at `/git/code.git`.
- The canary launcher. Until it exists the local canary runs the same supervisor code as the
  normal side.
- Any UI for draft moves: the routes, the `/next/` address and the redirects exist, but no
  button calls `move` or `continue-on-normal`, and nothing shows the handoff source or
  `canContinueOnNormal` to a person yet.
- Nothing calls the move drill yet (the orchestrator is to call `runMoveDrill` after a build
  goes live).
- Any other UI.

Built for moves and publish, with these limits:

- Moving back shows only the latest earlier thread (`getLatestDraftHandoff`); a draft that went
  back and forth several times keeps the older notes in `draft_handoffs` but they are not served.
- `continue-on-normal` does not copy email-thread links or co-editor state of the improved
  draft to the new draft.
- The conversation store is copied as files. Both hosts are assumed to mount workspaces at the
  same path inside their containers; a store that records absolute paths from a different mount
  has not been tried.
- The salvage call for a handoff note is covered with a faked provider only.
- Before the commit is handed over, publishing an improved draft still needs the canary (for the
  checkpoint and the sync with the base branch). If it is down then, publish fails and the way
  out is `continue-on-normal`.

Known gaps in what is built:

- If the level is lowered from `full` while drafts still have the side `improved`, those drafts
  are handled by the single (normal) driver. Returning everyone to normal first is the job of
  the admin routes that are not built yet.

