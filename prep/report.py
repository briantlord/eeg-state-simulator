"""Report emission: one JSON artifact and one human summary per run.

Harness section 8 requires every line to carry: gate ID, class (V/C/U), N seeds, median, IQR,
threshold, THRESHOLD STANDING (from the registry), pass/fail, and generator version.

Two things the format must not do, and which cost real care to avoid:

  It must not render a record-only result as a pass. A green tick beside G1a would convert a
  captured distribution into an apparent verdict.

  It must not let a class letter oversell a gate. G5's positive arm is calibrated, so it is
  "weaker than its class letter suggests, and the runner should say so". Each gate carries a
  `claim` line stating what a pass does and does not license, and the summary prints it.
"""
from __future__ import annotations

import json
import math
import os
import re
import sys
import tempfile
from dataclasses import asdict, is_dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Sequence
from uuid import uuid4

from . import registry as R
from .gates import FIRST_SEED, GATE_LEDGER, LEDGER_ORDER, MIN_RELEASE_SEEDS
from .spec import (
    CategoricalMetric,
    CurveMetric,
    DigestMetric,
    GateResult,
    ScalarMetric,
    Status,
)

CLASS_MEANING = {
    "V": "recovery by an external, independently authored, published tool",
    "C": "recovery by code in this repository -- self-consistency only",
    "U": "no recovery check exists",
}

_STATUS_GLYPH = {
    Status.PASS: "PASS  ",
    Status.FAIL: "FAIL  ",
    Status.RECORD: "RECORD",
    Status.SKIPPED: "SKIP  ",
    Status.UNAVAILABLE: "N/A   ",
    Status.ERROR: "ERROR ",
}


def _metric_json(m: Any) -> dict[str, Any] | None:
    if m is None:
        return None
    if isinstance(m, ScalarMetric):
        enough = len(m.per_seed) >= 4
        return {
            "kind": "scalar",
            "unit": m.unit,
            "median": m.median if m.per_seed else None,
            "iqr": m.iqr if enough else None,
            **({} if enough else {"iqr_reason": "Fewer than four seeds"}),
            "n_seeds": len(m.per_seed),
            "per_seed": m.per_seed,
        }
    if isinstance(m, DigestMetric):
        return {"kind": "digest", "n_seeds": len(m.per_seed), "per_seed": m.per_seed}
    if isinstance(m, CurveMetric):
        return {
            "kind": "curve", "n_seeds": len(m.y_per_seed),
            "x_label": m.x_label,
            "y_label": m.y_label,
            "x": list(m.x),
            "y_per_seed": {k: list(v) for k, v in m.y_per_seed.items()},
        }
    if isinstance(m, CategoricalMetric):
        return {
            "kind": "categorical", "n_seeds": len(m.per_seed),
            "expected": list(m.expected),
            "match_fraction": m.match_fraction,
            "per_seed": m.per_seed,
        }
    if is_dataclass(m):
        return asdict(m)
    return {"kind": "unknown", "repr": repr(m)}


def _finite_values(value: Any, path: str, reasons: dict[str, str]) -> Any:
    """Keep each missing numeric result at its original position for strict JSON readers."""
    if isinstance(value, float) and not math.isfinite(value):
        reasons[path] = "Undefined numerical result" if math.isnan(value) else "Unbounded numerical result"
        return None
    if isinstance(value, dict):
        return {k: _finite_values(v, f"{path}/{k}", reasons) for k, v in value.items()}
    if isinstance(value, (tuple, list)):
        return [_finite_values(v, f"{path}/{i}", reasons) for i, v in enumerate(value)]
    return value


def _expected_seeds(gid: str, arm: str, requested: int) -> range:
    """Independent accounting for intentional seed caps and fixed-size controls."""
    n = requested
    if gid == "G2":
        n = min(requested, 5)
    elif gid == "G4":
        n = int(R.scalar_value("g4_n_seeds"))
    elif gid == "G6":
        n = 1
    elif gid in ("G1a", "G1b") and arm == "null":
        n = 12
    return range(FIRST_SEED, FIRST_SEED + n)


def _coverage(rows: list[dict], requested_ids: Sequence[str], requested_seed_count: int,
              strict_ledger: bool) -> dict[str, Any]:
    expected = [label for gid in LEDGER_ORDER for label in (gid, gid + "~null")]
    executed, complete = [], []
    for row in rows:
        label, gid = row["label"], row["id"]
        if row["status"] not in ("SKIPPED", "UNAVAILABLE"):
            executed.append(label)
        keys = set(_expected_seeds(gid, row["arm"], requested_seed_count))
        if gid == "G5" and row["status"] in ("PASS", "RECORD"):
            from .gates.g5_aasm_n3 import calibration
            keys.discard(calibration()["fixture"]["seed"])
        metric = row["metric"] or {}
        actual = set(metric.get("per_seed", metric.get("y_per_seed", {})))
        row["expected_seed_count"] = len(keys)
        row["actual_seed_count"] = len(actual)
        row["seeds_match"] = bool(keys) and actual == keys
        failable = row["arm"] == "null" or GATE_LEDGER[gid].failable
        if (row["status"] == ("PASS" if failable else "RECORD") and
                row["failable"] == failable and row["seeds_match"]):
            complete.append(label)
    eligible = (strict_ledger and requested_seed_count >= MIN_RELEASE_SEEDS
                and complete == expected and len(rows) == len(expected))
    return {
        "requested_ids": list(requested_ids),
        "selected_ids": list(dict.fromkeys(row["id"] for row in rows)),
        "executed_ids": [gid for gid in LEDGER_ORDER if gid in executed and gid + "~null" in executed],
        "expected_ids": list(LEDGER_ORDER),
        "executed_arms": executed,
        "expected_arms": expected,
        "executed_arm_count": len(executed),
        "expected_arm_count": len(expected),
        "requested_seed_count": requested_seed_count,
        "first_seed": FIRST_SEED,
        "minimum_release_seeds": MIN_RELEASE_SEEDS,
        "strict_ledger": strict_ledger,
        "release_eligible": eligible,
    }


