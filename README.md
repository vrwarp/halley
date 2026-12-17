# Halley

A hosted, chat-forward web editor for GitHub-hosted **Astro** websites. Non-technical editors sign in with Google, chat with a durable **Pi** coding agent (`@earendil-works/pi-durable`), edit static `.astro` text inline in a live `astro dev` preview (with a Notion-style floating bubble menu supporting **Bold**, **Italic**, and `url('/...')`-aware internal **Links**), and click **Publish to Live Site** to run checks, rebase, open a PR, and squash auto-merge once CI passes.

## Monorepo Packages

- [`packages/shared`](packages/shared): Shared Zod schemas, TypeScript DTOs, `postMessage` bridge contracts, and WebSocket events.
- [`packages/astro-dev-edit`](packages/astro-dev-edit): Dev-only Astro integration (`@astrojs/compiler` AST classifier, `url()`-aware serializer, Shadow DOM inline bubble menu, `/__editor/*` middleware).
- [`packages/workspace-runner`](packages/workspace-runner): Per-session Hono + `ws` runner managing `astro dev` (with `/p/:sessionId/*` base override), `@earendil-works/pi-durable` SQLite runtime, `sharp` image processing, `screenshot_page` (via control-plane), auto-checkpoints, and verification.
- [`packages/control-plane`](packages/control-plane): Gateway & orchestrator handling Google OAuth, email/domain allowlist, daily USD spend proxy for Anthropic, shared Playwright Chromium screenshot service, Docker/Local `WorkspaceDriver`, `/p/:sessionId/*` HTTP + Vite HMR WS proxy, and GitHub PR + auto-merge + Pages deploy polling.
- [`packages/web`](packages/web): Minimalist Notion/Webflow-style light React + Tailwind v4 web editor UI.

## Quick Start (Local Development)

```bash
pnpm install
cp .env.example .env.local
# Fill in .env.local (ANTHROPIC_API_KEY, GOOGLE_CLIENT_ID/SECRET, GITHUB_TOKEN or GITHUB_APP_*)
pnpm build
pnpm typecheck
pnpm test
pnpm test:e2e   # Self-contained Playwright + Astro E2E suite using local fakes (no API keys needed)
```

