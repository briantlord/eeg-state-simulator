"""Frozen, descriptive N3 comparison on matched 19-lead recordings.

    python -m prep.reference.spatial_benchmark --synthetic
    python -m prep.reference.spatial_benchmark --anphy CACHE --compare

CACHE is the verified output of prep.reference.fetch_anphy. Only this step
requires h5py for the publisher's MATLAB 7.3 masks. No download, HMC access,
parameter fitting, interpolation, or clinical acceptance decision occurs here.
The two intermediate reports can be recombined offline using --compare.
"""
from __future__ import annotations

import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import numpy as np
from scipy.signal import resample_poly

from ..epochio import generate
from . import spatial_metrics as sm
from .fetch_anphy import ARCHIVES, ARTIFACT, digest, verify

PREP = Path(__file__).resolve().parents[1]
PLAN_PATH = PREP / "fixtures/spatial_v1.json"
PLAN = json.loads(PLAN_PATH.read_text(encoding="utf8"))
EPOCH = PLAN["epochSeconds"]
COUNT = PLAN["epochsPerUnit"]
FS = PLAN["analysisHz"]
PAD = PLAN["contextSeconds"]
STAGES = {"L": -4, "N3": -3, "N2": -2, "N1": -1, "R": 0, "W": 1}


def _text_digest(path):
    return sha256(Path(path).read_text(encoding="utf8").encode()).hexdigest()


def _identity():
    if PLAN["metrics"] != sm.VERSION:
        raise ValueError("Protocol requires a different spatial metric version")
    return {
        "protocol": PLAN["id"], "planSha256": _text_digest(PLAN_PATH),
        "benchmarkSha256": _text_digest(__file__),
        "metrics": sm.VERSION, "metricsSha256": _text_digest(sm.__file__),
        "montageSha256": _text_digest(sm.MONTAGE_PATH),
        "stage": PLAN["stage"], "epochsPerUnit": COUNT, "epochSeconds": EPOCH,
        "analysisHz": FS, "leads": list(sm.SCALP), "pairCounts": sm.PAIR_COUNTS,
    }


def _select(txt, visnum, flags, seconds):
    """Verify the staging grid and select midpoint ranks without inspecting EEG."""
    stages = []
    for i, row in enumerate(txt.splitlines()):
        label, onset, duration = row.split()
        if label not in STAGES or int(onset) != EPOCH * i or int(duration) != EPOCH:
            raise ValueError("Invalid label, offset or duration in sleep scoring")
        stages.append(STAGES[label])
    complete = seconds // EPOCH
    if (not complete <= len(stages) <= (seconds + EPOCH - 1) // EPOCH
            or not np.array_equal(np.ravel(visnum), stages)):
        raise ValueError("EDF, stage annotations and artifact hypnogram disagree")
    # MATLAB stores channels x epochs. HDF5 via h5py presents the reverse.
    # The final partial interval may appear in TXT/visnum, never in artndxn.
    if flags.shape != (complete, 83) or not np.isin(flags, (0, 1)).all():
        raise ValueError("Invalid publisher artifact matrix")
    n3 = np.flatnonzero(np.asarray(stages[:complete]) == STAGES["N3"])
    clean = n3[(flags[n3] == 1).all(axis=1)] * EPOCH
    eligible = clean[(clean >= PAD) & (clean + EPOCH + PAD <= seconds)]
    if len(eligible) < COUNT:
        raise ValueError("Insufficient eligible N3 epochs. No subject substitution.")
    ranks = (2 * np.arange(COUNT) + 1) * len(eligible) // (2 * COUNT)
    return eligible[ranks], {
        "completeN3": len(n3), "artifactFreeN3": len(clean),
        "eligibleN3": len(eligible), "selected": COUNT,
    }


def _screen(artifact, score, seconds):
    import h5py

    member = f"Artifact matrix/{score.parent.name}_artndxn.mat".casefold()
    # The case of one public MAT name differs from that of its recording.
    matches = [name for name in artifact.namelist() if name.casefold() == member]
    if len(matches) != 1:
        raise ValueError("Expected a unique publisher artifact matrix")
    with h5py.File(BytesIO(artifact.read(matches[0])), "r") as mat:
        return _select(score.read_text(encoding="ascii"), mat["visnum"][:], mat["artndxn"][:], seconds)


