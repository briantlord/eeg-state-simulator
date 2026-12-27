"""Round-trip tests for the seam-9 boundary the harness measures (DECISIONS D7).

These exercise the whole D7 contract: the TypeScript exporter runs, writes an epoch
directory, and the Python harness reads it back. That is the interface Tier 2 later swaps
the Python package behind, so a break here is a break in the upgrade path.
"""
from __future__ import annotations

import json
from pathlib import Path
import shutil
import subprocess

import numpy as np
import pytest

from . import registry as R
from .epochio import EpochIOError, generate, iter_batch, load_run

SEED = 4242


@pytest.fixture(scope="module")
def run(tmp_path_factory):
    return generate(tmp_path_factory.mktemp("run_a"), seed=SEED, state="n2", epochs=3, csv=True)


def test_manifest_round_trips(run):
    assert run.seed == SEED
    assert run.generator_version == R.GENERATOR_VERSION
    assert run.n_epochs == 3
    assert len(run.registry_digest) == 16


def test_epoch_shape_matches_registry(run):
    """Exported channels are the 19-channel montage PLUS the mastoid references.

    `n_channels` = 19 is definitional (the 10-20 system) and does NOT include A1/A2 — the
    mastoids are additional. They are generated because gate_aasm_n3 is referenced to
    contralateral mastoid and anchors snr_nominal, so without them the project's one
    definitional threshold could not be computed at all.
    """
    ep = run.epoch(0)
    n_scalp = int(R.scalar_value("n_channels"))
    n_ref = len(R.electrode_set("reference_channels"))
    n_samp = int(R.scalar_value("fs") * R.scalar_value("epoch_display"))
    assert ep.signal.shape == (n_scalp + n_ref, n_samp)
    assert ep.signal.dtype == np.float64
    assert ep.fs == R.scalar_value("fs")


def test_mastoid_references_are_present_and_distinct(run):
    """The AASM derivation needs A1/A2 to exist and to differ from the scalp channels."""
    ep = run.epoch(0)
    for ref in R.electrode_set("reference_channels"):
        assert ref in ep.channels, f"{ref} missing; the AASM criterion cannot be computed"
        assert not np.array_equal(ep.channel(ref), ep.channel("C3"))


def test_signal_is_lossless_float64(run, tmp_path):
    """CSV would round-trip float64 only at 17 significant digits.

    G2's bit-identity check run through a lossy serializer tests the serializer, not the
    generator — the same argument harness section 8 uses to reject EDF.
    """
    ep = run.epoch(0)
    raw = np.fromfile(run.path / "epoch_00000" / "signal.f64", dtype="<f8")
    assert np.array_equal(raw.reshape(ep.signal.shape), ep.signal)
    assert not ep.signal.flags.writeable
    with pytest.raises(ValueError):
        ep.channel("Fz").setflags(write=True)


def test_python_defaults_to_binary_only_without_changing_voltage(run, tmp_path):
    binary = generate(tmp_path / "binary", seed=SEED, state="n2", epochs=run.n_epochs)
    assert binary.manifest["csv"] is False and not list(binary.path.glob("epoch_*/signal.csv"))
    assert run.manifest["csv"] is True and (run.path / "epoch_00000/signal.csv").is_file()
    assert run.digest() == binary.digest()
    with pytest.raises(EpochIOError, match="csv"):
        generate(tmp_path / "bad", seed=SEED, state="n2", csv="false")


def test_epochs_are_contiguous(run):
    sig, channels = run.concatenated()
    n_samp = int(R.scalar_value("fs") * R.scalar_value("epoch_display"))
    assert sig.shape == (len(channels), n_samp * 3)


