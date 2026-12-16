"""Opt-in sleep models across standalone exports, batches and the strict reader."""
from __future__ import annotations

import hashlib
import json
import math
from pathlib import Path
import subprocess
import sys

import pytest

from .epochio import EpochIOError, generate, iter_batch, load_run


def _cli(tool, *args):
    return subprocess.run(
        ["node", "--experimental-strip-types", "--no-warnings", f"bin/eegsim-{tool}.mts", *args],
        cwd=Path(__file__).resolve().parents[1], text=True, capture_output=True,
    )


def test_sleep_model_is_explicit_and_applies_to_generated_samples(tmp_path):
    ref = generate(tmp_path / "reference", seed=99, state="n1")
    fitted = generate(tmp_path / "fitted", seed=99, state="n1", spectral_model="hmc-v3")
    assert "spectralModel" not in ref.manifest["configuration"]["options"]
    assert "spectralModel" not in ref.epoch(0).truth
    assert fitted.manifest["configuration"]["options"]["spectralModel"] == "hmc-v3"
    truth = fitted.epoch(0).truth
    assert truth["spectralModel"] == "hmc-v3"
    assert truth["backgroundRmsUv"] > 0
    assert all(osc["rmsUv"] >= 0 for osc in truth["periodicModulations"])
    assert ref.digest() != fitted.digest()

    sidecar = fitted.path / "epoch_00000" / "sidecar.json"
    side = json.loads(sidecar.read_text(encoding="utf8"))
    del side["truth"]["spectralModel"]
    sidecar.write_text(json.dumps(side), encoding="utf8")
    with pytest.raises(EpochIOError, match="spectral model"):
        load_run(fitted.path)


def test_wake_records_the_request_but_keeps_the_reference_signal(tmp_path):
    ref = _cli("export", "--out", str(tmp_path / "reference"), "--seed", "99",
               "--state", "wake_ec", "--spectral-model", "reference")
    assert ref.returncode == 0, ref.stderr
    wake = load_run(tmp_path / "reference")
    request = generate(tmp_path / "requested", seed=99, state="wake_ec", spectral_model="hmc-v3")
    assert "spectralModel" not in wake.manifest["configuration"]["options"]
    assert request.manifest["configuration"]["options"]["spectralModel"] == "hmc-v3"
    assert "spectralModel" not in request.epoch(0).truth
    assert request.digest() == wake.digest()


@pytest.mark.parametrize("tool", ["export", "batch"])
def test_unknown_spectral_models_are_refused_before_publication(tool, tmp_path):
    dest = tmp_path / "invalid"
    extra = ["--records", "1"] if tool == "batch" else []
    result = _cli(tool, "--out", str(dest), "--spectral-model", "guess", *extra)
    assert result.returncode != 0 and "--spectral-model" in result.stderr
    assert not dest.exists()


def test_batch_identity_and_verified_reader_keep_spectral_models_separate(tmp_path):
    out = tmp_path / "batch"
    args = ["--out", str(out), "--records", "2", "--epochs", "1", "--states", "rem,wake_eo",
            "--min-free-gib", "0", "--seed", "107", "--profile", "isolated"]
    model = ["--spectral-model", "hmc-v3"]
    for mode in ([], ["--verify"], ["--resume"]):
        result = _cli("batch", *args, *model, *mode)
        assert result.returncode == 0, result.stderr
    sleep, wake = iter_batch(out)
    assert sleep.epoch(0).truth["spectralModel"] == "hmc-v3"
    assert "spectralModel" not in wake.epoch(0).truth
    for mode in ("--verify", "--resume"):
        mismatch = _cli("batch", *args, mode)
        assert mismatch.returncode != 0 and "recipe" in mismatch.stderr

    # Even a rehashed recipe and matching receipt must agree with the record manifest.
    dataset_path = out / "dataset.json"
    dataset = json.loads(dataset_path.read_text(encoding="utf8"))
    del dataset["config"]["spectralModel"]
    recipe = json.dumps({key: dataset[key] for key in ("config", "identity")}, separators=(",", ":"))
    dataset["recipeId"] = hashlib.sha256(recipe.encode("utf8")).hexdigest()
    dataset_path.write_text(json.dumps(dataset), encoding="utf8")
    receipt_path = sleep.path / "complete.json"
    receipt = json.loads(receipt_path.read_text(encoding="utf8"))
    receipt["recipeId"] = dataset["recipeId"]
    receipt_path.write_text(json.dumps(receipt), encoding="utf8")
    with pytest.raises(EpochIOError, match="receipt or recipe mismatch"):
        next(iter_batch(out))


