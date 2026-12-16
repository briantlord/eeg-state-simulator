"""Regenerate Phase 7 from numerical observations. No raw records needed."""
import argparse
import numpy as np

from . import adaptive_report as previous
from . import regional_report as regional
from . import individual_fit as fit
from . import individual_evaluate as panel
from . import individual_nights as nights
from . import individual_reserve as hmc
from . import propagation_v8 as probe
from .anphy_identity import matches_measurement
from .individual_fit import ARCHIVE, OUT, ROOT, MODEL, PLAN, KEYS, NAMES, repeat, read, write, sha
from .individual_evaluate import ARMS, REPEATS

same = previous.same
SEED, DRAWS = PLAN["bootstrapSeed"], PLAN["draws"]
HISTORY = {"phase5": ROOT/"docs/validation/0.16.0/repeat-human.json",
           "phase6": ROOT/"docs/validation/0.17.0/night-test.json"}
FILES = ("fit","initial-fit","basis","paired","controls","trait-control","repeat-synthetic",
         "scalp","reserve","night-test")


def validate(folder, data):
    from . import scalp_v8 as scalp
    scalp._check_roster(scalp.PLAN)
    digest = sha(MODEL)
    fit.lock(digest)
    for key in FILES[3:]:
        if data[key]["frozen_model_sha256"]!=digest:
            raise ValueError("Mixed model locks")
    for name in ("initial-fit", "fit"):
        run = data[name]
        selection = run["fit"]
        selected = selection["results"][str(selection["selected"])]
        if (run["basis_sha256"] != sha(folder/"basis.json") or run["protocol"] != PLAN
                or selected["recipe"] != run["candidate"]["recipe"]
                or selection["n"] != sum(1 for _ in fit.grid(joint=name=="fit"))
                or [(r["meta"]["participantSeed"], r["meta"]["seed"]) for r in run["checks"]] != fit.jobs("verify")
                or any(not 0 <= r["max_abs_error"] < 1e-8 for r in run["checks"])):
            raise ValueError("Invalid development search or waveform checks")
    trial = data["fit"]
    if (trial["candidate"]!=read(MODEL) or trial["joint_protocol"]!=fit.JOINT
            or data["basis"]["inputs"]!=fit.inputs()):
        raise ValueError("Wrong training data or selected candidate")
    runs, sim = data["paired"], data["repeat-synthetic"]
    if (runs["identity"] != sim["identity"] or not matches_measurement(runs["identity"], panel.signature())
            or runs["version"]!="0.18.0"
            or runs["provenance"]!=sim["provenance"] or sim["version"]!=runs["version"]):
        raise ValueError("Different measurement or generator versions")
    panel.check_jobs(runs["records"],False)
    if not same(panel.pair_summary(sim["records"]),sim["summary"]):
        raise ValueError("Inconsistent synthetic pairs")
    humans = data["night-test"]
    if (humans["cohort"]!="test" or humans["protocol_sha256"]!=sha(nights.PLAN_PATH)
            or humans["protocol"]!=nights.PLAN or humans["n_verified"]!=4*len(nights.roster())
            or set(nights.roster()) & set(fit.dev.roster("development"))):
        raise ValueError("Paired-night sample mismatch")
    for k in ("primary","contiguous"):
        if not same(nights.cohort(humans["records"],k),humans[k]):
            raise ValueError("Human repeated observations changed")
    check = data["scalp"]
    if (check["source_plan_sha256"]!=sha(scalp.PLAN_PATH)
            or not matches_measurement(check["identity"], scalp.identity())
            or check["identity"]["spatial"] != runs["identity"]["spatial"]):
        raise ValueError("Wrong scalp plan")
    if len(check["records"]) != len(scalp.SUBJECTS):
        raise ValueError("Incomplete scalp cohort")
    for unit,spec in zip(check["records"],scalp.PLAN["recordings"],strict=True):
        for key in ("prepared_sha256", "signal_sha256"):
            if len(bytes.fromhex(unit[key])) != 32:
                raise ValueError("Invalid scalp digest")
        expected = scalp._record(spec,unit["prepared_sha256"],unit["signal_sha256"])
        if any(unit[k]!=v for k,v in expected.items()) or any(
                unit[k]["n_epochs"] != spec["selected"] for k in ("timing", "propagation")):
            raise ValueError("Scalp cohort or epoch mismatch")
    reserve = data["reserve"]
    if (reserve["protocol_sha256"]!=sha(hmc.PLAN_PATH) or reserve["protocol"]!=hmc.PLAN
            or reserve["manifest_sha256"]!="4c2b0ef1f1ab03c2ae088e6a921d1d99ee32e6a3127d6b0edd8f433d8c52a493"
            or reserve["selection_sha256"]!=sha(hmc.FIXTURES/"spectral_cohort_v3.json")
            or reserve["wave_protocol_sha256"]!=sha(panel.prior.obs.PLAN_PATH)
            or reserve["yasa_version"]!=runs["yasa_version"] or reserve["n_verified"]!=10
            or [r["subject"] for r in reserve["subjects"]]!=hmc.roster()):
        raise ValueError("HMC cohort mismatch")


