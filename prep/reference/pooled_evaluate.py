"""Evaluate a locked experimental model on new matched synthetic pairs only.

python -m prep.reference.pooled_evaluate --model-sha256 HEX --workers 6
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import math
from pathlib import Path
import re
import subprocess
import tempfile

import numpy as np

from ..measurements import digest, measure_repeat, repeat_identity
from ..regional_truth import _draw
from ..signal_identity import signal_identity
from . import pooled_fit as fit
from .pooled_stats import ARMS
from .spectral_fit import ROOT, read, sha, write

PLAN = fit.PLAN["evaluation"]
PANEL = Path(__file__).with_name("pooled_panel.mts")
CALIBRATION = ROOT / "data/snr_calibration.json"
LEADS = fit.v8.LEADS
FS = 256
N = FS*PLAN["seconds"]


def jobs(plan=PLAN):
    people = range(plan["participantStart"], plan["participantStart"] + plan["profiles"])
    pairs = [(p, plan["recordingStart"]+2*i+j) for i, p in enumerate(people) for j in range(2)]
    ids = [*people, *(s for p, s in pairs), plan["bootstrapSeed"]]
    earlier = {k for split in ("train", "trait", "direction")
               for pair in fit.v8.jobs(split) for k in pair}
    if (not pairs or len(set(ids)) != len(ids) or earlier.intersection(ids)
            or not all(type(i) is int and 0 <= i < 2**32 for i in ids)
            or tuple(plan["arms"]) != ARMS or plan["seconds"] != 300):
        raise ValueError("Unexpected panel or overlapping seed groups")
    return pairs


def header(model_sha):
    calibration = read(CALIBRATION)
    return dict(schema="pooled-records-v1", modelSha256=model_sha,
                planSha256=sha(fit.PLAN_PATH), panelSha256=hashlib.sha256(
                    PANEL.read_text("utf8").encode("utf8")).hexdigest(),
                measurement=repeat_identity(), generatorVersion=calibration["generator_version"],
                fingerprint=calibration["fingerprint"], calibrationSha256=sha(CALIBRATION),
                state="n3", fs=FS, channels=LEADS, samples=N, epochSamples=30*FS,
                layouts={"sha256": "eeg-f64le-channel-sample-v1",
                         "epochSha256": "eeg-f64le-epoch-channel-sample-v1"})


def gains(person, recipe):
    """Reconstruct the TS substreams and both gains independently of panel metadata."""
    shared, contrast = _draw(person, "sigma"), _draw(person, "sigma-contrast")
    scalar = math.exp(read(fit.v8.v7.MODEL)["recipe"]["sigmaSpread"]*shared)

    def pair(r, z):
        u = r["sharedSpread"] * shared
        return (math.exp(r["frontalOffset"] + u + r["frontalSpread"]*z),
                math.exp(r["posteriorOffset"] + u - r["posteriorSpread"]*z))

    return {"adaptive-v7": (scalar, scalar),
            "individual-v8": pair(read(fit.v8.MODEL)["recipe"], contrast),
            "pooled-v9": pair(recipe, contrast), "common-only": pair(recipe, 0)}


def check_row(row, job, recipe):
    if ((row["participantSeed"], row["seed"]) != job or set(row["arms"]) != set(ARMS)
            or any(type(row[k]) is not int for k in ("participantSeed", "seed"))):
        raise ValueError("Wrong recording or participant")
    hashes = [row["eventsSha256"], row["auxiliarySha256"]]
    for arm, expected in gains(job[0], recipe).items():
        item = row["arms"][arm]
        for key, value in zip(("frontalGain", "posteriorGain"), expected, strict=True):
            if (type(item[key]) not in (int, float)
                    or not math.isclose(item[key], value, rel_tol=1e-12, abs_tol=1e-12)):
                raise ValueError(f"Unexpected {arm} {key}")
        if digest(item["metrics"]) != item["resultSha256"]:
            raise ValueError(f"{arm} result digest changed")
        hashes.extend([item["sha256"], item["epochSha256"]])
    if not all(isinstance(h, str) and re.fullmatch("[a-f0-9]{64}", h) for h in hashes):
        raise ValueError("Invalid SHA-256")


def measure(folder, job, model_sha, recipe):
    meta = read(folder/"meta.json")
    if (meta["modelSha256"] != model_sha or meta["fs"] != FS or meta["n"] != N
            or meta["channels"] != LEADS or set(meta["arms"]) != set(ARMS)):
        raise ValueError("Mismatched source or panel dimensions")
    row = {k: meta[k] for k in ("participantSeed", "seed", "eventsSha256", "auxiliarySha256")}
    row["arms"] = {}
    for arm in ARMS:
        source = meta["arms"][arm]
        x = np.frombuffer((folder/f"{arm}.f64").read_bytes(), dtype="<f8").reshape(len(LEADS), N)
        hashes = signal_identity(x, LEADS, 30*FS)
        if hashes["continuous"]["sha256"] != source["sha256"]:
            raise ValueError(f"{arm} raw EEG checksum failed")
        result = measure_repeat(x, LEADS, FS)
        row["arms"][arm] = {**source, "epochSha256": hashes["epoch"]["sha256"],
                            "metrics": result["metrics"], "resultSha256": result["resultSha256"]}
        del x
    check_row(row, job, recipe)
    return row


_HISTORICAL_HEADER = {
    "panelSha256": "5abcb7c625122a69d83ddfdce896fd61ba5bdc51b5cfed32c3bb7a59b480a0ec",
    "calibrationSha256": "af57ed3b98b037d34cd39936dd8d304f71e9fc5b5a78c9268302c37240ed3587",
    "fingerprint": {
        "registrySha256": "0fa71e709aa995ec2bafd554b23eadc4ba4707f69e47e7f9b2a15c5fbc187621",
        "projectionSha256": "0454a32c37f49967036111aaea4650092356796473043736a292f0587f5e3167",
        "montageSha256": "4d1f35a4560d5182bfd49e6fafd7e8835ddce6c817e92bb52242f0ca5ffbaa45",
        "implementationSha256": "aab26192f4ce175d32e16ce8993d3534c1da1c5a115194b53308791e3694cd32",
    },
}


def validate(data, model_sha):
    model = fit.lock(model_sha)
    live = header(model_sha)
    archived = {**live, **_HISTORICAL_HEADER}
    actual = digest({k: v for k, v in data.items() if k != "records"})
    if actual not in (digest(live), digest(archived)):
        raise ValueError("Recording metadata changed")
    recordings = set()
    for job, row in zip(jobs(), data["records"], strict=True):
        check_row(row, job, model["recipe"])
        for arm in ARMS:
            signal = row["arms"][arm]["sha256"]
            if signal in recordings:
                raise ValueError("Duplicated waveform in evaluation panel")
            recordings.add(signal)
    return model


def evaluate(model_sha, workers):
    model = fit.lock(model_sha)
    metadata = header(model_sha)

    def generate(job):
        person, seed = job
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)/"panel"
            subprocess.run(["node", "--experimental-strip-types", "--no-warnings", str(PANEL),
                            str(seed), str(person), str(folder), str(fit.MODEL)], cwd=ROOT, check=True)
            row = measure(folder, job, model_sha, model["recipe"])
        print("Verified", person, seed, flush=True)
        return row

    with ThreadPoolExecutor(max_workers=workers) as pool:
        data = dict(**metadata, records=list(pool.map(generate, jobs())))
    validate(data, model_sha)
    write(fit.OUT/"records.json", data)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-sha256", required=True)
    parser.add_argument("--workers", type=int, default=1, choices=range(1, 9))
    args = parser.parse_args()
    evaluate(args.model_sha256, args.workers)