@pytest.mark.parametrize("state", ["n1", "n2", "rem", "wake_ec", "wake_eo"])
def test_v4_changes_only_n3_and_preserves_wake_truth(tmp_path, state):
    prior = generate(tmp_path / "prior", seed=3307, state=state, spectral_model="hmc-v3")
    args = ["--state", state, "--seed", "3307", "--spectral-model", "hmc-v4", "--csv", "false"]
    result = _cli("export", "--out", str(tmp_path / "current"), *args)
    assert result.returncode == 0, result.stderr
    current = load_run(tmp_path / "current")
    assert prior.digest() == current.digest()
    assert current.manifest["configuration"]["options"]["spectralModel"] == "hmc-v4"
    truth = current.epoch(0).truth
    assert "slowWaveModel" not in truth
    if state.startswith("wake"):
        assert "spectralModel" not in truth
    else:
        assert truth["spectralModel"] == "hmc-v4"
        assert "Experimental HMC v4" in result.stderr
    assert "underproduces" not in result.stderr


def test_v4_n3_reports_recipe_and_refuses_inconsistent_sidecars(tmp_path):
    with pytest.warns(UserWarning, match="v3 N3 underproduces"):
        prior = generate(tmp_path / "prior", seed=3307, epochs=2, state="n3", spectral_model="hmc-v3")
    with pytest.warns(UserWarning, match="Experimental HMC v4"):
        fitted = generate(tmp_path / "fitted", seed=3307, epochs=2, state="n3", spectral_model="hmc-v4")
    assert prior.digest() != fitted.digest()
    assert "slowWaveModel" not in prior.epoch(0).truth
    truth = fitted.epoch(0).truth
    assert truth["spectralModel"] == "hmc-v4"
    assert truth["graphoelementGain"] == prior.epoch(0).truth["graphoelementGain"]
    recipe = truth["slowWaveModel"]
    assert recipe == fitted.epoch(1).truth["slowWaveModel"]
    prior_sidecar = prior.path / "epoch_00000" / "sidecar.json"
    prior_side = json.loads(prior_sidecar.read_text(encoding="utf8"))
    prior_side["truth"]["slowWaveModel"] = recipe
    prior_sidecar.write_text(json.dumps(prior_side), encoding="utf8")
    with pytest.raises(EpochIOError, match="unexpected slow-wave model"):
        load_run(prior.path)
    sidecar = fitted.path / "epoch_00001" / "sidecar.json"
    side = json.loads(sidecar.read_text(encoding="utf8"))
    for invalid in (None, {**recipe, "periodScale": 0}, {**recipe, "trainProbability": 1},
                    {**recipe, "envelopeDepth": -1}, {**recipe, "envelopeKnotS": False},
                    {**recipe, "envelopeDepth": 1000}, {**recipe, "ratePerMin": 1e12}):
        side["truth"]["slowWaveModel"] = invalid
        sidecar.write_text(json.dumps(side), encoding="utf8")
        with pytest.raises(EpochIOError, match="slow-wave model"):
            load_run(fitted.path)
    side["truth"]["slowWaveModel"] = {**recipe, "deltaScale": recipe["deltaScale"] + 0.01}
    sidecar.write_text(json.dumps(side), encoding="utf8")
    with pytest.raises(EpochIOError, match="truth changed"):
        load_run(fitted.path)
    side["truth"]["spectralModel"] = "hmc-v3"
    sidecar.write_text(json.dumps(side), encoding="utf8")
    with pytest.raises(EpochIOError, match="spectral model"):
        load_run(fitted.path)


