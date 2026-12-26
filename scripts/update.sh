#!/usr/bin/env bash
# Update a Halley install in one command, with a backup first.
#
#   scripts/update.sh                 back up, pull (or build) the new images, restart, wait for health
#   scripts/update.sh --dry-run       show what would happen; changes nothing
#   scripts/update.sh --tag 1a2b3c4   move a pinned install (HALLEY_TAG in .env) to another tag
#   scripts/update.sh --rollback      return to the images that ran before the last update
#
# It finds the running install by itself (the Compose project of the `control-plane` container),
# so it works for docker-compose.prod.yml, a renamed copy on a NAS, and a build from source. It
# needs only bash and Docker with Compose v2; no jq, no sqlite3. It never removes a volume, a
# container's data, or an image.
#
# See README.md ("Preflight diagnostics and updating") and docs/upgrading.md.
set -euo pipefail

PROG="$(basename "$0")"
CONTROL_PLANE=control-plane
# Containers of the removed AI developer and improved version (see docs/upgrading.md).
REMOVED_SERVICES="canary-workspaces developer"
ROLLBACK_REPO=halley-rollback

DRY_RUN=0
ROLLBACK=0
ROLLBACK_FROM=""
ASSUME_YES=0
MODE=""           # pull | build (detected when empty)
NEW_TAG=""
GIT_PULL=1
HOST_COPY=1
HEALTH_TIMEOUT=300
PROJECT=""
PROJECT_DIR=""
BACKUP_ROOT="${HALLEY_UPDATE_BACKUP_DIR:-}"
COMPOSE_FILES=()
PROFILES=()

usage() {
  cat <<EOF
Usage: ${PROG} [options]

Updates Halley: backs up the database, notes what is running, pulls (or builds) the new
images, restarts the containers in order, and waits until they are healthy.

Options:
  --dry-run            Show every step without changing anything.
  --rollback [DIR]     Go back to the images that ran before an update. DIR is the folder of
                       that update's backup (default: the newest one).
  --tag TAG            Prebuilt images only: set HALLEY_TAG=TAG in .env before pulling.
  --pull | --build     Force how new images are obtained (default: detected from the Compose file).
  --no-git-pull        Build from source only: do not run "git pull --ff-only" first.
  --no-host-copy       Keep the database backup only inside the data volume (/data/backups),
                       not also in the backup folder on this machine.
  --backup-dir DIR     Where backup folders go (default: <project folder>/backups;
                       or set HALLEY_UPDATE_BACKUP_DIR).
  --timeout SECONDS    How long to wait for each group of containers to be healthy (default 300).
  -f, --file FILE      Compose file (repeatable). Default: those of the running install.
  -p, --project NAME   Compose project name. Default: that of the running install.
  --project-dir DIR    Compose project folder (where .env is). Default: that of the running install.
  --profile NAME       Compose profile to include (repeatable). COMPOSE_PROFILES in .env is
                       honored without this.
  -y, --yes            Do not ask for confirmation.
  -h, --help           This text.
EOF
}

say() { printf '%s\n' "$*"; }
step() { printf '\n==> %s\n' "$*"; }
warn() { printf 'Warning: %s\n' "$*" >&2; }
die() {
  printf 'Error: %s\n' "$*" >&2
  exit 1
}

# Prints a command; runs it unless this is a dry run. Only for commands that change something.
run() {
  if [ "${DRY_RUN}" -eq 1 ]; then
    printf '  [dry-run] would run:'
    printf ' %q' "$@"
    printf '\n'
    return 0
  fi
  printf '  +'
  printf ' %q' "$@"
  printf '\n'
  "$@"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --rollback)
      ROLLBACK=1
      if [ $# -gt 1 ] && [ "${2#-}" = "$2" ]; then
        ROLLBACK_FROM="$2"
        shift
      fi
      ;;
    --tag)
      [ $# -gt 1 ] || die "--tag needs a value"
      NEW_TAG="$2"
      shift
      ;;
    --pull) MODE=pull ;;
    --build) MODE=build ;;
    --no-git-pull) GIT_PULL=0 ;;
    --no-host-copy) HOST_COPY=0 ;;
    --backup-dir)
      [ $# -gt 1 ] || die "--backup-dir needs a value"
      BACKUP_ROOT="$2"
      shift
      ;;
    --timeout)
      [ $# -gt 1 ] || die "--timeout needs a value"
      HEALTH_TIMEOUT="$2"
      shift
      ;;
    -f | --file)
      [ $# -gt 1 ] || die "$1 needs a value"
      COMPOSE_FILES+=("$2")
      shift
      ;;
    -p | --project)
      [ $# -gt 1 ] || die "$1 needs a value"
      PROJECT="$2"
      shift
      ;;
    --project-dir)
      [ $# -gt 1 ] || die "--project-dir needs a value"
      PROJECT_DIR="$2"
      shift
      ;;
    --profile)
      [ $# -gt 1 ] || die "--profile needs a value"
      PROFILES+=("$2")
      shift
      ;;
    -y | --yes) ASSUME_YES=1 ;;
    -h | --help)
      usage
      exit 0
      ;;
    *)
      usage >&2
      die "unknown option: $1"
      ;;
  esac
  shift
