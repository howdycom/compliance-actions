"""Exercise the exact JSON policy used after real image scans in CI."""

import importlib.util
import json
import runpy
import sys
from pathlib import Path

import pytest

SPEC = importlib.util.spec_from_file_location(
    "image_gate",
    Path(__file__).resolve().parents[1]
    / "actions/dependency-audit/image/check_image_vulnerabilities.py",
)
assert SPEC and SPEC.loader
gate = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(gate)


def report(vulnerabilities):
    return {
        "SchemaVersion": 2,
        "ArtifactType": "container_image",
        "Metadata": {"OS": {"Family": "debian", "Name": "13"}},
        "Results": [
            {
                "Packages": [{"Name": "synthetic-package", "Version": "1.0"}],
                "Vulnerabilities": vulnerabilities,
            }
        ],
    }


@pytest.mark.parametrize("severity", ["UNKNOWN", "LOW", "MEDIUM", "HIGH", "CRITICAL"])
@pytest.mark.parametrize("fixed", [None, "", "2.0"])
def test_policy_keeps_unfixed_findings_and_blocks_fixable_high_critical(severity, fixed, capsys):
    finding = {
        "VulnerabilityID": "SYNTHETIC-TEST",
        "PkgName": "synthetic-package",
        "InstalledVersion": "1.0",
        "Severity": severity,
        "FixedVersion": fixed,
    }
    data = report([finding])
    assert gate.evaluate(data) == int(severity in {"HIGH", "CRITICAL"} and bool(fixed))
    assert data["Results"][0]["Vulnerabilities"] == [finding]
    assert "1 advisory entries" in capsys.readouterr().out


def test_clean_report_passes():
    assert gate.evaluate(report([])) == 0


@pytest.mark.parametrize("results", [[], [{}]])
def test_empty_results_or_package_inventory_is_error(results):
    data = report([])
    data["Results"] = results
    with pytest.raises(ValueError):
        gate.evaluate(data)


@pytest.mark.parametrize(
    "os_info",
    [{}, {"Family": "unknown", "Name": "1"}, {"Family": "debian", "Name": "13", "EOSL": True}],
)
def test_missing_unknown_or_eol_os_is_error(os_info):
    data = report([])
    data["Metadata"]["OS"] = os_info
    with pytest.raises(ValueError):
        gate.evaluate(data)


@pytest.mark.parametrize(
    "data",
    [
        {},
        {"SchemaVersion": 2},
        {"SchemaVersion": 2, "ArtifactType": "container_image"},
        {"SchemaVersion": 2, "ArtifactType": "container_image", "Results": []},
        {"SchemaVersion": 2, "ArtifactType": "container_image", "Results": [{}]},
        report(
            [
                {
                    "Severity": "mistyped",
                    "VulnerabilityID": "test",
                    "PkgName": "pkg",
                    "InstalledVersion": "1",
                }
            ]
        ),
        report([{}]),
    ],
)
def test_malformed_or_incomplete_reports_fail_closed(tmp_path, data):
    path = tmp_path / "report.json"
    path.write_text(json.dumps(data))
    assert gate.main([str(path)]) == 2


def test_cli_executes_actual_gate(tmp_path, monkeypatch):
    path = tmp_path / "report.json"
    path.write_text(
        json.dumps(
            report(
                [
                    {
                        "Severity": "CRITICAL",
                        "FixedVersion": "2.0",
                        "VulnerabilityID": "SYNTHETIC-TEST",
                        "PkgName": "synthetic-package",
                        "InstalledVersion": "1.0",
                    }
                ]
            )
        )
    )
    monkeypatch.setattr(sys, "argv", ["check_image_vulnerabilities", str(path)])
    with pytest.raises(SystemExit) as caught:
        runpy.run_path(str(Path(gate.__file__)), run_name="__main__")
    assert caught.value.code == 1


@pytest.mark.parametrize(
    "inventory",
    ["x", {}, None, [{}], ["x"], [{"Name": "p", "Version": 0}], [{"Name": " ", "Version": "1"}]],
)
def test_malformed_inventory_is_rejected(inventory):
    data = report([])
    data["Results"][0]["Packages"] = inventory
    with pytest.raises(ValueError):
        gate.evaluate(data)


@pytest.mark.parametrize("vulnerabilities", ["x", {}, None, ["x"], [{"Severity": "HIGH"}]])
def test_malformed_vulnerability_collection_is_rejected(vulnerabilities):
    data = report(vulnerabilities)
    with pytest.raises(ValueError):
        gate.evaluate(data)


@pytest.mark.parametrize("fixed", [0, False, [], {}])
def test_malformed_fix_version_cannot_be_treated_as_unfixed(fixed):
    data = report(
        [
            {
                "Severity": "HIGH",
                "VulnerabilityID": "test",
                "PkgName": "pkg",
                "InstalledVersion": "1",
                "FixedVersion": fixed,
            }
        ]
    )
    with pytest.raises(ValueError, match="FixedVersion"):
        gate.evaluate(data)
