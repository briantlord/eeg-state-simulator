"""Fit a research-only, partially pooled N3 sigma model on development data.

python -m prep.reference.pooled_fit --verify --workers 6
The candidate and its diagnostics go to prep/out until separately frozen.
"""
from __future__ import annotations

import argparse
from itertools import product
import math
from pathlib import Path
import tempfile

import numpy as np

from ..measurements import digest, repeat_identity
from . import individual_fit as v8
from .spectral_fit import ROOT, read, sha, write

PLAN_PATH = v8.FIX / "pooled_fit_v9.json"
PLAN = read(PLAN_PATH)
BASIS = v8.ARCHIVE / "basis.json"
MODEL = v8.FIX / "pooled_model_v9.json"
OUT = ROOT / "prep/out/phase12"
ARCHIVE = ROOT / "docs/validation/pooled-v9"


def inputs():
    v8.lock(PLAN["baseModelSha256"])
    if sha(BASIS) != PLAN["basisSha256"] or sha(v8.DEV) != PLAN["developmentSha256"]:
        raise ValueError("Unexpected development inputs")
    return {**v8.inputs(), **{p.name: sha(p) for p in
            (PLAN_PATH, v8.MODEL, v8.JOINT_PATH, BASIS)},
            "measurement": repeat_identity()["definitionSha256"]}


def latent_correlation(recipe):
    """Correlation of programmed log gains for independent, equal-variance draws."""
    s, f, p = (recipe[k] for k in ("sharedSpread", "frontalSpread", "posteriorSpread"))
    return (s*s - f*p) / (math.hypot(s, f) * math.hypot(s, p))


def grid():
    config = PLAN["grid"]
    base = read(v8.MODEL)["recipe"]
    for front, back, shared, weight in product(config["offsets"], config["offsets"],
                                              config["shared"], config["contrastRetained"]):
        if abs(front-back) > config["maxOffsetGap"] + 1e-12:
            continue
        recipe = dict(frontalOffset=front, posteriorOffset=back, sharedSpread=shared,
                      frontalSpread=round(base["frontalSpread"]*weight, 8),
                      posteriorSpread=round(base["posteriorSpread"]*weight, 8))
        if latent_correlation(recipe) >= config["minimumLatentCorrelation"]:
            yield recipe


def estimates(pairs):
    return {**{k: v.tolist() for k, v in v8.stats(pairs).items()},
            "correlation": float(v8.correlation(pairs))}


