"""Mutations of model inputs or output bytes must invalidate the forward cache."""
import json

import numpy as np

from .leadfield import make_projection as projection


def test_cache_requires_the_exact_forward_inputs(tmp_path, monkeypatch):
    for filename in projection._ANATOMY:
        path = tmp_path / filename
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(filename.encode())
    transform = tmp_path / "trans.fif"
    montage = tmp_path / "montage.json"
    transform.write_bytes(b"transform")
    montage.write_text("{}", encoding="utf8")
    info = dict(chs=[dict(ch_name="Cz", loc=np.array([0., 0., 1.]))],
                ch_names=["Cz"], sfreq=256)
    cache = tmp_path / "cache"

    def inputs():
        return projection._derivation(tmp_path, info, transform, montage)

    original = inputs()
    assert projection._read_cache(cache, original) is None
    projection._write_cache(cache, original, np.array([[1.]]), ["Cz"], np.zeros((1, 3)),
                            {"occipital": np.array([0])})
    field, names, positions, labels = projection._read_cache(cache, original)
    assert names == ["Cz"] and field.tolist() == [[1.]] and positions.shape == (1, 3)
    assert labels["occipital"].tolist() == [0]
    for path in [transform, montage, *(tmp_path / name for name in projection._ANATOMY)]:
        data = path.read_bytes()
        path.write_bytes(data + b"x")
        assert projection._read_cache(cache, inputs()) is None
        path.write_bytes(data)
    info["chs"][0]["loc"][0] = 0.2
    assert projection._read_cache(cache, inputs()) is None
    info["chs"][0]["loc"][0] = 0.
    original_num = projection.num
    monkeypatch.setattr(projection, "num", lambda k: original_num(k) + 1)
    assert projection._read_cache(cache, inputs()) is None
    assert projection._read_cache(cache, {**original, "packages": {}}) is None
    assert projection._read_cache(cache, {**original, "solver": "changed"}) is None
    assert projection._read_cache(cache, {**original, "implementation": "changed"}) is None

    path = cache / "forward.npz"
    path.write_bytes(path.read_bytes()[:-1])
    assert projection._read_cache(cache, original) is None
    (cache / "derivation.json").write_text(json.dumps({}), encoding="utf8")
    assert projection._read_cache(cache, original) is None
