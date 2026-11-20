# Terraform artifact guard

Supports SOC 2 CC6.1 and CC8.1 by detecting Terraform state, plans, crash logs and variable files committed to Git.

| Input | Default | Meaning |
| --- | --- | --- |
| base-sha | Empty | Commit to compare against for add-then-delete detection. Use the pull request base SHA. |
| allowed-paths | Empty | Exact repository-relative exceptions, one per line. |

Exit status is the result. No outputs or credentials are needed. The reusable workflow needs `contents: read` for checkout. The composite action expects a checkout with full history for range checks.
