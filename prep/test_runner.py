"""Tests for the runner's refusals and its status discipline.

The runner is what makes the gates trustworthy, so the things it REFUSES to do matter as much
as the things it does. Each refusal below is tested against a planted violation -- the same
discipline the harness applies to gates, applied to the harness.
"""
from __future__ import annotations

import json
import sys
import textwrap
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from threading import Barrier
from types import SimpleNamespace

import pytest

from . import registry as R, report, runner
from .gates import GATE_LEDGER, LEDGER_ORDER, NULL_CRITERIA
from .runner import PreflightError, _topological, preflight
from .spec import (
    CategoricalMetric,
    DigestMetric,
    GateResult,
    GateSpec,
    ScalarMetric,
    Status,
)


# ------------------------------------------------------------ status discipline


def test_record_is_never_green():
    """A record-only result must not read as a pass anywhere in the pipeline."""
    assert Status.RECORD.is_green is False
    assert Status.PASS.is_green is True
    for s in (Status.SKIPPED, Status.UNAVAILABLE, Status.FAIL, Status.ERROR):
        assert s.is_green is False, f"{s} must not be green"


def test_non_pass_statuses_block_dependents():
    """"If a gate fails, refuse to evaluate its dependents." Unavailable and skipped block too:
    an unevaluated dependency is not a satisfied one."""
    assert Status.PASS.blocks_dependents is False
    assert Status.RECORD.blocks_dependents is False
    for s in (Status.FAIL, Status.ERROR, Status.UNAVAILABLE, Status.SKIPPED):
        assert s.blocks_dependents is True, f"{s} must block dependents"


def test_class_and_status_are_separate_concepts():
    """Class U means 'no recovery check can ever exist'. A missing install is status
    UNAVAILABLE. Collapsing them makes an uninstalled dependency indistinguishable from a gate
    that can never validate anything."""
    assert "U" not in {s.value for s in Status}
    assert Status.UNAVAILABLE.value == "UNAVAILABLE"


# ----------------------------------------------------------------- ledger shape


def test_ledger_order_is_a_valid_topological_order():
    seen: set[str] = set()
    for gid in LEDGER_ORDER:
        for dep in GATE_LEDGER[gid].depends_on:
            assert dep in seen, f"{gid} precedes its dependency {dep}"
        seen.add(gid)


def test_ledger_covers_every_gate():
    assert set(LEDGER_ORDER) == set(GATE_LEDGER)


def test_g2_is_the_root():
    """Harness section 7's graph starts at seed/RNG and golden baselines presuppose
    determinism, so G2 must depend on nothing and everything else must depend on it."""
    assert GATE_LEDGER["G2"].depends_on == ()
    for gid, spec in GATE_LEDGER.items():
        if gid != "G2":
            assert "G2" in spec.depends_on, f"{gid} does not depend on G2"


def test_g2_is_failable():
    """Build Plan section 9 groups G2 with the record-only gates, but bit-identity has no
    distribution to record and a determinism gate that cannot fail is worthless."""
    assert GATE_LEDGER["G2"].failable is True


def test_record_only_gates_are_the_expected_ones():
    record_only = {g for g, s in GATE_LEDGER.items() if not s.failable}
    assert record_only == {"G1a", "G1b", "G3", "G5"}


def test_no_failable_gate_rests_on_an_invented_criterion():
    """Harness section 1's circularity rule, as a property of the ledger itself."""
    for gid, spec in GATE_LEDGER.items():
        if spec.failable and spec.criterion_key:
            standing = R.standing(spec.criterion_key)
            assert standing != "invented", (
                f"{gid} is failable but its criterion {spec.criterion_key!r} is invented"
            )


def test_topological_filter_preserves_order():
    assert _topological(["G1a", "G2"]) == ["G2", "G1a"]
    assert _topological(["G4", "G2", "G6"]) == ["G2", "G4", "G6"]


# ------------------------------------------------------------------- preflight


def test_preflight_passes_on_the_real_tree():
    gates, nulls = preflight(strict_ledger=False)
    assert "G2" in gates and "G2" in nulls


@pytest.fixture
def plant(tmp_path, monkeypatch):
    """Discover planted modules in a temporary package alongside real ledger entries."""
    from . import gates

    monkeypatch.setattr(gates, "__path__", [str(tmp_path), *gates.__path__])
    planted = []

    def write(name, body):
        assert not hasattr(gates, name)
        (tmp_path / (name + ".py")).write_text(textwrap.dedent(body), encoding="utf8")
        planted.append(name)

    yield write
    for name in planted:
        sys.modules.pop("prep.gates." + name, None)
        vars(gates).pop(name, None)


def test_preflight_refuses_a_gate_with_no_null(plant):
    """"Never merge a gate without its null" -- enforced, not remembered."""
    plant("zz_orphan", '''
        from ..spec import GateSpec
        SPEC = GateSpec(id="G9", title="orphan", gate_class="C",
                        runtime_tier="fast", failable=True)
        def run(seeds, params): ...
    ''')
    with pytest.raises(PreflightError, match="has no matched null"):
        preflight(strict_ledger=False)


