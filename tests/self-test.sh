#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
cd "$fixture"
git init -q -b fixture
git config user.name 'Test Contributor'
git config user.email test
git commit --allow-empty -qm baseline
base=$(git rev-parse HEAD)
check="$root/actions/iac-guard/check.sh"
bash "$check"
touch state.tfstate
git add state.tfstate
git commit -qm add
if bash "$check"; then exit 1; fi
ALLOWED_PATHS=state.tfstate bash "$check"
git rm -q state.tfstate
git commit -qm delete
bash "$check"
if BASE_SHA="$base" bash "$check"; then exit 1; fi
ALLOWED_PATHS=state.tfstate BASE_SHA="$base" bash "$check"
if BASE_SHA=invalid bash "$check"; then exit 1; fi

export GITHUB_ACTION_PATH="$root/actions/secret-scan"
scan="$GITHUB_ACTION_PATH/scan.sh"
bash "$scan"
cat > "$fixture/fixture.toml" <<'TOML'
[[rules]]
id = "fixture"
description = "Synthetic scanner fixture"
regex = '''fixture_[0-9]{6}'''
TOML
printf '%s%s\n' fixture_ 123456 > value.txt
git add value.txt
git commit -qm 'Add scanner fixture'
if CONFIG_PATH=fixture.toml bash "$scan"; then exit 1; fi
git rm -q value.txt
git commit -qm 'Remove scanner fixture'
if CONFIG_PATH=fixture.toml SCAN_MODE=range BASE_SHA="$base" bash "$scan"; then exit 1; fi
if CONFIG_PATH=missing bash "$scan"; then exit 1; fi
head=$(git rev-parse HEAD)
if CONFIG_PATH=fixture.toml SCAN_MODE=commit-range HEAD_SHA="$head" BASE_SHA="$base" bash "$scan"; then exit 1; fi
if CONFIG_PATH=fixture.toml SCAN_MODE=commit-range HEAD_SHA="$head" BASE_SHA=0000000000000000000000000000000000000000 bash "$scan"; then exit 1; fi
CONFIG_PATH=fixture.toml SCAN_MODE=commit-range HEAD_SHA="$head" BASE_SHA="$head" bash "$scan"
if SCAN_MODE=commit-range HEAD_SHA=missing bash "$scan"; then exit 1; fi
git update-ref refs/remotes/origin/fixture "$base"
if CONFIG_PATH=fixture.toml SCAN_MODE=event GITHUB_EVENT_NAME=pull_request PR_BASE_SHA="$base" bash "$scan"; then exit 1; fi
if CONFIG_PATH=fixture.toml SCAN_MODE=event GITHUB_EVENT_NAME=push PUSH_BEFORE_SHA="$base" bash "$scan"; then exit 1; fi
if CONFIG_PATH=fixture.toml SCAN_MODE=event GITHUB_EVENT_NAME=workflow_dispatch MANUAL_BASE_BRANCH=fixture bash "$scan"; then exit 1; fi
if SCAN_MODE=event GITHUB_EVENT_NAME=push PUSH_BEFORE_SHA=0000000000000000000000000000000000000000 bash "$scan"; then exit 1; fi
SCAN_MODE=event GITHUB_EVENT_NAME=push PUSH_BEFORE_SHA="$(git rev-parse HEAD)" bash "$scan"

bash "$root/scripts/public-safety.sh"
brand='how'
brand+='dy'
clean_commit=$(git rev-parse HEAD)
printf '\000%s\000\n' "$brand" > private.txt
git add private.txt
git commit -qm 'Add private fixture'
git rm -q private.txt
git commit -qm 'Remove private fixture'
if bash "$root/scripts/public-safety.sh"; then exit 1; fi

git checkout -q --detach "$clean_commit"
git branch -D fixture >/dev/null
path=$'fixture\n'
path+="$brand"
touch "$path"
git add "$path"
git commit -qm 'Add path fixture'
if bash "$root/scripts/public-safety.sh"; then exit 1; fi

git checkout -q --detach "$clean_commit"
git commit --allow-empty -qm "$brand"
if bash "$root/scripts/public-safety.sh"; then exit 1; fi

check="$root/actions/dependency-audit/check.mjs"
printf '%s\n' '{"metadata":{"vulnerabilities":{"low":1}}}' > audit.json
printf '%s\n' '{"vulnerabilities":{"low":1}}' > baseline.json
node "$check" audit.json baseline.json
if node "$check" audit.json; then exit 1; fi
printf '%s\n' '{"error":{"code":"UNAVAILABLE"}}' > audit.json
if node "$check" audit.json baseline.json; then exit 1; fi

mkdir -p .github/workflows
cat > .github/workflows/fixture.yml <<'YAML'
jobs:
  test:
    steps:
      - { uses: "./actions/example" }
YAML
ruby "$root/actions/supply-chain/check.rb"
cat >> .github/workflows/fixture.yml <<'YAML'
      - { uses: "publisher/example@v1" }
YAML
if ruby "$root/actions/supply-chain/check.rb"; then exit 1; fi

cat > .github/workflows/fixture.yml <<'YAML'
jobs:
  test:
    steps:
      - uses: publisher/example@cccccccccccccccccccccccccccccccccccccccc
        with:
          attestation: true
YAML
printf '%s\n' '{"action-inputs":{"publisher/example":{"attestation":[true]}}}' > policy.json
POLICY_PATH=policy.json ruby "$root/actions/supply-chain/check.rb"
printf '%s\n' '{"action-inputs":{"publisher/example":{"attestation":[false]}}}' > policy.json
if POLICY_PATH=policy.json ruby "$root/actions/supply-chain/check.rb"; then exit 1; fi
printf '%s\n' '{"forbidden-text":["publisher/example"]}' > policy.json
if POLICY_PATH=policy.json ruby "$root/actions/supply-chain/check.rb"; then exit 1; fi
printf '%s\n' '{"unexpected":true}' > policy.json
if POLICY_PATH=policy.json ruby "$root/actions/supply-chain/check.rb"; then exit 1; fi