done

case "${HEALTH_TIMEOUT}" in
  '' | *[!0-9]*) die "--timeout must be a number of seconds" ;;
esac
case "${NEW_TAG}" in
  *[!A-Za-z0-9_.-]*) die "--tag may only contain letters, digits, '.', '_', and '-'" ;;
esac

command -v docker >/dev/null 2>&1 || die "docker was not found. Run this on the machine that runs Halley."
docker info >/dev/null 2>&1 || die "cannot talk to Docker (is it running, and does this user have permission to use it? Try sudo)."
docker compose version >/dev/null 2>&1 || die "this needs Docker Compose v2 (the 'docker compose' command)."

# ------------------------------------------------------------------------------------------------
# Small helpers
# ------------------------------------------------------------------------------------------------

label_of() { # container, label
  docker inspect --format "{{ index .Config.Labels \"$2\" }}" "$1" 2>/dev/null || true
}

# Value of KEY in a note file ("key=value" lines; never sourced).
note_get() { # file, key
  sed -n "s/^$(printf '%s' "$2" | sed 's/[.[\*^$/]/\\&/g')=//p" "$1" | head -n 1
}

# Value of HALLEY_TAG in the project's .env (empty when absent or commented out).
env_file_tag() {
  [ -f "${ENV_FILE}" ] || return 0
  sed -n 's/^[[:space:]]*HALLEY_TAG=//p' "${ENV_FILE}" | tail -n 1 | tr -d '\r' | sed "s/^[\"']//; s/[\"']\$//"
}

env_file_has_tag() {
  [ -f "${ENV_FILE}" ] && grep -q '^[[:space:]]*HALLEY_TAG=' "${ENV_FILE}"
}

# Sets (or, with an empty second argument "unset", comments out) HALLEY_TAG in .env. The file is
# rewritten through a temporary copy so its permissions are kept and it is never left half written.
set_env_file_tag() { # value, set|unset
  local value="$1" how="${2:-set}" tmp
  if [ "${DRY_RUN}" -eq 1 ]; then
    if [ "${how}" = unset ]; then
      say "  [dry-run] would remove the HALLEY_TAG line from ${ENV_FILE}"
    else
      say "  [dry-run] would set HALLEY_TAG=${value} in ${ENV_FILE}"
    fi
    return 0
  fi
  [ -f "${ENV_FILE}" ] || : >"${ENV_FILE}"
  tmp="${ENV_FILE}.halley-update.$$"
  cp -p "${ENV_FILE}" "${tmp}"
  if [ "${how}" = unset ]; then
    grep -v '^[[:space:]]*HALLEY_TAG=' "${ENV_FILE}" >"${tmp}" || true
    say "  removed the HALLEY_TAG line from ${ENV_FILE}"
  elif env_file_has_tag; then
    sed "s/^[[:space:]]*HALLEY_TAG=.*\$/HALLEY_TAG=${value}/" "${ENV_FILE}" >"${tmp}"
    say "  set HALLEY_TAG=${value} in ${ENV_FILE}"
  else
    {
      cat "${ENV_FILE}"
      printf '\nHALLEY_TAG=%s\n' "${value}"
    } >"${tmp}"
    say "  added HALLEY_TAG=${value} to ${ENV_FILE}"
  fi
  mv "${tmp}" "${ENV_FILE}"
}

compose() { "${COMPOSE[@]}" "$@"; }

container_of() { # service -> newest container id of that service (may be stopped), or empty
  docker ps -a --filter "label=com.docker.compose.project=${PROJECT}" \
    --filter "label=com.docker.compose.service=$1" --format '{{.ID}}' | head -n 1
}

is_running() { [ "$(docker inspect --format '{{.State.Running}}' "$1" 2>/dev/null || true)" = "true" ]; }

build_sha_of() { # container
  docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$1" 2>/dev/null |
    sed -n 's/^HALLEY_BUILD_SHA=//p' | head -n 1
}

short() { printf '%s' "$1" | cut -c1-12; }

