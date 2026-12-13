"""Fit only to the published development summaries, then run paired controls."""
from concurrent.futures import ThreadPoolExecutor
from itertools import product
from pathlib import Path
import argparse
import subprocess
import tempfile

from . import regional_fit as v5
from . import traveling_metrics as timing
import numpy as np
from .spectral_fit import ROOT, read, write, sha

PLAN_PATH = ROOT / "prep/fixtures/traveling_fit_v6.json"
MODEL = ROOT / "prep/fixtures/traveling_model_v6.json"
PLAN = read(PLAN_PATH)
OUT = ROOT / "prep/out/phase5"
ARCHIVE = ROOT / "docs/validation/0.16.0"
DEV = ROOT / "docs/validation/0.15.0/development.json"
KEYS = ["flatten", "sigmaMix", "waveShare"]
NAMES = ["v5", "wave", "sigma", "sigma_wave", "modes", "modes_wave", "modes_sigma", "v6"]


def grid(recipe=None):
    groups = [PLAN[k] if recipe is None else [0, recipe[k]] for k in KEYS]
    return [{**PLAN["fixed"], **dict(zip(KEYS, vals))} for vals in product(*groups)]


def lock(digest):
    model = read(MODEL)
    if (sha(MODEL) != digest or model["id"] != "traveling-v6" or model["stage"] != "frozen"
            or model["inputs"] != inputs() or model["recipe"] not in grid()
            or not all(model["recipe"][k] > 0 for k in KEYS)):
        raise ValueError("Wrong traveling model, protocol or training inputs")
    return model["recipe"]


def inputs():
    return {p.name:sha(p) for p in [PLAN_PATH, v5.MODEL, DEV, v5.PLAN_PATH, v5.HMC,
                                   v5.earlier.DEVELOPMENT, v5.earlier.PLAN, v5.earlier.SPECTRAL_PLAN]}


def panel(folder, recipes, partition, workers):
    if PLAN["seconds"] != v5.PLAN["trainSeconds"] or PLAN["seconds"] != v5.PLAN["evalSeconds"]:
        raise ValueError("Unexpected analysis duration")
    path = folder / "input.json"
    write(path, dict(partition=partition,recipes=recipes))

    def run(seed):
        dest = folder / str(seed)
        subprocess.run(["node","--experimental-strip-types","--no-warnings","prep/reference/traveling_panel.mts",
                        str(seed),str(dest),str(path)], cwd=ROOT, check=True)
        rows = v5.measure_seed(dest,seed,recipes,partition,waves=True)
        if partition == "evaluation":
            for i,row in enumerate(rows):
                # These raw files were just verified against the panel metadata.
                signal = np.fromfile(dest / f"{i}.f64", dtype="<f8").reshape(len(v5.LEADS),-1)
                car = v5.scalp.sm.prepare_continuous(signal,v5.LEADS,v5.scalp.FS)
                details = timing.measure(car.reshape(len(v5.SCALP),-1,v5.scalp.SAMPLES).transpose(1,0,2))
                row["timing"] = details["metrics"]
                row["matrix"] = details["covariance"]
        print(partition, seed, "verified", len(rows), flush=True)
        return rows

    import yasa  # noqa: F401 - initialize detection dependencies before workers
    with ThreadPoolExecutor(max_workers=workers) as pool:
        batches = list(pool.map(run, PLAN[partition]))
    return list(zip(*batches, strict=True))


def score(v, target, hmc):
    return (.45 * v5.spatial_loss(v,target) + .15 * abs(v["effective_rank"]-target["effective_rank"])/3
            + .10 * abs(v["sigma_log_power_corr"]-target["sigma_log_power_corr"])/.5 + .30 * hmc["joint"])


def fit(folder, workers):
    target = v5.check_development(read(DEV))
    options = grid()
    runs = panel(folder,options,"train",workers)
    results = []
    for recipe,rows in zip(options,runs,strict=True):
        s = v5.median(rows,"observed")
        m = v5.median(rows,"hmc")
        hmc = v5.hmc_loss(m)
        results.append(dict(recipe=recipe, spatial=v5.spatial_loss(s,target), hmc=hmc,
                            loss=score(s,target,hmc), descriptors={k:s[k] for k in v5.PLAN["scales"]},
                            rate=m["sw_min"], power=m["total_uv2"], hashes=[r["epoch_sha256"] for r in rows]))
    key = lambda i: results[i]["loss"]
    active = [i for i,r in enumerate(options) if all(r[k]>0 for k in KEYS)]
    chosen = min(active,key=key)
    full = min(range(len(options)),key=key)
    model = dict(id="traveling-v6",stage="frozen",recipe=options[chosen],inputs=inputs())
    write(OUT/"fit.json",dict(protocol=PLAN,results=results,selected=chosen,unrestricted=full,candidate=model))
    write(OUT/"candidate.json",model)
    for i in (0,chosen,full):
        print(i,options[i],results[i]["loss"])


def controls(folder,workers,digest):
    options = grid(lock(digest))
    runs = panel(folder,options,"evaluation",workers)
    stages, matrices = {}, {}
    for name,recipe,rows in zip(NAMES,options,runs,strict=True):
        matrices[name] = {band:np.mean([r["matrix"][band] for r in rows],axis=0).tolist()
                          for band in timing.MATRICES}
        stages[name] = dict(recipe=recipe,controlled=v5.median(rows,"controlled"),
                            observed=v5.median(rows,"observed"),hmc=v5.median(rows,"hmc"),
                            checks=[{k:v for k,v in r.items() if k not in ("controlled","observed","hmc","matrix")}
                                    for r in rows])
    write(OUT/"controls.json",dict(model_sha256=digest,stages=stages))
    write(OUT/"matrices.json",dict(version=timing.VERSION,controls_sha256=sha(OUT/"controls.json"),
                                   matrices=matrices))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workers",type=int,choices=range(1,9),default=4)
    parser.add_argument("--controls",metavar="SHA256")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="traveling-") as folder:
        if args.controls:
            controls(Path(folder),args.workers,args.controls)
        else:
            fit(Path(folder),args.workers)
