"""Versioned measurements independent of exporters, job runners and cohort reports.

Retain the frozen v6 implementation as the single source for both historical
and current calculations. A new estimator needs its own definition and pin.
"""
from __future__ import annotations

import ast
import hashlib
import inspect
import json
from pathlib import Path

import numpy as np
import scipy

from .reference import repeat_nights as repeat


def digest(data) -> str:
    """Canonical JSON for research records, separate from the two signal hashes."""
    return hashlib.sha256(json.dumps(data, sort_keys=True, separators=(",", ":"),
                                     allow_nan=False).encode("ascii")).hexdigest()


def _logic(function) -> dict:
    """Hash executable syntax, ignoring location, whitespace, docstrings and comments."""
    node = ast.parse(inspect.getsource(function)).body[0]
    if ast.get_docstring(node) is not None:
        node.body.pop(0)

    def syntax(item):
        if isinstance(item, ast.AST):
            # Omit optional fields absent in older Python versions (e.g. type_params).
            return {"_type": type(item).__name__, **{
                name: syntax(value) for name, value in ast.iter_fields(item)
                if value is not None and value != []}}
        if isinstance(item, list):
            return list(map(syntax, item))
        return {"_type": "Ellipsis"} if item is Ellipsis else item

    return syntax(node)


def repeat_definition() -> dict:
    """Record the actual functions and settings that determine these endpoints."""
    functions = (repeat.synthetic, repeat._night, repeat._rho, repeat.summarize)
    return {
        "id": "repeat-nights-v1",
        "inputHz": 256, "analysisHz": repeat.FS,
        "epochSeconds": repeat.EPOCH, "epochs": repeat.COUNT,
        "electrodes": list(repeat.SYNTHETIC), "bands": list(repeat.BANDS),
        "endpoints": list(repeat.KEYS),
        "bootstrap": {key: repeat.PLAN[key] for key in ("bootstrap_seed", "draws")},
        "logicSha256": {fn.__name__: digest(_logic(fn)) for fn in functions},
    }


def repeat_identity() -> dict:
    current = repeat_definition()
    pin = Path(__file__).with_name("fixtures") / "repeat_measurement_v1.json"
    if digest(current) != digest(json.loads(pin.read_bytes())):
        raise ValueError("repeat-nights-v1 definition changed. Preserve v1 and version the new measurement.")
    return {"id": current["id"], "definitionSha256": digest(current),
            "numpy": np.__version__, "scipy": scipy.__version__}


def measure_repeat(signal, channels, fs) -> dict:
    """Use every sample, with no silent cropping or substitution of displayed leads."""
    identity = repeat_identity()
    metrics = repeat.synthetic(signal, channels, fs)
    return {"measurement": identity, "metrics": metrics, "resultSha256": digest(metrics)}
