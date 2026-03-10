#!/usr/bin/env bash
# scripts/worktree-teardown.sh
#
# Tear down a git worktree created by worktree-create.sh.
# Stops the container, merges .omc artifacts back to primary, removes the worktree.
#
# Usage:
#   ./scripts/worktree-teardown.sh <issue-number>
#   ./scripts/worktree-teardown.sh --epic <epic-number>
#
# Examples:
#   ./scripts/worktree-teardown.sh 95
#   ./scripts/worktree-teardown.sh --epic 42

set -euo pipefail

# --- Parse arguments ---

TYPE="issue"
if [[ "${1:-}" == "--epic" ]]; then
  TYPE="epic"
  shift
fi

NUMBER="${1:?Usage: $0 [--epic] <number>}"
LABEL="${TYPE}-${NUMBER}"
WORKTREE_DIR="${HOME}/dev/dm-${LABEL}"
PROJECT_NAME="dm-${LABEL}"
PRIMARY_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
WORKTREE_VOLUME="${PROJECT_NAME}_data"

if [ ! -d "${WORKTREE_DIR}" ]; then
  echo "ERROR: ${WORKTREE_DIR} does not exist." >&2
  exit 1
fi

# --- Stop container ---

echo "==> Stopping container"
docker compose \
  -f "${PRIMARY_ROOT}/docker-compose.worktree.yml" \
  --project-directory "${WORKTREE_DIR}" \
  --env-file "${WORKTREE_DIR}/.env" \
  -p "${PROJECT_NAME}" down 2>/dev/null || true

# --- Remove worktree-local Docker volume ---

echo "==> Removing worktree data volume (${WORKTREE_VOLUME})"
docker volume rm "${WORKTREE_VOLUME}" 2>/dev/null || true

# --- Merge .omc artifacts back to primary ---
#
# Preserves the resolved/unresolved structure from the worktree.
# Excludes state/ (OMC execution state, primary-owned) and skills/ (global).
# New files are added; existing files in primary are not overwritten.

if [ -d "${WORKTREE_DIR}/.omc" ]; then
  echo "==> Merging .omc artifacts into primary"

  for dir in 01_research 02_plans 03_milestones 04_security-review; do
    src="${WORKTREE_DIR}/.omc/${dir}"
    if [ ! -d "${src}" ]; then continue; fi

    # Count files to move (excluding resolved/ subdir itself)
    file_count=$(find "${src}" -name "*.md" | wc -l | tr -d ' ')
    if [ "${file_count}" -eq 0 ]; then continue; fi

    echo "  ${dir}: ${file_count} file(s)"
    mkdir -p "${PRIMARY_ROOT}/.omc/${dir}/resolved"

    # Copy top-level files (active artifacts) → primary's active dir
    find "${src}" -maxdepth 1 -name "*.md" -exec \
      cp -n {} "${PRIMARY_ROOT}/.omc/${dir}/" \;

    # Copy resolved/ files → primary's resolved dir
    if [ -d "${src}/resolved" ]; then
      find "${src}/resolved" -maxdepth 1 -name "*.md" -exec \
        cp -n {} "${PRIMARY_ROOT}/.omc/${dir}/resolved/" \;
    fi
  done

  echo "  Done. Review artifacts in ${PRIMARY_ROOT}/.omc/"
else
  echo "==> No .omc artifacts found in worktree (skipping)"
fi

# --- Remove worktree ---

echo "==> Removing worktree"
git -C "${PRIMARY_ROOT}" worktree remove "${WORKTREE_DIR}" --force

echo ""
echo "Worktree for ${TYPE} #${NUMBER} removed."
echo ""
echo "Artifacts merged to ${PRIMARY_ROOT}/.omc/"
echo "Branch '$(git -C "${PRIMARY_ROOT}" branch --list "feat/${TYPE}-${NUMBER}*" | head -1 | tr -d ' *')' still exists locally."
echo "Delete it when done: git branch -d feat/${TYPE}-${NUMBER}"
