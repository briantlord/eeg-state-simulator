"""Read the original continuous EEG in a Phase 10 fixed-recording export.

Only the recording identity and raw leads cross this boundary. Checking the
reported recipe against release settings and the bytes against their digest
neither authenticates the recipe nor verifies the A/B comparison. Never
regenerate in Node to stand in for samples from a different browser runtime.
"""
from __future__ import annotations

import hashlib
import json
import re
from copy import deepcopy
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from . import epochio as E
from . import registry as R
from .signal_identity import _same_json, signal_identity

_DATA = Path(__file__).resolve().parents[1] / "data"
_CALIBRATION = json.loads((_DATA / "snr_calibration.json").read_text("utf8"))
# Share the reviewed registry/implementation pairs with the browser and CLI.
# Projection and montage must still match the current calibration.
_ARCHIVES = json.loads((_DATA / "fixed_replay_fingerprints.json").read_text("utf8"))


def _compatible_fingerprint(record: dict) -> bool:
    current = _CALIBRATION["fingerprint"]
    return record["fingerprint"] == current or any(
        entry["generatorVersion"] == record["generatorVersion"]
        and record["appVersion"] in entry["appVersions"]
        and record["fingerprint"] == {
            **current, "registrySha256": entry["registrySha256"],
            "implementationSha256": entry["implementationSha256"],
        }
        for entry in _ARCHIVES
    )


# The calibration fixture holds infraSlowModulation neutral. The release
# profile in src/core/profile.ts enables it, then applies UI overrides.
_RELEASE = {**_CALIBRATION["options"], "infraSlowModulation": True, "snrDb": _CALIBRATION["value_db"]}
_SWITCHES = {"movementArtifact", "infraSlowCortical", "infraSlowModulation", "lineNoise"}
_UI_OPTIONS = _SWITCHES | {"spectralModel", "participantSeed", "respirationMode", "lineFreqHz"}
_CHANNELS = tuple(E._CHANNELS)
_FS = int(R.scalar_value("fs"))
_EPOCH_SAMPLES = int(_FS * R.scalar_value("epoch_display"))
_MAX_REPORT_BYTES = 1024 * 1024


class FixedRecordingError(ValueError):
    """The report or waveform does not satisfy the fixed recording contract."""


@dataclass(frozen=True, eq=False, repr=False)
class FixedRecording:
    _samples: bytes
    channels: tuple[str, ...]
    fs: int
    _recipe: dict
    _digests: dict
    report_sha256: str
    generator_version: str

    @property
    def signal(self) -> np.ndarray:
        return np.frombuffer(self._samples, dtype="<f8").reshape(len(self.channels), -1)

    @property
    def recipe(self) -> dict:
        return deepcopy(self._recipe)

    @property
    def digests(self) -> dict:
        return deepcopy(self._digests)


def _require(valid: bool, message: str) -> None:
    if not valid:
        raise FixedRecordingError(message)


def _read(path: Path, *, size: int | None = None) -> bytes:
    length = E._ordinary(path).st_size
    if size is None:
        _require(0 < length <= _MAX_REPORT_BYTES, "Invalid fixed report byte length")
    else:
        _require(length == size, "Unexpected raw EEG byte length")
    with path.open("rb") as stream:
        data = stream.read(length + 1)
    _require(len(data) == length, f"File length changed during read: {path}")
    return data


