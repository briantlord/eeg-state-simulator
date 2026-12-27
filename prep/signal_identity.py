"""Named SHA-256 layouts for one continuous EEG and the epoch files that carry it.

The digests cover samples alone for compatibility with the browser and G2.
Compare the complete identity to check the labels, axes and epoch boundaries.
"""
from __future__ import annotations

import hashlib
import re
from collections.abc import Sequence
from numbers import Integral

import numpy as np


def _digest(signal: np.ndarray, width: int) -> str:
    """Hash consecutive time blocks, each in channel-major C order."""
    digest = hashlib.sha256()
    for start in range(0, signal.shape[1], width):
        block = signal[:, start:start + width]
        if block.flags.c_contiguous and block.dtype == "<f8":
            digest.update(block)
        else:
            # A crop usually has a stride between channels. Hash the visible
            # rows directly, copying at most one strided or big-endian row.
            for row in block:
                digest.update(np.ascontiguousarray(row, dtype="<f8"))
    return digest.hexdigest()


def signal_identity(signal: np.ndarray, channels: Sequence[str], epoch_samples: int,
                    *, epoch_sha256: str | None = None) -> dict:
    """Describe a channel × time matrix in µV, preserving signed zero.

    Only the verified epoch collector should supply its already-computed
    epoch_sha256. Never take this shortcut with a digest from an input report.
    """
    if (not isinstance(signal, np.ndarray) or np.ma.isMaskedArray(signal)
            or signal.ndim != 2 or not signal.size
            or signal.dtype.kind != "f" or signal.dtype.itemsize != 8):
        raise ValueError("Expected a nonempty channel × sample float64 matrix")
    signal = np.asarray(signal)
    n_channels, n = signal.shape
    if (not isinstance(channels, Sequence) or isinstance(channels, str)
            or len(channels) != n_channels
            or any(type(s) is not str or not s or s != s.strip() or not s.isprintable() for s in channels)
            or len(set(channels)) != n_channels):
        raise ValueError("Expected one distinct nonempty label per channel")
    if (not isinstance(epoch_samples, Integral) or isinstance(epoch_samples, bool)
            or epoch_samples <= 0 or n % int(epoch_samples)):
        raise ValueError("Epoch size must divide the sample count exactly")
    if epoch_sha256 is not None and (type(epoch_sha256) is not str
                                    or not re.fullmatch("[0-9a-f]{64}", epoch_sha256)):
        raise ValueError("Invalid epoch SHA-256")
    if not all(np.isfinite(row).all() for row in signal):
        raise ValueError("Nonfinite EEG samples")
    width = int(epoch_samples)
    count = n // width
    continuous = _digest(signal, n)
    if count == 1 or n_channels == 1:
        if epoch_sha256 is not None and epoch_sha256 != continuous:
            raise ValueError("Epoch digest must match continuous digest for a single epoch or channel")
        epoch_sha256 = continuous
    elif epoch_sha256 is None:
        epoch_sha256 = _digest(signal, width)

    def entry(axes, shape, digest):
        return {
            "layout": {
                "id": "eeg-f64le-" + "-".join(axes) + "-v1",
                "dtype": "float64", "byteOrder": "little-endian", "axes": axes, "unit": "µV",
            },
            "channelOrder": list(channels), "sampleCount": n, "shape": shape, "sha256": digest,
        }

    epoch = entry(["epoch", "channel", "sample"], [count, n_channels, width], epoch_sha256)
    epoch.update(epochCount=count, epochSamples=width)
    return {"continuous": entry(["channel", "sample"], [n_channels, n], continuous),
            "epoch": epoch}


def _same_json(actual, expected) -> bool:
    """Check JSON types too, because Python equates True, 1 and 1.0."""
    if type(actual) is not type(expected):
        return False
    if isinstance(expected, dict):
        return actual.keys() == expected.keys() and all(_same_json(actual[k], v) for k, v in expected.items())
    if isinstance(expected, list):
        return len(actual) == len(expected) and all(_same_json(a, b) for a, b in zip(actual, expected))
    return actual == expected


def validate_signal_identity(claim: dict, signal: np.ndarray, channels: Sequence[str],
                             epoch_samples: int) -> None:
    """Recompute both hashes and verify every field against independently known inputs."""
    expected = signal_identity(signal, channels, epoch_samples)
    if not _same_json(claim, expected):
        raise ValueError("Signal identity differs from samples, channel order or layout")
