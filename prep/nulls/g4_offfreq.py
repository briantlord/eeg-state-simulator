"""G4's matched null -- does respiration reach chi-hat at f2?

This is the arm the harness spec is really about: "it catches the failure mode the generator is
most likely to produce: modulating filter coefficients at the respiratory rate creates
sidebands at f +- f_resp, which a coupling estimator will happily report as coupling."

THE NULL IS A MECHANISM TOGGLE, NOT A SURROGATE, and the spec's own sentence explains why a
depth-zero null cannot serve: "zeroing the depth also removes the sidebands." Zeroing
`chi_mod_depth` would leave the respiratory mechanisms running at f2 at full strength, so any
leakage they cause would appear in the null too and mask itself. This null instead removes the
CAUSE -- mechanism (a) off, chi modulation still on at f1 -- so the only thing that differs
between observed and null is whether respiration is running at f2 at all.

Three frequencies are checked, not one. The sidebands f2 +- f1 are intermodulation products and
need energy at BOTH frequencies to exist; D12 called this arm vacuous for exactly that reason,
because until P11 mechanism (a) was not built and there was nothing at f2 to intermodulate with.
This is the first run in which the arm can say anything.

TWO-SIDED, DELIBERATELY. A one-sided test would treat "the artifact SUPPRESSES the f2 line" as
a pass, and a suppression that large would be just as much evidence that the artifact is
reaching the estimator.

The registered rule compares the median absolute paired difference in depth
with the fixed detection floor. We also report the complex coefficient change,
which can reveal phase changes even when the two magnitudes are equal.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np

from ..spec import GateSpec, ScalarMetric
from .. import registry as R
from ..gates.g4_offfreq import measure, paired_sign_test

SPEC = GateSpec(
    id="G4",
    title="Respiration–χ leakage null — respiration at f₂ must not reach χ̂",
    gate_class="C",
    runtime_tier="fast",
    failable=True,
    depends_on=("G2",),
    criterion_key="gate_g4_seed_aggregation",
    criterion_inputs=("g4_f1", "g4_f2", "chi_est_mdd_resp"),
    requires_tools=(),
    claim="Tests increases and decreases in line depth against a fixed practical floor. "
    "The sign test can miss inconsistent effects and pure phase changes. "
    "A pass does not establish equivalence.",
)


def paired_effect(o: np.ndarray, u: np.ndarray) -> float:
    """Use the preregistered median absolute difference for either direction."""
    return float(np.median(np.abs(o - u)))


def _median_interval(values: np.ndarray) -> dict[str, Any] | None:
    """Distribution-free central interval with at least 95% coverage for the median."""
    from math import comb
    n = len(values)
    ordered = np.sort(values)
    tail = 0.0
    interval = None
    for k in range(n // 2):
        tail += comb(n, k) / 2**n
        if 2 * tail > 0.05:
            break
        interval = {"low": float(ordered[k]), "high": float(ordered[-k-1]),
                    "coverage": 1 - 2 * tail}
    return interval


def run(seeds: list[int], params: dict[str, Any]) -> tuple[ScalarMetric, bool, str, dict]:
    cached = params.get("_g4_pair")
    m = cached[1] if cached and cached[0] == tuple(seeds) else measure(seeds, Path(params["out_root"]))
    used, f1, f2 = m["seeds"], m["f1"], m["f2"]
    n = len(used)
    obs = m["rows"]["observed"]
    nol = m["rows"]["null_leak"]
    if not n or len(obs) != n or len(nol) != n:
        raise ValueError("G4 requires a pair of traces for every seed")
    floor = R.scalar_value("chi_est_mdd_resp")
    checks: dict[str, dict] = {}
    for name, f in (("f2", f2), ("f2-f1", f2 - f1), ("f2+f1", f2 + f1)):
        o = np.array([r[str(f)] for r in obs])
        u = np.array([r[str(f)] for r in nol])
        k, n_eff, p = paired_sign_test(o, u, two_sided=True)
        effect = paired_effect(o, u)
        checks[name] = {
            "freq": f, "k": k, "n": n_eff, "p": p, "effect": effect,
            "material": effect > floor, "median_signed_change": float(np.median(o - u)),
            "effect_interval": _median_interval(np.abs(o - u)),
            "median_obs": float(np.median(o)), "median_null": float(np.median(u)),
        }
        if all("lines" in row for row in obs + nol):
            def coefficients(rows):
                return np.array([[r["lines"][str(f)][axis] for axis in ("cos", "sin")] for r in rows])
            delta = coefficients(obs) - coefficients(nol)
            if not np.isfinite(delta).all():
                raise ValueError("G4 requires finite paired line coefficients")
            distances = np.linalg.norm(delta, axis=1)
            checks[name]["complex_change"] = {
                "median_magnitude": float(np.median(distances)),
                "magnitude_interval": _median_interval(distances),
                "cos_sin_per_seed": dict(zip(used, delta.tolist())),
            }

    failed = [name for name, c in checks.items() if c["p"] < 0.05 and c["material"]]
    passed = not failed
    detail = " | ".join(
        f"{name} {c['k']}/{c['n']} (two-sided p={c['p']:.3g}, median absolute depth "
        f"change {c['effect']:.5g})" for name, c in checks.items()
    )
    detail += f". Fails when p < 0.05 and change > {floor:.3f}. "
    detail += "No material directional difference detected." if passed else "Failed at " + ", ".join(failed)
    return (
        ScalarMetric(per_seed={s: float(r[str(f2)]) for s, r in zip(used, obs)},
                     unit="chi modulation depth at f2"),
        passed,
        detail,
        {"n_seeds": n, "checks": checks, "effect_floor": floor,
         "effect_definition": "median absolute paired difference in line depth",
         "complex_change_role": "descriptive only"},
    )
