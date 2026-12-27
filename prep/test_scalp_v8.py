"""Offline controls for the Phase 7 ANPHY-Sleep confirmation panel."""
from copy import deepcopy
from hashlib import sha256
from io import BytesIO
import json
from types import SimpleNamespace
from zipfile import ZipFile

import numpy as np
import pytest

from .reference import scalp_v8 as bench


def test_preflight_is_disjoint_and_pins_every_source_and_onset():
    bench._check_roster(bench.PLAN)
    assert bench.SUBJECTS == ("EPCTL27", "EPCTL28", "EPCTL29")
    assert list(bench.PLAN["excluded"]) == []
    from .reference import scalp_v7
    assert set(bench.SUBJECTS).isdisjoint(scalp_v7.SUBJECTS)
    assert not set(bench.SUBJECTS).intersection(bench.prior.SUBJECTS)
    assert all(len(bytes.fromhex(h)) == 32 for h in (r["archive_sha256"] for r in bench.PLAN["recordings"]))
    assert [r["eligibleN3"] for r in bench.PLAN["recordings"]] == [136, 109, 176]
    for key, value in (("subject", "EPCTL21"), ("score", "../bad.txt"),
                       ("archive_sha256", "f"*64), ("starts_s", [0]*10), ("eligibleN3", 9)):
        bad = deepcopy(bench.PLAN)
        bad["recordings"][0][key] = value
        with pytest.raises(ValueError, match="roster"):
            bench._check_roster(bad)


def test_original_zip_and_extracted_members_are_both_checked(tmp_path):
    row = bench.PLAN["recordings"][0].copy()
    archive = tmp_path / row["archive"]
    with ZipFile(archive, "w") as z:
        z.writestr(row["score"], b"N3 0 30")
        z.writestr(row["edf"], b"mock")
    row.update(archive_bytes=archive.stat().st_size, archive_sha256=sha256(archive.read_bytes()).hexdigest(),
               edf_bytes=4, score_sha256=sha256(b"N3 0 30").hexdigest())
    assert bench._files(tmp_path, row, verify_only=False) == (row["subject"], sha256(b"mock").hexdigest())
    bench._files(tmp_path, row, verify_only=True)
    (tmp_path / row["edf"]).write_bytes(b"edit")
    with pytest.raises(ValueError, match="SHA-256"):
        bench._files(tmp_path, row, verify_only=False)
    assert (tmp_path / row["edf"]).read_bytes() == b"edit"
    archive.write_bytes(b"broken")
    with pytest.raises(ValueError, match="size"):
        bench._files(tmp_path, row, verify_only=True)


def _model(tmp_path, monkeypatch, **updates):
    model = tmp_path / "individual_model_v8.json"
    monkeypatch.setattr(bench, "MODEL", model)
    monkeypatch.setattr(bench, "OUT", tmp_path / "output/scalp.json")
    recipe = {"id": "individual-v8", "stage": "frozen", "recipe": {"gain": 1}, **updates}
    model.write_text(json.dumps(recipe))
    return sha256(model.read_bytes()).hexdigest()


def test_model_gate_precedes_data_access(tmp_path, monkeypatch):
    monkeypatch.setattr(bench, "fetch", lambda *a, **kw: pytest.fail("Accessed cache before lock"))
    for change in ({"stage": "development"}, {"id": "traveling-v6"}, {"recipe": {}}):
        digest = _model(tmp_path, monkeypatch, **change)
        with pytest.raises(ValueError, match="frozen"):
            bench.measure(tmp_path, digest)
    _model(tmp_path, monkeypatch)
    with pytest.raises(ValueError, match="digest"):
        bench.measure(tmp_path, "0" * 64)
    assert not bench.OUT.exists()


def test_preflight_mismatch_prevents_voltage_access(tmp_path, monkeypatch):
    row = bench.PLAN["recordings"][0].copy()
    fixed = b" " * 252 + b"   1"
    fields = b"EDF Annotations " + b" " * 200 + b"       1" + b" " * 32
    path = tmp_path / row["edf"]
    path.parent.mkdir()
    path.write_bytes(fixed + fields)
    row["edfHeaderSha256"] = sha256(path.read_bytes()).hexdigest()
    with ZipFile(tmp_path / bench.ARTIFACT.name, "w"):
        pass

    monkeypatch.setattr(bench.rh.pilot, "_ContinuousEDF", lambda p: SimpleNamespace(seconds=row["durationS"]))
    monkeypatch.setattr(bench.rh, "_screen", lambda *a: (np.array(row["starts_s"]) + 30, bench.prior._counts(row)))
    monkeypatch.setattr(bench.rh, "_window", lambda *a: pytest.fail("Read voltage before verifying selection"))
    with pytest.raises(ValueError, match="selection"):
        bench._epochs(tmp_path, row)


def test_only_derived_panel_is_published_after_final_lock(tmp_path, monkeypatch):
    digest = _model(tmp_path, monkeypatch)
    verified = []

    def checked(cache, workers, *, verify_only):
        assert verify_only
        verified.append(cache)
        return dict.fromkeys(bench.SUBJECTS, "a" * 64)

    monkeypatch.setattr(bench, "fetch", checked)
    x = np.random.default_rng(7).normal(size=(10, 19, 32))
    x -= x.mean(axis=1, keepdims=True)
    monkeypatch.setattr(bench.prior, "SHAPE", x.shape)
    monkeypatch.setattr(bench, "_epochs", lambda *a: x)
    monkeypatch.setattr(bench.probe, "measure", lambda data: {"test": len(data)})
    monkeypatch.setattr(bench.timing, "measure", lambda data: {"timing": len(data)})
    monkeypatch.setattr(bench.rh, "_unit", lambda data: {"spatial": len(data)})
    report = bench.measure(tmp_path, digest, workers=2)
    assert verified == [tmp_path]
    payload = BytesIO()
    np.save(payload, x, allow_pickle=False)
    checksum = sha256(payload.getvalue()).hexdigest()
    assert report["records"] == [
        {**bench._record(row, checksum, "a" * 64), "timing": {"timing": 10}, "spatial": {"spatial": 10},
         "propagation": {"test": 10}}
        for row in bench.PLAN["recordings"]
    ]
    assert report["frozen_model_sha256"] == digest
    assert report["source_plan_sha256"] == bench.PLAN_SHA256
    assert report == json.loads(bench.OUT.read_bytes())
    assert not list(tmp_path.rglob("*.npy"))

    def changed(*args):
        bench.MODEL.write_text("{}")
        return x

    monkeypatch.setattr(bench, "_epochs", changed)
    monkeypatch.setattr(bench, "OUT", tmp_path / "invalid.json")
    with pytest.raises(ValueError, match="digest"):
        bench.measure(tmp_path, digest)
    assert not bench.OUT.exists()
