"""Offline validation from frozen numerical summaries. No raw human EEG required."""
from __future__ import annotations

import argparse
import numpy as np

from . import regional_fit as fit
from . import regional_evaluate as paired
from . import regional_reserve as hmc
from . import fetch_anphy_v2 as sources
from . import n3_report as v4
from .anphy_identity import matches_measurement
from .spectral_fit import ROOT, read, write, sha

ARCHIVE = ROOT / "docs/validation/0.15.0"
ARMS = paired.ARMS
DRAWS = 4000
BOOT_SEED = 75931


def validate(folder, data, development, confirmation, reserve, controls):
    model, model_hash = read(fit.MODEL), sha(fit.MODEL)
    if (model["stage"] != "frozen" or model["inputs"]["development.json"] != sha(folder / "development.json")
            or any(report["frozen_model_sha256"] != model_hash for report in [data, confirmation, reserve])
            or controls["model_sha256"] != model_hash
            or controls["protocol_sha256"] != data["protocol_sha256"] or data["protocol_sha256"] != sha(fit.PLAN_PATH)
            or read(folder / "fit.json")["candidate"] != model):
        raise ValueError("Inconsistent frozen model or protocol")
    paired._check_pairs(fit.PLAN, data["records"])
    if (data["prototype_seeds"] != fit.PLAN["evalSeeds"]
            or data["participant_seeds"] != fit.PLAN["participantSeeds"]
            or data["repeat_seeds"] != fit.PLAN["repeatSeeds"]
            or data["duration_s"] != fit.PLAN["evalSeconds"]
            or not v4.same_measurements(paired._reliability(fit.PLAN, data["records"]), data["reliability"])):
        raise ValueError("Unexpected repeat profiles or seeds")
    fit.check_development(development)
    if (confirmation["cohort"] != "confirmation" or confirmation["identity"] != data["spatial_identity"]
            or not matches_measurement(confirmation["identity"], fit.scalp.identity())
            or [r["subject"] for r in confirmation["records"]] != fit.scalp.PLAN["cohorts"]["confirmation"]
            or confirmation["median"] != fit.scalp.aggregate(confirmation["records"])["median"]
            or confirmation["source_plan_sha256"] != development["source_plan_sha256"]):
        raise ValueError("Invalid spatial confirmation roster or method")
    for cohort in (development, confirmation):
        if cohort["source_plan_sha256"] != fit.scalp.pilot._text_digest(sources.PLAN_PATH):
            raise ValueError("ANPHY input inventory changed")
        for record in cohort["records"]:
            archive = sources.ARCHIVES[record["subject"]]
            if (record["signal_sha256"] != archive.edf_sha256
                    or record["scoring_sha256"] != archive.score_sha256):
                raise ValueError("ANPHY source mismatch")
    if ([r["subject"] for r in reserve["subjects"]] != hmc.roster() or reserve["protocol"] != hmc.PLAN
            or reserve["n_verified"] != len(hmc.roster()) or reserve["protocol_sha256"] != sha(hmc.PLAN_PATH)
            or reserve["wave_protocol_sha256"] != data["inputs"]["n3_observed_v1.json"]
            or reserve["yasa_version"] != data["yasa_version"]):
        raise ValueError("Invalid HMC reserve")
    if tuple(controls["stages"]) != ("v4", "regional", "projection", "both", "broadband", "final"):
        raise ValueError("Incomplete or misordered control panel")
    # The independently exported waveform hashes must equal both endpoints of the panel.
    for arm, label in [("hmc-v4", "v4"), ("regional-v5", "final")]:
        seen = {r["seed"]: r["signal_sha256"] for r in data["records"]
                if r["arm"] == arm and r["participant_seed"] is None}
        tested = {r["seed"]: r["epoch_sha256"] for r in controls["stages"][label]["checks"]}
        if seen != tested:
            raise ValueError("Mismatch between the controlled run and the released export")
    for stage in controls["stages"].values():
        if ([x["seed"] for x in stage["checks"]] != fit.PLAN["evalSeeds"]
                or any(not np.isclose(r["controlled_mean_square_uv2"], r["reference_mean_square_uv2"],
                                      rtol=1e-10, atol=1e-10) for r in stage["checks"])):
            raise ValueError("Incomplete power control")


def spatial_errors(rows, target):
    """Equal unit weights. Check sensitivity to each omitted participant."""
    def calculate(people):
        human = fit.scalp.aggregate(people)["median"]
        return {arm: fit.spatial_loss(x, human) for arm, x in rows.items()}

    keys = ["delta", "sigma"]
    map_errors = {
        a: {band: float(np.mean([abs(x[f"{band}_share_{c}"] - target["median"][f"{band}_share_{c}"])
                                 for c in fit.SCALP])) for band in keys}
        for a, x in rows.items()}
    people = target["records"]
    omitted = {p["subject"]: calculate(people[:i]+people[i+1:]) for i, p in enumerate(people)}
    return {"errors": calculate(people), "map_error": map_errors, "leave_one_out": omitted}


