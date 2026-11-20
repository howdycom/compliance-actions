# Compliance actions

Reusable GitHub Actions for preventive controls that support SOC 2.

| Control | Related criteria |
| --- | --- |
| [Terraform artifact guard](actions/iac-guard/README.md) | CC6.1, CC8.1 |
| [Dependency audit counts](actions/dependency-audit/README.md) | CC7.1 |
| [Immutable action references](actions/supply-chain/README.md) | CC8.1 |
| [Runtime identity validation](actions/runtime-identity/README.md) | CC6.1, CC8.1 |
| [Deployment lock reader](actions/deploy-lock/README.md) | CC8.1 |
| [Merge evidence evaluation](actions/merge-gate/README.md) | CC8.1 |
| [Evidence export](actions/evidence-export/README.md) | CC7.1, CC8.1 |
| [Secret scanning](actions/secret-scan/README.md) | CC6.1, CC7.1 |

Copy the [example caller](examples/compliance.yml) into your workflows and replace the repository and full commit SHA placeholders. Inputs are declared in the called workflows. Set branch and event filters in the caller. Review the [migration guide](MIGRATION.md) before making a check required.

The aggregate job fails if an enabled control has any result other than success. It also fails when no control is enabled. The workflow token needs only read access to checkout.

Protect your release branch with pull request reviews and require the public-safety and aggregate test checks. Set the actual owner in CODEOWNERS inside your fork if needed. Protect release tags and keep versioned release notes. Publish an immutable patch tag such as `v1.0.0` after validation. Maintain `v1` as a floating compatibility tag for adopters who choose it.
