"""Audit every tracked Python lock without installing application dependencies.

The inventory includes all marker branches and development dependencies. Local
projects are reported separately; any unsupported remote source fails closed.
"""

from __future__ import annotations

import argparse
import json
import re
import subprocess
import sys
import tomllib
from datetime import datetime, timezone
from pathlib import Path


def inventory(root: Path) -> tuple[dict[tuple[str, str], list[str]], list[dict[str, str]]]:
    """Retain each package/version's originating locks, including marker variants."""
    names = (
        subprocess.check_output(["git", "ls-files", "-z", "*uv.lock"], cwd=root)
        .decode()
        .split("\0")
    )
    pairs: dict[tuple[str, str], list[str]] = {}
    local = []
    for name in filter(None, names):
        lock = root / name
        if lock.is_symlink() or not lock.resolve().is_relative_to(root.resolve()):
            raise ValueError("Lockfile must be a regular path inside the checkout")
        data = tomllib.loads(lock.read_text())
        packages = data.get("package", [])
        if not packages and name != "uv.lock":
            raise ValueError(f"Empty application lock: {name}")
        for package in packages:
            source = package["source"]
            if set(source) & {"virtual", "editable", "directory"}:
                source_path = next(iter(source.values()))
                resolved = (root / name).parent.joinpath(source_path).resolve()
                if not resolved.is_relative_to(root.resolve()):
                    raise ValueError(f"Local dependency outside repository: {name}")
                local.append({"lock": name, "name": package["name"], "path": source_path})
                continue
            if source != {"registry": "https://pypi.org/simple"}:
                raise ValueError(f"Unsupported dependency source in {name}")
            key = (package["name"], package["version"])
            if not re.fullmatch(r"[a-z0-9][a-z0-9._-]*", key[0]) or not re.fullmatch(
                r"[A-Za-z0-9.!+_-]+", key[1]
            ):
                raise ValueError(f"Invalid registry requirement in {name}")
            pairs.setdefault(key, []).append(name)
    if not pairs:
        raise ValueError("No registry dependencies found")
    return pairs, local


def batches(pairs: dict[tuple[str, str], list[str]]) -> list[list[tuple[str, str]]]:
    """pip-audit accepts only one version of a name per requirements input."""
    result: list[list[tuple[str, str]]] = []
    counts: dict[str, int] = {}
    for key in sorted(pairs):
        index = counts.get(key[0], 0)
        counts[key[0]] = index + 1
        if len(result) <= index:
            result.append([])
        result[index].append(key)
    return result


def audit(root: Path, output: Path) -> int:
    pairs, local = inventory(root)
    output.mkdir(parents=True, exist_ok=True)
    results = []
    for index, batch in enumerate(batches(pairs)):
        requirements = output / f"python-{index}.txt"
        requirements.write_text("".join(f"{name}=={version}\n" for name, version in batch))
        completed = subprocess.run(
            [
                sys.executable,
                "-I",
                "-m",
                "pip_audit",
                "--disable-pip",
                "--no-deps",
                "--progress-spinner",
                "off",
                "--format",
                "json",
                "--cache-dir",
                str(output / "cache"),
                "-r",
                str(requirements),
            ],
            capture_output=True,
            text=True,
            timeout=600,
            check=False,
        )
        if completed.returncode not in (0, 1):
            raise ValueError(f"Auditor failed for batch {index}")
        report = json.loads(completed.stdout)
        dependencies = report["dependencies"]
        reported = [(entry["name"], entry["version"]) for entry in dependencies]
        if sorted(reported) != sorted(batch) or any("skip_reason" in e for e in dependencies):
            raise ValueError(f"Incomplete audit for batch {index}")
        vulnerable = any(entry["vulns"] for entry in dependencies)
        if completed.returncode != int(vulnerable):
            raise ValueError(f"Inconsistent audit status for batch {index}")
        (output / f"python-{index}.json").write_text(completed.stdout)
        for entry in dependencies:
            entry["locks"] = pairs[(entry["name"], entry["version"])]
            results.append(entry)
    findings = [entry for entry in results if entry["vulns"]]
    (output / "python-inventory.json").write_text(
        json.dumps(
            {
                "scanned_at": datetime.now(timezone.utc).isoformat(),
                "scope": "All registry versions in tracked uv.lock files, including dev and markers",
                "dependencies": results,
                "local_projects": local,
            },
            indent=2,
        )
        + "\n"
    )
    print(f"Audited {len(results)} package/version pairs; {len(findings)} affected pairs")
    return int(bool(findings))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=Path.cwd())
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    try:
        return audit(args.root.resolve(), args.output.resolve())
    except (ValueError, KeyError, TypeError, OSError, subprocess.SubprocessError) as error:
        print(f"Dependency scan failed: {type(error).__name__}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
