"""Package the verified website and validation records for a release.

Run python tools/build/release.py in the same workspace after npm run verify.
Use --web-only after a production build for local staging without release proof.
"""
import argparse
from base64 import b64encode
from datetime import datetime
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import re
import sys
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[2]
if __name__ == "__main__":
    sys.path.insert(0, str(ROOT))

PROOFS = ("offline.json", "science.json", "readers.json")
CASES = {"score", "blink", "spindle", "control"}
LICENSES = ("LICENSE", "LICENSE-DATA.md")


def require(ok, message):
    if not ok:
        raise ValueError(message)


def digest(data):
    return sha256(data).hexdigest()


def read(path):
    require(path.is_file() and not path.is_symlink(), f"Missing or linked input: {path.name}")
    data = path.read_bytes()
    require(data, f"Empty input: {path.name}")
    return data


def checksums(files):
    return "".join(f"{digest(data)}  {name}\n" for name, data in files.items()).encode()


def bundle(files):
    """Use fixed entry timestamps and no local paths or filesystem metadata."""
    result = BytesIO()
    with ZipFile(result, "w") as archive:
        for name, data in files.items():
            entry = ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, data, compress_type=ZIP_DEFLATED)
    return result.getvalue()


def web_files(root, version):
    dist = root / "dist"
    assets = dist / "assets"
    require(not dist.is_symlink() and not assets.is_symlink(), "Linked build directory")
    page = read(dist / "index.html")
    files = {"index.html": page}
    for pattern in ("index-*.css", "index-*.js", "signal-worker-*.js"):
        paths = list(assets.glob(pattern))
        require(len(paths) == 1, f"Expected exactly one asset matching {pattern}")
        path = paths[0]
        name = path.name
        require(re.fullmatch(r"[a-zA-Z0-9_-]+[.](js|css)", name), "Unexpected asset name")
        files[f"assets/{name}"] = content = read(path)
        if name.startswith("index-"):
            require(f'"./assets/{name}"'.encode() in page, f"Stale index reference for {name}")
            if name.endswith(".js"):
                main = content
        else:
            require(name.encode() in main, "Worker and application do not match")
        if name.endswith(".js"):
            require(re.search(rb"version:[`'\"]" + re.escape(version.encode()) + rb"[`'\"]", content),
                    f"Wrong application version in {name}")
    for name in LICENSES:
        files[name] = read(root / name)
    manifest = {"version": version, "files": {k: digest(v) for k, v in files.items()}}
    files["release.json"] = (json.dumps(manifest, indent=2) + "\n").encode()
    return files


def gate_files(root, generator, readers, desktop):
    """Bind the convenience copies to the unique archived job run after the readers."""
    from prep.gates import GATE_LEDGER, LEDGER_ORDER
    from prep.report import _expected_seeds, human_summary

    reports = root / "prep/out/report"
    names = ("report.json", "report.txt")
    require(not (reports / ".publishing").exists(), "Gate publication in progress")
    files = {name: read(reports / name) for name in names}
    job = json.loads(files["report.json"])
    job_id = job["job_id"]
    require(re.fullmatch("job-[a-z0-9_]+", job_id), "Invalid gate job ID")
    # The runner never overwrites a foreign convenience copy. Reject ambiguous
    # or stale reports instead of picking a successful one out of the history.
    start, end = readers.stat().st_mtime_ns, desktop.stat().st_mtime_ns
    runs = reports / "runs"
    candidates = [p for p in runs.glob("job-*/report.json")
                  if start <= p.stat().st_mtime_ns <= end]
    archive = runs / job_id
    require(candidates == [archive / "report.json"] and not runs.is_symlink() and not archive.is_symlink(),
            "Cannot identify a unique gate run for this desktop verification")
    for name in names:
        require(read(archive / name) == files[name], f"Latest and archived {name} differ")
    created = datetime.fromisoformat(job["created"])
    require(created.tzinfo and start // 10**9 <= created.timestamp() <= end // 10**9,
            "Gate run timestamp does not match the release")
    require(job["schema"] == 3 and job["runtime_tier"] == "all" and job["verdict"] == "PASS"
            and job["generator_version"] == generator
            and job["registry_digest"] == digest(read(root / "gen/registry.json"))[:16],
            "Incomplete or mismatched scientific gate run")
    coverage = job["coverage"]
    labels = [label for gid in LEDGER_ORDER for label in (gid, gid + "~null")]
    require(coverage["strict_ledger"] is True and coverage["release_eligible"] is True
            and coverage["requested_seed_count"] == 6
            and coverage["requested_ids"] == list(LEDGER_ORDER)
            and coverage["executed_arms"] == coverage["expected_arms"] == labels
            and coverage["executed_arm_count"] == coverage["expected_arm_count"] == len(labels)
            and [gate["label"] for gate in job["gates"]] == labels,
            "Expected the complete six-seed gate ledger with matched nulls")
    for gate in job["gates"]:
        gid, _, null = gate["label"].partition("~")
        failable = bool(null) or GATE_LEDGER[gid].failable
        expected = {str(seed) for seed in _expected_seeds(gid, null or "positive", 6)}
        metric = gate["metric"] or {}
        observed = set(metric.get("per_seed", metric.get("y_per_seed", {})))
        require(gate["id"] == gid and gate["arm"] == (null or "positive")
                and gate["failable"] is failable and gate["status"] == ("PASS" if failable else "RECORD")
                and gate["seeds_match"] is True and observed == expected
                and gate["actual_seed_count"] == gate["expected_seed_count"] == len(expected),
                f"Invalid result for {gid}")
    require(files["report.txt"].decode().replace("\r\n", "\n") == human_summary(job) + "\n",
            "Gate text and JSON summaries disagree")
    return files


