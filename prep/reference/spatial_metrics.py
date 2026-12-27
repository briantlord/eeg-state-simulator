"""Matched 19-electrode spatial descriptors for continuous sleep EEG.

Select recorded channels in SCALP order with channel_indices. A common input
reference is required. Prepare each uninterrupted recording independently and
only then extract complete 30 s epochs. spatial_metrics performs these steps
for a channel-by-sample array with optional break positions and epoch starts.

The distances are Euclidean separations on the repository's conventional 2-D
unit-radius scalp diagram. They are neither physical distances nor estimates
of a participant's anatomy. Common average reference (CAR) removes one degree
of freedom and can produce negative correlations. All measurements here are
descriptive and do not identify coupling between neural sources.
"""
from __future__ import annotations

import json
from pathlib import Path
import re

import numpy as np
from scipy import signal

VERSION = "spatial-metrics-v1"
MONTAGE_PATH = Path(__file__).resolve().parents[2] / "data/montage_10_20.json"
_MONTAGE = json.loads(MONTAGE_PATH.read_text(encoding="utf8"))["channels"]
SCALP = tuple(row["label"] for row in _MONTAGE)
_XY = np.array([(row["x"], row["y"]) for row in _MONTAGE], dtype=float)
if len(set(SCALP)) != 19 or len(SCALP) != 19 or not np.isfinite(_XY).all():
    raise ValueError("Expected coordinates for 19 distinct scalp leads")
_NAMES = {name.upper(): name for name in SCALP}
_NAMES.update({"T7": "T3", "T8": "T4", "P7": "T5", "P8": "T6"})
_I, _J = np.triu_indices(len(SCALP), k=1)
_D = np.linalg.norm(_XY[_I] - _XY[_J], axis=1)
_BINS = {"near": _D < 0.6, "mid": (_D >= 0.6) & (_D < 1.2), "far": _D >= 1.2}
PAIR_COUNTS = {key: int(mask.sum()) for key, mask in _BINS.items()}
BANDS = {"delta": (0.5, 4.), "sigma": (11., 16.), "high": (30., 45.)}


def channel_indices(labels) -> list[int]:
    """Map direct recorded electrodes only. No interpolation or bipolar conversion."""
    found = {}
    refs = set()
    for i, label in enumerate(labels):
        if not isinstance(label, str):
            raise ValueError("Expected channel names")
        raw = re.sub(r"^EEG\s+", "", label.strip().upper())
        base, _, ref = raw.partition("-")
        name = _NAMES.get(base.strip())
        if not name or ref.strip() not in {"", "REF", "AVG", "LE", "A1", "A2", "M1", "M2"}:
            continue
        if name in found:
            raise ValueError(f"Duplicate electrode or alias for {name}")
        found[name] = i
        refs.add(ref.strip())
    missing = [name for name in SCALP if name not in found]
    if missing:
        raise ValueError("Missing direct scalp recordings for " + ", ".join(missing))
    if len(refs) > 1:
        raise ValueError("Matched electrodes must use a common reference")
    return [found[name] for name in SCALP]


def _rate(fs):
    if not np.isfinite(fs) or not float(fs).is_integer() or fs <= 90:
        raise ValueError("An integer rate above 90 Hz is required for the 45 Hz cutoff")
    return int(fs)


def prepare_continuous(data_uv, labels, fs) -> np.ndarray:
    """Return 19 CAR leads filtered over a single uninterrupted interval.

    The bandpass is a fourth-order Butterworth design applied forward/backward.
    Pass whole acquisition blocks here, never concatenated stage selections.
    """
    fs = _rate(fs)
    raw = np.asarray(data_uv)
    if raw.ndim != 2 or len(labels) != len(raw) or raw.shape[1] < 30 * fs:
        raise ValueError("Expected at least 30 seconds in a labeled channels-by-samples matrix")
    x = raw[channel_indices(labels)].astype(float, copy=False)
    if not np.isfinite(x).all():
        raise ValueError("Nonfinite scalp samples")
    # Remove a common signal before averaging to avoid a spurious rank-one CAR
    # residue when all input traces are exactly equal.
    x -= x[0:1].copy()
    x -= x.mean(axis=0, keepdims=True)
    sos = signal.butter(4, (0.5, 45.), btype="bandpass", fs=fs, output="sos")
    return signal.sosfiltfilt(sos, x, axis=-1)


def _correlations(series, min_norm=0.):
    centered = series - series.mean(axis=1, keepdims=True)
    norms = np.linalg.norm(centered, axis=1)
    valid = norms > min_norm
    unit = np.divide(centered, norms[:, None], out=np.zeros_like(centered), where=valid[:, None])
    corr = (unit @ unit.T)[_I, _J]
    corr[~(valid[_I] & valid[_J])] = np.nan
    return np.clip(corr, -1., 1.)


def _median(values):
    valid = values[np.isfinite(values)]
    return float(np.median(valid)) if valid.size else np.nan


