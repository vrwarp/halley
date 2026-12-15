# Releasing Halley

Halley ships as Docker images on Docker Hub (`halley-control-plane`, `halley-workspace` and, until
phase 0 of `docs/support-plan.md` removes it, `halley-developer`).

| Tag | Moved by | When |
|---|---|---|
| `<short sha>` (e.g. `1a2b3c4`) | `ci.yml`, `edge` environment | every push to `main` that passes CI; never moved |
| `edge` | `ci.yml`, `edge` environment | every push to `main` that passes CI |
| `vX.Y.Z` | `release.yml`, `release` environment | a pushed `v*` tag, after the owner approves; never deleted |
| `latest` | `release.yml`, `release` environment | the newest `vX.Y.Z` release (never a pre-release, never backwards) |

Each image carries one version number, in the `HALLEY_VERSION` environment variable and the
`org.opencontainers.image.version` label: `vX.Y.Z` for a release, `edge-<short sha>` for a build
of `main`, `dev` for a local build. The control plane reports it as `version` in `/api/health`
and `/api/health/doctor`. Release images also carry the label `org.halley.official=true`.

## The release order (fixed)

1. **First tag** (R day): the pull request that stops `main` moving `latest` and adds
   `release.yml` merges, and the first `v*` release is cut **the same day**, so installs that
   follow `latest` never stop receiving updates.
2. **The preview fix's patch release** (phase P), cut when the fix is ready. It is also **the last
   release that still has level `full`**. Phase 0's removal pull requests may be opened and
   reviewed meanwhile, but merge only after this tag. Its notes say that going back to the first
   tag, or to an untagged image, brings the preview problem back.
3. **The release without `full`** (phase 0).

## Owner actions, before any phase-P or phase-0 merge

Each one is checked with `gh api`, not assumed.

- [ ] **Private vulnerability reporting** is on, and `SECURITY.md` is merged.
      Check: `gh api repos/vrwarp/halley/private-vulnerability-reporting` says `"enabled": true`.
- [ ] **Branch protection on `main`**: required status checks only from jobs that run on pull
      requests (names copied from a real pull-request run: `verify`, the starter template, the
      Docker smoke test, compose files and scripts, Pester, the two `dockerhub-pr.yml` builds;
      never the push-only Docker Hub jobs), branches need not be up to date, no force-push, no
      deletion, enforced for admins.
      Check: `gh api repos/vrwarp/halley/branches/main/protection`.
- [ ] **A tag ruleset on `v*`**: only the owner may create, update or delete `v*` tags.
      Check: `gh api repos/vrwarp/halley/rulesets`.
- [ ] **Environment `edge`**: deployment branches `main` only; secrets `DOCKERHUB_USERNAME`,
      `DOCKERHUB_TOKEN`.
- [ ] **Environment `release`**: deployment tags `v*` only; required reviewer: the owner
      ("prevent self-review" off, or nothing ships); secrets `DOCKERHUB_USERNAME`,
      `DOCKERHUB_TOKEN`.
      Check both: `gh api repos/vrwarp/halley/environments` and
      `gh api repos/vrwarp/halley/environments/<name>/secrets`.
- [ ] **Repository-level Docker Hub secrets deleted** and the Docker Hub token **rotated** (the
      old one was readable by every workflow on `main`). The new token goes only into the two
      environments.
      Check: `gh api repos/vrwarp/halley/actions/secrets` lists no `DOCKERHUB_*`.

## Cutting a release

1. Make sure CI passed on the `main` commit you are releasing (the workflow refuses a tag that is
   not on `main`).
2. Pick the version: `vX.Y.Z` (semantic versioning; `vX.Y.Z-rc.1` for a pre-release, which never
   becomes `latest`).
3. Tag it with an annotated tag. The tag message becomes the GitHub release notes:
   ```bash
   git switch main && git pull --ff-only
   git tag -a vX.Y.Z -m "vX.Y.Z

   What changed, in plain words, for the people who run Halley."
   git push origin vX.Y.Z
   ```
4. In the **Actions** tab, open the **Release** run and **approve the `release` environment**
   (all waiting jobs can be approved at once; the promote step asks again).
5. When it finishes, check: Docker Hub shows `vX.Y.Z` and `latest` on all three images, the
   GitHub release exists, and an install on `latest` reports `"version": "vX.Y.Z"` in
   `/api/health` after `scripts/update.sh`.

Self-hosters hear about releases through GitHub (**Watch → Custom → Releases**).
