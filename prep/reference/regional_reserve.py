"""One-way HMC waveform and power check for the regional N3 model.

    python -m prep.reference.regional_reserve
    python -m prep.reference.regional_reserve --evaluate --model-sha256 HEX

Fetching checks opaque bytes. Measurement requires a checksum-matched frozen
recipe, the predeclared participants and the publisher's original file hashes.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
from pathlib import Path
import re
from urllib.request import urlopen

from . import n3_reserve as prior
from .fetch_hmc_holdout import BASE, ROOT, digest
from .frozen_models import MODELS

FIXTURES = ROOT / "prep/fixtures"
PLAN_PATH = FIXTURES / "regional_reserve_v1.json"
PLAN = json.loads(PLAN_PATH.read_text(encoding="utf8"))
MODEL = MODELS / PLAN["model"]
CACHE = ROOT / "prep/realdata/hmc_regional_reserve"
OUT = ROOT / "prep/out/phase4/reserve.json"
# SHA-256 of the selected basename -> SHA-256 mapping from PhysioNet 1.1,
# serialized by json.dumps(files, sort_keys=True). This also binds offline reads.
PUBLISHER_FILES_SHA256 = "59328554ba91910f9c0b8b93332114e884d738481f8583e7366785e32a27c926"


def roster():
    names = PLAN["subjects"]
    older = json.loads((FIXTURES / "state_realism_protocol.json").read_text(encoding="utf8"))
    excluded = older["development_subjects"] + older["heldout_subjects"] + prior.roster()
    if names != [f"SN{i:03d}" for i in range(36, 46)] or set(names).intersection(excluded):
        raise ValueError("Incorrect or overlapping regional reserve roster")
    return list(names)


def filenames():
    return [s + suffix for s in roster() for suffix in (".edf", "_sleepscoring.edf")]


def _check_files(files):
    if (not isinstance(files, dict) or set(files) != set(filenames())
            or hashlib.sha256(json.dumps(files, sort_keys=True).encode()).hexdigest() != PUBLISHER_FILES_SHA256):
        raise ValueError("File roster or publisher checksums differ from the fixed HMC set")


def fetch(workers=2):
    names = filenames()
    with urlopen(BASE + "SHA256SUMS.txt", timeout=60) as response:
        hashes = prior.expected_hashes(response.read().decode(), names)
    _check_files(hashes)
    CACHE.mkdir(parents=True, exist_ok=True)

    def transfer(name):
        prior._download(CACHE / name, hashes[name])
        print(f"Verified {name}", flush=True)

    with ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(transfer, names))
    manifest = {"source": BASE, "plan_sha256": digest(PLAN_PATH), "files": hashes}
    (CACHE / "manifest.json").write_text(json.dumps(manifest, indent=2, sort_keys=True) + "\n",
                                         encoding="utf8", newline="\n")


def _verify_manifest():
    manifest = json.loads((CACHE / "manifest.json").read_text(encoding="utf8"))
    if manifest.get("source") != BASE or manifest.get("plan_sha256") != digest(PLAN_PATH):
        raise ValueError("Unexpected HMC source or protocol")
    _check_files(manifest.get("files"))
    for name, expected in manifest["files"].items():
        if digest(CACHE / name) != expected:
            raise ValueError(f"Checksum mismatch for {name}")


def _verify_model(model_path, model_sha256):
    if (model_path is None or model_path.resolve() != MODEL.resolve() or not model_path.is_file()
            or not re.fullmatch("[a-f0-9]{64}", model_sha256 or "") or digest(model_path) != model_sha256):
        raise ValueError("Expected the frozen regional model and its SHA-256")
    recipe = json.loads(model_path.read_text(encoding="utf8"))
    if (not isinstance(recipe, dict) or recipe.get("stage") != "frozen"
            or recipe.get("id") != "regional-v5" or not isinstance(recipe.get("recipe"), dict)
            or not recipe["recipe"]):
        raise ValueError("Expected a frozen regional-v5 recipe")


def evaluate(model_path: Path, model_sha256: str):
    _verify_model(model_path, model_sha256)
    _verify_manifest()
    report = prior._measure_cohort(PLAN_PATH, PLAN, CACHE, roster(), model_sha256)
    _verify_model(model_path, model_sha256)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evaluate", action="store_true")
    parser.add_argument("--model-sha256", type=str.lower)
    parser.add_argument("--frozen-model", type=Path)
    parser.add_argument("--workers", type=int, choices=range(1, 5), default=2)
    args = parser.parse_args()
    if args.evaluate:
        report = evaluate(args.frozen_model or MODEL, args.model_sha256)
        OUT.parent.mkdir(parents=True, exist_ok=True)
        OUT.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf8", newline="\n")
        print(f"Wrote {OUT}")
    elif args.model_sha256 or args.frozen_model:
        parser.error("Model arguments require --evaluate")
    else:
        fetch(args.workers)


if __name__ == "__main__":
    main()
