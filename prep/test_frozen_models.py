"""Exercise the shipped model locks without a recording cache or a network."""
from hashlib import sha256
import json
from pathlib import Path

import pytest

from .reference import (adaptive_reserve, individual_reserve, n3_reserve,
                        regional_human, regional_reserve, scalp_v6, scalp_v7,
                        scalp_v8, traveling_reserve)
from .reference.anphy_identity import matches_measurement

ROOT = Path(__file__).resolve().parents[1]


def archived(version, name):
    path = ROOT / f"docs/validation/0.1{version}.0/{name}.json"
    return json.loads(path.read_bytes())


@pytest.mark.parametrize("version,reserve", [
    (4, n3_reserve), (5, regional_reserve), (6, traveling_reserve),
    (7, adaptive_reserve), (8, individual_reserve),
])
def test_hmc_lock_uses_installed_frozen_recipe(version, reserve, tmp_path):
    path = ROOT / "data/models" / reserve.PLAN["model"]
    expected = archived(version, "reserve")["frozen_model_sha256"]
    assert reserve.MODEL == path
    assert sha256(path.read_bytes()).hexdigest() == expected
    reserve._verify_model(path, expected)
    with pytest.raises(ValueError):
        reserve._verify_model(path, "0" * 64)
    copy = tmp_path / path.name
    copy.write_bytes(path.read_bytes())
    with pytest.raises(ValueError):
        reserve._verify_model(copy, expected)


@pytest.mark.parametrize("version,source", [
    (5, regional_human), (6, scalp_v6), (7, scalp_v7), (8, scalp_v8),
])
def test_anphy_lock_uses_installed_frozen_recipe(version, source):
    path = ROOT / "data/models" / source.PLAN["model"]
    if version == 5:
        assert source.MODEL_PATH == path
        expected = archived(version, "confirmation")["frozen_model_sha256"]
        source._verify_model("confirmation", expected)
        with pytest.raises(ValueError):
            source._verify_model("confirmation", "0" * 64)
    else:
        assert source.MODEL == path
        expected = archived(version, "scalp")["frozen_model_sha256"]
        source._lock(expected)
        with pytest.raises(ValueError):
            source._lock("0" * 64)
    assert sha256(path.read_bytes()).hexdigest() == expected


@pytest.mark.parametrize("version,source", [(7, scalp_v7), (8, scalp_v8)])
def test_anphy_accepts_only_whole_historical_or_live_identity(version, source):
    prior = archived(version, "scalp")["identity"]
    live = source.identity()
    digest = regional_human.pilot._text_digest
    assert live["preparation"] == digest(source.__file__) != prior["preparation"]
    assert live["preparation_v6"] == digest(scalp_v6.__file__) != prior["preparation_v6"]
    assert live["spatial"]["regionalSha256"] == digest(regional_human.__file__)
    assert matches_measurement(live, live)
    assert matches_measurement(prior, live)
    for field in ("preparation", "preparation_v6", "spatial"):
        assert not matches_measurement({**prior, field: live[field]}, live)
        assert not matches_measurement({**live, field: prior[field]}, live)
    assert not matches_measurement({**prior, "timing": "0" * 64}, live)
    assert not matches_measurement(prior, {**live, "preparation": "0" * 64})
    assert not matches_measurement(prior, {**live, "spatial": {**live["spatial"], "analysisHz": 128}})
    assert source.identity() == live


def test_prepared_v6_cache_still_requires_matching_model_and_records():
    prior = archived(7, "scalp")["identity"]
    current = scalp_v6._manifest(archived(6, "scalp")["frozen_model_sha256"], [])
    old = {**current, "identity": prior["spatial"], "preparation_sha256": prior["preparation_v6"]}
    assert matches_measurement(old, current)
    assert not matches_measurement({**old, "records": [{}]}, current)
    assert not matches_measurement({**old, "model_sha256": "0" * 64}, current)
