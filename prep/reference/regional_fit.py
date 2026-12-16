"""Fit the regional variant exclusively on designated development data.

python -m prep.reference.regional_fit --workers 4
The runner regenerates the training signals. No confirmation inputs are read.
"""
from __future__ import annotations

import argparse
from hashlib import sha256
from concurrent.futures import ThreadPoolExecutor
from itertools import product
from pathlib import Path
import subprocess
import tempfile

import numpy as np

from . import n3_fit as earlier
from . import n3_report, n3_observed, regional_human as scalp
from . import spectral_metrics as spectral
from .anphy_identity import matches_measurement
from .spectral_fit import ROOT, read, sha, write
from .t1m1_state_realism import DERIVATIONS, preprocess

PLAN_PATH = ROOT / "prep/fixtures/regional_fit_v5.json"
PLAN = read(PLAN_PATH)
OUT = ROOT / "prep/out/phase4"
HMC = ROOT / "docs/validation/0.14.0/observed.json"
MODEL = ROOT / "data/models/regional_model_v5.json"
BASE = dict(regionalShare=0, centralShare=0, posteriorShare=0, broadbandShare=0,
            slowScale=1, amplitudeSpread=0, regionalSpread=0)
SCALP = scalp.sm.SCALP
LEADS = [*SCALP, "A1", "A2"]


def grid():
    return [{**BASE, "regionalShare": r, "centralShare": c, "posteriorShare": p}
            for r, c, p in product(PLAN["regionalShare"], PLAN["centralShare"], PLAN["posteriorShare"])]


def spatial_loss(x, target):
    errors = []
    for k, scale in PLAN["scales"].items():
        errors.extend([abs(x[k] - target[k])/scale]*PLAN["weights"].get(k, 1))
    for band, weight in (("delta", 3), ("sigma", 1)):
        keys = [f"{band}_share_{lead}" for lead in SCALP]
        errors.extend([np.mean([abs(x[k]-target[k]) for k in keys])/PLAN["mapScale"]]*weight)
    score = float(np.mean(errors))
    if not np.isfinite(score):
        raise ValueError("Invalid spatial signature")
    return score


def matched_gain(signal, events, target):
    """Solve mean((events + gain * remainder)**2) = target, keeping the event voltage fixed.

    All inputs are already average-referenced and filtered on continuous records.
    This adjustment is exclusive to the controlled analysis.
    """
    remainder = signal - events
    a = np.mean(remainder**2)
    b = np.mean(events * remainder)
    c = np.mean(events**2) - target
    if not a > 0 or not c < 0 or not np.isfinite([a, b, c]).all():
        raise ValueError("No unique positive non-event multiplier")
    gain = (np.sqrt(b*b-a*c)-b)/a
    fixed = events + gain*remainder
    if not np.isclose(np.mean(fixed**2), target, rtol=1e-11, atol=1e-11):
        raise ValueError("Power matching failed")
    return float(gain), fixed


def n3_features(data):
    raw = np.stack([data[LEADS.index(a)] - data[LEADS.index(b)] for a,b in DERIVATIONS])
    waves = n3_observed.measure(raw[DERIVATIONS.index(("C3","A2"))].reshape(-1,scalp.SAMPLES))
    filtered = preprocess(raw, scalp.FS).reshape(len(DERIVATIONS), -1, scalp.SAMPLES).transpose(1,0,2)
    values = spectral.epoch_features(filtered, scalp.FS)
    return {**waves, **spectral.summarize([values])["typical"]}


def measure_seed(folder, seed, recipes, partition, waves=False):
    meta = read(folder / "meta.json")
    n = PLAN["trainSeconds" if partition == "train" else "evalSeconds"] * scalp.FS
    if (meta["channels"] != LEADS or meta["seed"] != seed or meta["partition"] != partition
            or meta["fs"] != scalp.FS or meta["n"] != n or meta["recipes"] != recipes
            or len(meta["hashes"]) != len(recipes)):
        raise ValueError("Unexpected or incomplete panel")

    def raw(name, digest):
        path = folder / f"{name}.f64"
        if sha(path) != digest:
            raise ValueError("Panel hash mismatch")
        return np.fromfile(path, dtype="<f8").reshape(len(LEADS), n)

    def prepare(x):
        return scalp.sm.prepare_continuous(x, LEADS, scalp.FS)

    def med(x):
        return scalp._unit(x.reshape(len(SCALP), -1, scalp.SAMPLES).transpose(1,0,2))["median"]

    ref = prepare(raw("base", meta["reference"]))
    target = float(np.mean(ref**2))
    events = prepare(raw("events", meta["eventHash"]))
    rows = []
    for i, digest in enumerate(meta["hashes"]):
        data = raw(i, digest)
        x = prepare(data)
        gain, controlled = matched_gain(x, events, target)
        row = dict(seed=seed, sha256=digest, actual_mean_square_uv2=float(np.mean(x**2)),
                   reference_mean_square_uv2=target, controlled_mean_square_uv2=float(np.mean(controlled**2)),
                   non_event_gain=gain, controlled=med(controlled))
        if waves:
            # Epoch directories hash the same data after 30 s chunking.
            chunks = data.reshape(len(LEADS), -1, scalp.SAMPLES).transpose(1,0,2)
            row.update(observed=med(x), hmc=n3_features(data),
                       epoch_sha256=sha256(chunks.tobytes()).hexdigest())
        rows.append(row)
    return rows


