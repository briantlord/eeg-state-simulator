"""Read seam-9 epoch directories — the harness's only input (DECISIONS D7).

The harness decodes `signal.f64`. Optional CSV bytes are checked for integrity only.
G2's bit-identity check run through a lossy serializer would test the serializer.
"""
from __future__ import annotations

import hashlib
import json
import math
import re
import stat
import subprocess
import sys
import warnings
from contextlib import contextmanager
from copy import deepcopy
from dataclasses import dataclass, field
from numbers import Integral
from os import stat_result
from pathlib import Path
from typing import Any, Iterable, Iterator, cast

import numpy as np

if __package__:
    from . import registry as R
    from .signal_identity import signal_identity
else:  # python prep/epochio.py <run>
    import registry as R
    from signal_identity import signal_identity

_ROOT = Path(__file__).resolve().parent.parent
_MONTAGE = json.loads((_ROOT / "data" / "montage_10_20.json").read_text(encoding="utf8"))
_CHANNELS = [e["label"] for e in _MONTAGE["channels"] + _MONTAGE["reference"]]
_EPOCH_FILES = {"signal.f64", "sidecar.json"}
_RUN_FILES = {"manifest.json", "events.json", "physiology.json"}
_PROFILES = {"released": "physiology-v1", "isolated": "isolated-fixture"}
_REGIONAL_MODELS = ("regional-v5", "traveling-v6", "adaptive-v7", "individual-v8")
_SPECTRAL_MODELS = ("hmc-v3", "hmc-v4", *_REGIONAL_MODELS)
_MIN_GENERATOR = {"traveling-v6": (0, 16, 0), "adaptive-v7": (0, 17, 0), "individual-v8": (0, 18, 0)}


class EpochIOError(RuntimeError):
    pass


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise EpochIOError(message)


@contextmanager
def _reading(path: Path):
    """Normalize malformed JSON structures, missing keys and I/O failures at the boundary."""
    try:
        yield
    except (KeyError, AttributeError, IndexError, OSError, TypeError, ValueError, OverflowError) as exc:
        raise EpochIOError(f"invalid export at {path}: {exc}") from exc


def _ordinary(path: Path, *, directory: bool = False) -> stat_result:
    info = path.lstat()
    valid = stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode)
    junction = getattr(info, "st_reparse_tag", None) == getattr(stat, "IO_REPARSE_TAG_MOUNT_POINT", -1)
    _require(valid and not junction, f"expected regular {'directory' if directory else 'file'}: {path}")
    return info


def _unique_object(pairs):
    result = dict(pairs)
    _require(len(result) == len(pairs), "duplicate key in export JSON")
    return result


def _finite(value: str) -> float:
    n = float(value)
    _require(math.isfinite(n), f"non-finite JSON value {value}")
    return n


class _CheckedFiles:
    """Bind parsing, both receipts and all subsequent reads to the same bytes.

    Retain only lengths and digests. An iterator over many records must not
    keep their full signals resident. No filename comes from a receipt.
    """

    def __init__(self) -> None:
        self.pins: dict[Path, tuple[int, str]] = {}
        self.sealed = False

    def read(self, path: Path, *, size: int | None = None) -> bytes:
        before = _ordinary(path)
        if size is not None:
            _require(before.st_size == size, f"{path}: unexpected byte length")
        if self.sealed:
            _require(path in self.pins and before.st_size == self.pins[path][0],
                     f"{path}: checksum or byte length changed")
        raw = path.read_bytes()
        after = _ordinary(path)
        _require(len(raw) == before.st_size == after.st_size
                 and (before.st_dev, before.st_ino, before.st_mtime_ns)
                 == (after.st_dev, after.st_ino, after.st_mtime_ns),
                 f"{path}: file changed during read")
        pin = (len(raw), hashlib.sha256(raw).hexdigest())
        _require(self.pins.setdefault(path, pin) == pin, f"{path}: checksum changed")
        return raw

    def json(self, path: Path) -> dict:
        value = json.loads(self.read(path).decode("utf8"), parse_float=_finite, parse_constant=_finite,
                           object_pairs_hook=_unique_object)
        _require(isinstance(value, dict), f"expected JSON object: {path}")
        return value

    def verify(self, root: Path, names: set[str], receipt: dict) -> None:
        files = []
        for name in sorted(names):
            size, digest = self.pins[root / name]
            files.append({"path": name, "bytes": size, "sha256": digest})
        _require(type(receipt["schemaVersion"]) is int and receipt["schemaVersion"] == 1
                 and receipt["files"] == files and type(receipt["bytes"]) is int
                 and all(type(f["bytes"]) is int for f in receipt["files"])
                 and receipt["bytes"] == sum(f["bytes"] for f in files),
                 f"record checksum or inventory mismatch for {root}")


def _number(value) -> bool:
    return type(value) in (float, int) and math.isfinite(value)


def _vector(values, n: int) -> bool:
    return isinstance(values, list) and len(values) == n and all(_number(x) for x in values)


