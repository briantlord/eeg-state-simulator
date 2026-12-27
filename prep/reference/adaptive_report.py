"""Regenerate Phase 6 comparisons from derived observations, without raw recordings."""
import argparse

import numpy as np

from . import regional_report as previous
from . import adaptive_evaluate as panel
from . import traveling_metrics as timing
from . import adaptive_reserve as hmc
from . import adaptive_nights as nights
from . import scalp_v7 as source
from .anphy_identity import matches_measurement
from .adaptive_fit import (ARCHIVE, OUT, PLAN, MODEL, NAMES, v5, lock, grid, selection, direction, KEYS,
                            read, write, sha)

ARMS = panel.ARMS
BOOT_SEED, DRAWS = 77901, 4000
same = previous.v4.same_measurements


def check_inputs(fit,paired,controls,scalp,reserve,human,sim):
    digest = sha(MODEL)
    recipe = lock(digest)
    for item in [paired,scalp,reserve,human,sim]:
        if item["frozen_model_sha256"] != digest:
            raise ValueError("Model mismatch across comparisons")
    if (paired["identity"] != sim["identity"]
            or not matches_measurement(paired["identity"], panel.signature())):
        raise ValueError("Measurement definitions differ")
    if (fit["candidate"] != read(MODEL) or fit["protocol"] != PLAN
            or [{k:r[k] for k in KEYS} for r in fit["results"]] != grid()
            or (fit["minimum"],fit["selected"]) != selection(fit["results"])
            or grid()[fit["selected"]] != {k:recipe[k] for k in KEYS}):
        raise ValueError("Invalid training panel")
    panel.check_jobs(paired["records"],False)
    if (controls["model_sha256"] != digest
            or [r["seed"] for r in controls["records"]] != PLAN["evaluation"]):
        raise ValueError("Unexpected intervention panel")
    records = [r for r in paired["records"] if r["arm"]==ARMS[-1]]
    for run,row in zip(records,controls["records"],strict=True):
        if list(row["stages"]) != list(NAMES):
            raise ValueError("Missing intervention")
        v = row["stages"]["forward"]
        if run["signal_sha256"]!=v["epoch_sha256"] or not same(run["timing"],v["timing"]):
            raise ValueError("Control and release outputs differ")
    if (not matches_measurement(scalp["identity"], source.identity())
            or scalp["identity"]["spatial"] != paired["identity"]["spatial"]):
        raise ValueError("Scalp measurement definitions differ")
    if scalp["source_plan_sha256"] != sha(source.PLAN_PATH):
        raise ValueError("Unexpected spatial protocol")
    for unit,spec in zip(scalp["records"],source.PLAN["recordings"],strict=True):
        expected = source._record(spec,unit["prepared_sha256"])
        if any(unit[k]!=v for k,v in expected.items()) or unit["timing"]["n_epochs"]!=10:
            raise ValueError("Scalp roster, times or digests differ")
    if (reserve["protocol_sha256"]!=sha(hmc.PLAN_PATH) or reserve["protocol"]!=hmc.PLAN
            or reserve["yasa_version"]!=paired["yasa_version"] or reserve["n_verified"]!=len(hmc.roster())
            or [r["subject"] for r in reserve["subjects"]]!=hmc.roster()
            or reserve["selection_sha256"] != sha(hmc.FIXTURES/"spectral_cohort_v3.json")
            or reserve["manifest_sha256"] != "3acb8394236133ecac40b725c6ad30d04d4c75ef17dcf166d185ff387cabd661"
            or reserve["wave_protocol_sha256"]!=sha(panel.prior.obs.PLAN_PATH)):
        raise ValueError("HMC version or roster mismatch")
    if (human["cohort"]!="test" or human["protocol_sha256"]!=sha(nights.PLAN_PATH) or human["protocol"]!=nights.PLAN
            or human["n_verified"]!=4*len(nights.roster("test")) or paired["provenance"]!=sim["provenance"]
            or not same(panel.pair_summary(sim["records"]),sim["summary"])):
        raise ValueError("Invalid two-night observations")
    for group in ["primary","contiguous"]:
        if not same(nights.cohort(human["records"],"test",group),human[group]):
            raise ValueError("Two-night cohort mismatch")


