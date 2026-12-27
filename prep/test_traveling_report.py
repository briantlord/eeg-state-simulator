"""Offline regression tests for held-out comparisons and provenance."""
import copy
import json

import numpy as np
import pytest

from .reference import traveling_fit as fit, traveling_report as report
from .reference import traveling_explorer as explorer


def get(name):
    return fit.read(fit.ARCHIVE / (name + ".json"))


def test_frozen_model_replays_the_prespecified_selection():
    fitted = get("fit")
    options = fit.grid()
    assert len(options) == 36
    assert fit.lock(fit.sha(fit.MODEL)) == options[fitted["selected"]]
    assert len(fit.grid(fitted["candidate"]["recipe"])) == 8
    with pytest.raises(ValueError):
        fit.lock("0"*64)
    target = fit.v5.check_development(fit.read(fit.DEV))
    scores = []
    for record in fitted["results"]:
        loss = .45*record["spatial"] + .3*record["hmc"]["joint"]
        for key, mult in [("effective_rank",.15/3), ("sigma_log_power_corr",.10/.5)]:
            loss += mult*abs(record["descriptors"][key]-target[key])
        assert loss == pytest.approx(record["loss"])
        scores.append(loss)
    assert fitted["unrestricted"] == int(np.argmin(scores))
    assert fitted["selected"] == min((i for i,r in enumerate(options) if all(r[k] for k in fit.KEYS)),
                                      key=lambda i:scores[i])


def test_seeds_are_paired_across_models_and_independent_across_nights(monkeypatch):
    jobs = report.panel.repeat_jobs()
    assert len(jobs) == 120
    assert len(set(j[0] for j in jobs)) == 40
    records = get("repeat-synthetic")["records"]
    report.panel.check_jobs(records,True)
    records[0]["regional_model"]["participantSeed"] = 0
    with pytest.raises(ValueError,match="traits"):
        report.panel.check_jobs(records,True)
    plan = copy.deepcopy(fit.PLAN)
    plan["nights"][0][0] = plan["evaluation"][0]
    monkeypatch.setattr(report.panel,"PLAN",plan)
    with pytest.raises(ValueError,match="independent"):
        report.panel.repeat_jobs()


def test_locked_control_and_human_roster_are_checked():
    args = [get(k) for k in ("fit","paired","controls","scalp","reserve","repeat-human","repeat-synthetic")]
    args[3]["records"][0]["starts_s"][0] += 30
    with pytest.raises(ValueError,match="Scalp roster"):
        report.check_inputs(*args)
    args[2]["stages"]["v6"]["checks"][0]["epoch_sha256"] = "0"*64
    with pytest.raises(ValueError,match="Control and release"):
        report.check_inputs(*args)


def test_standalone_report_rebuilds_exactly_from_archived_observations():
    s = (fit.ARCHIVE/"Traveling-Comparison.html").read_text(encoding="utf8")
    token = '<script type="application/json" id="data">'
    assert s.count(token) == 1
    embedded = json.loads(s.split(token)[1].split("</script>")[0])
    assert report.same(embedded,explorer.compact())
    for name,unit in embedded["units"].items():
        assert sum(unit["lag_counts"].values()) == 20*unit["n_units"]
        assert len(unit["lags"]) == unit["lag_counts"]["valid"]
        for matrix in unit["covariance"].values():
            assert np.trace(matrix) == pytest.approx(1)
            assert np.linalg.eigvalsh(matrix).min() >= -1e-12
