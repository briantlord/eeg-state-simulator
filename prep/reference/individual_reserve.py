"""Independent HMC preservation check for the individual-v8 N3 model.

    python -m prep.reference.individual_reserve --workers 2
    python -m prep.reference.individual_reserve --evaluate --model-sha256 HEX

Downloads hash opaque bytes only. The separate measurement step requires
the exact frozen recipe, full roster and original publisher checksums.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
from urllib.request import urlopen

from . import adaptive_reserve as adaptive
from . import n3_reserve as prior, regional_reserve as regional, traveling_reserve as traveling
from .fetch_hmc_holdout import BASE, ROOT, digest
from .frozen_models import MODELS

FIXTURES = ROOT / "prep/fixtures"
PLAN_PATH = FIXTURES / "individual_reserve_v1.json"
PLAN = json.loads(PLAN_PATH.read_text(encoding="utf8"))
MODEL = MODELS / PLAN["model"]
CACHE = ROOT / "prep/realdata/hmc_individual_reserve"
OUT = ROOT / "prep/out/phase7/reserve.json"
# SHA-256 of the JSON mapping of the selected basenames to the hashes
# published by PhysioNet for HMC v1.1, serialized with sorted keys.
PUBLISHER_FILES_SHA256 = "13235df630674115ec51294cc5b9c376d7fd67c36565bc768f97d07069787643"


def roster():
    older = json.loads((FIXTURES / "state_realism_protocol.json").read_text(encoding="utf8"))
    excluded = older["development_subjects"] + older["heldout_subjects"] + prior.roster() + regional.roster()
    excluded += traveling.roster() + adaptive.roster()
    names = PLAN["subjects"]
    if names != [f"SN{i:03d}" for i in range(67, 77)] or set(names).intersection(excluded):
        raise ValueError("Unexpected or overlapping individual reserve roster")
    return list(names)


def filenames():
    return [name + suffix for name in roster() for suffix in (".edf", "_sleepscoring.edf")]


def _check_files(files):
    if (not isinstance(files, dict) or set(files) != set(filenames())
            or hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest() != PUBLISHER_FILES_SHA256):
        raise ValueError("File list or publisher checksums differ from the individual reserve")


def _publisher_hashes(listing):
    """Reproduce the ten-night selection from file availability alone."""
    recordings = set(re.findall(r"\s\*?recordings/(SN\d{3})\.edf(?=\s|$)", listing))
    scores = set(re.findall(r"\s\*?recordings/(SN\d{3})_sleepscoring\.edf(?=\s|$)", listing))
    last = max(adaptive.roster())
    if sorted(name for name in recordings & scores if name > last)[:10] != roster():
        raise ValueError("Publisher recording pairs differ from the individual reserve roster")
    hashes = prior.expected_hashes(listing, filenames())
    _check_files(hashes)
    return hashes


def fetch(workers=2):
    if CACHE.is_symlink() or (CACHE / "manifest.json").is_symlink():
        raise ValueError("Unexpected HMC reserve path")
    with urlopen(BASE + "SHA256SUMS.txt", timeout=60) as response:
        hashes = _publisher_hashes(response.read().decode())
    CACHE.mkdir(parents=True, exist_ok=True)

    def transfer(name):
        if (CACHE / name).is_symlink():
            raise ValueError(f"Unexpected recording link: {name}")
        prior._download(CACHE / name, hashes[name])
        print(f"Verified {name}", flush=True)

    with ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(transfer, hashes))
    manifest = {"source": BASE, "plan_sha256": digest(PLAN_PATH), "files": hashes}
    (CACHE / "manifest.json").write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n",
                                         encoding="utf8", newline="\n")


def _verify_manifest():
    path = CACHE / "manifest.json"
    if CACHE.is_symlink() or path.is_symlink():
        raise ValueError("Unexpected HMC reserve path")
    manifest = json.loads(path.read_text(encoding="utf8"))
    if (not isinstance(manifest, dict) or manifest.get("source") != BASE
            or manifest.get("plan_sha256") != digest(PLAN_PATH)
            or json.loads(PLAN_PATH.read_text(encoding="utf8")) != PLAN):
        raise ValueError("Unexpected HMC source or protocol")
    _check_files(manifest.get("files"))
    for name, expected in manifest["files"].items():
        if (CACHE / name).is_symlink() or digest(CACHE / name) != expected:
            raise ValueError(f"Checksum mismatch for {name}")


def _verify_model(model_path, model_sha256):
    if (model_path is None or model_path.is_symlink() or model_path.resolve() != MODEL.resolve()
            or not model_path.is_file()
            or not re.fullmatch("[a-f0-9]{64}", model_sha256 or "") or digest(model_path) != model_sha256):
        raise ValueError("Expected the frozen individual model and its SHA-256")
    model = json.loads(model_path.read_text(encoding="utf8"))
    if (not isinstance(model, dict) or model.get("stage") != "frozen"
            or model.get("id") != "individual-v8" or not isinstance(model.get("recipe"), dict)
            or not model["recipe"]):
        raise ValueError("Expected a frozen individual-v8 recipe")


def evaluate(model_path: Path, model_sha256: str):
    _verify_model(model_path, model_sha256)
    metadata = (PLAN_PATH, CACHE / "manifest.json")
    if CACHE.is_symlink() or any(p.is_symlink() for p in metadata):
        raise ValueError("Unexpected HMC reserve path")
    before = tuple(map(digest, metadata))
    _verify_manifest()
    _verify_model(model_path, model_sha256)
    report = prior._measure_cohort(PLAN_PATH, PLAN, CACHE, roster(), model_sha256)
    _verify_model(model_path, model_sha256)
    if tuple(map(digest, metadata)) != before:
        raise ValueError("HMC protocol or manifest changed during measurement")
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evaluate", action="store_true")
    parser.add_argument("--model-sha256", type=str.lower)
    parser.add_argument("--workers", type=int, choices=range(1, 5), default=2)
    args = parser.parse_args()
    if args.evaluate:
        report = evaluate(MODEL, args.model_sha256)
        OUT.parent.mkdir(parents=True, exist_ok=True)
        OUT.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf8", newline="\n")
        print(f"Wrote {OUT}")
    elif args.model_sha256 is not None:
        parser.error("--model-sha256 requires --evaluate")
    else:
        fetch(args.workers)


if __name__ == "__main__":
    main()
