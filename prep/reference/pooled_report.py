"""Recompute the Phase 12 selection and paired comparisons from numerical records.

python -m prep.reference.pooled_report
python -m prep.reference.pooled_report --archive
"""
from __future__ import annotations

import argparse
import re

import numpy as np
from scipy.stats import rankdata

from ..research_replay import _compare
from . import pooled_fit as fit
from . import pooled_evaluate as panel
from .pooled_explorer import render
from .pooled_stats import summarize
from .spectral_fit import read, sha, write

PAGE = "Pooled-Comparison.html"


def screens(summary):
    """Apply the original development protocol's separate simulation checks."""
    rules = panel.PLAN
    arms = summary["arms"]
    v7, v8, v9, common = (arms[k] for k in panel.ARMS)
    diff = summary["differences"]["individual-v8"]

    def positive(change):
        return (change["valid"] == rules["draws"] and change["interval"] is not None
                and change["interval"][0] > 0)

    def at_least(value, key):
        return value is not None and value >= rules[key]

    return {
        "frontalRank": at_least(v9["ranks"][0], "minimumFrontalRank"),
        "posteriorRank": at_least(v9["ranks"][1], "minimumPosteriorRank"),
        "regionalCorrelation": at_least(v9["correlation"], "minimumRegionalCorrelation"),
        "frontalRankIncreasedVsV8": positive(diff["ranks"][0]),
        "regionalCorrelationIncreasedVsV8": positive(diff["correlation"]),
        "bothLevelsBelowV7": all(v9["location"][k] < v7["location"][k] for k in (0, 1)),
        "ratioIqrAboveCommonOnly": v9["between"][2] > common["between"][2],
        "deltaPreservedVsV8": all(abs(v9["delta"][k]/v8["delta"][k] - 1)
                                   <= rules["maximumDeltaRelativeShift"] for k in (0, 1)),
    }


def verify_selection(training, model):
    selection, _ = fit.select()
    _compare({k: v for k, v in training.items() if k != "checks"}, selection, "training")
    if selection["model"] != model:
        raise ValueError("Selected and frozen recipes differ")
    for check, job in zip(training["checks"], fit.v8.jobs("verify"), strict=True):
        if ((check["participantSeed"], check["seed"]) != job
                or not 0 <= check["maxError"] <= 1e-8
                or not all(re.fullmatch("[0-9a-f]{64}", check[k])
                           for k in ("signalSha256", "resultSha256"))):
            raise ValueError("Invalid direct training comparison")


def frontal_sensitivity(rows):
    """Post hoc influence diagnostic. No observations are dropped from the results."""
    # validate() enforces the locked participant and night order.
    power = np.array([row["arms"]["pooled-v9"]["metrics"]["frontal_sigma_uv2"]
                      for row in rows]).reshape(-1, 2)
    ranks = rankdata(power, axis=0)
    shift = np.abs(ranks[:, 1] - ranks[:, 0])
    biggest = int(shift.argmax())
    rho = fit.v8.repeat._rho(np.stack([np.delete(power, i, axis=0) for i in range(len(power))]))
    return dict(largestRankChange=dict(participantSeed=rows[2*biggest]["participantSeed"],
                                      ranks=ranks[biggest].tolist(), power=power[biggest].tolist()),
                omissionRange=[float(rho.min()), float(rho.max())],
                atOrAboveTarget=int((rho >= panel.PLAN["minimumFrontalRank"]).sum()))


def report(folder):
    data = read(folder/"records.json")
    model = panel.validate(data, sha(fit.MODEL))
    verify_selection(read(folder/"fit.json"), model)
    rows = data["records"]
    summary = summarize(rows, seed=panel.PLAN["bootstrapSeed"], draws=panel.PLAN["draws"])
    results = dict(schema="pooled-comparison-v1", model=model, modelSha256=data["modelSha256"],
                   measurement=data["measurement"], summary=summary, checks=screens(summary),
                   postHocFrontalSensitivity=frontal_sensitivity(rows),
                   inputs={name: sha(folder/name) for name in ("fit.json", "records.json")})
    return results, rows


def replay(folder):
    computed, rows = report(folder)
    saved = read(folder/"comparison.json")
    _compare(computed, saved, "pooled-v9")
    if render(saved, rows) != (folder/PAGE).read_text("utf8"):
        raise ValueError("Archived viewer differs from the archived numbers or rendering code")
    return computed


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", action="store_true")
    args = parser.parse_args()
    if args.archive:
        result = replay(fit.ARCHIVE)
        print("Verified archived selection, matched measurements, statistics and viewer")
    else:
        result, records = report(fit.OUT)
        write(fit.OUT/"comparison.json", result)
        (fit.OUT/PAGE).write_text(render(result, records), encoding="utf8", newline="\n")
    for key, passed in result["checks"].items():
        print(key, "PASS" if passed else "MISS")
