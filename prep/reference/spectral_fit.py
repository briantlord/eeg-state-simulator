"""Fit source amplitudes and aperiodic timescales without touching reserved recordings.

python -m prep.reference.spectral_fit --workers 4
Every invocation regenerates the TypeScript bases. A fitted candidate goes to prep/out,
never directly to the release fixture. No random draws are shared between fit and evaluation.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
from itertools import product
import json
from pathlib import Path
import subprocess
import tempfile

import numpy as np
from scipy import signal
from .spectral_metrics import _powers, epoch_features

ROOT = Path(__file__).resolve().parents[2]
PLAN = ROOT / "prep/fixtures/spectral_fit_v3.json"
OUT = ROOT / "prep/out/phase2"


def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def read(path):
    return json.loads(path.read_text(encoding="utf8"))


def write(path, payload):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, allow_nan=False) + "\n", encoding="utf8", newline="\n")


def generate_basis(state, seed, dest):
    subprocess.run(["node", "--experimental-strip-types", "--no-warnings",
                    "prep/reference/spectral_basis.mts", state, str(seed), str(dest)],
                   check=True, cwd=ROOT)
    print(f"Generated {state} seed {seed}", flush=True)


def probe_noise(plan, seed, fs, n):
    rng = np.random.default_rng(seed)

    def process(size, band):
        x = signal.sosfiltfilt(signal.butter(2, band, fs=fs, btype="bandpass", output="sos"),
                              rng.standard_normal((size, n)))
        return x / np.sqrt(np.mean(x*x, axis=-1, keepdims=True))
    eye = plan["ocular_rms"] * np.asarray(plan["ocular_load"])[:, None] * process(1, (0.5, 3))
    return eye + plan["drift_rms"] * process(4, (0.2, 1))


def power_matrix(bases, fs, names):
    """Exact quadratic Welch form for each epoch and frequency band, including cross terms."""
    sos = signal.butter(4, (0.3, 35), fs=fs, btype="bandpass", output="sos")
    filtered = signal.sosfiltfilt(sos, bases, axis=-1)
    x = filtered.reshape(len(bases), 4, -1, fs*30).transpose(0, 2, 1, 3)
    f, _, z = signal.stft(x, fs=fs, nperseg=4*fs, noverlap=2*fs, detrend="constant",
                          boundary=None, padded=False, scaling="psd")
    # Double only strictly positive frequencies below Nyquist. DC/Nyquist are outside every band.
    used = (f >= 0.5) & (f <= 30)
    z = z[:, :, :, used, :]
    cospectra = np.einsum("iecft,jecft->eijf", z, z.conj()).real * (2 / (4*z.shape[-1]))
    bands = _powers(f[used], cospectra)
    matrix = np.stack([bands[k.removesuffix("_uv2")] for k in names], axis=1)
    # Independent check against direct time-domain summation and the ordinary Welch estimator.
    coeff = np.linspace(0.1, 1.4, len(bases))
    direct = epoch_features(np.einsum("i,iect->ect", coeff, x), fs, diagnostics=False)
    np.testing.assert_allclose(np.einsum("eijh,j,h->ei", matrix, coeff, coeff),
                               np.stack([direct[k] for k in names], axis=1), rtol=1e-10, atol=1e-10)
    return matrix


def grid(plan, state):
    names = plan["rhythms"][state]
    shapes = plan["shape_by_state"][state]
    choices, vectors = [], []
    for i, shape in enumerate(shapes):
        for bg, *rhythms in product(plan["background_scale"], *[plan["rhythm_scale"] for _ in names]):
            choices.append((shape, bg, rhythms))
            vectors.append([1., *rhythms, *[bg if i == j else 0. for j in range(len(shapes))], 0.])
    return choices, np.asarray(vectors)


def synthetic(plan, state, base):
    choices, vectors = grid(plan, state)
    n = len(choices)
    weights = np.vstack([vectors, vectors.copy()])
    weights[n:, -1] = 1.
    powers, errors = [], []
    recipes = None
    for seed in plan["fit_seeds"]:
        src = base / state / str(seed)
        meta = read(src / "basis.json")
        if (meta["seed"] != seed or meta["state"] != state or meta["names"] != plan["rhythms"][state]
                or meta["shapes"] != plan["shape_by_state"][state] or meta["n"] != plan["fit_seconds"]*meta["fs"]
                or (recipes is not None and recipes != meta["recipes"])):
            raise ValueError("Unexpected or inconsistent basis")
        recipes = meta["recipes"]
        errors.append(meta["error"])
        keys = ["fixed", *meta["names"], *meta["shapes"]]
        arrays = [np.fromfile(src / (key+".f64"), dtype="<f8").reshape(4, meta["n"]) for key in keys]
        arrays.append(probe_noise(plan, seed, meta["fs"], meta["n"]))
        matrix = power_matrix(np.stack(arrays), meta["fs"], plan["features"])
        # Vectors contain fixed, rhythm, background and observation amplitudes in that order.
        values = np.einsum("bi,efij,bj->bef", weights, matrix, weights, optimize=True)
        powers.append(np.median(values, axis=1))
    typical = np.median(powers, axis=0)
    if not np.isfinite(typical).all() or np.min(typical) <= 0:
        raise ValueError("Invalid candidate powers")
    return choices, recipes, typical[:n], typical[n:], max(errors)


def human(plan, data, state, qc):
    roster = read(ROOT / plan["base_protocol"])["development_subjects"]
    if (data["cohort"] != "development" or [row["subject"] for row in data["subjects"]] != roster
            or data["protocol_sha256"] != sha(ROOT / plan["human_selection"])):
        raise ValueError("Expected the complete frozen development roster and protocol")
    folds, subjects = [], []
    for i, person in enumerate(data["subjects"]):
        row = person["states"].get(state)
        if not row or row["n_sampled"] < plan["min_qc_epochs"]:
            continue
        mask = np.asarray(row["qc"], dtype=bool) if qc else np.ones(row["n_sampled"], dtype=bool)
        if mask.sum() < plan["min_qc_epochs"]:
            continue
        subjects.append([float(np.median(np.asarray(row["features"][k])[mask])) for k in plan["features"]])
        folds.append(i % plan["folds"])
    a = np.asarray(subjects)
    if not np.isfinite(a).all() or np.min(a) <= 0 or len(set(folds)) != plan["folds"]:
        raise ValueError("Insufficient positive participant-level measurements")
    return np.asarray(folds), a


def fit_state(plan, data, state, base):
    choices, recipes, clean, stress, error = synthetic(plan, state, base)
    folds, observed = human(plan, data, state, True)
    _, all_observed = human(plan, data, state, False)
    ref = choices.index(("reference", 1, [1]*len(plan["rhythms"][state])))
    def loss(power, subjects):
        target = np.median(subjects, axis=0)
        return np.average(np.abs(np.log(power / target)), axis=-1, weights=plan["weights"])
    penalty = plan["penalty"] * np.sum(np.log([[b, *r] for _, b, r in choices])**2, axis=1)
    def describe(i):
        shape, bg, gains = choices[i]
        return {"shape": shape, "backgroundScale": bg,
                "rhythms": dict(zip(plan["rhythms"][state], gains, strict=True))}
    cv = []
    for fold in range(plan["folds"]):
        best = int(np.argmin(loss(clean, observed[folds != fold]) + penalty))
        test = loss(clean, observed[folds == fold])
        cv.append({"fold": fold, "n": int(sum(folds == fold)), "recipe": describe(best),
                   "reference_loss": float(test[ref]), "candidate_loss": float(test[best])})
    # Use the prespecified four-fold mean. No reserve scores enter this decision.
    improve = np.mean([x["candidate_loss"] - x["reference_loss"] for x in cv]) < 0
    losses = loss(clean, observed)
    objective = losses + penalty
    chosen = int(np.argmin(objective)) if improve else ref
    shape, bg, gains = choices[chosen]
    frozen = {**recipes[shape], "backgroundScale": bg,
              "rhythms": dict(zip(plan["rhythms"][state], gains, strict=True))}
    stress_loss = loss(stress, observed)
    full_loss = loss(clean, all_observed)
    def summary(i):
        return {**describe(i), "selection_loss": float(objective[i]), "qc_loss": float(losses[i]),
                "all_loss": float(full_loss[i]), "stress_vs_qc_loss": float(stress_loss[i])}
    by_shape = [summary(min((i for i, item in enumerate(choices) if item[0] == name),
                            key=lambda i: objective[i])) for name in plan["shape_by_state"][state]]
    near = [entry for entry in by_shape if entry["selection_loss"] <= objective.min()+plan["near_equal_loss"]]
    unscaled = [summary(i) for i, (_, b, r) in enumerate(choices) if b == 1 and all(v == 1 for v in r)]
    return frozen, {"qc_n": len(observed), "all_n": len(all_observed), "grid_size": len(choices),
                    "max_basis_error_uv": error, "target": np.median(observed, axis=0).tolist(),
                    "reference": summary(ref), "selected": summary(chosen), "cv": cv,
                    "cv_improved": bool(improve), "best_per_shape": by_shape, "shape_only": unscaled,
                    "near_shapes": near, "stress_best": summary(int(np.argmin(stress_loss + penalty))),
                    "all_best": summary(int(np.argmin(full_loss + penalty)))}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workers", type=int, default=2, choices=range(1, 9))
    args = parser.parse_args()
    plan = read(PLAN)
    data = read(OUT / "development.json")
    by_state, states = {}, {}
    with tempfile.TemporaryDirectory(prefix="eeg-fit-") as td:
        base = Path(td)
        with ThreadPoolExecutor(args.workers) as pool:
            jobs = [pool.submit(generate_basis, s, seed, base / s / str(seed))
                    for s in plan["states"] for seed in plan["fit_seeds"]]
            for job in jobs:
                job.result()
        for state in plan["states"]:
            states[state], by_state[state] = fit_state(plan, data, state, base)
    save(plan, states, by_state)


def save(plan, states, by_state):
    model = {"id": "hmc-v3", "protocol_sha256": sha(PLAN),
             "selection_sha256": sha(ROOT / plan["human_selection"]), "states": states}
    write(OUT / "candidate.json", model)
    write(OUT / "fit.json", {"model_sha256": sha(OUT / "candidate.json"),
          "development_sha256": sha(OUT / "development.json"), "features": plan["features"],
          "states": by_state})


if __name__ == "__main__":
    main()