def _valid_slow_wave_model(model, fs: float) -> bool:
    positive = {"ratePerMin", "amplitudeScale", "periodScale", "envelopeKnotS", "deltaScale"}
    return (isinstance(model, dict) and set(model) == positive | {"trainProbability", "envelopeDepth"}
            and all(_number(model[key]) and model[key] > 0 for key in positive)
            and model["ratePerMin"] <= fs * 60
            and _number(model["trainProbability"]) and 0 <= model["trainProbability"] < 1
            and _number(model["envelopeDepth"]) and 0 <= model["envelopeDepth"] <= math.log(sys.float_info.max)
            and 1 <= model["envelopeKnotS"] * fs <= sys.float_info.max)


def _check_participant_option(options: dict) -> None:
    if "participantSeed" in options:
        seed = options["participantSeed"]
        _require(options.get("spectralModel") in _REGIONAL_MODELS and type(seed) is int and 0 <= seed < 2**32,
                 "participantSeed requires regional-v5, traveling-v6, adaptive-v7 or individual-v8 and an unsigned 32-bit integer")


def _inventory(path: Path, expected: set[str]) -> None:
    _ordinary(path, directory=True)
    actual = {p.name for p in path.iterdir()}
    _require(actual == expected, f"missing or extra entries in {path}: {sorted(actual ^ expected)}")


def _check_manifest(m: dict) -> tuple[int, ...]:
    schema = m["schemaVersion"]
    _require(type(schema) is int and schema in (7, 8, 9), f"unsupported manifest schema {schema}")
    _require(type(m["nEpochs"]) is int and m["nEpochs"] > 0, "invalid epoch count")
    _require(type(m["seed"]) is int and 0 <= m["seed"] < 2**32, "invalid seed")
    _require(m["channels"] == _CHANNELS and m["referenceChannels"] == R.electrode_set("reference_channels"),
             "manifest channel order differs from the montage")
    _require(m["fs"] == R.scalar_value("fs") and m["epochDuration"] == R.scalar_value("epoch_display"),
             "manifest sampling or epoch duration differs from registry")
    _require(m["stateSourceKind"] == "fixed" and m["configuration"]["profile"] in _PROFILES.values()
             and isinstance(m["generatorVersion"], str) and m["generatorVersion"]
             and m["rng"] == {"algorithm": "xoshiro128++", "version": 1}
             and m["createdBy"] == "eegsim-export", "invalid generator profile")
    options = m["configuration"]["options"]
    _require("spectralModel" not in options or (schema == 9 and options["spectralModel"] in _SPECTRAL_MODELS),
             "invalid spectral model")
    _require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", m["generatorVersion"]) is not None,
             "invalid generator version")
    version = tuple(map(int, m["generatorVersion"].split(".")))
    model = options.get("spectralModel")
    if model in _MIN_GENERATOR:
        minimum = _MIN_GENERATOR[model]
        _require(version >= minimum,
                 f"{model} requires generator version {'.'.join(map(str, minimum))} or later")
    _check_participant_option(options)
    keys = ["registrySha256", "projectionSha256", "implementationSha256", "calibrationSha256"]
    if schema >= 9:
        keys.append("montageSha256")
        _require(type(m["csv"]) is bool and m["state"] in R.STATES, "invalid CSV flag or state")
    _require(all(re.fullmatch("[0-9a-f]{64}", m["provenance"][key]) for key in keys)
             and m["registryDigest"] == m["provenance"]["registrySha256"][:16], "invalid provenance")
    return version


def _check_events(m: dict, events: dict) -> None:
    schema = 2 if m["schemaVersion"] == 7 else 3
    _require(events["schemaVersion"] == schema and isinstance(events["events"], list),
             "invalid events.json schema")
    duration = m["nEpochs"] * m["epochDuration"]
    count = duration * m["fs"]
    ids = set()
    previous = 0
    for event in events["events"]:
        onset = event["onset"]
        _require(_number(onset) and previous <= onset < duration
                 and _number(event["duration"]) and event["duration"] > 0
                 and event["type"] in ("spindle_fast", "spindle_slow", "kcomplex", "slow_oscillation")
                 and _number(event["inclusionTag"]) and 0 <= event["inclusionTag"] <= 1
                 and _number(event["amplitude"]) and event["provenance"]["seed"] == m["seed"]
                 and event["state"] in R.STATES and event["state"] == m.get("state", event["state"])
                 and isinstance(event["channels"], list) and set(event["channels"]) <= set(m["channels"]),
                 "invalid scheduled event")
        previous = onset
        if schema == 2:
            continue
        eid, p = event["id"], event["projection"]
        _require(isinstance(eid, str) and eid and eid not in ids, "missing or duplicate event id")
        ids.add(eid)
        nch = len(m["channels"])
        _require(p["sampleRateHz"] == m["fs"] and _vector(p["weights"], nch)
                 and _vector(p["peakToPeakUv"], nch) and min(p["peakToPeakUv"]) >= 0
                 and len(p["delaySamples"]) == nch and all(type(d) is int for d in p["delaySamples"]),
                 f"invalid channel projection for {eid}")
        first, end = p["observedStartSample"], p["observedEndSample"]
        delays = [d for d, w in zip(p["delaySamples"], p["weights"]) if w]
        start, length = p["startSample"], p["sampleCount"]
        _require(all(type(x) is int for x in (start, length, first, end)) and length > 0 and delays
                 and start == math.floor(onset * m["fs"] + 0.5)
                 and length == math.floor(event["duration"] * m["fs"] + 0.5)
                 and 0 <= first <= end <= count
                 and first == max(0, min(count, start + min(delays)))
                 and end == max(0, min(count, start + max(delays) + length))
                 and p["truncated"] is (start + min(delays) < 0 or start + max(delays) + length > count),
                 f"invalid sample bounds for {eid}")
        if event["type"].startswith("spindle_"):
            rng = p["waveformRng"]
            _require(len(rng) == 5 and _vector(rng[:4], 4) and (rng[4] is None or _number(rng[4]))
                     and _number(event["params"]["centreFreqHz"]), f"missing spindle replay data for {eid}")


