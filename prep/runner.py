"""The gate runner. Built before any individual gate, because it is what makes them trustworthy.

    python -m prep.runner --tier fast
    python -m prep.runner --tier all --seeds 20 --out prep/out/report

Use the per-job report paths printed by the command to identify its results.
Only full-ledger runs with at least six seeds and all scheduled measurements
can pass the release check. A successful selection or tier can exit zero as
PARTIAL. An unevaluated arm is INCOMPLETE and the command exits nonzero.

Responsibilities, from harness sections 1, 7 and 8:

  * the dependency graph, with dependents of a failure refused rather than evaluated
  * runtime tiering (fast < 2 min every commit, slow < 30 min nightly)
  * V/C/U printed beside every result, and never conflated with run status
  * one JSON artifact and one human summary per run

PREFLIGHT REFUSALS. The runner will not start if:

  * a module under gates/ has no counterpart under nulls/ -- "never merge a gate without its
    null" is enforced rather than remembered;
  * a failable gate's criterion row has standing `invented` -- harness section 1 forbids a
    pass criterion that is not derived, definitional, or from published ranges;
  * the modules on disk disagree with the frozen ledger in gates/__init__.py.

"REPORT THE EARLIEST FAILURE ONLY" -- disambiguated. The instruction is ambiguous between
topological and temporal order, and silent on independent siblings. Read temporally it hides
real bugs depending on scheduling; read as "exactly one failure" it hides a second, unrelated
root cause. Resolution: failures are reported in TOPOLOGICAL order, and only the DEPENDENTS of
a failed gate are suppressed. Two gates that do not depend on one another are independent root
causes and both are reported.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib
import os
import pkgutil
import re
import sys
import tempfile
import time
from contextlib import nullcontext
from pathlib import Path
from typing import Any, Iterable

from . import registry as R
from . import report as report_mod
from . import toolprobe
from .gates import FIRST_SEED, GATE_LEDGER, LEDGER_ORDER, NULL_CRITERIA
from .spec import GateResult, GateSpec, Status

_ROOT = Path(__file__).resolve().parent.parent


class PreflightError(RuntimeError):
    """The runner refuses to start. Never downgraded to a warning."""


def _exception_detail(exc: Exception) -> str:
    """Keep the exception and filesystem error, not a subprocess banner or its local paths."""
    lines = str(exc).strip().splitlines()
    detail = type(exc).__name__
    if lines:
        detail += ": " + lines[0][:300]
    cause = re.search(r"(?m)^Error: (E[A-Z0-9]+): [^,\n]+, ([a-z]+)\b", str(exc))
    if cause:
        detail += f" ({cause[1]} during {cause[2]})"
    return detail


def default_work_root() -> Path:
    """Scratch root for generated epoch directories.

    Deliberately OUTSIDE the project tree. Gates generate hundreds of megabytes of binary
    epoch directories and delete them again; under a synced folder (OneDrive, Dropbox) the
    sync client holds handles and `rmtree` fails with a permission error mid-run, which
    surfaces as a gate ERROR that has nothing to do with the generator.

    Override with --work when you need to inspect what a gate actually generated.
    """
    env = os.environ.get("EEGSIM_WORK_ROOT")
    if env:
        return Path(env)
    return Path(tempfile.gettempdir()) / "eegsim-harness"


# ------------------------------------------------------------------- preflight


def _modules_in(package: str) -> dict[str, Any]:
    """Import every gate/null module and index it by the gate id it declares."""
    pkg = importlib.import_module(f"prep.{package}")
    found: dict[str, Any] = {}
    for info in pkgutil.iter_modules(pkg.__path__):
        if info.name.startswith("_"):
            continue
        mod = importlib.import_module(f"prep.{package}.{info.name}")
        spec = getattr(mod, "SPEC", None)
        if spec is None:
            raise PreflightError(
                f"prep/{package}/{info.name}.py declares no module-level SPEC"
            )
        if spec.id in found:
            raise PreflightError(f"two modules in prep/{package} claim gate {spec.id}")
        found[spec.id] = mod
    return found


def preflight(strict_ledger: bool = True) -> tuple[dict[str, Any], dict[str, Any]]:
    gates = _modules_in("gates")
    nulls = _modules_in("nulls")

    problems: list[str] = []

    for gid in gates:
        if gid not in nulls:
            problems.append(
                f"gate {gid} has no matched null in prep/nulls/ -- "
                "harness section 9: never merge a gate without its null"
            )
    for gid in nulls:
        if gid not in gates:
            problems.append(f"null {gid} has no gate in prep/gates/")

    for gid, mod in gates.items():
        spec: GateSpec = mod.SPEC
        if gid not in GATE_LEDGER:
            problems.append(f"gate {gid} is not in the frozen ledger")
            continue
        ledger = GATE_LEDGER[gid]
        fields = ("id", "gate_class", "failable", "runtime_tier", "requires_tools",
                  "criterion_key", "criterion_inputs", "depends_on")
        mismatched = [f for f in fields if getattr(spec, f) != getattr(ledger, f)]
        if mismatched:
            problems.append(f"gate {gid} disagrees with the frozen ledger on {mismatched}")
        if gid in nulls:
            null = nulls[gid].SPEC
            if (not null.failable or null.id != gid or not null.criterion_key or
                    (null.criterion_key, null.criterion_inputs) != NULL_CRITERIA.get(gid) or
                    null.gate_class != ledger.gate_class or null.runtime_tier != ledger.runtime_tier or
                    null.requires_tools != ledger.requires_tools):
                problems.append(f"null {gid} disagrees with the frozen ledger on its role, "
                                "criterion, inputs, class, tier or tools")

    # The circularity rule, mechanically -- over BOTH arms.
    #
    # Null modules were previously never checked at all, which under D9 means G5's only
    # failable arm escaped the check entirely. And checking a criterion's own standing is not
    # enough: `gate_g5_null_ordering` is `derived` yet consumes an `invented` -6 dB that sets
    # the whole discriminative power of the test.
    for kind, table in (("gate", gates), ("null", nulls)):
        for gid, mod in table.items():
            sp: GateSpec = mod.SPEC
            if not sp.failable:
                continue
            key = sp.criterion_key
            if not key:
                problems.append(f"{kind} {gid} is failable but has no criterion key")
                continue
            try:
                for row in (key, *sp.criterion_inputs):
                    R.record(row)
            except R.RegistryError as exc:
                problems.append(f"{kind} {gid} refers to an unknown criterion row ({exc})")
                continue
            if R.is_absent(key):
                problems.append(
                    f"{kind} {gid} is failable but its criterion {key!r} has no value at all "
                    f"(absent: {R.absent_reason(key)[:80]}...) -- a failable gate with no "
                    f"criterion cannot fail for a stated reason"
                )
                continue
            if R.standing(key) == "invented" or R.record(key)["value"]["kind"] == "pending":
                problems.append(
                    f"{kind} {gid} is failable but its criterion {key!r} has standing "
                    f"{R.standing(key)!r} or a pending value -- harness section 1 prohibits a pass criterion that is not "
                    f"derived, definitional, or from published inter-rater ranges"
                )
            for dep in sp.criterion_inputs:
                if R.standing(dep) == "invented" or R.record(dep)["value"]["kind"] in ("pending", "absent"):
                    problems.append(
                        f"{kind} {gid}'s criterion {key!r} consumes {dep!r}, standing "
                        f"'{R.standing(dep)}' -- the criterion's own standing does not "
                        f"launder an invented number it depends on"
                    )

    if strict_ledger:
        missing = set(GATE_LEDGER) - set(gates)
        if missing:
            problems.append(
                f"ledger declares {sorted(missing)} but no module implements them "
                "(use --allow-partial while the gates are still being written)"
            )

    if problems:
        raise PreflightError(
            "runner refuses to start:\n  " + "\n  ".join(problems)
        )
    return gates, nulls


# ------------------------------------------------------------- dependency graph


def _topological(ids: Iterable[str]) -> list[str]:
    """Close the request over its prerequisites in ledger order."""
    want = set(ids)
    if not want:
        raise PreflightError("No gates selected")
    unknown = want.difference(GATE_LEDGER)
    if unknown:
        raise PreflightError(f"Unknown gate IDs: {sorted(unknown)}")
    for gid in reversed(LEDGER_ORDER):
        if gid in want:
            want.update(GATE_LEDGER[gid].depends_on)
    missing = want.difference(LEDGER_ORDER)
    if missing:
        raise PreflightError(f"Missing ledger order for {sorted(missing)}")
    return [gid for gid in LEDGER_ORDER if gid in want]


def _select(gates: dict[str, Any], tier: str, only: list[str] | None) -> list[str]:
    available = {g for g in gates if tier == "all" or GATE_LEDGER[g].runtime_tier == tier}
    if only is not None:
        order = _topological(only)
        # Explicit prerequisites from other tiers are fine when actually needed.
        selected = available.intersection(only)
        excluded = set(only).difference(_topological(selected) if selected else ())
        if excluded:
            raise PreflightError(f"Gate IDs outside the selected tier ({tier}): {sorted(excluded)}")
    else:
        order = _topological(available)
    missing = set(order).difference(gates)
    if missing:
        raise PreflightError(f"Missing required gate modules: {sorted(missing)}")
    return order


def _criterion_inputs(sp: GateSpec) -> tuple[str, ...]:
    return tuple(sp.criterion_inputs)


def _blocked_by(gid: str, results: dict[str, GateResult]) -> str | None:
    """The nearest upstream gate whose status blocks this one, or None."""
    for dep in GATE_LEDGER[gid].depends_on:
        r = results.get(dep)
        if r is None:
            return f"{dep} was not run"
        if r.status.blocks_dependents:
            return f"{dep} is {r.status.value}"
    return None


# --------------------------------------------------------------------- running


def _threshold_for(spec: GateSpec) -> tuple[str | None, str | None]:
    """Human-readable threshold and its registry standing, for the report line."""
    if not spec.criterion_key:
        return None, None
    key = spec.criterion_key
    standing = R.standing(key)
    if R.is_absent(key):
        return "(none at Tier 0)", standing
    rec = R.record(key)
    v = rec["value"]
    kind = v["kind"]
    if kind == "scalar":
        u = rec["units"]
        return f"{v['v']}{' ' + u if u else ''}", standing
    if kind == "bound":
        op = {"lt": "<", "gt": ">", "le": "<=", "ge": ">="}[v["op"]]
        return f"{op}{v['v']}", standing
    if kind == "interval":
        return f"{v['lo']}-{v['hi']}", standing
    if kind == "procedure":
        text = v["text"]
        return (text[:44] + "...") if len(text) > 47 else text, standing
    return kind, standing


def run_gate(
    gid: str,
    gate_mod: Any,
    null_mod: Any,
    seeds: list[int],
    params: dict[str, Any],
    results: dict[str, GateResult],
) -> tuple[GateResult, GateResult]:
    spec: GateSpec = GATE_LEDGER[gid]
    null_spec: GateSpec = null_mod.SPEC

    # Each ARM's own criterion, not the positive arm's stamped onto both. Under D9 the two
    # differ in standing as well as value: G5's positive criterion is definitional while its
    # null rests on an invented -6 dB -- and the null is the only arm carrying a verdict. One
    # shared lookup printed `definitional` on the line the whole gate hangs on.
    def meta(sp: GateSpec) -> tuple[str | None, str | None, bool]:
        thr, std = _threshold_for(sp)
        prov = R.provenance_is_provisional(
            tuple(sp.provenance_keys) + _criterion_inputs(sp)
        )
        return thr, std, prov

    def shell(sp: GateSpec, arm: str, status: Status, detail: str) -> GateResult:
        thr, std, prov = meta(sp)
        return GateResult(
            spec=sp,
            arm=arm,  # type: ignore[arg-type]
            status=status,
            detail=detail,
            threshold=thr,
            threshold_standing=std,
            provenance_provisional=prov,
        )

    blocker = _blocked_by(gid, results)
    if blocker:
        d = f"not evaluated: {blocker}"
        return (
            shell(spec, "positive", Status.SKIPPED, d),
            shell(null_spec, "null", Status.SKIPPED, d),
        )

    absent = toolprobe.missing(spec.requires_tools)
    if absent:
        d = f"requires {', '.join(absent)}, not installed -- this is NOT a pass"
        return (
            shell(spec, "positive", Status.UNAVAILABLE, d),
            shell(null_spec, "null", Status.UNAVAILABLE, d),
        )

    out: list[GateResult] = []
    for mod, sp, arm in ((gate_mod, spec, "positive"), (null_mod, null_spec, "null")):
        if gid == "G2" and arm == "null" and len(set(seeds)) < 2:
            out.append(shell(sp, arm, Status.SKIPPED, "Requires at least two distinct seeds"))
            continue
        t0 = time.perf_counter()
        try:
            verdict = mod.run(seeds, params)
        except Exception as exc:
            r = shell(sp, arm, Status.ERROR, _exception_detail(exc))
            r.duration_s = time.perf_counter() - t0
            out.append(r)
            continue

        metric, passed, detail, extras = verdict
        # A record-only GATE still gets a failable NULL: harness section 5 makes G1/G3
        # record-only on the positive arm while section 9 forbids merging a gate without its
        # null, which implies the null is a real check. The null's own SPEC decides.
        if not sp.failable:
            status = Status.RECORD
        else:
            status = Status.PASS if passed else Status.FAIL

        thr, std, prov = meta(sp)
        r = GateResult(
            spec=sp,
            arm=arm,  # type: ignore[arg-type]
            status=status,
            metric=metric,
            threshold=thr,
            threshold_standing=std,
            detail=detail,
            duration_s=time.perf_counter() - t0,
            provenance_provisional=prov,
            extras=extras or {},
        )
        out.append(r)

    return out[0], out[1]


def registry_digest() -> str:
    return hashlib.sha256(
        (_ROOT / "gen" / "registry.json").read_bytes()
    ).hexdigest()[:16]


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(prog="prep.runner", description=__doc__)
    ap.add_argument("--tier", choices=["fast", "slow", "all"],
                    help="default fast, or all tiers with --only")
    ap.add_argument("--seeds", type=int, default=None, help="defaults to registry n_seeds")
    ap.add_argument("--out", default="prep/out/report")
    ap.add_argument(
        "--work",
        default=None,
        help="retain generated epochs in a new per-job directory under this scratch root "
        f"(default: {default_work_root()}, deliberately outside the project tree)",
    )
    ap.add_argument("--only", nargs="+", help="run these gate IDs and their prerequisites")
    ap.add_argument(
        "--allow-partial",
        action="store_true",
        help="permit ledger entries with no implementing module (during the build-out)",
    )
    args = ap.parse_args(argv)

    tier = args.tier or ("all" if args.only else "fast")
    try:
        gates, nulls = preflight(strict_ledger=not args.allow_partial)
        order = _select(gates, tier, args.only)
    except PreflightError as e:
        print(f"\n{e}\n", file=sys.stderr)
        return 2

    n_seeds = args.seeds if args.seeds is not None else int(R.scalar_value("n_seeds"))
    if n_seeds < 1 or n_seeds + FIRST_SEED - 1 > 0xffffffff:
        ap.error("--seeds must select a nonempty range of unsigned 32-bit seeds starting at 1000")
    seeds = list(range(FIRST_SEED, FIRST_SEED + n_seeds))

    work_root = Path(args.work) if args.work else default_work_root()
    work_root.mkdir(parents=True, exist_ok=True)
    # Only our freshly allocated child can be removed. Explicit --work retains
    # its unique child for inspection. Neither mode clears a caller's directory.
    scratch = (nullcontext(tempfile.mkdtemp(prefix="job-", dir=work_root)) if args.work
               else tempfile.TemporaryDirectory(prefix="job-", dir=work_root))
    results: dict[str, GateResult] = {}
    ordered_results: list[GateResult] = []
    with scratch as scratch_path:
        job = Path(scratch_path)
        params: dict[str, Any] = {"out_root": job}
        for gid in order:
            gate_r, null_r = run_gate(gid, gates[gid], nulls[gid], seeds, params, results)
            # The paired null is part of the prerequisite, including for determinism.
            results[gid] = null_r if not gate_r.status.blocks_dependents else gate_r
            ordered_results.extend((gate_r, null_r))

    rep = report_mod.build_report(
        ordered_results,
        generator_version=R.GENERATOR_VERSION,
        registry_digest=registry_digest(),
        toolchain_fingerprint=toolprobe.fingerprint(),
        tools=toolprobe.probe_all(),
        runtime_tier=tier,
        requested_ids=args.only if args.only else [
            gid for gid in LEDGER_ORDER if tier == "all" or GATE_LEDGER[gid].runtime_tier == tier
        ],
        requested_seed_count=n_seeds,
        strict_ledger=not args.allow_partial,
        job_id=job.name,
    )
    out_dir = Path(args.out)
    if not out_dir.is_absolute():
        out_dir = _ROOT / out_dir
    j, t = report_mod.write_report(out_dir, rep)

    print(report_mod.human_summary(rep))
    print(f"\n  wrote {j} and {t}\n")

    if args.work:
        print(f"  retained epochs in {job}")
    # An explicitly scoped diagnostic can succeed without qualifying a release.
    diagnostic = args.only or tier != "all" or args.allow_partial
    return 0 if rep["verdict"] == "PASS" or (diagnostic and rep["verdict"] == "PARTIAL") else 1


if __name__ == "__main__":
    # A WINDOWS CONSOLE DEFAULTS TO cp1252, AND THE REPORT CONTAINS "chi".
    #
    # Without this, `npm run verify` ran every gate, reached VERDICT: PASS, wrote both artifacts,
    # and then died with UnicodeEncodeError while PRINTING the summary -- reporting a failed build
    # for a console encoding. Worse, it was invisible to anyone whose environment happened to set
    # PYTHONIOENCODING, which is why it read as flaky: the same commit passed and failed depending
    # on who invoked it.
    #
    # `errors="replace"` rather than "strict": a character that cannot be rendered should degrade
    # to a question mark in a human summary, never fail a build whose result is already decided.
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    raise SystemExit(main())
