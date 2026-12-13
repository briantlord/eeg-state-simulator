"""Exercise the lock and membership guards without opening any study data."""
import hashlib
import io
import json

import pytest

from .reference import n3_reserve as reserve


def test_n3_reserve_is_disjoint_and_exactly_prespecified(monkeypatch):
    assert reserve.roster() == [f"SN{i:03d}" for i in range(26, 36)]
    assert len(set(reserve.filenames())) == 20
    monkeypatch.setitem(reserve.PLAN, "subjects", ["SN001", *reserve.roster()[1:]])
    with pytest.raises(ValueError, match="roster"):
        reserve.roster()


def test_checksum_list_requires_every_signal_and_label_once():
    rows = [f"{'a'*64}  recordings/{name}" for name in reserve.filenames()]
    assert len(reserve.expected_hashes("\n".join(rows))) == 20
    with pytest.raises(ValueError, match="missing"):
        reserve.expected_hashes("\n".join(rows[:-1]))
    with pytest.raises(ValueError, match="duplicate"):
        reserve.expected_hashes("\n".join(rows + rows))


def test_fetch_verifies_content_before_publishing(monkeypatch, tmp_path):
    expected = hashlib.sha256(b"stub").hexdigest()
    target = tmp_path / "fake.edf"
    monkeypatch.setattr(reserve, "urlopen", lambda *a, **kw: io.BytesIO(b"wrong"))
    with pytest.raises(ValueError, match="checksum mismatch"):
        reserve._download(target, expected)
    assert not list(tmp_path.iterdir())
    monkeypatch.setattr(reserve, "urlopen", lambda *a, **kw: io.BytesIO(b"stub"))
    reserve._download(target, expected)
    assert target.read_bytes() == b"stub"
    target.write_bytes(b"changed")
    with pytest.raises(ValueError, match="Existing"):
        reserve._download(target, expected)
    assert target.read_bytes() == b"changed"


def test_evaluation_fails_before_any_data_access_on_missing_or_changed_model(monkeypatch, tmp_path):
    monkeypatch.setattr(reserve, "FIXTURES", tmp_path)
    monkeypatch.setattr(reserve, "_verify_manifest", lambda: pytest.fail("Access before freeze"))
    model = tmp_path / reserve.PLAN["model"]
    model.write_text(json.dumps({"candidate": "example"}))
    with pytest.raises(ValueError, match="frozen hmc-v4"):
        reserve.evaluate(model, reserve.digest(model))
    model.write_text(json.dumps({"stage": "frozen", "id": "hmc-v4", "recipe": {"key": 42}}))
    fingerprint = reserve.digest(model)
    reserve._verify_model(model, fingerprint)
    model.write_text(json.dumps({"candidate": "different"}))
    for path, value in [(None, None), (model, None), (model, fingerprint)]:
        with pytest.raises(ValueError, match="SHA-256"):
            reserve.evaluate(path, value)


def test_concurrent_transfer_never_overwrites_an_existing_file(tmp_path, monkeypatch):
    expected = hashlib.sha256(b"stub").hexdigest()
    for contents in [b"stub", b"changed"]:
        target = tmp_path / contents.decode()

        def overlap(*args, **kwargs):
            target.write_bytes(contents)
            return io.BytesIO(b"stub")

        monkeypatch.setattr(reserve, "urlopen", overlap)
        if contents == b"stub":
            reserve._download(target, expected)
        else:
            with pytest.raises(ValueError, match="Competing"):
                reserve._download(target, expected)
        assert target.read_bytes() == contents
    assert not list(tmp_path.glob("*.part"))


def test_changed_contents_block_analysis_after_download(tmp_path, monkeypatch):
    monkeypatch.setattr(reserve, "CACHE", tmp_path)
    paths = [tmp_path / name for name in reserve.filenames()]
    for path in paths:
        path.write_bytes(b"fixture")
    manifest = {"source": reserve.BASE, "plan_sha256": reserve.digest(reserve.PLAN_PATH),
                "files": {path.name: reserve.digest(path) for path in paths}}
    (tmp_path / "manifest.json").write_text(json.dumps(manifest))
    assert reserve._verify_manifest() == manifest
    paths[1].write_bytes(b"changed")
    with pytest.raises(ValueError, match="checksum mismatch"):
        reserve._verify_manifest()


def test_analysis_uses_native_derivation_and_separate_continuous_spectrum(monkeypatch, tmp_path):
    from contextlib import nullcontext
    from types import SimpleNamespace

    import numpy as np

    from .reference import n3_observed as n3
    from .reference import spectral_cohort as v3
    from .reference import t1m1_state_realism as v2

    monkeypatch.setattr(reserve, "CACHE", tmp_path)
    monkeypatch.setattr(v3, "_edf_filters", lambda path: dict.fromkeys(
        v3.SIGNALS["eeg"], "HP:0.2Hz LP:35.0Hz"))
    fake = np.random.default_rng(404).normal(0, 8, (7, n3.N*3))
    fake[5, 3] = 550  # first epoch fails only the EOG sensitivity rule
    fake[3] += 400  # constant offset, absent from a preprocessed signal
    raw = SimpleNamespace(info={"sfreq": n3.FS}, n_times=fake.shape[-1],
                          annotations=SimpleNamespace(description=[]), get_data=lambda **kwargs: fake)
    monkeypatch.setattr(v2.mne.io, "read_raw_edf", lambda *args, **kw: nullcontext(raw))
    scoring = SimpleNamespace(onset=[0], description=["Sleep stage N3"], duration=[90])
    monkeypatch.setattr(v2.mne, "read_annotations", lambda path: scoring)
    seen = []

    def record(x):
        seen.append(x)
        return {"n_epochs": len(x)}

    monkeypatch.setattr(n3, "measure", record)
    row, arms = reserve._subject("stub", 2)
    np.testing.assert_array_equal(seen[0], fake[3].reshape(3, -1))
    np.testing.assert_array_equal(seen[1], seen[0][1:])
    assert row["n_sampled"] == 3 and row["n_qc"] == 2
    expected = v2.preprocess(fake[:4], n3.FS).reshape(4, 3, -1)
    rms = np.sqrt(np.mean(expected**2, axis=(0, 2)))
    np.testing.assert_allclose(arms["all"]["rms_uv"], rms)
    np.testing.assert_allclose(arms["qc"]["rms_uv"], rms[1:])
    excluded, features = reserve._subject("stub", 4)
    assert features == {} and excluded["qc"] is None and excluded["all"] is None