def _epoch(x, fs):
    covariance = np.cov(x)
    lam = np.maximum(np.linalg.eigvalsh(covariance)[::-1], 0.)
    if not np.isfinite(lam).all() or not lam.sum() > 0:
        raise ValueError("Epoch has no finite spatial variance after referencing")
    shares = lam / lam.sum()
    # Participation ratio, as in the earlier spatial probes. Under CAR its upper
    # bound is 18. Keep the final near-zero eigenvalue as a reference check.
    result = {"effective_rank": float(1. / np.sum(shares**2))}
    result.update({f"eig_share_{i:02d}": float(p) for i, p in enumerate(shares, 1)})
    r = _correlations(x)
    for key, pairs in _BINS.items():
        result["corr_" + key] = _median(r[pairs])
        result["abs_corr_" + key] = _median(np.abs(r[pairs]))

    # One set of 15 disjoint Hann-windowed, demeaned two-second segments.
    # All descriptors below are ratios or correlations, so common PSD scale
    # factors cancel. No window or lag ever spans an epoch boundary.
    windows = x.reshape(len(SCALP), 15, 2 * fs)
    windows = windows - windows.mean(axis=-1, keepdims=True)
    z = np.fft.rfft(windows * signal.windows.hann(2 * fs, sym=False), axis=-1)
    f = np.fft.rfftfreq(2 * fs, d=1 / fs)
    # Ignore numerical roundoff when a band or an electrode has zero energy.
    floor = np.sum(np.abs(z)**2) * 1e-24
    for name, (lo, hi) in BANDS.items():
        band = z[..., (f >= lo) & (f < hi)]
        power = np.sum(np.abs(band)**2, axis=-1)
        active = np.all(power > floor, axis=1)
        log = np.zeros_like(power)
        log[active] = np.log(power[active])
        # Near-constant envelopes have no interpretable Pearson correlation.
        result[name + "_log_power_corr"] = _median(_correlations(log, min_norm=1e-10))
        if name == "high":
            continue
        energy = power.sum(axis=1)
        p = energy / energy.sum() if energy.sum() > floor else np.full_like(energy, np.nan)
        result.update({f"{name}_share_{lead}": float(v) for lead, v in zip(SCALP, p)})
        # Absolute imaginary part of band-integrated coherency. Integrate the
        # complex cross-spectrum before taking its imaginary magnitude.
        vec = band.reshape(len(SCALP), -1)
        cross = np.abs((vec @ vec.conj().T).imag[_I, _J])
        valid = (energy[_I] > floor) & (energy[_J] > floor)
        den = np.sqrt(energy[_I][valid] * energy[_J][valid])
        result[name + "_imag_coherency"] = _median(np.clip(cross[valid] / den, 0., 1.))
    return result


def epoch_features(epochs_uv, fs) -> dict[str, np.ndarray]:
    """Compute one value per prepared (n, 19, 30*fs) epoch in SCALP order.

    Undefined powers or correlations are NaN internally. Use summarize for
    strict JSON medians. CAR and filtering must occur before epoch selection.
    """
    fs = _rate(fs)
    data = np.asarray(epochs_uv, dtype=float)
    if data.ndim != 3 or len(data) == 0 or data.shape[1:] != (len(SCALP), 30 * fs):
        raise ValueError("Expected nonempty 30-second epochs on 19 matched scalp channels")
    rows = []
    for x in data:
        if not np.isfinite(x).all():
            raise ValueError("Nonfinite scalp samples")
        if np.max(np.abs(x.mean(axis=0))) > 1e-7 * np.max(np.abs(x)):
            raise ValueError("Expected common average reference before epoch selection")
        rows.append(_epoch(x, fs))
    return {key: np.array([row[key] for row in rows]) for key in rows[0]}


def summarize(features) -> dict[str, float | None]:
    """Median per descriptor across valid epochs. Unsupported metrics are null.

    The medians of individual spatial shares need not sum to one. They should
    be interpreted as marginal medians, not a single representative map.
    """
    result = {}
    count = None
    for key, values in features.items():
        x = np.asarray(values, dtype=float)
        if x.ndim != 1 or not x.size or np.isinf(x).any() or count not in (None, len(x)):
            raise ValueError("Invalid or mismatched spatial feature arrays")
        count = len(x)
        value = _median(x)
        result[key] = value if np.isfinite(value) else None
    if not result:
        raise ValueError("No spatial features to summarize")
    return result


def _indices(values):
    idx = list(values)
    if any(isinstance(i, bool) or not isinstance(i, (int, np.integer)) for i in idx):
        raise ValueError("Epoch starts and breaks must be integer sample offsets")
    return np.array(idx, dtype=np.int64)


def spatial_metrics(data_uv, labels, fs, *, starts=None, breaks=()):
    """Summarize one recording, always filtering contiguous acquisition blocks.

    breaks gives the first sample of each new block, excluding zero. starts
    gives sorted, nonoverlapping epoch starts in samples in the full input.
    The default uses every complete 30 s epoch aligned to each block's start.
    """
    fs = _rate(fs)
    data = np.asarray(data_uv)
    if data.ndim != 2 or len(labels) != len(data):
        raise ValueError("Expected a labeled channel-by-sample recording")
    edges = np.r_[0, _indices(breaks), data.shape[1]]
    if np.any(np.diff(edges) <= 0):
        raise ValueError("Breaks must be unique, ordered and inside the recording")
    n = 30 * fs
    chosen = None if starts is None else _indices(starts)
    if chosen is not None and (not chosen.size or np.any(np.diff(chosen) < n)
                               or chosen[0] < 0 or chosen[-1] > data.shape[1] - n):
        raise ValueError("Invalid or overlapping epoch starts")
    pieces = []
    for a, b in zip(edges[:-1], edges[1:]):
        offsets = (np.arange(0, b - a - n + 1, n) if chosen is None else
                   chosen[(chosen >= a) & (chosen < b)] - a)
        if not len(offsets):
            continue
        if offsets[-1] + n > b - a:
            raise ValueError("Requested epoch crosses an acquisition break")
        block = prepare_continuous(data[:, a:b], labels, fs)
        for offset in offsets:
            pieces.append(epoch_features(block[None, :, offset:offset+n], fs))
    if not pieces:
        raise ValueError("No complete 30-second epoch in a continuous acquisition block")
    return summarize({k: np.concatenate([p[k] for p in pieces]) for k in pieces[0]})
