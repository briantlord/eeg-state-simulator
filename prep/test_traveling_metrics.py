"""Analytic and negative controls for the Phase 5 sensor-level timing probe."""
import json

import numpy as np
import pytest

from .reference import spatial_metrics as sm, traveling_metrics as tm

T = np.arange(tm.SAMPLES) / tm.FS


def _car(x):
    return x - x.mean(axis=-2, keepdims=True)


def _plane(ms):
    # The centers of Fp1–F3 and P3–O1 span 1.46 montage units.
    y = np.array([row["y"] for row in json.loads(sm.MONTAGE_PATH.read_text())["channels"]])
    field = np.sin(2*np.pi*(T + y[:, None] * ms / 1460))
    return _car(field)


def _noise():
    return _car(np.random.default_rng(429).normal(size=(10, 19, tm.SAMPLES)))


def test_delayed_plane_wave_time_reversal_and_direction():
    x = _plane(80)[None, :, :]
    for y, sign in ((x, 1), (x[..., ::-1], -1), (_plane(-80)[None], -1)):
        data = tm.measure(y)
        m = data["metrics"]
        assert m["valid_fraction"] == 1
        assert m["lag_ms"] == pytest.approx(sign * 80, abs=1000/tm.FS)
        assert m["abs_lag_ms"] == abs(m["lag_ms"])
        assert m["forward_fraction"] == float(sign == 1)
        assert m["reverse_fraction"] == float(sign == -1)
        assert m["zero_fraction"] == 0
        assert m["lag_coherence"] > .99
        assert m["shuffled_coherence"] < .5
        assert all(r["coherence"] > r["shuffled_p95"] for r in data["lags"])


def test_synchronous_field_with_inverted_posterior_polarity():
    x = np.zeros((1, 19, tm.SAMPLES))
    for front, _, back, _ in tm.PAIRS:
        x[0, sm.SCALP.index(front)] = np.sin(2*np.pi*T)
        x[0, sm.SCALP.index(back)] = -2*np.sin(2*np.pi*T)
    data = tm.measure(_car(x))
    m = data["metrics"]
    assert m["lag_ms"] == 0 and m["zero_fraction"] == 1
    assert m["lag_coherence"] == pytest.approx(1)
    assert m["delta_rank"] == pytest.approx(1)
    assert m["sigma_rank"] is None
    assert data["covariance"]["sigma"] is None
    json.dumps(data, allow_nan=False)


def test_no_timing_claim_from_boundary_or_spectral_leakage():
    for x, status in ((_plane(230), "boundary"),
                      (np.arange(-9, 10)[:, None] * np.sin(2*np.pi*13*T), "no_power")):
        observed = tm.measure(x[None])
        assert all(r["status"] == status and r["lag_ms"] is None for r in observed["lags"])
        m = observed["metrics"]
        assert m["valid_fraction"] == 0
        assert m["lag_ms"] is m["lag_iqr_ms"] is m["forward_fraction"] is None


def test_noise_control_and_trace_normalization():
    x = _noise()
    original = x.copy()
    observed = tm.measure(x)
    np.testing.assert_array_equal(x, original)
    assert observed["metrics"]["valid_fraction"] <= .15
    assert abs(observed["metrics"]["lag_coherence"] - observed["metrics"]["shuffled_coherence"]) < .1
    assert observed["covariance_epochs"] == dict.fromkeys(tm.MATRICES, 10)
    assert 17 < observed["metrics"]["full_rank"] <= 18.00001
    for matrix in observed["covariance"].values():
        a = np.asarray(matrix)
        np.testing.assert_allclose(a, a.T, atol=1e-14)
        np.testing.assert_allclose(a.sum(axis=0), 0, atol=1e-14)
        assert np.trace(a) == pytest.approx(1)
        assert np.linalg.eigvalsh(a)[0] > -1e-14
    # Changing amplitude or reordering isolated epochs cannot move these matrices.
    scaled = tm.measure(x[::-1] * np.geomspace(.001, 1000, len(x))[:, None, None])
    for distance in tm.compare(observed, scaled).values():
        assert distance < 1e-13
    json.dumps(observed, allow_nan=False)


def test_separate_band_matrices_and_effective_ranks():
    a, b = np.zeros(19), np.zeros(19)
    a[:2] = (1, -1)
    b[2:4] = (1, -1)
    x = a[:, None]*np.sin(2*np.pi*T) + b[:, None]*np.cos(2*np.pi*13*T)
    data = tm.measure(x[None])
    delta, sigma = np.outer(a, a)/2, np.outer(b, b)/2
    np.testing.assert_allclose(data["covariance"]["delta"], delta, atol=1e-12)
    np.testing.assert_allclose(data["covariance"]["sigma"], sigma, atol=1e-12)
    np.testing.assert_allclose(data["covariance"]["full"], (delta+sigma)/2, atol=1e-12)
    assert data["metrics"]["full_rank"] == pytest.approx(2)
    assert data["metrics"]["delta_rank"] == pytest.approx(1)
    assert data["metrics"]["sigma_rank"] == pytest.approx(1)


def test_independent_epochs_mixing_opposite_directions_and_equal_unit_weights():
    early, late = _plane(80), _plane(-80)
    a, b = tm.measure(early[None]), tm.measure(late[None])
    pair = tm.measure(np.stack([early, late]))
    for side in (0, 1):
        for offset, unit in ((0, a), (2, b)):
            row = pair["lags"][side + offset]
            assert row["lag_ms"] == unit["lags"][side]["lag_ms"]
            assert row["coherence"] == pytest.approx(unit["lags"][side]["coherence"])
    assert pair["metrics"]["lag_ms"] == 0
    assert pair["metrics"]["zero_fraction"] == 0
    assert pair["metrics"]["lag_iqr_ms"] > 145
    weak = tm.measure(np.stack([_plane(230)] * 3))
    cohort = tm.aggregate([a, weak])
    assert cohort["metric_units"]["lag_ms"] == 1
    assert cohort["metrics"]["lag_ms"] == a["metrics"]["lag_ms"]
    assert cohort["covariance_units"]["sigma"] == 0
    assert tm.compare(cohort, a)["sigma"] is None
    assert tm.compare(cohort, a)["full"] == pytest.approx(tm.compare(weak, a)["full"]/2)
    json.dumps(cohort, allow_nan=False)


def test_reject_invalid_input_and_corrupt_covariance():
    x = _plane(80)[None]
    for invalid in (x[:, :, :-1], x[:, :-1], x + 1, x * np.nan, x * 0, x[:0]):
        with pytest.raises(ValueError):
            tm.measure(invalid)
    a = tm.measure(x)
    a["covariance"]["delta"][0][1] += 1
    with pytest.raises(ValueError, match="covariance"):
        tm.aggregate([a])
    with pytest.raises(ValueError, match="covariance"):
        tm.compare(a, a)
    with pytest.raises(ValueError):
        tm.aggregate([])