describe_container() { # container -> "image (commit abc1234)"
  local image sha
  image="$(docker inspect --format '{{.Config.Image}}' "$1" 2>/dev/null || true)"
  sha="$(build_sha_of "$1")"
  if [ -n "${sha}" ]; then
    printf '%s, commit %s' "${image}" "$(short "${sha}")"
  else
    printf '%s, image %s' "${image}" "$(short "$(docker inspect --format '{{.Image}}' "$1" 2>/dev/null | sed 's/^sha256://')")"
  fi
}

in_list() { # word, list...
  local w="$1" x
  shift
  for x in "$@"; do [ "$x" = "$w" ] && return 0; done
  return 1
}

confirm() {
  [ "${ASSUME_YES}" -eq 1 ] && return 0
  [ "${DRY_RUN}" -eq 1 ] && return 0
  if [ ! -t 0 ]; then
    die "not running in a terminal, so nobody can confirm. Add --yes to go ahead."
  fi
  printf '%s [y/N] ' "$1"
  local answer=""
  read -r answer || true
  case "${answer}" in
    y | Y | yes | YES) return 0 ;;
    *) die "stopped; nothing was changed." ;;
  esac
}

# Waits until every given service's container is healthy (or running, when it has no health check).
wait_healthy() { # services...
  local deadline svc cid status pending
  if [ "${DRY_RUN}" -eq 1 ]; then
    say "  [dry-run] would wait up to ${HEALTH_TIMEOUT}s for: $*"
    return 0
  fi
  deadline=$(($(date +%s) + HEALTH_TIMEOUT))
  while :; do
    pending=""
    for svc in "$@"; do
      cid="$(container_of "${svc}")"
      status=missing
      if [ -n "${cid}" ]; then
        status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "${cid}" 2>/dev/null || echo missing)"
      fi
      case "${status}" in
        healthy | running) ;;
        *) pending="${pending} ${svc}(${status})" ;;
      esac
    done
    if [ -z "${pending}" ]; then
      say "  healthy: $*"
      return 0
    fi
    if [ "$(date +%s)" -ge "${deadline}" ]; then
      warn "not healthy after ${HEALTH_TIMEOUT}s:${pending}"
      return 1
    fi
    sleep 3
  done
}

# Recreates the containers in order: everything except the control plane first, the control plane
# last. When the new control plane starts it shakes hands with a workspaces host that is already
# the new version.
restart_in_order() {
  local first=() svc
  for svc in "${ACTIVE_SERVICES[@]}"; do
    [ "${svc}" = "${CONTROL_PLANE}" ] || first+=("${svc}")
  done
  if [ "${#first[@]}" -gt 0 ]; then
    step "Restarting: ${first[*]}"
    run "${COMPOSE[@]}" up -d --no-deps "${first[@]}" || return 1
    wait_healthy "${first[@]}" || return 1
  fi
  if in_list "${CONTROL_PLANE}" "${ACTIVE_SERVICES[@]}"; then
    step "Restarting: ${CONTROL_PLANE} (last)"
    run "${COMPOSE[@]}" up -d --no-deps "${CONTROL_PLANE}" || return 1
    wait_healthy "${CONTROL_PLANE}" || return 1
  fi
}

print_db_restore_help() { # backup file name inside /data/backups, timestamp for the safety copy
  cat <<EOF
If the older version does not start because the database was already changed by the newer one,
restore the backup. Everything done in Halley since the update is lost by this, so only do it
when the older version refuses to start:

  ${COMPOSE_TEXT} stop ${CONTROL_PLANE}
  ${COMPOSE_TEXT} run --rm --no-deps --user node --entrypoint sh ${CONTROL_PLANE} -c '
    cd /data && mkdir -p backups/before-restore-$2 &&
    for f in control-plane.sqlite control-plane.sqlite-wal control-plane.sqlite-shm; do
      if [ -e "\$f" ]; then mv "\$f" backups/before-restore-$2/; fi
    done &&
    cp backups/$1 control-plane.sqlite'
  ${COMPOSE_TEXT} up -d
EOF
}

# ------------------------------------------------------------------------------------------------
# Find the install
# ------------------------------------------------------------------------------------------------

NOTE=""
if [ "${ROLLBACK}" -eq 1 ] && [ -n "${ROLLBACK_FROM}" ]; then
  [ -f "${ROLLBACK_FROM}/note.txt" ] || die "${ROLLBACK_FROM}/note.txt not found (expected the folder of an update's backup)."
  NOTE="${ROLLBACK_FROM}/note.txt"
  [ -n "${PROJECT}" ] || PROJECT="$(note_get "${NOTE}" project)"
  [ -n "${PROJECT_DIR}" ] || PROJECT_DIR="$(note_get "${NOTE}" working_dir)"
  if [ "${#COMPOSE_FILES[@]}" -eq 0 ]; then
    OLD_IFS="${IFS}"
    IFS=','
    for f in $(note_get "${NOTE}" config_files); do COMPOSE_FILES+=("$f"); done
    IFS="${OLD_IFS}"
  fi
