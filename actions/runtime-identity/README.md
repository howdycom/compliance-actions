# Runtime identity validation

Supports SOC 2 CC6.1 and CC8.1 by running the caller’s Terraform identity contract tests without a remote backend. Provide contract assertions and mocked providers in the consuming repository.

| Input | Default | Meaning |
| --- | --- | --- |
| terraform-version | Required | Exact Terraform release. |
| directories | Required | One repository-relative Terraform directory per line. |

Exit status is the result. No outputs or cloud credentials are needed. The reusable workflow needs `contents: read` for checkout. Run on an isolated runner with no ambient cloud credentials. Terraform tests and providers are caller code and can perform operations permitted by the environment.
