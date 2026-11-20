"""The audit must reject incomplete scans and all reported advisories."""

from __future__ import annotations

import importlib.util
import json
import runpy
import subprocess
from pathlib import Path

import pytest

SPEC = importlib.util.spec_from_file_location(
    "audit_dependencies",
    Path(__file__).resolve().parents[1] / "actions/dependency-audit/python/audit_dependencies.py",
)
assert SPEC and SPEC.loader
scanner = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(scanner)


def write_lock(root, name, packages):
    path = root / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("version = 1\n" + packages)


def package(name="sqlparse", version="0.6.0", source=None):
    source = source or '{ registry = "https://pypi.org/simple" }'
    return f'[[package]]\nname = "{name}"\nversion = "{version}"\nsource = {source}\n'


def tracked(monkeypatch, names):
    monkeypatch.setattr(scanner.subprocess, "check_output", lambda *a, **k: names.encode())


def test_inventory_preserves_versions_and_origins(tmp_path, monkeypatch):
    write_lock(tmp_path, "uv.lock", "")
    write_lock(tmp_path, "one/uv.lock", package() + package(source='{ virtual = "." }'))
    write_lock(tmp_path, "two/uv.lock", package() + package(version="0.5.5"))
    tracked(monkeypatch, "uv.lock\0one/uv.lock\0two/uv.lock\0")
    pairs, local = scanner.inventory(tmp_path)
    assert pairs == {
        ("sqlparse", "0.6.0"): ["one/uv.lock", "two/uv.lock"],
        ("sqlparse", "0.5.5"): ["two/uv.lock"],
    }
    assert local == [{"lock": "one/uv.lock", "name": "sqlparse", "path": "."}]
    assert scanner.batches(pairs) == [[("sqlparse", "0.5.5")], [("sqlparse", "0.6.0")]]


@pytest.mark.parametrize(
    "source",
    [
        '{ git = "https://example.invalid/source", rev = "123" }',
        '{ registry = "https://example.invalid/simple" }',
        '{ editable = "../../outside" }',
    ],
)
def test_inventory_rejects_unscanned_sources(tmp_path, monkeypatch, source):
    write_lock(tmp_path, "service/uv.lock", package(source=source))
    tracked(monkeypatch, "service/uv.lock\0")
    with pytest.raises(ValueError):
        scanner.inventory(tmp_path)


@pytest.mark.parametrize("name,version", [("--flag", "1"), ("name", "1 --flag")])
def test_requirement_injection_rejected(tmp_path, monkeypatch, name, version):
    write_lock(tmp_path, "service/uv.lock", package(name=name, version=version))
    tracked(monkeypatch, "service/uv.lock\0")
    with pytest.raises(ValueError, match="Invalid registry"):
        scanner.inventory(tmp_path)


def test_empty_application_lock_is_error(tmp_path, monkeypatch):
    write_lock(tmp_path, "service/uv.lock", "")
    tracked(monkeypatch, "service/uv.lock\0")
    with pytest.raises(ValueError, match="Empty application"):
        scanner.inventory(tmp_path)


def test_no_registry_inventory_is_error(tmp_path, monkeypatch):
    tracked(monkeypatch, "")
    with pytest.raises(ValueError, match="No registry"):
        scanner.inventory(tmp_path)


def prepare_audit(tmp_path, monkeypatch, dependencies, code=0, stdout=None):
    write_lock(tmp_path, "service/uv.lock", package())
    tracked(monkeypatch, "service/uv.lock\0")
    calls = []

    def run(command, **kwargs):
        calls.append((command, kwargs))
        return subprocess.CompletedProcess(
            command,
            code,
            json.dumps({"dependencies": dependencies}) if stdout is None else stdout,
            "scanner diagnostics",
        )

    monkeypatch.setattr(scanner.subprocess, "run", run)
    return calls


@pytest.mark.parametrize(
    "vulns,code", [([], 0), ([{"id": "GHSA-fixture", "fix_versions": ["1"]}], 1)]
)
def test_clean_and_vulnerable_scan_exit_and_evidence(tmp_path, monkeypatch, vulns, code):
    calls = prepare_audit(
        tmp_path, monkeypatch, [{"name": "sqlparse", "version": "0.6.0", "vulns": vulns}], code
    )
    output = tmp_path / "out"
    assert scanner.main(["--root", str(tmp_path), "--output", str(output)]) == code
    report = json.loads((output / "python-inventory.json").read_text())
    assert report["dependencies"][0]["locks"] == ["service/uv.lock"]
    assert report["scanned_at"] and report["local_projects"] == []
    assert (output / "python-0.txt").read_text() == "sqlparse==0.6.0\n"
    assert not (output / "python-0.stderr").exists()
    command, kwargs = calls[0]
    assert command[:4] == [scanner.sys.executable, "-I", "-m", "pip_audit"]
    assert "--disable-pip" in command and "--no-deps" in command
    assert kwargs["timeout"] == 600 and kwargs.get("shell", False) is False


@pytest.mark.parametrize(
    "dependencies,code,stdout",
    [
        ([], 2, None),
        ([], 0, None),
        (
            [{"name": "sqlparse", "version": "0.6.0", "vulns": [], "skip_reason": "unavailable"}],
            0,
            None,
        ),
        ([{"name": "sqlparse", "version": "0.6.0", "vulns": []}], 1, None),
        ([{"name": "sqlparse", "version": "0.6.0", "vulns": [{"id": "fixture"}]}], 0, None),
        ([], 0, "not json"),
        ([], 0, "{}"),
    ],
)
def test_scanner_error_or_incomplete_response_fails_closed(
    tmp_path, monkeypatch, dependencies, code, stdout
):
    prepare_audit(tmp_path, monkeypatch, dependencies, code, stdout)
    assert scanner.main(["--root", str(tmp_path), "--output", str(tmp_path / "out")]) == 2
    assert not (tmp_path / "out/python-inventory.json").exists()


def test_auditor_timeout_fails_closed(tmp_path, monkeypatch):
    prepare_audit(tmp_path, monkeypatch, [])

    def timeout(*args, **kwargs):
        raise subprocess.TimeoutExpired("pip-audit", 600)

    monkeypatch.setattr(scanner.subprocess, "run", timeout)
    assert scanner.main(["--root", str(tmp_path), "--output", str(tmp_path / "out")]) == 2


def test_batching_multiple_package_names():
    assert scanner.batches({("a", "1"): [], ("a", "2"): [], ("b", "1"): []}) == [
        [("a", "1"), ("b", "1")],
        [("a", "2")],
    ]


def test_cli_entry_point(tmp_path, monkeypatch):
    prepare_audit(tmp_path, monkeypatch, [{"name": "sqlparse", "version": "0.6.0", "vulns": []}])
    monkeypatch.setattr(
        scanner.sys,
        "argv",
        ["audit_dependencies", "--root", str(tmp_path), "--output", str(tmp_path / "out")],
    )
    with pytest.raises(SystemExit) as caught:
        runpy.run_path(str(Path(scanner.__file__)), run_name="__main__")
    assert caught.value.code == 0


def test_inventory_rejects_linked_lock(tmp_path, monkeypatch):
    target = tmp_path / "original.toml"
    target.write_text("")
    (tmp_path / "uv.lock").symlink_to(target)
    tracked(monkeypatch, "uv.lock\0")
    with pytest.raises(ValueError, match="Lockfile must be"):
        scanner.inventory(tmp_path)
