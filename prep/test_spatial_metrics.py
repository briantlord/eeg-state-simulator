"""Independent signals and analytic controls for the 19-electrode comparison."""
import json

import numpy as np
import pytest
from scipy import signal

from prep.reference import spatial_metrics as spatial

FS = 128
N = FS * 30
LABELS = spatial.SCALP


def _noise(seconds=30):
    return np.random.default_rng(47).standard_normal((19, seconds * FS))


def _features(x):
    return spatial.epoch_features(x[None, :, :], FS)


def test_label_order_direct_electrodes_only_and_common_reference():
    aliases = {"T3": "T7", "T4": "T8", "T5": "P7", "T6": "P8"}
    names = ["EOG", *(f"EEG {aliases.get(ch, ch).upper()}-REF" for ch in LABELS[::-1]), "A1"]
    assert spatial.channel_indices(names) == list(range(19, 0, -1))
    for bad in (LABELS[:-1], ["T7", *LABELS], ["Fp1-F7", *LABELS[1:]],
                ["Fp1-A1", *LABELS[1:]], ["Fp1-REF", "Fp2-M1", *LABELS[2:]]):
        with pytest.raises(ValueError):
            spatial.channel_indices(bad)
    assert sum(spatial.PAIR_COUNTS.values()) == 171
    assert min(spatial.PAIR_COUNTS.values()) > 0


@pytest.mark.parametrize("fs", [128, 256, 500])
def test_preparation_matches_continuous_filter_and_ignores_extra_leads(fs):
    x = np.random.default_rng(1).normal(size=(19, fs * 32))
    common = 50 * np.sin(np.arange(x.shape[1]) / fs)
    z = np.vstack([x[::-1] + common, common * 100])
    original = z.copy()
    result = spatial.prepare_continuous(z, [*LABELS[::-1], "A1"], fs)
    sos = signal.butter(4, [0.5, 45], btype="bandpass", fs=fs, output="sos")
    expected = signal.sosfiltfilt(sos, x - x.mean(axis=0, keepdims=True), axis=-1)
    np.testing.assert_allclose(result, expected, atol=1e-9)
    np.testing.assert_array_equal(z, original)


def test_rank_one_common_mode_rejection_and_power_maps():
    t = np.arange(N) / FS
    loading = np.arange(-9., 10.)
    x = loading[:, None] * (np.sin(2*np.pi*2*t) + np.cos(2*np.pi*14*t))
    f = _features(x)
    assert f["effective_rank"][0] == pytest.approx(1)
    assert f["eig_share_01"][0] == pytest.approx(1)
    for band in ("delta", "sigma"):
        shares = [f[f"{band}_share_{name}"][0] for name in LABELS]
        np.testing.assert_allclose(shares, loading**2 / (loading @ loading), atol=1e-12)
        assert f[band + "_imag_coherency"][0] == pytest.approx(0, abs=1e-12)
    with pytest.raises(ValueError, match="no finite spatial variance"):
        spatial.spatial_metrics(np.tile(x[:1], (19, 1)), LABELS, FS)


def test_white_noise_rank_and_distance_profiles():
    x = _noise()
    white = spatial.spatial_metrics(x, LABELS, FS)
    assert 17 < white["effective_rank"] <= 18.000001
    assert white["eig_share_19"] < 1e-12
    assert sum(white[f"eig_share_{k:02d}"] for k in range(1, 20)) == pytest.approx(1.)
    xy = np.array([[r["x"], r["y"]] for r in json.loads(
        spatial.MONTAGE_PATH.read_text(encoding="utf8"))["channels"]])
    distances = np.linalg.norm(xy[:, None, :] - xy, axis=-1)
    correlated = np.linalg.cholesky(np.exp(-distances**2 / 0.4)) @ x
    smooth = spatial.spatial_metrics(correlated, LABELS, FS)
    assert smooth["corr_near"] > smooth["corr_mid"] > smooth["corr_far"]
    assert smooth["corr_near"] > white["corr_near"] + 0.25
    assert smooth["effective_rank"] < white["effective_rank"]


def test_imaginary_coherency_and_power_cofluctuation_match_analytic_input():
    # Uniformly spaced phases have zero common average. Every pair has a
    # known relative phase, and each 2 s window has the same envelope shape.
    t = np.arange(N) / FS
    phases = 2 * np.pi * np.arange(19) / 19
    envelope = np.repeat(np.linspace(0.5, 1.5, 15), FS * 2)
    x = np.sin(2 * np.pi * 13 * t + phases[:, None]) * envelope
    f = _features(x)
    i, j = np.triu_indices(19, 1)
    expected = np.median(np.abs(np.sin(phases[i] - phases[j])))
    assert f["sigma_imag_coherency"][0] == pytest.approx(expected, abs=1e-12)
    assert f["sigma_log_power_corr"][0] == pytest.approx(1., abs=1e-12)
    stationary = _features(x / envelope)
    summary = spatial.summarize(stationary)
    assert summary["sigma_log_power_corr"] is None
    assert summary["delta_imag_coherency"] is None
    json.dumps(summary, allow_nan=False)


def test_discontinuities_are_filtered_separately_and_no_windows_cross_breaks():
    x = _noise(120)
    x[:, 2*N:] += np.arange(19)[:, None] * 500
    full = spatial.spatial_metrics(x, LABELS, FS, breaks=[2*N], starts=[N, 2*N])
    left = spatial.prepare_continuous(x[:, :2*N], LABELS, FS)
    right = spatial.prepare_continuous(x[:, 2*N:], LABELS, FS)
    expected = spatial.summarize(spatial.epoch_features(np.stack([left[:, N:], right[:, :N]]), FS))
    assert full == expected
    with pytest.raises(ValueError, match="acquisition break"):
        spatial.spatial_metrics(x, LABELS, FS, starts=[N+10], breaks=[2*N])
    for bad in ([2*N, N], [0], [N, N], [N/2], [4*N]):
        with pytest.raises(ValueError):
            spatial.spatial_metrics(x, LABELS, FS, breaks=bad)
    for bad in ([N, N+3], [0.5], [-1], [3*N+1], []):
        with pytest.raises(ValueError):
            spatial.spatial_metrics(x, LABELS, FS, starts=bad)


def test_nonadjacent_selected_epochs_keep_original_filter_context():
    x = _noise(90)
    x[3, N+1:2*N-1] += 50
    filtered = spatial.prepare_continuous(x, LABELS, FS)
    expected = spatial.summarize(spatial.epoch_features(np.stack([filtered[:, :N], filtered[:, -N:]]), FS))
    observed = spatial.spatial_metrics(x, LABELS, FS, starts=[0, 2*N])
    assert observed == expected
    spliced = spatial.spatial_metrics(np.hstack((x[:, :N], x[:, -N:])), LABELS, FS)
    assert abs(spliced["effective_rank"] - observed["effective_rank"]) > 1


def test_unsupported_recording_and_invalid_summary_refusals():
    x = _noise()
    for raw, fs in [(x[:, :-1], FS), (x[:-1], FS), (x * np.nan, FS), (x, 90), (x, 128.1)]:
        with pytest.raises(ValueError):
            spatial.spatial_metrics(raw, LABELS, fs)
    with pytest.raises(ValueError, match="common average"):
        _features(x)
    for bad in ({}, {"x": []}, {"x": [1], "y": [1, 2]}, {"x": [np.inf]}):
        with pytest.raises(ValueError):
            spatial.summarize(bad)
