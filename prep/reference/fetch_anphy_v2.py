"""Fetch the fresh ANPHY-Sleep development and confirmation recordings.

python -m prep.reference.fetch_anphy_v2 --cohort development --workers 3
python -m prep.reference.fetch_anphy_v2 --cohort confirmation --workers 3

The default fetches development only. Both groups together require a 17.2 GB
transfer and about 46.1 GB of disk space. Point --cache at a local, unsynced
directory for large downloads. --verify-only reads local files without networking.
The roster and the OSF archive hashes are fixed independently of EEG outcomes.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from zipfile import ZipFile

from .fetch_anphy import ARTIFACT, Archive, acquire, digest, verify

PREP = Path(__file__).resolve().parents[1]
PLAN_PATH = PREP / "fixtures/anphy_v2.json"
PLAN = json.loads(PLAN_PATH.read_text(encoding="utf8"))
CACHE = PREP / "realdata/anphy_v2"

# These additional per-EDF checksums come from the exact OSF ZIPs identified by
# SHA-256 in the roster. They allow validation even after removing those ZIPs.
EDF_SHA256 = {
    "EPCTL04": "04d555434ba49c839a26db1ae6e3f1472116942d7e89d9033bcc1bed9c675ee2",
    "EPCTL07": "16ac37faa997d55ec853d72524c95a46a53a5ffed17f62c29d45d552e0b3ad95",
    "EPCTL09": "a06312e61cf5cb8cd29f9734c93483621dc445a59e300801f19ad6b92c37662e",
    "EPCTL12": "50088d5abfcc3d20cd8b2a8abe472c43215b4fd5a46deb0844d659945c60da46",
    "EPCTL13": "80c7c66453728ab1ca0082f0e5e1be8b32362a0377f8d620ab05897dfc6a633e",
    "EPCTL14": "4c5c66ba075c2ba6f7e5ebe41f6bcbdf1073a5cf0cab14f72b7308d866a75e89",
}


def _archives(plan, hashes):
    roster = plan["development"] + plan["confirmation"]
    if (len(plan["development"]) != 3 or len(plan["confirmation"]) != 3
            or sorted(set(roster)) != roster or set(roster) != set(hashes)
            or set(roster).intersection(plan["excluded"])
            or [r["subject"] for r in plan["recordings"]] != roster
            or plan["artifact_sha256"] != ARTIFACT.sha256):
        raise ValueError("Inconsistent ANPHY-Sleep cohort or companion file")
    result = {}
    for r in plan["recordings"]:
        sub = r["subject"]
        if (not re.fullmatch(r"EPCTL\d{2}", sub)
                or (r["archive"], r["edf"], r["score"]) != (sub+".zip", sub+".edf", sub+".txt")
                or not re.fullmatch(r"[a-z0-9]{5}", r["osf_id"])
                or not re.fullmatch(r"[0-9a-f]{64}", hashes[sub])
                or any(not isinstance(r[k], int) or r[k] <= 0 for k in ("archive_bytes", "edf_bytes"))
                or any(not re.fullmatch(r"[0-9a-f]{64}", r[k]) for k in ("archive_sha256", "score_sha256"))):
            raise ValueError("Invalid archive path or metadata")
        result[sub] = Archive(r["archive"], r["osf_id"], r["archive_bytes"], r["archive_sha256"],
                              r["edf"], r["edf_bytes"], hashes[sub], r["score"], r["score_sha256"])
    return result


ARCHIVES = _archives(PLAN, EDF_SHA256)


def _extract_one(z, subject, folder, name, checksum, *, verify_only, size=None):
    """Copy just the named file. Read to EOF for ZIP CRC and verify before publishing."""
    member = subject + "/" + name
    entries = [entry for entry in z.infolist() if entry.filename == member]
    if len(entries) != 1 or (size is not None and entries[0].file_size != size):
        raise ValueError(f"Invalid archive member {member}")
    entry = entries[0]
    target = folder / name
    if verify_only or target.exists() or target.is_symlink():
        verify(target, entry.file_size, checksum)
        return
    partial = None
    try:
        with z.open(entry) as source, NamedTemporaryFile(dir=folder, suffix=".part", delete=False) as out:
            partial = Path(out.name)
            while chunk := source.read(4 * 1024 * 1024):
                out.write(chunk)
        verify(partial, entry.file_size, checksum)
        # Neither path replaces an existing file, even when two downloads race.
        if os.name == "nt":
            partial.rename(target)
        else:
            target.hardlink_to(partial)
    finally:
        if partial is not None:
            partial.unlink(missing_ok=True)


def extract(cache: Path, subject: str, verify_only: bool):
    source = ARCHIVES[subject]
    folder = cache / subject
    if folder.is_symlink() or (folder.exists() and folder.resolve().parent != cache.resolve()):
        raise ValueError(f"Invalid cache folder for {subject}")
    archive = acquire(cache, source, verify_only)
    if not verify_only:
        folder.mkdir(exist_ok=True)
    with ZipFile(archive) as z:
        _extract_one(z, subject, folder, source.score, source.score_sha256, verify_only=verify_only)
        _extract_one(z, subject, folder, source.edf, source.edf_sha256,
                     verify_only=verify_only, size=source.edf_bytes)
    print(f"Verified {subject} stages and EDF", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=CACHE)
    parser.add_argument("--cohort", choices=("development", "confirmation", "all"), default="development")
    parser.add_argument("--workers", choices=range(1, 4), type=int, default=1)
    parser.add_argument("--verify-only", action="store_true")
    args = parser.parse_args()
    subjects = list(ARCHIVES) if args.cohort == "all" else PLAN[args.cohort]
    if not args.verify_only:
        args.cache.mkdir(exist_ok=True, parents=True)
    acquire(args.cache, ARTIFACT, args.verify_only)
    with ThreadPoolExecutor(args.workers) as pool:
        jobs = [pool.submit(extract, args.cache, subject, args.verify_only) for subject in subjects]
        for job in jobs:
            job.result()


if __name__ == "__main__":
    main()
