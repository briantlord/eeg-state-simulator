"""Secondary slow-wave and spindle checks, never used by the spectral optimizer.

Use C3-M2 exactly as stored in the EDF, without a second reference subtraction.
Score raw 30 s epochs separately through the same proxy used for generated signals.
"""
from __future__ import annotations

import numpy as np

from ..gates.g5_aasm_n3 import aasm_fraction, SCORER_VERSION
from ..registry import scalar_value
from .spectral_fit import read, write, sha, ROOT, PLAN, OUT
from .spectral_cohort import v2, reference_rows

MODEL = ROOT / "prep/fixtures/spectral_model_v3.json"


def describe(occupancy):
    threshold = scalar_value("gate_aasm_n3_min_fraction")
    return {"n": len(occupancy), "qualifying": int(np.count_nonzero(np.asarray(occupancy) >= threshold)),
            "fraction": float(np.mean(np.asarray(occupancy) >= threshold)),
            "median_occupancy": float(np.median(occupancy))}


def distribution(items):
    return {k: dict(zip(["q1", "median", "q3"], np.percentile([x[k] for x in items], [25, 50, 75]).tolist()))
            for k in ("fraction", "median_occupancy")}


def observed(data, states):
    if data["cohort"] != "development":
        raise ValueError("This follow-up is for development data only")
    roster = reference_rows("development")
    if [r["subject"] for r in data["subjects"]] != [r["subject"] for r in roster]:
        raise ValueError("Incomplete development cohort")
    result = {s: [] for s in states}
    for person, expected in zip(data["subjects"], roster, strict=True):
        path = ROOT / "prep/realdata/hmc" / (expected["subject"] + ".edf")
        if sha(path) != expected["signal_sha256"] or person["signal_sha256"] != expected["signal_sha256"]:
            raise ValueError("Source recording differs from archive")
        with v2.mne.io.read_raw_edf(path, preload=False, verbose="ERROR") as raw:
            fs = int(raw.info["sfreq"])
            signal = raw.get_data(picks=["EEG C3-M2"], units="uV")[0]
        for state in states:
            entry = person["states"].get(state)
            if not entry or not entry["qc_eligible"]:
                continue
            intervals = []
            for i, keep in zip(entry["start_samples"], entry["qc"], strict=True):
                if keep:
                    x = signal[i:i+30*fs]
                    # A zero second row passes the already bipolar derivation to the unchanged scorer.
                    intervals.append(aasm_fraction(np.stack([x, np.zeros_like(x)]), ["C3", "A2"], fs))
            result[state].append(describe(intervals))
    return {state: {"n_people": len(rows), **distribution(rows), "subjects": rows}
            for state, rows in result.items()}


def generated(data, plan):
    if data["model_sha256"] != sha(MODEL) or data["protocol_sha256"] != sha(PLAN):
        raise ValueError("Mismatched model")
    result = {}
    for state in ("n2", "n3"):
        result[state] = {}
        for arm in ("reference", "hmc-v3"):
            rows = [r for r in data["records"] if r["state"] == state and r["arm"] == arm]
            summaries = {}
            for duration in [plan["validation_seconds"], *plan["other_durations_seconds"]]:
                selected = [r for r in rows if r["duration_s"] == duration]
                seeds = plan["validation_seeds"] if duration == plan["validation_seconds"] else plan["other_seeds"]
                if sorted(r["seed"] for r in selected) != sorted(seeds):
                    raise ValueError("Missing paired records")
                occupancy = [x for r in selected for x in r["occupancy"]]
                values = [dict(seed=r["seed"], **describe(r["occupancy"])) for r in selected]
                summary = {"epochs": describe(occupancy), "per_seed": values, **distribution(values)}
                if state == "n2":
                    scores = [r["spindles"] for r in selected]
                    f1 = [x["f1"] for x in scores if x["f1"] is not None]
                    summary["cz"] = {"median_f1": float(np.median(f1)) if f1 else None,
                                     "seeds_with_injections": len(f1),
                                     **{k: sum(x[k] for x in scores) for k in ("n_injected", "n_detected", "tp")}}
                summaries[str(duration)] = summary
            result[state][arm] = summaries
    return result


def main():
    output = {"scorer": SCORER_VERSION, "model_sha256": sha(MODEL),
              "scope": "Secondary checks only. No thresholds fitted. Development EEG uses the QC subset.",
              "paired_sha256": sha(OUT/"paired.json"), "development_sha256": sha(OUT/"development.json"),
              "synthetic": generated(read(OUT/"paired.json"), read(PLAN)),
              "development": observed(read(OUT/"development.json"), ("n2", "n3"))}
    write(OUT / "events.json", output)


if __name__ == "__main__":
    main()
