# Read deployment lock

Supports SOC 2 CC8.1 by retrieving an authoritative deploy-lock decision for release coordination. It reads status from the configured branch and walks first-parent history when necessary.

| Input | Default | Meaning |
| --- | --- | --- |
| source-branch | Required | Branch on which the lock is managed. |
| status-context | Required | Exact GitHub commit status context. |
| token | Required | GitHub token with `contents: read` and `statuses: read`. |

The `state` output is `pending` for a closed lock or `success` for an open lock. The `source-sha` output identifies the commit carrying the decision. Consumers should block on any other outcome, including API failure or missing state. Calls make no changes. Administrative operations and publication of commit statuses remain the caller’s responsibility.

Use the `pull-request` composite or `deploy-lock-pull-request.yml` reusable workflow when an open release pull request represents the lock. Supply the exact `source-branch` and `target-branch`. The `locked` output is true when a matching PR exists, and `pull-number` identifies it. API and validation errors fail the check. The composite takes a token with `pull-requests: read`. The reusable workflow uses the caller token and needs that permission plus `contents: read` to access the private action source. The caller decides which commits receive a status.
