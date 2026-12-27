"""Remeasure only the original three ANPHY development nights for Phase 6.

    python -m prep.reference.fetch_anphy_v2 --cohort development --workers 3 --cache CACHE
    python -m prep.reference.adaptive_development --cache CACHE

The published development report fixes both the intervals and the spatial
measurements. Compute timing and spatial summaries from the same samples.
"""
from __future__ import annotations

import argparse
from hashlib import sha256
import json
from pathlib import Path
from zipfile import ZipFile

import numpy as np

from . import fetch_anphy_v2 as sources
from . import regional_human as rh
from . import traveling_metrics as timing
from .anphy_identity import matches_measurement
from .spectral_fit import ROOT, write

BASELINE = ROOT / "docs/validation/0.15.0/development.json"
BASELINE_SHA256 = "8655264d24e7ecb814dee527c5ba65b7d48148bd180f0a8b0b031c7219000889"
OUT = ROOT / "prep/out/phase6/development.json"
SUBJECTS = ("EPCTL04", "EPCTL07", "EPCTL09")
FIELDS = ("subject", "screening", "starts_s", "signal_sha256", "scoring_sha256")


def _baseline():
    text = BASELINE.read_text(encoding="utf8")
    if sha256(text.encode()).hexdigest() != BASELINE_SHA256:
        raise ValueError("Published development report changed")
    old = json.loads(text)
    if (tuple(rh._roster(sources.PLAN, "development")) != SUBJECTS
            or old["cohort"] != "development" or not matches_measurement(old["identity"], rh.identity())
            or old["source_plan_sha256"] != rh.pilot._text_digest(sources.PLAN_PATH)
            or tuple(r["subject"] for r in old["records"]) != SUBJECTS):
        raise ValueError("Unexpected development roster or preprocessing")
    return old["records"]


def _header():
    return {"cohort": "development", "identity": rh.identity(), "source_sha256": BASELINE_SHA256,
            "timing_version": timing.VERSION, "timing_sha256": rh.pilot._text_digest(timing.__file__)}


def _record(cache, masks, original):
    name = original["subject"]
    if name not in SUBJECTS:
        raise ValueError("Expected an original development subject")
    folder = cache / name
    if folder.is_symlink() or folder.resolve().parent != cache.resolve():
        raise ValueError("Unexpected development folder")
    source, spec = sources.ARCHIVES[name], rh.PLAN["records"][name]
    path, score = folder / source.edf, folder / source.score
    if (source.edf_sha256 != original["signal_sha256"] or source.score_sha256 != original["scoring_sha256"]
            or score.is_symlink() or sources.digest(score) != source.score_sha256):
        raise ValueError("Unexpected development recording or scoring")
    sources.verify(path, source.edf_bytes, source.edf_sha256)
    edf = rh.pilot._ContinuousEDF(path)
    with path.open("rb") as f:
        fixed = f.read(256)
        n = int(fixed[252:256])
        fields = f.read(256 * n)
    if (sha256(fixed + fields).hexdigest() != spec["edfHeaderSha256"]
            or fields[16*(n-1):16*n].strip() != b"EDF Annotations"
            or edf.seconds != spec["durationS"]):
        raise ValueError("Unexpected development acquisition header")
    width = int(fields[224*n-8:224*n])
    starts, counts = rh._screen(masks, score, edf.seconds, spec)
    if counts != original["screening"] or starts.tolist() != original["starts_s"]:
        raise ValueError("Selected N3 intervals differ from published development data")
    epochs = np.stack([rh._window(edf, int(t), width) for t in starts])
    if epochs.shape != (10, 19, 7680):
        raise ValueError("Expected ten 30-second, 19-channel epochs")
    return {**{key: original[key] for key in FIELDS},
            "timing": timing.measure(epochs), "spatial": rh._unit(epochs)}


def validate(data):
    """Check input identity, exact agreement with Phase 4, and complete timing pairs."""
    baseline = _baseline()
    header = _header()
    if not matches_measurement({key: data.get(key) for key in header}, header):
        raise ValueError("Unexpected development provenance")
    rows = data.get("records", [])
    if len(rows) != len(baseline):
        raise ValueError("Incomplete development roster")
    expected_pairs = [(i, side) for i in range(10) for side in ("left", "right")]
    for row, original in zip(rows, baseline, strict=True):
        if any(row.get(key) != original[key] for key in FIELDS):
            raise ValueError("Development recording or interval mismatch")
        if row.get("spatial") != {k: v for k, v in original.items() if k not in FIELDS}:
            raise ValueError(f"Spatial results differ from Phase 4 for {original['subject']}")
        unit = row["timing"]
        if (unit["version"] != timing.VERSION or unit["n_epochs"] != 10
                or [(r["epoch"], r["side"]) for r in unit["lags"]] != expected_pairs
                or unit["covariance_epochs"] != dict.fromkeys(timing.MATRICES, 10)
                or any(unit["covariance"][key] is None for key in timing.MATRICES)):
            raise ValueError("Incomplete development timing measurements")
    timing.aggregate([r["timing"] for r in rows])
    json.dumps(data, allow_nan=False)
    return data


def build(cache: Path):
    baseline = _baseline()
    header = _header()
    masks = cache / sources.ARTIFACT.name
    sources.verify(masks, sources.ARTIFACT.size, rh.PLAN["artifactZipSha256"])
    records = []
    with ZipFile(masks) as archive:
        for original in baseline:
            records.append(_record(cache, archive, original))
            print(f"Verified and measured {original['subject']}", flush=True)
    return validate({**header, "records": records})


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, required=True)
    args = parser.parse_args()
    write(OUT, build(args.cache))
    print(f"Wrote {OUT}")


if __name__ == "__main__":
    main()
