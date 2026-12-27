"""Audit simulator ZIPs with NumPy, SciPy and MNE. No simulator code runs.

python check-export.py experiment.zip [other.zip ...] [--standalone] [--out readers.json]
"""
import argparse
import csv
from hashlib import sha256
from io import TextIOWrapper
import json
from pathlib import Path
from tempfile import TemporaryDirectory

import mne
import numpy as np
import scipy
from scipy.io import loadmat

from read_experiment import decode_set_text, metadata, open_package, read_experiment


FS = 256
LEADS = "Fp1 Fp2 F7 F3 Fz F4 F8 T3 C3 Cz C4 T4 T5 P3 Pz P4 T6 O1 O2".split()
ARTIFACTS = {"blink", "saccade", "emg", "ecg", "pop", "drift", "contact", "mains"}
LAYERS = ["neural", "underlying", "mix", "a", "b"]


def check(condition, message):
    if not condition:
        raise ValueError(message)


def manifest(z, siblings):
    names = set(z.namelist())
    meta = metadata(z)
    check(meta["unit"] == "uV" and meta["fsHz"] == FS and meta["channels"] == LEADS,
          "Unexpected axes or units")
    entries = meta["files"]
    check({e["path"] for e in entries} == names - {"manifest.json"}
          and len(entries) == len(names) - 1, "Missing or duplicate package entry")
    for entry in entries:
        data = z.read(entry["path"])  # zipfile also checks CRC32
        check(len(data) == entry["bytes"] and sha256(data).hexdigest() == entry["sha256"],
              f"Byte count or checksum failed for {entry['path']}")
    if siblings:
        for name in ("project.json", "recording.edf", "recording.set"):
            sibling = siblings.with_suffix(Path(name).suffix)
            check(sibling.stat().st_size == z.getinfo(name).file_size and sibling.read_bytes() == z.read(name),
                  f"Independent download differs from {name}")
    return meta


def signals(z, n):
    header = ["sample", "time_s", "rejected_a", "rejected_b"]
    header += [f"{layer}_{lead}_uV" for layer in LAYERS for lead in LEADS]
    with z.open("signals.csv") as f, TextIOWrapper(f, encoding="utf-8") as text:
        rows = csv.reader(text)
        check(next(rows) == header, "Signal columns or units differ")
        data = np.empty((n, len(header)))
        for i in range(n):
            row = next(rows)
            check(len(row) == len(header), f"Malformed signal row {i}")
            for j in (0, 1):
                start = 4 + (3 + j) * len(LEADS)
                blank = [v == "" for v in row[start:start + len(LEADS)]]
                check(row[j + 2] in {"0", "1"} and all(b == (row[j + 2] == "1") for b in blank),
                      f"Mask and empty CSV fields disagree at sample {i}")
            data[i] = [v or np.nan for v in row]
        check(next(rows, None) is None, "Extra signal rows")
    np.testing.assert_array_equal(data[:, 0], np.arange(n))
    np.testing.assert_array_equal(data[:, 1], np.arange(n) / FS)
    check(np.isfinite(data[:, :4 + 3 * len(LEADS)]).all(), "Missing input data")
    layers = dict(zip(LAYERS, np.split(data[:, 4:].T, len(LAYERS))))
    return layers, {"a": data[:, 2].astype(bool), "b": data[:, 3].astype(bool)}


def binary(z, path, shape):
    data = np.frombuffer(z.read(path), dtype="<f8").reshape(shape)
    check(np.isfinite(data).all(), f"Invalid values in {path}")
    return data


