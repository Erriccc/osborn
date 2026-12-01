#!/bin/sh
# Records a finished review for the current commit:
#   .claude/hooks/record-review.sh steward-reviewed   (steward, on CLEAN)
#   .claude/hooks/record-review.sh pre-pr-reviewed    (after the pre-PR review)
# Read by .claude/hooks/pre-pr-gate.py and .githooks/pre-push.
set -eu
[ "$#" -eq 1 ] || { echo "record-review: exactly one argument: steward-reviewed or pre-pr-reviewed" >&2; exit 2; }
case "$1" in
  steward-reviewed|pre-pr-reviewed) ;;
  *) echo "record-review: marker must be steward-reviewed or pre-pr-reviewed" >&2; exit 2 ;;
esac
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "record-review: uncommitted changes; commit first so the review matches HEAD" >&2
  exit 1
fi
sha=$(git rev-parse HEAD)
dest="$(git rev-parse --git-dir)/$1"
echo "$sha" > "$dest"
echo "record-review: wrote $sha to $dest"
