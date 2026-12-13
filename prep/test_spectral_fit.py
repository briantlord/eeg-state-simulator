"""Tests for disjoint evaluation, paired amplitude search and provenance."""
import numpy as np
import pytest
from .reference import spectral_fit as fit
from .reference.spectral_pairs import MODEL
from .reference.spectral_metrics import epoch_features
from .reference.t1m1_state_realism import preprocess


def test_candidate_and_analysis_plans_are_locked_to_one_another():
    plan = fit.read(fit.PLAN)
    model = fit.read(MODEL)
    assert model["protocol_sha256"] == fit.sha(fit.PLAN)
    assert model["selection_sha256"] == fit.sha(fit.ROOT / plan["human_selection"])
    assert set(model["states"]) == set(plan["states"])
    groups = [plan["fit_seeds"], plan["validation_seeds"], plan["other_seeds"]]
    assert sum(map(len, groups)) == len(set().union(*groups))
    for state, recipe in model["states"].items():
        assert recipe["backgroundScale"] in plan["background_scale"]
        assert set(recipe["rhythms"]) == set(plan["rhythms"][state])
        assert set(recipe["rhythms"].values()) <= set(plan["rhythm_scale"])


def test_full_cross_terms_recover_direct_welch_power_for_correlated_bases():
    fs = 128
    bases = np.random.default_rng(17).normal(size=(3, 4, 60*fs))
    bases[2] += 0.8*bases[0]
    keys = fit.read(fit.PLAN)["features"]
    matrix = fit.power_matrix(bases, fs, keys)
    for amplitudes in ([1, 0, 0], [1, .55, .2], [1, .8, 1.2]):
        combined = np.einsum("i,ict->ct", amplitudes, bases)
        truth = epoch_features(preprocess(combined, fs).reshape(4, 2, -1).transpose(1, 0, 2),
                               fs, diagnostics=False)
        np.testing.assert_allclose(np.einsum("i,efij,j->ef", amplitudes, matrix, amplitudes),
                                   np.stack([truth[k] for k in keys], axis=1), rtol=1e-10)


def test_observation_stress_cannot_enter_the_training_grid():
    plan = fit.read(fit.PLAN)
    for state in plan["states"]:
        entries, matrix = fit.grid(plan, state)
        assert np.all(matrix[:, -1] == 0)
        assert np.all(matrix[:, 0] == 1)
        assert np.all((matrix[:, 1+len(plan["rhythms"][state]):-1] != 0).sum(axis=1) == 1)
        assert len(entries) == len(matrix)
    p = fit.probe_noise(plan, 123, 256, 7680)
    assert np.isfinite(p).all()
    np.testing.assert_array_equal(p, fit.probe_noise(plan, 123, 256, 7680))


def test_fitting_rejects_reserve_or_partial_roster():
    plan = fit.read(fit.PLAN)
    for cohort in ("holdout", "development"):
        with pytest.raises(ValueError, match="development roster"):
            fit.human(plan, {"cohort": cohort, "subjects": []}, "n1", True)
