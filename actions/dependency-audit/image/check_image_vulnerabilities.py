"""Block fixable high/critical image advisories; retain every finding for triage."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path


def evaluate(report: dict) -> int:
    if report.get("SchemaVersion") != 2 or report.get("ArtifactType") != "container_image":
        raise ValueError("Expected a Trivy v2 container image report")
    os_info = report.get("Metadata", {}).get("OS", {})
    if os_info.get("Family") not in {"debian", "alpine"} or not os_info.get("Name"):
        raise ValueError("Expected a detected Debian or Alpine runtime OS")
    if os_info.get("EOSL"):
        raise ValueError("Runtime OS is end of life")
    results = report.get("Results")
    if not isinstance(results, list) or not results:
        raise ValueError("Image report has no scan results")
    blockers = []
    findings = []
    packages = 0
    for result in results:
        inventory = result.get("Packages", [])
        vulnerabilities = result.get("Vulnerabilities", [])
        if not isinstance(inventory, list) or not isinstance(vulnerabilities, list):
            raise ValueError("Package inventory and vulnerabilities must be lists")
        for package in inventory:
            if not isinstance(package, dict) or any(
                not isinstance(package.get(key), str) or not package[key].strip()
                for key in ("Name", "Version")
            ):
                raise ValueError("Package inventory requires a name and version")
        packages += len(inventory)
        for entry in vulnerabilities:
            if not isinstance(entry, dict) or any(
                not isinstance(entry.get(key), str) or not entry[key].strip()
                for key in ("VulnerabilityID", "PkgName", "InstalledVersion", "Severity")
            ):
                raise ValueError("Vulnerability entry is incomplete")
            if entry.get("FixedVersion") is not None and not isinstance(entry["FixedVersion"], str):
                raise ValueError("FixedVersion must be a string or null")
            if entry["Severity"] not in {"UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL"}:
                raise ValueError("Unrecognized vulnerability severity")
            findings.append(entry)
            if entry["Severity"] in {"HIGH", "CRITICAL"} and entry.get("FixedVersion"):
                blockers.append(entry)
    if not packages:
        raise ValueError("Image report contains no package inventory")
    print(f"Image inventory: {packages} packages; {len(findings)} advisory entries")
    print(f"Fixable high/critical blockers: {len(blockers)}")
    print("All other entries remain in the full report for owner triage; not risk acceptance.")
    return int(bool(blockers))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path)
    args = parser.parse_args(argv)
    try:
        return evaluate(json.loads(args.report.read_text()))
    except (ValueError, KeyError, TypeError, AttributeError, OSError) as error:
        print(f"Invalid image scan: {type(error).__name__}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
