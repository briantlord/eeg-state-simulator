"""Paired N3 sigma contrasts and a signed allocation of squared night changes."""
from __future__ import annotations

import numpy as np

from .pooled_stats import _interval, _nullable, _number, _seed
from .repeat_nights import _rho

CONDITIONS = ("full", "noSpindles", "noFast", "noSlow", "noOther", "noEvents",
              "noGain", "noSpindleCross", "gainOnly")
GROUPS = ("background", "spindles", "other", "spindleCross", "otherCross")


def _columns(values, keys):
    if not isinstance(values, dict) or values.keys() != set(keys):
        raise ValueError("Incomplete condition or component set")
    pairs = [values[k] for k in keys]
    if not all(isinstance(pair, (tuple, list)) and len(pair) == 2
               and all(_number(x) for x in pair) for pair in pairs):
        raise ValueError("Expected finite frontal and posterior values")
    return np.asarray(pairs, dtype=float)


def _arrays(rows):
    """Return profiles × ordered nights × conditions (or components) × leads."""
    profiles, seeds = {}, set()
    for row in rows:
        if not isinstance(row, dict) or not all(_seed(row.get(k)) for k in ("participantSeed", "seed")):
            raise ValueError("Invalid participant or recording seed")
        if row["seed"] in seeds:
            raise ValueError("Repeated recording seed")
        seeds.add(row["seed"])
        counts = row.get("counts")
        if (not isinstance(counts, dict) or counts.keys() != {"fast", "slow", "other"}
                or any(type(n) is not int or n < 0 for n in counts.values())):
            raise ValueError("Invalid event counts")
        power = _columns(row.get("conditions"), CONDITIONS)
        components = _columns(row.get("components"), GROUPS)
        if np.any(power < 0):
            raise ValueError("Negative condition power")
        if not np.allclose(components.sum(axis=0), power[0], atol=1e-9, rtol=0):
            raise ValueError("Signed components must reconstruct both full night powers")
        profiles.setdefault(row["participantSeed"], {})[row["seed"]] = (power, components)
    if profiles.keys() & seeds or len(profiles) < 2 or any(len(p) != 2 for p in profiles.values()):
        raise ValueError("Expected two nights per profile, at least two profiles and disjoint seeds")
    ordered = [profiles[p][s] for p in sorted(profiles) for s in sorted(profiles[p])]
    return tuple(np.stack(x).reshape(len(profiles), 2, -1, 2) for x in zip(*ordered))


def _estimates(power, components):
    # A leading bootstrap dimension is optional. The final axes are
    # participant, night, condition/component and lead, in that order.
    rho = _rho(np.moveaxis(power, (-4, -3), (-2, -1)))
    step = power[..., 1, :, :] - power[..., 0, :, :]
    change = np.median(abs(step), axis=-3)
    full = step[..., :1, :]
    part = components[..., 1, :, :] - components[..., 0, :, :]
    num = (part * full).sum(axis=-3)
    den = (full * full).sum(axis=-3)
    shares = np.divide(num, den, out=np.full_like(num, np.nan), where=den > 0)
    return rho, change, shares


def summarize(rows, *, seed, draws):
    """Resample whole people, retaining both nights and every condition together.

    Changes are median absolute differences. Both contrasts subtract full EEG
    in each resample. Shares project each signed component change onto the
    full change, so they can be negative or larger than one. They sum to one
    when the total squared change is positive. They do not partition ranks.
    """
    if not _seed(seed) or type(draws) is not int or draws < 1:
        raise ValueError("Invalid bootstrap seed or count")
    power, parts = _arrays(rows)
    n = len(power)
    q1, level, q3 = np.percentile(power.mean(axis=1), [25, 50, 75], axis=0)
    rho, change, shares = _estimates(power, parts)
    rng = np.random.default_rng(seed)
    boot_rho = np.empty((draws, *rho.shape))
    boot_change = np.empty_like(boot_rho)
    boot_shares = np.empty((draws, *shares.shape))
    for start in range(0, draws, 128):
        block = slice(start, min(start + 128, draws))
        idx = rng.integers(n, size=(block.stop - start, n))
        boot_rho[block], boot_change[block], boot_shares[block] = _estimates(power[idx], parts[idx])
    conditions = {}
    for i, name in enumerate(CONDITIONS):
        conditions[name] = dict(
            level=level[i].tolist(), spread=(q3[i]-q1[i]).tolist(), change=change[i].tolist(),
            rho=_nullable(rho[i]),
            deltaRho=_interval(rho[i]-rho[0], boot_rho[:, i]-boot_rho[:, 0]),
            deltaChange=_interval(change[i]-change[0], boot_change[:, i]-boot_change[:, 0]))
    return dict(conditions=conditions, profiles=n, seed=seed, draws=draws,
                shares={k: _interval(shares[i], boot_shares[:, i]) for i, k in enumerate(GROUPS)})
