"""Independent checks of regional, traveling, adaptive and individual recipes and seeded traits in schema 9."""
from __future__ import annotations

import json
import math
from functools import lru_cache
from pathlib import Path

_MODEL = Path(__file__).resolve().parent.parent / "data/models/regional_model_v5.json"
_RECIPE = json.loads(_MODEL.read_text(encoding="utf8"))["recipe"]
_MASK = 0xffffffff


@lru_cache(maxsize=1)
def _traveling_recipes():
    model = json.loads(_MODEL.with_name("traveling_model_v6.json").read_text(encoding="utf8"))
    if model["id"] != "traveling-v6" or model["stage"] != "frozen":
        raise ValueError("Expected a frozen traveling-v6 model")
    slow = json.loads(_MODEL.with_name("n3_model_v4.json").read_text(encoding="utf8"))
    return model["recipe"], slow["recipe"]


def validate_traveling_truth(value, slow):
    """Check every coefficient, including the inherited slow-event recipe."""
    recipe, slow_recipe = _traveling_recipes()
    # Exclude JSON booleans explicitly because Python equates them with 1 and 0.
    return (isinstance(value, dict) and value == recipe and slow == slow_recipe
            and all(type(v) in (float, int) for v in value.values()))


@lru_cache(maxsize=1)
def _adaptive_recipe():
    model = json.loads(_MODEL.with_name("adaptive_model_v7.json").read_text(encoding="utf8"))
    if model["id"] != "adaptive-v7" or model["stage"] != "frozen":
        raise ValueError("Expected a frozen adaptive-v7 model")
    return model["recipe"]


def validate_adaptive_truth(value, participant_seed=None):
    """Recompute the resolved sigma gain independently of the exported recipe."""
    if not isinstance(value, dict) or value.keys() != {"recipe", "sigmaGain"}:
        return False
    if participant_seed is not None and (type(participant_seed) is not int or not 0 <= participant_seed <= _MASK):
        return False
    recipe = _adaptive_recipe()
    if value["recipe"] != recipe or not all(type(v) in (float, int) for v in value["recipe"].values()):
        return False
    gain = value["sigmaGain"]
    if type(gain) not in (float, int) or gain <= 0:
        return False
    if participant_seed is None:
        return gain == 1
    expected = math.exp(recipe["sigmaSpread"] * _draw(participant_seed, "sigma"))
    return math.isclose(gain, expected, rel_tol=1e-12)


@lru_cache(maxsize=1)
def _individual_recipe():
    model = json.loads(_MODEL.with_name("individual_model_v8.json").read_text(encoding="utf8"))
    if model["id"] != "individual-v8" or model["stage"] != "frozen":
        raise ValueError("Expected a frozen individual-v8 model")
    return model["recipe"]


def validate_individual_truth(value, participant_seed=None):
    """Reconstruct both gains, including the prototype's fixed offsets."""
    if not isinstance(value, dict) or value.keys() != {"recipe", "frontalGain", "posteriorGain"}:
        return False
    if participant_seed is not None and (type(participant_seed) is not int or not 0 <= participant_seed <= _MASK):
        return False
    r = _individual_recipe()
    if value["recipe"] != r or not all(type(v) in (float, int) for v in value["recipe"].values()):
        return False
    common = r["sharedSpread"] * _draw(participant_seed, "sigma")
    contrast = _draw(participant_seed, "sigma-contrast")
    expected = {
        "frontalGain": math.exp(r["frontalOffset"] + common + r["frontalSpread"] * contrast),
        "posteriorGain": math.exp(r["posteriorOffset"] + common - r["posteriorSpread"] * contrast),
    }
    return all(type(value[k]) in (float, int) and value[k] > 0 and math.isfinite(value[k])
               and math.isclose(value[k], v, rel_tol=1e-12) for k, v in expected.items())


def _draw(seed, label):
    """Twice tanh of half the first normal from the xoshiro128++ v1 participant substream."""
    if seed is None:
        return 0.
    state = []
    for i in range(4):
        h = 0x811c9dc5
        for b in f"{i}\0participant/n3/{label}".encode("ascii"):
            h = ((h ^ b) * 0x01000193) & _MASK
        # The TypeScript initializer consumes the second splitmix32 draw.
        t = ((h ^ (seed + i * 0x9e3779b9)) + 2 * 0x9e3779b9) & _MASK
        t = ((t ^ (t >> 16)) * 0x21f0aaad) & _MASK
        t = ((t ^ (t >> 15)) * 0x735a2d97) & _MASK
        state.append(t ^ (t >> 15))
    if not any(state):
        state[0] = 1

    def uniform():
        a, b, c, d = state
        x = (a + d) & _MASK
        result = (((x << 7) | (x >> 25)) + a) & _MASK
        c ^= a
        d ^= b
        state[:] = [a ^ d, b ^ c, c ^ ((b << 9) & _MASK), ((d << 11) | (d >> 21)) & _MASK]
        return 2 * result / (1 << 32) - 1

    while True:
        u, v = uniform(), uniform()
        r = u*u + v*v
        if 0 < r < 1:
            return 2 * math.tanh(u * math.sqrt(-2 * math.log(r) / r) / 2)


@lru_cache(maxsize=128)
def _traits(seed):
    offsets = {k: _RECIPE["regionalSpread"] * _draw(seed, k) for k in ("anterior", "central", "posterior")}
    avg = sum(offsets.values()) / len(offsets)
    return {"global": math.exp(_RECIPE["amplitudeSpread"] * _draw(seed, "global")),
            **{k: math.exp(v - avg) for k, v in offsets.items()}}


def validate_regional_truth(value, participant_seed=None):
    if not isinstance(value, dict) or value.keys() != {"participantSeed", "recipe", "traits"}:
        return False
    seed = value["participantSeed"]
    if seed != participant_seed or (seed is not None and (type(seed) is not int or not 0 <= seed <= _MASK)):
        return False
    r, t = value["recipe"], value["traits"]
    expected = _traits(seed)
    return (r == _RECIPE and all(type(v) in (float, int) for v in r.values())
            and isinstance(t, dict) and t.keys() == expected.keys()
            and all(type(v) in (float, int) and 0 < v < 100
                    and math.isclose(v, expected[k], rel_tol=1e-12) for k, v in t.items()))
