"""Direct voltage counterfactuals, aggregation, input locks and offline replay."""
from itertools import combinations
import subprocess

import numpy as np
import pytest

from .reference import sigma_evaluate as panel
from .reference import sigma_report as report
from .reference.spectral_fit import read


def _row(voltages):
    x = np.asarray(voltages, dtype=float)
    powers = [v**2 for v in x.T] + [2*a*b for a, b in combinations(x.T, 2)]
    return dict(participantSeed=1, seed=2, counts={"fast": 1, "slow": 1, "other": 1},
                terms=np.repeat(np.stack(powers, axis=-1)[:, None], 2, axis=1))


def test_signed_interactions_and_component_filters():
    raw = _row([[2, 1, -3, 1, 1]]*10)
    result, _ = report.night(raw)
    observed = result["conditions"]
    for k, value in dict(full=4, noFast=25, noSlow=1, noSpindles=16, noOther=1,
                         noEvents=9, noGain=0, noSpindleCross=20, gainOnly=4).items():
        assert observed[k] == pytest.approx([value, value])
    for k, value in dict(background=9, spindles=4, other=1, spindleCross=-16, otherCross=6).items():
        np.testing.assert_allclose(result["components"][k], [value, value], atol=1e-12, rtol=0)


def test_each_removal_reranks_epochs_but_full_accounting_uses_common_middle_epochs():
    data = _row([[i, 0, 10-i, 0, 0] for i in range(10)])
    result, _ = report.night(data)
    # All ten full powers tie. The gain term receives equal weight across ties.
    assert result["components"]["background"] == pytest.approx([28.5, 28.5])
    assert result["conditions"]["noSpindles"] == [20.5, 20.5]
    data = _row([[i, 0, (30 if i == 0 else 0), 0, 0] for i in range(10)])
    med, _ = report.night(data)
    avg, _ = report.night(data, average=True)
    assert med["conditions"]["full"] == [30.5, 30.5]
    assert med["conditions"]["noSpindles"] == [20.5, 20.5]
    assert avg["conditions"]["full"] == [118.5, 118.5]
    assert avg["conditions"]["noSpindles"] == [28.5, 28.5]


def test_invalid_cross_terms():
    data = _row([[1, 1, 0, 0, 0]]*10)
    data["terms"][0, 1, 5] = 2.1
    with pytest.raises(ValueError, match="Inconsistent"):
        report.night(data)


@pytest.mark.parametrize("override", [dict(participantStart=79101), dict(recordingStart=78201),
                                      dict(bootstrapSeed=81201), dict(stage="n2"), dict(fs=128)])
def test_reject_reused_seeds_and_wrong_settings(override):
    with pytest.raises(ValueError, match="study design"):
        panel.jobs({**panel.PLAN, **override})


def test_every_condition_matches_direct_signal_calculation(tmp_path):
    # An independent time-domain check of the 15-term reconstruction.
    job = panel.jobs()[0]
    folder = tmp_path/"case"
    subprocess.run(["node", "--experimental-strip-types", "--no-warnings", str(panel.PANEL),
                    str(job[1]), str(job[0]), str(folder)], cwd=panel.ROOT, check=True)
    row = panel.measure(folder, job)
    x = np.fromfile(folder/"parts.f64", dtype="<f8").reshape(6, 2, panel.N)
    gain, residual, fast, slow, other, base = x
    full = base + fast + slow + other
    signals = dict(full=full, noFast=full-fast, noSlow=full-slow,
                   noOther=full-other, noSpindles=base+other, noEvents=base,
                   noGain=full-gain, gainOnly=gain)
    powers = {k: panel.power._welch(v[None])[0] for k, v in signals.items()}
    powers["noSpindleCross"] = powers["noSpindles"] + panel.power._welch((fast+slow)[None])[0]
    for average in (False, True):
        result, _ = report.night(row, average=average)
        aggregate = np.mean if average else np.median
        assert result["conditions"].keys() == powers.keys()
        for key, observed in powers.items():
            np.testing.assert_allclose(result["conditions"][key], aggregate(observed, axis=0),
                                       rtol=0, atol=1e-9)
    with (folder/"parts.f64").open("r+b") as f:
        first = f.read(1)
        f.seek(0)
        f.write(bytes([first[0] ^ 1]))
    with pytest.raises(ValueError, match="Component EEG changed"):
        panel.measure(folder, job)


def test_saved_identity_and_order():
    data = read(panel.ARCHIVE/"records.json")
    panel.validate(data)
    records = data["records"]
    with pytest.raises(ValueError, match="participant or recording"):
        panel.validate({**data, "records": records[::-1]})
    with pytest.raises(ValueError, match="layout"):
        panel.validate({**data, "parts": data["parts"][::-1]})
    records[1]["terms"][0][0][3] += 0.01
    with pytest.raises(ValueError, match="Changed"):
        panel.validate(data)


def test_offline_reports_reproduce_without_node(monkeypatch):
    monkeypatch.setattr(subprocess, "run", lambda *a, **kw: pytest.fail("Ran synthesis during replay"))
    result = report.replay(panel.ARCHIVE)
    assert len(result["nights"]) == 128
    assert result["postHoc"]["largestFrontalChange"] == 81147
    assert result["postHoc"]["omittedProfileFrontalDeltaRho"]["noSlow"][0] > 0
    assert max(result["checks"].values()) <= 1e-9
    for k in ("summary", "meanSensitivity"):
        stats = result[k]
        assert len(stats["conditions"]) == 9 and len(stats["termShares"]) == 15
        assert stats["profiles"] == 64
        for lead in (0, 1):
            assert sum(group[lead]["estimate"] for group in stats["shares"].values()) == pytest.approx(1)
