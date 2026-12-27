"""Two-night stability of band power in Sleep-EDF and simulated deep sleep.

    python -m prep.reference.fetch_repeat_nights --cache CACHE
    python -m prep.reference.repeat_nights --cache CACHE --model-sha256 HEX

The human benchmark uses measured Fpz-Cz and Pz-Oz. Synthetic Fpz and Oz are
bilateral averages on the standard 19-electrode montage. Each comparison
includes two 300 s observations per participant. No raw data are archived.
"""
from __future__ import annotations

import argparse
from pathlib import Path
import json
import re

import numpy as np
from scipy import signal
from scipy.stats import rankdata

from .fetch_repeat_nights import ROOT, PLAN, PLAN_PATH, digest, fetch, roster

OUT = ROOT / "prep/out/phase5/repeat-human.json"
FS, EPOCH, COUNT = PLAN["fs"], PLAN["epoch_s"], PLAN["epochs"]
LEADS = ("EEG Fpz-Cz", "EEG Pz-Oz")
SYNTHETIC = ("Fp1", "Fp2", "Cz", "Pz", "O1", "O2")
BANDS = ("delta", "sigma", "total")
KEYS = tuple(f"{lead}_{band}_uv2" for band in BANDS for lead in ("frontal", "posterior")) + (
    "delta_ap_db", "sigma_ap_db")


def _night(epochs):
    """Identical 100 Hz, channels in microvolts, per-window detrending for both arms."""
    x = np.asarray(epochs, dtype=np.float64)
    if (x.shape != (COUNT, 2, FS * EPOCH) or not np.isfinite(x).all()
            or np.any(np.ptp(x, axis=-1) == 0)):
        raise ValueError("Expected ten complete, finite, nonflat bipolar epochs")
    f, density = signal.welch(x, fs=FS, window="hann", nperseg=FS*2,
                              noverlap=0, detrend="constant", scaling="density", axis=-1)
    masks = ((f >= .5) & (f < 4), (f >= 11) & (f < 16), (f >= .5) & (f <= 30))
    output = {}
    for band, mask in zip(BANDS, masks, strict=True):
        powers = .5 * density[..., mask].sum(axis=-1)
        if not np.isfinite(powers).all() or np.any(powers <= 0):
            raise ValueError("Undefined bipolar band power")
        for i, lead in enumerate(("frontal", "posterior")):
            output[f"{lead}_{band}_uv2"] = float(np.median(powers[:, i]))
        if band != "total":
            output[f"{band}_ap_db"] = float(np.median(10 * np.log10(powers[:, 0] / powers[:, 1])))
    return output


def synthetic(data, labels, fs=256):
    """Measure one full, unreferenced 300 s run in µV, channels by samples."""
    x = np.asarray(data, dtype=np.float64)
    labels = tuple(labels)
    if (fs != 256 or len(labels) not in (19, 21) or len(set(labels)) != len(labels)
            or not set(SYNTHETIC).issubset(labels)
            or x.shape != (len(labels), 256 * EPOCH * COUNT) or not np.isfinite(x).all()):
        raise ValueError("Expected one 300 s recording at 256 Hz with labeled scalp electrodes")
    fp1, fp2, cz, pz, o1, o2 = x[[labels.index(k) for k in SYNTHETIC]]
    pair = np.stack([.5 * (fp1 + fp2) - cz, pz - .5 * (o1 + o2)])
    blocks = pair.reshape(2, COUNT, EPOCH * 256).transpose(1, 0, 2)
    return _night(signal.resample_poly(blocks, FS, 256, axis=-1, padtype="reflect"))


def _rho(x):
    """Pearson correlation of average ranks across the participant axis."""
    ranks = rankdata(x, axis=-2, method="average")
    ranks -= ranks.mean(axis=-2, keepdims=True)
    den = np.sqrt(np.sum(ranks**2, axis=-2).prod(axis=-1))
    num = (ranks[..., 0] * ranks[..., 1]).sum(axis=-1)
    return np.divide(num, den, out=np.full_like(num, np.nan), where=den > 0)


def summarize(pairs):
    """Input [[night1, night2], ...] with one complete pair of metric dicts per person."""
    if (len(pairs) < 2 or any(len(pair) != 2 or any(set(r) != set(KEYS) for r in pair)
                               for pair in pairs)):
        raise ValueError("Expected two complete observations for each of at least two people")
    n = len(pairs)
    indices = np.random.default_rng(PLAN["bootstrap_seed"]).integers(n, size=(PLAN["draws"], n))
    result = {}
    for key in KEYS:
        x = np.asarray([[r[key] for r in pair] for pair in pairs], dtype=float)
        if x.shape != (n, 2) or not np.isfinite(x).all():
            raise ValueError("Missing or invalid repeat measure")
        bins = np.percentile(np.median(x, axis=1), [25, 75])
        abs_change = float(np.median(np.abs(x[:, 1] - x[:, 0])))
        rho = _rho(x)
        boot = _rho(x[indices])
        valid = boot[np.isfinite(boot)]
        result[key] = {
            "n": n,
            "between_iqr": float(bins[1] - bins[0]),
            "within_iqr": .5 * abs_change,
            "median_abs_change": abs_change,
            "spearman": float(rho) if np.isfinite(rho) else None,
            "spearman_interval": np.percentile(valid, [2.5, 97.5]).tolist() if len(valid) else None,
            "valid_resamples": len(valid),
        }
    return result