def build_report(
    results: Sequence[GateResult],
    *,
    generator_version: str,
    registry_digest: str,
    toolchain_fingerprint: str,
    tools: dict[str, Any],
    runtime_tier: str,
    requested_ids: Sequence[str] = (),
    requested_seed_count: int = 0,
    strict_ledger: bool = False,
    job_id: str | None = None,
) -> dict[str, Any]:
    report = {
        "schema": 3,
        "job_id": job_id or "job-" + uuid4().hex,
        "created": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "generator_version": generator_version,
        "registry_digest": registry_digest,
        "toolchain_fingerprint": toolchain_fingerprint,
        "runtime_tier": runtime_tier,
        "tools": {
            k: {
                "available": v.available,
                "installed": v.installed_version,
                "pinned": v.pinned_version,
                "prerelease": v.prerelease,
                "version_mismatch": v.version_mismatch,
            }
            for k, v in tools.items()
        },
        "gates": [
            {
                "id": r.spec.id,
                "arm": r.arm,
                "label": r.spec.id if r.arm == "positive" else f"{r.spec.id}~null",
                "title": r.spec.title,
                "class": r.spec.gate_class,
                "class_meaning": CLASS_MEANING[r.spec.gate_class],
                "runtime_tier": r.spec.runtime_tier,
                "failable": r.spec.failable,
                "status": r.status.value,
                "is_pass": r.status is Status.PASS,
                "threshold": r.threshold,
                "threshold_standing": r.threshold_standing,
                "criterion_key": r.spec.criterion_key,
                "provenance_provisional": r.provenance_provisional,
                "claim": r.spec.claim,
                "detail": r.detail,
                "duration_s": round(r.duration_s, 3),
                "metric": _metric_json(r.metric),
                "extras": r.extras,
            }
            for r in results
        ],
    }
    coverage = _coverage(report["gates"], requested_ids, requested_seed_count, strict_ledger)
    report["coverage"] = coverage
    report["verdict"] = overall_verdict(results, release_eligible=coverage["release_eligible"])
    for gate in report["gates"]:
        reasons: dict[str, str] = {}
        for key in ("metric", "extras"):
            gate[key] = _finite_values(gate[key], key, reasons)
        if reasons:
            gate["unavailable"] = reasons
    return report


def overall_verdict(results: Sequence[GateResult], *, release_eligible: bool = False) -> str:
    if not results:
        return "INCOMPLETE"
    if any(r.status is Status.ERROR for r in results):
        return "ERROR"
    if any(r.status is Status.FAIL for r in results):
        return "FAIL"
    if any(r.status in (Status.SKIPPED, Status.UNAVAILABLE) for r in results):
        return "INCOMPLETE"
    return "PASS" if release_eligible else "PARTIAL"


