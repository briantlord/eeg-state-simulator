"""The Phase 10 report format with synthetic leads. No saved waveform is required."""
from __future__ import annotations

import hashlib
import json
import struct
from pathlib import Path

import numpy as np
import pytest

from .fixed_recording import FixedRecordingError, load_fixed

_REPORT = Path(__file__).resolve().parents[1] / "docs" / "validation" / "0.20.0" / "report.json"
_SAMPLES = 120 * 256


@pytest.fixture(scope="module")
def raw(tmp_path_factory):
    path = tmp_path_factory.mktemp("fixed") / "raw.f64"
    signal = np.arange(21 * _SAMPLES, dtype="<f8")
    signal[0] = -0.0
    path.write_bytes(signal.tobytes())
    return path, hashlib.sha256(signal).hexdigest()


@pytest.fixture
def report(raw):
    data = json.loads(_REPORT.read_text("utf8"))
    record = data["recording"]
    record.update(durationS=120, sampleCount=_SAMPLES, rawSha256=raw[1])
    record["recipe"]["durationS"] = 120
    return data


def _write(tmp_path, report):
    path = tmp_path / "report.json"
    path.write_bytes(json.dumps(report, indent=2).encode() + b"\n")
    return path


def test_fixed_replay_requires_a_reviewed_pair_of_registry_and_implementation(tmp_path, raw, report):
    record = report["recording"]
    record["fingerprint"]["registrySha256"] = "7f08f2e3404109a5a9c987e561e6c76c07b5262c77849e458a9fd7d3ce25c86f"
    with pytest.raises(FixedRecordingError, match="fingerprint"):
        load_fixed(_write(tmp_path, report), raw[0])
    record["appVersion"] = "1.1.0"
    record["fingerprint"]["implementationSha256"] = "ee95ad439290a5df4bc71196cf453cc01bee1c1b6379c1934fb44c99977fd3bc"
    assert load_fixed(_write(tmp_path, report), raw[0]).recipe == record["recipe"]
    record["fingerprint"] = json.loads((_REPORT.parents[3] / "data/snr_calibration.json").read_text("utf8"))["fingerprint"]
    assert load_fixed(_write(tmp_path, report), raw[0]).recipe == record["recipe"]


def test_original_unfiltered_leads_and_independent_digests(tmp_path, raw, report):
    # None of the Phase 10 comparison fields describe these synthetic bytes.
    report["a"]["chi"] = "untrusted"
    report["rawSha256"] = "0" * 64
    path = _write(tmp_path, report)
    result = load_fixed(path, raw[0])
    result.recipe["seed"] = -1
    result.digests["continuous"].clear()
    assert result.recipe == report["recording"]["recipe"]
    assert result.digests["continuous"]["sha256"] == raw[1]
    signal = result.signal
    assert signal.dtype.str == "<f8" and signal.shape == (21, _SAMPLES)
    assert signal.flags.c_contiguous and not signal.flags.writeable
    with pytest.raises(ValueError):
        signal.setflags(write=True)
    assert np.signbit(signal[0, 0]) and signal[20, 37] == 20 * _SAMPLES + 37
    assert signal.tobytes() == raw[0].read_bytes()
    assert result.report_sha256 == hashlib.sha256(path.read_bytes()).hexdigest()
    assert result.generator_version == report["recording"]["generatorVersion"]
    assert result.channels == tuple(report["recording"]["channelOrder"])
    assert result.fs == 256 and result.recipe == report["recording"]["recipe"]
    assert result.digests["continuous"]["sha256"] == raw[1]
    epochs = signal.reshape(21, 4, 7680).transpose(1, 0, 2)
    assert result.digests["epoch"]["sha256"] == hashlib.sha256(epochs.tobytes()).hexdigest()
    assert result.digests["epoch"]["shape"] == [4, 21, 7680]


@pytest.mark.parametrize("state,options,effective", [
    ("wake_eo", None, "reference"),
    ("rem", {"spectralModel": "individual-v8", "lineFreqHz": 50}, "hmc-v3"),
    ("n3", {"spectralModel": "regional-v5", "participantSeed": 0,
            "movementArtifact": False, "respirationMode": "regular"}, "regional-v5"),
])
def test_supported_recipes(tmp_path, raw, report, state, options, effective):
    record = report["recording"]
    recipe = record["recipe"]
    recipe.pop("compose")
    recipe.update(state=state, seed=2**32 - 1)
    if options is not None:
        recipe["compose"] = options
        record["resolvedOptions"].update(options)
        record["activeParticipantSeed"] = options.get("participantSeed")
    record["effectiveModel"] = effective
    assert load_fixed(_write(tmp_path, report), raw[0]).recipe == recipe


