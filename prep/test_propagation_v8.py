"""Phase 7 analytic checks. Run python -m prep.test_propagation_v8 for the stress test."""
import copy
import json

import numpy as np
import pytest

from .reference import propagation_v8 as probe
from .reference.spatial_metrics import MONTAGE_PATH, SCALP

T = np.arange(probe.SAMPLES) / probe.FS
Y = np.array([r["y"] for r in json.loads(MONTAGE_PATH.read_bytes())["channels"]])
TWO_PI = 2 * np.pi


def _plane(ms, hz=1):
    """Delay is milliseconds per vertical coordinate of the montage diagram."""
    return np.sin(TWO_PI * hz * (T + Y[:, None]*ms/1000))


def test_independent_gradients_and_reversal():
    old = {"Fp1","Fp2","F3","F4","Fz","P3","P4","Pz","O1","O2"}
    for key in ("primary", "lateral"):
        names = [label for group in probe.PLAN[key] for label in group]
        assert len(names) == len(set(names)) and set(names) <= set(SCALP)
    assert old.isdisjoint(names)
    field = _plane(50)
    for x, sign in [(field, 1), (field[:, ::-1], -1), (_plane(-50), -1)]:
        data = probe.measure(x[None])
        m = data["metrics"]
        # The centers of the broad gradients span ~1.49 coordinate units.
        # The lateral gradients span 0.59. Different latencies are expected.
        assert m["lag_ms"] == pytest.approx(sign*74.5, abs=1)
        assert m["lateral_lag_ms"] == pytest.approx(sign*29.5, abs=1)
        assert m["support_fraction"] == m["lateral_support_fraction"] == 1
        assert sign*m["score"] > .7 and sign*m["lateral_score"] > .3
        assert all(sign*v > .7 for v in data["dropout_scores"].values())
        assert data["epochs"][0]["reversal_tail"] == 2/128


def test_common_reference_amplitude_and_polarity():
    x = np.stack([_plane(50), _plane(-65)])
    original = x.copy()
    base = probe.measure(x)
    np.testing.assert_array_equal(x, original)
    common = np.random.default_rng(114).normal(size=(2, 1, len(T)))
    # Reverse both posterior row signs, including temporal leads T3 and T4.
    posterior = {c for key in ("primary", "lateral") for row in probe.PLAN[key][2:] for c in row}
    signs = np.array([(-1 if c in posterior else 1) for c in SCALP])
    for y in (x + common, x - x.mean(axis=1, keepdims=True), x*signs[:, None],
              x*np.array([.003, -700])[:, None, None]):
        test = probe.measure(y)
        assert test["metrics"] == pytest.approx(base["metrics"], abs=1e-10)
        assert test["dropout_scores"] == pytest.approx(base["dropout_scores"], abs=1e-10)


def test_zero_lag_and_weak_power_cannot_be_directional():
    synchronous = Y[:, None] * np.cos(TWO_PI*T)
    # Negative amplitudes impose an exactly inverted posterior phase.
    for x, status in [(synchronous, "zero"), (_plane(1), "zero"),
                      (_plane(50, 13), "no_power"), (_plane(0), "no_power")]:
        result = probe.measure(x[None])
        for key in ("epochs", "lateral_epochs"):
            row = result[key][0]
            assert row["status"] == status
            assert row["lag_ms"] is None and row["score"] == 0
        json.dumps(result, allow_nan=False)
    boundary = probe.measure(_plane(150)[None])["epochs"][0]
    assert boundary["status"] == "boundary" and boundary["score"] == 0
    assert boundary["lag_ms"] is None


def test_channel_omission_and_pole_free_check():
    field = _plane(50)
    base = probe.measure(field[None])
    field[SCALP.index("Fp1")] += 5*np.cos(TWO_PI*T)
    contaminated = probe.measure(field[None])
    assert base["metrics"]["lateral_score"] == pytest.approx(contaminated["metrics"]["lateral_score"])
    assert base["dropout_scores"]["Fp1"] == pytest.approx(contaminated["dropout_scores"]["Fp1"])
    assert abs(base["metrics"]["score"] - contaminated["metrics"]["score"]) > .3


