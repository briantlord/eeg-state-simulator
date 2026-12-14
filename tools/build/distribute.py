"""Assemble the offline app, user guide, readers and matching verification evidence."""
from hashlib import sha256
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[2]
DOC = ROOT / "docs/validation/release-v1"
OUT = ROOT / "prep/out/phase22"
PROOF = OUT / "verification"


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def digest(data):
    return sha256(data).hexdigest()


def assemble():
    version = read_json(ROOT / "package.json")["version"]
    app = OUT / f"EEG-Simulator-{version}.html"
    checks = read_json(PROOF / "offline.json")
    readers = read_json(PROOF / "readers.json")["packages"]
    science = read_json(PROOF / "science.json")
    if checks["standalone"] != digest(app.read_bytes()) or science["app"] != version:
        raise ValueError("Verification does not match the app. Run npm run verify.")
    verified = {r["archive"] for r in readers if r["standaloneChecked"] and r["setExactFloat64"]}
    cases = checks["cases"]
    if {c["id"] for c in cases} != {"score", "blink", "spindle", "control"}:
        raise ValueError("Incomplete offline evidence.")
    for case in cases:
        name = case["id"] + ".zip"
        if (not case["verifiedReplay"] or name not in verified
                or case["zip"] != digest((PROOF / name).read_bytes())):
            raise ValueError(f"Missing or mismatched verification for {name}")

    files = {app.name: app.read_bytes()}
    for name in ("LICENSE", "LICENSE-DATA.md"):
        files[name] = (ROOT / name).read_bytes()
    for name in ("README.md", "SCIENCE.md", "read_experiment.py", "read_experiment.m", "check-export.py"):
        files[name] = (DOC / name).read_bytes()
    for name in ("offline.json", "science.json", "readers.json"):
        files["verification/" + name] = (PROOF / name).read_bytes()
    files["SHA256SUMS.txt"] = "".join(f"{digest(data)}  {key}\n" for key, data in files.items()).encode()

    target = OUT / f"EEG-Simulator-{version}-desktop.zip"
    partial = target.with_suffix(".part")
    with ZipFile(partial, "w") as archive:
        for name, data in files.items():
            archive.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
    with ZipFile(partial) as archive:
        if archive.namelist() != list(files) or any(archive.read(k) != v for k, v in files.items()):
            raise RuntimeError("Distribution verification failed.")
    partial.replace(target)
    print(f"Verified {target.name} ({target.stat().st_size} bytes)")


if __name__ == "__main__":
    assemble()
