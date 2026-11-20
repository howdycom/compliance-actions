# Secret scan

Supports SOC 2 CC6.1 and CC7.1 by scanning a Git checkout with checksum-pinned Gitleaks.

| Input | Default | Meaning |
| --- | --- | --- |
| scan-mode | history | Scan every fetched ref, set range to scan the current tree and new commits, or set event to select the range from the GitHub event. |
| base-sha | Empty | Required commit SHA for range mode. |
| head-sha | Empty | Exact head commit for commit-range mode. |
| manual-base-branch | Empty | Required branch for a manual event scan. |
| config-path | Empty | Optional caller-owned scanner config. |
| ignore-path | Empty | Optional caller-owned fingerprint file. |
| allow-inline | false | Set to true to honor inline suppressions. |

Exit status is the result. No outputs or credentials are needed. The reusable workflow needs `contents: read` for checkout. Use full Git history on Linux x64 or ARM64. Logs give a generic failure message and omit finding details.

Event mode uses the PR base SHA, the previous push SHA, or the merge base with the configured branch on manual dispatch. It fails closed when the base is unavailable or the event is unsupported.

Use commit-range to scan only Git changes between two exact commits, including merge resolutions. An empty or all-zero base scans every commit reachable from the explicit head, which supports new-branch pushes. This mode does not scan the checked-out tree.