class _ContinuousEDF:
    """Lazy reader specific to the verified ANPHY pilot's one-second EDF+C records.

    The 1000 Hz scalp traces are signed little-endian 16-bit samples, with
    separate affine digital-to-physical calibration per lead. No other signals
    or annotations are copied. Discontinuous EDF+D is explicitly unsupported.
    """

    def __init__(self, path):
        with path.open("rb") as f:
            fixed = f.read(256)
            if fixed[192:197] != b"EDF+C" or float(fixed[244:252]) != 1:
                raise ValueError("Expected continuous EDF+C with one-second records")
            self.seconds, n = int(fixed[236:244]), int(fixed[252:256])
            header = int(fixed[184:192])
            if n < len(sm.SCALP) or header != 256 * (1 + n):
                raise ValueError("Invalid EDF header")
            fields = f.read(256 * n)

        def column(start, width):
            return [fields[n * start + i * width:n * start + (i + 1) * width].strip()
                    for i in range(n)]

        leads = sm.channel_indices([v.decode("latin1") for v in column(0, 16)])
        counts = np.asarray(column(216, 8), dtype=int)
        units = column(96, 8)
        if (np.any(counts <= 0) or np.any(counts[leads] != PLAN["sourceHz"])
                or any(units[i] != b"uV" for i in leads)):
            raise ValueError("Unexpected EDF scalp units or sampling rate")
        offsets = np.r_[0, np.cumsum(counts)]
        # NumPy's default integer can be 32-bit on Windows. Use a Python int
        # before multiplying by duration for the 4.7–6.0 GB pilot recordings.
        width = int(offsets[-1])
        if self.seconds <= 0 or path.stat().st_size != header + 2 * width * self.seconds:
            raise ValueError("EDF length does not match header")
        pmin, pmax, dmin, dmax = [np.asarray(column(o, 8))[leads].astype(float)[:, None]
                                  for o in (104, 112, 120, 128)]
        if (not np.isfinite([pmin, pmax, dmin, dmax]).all()
                or np.any(pmax <= pmin) or np.any(dmax <= dmin)):
            raise ValueError("Invalid EDF physical calibration")
        self.scale = (pmax - pmin) / (dmax - dmin)
        self.intercept = pmin - self.scale * dmin
        self.leads = [slice(offsets[i], offsets[i + 1]) for i in leads]
        self.records = np.memmap(path, dtype="<i2", mode="r", offset=header,
                                 shape=(self.seconds, width))

    def read_uv(self, start, stop):
        if not 0 <= start < stop <= self.seconds:
            raise ValueError("Requested window is outside recording")
        values = np.stack([self.records[start:stop, lead].ravel() for lead in self.leads])
        return values * self.scale + self.intercept


def _score_edf(edf, starts):
    # Retain real filter context on both sides. Do not filter a concatenation
    # of noncontiguous epochs, or pad one N3 interval with another.
    pieces = []
    for t in starts:
        raw = edf.read_uv(t - PAD, t + EPOCH + PAD)
        core = raw[:, PAD * PLAN["sourceHz"]:(PAD + EPOCH) * PLAN["sourceHz"]]
        if np.any(np.ptp(core, axis=1) == 0) or not np.isfinite(raw).all():
            raise ValueError("Flat or nonfinite selected interval")
        x = resample_poly(raw, FS, PLAN["sourceHz"], axis=-1)
        y = sm.prepare_continuous(x, sm.SCALP, FS)
        pieces.append(y[:, PAD * FS:(PAD + EPOCH) * FS])
    return sm.summarize(sm.epoch_features(np.stack(pieces), FS))


def _aggregate(rows):
    keys = rows[0].keys()
    if any(row.keys() != keys for row in rows):
        raise ValueError("Mismatched spatial feature sets")
    return sm.summarize({k: [r[k] for r in rows] for k in keys})


def anphy(cache):
    identity = _identity()
    archive = cache / ARTIFACT.name
    verify(archive, ARTIFACT.size, PLAN["artifactZipSha256"])
    units, screening = [], []
    with ZipFile(archive) as artifact:
        for spec in PLAN["recordings"]:
            path, score = cache / spec["edf"], cache / spec["stages"]
            source = ARCHIVES[path.parent.name]
            if (source.sha256 != spec["zipSha256"] or source.edf != path.name
                    or source.score != score.name or digest(score) != spec["stagesSha256"]):
                raise ValueError("ANPHY source differs from frozen pilot")
            verify(path, spec["edfBytes"], source.edf_sha256)
            edf = _ContinuousEDF(path)
            starts, counts = _screen(artifact, score, edf.seconds)
            screening.append(counts)
            units.append(_score_edf(edf, starts))
    return {"identity": identity, "source": PLAN["source"], "screening": screening,
            "recordings": units, "median": _aggregate(units)}


