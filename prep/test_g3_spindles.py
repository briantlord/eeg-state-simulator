"""Exercise G3 scoring with controlled detector output, independent of YASA's sensitivity."""
from types import SimpleNamespace

import numpy as np
import pytest

from . import registry as R
from .gates import g3_spindles as gate
from .nulls import g3_spindles as null

FS = int(R.scalar_value("fs"))


def _event(kind, onset, channels):
    start = round(onset * FS)
    stop = min(start + FS, 10 * FS)
    return {
        "type": kind, "onset": onset, "duration": 1, "channels": channels,
        "projection": {"sampleRateHz": FS, "observedStartSample": start, "observedEndSample": stop,
                       "truncated": stop - start < FS, "peakToPeakUv": [1, 3]},
    }


def _run(events, suppressed=False):
    sig = np.zeros((2, 10 * FS))
    sig[1] = float(not suppressed)
    return SimpleNamespace(
        manifest={"configuration": {"options": {"suppressGraphoelements": suppressed}}},
        events={"schemaVersion": 3, "events": events},
        epoch=lambda _: SimpleNamespace(truth={"graphoelementGain": 0 if suppressed else 2}),
        concatenated=lambda: (sig, ["Pz", "Cz"]),
    )


def test_all_spindles_score_at_cz_and_pool_by_subtype(monkeypatch, tmp_path):
    fast = _event("spindle_fast", 1, ["Pz"])
    fast["projection"]["peakToPeakUv"][1] = 0.5
    slow = _event("spindle_slow", 3, ["Cz"])
    extra = _event("spindle_fast", 5, ["Cz"])
    runs = {1: _run([fast, slow]), 2: _run([fast, slow, extra, _event("kcomplex", 7, ["Cz"])])}
    monkeypatch.setattr(gate, "generate", lambda _, seed, **kwargs: runs[seed])
    monkeypatch.setattr(gate, "detect", lambda x, fs: [(1, 2), (7, 8)] if x[0] else [])
    _, _, _, report = gate.run([1, 2], {"out_root": tmp_path})

    row = report["curves"][1][0]
    assert (row["n_injected"], row["n_detected"], row["tp"], row["f1"]) == (2, 2, 1, 0.5)
    assert row["median_isolated_peak_to_peak_uv"] == {"matched": 1.0, "missed": 6.0}
    assert row["by_channel_membership"]["unlisted"] == row["by_subtype"]["spindle_fast"]
    assert row["by_channel_membership"]["listed"] == row["by_subtype"]["spindle_slow"]
    assert report["pooled_by_subtype"] == {
        "spindle_fast": {"n_injected": 3, "tp": 2, "recall": 2 / 3},
        "spindle_slow": {"n_injected": 2, "tp": 0, "recall": 0},
    }
    assert report["f1_by_threshold"][0.0] == pytest.approx(0.45)


def test_overlapping_spindles_share_one_matching_pass(monkeypatch):
    run = _run([_event("spindle_fast", 1, ["Pz"]), _event("spindle_slow", 1.25, ["Cz"])])
    monkeypatch.setattr(gate, "detect", lambda *_: [(1, 2)])
    rows, _ = gate.curve(run, FS)
    row = rows[0]
    assert row["tp"] == sum(r["tp"] for r in row["by_subtype"].values()) == 1
    assert row["by_subtype"]["spindle_fast"]["tp"] == 1
    assert row["by_subtype"]["spindle_slow"]["tp"] == 0
    assert row["f1"] == pytest.approx(2 / 3)
    assert gate.match([(0, 1)], [(0, 0.2)]) == (0, set())
    assert gate.match([(0, 1)], [(0, 0.3), (0, 0.6)]) == (1, {1})


def test_only_observed_samples_count_for_truncated_spindles(monkeypatch):
    run = _run([_event("spindle_fast", 9.75, ["Pz"]), _event("spindle_slow", 10, ["Cz"])])
    # 125 ms overlaps half of the visible fragment, but only 1/8 of the intended event.
    monkeypatch.setattr(gate, "detect", lambda *_: [(9.875, 10)])
    rows, _ = gate.curve(run, FS)
    row = rows[0]
    assert row["n_scheduled"] == 2
    assert row["n_injected"] == row["n_truncated"] == row["tp"] == 1
    assert row["by_subtype"]["spindle_slow"]["recall"] is None


def test_observed_sample_rate_must_match_the_recording():
    with pytest.raises(ValueError, match="sample rate"):
        gate.observed_interval(_event("spindle_fast", 1, ["Cz"]), FS * 2, 10 * FS)


def test_legacy_channel_templates_do_not_control_eligibility(monkeypatch):
    event = {"type": "spindle_fast", "channels": ["Pz"], "onset": 9.75, "duration": 1}
    run = _run([event])
    run.events["schemaVersion"] = 2
    run.manifest = {}
    monkeypatch.setattr(gate, "detect", lambda *_: [(9.875, 10)])
    rows, _ = gate.curve(run, FS)
    assert rows[0]["f1"] == 1
    assert rows[0]["by_channel_membership"] is None
    run.epoch = lambda _: SimpleNamespace(truth={"graphoelementsSuppressed": True})
    assert gate.injected_spindles(run) == []


def test_null_uses_positive_denominator_and_ignores_suppressed_schedule(monkeypatch, tmp_path):
    events = [_event("spindle_fast", i, ["Pz"]) for i in range(5)]
    events.append(_event("spindle_slow", 6, ["Cz"]))
    present, suppressed = _run(events), _run(events, suppressed=True)
    assert gate.injected_spindles(suppressed) == []
    monkeypatch.setattr(null, "generate", lambda _, no_graphoelements=False, **kwargs:
                        suppressed if no_graphoelements else present)
    monkeypatch.setattr(null, "detect", lambda x, fs: [(1, 2), (3, 4)] if x[0] else [(1, 2)])
    _, passed, _, report = null.run(list(range(6)), {"out_root": tmp_path})
    assert passed
    assert report["injected"] == [6] * 6
    assert report["fp_fraction"] == 1 / 6
    assert report["paired"] == {"k": 6, "n": 6, "p": 1 / 64}


@pytest.mark.parametrize("suppressed,same_schedule", [(False, True), (True, False)])
def test_null_requires_matched_suppression(monkeypatch, tmp_path, suppressed, same_schedule):
    events = [_event("spindle_fast", 1, ["Pz"])]
    off = _run(events if same_schedule else [], suppressed=suppressed)
    monkeypatch.setattr(null, "generate", lambda _, no_graphoelements=False, **kwargs:
                        off if no_graphoelements else _run(events))
    with pytest.raises(ValueError, match="same event schedule"):
        null.run([1], {"out_root": tmp_path})
