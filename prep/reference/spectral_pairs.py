"""Compare the frozen spectral model and the reference through the normal export path."""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import tempfile

import numpy as np
from ..epochio import generate
from ..gates.g3_spindles import curve
from ..gates.g5_aasm_n3 import aasm_fraction
from ..registry import scalar_value
from .spectral_metrics import epoch_features
from .spectral_fit import ROOT, PLAN, OUT, read, write, sha
from .t1m1_state_realism import DERIVATIONS, preprocess

MODEL = ROOT / "prep/fixtures/spectral_model_v3.json"


def pair(job):
    state, seed, duration = job
    results = []
    schedule = None
    for arm in ["reference", "hmc-v3"]:
        with tempfile.TemporaryDirectory(prefix="spectral-pair-") as td:
            run = generate(Path(td)/"run", state=state, epochs=duration//30, seed=seed,
                           spectral_model=arm, materialize=True)
            if schedule is not None and run.events != schedule:
                raise ValueError("The paired recipe changed the scheduled events")
            schedule = run.events
            x, names = run.concatenated()
            fs = int(run.manifest["fs"])
            if x.shape[1] != fs * duration or run.epoch(0).truth.get("spectralModel", "reference") != arm:
                raise ValueError("Export does not match the planned recipe or duration")
            raw = np.stack([x[names.index(a)] - x[names.index(b)] for a, b in DERIVATIONS])
            epochs = preprocess(raw, fs).reshape(4, -1, 30*fs).transpose(1, 0, 2)
            metrics = {k: v.tolist() for k, v in epoch_features(epochs, fs).items()}
            row = dict(state=state, seed=seed, duration_s=duration, arm=arm, features=metrics,
                       provenance=run.manifest["provenance"])
            if state in ("n2", "n3"):
                occupancy = [float(aasm_fraction(e.signal, names, fs)) for e in run.epochs()]
                row["occupancy"] = occupancy
                row["qualifying"] = sum(v >= scalar_value("gate_aasm_n3_min_fraction") for v in occupancy)
            if state == "n2":
                row["spindles"] = curve(run, fs)[0][0]
            results.append(row)
    print(f"Paired {state} seed {seed}, {duration} s", flush=True)
    return results


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workers", type=int, default=2, choices=range(1, 9))
    args = parser.parse_args()
    plan = read(PLAN)
    model_digest = sha(MODEL)
    if read(MODEL)["protocol_sha256"] != sha(PLAN):
        raise ValueError("Fit and evaluation plan differ")
    jobs = [(s, seed, plan["validation_seconds"]) for s in plan["states"] for seed in plan["validation_seeds"]]
    jobs += [(s, seed, d) for s in plan["states"] for seed in plan["other_seeds"]
             for d in plan["other_durations_seconds"]]
    # Finish imports before worker threads call the detector.
    import yasa  # noqa: F401
    with ThreadPoolExecutor(args.workers) as pool:
        records = [r for rows in pool.map(pair, jobs) for r in rows]
    if sha(MODEL) != model_digest or any(r["provenance"] != records[0]["provenance"] for r in records):
        raise ValueError("Mixed generator identities")
    write(OUT / "paired.json", {"model_sha256": model_digest, "protocol_sha256": sha(PLAN),
                                "records": records})


if __name__ == "__main__":
    main()
