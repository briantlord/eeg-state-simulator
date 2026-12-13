"""Offline checks for the paired-night development/test boundary."""
import json

import pytest

from .reference import adaptive_nights as nights
from .reference import fetch_repeat_nights as source
from .reference import repeat_nights as measure


def test_three_disjoint_paired_night_rosters(monkeypatch):
    previous = source.roster()
    development, test = (nights.roster(group) for group in nights.GROUPS)
    assert len(previous) == len(development) == len(test) == 20
    assert len(set(previous + development + test)) == 60
    assert max(previous) < min(development) < max(development) < min(test)
    assert nights.PLAN["measurement_protocol_sha256"] == source.digest(source.PLAN_PATH)
    monkeypatch.setitem(nights.PLAN["cohorts"], "test", development)
    with pytest.raises(ValueError, match="roster"):
        nights.roster("development")


def test_manifest_requires_all_four_files_and_rejects_duplicates(tmp_path, monkeypatch):
    subject_ids = nights.roster("development") + nights.roster("test")
    lines = [f"{'a'*64} sleep-cassette/{s}{i}E0-{kind}.edf"
             for s in ["SC420", *subject_ids, "SC464"] for i in (1, 2) for kind in ("PSG", "Hypnogram")]
    lines.append(f"{'a'*64} sleep-cassette/SC4361E0-PSG.edf")  # Incomplete participant
    manifest = tmp_path / source.MANIFEST

    def publish(entries):
        manifest.write_text("\n".join(reversed(entries)), encoding="ascii")
        for plan in (source.PLAN, nights.PLAN):
            monkeypatch.setitem(plan, "manifest_sha256", source.digest(manifest))

    publish(lines)
    dev = nights.inventory(tmp_path, "development")
    test = nights.inventory(tmp_path, "test")
    assert len(dev) == len(test) == 80
    assert {s for s, _, _ in dev} == set(subject_ids[:20])
    assert {s for s, _, _ in test} == set(subject_ids[20:])
    manifest.write_bytes(b"bad hash")
    with pytest.raises(ValueError, match="invalid"):
        nights.inventory(tmp_path, "development")
    publish([*lines, lines[4]])
    with pytest.raises(ValueError, match="Duplicate"):
        nights.inventory(tmp_path, "test")
    publish(lines[:4] + lines[5:])
    with pytest.raises(ValueError, match="split"):
        nights.inventory(tmp_path, "development")


def test_only_complete_pairs_contribute_to_each_summary():
    def night(i, value):
        return {"night": i, "selection_s": {"primary": list(range(0, 300, 30))},
                "measures": {"primary": dict.fromkeys(measure.KEYS, value)}}

    rows = [{"subject": s, "nights": [night(1, j), night(2, j+1)]}
            for j, s in enumerate(nights.roster("development"), start=1)]
    last = rows[-1]["nights"][1]
    last["measures"].clear()
    with pytest.raises(ValueError, match="disagree"):
        nights.cohort(rows, "development", "primary")
    last["selection_s"]["primary"] = []
    result = nights.cohort(rows, "development", "primary")
    assert result["included"] == nights.roster("development")[:-1]
    assert result["excluded"]["SC442"]["nights"] == [2]
    assert result["summary"]["sigma_ap_db"]["n"] == 19
    with pytest.raises(ValueError, match="roster"):
        nights.cohort(rows, "test", "primary")
    rows[0]["nights"].reverse()
    with pytest.raises(ValueError, match="participant and night"):
        nights.cohort(rows, "development", "primary")


def test_lock_precedes_any_test_observation(tmp_path, monkeypatch):
    model = tmp_path / "model.json"
    monkeypatch.setattr(nights, "MODEL", model)
    monkeypatch.setattr(nights, "fetch", lambda *a, **kw: pytest.fail("Read before lock"))
    for model_id, stage in (("adaptive-v7", "development"), ("traveling-v6", "frozen")):
        model.write_text(json.dumps({"id": model_id, "stage": stage, "recipe": {"a": 1}}))
        with pytest.raises(ValueError, match="frozen"):
            nights.evaluate(tmp_path, "test", source.digest(model))
    for bad_hash in (None, "0"*64):
        with pytest.raises(ValueError, match="SHA-256"):
            nights.evaluate(tmp_path, "test", bad_hash)
    with pytest.raises(ValueError, match="independent"):
        nights.evaluate(tmp_path, "development", source.digest(model))


@pytest.mark.parametrize("when", ["during_fetch", "during_measurement"])
def test_changed_model_invalidates_test_measurement(tmp_path, monkeypatch, when):
    model = tmp_path / "model.json"
    model.write_text(json.dumps({"id": "adaptive-v7", "stage": "frozen", "recipe": {"a": 1}}))
    monkeypatch.setattr(nights, "MODEL", model)

    def fetch(*args, **kwargs):
        if when == "during_fetch":
            model.write_text("{}")
        return {}

    def replace_model(cache, files, subject, i):
        assert when == "during_measurement"
        model.write_text("{}")
        return {"night": i, "selection_s": {"primary": [], "contiguous": []}, "measures": {}}

    monkeypatch.setattr(nights, "fetch", fetch)
    monkeypatch.setattr(measure, "_record", replace_model)
    with pytest.raises(ValueError, match="SHA-256"):
        nights.evaluate(tmp_path, "test", source.digest(model))
