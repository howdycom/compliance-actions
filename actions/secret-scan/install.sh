#!/usr/bin/env bash
set -euo pipefail
version=8.30.1
case "$(uname -s):$(uname -m)" in
  Linux:x86_64) arch=x64; sum=551f6fc83ea457d62a0d98237cbad105af8d557003051f41f3e7ca7b3f2470eb ;;
  Linux:aarch64) arch=arm64; sum=e4a487ee7ccd7d3a7f7ec08657610aa3606637dab924210b3aee62570fb4b080 ;;
  *) echo 'Unsupported runner platform' >&2; exit 1 ;;
esac
dir=$(mktemp -d "${RUNNER_TEMP:?}/gitleaks.XXXXXX")
archive="gitleaks_${version}_linux_${arch}.tar.gz"
curl --proto '=https' --fail --silent --show-error --location \
  "https://github.com/gitleaks/gitleaks/releases/download/v${version}/$archive" \
  --output "$dir/$archive"
printf '%s  %s\n' "$sum" "$dir/$archive" | sha256sum --check --status
tar -xzf "$dir/$archive" -C "$dir" gitleaks
rm "$dir/$archive"
printf '%s\n' "$dir" >> "$GITHUB_PATH"
