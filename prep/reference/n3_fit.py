"""Fit joint N3 morphology and power on development records only.

python -m prep.reference.n3_fit --workers 4
The CLI regenerates bases and writes a candidate. It never replaces the frozen model.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from itertools import product
from pathlib import Path
import subprocess
import tempfile

import numpy as np

from . import n3_observed as obs
from .spectral_fit import ROOT, PLAN as SPECTRAL_PLAN, power_matrix, read, sha, write

PLAN = ROOT / "prep/fixtures/n3_fit_v4.json"
DEVELOPMENT = ROOT / "docs/validation/0.13.0/development-report.json"
OUT = ROOT / "prep/out/phase3"


def grid(plan):
    events = list(product(plan["ratePerMin"], plan["periodScale"], plan["trainProbability"]))
    ne = len(plan["envelopes"])
    choices, vectors = [], []
    for i, j, delta, amp in product(range(ne), range(len(events)), plan["deltaScale"], plan["amplitudeScale"]):
        depth, knot = plan["envelopes"][i]
        rate, period, train = events[j]
        choices.append(dict(ratePerMin=rate, amplitudeScale=amp, periodScale=period,
                            trainProbability=train, envelopeDepth=depth, envelopeKnotS=knot, deltaScale=delta))
        v = np.zeros(2*(ne + len(events)))
        v[2*i:2*i+2] = [1, delta]
        v[2*(ne+j):2*(ne+j)+2] = [1, amp]
        vectors.append(v)
    return choices, np.stack(vectors)


def mixed(v, bases):
    i, j, k, m = np.flatnonzero(v)
    return bases[i] + v[j]*bases[j] + bases[k] + v[m]*bases[m]


def proxy(x):
    f = obs.filtered_features(x)
    quantiles = np.percentile(np.stack(list(f.values())), [50, 90], axis=1)
    result = {f"{name}_p{p}": float(value) for p, row in zip((50, 90), quantiles)
              for name, value in zip(f, row)}
    result["proxy_pass"] = float(np.mean(f["occupancy"] >= obs.R.scalar_value("gate_aasm_n3_min_fraction")))
    return result


def scaled(metrics, target, scales):
    return float(np.mean([abs(metrics[k] - target[k])/scale if metrics[k] is not None else 1.
                          for k, scale in scales.items()]))


def shortlist(choices, scores, size):
    best = {}
    order = sorted(range(len(choices)), key=scores.__getitem__)
    for idx in order:
        c = choices[idx]
        best.setdefault((c["envelopeDepth"], c["envelopeKnotS"], c["periodScale"]), idx)
    if size < len(best):
        raise ValueError("Shortlist cannot represent all envelope and period pairs")
    return list(dict.fromkeys([*best.values(), *order]))[:size]


def evaluate_seed(path, seed, plan, sp, vectors):
    meta = read(path / "basis.json")
    if (meta["seed"] != seed or meta["fs"] != obs.FS or meta["count"] != vectors.shape[1]
            or meta["n"] != plan["trainSeconds"]*obs.FS or not 0 <= meta["error"] < 1e-9):
        raise ValueError("Inconsistent N3 basis")
    bases = np.stack([np.fromfile(path / f"{i}.f64", dtype="<f8").reshape(4, meta["n"])
                      for i in range(meta["count"])])
    matrix = power_matrix(bases, obs.FS, sp["features"])
    powers = np.einsum("bi,efij,bj->bef", vectors, matrix, vectors, optimize=True)
    raw = bases[:, 3].copy().reshape(len(bases), -1, obs.N)
    filt = obs.proxy_filter(raw.reshape(-1, obs.N)).reshape(raw.shape)
    keys = plan["proxyScales"]
    features = [[row[k] for k in keys] for row in (proxy(mixed(v, filt)) for v in vectors)]
    print(f"Scored {len(vectors)} recipes for seed {seed}", flush=True)
    return raw, np.median(powers, axis=1), features, meta["error"]


def development_target(observed):
    roster = read(PLAN.parent / "state_realism_protocol.json")["development_subjects"]
    subjects = observed["subjects"]
    excluded = observed["excluded_below_minimum"]
    expected = [s for s in roster if s not in excluded]
    if (observed["protocol_sha256"] != sha(obs.PLAN_PATH) or observed["protocol"] != obs.PLAN
            or observed["cohort"] != "development" or observed["source_pairs_verified"] != len(roster)
            or observed["n_participants"] != len(expected) or len(expected) + len(excluded) != len(roster)
            or [row["subject"] for row in subjects] != expected
            or observed["n_epochs"] != sum(row["metrics"]["n_epochs"] for row in subjects)
            or observed["summary"] != obs.summarize([r["metrics"] for r in subjects])):
        raise ValueError("Inconsistent development roster or slow-wave measurements")
    return observed["summary"]


def run_search(base):
    plan, sp = read(PLAN), read(SPECTRAL_PLAN)
    target = development_target(read(obs.OUT))
    reference = read(DEVELOPMENT)["states"]["n3"]["qc"]["typical"]
    powers = np.array([reference[k] for k in sp["features"]])
    choices, vectors = grid(plan)
    raw, spect, proxy_rows, errors = zip(*(evaluate_seed(base / str(s), s, plan, sp, vectors)
                                         for s in plan["trainSeeds"]))
    power = np.median(spect, axis=0)
    spectra = np.average(np.abs(np.log(power/powers)), axis=-1, weights=sp["weights"])
    scales = plan["proxyScales"]
    proxy_medians = np.median(proxy_rows, axis=0)
    proximity = np.array([scaled(dict(zip(scales, row)), target, scales) for row in proxy_medians])
    screen = (spectra + proximity)/2
    if not np.isfinite(screen).all():
        raise ValueError("Invalid screening loss")
    ids = shortlist(choices, screen, plan["shortlist"])
    ranked = []
    for i in ids:
        metrics = obs.summarize([obs.measure(mixed(vectors[i], b)) for b in raw])
        np.testing.assert_allclose([metrics[k] for k in scales], proxy_medians[i], rtol=1e-8, atol=1e-9)
        detection = scaled(metrics, target, plan["detectorScales"])
        ranked.append(dict(index=i, recipe=choices[i], screening=screen[i], spectral=spectra[i],
                           proxy=proximity[i], detector=detection, score=.7*screen[i]+.3*detection,
                           power=dict(zip(sp["features"], power[i])), metrics=metrics))
    ranked.sort(key=lambda x: (x["score"], x["index"]))
    hashes = {p.name: sha(p) for p in (PLAN, SPECTRAL_PLAN, obs.PLAN_PATH, DEVELOPMENT, obs.OUT)}
    candidate = dict(id="hmc-v4", stage="frozen", recipe=ranked[0]["recipe"], inputs=hashes)
    write(OUT / "fit.json", dict(protocol=plan, inputs=hashes, combinations=len(choices),
                                max_basis_error_uv=max(errors), best_screening=float(screen.min()),
                                target_power=dict(zip(sp["features"], powers)), target_metrics=target,
                                shortlist=ranked))
    write(OUT / "candidate.json", candidate)
    print(candidate, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workers", type=int, default=4)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="n3-fit-") as folder:
        base = Path(folder)

        def generate(seed):
            subprocess.run(["node", "--experimental-strip-types", "--no-warnings",
                            "prep/reference/n3_basis.mts", str(seed), str(base/str(seed))],
                           cwd=ROOT, check=True)
        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            list(pool.map(generate, read(PLAN)["trainSeeds"]))
        run_search(base)


if __name__ == "__main__":
    main()