@dataclass(frozen=True)
class Epoch:
    index: int
    t_start: float
    duration: float
    fs: float
    channels: list[str]
    state: str
    truth: dict[str, Any]
    events: list[dict[str, Any]]
    #: shape (n_channels, n_samples), float64, microvolts
    signal: np.ndarray

    def channel(self, label: str) -> np.ndarray:
        try:
            return self.signal[self.channels.index(label)]
        except ValueError:
            raise EpochIOError(f"no channel {label!r}; have {self.channels}") from None


def _epoch_index(index: int, count: int) -> int:
    if not isinstance(index, Integral) or isinstance(index, bool) or not 0 <= index < count:
        raise EpochIOError(f"missing epoch directory: index {index!r} outside manifest bounds")
    return int(index)


def _epoch_digest(epochs: Iterable[Epoch]) -> str:
    """Hash each original, contiguous epoch buffer in export order."""
    h = hashlib.sha256()
    for ep in epochs:
        h.update(ep.signal)
    return h.hexdigest()


@dataclass(frozen=True)
class Run:
    path: Path
    manifest: dict[str, Any]
    events: dict[str, Any]
    _files: _CheckedFiles = field(repr=False, compare=False)

    @property
    def physiology(self) -> dict[str, Any]:
        """Read auxiliary traces from the exact export verified by load_run."""
        with _reading(self.path):
            if self._files.sealed:
                self._check_context(skip_physiology=True)
            return self._files.json(self.path / "physiology.json")

    def _check_context(self, *, skip_physiology: bool = False) -> None:
        """An epoch must still belong to the verified record and batch."""
        _ordinary(self.path, directory=True)
        for name in _RUN_FILES | {"checksums.json", "complete.json"}:
            if skip_physiology and name == "physiology.json":
                continue
            path = self.path / name
            if path in self._files.pins:
                self._files.read(path)
        if self.path / "complete.json" in self._files.pins:
            _require(not (self.path.parent / ".batch.lock").exists(), f"batch is locked: {self.path.parent}")
            self._files.read(self.path.parent / "dataset.json")

    @property
    def seed(self) -> int:
        return int(self.manifest["seed"])

    @property
    def generator_version(self) -> str:
        return str(self.manifest["generatorVersion"])

    @property
    def registry_digest(self) -> str:
        return str(self.manifest["registryDigest"])

    @property
    def n_epochs(self) -> int:
        return int(self.manifest["nEpochs"])

    def epoch(self, index: int) -> Epoch:
        index = _epoch_index(index, self.n_epochs)
        d = self.path / f"epoch_{index:05d}"
        with _reading(d):
            if self._files.sealed:
                self._check_context()
            return self._read_epoch(d, index)

    def _read_epoch(self, d: Path, index: int) -> Epoch:
        m = self.manifest
        first_csv = self.path / "epoch_00000" / "signal.csv"
        csv = m.get("csv")
        if csv is None:
            csv = first_csv in self._files.pins if self._files.sealed else first_csv.exists()
        _inventory(d, _EPOCH_FILES | ({"signal.csv"} if csv else set()))
        if csv:
            _require(bool(self._files.read(d / "signal.csv")), f"{d.name}: empty signal.csv")
        side = self._files.json(d / "sidecar.json")
        n_ch, n_samp = len(m["channels"]), int(m["fs"] * m["epochDuration"])
        expected = {
            "schemaVersion": m["schemaVersion"], "epochIndex": index,
            "tStart": index * m["epochDuration"], "duration": m["epochDuration"],
            "fs": m["fs"], "channels": m["channels"], "shape": [n_ch, n_samp],
            "dtype": "float64", "byteOrder": "little", "units": "uV",
        }
        for key, value in expected.items():
            _require(side[key] == value and type(side[key]) is type(value),
                     f"{d.name}: unexpected {key}, expected {value!r}")
        _require(side["state"] in R.STATES and side["state"] == m.get("state", side["state"]),
                 f"{d.name}: invalid state")
        truth, options = side["truth"], m["configuration"]["options"]
        fitted = options.get("spectralModel") if side["state"] not in ("wake_ec", "wake_eo") else None
        if fitted:
            _require(truth.get("spectralModel") == fitted and _number(truth.get("backgroundRmsUv"))
                     and truth["backgroundRmsUv"] > 0 and isinstance(truth.get("periodicModulations"), list)
                     and truth["periodicModulations"]
                     and all(_number(o.get("rmsUv")) and o["rmsUv"] >= 0 for o in truth["periodicModulations"]),
                     f"{d.name}: missing or inconsistent spectral model truth")
        else:
            _require("spectralModel" not in truth, f"{d.name}: unexpected spectral model truth")
        if side["state"] == "n3" and fitted in ("hmc-v4", *_REGIONAL_MODELS):
            _require(_valid_slow_wave_model(truth.get("slowWaveModel"), m["fs"]), f"{d.name}: invalid slow-wave model")
        else:
            _require("slowWaveModel" not in truth, f"{d.name}: unexpected slow-wave model")
        if side["state"] == "n3" and fitted in _REGIONAL_MODELS:
            if __package__:
                from .regional_truth import validate_regional_truth
            else:  # python prep/epochio.py <run>
                from regional_truth import validate_regional_truth
            _require(validate_regional_truth(truth.get("regionalModel"), options.get("participantSeed")),
                     f"{d.name}: invalid regional model")
        else:
            _require("regionalModel" not in truth, f"{d.name}: unexpected regional model")
        if side["state"] == "n3" and fitted in ("traveling-v6", "adaptive-v7", "individual-v8"):
            if __package__:
                from .regional_truth import validate_traveling_truth
            else:
                from regional_truth import validate_traveling_truth
            _require(validate_traveling_truth(truth.get("travelingModel"), truth["slowWaveModel"]),
                     f"{d.name}: invalid traveling model")
        else:
            _require("travelingModel" not in truth, f"{d.name}: unexpected traveling model")
        individual = side["state"] == "n3" and fitted == "individual-v8"
        if individual or (side["state"] == "n3" and fitted == "adaptive-v7"):
            if __package__:
                from .regional_truth import validate_adaptive_truth
            else:
                from regional_truth import validate_adaptive_truth
            # V8 replaces the v7 multiplier, keeping the v7 maps at unity gain.
            participant = None if individual else options.get("participantSeed")
            _require(validate_adaptive_truth(truth.get("adaptiveModel"), participant),
                     f"{d.name}: invalid adaptive model")
        else:
            _require("adaptiveModel" not in truth, f"{d.name}: unexpected adaptive model")
        if individual:
            if __package__:
                from .regional_truth import validate_individual_truth
            else:
                from regional_truth import validate_individual_truth
            _require(validate_individual_truth(truth.get("individualModel"), options.get("participantSeed")),
                     f"{d.name}: invalid individual model")
        else:
            _require("individualModel" not in truth, f"{d.name}: unexpected individual model")
        _require(truth["physiologyFile"] == "physiology.json" and _number(truth["snrDb"])
                 and truth["snrDb"] == options["snrDb"]
                 and type(truth["graphoelementsSuppressed"]) is bool
                 and truth["graphoelementsSuppressed"] is options["suppressGraphoelements"]
                 and _number(truth["chi"]) and _number(truth["knee"])
                 and isinstance(truth["aperiodicComponents"], list) and truth["aperiodicComponents"]
                 and all(_number(c[k]) for c in truth["aperiodicComponents"]
                         for k in ("chi", "knee", "rmsFraction"))
                 and _vector(truth["chiSpatialLoading"], n_ch) and truth["projectionWeights"]
                 and all(_vector(w, n_ch) for w in truth["projectionWeights"].values()),
                 f"{d.name}: missing or inconsistent injection truth")
        if m["schemaVersion"] >= 8:
            gain = 0 if truth["graphoelementsSuppressed"] else 10 ** (truth["snrDb"] / 20)
            _require(_number(truth["graphoelementGain"]) and math.isclose(truth["graphoelementGain"], gain),
                     f"{d.name}: invalid applied event gain")
            lo, hi = index * n_samp, (index + 1) * n_samp
            selected = [e for e in self.events["events"]
                        if max(lo, e["projection"]["observedStartSample"])
                        < min(hi, e["projection"]["observedEndSample"])]
        else:
            # Schema 7 sidecars used scheduled times and kept synthesis order.
            lo, hi = side["tStart"], side["tStart"] + side["duration"]
            selected = [e for e in self.events["events"] if e["onset"] < hi and e["onset"] + e["duration"] > lo]
        _require(isinstance(side["events"], list)
                 and sorted(side["events"], key=lambda e: e["onset"]) == selected,
                 f"{d.name}: event list disagrees with events.json")

        path = d / "signal.f64"
        size = n_ch * n_samp
        # Immutable bytes back the read-only array. Never reopen after hashing.
        raw = np.frombuffer(self._files.read(path, size=size * 8), dtype="<f8")
        _require(raw.size == size and np.isfinite(raw).all(), f"{path}: truncated or non-finite signal")
        return Epoch(
            index=side["epochIndex"],
            t_start=side["tStart"],
            duration=side["duration"],
            fs=side["fs"],
            channels=list(side["channels"]),
            state=side["state"],
            truth=side["truth"],
            events=list(side["events"]),
            signal=raw.reshape(n_ch, n_samp),
        )

    def epochs(self) -> Iterator[Epoch]:
        for i in range(self.n_epochs):
            yield self.epoch(i)

    def concatenated(self) -> tuple[np.ndarray, list[str]]:
        """All epochs joined along time.

        G4 needs a 300 s record while epoch_display is 30 s, so it must stitch ten epochs.
        Contiguity is the generator's responsibility; this only concatenates and checks that
        the epochs are adjacent in time and agree on their channel set.
        """
        chunks: list[np.ndarray] = []
        channels: list[str] | None = None
        expect_t = None
        for ep in self.epochs():
            if channels is None:
                channels = ep.channels
            elif ep.channels != channels:
                raise EpochIOError(f"epoch {ep.index}: channel set differs from epoch 0")
            if expect_t is not None and abs(ep.t_start - expect_t) > 1e-9:
                raise EpochIOError(
                    f"epoch {ep.index}: starts at {ep.t_start}s, expected {expect_t}s — "
                    "epochs are not contiguous"
                )
            expect_t = ep.t_start + ep.duration
            chunks.append(ep.signal)
        if channels is None:
            raise EpochIOError("run has no epochs")
        return np.concatenate(chunks, axis=1), channels

    def digest(self) -> str:
        """SHA-256 over every epoch's raw bytes, in order. This is what G2 compares."""
        return _epoch_digest(self.epochs())


