# Dependency audit counts

Supports SOC 2 CC7.1 by comparing dependency advisories to allowed counts. Requires Node.js and a complete npm or pnpm JSON audit report with `metadata.vulnerabilities`. Write the report to a caller-controlled file without printing it.

| Input | Default | Meaning |
| --- | --- | --- |
| report-path | Required | Caller’s audit JSON file. |
| baseline-path | Empty | Optional JSON severity map or object with a `vulnerabilities` severity map. Missing severity limits default to zero. |

Exit status is the result. No outputs, credentials or permissions are needed by the composite. The caller controls registry access, dependency scope, evidence handling and alerts.
