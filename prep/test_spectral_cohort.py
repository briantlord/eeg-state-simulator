"""Tests use generated arrays and headers only. No recordings are required."""
from types import SimpleNamespace

import numpy as np
import pytest

from .reference import spectral_cohort as cohort


def test_epoch_selection_covers_each_temporal_bin_without_early_night_bias():
    fs = 256
    n = 30 * fs
    starts = np.arange(240) * n
    selected, counts = cohort.sample_starts(starts[::-1], 240*n, fs)
    assert counts == [10] * 12
    np.testing.assert_array_equal(selected, starts[1::2])


def test_sampling_distributes_sparse_quota_and_never_resamples():
    fs = 256
    n = 30 * fs
    starts = np.r_[np.arange(3), 120 + np.arange(100), 1200 + np.arange(100)] * n
    chosen, counts = cohort.sample_starts(starts, 1440*n, fs)
    assert counts[0] == 3 and sorted([counts[1], counts[10]]) == [58, 59]
    assert np.all(np.isin(chosen, starts)) and len(np.unique(chosen)) == 120
    chosen, _ = cohort.sample_starts(starts[:75], 1440*n, fs)
    np.testing.assert_array_equal(chosen, starts[:75])


def test_stage_labels_preserve_real_gaps_and_exclude_incomplete_epochs():
    fs = 256
    ann = SimpleNamespace(onset=[0, 120, 150], duration=[60, 30, 30],
                          description=["Sleep stage N2", "Sleep stage R", "Sleep stage W"])
    result = cohort.scored_starts(ann, 160*fs, fs)
    assert result["n2"] == [0, 30*fs] and result["rem"] == [120*fs] and not result["wake_ec"]
    ann.onset[1] = 30
    with pytest.raises(ValueError, match="Overlapping"):
        cohort.scored_starts(ann, 160*fs, fs)


def test_qc_flags_depend_on_native_channels_and_record_boundary_steps():
    fs = 256
    x = np.random.default_rng(77).normal(0, 4, (7, 60*fs))
    assert not any(cohort.quality_flags(x, 0, fs).values())
    x[0, :fs] = 0
    x[4, 5] = 500
    x[6, :fs] *= 100
    x[2, 30*fs:] += 250
    assert cohort.quality_flags(x, 0, fs) == {
        "eeg_flat": True, "eeg_extreme": False, "eeg_step": True, "eog": True, "emg": True,
    }
    assert cohort.quality_flags(x, 30*fs, fs)["eeg_step"]
    x[3, :fs] = np.linspace(-300, 300, fs)
    assert cohort.quality_flags(x, 0, fs)["eeg_extreme"]


def test_hash_mismatch_fails_before_processing(tmp_path):
    a = tmp_path / "signal"
    b = tmp_path / "scores"
    a.write_bytes(b"a")
    b.write_bytes(b"b")
    row = {"signal_sha256": cohort.v2.digest(a), "scoring_sha256": "incorrect", "subject": "simulated"}
    with pytest.raises(ValueError, match="checksum mismatch"):
        cohort._subject(a, b, row)


def test_discontinuous_edf_and_inconsistent_eeg_filters_are_rejected(tmp_path):
    header = bytearray(256)
    header[192:197] = b"EDF+D"
    path = tmp_path / "header.edf"
    path.write_bytes(header)
    with pytest.raises(ValueError, match="continuous"):
        cohort._edf_filters(path)
    prefilters = dict.fromkeys(cohort.SIGNALS["eeg"], "HP:0.2Hz LP:35.0Hz")
    assert cohort._lowpass(prefilters) == 35
    prefilters["EEG F4-M1"] = "HP:0.2Hz LP:128.0Hz"
    with pytest.raises(ValueError, match="different prefilters"):
        cohort._lowpass(prefilters)


def test_development_membership_and_holdout_guard(monkeypatch):
    assert len(cohort.reference_rows("development")) == 19
    monkeypatch.setattr(cohort, "reference_rows", lambda *a: pytest.fail("Read before freeze"))
    with pytest.raises(ValueError, match="frozen recipe"):
        cohort.prepare("holdout")
