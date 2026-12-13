"""Development-only slow-wave measurements on raw 30 s C3-M2 / C3-A2 epochs.

Run python -m prep.reference.n3_observed after prep.reference.spectral_cohort.
The same measure() and fast_features() functions operate on synthetic derivations.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path

import numpy as np
from scipy import signal

from .. import registry as R
from ..gates import g5_aasm_n3 as g5
from . import spectral_cohort as v3
from . import t1m1_state_realism as v2

PLAN_PATH = v2.ROOT / "prep/fixtures/n3_observed_v1.json"
PLAN = json.loads(PLAN_PATH.read_text(encoding="utf8"))
FS = PLAN["fs_hz"]
N = PLAN["epoch_s"] * FS
MINUTES = PLAN["epoch_s"] / 60
OUT = v2.ROOT / "prep/out/phase3/observed.json"


def _epochs(epochs_uv):
    x = np.asarray(epochs_uv, dtype=np.float64)
    if x.ndim != 2 or x.shape[0] == 0 or x.shape[1] != N or not np.isfinite(x).all():
        raise ValueError(f"Expected a nonempty array of finite referenced epochs, shape (n, {N})")
    return x


def proxy_filter(epochs_uv) -> np.ndarray:
    """Filter independently within each 30 s epoch, including for additive basis inputs."""
    x = _epochs(epochs_uv)
    if PLAN["proxy"] != g5.SCORER_VERSION:
        raise ValueError("Unexpected G5 scoring contract")
    # Use the same SOS cascade and odd extension as G5, filtering each row independently.
    lo, hi = R.band_edges("gate_aasm_n3_band")
    order = int(R.scalar_value("filter_order"))
    sos = np.vstack([signal.butter(order, lo, "highpass", fs=FS, output="sos"),
                     signal.butter(order, hi, "lowpass", fs=FS, output="sos")])
    return signal.sosfiltfilt(sos, x, axis=-1, padtype="odd", padlen=3 * (2 * len(sos) + 1))


def fast_features(epochs_uv) -> dict[str, np.ndarray]:
    """Batched G5 scorer on raw C3-mastoid voltage. Returns one value per epoch and key."""
    return filtered_features(proxy_filter(epochs_uv))


def filtered_features(y) -> dict[str, np.ndarray]:
    """Compute nonlinear statistics only after summing the filtered components."""
    y = _epochs(y)
    threshold = R.scalar_value("gate_aasm_n3_min_amp")
    counts, fractions = [], []
    for epoch in y:
        starts = np.r_[0, np.flatnonzero(np.diff(epoch < 0)) + 1]
        lengths = np.diff(np.r_[starts, N])
        good = (lengths >= 2) & (2 * np.maximum.reduceat(np.abs(epoch), starts) >= threshold)
        fractions.append(lengths[good].sum() / N)
        counts.append(good.sum() / MINUTES)
    return {
        "occupancy": np.asarray(fractions),
        "peak_uv": np.max(np.abs(y), axis=-1),
        "ptp_uv": np.ptp(y, axis=-1),
        "rms_uv": np.sqrt(np.mean(y**2, axis=-1)),
        "halfwaves_min": np.asarray(counts),
    }


def _percentiles(key, samples):
    values = np.asarray(samples, dtype=float)
    if not np.isfinite(values).all():
        raise ValueError(f"Nonfinite {key}")
    quantiles = np.percentile(values, [10, 50, 90]).tolist() if values.size else [None] * 3
    return {f"{key}_p{p}": v for p, v in zip((10, 50, 90), quantiles)}


def _clustering(troughs):
    """Count each wave at most once, even if it has two close neighbors."""
    gaps = []
    in_clusters = 0
    for peaks in troughs:
        diff = np.diff(np.sort(peaks))
        close = diff <= PLAN["cluster_gap_s"]
        in_clusters += int(np.sum(np.r_[False, close] | np.r_[close, False]))
        gaps.extend(diff)
    total = sum(len(peaks) for peaks in troughs)
    return {"sw_cluster_fraction": in_clusters / total if total else None,
            **_percentiles("sw_interval_s", gaps)}


def _detect(x):
    import yasa
    from yasa.others import trimbothstd

    # YASA would silently skip out-of-scale channels, confounding invalid and empty epochs.
    scale = trimbothstd(x, cut=0.05)
    if not np.all((scale > 0.1) & (scale < 1e3)):
        raise ValueError("Epoch outside YASA's trimmed amplitude limits")
    # YASA processes each input row as an independent channel. Batching changes
    # neither FIR padding nor detection thresholds. No epoch boundaries are joined.
    detected = yasa.sw_detect(x, sf=FS, **PLAN["detector_options"], verbose="ERROR")
    waves = detected.summary() if detected is not None else None
    troughs = [[] for _ in x]
    if waves is not None:
        for row in waves.itertuples():
            if not 0 <= row.Start < row.NegPeak < row.End <= PLAN["epoch_s"]:
                raise ValueError("Invalid YASA slow-wave timing")
            troughs[row.IdxChannel].append(row.NegPeak)
    counts = np.array([len(t) for t in troughs])
    morphology = {
        "sw_ptp_uv": "PTP", "sw_duration_s": "Duration", "sw_slope_uv_s": "Slope",
        "sw_trough_uv": "ValNegPeak", "sw_crest_uv": "ValPosPeak", "sw_frequency_hz": "Frequency",
    }
    result = {
        "sw_count": int(counts.sum()),
        "sw_min": float(counts.mean() / MINUTES),
        "sw_zero_fraction": float(np.mean(counts == 0)),
        "sw_count_fano": float(counts.var() / counts.mean()) if counts.sum() else None,
        **_percentiles("sw_count", counts), **_clustering(troughs),
    }
    for key, column in morphology.items():
        result.update(_percentiles(key, waves[column] if waves is not None else []))
    return result


def measure(epochs_uv, *, with_yasa=True) -> dict:
    """Summarize one participant or one generator seed. Input is unfiltered, in µV."""
    x = _epochs(epochs_uv)
    features = fast_features(x)
    threshold = R.scalar_value("gate_aasm_n3_min_fraction")
    result = {"n_epochs": len(x), "proxy_pass": float(np.mean(features["occupancy"] >= threshold))}
    for key, samples in features.items():
        result.update(_percentiles(key, samples))
    if with_yasa:
        result.update(_detect(x))
    return result


def summarize(rows: list[dict]) -> dict:
    """Median of defined participant/seed estimates, independent of record length."""
    if not rows or any(row.keys() != rows[0].keys() for row in rows):
        raise ValueError("Expected matching metrics for all participants or seeds")
    output = {}
    for key in rows[0]:
        available = [row[key] for row in rows if row[key] is not None]
        output[key] = float(np.median(available)) if available else None
    return output


def _verified_epochs(row, archived, cache: Path):
    """Check source hashes and independently replay the v3 timing and QC selections."""
    subject = archived["subject"]
    recording = cache / f"{subject}.edf"
    scoring = cache / f"{subject}_sleepscoring.edf"
    for path, key in ((recording, "signal_sha256"), (scoring, "scoring_sha256")):
        if not v2.digest(path) == archived[key] == row[key]:
            raise ValueError(f"Source mismatch for {subject}")
    if row["lowpass_hz"] != v3._lowpass(v3._edf_filters(recording)):
        raise ValueError(f"Prefilter mismatch for {subject}")
    with v2.mne.io.read_raw_edf(recording, preload=False, verbose="ERROR") as raw:
        if raw.info["sfreq"] != FS:
            raise ValueError(f"Acquisition rate mismatch for {subject}")
        available = v3.scored_starts(v2.mne.read_annotations(scoring), raw.n_times, FS)["n3"]
        state = row["states"].get("n3")
        if len(available) < v3.EPOCHS["minimum"] and state is None:
            return None
        starts, _ = v3.sample_starts(available, raw.n_times, FS)
        if not state or state["start_samples"] != starts.tolist():
            raise ValueError(f"Selection mismatch for {subject}")
        kept, mask = [], []
        for pos in starts:
            a = max(0, pos - 1)
            b = min(raw.n_times, pos + N + 1)
            segment = raw.get_data(picks=v3.LABELS, units="uV", start=a, stop=b)
            valid = not any(v3.quality_flags(segment, pos-a, FS).values())
            mask.append(valid)
            if valid:
                kept.append(segment[v3.LABELS.index("EEG C3-M2"), pos-a:pos-a+N].copy())
        if state["qc"] != mask or state["n_qc"] != len(kept):
            raise ValueError(f"Quality mask mismatch for {subject}")
        return np.stack(kept) if len(kept) >= v3.EPOCHS["minimum"] else None


def prepare_development():
    import yasa

    source = v3.OUT / "development.json"
    data = json.loads(source.read_text(encoding="utf8"))
    archived = v3.reference_rows("development")
    if (data["cohort"] != "development" or data["protocol"] != v3.PLAN
            or data["protocol_sha256"] != v2.digest(v3.PLAN_PATH)
            or [r["subject"] for r in data["subjects"]] != [r["subject"] for r in archived]):
        raise ValueError("Cohort does not match the development protocol")
    rows, excluded = [], []
    for item, reference in zip(data["subjects"], archived):
        epochs = _verified_epochs(item, reference, v2.ROOT / "prep/realdata/hmc")
        if epochs is None:
            excluded.append(item["subject"])
            continue
        result = measure(epochs)
        rows.append({"subject": item["subject"], "lowpass_hz": item["lowpass_hz"], "metrics": result})
        print(f"{item['subject']} verified, {len(epochs)} N3 epochs", flush=True)
    return {
        "protocol": PLAN, "protocol_sha256": v2.digest(PLAN_PATH), "yasa_version": yasa.__version__,
        "cohort": "development",
        "selection_lf_sha256": hashlib.sha256(source.read_text(encoding="utf8").encode("utf8")).hexdigest(),
        "source_pairs_verified": len(archived), "excluded_below_minimum": excluded,
        "n_epochs": sum(r["metrics"]["n_epochs"] for r in rows),
        "n_participants": len(rows), "subjects": rows,
        "summary": summarize([r["metrics"] for r in rows]),
    }


def main():
    result = prepare_development()
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(result, allow_nan=False, indent=2) + "\n", encoding="utf8", newline="\n")
    print(f"Wrote {OUT}")


if __name__ == "__main__":
    main()