@pytest.mark.parametrize("field,value", [
    ("schemaVersion", True), ("experiment", "another"), ("recording", None),
    ("recording.appVersion", []), ("recording.generatorVersion", "0.17.0"),
    ("recording.profile", "isolated-fixture"), ("recording.fingerprint.montageSha256", "0" * 64),
    ("recording.sampleCount", float(_SAMPLES)), ("recording.fs", 128), ("recording.durationS", 300),
    ("recording.recipe.seed", True), ("recording.recipe.seed", 2**32), ("recording.recipe.state", []),
    ("recording.recipe.durationS", 121), ("recording.recipe.reference", "as-generated"),
    ("recording.recipe.compose", None), ("recording.recipe.compose.snrDb", 10),
    ("recording.recipe.compose.movementArtifact", 1), ("recording.recipe.compose.lineFreqHz", 55),
    ("recording.recipe.compose.respirationMode", "unsupported"),
    ("recording.resolvedOptions.infraSlowModulation", 1), ("recording.resolvedOptions.snrDb", 10),
    ("recording.effectiveModel", "regional-v5"), ("recording.activeParticipantSeed", False),
    ("recording.layout.id", "eeg-f64le-epoch-channel-sample-v1"),
    ("recording.layout.byteOrder", "big-endian"), ("recording.layout.axes", ["sample", "channel"]),
    ("recording.layout.unit", "mV"), ("recording.rawSha256", "f" * 64),
])
def test_invalid_metadata(tmp_path, raw, report, field, value):
    target = report
    *parents, key = field.split(".")
    for name in parents:
        target = target[name]
    target[key] = value
    with pytest.raises(FixedRecordingError):
        load_fixed(_write(tmp_path, report), raw[0])


def test_montage_order(tmp_path, raw, report):
    labels = report["recording"]["channelOrder"]
    labels[0], labels[1] = labels[1], labels[0]
    with pytest.raises(FixedRecordingError, match="channel order"):
        load_fixed(_write(tmp_path, report), raw[0])


@pytest.mark.parametrize("state,model,participant", [
    ("wake_ec", "regional-v5", 1), ("n1", "regional-v5", 0), ("n3", "hmc-v4", 1),
    ("n3", "unknown", 1), ("n3", "regional-v5", True), ("n3", "individual-v8", -1),
])
def test_model_constraints_even_when_options_agree(tmp_path, raw, report, state, model, participant):
    record = report["recording"]
    record["recipe"]["state"] = state
    for opts in [record["recipe"]["compose"], record["resolvedOptions"]]:
        opts.update(spectralModel=model, participantSeed=participant)
    record.update(activeParticipantSeed=participant, effectiveModel=model if state == "n3" else "hmc-v3")
    with pytest.raises(FixedRecordingError):
        load_fixed(_write(tmp_path, report), raw[0])


@pytest.mark.parametrize("invalid,reason", [
    ('"fs": 256, "fs": 256', "duplicate key"), ('"fs": NaN', "non-finite"), ('"fs": 1e999', "non-finite"),
])
def test_ambiguous_json(tmp_path, raw, report, invalid, reason):
    path = _write(tmp_path, report)
    path.write_bytes(path.read_bytes().replace(b'"fs": 256', invalid.encode()))
    with pytest.raises(FixedRecordingError, match=reason):
        load_fixed(path, raw[0])


@pytest.mark.parametrize("change,reason", [
    ("truncate", "byte length"), ("append", "byte length"), ("signed zero", "SHA-256"), ("nan", "Nonfinite"),
])
def test_invalid_waveform(tmp_path, raw, report, change, reason):
    altered = tmp_path / "changed.f64"
    data = raw[0].read_bytes()
    if change == "truncate":
        data = data[:-1]
    elif change == "append":
        data += b"\0"
    elif change == "signed zero":
        data = struct.pack("<d", 0.0) + data[8:]
    else:
        data = struct.pack("<d", float("nan")) + data[8:]
        report["recording"]["rawSha256"] = hashlib.sha256(data).hexdigest()
    altered.write_bytes(data)
    with pytest.raises(FixedRecordingError, match=reason):
        load_fixed(_write(tmp_path, report), altered)
