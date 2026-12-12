#!/bin/sh
# SessionStart: point core.hooksPath at the git hooks. In GitHub Actions they are the DEFAULT BRANCH's copy, extracted
# to a temp folder outside the checkout, so a run cannot edit the hooks it is pushed through (#1033). Elsewhere: .githooks.
# It lives under .claude/hooks because the CI guard protects that folder: a run able to rewrite this script
# would have SessionStart execute its version next time, before any PreToolUse hook.
# Usage: ci-hooks.sh [project dir]   (CI_HOOKS_DEST overrides the temp folder, for tests)
proj="${1:-${CLAUDE_PROJECT_DIR:-.}}"
if [ "${GITHUB_ACTIONS:-}" = true ]; then
  base="${OSBORN_DEFAULT_BRANCH:-origin/main}"
  dest="${CI_HOOKS_DEST:-${RUNNER_TEMP:-/tmp}/osborn-hooks}"
  if rm -rf "$dest" && mkdir -p "$dest" \
     && git -C "$proj" rev-parse -q --verify "$base" >/dev/null 2>&1 \
     && git -C "$proj" archive "$base" .githooks | tar -x -C "$dest" 2>/dev/null \
     && [ -f "$dest/.githooks/pre-push" ]; then
    # tar is last in the pipe and exits 0 even when git archive found no .githooks, so the chain has to be told what
    # success looks like. Without this, core.hooksPath is pointed at an empty folder and every git hook silently stops.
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
