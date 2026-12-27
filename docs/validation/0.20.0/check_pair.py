"""Independently check the saved linked-mastoid example with NumPy and SciPy.

Usage: python check_pair.py REPORT.json SAMPLES.csv RAW.f64
Inputs must be the locally generated files from the example in this directory.
"""
import hashlib
import json
import sys
from pathlib import Path

import numpy as np
import scipy
from scipy.signal import butter, sosfiltfilt


def check_pair(report, csv, binary):
    r = json.loads(report.read_bytes())
    meta = r["recording"]
    spec = r["spec"]
    fs = meta["fs"]
    if spec["reference"] != "linked-mastoid":
        raise ValueError("This independent example uses linked mastoids")
    data = binary.read_bytes()
    if hashlib.sha256(data).hexdigest() != meta["rawSha256"]:
        raise ValueError("Unexpected EEG digest")
    channels = meta["channelOrder"]
    eeg = np.frombuffer(data, dtype="<f8").reshape(len(channels), meta["sampleCount"])
    signal = eeg[channels.index(spec["channel"])] - (
        eeg[channels.index("A1")] + eeg[channels.index("A2")]
    ) / 2
    first, last = r["interval"]["start"], r["interval"]["end"]
    index, time, raw, arm_a, arm_b, _, phase = np.loadtxt(csv, delimiter=",", skiprows=1, unpack=True)
    np.testing.assert_array_equal(index, np.arange(first, last))
    np.testing.assert_array_equal(time, index / fs)
    np.testing.assert_array_equal(signal[first:last], raw)
    design = np.column_stack([np.ones_like(phase), np.sin(phase), np.cos(phase)])
    result = {"numpy": np.__version__, "scipy": scipy.__version__, "samples": len(index)}
    for key, arm in [("a", arm_a), ("b", arm_b)]:
        cutoff = r[key]["highpassHz"]
        filtered = signal
        if cutoff is not None:
            sos = butter(r["order"], cutoff, btype="highpass", fs=fs, output="sos")
            filtered = sosfiltfilt(sos, signal, padtype=None)
        error = np.max(np.abs(filtered[first:last] - arm))
        np.testing.assert_allclose(arm, filtered[first:last], rtol=0, atol=1e-8)
        coefficients, _, rank, _ = np.linalg.lstsq(design, arm, rcond=None)
        if rank != 3:
            raise ValueError("Insufficient phase coverage")
        amplitude = np.linalg.norm(coefficients[1:])
        np.testing.assert_allclose(amplitude, r[key]["recoveredUv"], rtol=0, atol=1e-10)
        result[key] = {"maxFilterErrorUv": float(error), "recoveredUv": float(amplitude)}
    return result


if __name__ == "__main__":
    print(json.dumps(check_pair(*(Path(p) for p in sys.argv[1:])), indent=2))
