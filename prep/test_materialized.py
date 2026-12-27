"""The offline reader shares validation with Run and retains one immutable signal."""
from __future__ import annotations

from collections import Counter
import hashlib
import json
from pathlib import Path
import shutil
import subprocess

import numpy as np
import pytest

from . import epochio
from .epochio import EpochIOError, Recording, Run, generate, iter_batch, load_recording, load_run


@pytest.fixture(scope="module")
def source(tmp_path_factory):
    return generate(tmp_path_factory.mktemp("snapshot"), seed=4242, state="n2", epochs=2, csv=True)


def _track_reads(monkeypatch, root):
    reads = Counter()
    read_bytes = Path.read_bytes

    def track(path):
        if root in path.parents:
            reads[path.relative_to(root).as_posix()] += 1
        return read_bytes(path)

    monkeypatch.setattr(Path, "read_bytes", track)
    return reads


def test_snapshot_reads_each_file_once_and_reuses_both_hashes(source, monkeypatch):
    assert isinstance(source, Run)
    expected, channels = source.concatenated()
    expected_epochs = list(source.epochs())
    legacy = source.digest()
    physiology = source.physiology
    reads = _track_reads(monkeypatch, source.path)
    identity = epochio.signal_identity
    supplied = []

    def track_identity(*args, **kwargs):
        supplied.append(kwargs.get("epoch_sha256"))
        return identity(*args, **kwargs)

    monkeypatch.setattr(epochio, "signal_identity", track_identity)
    rec = load_recording(source.path)
    assert isinstance(rec, Recording)
    assert rec.path == source.path
    assert (rec.seed, rec.generator_version, rec.registry_digest, rec.n_epochs) == (
        source.seed, source.generator_version, source.registry_digest, source.n_epochs)
    assert rec.manifest == source.manifest and rec.events == source.events
    assert rec.physiology == physiology
    signal, labels = rec.concatenated()
    assert labels == channels
    assert signal.dtype == "<f8" and signal.flags.c_contiguous
    assert signal.tobytes() == expected.tobytes()
    assert np.shares_memory(signal, rec.signal)
    for ep, old in zip(rec.epochs(), expected_epochs, strict=True):
        assert (ep.index, ep.t_start, ep.duration, ep.fs, ep.state, ep.channels, ep.truth, ep.events) == (
            old.index, old.t_start, old.duration, old.fs, old.state, old.channels, old.truth, old.events)
        assert ep.signal.tobytes() == old.signal.tobytes()
        assert np.shares_memory(ep.signal, signal)
        np.testing.assert_array_equal(ep.channel(labels[-1]), old.channel(labels[-1]))
    for _ in range(2):
        assert rec.digest() == legacy == rec.digests["epoch"]["sha256"]
        assert rec.digests["continuous"]["sha256"] == hashlib.sha256(expected).hexdigest() != legacy
        assert np.shares_memory(rec.concatenated()[0], rec.epoch(np.int64(1)).signal)
    assert supplied == [legacy]
    assert reads == Counter(p.relative_to(rec.path).as_posix() for p in rec.path.rglob("*") if p.is_file())


def test_views_and_metadata_are_isolated_from_caller_mutation(source):
    rec = load_recording(source.path)
    ep = rec.epoch(0)
    signal, labels = rec.concatenated()
    for view in (signal, ep.signal, ep.channel(labels[0])):
        assert not view.flags.writeable
        with pytest.raises(ValueError):
            view.setflags(write=True)
    signal.shape = (-1,)
    labels.clear()
    rec.manifest["channels"].clear()
    rec.events["events"].clear()
    rec.physiology["cardiac"]["rPeaksS"].clear()
    rec.digests["epoch"]["sha256"] = "altered"
    ep.truth["projectionWeights"].clear()
    ep.channels.clear()
    ep.events.clear()
    assert rec.manifest == source.manifest
    assert rec.events == source.events and rec.events["events"]
    assert rec.physiology == source.physiology
    assert rec.digest() == source.digest()
    again, original = rec.epoch(0), source.epoch(0)
    assert again.truth == original.truth and again.events == original.events
    assert again.channels == original.channels == rec.concatenated()[1]
    assert rec.signal.shape == (len(again.channels), rec.n_epochs * again.signal.shape[1])
    for index in (-1, True, 0.0, rec.n_epochs):
        with pytest.raises(EpochIOError, match="bounds"):
            rec.epoch(index)


