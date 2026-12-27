"""Offline checks for the Phase 6 remeasurement. No acquisition required."""
from copy import deepcopy
from hashlib import sha256
from types import SimpleNamespace

import numpy as np
import pytest

from .reference import adaptive_development as ad


def test_roster_and_published_report_checked_before_cache_access(monkeypatch, tmp_path):
    assert [r["subject"] for r in ad._baseline()] == ["EPCTL04", "EPCTL07", "EPCTL09"]
    with pytest.raises(ValueError, match="development subject"):
        ad._record(tmp_path, None, {"subject": "unknown"})
    monkeypatch.setattr(ad.rh, "_roster", lambda *_: ad.SUBJECTS[::-1])
    with pytest.raises(ValueError, match="roster"):
        ad.build(tmp_path)
    monkeypatch.setattr(ad, "BASELINE", tmp_path / "changed.json")
    ad.BASELINE.write_text("{}", encoding="utf8")
    with pytest.raises(ValueError, match="report changed"):
        ad.build(tmp_path)


def test_both_measurements_use_same_checked_epochs(monkeypatch, tmp_path):
    old = ad._baseline()[0]
    name = old["subject"]
    folder = tmp_path / name
    folder.mkdir()
    fields = bytearray(256)
    fields[:16], fields[216:224] = b"EDF Annotations ", b"20      "
    header = b" " * 252 + b"1   " + fields
    (folder / ad.sources.ARCHIVES[name].edf).write_bytes(header)
    spec = ad.rh.PLAN["records"][name]
    monkeypatch.setitem(spec, "edfHeaderSha256", sha256(header).hexdigest())
    monkeypatch.setattr(ad.sources, "verify", lambda *_: None)
    monkeypatch.setattr(ad.sources, "digest", lambda _: old["scoring_sha256"])
    edf = SimpleNamespace(seconds=spec["durationS"])
    monkeypatch.setattr(ad.rh.pilot, "_ContinuousEDF", lambda _: edf)
    starts = np.array(old["starts_s"])
    monkeypatch.setattr(ad.rh, "_screen", lambda *_: (starts, old["screening"]))

    def window(reader, onset, width):
        assert reader is edf and width == 20
        return np.full((19, 7680), onset, dtype=float)

    monkeypatch.setattr(ad.rh, "_window", window)
    monkeypatch.setattr(ad.timing, "measure", lambda x: x)
    monkeypatch.setattr(ad.rh, "_unit", lambda x: x)
    row = ad._record(tmp_path, None, old)
    assert row["spatial"] is row["timing"]
    np.testing.assert_array_equal(row["timing"][:, 0, 0], old["starts_s"])
    starts[0] += 30
    with pytest.raises(ValueError, match="intervals"):
        ad._record(tmp_path, None, old)


@pytest.fixture(scope="module")
def development():
    x = np.random.default_rng(742).normal(size=(10, 19, 7680))
    unit = ad.timing.measure(x - x.mean(axis=1, keepdims=True))
    records = [{**{k: old[k] for k in ad.FIELDS}, "timing": unit,
                "spatial": {k: v for k, v in old.items() if k not in ad.FIELDS}}
               for old in ad._baseline()]
    return ad.validate({**ad._header(), "records": records})


@pytest.mark.parametrize("field,value,reason", [
    ("subject", "unknown", "recording"),
    ("signal_sha256", "0"*64, "recording"),
    ("starts_s", [], "interval"),
    ("spatial", {}, "Spatial"),
])
def test_rejects_changed_measurement(development, field, value, reason):
    data = deepcopy(development)
    data["records"][0][field] = value
    with pytest.raises(ValueError, match=reason):
        ad.validate(data)


def test_rejects_missing_side_or_corrupt_covariance(development):
    data = deepcopy(development)
    unit = data["records"][0]["timing"]
    row = unit["lags"].pop()
    with pytest.raises(ValueError, match="timing"):
        ad.validate(data)
    unit["lags"].append(row)
    unit["covariance"]["full"][0][0] += 1
    with pytest.raises(ValueError, match="covariance"):
        ad.validate(data)


def test_rejects_reordered_or_relabelled_inputs(development):
    with pytest.raises(ValueError, match="recording"):
        ad.validate({**development, "records": development["records"][::-1]})
    with pytest.raises(ValueError, match="roster"):
        ad.validate({**development, "records": development["records"][:2]})
    with pytest.raises(ValueError, match="provenance"):
        ad.validate({**development, "timing_sha256": "0"*64})
