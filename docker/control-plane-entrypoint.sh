#!/usr/bin/env bash
set -euo pipefail

DATA_DIR="${DATA_DIR:-/data}"

if [ "$(id -u)" -eq 0 ]; then
  mkdir -p "${DATA_DIR}" "${DATA_DIR}/git-mirror"
  chown node:node "${DATA_DIR}" "${DATA_DIR}/git-mirror"
  # Durable evidence (log files, crash notes, restart counts), shared with the workspaces container
  if [ -n "${HALLEY_LOG_DIR:-}" ]; then
    mkdir -p "${HALLEY_LOG_DIR}"
    chown node:node "${HALLEY_LOG_DIR}"
    find "${HALLEY_LOG_DIR}" -mindepth 1 -maxdepth 1 -not -user node -exec chown -R node:node {} + 2>/dev/null || true
  fi
  while IFS= read -r -d '' entry; do
    chown -R node:node "${entry}"
  done < <(find "${DATA_DIR}" -mindepth 1 -maxdepth 2 -not -user node -print0 2>/dev/null || true)
  exec gosu node /usr/bin/tini -- "$0" "$@"
fi

git config --global --add safe.directory '*'
exec node /app/packages/control-plane/dist/index.js
