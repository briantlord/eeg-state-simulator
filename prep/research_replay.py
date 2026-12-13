"""Replay paired-night summaries from pinned records, optionally checking synthetic EEG."""
from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
import hashlib
import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory

from .epochio import generate
from .measurements import digest, measure_repeat, repeat_identity
from .reference import repeat_nights as repeat

ARCHIVE = Path(__file__).resolve().parents[1] / "docs" / "validation"
HUMAN = "b222e087e6105e9ed2e985f594808ec652f0630735a5bc3899d976840270b71d"
# Each version used the same estimator but a distinct roster and set of models.
SYNTHETIC = {
    "0.16.0": "c8f1332b37eb434745a6b0b96792e7a41a475366e8dbf477b7b3978b96078fbe",
    "0.17.0": "2a3f29b660a05f42a0715aa563bdf9d710b2b780efd534cd6b4fa87c15baeca6",
    "0.18.0": "35da4146c3fccef77a8e4305e968387b203a9b78d1bee4f8f341178a7d3e3164",
}
NEUTRAL = {"neutral-v6": "traveling-v6", "neutral-v7": "adaptive-v7"}


def _read(path, pin):
    data = path.read_bytes()
    if hashlib.sha256(data).hexdigest() != pin:
        raise ValueError(f"Archive digest mismatch for {path.parent.name}/{path.name}")
    return json.loads(data)


def _compare(actual, expected, label):
    """Compare structure, labels, counts and nulls exactly. Allow float roundoff only."""
    if type(actual) is type(expected):
        if isinstance(expected, dict) and actual.keys() == expected.keys():
            for k in expected:
                _compare(actual[k], expected[k], f"{label}.{k}")
            return
        if isinstance(expected, list) and len(actual) == len(expected):
            for i, (a, b) in enumerate(zip(actual, expected, strict=True)):
                _compare(a, b, f"{label}[{i}]")
            return
        if isinstance(expected, float):
            if math.isfinite(actual) and math.isclose(actual, expected, abs_tol=1e-10, rel_tol=1e-10):
                return
        elif not isinstance(expected, (list, dict)) and actual == expected:
            return
    raise ValueError(f"Replay differs at {label}")


def _human(root):
    data = _read(root / "0.16.0" / "repeat-human.json", HUMAN)
    _compare(repeat.PLAN, data["protocol"], "human protocol")
    groups = {}
    for mode in ("primary", "contiguous"):
        result = repeat._cohort(data["records"], mode)
        _compare(result, data[mode], f"human.{mode}")
        groups[mode] = {"pairs": len(result["included"]), "resultSha256": digest(result)}
    return {"archiveSha256": HUMAN, "participants": len(data["records"]), "groups": groups}


def _pairs(rows):
    # Neutral conditions still have a design pairing ID, but no injected trait.
    paired = {}
    seeds = set()
    for row in rows:
        if row["seed"] in seeds:
            raise ValueError("Duplicate recording seed in arm")
        seeds.add(row["seed"])
        paired.setdefault(row["participant_seed"], []).append(row["metrics"])
    return list(paired.values())


def _regenerate(row):
    arm = row["arm"]
    with TemporaryDirectory() as work:
        rec = generate(Path(work) / "run", seed=row["seed"], state="n3", epochs=repeat.COUNT,
                       spectral_model=NEUTRAL.get(arm, arm), materialize=True,
                       participant_seed=None if arm in NEUTRAL else row["participant_seed"])
    # These legacy hashes were made over continuous channel-major samples.
    key = f"{arm}.{row['seed']}"
    identity = rec.digests["continuous"]
    _compare(identity["sha256"], row["signal_sha256"], f"{key}.signal_sha256")
    measured = measure_repeat(rec.signal, rec.manifest["channels"], rec.manifest["fs"])
    _compare(measured["metrics"], row["metrics"], f"{key}.metrics")
    return {"seed": row["seed"], "generatorVersion": rec.generator_version,
            "layout": identity["layout"]["id"], "sha256": identity["sha256"],
            "resultSha256": measured["resultSha256"]}


def _verify(rows, workers):
    if not rows:
        return []
    if workers == 1:
        return list(map(_regenerate, rows))
    with ThreadPoolExecutor(max_workers=workers) as pool:
        return list(pool.map(_regenerate, rows))


def replay(root=ARCHIVE, *, waveforms="none", workers=1):
    """Default to saved measurements only. Never fetch files or refit a model."""
    if type(workers) is not int or not 1 <= workers <= 8:
        raise ValueError("Expected 1 to 8 workers")
    if waveforms not in ("none", "first", "all"):
        raise ValueError("Expected none, first or all")
    report = {"schema": "eeg-research-replay-v1", "measurement": repeat_identity(),
              "waveforms": waveforms, "human": _human(root), "synthetic": {}}
    for version, pin in SYNTHETIC.items():
        data = _read(root / version / "repeat-synthetic.json", pin)
        _compare(data["version"], version, "version")
        groups = {}
        for arm, expected in data["summary"].items():
            rows = [row for row in data["records"] if row["arm"] == arm]
            summary = repeat.summarize(_pairs(rows))
            _compare(summary, expected, f"{version}.{arm}")
            subset = {"none": [], "first": rows[:1], "all": rows}[waveforms]
            groups[arm] = {"pairs": len(rows) // 2, "resultSha256": digest(summary),
                           "verifiedSignals": _verify(subset, workers)}
        report["synthetic"][version] = {
            "archiveSha256": pin, "recordings": len(data["records"]), "groups": groups}
    return report
