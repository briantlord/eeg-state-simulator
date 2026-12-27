"""Offline checks of the two-night Sleep-EDF selection and measurement contract."""
from hashlib import sha256
from types import SimpleNamespace
import json

import numpy as np
import pytest

from .reference import fetch_repeat_nights as fetcher, repeat_nights as rn
from .reference.spatial_metrics import SCALP


def annotation(stages, duration):
    seconds = np.asarray(duration) * 30
    return SimpleNamespace(onset=np.r_[0, np.cumsum(seconds)[:-1]], duration=seconds,
                           description=["Sleep stage " + s for s in stages])


def test_n3_midpoint_selection_and_contiguous_tie():
    record = annotation("W3423?", [2, 6, 6, 1, 12, 10])
    result = rn._select(record, 27*30*100)
    assert result["eligible"] == 24 and result["longest"] == 12
    assert result["contiguous"] == list(range(90, 390, 30))
    assert result["primary"] == [30*j for j in (3, 5, 8, 10, 12, 16, 18, 21, 23, 25)]
    a = rn._select(annotation("323", [7, 1, 4]), 12*30*100)
    assert len(a["primary"]) == 10 and not a["contiguous"]
    b = rn._select(annotation("3", [9]), 9*30*100)
    assert not b["primary"] and not b["contiguous"]


def test_invalid_epoch_grid_and_missing_signal():
    with pytest.raises(ValueError):
        rn._select(annotation("3", [11]), 10*30*100)
    with pytest.raises(ValueError):
        rn._select(annotation("W3", [1.5, 12]), 13*30*100)
    with pytest.raises(ValueError):
        rn._select(annotation("N", [12]), 12*30*100)
    with pytest.raises(ValueError):
        rn._night(np.zeros((10, 2, 3000)))


def test_measured_power_on_synthetic_virtual_electrodes():
    t = np.arange(300*256) / 256
    x = np.zeros((len(SCALP), len(t)))
    x[SCALP.index("Fp1")] = 16*np.sin(2*np.pi*2*t)
    x[SCALP.index("Cz")] = 4*np.sin(2*np.pi*13*t)
    x[SCALP.index("Pz")] = 4*np.cos(2*np.pi*2*t)
    x[SCALP.index("O2")] = 16*np.sin(2*np.pi*13*t)
    out = rn.synthetic(x, SCALP)
    assert set(out) == set(rn.KEYS)
    assert out["frontal_delta_uv2"] == pytest.approx(32, rel=.006)
    assert out["frontal_sigma_uv2"] == pytest.approx(8, rel=.006)
    assert out["posterior_total_uv2"] == pytest.approx(40, rel=.006)
    assert out["delta_ap_db"] == pytest.approx(10 * np.log10(4), abs=.01)
    assert out["sigma_ap_db"] == pytest.approx(-10 * np.log10(4), abs=.01)
    # A common reference cancels, and neither mastoid contributes.
    extended = np.vstack([x, np.ones((2, len(t)))]) + np.cos(2*np.pi*t)
    shifted = rn.synthetic(extended[::-1], (*SCALP, "A1", "A2")[::-1])
    assert shifted == pytest.approx(out)
    with pytest.raises(ValueError):
        rn.synthetic(x[:, :-1], SCALP)
    with pytest.raises(ValueError):
        rn.synthetic(x, SCALP[:-1] + (SCALP[0],))
    with pytest.raises(ValueError):
        rn.synthetic(x, SCALP, 100)


def test_two_night_dispersion_ranks_and_missing():
    pairs = [[dict.fromkeys(rn.KEYS, x), dict.fromkeys(rn.KEYS, x+2)]
             for x in [10, 20, 30, 30, 50]]
    result = rn.summarize(pairs)["delta_ap_db"]
    assert result["n"] == 5
    assert result["between_iqr"] == 10
    assert result["within_iqr"] == 1
    assert result["median_abs_change"] == 2
    assert result["spearman"] == 1
    assert result["spearman_interval"] == [1., 1.]
    assert 0 < result["valid_resamples"] < rn.PLAN["draws"]
    for first, _ in pairs:
        first["sigma_ap_db"] = 1
    constant = rn.summarize(pairs)["sigma_ap_db"]
    assert constant["spearman"] is None and constant["spearman_interval"] is None
    assert constant["valid_resamples"] == 0
    pairs[0][1]["delta_ap_db"] = None
    with pytest.raises(ValueError):
        rn.summarize(pairs)


