"""Resolve paired-night sigma power into five auto terms and ten signed cross terms.

Each entry is a contribution to a 30 s epoch's power in µV². Recombine terms
within epochs before taking a night median. Medians themselves are not additive.
"""
from __future__ import annotations

from itertools import combinations

import numpy as np
from scipy import signal

from . import repeat_nights as repeat
from .individual_fit import LEADS

PARTS = ("gain", "residual", "fast", "slow", "other")
TERMS = PARTS + tuple(f"{a}:{b}" for a, b in combinations(PARTS, 2))
_FS = 256
_N = repeat.COUNT * repeat.EPOCH * _FS
_WIDTH = 2 * repeat.FS


def _epochs(pairs):
    # Reflect separately inside each 30 s epoch, as in repeat.synthetic.
    blocks = pairs.reshape(-1, 2, repeat.COUNT, repeat.EPOCH * _FS).swapaxes(1, 2)
    return signal.resample_poly(blocks, repeat.FS, _FS, axis=-1, padtype="reflect")


def _terms(epochs):
    windows = epochs.reshape(len(PARTS), repeat.COUNT, 2, -1, _WIDTH)
    hann = signal.windows.hann(_WIDTH, sym=False)
    z = np.fft.rfft((windows - windows.mean(axis=-1, keepdims=True)) * hann, axis=-1)
    f = np.fft.rfftfreq(_WIDTH, 1 / repeat.FS)
    z = z[..., (f >= 11) & (f < 16)]
    # One-sided PSD, integrated over 0.5 Hz bins and averaged over windows.
    norm = 2 * (repeat.FS / _WIDTH) / (windows.shape[-2] * repeat.FS * (hann @ hann))
    autos = [norm * (a * a.conj()).real.sum(axis=(-1, -2)) for a in z]
    cross = [2 * norm * (a * b.conj()).real.sum(axis=(-1, -2))
             for a, b in combinations(z, 2)]
    return np.stack(autos + cross, axis=-1)


def _welch(pairs):
    f, psd = signal.welch(_epochs(pairs), fs=repeat.FS, window="hann", nperseg=_WIDTH,
                          noverlap=0, detrend="constant", scaling="density", axis=-1)
    return (f[1] - f[0]) * psd[..., (f >= 11) & (f < 16)].sum(axis=-1)


def describe(full, channels, parts, fs=256):
    """Check the direct recording and suppressed run, then return epoch × lead × term.

    full has 21 raw leads. parts contains the five PARTS signals followed by
    the independently generated event-free signal, each frontal then posterior.
    """
    if (fs != _FS or not isinstance(channels, (tuple, list)) or tuple(channels) != tuple(LEADS)):
        raise ValueError("Expected the 21-channel generator montage at 256 Hz")
    for name, x, shape in (("full", full, (len(LEADS), _N)),
                           ("parts", parts, (len(PARTS) + 1, 2, _N))):
        if (not isinstance(x, np.ndarray) or np.ma.isMaskedArray(x) or x.shape != shape
                or x.dtype.kind != "f" or x.itemsize != 8 or not np.isfinite(x).all()):
            raise ValueError(f"Expected finite float64 {name} array of shape {shape}")
    fp1, fp2, cz, pz, o1, o2 = full[[LEADS.index(k) for k in repeat.SYNTHETIC]]
    pair = np.stack([.5 * (fp1 + fp2) - cz, pz - .5 * (o1 + o2)])
    observed = np.stack([pair, parts[-1]])
    reconstructed = np.stack([parts[:-1].sum(axis=0), parts[0] + parts[1]])
    voltage_error = float(np.max(np.abs(reconstructed - observed)))
    if not np.isfinite(voltage_error) or voltage_error > 1e-9:
        raise ValueError("Full or event-free voltage reconstruction failed")

    terms = _terms(_epochs(parts[:-1]))
    no_events = terms[..., [0, 1, TERMS.index("gain:residual")]].sum(axis=-1)
    powers = np.stack([terms.sum(axis=-1), no_events])
    reference = repeat.synthetic(full, channels, fs)
    medians = [reference["frontal_sigma_uv2"], reference["posterior_sigma_uv2"]]
    power_error = float(np.max([np.max(np.abs(powers - _welch(observed))),
                                np.max(np.abs(np.median(powers[0], axis=0) - medians))]))
    if not np.isfinite(power_error) or power_error > 1e-9:
        raise ValueError("Full or event-free sigma power reconstruction failed")
    return {"terms": terms, "maxVoltageError": voltage_error, "maxPowerError": power_error}
