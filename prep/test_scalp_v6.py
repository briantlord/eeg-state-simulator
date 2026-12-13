"""No EEG downloads or optional HDF5 dependencies in the offline tests."""
from copy import deepcopy
import json
from zipfile import ZipFile

import numpy as np
import pytest

from .reference import scalp_v6 as bench


def test_preflight_excludes_all_previous_nights_and_preserves_midpoint_grid():
    bench._check_roster(bench.PLAN)
    prior = {f"EPCTL{k:02d}" for k in range(1, 15)}
    assert not prior.intersection(bench.SUBJECTS)
    assert [r["eligibleN3"] for r in bench.PLAN["recordings"]] == [134, 158, 97, 133, 146, 192]
    for key, value in (("subject", "EPCTL12"), ("score", "../bad.txt"),
                       ("mask", "Artifact matrix/EPCTL01_artndxn.mat"),
                       ("starts_s", [0]*10), ("eligibleN3", 9)):
        bad = deepcopy(bench.PLAN)
        bad["recordings"][0][key] = value
        with pytest.raises(ValueError):
            bench._check_roster(bad)


def _model(tmp_path, monkeypatch, stage="frozen"):
    model = tmp_path / "traveling_model_v6.json"
    monkeypatch.setattr(bench, "MODEL", model)
    model.write_text(json.dumps({"id": "traveling-v6", "stage": stage, "recipe": {"gain": 1}}))
    return bench.digest(model)


def test_both_paths_require_the_frozen_model_before_opening_recordings(tmp_path, monkeypatch):
    lock = _model(tmp_path, monkeypatch, "development")
    for op in (bench.prepare, bench.load_prepared):
        with pytest.raises(ValueError, match="digest"):
            op(tmp_path, "0" * 64)
        with pytest.raises(ValueError, match="frozen"):
            op(tmp_path, lock)
    assert not (tmp_path / "prepared").exists()


@pytest.fixture
def fake_cache(tmp_path, monkeypatch):
    lock = _model(tmp_path, monkeypatch)
    # Small surrogate arrays exercise complete roster, provenance and digest checks.
    monkeypatch.setattr(bench, "SHAPE", (10, 19, 32))
    mask = tmp_path / bench.ARTIFACT.name
    with ZipFile(mask, "w") as z:
        z.writestr("stub", b"metadata")
    verify = bench.verify

    def verify_stub(path, size, checksum):
        if path != mask:
            verify(path, size, checksum)

    monkeypatch.setattr(bench, "verify", verify_stub)

    def example(cache, masks, row):
        x = np.random.default_rng(row["durationS"]).normal(size=bench.SHAPE)
        return x - x.mean(axis=1, keepdims=True)

    monkeypatch.setattr(bench, "_epochs", example)
    return tmp_path, lock


def test_cache_requires_exact_provenance_and_monitors_array_bytes(fake_cache):
    cache, lock = fake_cache
    report = bench.prepare(cache, lock)
    assert bench.prepare(cache, lock, workers=2) == report
    loaded = bench.load_prepared(cache, lock)
    assert tuple(loaded) == bench.SUBJECTS
    assert all(v.shape == bench.SHAPE for v in loaded.values())
    assert report["identity"]["leads"] == list(bench.rh.sm.SCALP)
    path = cache / "prepared/manifest.json"
    original = path.read_bytes()
    for changes in ({"records": report["records"][::-1]}, {"model_sha256": "f"*64},
                    {"units": "V"}, {"records": report["records"][:-1]}):
        path.write_text(json.dumps({**report, **changes}))
        with pytest.raises(ValueError):
            bench.load_prepared(cache, lock)
    path.write_bytes(original)
    damaged = cache / "prepared/EPCTL21.npy"
    damaged.write_bytes(b"different recording")
    with pytest.raises(ValueError, match="changed"):
        bench.load_prepared(cache, lock)
    with pytest.raises(ValueError, match="size"):
        bench.prepare(cache, lock)
    assert damaged.read_bytes() == b"different recording"


def test_invalid_preparation_cannot_publish_complete_manifest(fake_cache, monkeypatch):
    cache, lock = fake_cache
    monkeypatch.setattr(bench, "_epochs", lambda *args: np.ones(bench.SHAPE))
    with pytest.raises(ValueError, match="Invalid prepared"):
        bench.prepare(cache, lock)
    assert not (cache / "prepared/manifest.json").exists()
    for data in (np.zeros(bench.SHAPE), np.full(bench.SHAPE, np.nan),
                 np.full(bench.SHAPE, 0, dtype=np.float32), np.zeros((2, 19, 32))):
        with pytest.raises(ValueError, match="Invalid prepared"):
            bench._check_array(data)
