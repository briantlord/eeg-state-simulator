"""G3 compares YASA detections on paired N2 recordings with and without graphoelements.

Both arms synthesize the same events and consume the same random draws. Suppression
omits spindles, K-complexes and slow oscillations from the mix, so this contrast
cannot isolate the effect of spindles alone. The suppressed schedule is counterfactual.

The paired sign test checks whether detections fall with suppression. An additional
bookkeeping bound limits median residual detections as a fraction of the median number
of fast and slow spindles actually injected in the positive arm. We report raw counts
because this ratio has no established physiological cutoff.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np

from ..epochio import generate
from ..runner import rmtree_robust
from ..spec import GateSpec, ScalarMetric
from .. import registry as R
from ..gates.g3_spindles import CHANNEL, EPOCHS, detect, graphoelements_suppressed, injected_spindles
from ..gates.g4_offfreq import paired_sign_test

SPEC = GateSpec(
    id="G3",
    title="Spindle null, YASA detections at Cz with all graphoelements suppressed",
    gate_class="V",
    runtime_tier="slow",
    failable=True,
    depends_on=("G2",),
    criterion_key="gate_g3_null_fp_rate",
    requires_tools=("yasa",),
    claim="Tests whether YASA detections decrease when all graphoelements are removed "
    "from the same background. This contrast does not isolate spindle morphology.",
)

#: "A small fraction of the injected count". A bookkeeping bound; see the module docstring.
MAX_FP_FRACTION = 0.2


def run(seeds: list[int], params: dict[str, Any]) -> tuple[ScalarMetric, bool, str, dict]:
    work = Path(params["out_root"]) / "g3_null"
    rmtree_robust(work)
    fs = R.scalar_value("fs")

    with_ev: list[int] = []
    without: list[int] = []
    injected: list[int] = []
    for s in seeds:
        a = generate(work / f"on_{s}", seed=s, state="n2", epochs=EPOCHS)
        b = generate(work / f"off_{s}", seed=s, state="n2", epochs=EPOCHS,
                     no_graphoelements=True)
        if not graphoelements_suppressed(b) or a.events != b.events:
            raise ValueError(f"G3 null for seed {s} requires suppression of the same event schedule")
        n_injected = len(injected_spindles(a))
        if not n_injected:
            raise ValueError(f"G3 positive fixture for seed {s} has no injected spindles")
        sig_a, ch_a = a.concatenated()
        sig_b, ch_b = b.concatenated()
        if ch_a != ch_b or sig_a.shape != sig_b.shape:
            raise ValueError(f"G3 paired recordings for seed {s} differ in channels or length")
        with_ev.append(len(detect(sig_a[ch_a.index(CHANNEL)], fs)))
        without.append(len(detect(sig_b[ch_b.index(CHANNEL)], fs)))
        injected.append(n_injected)

    # Ties discarded, and here that matters more than anywhere: these are INTEGER detection
    # counts, so two seeds landing on the same count is common rather than a measure-zero
    # coincidence. Counting a tie as a failure would make this arm harder to pass for a reason
    # that has nothing to do with the detector.
    k, n, p = paired_sign_test(np.asarray(with_ev), np.asarray(without))
    paired_ok = p < 0.05

    frac = float(np.median(without)) / float(np.median(injected))
    absolute_ok = frac < MAX_FP_FRACTION
    passed = paired_ok and absolute_ok

    detail = (
        f"n2 @ {CHANNEL}, {EPOCHS} epochs x {len(seeds)} seeds. "
        f"Median detections {np.median(with_ev):g} with events vs "
        f"{np.median(without):g} with all graphoelements suppressed, against "
        f"{np.median(injected):g} injected spindles across both subtypes. "
        f"Paired {k}/{n} non-tied seeds (p={p:.2g}, {'ok' if paired_ok else 'FAIL'}). "
        f"Residual fraction {frac:.3f} of injected (< {MAX_FP_FRACTION} "
        f"{'ok' if absolute_ok else 'FAIL'})."
    )

    return (
        ScalarMetric(per_seed={s: float(v) for s, v in zip(seeds, without)},
                     unit="YASA detections with all graphoelements suppressed"),
        passed,
        detail,
        {"with_events": with_ev, "suppressed": without, "injected": injected,
         "paired": {"k": k, "n": n, "p": p}, "fp_fraction": frac,
         "max_fp_fraction": MAX_FP_FRACTION},
    )