def select():
    """No confirmation files or evaluation jobs enter the fitting objective."""
    pins = inputs()
    human = v8.development()
    training = read(BASIS)
    if training["inputs"] != v8.inputs() or human.shape != (13, 2, 3):
        raise ValueError("Wrong training panel or human development cohort")
    candidates = list(grid())
    # The equal-gain representation of v7 is equivalent for bipolar endpoints
    # only. Direct evaluation uses the named v7 generator for its actual bytes.
    v7 = dict(v8.ZERO, sharedSpread=read(v8.v7.MODEL)["recipe"]["sigmaSpread"])
    old = [v7, read(v8.MODEL)["recipe"]]
    base = v8.predict(old, training["records"])
    predicted = v8.predict(candidates, training["records"])
    plan = PLAN["selection"]
    targets = [np.delete(human, i, axis=0) for i in range(len(human))]
    reference = [(v8.stats(t), v8.correlation(t)) for t in targets]
    blocks = np.split(np.arange(predicted.shape[1]), plan["blocks"])
    panels = [predicted] + [np.delete(predicted, b, axis=1) for b in blocks]
    stats = [v8.stats(panel) for panel in panels]
    associations = np.array([v8.correlation(panel) for panel in panels])
    full = stats[0]
    target = v8.stats(human)["location"][:2]
    guards = {
        "frontal": full["ranks"][:, 0] >= plan["minimumFrontalRank"],
        "posterior": full["ranks"][:, 1] >= plan["minimumPosteriorRank"],
        "correlation": associations[0] >= plan["minimumRegionalCorrelation"],
        "contrast": full["between"][:, 2] >= plan["minimumRatioIqrDb"],
        "blockFrontal": np.min([x["ranks"][:, 0] for x in stats[1:]], axis=0)
                        >= plan["minimumBlockFrontalRank"],
        "blockCorrelation": associations[1:].min(axis=0) >= plan["minimumBlockRegionalCorrelation"],
        "levels": (abs(full["location"][:, :2]-target) <
                   abs(v8.stats(base[0])["location"][:2]-target)).all(axis=1),
    }
    allowed = np.logical_and.reduce(list(guards.values()))
    if not allowed.any():
        raise ValueError("No pooled recipe met the development constraints")
    penalty = v8.PLAN["offsetPenalty"] * np.array([
        r["frontalOffset"]**2 + r["posteriorOffset"]**2 for r in candidates])
    costs = []
    for target_stats, target_corr in reference:
        panel_costs = []
        for sim, corr in zip(stats, associations, strict=True):
            terms = v8.losses(target_stats, sim)
            loss = sum(w*terms[k] for k, w in v8.PLAN["weights"].items())
            panel_costs.append(loss + v8.JOINT["correlationWeight"]*abs(corr-target_corr) + penalty)
        costs.append(np.mean(panel_costs, axis=0))
    cost = np.mean(costs, axis=0)
    if not np.isfinite(cost).all():
        raise ValueError("Undefined training cost")
    order = np.flatnonzero(allowed)
    order = order[np.argsort(cost[order], kind="stable")]
    best = int(order[0])
    recipe = candidates[best]
    model = dict(id="pooled-v9", stage="frozen", recipe=recipe, inputs=pins)
    report = dict(
        protocol=PLAN, model=model, candidates=len(candidates), eligible=len(order),
        passingEach={k: int(v.sum()) for k, v in guards.items()},
        top=[dict(index=int(i), recipe=candidates[i], cost=float(cost[i])) for i in order[:5]],
        selected=best, latentLogGainCorrelation=latent_correlation(recipe),
        leaveOneOutSelections=[int(np.argmin(np.where(allowed, c, np.inf))) for c in costs],
        development=estimates(human), humanLeaveOneOut=[estimates(t) for t in targets],
        training={arm: estimates(x) for arm, x in zip(PLAN["evaluation"]["arms"][:3],
                                                       [*base, predicted[best]], strict=True)},
        omittedBlocks=[estimates(x[best]) for x in panels[1:]],
    )
    return report, predicted[best].reshape(-1, 3)


def verify_direct(recipe, predicted, workers):
    """Compare every selected training endpoint with a fresh waveform calculation."""
    jobs = v8.jobs("verify")

    def compare(meta, data):
        job = meta["participantSeed"], meta["seed"]
        actual = v8.repeat.synthetic(data[0], v8.LEADS)
        error = np.max(abs(predicted[jobs.index(job)] - [actual[k] for k in v8.KEYS]))
        if not np.isfinite(error) or error > 1e-8:
            raise ValueError(f"Direct check failed for {job}")
        return dict(participantSeed=job[0], seed=job[1], maxError=float(error),
                    signalSha256=meta["hashes"][0], resultSha256=digest(actual))

    with tempfile.TemporaryDirectory() as temp:
        return v8.panel(Path(temp), [dict(recipe=recipe)], "verify", workers, compare)


def lock(expected):
    model = read(MODEL)
    if (sha(MODEL) != expected or model["id"] != "pooled-v9" or model["stage"] != "frozen"
            or model["inputs"] != inputs() or model["recipe"] not in grid()):
        raise ValueError("Pooled model, protocol or development inputs changed")
    return model


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--verify", action="store_true", help="regenerate all 96 training nights")
    parser.add_argument("--workers", type=int, choices=range(1, 9), default=1)
    args = parser.parse_args()
    report, expected = select()
    print("Development selection", report["top"][0], flush=True)
    if args.verify:
        report["checks"] = verify_direct(report["model"]["recipe"], expected, args.workers)
    if inputs() != report["model"]["inputs"]:
        raise ValueError("Development inputs changed while fitting")
    write(OUT/"fit.json", report)
    write(OUT/"candidate.json", report["model"])
    print(sha(OUT/"candidate.json"))
