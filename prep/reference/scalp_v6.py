"""Independent ANPHY-Sleep N3 windows for the frozen traveling-v6 evaluation.

    python -m prep.reference.scalp_v6 --cache CACHE --fetch --workers 3
    python -m prep.reference.scalp_v6 --cache CACHE --prepare --model-sha256 HEX

Use an external cache with at least 49 GB free. Fetch verifies opaque files.
Preparation requires requirements-anphy.txt. The arrays contain human EEG.
Only derived summaries and the metadata in prepared/manifest.json may be
included in the project. Loading prepared windows needs no network or h5py.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from zipfile import ZipFile

import numpy as np

from . import regional_human as rh
from .fetch_anphy import ARTIFACT, Remote, acquire, digest, verify
from .fetch_anphy_v2 import _extract_one
from .frozen_models import MODELS
from .anphy_identity import matches_measurement

PLAN_PATH = rh.PREP / "fixtures/scalp_v6.json"
PLAN = json.loads(PLAN_PATH.read_text(encoding="utf8"))
MODEL = MODELS / "traveling_model_v6.json"
SUBJECTS = ("EPCTL15", "EPCTL17", "EPCTL18", "EPCTL19", "EPCTL20", "EPCTL21")
SHAPE = (rh.pilot.COUNT, len(rh.sm.SCALP), rh.SAMPLES)
# Digests of the original EDF members in the SHA-256 verified OSF ZIP files.
EDF_SHA256 = {
    "EPCTL15": "2c4b0eb5991be800a3b1b00a798de85e523cd1572b434322065f0c59c33be5a5",
    "EPCTL17": "707a803c77855d3b91496952b11fc5232f10c17a48014cd1ff1b1ade1034f3e1",
    "EPCTL18": "6dd5d9d80033268733297a90de06ef7fc8b26f75e3653517639385ce90c90533",
    "EPCTL19": "3c890d5204e8261bf8dd43a8e91f8482a4425f174d0f81e6460414243da7d786",
    "EPCTL20": "e7b35474e51e599a6b714e6058b7b825849a63a622ef937dc216ac5996e2ae4c",
    "EPCTL21": "a8f69777c0860df3662900bddfe5fce55be3296fe901b3f0bda52f1c600db4f4",
}


def _check_roster(plan):
    rows = plan["recordings"]
    if (tuple(r["subject"] for r in rows) != SUBJECTS or tuple(plan["excluded"]) != ("EPCTL16",)
            or plan["artifact_sha256"] != ARTIFACT.sha256 or plan["model"] != MODEL.name):
        raise ValueError("Unexpected ANPHY-Sleep evaluation roster or source")
    for row in rows:
        name = row["subject"]
        stamps = row["starts_s"]
        if (row["archive"] != name + ".zip" or row["edf"] != f"{name}/{name}.edf"
                or row["score"] != f"{name}/{name}.txt"
                or row["mask"].lower() != f"Artifact matrix/{name}_artndxn.mat".lower()
                or not re.fullmatch("[a-z0-9]{5}", row["osf_id"])
                or any(not re.fullmatch("[0-9a-f]{64}", h) for h in
                       (row["archive_sha256"], row["score_sha256"], row["edfHeaderSha256"], EDF_SHA256[name]))):
            raise ValueError("Unexpected ANPHY-Sleep paths or digests")
        if (stamps != sorted(set(stamps)) or len(stamps) != row["selected"] or row["selected"] != SHAPE[0]
                or not SHAPE[0] <= row["eligibleN3"] <= row["artifactFreeN3"] <= row["completeN3"]
                or any(type(t) is not int or t % rh.pilot.EPOCH or t < rh.pilot.PAD or
                       t + rh.pilot.EPOCH + rh.pilot.PAD > row["durationS"] for t in stamps)):
            raise ValueError("Invalid N3 preflight selection")


def _lock(model_sha256):
    if not model_sha256 or not MODEL.is_file() or digest(MODEL) != model_sha256:
        raise ValueError("Provide the exact frozen traveling-v6 model digest")
    model = json.loads(MODEL.read_text(encoding="utf8"))
    if (model.get("id") != "traveling-v6" or model.get("stage") != "frozen"
            or not isinstance(model.get("recipe"), dict) or not model["recipe"]):
        raise ValueError("A frozen traveling-v6 recipe is required")


def _folder(cache, name):
    dest = cache / name
    if dest.is_symlink() or (dest.exists() and dest.resolve().parent != cache.resolve()):
        raise ValueError("Invalid ANPHY-Sleep cache directory")
    return dest


def fetch(cache, workers=1, *, verify_only=False):
    _check_roster(PLAN)
    cache = Path(cache)
    if not verify_only:
        cache.mkdir(exist_ok=True, parents=True)
    acquire(cache, ARTIFACT, verify_only)

    def extract(row):
        sub = row["subject"]
        source = Remote(row["archive"], row["osf_id"], row["archive_bytes"], row["archive_sha256"])
        path = acquire(cache, source, verify_only)
        folder = _folder(cache, sub)
        if not verify_only:
            folder.mkdir(exist_ok=True)
        with ZipFile(path) as archive:
            _extract_one(archive, sub, folder, sub + ".txt", row["score_sha256"], verify_only=verify_only)
            _extract_one(archive, sub, folder, sub + ".edf", EDF_SHA256[sub], verify_only=verify_only,
                         size=row["edf_bytes"])
        print(f"Verified {sub} scores and EDF", flush=True)

    with ThreadPoolExecutor(workers) as pool:
        list(pool.map(extract, PLAN["recordings"]))


def _epochs(cache, masks, row):
    name = row["subject"]
    _folder(cache, name)
    edf_path, score = cache / row["edf"], cache / row["score"]
    verify(edf_path, row["edf_bytes"], EDF_SHA256[name])
    if score.is_symlink() or digest(score) != row["score_sha256"]:
        raise ValueError("Unexpected visual staging file")
    edf = rh.pilot._ContinuousEDF(edf_path)
    with edf_path.open("rb") as f:
        fixed = f.read(256)
        n = int(fixed[252:256])
        fields = f.read(256 * n)
    if (sha256(fixed + fields).hexdigest() != row["edfHeaderSha256"]
            or fields[16*(n-1):16*n].strip() != b"EDF Annotations"
            or edf.seconds != row["durationS"]):
        raise ValueError("EDF acquisition header differs from preflight")
    width = int(fields[224*n-8:224*n])
    starts, counts = rh._screen(masks, score, edf.seconds, row)
    if counts != _counts(row) or starts.tolist() != row["starts_s"]:
        raise ValueError("N3 selection differs from preflight")
    return np.stack([rh._window(edf, int(t), width) for t in starts])


def _counts(row):
    return {k: row[k] for k in ("completeN3", "artifactFreeN3", "eligibleN3", "selected")}


def _check_array(epochs):
    if (epochs.shape != SHAPE or epochs.dtype != np.float64 or not np.isfinite(epochs).all()
            or not np.allclose(epochs.mean(axis=1), 0, atol=1e-8)
            or np.any(np.ptp(epochs, axis=-1) == 0)):
        raise ValueError("Invalid prepared N3 recording")


def _record(row, checksum):
    return {"subject": row["subject"], "screening": _counts(row), "starts_s": row["starts_s"],
            "signal_sha256": EDF_SHA256[row["subject"]], "scoring_sha256": row["score_sha256"],
            "prepared_sha256": checksum}


def _manifest(model_sha256, records):
    return {"cohort": PLAN["id"], "source": PLAN["source"], "excluded": PLAN["excluded"],
            "model_sha256": model_sha256, "protocol_sha256": rh.pilot._text_digest(PLAN_PATH),
            "preparation_sha256": rh.pilot._text_digest(__file__), "identity": rh.identity(),
            "units": "microvolts", "shape": list(SHAPE), "records": records}


def _publish(path, data):
    checksum = sha256(data).hexdigest()
    if path.exists() or path.is_symlink():
        verify(path, len(data), checksum)
        return checksum
    # Concurrent writers can never replace an existing file. A failed write
    # leaves no partially published array for a subsequent run to mistake as valid.
    partial = None
    try:
        with NamedTemporaryFile(dir=path.parent, suffix=".part", delete=False) as f:
            partial = Path(f.name)
            f.write(data)
        verify(partial, len(data), checksum)
        if os.name == "nt":
            partial.rename(path)
        else:
            path.hardlink_to(partial)
    finally:
        if partial is not None:
            partial.unlink(missing_ok=True)
    return checksum


def prepare(cache, model_sha256, workers=1):
    """Publish the manifest last. Never overwrite a different or incomplete file."""
    _lock(model_sha256)
    _check_roster(PLAN)
    cache = Path(cache)
    masks = cache / ARTIFACT.name
    verify(masks, ARTIFACT.size, ARTIFACT.sha256)
    dest = _folder(cache, "prepared")
    dest.mkdir(exist_ok=True)

    def process(row):
        with ZipFile(masks) as artifact:
            epochs = _epochs(cache, artifact, row)
        _check_array(epochs)
        payload = BytesIO()
        np.save(payload, epochs, allow_pickle=False)
        checksum = _publish(dest / (row["subject"] + ".npy"), payload.getvalue())
        return _record(row, checksum)

    with ThreadPoolExecutor(workers) as pool:
        records = list(pool.map(process, PLAN["recordings"]))
    _lock(model_sha256)
    report = _manifest(model_sha256, records)
    _publish(dest / "manifest.json", (json.dumps(report, indent=2, allow_nan=False) + "\n").encode())
    return report


def load_prepared(cache, model_sha256):
    """Return {subject: [epoch, channel, sample]} after validating the entire roster."""
    _lock(model_sha256)
    _check_roster(PLAN)
    folder = _folder(Path(cache), "prepared")
    manifest = folder / "manifest.json"
    if manifest.is_symlink():
        raise ValueError("Unexpected manifest link")
    report = json.loads(manifest.read_text(encoding="utf8"))
    records = [_record(row, r["prepared_sha256"]) for row, r in
               zip(PLAN["recordings"], report["records"], strict=True)]
    if not matches_measurement(report, _manifest(model_sha256, records)):
        raise ValueError("Prepared scalp data do not match the model, roster or protocol")
    result = {}
    for r in records:
        path = folder / (r["subject"] + ".npy")
        if path.is_symlink() or digest(path) != r["prepared_sha256"]:
            raise ValueError("Prepared scalp array has changed")
        epochs = np.load(path, allow_pickle=False)
        _check_array(epochs)
        result[r["subject"]] = epochs
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    action = parser.add_mutually_exclusive_group(required=True)
    action.add_argument("--fetch", action="store_true")
    action.add_argument("--verify-only", action="store_true")
    action.add_argument("--prepare", action="store_true")
    parser.add_argument("--cache", required=True, type=Path)
    parser.add_argument("--workers", type=int, choices=range(1, 4), default=1)
    parser.add_argument("--model-sha256", type=str.lower)
    args = parser.parse_args()
    if args.prepare:
        prepare(args.cache, args.model_sha256, args.workers)
        print(f"Prepared {len(SUBJECTS)} recordings in {args.cache / 'prepared'}")
    elif args.model_sha256:
        parser.error("--model-sha256 requires --prepare")
    else:
        fetch(args.cache, args.workers, verify_only=args.verify_only)


if __name__ == "__main__":
    main()
