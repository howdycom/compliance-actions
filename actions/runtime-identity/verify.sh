#!/usr/bin/env bash
set -euo pipefail

root=$(git rev-parse --show-toplevel)
terraform -chdir="$root" version >/dev/null
while IFS= read -r directory; do
  [[ -n $directory ]]
  target=$(cd -- "$root/$directory" && pwd -P)
  if [[ $target != "$root" && $target != "$root/"* ]]; then
    echo 'Terraform directory is outside the repository.' >&2
    exit 1
  fi
  terraform -chdir="$target" fmt -check -recursive
  terraform -chdir="$target" init -backend=false -input=false -no-color
  terraform -chdir="$target" validate -no-color
  terraform -chdir="$target" test -no-color
done <<< "${TERRAFORM_DIRECTORIES:?}"
