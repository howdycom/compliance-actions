#!/usr/bin/env bash
set -euo pipefail

case "$GITHUB_EVENT_NAME" in
  push|schedule|workflow_dispatch) ;;
  *) echo 'Evidence export requires a trusted branch run.' >&2; exit 1 ;;
esac
[[ $GITHUB_REF == "$TRUSTED_REF" && $TRUSTED_REF == refs/heads/* ]] || exit 1
[[ $BUCKET =~ ^[a-z0-9][a-z0-9._-]+[a-z0-9]$ ]] || exit 1
[[ $PREFIX =~ ^[a-zA-Z0-9_-]+(/[a-zA-Z0-9_-]+)*$ ]] || exit 1
[[ $GITHUB_RUN_ID =~ ^[0-9]+$ && $GITHUB_RUN_ATTEMPT =~ ^[0-9]+$ ]] || exit 1
[[ $GITHUB_SHA =~ ^[a-f0-9]{40}$ ]] || exit 1
[[ -d $EVIDENCE_DIR && ! -L $EVIDENCE_DIR ]] || exit 1

log=$(mktemp)
trap 'rm -f "$log"' EXIT
file_list=$(find "$EVIDENCE_DIR" ! -type d ! -type f -print -quit 2>"$log")
if [[ -n $file_list ]]; then
  echo 'Evidence contains a link or unsupported file type.' >&2
  exit 1
fi
file_list=$(find "$EVIDENCE_DIR" -type f -print -quit 2>"$log")
[[ -n $file_list ]] || exit 1

destination="gs://$BUCKET/$PREFIX/$(date -u +%Y/%m)/$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT-$GITHUB_SHA/"
if ! gcloud storage cp --quiet --recursive --ignore-symlinks --if-generation-match=0 \
  "$EVIDENCE_DIR/*" "$destination" >"$log" 2>&1; then
  echo 'Evidence upload failed.' >&2
  exit 1
fi
echo 'Evidence uploaded.'