def test_preflight_refuses_a_module_without_a_spec(plant):
    plant("zz_nospec", '''
        def run(seeds, params): ...
    ''')
    with pytest.raises(PreflightError, match="declares no module-level SPEC"):
        preflight(strict_ledger=False)


def test_preflight_refuses_a_gate_disagreeing_with_the_frozen_ledger(plant):
    """The ledger is frozen because the source documents disagree three ways on the gate set."""
    plant("zz_g2_dup", '''
        from ..spec import GateSpec
        SPEC = GateSpec(id="G2", title="determinism, but record-only", gate_class="C",
                        runtime_tier="fast", failable=False)
        def run(seeds, params): ...
    ''')
    # Two modules claiming G2 is caught first, which is itself the right refusal.
    with pytest.raises(PreflightError, match="claim gate G2"):
        preflight(strict_ledger=False)


def test_preflight_accepts_the_completed_ledger():
    """Every ledger entry now has a module and a matched null, so strict preflight must pass.

    This is the assertion that lets `npm run verify` drop `--allow-partial`. If it ever fails,
    the build has lost a gate and must refuse to run rather than quietly test less.
    """
    preflight(strict_ledger=True)


def test_preflight_refuses_a_ledger_gate_with_no_module(monkeypatch):
    """Without --allow-partial, a ledger entry nobody implements is a refusal rather than a
    silently smaller test set.

    PLANTED, NOT INHERITED. The original version of this test simply called
    `preflight(strict_ledger=True)` and expected a raise -- which passed only because the gate
    set was incomplete at the time it was written. Completing the ledger turned a real
    assertion into a failing one, and the mechanism it meant to test had never been exercised
    on its own. It now plants a ledger entry with no module, so it tests the refusal rather
    than the state of the repository.
    """
    monkeypatch.setitem(
        GATE_LEDGER,
        "G9",
        GateSpec(id="G9", title="a gate nobody wrote", gate_class="C",
                 runtime_tier="fast", failable=True, criterion_key="gate_determinism"),
    )
    with pytest.raises(PreflightError, match="no module implements"):
        preflight(strict_ledger=True)


# ---------------------------------------------------------------------- metrics


def test_scalar_metric_reports_median_and_iqr():
    m = ScalarMetric(per_seed={i: float(i) for i in range(1, 9)})
    assert m.median == 4.5
    assert m.iqr > 0
    assert "median" in m.summary()


def test_digest_metric_counts_distinct():
    m = DigestMetric(per_seed={1: "a", 2: "a", 3: "b"})
    assert "2 distinct" in m.summary()


def test_categorical_metric_match_fraction():
    m = CategoricalMetric(per_seed={1: "Cz", 2: "C3", 3: "O1"}, expected=["C3", "C4", "Cz"])
    assert m.match_fraction == pytest.approx(2 / 3)


def test_gate_result_defaults_to_positive_arm():
    r = GateResult(spec=GATE_LEDGER["G2"], status=Status.PASS)
    assert r.arm == "positive"


# -------------------------------------------------------- coverage and safety


@pytest.mark.parametrize("changes", [
    {"failable": False}, {"criterion_key": None}, {"criterion_key": "gate_determinism"},
    {"criterion_inputs": ()}, {"criterion_inputs": ("missing_fixture",)},
])
def test_nulls_cannot_silently_lose_their_verdict_or_criterion(monkeypatch, changes):
    from .nulls import g5_aasm_n3 as null
    assert set(NULL_CRITERIA) == set(GATE_LEDGER)
    monkeypatch.setattr(null, "SPEC", replace(null.SPEC, **changes))
    with pytest.raises(PreflightError, match="null G5 disagrees"):
        preflight()


def test_positive_criterion_must_match_ledger(monkeypatch):
    from .gates import g2_determinism as gate
    monkeypatch.setattr(gate, "SPEC", replace(gate.SPEC, criterion_key=None))
    with pytest.raises(PreflightError, match="gate G2 disagrees"):
        preflight()


def test_g2_null_requires_two_distinct_seeds_before_touching_disk(tmp_path):
    from .nulls import g2_determinism as null
    for seeds in ([], [1], [1, 1], [1] * 5 + [2]):
        with pytest.raises(ValueError, match="two distinct seeds"):
            null.run(seeds, {"out_root": tmp_path})
    assert not list(tmp_path.iterdir())


def test_direct_gate_call_refuses_preexisting_directory(tmp_path):
    from .gates import g2_determinism as gate
    marker = tmp_path / "g2" / "unrelated"
    marker.parent.mkdir()
    marker.write_text("untouched")
    with pytest.raises(FileExistsError):
        gate.run([1000, 1001], {"out_root": tmp_path})
    assert marker.read_text() == "untouched"


def _coverage_fixture(n):
    """Seed counts from the six-seed CI protocol, independently of the report logic."""
    positives, nulls = preflight()
    rows = []
    for key in LEDGER_ORDER:
        for arm, table in (("positive", positives), ("null", nulls)):
            spec = table[key].SPEC
            count = {"G2": min(n, 5), "G4": 12, "G6": 1}.get(key, n)
            if arm == "null" and key in ("G1a", "G1b"):
                count = 12
            rows.append(GateResult(
                spec=spec, arm=arm, status=Status.PASS if spec.failable else Status.RECORD,
                metric=ScalarMetric({1000 + i: float(i) for i in range(count)}),
            ))
    return rows


