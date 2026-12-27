"""Prepare participant-level HMC features using the frozen spectral cohort protocol.

Run python -m prep.reference.spectral_cohort to regenerate development.json.
The separate holdout run must name the frozen recipe JSON. No EDF data are copied.
"""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

import numpy as np

from . import t1m1_state_realism as v2

PLAN_PATH = v2.ROOT / "prep/fixtures/spectral_cohort_v3.json"
PLAN = json.loads(PLAN_PATH.read_text(encoding="utf8"))
EPOCHS = PLAN["epochs"]
SIGNALS = PLAN["signals"]
LABELS = SIGNALS["eeg"] + SIGNALS["eog"] + SIGNALS["emg"]
OUT = v2.ROOT / "prep/out/phase2"


def _edf_filters(path: Path) -> dict[str, str]:
    """EDF signal headers preserve channel-specific prefilter text lost in a global cutoff."""
    with path.open("rb") as f:
        fixed = f.read(256)
        if len(fixed) != 256 or fixed[192:197] == b"EDF+D":
            raise ValueError("Expected a continuous EDF recording")
        count = int(fixed[252:256])
        if count < len(LABELS) or int(fixed[184:192]) != 256 * (1 + count):
            raise ValueError("Unexpected EDF signal header size")
        raw = f.read(count * 256)
    if len(raw) != count * 256:
        raise ValueError("Truncated EDF signal headers")

    def fields(offset, width):
        start = offset * count
        return [raw[start + i * width:start + (i + 1) * width].decode("latin1").strip()
                for i in range(count)]

    labels = fields(0, 16)
    if any(labels.count(name) != 1 for name in LABELS):
        raise ValueError("Missing or duplicated EEG, EOG or EMG channel")
    samples = fields(216, 8)
    for name in LABELS:
        if int(samples[labels.index(name)]) != SIGNALS["fs_hz"] * float(fixed[244:252]):
            raise ValueError(f"Unexpected acquisition rate for {name}")
    filters = fields(136, 80)
    return {name: filters[labels.index(name)] for name in LABELS}


def _lowpass(filters: dict[str, str]) -> float:
    entries = {filters[label] for label in SIGNALS["eeg"]}
    if len(entries) != 1:
        raise ValueError("EEG leads have different prefilters")
    match = re.fullmatch(r"HP:([\d.]+)Hz\s+LP:([\d.]+)Hz", entries.pop())
    if not match or float(match[1]) != 0.2:
        raise ValueError("Unrecognized EEG prefilter")
    return float(match[2])


