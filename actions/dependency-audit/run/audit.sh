#!/usr/bin/env bash
set -euo pipefail
cd -- "${AUDIT_DIRECTORY:?}" || exit 1
case "$PACKAGE_MANAGER" in
  npm)
    [[ -f package-lock.json ]] || exit 1
    command=(npm audit --package-lock-only --ignore-scripts --json)
    case "$SCOPE" in production) command+=(--omit=dev);; all) ;; *) exit 1;; esac
    ;;
  pnpm)
    [[ -f pnpm-lock.yaml ]] || exit 1
    command=(pnpm audit --json)
    case "$SCOPE" in production) command+=(--prod);; all) ;; *) exit 1;; esac
    ;;
  *) echo 'Unsupported audit package manager.' >&2; exit 1 ;;
esac

report=$(mktemp)
trap 'rm -f "$report"' EXIT
status=0
"${command[@]}" >"$report" 2>/dev/null || status=$?
if (( status > 1 )); then
  echo 'Dependency audit could not complete.' >&2
  exit 1
fi
node "$GITHUB_ACTION_PATH/../check.mjs" "$report" "${BASELINE_PATH:-}"