@dataclass(frozen=True, eq=False, repr=False)
class Recording:
    """A verified in-memory snapshot. The source path is for provenance only.

    All signal views share immutable bytes. Metadata access returns detached
    copies, so callers can annotate a result without changing the snapshot.
    """

    path: Path
    _manifest: dict
    _events: dict
    _physiology: dict
    _state: str
    _truth: dict
    _epoch_events: tuple[list[dict], ...]
    _samples: bytes
    _digests: dict

    @property
    def manifest(self) -> dict:
        return deepcopy(self._manifest)

    @property
    def events(self) -> dict:
        return deepcopy(self._events)

    @property
    def physiology(self) -> dict:
        return deepcopy(self._physiology)

    @property
    def seed(self) -> int:
        return int(self._manifest["seed"])

    @property
    def generator_version(self) -> str:
        return str(self._manifest["generatorVersion"])

    @property
    def registry_digest(self) -> str:
        return str(self._manifest["registryDigest"])

    @property
    def n_epochs(self) -> int:
        return len(self._epoch_events)

    @property
    def signal(self) -> np.ndarray:
        """Read-only, C-contiguous channels by samples in microvolts."""
        return np.frombuffer(self._samples, dtype="<f8").reshape(len(self._manifest["channels"]), -1)

    def epoch(self, index: int) -> Epoch:
        index = _epoch_index(index, self.n_epochs)
        m = self._manifest
        width = int(m["fs"] * m["epochDuration"])
        return Epoch(
            index=index, t_start=index * m["epochDuration"], duration=m["epochDuration"],
            fs=m["fs"], channels=list(m["channels"]), state=self._state,
            truth=deepcopy(self._truth), events=deepcopy(self._epoch_events[index]),
            signal=self.signal[:, index * width:(index + 1) * width],
        )

    def epochs(self) -> Iterator[Epoch]:
        for i in range(self.n_epochs):
            yield self.epoch(i)

    def concatenated(self) -> tuple[np.ndarray, list[str]]:
        return self.signal, list(self._manifest["channels"])

    @property
    def digests(self) -> dict:
        """Sample hashes and their explicit continuous and epoch layouts."""
        return deepcopy(self._digests)

    def digest(self) -> str:
        """The same epoch-order SHA-256 used by Run.digest and G2."""
        return self._digests["epoch"]["sha256"]


