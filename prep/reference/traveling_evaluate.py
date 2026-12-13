"""Independent 300 s exports and held-out 19-electrode measurements for Phase 5."""
import argparse
from concurrent.futures import ThreadPoolExecutor
import hashlib
from pathlib import Path
import tempfile

import numpy as np

from ..epochio import generate
from . import regional_evaluate as prior
from . import repeat_nights as repeat
from . import traveling_metrics as timing
from .traveling_fit import PLAN, PLAN_PATH, OUT, v5, read, sha, write, lock

ARMS = (*prior.ARMS, "traveling-v6")
REPEATS = ("regional-v5", "traveling-v6", "neutral-v6")


def prototype_jobs():
    return [(s,a,None) for s in PLAN["evaluation"] for a in ARMS]


def repeat_jobs():
    pairs = list(zip(PLAN["participants"], PLAN["nights"], strict=True))
    all_seeds = [*PLAN["train"],*PLAN["evaluation"],*PLAN["participants"],
                 *(s for pair in PLAN["nights"] for s in pair)]
    if (any(len(seeds)!=2 for _,seeds in pairs) or len(set(all_seeds)) != len(all_seeds)
            or any(type(s)!=int or not 0 <= s < 2**32 for s in all_seeds)):
        raise ValueError("Expected disjoint seed sets and independent night pairs")
    return [(s,a,p) for p,seeds in pairs for s in seeds for a in REPEATS]


def check_jobs(rows, repeats):
    jobs = repeat_jobs() if repeats else prototype_jobs()
    if [(r["seed"],r["arm"],r["participant_seed"]) for r in rows] != jobs:
        raise ValueError("Missing or reordered matched records")
    for s in sorted(set(row["seed"] for row in rows)):
        group = [row for row in rows if row["seed"] == s and row["arm"] not in ("reference","hmc-v3")]
        for key in ("events_sha256","auxiliary_sha256","graphoelement_gain"):
            if len({r[key] for r in group}) != 1:
                raise ValueError("Inconsistent event or auxiliary record")
        if len({r["signal_sha256"] for r in group}) != len(group):
            raise ValueError("Unchanged EEG between conditions")
    if repeats:
        for p in PLAN["participants"]:
            group = [r for r in rows if r["participant_seed"]==p and r["arm"]!="neutral-v6"]
            if any(r["regional_model"]["participantSeed"]!=p or
                   r["regional_model"]!=group[0]["regional_model"] for r in group):
                raise ValueError("Participant traits were not stable")
        if any(r["regional_model"]["participantSeed"] is not None
               for r in rows if r["arm"]=="neutral-v6"):
            raise ValueError("Unexpected participant in neutral comparison")


def pair_summary(rows):
    check_jobs(rows,True)
    return {arm:repeat.summarize([[r["metrics"] for r in rows if r["arm"]==arm and
                                   r["participant_seed"]==p] for p in PLAN["participants"]])
            for arm in REPEATS}


def signature():
    return {"spatial":v5.scalp.identity(),"timing":v5.scalp.pilot._text_digest(timing.__file__),
            "timing_version":timing.VERSION,"plan":sha(PLAN_PATH),
            "repeats":v5.scalp.pilot._text_digest(repeat.__file__),
            "repeat_protocol":prior._hash_object(repeat.PLAN)}


