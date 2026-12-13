"""Phase 13 source separation against the pinned bipolar measurements."""
from itertools import combinations

import numpy as np
import pytest

from .reference import repeat_nights as repeat
from .reference import sigma_power as power

N = 300 * 256


def _record(parts):
    # Both virtual midpoints participate. A common reference must cancel.
    parts[-1] = parts[0] + parts[1]
    frontal, posterior = parts[:-1].sum(axis=0)
    x = np.zeros((len(power.LEADS), N))
    x[power.LEADS.index("Fp1")] = 1.5 * frontal
    x[power.LEADS.index("Cz")] = -.25 * frontal
    x[power.LEADS.index("Pz")] = .25 * posterior
    x[power.LEADS.index("O2")] = -1.5 * posterior
    return x + 7.0


def test_auto_and_cross_normalization_and_sign():
    t = np.arange(N) / 256
    parts = np.zeros((6, 2, N))
    parts[0] = 4 * np.sin(2*np.pi*13*t)
    parts[2] = parts[0] * np.array([.5, -.5])[:, None]
    parts[4] = 3 * np.cos(2*np.pi*2*t)
    full = _record(parts)
    parts.setflags(write=False)
    result = power.describe(full, power.LEADS, parts)
    assert power.PARTS == ("gain", "residual", "fast", "slow", "other")
    assert power.TERMS == power.PARTS + tuple(":".join(p) for p in combinations(power.PARTS, 2))
    terms = result["terms"]
    assert terms.shape == (10, 2, 15)
    np.testing.assert_allclose(terms[..., 0], 8, rtol=.005)
    np.testing.assert_allclose(terms[..., 2], 2, rtol=.005)
    cross = terms[..., power.TERMS.index("gain:fast")]
    np.testing.assert_allclose(cross, terms[..., 0] * [1, -1], atol=1e-12)
    np.testing.assert_allclose(terms.sum(axis=-1)[:, 0], 18, rtol=.005)
    np.testing.assert_allclose(terms.sum(axis=-1)[:, 1], 2, rtol=.005)
    assert result["maxVoltageError"] < 1e-11 and result["maxPowerError"] < 1e-11


def test_complete_cancellation_and_analytic_band_edges():
    # At 100 Hz the 11 and 16 Hz bin-centred tones share power with their two
    # adjacent bins in the ratio 1:4:1. Only the 11 Hz center bin contributes.
    data = np.zeros((5, 10, 2, 3000))
    t = np.arange(3000) / 100
    data[0] = np.sin(2*np.pi*11*t)
    data[1] = -data[0]
    data[3] = np.sin(2*np.pi*16*t)
    terms = power._terms(data)
    np.testing.assert_allclose(terms[..., 0], 5/12, atol=1e-12)
    np.testing.assert_allclose(terms[..., 3], 1/12, atol=1e-12)
    np.testing.assert_allclose(terms[..., 5], -5/6, atol=1e-12)
    np.testing.assert_allclose(terms.sum(axis=-1), 1/12, atol=1e-12)


def test_all_two_source_sums_match_independent_epoch_welch():
    parts = np.random.default_rng(419).normal(size=(6, 2, N))
    parts[:, :, ::30*256] += 150  # Expose any filtering across epoch boundaries.
    full = _record(parts)
    terms = power.describe(full, power.LEADS, parts)["terms"]
    for i, j in combinations(range(5), 2):
        cross = power.TERMS.index(f"{power.PARTS[i]}:{power.PARTS[j]}")
        expected = power._welch(parts[i]+parts[j])[0]
        np.testing.assert_allclose(terms[..., [i, j, cross]].sum(axis=-1), expected, atol=1e-12)
    reference = repeat.synthetic(full, power.LEADS)
    np.testing.assert_allclose(np.median(terms.sum(axis=-1), axis=0),
                               [reference["frontal_sigma_uv2"], reference["posterior_sigma_uv2"]])


def test_malformed_data_and_wrong_order():
    parts = np.zeros((6, 2, N))
    full = _record(parts)
    for x, components in ((full[:, :-1], parts), (full, parts[:-1]),
                          (full, parts.astype(np.float32)), (full.astype(np.float32), parts)):
        with pytest.raises(ValueError, match="shape"):
            power.describe(x, power.LEADS, components)
    for leads, fs in ((power.LEADS[::-1], 256), (power.LEADS, 128)):
        with pytest.raises(ValueError, match="montage"):
            power.describe(full, leads, parts, fs)
    for x, index in ((parts, (-1, 0, -1)), (full, (power.LEADS.index("Cz"), -1))):
        original = x[index]
        x[index] = np.nan
        with pytest.raises(ValueError, match="finite"):
            power.describe(full, power.LEADS, parts)
        x[index] = original + 1
        with pytest.raises(ValueError, match="voltage"):
            power.describe(full, power.LEADS, parts)
        x[index] = original


def test_reject_missing_cross_term(monkeypatch):
    parts = np.random.default_rng(111).normal(size=(6, 2, N))
    full = _record(parts)
    original = power._terms

    def damaged(epochs):
        terms = original(epochs)
        terms[..., power.TERMS.index("fast:slow")] = 0
        return terms

    monkeypatch.setattr(power, "_terms", damaged)
    with pytest.raises(ValueError, match="power reconstruction"):
        power.describe(full, power.LEADS, parts)
