#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export PATH="$fixture:$PATH"
export EVIDENCE_DIR="$fixture/evidence"
export GITHUB_EVENT_NAME=schedule GITHUB_REF=refs/heads/release TRUSTED_REF=refs/heads/release
export BUCKET=example-archive PREFIX=audits/check GITHUB_RUN_ID=123 GITHUB_RUN_ATTEMPT=2
export GITHUB_SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
export RESULTS="$fixture/result"
mkdir "$EVIDENCE_DIR"
printf '%s\n' synthetic > "$EVIDENCE_DIR/a.json"
cat > "$fixture/gcloud" <<'MOCK'
#!/usr/bin/env bash
printf '%s\n' "$@" > "$RESULTS"
[[ ${UPLOAD_FAIL:-false} == false ]]
MOCK
chmod +x "$fixture/gcloud"
upload="$root/actions/evidence-export/export.sh"
bash "$upload"
grep -Fxq -- '--if-generation-match=0' "$RESULTS"
grep -Fxq "gs://$BUCKET/$PREFIX/$(date -u +%Y/%m)/123-2-$GITHUB_SHA/" "$RESULTS"
if UPLOAD_FAIL=true bash "$upload"; then exit 1; fi
rm "$RESULTS"
if GITHUB_EVENT_NAME=pull_request bash "$upload"; then exit 1; fi
if GITHUB_REF=refs/heads/feature bash "$upload"; then exit 1; fi
ln -s "$fixture/result" "$EVIDENCE_DIR/link"
if bash "$upload"; then exit 1; fi
[[ ! -e $RESULTS ]]
