"""Checks of the power constraint, model selection and held-out boundaries."""
import copy
import json
import math

import numpy as np
import pytest

from .reference import regional_fit as fit, regional_report as report
from .regional_truth import _traits, validate_regional_truth


def test_matching_includes_cross_terms():
    x = np.random.default_rng(7).normal(size=(19, 500))
    events = .17*x + .05
    target = np.mean((events + 1.8*x)**2)
    gain, matched = fit.matched_gain(x + events, events, target)
    assert gain == pytest.approx(1.8)
    np.testing.assert_allclose(matched, events + 1.8*x, atol=1e-12)
    with pytest.raises(ValueError):
        fit.matched_gain(events, events, 0)


def test_training_panel_contains_the_exact_baseline_and_independent_variants():
    choices = fit.grid()
    assert len(choices) == 45
    assert choices[0] == fit.BASE
    assert all(0 <= r["centralShare"]+r["posteriorShare"] <= 1 for r in choices)
    assert len({tuple(row.items()) for row in choices}) == len(choices)
    seeds = [s for key, values in fit.PLAN.items() if key.endswith("Seeds") for s in values]
    assert len(seeds) == len(set(seeds))


def test_spatial_error_counts_all_leads_and_weights():
    template = {k:1. for k in fit.PLAN["scales"]}
    for band in ("delta","sigma"):
        template.update({f"{band}_share_{c}":1/19 for c in fit.SCALP})
    assert fit.spatial_loss(template,template) == 0
    a, b = template.copy(), template.copy()
    a["delta_share_O2"] += .03
    b["sigma_share_O2"] += .03
    assert fit.spatial_loss(a,template) == pytest.approx(3*fit.spatial_loss(b,template))
    a["delta_log_power_corr"] = float("nan")
    with pytest.raises(ValueError):
        fit.spatial_loss(a, template)


def test_seed_and_identity_guard():
    model = fit.read(fit.MODEL)
    assert model["stage"] == "frozen"
    assert model["inputs"][fit.PLAN_PATH.name] == fit.sha(fit.PLAN_PATH)
    a = dict(recipe=model["recipe"], participantSeed=0, traits=_traits(0).copy())
    assert validate_regional_truth(a,0)
    assert not validate_regional_truth(a)
    assert not validate_regional_truth({**a, "participantSeed":False},0)
    assert math.prod(a["traits"][k] for k in ("anterior","central","posterior")) == pytest.approx(1.)
    a["traits"]["global"] *= 1.01
    assert not validate_regional_truth(a,0)


def test_development_guard_and_selection():
    h = fit.read(report.ARCHIVE / "development.json")
    assert fit.check_development(h) == h["median"]
    other = copy.deepcopy(h)
    other["records"][0]["subject"] = "EPCTL12"
    with pytest.raises(ValueError):
        fit.check_development(other)
    result = fit.read(report.ARCHIVE / "fit.json")
    assert result["candidate"] == fit.read(fit.MODEL)
    assert result["candidate"]["inputs"]["development.json"] == fit.sha(report.ARCHIVE/"development.json")
    winner = min(result["temporal"], key=lambda x:x["spatial"])
    second = min(result["redistribution"], key=lambda x:x["spatial"])
    assert winner["recipe"]["regionalShare"] == second["recipe"]["regionalShare"]
    for key in ("regionalShare","centralShare","posteriorShare"):
        assert second["recipe"][key] == result["candidate"]["recipe"][key]
    assert result["selected"] == int(np.argmin([r["joint"] for r in result["final"]]))
    assert max(t["max_matched_power_error"] for t in result["temporal"]+result["redistribution"]) < 1e-9


def test_released_control_hashes():
    data = fit.read(report.ARCHIVE / "paired.json")
    control = fit.read(report.ARCHIVE / "ablation.json")
    assert control["model_sha256"] == data["frozen_model_sha256"] == fit.sha(fit.MODEL)
    report.paired._check_pairs(fit.PLAN, data["records"])
    for arm, name in [("hmc-v4","v4"),("regional-v5","final")]:
        hashes = {r["seed"]:r["signal_sha256"] for r in data["records"]
                  if r["arm"]==arm and r["participant_seed"] is None}
        assert hashes == {r["seed"]:r["epoch_sha256"] for r in control["stages"][name]["checks"]}


def test_archive_can_rebuild_the_offline_explorer():
    from .reference.regional_explorer import compact
    published = (report.ARCHIVE / "Regional-Comparison.html").read_text(encoding="utf8")
    marker = '<script id="measurements" type="application/json">'
    assert published.count(marker) == 1
    data = json.loads(published.split(marker)[1].split("</script>")[0])
    assert report.v4.same_measurements(compact(report.ARCHIVE), data)


def test_confirmation_checks_source_identity_and_power_matching():
    inputs = [fit.read(report.ARCHIVE / (name + ".json"))
              for name in ("paired", "development", "confirmation", "reserve", "ablation")]
    check = inputs[-1]["stages"]["regional"]["checks"][0]
    check["controlled_mean_square_uv2"] += 1
    with pytest.raises(ValueError, match="power control"):
        report.validate(report.ARCHIVE, *inputs)
    inputs[2]["records"][0]["signal_sha256"] = "0" * 64
    with pytest.raises(ValueError, match="source mismatch"):
        report.validate(report.ARCHIVE, *inputs)