def test_epochs_slice_one_continuous_stream(tmp_path):
    """Regression: epochs must be slices of a single run, not independent realisations.

    Per-epoch substreams gave the stitched record a hard discontinuity every
    `epoch_display` seconds, depositing a comb at k/30 Hz. `g4_f1` = 0.10 Hz is harmonic
    k = 3 EXACTLY while `g4_f2` = 0.25 Hz is k = 7.5 and lands on nothing -- so a pure export
    artefact produced energy at f1 and not at f2, which is the exact pattern G4 declares a
    pass.

    The check is on the DISCONTINUITY, not on cross-run equality. An earlier version of this
    test required epoch 0 of a 1-epoch run to equal epoch 0 of a 10-epoch run; that cannot
    hold for this generator and the test was wrong. The oscillation path uses a zero-phase
    filter, whose backward pass propagates information from the END of the array back to the
    beginning -- so a 300 s run genuinely differs from a 30 s run at every sample. That is a
    property of zero-phase filtering, not a defect, and it is why absolute amplitude is
    normalized over a fixed-length prefix instead (see aperiodic.normalizeRms).
    """
    run = generate(tmp_path / "cont", seed=31337, state="n3", epochs=10)
    sig, channels = run.concatenated()
    n_samp = int(R.scalar_value("fs") * R.scalar_value("epoch_display"))

    x = sig[0]
    diffs = np.abs(np.diff(x))
    boundaries = np.array([abs(x[i * n_samp] - x[i * n_samp - 1]) for i in range(1, 10)])

    # A butt-joined independent realisation shows up as a boundary step far outside the
    # within-epoch step distribution. Same distribution => no seam.
    mu, sd = diffs.mean(), diffs.std()
    z = (boundaries.mean() - mu) / (sd / np.sqrt(len(boundaries)))
    assert abs(z) < 6, (
        f"epoch boundaries show a step {boundaries.mean():.4f} against a within-epoch mean "
        f"of {mu:.4f} (z = {z:.1f}): epochs are not slices of one continuous stream"
    )


def test_g4_f1_would_land_on_the_epoch_boundary_comb(tmp_path):
    """Guards the reason the test above matters, so it is not deleted as redundant.

    If this ever stops holding, the continuity requirement is less load-bearing -- but while
    it holds, any per-epoch discontinuity feeds G4's positive arm directly.
    """
    f1 = R.scalar_value("g4_f1")
    f2 = R.scalar_value("g4_f2")
    epoch = R.scalar_value("epoch_display")
    assert (f1 * epoch) % 1 == 0, "g4_f1 is no longer an exact harmonic of 1/epoch_display"
    assert (f2 * epoch) % 1 != 0, "g4_f2 has become a harmonic; the asymmetry is gone"


def test_sidecar_carries_injected_ground_truth(run):
    """Without this the harness would have to reimplement generator internals."""
    truth = run.epoch(0).truth
    for field in (
        "chi", "knee", "snrDb", "chiModDepth", "chiModPhi0",
        "respFreq", "independentChiModFreq", "projectionWeights", "respMechanisms",
        "respiration", "cardiac", "eventPhaseSummaries", "physiologyFile",
    ):
        assert field in truth, f"sidecar is missing ground-truth field {field!r}"
    # G4 needs chi modulation decoupled from respiration; the field must exist even when unused.
    assert truth["independentChiModFreq"] is None
    physiology = run.physiology
    assert physiology["schemaVersion"] == run.manifest["schemaVersion"]
    assert physiology["respiration"]["breaths"]
    assert physiology["cardiac"]["rPeaksS"]
    assert len(physiology["cardiac"]["rPeaksS"]) == len(physiology["cardiac"]["rrIntervalsS"])


def test_sampled_event_support_and_suppression_round_trip(tmp_path):
    on = generate(tmp_path / "on", seed=1000, state="n3", epochs=3)
    off = generate(tmp_path / "off", seed=1000, state="n3", epochs=3, no_graphoelements=True)
    assert on.manifest["schemaVersion"] == 9
    assert on.events["schemaVersion"] == 3
    assert on.events == off.events
    events = on.events["events"]
    assert len({e["id"] for e in events}) == len(events)
    assert any(e["projection"]["truncated"] for e in events)
    seen = []
    for i, ep in enumerate(on.epochs()):
        assert not ep.truth["graphoelementsSuppressed"]
        assert ep.truth["graphoelementGain"] == pytest.approx(10 ** (ep.truth["snrDb"] / 20))
        muted = off.epoch(i)
        assert muted.truth["graphoelementsSuppressed"]
        assert muted.truth["graphoelementGain"] == 0
        assert muted.events == ep.events
        start = i * ep.signal.shape[1]
        end = start + ep.signal.shape[1]
        expected = []
        for event in events:
            p = event["projection"]
            assert p["sampleRateHz"] == ep.fs
            assert len(p["weights"]) == len(p["delaySamples"]) == len(ep.channels)
            assert len(p["peakToPeakUv"]) == len(ep.channels)
            if max(start, p["observedStartSample"]) < min(end, p["observedEndSample"]):
                expected.append(event)
        assert ep.events == expected
        seen.extend(e["id"] for e in ep.events)
    # The same event crosses an epoch boundary, with a single run-level identity.
    assert len(seen) > len(set(seen))


