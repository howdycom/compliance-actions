# Security

Report a vulnerability through GitHub private vulnerability reporting on this
repository: Security → Advisories → Report a vulnerability. Do not open a
public issue, and do not include tokens or private repository content.

## Design

- **No pull request code runs with write access.** `merge-gate` only reads the
  GitHub API and writes one commit status. Run it only from triggers that use
  the base branch's workflow file (`pull_request_target`, `workflow_run`,
  `push`, `schedule`, `workflow_dispatch`), as `examples/merge-gate.yml` does.
  On `pull_request` a branch could edit the workflow and use
  `statuses: write` to fake the check.
- **The policy comes from the base branch.** It is read through the API at the
  base commit, never from the pull request, and the policy file plus every
  workflow and action definition are protected: a pull request that changes
  them fails the gate until it goes through your normal review and bypass
  process.
- **Fail closed.** A missing, skipped, cancelled, stale or failed required run
  is never success. Earlier success is replaced with `pending` before each
  evaluation. Rate limits and GitHub outages leave the status `pending`.
- **No runtime dependencies.** The JavaScript actions use only Node 24 and
  `fetch`; nothing is installed when they run. Gitleaks is downloaded with a
  SHA-256 pinned in `secret-scan/action.yml`, not read from the release.
- **Untrusted text is neutralized** before it is logged, so file names, job
  names and API messages cannot inject workflow commands.
- **No organization data lives here.** Buckets, service accounts, workload
  identity providers and Slack channels are inputs; keep them in your own
  repository variables and secrets.
- Pin these actions to a full commit SHA.
