"""Evaluate all three N3 models through the exporter on the frozen paired seeds.

Run python -m prep.reference.n3_evaluate --model-sha256 HASH --workers 5.
Only generator fixtures are needed. This script never reads real recordings.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import tempfile

import numpy as np

from ..epochio import generate
from ..registry import scalar_value
from . import n3_observed as obs
from . import spectral_metrics as metrics
from .spectral_fit import ROOT, PLAN as SPECTRAL_PLAN, read, sha
from .t1m1_state_realism import DERIVATIONS, preprocess

FIXTURES = ROOT / "prep/fixtures"
PLAN = FIXTURES / "n3_fit_v4.json"
MODEL = ROOT / "data/models/n3_model_v4.json"
BASE = ROOT / "data/models/spectral_model_v3.json"
CALIBRATION = ROOT / "data/snr_calibration.json"
OUT = ROOT / "prep/out/phase3/paired.json"
ARMS = ("reference", "hmc-v3", "hmc-v4")
PRIMARY_SECONDS = 600


def _identity(model_sha256):
    hashes = {p.name: sha(p) for p in (PLAN, MODEL, BASE, CALIBRATION, obs.PLAN_PATH, SPECTRAL_PLAN)}
    model = read(MODEL)
    if (hashes[MODEL.name] != model_sha256 or model.get("id") != "hmc-v4"
            or model.get("stage") != "frozen" or not model.get("recipe")):
        raise ValueError("Expected a frozen hmc-v4 model with the specified SHA-256")
    for path in (PLAN, obs.PLAN_PATH, SPECTRAL_PLAN):
        if model["inputs"].get(path.name) != hashes[path.name]:
            raise ValueError("Model and evaluation protocols differ")
    if read(BASE)["protocol_sha256"] != hashes[SPECTRAL_PLAN.name]:
        raise ValueError("Unexpected spectral base model")
    return hashes


def _jobs(plan):
    jobs, seen = [], set(plan["trainSeeds"])
    durations = set()
    for group in plan["pairs"]:
        d = group["seconds"]
        if (type(d) is not int or d <= 0 or d % obs.PLAN["epoch_s"]
                or d in durations or not group["seeds"]):
            raise ValueError("Invalid evaluation duration or empty group")
        durations.add(d)
        for seed in group["seeds"]:
            if type(seed) is not int or not 0 <= seed < 2**32 or seed in seen:
                raise ValueError("Duplicate, invalid or training seed in evaluation")
            seen.add(seed)
            jobs.extend((seed, d, arm) for arm in ARMS)
    if PRIMARY_SECONDS not in durations:
        raise ValueError("Missing primary N3 duration")
    return jobs


def _configuration(calibration, arm):
    # The stored fixture disables infra-slow modulation only for the SNR solve.
    options = {**calibration["options"], "snrDb": calibration["value_db"], "infraSlowModulation": True}
    if arm != "reference":
        options["spectralModel"] = arm
    return {"profile": calibration["profile"], "options": options}


def _measure(run, job, calibration, provenance, recipe):
    seed, duration, arm = job
    n = duration // obs.PLAN["epoch_s"]
    manifest = run.manifest
    if (run.seed != seed or run.n_epochs != n or manifest.get("state") != "n3"
            or run.generator_version != calibration["generator_version"]
            or manifest["fs"] != obs.FS or manifest["epochDuration"] != obs.PLAN["epoch_s"]
            or manifest["configuration"] != _configuration(calibration, arm)
            or manifest["provenance"] != provenance):
        raise ValueError("N3 export differs from the requested seed, duration, configuration or calibration")
    data, labels = run.concatenated()
    checked = 0
    for i, ep in enumerate(run.epochs()):
        if (ep.index != i or ep.state != "n3" or ep.t_start != i * obs.PLAN["epoch_s"]
                or ep.channels != labels
                or ep.truth.get("spectralModel", "reference") != arm
                or ep.truth.get("slowWaveModel") != (recipe if arm == "hmc-v4" else None)):
            raise ValueError("Epoch timing, model truth or fitted N3 recipe mismatch")
        checked += 1
    if checked != n or data.shape != (len(labels), n * obs.N):
        raise ValueError("Wrong number of N3 samples")
    raw = np.stack([data[labels.index(a)] - data[labels.index(b)] for a, b in DERIVATIONS])

    # The event detector sees raw 30 s epochs. Only spectral measurements see
    # the continuous v3 filter, applied once over all four derivations.
    waves = obs.measure(raw[DERIVATIONS.index(("C3", "A2"))].reshape(n, obs.N))
    passed = round(waves["proxy_pass"] * n)
    if not np.isclose(passed / n, waves["proxy_pass"]) or waves["n_epochs"] != n:
        raise ValueError("Inconsistent proxy counts")
    filtered = preprocess(raw, obs.FS).reshape(len(DERIVATIONS), n, obs.N).transpose(1, 0, 2)
    features = metrics.epoch_features(filtered, obs.FS)
    row = {"state": "n3", "arm": arm, "seed": seed, "duration_s": duration,
           "signal_sha256": run.digests["epoch"]["sha256"], "metrics": waves, "proxy_pass_count": passed,
           "spectral": metrics.summarize([features])}
    return row, features


def _summaries(plan, results):
    jobs = _jobs(plan)
    seen = [(row["seed"], row["duration_s"], row["arm"]) for row, _ in results]
    if seen != jobs:
        raise ValueError("Incomplete, duplicated or reordered evaluation records")
    durations = {}
    for group in plan["pairs"]:
        seconds = group["seconds"]
        arms = {}
        for arm in ARMS:
            pairs = [(row, features) for row, features in results
                     if row["duration_s"] == seconds and row["arm"] == arm]
            waves = [row["metrics"] for row, _ in pairs]
            total = sum(r["n_epochs"] for r in waves)
            count = sum(row["proxy_pass_count"] for row, _ in pairs)
            arms[arm] = {
                "n_seeds": len(pairs), "n_epochs": total, "proxy_pass_count": count,
                "proxy_pass_pooled": count / total,
                "summary": obs.summarize(waves),
                "missing": {key: sum(r[key] is None for r in waves) for key in waves[0]},
                "spectral": metrics.summarize([features for _, features in pairs]),
            }
        durations[str(seconds)] = arms
    return durations


def evaluate(model_sha256, workers):
    hashes = _identity(model_sha256)
    plan, recipe, calibration = read(PLAN), read(MODEL)["recipe"], read(CALIBRATION)
    jobs = _jobs(plan)
    provenance = {**calibration["fingerprint"], "calibrationSha256": hashes[CALIBRATION.name]}
    # Import the detector before concurrent calls to its measurement function.
    import yasa

    if Path(tempfile.gettempdir()).resolve().is_relative_to(ROOT.resolve()):
        raise ValueError("Choose a temporary directory outside the project to prevent watcher locks")

    def export(job):
        seed, duration, arm = job
        with tempfile.TemporaryDirectory(prefix="eegsim-n3-evaluate-") as td:
            run = generate(Path(td) / "run", seed=seed, state="n3",
                           epochs=duration // obs.PLAN["epoch_s"], spectral_model=arm, materialize=True)
            result = _measure(run, job, calibration, provenance, recipe)
        print(f"{duration} s | {seed} | {arm}", flush=True)
        return result

    with ThreadPoolExecutor(max_workers=workers) as pool:
        results = list(pool.map(export, jobs))
    if _identity(model_sha256) != hashes:
        raise ValueError("Inputs changed during N3 evaluation")
    return {
        "primary_seconds": PRIMARY_SECONDS, "generator_version": calibration["generator_version"],
        "protocol_sha256": hashes[PLAN.name], "frozen_model_sha256": hashes[MODEL.name],
        "wave_protocol_sha256": hashes[obs.PLAN_PATH.name], "base_model_sha256": hashes[BASE.name],
        "spectral_protocol_sha256": hashes[SPECTRAL_PLAN.name], "provenance": provenance,
        "configurations": {arm: _configuration(calibration, arm) for arm in ARMS},
        "yasa_version": yasa.__version__, "spectral_metrics": metrics.VERSION,
        "proxy_cutoff": scalar_value("gate_aasm_n3_min_fraction"),
        "aggregation": "Seed medians for each duration. Missing counts are numbers of seeds with "
                       "undefined estimates. Pooled proxy counts include every complete epoch.",
        "durations": _summaries(plan, results), "records": [row for row, _ in results],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-sha256", required=True, type=str.lower)
    parser.add_argument("--workers", type=int, choices=range(1, 9), default=5)
    args = parser.parse_args()
    result = evaluate(args.model_sha256, args.workers)
    text = json.dumps(result, allow_nan=False, indent=2)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=OUT.parent) as folder:
        staged = Path(folder) / OUT.name
        staged.write_text(text + "\n", encoding="utf8", newline="\n")
        staged.replace(OUT)
    print(f"Wrote {OUT}")


if __name__ == "__main__":
    main()
