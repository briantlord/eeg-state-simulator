"""Held-out ANPHY-Sleep N3 evaluation for frozen adaptive-v7.

    python -m prep.reference.scalp_v7 --cache CACHE --fetch --workers 3
    python -m prep.reference.scalp_v7 --cache CACHE --measure --model-sha256 HEX

Use an external cache with 36 GB free and requirements-anphy.txt. The first
command downloads and verifies opaque files. The second works offline,
rechecks the original archives, and exports only derived measurements.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from zipfile import ZipFile

import numpy as np

from . import regional_human as rh, scalp_v6 as prior, traveling_metrics as timing
from .fetch_anphy import ARTIFACT, Remote, acquire
from .fetch_anphy_v2 import _extract_one
from .frozen_models import MODELS

PLAN_PATH = rh.PREP / "fixtures/scalp_v7.json"
PLAN = json.loads(PLAN_PATH.read_text(encoding="utf8"))
PLAN_SHA256 = "ed81b4f501db7bbe668989df0fd0be570e470c7388bd54d0469507bd6a873a09"
MODEL = MODELS / "adaptive_model_v7.json"
OUT = rh.PREP / "out/phase6/scalp.json"
SUBJECTS = ("EPCTL22", "EPCTL24", "EPCTL25", "EPCTL26")
# Original EDF members of the OSF archives pinned by the preflight plan.
EDF_SHA256 = {
    "EPCTL22": "d6a241df8348d96b29febc80440163ff83bec15dce10314a5784f742ec499cb8",
    "EPCTL24": "03cfc43a42d02ff5cc1980b72b1381733c7212d87cb6b9925b199dd295f55656",
    "EPCTL25": "89e438c276ead9b1fd7a12fd58fb22c7fc1ff8ffcdc31006ca6ec40b9c573319",
    "EPCTL26": "300b5017616feca30e268cab2ab0513a51327dc55433d9cfb606446eb94c1c9e",
}


def _check_roster(plan):
    # Pin every path, header, score, exclusion, archive checksum and onset.
    data = PLAN_PATH.read_bytes()
    if (sha256(data).hexdigest() != PLAN_SHA256 or json.loads(data) != plan
            or tuple(r["subject"] for r in plan["recordings"]) != SUBJECTS
            or tuple(plan["excluded"]) != ("EPCTL23",) or tuple(EDF_SHA256) != SUBJECTS
            or plan["artifact_sha256"] != ARTIFACT.sha256 or plan["model"] != MODEL.name):
        raise ValueError("Unexpected ANPHY-Sleep roster or source plan")


def _lock(model_sha256):
    data = MODEL.read_bytes() if MODEL.is_file() and not MODEL.is_symlink() else b""
    if not data or sha256(data).hexdigest() != model_sha256:
        raise ValueError("Provide the exact frozen adaptive-v7 model digest")
    model = json.loads(data)
    if (not isinstance(model, dict) or model.get("id") != "adaptive-v7" or model.get("stage") != "frozen"
            or not isinstance(model.get("recipe"), dict) or not model["recipe"]):
        raise ValueError("A frozen adaptive-v7 recipe is required")


def identity():
    return {"protocol": PLAN["id"], "spatial": rh.identity(),
            "timing": rh.pilot._text_digest(timing.__file__), "timing_version": timing.VERSION,
            "preparation": rh.pilot._text_digest(__file__),
            "preparation_v6": rh.pilot._text_digest(prior.__file__)}


def _files(cache, row, verify_only):
    sub = row["subject"]
    source = Remote(row["archive"], row["osf_id"], row["archive_bytes"], row["archive_sha256"])
    path = acquire(cache, source, verify_only)
    folder = prior._folder(cache, sub)
    if not verify_only:
        folder.mkdir(exist_ok=True)
    with ZipFile(path) as archive:
        _extract_one(archive, sub, folder, sub + ".txt", row["score_sha256"], verify_only=verify_only)
        _extract_one(archive, sub, folder, sub + ".edf", EDF_SHA256[sub], verify_only=verify_only,
                     size=row["edf_bytes"])


def fetch(cache, workers=1, *, verify_only=False):
    _check_roster(PLAN)
    cache = Path(cache)
    if not verify_only:
        if cache.resolve().is_relative_to(rh.PREP.parent.resolve()):
            raise ValueError("Use a human EEG cache outside the repository")
        cache.mkdir(exist_ok=True, parents=True)
    acquire(cache, ARTIFACT, verify_only)
    with ThreadPoolExecutor(workers) as pool:
        list(pool.map(lambda row: _files(cache, row, verify_only), PLAN["recordings"]))


def _epochs(cache, row):
    """Reproduce the preflight selection before reading any voltage window."""
    path = cache / row["edf"]
    edf = rh.pilot._ContinuousEDF(path)
    with path.open("rb") as f:
        fixed = f.read(256)
        n = int(fixed[252:256])
        fields = f.read(256 * n)
    if (sha256(fixed + fields).hexdigest() != row["edfHeaderSha256"]
            or fields[16*(n-1):16*n].strip() != b"EDF Annotations"
            or edf.seconds != row["durationS"]):
        raise ValueError("EDF acquisition header differs from preflight")
    width = int(fields[224*n-8:224*n])
    with ZipFile(cache / ARTIFACT.name) as masks:
        starts, counts = rh._screen(masks, cache / row["score"], edf.seconds, row)
    if counts != prior._counts(row) or starts.tolist() != row["starts_s"]:
        raise ValueError("N3 selection differs from preflight")
    return np.stack([rh._window(edf, int(t), width) for t in starts])


def _record(row, checksum):
    return {"subject": row["subject"], "screening": prior._counts(row), "starts_s": row["starts_s"],
            "signal_sha256": EDF_SHA256[row["subject"]], "scoring_sha256": row["score_sha256"],
            "prepared_sha256": checksum}


def measure(cache, model_sha256, workers=1):
    _lock(model_sha256)
    cache = Path(cache)
    signature = identity()
    fetch(cache, workers, verify_only=True)
    _lock(model_sha256)

    def process(row):
        epochs = _epochs(cache, row)
        prior._check_array(epochs)
        # Match the Phase 5 .npy identity without persisting the windows.
        payload = BytesIO()
        np.save(payload, epochs, allow_pickle=False)
        record = _record(row, sha256(payload.getbuffer()).hexdigest())
        return {**record, "timing": timing.measure(epochs), "spatial": rh._unit(epochs)}

    with ThreadPoolExecutor(workers) as pool:
        records = list(pool.map(process, PLAN["recordings"]))
    _lock(model_sha256)
    _check_roster(PLAN)
    if identity() != signature:
        raise ValueError("Measurement code changed during evaluation")
    report = dict(frozen_model_sha256=model_sha256, identity=signature, records=records,
                  source_plan_sha256=PLAN_SHA256)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    prior._publish(OUT, (json.dumps(report, indent=2, allow_nan=False) + "\n").encode())
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--fetch", action="store_true")
    action.add_argument("--verify-only", action="store_true")
    action.add_argument("--measure", action="store_true")
    parser.add_argument("--cache", required=True, type=Path)
    parser.add_argument("--workers", type=int, choices=range(1, 4), default=1)
    parser.add_argument("--model-sha256", type=str.lower)
    args = parser.parse_args()
    if args.measure:
        measure(args.cache, args.model_sha256, args.workers)
        print(f"Measured {len(SUBJECTS)} recordings in {OUT}")
    elif args.model_sha256:
        parser.error("--model-sha256 requires --measure")
    else:
        fetch(args.cache, args.workers, verify_only=args.verify_only)


if __name__ == "__main__":
    main()