def test_v4_batch_rejects_v3_resume_and_flags_experimental_status(tmp_path):
    out = tmp_path / "batch"
    args = ["--out", str(out), "--states", "n3", "--records", "1", "--epochs", "1",
            "--min-free-gib", "0", "--seed", "3307", "--spectral-model"]
    for mode in ([], ["--verify"], ["--resume"]):
        result = _cli("batch", *args, "hmc-v4", *mode)
        assert result.returncode == 0, result.stderr
        assert "Experimental HMC v4" in result.stderr and "underproduces" not in result.stderr
    (record,) = iter_batch(out)
    assert record.epoch(0).truth["spectralModel"] == "hmc-v4"
    assert record.epoch(0).truth["slowWaveModel"]["ratePerMin"] > 0
    for mode in ("--verify", "--resume"):
        result = _cli("batch", *args, "hmc-v3", mode)
        assert result.returncode != 0 and "recipe" in result.stderr
        assert "v3 N3 underproduces" in result.stderr


@pytest.mark.parametrize("tool", ["export", "batch"])
def test_participant_seed_is_strict_and_only_valid_with_regional_models(tool, tmp_path):
    dest = tmp_path / "unused"
    args = ["--out", str(dest)] + (["--records", "1"] if tool == "batch" else [])
    for model, value in [("reference", "0"), ("hmc-v4", "1"), ("regional-v5", "4294967296"),
                         ("regional-v5", "-1"), ("regional-v5", "0.00000000000000001"),
                         ("regional-v5", "1e3"), ("traveling-v6", "1.0"), ("traveling-v6", "4294967296"),
                         ("adaptive-v7", "+0"), ("adaptive-v7", "4294967296"),
                         ("individual-v8", "-1"), ("individual-v8", "4294967296")]:
        result = _cli(tool, *args, "--spectral-model", model, "--participant-seed", value)
        assert result.returncode != 0 and "participant-seed" in result.stderr
        assert not dest.exists()


@pytest.mark.parametrize("spectral_model", ["regional-v5", "traveling-v6", "adaptive-v7", "individual-v8"])
def test_generation_rejects_invalid_participants_before_launch(spectral_model, tmp_path):
    dest = tmp_path / "unused"
    for value in (False, -1, 2**32, 0.0, "12"):
        with pytest.raises(EpochIOError, match="participant"):
            generate(dest, seed=3, state="n3", spectral_model=spectral_model, participant_seed=value)
    with pytest.raises(EpochIOError, match="regional-v5"):
        generate(dest, seed=3, state="n3", participant_seed=0)
    assert not dest.exists()


@pytest.mark.parametrize("spectral_model", ["regional-v5", "traveling-v6", "adaptive-v7", "individual-v8"])
@pytest.mark.parametrize("state", ["wake_ec", "wake_eo", "n1", "n2", "rem"])
def test_regional_models_only_affect_n3_even_for_explicit_participants(spectral_model, state, tmp_path):
    assert _cli("export", "--out", str(tmp_path / "prior"), "--state", state,
                "--spectral-model", "hmc-v4", "--seed", "918", "--csv", "false").returncode == 0
    prior = load_run(tmp_path / "prior")
    result = _cli("export", "--out", str(tmp_path / "current"), "--state", state,
                  "--spectral-model", spectral_model, "--seed", "918", "--csv", "false",
                  "--participant-seed", "4294967295")
    assert result.returncode == 0, result.stderr
    run = load_run(tmp_path / "current")
    assert run.digest() == prior.digest() and run.events == prior.events
    assert run.manifest["configuration"]["options"]["participantSeed"] == 2**32 - 1
    truth = run.epoch(0).truth
    assert not {"regionalModel", "slowWaveModel", "travelingModel", "adaptiveModel", "individualModel"}.intersection(truth)
    assert truth.get("spectralModel") == (None if state.startswith("wake") else spectral_model)
    sidecar = run.path / "epoch_00000" / "sidecar.json"
    side = json.loads(sidecar.read_text(encoding="utf8"))
    for key, message in (("regionalModel", "unexpected regional model"), ("travelingModel", "unexpected traveling model"),
                         ("adaptiveModel", "unexpected adaptive model"),
                         ("individualModel", "unexpected individual model")):
        side["truth"][key] = {}
        sidecar.write_text(json.dumps(side), encoding="utf8")
        with pytest.raises(EpochIOError, match=message):
            load_run(run.path)
        del side["truth"][key]


