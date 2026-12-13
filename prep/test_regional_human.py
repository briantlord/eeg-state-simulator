"""Offline tests of the independent ANPHY split and matched synthetic measurement."""
from copy import deepcopy
import json
from types import SimpleNamespace

import numpy as np
import pytest

from .reference import regional_human as rh


def test_matched_spatial_descriptors_and_power_maps():
    # A shuffled 21-channel record with two mastoids should give the same
    # 19-channel result as the previous pilot, including all original features.
    x = np.random.default_rng(21).normal(size=(21, rh.SAMPLES*2))
    x[:19] *= np.linspace(1, 5, 19)[:, None]
    labels = (*rh.sm.SCALP[::-1], "A2", "A1")
    original = x.copy()
    unit = rh.measure(x, labels)
    np.testing.assert_array_equal(original, x)
    expected = rh.sm.spatial_metrics(x, labels, rh.FS)
    assert {k: unit["median"][k] for k in expected} == pytest.approx(expected)
    assert unit["n_epochs"] == 2
    for band in ("delta", "sigma", "total"):
        by_lead = np.stack([unit["epochs"][f"{band}_uv2_{k}"] for k in rh.sm.SCALP])
        np.testing.assert_allclose(by_lead.mean(axis=0), unit["epochs"][f"{band}_uv2"])
        if band != "total":
            shares = np.stack([unit["epochs"][f"{band}_share_{k}"] for k in rh.sm.SCALP])
            np.testing.assert_allclose(by_lead/by_lead.sum(axis=0), shares, rtol=1e-12)
    json.dumps(unit, allow_nan=False)


def test_exact_bin_centered_power_scaling_and_reference_voltage():
    # Paired opposite voltages keep the common average exactly zero.
    x = np.zeros((1, 19, rh.SAMPLES))
    t = np.arange(rh.SAMPLES) / rh.FS
    x[0, 0] = 4*np.sin(2*np.pi*2*t) + 3*np.sin(2*np.pi*13*t)
    x[0, 1] = -x[0, 0]
    unit = rh._unit(x)
    m = unit["median"]
    assert m["delta_uv2_Fp1"] == pytest.approx(4**2/2)
    assert m["sigma_uv2_Fp1"] == pytest.approx(3**2/2)
    assert m["total_uv2_Fp1"] == pytest.approx(12.5)
    assert m["rms_uv_Fp1"] == pytest.approx(np.sqrt(12.5))
    assert m["total_uv2"] == pytest.approx(25/19)
    assert m["rms_uv"] == pytest.approx(np.sqrt(25/19))
    assert m["high_log_power_corr"] is None
    assert unit["iqr"]["high_log_power_corr"] is None
    json.dumps(unit, allow_nan=False)


def test_measure_rejects_incomplete_or_misaligned_exports():
    with pytest.raises(ValueError, match="complete"):
        rh.measure(np.ones((19, rh.SAMPLES+1)))
    with pytest.raises(ValueError, match="256"):
        rh.measure(np.ones((19, rh.SAMPLES)), fs=128)
    with pytest.raises(ValueError, match="Duplicate"):
        rh.measure(np.ones((19, rh.SAMPLES)), labels=["C3"]*19)


def test_aggregate_distinguishes_within_and_between_person_spread():
    units = [{"median": {"x": x, "y": None}, "iqr": {"x": iq, "y": None}}
             for x, iq in ((1., 5.), (3., 2.), (25., 4.))]
    assert rh.aggregate(units) == {
        "n_units": 3, "median": {"x": 3., "y": None}, "between_iqr": {"x": 12., "y": None},
        "within_iqr": {"x": 4., "y": None},
    }
    units[0]["iqr"] = {"x": 3.}
    with pytest.raises(ValueError, match="Mismatched"):
        rh.aggregate(units)
    with pytest.raises(ValueError, match="No units"):
        rh.aggregate([])


def test_frozen_cohorts_are_disjoint_and_match_downloads():
    source = json.loads((rh.PREP / "fixtures/anphy_v2.json").read_text(encoding="utf8"))
    assert rh._roster(source, "development") == ["EPCTL04", "EPCTL07", "EPCTL09"]
    assert rh._roster(source, "confirmation") == ["EPCTL12", "EPCTL13", "EPCTL14"]
    bad = deepcopy(source)
    bad["confirmation"][0] = "EPCTL01"
    with pytest.raises(ValueError, match="cohorts"):
        rh._roster(bad, "confirmation")
    bad = deepcopy(source)
    bad["recordings"][0]["score_sha256"] = "0"*64
    with pytest.raises(ValueError, match="protocol"):
        rh._roster(bad, "development")


def test_confirmation_checks_digest_and_lock_before_cache_access(tmp_path, monkeypatch):
    model = tmp_path / "model.json"
    monkeypatch.setattr(rh, "MODEL_PATH", model)
    with pytest.raises(ValueError, match="digest"):
        rh.evaluate(tmp_path, "confirmation")
    rh._verify_model("development", None)
    for stage in ("development", "frozen"):
        model.write_text(json.dumps(dict(id="regional-v5", stage=stage, recipe={"gain": 1})), encoding="utf8")
        with pytest.raises(ValueError, match="digest"):
            rh.evaluate(tmp_path, "confirmation", "f"*64)
        if stage == "development":
            with pytest.raises(ValueError, match="frozen"):
                rh.evaluate(tmp_path, "confirmation", rh.digest(model))
        else:
            rh._verify_model("confirmation", rh.digest(model))


def test_human_windows_filter_with_context_and_check_clock():
    width = 20
    raw = np.random.default_rng(22).normal(size=(19, 50000))
    annotation = np.zeros((50, width), dtype="<i2")
    for t in range(len(annotation)):
        tal = f"+{t}.25\x14\x14".encode("ascii")
        annotation[t] = np.frombuffer(tal.ljust(2*width, b"\0"), dtype="<i2")
    edf = SimpleNamespace(records=annotation, read_uv=lambda a, b: raw[:, a*1000:b*1000])
    actual = rh._window(edf, 10, width)
    resampled = rh.signal.resample_poly(raw, 256, 1000, axis=-1)
    expected = rh.sm.prepare_continuous(resampled, rh.sm.SCALP, 256)[:, 2560:10240]
    np.testing.assert_allclose(actual, expected)
    annotation[44] = annotation[45]
    with pytest.raises(ValueError, match="discontinuity"):
        rh._window(edf, 10, width)
    annotation[44] = 0
    with pytest.raises(ValueError, match="timekeeping"):
        rh._window(edf, 10, width)
