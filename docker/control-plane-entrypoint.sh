#!/usr/bin/env bash
set -euo pipefail

DATA_DIR="${DATA_DIR:-/data}"

if [ "$(id -u)" -eq 0 ]; then
  mkdir -p "${DATA_DIR}" "${DATA_DIR}/git-mirror"
  chown node:node "${DATA_DIR}" "${DATA_DIR}/git-mirror"
  while IFS= read -r -d '' entry; do
    chown -R node:node "${entry}"
  done < <(find "${DATA_DIR}" -mindepth 1 -maxdepth 2 -not -user node -print0 2>/dev/null || true)
  # Self-improvement only: the builds volume shared with the developer and the canary. A new,
  # empty volume belongs to root; the control plane writes canary-control.json into it. Only the
  # top level is touched, the builds themselves belong to the developer container (same uid).
  if [ -n "${HALLEY_BUILDS_DIR:-}" ] && [ -d "${HALLEY_BUILDS_DIR}" ]; then
    chown node:node "${HALLEY_BUILDS_DIR}"
  fi
  exec gosu node /usr/bin/tini -- "$0" "$@"
fi

git config --global --add safe.directory '*'
exec node /app/packages/control-plane/dist/index.js