def test_one_vote_per_person_and_no_splicing():
    forward = _plane(50)
    a = probe.measure(forward[None])
    b = probe.measure(np.stack([forward[:, ::-1]]*3))
    both = probe.measure(np.stack([forward, forward[:, ::-1]]))
    assert both["metrics"]["score"] == pytest.approx(0, abs=1e-13)
    assert both["epochs"][1]["lag_ms"] == pytest.approx(b["epochs"][0]["lag_ms"])
    merged = probe.aggregate([a,b])
    assert merged["metrics"]["score"] == pytest.approx(0, abs=1e-13)
    assert merged["counts"]["valid"] == 4 and merged["lag_units"] == 2
    assert merged["score_interval"] == pytest.approx([b["metrics"]["score"],a["metrics"]["score"]])
    assert merged["metrics"]["support_fraction"] == 1
    assert probe.aggregate([a])["score_interval"] is None
    weak = probe.aggregate([a, probe.measure(_plane(0)[None])])
    assert weak["lag_units"] == 1 and weak["metrics"]["support_fraction"] == .5
    assert weak["metrics"]["lag_ms"] == a["metrics"]["lag_ms"]
    json.dumps(merged, allow_nan=False)


def test_malformed_data_fail_closed():
    field = _plane(50)[None]
    for x in (field[:, :-1], field[:, :, 1:], field * np.nan, field[:0], field[0]):
        with pytest.raises(ValueError):
            probe.measure(x)
    with pytest.raises(ValueError):
        probe.aggregate([])
    a = probe.measure(field)
    for field, key, value in (("metrics", "score", 0), ("dropout_scores", "Fp1", 1.5)):
        b = copy.deepcopy(a)
        b[field][key] = value
        with pytest.raises(ValueError):
            probe.aggregate([a,b])


def _stress():
    """Paired synthetic conditions across independent nuisance realizations."""
    rng = np.random.default_rng(78623)
    refreshed = np.random.default_rng(78624)
    records = {key:[] for key in ("forward", "reverse", "synchronous", "independent",
                                   "forward_strong", "reverse_strong", "reset")}
    carriers = np.exp(1j*TWO_PI*np.array([.53,.72,.91,1.16])[:, None]*T)
    for _ in range(10):
        # Each six-epoch recording has spatially independent, in-band interference.
        phase = rng.uniform(-np.pi, np.pi, size=(6, 1, 1))
        z = rng.normal(size=(6, 19, 4, 2))
        nuisance = ((z[..., 0]+1j*z[..., 1]) @ carriers).real/2
        nuisance += rng.normal(size=nuisance.shape)
        wave = TWO_PI*T + phase
        layers = {"forward": np.sin(wave + TWO_PI*.05*Y[:, None]),
                  "reverse": np.sin(wave - TWO_PI*.05*Y[:, None]),
                  "synchronous": Y[:, None] * np.sin(wave),
                  "independent": 0}
        for key, signal in layers.items():
            records[key].append(probe.measure(nuisance + 5*signal))
        for key in ("forward","reverse"):
            records[key+"_strong"].append(probe.measure(nuisance + 20*layers[key]))
        # The continuous tones above give phase memory across windows.
        # Reset independent amplitudes and phases at every window here.
        z = refreshed.normal(size=(6, 19, probe.WINDOWS, 4, 2))
        noise = refreshed.normal(size=nuisance.shape)
        bands = ((z[..., 0]+1j*z[..., 1]) @ carriers[:, :probe.WINDOW]).real/2
        noise[:, :, probe.CROP:-probe.CROP] += bands.reshape(6, 19, -1)
        records["reset"].append(probe.measure(noise))
    return {k:probe.aggregate(v) for k,v in records.items()}


def test_noisy_plane_controls():
    results = _stress()
    for prefix in ("", "lateral_"):
        key = prefix+"score_interval"
        # Large waves are distinguishable. Weak waves can be obscured by
        # persistent narrow-band interference even on a noiseless time base.
        assert results["forward_strong"][key][0] > 0
        assert results["reverse_strong"][key][1] < 0
        assert results["forward"]["metrics"][prefix+"score"] > results["reverse"]["metrics"][prefix+"score"]
        for control in ("synchronous", "independent", "reset"):
            assert abs(results[control]["metrics"][prefix+"score"]) < .1
        # The sign screen can be fooled by unrelated tones that maintain
        # phase across windows. Preserve this failure in the regression suite.
        assert results["independent"]["metrics"][prefix+"support_fraction"] > .2
        assert results["reset"]["metrics"][prefix+"support_fraction"] < .15


if __name__ == "__main__":
    print(json.dumps(_stress(), indent=2, allow_nan=False))
