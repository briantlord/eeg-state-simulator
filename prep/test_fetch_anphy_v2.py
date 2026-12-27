"""Offline tests for the second ANPHY-Sleep split and narrow ZIP extraction."""
from copy import deepcopy
from hashlib import sha256
import sys
from zipfile import ZipFile

import pytest

from .reference import fetch_anphy_v2 as source


def test_anphy_split_excludes_pilot_and_incompatible_metadata():
    assert source.PLAN["development"] == ["EPCTL04", "EPCTL07", "EPCTL09"]
    assert source.PLAN["confirmation"] == ["EPCTL12", "EPCTL13", "EPCTL14"]
    assert set(source.PLAN["excluded"]) | set(source.ARCHIVES) == {f"EPCTL{i:02d}" for i in range(4, 15)}
    assert sum(s.size for s in source.ARCHIVES.values()) == 17_183_111_055
    assert sum(s.edf_bytes for s in source.ARCHIVES.values()) == 28_860_843_900


def test_roster_mismatch_and_paths_rejected():
    plan = deepcopy(source.PLAN)
    plan["confirmation"][0] = plan["development"][0]
    with pytest.raises(ValueError, match="cohort"):
        source._archives(plan, source.EDF_SHA256)
    plan = deepcopy(source.PLAN)
    plan["recordings"][0]["edf"] = "../signal.edf"
    with pytest.raises(ValueError, match="metadata"):
        source._archives(plan, source.EDF_SHA256)


def _fixture(root, monkeypatch, *, wrong_digest=False):
    name = "EPCTL04"
    payload = b"test EDF bytes"
    scores = b"N3 0 30\n"
    path = root / (name + ".zip")
    with ZipFile(path, "w") as z:
        z.writestr(f"{name}/{name}.edf", payload)
        z.writestr(f"{name}/{name}.txt", scores)
        z.writestr("discarded.txt", "never extracted")
    entry = source.Archive(path.name, "v3asr", path.stat().st_size, source.digest(path),
                           name+".edf", len(payload), "0"*64 if wrong_digest else sha256(payload).hexdigest(),
                           name+".txt", sha256(scores).hexdigest())
    monkeypatch.setitem(source.ARCHIVES, name, entry)
    return name, payload, scores


def test_exact_offline_members_verify_only_and_no_replacement(tmp_path, monkeypatch):
    name, payload, scores = _fixture(tmp_path, monkeypatch)
    source.extract(tmp_path, name, False)
    signal = tmp_path / name / (name+".edf")
    assert signal.read_bytes() == payload
    assert (tmp_path / name / (name+".txt")).read_bytes() == scores
    assert not (tmp_path / "discarded.txt").exists()
    source.extract(tmp_path, name, True)
    signal.write_bytes(payload[::-1])
    for mode in (False, True):
        with pytest.raises(ValueError, match="SHA-256"):
            source.extract(tmp_path, name, mode)
    assert signal.read_bytes() == payload[::-1]


def test_bad_edf_digest_cannot_publish_or_leave_partial(tmp_path, monkeypatch):
    name, _, _ = _fixture(tmp_path, monkeypatch, wrong_digest=True)
    with pytest.raises(ValueError, match="SHA-256"):
        source.extract(tmp_path, name, False)
    assert not list(tmp_path.rglob("*.part"))
    assert not list(tmp_path.rglob("*.edf"))


def test_verify_only_never_creates_cache(tmp_path):
    cache = tmp_path / "missing"
    with pytest.raises(ValueError, match="Missing"):
        source.extract(cache, "EPCTL04", True)
    assert not cache.exists()


def test_default_download_is_development_only(tmp_path, monkeypatch):
    called = []
    monkeypatch.setattr(sys, "argv", ["fetch_anphy_v2", "--cache", str(tmp_path)])
    monkeypatch.setattr(source, "acquire", lambda *args: None)
    monkeypatch.setattr(source, "extract", lambda root, name, verify_only: called.append(name))
    source.main()
    assert called == source.PLAN["development"]
