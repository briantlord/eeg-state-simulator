"""Update the standalone Phase 7 explorer only after replaying the full archive."""
import json

from . import individual_report as report
from .individual_fit import ARCHIVE, read, LEADS


def compact():
    d = read(ARCHIVE/"comparison.json")
    if not report.same(d,report.report(ARCHIVE)):
        raise ValueError("Rebuild the comparison before embedding it")
    raw = {k:read(ARCHIVE/(k+".json")) for k in report.FILES}
    d["pairs"] = report.paired_data(raw)
    wave = {"human":raw["reserve"]["qc"],**raw["paired"]["models"]}
    d["waves"] = {k:{**r["summary"],**r["spectral"]["typical"]} for k,r in wave.items()}
    return dict(channels=LEADS[:19],seeds=report.PLAN["evaluation"],arms=list(report.ARMS),**d)


def main():
    file = ARCHIVE/"Individual-Comparison.html"
    marker = '<script type="application/json" id="data">'
    head,body = file.read_text(encoding="utf8").split(marker)
    tail = body.split("</script>",1)[1]
    encoded = json.dumps(compact(),allow_nan=False,separators=(",",":")).replace("<",r"\u003c")
    file.write_text(head+marker+encoded+"</script>"+tail,encoding="utf8",newline="\n")


if __name__=="__main__":
    main()
