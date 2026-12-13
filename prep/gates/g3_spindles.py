"""G3: external YASA recovery of all injected spindles, record-only.

Score one continuous record at Cz against every fast and slow spindle with samples in
the recording. Never select by channel membership or the arbitrary inclusion tag.
Overlap >20% of observed duration is an explicit matching convention.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import numpy as np

from ..epochio import generate
from ..runner import rmtree_robust
from ..spec import ScalarMetric
from .. import registry as R
from . import GATE_LEDGER

SPEC = GATE_LEDGER["G3"]

CHANNEL = "Cz"
EPOCHS = 20
SUBTYPES = ("spindle_fast", "spindle_slow")
THRESHOLDS = (0.0,)  # All events only; retain the report container for compatibility.
#: Fraction of an injected event a detection must overlap to count as the same spindle.
#: A matching convention, independent of the physiological parameter registry.
MIN_OVERLAP = 0.2


def match_pairs(
    injected: list[tuple[float, float]], detected: list[tuple[float, float]]
) -> dict[int, int]:
    """Map injection indices to detections once, jointly across both spindle types."""
    used: set[int] = set()
    pairs = {}
    for i, (a0, a1) in enumerate(injected):
        best, best_ov = None, 0.0
        for j, (b0, b1) in enumerate(detected):
            if j in used:
                continue
            ov = min(a1, b1) - max(a0, b0)
            if ov > best_ov:
                best, best_ov = j, ov
        if best is not None and best_ov > MIN_OVERLAP * (a1 - a0):
            used.add(best)
            pairs[i] = best
    return pairs


def match(
    injected: list[tuple[float, float]], detected: list[tuple[float, float]]
) -> tuple[int, set[int]]:
    """Compatibility interface for analyses using the historical greedy matcher."""
    pairs = match_pairs(injected, detected)
    return len(pairs), set(pairs.values())


def detect(x: np.ndarray, fs: float) -> list[tuple[float, float]]:
    """YASA detections as (start, end) seconds. Empty list when it finds nothing."""
    import yasa

    sp = yasa.spindles_detect(x, fs)
    if sp is None:
        return []
    df = sp.summary()
    return [(float(r.Start), float(r.End)) for r in df.itertuples()]


def graphoelements_suppressed(run_) -> bool:
    """Read the run-wide flag, falling back to the sidecar of older exports."""
    options = getattr(run_, "manifest", {}).get("configuration", {}).get("options", {})
    if "suppressGraphoelements" in options:
        return options["suppressGraphoelements"]
    if hasattr(run_, "epoch"):
        return run_.epoch(0).truth.get("graphoelementsSuppressed", False)
    return False


def injected_spindles(run_) -> list[dict]:
    """The null keeps the counterfactual event schedule but injects no event voltage."""
    if graphoelements_suppressed(run_):
        return []
    events = []
    for event in run_.events["events"]:
        if event["type"] not in SUBTYPES:
            continue
        if run_.events.get("schemaVersion", 0) >= 3:
            # Rounding a late onset to the first sample past the end can leave no signal.
            p = event["projection"]
            if p["observedEndSample"] < p["observedStartSample"]:
                raise ValueError("Spindle ends before its first observed sample")
            if p["observedEndSample"] == p["observedStartSample"]:
                continue
        events.append(event)
    return events


def observed_interval(event: dict, fs: float, samples: int) -> tuple[float, float]:
    """Spindles have no travel delays, so their exported sample bounds also apply at Cz."""
    if "projection" in event:
        p = event["projection"]
        if p.get("sampleRateHz", fs) != fs:
            raise ValueError("Spindle sample rate differs from the detector's sample rate")
        start, stop = p["observedStartSample"], p["observedEndSample"]
        if not 0 <= start < stop <= samples:
            raise ValueError("Spindle bounds are outside the recording")
        return start / fs, stop / fs
    # Schema 2 supplied only intended event times.
    return max(0.0, event["onset"]), min(samples / fs, event["onset"] + event["duration"])


def _recovery(injected: int, matched: int) -> dict:
    return {"n_injected": injected, "tp": matched, "recall": matched / injected if injected else None}


def curve(run_, fs: float) -> tuple[list[dict], int]:
    """All-event recovery; random inclusion tags never affect detection scores."""
    sig, ch = run_.concatenated()
    detections = detect(sig[ch.index(CHANNEL)], fs)
    events = injected_spindles(run_)
    inj = [observed_interval(e, fs, sig.shape[1]) for e in events]
    pairs = match_pairs(inj, detections)
    tp = len(pairs)

    def group(indices: list[int]) -> dict:
        return _recovery(len(indices), sum(i in pairs for i in indices))

    # A detection can support only one subtype. No subtype-specific precision can be
    # assigned to unmatched detections because YASA supplies no such classification.
    by_type = {kind: group([i for i, e in enumerate(events) if e["type"] == kind])
               for kind in SUBTYPES}
    membership = n_truncated = peak_to_peak = None
    if run_.events.get("schemaVersion", 0) >= 3:
        n_truncated = sum(e["projection"]["truncated"] for e in events)
        # Describe the isolated contribution at the detector electrode without using
        # amplitude to decide eligibility. This is before referencing or YASA filtering.
        if events:
            gain = run_.epoch(0).truth["graphoelementGain"]
            c = ch.index(CHANNEL)
            amplitudes = [gain * e["projection"]["peakToPeakUv"][c] for e in events]
            peak_to_peak = {}
            for label, matched in (("matched", True), ("missed", False)):
                group_uv = [v for i, v in enumerate(amplitudes) if (i in pairs) == matched]
                peak_to_peak[label] = float(np.median(group_uv)) if group_uv else None
        # Channel labels describe the realized field only in the new schema.
        membership = {label: group([i for i, e in enumerate(events)
                                    if (CHANNEL in e["channels"]) == listed])
                      for label, listed in (("listed", True), ("unlisted", False))}
    precision = tp / len(detections) if detections else 0.0
    recall = tp / len(inj) if inj else 0.0
    f1 = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    scheduled = sum(e["type"] in SUBTYPES for e in run_.events["events"])
    return [{"threshold": 0.0, "n_scheduled": scheduled, "n_injected": len(inj),
             "n_truncated": n_truncated, "n_detected": len(detections),
             "tp": tp, "precision": precision, "recall": recall,
             "f1": f1 if inj else None, "by_subtype": by_type,
             "by_channel_membership": membership,
             "median_isolated_peak_to_peak_uv": peak_to_peak}], len(detections)


def run(seeds: list[int], params: dict[str, Any]) -> tuple[ScalarMetric, bool, str, dict]:
    work = Path(params["out_root"]) / "g3"
    rmtree_robust(work)
    fs = R.scalar_value("fs")

    per_seed: dict[int, float] = {}
    curves: dict[int, list[dict]] = {}
    for s in seeds:
        run_ = generate(work / f"s{s}", seed=s, state="n2", epochs=EPOCHS)
        c, _ = curve(run_, fs)
        if not c[0]["n_injected"]:
            raise ValueError(f"G3 positive fixture for seed {s} has no injected spindles")
        curves[s] = c
        # Score every injected event; do not stratify by the arbitrary tag.
        per_seed[s] = float(c[0]["f1"])

    by_thr = {
        t: float(np.nanmedian([curves[s][i]["f1"] for s in seeds]))
        for i, t in enumerate(THRESHOLDS)
    }

    n_inj = np.median([curves[s][0]["n_injected"] for s in seeds])
    n_det = np.median([curves[s][0]["n_detected"] for s in seeds])
    by_type = {}
    for kind in SUBTYPES:
        rows = [curves[s][0]["by_subtype"][kind] for s in seeds]
        by_type[kind] = _recovery(sum(r["n_injected"] for r in rows), sum(r["tp"] for r in rows))
    counts = ", ".join(f"{kind} {row['tp']}/{row['n_injected']}" for kind, row in by_type.items())

    detail = (
        f"n2 @ {CHANNEL}, {EPOCHS} epochs x {len(seeds)} seeds, median {n_inj:g} injected vs "
        f"{n_det:g} detected. All-event median F1 {by_thr[0.0]:.3f}. "
        f"Pooled matches were {counts}. RECORD-ONLY. "
        "Neither channel membership nor inclusionTag determines eligibility."
    )

    return (
        ScalarMetric(per_seed=per_seed, unit="F1 vs YASA, all injected events included"),
        True,
        detail,
        {"channel": CHANNEL, "epochs": EPOCHS, "min_overlap": MIN_OVERLAP,
         "eligibility": "All unsuppressed fast and slow spindles with recorded samples, "
                        "including truncated events and weak projections at Cz.",
         "matching": f"greedy one-to-one, overlap >{MIN_OVERLAP:.0%} of observed duration, "
                     "both subtypes together",
         "pooled_by_subtype": by_type, "f1_by_threshold": by_thr, "curves": curves,
         "quality_stratification": "unavailable"},
    )
