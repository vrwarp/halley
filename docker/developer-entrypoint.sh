#!/usr/bin/env bash
set -euo pipefail

DATA_DIR="${DATA_DIR:-/data/developer}"
HALLEY_BUILDS_DIR="${HALLEY_BUILDS_DIR:-${DATA_DIR}/builds}"

if [ "$(id -u)" -eq 0 ]; then
  mkdir -p "${DATA_DIR}" "${HALLEY_BUILDS_DIR}"
  chown node:node "${DATA_DIR}" "${HALLEY_BUILDS_DIR}"

  # Fast O(top-level) check, as in the workspaces image: only repair entries that are not owned by
  # node (a fresh or migrated volume); never walk the node_modules of every build on a restart.
  while IFS= read -r -d '' entry; do
    chown -R node:node "${entry}"
  done < <(find "${DATA_DIR}" "${HALLEY_BUILDS_DIR}" -mindepth 1 -maxdepth 2 -not -user node -print0 2>/dev/null || true)

  exec gosu node /usr/bin/tini -- "$0" "$@"
fi

git config --global --add safe.directory '*'

exec node /app/packages/developer/dist/index.js
