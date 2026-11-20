#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
cd "$fixture"
git init -q
cat > main.tf <<'TF'
output "identity" {
  value = "application"
}
TF
cat > contract.tftest.hcl <<'TF'
run "has_expected_identity" {
  command = plan

  assert {
    condition     = output.identity == "application"
    error_message = "Identity assertion failed."
  }
}
TF
TERRAFORM_DIRECTORIES=. bash "$root/actions/runtime-identity/verify.sh"
sed 's/"application"/"unexpected"/' contract.tftest.hcl > modified.tftest.hcl
mv modified.tftest.hcl contract.tftest.hcl
if TERRAFORM_DIRECTORIES=. bash "$root/actions/runtime-identity/verify.sh"; then exit 1; fi
