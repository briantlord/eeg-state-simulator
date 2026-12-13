"""Refresh the standalone Phase 6 viewer after checking the numerical archive."""
import json

from .adaptive_report import ARCHIVE, ARMS, read, report, same, v5
from . import repeat_nights as nights


def compact():
    d = read(ARCHIVE/"comparison.json")
    if not same(d,report(ARCHIVE)):
        raise ValueError("Rebuild comparison before updating the viewer")
    h = read(ARCHIVE/"night-test.json")
    s = read(ARCHIVE/"repeat-synthetic.json")
    pairs = {}
    for group in ("primary","contiguous"):
        pairs["human" if group=="primary" else group] = [
            [r["subject"],*[n["measures"][group] for n in r["nights"]]]
            for r in h["records"] if r["subject"] in h[group]["included"]]
    pairs["subset"] = [r for r in pairs["human"] if r[0] in h["contiguous"]["included"]]
    control = read(ARCHIVE/"trait-control.json")["records"]
    pairs["fixed-sigma"] = [[a["participant_seed"], a["metrics"], b["metrics"]]
                            for a,b in zip(control[::2], control[1::2], strict=True)]
    for arm in s["summary"]:
        rows = [r for r in s["records"] if r["arm"]==arm]
        pairs[arm] = [[a["participant_seed"],a["metrics"],b["metrics"]]
                      for a,b in zip(rows[::2],rows[1::2],strict=True)]
    if any(not same(nights.summarize([row[1:] for row in data]), d["repeats"][k])
           for k,data in pairs.items()):
        raise ValueError("Unexpected participant pairing")
    wave = {"human":read(ARCHIVE/"reserve.json")["qc"],
            **read(ARCHIVE/"paired.json")["models"]}
    d["waves"] = {k:{**r["summary"],**r["spectral"]["typical"]} for k,r in wave.items()}
    return dict(channels=list(v5.SCALP),arms=list(ARMS),pairs=pairs,**d)


def main():
    file = ARCHIVE/"Adaptive-Comparison.html"
    marker = '<script type="application/json" id="data">'
    head,body = file.read_text(encoding="utf8").split(marker)
    tail = body.split("</script>",1)[1]
    encoded = json.dumps(compact(),allow_nan=False,separators=(",",":")).replace("<",r"\u003c")
    file.write_text(head+marker+encoded+"</script>"+tail,encoding="utf8",newline="\n")


if __name__=="__main__":
    main()