def _select(annotations, samples):
    """Start times in seconds. Only stage labels are used to choose the windows."""
    records = []
    end = 0
    for onset, duration, label in zip(annotations.onset, annotations.duration,
                                       annotations.description, strict=True):
        if (not np.isfinite([onset, duration]).all() or onset != end or duration <= 0
                or onset % EPOCH or duration % EPOCH
                or not re.fullmatch(r"Sleep stage [WR1234?]|Movement time", label)):
            raise ValueError("Unexpected Sleep-EDF staging label or epoch grid")
        end = int(onset + duration)
        if label in ("Sleep stage 3", "Sleep stage 4"):
            if end * FS > samples:
                raise ValueError("Stage 3/4 extends beyond the EEG")
            records.extend(range(int(onset), end, EPOCH))
    if end * FS < samples:
        raise ValueError("Incomplete staging timeline")
    if not records:
        return {"eligible": 0, "longest": 0, "primary": [], "contiguous": []}
    times = np.array(records)
    runs = np.split(times, np.flatnonzero(np.diff(times) != EPOCH) + 1)
    longest = max(runs, key=len)
    offset = (len(longest) - COUNT) // 2
    ranks = (2*np.arange(COUNT) + 1) * len(times) // (2*COUNT)
    return {"eligible": len(times), "longest": len(longest),
            "primary": times[ranks].tolist() if len(times) >= COUNT else [],
            "contiguous": longest[offset:offset+COUNT].tolist() if offset >= 0 else []}


def _record(cache, files, subject, night):
    import mne

    psg, psg_hash = files[(subject, night, "PSG")]
    hyp, hyp_hash = files[(subject, night, "Hypnogram")]
    # Clock origin is not always carried by read_annotations on a standalone EDF+.
    with (cache / psg).open("rb") as fp, (cache / hyp).open("rb") as fh:
        if fp.read(184)[168:] != fh.read(184)[168:]:
            raise ValueError("EEG and staging clocks differ")
    annotations = mne.read_annotations(cache / hyp)
    with mne.io.read_raw_edf(cache / psg, include=list(LEADS), preload=False,
                             verbose="ERROR") as raw:
        if raw.info["sfreq"] != FS or set(raw.ch_names) != set(LEADS):
            raise ValueError("Unexpected Sleep-EDF montage or rate")
        selection = _select(annotations, raw.n_times)
        measures = {}
        for mode in ("primary", "contiguous"):
            starts = selection[mode]
            if starts:
                data = np.stack([raw.get_data(picks=list(LEADS), start=t*FS,
                                              stop=(t + EPOCH)*FS, units="uV") for t in starts])
                measures[mode] = _night(data)
    return {"night": night, "psg": psg, "psg_sha256": psg_hash, "hypnogram": hyp,
            "hypnogram_sha256": hyp_hash, "selection_s": selection, "measures": measures}


def _cohort(records, mode):
    if [r["subject"] for r in records] != roster():
        raise ValueError("Participant roster changed")
    pairs, included, excluded = [], [], {}
    for row in records:
        nights = row["nights"]
        if [n["night"] for n in nights] != [1, 2]:
            raise ValueError("Expected one file per participant and night")
        if any(bool(n["selection_s"][mode]) != (mode in n["measures"]) for n in nights):
            raise ValueError("Selected windows and measurements disagree")
        missing = [n["night"] for n in nights if mode not in n["measures"]]
        if missing:
            excluded[row["subject"]] = {"reason": "insufficient eligible epochs", "nights": missing}
        else:
            included.append(row["subject"])
            pairs.append([n["measures"][mode] for n in nights])
    return {"included": included, "excluded": excluded,
            "summary": summarize(pairs) if len(pairs) >= 2 else None}


def evaluate(cache, model_sha256):
    from .traveling_fit import lock
    lock(model_sha256)
    import mne
    import scipy

    protocol_hash = digest(PLAN_PATH)
    files = fetch(cache, verify_only=True)
    records = [{"subject": s, "nights": [_record(cache, files, s, n) for n in (1, 2)]}
               for s in roster()]
    lock(model_sha256)
    if digest(PLAN_PATH) != protocol_hash:
        raise ValueError("Protocol changed during measurement")
    return {
        "protocol": PLAN, "protocol_sha256": protocol_hash, "frozen_model_sha256": model_sha256,
        "tools": {"mne": mne.__version__, "numpy": np.__version__, "scipy": scipy.__version__},
        "n_verified": len(files), "records": records,
        "primary": _cohort(records, "primary"), "contiguous": _cohort(records, "contiguous"),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--model-sha256", type=str.lower, required=True)
    args = parser.parse_args()
    result = evaluate(args.cache, args.model_sha256)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(result, indent=2, allow_nan=False) + "\n", encoding="utf8", newline="\n")
    print(f"Wrote {OUT}")


if __name__ == "__main__":
    main()