def test_aasm_reference_channels_are_present(run):
    """A 19-channel 10-20 montage has no mastoids, but gate_aasm_n3 is referenced to
    contralateral mastoid and anchors every absolute uV amplitude in the registry."""
    assert run.manifest["referenceChannels"] == R.electrode_set("reference_channels")


def test_state_is_recorded_per_epoch(run):
    assert all(ep.state == "n2" for ep in run.epochs())


# --------------------------------------------------------------- G2 in embryo

def test_same_seed_is_bit_identical(tmp_path):
    a = generate(tmp_path / "a", seed=777, state="n3", epochs=2)
    b = generate(tmp_path / "b", seed=777, state="n3", epochs=2)
    assert a.digest() == b.digest()


def test_different_seeds_differ(tmp_path):
    """The matched null. Trivial, and it catches a seed not actually threaded through."""
    a = generate(tmp_path / "a", seed=777, state="n3", epochs=2)
    c = generate(tmp_path / "c", seed=778, state="n3", epochs=2)
    assert a.digest() != c.digest()


def test_state_changes_output(tmp_path):
    a = generate(tmp_path / "a", seed=555, state="n3", epochs=1)
    b = generate(tmp_path / "b", seed=555, state="rem", epochs=1)
    assert a.epoch(0).truth["chi"] != b.epoch(0).truth["chi"]


# ------------------------------------------------------------------ integrity

def test_missing_epoch_raises(run):
    with pytest.raises(EpochIOError, match="missing epoch directory"):
        run.epoch(99)


def test_missing_manifest_raises(tmp_path):
    with pytest.raises(EpochIOError, match="no manifest.json"):
        load_run(tmp_path)


def test_unknown_channel_raises(run):
    with pytest.raises(EpochIOError, match="no channel"):
        run.epoch(0).channel("NOT_A_CHANNEL")


@pytest.fixture
def mutable_run(run, tmp_path):
    return shutil.copytree(run.path, tmp_path / "record")


def _edit(path, update):
    value = json.loads(path.read_text(encoding="utf8"))
    update(value)
    path.write_text(json.dumps(value), encoding="utf8")


@pytest.mark.parametrize("name", ["events.json", "physiology.json", "epoch_00000/signal.csv"])
def test_missing_files_are_not_optional(mutable_run, name):
    (mutable_run / name).unlink()
    with pytest.raises(EpochIOError, match=Path(name).name):
        load_run(mutable_run)


def test_extra_epoch_cannot_extend_a_run(mutable_run):
    record = load_run(mutable_run)
    shutil.copytree(mutable_run / "epoch_00000", mutable_run / "epoch_00003")
    for index in (-1, 3, True):
        with pytest.raises(EpochIOError, match="bounds"):
            record.epoch(index)
    with pytest.raises(EpochIOError, match="extra"):
        load_run(mutable_run)


@pytest.mark.parametrize("change", [
    {"epochIndex": 0}, {"schemaVersion": 7}, {"units": "V"}, {"duration": 15}, {"fs": 128},
    {"tStart": 0}, {"state": "n3"}, {"shape": [42, 3840]}, {"truth": {}},
])
def test_inconsistent_epoch_fails_at_load(mutable_run, change):
    _edit(mutable_run / "epoch_00001/sidecar.json", lambda side: side.update(change))
    with pytest.raises(EpochIOError):
        load_run(mutable_run)


