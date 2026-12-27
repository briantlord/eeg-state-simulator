"""Offline tests of the Phase 7 HMC cohort. No real reserve data are opened."""
import hashlib
import io
import json

import pytest

from .reference import individual_reserve as reserve


@pytest.mark.parametrize("previous", [reserve.prior, reserve.regional, reserve.traveling, reserve.adaptive])
def test_roster_excludes_previous_cohorts(previous, monkeypatch):
    assert reserve.roster() == [f"SN{i:03d}" for i in range(67, 77)]
    assert len(set(reserve.filenames())) == 20
    assert reserve.CACHE != previous.CACHE
    monkeypatch.setattr(previous, "roster", lambda: ["SN067"])
    with pytest.raises(ValueError, match="roster"):
        reserve.roster()


def test_model_lock_precedes_data_access(tmp_path, monkeypatch):
    path = tmp_path / "model.json"
    monkeypatch.setattr(reserve, "MODEL", path)
    monkeypatch.setattr(reserve, "_verify_manifest", lambda: pytest.fail("Opened data before freeze"))
    for model, stage, recipe in (("adaptive-v7", "frozen", {"x": 1}),
                                 ("individual-v8", "development", {"x": 1}),
                                 ("individual-v8", "frozen", {})):
        path.write_text(json.dumps({"id": model, "stage": stage, "recipe": recipe}))
        with pytest.raises(ValueError, match="frozen individual-v8"):
            reserve.evaluate(path, reserve.digest(path))
    path.write_text(json.dumps({"id": "individual-v8", "stage": "frozen", "recipe": {"x": 1}}))
    other = tmp_path / "other.json"
    other.write_bytes(path.read_bytes())
    for candidate, checksum in ((None, reserve.digest(path)), (path, None), (path, "b" * 64),
                                (other, reserve.digest(other))):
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
    # Skip unrelated older and newer pairs, but reject a missing selected file.
    extra = listing.replace("SN067", "SN077").replace("SN068", "SN066")
    extra = "\n".join(line for line in extra.splitlines() if "SN066" in line or "SN077" in line)
    assert reserve._publisher_hashes(listing + "\n" + extra) == files
    with pytest.raises(ValueError, match="recording pairs"):
        reserve._publisher_hashes(listing.replace("SN076.edf", "SN077.edf") + "\n" + extra)
    with pytest.raises(ValueError, match="duplicate"):
        reserve._publisher_hashes(listing + "\n" + listing.splitlines()[0])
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
    path.write_text(json.dumps({"id": "individual-v8", "stage": "frozen", "recipe": {"x": 1}}))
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
    assert report["protocol_sha256"] == reserve.digest(reserve.PLAN_PATH)
    assert report["frozen_model_sha256"] == reserve.digest(path)
    assert report["manifest_sha256"] == reserve.digest(tmp_path / "manifest.json")
    for arm in ("all", "qc"):
        assert report[arm] == {"n_participants": 0, "n_epochs": 0, "summary": None, "spectral": None}

    def changed_manifest(*args):
        (tmp_path / "manifest.json").write_text('{"modified": true}')
        return report

    monkeypatch.setattr(reserve.prior, "_measure_cohort", changed_manifest)
    with pytest.raises(ValueError, match="manifest changed"):
        reserve.evaluate(path, reserve.digest(path))

    def changed_model(*args):
        path.write_text("{}")
        return report

    monkeypatch.setattr(reserve.prior, "_measure_cohort", changed_model)
    with pytest.raises(ValueError, match="SHA-256"):
        reserve.evaluate(path, reserve.digest(path))


def test_missing_and_duplicate_roster_entries_fail(monkeypatch):
    frozen = reserve.roster()
    for changed in (frozen[:-1], frozen + frozen[-1:], frozen[::-1]):
        monkeypatch.setitem(reserve.PLAN, "subjects", changed)
        with pytest.raises(ValueError, match="roster"):
            reserve.roster()
