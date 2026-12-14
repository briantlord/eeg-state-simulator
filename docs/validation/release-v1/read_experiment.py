"""Open your own simulator .zip, .set or .edf in MNE-Python.

    python read_experiment.py experiment.zip
    python read_experiment.py recording.edf

In Python, use raw = read_experiment(path) and raw.get_data(units="uV").
The default MNE unit for EEG is volts. Keep the saved reference when
comparing samples with the simulator. EDF+ adds 16-bit quantization.
"""
import argparse
from contextlib import contextmanager
import json
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from zipfile import ZIP_STORED, ZipFile

import mne
import numpy as np


@contextmanager
def open_package(path):
    """Read the original, uncompressed simulator package without extraction."""
    limit = 192 * 1024**2
    if Path(path).stat().st_size > limit:
        raise ValueError("Oversized package")
    with ZipFile(path) as z:
        files = z.infolist()
        if (len(files) > 256 or len(set(z.namelist())) != len(files)
                or sum(f.file_size for f in files) > limit
                or any(f.compress_type != ZIP_STORED or f.file_size != f.compress_size for f in files)):
            raise ValueError("Unexpected ZIP layout")
        yield z


def member(z, name, limit):
    info = z.getinfo(name)
    if info.file_size > limit:
        raise ValueError(f"Oversized {name}")
    return z.read(info)


def metadata(z):
    meta = json.loads(member(z, "manifest.json", 1024**2))
    if (meta["schema"] != "eeg-package-v1" or len(meta["channels"]) != 19
            or meta["samples"] not in (7680, 15360, 30720)):
        raise ValueError("Unexpected recording format")
    return meta


def decode_set_text(text):
    """Undo the simulator's reversible escapes for non-BMP SET text."""
    return re.sub(r"\\u\{([0-9A-F]{1,6})\}", lambda m: chr(int(m[1], 16)), text)


def read_experiment(path):
    """Return the continuous, pre-processing sensor mix with annotations."""
    path = Path(path)
    suffix = path.suffix.lower()
    if suffix == ".zip":
        # Read only the embedded SET. Preloading makes the Raw independent
        # of the temporary file. For exact sample indices see events.json.
        with open_package(path) as z, TemporaryDirectory() as tmp:
            filename = Path(tmp) / "recording.set"
            filename.write_bytes(member(z, "recording.set", 16 * 1024**2))
            return read_experiment(filename)
    if suffix == ".set":
        raw = mne.io.read_raw_eeglab(path, preload=True, verbose="ERROR")
        labels = raw.annotations.description
        if len(labels):
            raw.annotations.rename({s: decode_set_text(s) for s in labels})
        return raw
    if suffix == ".edf":
        raw = mne.io.read_raw_edf(path, infer_types=True, preload=True, verbose="ERROR")
        # Simulator EDF labels include the reference, e.g. EEG Fp1-Ref.
        raw.rename_channels(lambda label: label.split("-")[0])
        return raw
    raise ValueError("Choose an EEG Simulator .zip, .set or .edf file.")


def read_layer(package, layer):
    """Read a saved layer in µV, e.g. 'sources/alpha' or 'outputs/a'.

    Arrays have shape (channels, samples). Outputs include values before
    rejection. Apply the corresponding rejected_a/b mask from signals.csv
    to reproduce the retained intervals.
    """
    with open_package(package) as z:
        meta = metadata(z)
        data = member(z, layer + ".f64", 19 * meta["samples"] * 8)
    return np.frombuffer(data, dtype="<f8").reshape(len(meta["channels"]), meta["samples"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("path", type=Path)
    path = parser.parse_args().path
    raw = read_experiment(path)
    print(raw)
    print(raw.ch_names, raw.info["sfreq"], "Hz")
    print(raw.annotations)
    print("First five Fp1 values in µV", raw.get_data(picks=["Fp1"], stop=5, units="uV")[0])
    if path.suffix.lower() == ".zip":
        with open_package(path) as z:
            meta = metadata(z)
        print("Saved sources", meta["sourceTracks"])
        print("Pipeline A shape before rejection", read_layer(path, "outputs/a").shape)