def test_channel_order_checked_even_when_manifest_and_sidecars_agree(mutable_run):
    for path in [mutable_run / "manifest.json", *mutable_run.glob("epoch_*/sidecar.json")]:
        _edit(path, lambda obj: obj["channels"].reverse())
    with pytest.raises(EpochIOError, match="channel order"):
        load_run(mutable_run)


def test_inconsistent_event_truth_fails_at_load(mutable_run):
    _edit(mutable_run / "events.json", lambda data: data.update(events=[]))
    with pytest.raises(EpochIOError, match="event list"):
        load_run(mutable_run)


def test_inconsistent_infra_slow_powers_fail_at_load(mutable_run):
    _edit(mutable_run / "physiology.json",
          lambda data: data["infraSlow"]["sourceModes"][0].update(realizedAdditiveMeanSquareUv2=1e12))
    with pytest.raises(EpochIOError, match="mean square"):
        load_run(mutable_run)


@pytest.mark.parametrize("index, seconds, message", [
    (0, 300, "consecutive R peaks"),
    (-1, 300, "mean heart rate"),
    (-1, 1e-9, "unreported R peak"),
])
def test_rr_intervals_are_forward_schedules_including_last_beat(mutable_run, index, seconds, message):
    path = mutable_run / "physiology.json"
    data = json.loads(path.read_bytes())
    data["cardiac"]["rrIntervalsS"][index] = seconds
    path.write_text(json.dumps(data), encoding="utf8")
    with pytest.raises(EpochIOError, match=message):
        load_run(mutable_run)


def test_lazy_reads_and_new_loads_reject_changed_finite_signal(mutable_run):
    run = load_run(mutable_run)
    path = mutable_run / "epoch_00001/signal.f64"
    with path.open("r+b") as f:
        f.write(np.array([42.], dtype="<f8").tobytes())
    for read in (lambda: run.epoch(1), run.concatenated, run.digest, lambda: load_run(mutable_run)):
        with pytest.raises(EpochIOError, match="checksum"):
            read()


@pytest.mark.parametrize("name", [
    "physiology.json", "events.json", "manifest.json",
    "epoch_00000/sidecar.json", "epoch_00000/signal.csv",
])
def test_checksums_cover_auxiliary_files_even_for_valid_data(mutable_run, name):
    run = load_run(mutable_run)
    path = mutable_run / name
    path.write_bytes(path.read_bytes() + b" ")
    with pytest.raises(EpochIOError, match="checksum"):
        run.epoch(0)
    if name == "physiology.json":
        with pytest.raises(EpochIOError, match="checksum"):
            _ = run.physiology
    with pytest.raises(EpochIOError, match="checksum"):
        load_run(mutable_run)


def test_current_exports_require_their_full_original_inventory(mutable_run):
    receipt = mutable_run / "checksums.json"
    run = load_run(mutable_run)
    _edit(receipt, lambda data: data["files"][0].update(path="../outside"))
    with pytest.raises(EpochIOError, match="checksum"):
        load_run(mutable_run)
    with pytest.raises(EpochIOError, match="checksum"):
        run.epoch(0)
    receipt.unlink()
    with pytest.raises(EpochIOError, match="missing checksums"):
        load_run(mutable_run)


def test_historical_export_checks_receipt_if_present_and_pins_even_without_it(mutable_run, run):
    _edit(mutable_run / "manifest.json", lambda m: m.update(generatorVersion="0.18.0"))
    with pytest.raises(EpochIOError, match="checksum"):
        load_run(mutable_run)
    (mutable_run / "checksums.json").unlink()
    old = load_run(mutable_run)
    first = old.epoch(0)
    assert np.array_equal(first.signal, run.epoch(0).signal)
    path = mutable_run / "epoch_00000/signal.f64"
    path.write_bytes(bytes(path.stat().st_size))
    with pytest.raises(EpochIOError, match="checksum"):
        old.epoch(0)


