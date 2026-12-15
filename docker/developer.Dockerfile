# Image of the developer service (`packages/developer`): the agent that changes Halley's own code
# (docs/self-improvement.md). It holds NO secrets: models, git and events all go through the
# control plane with a token the control plane hands over at the handshake.
#
# Besides the service itself the image carries what the developer needs to install, build and test
# a checkout of this repository WITHOUT network access:
#   - a pnpm store warmed for this commit's pnpm-lock.yaml (`pnpm install --offline --frozen-lockfile`)
#   - the tools the unit tests and the workspace runner use (git, ripgrep, poppler-utils, ...)
#   - Playwright's Chromium for the version pinned in packages/control-plane/package.json, installed
#     with Playwright's own installer as CI does. That is two browsers: `chromium` (headed/new
#     headless) and `chromium_headless_shell` (what `chromium.launch()` starts by default, used by
#     the browser tests and by the screenshot service).
# A change to pnpm-lock.yaml or to the Playwright version needs a new image: the store and the
# browsers are those of the commit the image was built from.
#
# Base image is pinned by digest (node:22-bookworm-slim, Node 22 / Debian bookworm). Bump it
# deliberately together with the other Dockerfiles in this directory (see control-plane.Dockerfile).
#
# apt packages are intentionally NOT version-pinned (see control-plane.Dockerfile for why).
#
# Optional build-time CA (no-op by default, never written into an image layer): for builds behind a
# TLS-intercepting proxy pass `--secret id=extra_ca_cert,src=/path/to/ca.pem`; it is mounted only
# for the RUN steps that download (NODE_EXTRA_CA_CERTS for npm/pnpm/playwright).
#
# Stage layout: `base` = OS packages + pnpm + entrypoint, `deps` = full install that fills the
# store, `build` = tsc of shared + developer, `prod-deps` = proof that the store works offline +
# the service's production node_modules, `runtime` = what ships.
FROM node:22-bookworm-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS base

