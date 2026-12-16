"""Fetch the independent ten-person N3 cohort. Evaluation is a separate explicit step.

    python -m prep.reference.n3_reserve
    python -m prep.reference.n3_reserve --evaluate --frozen-model data/models/n3_model_v4.json --model-sha256 HEX

A download computes checksums on opaque bytes only. The evaluation path reads no
recording until the supplied model digest agrees with the locked recipe.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import urlopen

from .fetch_hmc_holdout import ROOT, BASE, DATA_BASE, digest
from .frozen_models import MODELS

FIXTURES = ROOT / "prep/fixtures"
PLAN_PATH = FIXTURES / "n3_reserve_v1.json"
PLAN = json.loads(PLAN_PATH.read_text(encoding="utf8"))
MODEL = MODELS / PLAN["model"]
CACHE = ROOT / "prep/realdata/hmc_n3_reserve"
OUT = ROOT / "prep/out/phase3/reserve.json"


def roster():
    names = PLAN["subjects"]
    if names != [f"SN{i:03d}" for i in range(26, 36)]:
        raise ValueError("Unexpected N3 reserve roster")
    previous = json.loads((FIXTURES / "state_realism_protocol.json").read_text(encoding="utf8"))
    if set(names).intersection(previous["development_subjects"] + previous["heldout_subjects"]):
        raise ValueError("N3 reserve overlaps a previous cohort")
    return list(names)


def filenames():
    return [subject + suffix for subject in roster() for suffix in (".edf", "_sleepscoring.edf")]


def expected_hashes(text, names=None):
    wanted = {"recordings/" + name: name for name in (filenames() if names is None else names)}
    found = {}
    for line in text.splitlines():
        if not line.strip():
            continue
        value, remote = line.split(maxsplit=1)
        name = wanted.get(remote.lstrip("*"))
        if name is None:
            continue
        if name in found or not re.fullmatch("[a-f0-9]{64}", value):
            raise ValueError(f"Invalid or duplicate publisher checksum for {name}")
        found[name] = value
    if set(found) != set(wanted.values()):
        raise ValueError("Publisher list missing one or more selected files")
    return found


def _download(destination, expected):
    """Verify a complete new file before publication. Refuse to clobber an existing one."""
    if destination.exists():
        if digest(destination) != expected:
            raise ValueError(f"Existing file has unexpected hash: {destination.name}")
        return
    checksum = hashlib.sha256()
    part = None
    try:
        with NamedTemporaryFile(dir=destination.parent, suffix=".part", delete=False) as tmp:
            part = Path(tmp.name)
            with urlopen(DATA_BASE + "recordings/" + destination.name, timeout=120) as remote:
                while block := remote.read(1024 * 1024):
                    tmp.write(block)
                    checksum.update(block)
        if checksum.hexdigest() != expected:
            raise ValueError(f"Publisher checksum mismatch for {destination.name}")
        # Another worker can finish this same pair during a slow transfer. On
        # POSIX rename would replace an existing file, so link without replacing.
        try:
            if os.name == "nt":
                part.rename(destination)
            else:
                destination.hardlink_to(part)
        except FileExistsError:
            if digest(destination) != expected:
                raise ValueError(f"Competing download differs: {destination.name}") from None
    finally:
        if part is not None:
            part.unlink(missing_ok=True)


def fetch():
    names = filenames()
    with urlopen(BASE + "SHA256SUMS.txt", timeout=60) as response:
        checksum_text = response.read().decode()
    hashes = expected_hashes(checksum_text)
    CACHE.mkdir(parents=True, exist_ok=True)
    for name in names:
        _download(CACHE / name, hashes[name])
        print(f"Verified {name}", flush=True)
    manifest = {"source": BASE, "plan_sha256": digest(PLAN_PATH), "files": hashes}
    (CACHE / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf8")


def _verify_model(model_path, model_sha256):
    if (model_path is None or model_path.resolve() != MODEL.resolve()
            or not model_path.is_file() or not re.fullmatch("[a-f0-9]{64}", model_sha256 or "")
            or digest(model_path) != model_sha256):
        raise ValueError("Expected the frozen N3 model and its matching SHA-256 digest")
    recipe = json.loads(model_path.read_text(encoding="utf8"))
    if (not isinstance(recipe, dict) or recipe.get("stage") != "frozen" or recipe.get("id") != "hmc-v4"
            or not isinstance(recipe.get("recipe"), dict) or not recipe["recipe"]):
        raise ValueError("Expected the frozen hmc-v4 recipe JSON")


def _verify_manifest():
    path = CACHE / "manifest.json"
    manifest = json.loads(path.read_text(encoding="utf8"))
    if (manifest.get("source") != BASE or manifest.get("plan_sha256") != digest(PLAN_PATH)
            or set(manifest.get("files", {})) != set(filenames())):
        raise ValueError("N3 reserve manifest or roster mismatch")
    for name, expected in manifest["files"].items():
        if digest(CACHE / name) != expected:
            raise ValueError(f"Reserve checksum mismatch for {name}")
    return manifest


def _subject(name, minimum, *, cache=None):
    """Apply the v3 full-night preprocessing and exact quality rules only to selected N3."""
    import numpy as np
    from . import n3_observed as n3
    from . import spectral_cohort as v3
    from . import spectral_metrics as metrics
    from . import t1m1_state_realism as v2

    cache = CACHE if cache is None else cache
    rec, scores = cache / (name + ".edf"), cache / (name + "_sleepscoring.edf")
    lowpass = v3._lowpass(v3._edf_filters(rec))
    with v2.mne.io.read_raw_edf(rec, preload=False, verbose="ERROR") as raw:
        if raw.info["sfreq"] != n3.FS or any("boundary" in x.lower() for x in raw.annotations.description):
            raise ValueError(f"Unexpected sample rate or discontinuity for {name}")
        available = v3.scored_starts(v2.mne.read_annotations(scores), raw.n_times, n3.FS)["n3"]
        selected, counts = v3.sample_starts(available, raw.n_times, n3.FS)
        row = {"subject": name, "lowpass_hz": lowpass, "n_available": len(available),
               "n_sampled": 0, "bin_counts": [], "n_qc": 0, "flagged_by_rule": {},
               "all": None, "qc": None, "excluded": {}}
        if len(available) < minimum:
            row["excluded"] = dict.fromkeys(("all", "qc"), "Below minimum available N3 epochs")
            return row, {}
        data = raw.get_data(picks=v3.LABELS, units="uV")
    if not np.isfinite(data).all():
        raise ValueError(f"Nonfinite input samples for {name}")
    flags = [v3.quality_flags(data, pos, n3.FS) for pos in selected]
    qc = np.array([not any(group.values()) for group in flags])
    row.update(n_sampled=len(selected), n_qc=int(qc.sum()), bin_counts=counts,
               flagged_by_rule={key: sum(f[key] for f in flags) for key in flags[0]})
    # The detector sees native referenced epochs. Only spectral summaries see v3 preprocessing.
    c3 = data[v3.LABELS.index("EEG C3-M2")]
    derived = np.stack([c3[pos:pos+n3.N] for pos in selected])
    filtered = v2.preprocess(data[:4], n3.FS)
    epochs = np.stack([filtered[:, pos:pos+n3.N] for pos in selected])
    features = metrics.epoch_features(epochs, n3.FS)
    groups = {}
    for arm, mask in (("all", np.ones(len(selected), dtype=bool)), ("qc", qc)):
        if mask.sum() < minimum:
            row["excluded"][arm] = "Below minimum quality-screened N3 epochs"
            continue
        groups[arm] = {k: values[mask] for k, values in features.items()}
        row[arm] = {"metrics": n3.measure(derived[mask]), "spectral": metrics.summarize([groups[arm]])}
    return row, groups


def _measure_cohort(plan_path, plan, cache, subjects, model_sha256):
    """Same measurements across reserves. Each caller verifies its lock and roster first."""
    import yasa
    from . import n3_observed as n3
    from . import spectral_cohort as v3
    from . import spectral_metrics as metrics

    groups = {"all": [], "qc": []}
    report = {
        "cohort": plan["cohort"], "protocol": plan, "protocol_sha256": digest(plan_path),
        "frozen_model_sha256": model_sha256, "selection_sha256": digest(v3.PLAN_PATH),
        "wave_protocol_sha256": digest(n3.PLAN_PATH), "manifest_sha256": digest(cache / "manifest.json"),
        "yasa_version": yasa.__version__, "n_verified": len(subjects), "subjects": [],
    }
    for subject in subjects:
        row, features = _subject(subject, v3.EPOCHS["minimum"], cache=cache)
        report["subjects"].append(row)
        for arm, values in features.items():
            groups[arm].append(values)
        print(f"{subject} measured", flush=True)
    for arm, features in groups.items():
        rows = [r[arm]["metrics"] for r in report["subjects"] if r[arm] is not None]
        report[arm] = {
            "n_participants": len(rows), "n_epochs": sum(row["n_epochs"] for row in rows),
            "summary": n3.summarize(rows) if rows else None,
            "spectral": metrics.summarize(features) if features else None,
        }
    return report


def evaluate(model_path: Path, model_sha256: str):
    _verify_model(model_path, model_sha256)
    _verify_manifest()
    report = _measure_cohort(PLAN_PATH, PLAN, CACHE, roster(), model_sha256)
    _verify_model(model_path, model_sha256)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--evaluate", action="store_true")
    parser.add_argument("--frozen-model", type=Path)
    parser.add_argument("--model-sha256", type=str.lower)
    args = parser.parse_args()
    if args.evaluate:
        result = evaluate(args.frozen_model, args.model_sha256)
        OUT.parent.mkdir(parents=True, exist_ok=True)
        OUT.write_text(json.dumps(result, allow_nan=False, indent=2) + "\n", encoding="utf8", newline="\n")
        print(f"Wrote {OUT}")
    elif args.frozen_model or args.model_sha256:
        parser.error("Model arguments require --evaluate")
    else:
        fetch()


if __name__ == "__main__":
    main()
