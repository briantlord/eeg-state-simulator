"""Offline controls for the frozen spatial pilot. No human data required."""
import json
from unittest.mock import Mock

import numpy as np
import pytest

from .reference import spatial_benchmark as b


def _scoring():
    # First lacks pre-context, two mask failures, one N2, final partial.
    labels = ["N3"] * 25
    labels[4] = "N2"
    txt = "\n".join(f"{label}\t{30*i}\t30" for i, label in enumerate(labels))
    visnum = np.array([b.STAGES[s] for s in labels])[:, None]
    flags = np.ones((24, 83))
    flags[2, 82] = flags[6, 0] = 0
    return txt, visnum, flags, 24 * 30 + 11


def test_selection_uses_published_mask_all_leads_and_excludes_partial_epochs():
    starts, counts = b._select(*_scoring())
    # Eligible indices 1,3,5,7,8,9,...,23. Take zero-based ranks 1,3,...,19.
    assert starts.tolist() == [i * 30 for i in (3, 7, 9, 11, 13, 15, 17, 19, 21, 23)]
    assert counts == {"completeN3": 23, "artifactFreeN3": 21, "eligibleN3": 20, "selected": 10}


def test_selection_rejects_bad_timing_staging_masks_or_small_sample():
    txt, visnum, flags, seconds = _scoring()
    for bad in (txt.replace("\t0\t", "\t1\t"), txt.replace("N2", "N3"), txt.replace("N3", "N4")):
        with pytest.raises(ValueError):
            b._select(bad, visnum, flags, seconds)
    for bad in (flags.T, flags[:-1], flags * 2, flags * 0):
        with pytest.raises(ValueError):
            b._select(txt, visnum, bad, seconds)
    with pytest.raises(ValueError):
        b._select(txt, visnum, flags, seconds + 30)


def _make_edf(path, seconds=50):
    """Artificial reversed montage, per-channel gains, and a slow ancillary signal."""
    labels = [*b.sm.SCALP[::-1], "AUX"]
    n = len(labels)
    size = 256 * (1 + n)
    header = bytearray(b" " * 256)
    header[184:192] = f"{size:<8}".encode()
    header[192:197] = b"EDF+C"
    header[236:] = f"{seconds:<8}{1:<8}{n:<4}".encode()
    header.extend(b" " * (256 * n))
    fs = b.PLAN["sourceHz"]
    values = np.random.default_rng(99).integers(-300, 300, (seconds, 19, fs), dtype="<i2")
    for i, name in enumerate(labels):
        gain = i + 1
        for offset, width, value in ((0, 16, name), (96, 8, "uV"), (104, 8, 1 - 500 * gain),
                                     (112, 8, 1 + 500 * gain), (120, 8, -1000), (128, 8, 1000),
                                     (216, 8, 3 if name == "AUX" else fs)):
            a = 256 + n * offset + i * width
            header[a:a+width] = f"{value:<{width}}".encode()
    with path.open("wb") as f:
        f.write(header)
        for record in values:
            f.write(record.tobytes())
            f.write(b"\0" * 6)
    return values


def test_continuous_edf_rescales_reorders_and_crops_after_filtering(tmp_path):
    path = tmp_path / "control.edf"
    raw = _make_edf(path)
    edf = b._ContinuousEDF(path)
    actual = edf.read_uv(7, 10)
    expected = raw[7:10].transpose(1, 0, 2).reshape(19, -1)
    expected = 1 + expected * np.arange(1, 20)[:, None] / 2
    np.testing.assert_array_equal(actual, expected[::-1])
    with pytest.raises(ValueError):
        edf.read_uv(-1, 2)
    got = b._score_edf(edf, [10])
    continuous = b.resample_poly(edf.read_uv(0, 50), 256, 1000, axis=-1)
    reference = b.sm.spatial_metrics(continuous, b.sm.SCALP, 256, starts=[2560])
    assert got == pytest.approx(reference)
    json.dumps(got, allow_nan=False)


@pytest.mark.parametrize("failure", ["unit", "duration", "discontinuous", "truncated"])
def test_edf_rejects_unknown_units_geometry_breaks_and_partial_files(tmp_path, failure):
    path = tmp_path / "control.edf"
    _make_edf(path, seconds=1)
    with path.open("r+b") as f:
        if failure == "truncated":
            f.truncate(256 * 21)
        else:
            offset, value = {"unit": (256 + 20 * 96, b"mV"),
                             "duration": (244, b"2"), "discontinuous": (192, b"EDF+D")}[failure]
            f.seek(offset)
            f.write(value)
    with pytest.raises(ValueError):
        b._ContinuousEDF(path)


def test_multi_gigabyte_edf_length_does_not_overflow_on_windows(tmp_path, monkeypatch):
    path = tmp_path / "control.edf"
    _make_edf(path, seconds=1)
    seconds, width = 150000, 19 * 1000 + 3
    with path.open("r+b") as f:
        f.seek(236)
        f.write(f"{seconds:<8}".encode())
    # Simulate the large file without allocating its data.
    large = Mock(open=path.open)
    large.stat.return_value.st_size = 256 * 21 + 2 * width * seconds
    mapper = Mock()
    monkeypatch.setattr(np, "memmap", mapper)
    b._ContinuousEDF(large)
    assert mapper.call_args.kwargs["shape"] == (seconds, width)


def test_comparison_balances_recordings_pairs_seeds_and_checks_identity(monkeypatch):
    def row(value):
        return {**{f"{band}_share_{lead}": value / 100 for band in ("delta", "sigma")
                   for lead in b.sm.SCALP}, "effective_rank": value, "undefined": None}

    calls = []

    def generate(pair):
        calls.append(pair)
        return {"montageSha256": b._identity()["montageSha256"]}, row(pair[1] - 74200)

    monkeypatch.setattr(b, "_generate", generate)
    sim = b.synthetic()
    assert calls == [(m, s) for m in ("reference", "hmc-v3", "hmc-v4") for s in range(74201, 74207)]
    real = {"identity": b._identity(), "source": b.PLAN["source"],
            "recordings": [row(i) for i in [1., 2., 10.]], "screening": [{"selected": 10}] * 3}
    report = b.compare(real, sim)
    arm = report["models"]["reference"]
    assert arm["syntheticMinusHuman"]["effective_rank"] == 1.5
    assert arm["meanAbsoluteShareDifference"]["delta"] == pytest.approx(.015)
    assert arm["syntheticMinusHuman"]["undefined"] is None
    json.dumps(report, allow_nan=False)
    sim["identity"]["planSha256"] = "different"
    with pytest.raises(ValueError):
        b.compare(real, sim)