def paired_data(data):
    def eligible(h, mode="primary", selected="primary"):
        return [[r["subject"],*[n["measures"][mode] for n in r["nights"]]]
                for r in h["records"] if r["subject"] in h[selected]["included"]]
    human = data["night-test"]
    groups = {"human":eligible(human), "subset":eligible(human,selected="contiguous"),
              "contiguous":eligible(human,"contiguous","contiguous")}
    # Previously reported cohorts are descriptive sensitivity analyses only.
    seen = set(nights.roster()) | set(fit.dev.roster("development"))
    for key,path in HISTORY.items():
        old = read(path)
        ids = {r["subject"] for r in old["records"]}
        if seen & ids:
            raise ValueError("Overlapping participants across samples")
        seen.update(ids)
        groups[key] = eligible(old)
    sims = data["repeat-synthetic"]["records"]
    control = data["trait-control"]
    recipe = read(MODEL)["recipe"]
    expected = [dict(recipe=x) for x in (recipe,dict(recipe,frontalSpread=0,posteriorSpread=0),
                                         dict(recipe,sharedSpread=0,frontalSpread=0,posteriorSpread=0))]
    if control["variants"]!=expected:
        raise ValueError("Invalid regional controls")
    named = [r for r in sims if r["arm"]==REPEATS[-1]]
    for row,match in zip(control["records"],named,strict=True):
        m = row["meta"]
        if ((m["participantSeed"],m["seed"])!=(match["participant_seed"],match["seed"])
                or m["hashes"][0]!=match["signal_sha256"] or not same(row["metrics"][0],match["metrics"])):
            raise ValueError("Paired controls differ from named CLI runs")
    def pairs(values):
        return [[p,a,b] for p,a,b in zip(PLAN["participants"],values[::2],values[1::2],strict=True)]
    for a in REPEATS:
        groups[a] = pairs([r["metrics"] for r in sims if r["arm"]==a])
    for i,k in enumerate(("common","offsets"),1):
        groups[k] = pairs([r["metrics"][i] for r in control["records"]])
    return groups


def interval(x):
    values = np.asarray(x)
    values = values[np.isfinite(values)]
    return np.percentile(values,[2.5,97.5]).tolist() if len(values) else None


def array(group):
    return np.array([[[x[k] for k in KEYS] for x in r[1:]] for r in group])


def summarize(group):
    values = array(group)
    result = repeat.summarize([r[1:] for r in group])
    for key in repeat.KEYS:
        result[key]["location"] = float(np.median([.5*(a[key]+b[key]) for _,a,b in group]))
    assoc = fit.correlation(values)
    return dict(n=len(group),stats=result,correlation=float(assoc) if np.isfinite(assoc) else None)


def gain_associations(rows):
    """Descriptive follow-up. Relate the programmed gains to measured bipolar power."""
    panel.check_jobs(rows, True)
    out = {}
    for arm in REPEATS:
        paired = [r for r in rows if r["arm"] == arm]
        # Both nights share a participant. check_jobs verifies their full truth.
        gains = []
        for r in paired[::2]:
            individual = r["individual_model"]
            if individual is None:
                gains.append([r["adaptive_model"]["sigmaGain"]] * 2)
            else:
                gains.append([individual["frontalGain"], individual["posteriorGain"]])
        levels = np.asarray([[r["metrics"][k] for k in KEYS[:2]] for r in paired])
        log_power = np.log(levels.reshape(len(gains), 2, 2)).mean(axis=1)
        matrix = np.corrcoef(np.column_stack([np.log(gains), log_power]).T)
        if not np.isfinite(matrix).all():
            raise ValueError("Undefined gain correlation")
        out[arm] = dict(n=len(gains), log_gain_correlation=float(matrix[0, 1]),
                        frontal_gain_power=float(matrix[0, 2]),
                        posterior_gain_power=float(matrix[1, 3]),
                        log_power_correlation=float(matrix[2, 3]))
    return out


def change(groups):
    """Change in absolute endpoint errors. Preserve both nights and matched seeds."""
    h,a,b = (array(groups[k]) for k in ("human",*REPEATS))
    rng = np.random.default_rng(SEED)
    i = rng.integers(len(h),size=(DRAWS,len(h)))
    j = rng.integers(len(a),size=(DRAWS,len(a)))
    def endpoints(rows):
        result = fit.stats(rows)
        return {**{k+"_"+name:v[...,ix] for name,v in result.items() for ix,k in enumerate(KEYS)},
                "correlation":fit.correlation(rows)}
    def diff(x,y,z):
        return {k:abs(z[k]-x[k])-abs(y[k]-x[k]) for k in x}
    estimate = diff(*map(endpoints,(h,a,b)))
    boot = diff(*map(endpoints,(h[i],a[j],b[j])))
    return {k:dict(change=float(v),interval=interval(boot[k]),
                   valid=int(np.isfinite(boot[k]).sum())) for k,v in estimate.items()}