def source_error(z, tracks, recipe, layers):
    strips = recipe["strips"]
    candidates = set(strips) - (ARTIFACTS if recipe["bypass"] else set())
    solos = {t for t in candidates if strips[t]["solo"]}
    active = {t for t in solos or candidates if not strips[t]["mute"] and strips[t]["gain"] > 0}
    check(set(tracks) == active and len(tracks) == len(active), "Source list disagrees with edits")
    check({p for p in z.namelist() if p.startswith("sources/")} ==
          {f"sources/{t}.f64" for t in active}, "Source payloads disagree with manifest")
    total = np.zeros_like(layers["mix"])
    error = 0.0
    for key, group in (("neural", active - ARTIFACTS - {"recording"}),
                       ("underlying", active & {"recording"}), ("mix", active & ARTIFACTS)):
        for track in sorted(group):
            total += binary(z, f"sources/{track}.f64", total.shape)
        # Referencing a sum and summing the referenced tracks differ by roundoff.
        np.testing.assert_allclose(total, layers[key], atol=1e-10, rtol=0, err_msg=key)
        error = max(error, float(np.abs(total - layers[key]).max()))
    return error


def scores(score, mix, output, target, neural, keep):
    def compare(key, value):
        if value is None:
            check(score[key] is None, f"Expected a null {key}")
        else:
            np.testing.assert_allclose(score[key], value, atol=1e-11, rtol=1e-11, err_msg=key)

    for key, data in (("before", mix), ("after", output)):
        compare(key, np.sqrt(np.mean((data[..., keep] - target[..., keep])**2)) if keep.any() else None)
    energy = np.sum(neural**2)
    compare("lostEnergy", np.sum(neural[..., ~keep]**2) / energy if energy else None)


def pipeline(z, arm, branch, layers, reject):
    report = json.loads(z.read(f"report-{arm}.json"))
    settings = branch["experiment"]["settings"] if arm == "a" else branch["b"]
    check(report["experiment"] == {**branch["experiment"], "settings": settings}
          and report["excludedMaps"] == branch["maps" + arm.upper()]
          and report["fsHz"] == FS and report["sampleCount"] == len(reject)
          and report["retained"] == int((~reject).sum()), f"Pipeline {arm} disagrees with project")
    mix, neural, target = layers["mix"], layers["neural"], layers[settings["target"]]
    output = binary(z, f"outputs/{arm}.f64", mix.shape)
    np.testing.assert_array_equal(output[:, ~reject], layers[arm][:, ~reject])
    if not any(settings["filters"].values()) and not settings["excluded"]:
        np.testing.assert_array_equal(output, mix)
    threshold = settings["threshold"]
    pad = int(settings["padMs"] * FS / 1000 + 0.5)
    hits = (np.abs(output) > threshold).any(axis=0) if threshold else np.zeros_like(reject)
    np.testing.assert_array_equal(np.convolve(hits, np.ones(2 * pad + 1), "same") > 0, reject)
    scores(report["overall"], mix, output, target, neural, ~reject)
    check([s["lead"] for s in report["channels"]] == LEADS, "Invalid report channels")
    for i, score in enumerate(report["channels"]):
        scores(score, mix[i], output[i], target[i], neural[i], ~reject)
    return output


def edf_bounds(path, mix, reference):
    # EDF 256-byte fixed header, followed by groups of fixed-width fields.
    with path.open("rb") as f:
        header = f.read(256)
        count = int(header[252:256])
        check(count == len(LEADS) + 1 and header[192:197] == b"EDF+C"
              and reference.encode() in header[88:168], "Unexpected EDF+ header")
        f.read((16 + 80) * count)  # labels and transducers

        def group(parse):
            return np.array([parse(f.read(8)) for _ in range(count)])[:-1]

        check((group(bytes.strip) == b"uV").all(), "EDF units must be microvolts")
        low, high, dmin, dmax = (group(float) for _ in range(4))
    check(((low <= mix.min(axis=1)) & (high >= mix.max(axis=1)) & (high > low)
           & (dmin == -32767) & (dmax == 32767)).all(), "EDF clipping or digital scale error")
    return (high - low) / (dmax - dmin) / 2


