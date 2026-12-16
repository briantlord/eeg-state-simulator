"""Disjoint Sleep-EDF development and test cohorts, measured as in repeat_nights.

    python -m prep.reference.adaptive_nights --cache CACHE --cohort development --fetch
    python -m prep.reference.adaptive_nights --cache CACHE --cohort test --fetch --model-sha256 HEX

Omit --fetch to verify an existing cache offline. The test model is checked
before reading annotations or voltages and again before returning results.
"""
import argparse
from concurrent.futures import ThreadPoolExecutor
import json
from pathlib import Path
import re

import numpy as np

from . import fetch_repeat_nights as source
from . import repeat_nights as measure

PLAN_PATH = source.PLAN_PATH.with_name("adaptive_nights_v1.json")
PLAN = json.loads(PLAN_PATH.read_text(encoding="utf8"))
MODEL = source.ROOT / "data/models/adaptive_model_v7.json"
OUT = source.ROOT / "prep/out/phase6"
GROUPS = ("development", "test")


def roster(group):
    """Keep both nights of each participant on the same side of the split."""
    ids = [f"SC4{i}" for i in range(21, 64) if i not in (36, 39, 52)]
    if (group not in GROUPS or PLAN["id"] != "adaptive-nights-v1"
            or PLAN["cohorts"] != {"development": ids[:20], "test": ids[20:]}
            or set(ids).intersection(source.roster())
            or PLAN["publisher"] != source.PUBLISHER
            or PLAN["manifest_sha256"] != source.PLAN["manifest_sha256"]
            or PLAN["measurement_protocol"] != source.PLAN_PATH.name
            or PLAN["measurement_protocol_sha256"] != source.digest(source.PLAN_PATH)):
        raise ValueError("Unexpected adaptive paired-night roster or measurement protocol")
    return PLAN["cohorts"][group].copy()


def inventory(cache, group):
    """Independently reproduce the split from file availability alone."""
    subjects = roster(group)
    manifest = cache / source.MANIFEST
    source._verified(manifest, PLAN["manifest_sha256"])
    entries = {}
    for line in manifest.read_text(encoding="ascii").splitlines():
        match = re.fullmatch(
            r"([0-9a-f]{64}) sleep-cassette/((SC4\d\d)([12])[A-Z][A-Z0-9]-(PSG|Hypnogram)\.edf)", line)
        if match and match[3] > "SC420":
            checksum, name, subject, night, kind = match.groups()
            key = (subject, int(night), kind)
            if key in entries:
                raise ValueError("Duplicate recording in publisher index")
            entries[key] = name, checksum

    def keys(s):
        return [(s, n, kind) for n in (1, 2) for kind in ("PSG", "Hypnogram")]

    complete = sorted(s for s in {k[0] for k in entries} if all(k in entries for k in keys(s)))
    if complete[:40] != PLAN["cohorts"]["development"] + PLAN["cohorts"]["test"]:
        raise ValueError("Publisher index disagrees with the prespecified split")
    return {k: entries[k] for s in subjects for k in keys(s)}


def fetch(cache, group, workers=2, verify_only=False):
    """Acquire or verify only the files for the requested group."""
    if not verify_only:
        cache.mkdir(parents=True, exist_ok=True)
        source._download(cache, source.MANIFEST, PLAN["manifest_sha256"])

    def acquire(entry):
        name, checksum = entry
        if verify_only:
            source._verified(cache / name, checksum)
        else:
            source._download(cache, name, checksum)

    files = inventory(cache, group)
    with ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(acquire, files.values()))
    return files


def cohort(records, group, mode):
    """Compute unchanged repeat-night summaries with the new participant roster."""
    if mode not in ("primary", "contiguous") or [r["subject"] for r in records] != roster(group):
        raise ValueError("Unexpected selection or participant roster")
    pairs, included, excluded = [], [], {}
    for row in records:
        nights = row["nights"]
        if [n["night"] for n in nights] != [1, 2]:
            raise ValueError("Expected one file per participant and night")
        if any(bool(n["selection_s"][mode]) != (mode in n["measures"]) for n in nights):
            raise ValueError("Selected windows and measurements disagree")
        missing = [n["night"] for n in nights if mode not in n["measures"]]
        if missing:
            excluded[row["subject"]] = {"reason": "insufficient eligible epochs", "nights": missing}
        else:
            included.append(row["subject"])
            pairs.append([n["measures"][mode] for n in nights])
    return {"included": included, "excluded": excluded,
            "summary": measure.summarize(pairs) if len(pairs) >= 2 else None}


def _check_model(group, model_sha256):
    if group == "development":
        if model_sha256 is not None:
            raise ValueError("Development must be independent of the test model")
        return
    if not model_sha256 or not MODEL.is_file() or MODEL.is_symlink() or source.digest(MODEL) != model_sha256:
        raise ValueError("Test requires the SHA-256 of the frozen adaptive-v7 model")
    model = json.loads(MODEL.read_text(encoding="utf8"))
    if model.get("id") != "adaptive-v7" or model.get("stage") != "frozen" or not model.get("recipe"):
        raise ValueError("Expected a frozen adaptive-v7 model")


def evaluate(cache, group, model_sha256=None, *, download=False, workers=2):
    subjects = roster(group)
    _check_model(group, model_sha256)
    import mne
    import scipy

    protocol_hash = source.digest(PLAN_PATH)
    if json.loads(PLAN_PATH.read_text(encoding="utf8")) != PLAN:
        raise ValueError("Paired-night protocol changed before measurement")
    files = fetch(cache, group, workers, verify_only=not download)
    _check_model(group, model_sha256)
    records = [{"subject": s, "nights": [measure._record(cache, files, s, n) for n in (1, 2)]}
               for s in subjects]
    result = {
        "protocol": PLAN, "protocol_sha256": protocol_hash, "cohort": group,
        "frozen_model_sha256": model_sha256,
        "tools": {"mne": mne.__version__, "numpy": np.__version__, "scipy": scipy.__version__},
        "n_verified": len(files), "records": records,
        "primary": cohort(records, group, "primary"),
        "contiguous": cohort(records, group, "contiguous"),
    }
    _check_model(group, model_sha256)
    if source.digest(PLAN_PATH) != protocol_hash:
        raise ValueError("Protocol changed during measurement")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--cohort", choices=GROUPS, required=True)
    parser.add_argument("--fetch", action="store_true")
    parser.add_argument("--workers", type=int, choices=range(1, 5), default=2)
    parser.add_argument("--model-sha256", type=str.lower)
    args = parser.parse_args()
    result = evaluate(args.cache, args.cohort, args.model_sha256, download=args.fetch, workers=args.workers)
    destination = OUT / f"night-{args.cohort}.json"
    OUT.mkdir(parents=True, exist_ok=True)
    destination.write_text(json.dumps(result, indent=2, allow_nan=False) + "\n", encoding="utf8", newline="\n")
    print(f"Wrote {destination}")


if __name__ == "__main__":
    main()