def direction(rows, reference):
    for r, other in zip(rows,reference,strict=True):
        meta = r["meta"]
        unit = r["stages"]["forward"]
        if (list(r["stages"])!=list(NAMES)
                or len(set(meta["hashes"]))!=len(NAMES) or meta["partition"]!="direction"
                or len({s["epoch_sha256"] for s in r["stages"].values()})!=len(NAMES)
                or (meta["seed"],meta["participantSeed"])!=(other["seed"],other["participant_seed"])
                or unit["epoch_sha256"]!=other["signal_sha256"]
                or not same(unit["propagation"],other["propagation"]) or not same(unit["original"],other["timing"]["lags"])):
            raise ValueError("Direction control and CLI differ")
    rng = np.random.default_rng(SEED)
    idx = rng.integers(len(rows),size=(DRAWS,len(rows)))
    names = ["score","lateral_score","original","alternate"]
    stages = {}
    for name in NAMES:
        units = [r["stages"][name] for r in rows]
        scores = {k:[v["propagation"]["metrics"][k] if k in names[:2] else fit.v7.direction(v[k])
                     for v in units] for k in names}
        stages[name] = dict(probe=probe.aggregate([v["propagation"] for v in units]),scores=scores,
                            power=float(np.median([v["power_uv2"] for v in units])))
    contrasts = {}
    for key in names:
        f,r = [np.array(stages[k]["scores"][key]) for k in NAMES[:2]]
        delta = f-r
        contrasts[key] = dict(estimate=float(delta.mean()),interval=interval(delta[idx].mean(axis=1)),
                              positive=int((delta>0).sum()),tied=int((delta==0).sum()),n=len(rows))
    return dict(stages=stages,contrasts=contrasts)


def comparison(rows, target, groups):
    rng = np.random.default_rng(SEED)
    h, a, b = (rows[k] for k in ("human",*groups))
    hi = rng.integers(len(h),size=(DRAWS,len(h)))
    si = rng.integers(len(a),size=(DRAWS,len(a)))
    def resample(people, ids, band):
        x = np.array([r["timing"]["covariance"][band] for r in people]).reshape(len(people),-1)
        return np.stack([(ids==i).mean(axis=1) for i in range(len(people))],axis=1) @ x
    intervals = {}
    for band in fit.v7.timing.MATRICES:
        x, y, z = (resample(people,ids,band) for people,ids in ((h,hi),(a,si),(b,si)))
        intervals[band] = interval(np.linalg.norm(z-x,axis=1)-np.linalg.norm(y-x,axis=1))
    return dict(matrix=intervals,hmc=regional.waveform_errors(target,rows,True,arms=groups))


def report(folder):
    data = {k:read(folder/(k+".json")) for k in FILES}
    validate(folder,data)
    pairs = paired_data(data)
    groups = {a:[r for r in data["paired"]["records"] if r["arm"]==a] for a in ARMS}
    groups["human"] = data["scalp"]["records"]
    units = {}
    for k,rows in groups.items():
        t = previous.synopsis(rows)
        t["propagation"] = probe.aggregate([r["propagation"] for r in rows])
        if k!="human" and t["spatial"]!=data["paired"]["models"][k]["spatial"]["median"]:
            raise ValueError("Different profile summaries")
        units[k] = t
    def discrepancy(target):
        return {a:dict(matrix=fit.v7.timing.compare(units[a],target),
                       spatial=fit.v7.v5.spatial_loss(units[a]["spatial"],target["spatial"])) for a in ARMS}
    omitted = {u["subject"]:discrepancy(previous.synopsis(groups["human"][:i]+groups["human"][i+1:]))
               for i,u in enumerate(groups["human"]) if len(groups["human"])>1}
    all_hmc = {}
    for key in ("qc","all"):
        people = [s for s in data["reserve"]["subjects"] if s[key]]
        for low in ([None,*sorted({s["lowpass_hz"] for s in people})] if key=="qc" else [None]):
            values = [s[key] for s in people if low is None or s["lowpass_hz"]==low]
            label = key if low is None else f"{key}_lp{low:g}"
            all_hmc[label] = regional.waveform_errors(values,groups,False,arms=ARMS)
    qc = [s["qc"] for s in data["reserve"]["subjects"] if s["qc"]]
    uncertainties = {label:comparison(groups,qc,arms) for label,arms in
                     (("prototype",REPEATS),("participant",ARMS[-2:]))}
    return dict(model_sha256=sha(MODEL), inputs={k:sha(folder/(k+".json")) for k in FILES},
                history={k:sha(path) for k,path in HISTORY.items()},
                repeats={k:summarize(v) for k,v in pairs.items() if len(v)>=2},
                gains=gain_associations(data["repeat-synthetic"]["records"]),
                changes=change(pairs), units=units, errors=discrepancy(units["human"]), omitted=omitted,
                direction=direction(data["controls"]["records"],groups["v8-person"]),
                hmc=all_hmc,uncertainty=uncertainties,seed=SEED,draws=DRAWS)


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive",action="store_true")
    args = parser.parse_args()
    result = report(ARCHIVE if args.archive else OUT)
    if args.archive:
        if not same(result,read(ARCHIVE/"comparison.json")):
            raise ValueError("Archived comparison differs")
        print("Verified individual-v8 archive")
    else:
        write(OUT/"comparison.json",result)
