"""Tests for the Phase 1 selection, reporting, estimator and control contracts."""
from __future__ import annotations

import json

import numpy as np
import pytest

from . import report, runner
from .gates import GATE_LEDGER
from .gates import _g1_common as g1
from .gates import g1a_chi_knee as g1a
from .gates import g4_offfreq as g4
from .gates import g6_topography as g6
from .nulls import g4_offfreq as null
from .spec import GateResult, ScalarMetric, Status


def test_subprocess_error_preserves_actionable_cause_instead_of_node_banner():
    failure = RuntimeError("exporter failed (exit 1)\n  cmd: node /private/run\n"
                           "Error: EPERM: operation not permitted, rename '/private/stage'\nNode.js v25")
    assert runner._exception_detail(failure) == "RuntimeError: exporter failed (exit 1) (EPERM during rename)"


def test_selection_runs_dependencies_and_rejects_empty_or_unavailable_sets():
    assert runner._select(GATE_LEDGER, "slow", None) == ["G2", "G3"]
    assert runner._select(GATE_LEDGER, "all", ["G3"]) == ["G2", "G3"]
    assert runner._select(GATE_LEDGER, "fast", ["G1a", "G4"]) == ["G2", "G4", "G1a"]
    with pytest.raises(runner.PreflightError, match="No gates"):
        runner._select({}, "slow", None)
    with pytest.raises(runner.PreflightError, match="Missing required"):
        runner._select({"G3": GATE_LEDGER["G3"]}, "slow", None)
    with pytest.raises(runner.PreflightError, match="Unknown"):
        runner._select(GATE_LEDGER, "all", ["G2", "G99"])
    with pytest.raises(runner.PreflightError, match="outside"):
        runner._select(GATE_LEDGER, "fast", ["G3"])
    assert report.overall_verdict([]) == "INCOMPLETE"


def test_invalid_runner_queries_never_emit_a_passing_report(tmp_path):
    base = ["--out", str(tmp_path / "out"), "--work", str(tmp_path / "work")]
    assert runner.main(base + ["--only", "G99"]) == 2
    for args in [["--only"], ["--seeds", "0"], ["--seeds", "-1"]]:
        with pytest.raises(SystemExit) as exc:
            runner.main(base + args)
        assert exc.value.code == 2
    assert not (tmp_path / "out").exists()


def test_failed_null_blocks_dependents_even_if_positive_arm_passes(monkeypatch, tmp_path):
    def deterministic(*_):
        return None, True, "", {}

    def fail_null(*_):
        return None, False, "seed collision", {}

    from types import SimpleNamespace
    gates = {key: SimpleNamespace(SPEC=GATE_LEDGER[key], run=deterministic) for key in ("G2", "G3")}
    nulls = {key: SimpleNamespace(SPEC=GATE_LEDGER[key], run=fail_null) for key in gates}
    monkeypatch.setattr(runner, "preflight", lambda **_: (gates, nulls))
    monkeypatch.setattr(runner.toolprobe, "probe_all", lambda: {})
    root = tmp_path / "out"
    code = runner.main(["--only", "G3", "--out", str(root), "--work", str(tmp_path / "work")])
    assert code == 1
    arms = json.loads((root / "report.json").read_text(encoding="utf8"))["gates"]
    assert [arm["status"] for arm in arms] == ["PASS", "FAIL", "SKIPPED", "SKIPPED"]


def test_report_keeps_missing_values_and_specific_reasons_in_strict_json(tmp_path):
    result = GateResult(spec=GATE_LEDGER["G6"], status=Status.PASS,
                        metric=ScalarMetric({1000: 4.0}),
                        extras={"nested": [1.0, np.inf, float("nan")]})
    output = report.build_report([result], generator_version="fixture", registry_digest="fixture",
                                 toolchain_fingerprint="", tools={}, runtime_tier="fast")
    artifact, summary = report.write_report(tmp_path, output)
    obj = json.loads(artifact.read_text(), parse_constant=pytest.fail)
    row = obj["gates"][0]
    assert row["metric"]["iqr"] is None and row["metric"]["iqr_reason"]
    assert row["extras"]["nested"] == [1.0, None, None]
    assert set(row["unavailable"]) == {"extras/nested/1", "extras/nested/2"}
    assert "IQR unavailable" in summary.read_text()


