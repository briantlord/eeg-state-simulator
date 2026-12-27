"""Evaluate the locked N3 fit against a new HMC roster, without reading raw data.

python -m prep.reference.n3_report
Use --archive to verify the archived comparison offline without writing to the project.
"""
from __future__ import annotations

import argparse
import math

import numpy as np

from .n3_fit import PLAN, OUT, SPECTRAL_PLAN, ROOT, read, write, sha, obs

ARCHIVE = ROOT / "docs/validation/0.14.0"
FIXTURES = ROOT / "prep/fixtures"
MODEL = ROOT / "data/models/n3_model_v4.json"
RESERVE = FIXTURES / "n3_reserve_v1.json"
ARMS = ("reference", "hmc-v3", "hmc-v4")
SCORES = ("spectral", "proxy", "detector", "joint")
DRAWS, SEED = 4000, 74741


def check(paired, reserve, plan):
    target = read(RESERVE)
    old = read(FIXTURES / "state_realism_protocol.json")
    if (reserve["protocol"] != target or reserve["protocol_sha256"] != sha(RESERVE)
            or reserve["selection_sha256"] != sha(FIXTURES / target["selection"])
            or [r["subject"] for r in reserve["subjects"]] != target["subjects"]
            or reserve["n_verified"] != len(set(target["subjects"]))
            or set(target["subjects"]) & set(old["development_subjects"] + old["heldout_subjects"])):
        raise ValueError("Invalid reserve membership")
    if (read(MODEL)["stage"] != "frozen"
            or any(r["frozen_model_sha256"] != sha(MODEL) or
                   r["wave_protocol_sha256"] != sha(obs.PLAN_PATH) for r in (paired, reserve))
            or paired["protocol_sha256"] != sha(PLAN) or paired["spectral_protocol_sha256"] != sha(SPECTRAL_PLAN)
            or paired["base_model_sha256"] != sha(ROOT / "data/models/spectral_model_v3.json")
            or paired["yasa_version"] != reserve["yasa_version"]):
        raise ValueError("Different model or scoring method")
    expected = {(s, g["seconds"], a) for g in plan["pairs"] for s in g["seeds"] for a in ARMS}
    jobs = [(r["seed"], r["duration_s"], r["arm"]) for r in paired["records"]]
    seeds = [s for g in plan["pairs"] for s in g["seeds"]]
    if (set(jobs) != expected or len(jobs) != len(expected)
            or len(seeds) != len(set(seeds))
            or set(plan["trainSeeds"]) & set(seeds)):
        raise ValueError("Invalid seed pairing")


def features(plan, spectral):
    return [*spectral["features"], *plan["proxyScales"], *plan["detectorScales"]]


def extract(rows, keys):
    matrix = []
    for row in rows:
        metrics = {**row["metrics"], **row["spectral"]["typical"]}
        matrix.append([metrics[k] for k in keys])
    data = np.asarray(matrix, dtype=float)
    if not len(data) or np.any(np.isinf(data)) or np.any(np.all(np.isnan(data), axis=0)):
        raise ValueError("Missing comparison measurements")
    return data


def scores(x, target, plan, spectral):
    """Use the same objective as fitting, over independent medians."""
    n = len(spectral["features"])
    if (np.any(x[..., :n] <= 0) or np.any(target[..., :n] <= 0)
            or not np.isfinite(target).all()):
        raise ValueError("Invalid target or power")
    power = np.average(np.abs(np.log(x[..., :n]/target[..., :n])), axis=-1, weights=spectral["weights"])
    delta = np.abs(x-target)
    bands = []
    for key in ("proxyScales", "detectorScales"):
        scale = list(plan[key].values())
        term = delta[..., n:n+len(scale)] / scale
        bands.append(np.mean(np.where(np.isnan(term), 1., term), axis=-1))
        n += len(scale)
    return np.stack([power, *bands, .35*power + .35*bands[0] + .30*bands[1]], axis=-1)


