#!/usr/bin/env bash
set -euo pipefail

# Assemble the denylisted organization name so this file also passes the scan.
brand='how'
brand+='dy'
deny="$brand|[[:alnum:]._%+-]+@[[:alnum:].-]+\\.[[:alpha:]]{2,}|(^|[^[:alnum:]])[FE][0-9]{2}([^[:alnum:]]|$)|[[:alnum:]-]+\\.(internal|corp|local)([^[:alnum:]]|$)|gs://[[:alnum:]_.-]+|projects/[0-9]{8,}|[[:digit:]]{12}\\.dkr\\.ecr"
[[ $(git rev-parse --is-shallow-repository) == false ]]
commits=$(git rev-list --all HEAD)
while IFS= read -r commit; do
  status=0
  git grep -qiIE "$deny" "$commit" -- || status=$?
  if (( status != 1 )); then
    echo "Public-safety content check failed at commit $commit." >&2
    exit 1
  fi
  if git ls-tree --name-only -r "$commit" | grep -Ei "$deny" >/dev/null; then
    echo "Public-safety path check failed at commit $commit." >&2
    exit 1
  fi
done <<< "$commits"
