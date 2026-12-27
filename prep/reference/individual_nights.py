"""Measure the remaining independent Sleep Cassette pairs for individual-v8.

    python -m prep.reference.individual_nights --cache CACHE --fetch
    python -m prep.reference.individual_nights --cache CACHE --model-sha256 HEX

The first command downloads and checksum-verifies the files only. The second
uses the frozen model lock to authorize scoring and measurement of that cache.
Supply both flags together to download missing files and measure in one run.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re

import numpy as np

from . import adaptive_nights as prior
from . import fetch_repeat_nights as source
from . import repeat_nights as measure

PLAN_PATH = source.PLAN_PATH.with_name("individual_nights_v1.json")
PLAN = json.loads(PLAN_PATH.read_bytes())
MODEL = source.ROOT / "data/models/individual_model_v8.json"
OUT = source.ROOT / "prep/out/phase7/night-test.json"


def roster():
    """Use every remaining complete pair. Keep all earlier participants out."""
    previous = source.roster() + prior.roster("development") + prior.roster("test")
    ids = [f"SC4{i}" for i in range(64, 83) if i not in (68, 69, 78, 79)]
    if (PLAN["id"] != "individual-nights-v1" or PLAN["subjects"] != ids
            or max(previous) != "SC463" or set(ids).intersection(previous)
            or PLAN["model"] != MODEL.name or PLAN["publisher"] != source.PUBLISHER
            or PLAN["manifest_sha256"] != source.PLAN["manifest_sha256"]
            or PLAN["measurement_protocol"] != source.PLAN_PATH.name
            or PLAN["measurement_protocol_sha256"] != source.digest(source.PLAN_PATH)):
        raise ValueError("Unexpected individual paired-night roster or measurement protocol")
    return ids


def inventory(cache):
    """Independently verify the full roster against the publisher file list."""
    subjects = roster()
    manifest = cache / source.MANIFEST
    source._verified(manifest, PLAN["manifest_sha256"])
    entries = {}
    for line in manifest.read_text(encoding="ascii").splitlines():
        match = re.fullmatch(
            r"([0-9a-f]{64}) sleep-cassette/((SC4\d\d)([12])[A-Z][A-Z0-9]-(PSG|Hypnogram)\.edf)", line)
        if match and match[3] > "SC463":
            checksum, name, subject, night, kind = match.groups()
            key = (subject, int(night), kind)
            if key in entries:
                raise ValueError("Duplicate recording in publisher index")
            entries[key] = name, checksum

    def keys(s):
        return [(s, n, kind) for n in (1, 2) for kind in ("PSG", "Hypnogram")]

    complete = sorted(s for s in {k[0] for k in entries} if all(k in entries for k in keys(s)))
    if complete != subjects:
        raise ValueError("Publisher index disagrees with the independent test roster")
    return {k: entries[k] for s in subjects for k in keys(s)}


def fetch(cache, workers=2, verify_only=False):
    if not verify_only:
        cache.mkdir(parents=True, exist_ok=True)
        source._download(cache, source.MANIFEST, PLAN["manifest_sha256"])
    files = inventory(cache)

    def acquire(item):
        name, expected = item
        if verify_only:
            source._verified(cache / name, expected)
        else:
            source._download(cache, name, expected)

    with ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(acquire, files.values()))
    return files


def cohort(records, mode):
    """Keep both nights together and report exclusions even for an empty group."""
    if mode not in ("primary", "contiguous") or [r["subject"] for r in records] != roster():
        raise ValueError("Unexpected selection or participant roster")
    pairs, included, excluded = [], [], {}
    for row in records:
        nights = row["nights"]
        if [n["night"] for n in nights] != [1, 2]:
            raise ValueError("Expected one file per participant and night")
        for night in nights:
            selection = night["selection_s"]
            starts = selection[mode]
            eligible = selection["eligible" if mode == "primary" else "longest"] >= measure.COUNT
            if (eligible != (mode in night["measures"])
                    or len(starts) != (measure.COUNT if eligible else 0)
                    or starts != sorted(set(starts))
                    or any(type(t) is not int or t < 0 or t % measure.EPOCH for t in starts)
                    or (mode == "contiguous" and any(np.diff(starts) != measure.EPOCH))):
                raise ValueError("Selected windows and measurements disagree")
        missing = [n["night"] for n in nights if mode not in n["measures"]]
        if missing:
            excluded[row["subject"]] = {"reason": "insufficient eligible epochs", "nights": missing}
        else:
            included.append(row["subject"])
            pairs.append([n["measures"][mode] for n in nights])
    return {"included": included, "excluded": excluded,
            "summary": measure.summarize(pairs) if len(pairs) >= 2 else None}


def _check_model(model_sha256):
    if not model_sha256 or not MODEL.is_file() or MODEL.is_symlink() or source.digest(MODEL) != model_sha256:
        raise ValueError("Test requires the SHA-256 of the frozen individual-v8 model")
    model = json.loads(MODEL.read_bytes())
    if (not isinstance(model, dict) or model.get("id") != "individual-v8" or model.get("stage") != "frozen"
            or not isinstance(model.get("recipe"), dict) or not model["recipe"]):
        raise ValueError("Expected a frozen individual-v8 model")


def evaluate(cache, model_sha256, *, download=False, workers=2):
    subjects = roster()
    _check_model(model_sha256)
    import mne
    import scipy

    protocol_hash = source.digest(PLAN_PATH)
    if json.loads(PLAN_PATH.read_bytes()) != PLAN:
        raise ValueError("Paired-night protocol changed before measurement")
    files = fetch(cache, workers, verify_only=not download)
    _check_model(model_sha256)
    records = [{"subject": s, "nights": [measure._record(cache, files, s, n) for n in (1, 2)]}
               for s in subjects]
    result = {
        "protocol": PLAN, "protocol_sha256": protocol_hash, "cohort": "test",
        "frozen_model_sha256": model_sha256,
        "tools": {"mne": mne.__version__, "numpy": np.__version__, "scipy": scipy.__version__},
        "n_verified": len(files), "records": records,
        "primary": cohort(records, "primary"), "contiguous": cohort(records, "contiguous"),
    }
    _check_model(model_sha256)
    if source.digest(PLAN_PATH) != protocol_hash:
        raise ValueError("Protocol changed during measurement")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--fetch", action="store_true")
    parser.add_argument("--workers", type=int, choices=range(1, 5), default=2)
    parser.add_argument("--model-sha256", type=str.lower)
    args = parser.parse_args()
    if args.model_sha256 is None:
        if not args.fetch:
            parser.error("Use --fetch for acquisition or --model-sha256 for measurement")
        files = fetch(args.cache, args.workers)
        print(f"Verified {len(files)} Sleep-EDF files")
        return
    result = evaluate(args.cache, args.model_sha256, download=args.fetch, workers=args.workers)
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(result, indent=2, allow_nan=False) + "\n", encoding="utf8", newline="\n")
    print(f"Wrote {OUT}")


if __name__ == "__main__":
    main()