def check_set(path, mix, events, reference):
    eeg = loadmat(path, simplify_cells=True)["EEG"]
    check(eeg["etc"]["units"] == "uV" and eeg["etc"]["reference"] == reference
          and eeg["trials"] == 1 and eeg["srate"] == FS and eeg["data"].dtype == np.float64,
          "Invalid SET metadata")
    np.testing.assert_array_equal(eeg["data"], mix)
    np.testing.assert_array_equal(eeg["times"], np.arange(mix.shape[1]) * 1000 / FS)
    rows = [eeg["event"]] if isinstance(eeg["event"], dict) else eeg["event"]
    for row, event in zip(rows, events, strict=True):
        check(decode_set_text(row["type"]) == event["label"] and row["latency"] == event["start"] + 1
              and row["duration"] == event["end"] - event["start"]
              and row["kind"] == event["kind"]
              and (row["track"] if np.size(row["track"]) else "") == event["track"],
              "SET event differs from events.json")


def event_list(z, recipe, active):
    data = json.loads(z.read("events.json"))
    events = data["events"]
    check(data["fsHz"] == FS, "Annotation sampling rate differs")
    timeline = recipe.get("timeline", {})
    markers = sorted((e["start"], e["label"]) for e in events if e["kind"] == "marker")
    expected = sorted((m["sample"], m["label"]) for m in timeline.get("markers", []))
    check(markers == expected, "Marker times or labels differ from project")
    intervals = {(e["track"], e["start"], e["end"]) for e in events}
    for clip in timeline.get("clips", []):
        if clip["track"] in active:
            check((clip["track"], clip["start"], clip["end"]) in intervals, "Missing active clip")
    # CSV omits point-only spindle onsets and escapes spreadsheet formulas.
    with z.open("events.csv") as f, TextIOWrapper(f, encoding="utf-8") as text:
        rows = csv.DictReader(text)
        for row, event in zip(rows, (e for e in events if e["kind"] != "onset"), strict=True):
            check(row.get("track", row.get("artifact")) == event["track"] and row["kind"] == event["kind"]
                  and int(row["start_sample"]) == event["start"] == float(row["start_s"]) * FS
                  and int(row["end_sample_exclusive"]) == event["end"] == float(row["end_s_exclusive"]) * FS,
                  "Event CSV differs from JSON")
            if event["kind"] == "marker":
                label = event["label"]
                check(row["marker"] in (label, "'" + label) and event["end"] == event["start"] + 1,
                      "Invalid marker representation")
    return events


def readers(z, mix, events, reference):
    expected = sorted((e["start"], e["end"] - e["start"], e["label"]) for e in events)
    check(all(0 <= t < mix.shape[1] and 0 <= d <= mix.shape[1] - t and s for t, d, s in expected),
          "Annotation outside recording")
    result = {}
    with TemporaryDirectory() as tmp:
        for ext in ("edf", "set"):
            path = Path(tmp) / f"recording.{ext}"
            path.write_bytes(z.read(path.name))
            if ext == "edf":
                bound = edf_bounds(path, mix, reference)
                result["edfMaxHalfStepUv"] = float(bound.max())
            else:
                check_set(path, mix, events, reference)
                bound = np.zeros(len(LEADS))
                result["setExactFloat64"] = True
            raw = read_experiment(path)
            check(raw.ch_names == LEADS and raw.get_channel_types() == ["eeg"] * len(LEADS)
                  and raw.info["sfreq"] == FS and raw.n_times == mix.shape[1], f"{ext} axes differ")
            errors = np.abs(raw.get_data(units="uV") - mix)
            rounding = 16 * np.finfo(float).eps * np.maximum(1, np.abs(mix))
            check((errors <= bound[:, None] + rounding).all(), f"{ext} samples exceed precision")
            result[ext + "MaxMneErrorUv"] = float(errors.max())
            ann = raw.annotations
            # MNE 1.12 converts onsets through datetime, rounding to microseconds.
            for seconds in (ann.onset, ann.duration):
                np.testing.assert_allclose(seconds, np.rint(seconds * FS) / FS, atol=5.01e-7, rtol=0)
            actual = sorted(zip(np.rint(ann.onset * FS), np.rint(ann.duration * FS), ann.description))
            check(actual == expected, f"{ext} event sample, duration or label differs")
    return result