fi

if [ "${#COMPOSE_FILES[@]}" -eq 0 ] || [ -z "${PROJECT}" ] || [ -z "${PROJECT_DIR}" ]; then
  FOUND=""
  COUNT=0
  while IFS= read -r cid; do
    [ -n "${cid}" ] || continue
    if [ -n "${PROJECT}" ] && [ "$(label_of "${cid}" com.docker.compose.project)" != "${PROJECT}" ]; then
      continue
    fi
    # one install can have several control-plane containers over time; count projects, not containers
    if [ -z "${FOUND}" ] || [ "$(label_of "${cid}" com.docker.compose.project)" != "$(label_of "${FOUND}" com.docker.compose.project)" ]; then
      COUNT=$((COUNT + 1))
      FOUND="${cid}"
    fi
  done <<EOF
$(docker ps -a --filter "label=com.docker.compose.service=${CONTROL_PLANE}" --format '{{.ID}}')
EOF
  if [ "${COUNT}" -eq 1 ]; then
    [ -n "${PROJECT}" ] || PROJECT="$(label_of "${FOUND}" com.docker.compose.project)"
    [ -n "${PROJECT_DIR}" ] || PROJECT_DIR="$(label_of "${FOUND}" com.docker.compose.project.working_dir)"
    if [ "${#COMPOSE_FILES[@]}" -eq 0 ]; then
      OLD_IFS="${IFS}"
      IFS=','
      for f in $(label_of "${FOUND}" com.docker.compose.project.config_files); do COMPOSE_FILES+=("$f"); done
      IFS="${OLD_IFS}"
    fi
  elif [ "${COUNT}" -gt 1 ]; then
    die "found more than one Halley install on this machine. Specify one with --project NAME (see 'docker compose ls')."
  fi
fi

[ "${#COMPOSE_FILES[@]}" -gt 0 ] || die "no running Halley install found. Start it first (docker compose -f docker-compose.prod.yml up -d), or name the Compose file with -f."
[ -n "${PROJECT_DIR}" ] || PROJECT_DIR="$(cd "$(dirname "${COMPOSE_FILES[0]}")" && pwd)"
[ -d "${PROJECT_DIR}" ] || die "project folder ${PROJECT_DIR} does not exist on this machine."
for f in "${COMPOSE_FILES[@]}"; do
  [ -f "$f" ] || die "Compose file $f not found."
done
ENV_FILE="${PROJECT_DIR}/.env"

COMPOSE=(docker compose --project-directory "${PROJECT_DIR}")
[ -z "${PROJECT}" ] || COMPOSE+=(-p "${PROJECT}")
for f in "${COMPOSE_FILES[@]}"; do COMPOSE+=(-f "$f"); done
if [ "${#PROFILES[@]}" -gt 0 ]; then
  for p in "${PROFILES[@]}"; do COMPOSE+=(--profile "$p"); done
fi

compose config --quiet || die "the Compose configuration is not valid (see the message above). Nothing was changed."
[ -n "${PROJECT}" ] || PROJECT="$(compose config --format json | sed -n 's/^  "name": "\(.*\)",\{0,1\}$/\1/p' | head -n 1)"
[ -n "${PROJECT}" ] || die "could not determine the Compose project name; pass --project NAME."

ACTIVE_SERVICES=()
read_active_services() {
  ACTIVE_SERVICES=()
  local svc
  while IFS= read -r svc; do
    [ -z "${svc}" ] || ACTIVE_SERVICES+=("${svc}")
  done <<EOF
$(compose config --services)
EOF
}
read_active_services

# The AI developer and the improved version were removed. An install that had them switched on
# still names their profile in .env, and may still have their containers: say what to do.
if [ -f "${ENV_FILE}" ] &&
  sed -n 's/^[[:space:]]*COMPOSE_PROFILES=//p' "${ENV_FILE}" | tr -d "\r\"'" | tr ',' '\n' | grep -qx '[[:space:]]*improvements[[:space:]]*'; then
  warn "COMPOSE_PROFILES in ${ENV_FILE} still contains 'improvements'. That profile no longer exists:"
  warn "the AI developer and the improved version were removed. Remove 'improvements' from"
  warn "COMPOSE_PROFILES (delete the line if it was the only profile). See docs/upgrading.md."
fi
for svc in ${REMOVED_SERVICES}; do
  if [ -n "$(container_of "${svc}")" ]; then
    warn "the old '${svc}' container still exists. It is no longer part of Halley; stop and remove it"
    warn "after this update (docs/upgrading.md, \"Removing the AI developer and improved version\")."
  fi
