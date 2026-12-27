"""Regenerate Phase 5 comparisons from derived observations, without raw recordings."""
import argparse

import numpy as np

from . import regional_report as previous
from . import traveling_evaluate as panel
from . import traveling_metrics as timing
from . import traveling_reserve as hmc
from . import repeat_nights as nights
from . import scalp_v6 as source
from .anphy_identity import matches_measurement
from .traveling_fit import (ARCHIVE, OUT, PLAN, MODEL, NAMES, v5, lock, grid, score,
                            read, write, sha)

ARMS = panel.ARMS
BOOT_SEED, DRAWS = 76901, 4000
same = previous.v4.same_measurements


def check_inputs(fit,paired,controls,scalp,reserve,human,sim):
    digest = sha(MODEL)
    recipe = lock(digest)
    for item in [paired,scalp,reserve,human,sim]:
        if item["frozen_model_sha256"] != digest:
            raise ValueError("Model mismatch across comparisons")
    if (not matches_measurement(paired["identity"], panel.signature())
            or any(item["identity"] != paired["identity"] for item in [scalp, sim])):
        raise ValueError("Measurement definitions differ")
    if (fit["candidate"] != read(MODEL) or fit["protocol"] != PLAN
            or [r["recipe"] for r in fit["results"]] != grid()
            or fit["results"][fit["selected"]]["recipe"] != recipe):
        raise ValueError("Invalid training panel")
    if controls["model_sha256"] != digest or list(controls["stages"]) != NAMES:
        raise ValueError("Unexpected intervention panel")
    panel.check_jobs(paired["records"],False)
    for (name, row), option in zip(controls["stages"].items(),grid(recipe),strict=True):
        if (row["recipe"] != option or [r["seed"] for r in row["checks"]] != PLAN["evaluation"]
                or any(not np.isclose(r["controlled_mean_square_uv2"],r["reference_mean_square_uv2"],
                                      atol=1e-10,rtol=1e-10) for r in row["checks"])):
            raise ValueError("Bad power control or recipe")
        if name in ("v5","v6"):
            arm = ARMS[-2 if name=="v5" else -1]
            records = [u for u in paired["records"] if u["arm"]==arm]
            for run,epoch in zip(records,row["checks"],strict=True):
                if (run["signal_sha256"]!=epoch["epoch_sha256"]
                        or not same(run["timing"]["metrics"],epoch["timing"])):
                    raise ValueError("Control and release outputs differ")
    if scalp["source_plan_sha256"] != sha(source.PLAN_PATH):
        raise ValueError("Unexpected spatial protocol")
    for unit,spec in zip(scalp["records"],source.PLAN["recordings"],strict=True):
        expected = source._record(spec,unit["prepared_sha256"])
        if any(unit[k]!=v for k,v in expected.items()) or unit["timing"]["n_epochs"]!=10:
            raise ValueError("Scalp roster, times or digests differ")
    if (reserve["protocol_sha256"]!=sha(hmc.PLAN_PATH) or reserve["protocol"]!=hmc.PLAN
            or reserve["yasa_version"]!=paired["yasa_version"] or reserve["n_verified"]!=len(hmc.roster())
            or [r["subject"] for r in reserve["subjects"]]!=hmc.roster()
            or reserve["wave_protocol_sha256"]!=sha(panel.prior.obs.PLAN_PATH)):
        raise ValueError("HMC version or roster mismatch")
    if (human["protocol_sha256"]!=sha(nights.PLAN_PATH) or human["protocol"]!=nights.PLAN
            or human["n_verified"]!=4*len(nights.roster()) or paired["provenance"]!=sim["provenance"]
            or not same(panel.pair_summary(sim["records"]),sim["summary"])):
        raise ValueError("Invalid two-night observations")
    for group in ["primary","contiguous"]:
        if not same(nights._cohort(human["records"],group),human[group]):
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
    return dict(seed=BOOT_SEED,draws=DRAWS,v6_minus_v5_intervals=result)


def hmc_errors(reserve,records):
    out = {}
    for name in ("qc","all"):
        valid = [s for s in reserve["subjects"] if s[name] is not None]
        for lp in ([None,*sorted({r["lowpass_hz"] for r in valid})] if name=="qc" else [None]):
            units = [s[name] for s in valid if lp is None or lp==s["lowpass_hz"]]
            segment = name if lp is None else f"{name}_lp{lp:g}"
            out[segment] = previous.waveform_errors(units,records,segment=="qc",arms=ARMS)
    return out

def matrix_diagnostic(folder, units):
    """Post-hoc attribution. The fitted objective does not include these distances."""
    data = read(folder/"matrices.json")
    if (list(data["matrices"]) != NAMES or data["version"] != timing.VERSION
            or data["controls_sha256"] != sha(folder/"controls.json")):
        raise ValueError("Mismatch in factorial covariance inputs")
    distances = {}
    for name,cov in data["matrices"].items():
        if name in ("v5","v6") and not same(cov,units[ARMS[-2 if name=="v5" else -1]]["covariance"]):
            raise ValueError("Control matrices differ from independent exports")
        distances[name] = timing.compare({"covariance":cov,"version":timing.VERSION},units["human"])
    return distances


def report(folder):
    names = ["fit","paired","controls","scalp","reserve","repeat-human","repeat-synthetic"]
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
                         spatial=v5.spatial_loss(s,target["spatial"]),
                         joint=score(s,target["spatial"],waves["qc"]["scores"][a]))
    partial = {}
    for i,r in enumerate(groups["human"]):
        subset = synopsis(groups["human"][:i]+groups["human"][i+1:])
        partial[r["subject"]] = {a:dict(matrix=timing.compare(units[a],subset),
                                  spatial=v5.spatial_loss(units[a]["spatial"],subset["spatial"]))
                                  for a in ARMS}
    stages = {}
    for key,r in controls["stages"].items():
        stages[key] = {mode:v5.spatial_loss(r[mode],target["spatial"]) for mode in ("observed","controlled")}
        stages[key]["timing"] = {k:timing._median(c["timing"][k] for c in r["checks"])
                                  for k in r["checks"][0]["timing"]}
    return dict(model_sha256=sha(MODEL),inputs={k:sha(folder/(k+".json")) for k in [*names,"matrices"]},
                exploratory_matrix_distances=matrix_diagnostic(folder,units),
                units=units,errors=errors,omitted=partial,uncertainty=bootstrap(groups),
                hmc=waves,controls=stages,repeats={"human":human["primary"]["summary"],
                "contiguous":human["contiguous"]["summary"],**sim["summary"]})


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive",action="store_true")
    args = parser.parse_args()
    result = report(ARCHIVE if args.archive else OUT)
    if args.archive:
        if not same(result,read(ARCHIVE/"comparison.json")):
            raise ValueError("Archived comparison differs")
        print("Verified traveling-v6 archive")
    else:
        write(OUT/"comparison.json",result)
