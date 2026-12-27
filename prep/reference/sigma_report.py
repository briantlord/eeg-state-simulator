"""Replay Pooled v9 component contrasts from saved epoch powers.

python -m prep.reference.sigma_report
python -m prep.reference.sigma_report --archive
"""
from __future__ import annotations

import argparse
from itertools import combinations

import numpy as np

from ..measurements import _logic, digest
from ..research_replay import _compare
from . import sigma_power as power
from . import sigma_stats as stats
from . import sigma_evaluate as panel
from .repeat_nights import _rho
from .sigma_explorer import render
from .sigma_power import PARTS, TERMS
from .sigma_stats import CONDITIONS, GROUPS, summarize
from .spectral_fit import read, sha, write

PAGE = "Sigma-Comparison.html"
PLAN = panel.PLAN
BACKGROUND = {"gain", "residual"}
SPINDLES = {"fast", "slow"}
REMOVE = {
    "full": set(), "noSpindles": SPINDLES, "noFast": {"fast"}, "noSlow": {"slow"},
    "noOther": {"other"}, "noEvents": SPINDLES | {"other"}, "noGain": {"gain"},
    "gainOnly": set(PARTS) - {"gain"},
}


def group(term):
    fields = set(term.split(":"))
    if fields <= BACKGROUND:
        return "background"
    if fields <= SPINDLES:
        return "spindles"
    if fields == {"other"}:
        return "other"
    return "spindleCross" if fields & SPINDLES else "otherCross"


# Removing a voltage removes its auto power and every product that contains it.
# The cross-only contrast preserves even the product between fast and slow spindles.
MASKS = {k: [i for i, t in enumerate(TERMS) if not set(t.split(":")) & removed]
         for k, removed in REMOVE.items()}
MASKS["noSpindleCross"] = [i for i, t in enumerate(TERMS) if group(t) != "spindleCross"]
GROUP_TERMS = {k: [i for i, t in enumerate(TERMS) if group(t) == k] for k in GROUPS}


def _check_power(x):
    """The real part of the integrated cross-spectral matrix must be PSD."""
    if x.shape != (10, 2, len(TERMS)) or not np.isfinite(x).all():
        raise ValueError("Expected ten paired epochs of finite power terms")
    m = len(PARTS)
    gram = np.zeros((*x.shape[:-1], m, m))
    for i in range(m):
        gram[..., i, i] = x[..., i]
    for k, (i, j) in enumerate(combinations(range(m), 2), start=m):
        gram[..., i, j] = gram[..., j, i] = .5*x[..., k]
    if np.any(x[..., :m] < 0) or np.linalg.eigvalsh(gram).min() < -1e-9:
        raise ValueError("Inconsistent auto powers or cross terms")


def _weights(total, average):
    """Give tied values equal influence on either middle rank, per lead."""
    if average:
        return np.full_like(total, 1 / len(total), dtype=float)
    middle = np.sort(total, axis=0)[4:6]
    mask = total[:, None, :] == middle[None, :, :]
    return (mask / mask.sum(axis=0)).mean(axis=1)


def night(row, *, average=False):
    x = np.asarray(row["terms"], dtype=float)
    _check_power(x)
    conditions = {}
    for k in CONDITIONS:
        powers = x[..., MASKS[k]].sum(axis=-1)
        if np.min(powers) < -1e-9:
            raise ValueError("Negative reconstructed condition")
        aggregate = np.mean if average else np.median
        conditions[k] = aggregate(np.maximum(0, powers), axis=0).tolist()
    # Use one common set of weights only for the additive accounting.
    terms = np.sum(x * _weights(x.sum(axis=-1), average)[..., None], axis=0)
    components = {k: terms[:, indices].sum(axis=-1).tolist() for k, indices in GROUP_TERMS.items()}
    detail = {k: row[k] for k in ("participantSeed", "seed", "counts")}
    return dict(**detail, conditions=conditions, components=components), terms


def _term_shares(terms, rows):
    """Resolve signed contributions within the five broad source groups."""
    pairs = np.asarray(terms).reshape(-1, 2, 2, len(TERMS))
    full = np.array([r["conditions"]["full"] for r in rows]).reshape(-1, 2, 2)
    change = full[:, 1] - full[:, 0]
    total = (change**2).sum(axis=0)
    if (total == 0).any():
        raise ValueError("A constant night difference of zero has no allocation")
    shares = ((pairs[:, 1]-pairs[:, 0]) * change[..., None]).sum(axis=0) / total[:, None]
    if not np.allclose(shares.sum(axis=-1), 1, rtol=0, atol=1e-9):
        raise ValueError("Inconsistent paired contribution totals")
    return {k: shares[:, i].tolist() for i, k in enumerate(TERMS)}