def test_incomplete_pair_keeps_only_the_valid_cohort(monkeypatch):
    monkeypatch.setattr(rn, "roster", lambda: ["A", "B", "C"])
    def night(i):
        return {"night": i, "selection_s": {"primary": [0]}, "measures": {"primary": dict.fromkeys(rn.KEYS, i)}}
    rows = [{"subject": s, "nights": [night(1), night(2)]} for s in rn.roster()]
    rows[1]["nights"][1]["measures"].clear()
    with pytest.raises(ValueError, match="disagree"):
        rn._cohort(rows, "primary")
    rows[1]["nights"][1]["selection_s"]["primary"] = []
    result = rn._cohort(rows, "primary")
    assert result["included"] == ["A", "C"]
    assert result["excluded"]["B"]["nights"] == [2]


def test_manifest_and_recipe_lock(tmp_path, monkeypatch):
    from .reference import traveling_fit
    assert len(fetcher.roster()) == 20 and "SC413" not in fetcher.roster()
    path = tmp_path / fetcher.MANIFEST
    path.write_text("forged", encoding="ascii")
    with pytest.raises(ValueError):
        fetcher.inventory(tmp_path)
    model = tmp_path / "model.json"
    model.write_text(json.dumps({"stage": "development", "id": "traveling-v6", "recipe": {"a": 1}}))
    monkeypatch.setattr(traveling_fit, "MODEL", model)
    with pytest.raises(ValueError):
        rn.evaluate(tmp_path, sha256(model.read_bytes()).hexdigest())
    with pytest.raises(ValueError):
        rn.evaluate(tmp_path, "0"*64)


def test_sleep_cassette_reader_bipolar_channels_and_units(tmp_path):
    """A staged two-lead EDF fixture, independent of all downloaded observations."""
    def header(signals, duration, count, extra):
        def field(value, width):
            encoded = str(value).encode("ascii")
            assert len(encoded) <= width
            return encoded.ljust(width)

        n = len(signals)
        main = [0, "X", "X", "22.06.89", "20.00.00", 256 * (1+n), extra, count, duration, n]
        fixed = b"".join(field(v, w) for v, w in zip(main, (8,80,80,8,8,8,44,8,8,4), strict=True))
        parts = [(label, "", unit, -32768, 32767, -32768, 32767, "", samples, "")
                 for label, unit, samples in signals]
        return fixed + b"".join(field(v, w) for group, w in
                                zip(zip(*parts), (16,80,8,8,8,8,8,80,8,32), strict=True) for v in group)

    psg, hyp = tmp_path / "sim-PSG.edf", tmp_path / "sim-Hypnogram.edf"
    raw = np.random.default_rng(99).integers(-100, 100, size=(10, 2, 3000), dtype="<i2")
    psg.write_bytes(header([(lead, "uV", 3000) for lead in rn.LEADS], 30, 10, "") + raw.tobytes())
    tal = b"+0\x14\x14\0+0\x15300\x14Sleep stage 4\x14\0".ljust(100, b"\0")
    hyp.write_bytes(header([("EDF Annotations", "", 50)], 0, 1, "EDF+C") + tal)
    files = {("SC400", 1, kind): (p.name, rn.digest(p)) for kind, p in [("PSG", psg), ("Hypnogram", hyp)]}
    result = rn._record(tmp_path, files, "SC400", 1)
    assert result["selection_s"]["eligible"] == 10
    assert result["measures"]["primary"] == pytest.approx(rn._night(raw))
    assert result["measures"]["contiguous"] == result["measures"]["primary"]
