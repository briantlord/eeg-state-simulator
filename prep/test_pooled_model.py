"""Lock the development split and verify the pooled study without new synthesis."""
import copy
import json
from pathlib import Path

import numpy as np
import pytest

from .reference import pooled_evaluate as panel
from .reference import pooled_fit as fit
from .reference import pooled_report as report
from .reference.spectral_fit import read, sha


def test_pooled_model_development_only(monkeypatch):
    opened = set()
    read_bytes = Path.read_bytes
    read_text = Path.read_text

    def check(path):
        if "validation" in path.parts:
            opened.add(path.name)
            if path not in (fit.BASIS, fit.v8.DEV):
                pytest.fail(f"Fitting accessed non-development data from {path.name}")

    def text(path, *args, **kwargs):
        check(path)
        return read_text(path, *args, **kwargs)

    def binary(path):
        check(path)
        return read_bytes(path)

    monkeypatch.setattr(Path, "read_bytes", binary)
    monkeypatch.setattr(Path, "read_text", text)
    selected, expected = fit.select()
    assert opened == {fit.BASIS.name, fit.v8.DEV.name}
    assert selected["model"] == fit.lock(sha(fit.MODEL))
    assert expected.shape == (96, 3) and np.isfinite(expected).all()
    assert 0 < selected["eligible"] < selected["candidates"]
    assert all(x["ranks"][0] >= .55 and x["correlation"] >= .75
               for x in selected["omittedBlocks"])
    assert fit.latent_correlation(read(fit.v8.MODEL)["recipe"]) < 0
    assert all(fit.latent_correlation(r) >= .5 for r in fit.grid())


def test_model_and_input_locks(monkeypatch):
    with pytest.raises(ValueError, match="Pooled model"):
        fit.lock("0"*64)
    monkeypatch.setitem(fit.PLAN, "basisSha256", "0"*64)
    with pytest.raises(ValueError, match="development inputs"):
        fit.inputs()


@pytest.mark.parametrize("override", [
    {"participantStart": 78101}, {"recordingStart": 78501},
    {"recordingStart": 79103}, {"bootstrapSeed": 79202}, {"seconds": 60},
])
def test_independent_recording_and_profile_groups(override):
    with pytest.raises(ValueError, match="seed groups"):
        panel.jobs({**panel.PLAN, **override})


def test_gains_and_control():
    recipe = read(fit.MODEL)["recipe"]
    g = panel.gains(79101, recipe)
    assert g["adaptive-v7"][0] == g["adaptive-v7"][1]
    assert g["pooled-v9"] != g["common-only"]
    # Removing the random contrast leaves the fixed intercept difference.
    assert np.log(g["common-only"][0]/g["common-only"][1]) == pytest.approx(
        recipe["frontalOffset"] - recipe["posteriorOffset"])


def test_reject_bad_eeg_before_scoring(tmp_path):
    model = read(fit.MODEL)
    meta = dict(modelSha256=sha(fit.MODEL), fs=256, n=panel.N, channels=panel.LEADS,
                participantSeed=79101, seed=79201, eventsSha256="a"*64, auxiliarySha256="b"*64,
                arms={k: {"sha256": "c"*64} for k in panel.ARMS})
    (tmp_path/"meta.json").write_text(json.dumps(meta))
    (tmp_path/"adaptive-v7.f64").write_bytes(bytes(panel.N*len(panel.LEADS)*8))
    with pytest.raises(ValueError, match="raw EEG checksum"):
        panel.measure(tmp_path, panel.jobs()[0], sha(fit.MODEL), model["recipe"])


def test_paired_checks_fail_on_missing_uncertainty_and_tradeoffs():
    reference = dict(location=[10, 4, 4], ranks=[.8, .8, .1], correlation=.9,
                     between=[2, 1, 1], delta=[20, 10])
    control = copy.deepcopy(reference)
    control.update(location=[9, 3, 4], between=[2, 1, 2])
    change = dict(valid=panel.PLAN["draws"], interval=[.01, .9])
    row = dict(arms={**dict.fromkeys(panel.ARMS, reference), "pooled-v9": control},
               differences={"individual-v8": dict(ranks=[change], correlation=change)})
    assert all(report.screens(row).values())
    change["interval"] = None
    control.update(correlation=None, delta=[20, 10.2], ranks=[.3, .9, .1])
    checks = report.screens(row)
    assert not any(checks[k] for k in ("frontalRank", "regionalCorrelation",
                                        "regionalCorrelationIncreasedVsV8",
                                        "frontalRankIncreasedVsV8", "deltaPreservedVsV8"))


def test_archived_panel_replay():
    result = report.replay(fit.ARCHIVE)
    assert result["summary"]["profiles"] == 64
    assert len(result["checks"]) == 8
    assert [k for k, passed in result["checks"].items() if not passed] == ["frontalRank"]
    sensitivity = result["postHocFrontalSensitivity"]
    assert sensitivity["largestRankChange"]["participantSeed"] == 79111
    assert sensitivity["atOrAboveTarget"] == 1


def test_reject_swapped_records_gains_and_outcomes():
    data = read(fit.ARCHIVE/"records.json")
    first = data["records"][0]
    second = data["records"][1]
    recipe = read(fit.MODEL)["recipe"]
    with pytest.raises(ValueError, match="Wrong recording"):
        panel.check_row(second, panel.jobs()[0], recipe)
    arm = first["arms"]["pooled-v9"]
    arm["metrics"]["frontal_sigma_uv2"] += 1
    with pytest.raises(ValueError, match="result digest"):
        panel.check_row(first, panel.jobs()[0], recipe)
    arm["frontalGain"] = 0.0
    with pytest.raises(ValueError, match="frontalGain"):
        panel.check_row(first, panel.jobs()[0], recipe)
