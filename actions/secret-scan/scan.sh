#!/usr/bin/env bash
set -euo pipefail

scan() {
  local log status=0
  log=$(mktemp)
  gitleaks "$@" --redact=100 --no-banner --no-color --log-level warn \
    "${policy[@]}" > "$log" 2>&1 || status=$?
  if grep -Eq '(^|[[:space:]])(ERR|FTL|error|fatal)([[:space:]]|$)' "$log"; then
    status=1
  fi
  rm -f "$log"
  if (( status != 0 )); then
    printf 'Secret scan failed or detected a finding (exit %d).\n' "$status" >&2
  fi
  return "$status"
}

[[ $(git rev-parse --is-shallow-repository) == false ]] || exit 1
policy=(--ignore-gitleaks-allow)
if [[ -n ${CONFIG_PATH:-} ]]; then
  [[ -f $CONFIG_PATH ]] || exit 1
  policy+=(--config "$CONFIG_PATH")
else
  # Override discovery of caller-provided configuration.
  unset GITLEAKS_CONFIG
  export GITLEAKS_CONFIG_TOML=
  policy+=(--config "$GITHUB_ACTION_PATH/default.toml")
fi
if [[ -n ${IGNORE_PATH:-} ]]; then
  [[ -f $IGNORE_PATH ]] || exit 1
  policy+=(--gitleaks-ignore-path "$IGNORE_PATH")
else
  policy+=(--gitleaks-ignore-path "$GITHUB_ACTION_PATH/empty.ignore")
fi
if [[ ${ALLOW_INLINE:-false} == true ]]; then
  policy=("${policy[@]:1}")
fi

scan_range() {
  local base=$1
  [[ $base =~ ^[a-f0-9]{40}$ ]] || return 1
  git cat-file -e "${base}^{commit}" || return 1
  scan dir . || return 1
  scan git --log-opts="--remerge-diff ${base}..HEAD" .
}

case "${SCAN_MODE:-history}" in
  history) scan git --log-opts='--all --remerge-diff' . ;;
  range) scan_range "${BASE_SHA:-}" ;;
  commit-range)
    [[ ${HEAD_SHA:-} =~ ^[a-f0-9]{40}$ ]] || exit 1
    git cat-file -e "${HEAD_SHA}^{commit}" || exit 1
    if [[ -z ${BASE_SHA:-} || $BASE_SHA == 0000000000000000000000000000000000000000 ]]; then
      scan git --log-opts="--remerge-diff $HEAD_SHA" .
    else
      [[ $BASE_SHA =~ ^[a-f0-9]{40}$ ]] || exit 1
      git cat-file -e "${BASE_SHA}^{commit}" || exit 1
      scan git --log-opts="--remerge-diff $BASE_SHA..$HEAD_SHA" .
    fi
    ;;
  event)
    case "${GITHUB_EVENT_NAME:-}" in
      pull_request) scan_range "${PR_BASE_SHA:-}" ;;
      push) scan_range "${PUSH_BEFORE_SHA:-}" ;;
      workflow_dispatch)
        git check-ref-format "refs/heads/${MANUAL_BASE_BRANCH:-}" || exit 1
        merge_base=$(git merge-base HEAD "refs/remotes/origin/$MANUAL_BASE_BRANCH") || exit 1
        scan_range "$merge_base"
        ;;
      *) exit 1 ;;
    esac
    ;;
  *) exit 1 ;;
esac