def _check_recipe(record: dict) -> None:
    recipe = record["recipe"]
    _require(isinstance(recipe, dict) and recipe.keys() <= {"state", "seed", "durationS", "compose"},
             "Unsupported recording recipe")
    state, seed, duration = recipe["state"], recipe["seed"], recipe["durationS"]
    _require(state in R.STATES and type(seed) is int and 0 <= seed < 2**32, "Invalid state or seed")
    _require(type(duration) is int and duration in R.enum_value("isf_overview_duration_options")
             and type(record["durationS"]) is int and record["durationS"] == duration
             and type(record["fs"]) is int and record["fs"] == _FS
             and type(record["sampleCount"]) is int and record["sampleCount"] == duration * _FS,
             "Invalid recording dimensions")

    options = recipe.get("compose", {})
    _require(isinstance(options, dict) and options.keys() <= _UI_OPTIONS, "Unsupported recording option")
    _require(all(type(options[k]) is bool for k in _SWITCHES & options.keys()), "Invalid mechanism switch")
    resolved = _RELEASE | options
    _require(resolved["respirationMode"] in ("natural", "regular") and type(resolved["lineFreqHz"]) is int
             and resolved["lineFreqHz"] in R.enum_value("line_freq"), "Invalid respiration or line frequency")
    model = options.get("spectralModel")
    _require("spectralModel" not in options or (model in E._SPECTRAL_MODELS and not state.startswith("wake")),
             "Invalid spectral model for state")
    E._check_participant_option(options)
    _require("participantSeed" not in options or state == "n3", "Participant requires N3")
    effective = "reference" if model is None else model if state == "n3" else "hmc-v3"
    _require(record["effectiveModel"] == effective
             and _same_json(record["activeParticipantSeed"], options.get("participantSeed"))
             and _same_json(record["resolvedOptions"], resolved), "Inconsistent resolved recording options")


def _recording(data: bytes) -> dict:
    report = json.loads(data.decode("utf8"), parse_constant=E._finite, parse_float=E._finite,
                        object_pairs_hook=E._unique_object)
    _require(isinstance(report, dict) and type(report["schemaVersion"]) is int
             and report["schemaVersion"] == 1 and report["experiment"] == "fixed-highpass-v1",
             "Unsupported fixed report")
    record = report["recording"]
    _require(isinstance(record, dict) and record.keys() == {
        "appVersion", "generatorVersion", "profile", "fingerprint", "recipe", "resolvedOptions",
        "effectiveModel", "activeParticipantSeed", "fs", "sampleCount", "durationS", "channelOrder",
        "layout", "rawSha256",
    }, "Invalid recording metadata")
    _require(isinstance(record["appVersion"], str) and bool(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", record["appVersion"]))
             and record["generatorVersion"] == R.GENERATOR_VERSION == _CALIBRATION["generator_version"]
             and record["profile"] == _CALIBRATION["profile"]
             and _compatible_fingerprint(record),
             "Unknown release or fingerprint")
    _require(record["channelOrder"] == list(_CHANNELS), "Invalid recording channel order")
    _check_recipe(record)
    return record


def load_fixed(report_path: str | Path, raw_path: str | Path) -> FixedRecording:
    """Check one report + raw.f64 pair. Return immutable, unfiltered channel × sample µV."""
    try:
        data = _read(Path(report_path))
        record = _recording(data)
        n = record["sampleCount"]
        raw = _read(Path(raw_path), size=len(_CHANNELS) * n * np.dtype("<f8").itemsize)
        # The same immutable bytes back both hashes and all subsequent measurements.
        signal = np.frombuffer(raw, dtype="<f8").reshape(len(_CHANNELS), n)
        digests = signal_identity(signal, _CHANNELS, _EPOCH_SAMPLES)
        continuous = digests["continuous"]
        _require(record["layout"] == continuous["layout"], "Unsupported recording layout")
        # Top-level rawSha256 describes a single cropped, referenced trace.
        _require(record["rawSha256"] == continuous["sha256"], "Raw EEG SHA-256 mismatch")
        return FixedRecording(raw, _CHANNELS, _FS, record["recipe"], digests,
                              hashlib.sha256(data).hexdigest(), record["generatorVersion"])
    except FixedRecordingError:
        raise
    except (E.EpochIOError, KeyError, OSError, TypeError, ValueError, RecursionError) as exc:
        raise FixedRecordingError(f"Invalid fixed recording: {exc}") from exc
