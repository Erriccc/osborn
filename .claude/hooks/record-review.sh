#!/bin/sh
# Records a finished review for the current commit:
#   .claude/hooks/record-review.sh steward-reviewed   (steward, on CLEAN)
#   .claude/hooks/record-review.sh pre-pr-reviewed    (after the pre-PR review)
#   .claude/hooks/record-review.sh pre-pr-findings-open (fix rounds ran out: draft PR only)
# or the id of the comment this run posted, the only one it may then edit (write-once):
#   .claude/hooks/record-review.sh comment-id <digits>
# Read by .claude/hooks/pre-pr-gate.py and .githooks/pre-push.
set -eu
if [ "${1:-}" = comment-id ]; then
  [ "$#" -eq 2 ] || { echo "record-review: comment-id takes exactly one id" >&2; exit 2; }
  case "$2" in ''|*[!0-9]*) echo "record-review: the comment id is digits only" >&2; exit 2 ;; esac
  dest="$(git rev-parse --git-dir)/osborn-comment-id"
  if [ -e "$dest" ] && [ "$(cat "$dest")" != "$2" ]; then
    echo "record-review: this run already recorded comment $(cat "$dest"); it is not re-pointed" >&2
    exit 1
  fi
  echo "$2" > "$dest"
  echo "record-review: wrote comment id $2 to $dest"
  exit 0
fi
[ "$#" -eq 1 ] || { echo "record-review: exactly one argument: steward-reviewed, pre-pr-reviewed or pre-pr-findings-open" >&2; exit 2; }
case "$1" in
  steward-reviewed|pre-pr-reviewed|pre-pr-findings-open) ;;
  *) echo "record-review: marker must be steward-reviewed, pre-pr-reviewed or pre-pr-findings-open" >&2; exit 2 ;;
esac
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "record-review: uncommitted changes; commit first so the review matches HEAD" >&2
  exit 1
fi
sha=$(git rev-parse HEAD)
dest="$(git rev-parse --git-dir)/$1"
echo "$sha" > "$dest"
echo "record-review: wrote $sha to $dest"
