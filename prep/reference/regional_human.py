"""Measure matched N3 scalp statistics on new ANPHY nights or continuous simulations.

    python -m prep.reference.regional_human --cache CACHE --cohort development
    python -m prep.reference.regional_human --cache CACHE --cohort confirmation --model-sha256 SHA256

The EDF reader uses the published scoring and artifact masks from the verified
cache. measure() expects unfiltered microvolts in one continuous block. The
same feature calculation is applied to all prepared 30-second epochs.
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path
from zipfile import ZipFile

import numpy as np
from scipy import signal

from . import spatial_benchmark as pilot
from . import spatial_metrics as sm
from .fetch_anphy import digest, verify
from .frozen_models import MODELS

PREP = Path(__file__).resolve().parents[1]
PLAN_PATH = PREP / "fixtures/regional_human_v1.json"
MODEL_PATH = MODELS / "regional_model_v5.json"
PLAN = json.loads(PLAN_PATH.read_text(encoding="utf8"))
OUT = PREP / "out/phase4"
FS = pilot.FS
SAMPLES = pilot.EPOCH * FS


def identity():
    """A common, platform-independent descriptor for measured and simulated data."""
    parent = pilot._identity()
    return {
        **parent, "protocol": PLAN["id"], "planSha256": pilot._text_digest(PLAN_PATH),
        "pilotPlanSha256": parent["planSha256"], "regionalSha256": pilot._text_digest(__file__),
    }


def _features(epochs):
    """Spatial v1, plus absolute band powers from the same 15 nonoverlapping windows."""
    features = sm.epoch_features(epochs, FS)
    # Welch averaging of the same 2 s periodic Hann windows used by spatial v1.
    # Integrate bin energies, preserving the shares reported by that analysis.
    f, psd = signal.welch(epochs, fs=FS, nperseg=2 * FS, noverlap=0,
                          window="hann", detrend="constant", scaling="density", axis=-1)
    bands = {"total_uv2": (f >= .5) & (f <= 30),
             "delta_uv2": (f >= .5) & (f < 4),
             "sigma_uv2": (f >= 11) & (f < 16)}
    powers = {name: psd[..., mask].sum(axis=-1) * (f[1] - f[0]) for name, mask in bands.items()}
    for name, values in powers.items():
        features[name] = values.mean(axis=1)
    powers["rms_uv"] = np.sqrt(np.mean(epochs**2, axis=-1))
    features["rms_uv"] = np.sqrt(np.mean(epochs**2, axis=(1, 2)))
    for name, values in powers.items():
        for i, label in enumerate(sm.SCALP):
            features[f"{name}_{label}"] = values[:, i]
    return features


def _summaries(features):
    values = np.asarray(list(features.values()), dtype=float)
    if values.ndim != 2 or not values.size or np.isinf(values).any():
        raise ValueError("Expected nonempty feature vectors of equal length")
    if np.isnan(values).any():
        # Undefined correlations should never be silently substituted with zero.
        q = np.full((3, len(values)), np.nan)
        ok = np.isfinite(values).any(axis=1)
        q[:, ok] = np.nanpercentile(values[ok], [25, 50, 75], axis=1)
    else:
        q = np.percentile(values, [25, 50, 75], axis=1)

    def to_dict(row):
        return {k: float(v) if np.isfinite(v) else None for k, v in zip(features, row)}

    return to_dict(q[1]), to_dict(q[2] - q[0])


def _unit(epochs):
    features = _features(epochs)
    median, iqr = _summaries(features)
    return {"n_epochs": len(epochs), "median": median, "iqr": iqr,
            "epochs": {k: [float(x) if np.isfinite(x) else None for x in v] for k, v in features.items()}}


def measure(data_uv, labels=sm.SCALP, fs=FS):
    """Prepare a continuous synthetic record and retain every complete epoch.

    Durations must be exact multiples of 30 s. A1/A2 are accepted in the
    labeled input but excluded from both the common average and the metrics.
    """
    x = np.asarray(data_uv)
    if fs != FS or x.ndim != 2 or len(labels) != len(x) or not x.shape[1] or x.shape[1] % SAMPLES:
        raise ValueError("Expected continuous 256 Hz data in complete 30-second epochs")
    y = sm.prepare_continuous(x, labels, FS)
    return _unit(y.reshape(len(sm.SCALP), -1, SAMPLES).transpose(1, 0, 2))


def aggregate(units):
    """One vote per participant. Within-person IQRs and between-person spread stay separate."""
    rows = list(units)
    if not rows or not rows[0]["median"]:
        raise ValueError("No units to summarize")
    keys = rows[0]["median"].keys()
    if any(r[field].keys() != keys for r in rows for field in ("median", "iqr")):
        raise ValueError("Mismatched regional feature names")

    def pooled(field):
        return _summaries({k: [r[field][k] for r in rows] for k in keys})

    median, between = pooled("median")
    within, _ = pooled("iqr")
    return {"n_units": len(rows), "median": median, "between_iqr": between, "within_iqr": within}


def _verify_model(cohort, model_sha256):
    if cohort == "development" and model_sha256 is None:
        return
    if (cohort != "confirmation" or not model_sha256 or not MODEL_PATH.is_file()
            or digest(MODEL_PATH) != model_sha256):
        raise ValueError("Confirmation requires the exact frozen regional-v5 digest")
    locked = json.loads(MODEL_PATH.read_text(encoding="utf8"))
    if (locked.get("id") != "regional-v5" or locked.get("stage") != "frozen"
            or not isinstance(locked.get("recipe"), dict) or not locked["recipe"]):
        raise ValueError("Expected a frozen regional-v5 model")


def _roster(sources, cohort):
    groups = PLAN["cohorts"]
    names = groups["development"] + groups["confirmation"]
    prior = {Path(r["edf"]).parent.name for r in pilot.PLAN["recordings"]}
    if (cohort not in groups or any(len(rows) != 3 or rows != sources[k] for k, rows in groups.items())
            or len(set(names)) != len(names) or prior.intersection(names)
            or list(PLAN["records"]) != names or set(PLAN["excluded"]).intersection(names)
            or sources["artifact_sha256"] != PLAN["artifactZipSha256"]
            or [r["subject"] for r in sources["recordings"]] != names):
        raise ValueError("Unexpected cohorts or disagreement with frozen metadata")
    for item in sources["recordings"]:
        spec = PLAN["records"][item["subject"]]
        if (spec["zipSha256"] != item["archive_sha256"] or spec["scoreSha256"] != item["score_sha256"]
                or spec["edfBytes"] != item["edf_bytes"]):
            raise ValueError("Source differs from measurement protocol")
    return groups[cohort]


def _screen(archive, score, seconds, spec):
    from io import BytesIO

    import h5py

    member = spec["mask"]
    if archive.namelist().count(member) != 1:
        raise ValueError("Missing or ambiguous artifact mask")
    with h5py.File(BytesIO(archive.read(member)), "r") as mat:
        starts, counts = pilot._select(score.read_text(encoding="ascii"), mat["visnum"][:], mat["artndxn"][:], seconds)
    if any(counts[k] != spec[k] for k in ("completeN3", "eligibleN3")):
        raise ValueError("Screening disagrees with the preflight stage and artifact masks")
    return starts, counts


def _check_timekeeping(records, start, stop, width):
    # The final signal is the EDF+ annotation channel on each verified record.
    # Its leading timekeeping annotation gives the one-second acquisition clock.
    def onset(t):
        token, sep, _ = records[t, -width:].tobytes().partition(b"\x14")
        if not sep or not token.startswith((b"+", b"-")):
            raise ValueError("Invalid EDF+ timekeeping entry")
        return float(token)

    initial = onset(0)
    for t in range(start, stop):
        if not np.isclose(onset(t) - initial, t, rtol=0, atol=1e-6):
            raise ValueError("EDF+ timing discontinuity within a selected window")


def _window(edf, t, annotation_width):
    pad, epoch, rate = pilot.PAD, pilot.EPOCH, pilot.PLAN["sourceHz"]
    start, stop = t - pad, t + epoch + pad
    _check_timekeeping(edf.records, start, stop, annotation_width)
    raw = edf.read_uv(start, stop)
    center = raw[:, pad * rate:(pad + epoch) * rate]
    if np.any(np.ptp(center, axis=1) == 0) or not np.isfinite(raw).all():
        raise ValueError("Flat or nonfinite selected interval")
    continuous = signal.resample_poly(raw, FS, rate, axis=-1)
    y = sm.prepare_continuous(continuous, sm.SCALP, FS)
    return y[:, pad * FS:(pad + epoch) * FS]


def _subject(cache, artifact, name, source):
    from hashlib import sha256

    spec = PLAN["records"][name]
    edf_path, score = cache / name / source.edf, cache / name / source.score
    if (source.sha256 != spec["zipSha256"] or source.edf_bytes != spec["edfBytes"]
            or source.score_sha256 != spec["scoreSha256"] or digest(score) != spec["scoreSha256"]):
        raise ValueError("Source identity mismatch")
    verify(edf_path, spec["edfBytes"], source.edf_sha256)
    with edf_path.open("rb") as f:
        fixed = f.read(256)
        n = int(fixed[252:256])
        fields = f.read(256 * n)
    if (sha256(fixed + fields).hexdigest() != spec["edfHeaderSha256"]
            or fields[16*(n-1):16*n].strip() != b"EDF Annotations"):
        raise ValueError("Acquisition header differs from preflight metadata")
    annotation_width = int(fields[224*n-8:224*n])
    edf = pilot._ContinuousEDF(edf_path)
    if edf.seconds != spec["durationS"]:
        raise ValueError("Unexpected EDF recording duration")
    starts, counts = _screen(artifact, score, edf.seconds, spec)
    epochs = np.stack([_window(edf, int(t), annotation_width) for t in starts])
    return {"subject": name, "screening": counts, "starts_s": starts.tolist(),
            "signal_sha256": source.edf_sha256, "scoring_sha256": source.score_sha256,
            **_unit(epochs)}


def evaluate(cache: Path, cohort: str, model_sha256=None):
    # Do not open a confirmation recording unless the named model has been locked.
    _verify_model(cohort, model_sha256)
    from . import fetch_anphy_v2 as sources

    names = _roster(sources.PLAN, cohort)
    masks = cache / sources.ARTIFACT.name
    verify(masks, sources.ARTIFACT.size, PLAN["artifactZipSha256"])
    metadata = identity()
    units = []
    with ZipFile(masks) as artifact:
        for name in names:
            units.append(_subject(cache, artifact, name, sources.ARCHIVES[name]))
            print(f"{cohort} {name} verified and measured", flush=True)
    _verify_model(cohort, model_sha256)
    if identity() != metadata:
        raise ValueError("Measurement code or input protocol changed during evaluation")
    return {"identity": metadata, "source": PLAN["source"], "cohort": cohort,
            "source_plan_sha256": pilot._text_digest(sources.PLAN_PATH),
            "frozen_model_sha256": model_sha256, "records": units, **aggregate(units)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument("--cohort", choices=("development", "confirmation"), required=True)
    parser.add_argument("--model-sha256", type=str.lower)
    parser.add_argument("--out", type=Path, default=OUT)
    args = parser.parse_args()
    result = evaluate(args.cache, args.cohort, args.model_sha256)
    data = json.dumps(result, indent=2, allow_nan=False) + "\n"
    args.out.mkdir(exist_ok=True, parents=True)
    dest = args.out / (args.cohort + ".json")
    dest.write_text(data, encoding="utf8", newline="\n")
    print(f"Wrote {dest}")


if __name__ == "__main__":
    main()
