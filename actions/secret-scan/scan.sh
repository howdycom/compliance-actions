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

[[ $(git rev-parse --is-shallow-repository) == false ]]
policy=(--ignore-gitleaks-allow)
if [[ -n ${CONFIG_PATH:-} ]]; then
  [[ -f $CONFIG_PATH ]]
  policy+=(--config "$CONFIG_PATH")
else
  # Override discovery of caller-provided configuration.
  unset GITLEAKS_CONFIG
  export GITLEAKS_CONFIG_TOML=
  policy+=(--config "$GITHUB_ACTION_PATH/default.toml")
fi
if [[ -n ${IGNORE_PATH:-} ]]; then
  [[ -f $IGNORE_PATH ]]
  policy+=(--gitleaks-ignore-path "$IGNORE_PATH")
else
  policy+=(--gitleaks-ignore-path "$GITHUB_ACTION_PATH/empty.ignore")
fi
if [[ ${ALLOW_INLINE:-false} == true ]]; then
  policy=("${policy[@]:1}")
fi

case "${SCAN_MODE:-history}" in
  history) scan git --log-opts='--all --remerge-diff' . ;;
  range)
    [[ ${BASE_SHA:-} =~ ^[0-9a-f]{40}$ ]]
    git cat-file -e "${BASE_SHA}^{commit}"
    scan dir .
    scan git --log-opts="--remerge-diff ${BASE_SHA}..HEAD" .
    ;;
  *) exit 1 ;;
esac