def generate_panel(digest,workers):
    import yasa

    recipe = lock(digest)
    ident = signature()
    cal = read(prior.v4.CALIBRATION)
    provenance = {**cal["fingerprint"],"calibrationSha256":sha(prior.v4.CALIBRATION)}
    slow = read(prior.v4.MODEL)["recipe"]
    regional = read(v5.MODEL)["recipe"]
    header = dict(frozen_model_sha256=digest,identity=ident,provenance=provenance,
                  version=cal["generator_version"],duration_s=PLAN["seconds"],yasa_version=yasa.__version__)
    if Path(tempfile.gettempdir()).resolve().is_relative_to(v5.ROOT.resolve()):
        raise ValueError("Use a temporary directory outside the repository")

    def simulate(job):
        seed,arm,p = job
        actual = "traveling-v6" if arm=="neutral-v6" else arm
        person = None if arm=="neutral-v6" else p
        with tempfile.TemporaryDirectory(prefix="eeg-traveling-") as tmp:
            run = generate(Path(tmp)/"run", seed=seed, state="n3", epochs=PLAN["seconds"]//30,
                           spectral_model=actual, participant_seed=person)
            data,labels = run.concatenated()
            if p is None:
                row,power = prior._measure(run,job,PLAN["seconds"],cal,provenance,slow,regional,
                                            traveling=recipe if actual=="traveling-v6" else None)
                prepared = v5.scalp.sm.prepare_continuous(data,labels,v5.scalp.FS)
                epochs = prepared.reshape(len(v5.SCALP),-1,v5.scalp.SAMPLES).transpose(1,0,2)
                row["timing"] = timing.measure(epochs)
                return row,power
            config = prior.v4._configuration(cal,actual)
            if person is not None:
                config["options"]["participantSeed"] = person
            if (run.seed != seed or run.manifest["configuration"] != config or run.manifest["state"]!="n3"
                    or run.manifest["provenance"]!=provenance or run.generator_version!=cal["generator_version"]):
                raise ValueError("Unexpected paired-night export")
            aux = read(run.path/"physiology.json")
            truth = run.epoch(0).truth
            return dict(seed=seed,arm=arm,participant_seed=p,regional_model=truth["regionalModel"],
                        graphoelement_gain=truth["graphoelementGain"],
                        events_sha256=prior._hash_object(run.events),
                        auxiliary_sha256=prior._hash_object({k:aux[k] for k in
                                                             ("respiration","cardiac","eventPhaseSummaries")}),
                        signal_sha256=hashlib.sha256(data.tobytes()).hexdigest(),
                        metrics=repeat.synthetic(data,labels))

    with ThreadPoolExecutor(max_workers=workers) as pool:
        results = list(pool.map(simulate,prototype_jobs()))
        rows = [r for r,_ in results]
        check_jobs(rows,False)
        models = {a:prior._aggregate([(r,powers) for r,powers in results if r["arm"]==a]) for a in ARMS}
        if signature()!=ident or lock(digest)!=recipe:
            raise ValueError("Input changed during prototype runs")
        write(OUT/"paired.json",{**header,"models":models,"records":rows})
        print("Verified",len(rows),"prototype exports",flush=True)
        profiles = list(pool.map(simulate,repeat_jobs()))
    if signature()!=ident or lock(digest)!=recipe:
        raise ValueError("Input changed during repeat runs")
    write(OUT/"repeat-synthetic.json",{**header,"records":profiles,"summary":pair_summary(profiles)})
    print("Verified",len(profiles),"paired-night exports")


def scalp_panel(cache,digest):
    from . import scalp_v6 as source
    lock(digest)
    prepared = source.load_prepared(cache,digest)
    manifest = read(cache/"prepared/manifest.json")
    records = []
    for r in manifest["records"]:
        x = prepared[r["subject"]]
        if x.shape!=(10,19,7680):
            raise ValueError("Unexpected human intervals")
        record = {**r, "timing":timing.measure(x), "spatial":v5.scalp._unit(x)}
        records.append(record)
    write(OUT/"scalp.json",dict(frozen_model_sha256=digest,identity=signature(),records=records,
                                source_plan_sha256=sha(source.PLAN_PATH)))


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-sha256",required=True,type=str.lower)
    parser.add_argument("--workers",type=int,choices=range(1,9),default=4)
    parser.add_argument("--scalp-cache",type=Path)
    args = parser.parse_args()
    if args.scalp_cache:
        scalp_panel(args.scalp_cache,args.model_sha256)
    else:
        generate_panel(args.model_sha256,args.workers)