def _materialize(run: Run, epochs: list[Epoch], physiology: dict) -> Recording:
    # Reorder the already-verified buffers once. Joining channel rows directly
    # avoids a writable matrix and another full-size copy to make it immutable.
    channels = run.manifest["channels"]
    samples = b"".join(ep.signal[ch] for ch in range(len(channels)) for ep in epochs)
    signal = np.frombuffer(samples, dtype="<f8").reshape(len(channels), -1)
    # For one epoch both layouts have the same digest.
    epoch_sha256 = _epoch_digest(epochs) if len(epochs) > 1 else None
    digests = signal_identity(signal, channels, epochs[0].signal.shape[1], epoch_sha256=epoch_sha256)
    return Recording(
        path=run.path, _manifest=run.manifest, _events=run.events, _physiology=physiology,
        _state=epochs[0].state, _truth=epochs[0].truth, _epoch_events=tuple(ep.events for ep in epochs),
        _samples=samples, _digests=digests,
    )


def _check_physiology(run: Run, truth: dict, p: dict) -> None:
    m = run.manifest
    duration = run.n_epochs * m["epochDuration"]
    _require(p["schemaVersion"] == m["schemaVersion"] and p["eventPhaseSummaries"] == truth["eventPhaseSummaries"],
             "inconsistent physiology.json schema or event summaries")
    # Compare summaries without removing the auxiliary traces from the snapshot.
    respiration, cardiac = p["respiration"].copy(), p["cardiac"].copy()
    breaths = respiration.pop("breaths")
    peaks, intervals = cardiac.pop("rPeaksS"), cardiac.pop("rrIntervalsS")
    _require(respiration == truth["respiration"] and cardiac == truth["cardiac"]
             and isinstance(breaths, list) and breaths and peaks and _vector(peaks, len(peaks))
             and all(0 <= b["onsetS"] < duration and b["durationS"] > 0 for b in breaths)
             and _vector(intervals, len(peaks)) and min(intervals) > 0
             and 0 <= peaks[0] <= peaks[-1] < duration
             and all(a < b for a, b in zip(peaks, peaks[1:])), "invalid physiology summaries or intervals")
    # Each interval is scheduled FROM the corresponding sub-sample R peak.
    # The next beat after the last peak must lie outside this half-open record.
    # The achieved rate includes that last interval, even though there is no
    # observed next peak against which to difference it.
    tolerance = 16 * sys.float_info.epsilon * max(duration, 1)
    _require(all(math.isclose(b - a, rr, rel_tol=0, abs_tol=tolerance)
                 for a, b, rr in zip(peaks, peaks[1:], intervals)),
             "RR interval disagrees with consecutive R peaks")
    _require(peaks[-1] + intervals[-1] >= duration - tolerance, "final RR interval schedules an unreported R peak")
    rate = p["cardiac"]["meanHrBpm"]
    _require(_number(rate) and rate > 0
             and math.isclose(rate, 60 / (math.fsum(intervals) / len(intervals)), rel_tol=1e-12),
             "mean heart rate disagrees with scheduled RR intervals")
    isf = p["infraSlow"]
    if isf is None:
        _require(truth["infraSlow"] is None, "missing infra-slow truth")
        return
    _require([s["sourceId"] for s in isf["sourceModes"]] == truth["infraSlow"]["sourceModeIds"]
             and [t["targetSource"] for t in isf["modulation"]] == truth["infraSlow"]["modulationTargets"],
             "inconsistent infra-slow source or target inventory")
    if m["schemaVersion"] >= 9:
        fraction = isf["isf1VarianceFraction"]
        _require((_number(fraction) and 0 <= fraction <= 1)
                 or (fraction is None and not isf["sourceModes"] and not isf["modulation"]),
                 "invalid infra-slow mixture")
        for item in isf["modulation"]:
            targets, drivers = item["targetModeIds"], item["driverModeIds"]
            _require(isinstance(targets, list) and isinstance(drivers, list) and targets
                     and len(set(targets)) == len(targets) == len(drivers)
                     and set(targets) <= set(truth["projectionWeights"])
                     and all(isinstance(d, str) and d for d in drivers), "invalid infra-slow assignment")
        for s in isf["sourceModes"]:
            total = s["realizedAdditiveMeanSquareUv2"]
            _require(_vector(s["realizedBandPowerUv2"], 2) and min(s["realizedBandPowerUv2"]) >= 0
                     and math.isclose(sum(s["realizedBandPowerUv2"]) + s["realizedBandCrossTermUv2"],
                                      total, abs_tol=1e-12)
                     and math.isclose(total, s["realizedAdditiveRmsUv"] ** 2, abs_tol=1e-12),
                     "inconsistent infra-slow mean square")


