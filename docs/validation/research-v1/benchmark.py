"""Compare verified reads of the same export under two Python workflows.

Run from the project root with the harness environment active:
    python docs/validation/research-v1/benchmark.py --work DIR
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import platform
from statistics import median
import sys
from tempfile import TemporaryDirectory
from time import perf_counter
from unittest.mock import patch

import numpy as np

ROOT = Path(__file__).resolve().parents[3]
sys.path.insert(0, str(ROOT))
from prep import epochio


RECIPE = dict(seed=78601, participant_seed=78501, state="n3", spectral_model="individual-v8",
              epochs=10, csv=False)


def analyze(loader, path):
    run = loader(path)
    data, channels = run.concatenated()
    truth = run.epoch(0).truth
    epoch = run.digest()
    continuous = (run.digests["continuous"]["sha256"] if isinstance(run, epochio.Recording)
                  else hashlib.sha256(data).hexdigest())
    return data, (channels, truth, run.events, run.physiology, epoch, continuous)


def count_reads(loader, path):
    """Instrument just one warm-up per reader. No instrumentation in timed trials."""
    stats = dict(signalReads=0, signalBytes=0, totalReads=0, totalBytes=0)
    original = epochio._CheckedFiles.read

    def count(self, file, **kwargs):
        raw = original(self, file, **kwargs)
        stats["totalReads"] += 1
        stats["totalBytes"] += len(raw)
        if file.name == "signal.f64":
            stats["signalReads"] += 1
            stats["signalBytes"] += len(raw)
        return raw

    with patch.object(epochio._CheckedFiles, "read", count):
        result = analyze(loader, path)
    return result, stats


def benchmark(path):
    run = epochio.generate(path, **RECIPE)
    readers = {"load_run": epochio.load_run, "load_recording": epochio.load_recording}
    stats = {}
    (signal, expected), stats["load_run"] = count_reads(epochio.load_run, path)
    (matrix, actual), stats["load_recording"] = count_reads(epochio.load_recording, path)
    if expected != actual or not np.array_equal(signal, matrix):
        raise ValueError("Readers disagree on samples, labels, truth, events, physiology or hashes")
    if stats["load_recording"]["signalReads"] != RECIPE["epochs"]:
        raise ValueError("Expected one signal read per epoch")

    audit = ROOT / "docs/review-2026-12-13/io-audit.json"
    control = json.loads(audit.read_bytes())["trials"][0]
    if expected[-2:] != (control["epochMajor"], control["channelMajor"]):
        raise ValueError("Sample digests differ from the historical I/O audit")

    for counts in stats.values():
        counts["seconds"] = []
    for i in range(6):
        for name in (reversed(readers) if i % 2 else readers):
            start = perf_counter()
            result = analyze(readers[name], path)
            elapsed = perf_counter() - start
            if expected != result[1] or not np.array_equal(signal, result[0]):
                raise ValueError(f"Trial {i + 1} differs from warm-up for {name}")
            stats[name]["seconds"].append(round(elapsed, 6))
            del result
    for counts in stats.values():
        counts["medianSeconds"] = round(median(counts["seconds"]), 6)

    return {
        "python": platform.python_version(), "numpy": np.__version__, "os": platform.system(),
        "generator": run.generator_version, "recipe": RECIPE,
        "workload": "Verify, join, first truth, epoch and continuous hashes, events and physiology",
        "timing": "One counted warm-up each, then six alternating pairs. Export and comparisons excluded.",
        "readCounts": "Verified file reads and bytes returned, including repeated reads. OS caching allowed.",
        "epochMajor": expected[-2], "channelMajor": expected[-1],
        "matchesHistoricalDigests": True, "identicalResults": True, "readers": stats,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--work", type=Path, required=True)
    work = parser.parse_args().work
    work.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=work) as scratch:
        print(json.dumps(benchmark(Path(scratch) / "run"), indent=2, allow_nan=False))
