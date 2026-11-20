#!/usr/bin/env bash
set -euo pipefail

git check-ref-format "refs/heads/$SOURCE_BRANCH" || exit 1
git check-ref-format "refs/heads/$TARGET_BRANCH" || exit 1
number=$(gh pr list --repo "$GITHUB_REPOSITORY" --base "$TARGET_BRANCH" --head "$SOURCE_BRANCH" \
  --state open --limit 1 --json number --jq '.[0].number') || exit 1
case "$number" in
  ''|null) printf 'locked=false\npull-number=\n' >> "$GITHUB_OUTPUT" ;;
  *)
    [[ $number =~ ^[1-9][0-9]*$ ]] || exit 1
    printf 'locked=true\npull-number=%s\n' "$number" >> "$GITHUB_OUTPUT"
    ;;
esac