def waveform_errors(real, rows, bootstrap, arms=ARMS):
    """Retain undefined interval estimates and resample participants and paired seeds."""
    params, sp = read(fit.earlier.PLAN), read(fit.earlier.SPECTRAL_PLAN)
    keys = v4.features(params, sp)

    def matrix(units):
        return np.asarray([[{**r["metrics"], **r["spectral"]["typical"]}[k] for k in keys]
                           for r in units], dtype=float)
    h = matrix(real)
    s = np.stack([matrix(rows[a]) for a in arms])
    n_bands = len(sp["features"])
    if not len(h) or not np.isfinite(h[:, :n_bands]).all() or not np.isfinite(s[:, :, :n_bands]).all():
        raise ValueError("Missing power measurements")
    # Drop undefined morphology only from the corresponding endpoint.
    def summarize(a, axis):
        import warnings
        with warnings.catch_warnings():
            warnings.filterwarnings("ignore", message="All-NaN slice encountered")
            return np.nanmedian(a, axis=axis)

    def loss(x, target):
        # A missing human target after resampling cannot define a comparison.
        valid = np.isfinite(target).all(axis=-1)
        return v4.scores(x[:, valid], target[valid], params, sp)

    x, y = summarize(s,1), summarize(h,0)
    observed = v4.scores(x, y, params, sp)
    report = {"people": len(h), "epochs": sum(r["metrics"]["n_epochs"] for r in real),
              "human": dict(zip(keys, y.tolist())),
              "scores": {a: dict(zip(v4.SCORES, row.tolist())) for a, row in zip(arms, observed)}}
    if bootstrap:
        rng = np.random.default_rng(BOOT_SEED)
        people = rng.integers(len(h), size=(DRAWS,len(h)))
        seeds = rng.integers(s.shape[1], size=(DRAWS,s.shape[1]))
        lb = loss(summarize(s[:, seeds],2), summarize(h[people],1))
        change = lb[-1] - lb[-2]
        intervals = np.percentile(change, [2.5,97.5], axis=0)
        report["v5_minus_v4" if arms == ARMS else "last_minus_previous"] = {
            k: {"estimate": float(observed[-1,i] - observed[-2,i]), "interval": intervals[:,i].tolist()}
            for i,k in enumerate(v4.SCORES)}
        report["valid_resamples"] = len(change)
    return report


def report(folder):
    data, dev, confirm, reserve, controls = [read(folder / (f+".json")) for f in
                                            ("paired","development","confirmation","reserve","ablation")]
    validate(folder, data, dev, confirm, reserve, controls)
    prototypes = {a: sorted([r for r in data["records"] if r["arm"]==a and r["participant_seed"] is None],
                            key=lambda r:r["seed"]) for a in ARMS}
    models = {arm: fit.scalp.aggregate([u["spatial"] for u in units])["median"]
              for arm,units in prototypes.items()}
    if any(x != data["models"][arm]["spatial"]["median"] for arm,x in models.items()):
        raise ValueError("Spatial summary mismatch")
    hmc_results = {}
    for cohort in ("qc","all"):
        selected = [r for r in reserve["subjects"] if r[cohort] is not None]
        groups = [None] if cohort == "all" else [None,*sorted({r["lowpass_hz"] for r in selected})]
        for lp in groups:
            units = [r[cohort] for r in selected if lp is None or r["lowpass_hz"] == lp]
            label = cohort if lp is None else f"{cohort}_lp{lp:g}"
            hmc_results[label] = waveform_errors(units, prototypes, label=="qc")
    stages = controls["stages"]
    spatial = {}
    for target in (dev,confirm):
        baseline = spatial_errors(models, target)
        baseline["controlled"] = {name: fit.spatial_loss(row["controlled"], target["median"])
                                  for name,row in stages.items()}
        baseline["unadjusted"] = {name: fit.spatial_loss(row["observed"], target["median"])
                                  for name,row in stages.items()}
        spatial[target["cohort"]] = baseline
    return {
        "frozen_model_sha256": sha(fit.MODEL), "controls": len(stages)*len(fit.PLAN["evalSeeds"]),
        "method": "ANPHY primary comparison on new individuals, with sensitivity to omitting each one. "
                  "HMC percentile bootstrap resamples people and paired seeds independently conditional on the fit. "
                  "Negative error changes favor v5. Descriptive comparisons only.",
        "bootstrap_seed": BOOT_SEED, "draws": DRAWS, "spatial": spatial, "hmc": hmc_results,
        "combined": {a: .55*spatial["confirmation"]["errors"][a] + .45*hmc_results["qc"]["scores"][a]["joint"]
                     for a in ARMS},
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", action="store_true")
    args = parser.parse_args()
    result = report(ARCHIVE if args.archive else fit.OUT)
    if args.archive:
        if not v4.same_measurements(result, read(ARCHIVE / "comparison.json")):
            raise ValueError("Published measurements differ from recomputation")
        print("Verified v5 archive")
    else:
        write(fit.OUT / "comparison.json", result)


if __name__ == "__main__":
    main()
