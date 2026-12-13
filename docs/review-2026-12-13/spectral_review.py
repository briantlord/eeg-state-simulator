"""Reproduce the exploratory comparisons in the December 2026 review of 1c226a2.

Use the project's Python environment, with Node on PATH, from the repository root.
Run with one or several of --spectra, --gain, --spindles and --avalanches.
--spectra needs the 19 HMC development recordings, never the reserved nights.
--gain and --spindles generate only synthetic records in temporary directories.
--avalanches summarizes existing local pilot files, if present.
"""
import argparse
import csv
import json
import sys
import tempfile
from pathlib import Path

import numpy as np
from scipy import signal

ROOT = Path.cwd()
sys.path.insert(0, str(ROOT))
from prep.reference import t1m1_state_realism as ref
from prep.gates import g3_spindles as g3


def powers(epochs, fs):
    """Replicate the original bin masks and quadrature, retaining the epoch axis."""
    freq, psd = signal.welch(epochs, fs, nperseg=int(4 * fs), noverlap=int(2 * fs), axis=-1)

    def energy(mask):
        return np.trapz(psd[..., mask], freq[mask], axis=-1).mean(axis=1)

    total = energy((freq >= 0.5) & (freq <= 30))
    bands = {name: energy((freq >= lo) & (freq < hi)) for name, (lo, hi) in ref.BANDS.items()}
    count = int(np.ceil(0.05 * len(total)))
    # Independent spatial sensitivity. M1 cancels exactly in both right-sided differences.
    bipolar = epochs[:, [0, 2], :] - epochs[:, 1:2, :]
    _, side_psd = signal.welch(bipolar, fs, nperseg=int(4 * fs), noverlap=int(2 * fs), axis=-1)
    mask = (freq >= 0.5) & (freq < 4)
    numerator = np.trapz(side_psd[..., mask], freq[mask], axis=-1).mean(axis=1)
    mask = (freq >= 0.5) & (freq <= 30)
    denominator = np.trapz(side_psd[..., mask], freq[mask], axis=-1).mean(axis=1)
    return dict(bipolar_typical=np.median(numerator / denominator),
                pooled=bands["delta"].sum() / total.sum(),
                typical=np.median(bands["delta"] / total),
                upper_share=np.sort(total)[-count:].sum() / total.sum(),
                total=np.median(total),
                **{k: np.median(v) for k, v in bands.items()})


def show(group, state, rows):
    medians = {k: round(float(np.median([x[k] for x in rows])), 5) for k in rows[0]}
    print(group, state, len(rows), medians, flush=True)


def check_pooled(result, row, state):
    np.testing.assert_allclose(result["pooled"], row["metrics"][state]["delta_rel"],
                               atol=1e-7, rtol=0)


def human(archive, cache):
    protocol = archive["protocol"]
    groups = {s: [] for s in ref.STATES}
    for row in archive["real"]:
        subject = row["subject"]
        if subject not in protocol["development_subjects"] or subject in protocol["heldout_subjects"]:
            raise ValueError("Expected development input")
        recording = cache / f"{subject}.edf"
        scoring = cache / f"{subject}_sleepscoring.edf"
        if (ref.digest(recording) != row["signal_sha256"]
                or ref.digest(scoring) != row["scoring_sha256"]):
            raise ValueError(f"Development recording or annotations changed for {subject}")
        with ref.mne.io.read_raw_edf(recording, preload=False, verbose="ERROR") as raw:
            fs = float(raw.info["sfreq"])
            data = raw.get_data(picks=list(ref.REAL_LABELS)) * 1e6
        selected = ref.select_epochs(data, ref.mne.read_annotations(scoring), fs,
                                     protocol["maximum_real_epochs"])
        for state, epochs in selected.items():
            if len(epochs) < protocol["minimum_real_epochs"]:
                continue
            result = powers(np.stack(epochs), fs)
            check_pooled(result, row, state)
            groups[state].append(result)
        del data, selected, epochs
    for state, rows in groups.items():
        show("HMC development", state, rows)


