# Dependency audit counts

Supports SOC 2 CC7.1 by comparing dependency advisories to allowed counts. Requires Node.js and a complete npm or pnpm JSON audit report with `metadata.vulnerabilities`. Write the report to a caller-controlled file without printing it.

| Input | Default | Meaning |
| --- | --- | --- |
| report-path | Required | Caller’s audit JSON file. |
| baseline-path | Empty | Optional JSON severity map or object with a `vulnerabilities` severity map. Missing severity limits default to zero. |

Exit status is the result. No outputs, credentials or permissions are needed by the composite. The caller controls registry access, dependency scope, evidence handling and alerts.

The reusable workflow can run the audit itself. It supports `package-manager` (npm or pnpm), `pnpm-version` (exact version for pnpm), `node-version` (default 24), `directory` (default repository root), `scope` (production or all), and `baseline-path` relative to the lockfile directory. It needs `contents: read` for checkout. The runner composite expects Node and the configured package manager to be available. Raw audit output is deleted and omitted from logs. Select the registry appropriate for your dependencies before relying on the result.

Use the `exceptions` composite when policy requires advisory-level approval. It takes `production-report`, `full-report`, and `exceptions-path`, and requires Node 24. Pass npm audit JSON and a caller-owned JSON object with an `exceptions` array. Each entry has an ID, package name, advisory IDs, owner, approver, approval date and expiry date. Open high or critical advisories and expired exceptions fail the check. The action logs counts only and has no outputs or token permissions.
