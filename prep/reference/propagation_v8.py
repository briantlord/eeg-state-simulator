"""Independent N3 direction probes for Phase 7.

Input is one recording's separate 30-second epochs, prepared at 256 Hz in
spatial_metrics.SCALP order. All channels must have the same reference. The
probe contrasts disjoint groups and cancels any common reference. It measures
a directional phase relation between scalp gradients. Source direction and
propagation speed cannot be inferred from this statistic alone.
"""
from __future__ import annotations

from hashlib import sha256
from itertools import product
import json
from pathlib import Path

import numpy as np

from .spatial_metrics import SCALP

PLAN_PATH = Path(__file__).resolve().parents[1] / "fixtures/individual_propagation_v1.json"
PLAN_SHA256 = "ad08af7f4062c24e1db0e2b1ca19cc24be5a794e37a45f70ad21c7471c8313cb"
if sha256(PLAN_PATH.read_bytes()).hexdigest() != PLAN_SHA256:
    raise ValueError("Unexpected propagation protocol")
PLAN = json.loads(PLAN_PATH.read_bytes())
VERSION = PLAN["id"]
FS = PLAN["sampling_hz"]
SAMPLES = FS * PLAN["seconds"]
CROP = FS * PLAN["crop_each_edge_s"]
WINDOW = FS * PLAN["window_s"]
WINDOWS = (SAMPLES - 2*CROP) // WINDOW
SIGNS = np.asarray(list(product([-1., 1.], repeat=WINDOWS)))
F = np.fft.rfftfreq(WINDOW, d=1/FS)
LO, HI = PLAN["band_inclusive_hz"]
KEEP = (F >= LO) & (F <= HI)
PRIMARY = [c for group in PLAN["primary"] for c in group]
STATES = ("no_power", "zero", "boundary", "weak", "valid")


def _spectra(x):
    # Center the original montage before tapering. An explicit first
    # subtraction keeps exactly common signals exactly zero in arithmetic.
    w = x[:, :, CROP:-CROP].reshape(len(x), len(SCALP), WINDOWS, WINDOW)
    w = w - w[:, :1]
    w -= w.mean(axis=1, keepdims=True)
    w -= w.mean(axis=-1, keepdims=True)
    z = np.fft.rfft(w * np.hanning(WINDOW), axis=-1)
    # A fixed floor relative to the whole scalp protects against cancellation
    # noise in a gradient. The slow-share guard also rejects remote sidelobes.
    floor = PLAN["min_relative_energy"] * (abs(z)**2).sum(axis=-1).mean(axis=1)
    return z, floor


def _probe(z, floor, rows, drop=None):
    """Bounded score and time-reversal screen on independent windows.

    For complex coherence z_i of window i, take the mean of z_i*z_j
    over i != j. This excludes self-products. Conjugating window i flips
    just its imaginary component. For the imaginary part of the statistic
    all 128 null values therefore need only one matrix multiplication.
    """
    groups = [z[:, [SCALP.index(c) for c in row if c != drop]].mean(axis=1) for row in rows]
    gradients = np.stack([groups[0]-groups[1], groups[2]-groups[3]], axis=1)
    slow = gradients[..., KEEP]
    power = abs(slow)**2
    energy = power.sum(axis=-1)
    active = np.all((energy > floor[:, None, :]) &
                    (energy > PLAN["min_slow_share"]*(abs(gradients)**2).sum(axis=-1)), axis=1)
    count = active.sum(axis=1)
    safe = np.where(active[:, None, :], energy, 1.)
    den = np.sqrt(safe[:, 0])*np.sqrt(safe[:, 1])
    cross = (slow[:, 0]*slow[:, 1].conj()).sum(axis=-1)
    c = np.divide(cross, den, out=np.zeros_like(cross), where=active)
    centers = np.divide(power @ F[KEEP], safe, where=active[:, None, :], out=np.zeros_like(energy))
    hz = centers.sum(axis=(1, 2))/(2*np.maximum(count, 1))
    pairs = np.maximum(count*(count-1), 1)
    total = c.sum(axis=1)
    field = (total**2 - (c**2).sum(axis=1))/pairs
    seconds = np.angle(field)/(4*np.pi*np.where(hz > 0, hz, 1.))
    contributions = 2*c.imag*(total.real[:, None]-c.real)/pairs[:, None]
    null = contributions @ SIGNS.T
    # The observed sign pattern and its global reversal are always ties.
    tail = (np.abs(null) >= abs(field.imag[:, None])-1e-14).mean(axis=1)
    result = []
    for i, delay in enumerate(seconds):
        enough = count[i] >= PLAN["minimum_windows"]
        if not enough:
            status = "no_power"
        elif abs(delay*FS) <= PLAN["zero_samples"]:
            status = "zero"
        elif abs(delay*FS) >= PLAN["boundary_samples"]:
            status = "boundary"
        elif tail[i] > PLAN["support_threshold"]:
            status = "weak"
        else:
            status = "valid"
        score = float(np.clip(field.imag[i], -1, 1)) if status in ("weak", "valid") else 0.
        result.append(dict(epoch=i, status=status, active_windows=int(count[i]), score=score,
                           lag_ms=float(1000*delay) if status == "valid" else None,
                           reversal_tail=float(tail[i]) if enough else None))
    return result