def test_g1_full_mixture_reads_every_component_and_has_no_single_reference(monkeypatch, tmp_path):
    folder = tmp_path / "epoch_00000"
    folder.mkdir()
    components = [{"chi": 3.4, "knee": f**3.4, "rmsFraction": share}
                  for f, share in [(1, 0.8), (8, 0.2)]]
    (folder / "sidecar.json").write_text(json.dumps({
        "truth": {"knee": 999, "aperiodicComponents": components}
    }))
    truth = g1.truth_from_sidecar(tmp_path)
    assert [r["knee_hz"] for r in truth["aperiodic_components"]] == pytest.approx([1, 8])
    assert [r["variance_share"] for r in truth["aperiodic_components"]] == [0.8, 0.2]
    rows = [{**truth, "seed": 7, "g1a_knee": 4**3.4, "g1a_chi": 3.4}]
    monkeypatch.setattr(g1a, "rows_for", lambda *_: rows)
    monkeypatch.setattr(g1a, "STATES", ("n3",))
    monkeypatch.setattr(g1a, "isolated_recovery", lambda *_: [])
    stats = g1a.run([7], {})[-1]["states"]["n3"]
    assert stats["median_knee_hz"] == pytest.approx(4)
    assert stats["injected_knee_hz"] is None and stats["knee_in_fit_band"] is None
    assert stats["interpretation"] == "effective_mixture_fit"


def test_g1_isolated_component_bridge_and_external_fit():
    controls = [{"chi": 3.4, "knee": f**3.4, "knee_hz": f} for f in [1, 8]]
    results = g1a.isolated_recovery([1000], "n3", controls)
    assert [r["injected_knee_hz"] for r in results] == [1, 8]
    assert all(r["n_knee_unrecoverable"] == 0 for r in results)
    assert results[0]["median_knee_hz"] < results[1]["median_knee_hz"]


def test_g6_ratios_are_sign_invariant_and_include_the_other_modes():
    channels = ["O1", "O2", "Pz", "Fp1", "Fp2", "Fz", "F3", "F4"]
    alpha = [2, 2, -2, -1, -1, 1, -1, -1]
    weights = {"alpha": alpha, "alpha_m1": [1] * 8, "background": [10] * 8}
    assert g6.alpha_ratio(alpha, channels) == 2
    assert g6.alpha_power_ratio(weights, channels) == 2.5
    assert g6.alpha_ratio([1, 1, 1, 0, 0, 0, 0, 0], channels) is None


@pytest.mark.parametrize("observed,control,expected_pass",
                         [(0.0, 0.2, False), (0.2, 0.0, False), (0.001, 0.0, True), (0.1, 0.1, True)])
def test_g4_null_symmetric_effect_and_phase_diagnostics(monkeypatch, tmp_path,
                                                        observed, control, expected_pass):
    f1, f2 = 0.1, 0.25
    seeds = list(range(12))

    def runs(x, sign):
        line = {"cos": sign * x, "sin": 0.0}
        row = {str(f): x for f in [f2, f2-f1, f2+f1]}
        return [{**row, "lines": {key: line for key in row}} for _ in seeds]

    data = {"seeds": seeds, "f1": f1, "f2": f2,
            "rows": {"observed": runs(observed, 1), "null_leak": runs(control, -1)}}
    monkeypatch.setattr(null, "measure", lambda *_: data)
    _, passed, _, extras = null.run(seeds, {"out_root": tmp_path})
    assert passed is expected_pass
    for row in extras["checks"].values():
        assert row["effect"] == pytest.approx(abs(observed - control))
        assert row["complex_change"]["median_magnitude"] == pytest.approx(observed + control)
        assert row["effect_interval"]["coverage"] >= 0.95
        assert row["p"] == (1 if observed == control else 2/2**12)


def test_g4_rejects_invalid_pairs_and_discards_ties():
    assert g4.paired_sign_test([1, 1], [1, 1]) == (0, 0, 1.0)
    with pytest.raises(ValueError, match="finite"):
        g4.paired_sign_test([np.nan], [2])
