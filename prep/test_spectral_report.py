"""The comparison tests use only controlled features and mock participant identities."""
import hashlib
import json
import sys

import numpy as np
import pytest

from prep.reference import spectral_report as report


def _write(path, data):
    path.write_text(json.dumps(data), encoding="utf8")
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _features(n, scale):
    return {key: [scale if key.endswith("_uv2") else 1.] * n for key in report.CORE}


@pytest.fixture
def comparison(tmp_path, monkeypatch):
    monkeypatch.setattr(report, "FIT_PATH", tmp_path / "fit.json")
    monkeypatch.setattr(report, "MODEL_PATH", tmp_path / "model.json")
    plan = dict(states=["n1"], validation_seconds=300, validation_seeds=[1, 2, 3],
                other_durations_seconds=[90, 600], other_seeds=[4, 5], min_qc_epochs=20,
                features=["total_uv2", "delta_uv2", "theta_uv2", "alpha_uv2", "sigma_uv2", "beta_uv2"],
                weights=[2, 1, 1, 1, 1, 1])
    fit_sha = _write(report.FIT_PATH, plan)
    model_sha = _write(report.MODEL_PATH, {"id": "hmc-v3", "states": {"n1": {}}, "protocol_sha256": fit_sha,
                                          "selection_sha256": report.cohort.v2.digest(report.cohort.PLAN_PATH)})
    syn = {"model_sha256": model_sha, "protocol_sha256": fit_sha, "records": []}
    for seconds, seeds in [(300, [1, 2, 3]), (90, [4, 5]), (600, [4, 5])]:
        for arm, scale in zip(report.ARMS, [4., 1.]):
            for seed in seeds:
                syn["records"].append({"arm": arm, "state": "n1", "seed": seed, "duration_s": seconds,
                                       "features": _features(seconds // 30, scale)})
    human = {"subjects": [], "cohort": "development", "protocol": report.cohort.PLAN,
             "protocol_sha256": report.cohort.v2.digest(report.cohort.PLAN_PATH)}
    roster = []
    for i, (power, kept, low) in enumerate([(1., 20, 35), (1., 30, 128), (4., 19, 35)]):
        identity = {"subject": f"test{i}", "signal_sha256": f"signal{i}", "scoring_sha256": f"score{i}"}
        roster.append(identity)
        stage = {"qc": [True] * kept + [False] * (30 - kept), "n_qc": kept, "qc_eligible": kept >= 20,
                 "n_sampled": 30, "features": _features(30, power)}
        filters = {key: f"HP:0.2Hz LP:{low}.0Hz" for key in report.cohort.SIGNALS["eeg"]}
        human["subjects"].append({**identity, "states": {"n1": stage}, "available": {"n1": 30},
                                  "lowpass_hz": low, "prefilters": filters})
    monkeypatch.setattr(report.cohort, "reference_rows", lambda _: roster)
    return human, syn


def test_weighted_absolute_logs_preserve_direction_and_ignore_fit_penalty():
    x = np.array([[2., 0.5], [1., 3.]])
    loss = report._pair(x, np.ones(2), np.array([2., 1.]))
    assert loss == pytest.approx({"reference": np.log(2), "hmc-v3": np.log(3) / 3,
                                 "delta": np.log(3) / 3 - np.log(2)})


def test_cli_matches_epochs_and_strata_without_raw_data(tmp_path, comparison, monkeypatch):
    human, syn = comparison
    a, b, out = (tmp_path / name for name in ("human.json", "syn.json", "report.json"))
    _write(a, human)
    _write(b, syn)
    monkeypatch.setattr(sys, "argv", ["spectral_report", "--human", str(a), "--synthetic", str(b), "--out", str(out)])
    report.main()
    data = json.loads(out.read_text(encoding="utf8"))
    assert data == report.report(a, b)
    text = json.dumps(data, allow_nan=False)
    assert "start_samples" not in text and str(tmp_path) not in text and "signal0" not in text
    state = data["states"]["n1"]
    assert state["all"]["n_groups"] == 3 and state["all"]["n_epochs"] == 90
    qc = state["qc"]
    assert qc["n_groups"] == 2 and qc["n_epochs"] == 50
    assert len(qc["by_filter"]) == 2
    assert qc["loss"] == pytest.approx({"reference": np.log(4), "hmc-v3": 0, "delta": -np.log(4)})
    assert qc["paired"]["real_vs_real_median"] == 0
    assert qc["paired"]["bootstrap95"]["joint"] == pytest.approx([-np.log(4)] * 2)
    assert len(qc["paired"]["per_seed"]) == 3
    assert state["all"]["paired"]["per_person"]["test2"]["real_vs_real"] == pytest.approx(np.log(4))
    for duration in [90, 600]:
        probe = state["durations"][str(duration)]
        assert probe["synthetic"]["reference"]["n_epochs"] == 2 * duration // 30
        assert probe["loss"]["qc"] == qc["loss"]


def test_both_arms_share_each_resampled_seed_and_person():
    people = np.array([[0.2], [2.], [11.]])
    arm = np.array([[1.], [10.], [0.01]])
    pair = report._paired(people, np.stack((arm, arm)), [1], list("abc"), [5, 9, 13],
                          np.random.default_rng(8))
    assert all(interval == [0, 0] for interval in pair["bootstrap95"].values())
    lone = report._paired(people[:1], np.stack((arm, arm)), [1], ["a"], [5, 9, 13],
                          np.random.default_rng(8))
    assert lone["bootstrap95"]["participants"] is None and lone["bootstrap95"]["joint"] is None
    assert lone["real_vs_real_median"] is None


@pytest.mark.parametrize("field", ["model_sha256", "protocol_sha256", "frozen_model_sha256", "n_qc",
                                   "scoring_sha256", "duplicate", "missing", "truncated", "nan", "changed_plan"])
def test_stale_or_unmatched_inputs_refused(tmp_path, comparison, field):
    human, syn = comparison
    if field in ("model_sha256", "protocol_sha256"):
        syn[field] = "wrong"
    elif field == "frozen_model_sha256":
        human["cohort"] = "holdout"
        human[field] = "wrong"
    elif field == "n_qc":
        human["subjects"][0]["states"]["n1"]["n_qc"] += 1
    elif field == "scoring_sha256":
        human["subjects"][0][field] = "wrong"
    elif field == "duplicate":
        syn["records"].append(syn["records"][0])
    elif field == "missing":
        syn["records"].pop()
    elif field == "truncated":
        syn["records"][0]["features"]["total_uv2"].pop()
    elif field == "changed_plan":
        plan, _ = report._read(report.FIT_PATH)
        plan["weights"][0] += 1
        syn["protocol_sha256"] = _write(report.FIT_PATH, plan)
    else:
        syn["records"][0]["features"]["total_uv2"][0] = float("nan")
    _write(tmp_path / "human", human)
    _write(tmp_path / "syn", syn)
    with pytest.raises(ValueError):
        report.report(tmp_path / "human", tmp_path / "syn")