def synopsis(rows):
    spatial = v5.scalp.aggregate([r["spatial"] for r in rows])["median"]
    matrix = timing.aggregate([r["timing"] for r in rows])
    lags = [lag for r in rows for lag in r["timing"]["lags"]]
    valid = [r["lag_ms"] for r in lags if r["status"]=="valid"]
    return dict(spatial=spatial,**matrix,lag_counts={
        k:sum(row["status"]==k for row in lags) for k in ("weak","no_power","boundary","valid")},
        lags=valid)


def bootstrap(rows):
    """Resample matched simulation seeds and people separately. No epoch resampling."""
    groups = [rows[k] for k in ("human",*ARMS[-2:])]
    rng = np.random.default_rng(BOOT_SEED)
    idx = [rng.integers(len(r),size=(DRAWS,len(r))) for r in groups[:2]]
    idx.append(idx[1])

    def interval(values):
        return np.percentile(values,[2.5,97.5]).tolist()

    result = {}
    for band in timing.MATRICES:
        # Only the group means are needed, so use bootstrap multiplicities.
        arrays = []
        for group,draw in zip(groups,idx,strict=True):
            x = np.array([r["timing"]["covariance"][band] for r in group]).reshape(len(group),-1)
            weights = np.stack([(draw==i).mean(axis=1) for i in range(len(group))],axis=1)
            arrays.append(weights @ x)
        h,a,b = arrays
        result[band+"_distance"] = interval(np.linalg.norm(b-h,axis=1)-np.linalg.norm(a-h,axis=1))
    for key in ("effective_rank","delta_log_power_corr","sigma_log_power_corr","high_log_power_corr"):
        h,a,b = [np.median(np.array([r["spatial"]["median"][key] for r in g])[draw],axis=1)
                 for g,draw in zip(groups,idx,strict=True)]
        result[key+"_absolute_error"] = interval(abs(b-h)-abs(a-h))
    return dict(seed=BOOT_SEED,draws=DRAWS,v7_minus_v6_intervals=result)


def hmc_errors(reserve,records):
    out = {}
    for name in ("qc","all"):
        valid = [s for s in reserve["subjects"] if s[name] is not None]
        for lp in ([None,*sorted({r["lowpass_hz"] for r in valid})] if name=="qc" else [None]):
            units = [s[name] for s in valid if lp is None or lp==s["lowpass_hz"]]
            segment = name if lp is None else f"{name}_lp{lp:g}"
            out[segment] = previous.waveform_errors(units,records,segment=="qc",arms=ARMS)
    return out

def contrasts(controls, target):
    """Keep the denominator fixed even if fewer estimates pass the screen."""
    conditions = {}
    for name in NAMES:
        data = [u["stages"][name] for u in controls["records"]]
        t = timing.aggregate([r["timing"] for r in data])
        row = dict(matrix=timing.compare(t,target), power_uv2=float(np.median([r["power_uv2"] for r in data])))
        for probe in ("standard","alternate"):
            by_unit = [r["timing"]["lags"] if probe=="standard" else r["alternate"] for r in data]
            values = [direction(lags) for lags in by_unit]
            lag = [x["lag_ms"] for lags in by_unit for x in lags if x["status"]=="valid"]
            row[probe] = dict(values=values, net=float(np.mean(values)), lag_ms=timing._median(lag),
                              valid=len(lag), total=sum(map(len,by_unit)))
        conditions[name] = row
    rng = np.random.default_rng(BOOT_SEED)
    n = len(controls["records"])
    indices = rng.integers(n, size=(DRAWS,n))
    contrast = {}
    for probe in ("standard","alternate"):
        a,b = [np.asarray(conditions[k][probe]["values"]) for k in ("forward","reverse")]
        delta = a-b
        interval = np.percentile(delta[indices].mean(axis=1),[2.5,97.5]).tolist()
        contrast[probe] = dict(difference=float(delta.mean()), interval=interval,
                               positive=int((delta>0).sum()), tied=int((delta==0).sum()), total=n)
    return conditions, contrast