def test_receipt_verifies_the_decoded_buffer_even_if_file_is_restored(mutable_run, monkeypatch):
    path = mutable_run / "epoch_00000/signal.f64"
    original = Path.read_bytes
    calls = []

    def swap_during_load(p):
        raw = original(p)
        if p == path:
            calls.append(p)
            # A second read for validation would see the original bytes and
            # wrongly certify the changed sample decoded on the first read.
            if len(calls) == 1:
                return bytes([raw[0] ^ 1]) + raw[1:]
        return raw

    monkeypatch.setattr(Path, "read_bytes", swap_during_load)
    with pytest.raises(EpochIOError, match="checksum"):
        load_run(mutable_run)
    assert calls == [path]


def test_replacement_while_reading_is_detected(mutable_run, monkeypatch):
    run = load_run(mutable_run)
    target = mutable_run / "epoch_00000/signal.f64"
    replacement = mutable_run.parent / "replacement"
    replacement.write_bytes(bytes(target.stat().st_size))
    original = Path.read_bytes

    def replace_after_read(path):
        raw = original(path)
        if path == target:
            replacement.replace(target)
        return raw

    monkeypatch.setattr(Path, "read_bytes", replace_after_read)
    with pytest.raises(EpochIOError, match="changed during read"):
        run.epoch(0)


def test_signal_checks_exact_byte_count_and_finite_samples(mutable_run):
    path = mutable_run / "epoch_00002/signal.f64"
    data = path.read_bytes()
    path.write_bytes(data + b"x")
    with pytest.raises(EpochIOError, match="byte length"):
        load_run(mutable_run)
    path.write_bytes(data[:-8] + np.array([np.nan], dtype="<f8").tobytes())
    with pytest.raises(EpochIOError, match="non-finite"):
        load_run(mutable_run)


def test_bad_json_reports_a_reader_error(mutable_run):
    path = mutable_run / "events.json"
    for data in ['{', '{"events": [], "events": [], "schemaVersion": 3}',
                 '{"events": [], "schemaVersion": 3, "value": NaN}']:
        path.write_text(data, encoding="utf8")
        with pytest.raises(EpochIOError):
            load_run(mutable_run)


def test_batch_verifies_recipe_inventory_and_receipts(tmp_path):
    dataset = tmp_path / "dataset"
    subprocess.run([
        "node", "--experimental-strip-types", "--no-warnings", "bin/eegsim-batch.mts",
        "--out", str(dataset), "--records", "2", "--epochs", "1", "--seed", "0",
        "--states", "wake_ec,n2", "--max-gib", "1", "--min-free-gib", "0",
    ], cwd=Path(__file__).resolve().parents[1], check=True)
    runs = list(iter_batch(dataset))
    assert [r.seed for r in runs] == [0, 1]
    assert runs[0].events["events"] == []  # Real event-free data retains its events.json.
    stale = dataset / "record_0000000002"
    stale.mkdir()
    with pytest.raises(EpochIOError, match="unexpected record"):
        next(iter_batch(dataset))
    stale.rename(dataset / ".partial-record_0000000000-test")
    with pytest.warns(UserWarning, match="partial"):
        assert len(list(iter_batch(dataset))) == 2
    (dataset / ".partial-record_0000000000-test").rmdir()
    first = runs[0]
    for name in ("physiology.json", "complete.json", "checksums.json"):
        target = first.path / name
        original = target.read_bytes()
        target.write_bytes(original + b" ")
        with pytest.raises(EpochIOError, match="checksum"):
            first.epoch(0)
        with pytest.raises(EpochIOError, match="checksum"):
            _ = first.physiology
        if name != "complete.json":
            with pytest.raises(EpochIOError, match="checksum"):
                next(iter_batch(dataset))
        target.write_bytes(original)
    path = runs[1].path / "epoch_00000/signal.f64"
    data = path.read_bytes()
    path.write_bytes(bytes([data[0] ^ 1]) + data[1:])
    with pytest.raises(EpochIOError, match="checksum"):
        runs[1].epoch(0)
    with pytest.raises(EpochIOError, match="checksum"):
        list(iter_batch(dataset))
    _edit(dataset / "dataset.json", lambda d: d["config"].update(seed=1))
    with pytest.raises(EpochIOError, match="checksum"):
        first.epoch(0)
    with pytest.raises(EpochIOError, match="recipe"):
        next(iter_batch(dataset))