done
in_list "${CONTROL_PLANE}" "${ACTIVE_SERVICES[@]}" || die "the Compose file has no '${CONTROL_PLANE}' service; is this a Halley install?"

COMPOSE_TEXT="$(printf '%q ' "${COMPOSE[@]}")"
COMPOSE_TEXT="${COMPOSE_TEXT% }"

if [ -z "${MODE}" ]; then
  # `docker compose config` prints service keys at four spaces
  if compose config | grep -q '^    build:'; then MODE=build; else MODE=pull; fi
fi

[ -n "${BACKUP_ROOT}" ] || BACKUP_ROOT="${PROJECT_DIR}/backups"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"

# ------------------------------------------------------------------------------------------------
# Roll back
# ------------------------------------------------------------------------------------------------

if [ "${ROLLBACK}" -eq 1 ]; then
  if [ -z "${NOTE}" ]; then
    LATEST=""
    # the newest update that got as far as fetching new images (folder names sort by time)
    for d in "${BACKUP_ROOT}"/update-*/; do
      if [ -f "${d}note.txt" ] && grep -q '^images_changed=1$' "${d}note.txt"; then LATEST="${d%/}"; fi
    done
    [ -n "${LATEST}" ] || die "no update to roll back was found under ${BACKUP_ROOT}; pass a backup folder: --rollback DIR"
    NOTE="${LATEST}/note.txt"
  fi
  NOTE_DIR="$(dirname "${NOTE}")"
  step "Rolling back to what ran before the update of $(note_get "${NOTE}" created)"
  say "  note: ${NOTE}"

  NOTE_SERVICES=()
  while IFS= read -r svc; do
    [ -z "${svc}" ] || NOTE_SERVICES+=("${svc}")
  done <<EOF
$(sed -n 's/^service\.\(.*\)\.image_id=.*$/\1/p' "${NOTE}")
EOF
  [ "${#NOTE_SERVICES[@]}" -gt 0 ] || die "the note lists no containers; nothing to roll back to."
  for svc in "${NOTE_SERVICES[@]}"; do
    rb_ref="$(note_get "${NOTE}" "service.${svc}.image")"
    rb_sha="$(short "$(note_get "${NOTE}" "service.${svc}.build_sha")")"
    if [ -n "${rb_sha}" ]; then
      say "  ${svc}: back to ${rb_ref} (${rb_sha})"
    else
      say "  ${svc}: back to ${rb_ref}"
    fi
  done
  confirm "Roll back now? People who are editing will be interrupted for about a minute."

  if [ "$(note_get "${NOTE}" env_tag_changed)" = "1" ]; then
    step "Restoring HALLEY_TAG in .env"
    if [ "$(note_get "${NOTE}" env_tag_was_set)" = "1" ]; then
      set_env_file_tag "$(note_get "${NOTE}" env_tag_before)" set
    else
      set_env_file_tag "" unset
    fi
  fi

  step "Pointing the image names back at the earlier images"
  for svc in "${NOTE_SERVICES[@]}"; do
    ref="$(note_get "${NOTE}" "service.${svc}.image")"
    want="$(note_get "${NOTE}" "service.${svc}.image_id")"
    saved="$(note_get "${NOTE}" "service.${svc}.rollback_tag")"
    digest="$(note_get "${NOTE}" "service.${svc}.repo_digest")"
    have="$(docker image inspect --format '{{.Id}}' "${ref}" 2>/dev/null || true)"
    if [ "${have}" = "${want}" ]; then
      say "  ${svc}: ${ref} is already the earlier image"
      continue
    fi
    if docker image inspect "${saved}" >/dev/null 2>&1; then
      run docker image tag "${saved}" "${ref}"
    elif [ -n "${digest}" ]; then
      say "  ${svc}: the saved image is gone from this machine; fetching it again by digest"
      run docker pull "${digest}"
      run docker image tag "${digest}" "${ref}"
    else
      die "${svc}: the earlier image (${want}) is no longer on this machine and cannot be fetched by digest."
    fi
  done

  if ! restart_in_order; then
    say ""
    say "The earlier version did not become healthy. Look at: ${COMPOSE_TEXT} logs --tail 100"
    print_db_restore_help "$(note_get "${NOTE}" db_backup_name)" "${STAMP}"
    exit 1
  fi

  step "Rolled back"
  for svc in "${NOTE_SERVICES[@]}"; do
    cid="$(container_of "${svc}")"
    [ -z "${cid}" ] || say "  ${svc}: $(describe_container "${cid}")"
  done
  if [ "${MODE}" = build ]; then
    say ""
    say "The containers run the earlier images, but the source folder is still at the newer commit."
    say "To stay on the earlier version, check it out again: git -C ${PROJECT_DIR} checkout $(note_get "${NOTE}" git_head)"
  elif [ "$(note_get "${NOTE}" env_tag_changed)" != "1" ]; then
    say ""
    say "The image names on this machine now point at the earlier images. The next"
    say "'docker compose pull' (or run of this script) moves them forward again."
  fi
  if [ -n "$(note_get "${NOTE}" db_backup_name)" ]; then
    say ""
    say "The database was left as it is. Its backup from before the update is in ${NOTE_DIR}"
    say "and in the data volume as /data/backups/$(note_get "${NOTE}" db_backup_name)."
    print_db_restore_help "$(note_get "${NOTE}" db_backup_name)" "${STAMP}"
  fi
  exit 0
