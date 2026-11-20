#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT

export TIP_SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
export OLD_SHA=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
export GITHUB_REPOSITORY=sample/project
export GITHUB_EVENT_NAME=pull_request
export GITHUB_SHA="$TIP_SHA"
export GITHUB_OUTPUT="$fixture/output"
export SOURCE_BRANCH=release
export STATUS_CONTEXT=release-lock
export PATH="$fixture:$PATH"

cat > "$fixture/gh" <<'GH'
#!/usr/bin/env bash
set -eu
case "$2" in
  */git/ref/heads/release) printf '%s\n' "$TIP_SHA" ;;
  */"$TIP_SHA"/status) printf '{"statuses":[{"context":"unrelated","state":"success"},{"context":"release-lock","state":"%s"}]}\n' "${TIP_STATE:-failure}" ;;
  */"$OLD_SHA"/status)
    [[ ${API_ERROR:-false} == false ]] || exit 1
    printf '{"statuses":[{"context":"release-lock","state":"%s"}]}\n' "${OLD_STATE:-pending}"
    ;;
  */"$TIP_SHA") printf '%s\n' "$OLD_SHA" ;;
  */"$OLD_SHA") printf '\n' ;;
  *) exit 1 ;;
esac
GH
chmod +x "$fixture/gh"

run() {
  : > "$GITHUB_OUTPUT"
  bash "$root/actions/deploy-lock/read.sh"
}
TIP_STATE=success run
grep -Fxq 'state=success' "$GITHUB_OUTPUT"
grep -Fxq "source-sha=$TIP_SHA" "$GITHUB_OUTPUT"
run
grep -Fxq 'state=pending' "$GITHUB_OUTPUT"
grep -Fxq "source-sha=$OLD_SHA" "$GITHUB_OUTPUT"
GITHUB_EVENT_NAME=push BEFORE_SHA="$OLD_SHA" run
grep -Fxq "source-sha=$OLD_SHA" "$GITHUB_OUTPUT"
if OLD_STATE=error run; then exit 1; fi
if API_ERROR=true run; then exit 1; fi

export TARGET_BRANCH=production
cat > "$fixture/gh" <<'GH'
#!/usr/bin/env bash
[[ $* == "pr list --repo sample/project --base production --head release --state open --limit 1 --json number --jq .[0].number" ]] || exit 1
[[ ${API_ERROR:-false} == false ]] || exit 1
printf '%s\n' "${PULL_NUMBER-null}"
GH
pr_lock="$root/actions/deploy-lock/pull-request/read.sh"
: > "$GITHUB_OUTPUT"
bash "$pr_lock"
grep -Fxq 'locked=false' "$GITHUB_OUTPUT"
: > "$GITHUB_OUTPUT"
PULL_NUMBER=42 bash "$pr_lock"
grep -Fxq 'locked=true' "$GITHUB_OUTPUT"
grep -Fxq 'pull-number=42' "$GITHUB_OUTPUT"
if PULL_NUMBER=unknown bash "$pr_lock"; then exit 1; fi
if SOURCE_BRANCH='invalid ref' bash "$pr_lock"; then exit 1; fi
if API_ERROR=true bash "$pr_lock"; then exit 1; fi
