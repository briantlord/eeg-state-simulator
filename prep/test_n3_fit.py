"""Regression tests for paired slow-wave fitting and reserve scoring."""
import copy

import numpy as np
import pytest

from .reference import n3_fit as fit
from .reference import n3_report as report

PLAN = fit.read(fit.PLAN)
SP = fit.read(fit.SPECTRAL_PLAN)


def test_locked_grid_and_selection():
    recipes, weights = fit.grid(PLAN)
    assert weights.shape == (2160, 48)
    assert len({tuple(r.values()) for r in recipes}) == len(recipes)
    assert np.all(np.count_nonzero(weights, axis=1) == 4)
    assert fit.read(report.MODEL)["recipe"] in recipes
    ids = fit.shortlist(recipes, np.arange(len(recipes))[::-1], PLAN["shortlist"])
    assert len(set(ids)) == 32
    assert len({tuple(recipes[i][k] for k in ("envelopeDepth", "envelopeKnotS", "periodScale"))
                for i in ids}) == 18


def test_scoring_after_linear_superposition():
    rng = np.random.default_rng(142)
    bases = rng.normal(size=(48, 3, fit.obs.N)) * 125
    filtered = fit.obs.proxy_filter(bases.reshape(-1, fit.obs.N)).reshape(bases.shape)
    _, vectors = fit.grid(PLAN)
    for v in vectors[[0, 228, 912, -1]]:
        direct = fit.obs.measure(np.einsum("i,ijt->jt", v, bases), with_yasa=False)
        for k, value in fit.proxy(fit.mixed(v, filtered)).items():
            assert value == pytest.approx(direct[k], abs=1e-8)


def test_missing_value_penalty_and_objective():
    target = np.ones(len(report.features(PLAN, SP)))
    x = target.copy()
    x[0] = np.e
    x[-1] = np.nan
    a, b, c, d = report.scores(x, target, PLAN, SP)
    assert a == pytest.approx(2/7)
    assert b == 0 and c == 1/len(PLAN["detectorScales"])
    assert d == pytest.approx(.35*a + .3*c)
    assert fit.scaled({"a": None}, {"a": 10}, {"a": 10}) == 1


def test_development_inputs_and_lock():
    model = fit.read(report.MODEL)
    source = report.ARCHIVE / "observed.json"
    assert model["stage"] == "frozen"
    for path in [fit.PLAN, fit.SPECTRAL_PLAN, fit.DEVELOPMENT, fit.obs.PLAN_PATH, source]:
        assert model["inputs"][path.name] == fit.sha(path)
    obs = fit.read(source)
    assert fit.development_target(obs)["sw_min"] > 0
    obs["subjects"][0]["subject"] = "SN026"
    with pytest.raises(ValueError, match="development"):
        fit.development_target(obs)


def test_archived_reserve_integrity_and_pairing():
    paired, reserve = (fit.read(report.ARCHIVE / f) for f in ["paired.json", "reserve.json"])
    report.check(paired, reserve, PLAN)
    bad = copy.deepcopy(reserve)
    bad["subjects"][0]["subject"] = "SN021"
    with pytest.raises(ValueError, match="membership"):
        report.check(paired, bad, PLAN)
    bad = copy.deepcopy(paired)
    bad["records"][0] = bad["records"][1]
    with pytest.raises(ValueError, match="pairing"):
        report.check(bad, reserve, PLAN)
    bad = copy.deepcopy(paired)
    bad["frozen_model_sha256"] = "0"*64
    with pytest.raises(ValueError, match="model"):
        report.check(bad, reserve, PLAN)


def test_archived_scores_recalculate():
    recomputed = report.report(report.ARCHIVE)
    archived = fit.read(report.ARCHIVE / "comparison.json")
    assert report.same_measurements(recomputed, archived)
    for k, row in recomputed["results"].items():
        for arm in report.ARMS:
            assert row["scores"][arm] == pytest.approx(archived["results"][k]["scores"][arm])
    assert recomputed["results"]["qc/600"]["n_people"] == 8
    assert recomputed["results"]["qc/600"]["n_seeds"] == 8
