#!/usr/bin/env bash
set -euo pipefail

paths=$(mktemp)
trap 'rm -f "$paths"' EXIT
git ls-files -z > "$paths"

if [[ -n ${BASE_SHA:-} ]]; then
  [[ $BASE_SHA =~ ^[0-9a-f]{40}$ ]]
  [[ $(git rev-parse --is-shallow-repository) == false ]]
  git cat-file -e "${BASE_SHA}^{commit}"
  git log -z --no-renames --diff-filter=A --name-only --pretty=format: \
    "${BASE_SHA}..HEAD" >> "$paths"
fi

status=0
while IFS= read -r -d '' path; do
  case "${path##*/}" in
    tfplan|tfplan.*|*.tfplan|*.tfplan.*|.terraform.tfstate.lock.info|*.tfstate|*.tfstate.*|crash.log|crash.*.log|*.tfvars|*.tfvars.json)
      allowed=false
      while IFS= read -r exception; do
        if [[ $path == "$exception" ]]; then
          allowed=true
          break
        fi
      done <<< "${ALLOWED_PATHS:-}"
      if [[ $allowed == false ]]; then
        printf 'Generated Terraform artifact recorded in Git: %q\n' "$path" >&2
        status=1
      fi
      ;;
  esac
done < "$paths"
exit "$status"