def panel(folder, recipes, partition, workers, *, waves=False, generated=False):
    seeds = PLAN["trainSeeds" if partition == "train" else "evalSeeds"]
    path = folder / "input.json"
    if not generated:
        write(path, dict(partition=partition, recipes=recipes))

    def run(seed):
        dest = folder / str(seed)
        if not generated:
            subprocess.run(["node", "--experimental-strip-types", "--no-warnings", "prep/reference/regional_panel.mts",
                            str(seed), str(dest), str(path)], cwd=ROOT, check=True)
        result = measure_seed(dest, seed, recipes, partition, waves)
        print(f"{partition} {seed} verified {len(result)} settings", flush=True)
        return result

    if waves:
        import yasa  # noqa: F401 - initialize detection dependencies before workers
    with ThreadPoolExecutor(max_workers=workers) as pool:
        batches = list(pool.map(run, seeds))
    return list(zip(*batches, strict=True))


def median(rows, key):
    return n3_observed.summarize([r[key] for r in rows])


def summary(recipe, rows, target, controlled=True):
    v = median(rows, "controlled" if controlled else "observed")
    return dict(recipe=recipe, spatial=spatial_loss(v, target),
                descriptors={k: v[k] for k in [*PLAN["scales"], "delta_share_Fz", "delta_uv2", "total_uv2"]},
                non_event_gain=[r["non_event_gain"] for r in rows],
                max_matched_power_error=max(abs(r["controlled_mean_square_uv2"] - r["reference_mean_square_uv2"])
                                            for r in rows))


def hmc_loss(x):
    p, sp = read(earlier.PLAN), read(earlier.SPECTRAL_PLAN)
    values = earlier.development_target(read(HMC))
    target = {**values, **read(earlier.DEVELOPMENT)["states"]["n3"]["qc"]["typical"]}
    keys = n3_report.features(p, sp)
    scores = n3_report.scores(np.array([x[k] for k in keys], dtype=float),
                              np.array([target[k] for k in keys], dtype=float), p, sp)
    return dict(zip(n3_report.SCORES, scores.tolist()))


def spreads(people, template):
    """Provisional bounded variation. Single-night recordings cannot identify trait variance."""
    def log_sd(rows):
        return float(np.std(np.log(rows), ddof=1))
    real = log_sd([r["metrics"]["rms_uv_p50"] for r in read(HMC)["subjects"]])
    simulated = log_sd([r["hmc"]["rms_uv_p50"] for r in template])
    intrinsic = np.sqrt(max(0., real**2 - simulated**2))
    # Anterior, central and posterior rows of the 10-20 montage. Work on
    # centered log amplitudes, so one shared voltage gain drops out.
    groups = (("Fp1","Fp2","F7","F3","Fz","F4","F8"), ("T3","C3","Cz","C4","T4"),
              ("T5","P3","Pz","P4","T6","O1","O2"))
    shares = np.array([[sum(r["median"][f"delta_share_{c}"] for c in group)
                        for group in groups] for r in people["records"]])
    logs = np.log(shares)/2
    region = float(np.sqrt(np.mean(np.var(logs - logs.mean(axis=1, keepdims=True), axis=0, ddof=1))))
    df = len(shares)-1
    regularized = np.sqrt((df*region**2 + 2*.15**2)/(df+2))
    return {"amplitudeSpread": round(float(np.clip(intrinsic, .08, .35)), 8),
            "regionalSpread": round(float(np.clip(regularized, .06, .25)), 8)}, {
                "human_log_rms_sd": real, "seed_log_rms_sd": simulated, "regional_log_contrast_sd": region}