def analyze(records, *, average=False):
    rows, terms = zip(*(night(row, average=average) for row in records), strict=True)
    summary = summarize(rows, seed=PLAN["bootstrapSeed"], draws=PLAN["draws"])
    summary["termShares"] = _term_shares(terms, rows)
    for key, indices in GROUP_TERMS.items():
        expected = np.sum([summary["termShares"][TERMS[i]] for i in indices], axis=0)
        observed = [v["estimate"] for v in summary["shares"][key]]
        if not np.allclose(expected, observed, rtol=0, atol=1e-9):
            raise ValueError("Grouped shares disagree with individual terms")
    return summary, list(rows)


def analysis_identity():
    """Bind term computation, weighting, masks and statistics separately from the presentation."""
    functions = (power._epochs, power._terms, power._welch, power.describe,
                 group, _weights, night, _term_shares, stats._arrays, stats._estimates,
                 stats._interval, stats.summarize)
    logic = {f.__name__: digest(_logic(f)) for f in functions}
    settings = dict(terms=TERMS, masks=MASKS, groups=GROUP_TERMS, width=power._WIDTH,
                    conditions=CONDITIONS, groupOrder=GROUPS, logic=logic)
    return dict(id=PLAN["id"], definitionSha256=digest(settings), logicSha256=logic)


def profile_diagnostics(nights):
    """Post hoc checks of influence and event counts, using every original pair."""
    def power_by_night(key):
        return np.array([r["conditions"][key] for r in nights]).reshape(-1, 2, 2)

    full = power_by_night("full")
    diff = full[:, 1] - full[:, 0]
    largest = int(np.argmax(abs(diff[:, 0])))
    associations = {}
    for kind in ("fast", "slow", "other"):
        counts = np.array([r["counts"][kind] for r in nights]).reshape(-1, 2)
        delta = np.diff(counts, axis=1).ravel()
        associations[kind] = []
        for power in diff.T:
            rho = _rho(np.column_stack((delta, power)))
            associations[kind].append(float(rho) if np.isfinite(rho) else None)

    def omitted(key):
        pairs = power_by_night(key)[:, :, 0]
        return _rho(np.stack([np.delete(pairs, i, axis=0) for i in range(len(pairs))]))

    base = omitted("full")
    ranges = {}
    for key in ("noSpindles", "noFast", "noSlow"):
        values = omitted(key) - base
        ranges[key] = [float(values.min()), float(values.max())]
    return dict(largestFrontalChange=nights[2*largest]["participantSeed"],
                eventCountChangeRho=associations, omittedProfileFrontalDeltaRho=ranges)


def report(folder):
    if tuple(PLAN["conditions"]) != CONDITIONS or tuple(PLAN["groups"]) != GROUPS:
        raise ValueError("Condition identities differ from locked plan")
    path = folder/"records.json"
    data = read(path)
    panel.validate(data)
    records = data["records"]
    summary, nights = analyze(records)
    mean, _ = analyze(records, average=True)
    checks = {k: max(r[k] for r in records) for k in ("maxError", "maxVoltageError", "maxPowerError")}
    totals = {k: sum(r["counts"][k] for r in records) for k in ("fast", "slow", "other")}
    return dict(schema="sigma-comparison-v1", recordsSha256=sha(path), modelSha256=data["modelSha256"],
                protocol=PLAN, measurement=data["measurement"], analysis=analysis_identity(),
                checks=checks, eventCounts=totals,
                summary=summary, meanSensitivity=mean, postHoc=profile_diagnostics(nights), nights=nights)


def replay(folder):
    result = report(folder)
    saved = read(folder/"comparison.json")
    _compare(result, saved, PLAN["id"])
    if render(saved, saved["nights"]) != (folder/PAGE).read_text("utf8"):
        raise ValueError("Archived viewer differs from the source measurements")
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", action="store_true")
    args = parser.parse_args()
    if args.archive:
        result = replay(panel.ARCHIVE)
        print("Verified saved power terms, all conditions, paired comparisons and viewer")
    else:
        result = report(panel.OUT)
        write(panel.OUT/"comparison.json", result)
        (panel.OUT/PAGE).write_text(render(result, result["nights"]), encoding="utf8", newline="\n")
    print("Largest reconstruction errors", result["checks"])
    for key, condition in result["summary"]["conditions"].items():
        print(key, "ranks", condition["rho"], "absolute changes", condition["change"])
