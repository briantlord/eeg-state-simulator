"""Spatial covariance and a slow anterior-to-posterior timing probe.

Use measure on prepared 19-channel CAR, 0.5–45 Hz data in SCALP order.
All operations stay within a 30 s epoch. aggregate gives one vote to each
participant or synthetic recording. compare returns matrix distances.

The lag is a delay between two bipolar scalp gradients. Mixing, differences
in source amplitudes and phase wrapping can change it. A positive lag means
the posterior gradient follows the anterior one in the fitted interval.
It cannot identify a cortical path, a velocity or an injected slow wave.
The phase-rotation control is a descriptive screen for persistent alignment.
Its threshold carries no family-wise or population-level interpretation.
"""
from __future__ import annotations

import numpy as np

from .spatial_metrics import BANDS, SCALP

VERSION = "traveling-metrics-v1"
FS = 256
SAMPLES = 30 * FS
MATRICES = ("full", "delta", "sigma")
PAIRS = (("Fp1", "F3", "P3", "O1"), ("Fp2", "F4", "P4", "O2"))
LAGS = np.arange(-48, 49)  # ±187.5 ms, below a quarter cycle at 1.25 Hz
ZERO_SAMPLES = 2
MIN_SLOW_SHARE = .001
ROTATIONS = 199
ROTATION_SEED = 76129


def _covariances(x):
    """Mean of per-epoch trace-normalized matrices, retaining signed entries.

    Full uses the centered time-domain sample covariance. Band matrices
    integrate real cross spectra over the same bins and periodic Hann
    windows as spatial_metrics. Normalizing *before* averaging gives every
    epoch equal weight, even when their signal amplitudes differ greatly.
    The arithmetic mean preserves positive semidefiniteness and the CAR null.
    """
    centered = x - x.mean(axis=-1, keepdims=True)
    raw = centered @ centered.swapaxes(-1, -2)
    traces = np.trace(raw, axis1=1, axis2=2)
    if not np.all(np.isfinite(traces) & (traces > 0)):
        raise ValueError("No finite spatial variance in an epoch")
    cov = {"full": (raw / traces[:, None, None]).mean(axis=0)}
    counts = {"full": len(x)}
    n = 2 * FS
    windows = x.reshape(len(x), len(SCALP), 15, n)
    windows = windows - windows.mean(axis=-1, keepdims=True)
    z = np.fft.rfft(windows * np.hanning(n + 1)[:-1], axis=-1)
    f = np.fft.rfftfreq(n, d=1 / FS)
    floor = 1e-24 * (np.abs(z)**2).sum(axis=(1, 2, 3))
    for band in MATRICES[1:]:
        lo, hi = BANDS[band]
        v = z[..., (f >= lo) & (f < hi)].reshape(len(x), len(SCALP), -1)
        power = (np.abs(v)**2).sum(axis=(1, 2))
        keep = power > floor
        counts[band] = int(keep.sum())
        cov[band] = None
        if counts[band]:
            v = v[keep]
            matrices = (v @ v.conj().swapaxes(-1, -2)).real
            cov[band] = (matrices / power[keep, None, None]).mean(axis=0)
    return cov, counts


def _lag_rows(x):
    """Measure both sides independently. No averaging across recording gaps.

    A shared reference cancels in each difference. Anterior and posterior
    gradients share no electrodes. For delay t, maximize the absolute real
    part of sum(F * conj(P) * exp(-2 pi i f t)) / sqrt(sum |F|² sum |P|²).
    This handles opposite polarity without turning an inversion into a
    half-cycle delay. The admissible lag range still matters for aliasing.
    """
    y = np.stack([x[:, [SCALP.index(c) for c in pair], FS:-FS] for pair in PAIRS], axis=1)
    y = y[:, :, ::2] - y[:, :, 1::2]
    n = 4 * FS
    # Seven disjoint windows after discarding one second from either edge.
    w = y.reshape(-1, 2, 7, n)
    w = w - w.mean(axis=-1, keepdims=True)
    f = np.fft.rfftfreq(n, d=1 / FS)
    slow = (f >= .5) & (f <= 1.25)
    z = np.fft.rfft(w * np.hanning(n), axis=-1)
    v = z[..., slow]
    power = (np.abs(v)**2).sum(axis=(2, 3))
    # Otherwise tiny sidelobes of a synchronous high-frequency carrier can
    # yield perfect apparent slow coherence when the slow band is empty.
    floor = MIN_SLOW_SHARE * (np.abs(z)**2).sum(axis=(2, 3))
    active = np.all(power > floor, axis=1)
    den = np.sqrt(power[:, 0]) * np.sqrt(power[:, 1])
    cross = v[:, 0] * v[:, 1].conj()
    cross /= np.where(active, den, 1.)[:, None, None]
    phasor = np.exp(-2j * np.pi * np.outer(f[slow], LAGS / FS))
    scores = np.abs((cross.sum(axis=1) @ phasor).real)
    peaks = scores.argmax(axis=1)
    strengths = np.minimum(scores.max(axis=1), 1.)

    # A single phase rotation across frequency bins in each 4 s window
    # preserves powers and relative phase within that window. Repeat the
    # entire lag search for every surrogate to include maximization bias.
    rng = np.random.default_rng(ROTATION_SEED)
    angles = rng.uniform(-np.pi, np.pi, (ROTATIONS, 7))
    surrogate = np.exp(1j * angles) @ cross
    null = np.abs((surrogate @ phasor).real).max(axis=-1)
    midpoint, threshold = np.percentile(null, [50, 95], axis=1)
    rows = []
    for i, k in enumerate(peaks):
        lag = int(LAGS[k])
        if not active[i]:
            status = "no_power"
        elif strengths[i] <= threshold[i]:
            status = "weak"
        elif abs(lag) == LAGS[-1]:
            status = "boundary"
        else:
            status = "valid"
        rows.append({
            "epoch": i // len(PAIRS), "side": ("left", "right")[i % len(PAIRS)],
            "status": status, "lag_ms": lag * 1000 / FS if status == "valid" else None,
            "coherence": float(strengths[i]) if active[i] else None,
            "shuffled_coherence": float(midpoint[i]) if active[i] else None,
            "shuffled_p95": float(threshold[i]) if active[i] else None,
        })
    return rows


