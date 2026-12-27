"""Use independent packing orders, not the digest implementation, as oracles."""
import hashlib
import json
import struct
from pathlib import Path

import numpy as np
import pytest

from .signal_identity import signal_identity, validate_signal_identity


LABELS = ("Fz", "Pz")
MATRIX = np.array([[0., -0., 2., 3.], [4., 5., 6., 7.]])


def _packed(*values):
    return hashlib.sha256(struct.pack("<8d", *values)).hexdigest()


@pytest.mark.parametrize("array", [
    MATRIX, MATRIX.astype(">f8"), np.asfortranarray(MATRIX),
    np.repeat(MATRIX, 2, axis=1)[:, ::2], np.pad(MATRIX, 1, constant_values=np.nan)[1:-1, 1:-1],
])
def test_portable_named_layouts(array):
    identity = signal_identity(array, LABELS, np.int64(2))
    continuous, epoch = identity["continuous"], identity["epoch"]
    example = Path(__file__).resolve().parents[1] / "docs/validation/0.20.0/report.json"
    assert continuous["layout"] == json.loads(example.read_bytes())["recording"]["layout"]
    assert continuous["shape"] == [2, 4]
    assert epoch["layout"]["id"] == "eeg-f64le-epoch-channel-sample-v1"
    assert epoch["layout"]["axes"] == ["epoch", "channel", "sample"]
    assert epoch["shape"] == [2, 2, 2]
    assert epoch["epochCount"] == epoch["epochSamples"] == 2
    assert epoch["sampleCount"] == continuous["sampleCount"] == 4
    assert continuous["channelOrder"] == epoch["channelOrder"] == list(LABELS)
    assert continuous["sha256"] == _packed(0., -0., 2., 3., 4., 5., 6., 7.)
    assert epoch["sha256"] == _packed(0., -0., 4., 5., 2., 3., 6., 7.)
    assert signal_identity(array, LABELS, 2, epoch_sha256=epoch["sha256"]) == identity
    validate_signal_identity(json.loads(json.dumps(identity)), array, LABELS, 2)


def test_hash_alone_cannot_distinguish_layout_or_labels():
    original = signal_identity(MATRIX, LABELS, 4)
    assert original["continuous"]["sha256"] == original["epoch"]["sha256"]
    for channels, width in [(LABELS[::-1], 4), (LABELS, 2)]:
        with pytest.raises(ValueError):
            validate_signal_identity(original, MATRIX, channels, width)
    changed = MATRIX.copy()
    changed[0, 1] = 0.
    with pytest.raises(ValueError):
        validate_signal_identity(original, changed, LABELS, 4)


@pytest.mark.parametrize("field, value", [
    ("sha256", "a" * 64), ("shape", [True, 2, 4]), ("epochSamples", 4.0),
    ("channelOrder", ["Fz", "Cz"]), ("unexpected", True),
])
def test_reject_changed_metadata(field, value):
    claim = signal_identity(MATRIX, LABELS, 4)
    claim["epoch"][field] = value
    with pytest.raises(ValueError):
        validate_signal_identity(claim, MATRIX, LABELS, 4)


def test_validator_never_trusts_supplied_epoch_digest():
    claim = signal_identity(MATRIX, LABELS, 2)
    claim["epoch"]["sha256"] = claim["continuous"]["sha256"]
    with pytest.raises(ValueError):
        validate_signal_identity(claim, MATRIX, LABELS, 2)
    claim = signal_identity(MATRIX, LABELS, 2)
    claim["continuous"]["layout"]["axes"].reverse()
    with pytest.raises(ValueError):
        validate_signal_identity(claim, MATRIX, LABELS, 2)
    with pytest.raises(ValueError):
        signal_identity(MATRIX, LABELS, 2, epoch_sha256="invalid")


def test_reject_ambiguous_inputs():
    for channels in [("Fz",), ("Fz", "Fz"), ("Fz", ""), (" Fz", "Cz"), ("Fz", 1), "AB"]:
        with pytest.raises(ValueError):
            signal_identity(MATRIX, channels, 2)
    for size in (True, 0, 2.0, 3, -1):
        with pytest.raises(ValueError):
            signal_identity(MATRIX, LABELS, size)
    for bad in [MATRIX.ravel(), MATRIX[:, :0], MATRIX.astype(np.float32),
                np.ma.masked_equal(MATRIX, 2), np.full_like(MATRIX, np.inf), np.full_like(MATRIX, np.nan)]:
        with pytest.raises(ValueError):
            signal_identity(bad, LABELS, 2)
