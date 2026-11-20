#!/usr/bin/env bash
set -euo pipefail

locks=$(mktemp)
trap 'rm -f "$locks"' EXIT
git ls-files -z '*uv.lock' > "$locks" || exit 1
[[ -s $locks ]] || exit 1
while IFS= read -r -d '' lock; do
  [[ -f $lock && ! -L $lock ]] || exit 1
  uv lock --check --directory "$(dirname -- "$lock")" || exit 1
done < "$locks"