def benchmark(data):
    """The offline release scenario varies only the seeds. B adds rejection."""
    plan, rows = data["benchmark"]["plan"], data["benchmark"]["rows"]
    check(plan == {**data["plan"], "trials": 2} and len(rows) == 2 and rows[0] == data["row"],
          "The two-seed benchmark must start at the archived recording")
    recipe = plan["recipe"]
    check(plan["a"]["threshold"] == 0 and plan["b"] == {**plan["a"], "threshold": 50},
          "Expected B to differ only by a 50 uV rejection threshold")
    for i, row in enumerate(rows):
        a, b = row["a"], row["b"]
        check(row["seed"] == recipe["seed"] + i and row["artifactSeed"] == recipe["artifactSeed"] + i
              and row["value"] is None, "Benchmark seed or sweep mismatch")
        check(0 < row["common"] == b["retained"] < a["retained"] == row["samples"] == 60 * FS
              and 0 < row["usableEvents"] <= row["events"] and row["windows"] > 0,
              "Benchmark should contain both rejected samples and intact windows")
        check(a["score"] == b["score"] and a["spectrum"] == b["spectrum"]
              and a["score"]["before"] == b["score"]["after"] > 0
              and a["lostEnergy"] == 0 and 0 < b["lostEnergy"] == b["score"]["lostEnergy"] < 1,
              "Rejection alone should preserve the signal on shared samples")
    return len(rows)


def audit(path, standalone=False):
    with open_package(path) as z:
        meta = manifest(z, path if standalone else None)
        project = json.loads(z.read("project.json"))
        branch = project["branches"][project["active"]]
        recipe = branch["experiment"]["recipe"]
        check(all(meta[k] == project[k] for k in ("active", "app", "generator", "fsHz"))
              and branch["name"] == meta["name"] and recipe["reference"] == meta["reference"],
              "Project and manifest disagree")
        layers, masks = signals(z, meta["samples"])
        source_peak = source_error(z, meta["sourceTracks"], recipe, layers)
        outputs = {arm: pipeline(z, arm, branch, layers, masks[arm]) for arm in masks}
        common = ~(masks["a"] | masks["b"])
        score_case = standalone and path.stem == "score"
        benchmark_rows = 0
        if score_case or "comparison.json" in z.namelist():
            comparison = json.loads(z.read("comparison.json"))
            row = comparison["row"]
            plan = comparison["plan"]
            check(plan["recipe"] == recipe and plan["a"] == branch["experiment"]["settings"]
                  and plan["b"] == branch["b"], "Comparison settings disagree with project")
            check(row["common"] == common.sum(), "Paired mask differs")
            target = layers[branch["experiment"]["settings"]["target"]]
            for arm, output in outputs.items():
                scores(row[arm]["score"], layers["mix"], output, target, layers["neural"], common)
            if score_case:
                benchmark_rows = benchmark(comparison)
        events = event_list(z, recipe, meta["sourceTracks"])
        return dict(archive=path.name, filesChecked=len(meta["files"]), sources=len(meta["sourceTracks"]),
                    samples=meta["samples"], leadSamples=layers["mix"].size, events=len(events),
                    sourceMaxErrorUv=source_peak, common=int(common.sum()),
                    standaloneChecked=standalone, benchmarkRowsChecked=benchmark_rows,
                    **readers(z, layers["mix"], events, recipe["reference"]))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("packages", type=Path, nargs="+")
    parser.add_argument("--out", type=Path)
    parser.add_argument("--standalone", action="store_true",
                        help="Compare sibling .edf/.set/.json files and verify the release score.zip benchmark")
    args = parser.parse_args()
    summary = dict(mne=mne.__version__, scipy=scipy.__version__, numpy=np.__version__, packages=[])
    for path in args.packages:
        try:
            summary["packages"].append(audit(path, args.standalone))
        except Exception as error:
            error.add_note(f"While validating {path.name}")
            raise
    text = json.dumps(summary, indent=2, allow_nan=False)
    if args.out:
        args.out.parent.mkdir(exist_ok=True, parents=True)
        args.out.write_text(text + "\n", encoding="utf-8")
    print(text)
