# Migration guide

1. Capture current workflow names, job names, status contexts, triggers and filters. Record the app that publishes each required status.
2. Add the shared checks on a pull request using a full commit SHA. Use distinct shadow job names and keep the new checks outside the required ruleset during evaluation. Configure any exceptions in your repository and review changes to those files.
3. Compare passing runs and controlled failures on the same commit. Exercise missing base history, skipped jobs and cancellation where applicable. Confirm fork behavior and credential boundaries.
4. Keep existing job names by invoking a composite action inside the existing job. If you switch to reusable jobs, record the displayed check names and have your branch ruleset owner update them.
5. Remove redundant local code after parity passes. To roll back, restore the previous workflow and scripts or repin the last validated SHA.

Private distribution requires Actions access settings that allow the consumer to read the shared actions. Scope distribution before enabling it. Replace the placeholders in the example with your chosen distribution repository.

For a shared policy file, set `gate-config-path` to a caller-owned JSON file with one `controls` array, such as `{"controls":["iac-guard","secret-scan"]}`. Explicit boolean inputs can enable extra controls. Keep required controls in the protected base or in a trusted caller workflow. On a pull request, the gate reads the config from the base commit. Tool flags, exception files and branch triggers remain caller inputs.
