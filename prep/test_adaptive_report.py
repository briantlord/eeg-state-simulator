"""Offline checks of the adaptive N3 model, selection, controls and release evidence."""
import copy
import json

import numpy as np
import pytest

from .reference import adaptive_fit as fit
from .reference import adaptive_model as model
from .reference import adaptive_report as report
from .reference import adaptive_explorer as explorer
from .reference import adaptive_development as development
from .reference import adaptive_nights as nights


def get(name):
    return fit.read(fit.ARCHIVE/(name+".json"))


def test_transport_keeps_car_and_handles_rank_deficiency():
    p = model.P
    a, b = [np.outer(p[:, i], p[:, i]) / p[i, i] for i in (0, 1)]
    r = .12
    change = np.array(model.correction(a, b, r))
    assert np.allclose(change.sum(axis=0), 0)
    assert np.allclose(change, change.T)
    transform = np.eye(model.N) + change
    assert np.linalg.eigvalsh(transform).min() > 0
    floor = r * p / (model.N - 1)
    assert np.allclose(transform @ ((1-r)*a+floor) @ transform.T, (1-r)*b+floor)
    assert np.allclose(model.correction(a, a, r), 0)
    for bad in (a * 2, a + np.eye(model.N), np.full_like(a, np.nan)):
        with pytest.raises(ValueError):
            model.correction(a, bad, r)


def test_reconstruct_frozen_fit_from_development_only():
    d = development.validate(get("development"))
    result = get("fit")
    s = get("night-development")
    assert s["cohort"] == "development" and s["frozen_model_sha256"] is None
    assert set(nights.roster("development")).isdisjoint(nights.roster("test"))
    assert set(development.SUBJECTS).isdisjoint(report.source.SUBJECTS)
    assert report.same(nights.cohort(s["records"], "development", "primary"), s["primary"])
    assert report.same(fit.timing.aggregate([r["timing"] for r in d["records"]]), result["target"])
    candidate = result["candidate"]
    assert fit.lock(fit.sha(fit.MODEL)) == candidate["recipe"]
    assert candidate["matrices"]["paths"] == model.paths()
    for band in ("delta", "sigma"):
        a, b = (result[g]["covariance"][band] for g in ("training","target"))
        assert np.allclose(model.correction(a, b, model.PLAN["fixed"]["shrinkage"]),
                           candidate["matrices"][band], atol=1e-10, rtol=0)
    assert len(result["results"]) == 80
    for settings, row in zip(fit.grid(), result["results"], strict=True):
        assert all(settings[k] == row[k] for k in fit.KEYS)
        expected = np.mean(list(row["errors"].values())) + .1*abs(
            row["support"] - result["target"]["metrics"]["valid_fraction"])
        assert expected == pytest.approx(row["loss"])
        assert row["contrast"] == pytest.approx(row["forward"] - row["reverse"])
    assert fit.selection(result["results"]) == (result["minimum"], result["selected"])
    assert [r["meta"]["seed"] for r in result["checks"]] == model.PLAN["train"]
    assert max(r["max_abs_uv"] for r in result["checks"]) < 1e-6
    before, after = zip(*(c["powers"] for c in result["checks"]), strict=True)
    trait = model.sigma_fit(s, before, after)
    assert report.same(trait, result["sigma"])
    assert candidate["recipe"]["sigmaSpread"] == trait["sigmaSpread"]
    with pytest.raises(ValueError):
        model.sigma_fit(get("night-test"), before, after)


def test_saved_wave_probe_retains_all_side_epochs():
    rows = [{"lag_ms": v} for v in [None, 7.8125, -7.8125, 8, 60, -60, None, None]]
    assert fit.direction(rows) == .125
    controls = get("controls")
    assert [r["seed"] for r in controls["records"]] == model.PLAN["evaluation"]
    for record in controls["records"]:
        for stage in record["stages"].values():
            assert len(stage["alternate"]) == len(stage["timing"]["lags"]) == 20
    d = get("comparison")
    for probe in ["standard","alternate"]:
        assert d["controls"]["forward"][probe]["total"] == 200
        assert d["contrast"][probe]["difference"] == pytest.approx(
            d["controls"]["forward"][probe]["net"]-d["controls"]["reverse"][probe]["net"])


def test_seed_partition_and_participant_traits(monkeypatch):
    plan = copy.deepcopy(model.PLAN)
    assert len(report.panel.prototype_jobs()) == 60 and len(report.panel.repeat_jobs()) == 120
    rows = get("repeat-synthetic")["records"]
    report.panel.check_jobs(rows, True)
    rows[1]["adaptive_model"]["sigmaGain"] *= 1.1
    with pytest.raises(ValueError, match="sigma"):
        report.panel.check_jobs(rows, True)
    plan["nights"][3][1] = plan["train"][2]
    monkeypatch.setattr(report.panel, "PLAN", plan)
    with pytest.raises(ValueError, match="disjoint"):
        report.panel.repeat_jobs()


def test_measurement_lock_and_control_equivalence():
    files = ["fit","paired","controls","scalp","reserve","night-test","repeat-synthetic"]
    args = [get(k) for k in files]
    args[3]["records"][0]["starts_s"][0] += 30
    with pytest.raises(ValueError, match="Scalp roster"):
        report.check_inputs(*args)
    args[2]["records"][0]["stages"]["forward"]["epoch_sha256"] = "0"*64
    with pytest.raises(ValueError, match="Control and release"):
        report.check_inputs(*args)
    with pytest.raises(ValueError):
        fit.lock("0"*64)


def test_viewer_and_comparison_replay():
    html = (fit.ARCHIVE/"Adaptive-Comparison.html").read_text(encoding="utf8")
    tag = '<script type="application/json" id="data">'
    assert html.count(tag) == 1
    d = json.loads(html.split(tag)[1].split("</script>")[0])
    assert report.same(d, explorer.compact())
    for unit in d["units"].values():
        assert sum(unit["lag_counts"].values()) == unit["n_units"]*20
        assert len(unit["lags"]) == unit["lag_counts"]["valid"]
    assert not any(s in html for s in ("https://", "http://", "C:\\Users"))