def generated(archive, db):
    for state in ref.STATES:
        rows = []
        for row in archive["generated"]:
            with tempfile.TemporaryDirectory(prefix="eeg-review-") as td:
                run = ref.generate(Path(td) / state, seed=row["seed"], state=state,
                                   epochs=archive["protocol"]["generated_epochs"], snr_db=db)
                x, ch = run.concatenated()
                y = np.stack([x[ch.index(i)] - x[ch.index(j)] for i, j in ref.DERIVATIONS])
                fs = float(run.manifest["fs"])
                z = ref.preprocess(y, fs).reshape(len(y), -1, int(30 * fs)).transpose(1, 0, 2)
                result = powers(z, fs)
                if db is None:
                    check_pooled(result, row, state)
                rows.append(result)
        show("released" if db is None else f"{db} dB", state, rows)


def spindles():
    scores = {"G3": [], "all": []}
    for seed in range(1000, 1006):
        with tempfile.TemporaryDirectory(prefix="eeg-review-g3-") as td:
            run = ref.generate(Path(td) / "n2", seed=seed, state="n2", epochs=g3.EPOCHS)
            x, ch = run.concatenated()
            det = g3.detect(x[ch.index(g3.CHANNEL)], float(run.manifest["fs"]))
            all_injected = [e for e in run.events["events"] if e["type"].startswith("spindle")]
            for label, events in (("G3", g3.injected_spindles(run)), ("all", all_injected)):
                inj = [(e["onset"], e["onset"] + e["duration"]) for e in events]
                tp, _ = g3.match(inj, det)
                fast = sum(e["type"] == "spindle_fast" for e in events)
                scores[label].append([len(events), fast, len(det), tp, 2 * tp / (len(inj) + len(det))])
    for label, rows in scores.items():
        x = np.asarray(rows)
        print(label, "injections, fast, detections, matches", x[:, :4].sum(axis=0).astype(int),
              "median F1", np.median(x[:, 4]))


def avalanches(directory):
    with (directory / "avalanche_ablation/results.csv").open(newline="") as f:
        rows = list(csv.DictReader(f))
    for arm in ["full", "minimal"]:
        tables = {}
        for row in rows:
            if row["method"] == "rank" and row["arm"] == arm:
                key = (row["state"], row["seed"], float(row["target_rate"]), float(row["bin_ms"]))
                tables.setdefault(key, {})[row["reference"]] = float(row["mean_size"])
        ratios = np.array([100 * (t["linked-mastoid"] / t["laplacian"] - 1)
                           for t in tables.values()])
        print(arm, "matched settings", len(ratios), "linked vs Laplacian % min, median, max",
              np.percentile(ratios, [0, 50, 100]))
        for state in ("wake_ec", "n2", "n3"):
            primary = [t for (s, _, rate, ms), t in tables.items()
                       if s == state and rate == 0.1 and ms == 7.8125]
            print(state, "linked, Laplacian", *[np.median([t[refname] for t in primary])
                                              for refname in ("linked-mastoid", "laplacian")])
    pilot = json.loads((directory / "avalanche_pilot/primary.json").read_text())
    fitted = [r for r in pilot if r["alpha"] is not None]
    print("eligible / all", len(fitted), len(pilot), "p < 0.05",
          sum(r["pl_bootstrap_p"] < .05 for r in fitted), "geometric lower AIC",
          sum(r["delta_aic_exp"] < 0 for r in fitted))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for option in ("spectra", "gain", "spindles", "avalanches"):
        parser.add_argument("--" + option, action="store_true")
    parser.add_argument("--cache", type=Path, default=ROOT / "prep/realdata/hmc")
    parser.add_argument("--pilot-dir", type=Path, default=ROOT / "prep/out")
    args = parser.parse_args()
    if not any((args.spectra, args.gain, args.spindles, args.avalanches)):
        parser.error("Choose at least one analysis")
    if args.spectra or args.gain:
        path = ROOT / "docs/validation/0.11.0/state-realism-development.json"
        archive = json.loads(path.read_text(encoding="utf8"))
        if args.spectra:
            human(archive, args.cache)
            generated(archive, None)
        if args.gain:
            for db in (0, -200):
                generated(archive, db)
    if args.spindles:
        spindles()
    if args.avalanches:
        avalanches(args.pilot_dir)
