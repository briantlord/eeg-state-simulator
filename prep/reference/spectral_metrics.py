"""Spectral comparison v3, shared by real and synthetic 30-second epochs.

Inputs must have undergone continuous 0.3–35 Hz filtering before stage selection.
The integrals follow state-realism-v2. The upper edge of each band is excluded,
30 Hz is included in the total, and alpha and sigma overlap. Ratios therefore
are separate descriptors and do not form a partition of unity.
"""
from __future__ import annotations

from collections.abc import Iterable, Mapping

import numpy as np
from scipy import signal

VERSION = "spectral-metrics-v3"
LEADS = ("f4_m1", "c4_m1", "o2_m1", "c3_m2")
BANDS = {"delta": (0.5, 4.), "theta": (4., 8.), "alpha": (8., 13.),
         "sigma": (11., 16.), "beta": (16., 30.)}


def _powers(f: np.ndarray, psd: np.ndarray) -> dict[str, np.ndarray]:
    def integrate(mask):
        return np.trapz(psd[..., mask], f[mask], axis=-1)

    return {"total": integrate((f >= 0.5) & (f <= 30.)),
            **{name: integrate((f >= lo) & (f < hi)) for name, (lo, hi) in BANDS.items()}}


def _db(power: np.ndarray) -> np.ndarray:
    # Roundoff / silence floor in µV² (or µV²/Hz for densities).
    return 10 * np.log10(np.maximum(power, 1e-20))


def epoch_features(epochs_uv: np.ndarray, fs: float, *, diagnostics: bool = True) -> dict[str, np.ndarray]:
    """Return one value per epoch per key. Shape is (n, 4, 30*fs) in LEADS order.

    rms_uv is the true RMS across all samples and leads. mad_uv is the median
    lead-wise 1.4826 × MAD. Welch powers are averaged across leads before ratios.
    The diagnostics flag only adds fields and never changes the core estimates.
    """
    x = np.asarray(epochs_uv, dtype=np.float64)
    if not np.isfinite(fs) or fs <= 70 or not float(fs).is_integer():
        raise ValueError("Expected an integer sampling rate supporting the 35 Hz cutoff")
    fs = int(fs)
    if x.ndim != 3 or x.shape[0] == 0 or x.shape[1:] != (len(LEADS), 30 * fs):
        raise ValueError("Expected nonempty, four-lead 30-second epochs")
    if not np.isfinite(x).all():
        raise ValueError("Nonfinite EEG sample")

    def welch(data):
        return signal.welch(data, fs, nperseg=4 * fs, noverlap=2 * fs, axis=-1)

    f, psd = welch(x)
    leads = _powers(f, psd)
    out = {name + "_uv2": p.mean(axis=1) for name, p in leads.items()}
    if np.any(out["total_uv2"] <= 0):
        raise ValueError("Relative power is undefined for an epoch with no 0.5–30 Hz energy")
    for name in BANDS:
        out[name + "_rel"] = out[name + "_uv2"] / out["total_uv2"]
    out["rms_uv"] = np.sqrt(np.mean(x ** 2, axis=(1, 2)))
    mad = np.median(np.abs(x - np.median(x, axis=-1, keepdims=True)), axis=-1)
    out["mad_uv"] = 1.4826 * np.median(mad, axis=1)

    if diagnostics:
        # Store each lead separately so power maps can be recomputed after quality selection.
        for name, p in leads.items():
            for i, label in enumerate(LEADS):
                out[f"{label}_{name}_uv2"] = p[:, i]

        # Both right-sided differences cancel M1. Keep numerator and denominator
        # for explicit exclusion of exact common-mode cancellation in summaries.
        _, p = welch(x[:, [0, 2], :] - x[:, 1:2, :])
        side = _powers(f, p)
        out["bipolar_total_uv2"] = side["total"].mean(axis=1)
        out["bipolar_delta_uv2"] = side["delta"].mean(axis=1)
        den = out["bipolar_total_uv2"]
        out["bipolar_delta_rel"] = np.divide(
            out["bipolar_delta_uv2"], den, out=np.zeros_like(den), where=den > 0)
        out["bipolar_valid"] = (den > 0).astype(float)

        # A band maximum and contrast to its median density are descriptive.
        # A sloped aperiodic spectrum can put the maximum at the lower edge.
        avg = psd.mean(axis=1)
        for name in ("theta", "alpha", "sigma"):
            lo, hi = BANDS[name]
            mask = (f >= lo) & (f < hi)
            band = avg[:, mask]
            out[name + "_peak_hz"] = f[mask][np.argmax(band, axis=1)]
            out[name + "_peak_contrast_db"] = _db(band.max(axis=1)) - _db(np.median(band, axis=1))

        # Each epoch has 15 consecutive, disjoint two-second periodograms.
        # Adjacent differences never bridge stage gaps, epochs, or people.
        windows = x.reshape(len(x), len(LEADS), 15, 2 * fs)
        wf, wp = signal.periodogram(windows, fs, axis=-1)
        for name, p in _powers(wf, wp).items():
            changes = np.diff(_db(p.mean(axis=1)), axis=-1)
            out[name + "_step_abs_db"] = np.median(np.abs(changes), axis=1)
            lo, hi = np.quantile(changes, [0.1, 0.9], axis=1)
            out[name + "_step_p10_db"] = lo
            out[name + "_step_p90_db"] = hi

    if not all(np.isfinite(row).all() for row in out.values()):
        raise ValueError("Nonfinite spectral feature")
    return out


