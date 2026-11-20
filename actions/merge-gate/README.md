# Evaluate merge evidence

Supports SOC 2 CC8.1 by evaluating evidence tied to an exact pull request revision. Requires Node.js. The composite takes a required `evidence-path` input and needs no GitHub token or permissions.

The snapshot is JSON with `number`, `head`, `base`, `current` (the current pull request API object), `statusContext`, `statuses` (newest first), `requirements` (workflow path mapped to an event and a list of job names), and `runs` (workflow run API objects, with a `jobs` array on relevant completed runs). It returns a passing exit status only for complete, successful evidence. The exported evaluation function distinguishes success, pending, and error.

Use this component from a trusted controller. The caller supplies policy from the protected base, verifies workflow definitions, fetches and paginates GitHub data, and revalidates the current revision before publishing a status. Keep the evidence snapshot outside untrusted checkout paths and omit it from logs and artifacts.

The composite and the reusable workflow expose `state` and `reason`. Set `enforce` to false for a report-only trial. The reusable workflow accepts an `artifact` containing `evidence.json` from a trusted job in the same run, and needs contents read access for the private action source. It uses no write permissions. If a collector's data cannot be retained in GitHub artifacts, call the composite in that collector's job with a temporary file instead.
