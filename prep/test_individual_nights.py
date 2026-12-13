"""Offline checks of the last unused Sleep Cassette paired-night cohort."""
import json

import pytest

from .reference import adaptive_nights as prior
from .reference import fetch_repeat_nights as source
from .reference import individual_nights as nights
from .reference import repeat_nights as measure


def test_last_roster_is_disjoint_from_all_previous_pairs(monkeypatch):
    earlier = source.roster() + prior.roster("development") + prior.roster("test")
    remaining = nights.roster()
    assert len(earlier) == 60 and len(remaining) == 15 and len(set(earlier + remaining)) == 75
    assert max(earlier) < min(remaining)
    assert nights.PLAN["measurement_protocol_sha256"] == source.digest(source.PLAN_PATH)
    monkeypatch.setitem(nights.PLAN, "subjects", earlier[:15])
    with pytest.raises(ValueError, match="roster"):
        nights.roster()


def test_manifest_reconstructs_every_complete_pair(tmp_path, monkeypatch):
    ids = nights.roster()
    lines = [f"{'a'*64} sleep-cassette/{s}{i}E0-{kind}.edf"
             for s in ["SC463", *ids] for i in (1, 2) for kind in ("PSG", "Hypnogram")]
    manifest = tmp_path / source.MANIFEST

    def publish(entries):
        manifest.write_text("\n".join(reversed(entries)), encoding="ascii")
        for plan in (source.PLAN, prior.PLAN, nights.PLAN):
            monkeypatch.setitem(plan, "manifest_sha256", source.digest(manifest))

    publish(lines)
    files = nights.inventory(tmp_path)
    assert len(files) == 60 and {s for s, _, _ in files} == set(ids)
    manifest.write_bytes(b"bad digest")
    with pytest.raises(ValueError, match="invalid"):
        nights.inventory(tmp_path)
    publish([*lines, lines[4]])
    with pytest.raises(ValueError, match="Duplicate"):
        nights.inventory(tmp_path)
    publish(lines[:-1])
    with pytest.raises(ValueError, match="roster"):
        nights.inventory(tmp_path)
    publish(lines + [s.replace("SC463", "SC483") for s in lines[:4]])
    with pytest.raises(ValueError, match="roster"):
        nights.inventory(tmp_path)


def _night(i, count=0, longest=0, value=1.0):
    selected = {"eligible": count, "longest": longest,
                "primary": list(range(0, 600, 60)) if count >= 10 else [],
                "contiguous": list(range(0, 300, 30)) if longest >= 10 else []}
    metrics = {k: dict.fromkeys(measure.KEYS, value) for k in ("primary", "contiguous") if selected[k]}
    return {"night": i, "selection_s": selected, "measures": metrics}


def test_empty_and_singleton_cohorts_keep_exclusions_and_missing_summary():
    rows = [{"subject": s, "nights": [_night(1), _night(2)]} for s in nights.roster()]
    empty = nights.cohort(rows, "primary")
    assert empty["included"] == [] and empty["summary"] is None
    assert all(v["nights"] == [1, 2] for v in empty["excluded"].values())
    rows[0]["nights"] = [_night(1, 20, 11), _night(2, 20, 11)]
    rows[1]["nights"] = [_night(1, 20, 8), _night(2, 20, 10)]
    one = nights.cohort(rows, "contiguous")
    assert one["included"] == ["SC464"] and one["summary"] is None
    assert one["excluded"]["SC465"]["nights"] == [1]
    two = nights.cohort(rows, "primary")
    assert two["included"] == ["SC464", "SC465"]
    ratio = two["summary"]["sigma_ap_db"]
    assert ratio["n"] == 2 and ratio["spearman"] is None and ratio["spearman_interval"] is None
    assert ratio["valid_resamples"] == 0


def test_shifted_windows_and_missing_nights_are_rejected():
    rows = [{"subject": s, "nights": [_night(1, 20, 15), _night(2, 20, 15)]} for s in nights.roster()]
    rows[-1]["nights"][0]["selection_s"]["contiguous"][-1] += 30
    with pytest.raises(ValueError, match="disagree"):
        nights.cohort(rows, "contiguous")
    rows[-1]["nights"][0]["measures"].clear()
    with pytest.raises(ValueError, match="disagree"):
        nights.cohort(rows, "primary")
    rows[0]["nights"].reverse()
    with pytest.raises(ValueError, match="participant and night"):
        nights.cohort(rows, "primary")
    with pytest.raises(ValueError, match="roster"):
        nights.cohort(rows[1:], "primary")


def test_lock_precedes_test_observations(tmp_path, monkeypatch):
    model = tmp_path / nights.MODEL.name
    monkeypatch.setattr(nights, "MODEL", model)
    monkeypatch.setattr(nights, "fetch", lambda *a, **kw: pytest.fail("Read before lock"))
    for model_id, stage in (("individual-v8", "development"), ("adaptive-v7", "frozen")):
        model.write_text(json.dumps({"id": model_id, "stage": stage, "recipe": {"a": 1}}))
        with pytest.raises(ValueError, match="frozen"):
            nights.evaluate(tmp_path, source.digest(model))
    for bad_hash in (None, "0"*64):
        with pytest.raises(ValueError, match="SHA-256"):
            nights.evaluate(tmp_path, bad_hash)


@pytest.mark.parametrize("when", ["during_fetch", "during_measurement"])
def test_changed_model_invalidates_test_measurement(tmp_path, monkeypatch, when):
    model = tmp_path / nights.MODEL.name
    model.write_text(json.dumps({"id": "individual-v8", "stage": "frozen", "recipe": {"a": 1}}))
    monkeypatch.setattr(nights, "MODEL", model)

    def fetch(*args, **kwargs):
        if when == "during_fetch":
            model.write_text("{}")
        return {}

    def replace_model(cache, files, subject, i):
        assert when == "during_measurement"
        model.write_text("{}")
        return _night(i)

    monkeypatch.setattr(nights, "fetch", fetch)
    monkeypatch.setattr(measure, "_record", replace_model)
    with pytest.raises(ValueError, match="SHA-256"):
        nights.evaluate(tmp_path, source.digest(model))
