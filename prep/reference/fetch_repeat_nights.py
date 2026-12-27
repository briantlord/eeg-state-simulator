"""Verify the two-night Sleep-EDF cohort without opening any EEG samples.

    python -m prep.reference.fetch_repeat_nights --cache CACHE --workers 3
"""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.request import urlopen
import argparse
import json
import re
import shutil

from .fetch_hmc_holdout import ROOT, digest


PLAN_PATH = ROOT / "prep/fixtures/repeat_nights_v1.json"
PLAN = json.loads(PLAN_PATH.read_text(encoding="utf8"))
PUBLISHER = "https://physionet.org/files/sleep-edfx/1.0.0/"
MIRROR = "https://physionet-open.s3.amazonaws.com/sleep-edfx/1.0.0/"
MANIFEST = "SHA256SUMS.txt"


def roster():
    expected = [f"SC4{i:02d}" for i in range(21) if i != 13]
    if PLAN["subjects"] != expected or PLAN["publisher"] != PUBLISHER:
        raise ValueError("Unexpected paired-night roster or publisher")
    return expected


def _verified(path, expected):
    if path.is_symlink() or not path.is_file() or digest(path) != expected:
        raise ValueError(f"Missing, linked or invalid Sleep-EDF file {path.name}")


def inventory(cache):
    """Resolve both scorers and recordings from the publisher list, with no wildcard selection."""
    manifest = cache / MANIFEST
    _verified(manifest, PLAN["manifest_sha256"])
    files = {}
    for line in manifest.read_text(encoding="ascii").splitlines():
        entry = re.fullmatch(r"([0-9a-f]{64}) sleep-cassette/((SC4\d\d)([12])[A-Z][A-Z0-9]-(PSG|Hypnogram)\.edf)", line)
        if entry:
            checksum, name, subject, night, kind = entry.groups()
            key = (subject, int(night), kind)
            if key in files:
                raise ValueError("Duplicate recording in publisher index")
            files[key] = (name, checksum)
    return {key: files[key] for key in ((s, n, k) for s in roster()
                                        for n in (1, 2) for k in ("PSG", "Hypnogram"))}


def _download(cache, name, checksum):
    path = cache / name
    if not path.exists() and not path.is_symlink():
        remote = name if name == MANIFEST else "sleep-cassette/" + name
        with TemporaryDirectory(dir=cache) as temp:
            partial = Path(temp) / name
            for base in (PUBLISHER, MIRROR, PUBLISHER):
                try:
                    with urlopen(base + remote, timeout=90) as src, partial.open("wb") as dst:
                        shutil.copyfileobj(src, dst, 1024 * 1024)
                    _verified(partial, checksum)
                    break
                except (OSError, ValueError) as e:
                    last_error = e
            else:
                raise RuntimeError(f"Cannot verify {name}") from last_error
            partial.replace(path)
    _verified(path, checksum)
    print(f"Verified {name}", flush=True)


def fetch(cache, workers=2, verify_only=False):
    if not verify_only:
        cache.mkdir(parents=True, exist_ok=True)
        _download(cache, MANIFEST, PLAN["manifest_sha256"])

    def acquire(entry):
        name, expected = entry
        if verify_only:
            _verified(cache / name, expected)
        else:
            _download(cache, name, expected)

    files = inventory(cache)
    with ThreadPoolExecutor(max_workers=workers) as pool:
        list(pool.map(acquire, files.values()))
    print(f"Verified {len(files)} Sleep-EDF files", flush=True)
    return files


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--workers", type=int, choices=range(1, 5), default=2)
    parser.add_argument("--verify-only", action="store_true")
    args = parser.parse_args()
    fetch(args.cache, args.workers, args.verify_only)


if __name__ == "__main__":
    main()