def test_v5_prototype_is_distinct_from_participant_zero_and_checks_truth(tmp_path):
    args = dict(seed=105, state="n3", spectral_model="regional-v5", epochs=2)
    with pytest.warns(UserWarning, match="Experimental Regional v5"):
        prototype = generate(tmp_path / "prototype", **args)
        participant = generate(tmp_path / "participant", **args, participant_seed=0)
    assert prototype.digest() != participant.digest()
    assert "participantSeed" not in prototype.manifest["configuration"]["options"]
    assert participant.manifest["configuration"]["options"]["participantSeed"] == 0
    truth = participant.epoch(0).truth
    assert truth["regionalModel"]["participantSeed"] == 0
    default_model = prototype.epoch(0).truth["regionalModel"]
    assert default_model["participantSeed"] is None
    assert default_model["traits"] == {"global": 1, "anterior": 1, "central": 1, "posterior": 1}
    assert truth["slowWaveModel"] == prototype.epoch(0).truth["slowWaveModel"]
    assert truth["regionalModel"] == participant.epoch(1).truth["regionalModel"]
    assert truth["regionalModel"] != prototype.epoch(0).truth["regionalModel"]
    direct = subprocess.run([sys.executable, "prep/epochio.py", str(participant.path)],
                            cwd=Path(__file__).resolve().parents[1], text=True, capture_output=True)
    assert direct.returncode == 0, direct.stderr
    manifest_path = participant.path / "manifest.json"
    saved_manifest = manifest_path.read_text(encoding="utf8")
    for invalid in (False, None, -1, 2**32, "0", 0.0, 1):
        m = json.loads(saved_manifest)
        m["configuration"]["options"]["participantSeed"] = invalid
        manifest_path.write_text(json.dumps(m), encoding="utf8")
        with pytest.raises(EpochIOError, match="participantSeed|regional model"):
            load_run(participant.path)
    manifest_path.write_text(saved_manifest, encoding="utf8")
    sidecar = participant.path / "epoch_00000" / "sidecar.json"
    side = json.loads(sidecar.read_text(encoding="utf8"))
    model = truth["regionalModel"]
    for invalid in (None, {}, default_model, {**model, "participantSeed": False},
                    {**model, "traits": {**model["traits"], "anterior": model["traits"]["anterior"] + 0.01}},
                    {**model, "recipe": {**model["recipe"], "slowScale": model["recipe"]["slowScale"] / 2}}):
        side["truth"]["regionalModel"] = invalid
        sidecar.write_text(json.dumps(side), encoding="utf8")
        with pytest.raises(EpochIOError, match="regional model"):
            load_run(participant.path)


def test_v6_integrity_for_standard_prototype_and_mislabeled_v5(tmp_path):
    args = dict(seed=105, state="n3", epochs=2)
    with pytest.warns(UserWarning, match="Experimental Regional v5"):
        previous = generate(tmp_path / "v5", **args, spectral_model="regional-v5")
    with pytest.warns(UserWarning, match="Experimental Traveling v6"):
        run = generate(tmp_path / "v6", **args, spectral_model="traveling-v6")
    assert run.digest() != previous.digest() and run.events == previous.events
    truth = run.epoch(0).truth
    assert truth["spectralModel"] == "traveling-v6"
    assert truth["regionalModel"] == previous.epoch(0).truth["regionalModel"]
    assert truth["regionalModel"]["participantSeed"] is None
    assert truth["slowWaveModel"] == previous.epoch(0).truth["slowWaveModel"]
    fixture = Path(__file__).resolve().parent.parent / "data" / "models" / "traveling_model_v6.json"
    recipe = json.loads(fixture.read_text(encoding="utf8"))["recipe"]
    assert truth["travelingModel"] == run.epoch(1).truth["travelingModel"] == recipe
    assert "travelingModel" not in previous.epoch(0).truth
    direct = subprocess.run([sys.executable, "prep/epochio.py", str(run.path)],
                            cwd=Path(__file__).resolve().parents[1], text=True, capture_output=True)
    assert direct.returncode == 0, direct.stderr
    manifest_path = run.path / "manifest.json"
    manifest_path.write_text(json.dumps({**run.manifest, "generatorVersion": "0.15.0"}), encoding="utf8")
    with pytest.raises(EpochIOError, match="generator version"):
        load_run(run.path)
    manifest_path.write_text(json.dumps(run.manifest), encoding="utf8")
    paths = [run.path / f"epoch_{i:05d}" / "sidecar.json" for i in range(2)]
    original = [json.loads(p.read_text(encoding="utf8")) for p in paths]
    key = next(iter(recipe))
    # A consistent edit across all epochs must still fail the independent recipe check.
    for invalid in (None, {}, [], {**recipe, key: True}, {**recipe, key: recipe[key] + 0.001}, {**recipe, "extra": 0}):
        for p, side in zip(paths, original, strict=True):
            side["truth"]["travelingModel"] = invalid
            p.write_text(json.dumps(side), encoding="utf8")
        with pytest.raises(EpochIOError, match="traveling model"):
            load_run(run.path)
    for p, side in zip(paths, original, strict=True):
        del side["truth"]["travelingModel"]
        p.write_text(json.dumps(side), encoding="utf8")
    with pytest.raises(EpochIOError, match="traveling model"):
        load_run(run.path)
    path = previous.path / "epoch_00000" / "sidecar.json"
    side = json.loads(path.read_text(encoding="utf8"))
    side["truth"]["travelingModel"] = recipe
    path.write_text(json.dumps(side), encoding="utf8")
    with pytest.raises(EpochIOError, match="unexpected traveling model"):
        load_run(previous.path)


