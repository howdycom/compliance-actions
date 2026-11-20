# Immutable action references

Supports SOC 2 CC8.1 by checking GitHub Actions workflow and composite-action references. References must use a full commit SHA, immutable container digest or a same-repository path. Requires Ruby with the standard YAML library.

The optional `policy-path` input points to a caller-owned JSON file. Set `action-inputs` to a map of action names to input names and allowed values. Use it to enforce exact tool versions, approved OIDC expression strings, or image attestation options. Set `forbidden-text` to a list of literal strings to reject. Static JSON credentials for the Cloud authentication action are rejected by default. The action has no outputs. Exit status is the result. The reusable workflow needs `contents: read` for checkout.
