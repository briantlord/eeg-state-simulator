"""Synthetic-only regression checks for matched regional evaluation."""
from copy import deepcopy
from hashlib import sha256
import json
from types import SimpleNamespace

import numpy as np
import pytest

from . import epochio
from .reference import regional_evaluate as ev
from .reference import spatial_metrics as sm
from .signal_identity import signal_identity


def design():
    return {"evalSeconds": 300, "trainSeeds": [1], "evalSeeds": [2, 3],
            "participantSeeds": [0, 4, 5], "repeatSeeds": [6, 7, 8]}


def grid(plan):
    rows = []
    for s, a, p in ev._jobs(plan):
        rows.append({"seed": s, "arm": a, "participant_seed": p,
                     "events_sha256": f"events_{s}", "auxiliary_sha256": f"aux_{s}",
                     "graphoelement_gain": 1.5, "regional_model": {"participantSeed": p}
                     if a == ev.REGIONAL else None})
    return rows


def test_design_keeps_complete_crossed_repeats_separate_from_paired_prototypes():
    plan = design()
    rows = grid(plan)
    assert len(rows) == 2 * 4 + 3 * 3
    ev._check_pairs(plan, rows)
    assert [r["arm"] for r in rows if r["seed"] == 2] == list(ev.ARMS)
    assert [r["seed"] for r in rows if r["participant_seed"] == 0] == [6, 7, 8]
    with pytest.raises(ValueError, match="Incomplete"):
        ev._check_pairs(plan, [rows[0], *rows[:-1]])
    for seed in [1, 2, 4, 8, -1, 2**32, False]:
        with pytest.raises(ValueError, match="seed"):
            ev._jobs({**plan, "repeatSeeds": [8, seed]})
    with pytest.raises(ValueError, match="30 s"):
        ev._jobs({**plan, "evalSeconds": 299})


def test_same_seed_must_keep_events_auxiliary_gain_and_traits():
    plan = design()
    for index in [3, -1]:
        for key in ("events_sha256", "auxiliary_sha256", "graphoelement_gain"):
            rows = grid(plan)
            rows[index][key] = 99
            with pytest.raises(ValueError, match=key):
                ev._check_pairs(plan, rows)
        rows = grid(plan)
        rows[index]["regional_model"]["participantSeed"] = 999
        with pytest.raises(ValueError, match="traits"):
            ev._check_pairs(plan, rows)


def test_repeated_ranks_handle_shared_shifts_constant_ties_and_undefined_morphology():
    result = ev._stability([[1, 11, 21], [2, 12, 22], [3, 13, 23], [None, 14, 24]])
    assert result["n_complete"] == 3
    assert result["spearman"] == pytest.approx([1, 1, 1])
    assert result["between_iqr"] == 1
    assert result["within_iqr"] == 10
    result = ev._stability([[1, 2, 1], [1, 2, 1], [2, 1, 1]])
    assert result["spearman"][0] == pytest.approx(-1)
    assert result["spearman"][1:] == [None, None]
    result = ev._stability([[None, 1], [2, None]])
    assert result["n_complete"] == 0
    assert result["between_iqr"] is result["within_iqr"] is result["median_spearman"] is None
    json.dumps(result, allow_nan=False)


def test_regional_model_and_plan_are_locked(monkeypatch, tmp_path):
    path, plan = tmp_path / "model.json", tmp_path / "plan.json"
    monkeypatch.setattr(ev, "MODEL", path)
    monkeypatch.setattr(ev, "PLAN", plan)
    plan.write_text(json.dumps(design()), encoding="utf8")
    model = {"stage": "frozen", "id": ev.REGIONAL, "recipe": {"flag": 1},
             "inputs": {plan.name: ev.sha(plan)}}
    path.write_text(json.dumps(model), encoding="utf8")
    signature = ev.sha(path)
    assert ev._identity(signature)[0][path.name] == signature
    plan.write_text("{}", encoding="utf8")
    with pytest.raises(ValueError, match="protocol"):
        ev._identity(signature)
    model["stage"] = "development"
    path.write_text(json.dumps(model), encoding="utf8")
    with pytest.raises(ValueError, match="frozen"):
        ev._identity(signature)
    with pytest.raises(ValueError, match="frozen"):
        ev._identity(ev.sha(path))


