"""Protocol checks with synthetic files. No access to reserve recordings."""
import hashlib
import io
import json

import pytest

from .reference import regional_reserve as reserve


def _fake_hash(value):
    return hashlib.sha256(value).hexdigest()


def test_roster_and_older_cohorts_do_not_overlap(monkeypatch):
    assert reserve.roster() == [f"SN{i:03d}" for i in range(36, 46)]
    assert len(set(reserve.filenames())) == 20
    monkeypatch.setattr(reserve.prior, "roster", lambda: ["SN036"])
    with pytest.raises(ValueError, match="roster"):
        reserve.roster()


def test_lock_guard_runs_before_access_or_analysis(tmp_path, monkeypatch):
    path = tmp_path / "model.json"
    monkeypatch.setattr(reserve, "MODEL", path)
    monkeypatch.setattr(reserve, "_verify_manifest", lambda: pytest.fail("Opened before freeze"))
    for model, stage in (("hmc-v4", "frozen"), ("regional-v5", "development")):
        path.write_text(json.dumps({"id": model, "stage": stage, "recipe": {"x": 1}}))
        with pytest.raises(ValueError, match="frozen regional-v5"):
            reserve.evaluate(path, reserve.digest(path))
    path.write_text(json.dumps({"id": "regional-v5", "stage": "frozen", "recipe": {"x": 1}}))
    for candidate, checksum in ((None, reserve.digest(path)), (path, None), (path, "a"*64)):
        with pytest.raises(ValueError, match="SHA-256"):
            reserve.evaluate(candidate, checksum)


def test_fetch_verifies_whole_roster_and_offline_rechecks_publisher(tmp_path, monkeypatch):
    files = {name: _fake_hash(name.encode()) for name in reserve.filenames()}
    text = "\n".join(f"{hexdigest}  recordings/{name}" for name, hexdigest in files.items())
    monkeypatch.setattr(reserve, "CACHE", tmp_path)
    monkeypatch.setattr(reserve, "urlopen", lambda *a, **kw: io.BytesIO(text.encode()))
    monkeypatch.setattr(reserve.prior, "urlopen", lambda url, **kw: io.BytesIO(url.split("/")[-1].encode()))
    with pytest.raises(ValueError, match="publisher checksums"):
        reserve.fetch()
    assert not list(tmp_path.iterdir())
    monkeypatch.setattr(reserve, "PUBLISHER_FILES_SHA256", _fake_hash(json.dumps(files, sort_keys=True).encode()))
    reserve.fetch()
    reserve._verify_manifest()
    file = reserve.filenames()[0]
    (tmp_path / file).write_bytes(b"modified")
    with pytest.raises(ValueError, match="Checksum mismatch"):
        reserve._verify_manifest()
    metadata = tmp_path / "manifest.json"
    contents = json.loads(metadata.read_text())
    contents["files"][file] = reserve.digest(tmp_path / file)
    metadata.write_text(json.dumps(contents))
    with pytest.raises(ValueError, match="publisher checksums"):
        reserve._verify_manifest()


def test_shared_measurement_keeps_excluded_participants_and_distinct_cache(tmp_path, monkeypatch):
    path = tmp_path / "model.json"
    path.write_text(json.dumps({"id": "regional-v5", "stage": "frozen", "recipe": {"x": 1}}))
    (tmp_path / "manifest.json").write_text("{}")
    monkeypatch.setattr(reserve, "CACHE", tmp_path)
    monkeypatch.setattr(reserve, "MODEL", path)
    monkeypatch.setattr(reserve, "_verify_manifest", lambda: None)

    def excluded(name, minimum, *, cache):
        assert cache == tmp_path and minimum == 20
        return {"subject": name, "qc": None, "all": None,
                "excluded": dict.fromkeys(("all", "qc"), "below minimum")}, {}

    monkeypatch.setattr(reserve.prior, "_subject", excluded)
    report = reserve.evaluate(path, reserve.digest(path))
    assert [row["subject"] for row in report["subjects"]] == reserve.roster()
    assert report["n_verified"] == 10
    for arm in ("all", "qc"):
        assert report[arm] == {"n_participants": 0, "n_epochs": 0, "summary": None, "spectral": None}