def stability(human, synthetic):
    """Paired change in absolute error, resampling people instead of individual nights."""
    rng = np.random.default_rng(BOOT_SEED)
    people = [[n["measures"]["primary"] for n in r["nights"]] for r in human["records"]
              if r["subject"] in human["primary"]["included"]]
    models = [[[r["metrics"] for r in synthetic["records"] if r["arm"] == model and
                r["participant_seed"] == pid] for pid in PLAN["participants"]] for model in ARMS[-2:]]
    human_indices = rng.integers(len(people), size=(DRAWS,len(people)))
    simulation_indices = rng.integers(len(models[0]), size=(DRAWS,len(models[0])))
    stats = {}
    for key in panel.repeat.KEYS:
        def correlations(rows, indices):
            x = np.array([[n[key] for n in pair] for pair in rows])
            return panel.repeat._rho(x[indices])
        h = correlations(people, human_indices)
        a, b = [correlations(model, simulation_indices) for model in models]
        delta = abs(b-h)-abs(a-h)
        valid = delta[np.isfinite(delta)]
        observed = [group[key]["spearman"] for group in (human["primary"]["summary"],
                    *(synthetic["summary"][arm] for arm in ARMS[-2:]))]
        hr, ar, br = observed
        stats[key] = dict(change=abs(br-hr)-abs(ar-hr) if None not in observed else None,
                          interval=np.percentile(valid,[2.5,97.5]).tolist() if len(valid) else None,
                          valid_resamples=len(valid))
    return stats


def trait_summary(control, sim):
    named = [r for r in sim["records"] if r["arm"] == "adaptive-v7"]
    if control["model_sha256"] != sha(MODEL):
        raise ValueError("Wrong sigma control lock")
    for row, matched in zip(control["records"], named, strict=True):
        if (row["participant_seed"] != matched["participant_seed"] or row["seed"] != matched["seed"]
                or row["matched_sha256"] != matched["signal_sha256"]
                or row["neutral_sigma_sha256"] == row["matched_sha256"]):
            raise ValueError("Mismatched sigma control")
    return panel.repeat.summarize([[r["metrics"] for r in control["records"] if r["participant_seed"] == pid]
                                   for pid in PLAN["participants"]])


def report(folder):
    names = ["fit","paired","controls","scalp","reserve","night-test","repeat-synthetic"]
    objects = [read(folder/(k+".json")) for k in names]
    check_inputs(*objects)
    _,paired,controls,scalp,reserve,human,sim = objects
    groups = {a:[r for r in paired["records"] if r["arm"]==a] for a in ARMS}
    groups["human"] = scalp["records"]
    units = {k:synopsis(v) for k,v in groups.items()}
    target = units["human"]
    waves = hmc_errors(reserve,groups)
    errors = {}
    for a in ARMS:
        s = units[a]["spatial"]
        if s!=paired["models"][a]["spatial"]["median"]:
            raise ValueError("Prototype summary mismatch")
        errors[a] = dict(matrix=timing.compare(units[a],target),
                         spatial=v5.spatial_loss(s,target["spatial"]))
    partial = {}
    for i,r in enumerate(groups["human"]):
        subset = synopsis(groups["human"][:i]+groups["human"][i+1:])
        partial[r["subject"]] = {a:dict(matrix=timing.compare(units[a],subset),
                                  spatial=v5.spatial_loss(units[a]["spatial"],subset["spatial"]))
                                  for a in ARMS}
    stages, contrast = contrasts(controls, target)
    disabled = trait_summary(read(folder/"trait-control.json"),sim)
    names.append("trait-control")
    # Descriptive sensitivity analysis. Restrict to people eligible for a
    # continuous interval, while retaining their primary scattered windows.
    subset = panel.repeat.summarize([[n["measures"]["primary"] for n in row["nights"]]
        for row in human["records"] if row["subject"] in human["contiguous"]["included"]])
    return dict(model_sha256=sha(MODEL),inputs={k:sha(folder/(k+".json")) for k in names},
                units=units,errors=errors,omitted=partial,uncertainty=bootstrap(groups),
                hmc=waves,controls=stages,contrast=contrast,stability=stability(human,sim),repeats={"human":human["primary"]["summary"],
                "subset":subset,"contiguous":human["contiguous"]["summary"],
                "fixed-sigma":disabled,**sim["summary"]})


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive",action="store_true")
    args = parser.parse_args()
    result = report(ARCHIVE if args.archive else OUT)
    if args.archive:
        if not same(result,read(ARCHIVE/"comparison.json")):
            raise ValueError("Archived comparison differs")
        print("Verified adaptive-v7 archive")
    else:
        write(OUT/"comparison.json",result)