def validation_files(root, version, site, app, desktop):
    proof = app.parent / "verification"
    html, package = read(app), read(desktop)
    files = {name: read(proof / name) for name in PROOFS}
    times = [p.stat().st_mtime_ns for p in
             (root / "dist/index.html", app, *(proof / name for name in PROOFS), desktop)]
    require(times == sorted(times), "Stale or out-of-order verification outputs. Run npm run verify.")
    worker = next(v for k, v in site.items() if k.startswith("assets/signal-worker-"))
    worker = worker.split(b"\n//# sourceMappingURL=")[0]
    stylesheet = next(v for k, v in site.items() if k.endswith(".css"))
    require(b"data:text/javascript;base64," + b64encode(worker) in html and stylesheet in html,
            "Web worker or CSS differs from the verified standalone build")

    offline, science, readers = (json.loads(files[name]) for name in PROOFS)
    generator = json.loads(read(root / "gen/registry.json"))["generator_version"]
    require(offline["standalone"] == digest(html), "Offline verification does not match the HTML")
    require(science["schema"] == "eeg-simulator-science-v1" and science["app"] == version
            and science["generator"] == generator and science["controls"]["faders"] == 168
            and len(science["controls"]["inserts"]) == 144 and len(science["controls"]["referencing"]) == 90
            and len(science["ica"]["rows"]) == science["ica"]["allFits"]["n"] == 252,
            "Incomplete or stale scientific controls")
    require(len(offline["cases"]) == len(readers["packages"]) == len(CASES)
            and {case["id"] for case in offline["cases"]} == CASES
            and {p["archive"] for p in readers["packages"]} == {case + ".zip" for case in CASES},
            "Missing offline experiment or independent reader check")
    for case in offline["cases"]:
        name = case["id"] + ".zip"
        result = next(r for r in readers["packages"] if r["archive"] == name)
        require(case["verifiedReplay"] is True and result["standaloneChecked"] is True
                and result["setExactFloat64"] is True and 0 <= result["edfMaxMneErrorUv"] <= result["edfMaxHalfStepUv"]
                and result["benchmarkRowsChecked"] == (2 if case["id"] == "score" else 0),
                f"Failed experiment verification for {name}")
        for field, ext in (("zip", "zip"), ("project", "json"), ("edf", "edf"), ("set", "set")):
            require(digest(read(proof / (case["id"] + "." + ext))) == case[field],
                    f"Changed experiment download: {case['id']}.{ext}")
        with ZipFile(proof / name) as archive:
            meta = json.loads(archive.read("manifest.json"))
            require(meta["app"] == version and meta["generator"] == generator
                    and meta["samples"] == result["samples"]
                    and len(meta["files"]) == result["filesChecked"],
                    f"Reader and experiment metadata differ for {name}")

    # The desktop distribution is the last verify step. Match its exact
    # payload, including the independently generated evidence and checksums.
    expected = {app.name: html, **{name: site[name] for name in LICENSES}}
    for name in ("README.md", "SCIENCE.md", "read_experiment.py", "read_experiment.m", "check-export.py"):
        expected[name] = read(root / "docs/validation/release-v1" / name)
    expected.update({"verification/" + name: data for name, data in files.items()})
    expected["SHA256SUMS.txt"] = checksums(expected)
    with ZipFile(BytesIO(package)) as archive:
        require(archive.namelist() == list(expected) and all(archive.read(k) == v for k, v in expected.items()),
                "Desktop ZIP does not match the verified HTML, readers, guides or evidence")

    files.update(gate_files(root, generator, proof / "readers.json", desktop))
    for name, data in files.items():
        # Reject identifying paths or credentials instead of quietly altering evidence.
        require(not re.search(rb"[a-z]:[\\/]|/(?:home|users|tmp|private|var)/|file://|"
                              rb"[\w.+-]+@[\w.-]+\.[a-z]+|-----BEGIN [^\n]*PRIVATE KEY-----|"
                              rb"\b(?:gh[pousr]_|github_pat_|sk-|glpat-|xox[baprs]-)[\w-]{20,}", data, re.I),
                f"Review potentially private content in {name}")
    return {app.name: html, desktop.name: package}, files


def assemble(root=ROOT, *, web_only=False):
    version = json.loads(read(root / "package.json"))["version"]
    require(re.fullmatch(r"\d+\.\d+\.\d+", version), "Invalid release version")
    prefix = f"EEG-Simulator-{version}"
    out = root / "prep/out/phase22"
    site = web_files(root, version)
    outputs = {prefix + "-web.zip": bundle(site)}
    if not web_only:
        existing, files = validation_files(root, version, site, out / (prefix + ".html"),
                                            out / (prefix + "-desktop.zip"))
        outputs[prefix + "-validation.zip"] = bundle(files)
        outputs["SHA256SUMS.txt"] = checksums({**existing, **outputs})

    out.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(dir=out) as staging:
        for name, data in outputs.items():
            path = Path(staging) / name
            path.write_bytes(data)
            require(read(path) == data, f"Write verification failed for {name}")
        for name in outputs:
            (Path(staging) / name).replace(out / name)
            print(f"Wrote {name}")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--web-only", action="store_true", help="Only package dist for staging")
    assemble(web_only=parser.parse_args().web_only)