def test_v7_checks_frozen_recipe_and_independent_sigma_gain_across_all_epochs(tmp_path):
    args = dict(seed=105, state="n3", epochs=2)
    with pytest.warns(UserWarning, match="Experimental Traveling v6"):
        prior = generate(tmp_path / "v6", **args, spectral_model="traveling-v6", participant_seed=0)
    with pytest.warns(UserWarning, match="Experimental Adaptive v7"):
        prototype = generate(tmp_path / "prototype", **args, spectral_model="adaptive-v7")
        run = generate(tmp_path / "participant", **args, spectral_model="adaptive-v7", participant_seed=0)
    assert run.digest() != prior.digest() and run.events == prior.events
    assert run.digest() != prototype.digest()
    truth = run.epoch(0).truth
    assert truth["spectralModel"] == "adaptive-v7"
    for key in ("slowWaveModel", "regionalModel", "travelingModel"):
        assert truth[key] == prior.epoch(0).truth[key]
    assert "adaptiveModel" not in prior.epoch(0).truth
    fixture = Path(__file__).resolve().parent.parent / "data" / "models" / "adaptive_model_v7.json"
    recipe = json.loads(fixture.read_text(encoding="utf8"))["recipe"]
    expected = {"recipe": recipe, "sigmaGain": 1}
    assert prototype.epoch(0).truth["adaptiveModel"] == expected
    model = truth["adaptiveModel"]
    assert model == run.epoch(1).truth["adaptiveModel"]
    assert model["recipe"] == recipe and model["sigmaGain"] > 0
    direct = subprocess.run([sys.executable, "prep/epochio.py", str(run.path)],
                            cwd=Path(__file__).resolve().parents[1], text=True, capture_output=True)
    assert direct.returncode == 0, direct.stderr
    manifest_path = run.path / "manifest.json"
    for invalid in ("0.16.0", "0.17", "0.17.0x"):
        manifest_path.write_text(json.dumps({**run.manifest, "generatorVersion": invalid}), encoding="utf8")
        with pytest.raises(EpochIOError, match="generator version"):
            load_run(run.path)
    manifest_path.write_text(json.dumps(run.manifest), encoding="utf8")
    paths = [run.path / f"epoch_{i:05d}" / "sidecar.json" for i in range(2)]
    sides = [json.loads(p.read_text(encoding="utf8")) for p in paths]
    # Editing every copy identically must still fail even though the epochs agree.
    for invalid in (None, {}, [], {**model, "extra": 1}, {**model, "sigmaGain": True},
                    {**model, "sigmaGain": model["sigmaGain"] + 0.01},
                    {**model, "recipe": {**recipe, "sigmaSpread": recipe["sigmaSpread"] + 0.01}}):
        for p, side in zip(paths, sides, strict=True):
            side["truth"]["adaptiveModel"] = invalid
            p.write_text(json.dumps(side), encoding="utf8")
        with pytest.raises(EpochIOError, match="adaptive model"):
            load_run(run.path)
    del sides[0]["truth"]["adaptiveModel"]
    paths[0].write_text(json.dumps(sides[0]), encoding="utf8")
    with pytest.raises(EpochIOError, match="adaptive model"):
        load_run(run.path)
    path = prior.path / "epoch_00000" / "sidecar.json"
    side = json.loads(path.read_text(encoding="utf8"))
    side["truth"]["adaptiveModel"] = model
    path.write_text(json.dumps(side), encoding="utf8")
    with pytest.raises(EpochIOError, match="unexpected adaptive model"):
        load_run(prior.path)


