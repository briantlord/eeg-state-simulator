"""Refresh the offline explorer from the archived numerical summaries."""
import json

from .regional_report import ARCHIVE, ARMS, report, v4, read, ROOT


def compact(folder):
    comparison = read(folder / "comparison.json")
    if not v4.same_measurements(report(folder), comparison):
        raise ValueError("Recompute comparison before building explorer")
    data, ablation, reserve = [read(folder / f"{name}.json") for name in ("paired","ablation","reserve")]
    montage = read(ROOT / "data/montage_10_20.json")["channels"]
    controls = ablation["stages"]
    spatial = {}
    for cohort in ("confirmation", "development"):
        s = read(folder / (cohort + ".json"))
        spatial[cohort] = {"human": s["median"], "people": [r["median"] for r in s["records"]]}
    profiles = []
    for p in data["participant_seeds"]:
        runs = [r for r in data["records"] if r["participant_seed"] == p]
        traits = runs[0]["regional_model"]["traits"]
        profiles.append({
            "participant": p, "gain": [traits["global"] * traits[k] for k in ("anterior","central","posterior")],
            "records": [{"seed": r["seed"], "rate":r["metrics"]["sw_min"],
                         "power":r["spectral"]["typical"]["total_uv2"],
                         "correlation":r["spatial"]["median"]["delta_log_power_corr"]} for r in runs]})

    def measures(r):
        return {**r["summary"], **r["spectral"]["typical"]}

    return {
        "comparison": comparison, "cohorts": spatial, "montage": montage, "profiles": profiles,
        "spatial": [data["models"][arm]["spatial"]["median"] for arm in ARMS],
        "ablation": {k: [v[k] for v in controls.values()] for k in ("controlled","observed")},
        "wave": {k: measures(reserve[k]) for k in ("qc","all")},
        "synthetic": [measures(data["models"][arm]) for arm in ARMS],
        "reliability": [data["reliability"][k] for k in
                        ("metrics.sw_min","spectral.total_uv2","spatial.delta_log_power_corr")],
    }


def main():
    path = ARCHIVE / "Regional-Comparison.html"
    marker = '<script id="measurements" type="application/json">'
    head, rest = path.read_text(encoding="utf8").split(marker)
    _, tail = rest.split("</script>",1)
    json_data = json.dumps(compact(ARCHIVE), allow_nan=False, separators=(",",":")).replace("<", r"\u003c")
    path.write_text(head + marker + json_data + "</script>" + tail, encoding="utf8", newline="\n")


if __name__ == "__main__":
    main()
