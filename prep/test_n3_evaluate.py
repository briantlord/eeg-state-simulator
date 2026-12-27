"""Pairing, signal path and missing-measurement checks using controlled inputs."""
from hashlib import sha256
import json
from types import SimpleNamespace

import numpy as np
import pytest

from . import epochio
from .reference import n3_evaluate as ev
from .signal_identity import signal_identity


def test_n3_pair_grid_has_exact_arm_matches_and_disjoint_seeds():
    plan = ev.read(ev.PLAN)
    jobs = ev._jobs(plan)
    assert len(jobs) == len(set(jobs)) == 54
    for d, count in [(600, 8), (300, 6), (90, 4)]:
        seeds = [{s for s, seconds, a in jobs if d == seconds and arm == a} for arm in ev.ARMS]
        assert seeds[0] == seeds[1] == seeds[2]
        assert len(seeds[0]) == count
    plan["pairs"][0]["seeds"][0] = plan["trainSeeds"][0]
    with pytest.raises(ValueError, match="training seed"):
        ev._jobs(plan)


def test_n3_frozen_identity_and_protocol_checks(monkeypatch, tmp_path):
    path = tmp_path / "model.json"
    monkeypatch.setattr(ev, "MODEL", path)
    model = {"id": "hmc-v4", "stage": "frozen", "recipe": {"ratePerMin": 9},
             "inputs": {p.name: ev.sha(p) for p in (ev.PLAN, ev.obs.PLAN_PATH, ev.SPECTRAL_PLAN)}}
    path.write_text(json.dumps(model), encoding="utf8")
    expected = ev.sha(path)
    assert ev._identity(expected)[path.name] == expected
    model["stage"] = "development"
    path.write_text(json.dumps(model), encoding="utf8")
    with pytest.raises(ValueError, match="frozen"):
        ev._identity(ev.sha(path))
    model["stage"] = "frozen"
    model["inputs"][ev.PLAN.name] = "stale"
    path.write_text(json.dumps(model), encoding="utf8")
    with pytest.raises(ValueError, match="SHA-256"):
        ev._identity(expected)
    with pytest.raises(ValueError, match="protocols"):
        ev._identity(ev.sha(path))


@pytest.fixture
def record():
    calibration = ev.read(ev.CALIBRATION)
    recipe = {"ratePerMin": 9}
    fs, n = ev.obs.FS, ev.obs.N
    names = ["A1", "A2", "C3", "C4", "F4", "O2"]
    signals = np.random.default_rng(2).normal(size=(2, len(names), n))
    signals[1, 2] += 80 * np.sin(2 * np.pi * np.arange(n) / fs)
    data = np.concatenate(signals, axis=1)
    data.setflags(write=False)
    epochs = [epochio.Epoch(i, 30*i, 30, fs, names, "n3", {"spectralModel": "hmc-v4",
                            "slowWaveModel": recipe}, [], x) for i, x in enumerate(np.split(data, 2, axis=1))]
    config = ev._configuration(calibration, "hmc-v4")
    run = SimpleNamespace(seed=71, n_epochs=2, generator_version=calibration["generator_version"],
                          manifest={"state": "n3", "fs": fs, "epochDuration": 30,
                                    "configuration": config, "provenance": {"fingerprint": 33}},
                          epochs=lambda: iter(epochs), concatenated=lambda: (data, names),
                          digests=signal_identity(data, names, n))
    return run, (71, 60, "hmc-v4"), calibration, {"fingerprint": 33}, recipe


def test_continuous_four_lead_filter_and_raw_epoch_detector(monkeypatch, record):
    raw = np.concatenate([e.signal for e in record[0].epochs()], axis=1)
    expected = np.stack([raw[4]-raw[0], raw[3]-raw[0], raw[5]-raw[0], raw[2]-raw[1]])
    fast = ev.obs.measure

    def measure(epochs):
        np.testing.assert_array_equal(epochs, expected[3].reshape(2, -1))
        return fast(epochs, with_yasa=False)

    monkeypatch.setattr(ev.obs, "measure", measure)
    row, features = ev._measure(*record)
    assert row["signal_sha256"] == sha256(b"".join(e.signal.tobytes() for e in record[0].epochs())).hexdigest()
    assert row["signal_sha256"] != sha256(raw).hexdigest()
    assert row["proxy_pass_count"] == 1
    filtered = ev.preprocess(expected, ev.obs.FS).reshape(4, 2, -1).transpose(1, 0, 2)
    target = ev.metrics.epoch_features(filtered, ev.obs.FS)
    np.testing.assert_allclose(features["delta_uv2"], target["delta_uv2"])
    assert row["spectral"]["typical"]["delta_uv2"] == pytest.approx(np.median(target["delta_uv2"]))


def test_configuration_and_recipe_changes_refused(record):
    run, job, calibration, provenance, recipe = record
    with pytest.raises(ValueError, match="recipe"):
        ev._measure(run, job, calibration, provenance, {"ratePerMin": 6})
    with pytest.raises(ValueError, match="calibration"):
        ev._measure(run, job, calibration, {}, recipe)
    run.manifest["configuration"]["options"]["infraSlowModulation"] = False
    with pytest.raises(ValueError, match="configuration"):
        ev._measure(*record)


def test_detector_missing_metrics_are_counted_not_imputed():
    plan = {"trainSeeds": [], "pairs": [{"seconds": 600, "seeds": [2, 3]}]}
    results = []
    for seed, duration, arm in ev._jobs(plan):
        features = {k + "_uv2": [1.] * 20 for k in ("total", *ev.metrics.BANDS)}
        row = {"seed": seed, "duration_s": duration, "arm": arm, "proxy_pass_count": seed,
               "metrics": {"n_epochs": 20, "sw_ptp_uv_p50": 93 if seed == 2 else None,
                           "sw_interval_s_p50": None}}
        results.append((row, features))
    group = ev._summaries(plan, results)["600"]["hmc-v4"]
    assert group["n_epochs"] == 40 and group["proxy_pass_count"] == 5
    assert group["proxy_pass_pooled"] == 0.125
    assert group["missing"]["sw_ptp_uv_p50"] == 1
    assert group["summary"]["sw_ptp_uv_p50"] == 93
    assert group["missing"]["sw_interval_s_p50"] == 2
    assert group["summary"]["sw_interval_s_p50"] is None
    json.dumps(group, allow_nan=False)
    with pytest.raises(ValueError, match="Incomplete"):
        ev._summaries(plan, results[:-1])
