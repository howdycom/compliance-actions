# Read deployment lock

Supports SOC 2 CC8.1 by retrieving an authoritative deploy-lock decision for release coordination. It reads status from the configured branch and walks first-parent history when necessary.

| Input | Default | Meaning |
| --- | --- | --- |
| source-branch | Required | Branch on which the lock is managed. |
| status-context | Required | Exact GitHub commit status context. |
| token | Required | GitHub token with `contents: read` and `statuses: read`. |

The `state` output is `pending` for a closed lock or `success` for an open lock. The `source-sha` output identifies the commit carrying the decision. Consumers should block on any other outcome, including API failure or missing state. Calls make no changes. Administrative operations and publication of commit statuses remain the caller’s responsibility.