def load_run(path: Path | str) -> Run:
    """Validate every epoch, pin its bytes and verify available producer receipts.

    Standalone exports before 0.18.1 without checksums can establish identity
    only as of this first read. A batch always requires its completion receipt.
    Later reads reopen pinned files and reject changes to their bytes.
    """
    return cast(Run, _load(path, materialize=False))


def load_recording(path: Path | str) -> Recording:
    """Verify like load_run, retaining the validated samples for offline reuse.

    The snapshot reflects the bytes read at load time. Use load_run when
    subsequent accesses must detect a modified or missing source export.
    """
    return cast(Recording, _load(path, materialize=True))


def _load(path: Path | str, *, materialize: bool,
          dataset_pin: tuple[int, str] | None = None) -> Run | Recording:
    p = Path(path)
    with _reading(p):
        inputs = _CheckedFiles()
        _ordinary(p, directory=True)
        _require((p / "manifest.json").is_file(), f"no manifest.json in {p}")
        m = inputs.json(p / "manifest.json")
        version = _check_manifest(m)
        checksums = (p / "checksums.json").exists()
        _require(checksums or version < (0, 18, 1), f"missing checksums.json in {p}")
        batch = (p / "complete.json").exists() or (
            p.name.startswith("record_") and (p.parent / "dataset.json").is_file())
        files = _RUN_FILES | ({"complete.json"} if batch else set()) | ({"checksums.json"} if checksums else set())
        _require(sum(1 for _ in p.iterdir()) == m["nEpochs"] + len(files),
                 f"missing or extra entries in {p}, expected events.json and physiology.json")
        _inventory(p, files | {f"epoch_{i:05d}" for i in range(m["nEpochs"])})
        events = inputs.json(p / "events.json")
        _check_events(m, events)
        run = Run(path=p, manifest=m, events=events, _files=inputs)
        epochs = []
        for ep in run.epochs():
            if ep.index == 0:
                state, truth = ep.state, ep.truth
                physiology = run.physiology
                _check_physiology(run, truth, physiology)
            else:
                _require((state, truth) == (ep.state, ep.truth), f"{p}: epoch state or injected truth changed")
            if materialize:
                epochs.append(ep)
        # Only the schema-derived paths opened above contribute to a receipt.
        # Use their original fingerprints rather than reopening them here.
        names = {f.relative_to(p).as_posix() for f in inputs.pins}
        if checksums:
            receipt = inputs.json(p / "checksums.json")
            _require(set(receipt) == {"schemaVersion", "files", "bytes"}, f"invalid checksums.json in {p}")
            inputs.verify(p, names, receipt)
            names.add("checksums.json")
        if batch:
            _check_receipt(run, state, names)
        inputs.sealed = True
        result = _materialize(run, epochs, physiology) if materialize else run
        if dataset_pin is not None:
            _require(not (p.parent / ".batch.lock").exists()
                     and inputs.pins.get(p.parent / "dataset.json") == dataset_pin,
                     f"dataset changed while reading {p.parent}")
        return result