def _midpoints(array, k):
    """One observed item at each quantile midpoint, in time order, without duplicates."""
    if k == 0:
        return array[:0]
    return array[(2 * np.arange(k) + 1) * len(array) // (2 * k)]


def sample_starts(starts, n_samples: int, fs: int) -> tuple[np.ndarray, list[int]]:
    """Stratify by clock time. Redistribute sparse bins before selecting epochs."""
    n_bins, quota = EPOCHS["night_bins"], EPOCHS["per_bin"]
    starts = np.sort(np.asarray(starts, dtype=np.int64))
    n = EPOCHS["duration_s"] * fs
    if len(starts) and (starts[0] < 0 or starts[-1] + n > n_samples or np.any(np.diff(starts) < n)):
        raise ValueError("Overlapping or incomplete epochs")
    index = (starts + n // 2) * n_bins // n_samples
    bins = [starts[index == i] for i in range(n_bins)]
    capacity = np.array([len(b) for b in bins])
    take = np.minimum(capacity, quota)
    extra = min(len(starts), quota * n_bins) - take.sum()
    while extra:
        available = np.flatnonzero(capacity > take)
        recipients = _midpoints(available, min(extra, len(available)))
        take[recipients] += 1
        extra -= len(recipients)
    return np.concatenate([_midpoints(b, k) for b, k in zip(bins, take)]), take.tolist()


def scored_starts(annotations, n_samples: int, fs: int):
    """Never form an epoch by concatenating fragments or allow conflicting labels."""
    n = EPOCHS["duration_s"] * fs
    starts = {state: [] for state in v2.STATES}
    for onset, duration, label in zip(annotations.onset, annotations.duration, annotations.description):
        if label not in v2.STAGE_MAP:
            continue
        start = round(onset * fs)
        for pos in range(start, start + int(duration * fs // n) * n, n):
            if 0 <= pos and pos + n <= n_samples:
                starts[v2.STAGE_MAP[label]].append(pos)
    if np.any(np.diff(sorted(x for group in starts.values() for x in group)) < n):
        raise ValueError("Overlapping stage annotations")
    return starts


def quality_flags(raw_uv: np.ndarray, start: int, fs: int) -> dict[str, bool]:
    """Native time-domain flags. Spectral estimates never determine eligibility."""
    q = PLAN["quality"]
    stop = start + EPOCHS["duration_s"] * fs
    segment = raw_uv[:, start:stop].reshape(len(LABELS), EPOCHS["duration_s"], fs)
    eeg_ptp = np.ptp(segment[:4], axis=-1)
    steps = np.diff(raw_uv[:4, max(0, start-1):stop+1], axis=-1)
    return {
        "eeg_flat": bool(eeg_ptp.min() < q["eeg_flat_ptp_uv_below"]),
        "eeg_extreme": bool(eeg_ptp.max() > q["eeg_extreme_ptp_uv_above"]),
        "eeg_step": bool(np.max(np.abs(steps)) > q["eeg_step_uv_above"]),
        "eog": bool(np.ptp(segment[4:6], axis=-1).max() > q["eog_ptp_uv_above"]),
        "emg": bool(np.std(segment[6], axis=-1).max() > q["emg_sd_uv_above"]),
    }


def _subject(recording: Path, scoring: Path, expected: dict):
    from .spectral_metrics import epoch_features

    hashes = {"signal_sha256": v2.digest(recording), "scoring_sha256": v2.digest(scoring)}
    if any(expected[key] != digest for key, digest in hashes.items()):
        raise ValueError(f"Recording or scoring checksum mismatch for {expected['subject']}")
    headers = _edf_filters(recording)
    fs = SIGNALS["fs_hz"]
    n = EPOCHS["duration_s"] * fs
    with v2.mne.io.read_raw_edf(recording, preload=False, verbose="ERROR") as raw:
        if raw.info["sfreq"] != fs or any("boundary" in label.lower() for label in raw.annotations.description):
            raise ValueError("Expected continuous data at native sampling rate")
        data = raw.get_data(picks=LABELS, units="uV")
    if not np.all(np.isfinite(data)):
        raise ValueError("Nonfinite input samples")
    starts = scored_starts(v2.mne.read_annotations(scoring), data.shape[1], fs)
    filtered = v2.preprocess(data[:4], fs)
    states = {}
    for state, available in starts.items():
        if len(available) < EPOCHS["minimum"]:
            continue
        selected, counts = sample_starts(available, data.shape[1], fs)
        flags = [quality_flags(data, pos, fs) for pos in selected]
        qc = [not any(row.values()) for row in flags]
        epochs = np.stack([filtered[:, pos:pos+n] for pos in selected])
        features = epoch_features(epochs, fs)
        states[state] = {
            "n_sampled": len(selected), "bin_counts": counts, "start_samples": selected.tolist(),
            "qc": qc, "n_qc": sum(qc), "qc_eligible": sum(qc) >= EPOCHS["minimum"],
            "flagged_indices": {key: [i for i, row in enumerate(flags) if row[key]] for key in flags[0]},
            "features": {key: values.tolist() for key, values in features.items()},
        }
    return {"subject": expected["subject"], **hashes, "lowpass_hz": _lowpass(headers),
            "prefilters": headers, "available": {k: len(v) for k, v in starts.items()},
            "states": states}


def reference_rows(cohort: str):
    if cohort not in {"development", "holdout"}:
        raise ValueError("Invalid cohort")
    membership = json.loads((PLAN_PATH.parent / PLAN["membership"]).read_text(encoding="utf8"))
    development = membership["development_subjects"]
    holdout = membership["heldout_subjects"]
    if set(development) & set(holdout) or len(set(development)) != 19 or len(set(holdout)) != 5:
        raise ValueError("Invalid participant split")
    subjects = development if cohort == "development" else holdout
    path = v2.ROOT / f"docs/validation/0.11.0/state-realism-{cohort}.json"
    archived = json.loads(path.read_text(encoding="utf8"))
    if (archived["cohort"] != cohort or archived["protocol"] != membership
            or [row["subject"] for row in archived["real"]] != subjects):
        raise ValueError("Cohort does not match the v2 reference")
    return archived["real"]


def prepare(cohort: str = "development", frozen_model: Path | None = None):
    if cohort == "holdout":
        if frozen_model is None or not frozen_model.is_file():
            raise ValueError("Supply the frozen recipe JSON for a separate holdout evaluation")
        recipe = json.loads(frozen_model.read_text(encoding="utf8"))
        if not isinstance(recipe, dict) or not recipe:
            raise ValueError("The frozen recipe JSON must be a nonempty object")
    rows = reference_rows(cohort)
    cache = v2.ROOT / "prep/realdata" / ("hmc" if cohort == "development" else "hmc_holdout")
    report = {
        "cohort": cohort, "protocol": PLAN, "protocol_sha256": v2.digest(PLAN_PATH),
        "frozen_model_sha256": v2.digest(frozen_model) if frozen_model is not None else None,
        "subjects": [],
    }
    for row in rows:
        subject = row["subject"]
        result = _subject(cache / f"{subject}.edf", cache / f"{subject}_sleepscoring.edf", row)
        report["subjects"].append(result)
        print(f"{cohort} {subject} verified, LP {result['lowpass_hz']:g} Hz", flush=True)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cohort", choices=["development", "holdout"], default="development")
    parser.add_argument("--frozen-model", type=Path)
    args = parser.parse_args()
    report = prepare(args.cohort, args.frozen_model)
    output = OUT / f"{args.cohort}.json"
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(report, allow_nan=False) + "\n", encoding="utf8")
    print(f"Wrote {output}")


if __name__ == "__main__":
    main()
