#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
cd "$fixture"
git init -q
mkdir -p project
cat > project/pyproject.toml <<'TOML'
[project]
name = "lock-fixture"
version = "1.0.0"
requires-python = ">=3.12"
TOML
uv lock --offline --directory project
git add project/uv.lock
bash "$root/actions/dependency-audit/python/check-locks.sh"
sed 's/1\.0\.0/2.0.0/' project/pyproject.toml > project/changed.toml
mv project/changed.toml project/pyproject.toml
if bash "$root/actions/dependency-audit/python/check-locks.sh"; then exit 1; fi