def check_development(dev):
    if (dev["cohort"] != "development" or dev["frozen_model_sha256"] is not None
            or not matches_measurement(dev["identity"], scalp.identity())
            or [r["subject"] for r in dev["records"]] != scalp.PLAN["cohorts"]["development"]
            or dev["median"] != scalp.aggregate(dev["records"])["median"]):
        raise ValueError("Wrong development cohort or processing method")
    return dev["median"]

def fit(folder, workers, *, controls=None):
    source = OUT / "development.json"
    dev = read(source)
    target = check_development(dev)
    recipes = grid()
    if controls is None:
        controls = panel(folder / "screen", recipes, "train", workers)
    if len(controls) != len(recipes):
        raise ValueError("Incomplete regional screen")
    tested = [summary(r, rows, target) for r, rows in zip(recipes, controls, strict=True)]
    initial = [t for t in tested if t["recipe"]["centralShare"] == t["recipe"]["posteriorShare"] == 0]
    mix = min(initial, key=lambda t: t["spatial"])["recipe"]["regionalShare"]
    second = [t for t in tested if t["recipe"]["regionalShare"] == mix]
    best = min(second, key=lambda t: t["spatial"])["recipe"]
    options = [{**best, "broadbandShare": b, "slowScale": a}
               for b, a in product(PLAN["broadbandShare"], PLAN["slowScale"])]
    # Inspect the baseline without admitting it to the last, conditional grid.
    batches = panel(folder / "final", [*options, BASE], "train", workers, waves=True)
    stage = []
    for opt, rows in zip([*options, BASE], batches, strict=True):
        hmc = median(rows, "hmc")
        result = summary(opt, rows, target, controlled=False)
        result["hmc"] = hmc_loss(hmc)
        result["joint"] = .55 * result["spatial"] + .45 * result["hmc"]["joint"]
        result["wave_rate"] = hmc["sw_min"]
        result["proxy_pass"] = hmc["proxy_pass"]
        result["power"] = hmc["total_uv2"]
        stage.append(result)
    idx = min(range(len(options)), key=lambda i: stage[i]["joint"])
    variation, diagnostic = spreads(dev, batches[idx])
    chosen = {**options[idx], **variation}
    inputs = {p.name: sha(p) for p in [PLAN_PATH, scalp.PLAN_PATH, source, HMC, earlier.DEVELOPMENT,
                                      earlier.PLAN, earlier.SPECTRAL_PLAN, n3_report.MODEL]}
    candidate = dict(id="regional-v5", stage="frozen", recipe=chosen, inputs=inputs)
    write(OUT / "fit.json", dict(protocol=PLAN, inputs=inputs, temporal=initial, redistribution=second,
                                 final=stage[:-1], baseline=stage[-1], selected=idx, traits=diagnostic,
                                 candidate=candidate))
    write(OUT / "candidate.json", candidate)
    print(candidate)


def ablation(folder, workers, model_sha256):
    model = read(MODEL)
    if sha(MODEL) != model_sha256 or model["stage"] != "frozen" or model["inputs"][PLAN_PATH.name] != sha(PLAN_PATH):
        raise ValueError("Expected frozen Regional v5 model and protocol")
    recipe = model["recipe"]
    temporal = {**BASE, "regionalShare": recipe["regionalShare"]}
    geometry = {**BASE, "centralShare": recipe["centralShare"], "posteriorShare": recipe["posteriorShare"]}
    both = {**geometry, "regionalShare": recipe["regionalShare"]}
    stages = {"v4": BASE, "regional": temporal, "projection": geometry, "both": both,
              "broadband": {**both, "broadbandShare": recipe["broadbandShare"]}, "final": recipe}
    results = panel(folder / "evaluation", list(stages.values()), "evaluation", workers, waves=True)
    output = {}
    for (label, control), rows in zip(stages.items(), results, strict=True):
        output[label] = dict(recipe=control, controlled=median(rows,"controlled"),
                             observed=median(rows,"observed"), hmc=median(rows,"hmc"),
                             checks=[{k: v for k,v in row.items() if k not in ("controlled","observed","hmc")}
                                     for row in rows])
    write(OUT / "ablation.json", dict(model_sha256=model_sha256, protocol_sha256=sha(PLAN_PATH), stages=output))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workers", type=int, default=4)
    parser.add_argument("--ablation", metavar="FROZEN_SHA256")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="regional-") as work:
        if args.ablation:
            ablation(Path(work), args.workers, args.ablation)
        else:
            fit(Path(work), args.workers)


if __name__ == "__main__":
    main()
