"""Independent checks of matched-night aggregation and profile resampling."""
import json

import numpy as np
import pytest
from scipy.stats import spearmanr

from .reference import pooled_stats as stats


def _rows():
    rows = []
    for i in range(5):
        for night in range(2):
            arms = {}
            for arm in stats.ARMS:
                # V9 has a deliberately different ordering on the second night.
                f = 2 + (4 - i if arm == "pooled-v9" and night else i)
                p = (2 + i) ** 2 * (1 + night)
                metrics = {k: 1. for k in stats.repeat.KEYS}
                metrics.update(frontal_sigma_uv2=f, posterior_sigma_uv2=p,
                               frontal_delta_uv2=i + 3 * night + 1, posterior_delta_uv2=6 + night,
                               sigma_ap_db=10 * np.log10(f / p))
                arms[arm] = {"metrics": metrics, "frontalGain": 2 + i, "posteriorGain": 2 + i}
            rows.append({"participantSeed": 100 + i, "seed": 200 + 2*i + night, "arms": arms})
    return rows


def test_summary_uses_matched_pairs_and_v8_definitions():
    rows = _rows()
    result = stats.summarize(rows, seed=13, draws=270)
    assert result == stats.summarize(rows[::-1], seed=13, draws=270)
    assert result["profiles"] == 5
    primary = result["arms"]["pooled-v9"]
    assert primary["location"][:2] == [4, 24]
    assert primary["between"][:2] == [0, 24]
    assert primary["within"][:2] == [2, 16]
    assert primary["ranks"][:2] == [-1, 1]
    assert primary["delta"] == [4.5, 6.5]
    reference = result["arms"]["adaptive-v7"]
    assert reference["gainPower"] == pytest.approx([1, 1])
    assert reference["correlation"] == pytest.approx(1)
    log_f = np.log([[2+i, 6-i] for i in range(5)]).mean(axis=1)
    log_p = np.log([[(2+i)**2, 2*(2+i)**2] for i in range(5)]).mean(axis=1)
    assert primary["correlation"] == pytest.approx(np.corrcoef(log_f, log_p)[0, 1])
    assert primary["gainPower"][0] == pytest.approx(np.corrcoef(log_f, np.log(np.arange(2, 7)))[0, 1])
    for arm, delta in result["differences"].items():
        assert arm != "pooled-v9"
        assert delta["location"][1]["interval"] == [0., 0.]
        assert delta["within"][0]["estimate"] == 2
        assert delta["ranks"][0]["estimate"] == -2
        assert delta["ranks"][0]["interval"] == pytest.approx([-2., -2.])
        assert delta["correlation"]["estimate"] == pytest.approx(primary["correlation"] - 1)


def test_percentiles_match_whole_profile_bootstrap_with_ties():
    rows = _rows()
    v9 = np.array([2., 6., 6., 5., 9.])
    v8 = np.array([3., 2., 4., 8., 5.])
    for i, row in enumerate(rows[1::2]):
        for arm, data in (("pooled-v9", v9), ("individual-v8", v8)):
            row["arms"][arm]["metrics"]["frontal_sigma_uv2"] = float(data[i])
    result = stats.summarize(rows, seed=12, draws=160)
    actual = result["differences"]["individual-v8"]["ranks"][0]
    expected = []
    for idx in np.random.default_rng(12).integers(5, size=(160, 5)):
        if min(np.ptp(a[idx]) for a in (v8, v9)):
            expected.append(spearmanr(idx, v9[idx]).statistic - spearmanr(idx, v8[idx]).statistic)
    assert actual["interval"] == pytest.approx(np.percentile(expected, [2.5, 97.5]))
    assert actual["valid"] == len(expected)


def test_constant_variables_have_no_correlation():
    rows = _rows()
    for row in rows:
        arm = row["arms"]["pooled-v9"]
        arm["metrics"]["frontal_sigma_uv2"] = 7.1
        arm["posteriorGain"] = 3.8
    result = stats.summarize(rows, seed=0, draws=100)
    assert result["arms"]["pooled-v9"]["correlation"] is None
    assert result["arms"]["pooled-v9"]["gainPower"] == [None, None]
    for delta in result["differences"].values():
        assert delta["correlation"] == {"estimate": None, "interval": None, "valid": 0}
        assert delta["ranks"][0] == {"estimate": None, "interval": None, "valid": 0}
    json.dumps(result, allow_nan=False)


@pytest.mark.parametrize("change", [
    lambda rows: rows.pop(),
    lambda rows: rows[0].update(seed=201),
    lambda rows: rows[0].update(seed=100),
    lambda rows: rows[0].update(participantSeed=True),
    lambda rows: rows[0]["arms"].pop("common-only"),
    lambda rows: rows[0]["arms"]["individual-v8"].update(frontalGain=0.),
    lambda rows: rows[0]["arms"]["pooled-v9"].update(posteriorGain=42.),
    lambda rows: rows[0]["arms"]["pooled-v9"]["metrics"].pop("delta_ap_db"),
    lambda rows: rows[1]["arms"]["adaptive-v7"]["metrics"].update(posterior_total_uv2=np.inf),
    lambda rows: rows[1]["arms"]["adaptive-v7"]["metrics"].update(frontal_sigma_uv2=-1.),
])
def test_reject_malformed_recording(change):
    rows = _rows()
    change(rows)
    with pytest.raises(ValueError):
        stats.summarize(rows, seed=0, draws=2)


@pytest.mark.parametrize("seed,draws", [(1, 0), (False, 5), (2**32, 2), (4, 2.5)])
def test_reject_invalid_bootstrap(seed, draws):
    with pytest.raises(ValueError):
        stats.summarize(_rows(), seed=seed, draws=draws)
