"""Paired simulation summaries for the partially pooled N3 experiment.

Each row contains all four conditions for one recording seed. All uncertainty
intervals resample the same profiles across conditions, keeping both nights.
They quantify simulation sampling variation for a fixed model and protocol.
"""
from __future__ import annotations

import math

import numpy as np

from . import individual_fit as fit
from . import repeat_nights as repeat

ARMS = ("adaptive-v7", "individual-v8", "pooled-v9", "common-only")
TARGET = "pooled-v9"
KEYS = ("frontal_sigma_uv2", "posterior_sigma_uv2", "sigma_ap_db")
DELTA = ("frontal_delta_uv2", "posterior_delta_uv2")
GAINS = ("frontalGain", "posteriorGain")


def _seed(value):
    return type(value) is int and 0 <= value < 2**32


def _number(value):
    try:
        return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)
    except OverflowError:
        return False


def _pairs(rows):
    profiles = {}
    seeds = set()
    for row in rows:
        if not isinstance(row, dict) or not all(_seed(row.get(k)) for k in ("participantSeed", "seed")):
            raise ValueError("Invalid participant or recording seed")
        if row["seed"] in seeds:
            raise ValueError("Repeated recording seed")
        seeds.add(row["seed"])
        arms = row.get("arms")
        if not isinstance(arms, dict) or set(arms) != set(ARMS):
            raise ValueError("Expected all four matched conditions per recording")
        for arm, record in arms.items():
            if not isinstance(record, dict) or not all(
                    _number(record.get(k)) and record[k] > 0 for k in GAINS):
                raise ValueError(f"Missing or invalid {arm} gains")
            metrics = record.get("metrics")
            if (not isinstance(metrics, dict) or set(metrics) != set(repeat.KEYS)
                    or not all(_number(v) and (not k.endswith("_uv2") or v > 0)
                               for k, v in metrics.items())):
                raise ValueError(f"Missing or invalid {arm} repeat-nights-v1 measurements")
        profiles.setdefault(row["participantSeed"], []).append(row)
    if set(profiles) & seeds:
        raise ValueError("Profile and recording seeds must be disjoint")
    if len(profiles) < 2 or any(len(pair) != 2 for pair in profiles.values()):
        raise ValueError("Expected two nights per profile and at least two profiles")
    return [[r["arms"] for r in sorted(profiles[p], key=lambda r: r["seed"])]
            for p in sorted(profiles)]


def _estimates(powers):
    out = fit.stats(powers)
    # Subtracting the mean of identical floating-point values can leave a
    # nonzero residual for all-identical resamples. Their r is undefined.
    constant = (np.ptp(np.log(powers[..., :2]).mean(axis=-2), axis=-2) == 0).any(axis=-1)
    out["correlation"] = np.where(constant, np.nan, fit.correlation(powers))
    return out


def _gain_power(gains, powers):
    """Regional Pearson r of log gain with the mean of the two log powers."""
    if not np.array_equal(gains[:, 0], gains[:, 1]):
        raise ValueError("Participant gains changed between nights")
    x = np.log(gains[:, 0])
    y = np.log(powers[..., :2]).mean(axis=1)
    return [float(np.corrcoef(a, b)[0, 1]) if np.ptp(a) and np.ptp(b) else None
            for a, b in zip(x.T, y.T, strict=True)]


def _nullable(value):
    if np.ndim(value):
        return [_nullable(v) for v in value]
    return float(value) if np.isfinite(value) else None


def _interval(estimate, draws):
    if np.ndim(estimate):
        return [_interval(v, d) for v, d in zip(estimate, draws.T, strict=True)]
    finite = draws[np.isfinite(draws)]
    bounds = np.percentile(finite, [2.5, 97.5]).tolist() if len(finite) else None
    return {"estimate": _nullable(estimate), "interval": bounds, "valid": len(finite)}


def _bootstrap(powers, indices):
    # Bound temporary storage for rank sorting across all resampled profiles.
    blocks = [_estimates(powers[indices[i:i + 256]]) for i in range(0, len(indices), 256)]
    return {k: np.concatenate([b[k] for b in blocks]) for k in blocks[0]}


def summarize(rows, *, seed, draws):
    """Compare v9 minus each alternative with paired percentile 95% intervals.

    location, between, within and ranks use the established v8 endpoints in
    KEYS order. delta is the median across profiles of two-night mean power
    for frontal and posterior leads. Undefined correlations serialize as null.
    """
    if not _seed(seed) or type(draws) is not int or draws < 1:
        raise ValueError("Expected an unsigned 32-bit seed and a positive number of draws")
    pairs = _pairs(rows)
    n = len(pairs)
    indices = np.random.default_rng(seed).integers(n, size=(draws, n))
    points, boot, arms = {}, {}, {}
    for arm in ARMS:
        values = np.array([[[night[arm]["metrics"][k] for k in (*KEYS, *DELTA)]
                            for night in pair] for pair in pairs], dtype=float)
        gains = np.array([[[night[arm][k] for k in GAINS] for night in pair]
                          for pair in pairs], dtype=float)
        powers = values[..., :3]
        points[arm] = _estimates(powers)
        arms[arm] = {k: _nullable(v) for k, v in points[arm].items()}
        arms[arm]["delta"] = np.median(values[..., 3:].mean(axis=1), axis=0).tolist()
        arms[arm]["gainPower"] = _gain_power(gains, powers)
        boot[arm] = _bootstrap(powers, indices)

    differences = {
        arm: {k: _interval(points[TARGET][k] - points[arm][k], boot[TARGET][k] - boot[arm][k])
              for k in points[TARGET]}
        for arm in ARMS if arm != TARGET
    }
    return {"profiles": n, "seed": seed, "draws": draws, "keys": list(KEYS), "arms": arms,
            "differences": differences}
