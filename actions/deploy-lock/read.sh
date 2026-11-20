#!/usr/bin/env bash
set -euo pipefail

is_sha() {
  [[ $1 =~ ^[a-f0-9]{40}$ ]]
}

lock_state() {
  gh api "repos/$GITHUB_REPOSITORY/commits/$1/status" |
    jq -r --arg context "$STATUS_CONTEXT" '[.statuses[] | select(.context == $context)][0].state // ""'
}

ref=$(jq -rn --arg ref "${SOURCE_BRANCH:?}" '$ref | @uri')
tip=$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/$ref" --jq '.object.sha')
is_sha "$tip"
candidate=$tip

# On a push to the source branch, start from the previous tip if the
# new tip has yet to receive an authoritative status.
if [[ $GITHUB_EVENT_NAME == push && $tip == "$GITHUB_SHA" &&
  -n ${BEFORE_SHA:-} && -n ${BEFORE_SHA//0/} ]]; then
  state=$(lock_state "$tip") || exit 1
  case "$state" in
    pending|success) ;;
    *) candidate=$BEFORE_SHA ;;
  esac
fi

for ((hop = 0; hop < 50; hop++)); do
  is_sha "$candidate"
  state=$(lock_state "$candidate") || exit 1
  case "$state" in
    pending|success)
      printf 'state=%s\nsource-sha=%s\n' "$state" "$candidate" >> "$GITHUB_OUTPUT"
      exit 0
      ;;
  esac
  candidate=$(gh api "repos/$GITHUB_REPOSITORY/commits/$candidate" --jq '.parents[0].sha // ""')
  [[ -n $candidate ]] || break
done
echo 'No authoritative deployment lock status was found.' >&2
exit 1
