"""Shared measurement path for G1a and G1b.

G1a and G1b are SEPARATE GATES in the frozen ledger, with separate criterion rows and separate
nulls, because they recover DIFFERENT QUANTITIES -- knee mode over 1-45 Hz versus fixed mode
over 30-45 Hz. Seam 7 enforces that distinction in the TypeScript with an exponent brand
carrying (value, band, mode); the ledger enforces it here by refusing to let them be one gate.

They do, however, read the same spectrum. This module holds the path they share -- export, PSD,
both fits -- so the two gates cannot drift into measuring different signals and calling the
difference an estimator property. It declares no SPEC and is skipped by module discovery.
"""
from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

import numpy as np
from scipy import signal as sps

from ..epochio import generate
from ..runner import rmtree_robust
from .. import registry as R

CHANNEL = "Pz"
EPOCHS = 10

# REM has a single background component. N3 combines populations with distinct knees.
_BRIDGE = Path(__file__).resolve().parents[1] / "reference" / "g1_component.mts"
STATES = ("rem", "n3")


def welch_psd(x: np.ndarray, fs: float) -> tuple[np.ndarray, np.ndarray]:
    """Welch PSD at the resolution the fit bands need.

    4 s segments: the 1–45 Hz fit needs several bins below 2 Hz to constrain the knee, and 1 s
    segments leave it fitting a corner from two points.
    """
    nper = int(4 * fs)
    f, p = sps.welch(x, fs=fs, nperseg=nper, noverlap=nper // 2)
    return f, p


def fit_knee(f: np.ndarray, p: np.ndarray) -> dict[str, float]:
    """The same external fit for individual sources and full mixtures."""
    from specparam import SpectralModel

    knee = SpectralModel(aperiodic_mode="knee", verbose=False)
    knee.fit(f, p, list(R.band_edges("fit_band_broad")))
    kp = dict(zip(knee.modes.aperiodic.params.labels, knee.get_params("aperiodic")))
    return {"g1a_chi": float(kp["exponent"]), "g1a_knee": float(kp["knee"])}


def fit_both(f: np.ndarray, p: np.ndarray) -> dict[str, float]:
    """The two modes have different parameter labels. Fit both on the same spectrum."""
    from specparam import SpectralModel

    out = fit_knee(f, p)
    fixed = SpectralModel(aperiodic_mode="fixed", verbose=False)
    fixed.fit(f, p, list(R.band_edges("fit_band_narrow")))
    fp = dict(zip(fixed.modes.aperiodic.params.labels, fixed.get_params("aperiodic")))
    out["g1b_chi"] = float(fp["exponent"])
    return out


def truth_from_sidecar(run_dir: Path) -> dict[str, Any]:
    t = json.loads((run_dir / "epoch_00000/sidecar.json").read_text(encoding="utf8"))["truth"]
    components = []
    for component in t["aperiodicComponents"]:
        chi = float(component["chi"])
        knee = float(component["knee"])
        share = float(component["rmsFraction"])
        if not np.isfinite([chi, knee, share]).all() or chi <= 0 or knee <= 0 or not 0 <= share <= 1:
            raise ValueError("Invalid aperiodic component")
        if share > 0:
            components.append({"chi": chi, "knee": knee, "knee_hz": knee_hz(knee, chi),
                               "variance_share": share})
    if not np.isclose(sum(c["variance_share"] for c in components), 1.0):
        raise ValueError("Aperiodic variance shares must sum to one")
    if len({c["chi"] for c in components}) != 1:
        raise ValueError("G1 exponent errors require a common asymptotic exponent")
    return {"chi": components[0]["chi"], "aperiodic_components": components}


def isolated_source(seed: int, state: str, index: int, component: dict[str, float],
                    fs: float, samples: int) -> np.ndarray:
    """Single-source control using the simulator's TypeScript generator."""
    command = ["node", "--experimental-strip-types", "--no-warnings", str(_BRIDGE),
               str(seed), str(samples), str(fs), str(component["chi"]), str(component["knee"]),
               f"g1/{state}/component/{index}"]
    result = subprocess.run(command, capture_output=True)
    if result.returncode:
        raise RuntimeError(result.stderr.decode("utf8", errors="replace")[:800])
    x = np.frombuffer(result.stdout, dtype="<f8")
    if len(x) != samples or not np.isfinite(x).all():
        raise ValueError("Invalid isolated G1 source")
    return x


def knee_hz(knee_param: float, chi: float) -> float:
    """Knee frequency from specparam's knee PARAMETER: f = k^(1/chi).

    Returns NaN rather than a complex number when k <= 0. A negative fitted k means the model
    found no corner — which is the correct answer when the injected knee is outside the fit
    band — and `(-0.3) ** (1/1.66)` is a complex number that then propagates into a report as
    "-0.3+0.6j Hz". Python will do that silently; the guard is here so it cannot.
    """
    if knee_param <= 0 or chi <= 0:
        return float("nan")
    return float(knee_param ** (1.0 / chi))


def measure(seeds: list[int], out_root: Path, state: str) -> list[dict[str, Any]]:
    work = out_root / "g1" / state
    rmtree_robust(work)
    fs = R.scalar_value("fs")

    rows: list[dict[str, Any]] = []
    for s in seeds:
        run_ = generate(work / f"s{s}", seed=s, state=state, epochs=EPOCHS)
        sig, ch = run_.concatenated()
        f, p = welch_psd(sig[ch.index(CHANNEL)], fs)
        r: dict[str, Any] = fit_both(f, p)
        r.update(truth_from_sidecar(run_.path))
        if rows and rows[0]["aperiodic_components"] != r["aperiodic_components"]:
            raise ValueError("Aperiodic component truth changed between fixture seeds")
        r["seed"] = s
        rows.append(r)
    return rows


def rows_for(seeds: list[int], params: dict[str, Any], state: str) -> list[dict[str, Any]]:
    """Share spectra between G1a and G1b only within this runner invocation."""
    cache = params.setdefault("_g1_rows", {})
    key = state, tuple(seeds)
    if key not in cache:
        cache[key] = measure(seeds, Path(params["out_root"]), state)
    return cache[key]


def error_stats(rows: list[dict[str, float]], which: str) -> dict[str, float]:
    """Recovery error for one estimator. `which` is 'g1a_chi' or 'g1b_chi'."""
    err = np.array([r[which] - r["chi"] for r in rows])
    return {
        "median_error": float(np.median(err)),
        "iqr": float(np.subtract(*np.percentile(err, [75, 25]))),
        "injected_chi": float(rows[0]["chi"]),
    }


def white_noise_fits(seeds: list[int], n_seeds: int, fs: float) -> list[dict[str, float]]:
    """Both fits on synthetic white noise -- the shared body of G1a's and G1b's nulls.

    White noise is synthesised rather than exported because no generated state has chi = 0, and
    inventing one to satisfy a gate would be the circularity section 1 prohibits. It runs
    through this module's own `welch_psd` and `fit_both`, deliberately: a null that called
    specparam directly would test specparam, which needs no testing from us.
    """
    used = list(seeds[:n_seeds])
    if len(used) < n_seeds:
        base = max(seeds) if seeds else 1000
        used += [base + 1 + i for i in range(n_seeds - len(used))]

    out = []
    for s in used:
        rng = np.random.default_rng(s)
        f, p = welch_psd(rng.standard_normal(int(300 * fs)), fs)
        r = fit_both(f, p)
        r["seed"] = s
        out.append(r)
    return out