# Same tool set as the workspaces image: the developer runs that package's tests and its supervisor.
RUN apt-get update && apt-get install -y --no-install-recommends \
    git \
    curl \
    ca-certificates \
    ripgrep \
    python3 \
    jq \
    gosu \
    tini \
    poppler-utils \
  && rm -rf /var/lib/apt/lists/*

# pnpm version kept in sync with "packageManager" in the root package.json.
RUN --mount=type=secret,id=extra_ca_cert,required=false \
    if [ -s /run/secrets/extra_ca_cert ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca_cert; fi \
 && node -v \
 && npm install -g pnpm@10.0.0 \
 && npm cache clean --force \
 && git config --system --add safe.directory '*' \
 && mkdir -p /app /data/developer /builds /opt/pnpm-store /ms-playwright \
 && chown node:node /app /data /data/developer /builds /opt/pnpm-store /ms-playwright

# The store has a fixed place. Without this pnpm would look for a store on whatever volume the
# checkout is on (`<volume>/.pnpm-store`), find it empty, and an offline install would fail.
# `npm_config_*` is passed on to the commands the developer runs (toolEnv in packages/developer).
ENV npm_config_store_dir=/opt/pnpm-store
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright

COPY docker/developer-entrypoint.sh /usr/local/bin/halley-developer-entrypoint.sh
RUN chmod +x /usr/local/bin/halley-developer-entrypoint.sh

WORKDIR /app

# ---------------------------------------------------------------------------------------------
# Every package's manifest: the store must hold what a full checkout installs, not only what the
# developer service itself needs.
FROM base AS deps
USER node
COPY --chown=node:node package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY --chown=node:node packages/shared/package.json packages/shared/
COPY --chown=node:node packages/astro-dev-edit/package.json packages/astro-dev-edit/
COPY --chown=node:node packages/workspace-runner/package.json packages/workspace-runner/
COPY --chown=node:node packages/control-plane/package.json packages/control-plane/
COPY --chown=node:node packages/web/package.json packages/web/
COPY --chown=node:node packages/developer/package.json packages/developer/

# No cache mount here on purpose: the store has to end up in an image layer.
RUN --mount=type=secret,id=extra_ca_cert,required=false,uid=1000 \
    if [ -s /run/secrets/extra_ca_cert ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca_cert; fi \
 && test "$(pnpm store path)" = "/opt/pnpm-store/v10" \
 && pnpm install --frozen-lockfile

# ---------------------------------------------------------------------------------------------
FROM deps AS build
COPY --chown=node:node packages/shared packages/shared
COPY --chown=node:node packages/developer packages/developer
RUN pnpm --filter @halley/shared build \
 && pnpm --filter @halley/developer build

# ---------------------------------------------------------------------------------------------
# First the proof: with every node_modules removed, the developer's own install command (see
# DEFAULT_COMMANDS in packages/developer/src/commands.ts, and the environment toolEnv gives it)
# must succeed from the store alone. Then the service's own production node_modules, also offline.
FROM deps AS prod-deps
RUN rm -rf node_modules packages/*/node_modules \
 && CI=1 npm_config_offline=true pnpm install --offline --frozen-lockfile \
 && rm -rf node_modules packages/*/node_modules \
 && CI=1 npm_config_offline=true pnpm install --offline --frozen-lockfile --prod --filter @halley/developer...

# ---------------------------------------------------------------------------------------------
FROM base AS runtime

# Chromium + its OS libraries, by the Playwright version the lockfile pins (the CLI comes from the
# `deps` stage and is not kept). Verified as the unprivileged user in both forms: the default
# launch (headless shell: browser tests and screenshot service) and the full Chromium build.
RUN --mount=type=secret,id=extra_ca_cert,required=false \
    --mount=type=bind,from=deps,source=/app,target=/opt/halley-deps \
    if [ -s /run/secrets/extra_ca_cert ]; then export NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca_cert; fi \
 && node /opt/halley-deps/packages/control-plane/node_modules/playwright/cli.js install --with-deps chromium \
 && chmod -R a+rX /ms-playwright \
 && rm -rf /var/lib/apt/lists/* \
 && gosu node node --input-type=module -e "import { chromium } from '/opt/halley-deps/packages/control-plane/node_modules/playwright/index.mjs'; for (const opts of [{}, { channel: 'chromium' }]) { const b = await chromium.launch({ ...opts, args: ['--disable-dev-shm-usage'] }); const v = b.version(); await b.close(); console.log('Playwright Chromium verified OK as non-root node:', JSON.stringify(opts), v); }"

COPY --from=deps --chown=node:node /opt/pnpm-store /opt/pnpm-store

USER node
COPY --from=prod-deps --chown=node:node /app/package.json /app/pnpm-workspace.yaml /app/pnpm-lock.yaml ./
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=prod-deps --chown=node:node /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --from=prod-deps --chown=node:node /app/packages/developer/node_modules ./packages/developer/node_modules
COPY --from=build --chown=node:node /app/packages/shared/package.json ./packages/shared/package.json
COPY --from=build --chown=node:node /app/packages/shared/dist ./packages/shared/dist
COPY --from=build --chown=node:node /app/packages/developer/package.json ./packages/developer/package.json
COPY --from=build --chown=node:node /app/packages/developer/prompts ./packages/developer/prompts
COPY --from=build --chown=node:node /app/packages/developer/dist ./packages/developer/dist

ENV PORT=4100
ENV DATA_DIR=/data/developer
ENV HALLEY_BUILDS_DIR=/builds
ARG HALLEY_BUILD_SHA=""
ENV HALLEY_BUILD_SHA=${HALLEY_BUILD_SHA}
# The version people see (docs/releasing.md): vX.Y.Z for a release, edge-<short sha> for a main
# build (both set by CI), dev for a local build.
ARG HALLEY_VERSION=dev
ENV HALLEY_VERSION=${HALLEY_VERSION}
EXPOSE 4100

# /health is unauthenticated and carries nothing sensitive. Uses Node's built-in fetch.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||4100)+'/health',{signal:AbortSignal.timeout(4000)}).then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]

# Fix volume ownership if needed, drop root via gosu, and run under tini as unprivileged `node`
# so the processes of builds and tests are reaped.
USER root
ENTRYPOINT ["/usr/local/bin/halley-developer-entrypoint.sh"]
