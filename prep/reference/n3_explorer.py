"""Refresh the self-contained comparison from the archived measurements."""
from __future__ import annotations

import json
from pathlib import Path

from .n3_report import ARCHIVE, ROOT, ARMS, read, report, same_measurements
from . import spatial_benchmark as spatial


def extract(folder: Path):
    metrics = read(folder / "comparison.json")
    if not same_measurements(report(folder), metrics):
        raise ValueError("Recalculate and verify the locked comparison before refreshing")
    reserve, paired, real, sim = [read(folder / f"{name}.json")
                                  for name in ("reserve", "paired", "spatial-human", "spatial-synthetic")]
    comparison = spatial.compare(real, sim)
    if (not same_measurements(comparison, read(folder / "spatial.json")) or
            set(sim["pairedSeeds"]) & {r["seed"] for r in paired["records"]} or
            any(sim["provenance"][k] != v for k, v in paired["provenance"].items())):
        raise ValueError("Inconsistent spatial comparison")

    def row(unit, name):
        return dict(label=name, **unit["metrics"], **unit["spectral"]["typical"])

    data = {}
    for mode, results in metrics["results"].items():
        arm, duration, *stratum = mode.split("/")
        data[mode] = {
            "scores": results["scores"],
            "units": [[row(r[arm], r["subject"]) for r in reserve["subjects"] if r[arm]
                       and (not stratum or stratum[0] == f"lp{r['lowpass_hz']:g}")],
                      *[[row(r, str(r["seed"])) for r in paired["records"]
                         if r["arm"] == model and r["duration_s"] == int(duration)] for model in ARMS]],
        }
    data["spatial"] = {"units": [
        [dict(label=r["archive"].split(".")[0], **u)
         for r, u in zip(spatial.PLAN["recordings"], real["recordings"])],
        *[[dict(label=str(s), **u) for s, u in zip(sim["pairedSeeds"], sim["models"][arm]["runs"])]
          for arm in ARMS]]}
    data["montage"] = read(ROOT / "data/montage_10_20.json")["channels"]
    return data


def main():
    page = ARCHIVE / "N3-Comparison.html"
    head, tail = page.read_text(encoding="utf8").split('<script id="measurements" type="application/json">')
    _, foot = tail.split("</script>", 1)
    content = json.dumps(extract(ARCHIVE), separators=(",", ":"), allow_nan=False).replace("<", r"\u003c")
    page.write_text(head + '<script id="measurements" type="application/json">' + content + "</script>" + foot,
                    encoding="utf8", newline="\n")


if __name__ == "__main__":
    main()