def compare(real, synthetic, plan, spectral, bootstrap=False):
    keys = features(plan, spectral)
    h = extract(real, keys)
    s = np.stack([extract(synthetic[a], keys) for a in ARMS])
    if not np.isfinite(h).all() or (bootstrap and not np.isfinite(s).all()):
        raise ValueError("Incomplete primary or human measurements")
    y = np.median(h, axis=0)
    x = np.nanmedian(s, axis=1)
    losses = scores(x, y, plan, spectral)
    result = {"n_people": len(h), "n_seeds": s.shape[1],
              "medians": {k: dict(zip(keys, v.tolist())) for k, v in zip(("human", *ARMS), [y, *x])},
              "scores": {a: dict(zip(SCORES, v.tolist())) for a, v in zip(ARMS, losses)}}
    if bootstrap:
        # The same participant resample is used as target for every arm.
        # The same seed resample preserves the model pairing within each draw.
        rng = np.random.default_rng(SEED)
        people = rng.integers(len(h), size=(DRAWS, len(h)))
        seeds = rng.integers(s.shape[1], size=(DRAWS, s.shape[1]))
        hb = np.median(h[people], axis=1)
        sb = np.median(s[:, seeds], axis=2)
        lb = scores(sb, hb, plan, spectral)
        intervals = {}
        for i, a in enumerate(ARMS[:-1]):
            ci = np.percentile(lb[-1] - lb[i], [2.5, 97.5], axis=0)
            intervals[a] = {k: {"change": float(losses[-1, j] - losses[i, j]), "ci95": ci[:, j].tolist()}
                            for j, k in enumerate(SCORES)}
        result["v4_minus"] = intervals
        result["unit_iqr"] = {k: dict(zip(keys, np.percentile(data, [25, 75], axis=0).T.tolist()))
                              for k, data in zip(("human", *ARMS), [h, *s])}
        result["v4_minus_human_ci95"] = dict(zip(keys, np.percentile(sb[-1] - hb, [2.5, 97.5], axis=0).T.tolist()))
        leave = np.stack([scores(x, np.median(np.delete(h, i, axis=0), axis=0), plan, spectral) for i in range(len(h))])
        result["leave_one_person_out"] = {
            a: {k: [float(col.min()), float(col.max())] for k, col in zip(SCORES, (leave[:, -1]-leave[:, i]).T)}
            for i, a in enumerate(ARMS[:-1])}
    return result


def report(folder):
    paired, reserve = (read(folder / name) for name in ("paired.json", "reserve.json"))
    plan, spectral = read(PLAN), read(SPECTRAL_PLAN)
    check(paired, reserve, plan)
    output = {
        "model_sha256": sha(MODEL), "primary": "qc/600",
        "method": "Within-person or seed medians, then equal unit weights. The 600 s screened comparison "
                  "includes percentile intervals resampling people and matched seeds independently, conditional "
                  "on the frozen recipe. Negative error changes favor v4. Sensitivities are descriptive.",
        "draws": DRAWS, "bootstrap_seed": SEED, "results": {},
    }
    for group in plan["pairs"]:
        seconds = group["seconds"]
        s = {arm: sorted([r for r in paired["records"] if r["arm"] == arm and r["duration_s"] == seconds],
                         key=lambda r: r["seed"]) for arm in ARMS}
        for mode in ("qc", "all"):
            units = [r for r in reserve["subjects"] if r[mode] is not None]
            strata = [None]
            if mode == "qc" and seconds == 600:
                strata += sorted({r["lowpass_hz"] for r in units})
            for lp in strata:
                rows = [u[mode] for u in units if lp is None or u["lowpass_hz"] == lp]
                name = f"{mode}/{seconds}" + (f"/lp{lp:g}" if lp is not None else "")
                result = compare(rows, s, plan, spectral, bootstrap=name == output["primary"])
                result["human_epochs"] = sum(r["metrics"]["n_epochs"] for r in rows)
                result["human_proxy_count"] = sum(round(r["metrics"]["proxy_pass"] * r["metrics"]["n_epochs"])
                                                  for r in rows)
                output["results"][name] = result
    return output


def same_measurements(a, b):
    """Allow roundoff across platforms, while requiring matching labels and structure."""
    if isinstance(a, dict):
        return isinstance(b, dict) and a.keys() == b.keys() and all(same_measurements(a[k], b[k]) for k in a)
    if isinstance(a, list):
        return isinstance(b, list) and len(a) == len(b) and all(same_measurements(x, y) for x, y in zip(a, b))
    if isinstance(a, float):
        return isinstance(b, float) and math.isclose(a, b, rel_tol=1e-12, abs_tol=1e-12)
    return type(a) is type(b) and a == b


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", action="store_true")
    args = parser.parse_args()
    data = report(ARCHIVE if args.archive else OUT)
    if args.archive:
        if not same_measurements(data, read(ARCHIVE / "comparison.json")):
            raise ValueError("Archived results differ")
        print("Verified archived N3 comparison")
    else:
        write(OUT / "comparison.json", data)


if __name__ == "__main__":
    main()
