"""Matched regional N3 prototypes and crossed participant / realization repeats.

    python -m prep.reference.regional_evaluate --model-sha256 HASH --workers 5

Only synthetic data pass through this command. Each run uses the release exporter,
then the same detectors and montages as the human comparison.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
from itertools import combinations, product
import json
from pathlib import Path
import tempfile

import numpy as np
from scipy.stats import rankdata

from ..epochio import generate
from . import n3_evaluate as v4
from . import n3_observed as obs
from . import regional_human as spatial
from . import spectral_metrics as metrics
from .spectral_fit import ROOT, read, sha
from .t1m1_state_realism import DERIVATIONS, preprocess

PLAN = ROOT / "prep/fixtures/regional_fit_v5.json"
MODEL = ROOT / "prep/fixtures/regional_model_v5.json"
OUT = ROOT / "prep/out/phase4/paired.json"
REGIONAL = "regional-v5"
ARMS = (*v4.ARMS, REGIONAL)
EPOCH = obs.PLAN["epoch_s"]


def _identity(model_sha256):
    hashes = {p.name: sha(p) for p in (PLAN, MODEL, v4.MODEL, v4.BASE, v4.CALIBRATION,
                                       v4.SPECTRAL_PLAN, obs.PLAN_PATH)}
    model = read(MODEL)
    if (hashes[MODEL.name] != model_sha256 or model.get("id") != REGIONAL
            or model.get("stage") != "frozen" or not model.get("recipe")):
        raise ValueError("Expected a frozen regional-v5 model with the specified SHA-256")
    if model["inputs"].get(PLAN.name) != hashes[PLAN.name]:
        raise ValueError("Model and evaluation protocols differ")
    v4._identity(hashes[v4.MODEL.name])
    return hashes, spatial.identity()


def _jobs(plan):
    seconds = plan["evalSeconds"]
    if type(seconds) is not int or seconds <= 0 or seconds % EPOCH:
        raise ValueError("Expected complete 30 s prototype and repeat epochs")
    seen = set()
    for name in ("trainSeeds", "evalSeeds", "participantSeeds", "repeatSeeds"):
        seeds = plan[name]
        if len(seeds) < (2 if name in {"participantSeeds", "repeatSeeds"} else 1):
            raise ValueError(f"Incomplete seed group {name}")
        for seed in seeds:
            if type(seed) is not int or not 0 <= seed < 2**32 or seed in seen:
                raise ValueError(f"Invalid or overlapping seed in {name}")
            seen.add(seed)
    return ([(s, a, None) for s, a in product(plan["evalSeeds"], ARMS)] +
            [(s, REGIONAL, p) for p, s in product(plan["participantSeeds"], plan["repeatSeeds"])])


def _hash_object(value):
    canonical = json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(canonical.encode("utf8")).hexdigest()


def _measure(run, job, seconds, calibration, provenance, slow_recipe, recipe, *, traveling=None, adaptive=None, individual=None):
    seed, arm, participant = job
    if (arm == "individual-v8") != (individual is not None):
        raise ValueError("Individual model and supplied recipe disagree")
    if (arm in ("adaptive-v7","individual-v8")) != (adaptive is not None):
        raise ValueError("Adaptive model and supplied recipe disagree")
    if (arm in ("traveling-v6", "adaptive-v7", "individual-v8")) != (traveling is not None):
        raise ValueError("Traveling model and supplied recipe disagree")
    config = v4._configuration(calibration, arm)
    if participant is not None:
        config["options"]["participantSeed"] = participant
    m = run.manifest
    n = seconds // EPOCH
    if (run.seed != seed or run.n_epochs != n or m["state"] != "n3" or m["fs"] != obs.FS
            or m["epochDuration"] != EPOCH or m["configuration"] != config
            or run.generator_version != calibration["generator_version"] or m["provenance"] != provenance):
        raise ValueError("Unexpected export configuration or calibration")
    digest = hashlib.sha256()
    chunks = []
    gain, regional = None, None
    for i, ep in enumerate(run.epochs()):
        if i == 0:
            regional = ep.truth.get("regionalModel")
            gain = ep.truth["graphoelementGain"]
            if arm in (REGIONAL, "traveling-v6", "adaptive-v7", "individual-v8"):
                if (not regional or regional["recipe"] != recipe or regional["participantSeed"] != participant
                        or not isinstance(regional.get("traits"), dict)):
                    raise ValueError("Incorrect regional model or participant")
            elif regional is not None:
                raise ValueError("Unexpected regional model")
        if (ep.index != i or ep.t_start != i * EPOCH or ep.state != "n3" or ep.channels != m["channels"]
                or ep.truth.get("spectralModel", "reference") != arm
                or ep.truth.get("slowWaveModel") != (slow_recipe if arm in ("hmc-v4", REGIONAL, "traveling-v6", "adaptive-v7", "individual-v8") else None)
                or ep.truth.get("travelingModel") != traveling
                or ep.truth.get("adaptiveModel") != adaptive
                or ep.truth.get("individualModel") != individual
                or ep.truth.get("regionalModel") != regional or ep.truth["graphoelementGain"] != gain
                or ep.truth["graphoelementsSuppressed"] or not gain > 0):
            raise ValueError("Inconsistent epoch timing, channels, gain or model truth")
        digest.update(ep.signal)
        chunks.append(ep.signal)
    if len(chunks) != n:
        raise ValueError("Unexpected number of epochs")
    data = np.concatenate(chunks, axis=1)
    if data.shape != (len(m["channels"]), n * obs.N):
        raise ValueError("Unexpected signal shape")
    # Use native raw C3-A2 and independent 30 s epochs for the wave detector.
    # Apply the two spectral pipelines separately, each on the continuous signal.
    labels = m["channels"]
    raw = np.stack([data[labels.index(a)] - data[labels.index(b)] for a, b in DERIVATIONS])
    waves = obs.measure(raw[DERIVATIONS.index(("C3", "A2"))].reshape(n, obs.N))
    passed = round(waves["proxy_pass"] * n)
    if not np.isclose(passed / n, waves["proxy_pass"]) or waves["n_epochs"] != n:
        raise ValueError("Inconsistent proxy counts")
    filtered = preprocess(raw, obs.FS).reshape(len(DERIVATIONS), n, obs.N).transpose(1, 0, 2)
    powers = metrics.epoch_features(filtered, obs.FS)
    scalp = spatial.measure(data, labels, obs.FS)
    if scalp["n_epochs"] != n:
        raise ValueError("Mismatched spatial epoch count")
    physiology = read(run.path / "physiology.json")
    aux = {k: physiology[k] for k in ("respiration", "cardiac", "eventPhaseSummaries")}
    row = {"seed": seed, "arm": arm, "participant_seed": participant, "duration_s": seconds, "state": "n3",
           "signal_sha256": digest.hexdigest(), "events_sha256": _hash_object(run.events),
           "auxiliary_sha256": _hash_object(aux), "graphoelement_gain": gain,
           "regional_model": regional, "metrics": waves, "proxy_pass_count": passed,
           "spectral": metrics.summarize([powers]),
           "spatial": {k: scalp[k] for k in ("median", "iqr", "n_epochs")}}
    return row, powers


def _check_pairs(plan, rows):
    if [(r["seed"], r["arm"], r["participant_seed"]) for r in rows] != _jobs(plan):
        raise ValueError("Incomplete, duplicated or reordered evaluation records")
    # V4 and regional v5 have the same scheduled event sources. The first two
    # arms use a different scheduler. Repeat runs share a realization by design.
    for s in [*plan["evalSeeds"], *plan["repeatSeeds"]]:
        group = [r for r in rows if r["seed"] == s and r["arm"] in ("hmc-v4", REGIONAL)]
        for k in ("events_sha256", "auxiliary_sha256", "graphoelement_gain"):
            if len({r[k] for r in group}) != 1:
                raise ValueError(f"{k} changed at seed {s}")
    for p in [None, *plan["participantSeeds"]]:
        group = [r["regional_model"] for r in rows if r["arm"] == REGIONAL and r["participant_seed"] == p]
        if any(truth != group[0] for truth in group):
            raise ValueError("Participant traits changed across realizations")


def _aggregate(results):
    rows = [r for r, _ in results]
    waves = [r["metrics"] for r in rows]
    count = sum(r["proxy_pass_count"] for r in rows)
    total = sum(row["n_epochs"] for row in waves)
    return {"n_seeds": len(rows), "n_epochs": total, "proxy_pass_count": count,
            "proxy_pass_pooled": count / total, "summary": obs.summarize(waves),
            "missing": {k: sum(w[k] is None for w in waves) for k in waves[0]},
            "spectral": metrics.summarize([powers for _, powers in results]),
            "spatial": spatial.aggregate([r["spatial"] for r in rows])}


def _stability(values):
    """Rows are participants, columns realization seeds shared by all participants."""
    data = np.asarray(values, dtype=float)
    if data.ndim != 2 or min(data.shape) < 2 or np.isinf(data).any():
        raise ValueError("Expected a balanced participant by realization matrix")
    # Use complete profiles only. A subject with no detections may legitimately
    # have no morphology in one or more records. Never replace that with zero.
    complete = data[np.isfinite(data).all(axis=1)]
    n = len(complete)

    def iqr(x, axis=None):
        q1, q3 = np.percentile(x, [25, 75], axis=axis)
        return q3 - q1

    rho = []
    for a, b in combinations(complete.T, 2):
        if n < 2 or np.ptp(a) == 0 or np.ptp(b) == 0:
            rho.append(None)
        else:
            rho.append(float(np.corrcoef(rankdata(a), rankdata(b))[0, 1]))
    defined = [v for v in rho if v is not None]
    return {"n_complete": n, "between_iqr": float(iqr(np.median(complete, axis=1))) if n >= 2 else None,
            "within_iqr": float(np.median(iqr(complete, axis=1))) if n else None,
            "spearman": rho, "median_spearman": float(np.median(defined)) if defined else None}


def _reliability(plan, rows):
    repeats = {(r["participant_seed"], r["seed"]): r for r in rows if r["participant_seed"] is not None}
    endpoints = {
        "spatial": ("median", ["effective_rank", "eig_share_01", "abs_corr_near", "abs_corr_mid", "abs_corr_far",
                               "delta_log_power_corr", "sigma_log_power_corr", "high_log_power_corr",
                               "delta_imag_coherency", "sigma_imag_coherency", "delta_share_Fz",
                               "delta_share_Cz", "delta_share_O1", "total_uv2", "delta_uv2", "sigma_uv2"]),
        "spectral": ("typical", ["total_uv2", "delta_uv2", "delta_rel"]),
        "metrics": (None, ["sw_min", "sw_ptp_uv_p50", "sw_duration_s_p50", "sw_cluster_fraction",
                           "rms_uv_p50", "occupancy_p50", "proxy_pass"]),
    }
    out = {}
    for group, (stat, keys) in endpoints.items():
        for key in keys:
            def get(p, seed):
                r = repeats[(p, seed)][group]
                return (r[stat] if stat else r)[key]
            out[f"{group}.{key}"] = _stability([[get(p, s) for s in plan["repeatSeeds"]]
                                               for p in plan["participantSeeds"]])
    return out


def summarize(plan, results):
    rows = [r for r, _ in results]
    _check_pairs(plan, rows)
    models = {a: _aggregate([(r, f) for r, f in results if r["arm"] == a and r["participant_seed"] is None])
              for a in ARMS}
    participants = [{"participant_seed": p, **_aggregate([(r, f) for r, f in results if r["participant_seed"] == p])}
                    for p in plan["participantSeeds"]]
    return {"models": models, "participants": participants, "reliability": _reliability(plan, rows),
            "records": rows}


def evaluate(model_sha256, workers):
    hashes, spatial_identity = _identity(model_sha256)
    plan, recipe = read(PLAN), read(MODEL)["recipe"]
    slow_recipe, calibration = read(v4.MODEL)["recipe"], read(v4.CALIBRATION)
    jobs = _jobs(plan)
    seconds = plan["evalSeconds"]
    provenance = {**calibration["fingerprint"], "calibrationSha256": hashes[v4.CALIBRATION.name]}
    if Path(tempfile.gettempdir()).resolve().is_relative_to(ROOT.resolve()):
        raise ValueError("Choose a temporary directory outside the project to avoid file watcher locks")
    import yasa

    def export(job):
        seed, arm, participant = job
        with tempfile.TemporaryDirectory(prefix="eegsim-regional-") as td:
            run = generate(Path(td) / "run", seed=seed, state="n3", epochs=seconds // EPOCH,
                           spectral_model=arm, participant_seed=participant)
            result = _measure(run, job, seconds, calibration, provenance, slow_recipe, recipe)
        print(f"{arm} | seed {seed} | participant {participant}", flush=True)
        return result

    with ThreadPoolExecutor(max_workers=workers) as pool:
        results = list(pool.map(export, jobs))
    if _identity(model_sha256) != (hashes, spatial_identity):
        raise ValueError("Inputs changed during evaluation")
    return {
        "generator_version": calibration["generator_version"], "duration_s": seconds,
        "frozen_model_sha256": model_sha256, "protocol_sha256": hashes[PLAN.name],
        "inputs": hashes, "provenance": provenance, "spatial_identity": spatial_identity,
        "yasa_version": yasa.__version__, "spectral_metrics": metrics.VERSION,
        "prototype_seeds": plan["evalSeeds"], "participant_seeds": plan["participantSeeds"],
        "repeat_seeds": plan["repeatSeeds"], "repeat_pairs": list(combinations(plan["repeatSeeds"], 2)),
        "pairing": "Event lists, respiratory and cardiac truth, event phases and gain must agree at each "
                   "matched realization for v4 and v5 prototypes, and across all v5 participant variants.",
        "aggregation": "Each prototype arm gives one vote to each realization seed. Each participant "
                       "summary uses medians across its repeats. The spatial aggregate combines epoch "
                       "medians and epoch IQRs. Only defined wave measurements contribute to their medians.",
        "reliability_method": "Complete profiles only. Between IQR is the IQR of participant medians over "
                              "realizations. Within IQR is the median IQR over realizations within a participant. "
                              "Spearman correlations compare participant ranks in each repeat pair, with tied "
                              "ranks averaged and missing or constant comparisons left null. Realization seeds "
                              "are shared across participants. These descriptive repeat measures cannot show "
                              "test-retest reliability in humans.",
        **summarize(plan, results),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-sha256", required=True, type=str.lower)
    parser.add_argument("--workers", type=int, choices=range(1, 9), default=5)
    args = parser.parse_args()
    result = evaluate(args.model_sha256, args.workers)
    text = json.dumps(result, allow_nan=False, separators=(",", ":"))
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=OUT.parent) as folder:
        staged = Path(folder) / OUT.name
        staged.write_text(text + "\n", encoding="utf8", newline="\n")
        staged.replace(OUT)
    print(f"Wrote {OUT}")


if __name__ == "__main__":
    main()