fi

# ------------------------------------------------------------------------------------------------
# Update
# ------------------------------------------------------------------------------------------------

step "Halley install"
say "  project:  ${PROJECT} (${PROJECT_DIR})"
say "  files:    ${COMPOSE_FILES[*]}"
say "  services: ${ACTIVE_SERVICES[*]}"
if [ "${MODE}" = build ]; then
  say "  images:   built from the source in ${PROJECT_DIR}"
else
  say "  images:   prebuilt, pulled from the registry"
fi
[ "${DRY_RUN}" -eq 0 ] || say "  DRY RUN: nothing will be changed."

CP_CID="$(container_of "${CONTROL_PLANE}")"
TAG_BEFORE="$(env_file_tag)"
TAG_WAS_SET=0
if env_file_has_tag; then TAG_WAS_SET=1; fi

if [ -n "${NEW_TAG}" ] && [ "${MODE}" = build ]; then
  die "--tag is for prebuilt images; this install builds from source."
fi
if [ "${MODE}" = pull ] && [ -z "${NEW_TAG}" ] && [ -n "${TAG_BEFORE}" ] && [ "${TAG_BEFORE}" != latest ]; then
  warn "HALLEY_TAG is pinned to '${TAG_BEFORE}' in ${ENV_FILE}. A pinned tag never changes, so"
  warn "there will be nothing new to pull. To move to another version, run: ${PROG} --tag <new tag>"
fi

confirm "Update Halley now? People who are editing will be interrupted for about a minute (their drafts are kept)."

# 1. Note what is running --------------------------------------------------------------------------

BACKUP_DIR="${BACKUP_ROOT}/update-${STAMP}"
NOTE="${BACKUP_DIR}/note.txt"
DB_BACKUP_NAME="pre-update-${STAMP}.sqlite"

step "Backup 1 of 2: a note of what is running now"
NOTE_TEXT="# Halley update note. Used by: ${PROG} --rollback ${BACKUP_DIR}
created=${STAMP}
project=${PROJECT}
working_dir=${PROJECT_DIR}
config_files=$(
  IFS=','
  printf '%s' "${COMPOSE_FILES[*]}"
)
mode=${MODE}
env_tag_before=${TAG_BEFORE}
env_tag_was_set=${TAG_WAS_SET}
env_tag_changed=$([ -n "${NEW_TAG}" ] && [ "${NEW_TAG}" != "${TAG_BEFORE}" ] && echo 1 || echo 0)
env_tag_after=${NEW_TAG}"
if [ "${MODE}" = build ] && command -v git >/dev/null 2>&1; then
  NOTE_TEXT="${NOTE_TEXT}
git_head=$(git -C "${PROJECT_DIR}" rev-parse HEAD 2>/dev/null || true)"
fi

RETAG=()
for svc in "${ACTIVE_SERVICES[@]}"; do
  cid="$(container_of "${svc}")"
  if [ -z "${cid}" ]; then
    say "  ${svc}: not created yet"
    continue
  fi
  image="$(docker inspect --format '{{.Config.Image}}' "${cid}")"
  image_id="$(docker inspect --format '{{.Image}}' "${cid}")"
  # the digest under the image's own repository name (the one that can be pulled again), if any
  repo="${image%@*}"
  case "${repo##*/}" in
    *:*) repo="${repo%:*}" ;;
  esac
  digest="$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "${image_id}" 2>/dev/null |
    grep -F "${repo}@" | grep -v "^${ROLLBACK_REPO}/" | head -n 1 || true)"
  saved="${ROLLBACK_REPO}/${svc}:${STAMP}"
  say "  ${svc}: $(describe_container "${cid}")"
  NOTE_TEXT="${NOTE_TEXT}
service.${svc}.image=${image}
service.${svc}.image_id=${image_id}
service.${svc}.repo_digest=${digest}
service.${svc}.build_sha=$(build_sha_of "${cid}")
service.${svc}.rollback_tag=${saved}"
  RETAG+=("${image_id}" "${saved}")