def summarize(groups: Iterable[Mapping[str, np.ndarray]]) -> dict:
    """Give each participant or seed one vote, regardless of retained duration.

    Each reported quantile is the median of within-group epoch quantiles. Pooled
    fractions are medians of within-group ratios of summed powers. The bipolar
    fraction omits epochs with zero differential power and is null if unsupported.
    """
    rows = [{key: np.asarray(values, dtype=float) for key, values in g.items()} for g in groups]
    if not rows:
        raise ValueError("A comparison requires at least one group")
    needed = {k + "_uv2" for k in ("total", *BANDS)}
    if any(not needed.issubset(row) for row in rows):
        raise ValueError("Missing band power measurements")
    if ("bipolar_valid" in rows[0]) != ("bipolar_delta_rel" in rows[0]):
        raise ValueError("Bipolar fractions require their validity indicator")
    keys = list(rows[0])
    quantiles, pooled, bipolar = [], [], []
    n_epochs = 0
    for row in rows:
        total = row["total_uv2"]
        if (row.keys() != rows[0].keys() or total.ndim != 1 or not total.size or
                any(v.shape != total.shape or not np.isfinite(v).all() for v in row.values()) or
                np.any(total <= 0) or any(np.any(row[k] < 0) for k in needed)):
            raise ValueError("Expected aligned, finite, nonempty group measurements with positive power")
        n_epochs += total.size
        quantiles.append(np.quantile(np.stack([row[k] for k in keys]), [0.1, 0.5, 0.9], axis=1))
        pooled.append([float(row[name + "_uv2"].sum() / total.sum()) for name in BANDS])
        if "bipolar_valid" in row:
            ratios = row["bipolar_delta_rel"][row["bipolar_valid"] > 0]
            if ratios.size:
                bipolar.append(np.quantile(ratios, [0.1, 0.5, 0.9]))

    result = {"n_groups": len(rows), "n_epochs": n_epochs,
              "pooled": dict(zip((name + "_rel" for name in BANDS), np.median(pooled, axis=0).tolist()))}
    for i, values in enumerate(np.median(quantiles, axis=0)):
        name = ("p10", "typical", "p90")[i]
        result[name] = dict(zip(keys, values.tolist()))
        if "bipolar_valid" in rows[0]:
            result[name]["bipolar_delta_rel"] = float(np.median(bipolar, axis=0)[i]) if bipolar else None
    return result