def human_summary(report: dict[str, Any]) -> str:
    out: list[str] = []
    w = out.append

    w("=" * 78)
    c = report["coverage"]
    w(f"  VALIDATION HARNESS  --  {report['job_id']}")
    w(f"  Tier filter {report['runtime_tier']}   Requested {', '.join(c['requested_ids']) or '-'}")
    w(f"  Executed {c['executed_arm_count']}/{c['expected_arm_count']} arms   "
      f"{', '.join(c['executed_arms']) or '-'}")
    w(f"  Requested {c['requested_seed_count']} seeds   "
      f"Minimum for release {c['minimum_release_seeds']}   "
      f"Release eligible {'yes' if c['release_eligible'] else 'NO'}")
    w(f"  generator {report['generator_version']}   registry {report['registry_digest']}")
    w(f"  {report['created']}")
    w("=" * 78)
    w("")

    w("  Toolchain")
    for name, t in report["tools"].items():
        mark = "ok " if t["available"] else "MISSING"
        extra = ""
        if t["version_mismatch"]:
            extra = f"  !! registry pins {t['pinned']}"
        elif t["prerelease"] and t["available"]:
            extra = "  (pre-release)"
        w(f"    {mark:8} {name:12} {t['installed'] or '-':12}{extra}")
    w("")

    w(f"  {'GATE':9} {'CLS':4} {'STATUS':7} {'N':>3}  {'METRIC':34} {'THRESHOLD STANDING'}")
    w("  " + "-" * 74)
    for g in report["gates"]:
        m = g["metric"]
        n = str(m.get("n_seeds", len(m.get("per_seed", {})))) if m else "-"
        if m is None:
            metric_s = "--"
        elif m["kind"] == "scalar":
            median = "--" if m["median"] is None else f"{m['median']:.6g}"
            iqr = "--" if m["iqr"] is None else f"{m['iqr']:.4g}"
            metric_s = f"median {median}  IQR {iqr}"
        elif m["kind"] == "digest":
            metric_s = f"{len(set(m['per_seed'].values()))} distinct digest(s)"
        elif m["kind"] == "curve":
            metric_s = f"curve {m['y_label']} vs {m['x_label']}"
        elif m["kind"] == "categorical":
            fraction = "--" if m["match_fraction"] is None else f"{m['match_fraction']:.0%}"
            metric_s = f"{fraction} match {'/'.join(m['expected'])}"
        else:
            metric_s = "--"

        std = g["threshold_standing"] or "--"
        w(f"  {g['label']:9} {g['class']:4} {_STATUS_GLYPH[Status(g['status'])]} {n:>3}  "
          f"{metric_s:34} {std}")
        if not g["seeds_match"]:
            w(f"        Seed coverage mismatch. Expected {g['expected_seed_count']} "
              f"scheduled seeds, got {g['actual_seed_count']}.")
        if g["threshold"]:
            w(f"        threshold: {g['threshold']}")
        if g["detail"]:
            w(f"        -> {g['detail']}")
        if m and m.get("iqr_reason"):
            w(f"        IQR unavailable. {m['iqr_reason']}.")
        for path, reason in g.get("unavailable", {}).items():
            w(f"        {path} unavailable. {reason}.")
    w("")

    # The honesty block. Without it a class letter oversells.
    w("  What these results do and do not license")
    w("  " + "-" * 74)
    for g in report["gates"]:
        if not g["claim"]:
            continue
        w(f"    {g['label']} [{g['class']}] {CLASS_MEANING[g['class']]}")
        for line in _wrap(g["claim"], 68):
            w(f"        {line}")
        if not g["failable"]:
            w("        RECORD-ONLY at Tier 0: captures a distribution, not a verdict.")
        if g["provenance_provisional"]:
            w("        Depends on a pending or invented registry row -- no comparability")
            w("        claim against published magnitudes may be made from this number.")
        w("")

    v = report["verdict"]
    w("=" * 78)
    w(f"  VERDICT: {v}")
    if v == "PARTIAL":
        w("  Diagnostic only. Full release requirements were not met.")
    if v == "INCOMPLETE":
        w("  A skipped or unavailable gate is NOT a passing gate.")
    w("=" * 78)
    return "\n".join(out)


def _wrap(text: str, width: int) -> list[str]:
    words = text.split()
    lines: list[str] = []
    cur = ""
    for word in words:
        if len(cur) + len(word) + 1 > width:
            lines.append(cur)
            cur = word
        else:
            cur = f"{cur} {word}".strip()
    if cur:
        lines.append(cur)
    return lines


def write_report(out_dir: Path, report: dict[str, Any]) -> tuple[Path, Path]:
    """Archive both artifacts first. A concurrent writer can only skip the latest copies."""
    job = report["job_id"]
    if not re.fullmatch(r"job-[a-z0-9_]+", job):
        raise ValueError("Invalid report job ID")
    runs = out_dir / "runs"
    runs.mkdir(parents=True, exist_ok=True)
    if runs.resolve().parent != out_dir.resolve() or runs.is_symlink():
        raise ValueError("Report archive directory must be a real child of the output root")
    archive = runs / job
    archive.mkdir(exist_ok=False)
    j, t = archive / "report.json", archive / "report.txt"
    j.write_text(json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf8")
    t.write_text(human_summary(report) + "\n", encoding="utf8")

    if not _publish_latest(out_dir, j, t):
        print("  Use the per-job reports. The output root contains other evidence.", file=sys.stderr)
    return j, t


def _publish_latest(out_dir: Path, j: Path, t: Path) -> bool:
    """Update convenience copies only if empty or backed by a prior archive."""
    lock = out_dir / ".publishing"
    try:
        lock.mkdir()
    except FileExistsError:
        return False
    try:
        latest = (out_dir / j.name, out_dir / t.name)
        if any(path.is_symlink() for path in latest):
            return False
        if any(path.exists() for path in latest):
            try:
                previous = json.loads(latest[0].read_bytes())["job_id"]
                if not re.fullmatch(r"job-[a-z0-9_]+", previous):
                    return False
                archive = j.parent.parent / previous
                if any(path.read_bytes() != (archive / path.name).read_bytes() for path in latest):
                    return False
            except (OSError, KeyError, TypeError, ValueError):
                return False
        with tempfile.TemporaryDirectory(dir=out_dir) as stage:
            for artifact in (t, j):
                tmp = Path(stage) / artifact.name
                tmp.write_bytes(artifact.read_bytes())
                os.replace(tmp, out_dir / artifact.name)
        return True
    finally:
        lock.rmdir()