def _generate(pair):
    model, seed = pair
    with TemporaryDirectory() as tmp:
        run = generate(Path(tmp) / "run", state=PLAN["stage"], seed=seed, epochs=COUNT,
                       spectral_model=model)
        m = run.manifest
        if (m["configuration"]["options"].get("spectralModel", "reference") != model
                or m["state"] != PLAN["stage"] or m["seed"] != seed or m["fs"] != FS
                or m["nEpochs"] != COUNT or m["epochDuration"] != EPOCH):
            raise ValueError("Export does not match the spatial plan")
        x, labels = run.concatenated()
        return ({"generatorVersion": m["generatorVersion"], **m["provenance"]},
                sm.spatial_metrics(x, labels, FS))


def synthetic(jobs=1):
    identity = _identity()
    pairs = [(model, seed) for model in PLAN["models"] for seed in PLAN["pairedSeeds"]]
    with ThreadPoolExecutor(max_workers=jobs) as pool:
        results = list(pool.map(_generate, pairs))
    provenance = results[0][0]
    if (provenance["montageSha256"] != identity["montageSha256"]
            or any(p != provenance for p, _ in results)):
        raise ValueError("Model or montage changed during generation")
    arms = {}
    for model in PLAN["models"]:
        units = [r for (arm, _), (_, r) in zip(pairs, results) if arm == model]
        arms[model] = {"runs": units, "median": _aggregate(units)}
    return {"identity": identity, "provenance": provenance,
            "pairedSeeds": PLAN["pairedSeeds"], "models": arms}


def compare(real, sim):
    identity = _identity()
    if (real["identity"] != identity or sim["identity"] != identity
            or real["source"] != PLAN["source"] or sim["pairedSeeds"] != PLAN["pairedSeeds"]
            or set(sim["models"]) != set(PLAN["models"])
            or len(real["recordings"]) != len(PLAN["recordings"])
            or len(real["screening"]) != len(real["recordings"])
            or any(s["selected"] != COUNT for s in real["screening"])):
        raise ValueError("Inputs do not match the frozen spatial comparison")
    population = _aggregate(real["recordings"])
    results = {}
    for model, arm in sim["models"].items():
        if len(arm["runs"]) != len(PLAN["pairedSeeds"]):
            raise ValueError("Incomplete paired model arm")
        median = _aggregate(arm["runs"])
        if median.keys() != population.keys():
            raise ValueError("Different spatial descriptors")
        gap = {k: median[k] - population[k] if median[k] is not None and population[k] is not None
               else None for k in population}
        maps = {}
        for band in ("delta", "sigma"):
            shares = [gap[f"{band}_share_{lead}"] for lead in sm.SCALP]
            maps[band] = float(np.mean(np.abs(shares))) if None not in shares else None
        results[model] = {"median": median, "syntheticMinusHuman": gap,
                          "meanAbsoluteShareDifference": maps}
    return {"identity": identity, "purpose": PLAN["purpose"], "source": real["source"],
            "screening": real["screening"], "recordings": len(real["recordings"]),
            "humanMedian": population, "pairedSeeds": sim["pairedSeeds"],
            "provenance": sim["provenance"], "models": results}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--synthetic", action="store_true")
    parser.add_argument("--jobs", type=int, default=1, help="Concurrent generator exports")
    parser.add_argument("--anphy", type=Path, metavar="CACHE")
    parser.add_argument("--compare", action="store_true")
    parser.add_argument("--out", type=Path, default=PREP / "out/phase3")
    args = parser.parse_args(argv)
    if not (args.synthetic or args.anphy or args.compare) or args.jobs < 1:
        parser.error("Choose --synthetic, --anphy or --compare. --jobs must be positive.")
    args.out.mkdir(exist_ok=True, parents=True)

    def write(name, result):
        (args.out / name).write_text(json.dumps(result, indent=2, allow_nan=False) + "\n",
                                    encoding="utf8")
        print(f"Wrote {name}", flush=True)

    real, sim = "spatial-human.json", "spatial-synthetic.json"
    if args.synthetic:
        write(sim, synthetic(args.jobs))
    if args.anphy:
        write(real, anphy(args.anphy))
    if args.compare:
        write("spatial.json", compare(json.loads((args.out / real).read_text(encoding="utf8")),
                                      json.loads((args.out / sim).read_text(encoding="utf8"))))


if __name__ == "__main__":
    main()
