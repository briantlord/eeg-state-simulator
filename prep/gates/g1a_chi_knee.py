"""G1a compares single-source knee recovery with fits to the complete EEG.

A fitted knee for a multi-component background is an effective summary. Each
single-source control uses a separate named stream and the injected spectral
parameters, without spatial mixing, oscillations or sensor noise. The controls
test the same Welch and specparam estimators on the same duration as the record.
All results are descriptive.
"""
from __future__ import annotations

from typing import Any

import numpy as np

from .. import registry as R
from ..spec import ScalarMetric
from . import GATE_LEDGER
from ._g1_common import (CHANNEL, EPOCHS, STATES, error_stats, fit_knee, isolated_source,
                         knee_hz, rows_for, welch_psd)

SPEC = GATE_LEDGER["G1a"]


def _summary(rows: list[dict[str, Any]]) -> dict[str, Any]:
    stats = error_stats(rows, "g1a_chi")
    fitted = {r["seed"]: knee_hz(r["g1a_knee"], r["g1a_chi"]) for r in rows}
    valid = [v for v in fitted.values() if np.isfinite(v)]
    return {
        **stats,
        "median_knee_hz": float(np.median(valid)) if valid else None,
        "n_knee_unrecoverable": len(fitted) - len(valid),
        "knee_hz_per_seed": {s: v if np.isfinite(v) else None for s, v in fitted.items()},
        "chi_per_seed": {r["seed"]: r["g1a_chi"] for r in rows},
        **({"knee_unavailable_reason": "Fit lacks a positive finite knee and exponent"}
           if len(fitted) != len(valid) else {}),
    }


def isolated_recovery(seeds: list[int], state: str, components: list[dict]) -> list[dict]:
    fs = R.scalar_value("fs")
    samples = int(EPOCHS * R.scalar_value("epoch_display") * fs)
    result = []
    for index, c in enumerate(components):
        rows = []
        for seed in seeds:
            x = isolated_source(seed, state, index, c, fs, samples)
            fit = fit_knee(*welch_psd(x, fs))
            rows.append({**fit, "seed": seed, "chi": c["chi"]})
        summary = _summary(rows)
        recovered = summary["median_knee_hz"]
        result.append({**summary, "injected_knee_hz": c["knee_hz"],
                       "median_knee_error_hz": recovered - c["knee_hz"] if recovered is not None else None})
    return result


def run(seeds: list[int], params: dict[str, Any]) -> tuple[ScalarMetric, bool, str, dict]:
    per_state: dict[str, dict] = {}
    parts = []
    lo, hi = R.band_edges("fit_band_broad")
    for st in STATES:
        rows = rows_for(seeds, params, st)
        components = rows[0]["aperiodic_components"]
        stats = _summary(rows)
        single = len(components) == 1
        stats.update({
            "aperiodic_components": components,
            "interpretation": "single_component_background" if single else "effective_mixture_fit",
            "injected_knee_hz": components[0]["knee_hz"] if single else None,
            "knee_in_fit_band": lo <= components[0]["knee_hz"] <= hi if single else None,
            "isolated_component_recovery": isolated_recovery(seeds, st, components),
            "band": [lo, hi], "mode": "knee",
        })
        per_state[st] = stats
        injected = ", ".join(f"{c['knee_hz']:.2f} Hz at {c['variance_share']:.0%}" for c in components)
        fitted = stats["median_knee_hz"]
        estimate = f"{fitted:.2f} Hz" if fitted is not None else "unavailable"
        label = "fitted" if single else "effective mixture"
        parts.append(f"[{st}] source {injected}, {label} knee {estimate}, "
                     f"chi difference {stats['median_error']:+.3f} (IQR {stats['iqr']:.3f})")

    head = rows_for(seeds, params, STATES[0])
    return (
        ScalarMetric(
            per_seed={int(r["seed"]): float(r["g1a_chi"] - r["chi"]) for r in head},
            unit=f"chi difference, knee mode 1-45 Hz ({STATES[0]})",
        ),
        True,
        f"{CHANNEL}, {EPOCHS} epochs x {len(seeds)} seeds. " + " | ".join(parts),
        {"channel": CHANNEL, "epochs": EPOCHS, "states": per_state,
         "control": "Individual TypeScript aperiodic sources at unit RMS, same duration and fit"},
    )