def _median(values):
    defined = [x for x in values if x is not None]
    return float(np.median(defined)) if defined else None


def _summary(rows, prefix):
    return {prefix+"score": float(np.mean([r["score"] for r in rows])),
            prefix+"support_fraction": sum(r["status"] == "valid" for r in rows)/len(rows),
            prefix+"lag_ms": _median([r["lag_ms"] for r in rows])}


def _metrics(primary, lateral, dropout):
    return {**_summary(primary, ""), **_summary(lateral, "lateral_"),
            "dropout_min": min(dropout.values()), "dropout_max": max(dropout.values())}


def measure(epochs):
    """Measure one recording. Score is positive for posterior later.

    The continuous score keeps weak estimates. The separate lag and support
    summaries require a successful window-reversal screen. A failed power
    or lag-range check contributes zero to the all-epoch score.
    """
    x = np.asarray(epochs, dtype=float)
    if (x.ndim != 3 or not len(x) or x.shape[1:] != (len(SCALP), SAMPLES)
            or not np.isfinite(x).all()):
        raise ValueError("Expected complete finite epochs with shape (n, 19, 7680)")
    z, floor = _spectra(x)
    primary = _probe(z, floor, PLAN["primary"])
    lateral = _probe(z, floor, PLAN["lateral"])
    dropout = {c: float(np.mean([r["score"] for r in _probe(z, floor, PLAN["primary"], c)]))
               for c in PRIMARY}
    return {"version": VERSION, "n_epochs": len(x), "epochs": primary, "lateral_epochs": lateral,
            "dropout_scores": dropout, "metrics": _metrics(primary, lateral, dropout)}


def _validate(unit):
    if (unit["version"] != VERSION or set(unit["dropout_scores"]) != set(PRIMARY)
            or not all(-1 <= v <= 1 for v in unit["dropout_scores"].values())):
        raise ValueError("Unexpected propagation protocol or channel omission")
    for rows in (unit["epochs"], unit["lateral_epochs"]):
        if not rows or len(rows) != unit["n_epochs"]:
            raise ValueError("Missing propagation epoch")
        for i, row in enumerate(rows):
            valid = row["status"] == "valid"
            lag, score = row["lag_ms"], row["score"]
            if (row["epoch"] != i or row["status"] not in STATES or not -1 <= score <= 1
                    or (row["status"] not in ("valid","weak") and score != 0)
                    or (lag is not None) != valid
                    or (valid and not (PLAN["zero_samples"] < abs(lag)*FS/1000 < PLAN["boundary_samples"]
                                       and lag*score > 0))):
                raise ValueError("Inconsistent propagation result")
    if unit["metrics"] != _metrics(unit["epochs"], unit["lateral_epochs"], unit["dropout_scores"]):
        raise ValueError("Inconsistent propagation summary")


def aggregate(units):
    """Give each recording one vote, retaining undefined lag denominators.

    The intervals here resample individual recordings. For comparisons of
    matched conditions, resample their seed pairs together instead.
    """
    data = list(units)
    if not data:
        raise ValueError("Expected at least one recording")
    for unit in data:
        _validate(unit)
    n = len(data)
    idx = np.random.default_rng(PLAN["bootstrap_seed"]).integers(n, size=(PLAN["bootstrap_draws"], n))
    drop = {c: float(np.mean([d["dropout_scores"][c] for d in data])) for c in PRIMARY}
    metrics = dict(dropout_min=min(drop.values()), dropout_max=max(drop.values()))
    out = dict(version=VERSION, n_units=n, metrics=metrics, dropout_scores=drop)
    for prefix in ("", "lateral_"):
        scores = np.array([d["metrics"][prefix+"score"] for d in data])
        lags = [d["metrics"][prefix+"lag_ms"] for d in data]
        metrics[prefix+"score"] = float(scores.mean())
        metrics[prefix+"lag_ms"] = _median(lags)
        metrics[prefix+"support_fraction"] = float(np.mean([d["metrics"][prefix+"support_fraction"] for d in data]))
        out[prefix+"lag_units"] = sum(lag is not None for lag in lags)
        out[prefix+"counts"] = {s: sum(r["status"] == s for d in data for r in d[prefix+"epochs"])
                                for s in STATES}
        out[prefix+"score_interval"] = (np.percentile(scores[idx].mean(axis=1),
                                                     PLAN["bootstrap_percentiles"]).tolist() if n > 1 else None)
    return out