@pytest.fixture
def run(tmp_path):
    calibration = ev.read(ev.v4.CALIBRATION)
    slow, recipe = {"periodScale": 0.9}, {"test": True}
    names = [*sm.SCALP, "A1", "A2"]
    signals = np.random.default_rng(123).normal(size=(2, len(names), ev.obs.N))
    signals[0, names.index("C3")] += 80 * np.sin(2 * np.pi * np.arange(ev.obs.N) / ev.obs.FS)
    data = np.concatenate(signals, axis=1)
    data.setflags(write=False)
    truth = {"spectralModel": ev.REGIONAL, "slowWaveModel": slow,
             "regionalModel": {"recipe": recipe, "participantSeed": 0, "traits": {}},
             "graphoelementGain": 1.5, "graphoelementsSuppressed": False}
    epochs = [epochio.Epoch(i, i*ev.EPOCH, ev.EPOCH, ev.obs.FS, names, "n3", deepcopy(truth), [], x)
              for i, x in enumerate(np.split(data, 2, axis=1))]
    config = ev.v4._configuration(calibration, ev.REGIONAL)
    config["options"]["participantSeed"] = 0
    provenance = {"implementation": "control"}
    manifest = {"state": "n3", "fs": ev.obs.FS, "epochDuration": ev.EPOCH, "channels": names,
                "configuration": config, "provenance": provenance}
    aux = {"cardiac": {"beats": [1]}, "respiration": {}, "eventPhaseSummaries": []}
    obj = SimpleNamespace(manifest=manifest, physiology=aux, path=tmp_path, seed=7, n_epochs=2, events={"events": []},
                          concatenated=lambda: (data, names), digests=signal_identity(data, names, ev.obs.N),
                          epochs=lambda: iter(epochs), generator_version=calibration["generator_version"])
    return obj, (7, ev.REGIONAL, 0), 60, calibration, provenance, slow, recipe


def test_same_export_checked_against_three_distinct_signal_paths(run, monkeypatch):
    obj = run[0]
    raw = np.concatenate([e.signal for e in obj.epochs()], axis=1)
    labels = obj.manifest["channels"]
    mastoids = np.stack([raw[labels.index(a)] - raw[labels.index(b)] for a, b in ev.DERIVATIONS])
    measure = ev.obs.measure

    def waves(x):
        np.testing.assert_array_equal(x, mastoids[3].reshape(2, ev.obs.N))
        return measure(x, with_yasa=False)

    monkeypatch.setattr(ev.obs, "measure", waves)
    row, features = ev._measure(*run)
    assert row["signal_sha256"] == sha256(b"".join(e.signal.tobytes() for e in obj.epochs())).hexdigest()
    assert row["signal_sha256"] != sha256(raw).hexdigest()
    assert row["participant_seed"] == 0
    assert row["proxy_pass_count"] == 1
    filtered = ev.preprocess(mastoids, ev.obs.FS).reshape(4, 2, -1).transpose(1, 0, 2)
    expected = ev.metrics.epoch_features(filtered, ev.obs.FS)
    np.testing.assert_allclose(features["delta_uv2"], expected["delta_uv2"])
    assert row["spatial"]["n_epochs"] == 2
    assert row["spatial"]["median"] == ev.spatial.measure(raw, labels, ev.obs.FS)["median"]
    assert "epochs" not in row["spatial"]
    json.dumps(row, allow_nan=False)


def test_regional_recipe_and_realization_cannot_be_swapped(run):
    obj = run[0]
    with pytest.raises(ValueError, match="regional model"):
        ev._measure(*run[:-1], {"test": False})
    with pytest.raises(ValueError, match="configuration"):
        ev._measure(obj, (7, ev.REGIONAL, None), *run[2:])
    list(obj.epochs())[1].truth["regionalModel"]["participantSeed"] = 3
    with pytest.raises(ValueError, match="Inconsistent epoch"):
        ev._measure(*run)


def test_prototypes_never_pool_in_participant_runs_and_missing_endpoints_remain_null():
    plan = design()
    records = []
    for row in grid(plan):
        p = row["participant_seed"]
        value = 1. if p is None else 10. + p
        scalp = {k: value for k in ("effective_rank", "eig_share_01", "abs_corr_near", "abs_corr_mid", "abs_corr_far",
                                    "delta_log_power_corr", "sigma_log_power_corr", "high_log_power_corr",
                                    "delta_imag_coherency", "sigma_imag_coherency", "delta_share_Fz",
                                    "delta_share_Cz", "delta_share_O1", "total_uv2", "delta_uv2", "sigma_uv2")}
        spectral = {k + "_uv2": np.full(10, value) for k in ("total", *ev.metrics.BANDS)}
        spectral["delta_rel"] = np.ones(10)
        row.update(
            proxy_pass_count=0,
            metrics={"n_epochs": 10, "sw_min": value, "sw_ptp_uv_p50": value, "rms_uv_p50": value,
                     "sw_duration_s_p50": None, "sw_cluster_fraction": 0., "occupancy_p50": 0., "proxy_pass": 0.},
            spatial={"median": scalp, "iqr": {k: 0. for k in scalp}},
            spectral=ev.metrics.summarize([spectral]),
        )
        records.append((row, spectral))
    result = ev.summarize(plan, records)
    assert len(result["records"]) == 17
    prototype = result["models"][ev.REGIONAL]
    assert prototype["n_seeds"] == 2 and prototype["spatial"]["median"]["total_uv2"] == 1.
    assert prototype["missing"]["sw_duration_s_p50"] == 2
    assert [p["summary"]["sw_min"] for p in result["participants"]] == [10., 14., 15.]
    assert result["reliability"]["spatial.effective_rank"]["median_spearman"] == pytest.approx(1)
    assert result["reliability"]["metrics.sw_duration_s_p50"]["n_complete"] == 0
    json.dumps(result, allow_nan=False)
