# Immutable action references

Supports SOC 2 CC8.1 by checking GitHub Actions workflow and composite-action references. References must use a full commit SHA, immutable container digest or a same-repository path. Requires Ruby with the standard YAML library.

No inputs or outputs. Exit status is the result. The reusable workflow needs `contents: read` for checkout. The checker does not assess dependency hashes or cloud federation policy.
