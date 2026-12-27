"""Synthetic feature and weighting checks for the v3 calibration comparison."""
import json

import numpy as np
import pytest

from prep.reference import spectral_metrics as v3
from prep.reference import t1m1_state_realism as v2


def tone(f, fs=128):
    return np.sin(2 * np.pi * f * np.arange(fs * 30) / fs)


@pytest.mark.parametrize("fs", [128, 256])
def test_v3_retains_v2_welch_edges_and_denominator(fs):
    epochs = np.random.default_rng(5).standard_normal((5, 4, 30 * fs))
    epochs[0] += sum(tone(f, fs) for f in [0.5, 4, 8, 11, 13, 16, 30])
    old = v2.metrics(epochs, fs)
    features = v3.epoch_features(epochs, fs)
    core = v3.epoch_features(epochs, fs, diagnostics=False)
    assert v2.BANDS == v3.BANDS
    for key in core:
        np.testing.assert_array_equal(features[key], core[key])
    summary = v3.summarize([features])
    json.dumps(summary, allow_nan=False)
    for band in v2.BANDS:
        assert np.mean(core[band + "_uv2"]) == pytest.approx(old[band + "_uv2"])
        assert summary["pooled"][band + "_rel"] == pytest.approx(old[band + "_rel"])


def test_measurements_match_known_power_peak_and_spatial_loading():
    amplitudes = np.arange(1, 5)[:, None]
    record = (amplitudes * tone(10))[None, :, :]
    result = v3.epoch_features(record, 128)
    assert result["alpha_peak_hz"][0] == 10
    assert result["alpha_rel"][0] == pytest.approx(1)
    assert result["alpha_uv2"][0] == pytest.approx(np.mean(amplitudes**2) / 2)
    for label, amplitude in zip(v3.LEADS, amplitudes.ravel()):
        assert result[f"{label}_alpha_uv2"][0] == pytest.approx(amplitude**2 / 2)
    assert result["rms_uv"][0] == pytest.approx(np.sqrt(np.mean(record**2)))
    assert result["mad_uv"][0] == pytest.approx(np.median(np.abs(tone(10))) * 2.5 * 1.4826)


def test_bipolar_channel_removes_common_mastoid_and_flags_exact_cancellation():
    common = np.tile(tone(1), (1, 4, 1))
    no_support = v3.epoch_features(common, 128)
    assert no_support["bipolar_valid"][0] == 0
    assert v3.summarize([no_support])["typical"]["bipolar_delta_rel"] is None
    signals = common.copy()
    signals[:, 1] += tone(10)
    distinct = v3.epoch_features(signals, 128)
    assert distinct["delta_rel"][0] == pytest.approx(0.8)
    assert distinct["bipolar_delta_rel"][0] == pytest.approx(0, abs=1e-12)
    combined = {key: np.r_[no_support[key], distinct[key]] for key in distinct}
    assert v3.summarize([combined])["typical"]["bipolar_delta_rel"] == distinct["bipolar_delta_rel"][0]


def test_two_second_differences_do_not_cross_epoch_boundaries():
    gain = np.repeat(1 + np.arange(15) % 2, 2 * 128)
    data = np.tile(tone(6), (2, 4, 1))
    data[0] *= gain
    data[1] *= 100
    result = v3.epoch_features(data, 128)
    step = 20 * np.log10(2)
    assert result["theta_step_p10_db"][0] == pytest.approx(-step)
    assert result["theta_step_p90_db"][0] == pytest.approx(step)
    assert result["theta_step_abs_db"][0] == pytest.approx(step)
    assert result["theta_step_abs_db"][1] == pytest.approx(0, abs=1e-12)
    reversed_features = v3.epoch_features(data[::-1], 128)
    for key, values in result.items():
        np.testing.assert_allclose(values, reversed_features[key][::-1], atol=1e-12)


def test_high_energy_epoch_changes_pooled_fraction_and_groups_receive_equal_weight():
    epochs = np.repeat(np.stack([tone(10), tone(10), 5 * tone(1)])[:, None, :], 4, axis=1)
    first = v3.epoch_features(epochs, 128, diagnostics=False)
    second = v3.epoch_features(epochs[2:], 128, diagnostics=False)
    first_stats = v3.summarize([first])
    assert first_stats["typical"]["delta_rel"] == pytest.approx(0)
    assert first_stats["pooled"]["delta_rel"] == pytest.approx(25 / 27)
    groups = v3.summarize([first, {k: v.tolist() for k, v in second.items()}])
    assert groups["n_groups"] == 2
    assert groups["n_epochs"] == 4
    assert groups["pooled"]["delta_rel"] == pytest.approx((25 / 27 + 1) / 2)
    assert groups["typical"]["delta_rel"] == pytest.approx(0.5)
    assert groups["p90"]["delta_rel"] == pytest.approx(0.9)
    assert groups["p10"]["delta_rel"] == pytest.approx(0.5)


def test_fraction_comparisons_require_real_power_and_aligned_complete_measurements():
    valid = np.tile(tone(2), (2, 4, 1))
    for invalid in (valid[:0], valid[:, :3], valid[..., :-1], valid * 0, valid * np.nan):
        with pytest.raises(ValueError):
            v3.epoch_features(invalid, 128)
    for bad_rate in (np.nan, 0, 128.25, 70):
        with pytest.raises(ValueError):
            v3.epoch_features(valid, bad_rate)
    group = v3.epoch_features(valid, 128)
    for bad in ([], [group, {}], [{**group, "total_uv2": [1]}],
                [{**group, "delta_uv2": [np.inf, 2]}], [{**group, "beta_uv2": [1, -1]}]):
        with pytest.raises(ValueError):
            v3.summarize(bad)
