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
| `HALLEY_DEVELOPER_TRIAGE_MODEL` | chat default | Model for triage. |
| `HALLEY_DEVELOPER_REVIEW_MODEL` | escalation model | Model for the reviewer and for salvage. |
| `HALLEY_DEVELOPER_DAILY_CAP_USD` | `5` | Daily cap across all users; editable in the admin screen. |
| `HALLEY_DEVELOPER_RUN_E2E` | `false` | Whether background checks include the browser tests. |

## Data (control plane SQLite)

- `sessions.side` and a per-user side (`normal` or `improved`). The side belongs to the draft;
  the user's side decides where new drafts start and which UI address they land on.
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
- `transcript_captures`: the transcript at the end of each agent turn, last 5 per draft.
- Settings (pause-until date, developer paused, daily cap, working hours, subscription share)
  live in the existing settings store.

## Parts

### Control plane

- `improvements/` module: reports, queue, changes, builds, settings, privacy scan, pull
  requests on the code repository, emails, reconcile pass.
- `drivers/routing-driver.ts`: one `WorkspaceDriver` that sends each call to the normal or the
  canary `WorkspaceHostDriver` by `session.side`.
- A second bare mirror for the code repository, served at `/git/code.git`. The developer may
  fetch anything and push only `refs/heads/halley-fix/*` and `refs/heads/halley-build/*`.
- `/next/` serves the web bundle of the current build from `HALLEY_BUILDS_DIR`. This is static
  file serving only; no code from a build ever runs in the control plane.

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

### Canary launcher (`packages/workspace-runner/src/canary-launcher.ts`)

Entry point of the canary workspaces container (and of the local canary). Reads
`current.json`, starts the supervisor from that build, and health-checks it. If it does not
become healthy it returns to the last good build, then to the image's own code. It records what
it is running in `HALLEY_BUILDS_DIR/canary-state.json`.

`current.json`: `{ "buildId", "commit", "path", "changes": [ids], "createdAt" }`.
`canary-state.json`: `{ "running": buildId | "image", "lastGood": buildId | null,
"failed": [buildIds], "since" }`.

### Contracts between control plane and developer

Authentication both ways: bearer token derived from the host secret, as for the workspaces host.

Control plane to developer:

- `GET /health` → `{ ok, protocol, busy, jobId }`
- `POST /jobs` with `{ id, type, report, thread, change, enabledBranches, deployedCommit,
  models }` → `202`. The control plane owns the queue and sends one job at a time.
- `POST /jobs/:id/cancel`

Developer to control plane, `POST /internal/developer/events`:

- `triage_result` `{ jobId, outcome, message, duplicateOf? }`
- `question` `{ jobId, message }`
- `progress` `{ jobId, message }`
- `change_built` `{ jobId, branch, headSha, summary, files, slowLane, blocked?: { rule, paths } }`
- `build_live` `{ jobId, buildId, commit, changes }` or `build_frozen` `{ jobId, reason }`
- `checks_result` `{ jobId, passed, steps: [{ name, ok, detail }] }`
- `job_failed` `{ jobId, message }`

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

## What is not built

Listed here so nobody assumes otherwise. Update as items land.

