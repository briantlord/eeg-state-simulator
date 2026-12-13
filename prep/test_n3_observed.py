"""Parity, boundary and null tests on generated waveforms. No HMC inputs required."""
import json

import numpy as np
import pytest

from .reference import n3_observed as n3


def _tone(f, amplitude):
    return amplitude * np.sin(2 * np.pi * f * np.arange(n3.N) / n3.FS)


def test_batched_proxy_is_exactly_the_existing_central_scorer():
    x = np.stack([np.zeros(n3.N), _tone(1, 60), _tone(1, 20),
                  np.random.default_rng(42).normal(0, 145, n3.N)])
    features = n3.fast_features(x)
    fractions = []
    for i, epoch in enumerate(x):
        sig = np.stack([epoch, np.zeros_like(epoch)])
        fractions.append(n3.g5.aasm_fraction(sig, ["C3", "A2"], n3.FS))
        y = n3.g5.aasm_filtered(epoch, n3.FS)
        assert features["peak_uv"][i] == np.max(np.abs(y))
        assert features["ptp_uv"][i] == np.ptp(y)
    np.testing.assert_array_equal(features["occupancy"], fractions)
    got = n3.measure(x, with_yasa=False)
    assert got["occupancy_p50"] == np.median(fractions)
    assert got["proxy_pass"] == np.mean(np.array(fractions) >= 0.2)


@pytest.mark.parametrize("bad", [np.empty((0, n3.N)), np.empty(n3.N), np.empty((1, 20)),
                                 np.full((1, n3.N), np.nan)])
def test_malformed_records_fail_before_scoring(bad):
    with pytest.raises(ValueError, match="Expected"):
        n3.measure(bad)


def test_cluster_definition_uses_only_same_epoch_negative_peaks_and_counts_once():
    measured = n3._clustering([[0.2, 2.2, 3.2, 28.5], [0.1], []])
    assert measured["sw_cluster_fraction"] == 3/5
    assert measured["sw_interval_s_p50"] == pytest.approx(2)
    assert n3._clustering([[], []])["sw_cluster_fraction"] is None


def test_yasa_boundary_parity_zero_detection_and_invalid_amplitude():
    full, weak = _tone(1, 65), _tone(1, 5)
    first = n3.measure(full[None])
    second = n3.measure(weak[None])
    pair = n3.measure(np.stack([full, weak]))
    assert first["sw_count"] > 10 and second["sw_count"] == 0
    assert second["sw_min"] == 0 and second["sw_zero_fraction"] == 1
    assert second["sw_ptp_uv_p50"] is None and second["sw_cluster_fraction"] is None
    assert pair["sw_count"] == first["sw_count"]
    assert pair["sw_zero_fraction"] == 0.5
    assert pair["sw_min"] == first["sw_min"] / 2
    assert pair["sw_ptp_uv_p50"] == pytest.approx(first["sw_ptp_uv_p50"])
    assert pair["sw_duration_s_p50"] == pytest.approx(1, abs=0.05)
    assert pair["sw_cluster_fraction"] == first["sw_cluster_fraction"]
    json.dumps(pair, allow_nan=False)
    with pytest.raises(ValueError, match="amplitude"):
        n3.measure(np.stack([full, np.zeros_like(weak)]))


def test_summary_gives_each_participant_one_vote_and_preserves_missing_measurements():
    rows = [{"n_epochs": n, "fraction": x, "empty": None} for n, x in [(10, 0), (120, 1), (30, 0.2)]]
    assert n3.summarize(rows) == {"n_epochs": 30.0, "fraction": 0.2, "empty": None}
    with pytest.raises(ValueError, match="matching"):
        n3.summarize([*rows, {}])