def _dataset(path: Path, inputs: _CheckedFiles) -> dict:
    data = inputs.json(path / "dataset.json")
    c = data["config"]
    # The recipe contains only integers, booleans and strings. Match the exporter's
    # compact UTF-8 JSON representation and preserve the recorded key order.
    recipe = json.dumps({"config": c, "identity": data["identity"]},
                        ensure_ascii=False, separators=(",", ":")).encode("utf8")
    _require(data["schemaVersion"] == 1 and data["recipeId"] == hashlib.sha256(recipe).hexdigest(),
             "invalid dataset recipe or identity")
    _require(type(c["records"]) is int and c["records"] > 0 and type(c["seed"]) is int
             and 0 <= c["seed"] <= 2**32 - c["records"]
             and type(c["epochs"]) is int and 1 <= c["epochs"] <= 20
             and isinstance(c["states"], list) and c["states"] and set(c["states"]) <= set(R.STATES)
             and len(set(c["states"])) == len(c["states"]) and c["profile"] in _PROFILES
             and ("spectralModel" not in c or c["spectralModel"] in _SPECTRAL_MODELS),
             "invalid dataset configuration")
    _check_participant_option(c)
    return data


def _check_receipt(run: Run, state: str, names: set[str]) -> None:
    p = run.path
    _require(not (p.parent / ".batch.lock").exists(), f"batch is locked: {p.parent}")
    dataset = _dataset(p.parent, run._files)
    c, identity = dataset["config"], dataset["identity"]
    receipt = run._files.json(p / "complete.json")
    index = run.seed - c["seed"]
    job = {"id": f"record_{index:010d}", "index": index, "seed": run.seed, "state": state}
    _require(receipt["schemaVersion"] == 1 and receipt["recipeId"] == dataset["recipeId"]
             and receipt["job"] == job and p.name == job["id"] and 0 <= index < c["records"]
             and state == c["states"][index % len(c["states"])] and run.n_epochs == c["epochs"]
             and run.manifest["provenance"] == {**identity["model"], "calibrationSha256": identity["calibration"]}
             and run.manifest["configuration"]["profile"] == _PROFILES[c["profile"]]
             and run.manifest["configuration"]["options"].get("spectralModel") == c.get("spectralModel")
             and run.manifest["configuration"]["options"].get("participantSeed") == c.get("participantSeed"),
             f"completion receipt or recipe mismatch for {p}")
    _require("epoch_00000/signal.csv" not in names, f"unexpected CSV in batch record {p}")
    run._files.verify(p, names, receipt)


def iter_batch(path: Path | str, *, materialize: bool = False) -> Iterator[Run | Recording]:
    """Verify each record before yielding a pinned Run or an opt-in Recording.

    Materialization is per record. Only the caller can retain prior snapshots.
    """
    _require(type(materialize) is bool, "materialize must be a boolean")
    p = Path(path)
    with _reading(p):
        _ordinary(p, directory=True)
        inputs = _CheckedFiles()
        data = _dataset(p, inputs)
        count = data["config"]["records"]
        found = 0
        for item in p.iterdir():
            if item.name in {"dataset.json", "progress.json"}:
                _ordinary(item)
                continue
            _require(item.name != ".batch.lock", f"batch is locked: {p}")
            _ordinary(item, directory=True)
            partial = re.fullmatch(r"\.partial-record_([0-9]{10})-[A-Za-z0-9-]+", item.name)
            if partial and int(partial[1]) < count:
                warnings.warn(f"skipping partial record {item.name}", stacklevel=2)
                continue
            _require(re.fullmatch(r"record_[0-9]{10}", item.name) and int(item.name[7:]) < count,
                     f"unexpected record or directory {item}")
            found += 1
        _require(found == count, f"incomplete dataset: found {found} of {count} records")
    for index in range(count):
        record = p / f"record_{index:010d}"
        yield _load(record, materialize=materialize, dataset_pin=inputs.pins[p / "dataset.json"])