def _median(values):
    v = [x for x in values if x is not None]
    return float(np.median(v)) if v else None


def measure(epochs):
    """Return JSON-ready metrics for a recording, normally ten 30 s epochs.

    Rank is the participation ratio of the recording's mean matrix.
    Lag medians and direction fractions condition on supported side-epochs.
    valid_fraction uses *all* side-epochs. Without support, lag statistics
    are null. A direction unresolved to ±2 samples contributes to zero_fraction.
    Coherence summaries require at least 0.1% slow power in each gradient.
    """
    x = np.asarray(epochs, dtype=float)
    if x.ndim != 3 or len(x) == 0 or x.shape[1:] != (len(SCALP), SAMPLES):
        raise ValueError("Expected complete epochs in shape (n, 19, 7680)")
    if not np.isfinite(x).all():
        raise ValueError("Nonfinite samples")
    peak = np.max(np.abs(x), axis=(1, 2))
    if np.any(np.max(np.abs(x.mean(axis=1)), axis=1) > 1e-7 * peak):
        raise ValueError("Expected common average reference")
    cov, counts = _covariances(x)
    rows = _lag_rows(x)
    lag = np.array([r["lag_ms"] for r in rows if r["status"] == "valid"])
    zero = ZERO_SAMPLES * 1000 / FS
    metrics = {band + "_rank": float(1 / np.sum(m*m)) if m is not None else None
               for band, m in cov.items()}
    metrics.update({
        "lag_ms": _median(lag), "abs_lag_ms": _median(np.abs(lag)),
        "lag_iqr_ms": float(np.ptp(np.percentile(lag, [25, 75]))) if lag.size else None,
        "forward_fraction": float(np.mean(lag > zero)) if lag.size else None,
        "reverse_fraction": float(np.mean(lag < -zero)) if lag.size else None,
        "zero_fraction": float(np.mean(np.abs(lag) <= zero)) if lag.size else None,
        "valid_fraction": len(lag) / len(rows),
        "lag_coherence": _median(r["coherence"] for r in rows),
        "shuffled_coherence": _median(r["shuffled_coherence"] for r in rows),
    })
    return {"version": VERSION, "n_epochs": len(x), "covariance_epochs": counts,
            "covariance": {k: a.tolist() if a is not None else None for k, a in cov.items()},
            "metrics": metrics, "lags": rows}


def _matrix(unit, band):
    if unit["version"] != VERSION:
        raise ValueError("Incompatible measurement version")
    matrix = unit["covariance"][band]
    if matrix is None:
        return None
    a = np.asarray(matrix, dtype=float)
    if (a.shape != (len(SCALP), len(SCALP)) or not np.isfinite(a).all()
            or abs(np.trace(a) - 1) > 1e-9 or np.max(np.abs(a - a.T)) > 1e-9
            or np.linalg.eigvalsh(a)[0] < -1e-9 or np.max(np.abs(a.sum(axis=0))) > 1e-5):
        raise ValueError("Invalid normalized CAR covariance matrix")
    return a


def aggregate(units):
    """Average matrices with equal unit weights, median per-unit scalars.

    Undefined measures are omitted separately and their denominators saved.
    Direction medians are marginal and need not sum to one across a cohort.
    """
    rows = list(units)
    if not rows or any(r["metrics"].keys() != rows[0]["metrics"].keys() for r in rows):
        raise ValueError("Expected measurements with identical scalar metrics")
    cov, counts = {}, {}
    for band in MATRICES:
        matrices = [m for row in rows if (m := _matrix(row, band)) is not None]
        counts[band] = len(matrices)
        cov[band] = np.mean(matrices, axis=0).tolist() if matrices else None
    values = {k: [r["metrics"][k] for r in rows] for k in rows[0]["metrics"]}
    return {"version": VERSION, "n_units": len(rows), "covariance": cov,
            "covariance_units": counts, "metrics": {k: _median(v) for k, v in values.items()},
            "metric_units": {k: sum(x is not None for x in v) for k, v in values.items()}}


def compare(a, b):
    """Frobenius distances including both triangles and diagonal. Zero is exact agreement."""
    result = {}
    for band in MATRICES:
        x, y = _matrix(a, band), _matrix(b, band)
        result[band] = None if x is None or y is None else float(np.linalg.norm(x - y))
    return result
