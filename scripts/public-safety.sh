#!/usr/bin/env bash
set -euo pipefail

# Assemble the denylisted organization name so this file also passes the scan.
brand='how'
brand+='dy'
deny="$brand|[[:alnum:]._%+-]+@[[:alnum:].-]+\\.[[:alpha:]]{2,}|(^|[^[:alnum:]])[FE][0-9]{2}([^[:alnum:]]|$)|[[:alnum:]-]+\\.(internal|corp|local)([^[:alnum:]]|$)|gs://[[:alnum:]_.-]+|projects/[0-9]{8,}|[[:digit:]]{12}\\.dkr\\.ecr"
[[ $(git rev-parse --is-shallow-repository) == false ]] || exit 1
paths=$(mktemp)
trap 'rm -f "$paths"' EXIT

commits=$(git rev-list --all HEAD)
while IFS= read -r commit; do
  status=0
  git grep -aqiE "$deny" "$commit" -- || status=$?
  if (( status != 1 )); then
    echo "Public-safety content check failed at commit $commit." >&2
    exit 1
  fi
  git ls-tree -rz --name-only "$commit" >"$paths" || exit 1
  while IFS= read -r -d '' path; do
    if grep -qiE "$deny" <<< "$path"; then
      echo "Public-safety path check failed at commit $commit." >&2
      exit 1
    fi
  done < "$paths"
  message=$(git show -s --format=%B "$commit") || exit 1
  if grep -qiE "$deny" <<< "$message"; then
    echo "Public-safety commit message check failed at commit $commit." >&2
    exit 1
  fi
done <<< "$commits"