def _report(rows, n=6, strict=True):
    return report.build_report(
        rows, generator_version="fixture", registry_digest="fixture",
        toolchain_fingerprint="", tools={}, runtime_tier="all",
        requested_ids=LEDGER_ORDER, requested_seed_count=n, strict_ledger=strict,
    )


def test_release_requires_exact_arms_and_actual_seed_ids():
    rows = _coverage_fixture(6)
    full = _report(rows)
    assert full["verdict"] == "PASS"
    assert full["coverage"]["release_eligible"] is True
    assert full["coverage"]["executed_arm_count"] == full["coverage"]["expected_arm_count"] == 14
    assert {g["actual_seed_count"] for g in full["gates"]} == {1, 5, 6, 12}
    assert _report(_coverage_fixture(20), 20)["verdict"] == "PASS"
    assert _report(_coverage_fixture(5), 5)["verdict"] == "PARTIAL"
    assert _report(rows, strict=False)["verdict"] == "PARTIAL"
    for incomplete in (rows[:2], rows[:-1], [*rows[:-1], rows[0]]):
        assert _report(incomplete)["verdict"] == "PARTIAL"
    rows[0].metric.per_seed[999] = rows[0].metric.per_seed.pop(1001)
    report_bad_seed = _report(rows)
    assert report_bad_seed["verdict"] == "PARTIAL"
    assert not report_bad_seed["gates"][0]["seeds_match"]


@pytest.fixture
def diagnostic(monkeypatch):
    """Exercise real runner orchestration with lightweight gate bodies."""
    def run(seeds, params):
        return DigestMetric({s: str(s) for s in seeds}), True, "", {}

    positive = SimpleNamespace(SPEC=GATE_LEDGER["G2"], run=run)
    negative = SimpleNamespace(SPEC=GATE_LEDGER["G2"], run=run)
    monkeypatch.setattr(runner, "preflight", lambda **kw: ({"G2": positive}, {"G2": negative}))
    monkeypatch.setattr(runner.toolprobe, "probe_all", lambda: {})
    monkeypatch.setattr(runner.toolprobe, "fingerprint", lambda: "test")
    return positive


def test_single_seed_g2_never_claims_a_passing_null_or_release(diagnostic, tmp_path, monkeypatch):
    scratch = tmp_path / "scratch"
    monkeypatch.setenv("EEGSIM_WORK_ROOT", str(scratch))
    assert runner.main(["--only", "G2", "--seeds", "1", "--out", str(tmp_path)]) == 1
    obj = json.loads((tmp_path / "report.json").read_text(encoding="utf8"))
    assert obj["verdict"] == "INCOMPLETE"
    assert obj["gates"][1]["status"] == "SKIPPED"
    assert obj["coverage"]["executed_arms"] == ["G2"]
    assert obj["coverage"]["requested_ids"] == ["G2"]
    assert not obj["coverage"]["release_eligible"]
    assert "Release eligible NO" in (tmp_path / "report.txt").read_text(encoding="utf8")
    assert not list(scratch.iterdir())


def test_overlapping_runs_keep_both_reports_and_unrelated_files(diagnostic, tmp_path):
    work, out = tmp_path / "work", tmp_path / "out"
    marker = work / "g2" / "precious"
    marker.parent.mkdir(parents=True)
    marker.write_text("untouched")
    original, barrier = diagnostic.run, Barrier(2, timeout=10)

    def synchronized(seeds, params):
        path = params["out_root"] / "g2"
        path.mkdir()
        (path / "n").write_text(str(len(seeds)))
        barrier.wait()
        return original(seeds, params)

    diagnostic.run = synchronized
    argv = ["--work", str(work), "--out", str(out), "--only", "G2", "--seeds"]
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert list(pool.map(lambda n: runner.main(argv + [n]), ["2", "3"])) == [0, 0]
    assert marker.read_text() == "untouched"
    reports = list((out / "runs").glob("*/report.json"))
    assert len(reports) == 2
    for path in reports:
        data = json.loads(path.read_text(encoding="utf8"))
        job = data["job_id"]
        assert job == path.parent.name
        assert job in path.with_suffix(".txt").read_text(encoding="utf8")
        assert data["verdict"] == "PARTIAL" and data["coverage"]["executed_arm_count"] == 2
        assert (work / job / "g2" / "n").read_text() == str(data["coverage"]["requested_seed_count"])
    latest = json.loads((out / "report.json").read_text(encoding="utf8"))
    assert latest["job_id"] in (out / "report.txt").read_text(encoding="utf8")


def test_reports_preserve_unrelated_output_names(tmp_path):
    original = tmp_path / "report.json"
    original.write_text("not owned by the runner")
    archive, _ = report.write_report(tmp_path, _report(_coverage_fixture(6)))
    assert original.read_text() == "not owned by the runner"
    assert json.loads(archive.read_text(encoding="utf8"))["verdict"] == "PASS"
