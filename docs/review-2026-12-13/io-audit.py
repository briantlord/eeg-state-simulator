"""Offline simulator audit. Run from the repository root. Only temporary synthetic files are changed."""
from pathlib import Path
import hashlib
import json
import struct
import subprocess
import sys
import tempfile
import time
from unittest.mock import patch

import numpy as np

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
from prep.epochio import iter_batch, load_run, EpochIOError


def generate(command, folder, flags):
    args = ["node", "--experimental-strip-types", "--no-warnings",
            str(ROOT / "bin" / command), "--out", str(folder), *flags]
    start = time.perf_counter()
    subprocess.run(args, cwd=ROOT, capture_output=True, check=True)
    return round(time.perf_counter() - start, 4)


def audit(tmp):
    out = {"python": sys.version.split()[0], "trials": []}
    real = np.fromfile
    reads = []

    def count(path, *args, **kwargs):
        reads.append(Path(path).name)
        return real(path, *args, **kwargs)

    for i, csv in enumerate([True, False, False, True, True, False]):
        path = tmp / f"single-{i}"
        seconds = generate("eegsim-export.mts", path, [
            "--seed", "78601", "--state", "n3", "--epochs", "10",
            "--spectral-model", "individual-v8", "--participant-seed", "78501",
            "--csv", str(csv).lower()])
        size = sum(f.stat().st_size for f in path.rglob("*") if f.is_file())
        reads.clear()
        with patch.object(np, "fromfile", count):
            run = load_run(path)
            x, _ = run.concatenated()
            run.epoch(0)
            joined_reads = reads.count("signal.f64")
            epoch_major = run.digest()
            total_reads = reads.count("signal.f64")
        out.update(version=run.generator_version, loadJoinFirstReads=joined_reads,
                   plusEpochDigestReads=total_reads)
        h = hashlib.sha256(x.tobytes()).hexdigest()
        out["trials"].append(dict(csv=csv, seconds=seconds, bytes=size,
                                  epochMajor=epoch_major, channelMajor=h))
    assert len({r["epochMajor"] for r in out["trials"]}) == 1
    assert len({r["channelMajor"] for r in out["trials"]}) == 1
    archived = json.loads((ROOT / "docs/validation/0.18.0/repeat-synthetic.json").read_bytes())
    out["matchesArchivedTrial"] = any(r["arm"] == "individual-v8" and r["seed"] == 78601
        and r["signal_sha256"] == h for r in archived["records"])
    phy = path / "physiology.json"
    obj = json.loads(phy.read_bytes())
    obj["cardiac"]["rrIntervalsS"][0] = 300
    phy.write_text(json.dumps(obj), encoding="utf8")
    try:
        load_run(path)
    except EpochIOError:
        out["inconsistentRRaccepted"] = False
    else:
        out["inconsistentRRaccepted"] = True
    batch = tmp / "batch"
    generate("eegsim-batch.mts", batch, ["--records", "1", "--epochs", "2", "--states", "n3"])
    run, = iter_batch(batch)
    file = run.path / "epoch_00000" / "signal.f64"
    out["initial"] = float(run.epoch(0).signal[0, 0])
    with file.open("r+b") as handle:
        handle.write(struct.pack("<d", 42))
    try:
        out["reopenedSample"] = float(run.epoch(0).signal[0, 0])
    except EpochIOError:
        out["reopenedSample"] = "rejected"
    try:
        list(iter_batch(batch))
    except EpochIOError:
        out["freshRead"] = "rejected"
    else:
        out["freshRead"] = "accepted"
    return out


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="eeg-audit-") as directory:
        print(json.dumps(audit(Path(directory)), indent=2))
