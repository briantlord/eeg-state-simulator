"""Fixed spatial operators and paired-night amplitude estimation for adaptive-v7."""
import json
from pathlib import Path

import numpy as np

from .spatial_metrics import SCALP

ROOT = Path(__file__).resolve().parents[2]
FIX = ROOT / "prep/fixtures"
PLAN = json.loads((FIX / "adaptive_fit_v7.json").read_bytes())
MODEL = ROOT / "data/models/adaptive_model_v7.json"
PROJECTION = ROOT / "data/projection_10_20.json"
N = len(SCALP)
P = np.eye(N) - np.ones((N, N)) / N
LEADS = ["frontal_sigma_uv2", "posterior_sigma_uv2"]


def paths():
    """Ridge project pole and vertex templates onto three signed mode families.

    Fix the signs to an anterior positive and posterior negative pole. The
    returned 21-channel maps share the scalp reference, including at A1/A2.
    """
    d = json.loads(PROJECTION.read_bytes())
    assert d["channels"] == [*SCALP, "A1", "A2"]
    maps = []
    for patch, poles, sign in [("delta", ("Fp1", "Fp2"), 1),
                               ("isf_sensorimotor", ("Cz",), 1),
                               ("isf_posterior", ("O1", "O2"), -1)]:
        modes = np.array([v["weights"] for k, v in d["generators"].items()
                          if k == patch or k.startswith(patch + "_m")]).T
        assert modes.shape == (N + 2, 7)
        modes -= modes[:N].mean(axis=0)
        y = np.array([sign if label in poles else 0 for label in SCALP])
        a = modes[:N]
        gram = a.T @ a
        reg = np.eye(len(gram)) * PLAN["fixed"]["ridge"] * np.trace(gram) / len(gram)
        w = modes @ np.linalg.solve(gram + reg, a.T @ y)
        maps.append((w / w[:N].std()).round(12).tolist())
    return maps


def provisional():
    zeros = np.zeros((N, N)).tolist()
    return dict(id="adaptive-v7", stage="development",
                recipe=dict(PLAN["fixed"], sigmaSpread=.2, deltaBlend=0, sigmaBlend=0, waveUv=0),
                matrices=dict(delta=zeros, sigma=zeros, paths=paths()))


def correction(source, target, shrinkage):
    """Symmetric Gaussian transport on a regularized trace-one CAR subspace.

    Give the common direction equal dummy variance on both sides and remove
    it again after solving. Return the additive residual from identity.
    """
    if not 0 < shrinkage < 1:
        raise ValueError("Need positive shrinkage below one")

    def regularize(m):
        x = np.asarray(m)
        if (x.shape != P.shape or not np.isfinite(x).all() or np.max(np.abs(x - x.T)) > 1e-8
                or abs(x.trace() - 1) > 1e-7 or np.linalg.eigvalsh(x)[0] < -1e-8
                or np.max(abs(x.sum(axis=0))) > 1e-5):
            raise ValueError("Expected trace-one CAR covariance")
        return (1-shrinkage) * P @ x @ P + shrinkage * P/(N-1) + (np.eye(N)-P)

    def root(m):
        w, u = np.linalg.eigh(m)
        return (u * np.sqrt(w)) @ u.T

    a, b = regularize(source), regularize(target)
    s = root(a)
    inv = np.linalg.inv(s)
    t = inv @ root(s @ b @ s) @ inv
    if not np.allclose(t @ a @ t.T, b, atol=1e-10):
        raise ArithmeticError("Inexact transport")
    return (P @ (t - np.eye(N)) @ P).round(12).tolist()


def sigma_fit(nights, before, after):
    """Calibrate the common log-amplitude trait against both bipolar leads."""
    included = nights["primary"]["included"]
    rows = [r for r in nights["records"] if r["subject"] in included]
    if (nights["cohort"] != "development" or len(rows) < 3
            or [r["subject"] for r in rows] != included or len(set(included)) != len(included)):
        raise ValueError("Missing paired development nights")
    powers = np.array([[[n["measures"]["primary"][k] for k in LEADS] for n in r["nights"]] for r in rows])
    cov = [float(np.cov(np.log(pair).T)[0, 1]) for pair in powers.transpose(2, 0, 1)]
    fixed = PLAN["sigma"]
    elasticity = np.log(np.array(after) / np.array(before)) / (2*np.log(fixed["calibrationGain"]))
    response = float(np.median(elasticity))
    z, weights = np.polynomial.hermite.hermgauss(64)
    bounded_sd = float(np.sqrt(weights @ (2*np.tanh(z/np.sqrt(2)))**2 / np.sqrt(np.pi)))
    if not np.isfinite(cov).all() or not (response > 0 and np.isfinite(response)):
        raise ValueError("Invalid stable sigma estimate or gain response")
    raw = float(np.sqrt(max(0, np.mean(cov))) / (2*response*bounded_sd))
    spread = round(min(fixed["maximum"], max(fixed["minimum"], raw)), fixed["precision"])
    return dict(included=included, cross_night_log_power_cov=cov, leads=LEADS, elasticity=elasticity.tolist(),
                response=response, bounded_normal_sd=bounded_sd, raw=raw, sigmaSpread=spread)
