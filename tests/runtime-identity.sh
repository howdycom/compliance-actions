#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
cd "$fixture"
git init -q
cp "$root/tests/fixtures/terraform/"*.tf "$root/tests/fixtures/terraform/"*.hcl .
TERRAFORM_DIRECTORIES=. bash "$root/actions/runtime-identity/verify.sh"
sed 's/"application"/"unexpected"/' contract.tftest.hcl > modified.tftest.hcl
mv modified.tftest.hcl contract.tftest.hcl
if TERRAFORM_DIRECTORIES=. bash "$root/actions/runtime-identity/verify.sh"; then exit 1; fi
