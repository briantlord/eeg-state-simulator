"""Small offline packaging checks. Every build and evidence file is a fixture."""
import json
from zipfile import ZipFile

import pytest

from tools.build import release
from . import report
from .test_runner import _coverage_fixture, _report

PREFIX = "EEG-Simulator-4.5.6"


def save(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    if isinstance(value, dict):
        value = json.dumps(value).encode()
    path.write_bytes(value)
    return value


@pytest.fixture
def site(tmp_path):
    save(tmp_path / "package.json", {"version": "4.5.6"})
    for name in release.LICENSES:
        save(tmp_path / name, b"license")
    dist = tmp_path / "dist"
    save(dist / "index.html", b'<link href="./assets/index-abc.css"><script src="./assets/index-123.js"></script>')
    save(dist / "assets/index-abc.css", b"body{}")
    save(dist / "assets/index-123.js", b'version:"4.5.6";"signal-worker-xyz.js"')
    save(dist / "assets/signal-worker-xyz.js", b'version:"4.5.6"')
    save(dist / "assets/index-123.js.map", b"private")
    save(dist / "scratch.log", b"private")
    return tmp_path


def test_web_only_uses_allowlist_and_hashes_each_file(site):
    release.assemble(site, web_only=True)
    out = site / "prep/out/phase22"
    path = out / (PREFIX + "-web.zip")
    assert list(out.iterdir()) == [path]
    with ZipFile(path) as archive:
        files = {"index.html", "LICENSE", "LICENSE-DATA.md", "assets/index-abc.css",
                 "assets/index-123.js", "assets/signal-worker-xyz.js"}
        assert set(archive.namelist()) == files | {"release.json"}
        assert json.loads(archive.read("release.json")) == {
            "version": "4.5.6", "files": {k: release.digest(archive.read(k)) for k in files}}
    original = path.read_bytes()
    save(site / "dist/assets/index-other.js", b"stale")
    with pytest.raises(ValueError, match="exactly one"):
        release.assemble(site, web_only=True)
    assert path.read_bytes() == original


@pytest.fixture
def verified(site):
    out = site / "prep/out/phase22"
    proof = out / "verification"
    worker = (site / "dist/assets/signal-worker-xyz.js").read_bytes()
    app = out / (PREFIX + ".html")
    html = save(app, b"body{} data:text/javascript;base64," + release.b64encode(worker))
    offline = {"standalone": release.digest(html), "cases": []}
    readers = {"packages": []}
    for key in sorted(release.CASES):
        meta = {"app": "4.5.6", "generator": "fixture", "samples": 7680, "files": []}
        data = release.bundle({"manifest.json": json.dumps(meta).encode()})
        case = {"id": key, "verifiedReplay": True}
        for ext, field in [("zip", "zip"), ("json", "project"), ("set", "set"), ("edf", "edf")]:
            case[field] = release.digest(save(proof / f"{key}.{ext}", data if ext == "zip" else b"fixture"))
        offline["cases"].append(case)
        readers["packages"].append(dict(archive=key + ".zip", samples=7680, filesChecked=0,
                                        standaloneChecked=True, setExactFloat64=True,
                                        edfMaxMneErrorUv=0., edfMaxHalfStepUv=.001,
                                        benchmarkRowsChecked=2 if key == "score" else 0))
    save(proof / "offline.json", offline)
    save(proof / "science.json", {"schema": "eeg-simulator-science-v1", "app": "4.5.6", "generator": "fixture",
                                  "controls": {"faders": 168, "inserts": [0]*144, "referencing": [0]*90},
                                  "ica": {"rows": [0]*252, "allFits": {"n": 252}}})
    save(proof / "readers.json", readers)
    registry = save(site / "gen/registry.json", {"generator_version": "fixture"})
    gates = _report(_coverage_fixture(6))
    gates["registry_digest"] = release.digest(registry)[:16]
    report.write_report(site / "prep/out/report", gates)
    files = {app.name: html, **{k: (site / k).read_bytes() for k in release.LICENSES}}
    for name in ("README.md", "SCIENCE.md", "read_experiment.py", "read_experiment.m", "check-export.py"):
        files[name] = save(site / "docs/validation/release-v1" / name, b"fixture")
    files.update({"verification/" + name: (proof / name).read_bytes() for name in release.PROOFS})
    files["SHA256SUMS.txt"] = release.checksums(files)
    save(out / (PREFIX + "-desktop.zip"), release.bundle(files))
    return site


def test_release_matches_all_four_files_and_publishes_only_reports(verified):
    release.assemble(verified)
    out = verified / "prep/out/phase22"
    names = [PREFIX + suffix for suffix in (".html", "-desktop.zip", "-web.zip", "-validation.zip")]
    assert (out / "SHA256SUMS.txt").read_bytes() == release.checksums({k: (out / k).read_bytes() for k in names})
    with ZipFile(out / names[-1]) as archive:
        assert set(archive.namelist()) == {"report.json", "report.txt", *release.PROOFS}


@pytest.mark.parametrize("bad", ["report/report.txt", "phase22/verification/score.set",
                                 "phase22/verification/readers.json", "phase22/" + PREFIX + ".html"])
def test_rejects_mix_of_unrelated_evidence(verified, bad):
    save(verified / "prep/out" / bad, b'{}')
    with pytest.raises(ValueError):
        release.assemble(verified)
    assert not (verified / "prep/out/phase22/SHA256SUMS.txt").exists()


def test_gate_must_be_unique_in_verification_window(verified):
    out = verified / "prep/out"
    save(out / "report/runs/job-other/report.json", b"{}")
    desktop = out / "phase22" / (PREFIX + "-desktop.zip")
    desktop.touch()
    with pytest.raises(ValueError, match="unique gate"):
        release.assemble(verified)


@pytest.mark.parametrize("issue", ["mismatched seed", "private path"])
def test_rejects_bad_gate_content_even_when_both_reports_match(verified, issue):
    out = verified / "prep/out"
    folder = out / "report"
    data = json.loads((folder / "report.json").read_bytes())
    if issue == "mismatched seed":
        values = data["gates"][0]["metric"]["per_seed"]
        values["999"] = values.pop("1000")
        message = "Invalid result"
    else:
        data["gates"][0]["detail"] = "file://local"
        message = "private content"
    for dest in (folder, folder / "runs" / data["job_id"]):
        save(dest / "report.json", data)
        save(dest / "report.txt", (report.human_summary(data) + "\n").encode())
    (out / "phase22" / (PREFIX + "-desktop.zip")).touch()
    with pytest.raises(ValueError, match=message):
        release.assemble(verified)
