"""Named exports for independent individual-v8 validation. No tuning here."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
from pathlib import Path
import tempfile

from ..epochio import generate
from ..regional_truth import validate_individual_truth, validate_adaptive_truth, validate_regional_truth
from . import regional_evaluate as prior
from . import propagation_v8 as probe
from . import adaptive_evaluate as before
from .individual_fit import PLAN, PLAN_PATH, OUT, v7, read, sha, write, lock, jobs, repeat

REPEATS = ("adaptive-v7","individual-v8")
PERSON = {"v7-person": REPEATS[0], "v8-person": REPEATS[1]}
ARMS = ("reference","regional-v5","traveling-v6",*REPEATS,*PERSON)


def prototype_jobs():
    return [(s,a,p if a in PERSON else None) for p,s in jobs("direction") for a in ARMS]


def repeat_jobs():
    return [(s,a,p) for p,s in jobs("trait") for a in REPEATS]


def check_jobs(rows,repeats):
    expected = repeat_jobs() if repeats else prototype_jobs()
    if [(r["seed"],r["arm"],r["participant_seed"]) for r in rows] != expected:
        raise ValueError("Missing or reordered participant panel")
    for row in rows:
        actual = PERSON.get(row["arm"],row["arm"])
        p = row["participant_seed"]
        if actual != "reference" and not validate_regional_truth(row["regional_model"],p):
            raise ValueError("Invalid slow trait")
        if actual in REPEATS:
            if not validate_adaptive_truth(row["adaptive_model"], p if actual==REPEATS[0] else None):
                raise ValueError("Invalid inherited sigma gain")
        if actual == REPEATS[1]:
            if not validate_individual_truth(row["individual_model"],p):
                raise ValueError("Invalid individual sigma gains")
        elif row["individual_model"] is not None:
            raise ValueError("Unexpected individual sigma gains")
    for s in {r["seed"] for r in rows}:
        group = [r for r in rows if r["seed"]==s and r["arm"]!="reference"]
        for key in ("events_sha256","auxiliary_sha256","graphoelement_gain"):
            if len({r[key] for r in group})!=1:
                raise ValueError("Mismatched schedule or auxiliary signal")
        if len({r["signal_sha256"] for r in group if r["participant_seed"] is not None})!=2:
            raise ValueError("Individual comparison is missing a distinct signal")
    if repeats:
        for p in PLAN["participants"]:
            group = [r for r in rows if r["participant_seed"]==p]
            if any(r["regional_model"]!=group[0]["regional_model"] for r in group):
                raise ValueError("Participant changed between nights")
            if group[1]["individual_model"]!=group[3]["individual_model"]:
                raise ValueError("Unstable sigma gains")


def pair_summary(rows):
    check_jobs(rows,True)
    return {a:repeat.summarize([[r["metrics"] for r in rows if r["arm"]==a and r["participant_seed"]==p]
                               for p in PLAN["participants"]]) for a in REPEATS}


def signature():
    return {**before.signature(),"plan":sha(PLAN_PATH),"propagation":sha(probe.PLAN_PATH),
            "probe_source":v7.v5.scalp.pilot._text_digest(probe.__file__)}


def generate_panel(digest,workers):
    import yasa
    recipe = lock(digest)
    ident = signature()
    cal = read(prior.v4.CALIBRATION)
    provenance = {**cal["fingerprint"],"calibrationSha256":sha(prior.v4.CALIBRATION)}
    slow, regional, traveling = [read(m)["recipe"] for m in (prior.v4.MODEL,v7.v5.MODEL,v7.v6.MODEL)]
    header = dict(frozen_model_sha256=digest,identity=ident,provenance=provenance,
                  version=cal["generator_version"],duration_s=PLAN["seconds"],yasa_version=yasa.__version__)
    if Path(tempfile.gettempdir()).resolve().is_relative_to(v7.ROOT.resolve()):
        raise ValueError("Use a temporary directory outside the repository")

    def simulate(job):
        seed,arm,p = job
        actual = PERSON.get(arm,arm)
        with tempfile.TemporaryDirectory(prefix="eeg-individual-") as tmp:
            run = generate(Path(tmp)/"run",seed=seed,state="n3",epochs=PLAN["seconds"]//30,
                           spectral_model=actual,participant_seed=p)
            data,labels = run.concatenated()
            truth = run.epoch(0).truth
            adaptive,individual = truth.get("adaptiveModel"),truth.get("individualModel")
            if arm in PERSON or p is None:
                row,power = prior._measure(run,(seed,actual,p),PLAN["seconds"],cal,provenance,slow,regional,
                    traveling=traveling if actual in ("traveling-v6",*REPEATS) else None,
                    adaptive=adaptive,individual=individual)
                epochs = v7.epochs(data)
                row.update(arm=arm,adaptive_model=adaptive,individual_model=individual,
                           timing=v7.timing.measure(epochs),propagation=probe.measure(epochs))
                return row,power
            config = prior.v4._configuration(cal,actual)
            config["options"]["participantSeed"] = p
            if (run.seed!=seed or run.manifest["configuration"]!=config or run.manifest["state"]!="n3"
                    or run.manifest["provenance"]!=provenance or run.generator_version!=cal["generator_version"]):
                raise ValueError("Unexpected paired-night export")
            aux = read(run.path/"physiology.json")
            return dict(seed=seed,arm=arm,participant_seed=p,regional_model=truth["regionalModel"],
                        adaptive_model=adaptive,individual_model=individual,
                        graphoelement_gain=truth["graphoelementGain"],events_sha256=prior._hash_object(run.events),
                        auxiliary_sha256=prior._hash_object({k:aux[k] for k in
                                                             ("respiration","cardiac","eventPhaseSummaries")}),
                        signal_sha256=sha256(data.tobytes()).hexdigest(),metrics=repeat.synthetic(data,labels))

    with ThreadPoolExecutor(max_workers=workers) as pool:
        results = list(pool.map(simulate,prototype_jobs()))
        rows = [r for r,_ in results]
        check_jobs(rows,False)
        models = {a:prior._aggregate([(r,pow_) for r,pow_ in results if r["arm"]==a]) for a in ARMS}
        if signature()!=ident or lock(digest)!=recipe:
            raise ValueError("Changed inputs during profile runs")
        write(OUT/"paired.json",{**header,"models":models,"records":rows})
        print("Verified",len(rows),"prototype and profile exports",flush=True)
        profiles = list(pool.map(simulate,repeat_jobs()))
    if signature()!=ident or lock(digest)!=recipe:
        raise ValueError("Changed inputs during repeat runs")
    write(OUT/"repeat-synthetic.json",{**header,"records":profiles,"summary":pair_summary(profiles)})
    print("Verified",len(profiles),"paired-night exports")


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model-sha256",required=True,type=str.lower)
    parser.add_argument("--workers",type=int,choices=range(1,9),default=4)
    args = parser.parse_args()
    generate_panel(args.model_sha256,args.workers)