@pytest.mark.parametrize("name", ["epoch_00001/signal.f64", "physiology.json"])
def test_mutation_invalidates_lazy_and_fresh_reads_but_snapshot_survives(source, tmp_path, name):
    path = shutil.copytree(source.path, tmp_path / "record")
    lazy, rec = load_run(path), load_recording(path)
    target = path / name
    raw = target.read_bytes()
    target.write_bytes(bytes([raw[0] ^ 1]) + raw[1:] if name.endswith(".f64") else raw + b" ")
    with pytest.raises(EpochIOError, match="checksum"):
        lazy.epoch(1)
    with pytest.raises(EpochIOError, match="checksum"):
        load_recording(path)
    path.rename(tmp_path / "moved")
    assert rec.physiology == source.physiology
    assert rec.digest() == source.digest()
    assert rec.epoch(1).signal.tobytes() == source.epoch(1).signal.tobytes()


def test_old_standalone_still_validates_without_receipt(source, tmp_path):
    path = shutil.copytree(source.path, tmp_path / "old")
    manifest = path / "manifest.json"
    manifest.write_text(json.dumps({**source.manifest, "generatorVersion": "0.18.0"}), encoding="utf8")
    with pytest.raises(EpochIOError, match="checksum"):
        load_recording(path)
    (path / "checksums.json").unlink()
    assert load_recording(path).digest() == source.digest()
    with (path / "epoch_00001/signal.f64").open("r+b") as f:
        f.write(np.array([np.nan], dtype="<f8").tobytes())
    with pytest.raises(EpochIOError, match="non-finite"):
        load_recording(path)


def test_generate_opt_in_single_epoch(tmp_path):
    path = tmp_path / "generated"
    with pytest.raises(EpochIOError, match="materialize"):
        generate(path, seed=3, state="wake_ec", materialize="false")
    assert not path.exists()
    rec = generate(path, seed=3, state="wake_ec", materialize=True)
    assert isinstance(rec, Recording)
    assert rec.events["events"] == []
    assert rec.digest() == rec.digests["continuous"]["sha256"] == load_run(path).digest()


def test_batch_retains_receipts_and_dataset_pin_per_record(tmp_path, monkeypatch):
    dataset = tmp_path / "dataset"
    subprocess.run([
        "node", "--experimental-strip-types", "--no-warnings", "bin/eegsim-batch.mts",
        "--out", str(dataset), "--records", "2", "--epochs", "1", "--seed", "0",
        "--states", "wake_ec,n2", "--max-gib", "1", "--min-free-gib", "0",
    ], cwd=Path(__file__).resolve().parents[1], check=True)
    lazy = next(iter_batch(dataset))
    assert isinstance(lazy, Run)
    expected = lazy.digest()
    reads = _track_reads(monkeypatch, dataset)
    records = iter_batch(dataset, materialize=True)
    first = next(records)
    assert isinstance(first, Recording) and first.digest() == expected
    assert first.events["events"] == [] and first.physiology and first.epoch(0).truth
    # The preflight pin and each record's own dataset pin must agree.
    inventory = Counter(p.relative_to(dataset).as_posix() for p in first.path.rglob("*") if p.is_file())
    inventory["dataset.json"] = 2
    assert reads == inventory
    recipe = dataset / "dataset.json"
    original = recipe.read_bytes()
    recipe.write_bytes(original + b" ")
    with pytest.raises(EpochIOError, match="dataset changed"):
        next(records)
    recipe.write_bytes(original)
    receipt = first.path / "complete.json"
    receipt.write_text("{}", encoding="utf8")
    with pytest.raises(EpochIOError):
        next(iter_batch(dataset, materialize=True))
    assert first.digest() == expected
