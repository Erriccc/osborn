#!/bin/sh
# SessionStart: point core.hooksPath at the git hooks. In GitHub Actions they are the DEFAULT BRANCH's copy, extracted
# to a temp folder outside the checkout, so a run cannot edit the hooks it is pushed through (#1033). Elsewhere: .githooks.
# Usage: ci-hooks.sh [project dir]   (CI_HOOKS_DEST overrides the temp folder, for tests)
proj="${1:-${CLAUDE_PROJECT_DIR:-.}}"
if [ "${GITHUB_ACTIONS:-}" = true ]; then
  base="${OSBORN_DEFAULT_BRANCH:-origin/main}"
  dest="${CI_HOOKS_DEST:-${RUNNER_TEMP:-/tmp}/osborn-hooks}"
  if rm -rf "$dest" && mkdir -p "$dest" \
     && git -C "$proj" rev-parse -q --verify "$base" >/dev/null 2>&1 \
     && git -C "$proj" archive "$base" .githooks | tar -x -C "$dest" 2>/dev/null; then
    chmod a+x "$dest"/.githooks/* 2>/dev/null
    git -C "$proj" config core.hooksPath "$dest/.githooks"
    git -C "$proj" config commit.gpgsign false 2>/dev/null || true
    exit 0
  fi
  echo "ci-hooks: could not read .githooks from $base; using the checkout's copy" >&2
fi
git -C "$proj" config core.hooksPath .githooks 2>/dev/null
git -C "$proj" config commit.gpgsign false 2>/dev/null || true
exit 0