def test_v8_checks_independent_sigma_gains_and_neutral_v7_base(tmp_path):
    args = dict(seed=105, state="n3", epochs=2)
    with pytest.warns(UserWarning, match="Experimental Adaptive v7"):
        prior = generate(tmp_path / "v7", **args, spectral_model="adaptive-v7", participant_seed=0)
    with pytest.warns(UserWarning, match="Experimental Individual v8"):
        prototype = generate(tmp_path / "prototype", **args, spectral_model="individual-v8")
        run = generate(tmp_path / "participant", **args, spectral_model="individual-v8", participant_seed=0)
    assert run.digest() != prior.digest() and run.events == prior.events
    assert run.digest() != prototype.digest()
    truth = run.epoch(0).truth
    assert truth["spectralModel"] == "individual-v8"
    for key in ("slowWaveModel", "regionalModel", "travelingModel"):
        assert truth[key] == prior.epoch(0).truth[key]
    assert "individualModel" not in prior.epoch(0).truth
    assert truth["adaptiveModel"] == {**prior.epoch(0).truth["adaptiveModel"], "sigmaGain": 1}
    fixture = Path(__file__).resolve().parent.parent / "data" / "models" / "individual_model_v8.json"
    recipe = json.loads(fixture.read_text(encoding="utf8"))["recipe"]
    neutral = prototype.epoch(0).truth["individualModel"]
    assert neutral["recipe"] == recipe
    for region in ("frontal", "posterior"):
        assert neutral[region + "Gain"] == pytest.approx(math.exp(recipe[region + "Offset"]))
    model = truth["individualModel"]
    assert model == run.epoch(1).truth["individualModel"]
    assert model["recipe"] == recipe and model["frontalGain"] > 0 and model["posteriorGain"] > 0
    direct = subprocess.run([sys.executable, "prep/epochio.py", str(run.path)],
                            cwd=Path(__file__).resolve().parents[1], text=True, capture_output=True)
    assert direct.returncode == 0, direct.stderr
    manifest_path = run.path / "manifest.json"
    for invalid in ("0.17.0", "0.18", "0.18.0x"):
        manifest_path.write_text(json.dumps({**run.manifest, "generatorVersion": invalid}), encoding="utf8")
        with pytest.raises(EpochIOError, match="generator version"):
            load_run(run.path)
    manifest_path.write_text(json.dumps(run.manifest), encoding="utf8")
    paths = [run.path / f"epoch_{i:05d}" / "sidecar.json" for i in range(2)]
    sides = [json.loads(p.read_text(encoding="utf8")) for p in paths]
    for invalid in (None, {}, [], {**model, "extra": 1}, {**model, "frontalGain": True},
                    {**model, "posteriorGain": False}, {**model, "frontalGain": model["frontalGain"] + 0.01},
                    {**model, "posteriorGain": model["posteriorGain"] + 0.01},
                    {**model, "recipe": {**recipe, "sharedSpread": recipe["sharedSpread"] + 0.01}}):
        for p, side in zip(paths, sides, strict=True):
            side["truth"]["individualModel"] = invalid
            p.write_text(json.dumps(side), encoding="utf8")
        with pytest.raises(EpochIOError, match="individual model"):
            load_run(run.path)
    del sides[0]["truth"]["individualModel"]
    paths[0].write_text(json.dumps(sides[0]), encoding="utf8")
    with pytest.raises(EpochIOError, match="individual model"):
        load_run(run.path)
    sides[0]["truth"].update(individualModel=model, adaptiveModel=prior.epoch(0).truth["adaptiveModel"])
    paths[0].write_text(json.dumps(sides[0]), encoding="utf8")
    with pytest.raises(EpochIOError, match="adaptive model"):
        load_run(run.path)
    path = prior.path / "epoch_00000" / "sidecar.json"
    side = json.loads(path.read_text(encoding="utf8"))
    side["truth"]["individualModel"] = model
    path.write_text(json.dumps(side), encoding="utf8")
    with pytest.raises(EpochIOError, match="unexpected individual model"):
        load_run(prior.path)