done
if [ -n "${CP_CID}" ]; then
  NOTE_TEXT="${NOTE_TEXT}
db_backup_name=${DB_BACKUP_NAME}"
fi

if [ "${DRY_RUN}" -eq 1 ]; then
  say "  [dry-run] would write ${NOTE}"
else
  mkdir -p "${BACKUP_DIR}"
  chmod 700 "${BACKUP_DIR}"
  printf '%s\n' "${NOTE_TEXT}" >"${NOTE}"
  say "  written: ${NOTE}"
fi
# A second name for each running image, so it is still on this machine (and findable) after the
# image names move to the new version. This adds a name; it copies and removes nothing.
i=0
while [ "$i" -lt "${#RETAG[@]}" ]; do
  run docker image tag "${RETAG[$i]}" "${RETAG[$((i + 1))]}"
  i=$((i + 2))
done

# 2. Back up the database --------------------------------------------------------------------------

# The same mechanism as the control plane's own daily backup (packages/control-plane/src/db-backup.ts):
# VACUUM INTO on a separate read-only connection, which is a consistent copy of a database in use.
# Written under a temporary name, checked, then renamed.
BACKUP_JS='
const fs = require("node:fs"), path = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const dir = process.env.DATA_DIR || "/data";
const src = path.join(dir, "control-plane.sqlite");
const out = path.join(dir, "backups", process.argv[1]);
if (!fs.existsSync(src)) { console.log("NO_DATABASE"); process.exit(0); }
fs.mkdirSync(path.dirname(out), { recursive: true });
const tmp = out + ".tmp";
fs.rmSync(tmp, { force: true });
const db = new DatabaseSync(src, { readOnly: true });
db.exec("PRAGMA busy_timeout = 5000");
const quote = String.fromCharCode(39);
db.exec("VACUUM INTO " + quote + tmp.split(quote).join(quote + quote) + quote);
db.close();
const copy = new DatabaseSync(tmp, { readOnly: true });
const verdict = Object.values(copy.prepare("PRAGMA quick_check").get())[0];
copy.close();
if (verdict !== "ok") { fs.rmSync(tmp, { force: true }); console.error("the copy failed its integrity check: " + verdict); process.exit(1); }
fs.renameSync(tmp, out);
console.log("BACKUP_OK " + fs.statSync(out).size);
'

# Runs a command in the control plane's container when it is up, else in a throwaway container
# of the same image with the same volumes (the database is then not in use at all).
in_control_plane() {
  if [ -n "${CP_CID}" ] && is_running "${CP_CID}"; then
    docker exec -i -u node -e NODE_NO_WARNINGS=1 "${CP_CID}" "$@"
  else
    local program="$1"
    shift
    compose run --rm --no-deps -T --user node -e NODE_NO_WARNINGS=1 --entrypoint "${program}" "${CONTROL_PLANE}" "$@"
  fi
}

step "Backup 2 of 2: the database"
if [ -z "${CP_CID}" ]; then
  say "  ${CONTROL_PLANE} has never been started here, so there is no database yet. Skipped."
elif [ "${DRY_RUN}" -eq 1 ]; then
  say "  [dry-run] would copy the live database to /data/backups/${DB_BACKUP_NAME} in the data volume (VACUUM INTO, then an integrity check)"
  [ "${HOST_COPY}" -eq 0 ] || say "  [dry-run] would copy it to ${BACKUP_DIR}/control-plane.sqlite on this machine"
else
  RESULT="$(in_control_plane node -e "${BACKUP_JS}" "${DB_BACKUP_NAME}")" ||
    die "the database backup failed, so nothing was updated. Nothing else was changed."
  case "${RESULT}" in
    *NO_DATABASE*)
      say "  no database file yet. Skipped."
      ;;
    *BACKUP_OK*)
      SIZE="$(printf '%s\n' "${RESULT}" | sed -n 's/^BACKUP_OK //p' | tail -n 1)"
      say "  in the data volume: /data/backups/${DB_BACKUP_NAME} (${SIZE} bytes, integrity check passed)"
      if [ "${HOST_COPY}" -eq 1 ]; then
        in_control_plane cat "/data/backups/${DB_BACKUP_NAME}" >"${BACKUP_DIR}/control-plane.sqlite" ||
          die "copying the backup to ${BACKUP_DIR} failed, so nothing was updated."
        HOST_SIZE="$(wc -c <"${BACKUP_DIR}/control-plane.sqlite" | tr -d ' ')"
        [ "${HOST_SIZE}" = "${SIZE}" ] ||
          die "the copy in ${BACKUP_DIR} has ${HOST_SIZE} bytes, expected ${SIZE}. Nothing was updated."
        chmod 600 "${BACKUP_DIR}/control-plane.sqlite"
        say "  on this machine:    ${BACKUP_DIR}/control-plane.sqlite"
      fi
      ;;
    *)
      die "the database backup gave an unexpected answer, so nothing was updated: ${RESULT}"
      ;;
  esac