def generate(
    out: Path | str,
    *,
    seed: int,
    state: str,
    epochs: int = 1,
    snr_db: float | None = None,
    no_graphoelements: bool = False,
    spectral_model: str = "reference",
    participant_seed: int | None = None,
    csv: bool = False,
    node: str = "node",
    materialize: bool = False,
) -> Run | Recording:
    """Invoke the headless TypeScript exporter and load what it wrote.

    This is the D7 boundary: the harness measures the shipped generator through the epoch
    directory, rather than reimplementing it in Python. The harness uses binary
    signals. Request `csv=True` to include human-readable copies for inspection.
    With `materialize=True`, retain an offline snapshot of the verified export.

    `no_graphoelements` omits spindles, K-complexes and slow oscillations from the CHANNEL MIX
    while leaving the background bit-identical -- G3's matched null. The event list in the
    exported directory still describes what would have been injected, and the sidecar's
    `graphoelementsSuppressed` records that they did not reach the signal.

    `spectral_model="hmc-v3"` requests the fitted sleep model. Its N3 underproduces
    high-amplitude slow waves. Experimental `"hmc-v4"` changes N3 and uses v3 spectra
    for N1, N2 and REM. Experimental `"regional-v5"` adds regional activity to v4 N3.
    Experimental `"traveling-v6"` changes continuous regional N3 activity while keeping v5 events.
    Experimental `"adaptive-v7"` adds a participant-specific N3 sigma gain and keeps event timing.
    Experimental `"individual-v8"` replaces the v7 gain with frontal and posterior N3 sigma gains.
    Use `participant_seed` with any regional model to preserve one participant across realization
    seeds. Omitting it selects the standardized prototype. All models retain reference
    spectra for wake. Static projectionWeights are templates before regional transforms.
    """
    out = Path(out).absolute()
    _require(type(csv) is bool, "csv must be a boolean")
    _require(type(materialize) is bool, "materialize must be a boolean")
    cmd = [
        node,
        "--experimental-strip-types",
        "--no-warnings",
        str(_ROOT / "bin" / "eegsim-export.mts"),
        "--seed", str(seed),
        "--state", state,
        "--epochs", str(epochs),
        "--csv", str(csv).lower(),
        "--out", str(out),
    ]
    if snr_db is not None:
        cmd += ["--snr-db", str(snr_db)]
    if participant_seed is not None:
        _require(isinstance(participant_seed, Integral) and not isinstance(participant_seed, bool),
                 "participant_seed must be an unsigned 32-bit integer")
        _check_participant_option({"spectralModel": spectral_model, "participantSeed": int(participant_seed)})
        cmd += ["--participant-seed", str(int(participant_seed))]
    if spectral_model != "reference":
        if state == "n3" and spectral_model == "hmc-v3":
            warnings.warn("HMC v3 N3 underproduces high-amplitude slow waves. Use reference for slow-wave scoring.",
                          UserWarning, stacklevel=2)
        if state not in ("wake_ec", "wake_eo") and spectral_model == "hmc-v4":
            warnings.warn("Experimental HMC v4 changes N3 slow waves. N1, N2 and REM use HMC v3 spectra.",
                          UserWarning, stacklevel=2)
        if state not in ("wake_ec", "wake_eo") and spectral_model == "regional-v5":
            warnings.warn("Experimental Regional v5 changes only N3 relative to HMC v4. "
                          "Participant traits apply to N3 only.", UserWarning, stacklevel=2)
        if state not in ("wake_ec", "wake_eo") and spectral_model == "traveling-v6":
            warnings.warn("Experimental Traveling v6 changes continuous N3 activity. "
                          "It retains Regional v5 participant traits and event timing.", UserWarning, stacklevel=2)
        if state not in ("wake_ec", "wake_eo") and spectral_model == "adaptive-v7":
            warnings.warn("Experimental Adaptive v7 changes N3 activity and adds participant-specific sigma gain. "
                          "Event timing stays unchanged.", UserWarning, stacklevel=2)
        if state not in ("wake_ec", "wake_eo") and spectral_model == "individual-v8":
            warnings.warn("Experimental Individual v8 uses separate frontal and posterior N3 sigma gains. "
                          "Event timing stays unchanged.", UserWarning, stacklevel=2)
        cmd += ["--spectral-model", spectral_model]
    if no_graphoelements:
        cmd += ["--no-graphoelements", "true"]
    proc = subprocess.run(cmd, cwd=_ROOT, capture_output=True, text=True)
    if proc.returncode != 0:
        raise EpochIOError(
            f"exporter failed (exit {proc.returncode})\n"
            f"  cmd: {' '.join(cmd)}\n"
            f"  stdout: {proc.stdout.strip()}\n"
            f"  stderr: {proc.stderr.strip()}"
        )
    return load_recording(out) if materialize else load_run(out)


if __name__ == "__main__":
    run = load_run(sys.argv[1])
    print(f"run {run.path.name}: seed={run.seed} v{run.generator_version} "
          f"epochs={run.n_epochs} registry={run.registry_digest}")
    sig, ch = run.concatenated()
    print(f"  concatenated: {sig.shape} channels={len(ch)} digest={run.digest()[:16]}")
