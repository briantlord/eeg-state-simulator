"""Regenerate selected research rows and count logical signal.f64 reads.

Use the pinned harness environment, one BLAS thread and temporary storage outside
the project. The default checks the current tree against the archived rows and
the measured baseline in workflows.json. Pass --baseline DIR to remeasure the
pre-migration checkout in a separate interpreter. No panels are published.
Exact JSON comparisons can surface floating-point differences across platforms.
"""
from __future__ import annotations

import argparse
from contextlib import redirect_stdout
from hashlib import sha256
from importlib.metadata import version
import json
from pathlib import Path
import platform
import subprocess
import sys
from unittest.mock import patch

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]


def fingerprint(result):
    data = json.dumps(result, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return sha256(data.encode()).hexdigest()


class SampleComplete(Exception):
    """Stop before aggregation and report publication."""


def capture(root):
    sys.path.insert(0, str(root))
    from prep import epochio
    from prep.reference import adaptive_evaluate, individual_evaluate, n3_evaluate
    from prep.reference import regional_evaluate, spectral_pairs, traveling_evaluate

    reads, samples = 0, []
    read = epochio._CheckedFiles.read

    def counted(self, path, **kwargs):
        nonlocal reads
        data = read(self, path, **kwargs)
        reads += path.name == "signal.f64"
        return data

    def sample(release, module, arm):
        archive = root / "docs/validation" / release
        paired = json.loads((archive / "paired.json").read_bytes())

        # Run the real nested worker on a small subset of its original jobs.
        # The paired and repeat panels share the worker but use different hashes.
        def measure(worker, jobs):
            for repeat in (False, True) if hasattr(module, "repeat_jobs") else (False,):
                name = "repeat-synthetic.json" if repeat else "paired.json"
                panel = json.loads((archive / name).read_bytes()) if repeat else paired
                model = "individual-v8" if repeat and arm == "v8-person" else arm
                expected = next(r for r in panel["records"] if r["arm"] == model
                                and (module != n3_evaluate or r["duration_s"] == 90))
                seed, participant = expected["seed"], expected.get("participant_seed")
                seconds = panel["duration_s"] if repeat else expected["duration_s"]
                job = (seed, seconds, model) if module == n3_evaluate else (seed, model, participant)
                if job not in (module.repeat_jobs() if repeat else jobs):
                    raise ValueError(f"Missing job {job}")
                start = reads
                result = worker(job)
                digest = fingerprint(result if repeat else result[0])
                if digest != fingerprint(expected):
                    raise ValueError(f"Recomputed row differs from {release}/{name} for {job}")
                samples.append(dict(archive=f"{release}/{name}", arm=model, seed=seed,
                                    participantSeed=participant, epochs=seconds // 30,
                                    resultSha256=digest, reads=reads - start))
            raise SampleComplete

        entry = module.evaluate if hasattr(module, "evaluate") else module.generate_panel
        with patch.object(module, "ThreadPoolExecutor") as pool:
            pool.return_value.__enter__.return_value.map.side_effect = measure
            try:
                entry(paired["frozen_model_sha256"], workers=1)
            except SampleComplete:
                return
            raise RuntimeError("Worker was not sampled")

    with patch.object(epochio._CheckedFiles, "read", counted), redirect_stdout(sys.stderr):
        sample("0.14.0", n3_evaluate, "hmc-v4")
        sample("0.15.0", regional_evaluate, "regional-v5")
        sample("0.16.0", traveling_evaluate, "traveling-v6")
        sample("0.17.0", adaptive_evaluate, "adaptive-v7")
        sample("0.18.0", individual_evaluate, "v8-person")
        start = reads
        pair = spectral_pairs.pair(("n2", 74201, 60))
        samples.append(dict(state="n2", arms=["reference", "hmc-v3"], seed=74201, epochs=4,
                            resultSha256=fingerprint(pair), reads=reads - start))
    return samples


def audit(baseline):
    if baseline:
        cmd = [sys.executable, str(Path(__file__).resolve()), "--capture", str(baseline.resolve())]
        previous = json.loads(subprocess.check_output(cmd))
    else:
        previous = json.loads((HERE / "workflows.json").read_bytes())["samples"]
        for row in previous:
            row.pop("afterReads")
            row["reads"] = row.pop("beforeReads")
    current = capture(ROOT)
    for old, new in zip(previous, current, strict=True):
        before, after = old.pop("reads"), new.pop("reads")
        if old != new:
            raise ValueError(f"Job or result differs from baseline for seed {new['seed']}")
        if after != new["epochs"]:
            raise ValueError(f"Expected one read per epoch for seed {new['seed']}")
        new.update(beforeReads=before, afterReads=after)
    return {
        "python": platform.python_version(), "os": platform.system(),
        "numpy": version("numpy"), "scipy": version("scipy"), "yasa": version("yasa"),
        "scope": "Eight complete archived rows and one two-arm N2 spectral pair compared with the baseline.",
        "digest": "SHA-256 of sorted compact JSON for each row or the complete N2 pair.",
        "reads": "Calls returning signal.f64 bytes during generation and analysis. OS caching allowed.",
        "epochs": sum(r["epochs"] for r in current),
        "beforeReads": sum(r["beforeReads"] for r in current),
        "afterReads": sum(r["afterReads"] for r in current), "samples": current,
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--baseline", type=Path, help="Trusted checkout before the research reader migration")
    parser.add_argument("--capture", type=Path, help=argparse.SUPPRESS)
    args = parser.parse_args()
    result = capture(args.capture) if args.capture else audit(args.baseline)
    print(json.dumps(result, indent=2, allow_nan=False))
