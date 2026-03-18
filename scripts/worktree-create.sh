#!/usr/bin/env bash
# scripts/worktree-create.sh
#
# Create a git worktree for working on a GitHub issue or epic in isolation.
# Shares ChromaDB, Ollama, and Docling from the primary stack.
# Always copies primary's SQLite database for consistency.
#
# Usage:
#   ./scripts/worktree-create.sh <issue-number> [branch-name]
#   ./scripts/worktree-create.sh --epic <epic-number> [branch-name]
#
# Examples:
#   ./scripts/worktree-create.sh 95
#   ./scripts/worktree-create.sh 95 feat/issue-95-my-feature
#   ./scripts/worktree-create.sh --epic 42
#   ./scripts/worktree-create.sh --epic 42 feat/epic-42-window-manager
#
# When building a new container in the worktree, be sure to run:
# npm run build && docker compose -f docker-compose.worktree.yml up -d --build

set -euo pipefail

# --- Parse arguments ---

TYPE="issue"
if [[ "${1:-}" == "--epic" ]]; then
  TYPE="epic"
  shift
fi

NUMBER="${1:?Usage: $0 [--epic] <number> [branch-name]}"
BRANCH="${2:-feat/${TYPE}-${NUMBER}}"
LABEL="${TYPE}-${NUMBER}"
WORKTREE_DIR="${HOME}/dev/dm-${LABEL}"
PROJECT_NAME="dm-${LABEL}"
PRIMARY_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PRIMARY_VOLUME="daemon-master_data"
WORKTREE_VOLUME="${PROJECT_NAME}_data"

# --- Preflight checks ---

if [ ! -f "${PRIMARY_ROOT}/.env" ]; then
  echo "ERROR: ${PRIMARY_ROOT}/.env not found. Copy .env.example and configure it first." >&2
  exit 1
fi

if ! docker network inspect daemon-master_internal >/dev/null 2>&1; then
  echo "ERROR: Primary stack network 'daemon-master_internal' not found." >&2
  echo "       Start the primary stack first: docker compose up -d" >&2
  exit 1
fi

if [ -d "${WORKTREE_DIR}" ]; then
  echo "ERROR: ${WORKTREE_DIR} already exists." >&2
  exit 1
fi

# --- Find a free host port (starting at 3002) ---

PORT=3002
while nc -z localhost "${PORT}" 2>/dev/null; do
  PORT=$((PORT + 1))
done

# --- Create worktree ---

echo "==> Creating worktree: ${WORKTREE_DIR} (branch: ${BRANCH})"
# Attach to existing branch if present, otherwise create it from master
git -C "${PRIMARY_ROOT}" worktree add "${WORKTREE_DIR}" "${BRANCH}" 2>/dev/null || \
  git -C "${PRIMARY_ROOT}" worktree add -b "${BRANCH}" "${WORKTREE_DIR}" master

# --- Install dependencies and build ---

echo "==> Installing dependencies (Node 22)"
cd "${WORKTREE_DIR}"
source ~/.nvm/nvm.sh && nvm use 22
npm install --silent

echo "==> Building"
npm run build && docker compose -f docker-compose.worktree.yml up -d --build

# --- Create .env for worktree ---

echo "==> Creating .env (port ${PORT}, project ${PROJECT_NAME})"
cp "${PRIMARY_ROOT}/.env" "${WORKTREE_DIR}/.env"

# Helper: set or replace a key in .env
set_env() {
  local key="$1" val="$2" file="$3"
  if grep -q "^${key}=" "${file}"; then
    sed -i "s|^${key}=.*|${key}=${val}|" "${file}"
  else
    # Add a newline only if the file is non-empty and doesn't already end with one.
    # $(tail -c1 file) strips trailing newlines via command substitution — empty means file ends with \n.
    [[ -s "${file}" && "$(tail -c1 "${file}")" != "" ]] && printf '\n' >> "${file}"
    printf '%s=%s\n' "${key}" "${val}" >> "${file}"
  fi
}

set_env PORT              "${PORT}"                        "${WORKTREE_DIR}/.env"
set_env COMPOSE_PROJECT_NAME "${PROJECT_NAME}"             "${WORKTREE_DIR}/.env"
set_env ALLOWED_ORIGINS   "http://localhost:${PORT}"       "${WORKTREE_DIR}/.env"

# --- Create volumes and copy SQLite database from primary ---
#
# Use --no-start so compose creates the named volumes (including data) before we copy
# into them. This avoids the "volume not created by Docker Compose" warning.

echo "==> Creating volumes"
docker compose \
  -f "${PRIMARY_ROOT}/docker-compose.worktree.yml" \
  --project-directory "${WORKTREE_DIR}" \
  --env-file "${WORKTREE_DIR}/.env" \
  -p "${PROJECT_NAME}" up --no-start --build

echo "==> Copying SQLite database from primary (${PRIMARY_VOLUME} -> ${WORKTREE_VOLUME})"
docker run --rm \
  -v "${PRIMARY_VOLUME}:/src:ro" \
  -v "${WORKTREE_VOLUME}:/dst" \
  alpine sh -c "cp -a /src/. /dst/"

# --- Seed Claude config volume ---
#
# Claude CLI writes debug logs to ~/.claude/debug/ on every invocation. If that directory
# is missing, the very first write fails with ENOENT, aborting execution before any API
# call is made. The result event has is_error=false and no text, so the app gets a silent
# blank response with no error surfaced.
#
# appuser inside the container is uid=100, gid=101 (appgroup).

WORKTREE_CLAUDE_VOLUME="${PROJECT_NAME}_claude-config"

echo "==> Seeding Claude config volume (${WORKTREE_CLAUDE_VOLUME})"
docker run --rm \
  -v "${WORKTREE_CLAUDE_VOLUME}:/claude" \
  alpine sh -c "mkdir -p /claude/debug && chown -R 100:101 /claude && chmod 700 /claude && chmod 755 /claude/debug"

if [ -f "${HOME}/.claude/.credentials.json" ]; then
  docker run --rm \
    -v "${HOME}/.claude:/hostclaude:ro" \
    -v "${WORKTREE_CLAUDE_VOLUME}:/claude" \
    alpine sh -c "cp /hostclaude/.credentials.json /claude/.credentials.json && chmod 600 /claude/.credentials.json && chown 100:101 /claude/.credentials.json"
  echo "   OAuth credentials copied from host ~/.claude/.credentials.json"
else
  echo "   WARNING: ~/.claude/.credentials.json not found on host."
  echo "   You will need to run 'claude login' in the container after it starts."
fi

# --- Start worktree container ---

echo "==> Starting container (shares primary chromadb/ollama/docling)"
docker compose \
  -f "${PRIMARY_ROOT}/docker-compose.worktree.yml" \
  --project-directory "${WORKTREE_DIR}" \
  --env-file "${WORKTREE_DIR}/.env" \
  -p "${PROJECT_NAME}" start

# --- Done ---

echo ""
echo "Worktree ready."
echo ""
echo "  Type:    ${TYPE} #${NUMBER}"
echo "  App:     http://localhost:${PORT}"
echo "  Dir:     ${WORKTREE_DIR}"
echo "  Branch:  ${BRANCH}"
echo "  Project: ${PROJECT_NAME}"
echo ""
if [ ! -f "${HOME}/.claude/.credentials.json" ]; then
  echo "Authenticate Claude CLI in the worktree container (credentials not found on host):"
  echo "  docker exec -it ${PROJECT_NAME}-daemon-master-1 claude login"
  echo ""
fi
echo "Open in VS Code:"
echo "  code ${WORKTREE_DIR}"
