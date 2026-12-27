"""Fetch and verify the frozen three-night ANPHY-Sleep spatial pilot.

Run from the repository root with python -m prep.reference.fetch_anphy.
The default cache is ignored by git. Budget 9.33 GB transfer and 25.4 GB local
space with ZIPs and EDFs retained. Only pinned files from OSF project r26fh
are downloaded. No participant CSV or external program is needed.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
import hashlib
import http.client
from pathlib import Path
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen
from zipfile import ZipFile


CACHE = Path(__file__).resolve().parents[1] / "realdata" / "anphy"
OSF_PROJECT = "https://osf.io/r26fh/"
BLOCK = 16 * 1024 * 1024


@dataclass(frozen=True)
class Remote:
    name: str
    osf_id: str
    size: int
    sha256: str


@dataclass(frozen=True)
class Archive(Remote):
    edf: str
    edf_bytes: int
    edf_sha256: str
    score: str
    score_sha256: str


# OSF file IDs, sizes and SHA-256 from https://api.osf.io/v2/nodes/r26fh/files/osfstorage/
# EDF and TXT digests are computed from the contents of verified ZIP archives.
ARTIFACT = Remote("Artifact matrix.zip", "fscrm", 47715,
                  "bcf984d07a5e2702459d5e813b329b7010d813ed991913bf596118cf45c8c615")
README = Remote("Readme.txt", "jk5wz", 2001,
                "500a976a1b1161f39274d662f3e783bdd8f77c75354337a8316f54dd916e6adc")
POSITIONS = Remote("Co-registered average positions.pos", "6mhje", 3404,
                   "b5bbc85ef1e840e0ca703c62c22a1000dd3252f32210e251b8d0e81123fa1bd2")
ARCHIVES = {
    "EPCTL01": Archive(
        "EPCTL01-2025.zip", "ct6fd", 3274969653,
        "b0c123743cbad21ef81a715b7bfeaface30fa5dead268013bf75766dd57e8d57",
        "EPCTL01 - fixed.edf", 5348568452,
        "a16ddc068edcc4ce2ff8c499cca51b9a890b76b7ddb569f9a96978013f8b5e8c",
        "test1.txt", "f389ae90d0ae41b8348696c296040f97efccecd995f595b29455753204fd0a69",
    ),
    "EPCTL02": Archive(
        "EPCTL02.zip", "e3mf4", 3217634786,
        "feae07afea8dac723fd79f8c5908b793a6266439969c9ff7db7d592158289593",
        "EPCTL02.edf", 5987497814,
        "84665b7d5417a5a79f4980205774e78ffe5e87872ec349c23e5327fa5211dfcb",
        "test2.txt", "3e705dce3c9866e11cd03f5f204b6db41e3188897751eaa253019ae6b397fd64",
    ),
    "EPCTL03": Archive(
        "EPCTL03.zip", "z5xea", 2839144135,
        "650923fbc8c2dc2ebc9ce385d796620e0064eb022f210522aaa33a779721d837",
        "EPCTL03.edf", 4707033494,
        "e98a734782aa1560735caae850f8bbacbae92e152bdd25c5ffeee2ad89bc99c2",
        "EPCTL03.txt", "198c46216c80b2702376b98f1b1772e12af3f06e4a0b3c65e026138a47564223",
    ),
}


def digest(path: Path) -> str:
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def verify(path: Path, size: int, checksum: str) -> None:
    if path.is_symlink() or not path.is_file() or path.stat().st_size != size:
        raise ValueError(f"Missing or invalid file size for {path.name}")
    if digest(path) != checksum:
        raise ValueError(f"SHA-256 mismatch for {path.name}. Existing file preserved.")


def transfer(source: Remote, target: Path) -> None:
    """Resume only by byte offset. Verify all old and new bytes before publication."""
    partial = target.with_suffix(target.suffix + ".part")
    if partial.is_symlink():
        raise ValueError(f"Refusing linked partial download for {source.name}")
    # OSF redirects expire in one minute. Request a fresh one for each new range.
    address = f"https://osf.io/download/{source.osf_id}/"
    start = partial.stat().st_size if partial.exists() else 0
    failures = 0
    while start < source.size:
        end = min(start + BLOCK, source.size)
        headers = {"Accept-Encoding": "identity"}
        if start or end < source.size:
            headers["Range"] = f"bytes={start}-{end-1}"
        try:
            with urlopen(Request(address, headers=headers), timeout=90) as response:
                if not response.geturl().startswith("https://"):
                    raise ValueError("Non-HTTPS file redirect")
                if "Range" in headers:
                    expected = f"bytes {start}-{end-1}/{source.size}"
                    if response.status != 206 or response.headers.get("Content-Range") != expected:
                        raise ValueError(f"Unexpected range for {source.name}")
                elif response.status != 200:
                    raise ValueError(f"Unexpected status for {source.name}")
                data = response.read(end - start + 1)
                if len(data) != end - start:
                    raise ConnectionError("Short or oversized response")
            with partial.open("ab") as out:
                if out.tell() != start:
                    raise ValueError(f"Concurrent write to {source.name}")
                out.write(data)
            start = end
            failures = 0
        except HTTPError as exc:
            raise RuntimeError(f"HTTP {exc.code} fetching {source.name}, partial retained") from None
        except (URLError, TimeoutError, ConnectionError, http.client.IncompleteRead) as exc:
            failures += 1
            if failures > 3:
                raise RuntimeError(f"{type(exc).__name__} fetching {source.name}, partial retained") from None
            time.sleep(2**failures)
    verify(partial, source.size, source.sha256)
    if target.exists():
        raise FileExistsError(target)
    partial.rename(target)


def acquire(cache: Path, source: Remote, verify_only: bool) -> Path:
    target = cache / source.name
    if verify_only or target.exists():
        verify(target, source.size, source.sha256)
    else:
        transfer(source, target)
    print(f"Verified {source.name}", flush=True)
    return target


def extract(cache: Path, subject: str, verify_only: bool) -> None:
    source = ARCHIVES[subject]
    archive = acquire(cache, source, verify_only)
    folder = cache / subject
    if folder.is_symlink():
        raise ValueError(f"Refusing linked subject directory {subject}")
    if not verify_only:
        folder.mkdir(exist_ok=True)
    with ZipFile(archive) as z:
        for filename, checksum in [(source.score, source.score_sha256), (source.edf, source.edf_sha256)]:
            entry = z.getinfo(subject + "/" + filename)
            if filename == source.edf and entry.file_size != source.edf_bytes:
                raise ValueError(f"Unexpected EDF size for {subject}")
            target = folder / filename
            if verify_only or target.exists():
                verify(target, entry.file_size, checksum)
            else:
                partial = target.with_suffix(target.suffix + ".part")
                with z.open(entry) as src, partial.open("xb") as out:
                    while block := src.read(4 * 1024 * 1024):
                        out.write(block)
                verify(partial, entry.file_size, checksum)
                if target.exists():
                    raise FileExistsError(target)
                partial.rename(target)
            print(f"Verified {subject}/{filename}", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, default=CACHE)
    parser.add_argument("--subjects", nargs="+", choices=list(ARCHIVES), default=list(ARCHIVES))
    parser.add_argument("--workers", type=int, choices=range(1, 4), default=1)
    parser.add_argument("--verify-only", action="store_true", help="Check local files without network access.")
    args = parser.parse_args()
    if len(set(args.subjects)) != len(args.subjects):
        parser.error("Choose each subject only once")
    if not args.verify_only:
        args.cache.mkdir(parents=True, exist_ok=True)
    for source in (ARTIFACT, README, POSITIONS):
        acquire(args.cache, source, args.verify_only)
    with ThreadPoolExecutor(max_workers=args.workers) as pool:
        jobs = [pool.submit(extract, args.cache, subject, args.verify_only) for subject in args.subjects]
        for job in jobs:
            job.result()


if __name__ == "__main__":
    main()
