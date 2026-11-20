#!/usr/bin/env bash
set -euo pipefail

root=$(git rev-parse --show-toplevel)
log=$(mktemp)
trap 'rm -f "$log"' EXIT

run_terraform() {
  local target=$1 operation=$2
  shift 2
  if ! terraform -chdir="$target" "$operation" "$@" >"$log" 2>&1; then
    printf 'Terraform %s failed.\n' "$operation" >&2
    return 1
  fi
}

run_terraform "$root" version
while IFS= read -r directory; do
  [[ -n $directory ]]
  target=$(cd -- "$root/$directory" && pwd -P)
  if [[ $target != "$root" && $target != "$root/"* ]]; then
    echo 'Terraform directory is outside the repository.' >&2
    exit 1
  fi
  run_terraform "$target" fmt -check -recursive
  run_terraform "$target" init -backend=false -input=false -no-color
  run_terraform "$target" validate -no-color
  run_terraform "$target" test -no-color
done <<< "${TERRAFORM_DIRECTORIES:?}"
