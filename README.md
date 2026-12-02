# Compliance actions

Reusable GitHub Actions for SOC 2 style change-management and supply-chain
controls. Each one is small, has no dependencies to install, and keeps
organization details (buckets, accounts, channels) in the calling repository.

| Action | Control | Runs on |
| --- | --- | --- |
| [`merge-gate`](#merge-gate) | A pull request merges only when every required workflow, job and status succeeded on its current commit, and it did not change the checks themselves | `pull_request_target`, `workflow_run`, `push` |
| [`action-pin-check`](#action-pin-check) | Every `uses:` is pinned to a full commit SHA or image digest | pull requests |
| [`secret-scan`](#secret-scan) | No secrets in the tree or in the new commits (Gitleaks, checksum-pinned) | pull requests, pushes |
| [`terraform-artifact-guard`](#terraform-artifact-guard) | No Terraform state, plans, crash logs or variable files committed, even briefly | pull requests |
| [`dependency-audit`](#dependency-audit) | Known-vulnerable dependencies never rise above a checked-in baseline; exceptions expire | pull requests, weekly |
| [`docs-check`](#docs-check) | Every control page states its status and owner | pull requests |
| [`evidence-manifest`](#evidence-manifest) | Evidence folders carry a SHA-256 manifest tied to a commit | anywhere |
| [`evidence-publish`](#evidence-publish) | Evidence is copied to write-once Google Cloud Storage with workload identity | scheduled runs |
| [`failure-alert`](#failure-alert) | An owner hears when a scheduled control fails | scheduled runs |

## Quick start

1. Copy [`examples/compliance-checks.yml`](examples/compliance-checks.yml) to
   `.github/workflows/` and delete the jobs you do not need.
2. Copy [`examples/merge-gate.yml`](examples/merge-gate.yml) to
   `.github/workflows/` and [`examples/merge-gate.json`](examples/merge-gate.json)
   to `.github/compliance/merge-gate.json`. List your required workflows in both.
3. Optionally copy [`examples/compliance-scheduled.yml`](examples/compliance-scheduled.yml)
   for the weekly audit, evidence and alert.
4. Merge to the default branch, then make the **`soc2/merge-gate`** commit
   status required in branch protection or a ruleset.

Pin every action to the release's full commit SHA, for example
`howdycom/compliance-actions/merge-gate@<sha> # v1.0.0`. The examples write
`@v1` only to stay readable.

## merge-gate

Publishes one commit status, `soc2/merge-gate` by default. It is green only
when, for the pull request's current head commit:

- the branch contains the current base commit (turn off with `require-up-to-date: false`);
- no changed file matches the policy's `protected-paths` (workflows, actions,
  CODEOWNERS and the policy itself by default) — those changes go through your
  normal review and admin bypass, not through the gate;
- every applicable required workflow's newest run for this commit and base
  succeeded, and every named job in it succeeded on the newest attempt;
- every `required-statuses` context's newest status is `success`.

Missing, skipped, cancelled or stale evidence is never success. While runs are
still in progress the status stays `pending`; the `workflow_run` trigger
re-evaluates when each finishes.

### Policy file

Read from the **base branch** at the current base commit.

```json
{
  "required": [
    { "workflow": ".github/workflows/ci.yml", "jobs": ["Lint", "Test (24)"] },
    { "workflow": ".github/workflows/secret-scan.yml", "always": true },
    { "workflow": ".github/workflows/docs.yml", "paths": ["docs/**"] },
    { "workflow": ".github/workflows/deploy-lock.yml", "event": "pull_request_target" }
  ],
  "required-statuses": ["deploy-lock"],
  "protected-paths": [".github/workflows/**", ".github/actions/**", ".github/CODEOWNERS"]
}
```

| Key | Meaning |
| --- | --- |
| `workflow` | Workflow file path. |
| `event` | `pull_request` (default) or `pull_request_target`. |
| `jobs` | Exact job names as shown in the Checks tab, including matrix suffixes such as `Test (24)`. Omit to require every job of the run to succeed or be skipped, with at least one success. Naming jobs is stricter: a renamed or removed job fails. |
| `branches`, `branches-ignore`, `paths`, `paths-ignore` | Copy the workflow's own `on.pull_request` filters, so the gate only waits for runs GitHub will start. Supports `*`, `**`, `?` and `!`. |
| `always` | Required even when the filters would not select the pull request. |
| `required-statuses` | Commit status contexts that must be `success`. |
| `protected-paths` | Paths a gated pull request may not change. The policy file is always included. |

### Inputs

| Input | Default | |
| --- | --- | --- |
| `base-branch` | (required) | Branch whose pull requests are gated. |
| `policy-path` | `.github/compliance/merge-gate.json` | |
| `status-context` | `soc2/merge-gate` | |
| `require-up-to-date` | `true` | |
| `pr-number` | | Evaluate one pull request. |
| `github-token` | `${{ github.token }}` | Needs `actions: read`, `contents: read`, `pull-requests: read`, `statuses: write`. |

Output `result`: `success`, `pending`, `failure` or `skipped`. A policy
failure is published as a failed status while the job itself stays green, so
one stale branch does not turn a base-branch push red; API errors fail the job.

Pull requests from forks are matched by their head repository because GitHub
does not associate fork runs with the pull request.

## action-pin-check

Scans `.github/workflows`, `.github/actions` and a root `action.yml`. Local
`./`, `../` and `$/` (same repository) references are allowed, `run:` block bodies are skipped, and inline `{ uses: ... }` steps are checked. Inputs: `paths`, `include-root-action`, `allow`
(owner/repo patterns allowed to float, for example your own org).

## secret-scan

Composite action. Installs Gitleaks 8.30.1 with a pinned SHA-256, scans the
working tree and the commits the event introduces (pull request base to head,
push before to after, or merge base with `base-ref` otherwise). Needs
`actions/checkout` with `fetch-depth: 0`. Inputs: `config`, `base-ref`,
`scan-files`, `scan-history`. Linux runners only.

## terraform-artifact-guard

Rejects tracked `*.tfstate*`, `tfplan*`, `*.tfplan*`, `crash*.log`,
`*.tfvars(.json)` and `.terraform/`. On pull requests it also rejects a file
added and later deleted in the branch, since a history-preserving merge would
keep it. Needs `fetch-depth: 0`. Inputs: `allow` (exact paths you track on
purpose), `extra-patterns`.

## dependency-audit

Runs `npm audit --omit=dev` or `pnpm audit --prod` (or reads `report-file`)
and compares counts by severity against a baseline:

```json
{
  "floors": { "critical": 0, "high": 0, "moderate": 0, "low": 0, "info": 0 },
  "allow": [{ "advisory": "GHSA-xxxx-xxxx-xxxx", "expires": "2027-03-31", "reason": "..." }]
}
```

A finding is skipped only when every advisory behind it has an unexpired
`allow` entry; expired entries count again. For several packages, put floors
under `"packages": { "<name>": { ... } }` and set `baseline-key`. Inputs:
`baseline-file`, `baseline-key`, `package-manager`, `scope` (`prod` or `all`),
`working-directory`, `count-by`, `report-file`, `evidence-directory`.
`count-by: auto` counts per package (npm) or per advisory (pnpm) and honours
`allow`; `count-by: summary` uses the report's `metadata.vulnerabilities`
totals and ignores `allow`. Use the unit your floors were recorded in. Outputs `regressed`
and `counts`.

## docs-check

Every Markdown page in `directory` needs `**Status:** …` and `**Owner:** …`
lines (configurable with `required-fields`). Status must start with one of
`status-values`; `UNASSIGNED` or `TBD` values warn. Start from
[`templates/control-page.md`](templates/control-page.md).

## evidence-manifest

`mode: write` writes `manifest.json` with the commit, time, SHA-256 and size of
every file, and `complete: false` (failing the step) when a `required-files`
entry is missing. `mode: verify` re-hashes and fails on any change, extra or
missing file.

## evidence-publish

Composite action: verifies the manifest, authenticates with workload identity
federation, and copies the folder to
`gs://<bucket>/<prefix>/YYYY/MM/DD/<run>-<attempt>-<sha>/` with `--no-clobber`.
Give the service account object create but not overwrite or delete, and keep
the provider, account and bucket in repository variables. The job needs
`id-token: write`.

## failure-alert

Posts to Slack with `chat.postMessage`. Inputs: `slack-bot-token` (from a
secret), `channel-id` (from a variable), optional `message`.

## Development

```sh
npm test   # Node 24+, no install needed
```

## License

MIT
