"""Phase 7 model, matched controls and archive replay. No network access."""
from copy import deepcopy
import json

import numpy as np
import pytest

from .reference import individual_fit as fit, individual_report as report
from .reference import individual_explorer as explorer


def get(name):
    return fit.read(fit.ARCHIVE / (name + ".json"))


@pytest.mark.parametrize("name,joint,n", [("initial-fit", False, 6216), ("fit", True, 22815)])
def test_fits_and_direct_signal_checks(name, joint, n):
    data, basis = get(name), get("basis")
    assert data["basis_sha256"] == fit.sha(fit.ARCHIVE / "basis.json")
    assert fit.development().shape == (13, 2, 3)
    result = fit.evaluate_grid(basis, joint=joint)
    assert result["n"] == n and report.same(result, data["fit"])
    recipe = result["results"][str(result["selected"])]["recipe"]
    if joint:
        assert recipe == fit.lock(fit.sha(fit.MODEL))
    predicted = fit.predict([recipe], basis["records"])[0]
    checks = data["checks"]
    assert [(r["meta"]["participantSeed"], r["meta"]["seed"]) for r in checks] == fit.jobs("verify")
    direct = [[r["metrics"][k] for k in fit.KEYS] for r in checks]
    np.testing.assert_allclose(predicted.reshape(96, 3), direct, rtol=0, atol=1e-9)
    assert max(r["max_abs_error"] for r in checks) < 1e-9
    assert np.sign(fit.correlation(predicted)) == (1 if joint else -1)


def test_locked_inputs_and_seeds():
    with pytest.raises(ValueError, match="lock"):
        fit.lock("0" * 64)
    copy = deepcopy(fit.PLAN)
    copy["profiles"][0] = copy["trainNights"][0][0]
    with pytest.raises(ValueError, match="disjoint"):
        fit.seed_check(copy)
    basis = get("basis")
    basis["inputs"]["unknown"] = "0" * 64
    with pytest.raises(ValueError, match="Stale"):
        fit.evaluate_grid(basis)
    with pytest.raises(ValueError, match="Unmatched"):
        fit.predict([fit.ZERO], basis["records"][::-1])
    with pytest.raises(ValueError, match="power"):
        fit.endpoints(np.array([[1., 0.]]))


def test_matched_people_nights_and_control_integrity():
    data = {k: get(k) for k in ("night-test", "repeat-synthetic", "trait-control")}
    groups = report.paired_data(data)
    assert [len(groups[k]) for k in ["human", "subset", "contiguous", "phase5", "phase6"]] == [6, 3, 3, 18, 12]
    for arm in (*report.REPEATS, "common", "offsets"):
        assert [row[0] for row in groups[arm]] == fit.PLAN["participants"]
    assert report.same(report.change(groups), get("comparison")["changes"])
    rows = data["repeat-synthetic"]["records"]
    assert len(rows) == 160
    report.panel.check_jobs(rows, True)
    association = report.gain_associations(rows)
    assert association["adaptive-v7"]["log_gain_correlation"] == pytest.approx(1)
    for arm in report.REPEATS:
        assert association[arm]["log_power_correlation"] == pytest.approx(report.summarize(groups[arm])["correlation"])
    rows[1]["individual_model"]["frontalGain"] *= 1.2
    with pytest.raises(ValueError, match="sigma gains"):
        report.panel.check_jobs(rows, True)
    data["trait-control"]["records"][0]["meta"]["hashes"][0] = "0" * 64
    with pytest.raises(ValueError, match="controls"):
        report.paired_data(data)


def test_control_waveforms_match_named_runs():
    named = get("paired")["records"]
    report.panel.check_jobs(named, False)
    refs = [r for r in named if r["arm"] == "v8-person"]
    controls = get("controls")["records"]
    direction = report.direction(controls, refs)
    assert report.same(direction, get("comparison")["direction"])
    for k in ["score", "lateral_score"]:
        contrast = direction["contrasts"][k]
        assert contrast["positive"] == contrast["n"] == 10
        assert contrast["interval"][0] > 0
    refs[0]["events_sha256"] = "0" * 64
    with pytest.raises(ValueError, match="schedule"):
        report.panel.check_jobs(named, False)
    controls[0]["stages"]["forward"]["epoch_sha256"] = "0" * 64
    with pytest.raises(ValueError, match="Direction control"):
        report.direction(controls, refs)


def test_archive_and_embedded_explorer_agree():
    html = (fit.ARCHIVE / "Individual-Comparison.html").read_text(encoding="utf8")
    embedded = html.split('<script type="application/json" id="data">')[1].split('</script>')[0]
    assert report.same(json.loads(embedded), explorer.compact())
    raw = {k: get(k) for k in report.FILES}
    raw["scalp"]["records"][0]["starts_s"][0] += 30
    with pytest.raises(ValueError, match="Scalp cohort"):
        report.validate(fit.ARCHIVE, raw)
    raw["night-test"]["frozen_model_sha256"] = "0" * 64
    with pytest.raises(ValueError, match="Mixed model"):
        report.validate(fit.ARCHIVE, raw)
