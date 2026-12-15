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

Halley runs as a static **two-container** Compose stack with **no `/var/run/docker.sock` mount** (two more optional containers belong to [Self-improvement](#self-improvement-optional)):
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
   - Persistent storage is already mapped to folders next to the compose file (`data/`, `workspaces/`, `builds/`), so it ends up in `/volume1/docker/halley/data` and so on. Nothing to change. (An older copy of the file used Docker named volumes instead: see the comment at the top of `docker-compose.prod.yml` to move that data into the folders.)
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

(With `COMPOSE_PROFILES=improvements`, `docker compose build` also builds the developer image.)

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

## Self-improvement (optional)

People who use Halley can report a problem with Halley itself or ask for a feature. It is off by default and has three levels, set with `HALLEY_IMPROVEMENTS` in `.env`:

| Level | What people get | What it needs |
|---|---|---|
| `off` (default) | Nothing is shown. | Nothing. |
| `reports` | A way to file reports; admins read them. | One line in `.env`. No extra containers, no extra GitHub access, no extra memory. |
| `full` | An AI developer works on the reports. Its changes run on an "improved version" that people can choose to use, and each change waits as a pull request for the maintainer. | Two more containers (about 8 GB more memory by default, 3 GB more disk for the image), a code repository the developer may push to, and a model for the developer. |

**Reports only:**

```bash
# .env
HALLEY_IMPROVEMENTS=reports
```

**Full:**

```bash
# .env
HALLEY_IMPROVEMENTS=full
COMPOSE_PROFILES=improvements        # starts the canary-workspaces and developer containers
HALLEY_CODE_REPO=your-org/halley     # the copy of Halley's code the developer works in
```

then `docker compose -f docker-compose.prod.yml up -d`. Without `COMPOSE_PROFILES=improvements` an install starts the same two containers as always. The two new containers hold no secrets: like `workspaces`, they talk only to the control plane, which holds every key.

- **Memory.** The developer container is limited to 4 GB (`DEVELOPER_MEMORY_LIMIT`), which is enough while its checks do not include the browser tests. With `HALLEY_DEVELOPER_RUN_E2E=true` it needs 8 GB at full speed, or 4 GB with `DEVELOPER_CPUSET=0-1` and more time. The improved version's workspaces are limited to 4 GB (`CANARY_WORKSPACES_MEMORY_LIMIT`).
- **Another church's install** works from its own fork: set `HALLEY_CODE_REPO` to the fork and run images built from it. Fixes stay in the fork as pull requests, and the GitHub credential Halley already has only needs to cover the fork as well (Contents and Pull requests, read & write). To also offer a fix to the main repository, set `HALLEY_CODE_UPSTREAM_REPO`; that needs a classic token with the `public_repo` scope as `GITHUB_TOKEN`, or the GitHub App installed on the main repository too. With it set, Halley also keeps the fork in step with the main repository, as long as the fork's main branch has no commits of its own.
- **Keeping production up to date matters more with `full`:** the improved version takes no new changes while production is behind the code. `scripts/update.sh` is the one command for that.

Every variable is in [`.env.example`](.env.example). Details: [`docs/self-improvement.md`](docs/self-improvement.md) ("Deployment"); the design is in [`docs/self-improvement-plan.md`](docs/self-improvement-plan.md).

See [`docs/prd-tdd.md`](docs/prd-tdd.md) for the full architecture PRD & Technical Design Document.