fi

# 3. Get the new images ----------------------------------------------------------------------------

if [ "${MODE}" = pull ]; then
  step "Pulling the new images"
  if [ -n "${NEW_TAG}" ] && [ "${NEW_TAG}" != "${TAG_BEFORE}" ]; then
    # Pull with the new tag first and write it to .env only when every image exists, so a
    # mistyped tag leaves the install exactly as it was.
    run env "HALLEY_TAG=${NEW_TAG}" "${COMPOSE[@]}" pull ||
      die "pulling the images for tag '${NEW_TAG}' failed. Nothing was changed or restarted."
    step "Setting the version"
    set_env_file_tag "${NEW_TAG}" set
  else
    run "${COMPOSE[@]}" pull ||
      die "pulling the images failed. Nothing was restarted; Halley keeps running as it was."
  fi
else
  if [ "${GIT_PULL}" -eq 1 ] && command -v git >/dev/null 2>&1 && git -C "${PROJECT_DIR}" rev-parse --git-dir >/dev/null 2>&1; then
    step "Fetching the new source"
    if [ -n "$(git -C "${PROJECT_DIR}" status --porcelain --untracked-files=no)" ]; then
      die "the source folder has local changes. Commit or undo them, or pass --no-git-pull to build it as it is."
    fi
    run git -C "${PROJECT_DIR}" pull --ff-only ||
      die "could not fetch the new source. Nothing was built or restarted."
  fi
  step "Building the new images"
  BUILD_SHA=""
  if command -v git >/dev/null 2>&1; then
    BUILD_SHA="$(git -C "${PROJECT_DIR}" rev-parse HEAD 2>/dev/null || true)"
  fi
  # The build SHA is baked into every image: Diagnostics and this script compare it.
  if [ -n "${BUILD_SHA}" ] && [ "${DRY_RUN}" -eq 0 ]; then
    run "${COMPOSE[@]}" build --build-arg "HALLEY_BUILD_SHA=${BUILD_SHA}" ||
      die "building the images failed. Nothing was restarted; Halley keeps running as it was."
  elif [ -n "${BUILD_SHA}" ]; then
    say "  [dry-run] would run: ${COMPOSE_TEXT} build --build-arg HALLEY_BUILD_SHA=<the commit after the pull>"
  else
    run "${COMPOSE[@]}" build ||
      die "building the images failed. Nothing was restarted; Halley keeps running as it was."
  fi
fi

# From here on the image names may point at new images: this is a note --rollback can act on.
[ "${DRY_RUN}" -eq 1 ] || printf 'images_changed=1\n' >>"${NOTE}"

# 4. Restart in order, wait for health -------------------------------------------------------------

ROLLBACK_HINT="$0 --rollback ${BACKUP_DIR}"
if ! restart_in_order; then
  say ""
  say "The update did not come up healthy. Nothing was deleted."
  say "  See what is wrong:  ${COMPOSE_TEXT} logs --tail 100"
  say "  Go back:            ${ROLLBACK_HINT}"
  exit 1
fi

# 5. Summary ---------------------------------------------------------------------------------------

step "Done"
if [ "${DRY_RUN}" -eq 1 ]; then
  say "Dry run: nothing was changed. Run without --dry-run to update."
  exit 0
fi
CHANGED=0
for svc in "${ACTIVE_SERVICES[@]}"; do
  cid="$(container_of "${svc}")"
  [ -n "${cid}" ] || continue
  before="$(note_get "${NOTE}" "service.${svc}.image_id")"
  after="$(docker inspect --format '{{.Image}}' "${cid}")"
  if [ "${before}" = "${after}" ]; then
    say "  ${svc}: unchanged ($(describe_container "${cid}"))"
  else
    CHANGED=1
    say "  ${svc}: now $(describe_container "${cid}")"
  fi
done
say ""
if [ "${CHANGED}" -eq 0 ]; then
  say "Halley was already up to date; the containers were left running as they were."
else
  say "Halley is updated and healthy."
fi
say "Check: open Halley -> Admin -> Diagnostics, or <your Halley address>/api/health/doctor"
say ""
say "Backup kept in: ${BACKUP_DIR}"
say "If something is wrong, go back to the version that ran before:"
say "  ${ROLLBACK_HINT}"
say "Backups are never removed by this script; delete old update-* folders (and old"
say "/data/backups/pre-update-*.sqlite files in the data volume) yourself when you no longer need them."
