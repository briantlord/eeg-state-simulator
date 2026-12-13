"""Version locks, signal-backed reports and waveform-free archive replay."""
import json

import numpy as np
import pytest

from . import epochio, measurements, research, research_replay
from .measurements import digest, measure_repeat, repeat, repeat_identity


def test_definition_excludes_comments_and_job_details_but_locks_logic(monkeypatch):
    original = repeat_identity()
    source = measurements.inspect.getsource
    monkeypatch.setattr(measurements.inspect, "getsource", lambda fn: "# moved\n" + source(fn))
    monkeypatch.setitem(repeat.PLAN, "publisher", "offline")
    assert repeat_identity() == original
    monkeypatch.setattr(measurements.inspect, "getsource",
                        lambda fn: source(fn).replace("noverlap=0", "noverlap=1"))
    with pytest.raises(ValueError, match="definition changed"):
        repeat_identity()


def test_definition_locks_bootstrap_settings(monkeypatch):
    monkeypatch.setitem(repeat.PLAN, "draws", 10)
    with pytest.raises(ValueError, match="definition changed"):
        repeat_identity()


@pytest.fixture(scope="module")
def recording(tmp_path_factory):
    return epochio.generate(tmp_path_factory.mktemp("recording"), seed=4236, state="n3",
                            epochs=10, materialize=True)


def test_measurement_is_full_record_only(recording):
    data, labels = recording.concatenated()
    expected = repeat.synthetic(data, labels)
    result = research.analyze(recording)
    assert result["metrics"] == expected
    assert result["resultSha256"] == digest(expected)
    assert result["source"]["state"] == "n3"
    assert result["source"]["seed"] == 4236
    assert result["signal"] == recording.digests
    assert str(recording.path) not in str(result)
    assert result.pop("recordSha256") == digest(result)
    assert measure_repeat(data[::-1], labels[::-1], 256)["metrics"] == expected
    for samples, names, rate in [(data[:, :-1], labels, 256), (data, labels, 128),
                                 (data, ["missing"] * len(labels), 256)]:
        with pytest.raises(ValueError, match="300 s"):
            measure_repeat(samples, names, rate)


def test_fixed_and_epoch_formats_compare_the_same_samples(recording, tmp_path):
    # A report is a description of the samples and does not prove recipe authenticity.
    base = research_replay.ARCHIVE / "0.20.0" / "report.json"
    data = json.loads(base.read_bytes())
    data["recording"]["rawSha256"] = recording.digests["continuous"]["sha256"]
    source, raw = tmp_path / "report.json", tmp_path / "raw.f64"
    source.write_text(json.dumps(data))
    raw.write_bytes(recording.signal.tobytes())
    fixed = research.report(source, fixed_raw=raw)["records"][0]
    epoch = research.analyze(recording)
    for k in ["metrics", "measurement", "signal", "resultSha256"]:
        assert fixed[k] == epoch[k]
    assert fixed["recordSha256"] != epoch["recordSha256"]


def test_cli_round_trip_and_drift(recording, tmp_path):
    out = tmp_path / "result.json"
    cmd = ["measure", str(recording.path), "--out", str(out)]
    research.main(cmd)
    original = out.read_bytes()
    assert research.verify(recording.path, out)["verified"] == 1
    with pytest.raises(SystemExit):
        research.main(cmd)
    assert out.read_bytes() == original
    for field in ("metrics", "source", "measurement", "signal"):
        modified = json.loads(original)
        row = modified["records"][0]
        row[field].clear()
        # Updating a self-reported checksum cannot bypass independent recomputation.
        row.pop("recordSha256")
        row["recordSha256"] = digest(row)
        out.write_text(json.dumps(modified))
        with pytest.raises(ValueError, match="differs"):
            research.verify(recording.path, out)
    out.write_text('{"schema":"eeg-research-v1","mode":"measure","mode":"inspect"}')
    with pytest.raises(epochio.EpochIOError, match="duplicate"):
        research.verify(recording.path, out)


