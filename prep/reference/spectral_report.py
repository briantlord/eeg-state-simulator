"""Compare paired synthetic sleep records with participant-level spectral estimates.

Run python -m prep.reference.spectral_report --human prep/out/phase2/development.json
    --synthetic prep/out/phase2/paired.json --out prep/out/phase2/development-report.json

This report never updates the fit or reads EEG recordings. It uses participant-level
and paired-seed resampling, keeping each record's full set of epochs together.
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import re

import numpy as np

from . import spectral_metrics as metrics
from . import spectral_cohort as cohort

FIXTURES = Path(__file__).resolve().parents[1] / "fixtures"
FIT_PATH = FIXTURES / "spectral_fit_v3.json"
MODEL_PATH = Path(__file__).resolve().parents[2] / "data/models/spectral_model_v3.json"
ARMS = ("reference", "hmc-v3")
BOOTSTRAP_DRAWS = 4000
BOOTSTRAP_SEED = 20261213
CORE = {"total_uv2", "mad_uv", "rms_uv", *(b + suffix for b in metrics.BANDS for suffix in ("_uv2", "_rel"))}
DIAGNOSTICS = {
    "bipolar_delta_rel", "bipolar_valid",
    *(f"{lead}_{band}_uv2" for lead in metrics.LEADS for band in ("total", *metrics.BANDS)),
    *(f"{band}_peak_{key}" for band in ("theta", "alpha", "sigma") for key in ("hz", "contrast_db")),
    *(f"{band}_step_{key}_db" for band in ("total", *metrics.BANDS) for key in ("abs", "p10", "p90")),
}


def _read(path):
    def reject(value):
        raise ValueError(f"Invalid JSON number {value}")

    data = path.read_bytes()
    return json.loads(data, parse_constant=reject), hashlib.sha256(data).hexdigest()


def _verify(human, synthetic, plan, fit_sha, model_sha):
    if synthetic["protocol_sha256"] != fit_sha or synthetic["model_sha256"] != model_sha:
        raise ValueError("Synthetic records require the current frozen protocol and model hashes")
    if human["protocol_sha256"] != cohort.v2.digest(cohort.PLAN_PATH) or human["protocol"] != cohort.PLAN:
        raise ValueError("Human acquisition protocol mismatch")
    if human["cohort"] == "holdout" or human.get("frozen_model_sha256") is not None:
        if human.get("frozen_model_sha256") != model_sha:
            raise ValueError("Human comparison does not match the frozen model")
    expected = cohort.reference_rows(human["cohort"])
    for field in ("subject", "signal_sha256", "scoring_sha256"):
        if [r[field] for r in human["subjects"]] != [r[field] for r in expected]:
            raise ValueError("Participant roster or recording hash mismatch")
    for person in human["subjects"]:
        if cohort._lowpass(person["prefilters"]) != person["lowpass_hz"]:
            raise ValueError("Inconsistent acquisition metadata")
        for state in plan["states"]:
            available = person["available"][state]
            entry = person["states"].get(state)
            if (entry is not None) != (available >= cohort.EPOCHS["minimum"]):
                raise ValueError("Participant stage eligibility mismatch")
            if entry is None:
                continue
            n = min(available, cohort.EPOCHS["night_bins"] * cohort.EPOCHS["per_bin"])
            keep = np.asarray(entry["qc"])
            if (entry["n_sampled"] != n or keep.dtype.kind != "b" or keep.shape != (n,)
                    or entry["n_qc"] != keep.sum()
                    or entry["qc_eligible"] != (keep.sum() >= plan["min_qc_epochs"])):
                raise ValueError("Invalid epoch count or QC selection")
            _check_features(entry["features"], n)


def _check_features(features, n):
    if not CORE.issubset(features):
        raise ValueError("Missing spectral powers or amplitude metrics")
    if any(not re.fullmatch(r"[a-z0-9_]+", k) for k in features):
        raise ValueError("Malformed feature key")
    for key, row in features.items():
        v = np.asarray(row)
        if v.shape != (n,) or v.dtype.kind not in "iuf" or not np.isfinite(v).all():
            raise ValueError("Invalid or incomplete feature vector")
        if key in CORE and key.endswith("_uv2") and np.any(v < 0):
            raise ValueError("Negative spectral power")


def _index(records, plan):
    durations = {plan["validation_seconds"]: plan["validation_seeds"],
                 **{d: plan["other_seeds"] for d in plan["other_durations_seconds"]}}
    expected = {(state, seconds, arm, seed) for state in plan["states"]
                for seconds, seeds in durations.items() for arm in ARMS for seed in seeds}
    index = {}
    for row in records:
        key = row["state"], row["duration_s"], row["arm"], row["seed"]
        if (type(row["seed"]) is not int or type(row["duration_s"]) is not int
                or key not in expected or key in index):
            raise ValueError("Unexpected or duplicate validation record")
        _check_features(row["features"], row["duration_s"] // cohort.EPOCHS["duration_s"])
        index[key] = row["features"]
    if set(index) != expected:
        raise ValueError("Missing validation pairs")
    return index


def _matrix(groups, plan):
    a = np.array([[np.median(row[name]) for name in plan["features"]] for row in groups])
    if np.any(a <= 0) or not np.isfinite(a).all():
        raise ValueError("The fitted power medians must be finite and positive")
    return a


def _loss(model, target, weights):
    return np.average(np.abs(np.log(model) - np.log(target)), weights=weights, axis=-1)


def _pair(model, target, weights):
    a, b = _loss(model, target, weights)
    return {ARMS[0]: float(a), ARMS[1]: float(b), "delta": float(b - a)}


def _paired(targets, models, weights, participants, seeds, rng):
    """Resample intact people and paired model seeds, conditional on a fixed recipe."""
    y = np.median(targets, axis=0)
    x = np.median(models, axis=1)
    people = {}
    for i, (name, row) in enumerate(zip(participants, targets)):
        rest = np.delete(targets, i, axis=0)
        loo = float(_loss(np.median(rest, axis=0), row, weights)) if len(rest) else None
        people[name] = {**_pair(x, row, weights), "real_vs_real": loo}
    by_seed = {str(seed): _pair(models[:, i], y, weights) for i, seed in enumerate(seeds)}
    hidx = rng.integers(len(targets), size=(BOOTSTRAP_DRAWS, len(targets)))
    sidx = rng.integers(len(seeds), size=(BOOTSTRAP_DRAWS, len(seeds)))
    yh = np.median(targets[hidx], axis=1)
    xs = np.median(models[:, sidx], axis=2)

    def interval(a, b):
        old, new = _loss(a, b, weights)
        return np.quantile(new - old, [0.025, 0.975]).tolist()

    return {
        "per_person": people, "per_seed": by_seed,
        "real_vs_real_median": (float(np.median([r["real_vs_real"] for r in people.values()]))
                                if len(people) > 1 else None),
        "bootstrap95": {
            "participants": interval(x[:, None], yh) if len(people) > 1 else None,
            "seeds": interval(xs, y) if len(seeds) > 1 else None,
            "joint": interval(xs, yh) if min(len(people), len(seeds)) > 1 else None,
        },
    }


def _summary(groups, full=True):
    result = metrics.summarize(groups)
    for k in ("p10", "typical", "p90"):
        if not full and k != "typical":
            del result[k]
            continue
        keep = CORE | DIAGNOSTICS if full and k == "typical" else CORE
        result[k] = {key: v for key, v in result[k].items() if key in keep}
    return result


def _state(persons, index, state, plan, rng):
    weights = np.asarray(plan["weights"], dtype=float)
    seeds = plan["validation_seeds"]

    def synthetic(seconds, selected, full):
        groups = [[index[state, seconds, arm, seed] for seed in selected] for arm in ARMS]
        return ({arm: _summary(g, full) for arm, g in zip(ARMS, groups)},
                np.stack([_matrix(g, plan) for g in groups]))

    primary, models = synthetic(plan["validation_seconds"], seeds, True)
    x = np.median(models, axis=1)
    result = {"synthetic": primary, "durations": {}}
    targets = {}
    for subset in ("qc", "all"):
        groups, names, filters = [], [], []
        for person in persons:
            entry = person["states"].get(state)
            if not entry or (subset == "qc" and not entry["qc_eligible"]):
                continue
            mask = np.asarray(entry["qc"]) if subset == "qc" else slice(None)
            groups.append({k: np.asarray(v)[mask] for k, v in entry["features"].items()})
            names.append(person["subject"])
            filters.append(person["prefilters"][cohort.SIGNALS["eeg"][0]])
        if not groups:
            result[subset] = {"n_groups": 0, "n_epochs": 0, "loss": None, "reason": "No eligible participants"}
            continue
        y = _matrix(groups, plan)
        targets[subset] = np.median(y, axis=0)
        strata = {}
        for key in sorted(set(filters)):
            select = np.array(filters) == key
            subset_rows = [g for g, keep in zip(groups, select) if keep]
            strata[key] = {**_summary(subset_rows, full=False),
                           "loss": _pair(x, np.median(y[select], axis=0), weights)}
        result[subset] = {**_summary(groups), "loss": _pair(x, targets[subset], weights),
                          "by_filter": strata, "paired": _paired(y, models, weights, names, seeds, rng)}
    for seconds in plan["other_durations_seconds"]:
        extra, short_models = synthetic(seconds, plan["other_seeds"], False)
        loss = {key: _pair(np.median(short_models, axis=1), target, weights) for key, target in targets.items()}
        result["durations"][str(seconds)] = {"synthetic": extra, "loss": loss}
    return result


def report(human_path, synthetic_path):
    human, human_sha = _read(human_path)
    synthetic, synthetic_sha = _read(synthetic_path)
    plan, fit_sha = _read(FIT_PATH)
    model, model_sha = _read(MODEL_PATH)
    if model["id"] != ARMS[1] or set(model["states"]) != set(plan["states"]):
        raise ValueError("Incomplete fitted sleep model")
    if (model["protocol_sha256"] != fit_sha or
            model["selection_sha256"] != human["protocol_sha256"]):
        raise ValueError("Fitted sleep model and evaluation protocols differ")
    _verify(human, synthetic, plan, fit_sha, model_sha)
    index = _index(synthetic["records"], plan)
    rng = np.random.default_rng(BOOTSTRAP_SEED)
    return {
        "version": "spectral-report-v3", "cohort": human["cohort"], "metrics": metrics.VERSION,
        "human_sha256": human_sha, "synthetic_sha256": synthetic_sha,
        "cohort_protocol_sha256": human["protocol_sha256"], "protocol_sha256": fit_sha, "model_sha256": model_sha,
        "features": plan["features"], "weights": plan["weights"],
        "validation_seconds": plan["validation_seconds"], "validation_seeds": plan["validation_seeds"],
        "other_seeds": plan["other_seeds"],
        "estimand": "Weighted mean absolute natural-log power ratio of median group medians. "
                    "No selection penalty. Negative delta favors hmc-v3. QC was the fitting target. "
                    "All sampled epochs are evaluated separately. Each participant or seed has equal weight.",
        "summaries": "P10 and P90 are medians of within-person or within-seed percentiles. Pooled "
                     "fractions are medians of ratios of summed powers. Per-person losses use arm medians, "
                     "per-seed losses use the human median. Real versus real compares each participant "
                     "with the median of the other participants.",
        "bootstrap": {"draws": BOOTSTRAP_DRAWS, "seed": BOOTSTRAP_SEED,
                      "scope": "State-specific percentile intervals for delta. Intact participants and paired "
                               "seeds resampled independently, together or one axis at a time. Conditional on "
                               "the fixed recipe. Intervals omit fitting uncertainty. Small groups limit precision. "
                               "Sensitivity durations use different seeds from the primary comparison."},
        "scope": "Descriptive evaluation only. The five reserved nights were evaluated previously. "
                 "No threshold for physiological equivalence.",
        "states": {s: _state(human["subjects"], index, s, plan, rng) for s in plan["states"]},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--human", type=Path, required=True)
    parser.add_argument("--synthetic", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    args = parser.parse_args()
    if args.out.resolve() in {p.resolve() for p in (args.human, args.synthetic, FIT_PATH, MODEL_PATH)}:
        parser.error("The output must differ from the inputs")
    text = json.dumps(report(args.human, args.synthetic), allow_nan=False, indent=2)
    args.out.parent.mkdir(parents=True, exist_ok=True)
    args.out.write_text(text + "\n", encoding="utf8")


if __name__ == "__main__":
    main()
