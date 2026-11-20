#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export PATH="$fixture:$PATH"
export AUDIT_DIRECTORY=$fixture
export GITHUB_ACTION_PATH="$root/actions/dependency-audit/run"
export PACKAGE_MANAGER=npm SCOPE=production
export INVOCATION="$fixture/command"
touch "$fixture/package-lock.json" "$fixture/pnpm-lock.yaml"
cat > "$fixture/npm" <<'MOCK'
#!/usr/bin/env bash
printf '%s\n' "$*" > "$INVOCATION"
printf '{"metadata":{"vulnerabilities":{"high":%d}}}\n' "${COUNT:-0}"
exit "${AUDIT_STATUS:-0}"
MOCK
chmod +x "$fixture/npm"
cp "$fixture/npm" "$fixture/pnpm"
audit="$GITHUB_ACTION_PATH/audit.sh"
bash "$audit"
grep -Fxq 'audit --package-lock-only --ignore-scripts --json --omit=dev' "$INVOCATION"
PACKAGE_MANAGER=pnpm bash "$audit"
grep -Fxq 'audit --json --prod' "$INVOCATION"
if COUNT=1 AUDIT_STATUS=1 bash "$audit"; then exit 1; fi
if AUDIT_STATUS=2 bash "$audit"; then exit 1; fi
rm "$INVOCATION" "$fixture/package-lock.json"
if bash "$audit"; then exit 1; fi
[[ ! -e $INVOCATION ]]