The E2E suite runs on Chromium (`HALLEY_E2E_CHROMIUM_PATH` points it at a Chromium you already have).
The offline `/help` journeys (Halley's server not answering, the phone offline) also run once on
WebKit, Safari's engine, outside the main run and in their own CI job:

```bash
pnpm --filter @halley/control-plane exec playwright install webkit --with-deps   # once
pnpm test:e2e:webkit
```

## Starter Template

Starting a new site for Halley? Copy [`example/`](example) into a new GitHub repository. It ships as a minimal, neutral monochrome Astro 5 + Tailwind CSS v4 starter with curated `.halley.json` presets, `<slot />`-based inline editing, a typed Content Collection, Pagefind search, zero-JS YouTube/iframe embeds, auto-generated `robots.txt` + sitemap, SEO/link verification scripts, and GitHub Pages workflows. See [`example/README.md`](example/README.md).

## App help for the agent

When a user asks about Halley itself ("why can't I edit this button?", "what does Publish do?"), the agent calls its `halley_help` tool and answers from the plain-English documents in [`docs/help/`](docs/help). After changing the app's UI, the documents need refreshing; [`docs/help/README.md`](docs/help/README.md) is the step-by-step runbook, written so a coding agent can follow it.

## Email Requests (optional)

Staff can email a shared Microsoft 365 mailbox to start a draft; Halley replies when it is ready for review, later emails in the thread wait for an editor to add them, and email can never publish. Set it up in **Admin → Email requests → Setup wizard** (it generates a certificate and serves a prefilled [`scripts/setup-mail.ps1`](scripts/setup-mail.ps1)). See [`docs/email-intake.md`](docs/email-intake.md).

## When GitHub has problems

GitHub sometimes starts checks or deploys late, loses the event that should start them, or fails a run on its own machines. Incidents last from minutes to several hours. What Halley does about it:

| What happens | What Halley does |
|---|---|
| CI on the publish pull request starts late or sits queued | Keeps waiting (up to an hour), with a note in the Publish window |
| CI never starts (lost event) | After 5 minutes, closes and reopens its own pull request once, so GitHub runs CI again. If nothing starts within 10 more minutes, merges on its own checks (the same commands) and adds "GitHub ran no checks for this change" to the commit message. If the repository requires checks before merging, it says so and the person tries again later |
| CI fails because a GitHub machine or the network failed (cancelled or timed-out runs, failed setup steps such as `npm ci`) | Re-runs it once automatically. If it fails the same way again, Publish offers Try publishing again instead of Ask Halley to fix |
| Try publishing again on an unchanged draft | Pushing the same commit doesn't make GitHub run CI again, so Halley asks GitHub to re-run the failed checks (with `HALLEY_ACTIONS_GITHUB_TOKEN`) or reopens the pull request |
| The deploy starts late | Waits, then keeps re-checking at 2, 5, 10 and 15 minutes and hourly for a day |
| Two publishes close together (GitHub cancels the older queued deploy) or a later deploy includes the change | Counts the later successful deploy, since it published the whole site |
| The deploy fails or never starts | Retry deploy asks GitHub to re-run it or start it (with `HALLEY_ACTIONS_GITHUB_TOKEN`). Without the token, re-run it from the Actions tab on GitHub; Halley notices |

## Docker Setup & Deployment

Halley runs as a static **two-container** Compose stack with **no `/var/run/docker.sock` mount**:
- **`control-plane`** (`vrwarp/halley-control-plane`, `docker/control-plane.Dockerfile`): Always-on gateway holding all external secrets (`ANTHROPIC_API_KEY`, GitHub credentials, Google OAuth), SQLite state (`/data`), bare git mirror served over internal HTTP, spend-capped LLM proxy, shared warm Playwright Chromium screenshot service (with 1-hour idle auto-close), and preview/HMR proxy.
- **`workspaces`** (`vrwarp/halley-workspace`, `docker/workspace.Dockerfile`): Always-on unprivileged `node` host with **zero external API or GitHub secrets**, running a thin supervisor that manages all editing sessions as isolated subdirectories and child processes under `/workspaces` (pooled `6g` RAM ceiling, hardlinked lockfile-hashed `node_modules` cache with copy-on-change isolation, optional warm standby subprocess, soft 5-session LRU cap, and a container-wide FIFO build queue under `nice -n 10`).

### Option A: Prebuilt Docker Hub Images (Recommended for Production & NAS)

1. Copy `.env.example` to `.env` and fill in your credentials:
   ```bash
   cp .env.example .env
   ```
   Required `.env` settings:
   - `HALLEY_PUBLIC_URL` (e.g. `https://halley.yourdomain.com`)
   - `SESSION_SECRET` (`openssl rand -hex 32`)
   - `GOOGLE_CLIENT_ID` & `GOOGLE_CLIENT_SECRET` (Authorized redirect URI: `${HALLEY_PUBLIC_URL}/api/auth/google/callback`)
   - `HALLEY_ADMIN_EMAILS` & `HALLEY_ALLOWED_DOMAINS` (or `HALLEY_ALLOWED_EMAILS`)
   - `ANTHROPIC_API_KEY`
   - `HALLEY_REPO` (e.g. `owner/site-repo`) & `HALLEY_BASE_BRANCH` (`main`)
   - `GITHUB_APP_ID` + `GITHUB_APP_PRIVATE_KEY` + `GITHUB_APP_INSTALLATION_ID` (or `GITHUB_TOKEN`)
   - Optional: `HALLEY_WORKFLOW_GITHUB_TOKEN`, a separate fine-grained token (Contents + Workflows read & write on the site repo) used only when an admin applies an optimizer workflow suggestion. Halley creates a `halley-infra/*` branch and returns a prefilled "open pull request" link; it never opens or merges that pull request. Do not grant Workflows to the main credential: without it GitHub itself rejects any editing-session push that touches a workflow file.
   - Optional: `HALLEY_ACTIONS_GITHUB_TOKEN`, a separate fine-grained token with only Actions read & write on the site repo. Used only when a person clicks Retry deploy or Try publishing again, to have GitHub re-run a failed deploy or CI run, or start the deploy workflow. Without it, Retry deploy only re-checks and failed deploys are re-run from GitHub's Actions tab. See [When GitHub has problems](#when-github-has-problems).
   - Optional: `HALLEY_PUBLISH_SKIP_CI=true` merges the publish PR as soon as it is opened instead of waiting for its CI run. Halley first inspects the site's pull-request workflows and only skips the wait when every step is setup, `check`, `build` or a `verify:*` script (checks it already ran on that exact commit); otherwise, or if branch protection refuses the merge, it waits for CI as usual. The optimizer reports any CI-only steps to move into `verify:*` scripts.
2. Start with [`docker-compose.prod.yml`](docker-compose.prod.yml):
   ```bash
   # Optional: expose on a custom host port such as 2243 (container port stays 3000)
   HOST_PORT=2243 docker compose -f docker-compose.prod.yml up -d
   ```
3. Verify preflight health checks at `http://<host>:<port>/api/health/doctor`.

### Option B: Synology NAS (Container Manager + Reverse Proxy)

1. Create `/volume1/docker/halley` and place [`docker-compose.prod.yml`](docker-compose.prod.yml) (renamed to `docker-compose.yml`) and `.env` inside it.
   - To expose Halley on a custom host port (e.g. `2243`), set `ports: ["2243:3000"]` (`HOST:CONTAINER`) on `control-plane`. Keep `CONTROL_PLANE_INTERNAL_URL=http://control-plane:3000` and `WORKSPACE_HOST_URL=http://workspaces:4000`.
   - Persistent storage is already mapped to folders next to the compose file (`data/`, `workspaces/`, and `logs/`, which both containers share for Halley Help's log files with `HALLEY_LOG_DIR=/logs`; see [Logs that survive a restart](#logs-that-survive-a-restart)), so it ends up in `/volume1/docker/halley/data` and so on. Nothing to change. (An older copy of the file used Docker named volumes instead: see the comment at the top of `docker-compose.prod.yml` to move that data into the folders.)
   - Leave **"Execute container using high privilege"** OFF and do **not** mount `/var/run/docker.sock`.
2. In **Container Manager → Project → Create**, point to `/volume1/docker/halley` and start the project.
3. Configure HTTPS + WebSockets in **DSM → Control Panel → Login Portal → Advanced → Reverse Proxy → Create**:
   - **Source:** `HTTPS`, Hostname `halley.yourdomain.com`, Port `443`
   - **Destination:** `HTTP`, Hostname `localhost`, Port `2243` (or `3000`)
   - **Custom Header tab:** Click **Create → WebSocket** (adds `Upgrade` and `Connection` headers required for Pi streaming chat and Astro HMR).

### Option C: Build Images Locally from Source

```bash
cp .env.example .env
pnpm docker:build
docker compose up -d
```

### Preflight Diagnostics & Updating

- **`GET /api/health/doctor`**: Verifies `control-plane` ↔ `workspaces` connectivity, auth, and protocol version handshake, reports warm standby & active session counts, FIFO build queue status, `/workspaces` disk usage (warns above 80%), and LLM/GitHub config.
- **Updating:** run [`scripts/update.sh`](scripts/update.sh) on the machine that runs Halley. It finds the install by itself, backs up the database (into the data volume and into `backups/` next to the Compose file), notes which images are running, pulls the new images (or builds them, for an install built from source), restarts the containers in the right order and waits until they are healthy. Then it says in plain words what changed and how to go back.
  ```bash
  scripts/update.sh --dry-run       # show what would happen, change nothing
  scripts/update.sh                 # update
  scripts/update.sh --tag 1a2b3c4   # if HALLEY_TAG is pinned in .env: move to another tag
  scripts/update.sh --rollback      # return to the images that ran before the last update
  ```
  It needs only bash and Docker, never removes a volume or an image, and stops before changing anything if the backup fails. The script is self-contained: an install that has only the Compose file and `.env` (a NAS, for example) can copy that one file next to them. People who are editing are interrupted for about a minute; their drafts are kept.
- **Updating by hand:** All services share `${HALLEY_TAG:-latest}`. Always pull and recreate them together (`docker compose -f docker-compose.prod.yml pull && docker compose -f docker-compose.prod.yml up -d`). If only one image is updated across a protocol change, `/api/health/doctor` reports a clear version mismatch error.
- **Upgrading from a release that had the AI developer and the improved version:** see [`docs/upgrading.md`](docs/upgrading.md). Those two extra containers are gone; their old containers and volumes are removed by hand.

### Logs that survive a restart

Every part of Halley (the control plane, the workspaces supervisor and each editing session's runner) writes its log lines to rolling JSON-lines files, so what happened before a crash or restart can still be read afterwards (Halley Help gathers these lines by request id). **Both** containers mount them at `/logs` (the `logs/` folder next to `docker-compose.prod.yml`, or the `halley-logs` volume in `docker-compose.yml`) (`HALLEY_LOG_DIR=/logs`); outside Docker they go to `<DATA_DIR>/logs`.

- `<dir>/control-plane/`, `<dir>/supervisor/`, `<dir>/runner/`: the log files, newest last.
- `<dir>/crash-notes/`: one note per unexpected exit (exit code or signal, the last 50 lines, the request ids in flight).
- `<dir>/restarts/<part>.json`: how many times each part started, and when.

Retention: `HALLEY_LOG_FILE_MB` (10), `HALLEY_LOG_FILES` per part (5), `HALLEY_LOG_RETENTION_DAYS` (14) and `HALLEY_LOG_TOTAL_MB` (200). Credentials are blanked before a line is written. If the disk is full, logging carries on in memory and a `LOG_GAP` line marks what was lost; logging never stops Halley. Every error line carries a stable `code` (`pnpm check:log-codes` checks this).

The flight recorder on people's devices (the last 10 minutes of what they did, kept on the device) is always on; it turns itself off only to keep a device quick, and says so.

## Halley Help

Halley Help is the help desk built into Halley, always on. A **Help** button sits on the left edge
of every screen (the sign-in screen and error screens too); it opens guided cards (not a chat), runs
a quick check of the phone, the server, the draft, its preview, the assistant, email and GitHub, and
files a **help case** with a reference code (`HLP-7K2Q-M4XA`) that people can read out on the phone.
Every failure screen is a calm card with **Try again**, **Get help** and **Carry on**. People follow
their cases under **My help**; editors and admins see everyone's under **Help cases**. Cases stay on
this Halley.

Cases are written to files under `<DATA_DIR>/help/cases/<code>/` first, then to the database, so a
crash between the two loses nothing. Admins set Help's own daily AI allowance (separate from editing)
and whether messages name the developer on the **Admin** screen. `HALLEY_IMPROVEMENTS` (the old
reports switch) is no longer read; see [`docs/upgrading.md`](docs/upgrading.md).

See [`docs/prd-tdd.md`](docs/prd-tdd.md) for the full architecture PRD & Technical Design Document.