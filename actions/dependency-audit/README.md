# Dependency audit counts

Supports SOC 2 CC7.1 by comparing dependency advisories to allowed counts. Requires Node.js and a complete npm or pnpm JSON audit report with `metadata.vulnerabilities`. Write the report to a caller-controlled file without printing it.

| Input | Default | Meaning |
| --- | --- | --- |
| report-path | Required | Caller’s audit JSON file. |
| baseline-path | Empty | Optional JSON severity map or object with a `vulnerabilities` severity map. Missing severity limits default to zero. |

Exit status is the result. No outputs, credentials or permissions are needed by the composite. The caller controls registry access, dependency scope, evidence handling and alerts.

The reusable workflow can run the audit itself. It supports `package-manager` (npm or pnpm), `pnpm-version` (exact version for pnpm), `node-version` (default 24), `directory` (default repository root), `scope` (production or all), and `baseline-path` relative to the lockfile directory. It needs `contents: read` for checkout. The runner composite expects Node and the configured package manager to be available. Raw audit output is deleted and omitted from logs. Select the registry appropriate for your dependencies before relying on the result.

Use the `exceptions` composite when policy requires advisory-level approval. It takes `production-report`, `full-report`, and `exceptions-path`, and requires Node 24. Pass npm audit JSON and a caller-owned JSON object with an `exceptions` array. Each entry has an ID, package name, advisory IDs, owner, approver, approval date and expiry date. Open high or critical advisories and expired exceptions fail the check. The action logs counts only and has no outputs or token permissions.

Use the `python` composite to audit registry dependencies across tracked uv lockfiles, including development and marker variants. It needs Python 3.12 and pip-audit. The bundled hash-locked requirements can be used to set up audit tooling. Pass a required `output-path` for the validated inventory. Unsupported sources, skipped packages, incomplete responses, and advisories fail the check. Caller workflows own lock freshness, registry access and evidence retention.

Use the `image` composite to evaluate a Trivy v2 JSON image report supplied through `report-path`. It needs Python 3.12. It requires a populated package inventory and a supported runtime OS, and fails on end-of-life runtimes and fixable high or critical advisories. The caller controls image building, scanner configuration, and evidence retention. Both composites log counts and status without advisory details, and need no token or permissions beyond the caller's checkout.

The Python reusable workflow uses a fresh runner and installs the bundled auditor in an isolated environment. Its `check-lock-freshness` input defaults to true. The Python composite can enable the same freshness check with an existing uv installation and can opt into isolated tooling with `install-auditor`. The workflow needs checkout read access and keeps generated results on the runner.
