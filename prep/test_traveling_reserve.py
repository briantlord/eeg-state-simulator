"""Offline tests of the Phase 5 HMC cohort. No real reserve data are opened."""
import hashlib
import io
import json

import pytest

from .reference import traveling_reserve as reserve


def test_roster_excludes_previous_cohorts(monkeypatch):
    assert reserve.roster() == [f"SN{i:03d}" for i in range(46, 56)]
    assert len(set(reserve.filenames())) == 20
    assert reserve.CACHE not in {reserve.prior.CACHE, reserve.regional.CACHE}
    monkeypatch.setattr(reserve.regional, "roster", lambda: ["SN046"])
    with pytest.raises(ValueError, match="roster"):
        reserve.roster()


def test_model_lock_precedes_data_access(tmp_path, monkeypatch):
    path = tmp_path / "model.json"
    monkeypatch.setattr(reserve, "MODEL", path)
    monkeypatch.setattr(reserve, "_verify_manifest", lambda: pytest.fail("Opened data before freeze"))
    for model, stage in (("regional-v5", "frozen"), ("traveling-v6", "development")):
        path.write_text(json.dumps({"id": model, "stage": stage, "recipe": {"x": 1}}))
        with pytest.raises(ValueError, match="frozen traveling-v6"):
            reserve.evaluate(path, reserve.digest(path))
    path.write_text(json.dumps({"id": "traveling-v6", "stage": "frozen", "recipe": {"x": 1}}))
    for candidate, checksum in ((None, reserve.digest(path)), (path, None), (path, "b"*64)):
        with pytest.raises(ValueError, match="SHA-256"):
            reserve.evaluate(candidate, checksum)


def test_verify_pinned_source_roster_and_manifest(tmp_path, monkeypatch):
    def sha(value):
        return hashlib.sha256(value.encode()).hexdigest()

    files = {name: sha(name) for name in reserve.filenames()}
    listing = "\n".join(f"{checksum}  recordings/{name}" for name, checksum in files.items())
    monkeypatch.setattr(reserve, "CACHE", tmp_path)
    monkeypatch.setattr(reserve, "urlopen", lambda *a, **kw: io.BytesIO(listing.encode()))
    monkeypatch.setattr(reserve.prior, "urlopen", lambda url, **kw: io.BytesIO(url.split("/")[-1].encode()))
    with pytest.raises(ValueError, match="publisher checksums"):
        reserve.fetch()
    assert not list(tmp_path.iterdir())
    monkeypatch.setattr(reserve, "PUBLISHER_FILES_SHA256", sha(json.dumps(files, sort_keys=True)))
    reserve.fetch()
    reserve._verify_manifest()
    metadata = tmp_path / "manifest.json"
    contents = json.loads(metadata.read_text())
    for k in ("source", "plan_sha256"):
        metadata.write_text(json.dumps({**contents, k: "changed"}))
        with pytest.raises(ValueError, match="source or protocol"):
            reserve._verify_manifest()
    metadata.write_text(json.dumps(contents))
    name = reserve.filenames()[-1]
    (tmp_path / name).write_bytes(b"changed")
    with pytest.raises(ValueError, match="Checksum mismatch"):
        reserve._verify_manifest()
    contents["files"][name] = reserve.digest(tmp_path / name)
    metadata.write_text(json.dumps(contents))
    with pytest.raises(ValueError, match="publisher checksums"):
        reserve._verify_manifest()


def test_evaluation_keeps_exclusions_and_rechecks_lock(tmp_path, monkeypatch):
    path = tmp_path / "model.json"
    path.write_text(json.dumps({"id": "traveling-v6", "stage": "frozen", "recipe": {"x": 1}}))
    (tmp_path / "manifest.json").write_text("{}")
    monkeypatch.setattr(reserve, "CACHE", tmp_path)
    monkeypatch.setattr(reserve, "MODEL", path)
    monkeypatch.setattr(reserve, "_verify_manifest", lambda: None)

    def excluded(name, minimum, *, cache):
        assert cache == tmp_path and minimum == 20
        return {"subject": name, "all": None, "qc": None,
                "excluded": dict.fromkeys(("all", "qc"), "below minimum")}, {}

    monkeypatch.setattr(reserve.prior, "_subject", excluded)
    report = reserve.evaluate(path, reserve.digest(path))
    assert [row["subject"] for row in report["subjects"]] == reserve.roster()
    assert report["n_verified"] == 10
    for arm in ("all", "qc"):
        assert report[arm] == {"n_participants": 0, "n_epochs": 0, "summary": None, "spectral": None}

    def changed(*args):
        path.write_text("{}")
        return report

    monkeypatch.setattr(reserve.prior, "_measure_cohort", changed)
    with pytest.raises(ValueError, match="SHA-256"):
        reserve.evaluate(path, reserve.digest(path))
