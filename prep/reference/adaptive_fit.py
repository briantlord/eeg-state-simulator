"""Fit from development data only, then test matched direction controls."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from itertools import product
from pathlib import Path
import subprocess
import tempfile

import numpy as np

from . import adaptive_model as am
from . import regional_fit as v5
from . import traveling_fit as v6
from . import traveling_metrics as timing
from . import repeat_nights as repeat
from .adaptive_model import ROOT, PLAN, MODEL
from .spectral_fit import read, write, sha

PLAN_PATH = am.FIX / "adaptive_fit_v7.json"
OUT = ROOT / "prep/out/phase6"
ARCHIVE = ROOT / "docs/validation/0.17.0"
KEYS = ("deltaBlend", "sigmaBlend", "waveUv")


def inputs(folder):
    return {p.name: sha(p) for p in [PLAN_PATH, v6.MODEL, v5.MODEL, ROOT / "data/models/n3_model_v4.json", am.PROJECTION,
                                     am.FIX/"adaptive_nights_v1.json", folder/"development.json",
                                     folder/"night-development.json"]}


def lock(digest):
    model = read(MODEL)
    source = ARCHIVE if (ARCHIVE/"night-development.json").exists() else OUT
    if (sha(MODEL) != digest or model["id"] != "adaptive-v7" or model["stage"] != "frozen"
            or model["inputs"] != inputs(source) or model["matrices"]["paths"] != am.paths()
            or any(model["recipe"][k] != v for k, v in PLAN["fixed"].items())):
        raise ValueError("Wrong adaptive model, protocol or development inputs")
    return model["recipe"]


def variant(model, **kwargs):
    return {**model, "recipe": {**model["recipe"], **kwargs}}


def panel(folder, variants, partition, workers, analyze):
    path = folder/"input.json"
    write(path, dict(partition=partition, variants=variants))

    def run(seed):
        dest = folder/str(seed)
        subprocess.run(["node", "--experimental-strip-types", "--no-warnings",
                        "prep/reference/adaptive_panel.mts", str(seed), str(dest), str(path)], cwd=ROOT, check=True)
        meta = read(dest/"meta.json")
        if (meta["channels"] != v5.LEADS or meta["n"] != PLAN["seconds"]*256 or meta["fs"] != 256
                or meta["seed"] != seed or meta["partition"] != partition
                or len(meta["hashes"]) != len(variants)):
            raise ValueError("Unexpected synthetic panel metadata")
        data = []
        for i, digest in enumerate(meta["hashes"]):
            p = dest/f"{i}.f64"
            if sha(p) != digest:
                raise ValueError("Wrong channel bytes")
            data.append(np.fromfile(p, dtype="<f8").reshape(len(v5.LEADS), meta["n"]))
            p.unlink()
        result = analyze(meta, data)
        print(partition, seed, "verified", len(data), flush=True)
        return result

    with ThreadPoolExecutor(max_workers=workers) as pool:
        seeds = [s for pair in PLAN["nights"] for s in pair] if partition == "nights" else PLAN[partition]
        return list(pool.map(run, seeds))


def epochs(x):
    a = v5.scalp.sm.prepare_continuous(x, v5.LEADS, 256)
    return a.reshape(am.N, -1, v5.scalp.SAMPLES).transpose(1, 0, 2)


def direction(rows):
    z = timing.ZERO_SAMPLES * 1000 / timing.FS
    return float(np.mean([int(v > z) - int(v < -z) for r in rows for v in [r["lag_ms"] or 0]]))


def score(summary, goal, forward, reverse):
    errors = timing.compare(summary, goal)
    support = summary["metrics"]["valid_fraction"]
    loss = float(np.mean(list(errors.values()))) + .10 * abs(support - goal["metrics"]["valid_fraction"])
    return dict(errors=errors, support=support, forward=forward, reverse=reverse,
                contrast=forward-reverse, loss=loss)


def selection(results):
    best = min(range(len(results)), key=lambda i: results[i]["loss"])
    allowed = [i for i, r in enumerate(results) if r["waveUv"] and r["loss"] <= results[best]["loss"]+.015]
    return best, max(allowed, key=lambda i: (results[i]["contrast"], -results[i]["loss"]), default=best)


def grid():
    return [dict(zip(KEYS, x)) for x in product(PLAN["blend"], PLAN["blend"], PLAN["waveUv"])]


def fit(folder, workers):
    from . import adaptive_development, adaptive_nights
    dev = read(OUT/"development.json")
    adaptive_development.validate(dev)
    nights = read(OUT/"night-development.json")
    if (nights["protocol"] != adaptive_nights.PLAN or nights["cohort"] != "development"
            or nights["primary"] != adaptive_nights.cohort(nights["records"], "development", "primary")):
        raise ValueError("Unexpected development nights")
    initial = inputs(OUT)
    target = timing.aggregate([r["timing"] for r in dev["records"]])
    base = am.provisional()
    raw = panel(folder, [base], "train", workers, lambda m, x: (m, epochs(x[0])))
    baseline = timing.aggregate([timing.measure(x) for _, x in raw])
    for band in ("delta", "sigma"):
        base["matrices"][band] = am.correction(baseline["covariance"][band], target["covariance"][band],
                                                PLAN["fixed"]["shrinkage"])
    wave = variant(base, waveUv=1)
    options = [variant(base, deltaBlend=1), variant(base, sigmaBlend=1), wave, dict(wave, direction="reverse")]
    runs = panel(folder, options, "train", workers, lambda m, x: (m, [epochs(a) for a in x]))
    basis = [(x, *(v-x for v in data)) for (_, x), (_, data) in zip(raw, runs, strict=True)]

    def predict(values, seed, reverse=False):
        x, delta, sigma, f, b = basis[seed]
        return x + values["deltaBlend"]*delta + values["sigmaBlend"]*sigma + values["waveUv"]*(b if reverse else f)

    def evaluate(values):
        units = [timing.measure(predict(values, i)) for i in range(len(raw))]
        positive = np.mean([direction(u["lags"]) for u in units])
        negative = np.mean([direction(timing._lag_rows(predict(values, i, True))) for i in range(len(raw))])
        return {**values, **score(timing.aggregate(units), target, float(positive), float(negative))}

    with ThreadPoolExecutor(max_workers=workers) as pool:
        results = list(pool.map(evaluate, grid()))
    best, chosen = selection(results)
    settings = grid()[chosen]
    selected = variant(base, **settings)
    boost = dict(selected, sigmaGain=PLAN["sigma"]["calibrationGain"])

    def verify(meta, data):
        i = PLAN["train"].index(meta["seed"])
        discrepancy = float(abs(epochs(data[0])-predict(settings, i)).max())
        if discrepancy > 1e-6:
            raise ArithmeticError("Generated candidate diverged from linear basis")
        powers = [repeat.synthetic(a, v5.LEADS) for a in data]
        return dict(meta=meta, max_abs_uv=discrepancy, powers=[[v[k] for k in am.LEADS] for v in powers])

    checks = panel(folder, [selected, boost], "train", workers, verify)
    before, after = zip(*(c["powers"] for c in checks), strict=True)
    trait = am.sigma_fit(nights, before, after)
    candidate = variant(selected, sigmaSpread=trait["sigmaSpread"])
    if inputs(OUT) != initial:
        raise ValueError("Development data changed")
    candidate.update(stage="frozen", inputs=initial)
    write(OUT/"fit.json", dict(protocol=PLAN, results=results, selected=chosen, minimum=best,
                               training=baseline, target=target, checks=checks, sigma=trait, candidate=candidate,
                               bases=[m for m, _ in raw+runs]))
    write(OUT/"candidate.json", candidate)
    print(results[best], results[chosen], trait)


NAMES = ("forward", "reverse", "synchronous", "off", "no_delta", "no_sigma")


def alternatives(model):
    return [model, dict(model, direction="reverse"), dict(model, direction="synchronous"),
            variant(model, waveUv=0), variant(model, deltaBlend=0), variant(model, sigmaBlend=0)]


def alternate_lags(x):
    # Reuse the exact phase screen, changing only inner electrodes. Both
    # derivations still use the poles and are a sensitivity check.
    order = [am.SCALP.index({"F3":"Fz", "F4":"Fz", "P3":"Pz", "P4":"Pz"}.get(c,c)) for c in am.SCALP]
    return timing._lag_rows(x[:,order])


def controls(folder, workers, digest):
    from hashlib import sha256
    lock(digest)
    variants = alternatives(read(MODEL))

    def analyze(meta, data):
        rows = {}
        for name, a in zip(NAMES, data, strict=True):
            x = epochs(a)
            chunks = a.reshape(len(v5.LEADS), -1, v5.scalp.SAMPLES).transpose(1, 0, 2)
            t = timing.measure(x)
            rows[name] = dict(epoch_sha256=sha256(chunks.tobytes()).hexdigest(),
                              power_uv2=float(np.mean(x**2)), timing=t, alternate=alternate_lags(x))
        return dict(seed=meta["seed"], stages=rows)

    rows = panel(folder, variants, "evaluation", workers, analyze)
    lock(digest)
    write(OUT/"controls.json", dict(model_sha256=digest, records=rows))


def participant_control(folder, workers, digest):
    """Keep every regional gain, changing only the new sigma multiplier."""
    lock(digest)
    model = read(MODEL)

    def analyze(meta, data):
        return dict(seed=meta["seed"], participant_seed=meta["participantSeed"],
                    matched_sha256=meta["hashes"][0], neutral_sigma_sha256=meta["hashes"][1],
                    metrics=repeat.synthetic(data[1], v5.LEADS))

    rows = panel(folder, [model, dict(model, sigmaGain=1)], "nights", workers, analyze)
    lock(digest)
    write(OUT/"trait-control.json", dict(model_sha256=digest, records=rows))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workers", type=int, choices=range(1, 9), default=4)
    action = parser.add_mutually_exclusive_group()
    action.add_argument("--controls", metavar="SHA256")
    action.add_argument("--trait-control", metavar="SHA256")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="adaptive-") as tmp:
        if args.trait_control:
            participant_control(Path(tmp), args.workers, args.trait_control)
        elif args.controls:
            controls(Path(tmp), args.workers, args.controls)
        else:
            fit(Path(tmp), args.workers)