@pytest.mark.parametrize("model, label", [("regional-v5", "Regional v5"), ("traveling-v6", "Traveling v6"),
                                          ("adaptive-v7", "Adaptive v7"), ("individual-v8", "Individual v8")])
def test_regional_batch_participant_is_fixed_and_bound_to_receipts(model, label, tmp_path):
    out = tmp_path / "batch"
    args = ["--out", str(out), "--states", "n3", "--records", "2", "--epochs", "1",
            "--min-free-gib", "0", "--seed", "4100", "--spectral-model", model]
    participant = ["--participant-seed", "0"]
    dry = _cli("batch", *args, *participant, "--dry-run")
    assert dry.returncode == 0 and json.loads(dry.stdout)["participantSeed"] == 0
    assert not out.exists()
    for mode in ([], ["--verify"], ["--resume"]):
        result = _cli("batch", *args, *participant, *mode)
        assert result.returncode == 0, result.stderr
        assert f"Experimental {label}" in result.stderr
    records = list(iter_batch(out))
    assert [r.seed for r in records] == [4100, 4101]
    for r in records:
        assert r.manifest["configuration"]["options"]["participantSeed"] == 0
        assert r.epoch(0).truth["regionalModel"]
        assert ("travelingModel" in r.epoch(0).truth) == (model in ("traveling-v6", "adaptive-v7", "individual-v8"))
        assert ("adaptiveModel" in r.epoch(0).truth) == (model in ("adaptive-v7", "individual-v8"))
        assert ("individualModel" in r.epoch(0).truth) == (model == "individual-v8")
    assert records[0].epoch(0).truth["regionalModel"] == records[1].epoch(0).truth["regionalModel"]
    if model == "individual-v8":
        assert records[0].epoch(0).truth["individualModel"] == records[1].epoch(0).truth["individualModel"]
    if model in ("adaptive-v7", "individual-v8"):
        assert records[0].epoch(0).truth["adaptiveModel"] == records[1].epoch(0).truth["adaptiveModel"]
    assert records[0].digest() != records[1].digest()
    with pytest.warns(UserWarning, match=f"Experimental {label}"):
        standalone = generate(tmp_path / "standalone", seed=4101, state="n3",
                              spectral_model=model, participant_seed=0)
    assert standalone.digest() == records[1].digest()
    assert standalone.epoch(0).truth == records[1].epoch(0).truth
    for changed in ([], ["--participant-seed", "1"]):
        for mode in ("--resume", "--verify"):
            result = _cli("batch", *args, *changed, mode)
            assert result.returncode != 0 and "recipe" in result.stderr
    other = "regional-v5" if model == "traveling-v6" else "traveling-v6"
    for mode in ("--resume", "--verify"):
        result = _cli("batch", *args[:-1], other, *participant, mode)
        assert result.returncode != 0 and "recipe" in result.stderr

    # A new recipe cannot reinterpret an old participant, even with a matching receipt ID.
    dataset_path = out / "dataset.json"
    data = json.loads(dataset_path.read_text(encoding="utf8"))
    data["config"]["participantSeed"] = 1
    encoded = json.dumps({"config": data["config"], "identity": data["identity"]}, separators=(",", ":"))
    data["recipeId"] = hashlib.sha256(encoded.encode()).hexdigest()
    dataset_path.write_text(json.dumps(data), encoding="utf8")
    receipt_path = records[0].path / "complete.json"
    receipt = json.loads(receipt_path.read_text(encoding="utf8"))
    receipt["recipeId"] = data["recipeId"]
    receipt_path.write_text(json.dumps(receipt), encoding="utf8")
    with pytest.raises(EpochIOError, match="receipt or recipe mismatch"):
        next(iter_batch(out))
