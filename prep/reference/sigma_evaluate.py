"""Generate a frozen Pooled v9 sigma decomposition on fresh development seeds.

python -m prep.reference.sigma_evaluate --workers 6
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import math
from pathlib import Path
import re
import subprocess
import tempfile

import numpy as np

from ..measurements import digest, repeat_identity
from ..signal_identity import signal_identity
from . import pooled_evaluate as v9
from . import sigma_power as power
from .spectral_fit import ROOT, read, sha

PLAN_PATH = ROOT/"prep/fixtures/sigma_stability_v1.json"
PLAN = read(PLAN_PATH)
OUT = ROOT/"prep/out/phase13"
ARCHIVE = ROOT/"docs/validation/sigma-v1"
PANEL = Path(__file__).with_name("sigma_panel.mts")
PARTS = [*power.PARTS, "noEvents"]
META = ("eventsSha256", "auxiliarySha256", "partsSha256", "fullSha256")
MODEL = v9.fit.MODEL
LEADS = v9.LEADS
N = PLAN["seconds"] * PLAN["fs"]


def jobs(plan=PLAN):
    people = range(plan["participantStart"], plan["participantStart"] + plan["profiles"])
    pairs = [(p, plan["recordingStart"] + 2*i + j) for i, p in enumerate(people) for j in (0, 1)]
    ids = [*people, *(s for _, s in pairs), plan["bootstrapSeed"]]
    used = {v9.PLAN["bootstrapSeed"], *(k for job in v9.jobs() for k in job)}
    for partition in ("train", "direction", "trait"):
        used.update(k for job in v9.fit.v8.jobs(partition) for k in job)
    if (not pairs or len(set(ids)) != len(ids) or used.intersection(ids)
            or not all(type(i) is int and 0 <= i < 2**32 for i in ids)
            or plan["stage"] != "n3" or plan["seconds"] != 300 or plan["fs"] != 256
            or plan["bandHz"] != [11, 16] or plan["epochSeconds"] != 30):
        raise ValueError("Invalid or reused sigma study design")
    return pairs


def header():
    if (sha(MODEL) != PLAN["modelSha256"] or read(MODEL)["id"] != PLAN["model"]
            or read(MODEL)["stage"] != "frozen" or read(PLAN_PATH) != PLAN):
        raise ValueError("Frozen model or study design changed")
    calibration = read(v9.CALIBRATION)
    return dict(schema="sigma-epochs-v1", protocolSha256=sha(PLAN_PATH),
                modelSha256=sha(MODEL), generatorVersion=calibration["generator_version"],
                fingerprint=calibration["fingerprint"], calibrationSha256=sha(v9.CALIBRATION),
                panelSha256=hashlib.sha256(PANEL.read_text("utf8").encode("utf8")).hexdigest(),
                measurement=repeat_identity(), terms=list(power.TERMS),
                termShape=[10, 2, len(power.TERMS)], leadOrder=["frontal", "posterior"],
                channels=LEADS, samples=N, fs=PLAN["fs"], epochSamples=30*PLAN["fs"],
                layouts={"fullSha256": "eeg-f64le-channel-sample-v1",
                         "epochSha256": "eeg-f64le-epoch-channel-sample-v1",
                         "partsSha256": "f64le-part-lead-sample-v1"}, parts=PARTS)


def _check(meta, job):
    if (type(meta["seed"]) is not int or type(meta["participantSeed"]) is not int
            or (meta["participantSeed"], meta["seed"]) != job):
        raise ValueError("Incorrect participant or recording seed")
    expected = v9.gains(job[0], read(MODEL)["recipe"])[PLAN["model"]]
    for k, value in zip(("frontalGain", "posteriorGain"), expected, strict=True):
        if type(meta[k]) not in (float, int) or not math.isclose(meta[k], value, rel_tol=1e-12):
            raise ValueError("Wrong participant gain")
    if (meta["counts"].keys() != {"fast", "slow", "other"}
            or not all(type(n) is int and n >= 0 for n in meta["counts"].values())
            or not all(isinstance(meta[k], str) and re.fullmatch("[a-f0-9]{64}", meta[k]) for k in META)):
        raise ValueError("Invalid event counts or source hash")


def measure(folder, job):
    """Read each original once. Retain per-epoch powers and hashes only."""
    meta = read(folder/"meta.json")
    _check(meta, job)
    if (meta["modelSha256"] != PLAN["modelSha256"] or meta["fs"] != PLAN["fs"]
            or meta["n"] != N or meta["parts"] != PARTS or meta["channels"] != LEADS):
        raise ValueError("Unexpected generator or component layout")
    full = np.frombuffer((folder/"full.f64").read_bytes(), dtype="<f8").reshape(len(LEADS), N)
    identity = signal_identity(full, LEADS, N//10)
    if identity["continuous"]["sha256"] != meta["fullSha256"]:
        raise ValueError("Original EEG changed")
    raw = (folder/"parts.f64").read_bytes()
    if hashlib.sha256(raw).hexdigest() != meta["partsSha256"]:
        raise ValueError("Component EEG changed")
    parts = np.frombuffer(raw, dtype="<f8").reshape(len(PARTS), 2, N)
    result = power.describe(full, LEADS, parts, meta["fs"])
    row = {k: meta[k] for k in ("seed", "participantSeed", "counts", "frontalGain",
                                "posteriorGain", "maxError", *META)}
    row.update(epochSha256=identity["epoch"]["sha256"], terms=result["terms"].tolist(),
               maxVoltageError=result["maxVoltageError"], maxPowerError=result["maxPowerError"])
    return dict(**row, recordSha256=digest(row))


_HISTORICAL_HEADER = {
    "panelSha256": "b49e1994a3d5ccff44f040447eac075b45ced13d052b99daae6b4a2b294ec8a4",
    "calibrationSha256": "af57ed3b98b037d34cd39936dd8d304f71e9fc5b5a78c9268302c37240ed3587",
    "fingerprint": {
        "registrySha256": "0fa71e709aa995ec2bafd554b23eadc4ba4707f69e47e7f9b2a15c5fbc187621",
        "projectionSha256": "0454a32c37f49967036111aaea4650092356796473043736a292f0587f5e3167",
        "montageSha256": "4d1f35a4560d5182bfd49e6fafd7e8835ddce6c817e92bb52242f0ca5ffbaa45",
        "implementationSha256": "aab26192f4ce175d32e16ce8993d3534c1da1c5a115194b53308791e3694cd32",
    },
}


def validate(data):
    live = header()
    archived = {**live, **_HISTORICAL_HEADER}
    actual = digest({k: val for k, val in data.items() if k != "records"})
    if actual not in (digest(live), digest(archived)):
        raise ValueError("Study inputs or signal layout changed")
    seen = set()
    for row, job in zip(data["records"], jobs(), strict=True):
        _check(row, job)
        if (row["recordSha256"] != digest({k: v for k, v in row.items() if k != "recordSha256"})
                or not re.fullmatch("[a-f0-9]{64}", row["epochSha256"])
                or row["fullSha256"] in seen):
            raise ValueError("Changed or repeated sigma record")
        seen.add(row["fullSha256"])
        if any(type(row[k]) not in (float, int) or not 0 <= row[k] <= 1e-9
               for k in ("maxError", "maxVoltageError", "maxPowerError")):
            raise ValueError("Signal or power reconstruction failed")
        x = np.asarray(row["terms"])
        if x.shape != tuple(data["termShape"]) or x.dtype.kind not in "fiu" or not np.isfinite(x).all():
            raise ValueError("Invalid power terms")


def evaluate(workers):
    def generate(job):
        person, seed = job
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)/"panel"
            subprocess.run(["node", "--experimental-strip-types", "--no-warnings", str(PANEL),
                            str(seed), str(person), str(folder)], cwd=ROOT, check=True)
            row = measure(folder, job)
        print("Verified", person, seed, flush=True)
        return row

    source = header()
    with ThreadPoolExecutor(max_workers=workers) as pool:
        data = dict(**source, records=list(pool.map(generate, jobs())))
    validate(data)
    OUT.mkdir(parents=True, exist_ok=True)
    (OUT/"records.json").write_text(json.dumps(data, separators=(",", ":"), allow_nan=False) + "\n",
                                    encoding="ascii", newline="\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workers", type=int, default=1, choices=range(1, 9))
    evaluate(parser.parse_args().workers)