def test_batch_inspection_and_no_partial_measurements(monkeypatch, tmp_path):
    short = epochio.generate(tmp_path / "short", seed=37, state="n2", materialize=True)

    def batch(path, *, materialize):
        assert materialize
        yield short

    monkeypatch.setattr(epochio, "iter_batch", batch)
    saved = tmp_path / "data.json"
    args = [str(tmp_path), "--batch", "--out", str(saved)]
    with pytest.raises(SystemExit):
        research.main(["measure", *args])
    assert not saved.exists()
    research.main(["inspect", *args])
    assert research.verify(tmp_path, saved, batch=True)["verified"] == 1
    assert "metrics" not in json.loads(saved.read_bytes())["records"][0]


def test_archive_replay_needs_no_synthesizer_or_raw_data(monkeypatch):
    monkeypatch.setattr(research_replay, "generate", lambda *a, **kw: pytest.fail("opened generator"))
    result = research_replay.replay()
    assert result["waveforms"] == "none"
    assert [g["pairs"] for g in result["human"]["groups"].values()] == [18, 18]
    records = result["synthetic"]
    assert sum(archive["recordings"] for archive in records.values()) == 400
    groups = [g for archive in records.values() for g in archive["groups"].values()]
    assert len(groups) == 8 and sum(g["pairs"] for g in groups) == 200
    assert all(g["verifiedSignals"] == [] for g in groups)


def test_phase11_evidence_matches_every_archived_signal_and_endpoint():
    root = research_replay.ARCHIVE
    report = json.loads((root / "research-v1/archive.json").read_bytes())
    assert report["waveforms"] == "all"
    assert report["measurement"]["definitionSha256"] == repeat_identity()["definitionSha256"]
    assert report["synthetic"].keys() == research_replay.SYNTHETIC.keys()
    for version, archive in report["synthetic"].items():
        data = json.loads((root / version / "repeat-synthetic.json").read_bytes())
        assert archive["archiveSha256"] == research_replay.SYNTHETIC[version]
        assert archive["groups"].keys() == data["summary"].keys()
        for arm, group in archive["groups"].items():
            assert group["resultSha256"] == digest(data["summary"][arm])
            rows = [r for r in data["records"] if r["arm"] == arm]
            for row, checked in zip(rows, group["verifiedSignals"], strict=True):
                assert checked["seed"] == row["seed"]
                assert checked["layout"] == "eeg-f64le-channel-sample-v1"
                assert checked["sha256"] == row["signal_sha256"]
                assert checked["resultSha256"] == digest(row["metrics"])


def test_replay_rejects_drift(tmp_path):
    version = tmp_path / "0.16.0"
    version.mkdir()
    (version / "repeat-human.json").write_bytes(b"{}")
    with pytest.raises(ValueError, match="digest mismatch"):
        research_replay.replay(tmp_path)
    for a, b in [(1, True), (np.nan, 1.0), (0.0001, 0.0), (None, 0.0), ([], [1])]:
        with pytest.raises(ValueError, match="arm.metric"):
            research_replay._compare({"metric": a}, {"metric": b}, "arm")
    with pytest.raises(ValueError, match="Duplicate"):
        research_replay._pairs([{"seed": 1, "participant_seed": 2, "metrics": {}}] * 2)


def test_waveform_replay_checks_signal_before_measuring(recording, monkeypatch):
    def neutral(path, **options):
        assert options["participant_seed"] is None and options["spectral_model"] == "adaptive-v7"
        return recording

    monkeypatch.setattr(research_replay, "generate", neutral)
    row = {"arm": "neutral-v7", "seed": 4236, "participant_seed": 15,
           "signal_sha256": recording.digest(), "metrics": {}}
    with pytest.raises(ValueError, match="signal_sha256"):
        research_replay._regenerate(row)
    row["signal_sha256"] = recording.digests["continuous"]["sha256"]
    with pytest.raises(ValueError, match="metrics"):
        research_replay._regenerate(row)
    row["metrics"] = research.analyze(recording)["metrics"]
    assert research_replay._regenerate(row)["resultSha256"] == digest(row["metrics"])
