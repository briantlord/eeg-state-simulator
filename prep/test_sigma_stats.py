"""Independent checks of paired ablations and signed night-change shares."""
import json

import numpy as np
import pytest
from scipy.stats import spearmanr

from .reference import sigma_stats as stats


def _rows():
    result = []
    for i, second in enumerate((5, 2, 2, 4, 7)):
        for j, f in enumerate((1+i, second)):
            p = (1+i) * (1+j)
            conditions = {k: [f, p] for k in stats.CONDITIONS}
            conditions["noSpindles"] = [5-i if j else i+1, p+j]
            components = {
                "background": [f+i*j, p*.5], "spindles": [f*.25, p],
                "other": [1, 0], "spindleCross": [-f*.25, -p*.5],
                "otherCross": [-1-i*j, 0],
            }
            result.append(dict(participantSeed=100+i, seed=200+2*i+j,
                               counts=dict(fast=3, slow=2, other=20),
                               conditions=conditions, components=components))
    return result


def test_signed_shares_and_paired_conditions():
    rows = _rows()
    out = stats.summarize(rows, seed=10, draws=159)
    assert out == stats.summarize(rows[::-1], seed=10, draws=159)
    assert out["profiles"] == 5
    full = out["conditions"]["full"]
    assert full["level"] == [3, 4.5]
    assert full["spread"] == [1.5, 3]
    assert full["change"] == [1, 3]
    assert full["rho"][1] == 1
    assert full["deltaRho"][1]["estimate"] == 0
    removed = out["conditions"]["noSpindles"]
    assert removed["rho"] == [-1, 1]
    assert removed["deltaChange"][1]["interval"] == [1, 1]
    # The signed changes in background can explain more than 100% on their own.
    observed = np.array([[item["estimate"] for item in out["shares"][k]] for k in stats.GROUPS])
    assert observed[:, 0] == pytest.approx([1 + 6/21, .25, 0, -.25, -6/21])
    assert observed[:, 1] == pytest.approx([.5, 1, 0, -.5, 0])
    assert observed.sum(axis=0) == pytest.approx(np.ones(2))


def test_whole_participant_bootstrap_matches_manual_calculations_with_ties():
    out = stats.summarize(_rows(), seed=23, draws=141)
    manual = [[], [], []]
    for idx in np.random.default_rng(23).integers(5, size=(141, 5)):
        a, b = idx+1, np.array([5, 2, 2, 4, 7])[idx]
        c = 5-idx
        if np.ptp(a) and np.ptp(b):
            manual[0].append(spearmanr(a, c).statistic-spearmanr(a, b).statistic)
        manual[1].append(np.median(abs(c-a))-np.median(abs(b-a)))
        if np.any(b != a):
            manual[2].append(np.dot(b-a, b-a+idx) / np.dot(b-a, b-a))
    removed = out["conditions"]["noSpindles"]
    for actual, expected in zip((removed["deltaRho"][0], removed["deltaChange"][0],
                                 out["shares"]["background"][0]), manual, strict=True):
        assert actual["interval"] == pytest.approx(np.percentile(expected, [2.5, 97.5]))
        assert actual["valid"] == len(expected)


def test_zero_change_or_constant_power_is_not_a_finite_share_or_correlation():
    rows = _rows()
    for row in rows:
        row["conditions"]["full"][0] = 1.
        for key in stats.GROUPS:
            row["components"][key][0] = float(key == "background")
    result = stats.summarize(rows, seed=0, draws=8)
    empty = {"estimate": None, "interval": None, "valid": 0}
    assert result["conditions"]["full"]["rho"][0] is None
    assert all(x["deltaRho"][0] == empty for x in result["conditions"].values())
    assert all(x[0] == empty for x in result["shares"].values())
    json.dumps(result, allow_nan=False)


@pytest.mark.parametrize("edit", [
    lambda r: r.pop(),
    lambda r: r[0].update(seed=201),
    lambda r: r[0].update(seed=103),
    lambda r: r[0].update(participantSeed=True),
    lambda r: r[0]["counts"].update(other=-1),
    lambda r: r[0]["conditions"].pop("noGain"),
    lambda r: r[0]["conditions"].update(noFast=[2]),
    lambda r: r[0]["conditions"].update(noEvents=[-1, 3]),
    lambda r: r[0]["components"].update(background=[True, 1.]),
    lambda r: r[0]["components"].update(other=[2, 7]),
    lambda r: r[0]["components"].update(spindleCross=[np.inf, 1]),
])
def test_invalid_observations(edit):
    rows = _rows()
    edit(rows)
    with pytest.raises(ValueError):
        stats.summarize(rows, seed=0, draws=1)


@pytest.mark.parametrize(("seed", "draws"), [(0, 0), (False, 12), (2**32, 3), (5, 0.1)])
def test_invalid_bootstrap(seed, draws):
    with pytest.raises(ValueError):
        stats.summarize(_rows(), seed=seed, draws=draws)
