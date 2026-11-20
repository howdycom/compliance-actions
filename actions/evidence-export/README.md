# Evidence export

Supports SOC 2 CC7.1 and CC8.1 by archiving vetted evidence in Cloud Storage. The reusable workflow downloads the named artifact from the current run and exchanges GitHub OIDC credentials for a short-lived cloud identity. The caller owns evidence validation, bucket retention, IAM and the provider’s repository, ref and workflow restrictions.

| Input | Default | Meaning |
| --- | --- | --- |
| trusted-ref | Required | Full trusted branch ref. Export accepts push, schedule and manual runs on that ref. |
| bucket | Required | Destination bucket name. |
| prefix | Required | Destination path prefix. |
| artifact | Required for reusable workflow | Exact artifact name from the current workflow run. |
| allow-missing-artifact | false | Permit export to skip when artifact download fails. |
| directory | Required for composite | Directory containing vetted files. |

There are no outputs. The reusable workflow needs `contents: read` for private action source and `id-token: write` plus the `workload-identity-provider` and `service-account` workflow secrets. The composite expects a configured Cloud SDK. Grant the cloud identity create access only to the intended bucket or prefix. Exports use a month and run-attempt/commit suffix and reject overwriting existing objects. The upload command’s output is withheld from workflow logs.
