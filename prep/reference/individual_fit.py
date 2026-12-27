"""Fit frequency-specific participant gains from the original development set only."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from itertools import product
from pathlib import Path
import subprocess
import tempfile

import numpy as np
from scipy import signal

from ..regional_truth import _draw
from . import adaptive_fit as v7
from . import adaptive_nights as dev
from . import repeat_nights as repeat
from .spectral_fit import ROOT, read, write, sha

FIX = ROOT/"prep/fixtures"
PLAN_PATH = FIX/"individual_fit_v8.json"
PLAN = read(PLAN_PATH)
JOINT_PATH = FIX/"individual_joint_v1.json"
JOINT = read(JOINT_PATH)
MODEL = ROOT / "data/models/individual_model_v8.json"
OUT = ROOT/"prep/out/phase7"
ARCHIVE = ROOT/"docs/validation/0.18.0"
DEV = ROOT/PLAN["development"]
KEYS = PLAN["targets"]
LEADS = v7.v5.LEADS
NAMES = ("forward", "reverse", "synchronous", "off")
ZERO = dict(frontalOffset=0, posteriorOffset=0, sharedSpread=0, frontalSpread=0, posteriorSpread=0)


def inputs():
    return {p.name:sha(p) for p in [PLAN_PATH, v7.MODEL, v7.v6.MODEL, v7.v5.MODEL, DEV, dev.PLAN_PATH,
                                   FIX/"individual_propagation_v1.json", FIX/"repeat_nights_v1.json"]}


def seed_check(plan):
    all_ids = []
    for a,b in (("trainParticipants","trainNights"), ("participants","nights"), ("profiles","evaluation")):
        if len(plan[a]) != len(plan[b]) or not plan[a]:
            raise ValueError("Missing profiles or recordings")
        all_ids.extend(plan[a])
        if b == "evaluation":
            all_ids.extend(plan[b])
        else:
            for pair in plan[b]:
                if len(pair) != 2:
                    raise ValueError("Need exactly two nights")
                all_ids.extend(pair)
    if len(set(all_ids)) != len(all_ids) or any(type(s)!=int or not 0<=s<2**32 for s in all_ids):
        raise ValueError("Expected disjoint seed groups")


def development():
    data = read(DEV)
    if (sha(DEV) != PLAN["development_sha256"] or data["cohort"] != "development"
            or data["protocol"] != dev.PLAN or data["frozen_model_sha256"] is not None
            or data["primary"] != dev.cohort(data["records"],"development","primary")):
        raise ValueError("Unexpected development measurements")
    selected = data["primary"]["included"]
    return np.array([[[n["measures"]["primary"][k] for k in KEYS] for n in r["nights"]]
                     for r in data["records"] if r["subject"] in selected])


def jobs(partition):
    seed_check(PLAN)
    if partition == "direction":
        return list(zip(PLAN["profiles"], PLAN["evaluation"], strict=True))
    if partition not in ("train", "verify", "trait"):
        raise ValueError("Unexpected partition")
    people, runs = (("participants","nights") if partition=="trait" else ("trainParticipants","trainNights"))
    return [(p, s) for p, pair in zip(PLAN[people], PLAN[runs], strict=True) for s in pair]


def panel(folder, variants, partition, workers, analyze):
    path = folder/"input.json"
    write(path, dict(partition=partition, variants=variants))

    def run(pair):
        person, seed = pair
        dest = folder/str(seed)
        subprocess.run(["node", "--experimental-strip-types", "--no-warnings",
                        "prep/reference/individual_panel.mts", str(seed), str(dest), str(path)], cwd=ROOT, check=True)
        meta = read(dest/"meta.json")
        if (meta["channels"] != LEADS or meta["n"] != PLAN["seconds"]*256 or meta["fs"] != 256
                or (meta["participantSeed"],meta["seed"]) != pair or meta["partition"] != partition
                or len(meta["hashes"]) != len(variants)):
            raise ValueError("Unexpected individual panel metadata")
        data = []
        for i, digest in enumerate(meta["hashes"]):
            p = dest/f"{i}.f64"
            if sha(p) != digest:
                raise ValueError("Wrong channel bytes")
            data.append(np.fromfile(p, dtype="<f8").reshape(len(LEADS), meta["n"]))
            p.unlink()
        row = analyze(meta, data)
        print(partition, seed, "verified", len(data), flush=True)
        return row

    with ThreadPoolExecutor(max_workers=workers) as pool:
        return list(pool.map(run, jobs(partition)))


def quadratic(data):
    """Reconstruct band powers for arbitrary gains with all cross terms.

    Each bipolar voltage is x0 + (f-1) xf + (p-1) xp. Apply exactly the same
    resampling, detrending, Hann window and density normalization as repeat_nights.
    Store only the six coefficients of each epoch's quadratic power function.
    """
    rows = []
    for a in data:
        fp1,fp2,cz,pz,o1,o2 = a[[LEADS.index(k) for k in repeat.SYNTHETIC]]
        pair = np.stack([.5*(fp1+fp2)-cz, pz-.5*(o1+o2)])
        rows.append(pair.reshape(2,10,-1).transpose(1,0,2))
    x = np.stack(rows)
    x[1:] -= x[:1]
    fs = repeat.FS
    x = signal.resample_poly(x, fs, 256, axis=-1, padtype="reflect").reshape(3,10,2,15,2*fs)
    win = signal.windows.hann(2*fs, sym=False)
    z = np.fft.rfft((x-x.mean(axis=-1,keepdims=True))*win, axis=-1)
    f = np.fft.rfftfreq(len(win),1/fs)
    z = z[..., (f>=11)&(f<16)]
    norm = 1 / (15*fs*np.sum(win**2))
    return np.stack([(1 if i==j else 2)*norm*(z[i]*z[j].conj()).real.sum(axis=(-1,-2))
                     for i,j in [(0,0),(0,1),(0,2),(1,1),(1,2),(2,2)]], axis=-1)


def basis(folder, workers):
    development()
    options = [{"recipe":v} for v in [ZERO, dict(ZERO,frontalOffset=np.log(2)),
                                      dict(ZERO,posteriorOffset=np.log(2))]]

    def calculate(meta, data):
        q = quadratic(data)
        for i,x in enumerate(data):
            powers = q[...,0].copy()
            if i:
                powers += q[...,i] + q[...,3 if i==1 else 5]
            y = repeat.synthetic(x, LEADS)
            if not np.allclose(endpoints(powers), [y[k] for k in KEYS], atol=1e-9,rtol=1e-9):
                raise ValueError("Quadratic basis and direct measurement differ")
        return dict(meta=meta, coefficients=q.tolist())
    rows = panel(folder,options,"train",workers,calculate)
    write(OUT/"basis.json",dict(inputs=inputs(),variants=options,records=rows))


def endpoints(power):
    if not np.isfinite(power).all() or np.any(power<=0):
        raise ValueError("Invalid predicted power")
    ratio = 10*np.log10(power[...,0]/power[...,1])
    return np.concatenate([np.median(power,axis=-2),np.median(ratio,axis=-1)[...,None]],axis=-1)


def grid(joint=True):
    g = JOINT if joint else PLAN
    for a,b,u,v,w in product(g["offset"],g["offset"],g["shared"],g["contrast"],g["contrast"]):
        if (abs(a-b) <= PLAN["maxOffsetDifference"]+1e-9
                and abs(v-w) <= PLAN["maxContrastDifference"]+1e-9):
            yield dict(frontalOffset=a,posteriorOffset=b,sharedSpread=u,frontalSpread=v,posteriorSpread=w)


def predict(recipes, records):
    # Shape: candidate, person, night, epoch, lead, polynomial coefficient.
    if [(r["meta"]["participantSeed"],r["meta"]["seed"]) for r in records] != jobs("train"):
        raise ValueError("Unmatched basis data")
    cov = np.asarray([r["coefficients"] for r in records]).reshape(-1,2,10,2,6)
    r = np.array([[x[k] for k in ZERO] for x in recipes]).T[:,:,None]
    u,v = np.array([[_draw(p,k) for k in ("sigma","sigma-contrast")]
                    for p in PLAN["trainParticipants"]]).T
    a,b = np.expm1(r[0]+r[2]*u+r[3]*v), np.expm1(r[1]+r[2]*u-r[4]*v)
    z = np.stack([np.ones_like(a),a,b,a*a,a*b,b*b],axis=-1)
    return endpoints(np.einsum("sik,ineck->sinec",z,cov))


def stats(x):
    """Median of two-night means, IQR across people, median change and paired ranks."""
    if x.shape[-2:] != (2,3) or not np.isfinite(x).all():
        raise ValueError("Incomplete paired endpoints")
    level = x.mean(axis=-2)
    q = np.percentile(level,[25,50,75],axis=-2)
    change = np.median(np.abs(x[...,1,:]-x[...,0,:]),axis=-2)
    return dict(location=q[1],between=q[2]-q[0],within=change,
                ranks=repeat._rho(np.moveaxis(x,-1,-3)))


def losses(human, predicted):
    terms = {}
    for key in human:
        x,y = predicted[key],human[key]
        if key == "ranks":
            err = np.abs(x-y)
        else:
            err = np.abs(np.log(np.maximum(x,1e-12)/np.maximum(y,1e-12)))
            if key == "location":
                err[...,2] = np.abs(x[...,2]-y[2])/4
        terms[key] = np.mean(err,axis=-1)
    return terms


def correlation(pairs):
    x = np.log(pairs[...,:2]).mean(axis=-2)
    x = x-x.mean(axis=-2,keepdims=True)
    denom = np.sqrt(np.sum(x*x,axis=-2).prod(axis=-1))
    return np.divide(x.prod(axis=-1).sum(axis=-1),denom,out=np.full_like(denom,np.nan),where=denom>0)


def evaluate_grid(basis_data,joint=True):
    if basis_data["inputs"] != inputs():
        raise ValueError("Stale training basis")
    human = stats(development())
    target_r = float(correlation(development()))
    options = list(grid(joint))
    results = []
    for i in range(0,len(options),128):
        batch = options[i:i+128]
        predictions = predict(batch,basis_data["records"])
        estimates = stats(predictions)
        assoc = correlation(predictions)
        terms = losses(human,estimates)
        for j,r in enumerate(batch):
            sub = {k:float(v[j]) for k,v in terms.items()}
            penalty = PLAN["offsetPenalty"]*(r["frontalOffset"]**2+r["posteriorOffset"]**2)
            cost = sum(sub[k]*w for k,w in PLAN["weights"].items())+penalty
            if joint:
                cost += JOINT["correlationWeight"]*abs(assoc[j]-target_r)
                sub["correlation"] = float(assoc[j])
            if not np.isfinite(cost):
                raise ValueError("Undefined training loss")
            results.append(dict(recipe=r,loss=cost,penalty=penalty,terms=sub,
                                estimates={k:x[j].tolist() for k,x in estimates.items()}))
    def best(test):
        return min((i for i,r in enumerate(options) if test(r)),key=lambda i:results[i]["loss"])
    selected = best(lambda r:True)
    common = best(lambda r:r["frontalSpread"]==r["posteriorSpread"]==0)
    intercept = best(lambda r:r["frontalOffset"]==r["posteriorOffset"]==0)
    indices = sorted(set([selected,common,intercept,*sorted(range(len(results)),key=lambda i:results[i]["loss"])[:10]]))
    return dict(**({"target_correlation":target_r} if joint else {}),n=len(results),target={k:x.tolist() for k,x in human.items()},keys=KEYS,
                selected=selected,common_only=common,zero_offset=intercept,
                results={str(i):results[i] for i in indices})


def fit(folder, workers, joint=True):
    basis_path = OUT/"basis.json"
    training = read(basis_path)
    result = evaluate_grid(training,joint)
    recipe = result["results"][str(result["selected"])]["recipe"]
    predicted = predict([recipe],training["records"])[0].reshape(-1,3)
    print("Selected",result["n"],recipe,flush=True)

    def verify(meta,data):
        actual = repeat.synthetic(data[0],LEADS)
        idx = jobs("verify").index((meta["participantSeed"],meta["seed"]))
        error = np.max(abs(predicted[idx]-[actual[k] for k in KEYS]))
        if error>1e-8:
            raise ValueError("Direct waveforms and predicted band powers differ")
        return dict(meta=meta,max_abs_error=float(error),metrics=actual)
    checks = panel(folder,[dict(recipe=recipe)],"verify",workers,verify)
    if training["inputs"] != inputs():
        raise ValueError("Training inputs changed")
    model = dict(id="individual-v8",stage="frozen",recipe=recipe,inputs=inputs())
    if joint:
        model["inputs"][JOINT_PATH.name] = sha(JOINT_PATH)
    write(OUT/("fit.json" if joint else "initial-fit.json"),
          dict(**({"joint_protocol":JOINT} if joint else {}),protocol=PLAN,basis_sha256=sha(basis_path),fit=result,checks=checks,candidate=model))
    if not joint:
        return
    write(OUT/"candidate.json",model)
    print(sha(OUT/"candidate.json"))


def lock(digest):
    model = read(MODEL)
    if (sha(MODEL)!=digest or model["stage"]!="frozen" or model["id"]!="individual-v8"
            or model["inputs"]!={**inputs(),JOINT_PATH.name:sha(JOINT_PATH)} or model["recipe"] not in grid()):
        raise ValueError("Incorrect individual-v8 lock, plan or inputs")
    return model["recipe"]


def trait_control(folder, workers, digest):
    r = lock(digest)
    options = [dict(recipe=x) for x in [r,dict(r,frontalSpread=0,posteriorSpread=0),
                                        dict(r,sharedSpread=0,frontalSpread=0,posteriorSpread=0)]]

    def analyze(meta, data):
        return dict(meta=meta,metrics=[repeat.synthetic(x,LEADS) for x in data])
    rows = panel(folder,options,"trait",workers,analyze)
    lock(digest)
    write(OUT/"trait-control.json",dict(frozen_model_sha256=digest,variants=options,records=rows))


def direction_controls(folder, workers, digest):
    from . import propagation_v8 as probe
    r = lock(digest)
    variants = [dict(recipe=r)] + [dict(recipe=r,direction=k) for k in NAMES[1:]]

    def analyze(meta, data):
        stages = {}
        for name,x in zip(NAMES,data,strict=True):
            e = v7.epochs(x)
            chunks = x.reshape(len(LEADS),-1,30*256).transpose(1,0,2)
            stages[name] = dict(epoch_sha256=sha256(chunks.tobytes()).hexdigest(),
                                power_uv2=float(np.mean(e**2)),propagation=probe.measure(e),
                                original=v7.timing._lag_rows(e),alternate=v7.alternate_lags(e))
        return dict(meta=meta,stages=stages)
    rows = panel(folder,variants,"direction",workers,analyze)
    lock(digest)
    write(OUT/"controls.json",dict(frozen_model_sha256=digest,records=rows))


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workers",type=int,choices=range(1,9),default=4)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--reuse-basis",action="store_true")
    mode.add_argument("--joint-only",action="store_true")
    mode.add_argument("--controls",metavar="SHA256")
    mode.add_argument("--trait-control",metavar="SHA256")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="individual-v8-") as folder:
        tmp = Path(folder)
        if args.controls:
            direction_controls(tmp,args.workers,args.controls)
        elif args.trait_control:
            trait_control(tmp,args.workers,args.trait_control)
        else:
            if not args.reuse_basis and not args.joint_only:
                basis(tmp,args.workers)
            if not args.joint_only:
                fit(tmp,args.workers,joint=False)
            fit(tmp,args.workers)
