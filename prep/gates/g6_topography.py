"""G6 -- topography, structurally. Class C.

"Criteria are STRUCTURAL rather than ratio-based, so the gate needs no invented threshold:
argmax over electrode positions requires no tolerance. That matters because Tier 0 ships
hand-tuned sigma values, and a ratio gate would need an invented threshold to test invented
parameters."

THE GATE IS ONLY MEANINGFUL BECAUSE THE TWO SIDES ARE INDEPENDENT. The DATA is the projection
weight vector, read from the epoch sidecar, which is where seam 3 put it. The EXPECTATION is
`topo_expect_*`, standing `literature`, sourced to AASM. Read the expected electrode from the
same file that places the Gaussian and the gate tests that `argmax` works -- nothing more.
Every `topo_centre_*` and `topo_sigma_*` row carries `constrained_by: must not be derived from
topo_expect_*` for this reason, and the registry enforces it.

So G6 compares the projection file against clinical convention, which is a real comparison, and
it is the only Tier 0 gate that reaches outside the project for its expectation without needing
a tolerance to do it.

The historical `gate_alpha_ratio` bound concerns template weights. Both the absolute
leading-mode ratio and the independent-mode model power ratio are descriptive only.
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np

from ..epochio import generate
from ..runner import rmtree_robust
from ..spec import GateSpec, ScalarMetric
from .. import registry as R

SPEC = GateSpec(
    id="G6",
    title="Topography — argmax matches the literature expectation, not the projection file",
    gate_class="C",
    runtime_tier="fast",
    failable=True,
    depends_on=("G2",),
    criterion_key="gate_topography",
    requires_tools=(),
    provenance_keys=("topo_expect_spindle_fast", "topo_expect_kc", "topo_expect_alpha"),
    claim="Compares the projection file against AASM's stated maxima — the two sides are "
    "independent by registry constraint. Structural: says the topography is centred in the "
    "right place, not that its width or shape is right. Every sigma is still invented.",
)

#: Generator -> the registry row holding its independent expectation. `alpha` is checked in
#: wake_ec and the rest in n2, because that is where each is generated.
EXPECTATIONS = {
    "spindle_fast": ("topo_expect_spindle_fast", "n2"),
    "spindle_slow": ("topo_expect_spindle_slow", "n2"),
    "kc": ("topo_expect_kc", "n2"),
    "alpha": ("topo_expect_alpha", "wake_ec"),
}


def weights_from_sidecar(run_dir: Path) -> tuple[dict[str, list[float]], list[str]]:
    """Read static spatial templates from the epoch sidecar.

    G6 checks the mode templates. Realized event fields are in each event's projection.
    """
    epochs = sorted(p for p in run_dir.iterdir() if p.name.startswith("epoch_"))
    side = json.loads((epochs[0] / "sidecar.json").read_text(encoding="utf8"))
    return side["truth"]["projectionWeights"], side["channels"]


def argmax_channel(weights: list[float], channels: list[str]) -> str:
    return channels[int(np.argmax(np.asarray(weights)))]


def _posterior_frontal(field: np.ndarray, channels: list[str]) -> float | None:
    if field.shape != (len(channels),) or not np.all(np.isfinite(field)):
        raise ValueError("Invalid alpha projection field")
    post = [channels.index(c) for c in ("O1", "O2", "Pz")]
    front = [channels.index(c) for c in ("Fp1", "Fp2", "Fz", "F3", "F4")]
    denominator = float(np.mean(field[front]))
    return float(np.mean(field[post])) / denominator if denominator > 0 else None


def alpha_ratio(weights: list[float], channels: list[str]) -> float | None:
    """Ratio of mean absolute template weights, invariant to field polarity."""
    return _posterior_frontal(np.abs(weights), channels)


def alpha_power_ratio(weights: dict[str, list[float]], channels: list[str]) -> float | None:
    """Expected power ratio for independent equal-variance drives of all alpha modes."""
    modes = [w for key, w in weights.items() if key == "alpha" or key.startswith("alpha_m")]
    return _posterior_frontal(np.sum(np.square(modes), axis=0), channels)


def collect(work: Path, seed: int) -> tuple[dict[str, list[float]], list[str]]:
    """Read each generator's weights FROM THE STATE THAT GENERATES IT.

    A state only lists templates for the generators it used. Collect them across states.
    """
    by_state: dict[str, list[str]] = {}
    for gen, (_key, state) in EXPECTATIONS.items():
        by_state.setdefault(state, []).append(gen)

    weights: dict[str, list[float]] = {}
    channels: list[str] = []
    for state, gens in by_state.items():
        # The sidecar lists generators ACTUALLY used. At the empirically fitted 20% fast-spindle
        # share, a single 30 s N2 epoch can legitimately contain no fast spindle and therefore no
        # spindle_fast projection. Use ten minutes so this structural topography fixture exercises
        # both stochastic spindle systems; the weights themselves remain identical across events.
        run_ = generate(work / f"{state}_s{seed}", seed=seed, state=state, epochs=20)
        w, ch = weights_from_sidecar(run_.path)
        if channels and channels != ch:
            raise ValueError("Inconsistent channel order across G6 exports")
        channels = ch
        for g in gens:
            if g not in w:
                raise KeyError(
                    f"state '{state}' did not apply generator '{g}', so its topography is not "
                    f"in the sidecar. Either EXPECTATIONS routes it to the wrong state, or the "
                    f"generator stopped being produced there."
                )
            weights[g] = w[g]
        if "alpha" in gens:
            weights.update({k: v for k, v in w.items() if k.startswith("alpha_m")})
    return weights, channels


def evaluate(
    weights: dict[str, list[float]], channels: list[str]
) -> tuple[dict[str, dict], bool]:
    """Structural comparison. Shared with the null, which feeds it perturbed weights."""
    results: dict[str, dict] = {}
    ok = True
    for gen, (key, _state) in EXPECTATIONS.items():
        expected = R.electrode_set(key)
        got = argmax_channel(weights[gen], channels)
        hit = got in expected
        results[gen] = {"argmax": got, "expected": expected, "ok": hit, "row": key}
        ok = ok and hit
    return results, ok


def run(seeds: list[int], params: dict[str, Any]) -> tuple[ScalarMetric, bool, str, dict]:
    work = Path(params["out_root"]) / "g6"
    rmtree_robust(work)

    # ONE SEED IS ENOUGH, and saying why matters more than the saving. The projection weights
    # are read from a data file and are IDENTICAL across seeds by construction -- seam 3 exists
    # to make them a property of the montage rather than of a draw. Running twenty seeds would
    # produce twenty identical comparisons and misrepresent that as replication.
    seed = seeds[0]
    weights, channels = collect(work, seed)
    results, passed = evaluate(weights, channels)

    ratio = alpha_ratio(weights["alpha"], channels)
    power_ratio = alpha_power_ratio(weights, channels)
    def show(value: float | None) -> str:
        return "unavailable (zero frontal mean)" if value is None else f"{value:.2f}"
    detail = "; ".join(
        f"{gen} -> {r['argmax']} ({'ok' if r['ok'] else 'FAIL'}, expected one of "
        f"{'/'.join(r['expected'])})"
        for gen, r in results.items()
    )
    detail += (
        f". Alpha posterior/frontal mean absolute template ratio {show(ratio)}, "
        f"model power ratio {show(power_ratio)} for independent equal-variance mode drives. "
        "Static templates, one seed. Both ratios are descriptive."
    )

    return (
        ScalarMetric(per_seed={seed: float(sum(r["ok"] for r in results.values()))},
                     unit="generators with argmax in the expected set"),
        passed,
        detail,
        {"results": results, "alpha_posterior_frontal_ratio": ratio,
         "alpha_posterior_frontal_power_ratio": power_ratio,
         "alpha_modes": [k for k in weights if k == "alpha" or k.startswith("alpha_m")],
         "alpha_ratio_definition": "Mean absolute leading-mode weights, posterior over frontal",
         "alpha_power_definition": "Mean sum of squared mode weights, posterior over frontal",
         **({"alpha_ratio_unavailable_reason": "Zero frontal mean"}
            if ratio is None or power_ratio is None else {})},
    )
