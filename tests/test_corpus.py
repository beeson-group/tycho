from __future__ import annotations

import importlib.util
import json
import math
import shutil
from pathlib import Path

import numpy as np
import pytest

from pytycho.container import Container

CORPUS = Path(__file__).resolve().parents[1] / "spec" / "conformance"
COMMITTED_AS_IS = {"broucke-mini"}


def _generate():
    spec = importlib.util.spec_from_file_location("generate", CORPUS / "generate.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _without_generator(document):
    return {k: v for k, v in document.items() if k != "generator"}


def _layout(container):
    return {
        name: {k: v for k, v in info.items() if k not in ("offset", "length", "chunks")}
        for name, info in container.header["arrays"].items()
    }


def _assert_close_across_platforms(mine, theirs, where, tolerance=1e-12):
    if isinstance(mine, float) or isinstance(theirs, float):
        assert math.isclose(mine, theirs, rel_tol=1e-12, abs_tol=tolerance), (where, mine, theirs)
    elif isinstance(mine, dict) and isinstance(theirs, dict):
        assert mine.keys() == theirs.keys(), where
        for key in mine:
            _assert_close_across_platforms(mine[key], theirs[key], f"{where}.{key}", tolerance)
    elif isinstance(mine, list) and isinstance(theirs, list):
        assert len(mine) == len(theirs), where
        for i, (a, b) in enumerate(zip(mine, theirs, strict=True)):
            _assert_close_across_platforms(a, b, f"{where}[{i}]", tolerance)
    else:
        assert mine == theirs, where


def _assert_same_arrays(mine, theirs, where):
    assert _layout(mine) == _layout(theirs), where
    for name in mine.header["arrays"]:
        a, b = mine.array(name), theirs.array(name)
        if a.dtype.kind == "f":
            np.testing.assert_allclose(a, b, rtol=4 * np.finfo(a.dtype).eps, atol=4 * np.finfo(a.dtype).eps, err_msg=f"{where} {name}")
        else:
            assert a.tobytes() == b.tobytes(), (where, name)


@pytest.mark.parametrize("path", sorted(CORPUS.glob("*/scene.tys")), ids=lambda p: p.parent.name)
def test_scene_validates_against_the_schema(path):
    jsonschema = pytest.importorskip("jsonschema")
    schema = json.loads((CORPUS.parent / "scene.schema.json").read_text())
    jsonschema.Draft202012Validator(schema).validate(json.loads(path.read_text()))


def test_pytycho_writes_the_committed_corpus_that_the_runtime_reads(tmp_path, monkeypatch):
    generate = _generate()
    monkeypatch.setattr(generate, "OUT", tmp_path)
    generate.main()
    written = sorted(p.relative_to(tmp_path) for p in tmp_path.rglob("*") if p.is_file())
    committed = sorted(
        p.relative_to(CORPUS) for p in CORPUS.glob("*/*") if p.suffix in (".tys", ".tyd", ".json") and p.parent.name not in COMMITTED_AS_IS
    )
    assert written == committed
    for path in written:
        mine, theirs = tmp_path / path, CORPUS / path
        if path.suffix == ".tyd":
            a, b = Container.read(mine), Container.read(theirs)
            assert a.meta == b.meta, path
            _assert_same_arrays(a, b, path)
        elif path.suffix == ".tys":
            _assert_close_across_platforms(
                _without_generator(json.loads(mine.read_text())), _without_generator(json.loads(theirs.read_text())), path
            )
        elif path.name == "cases.json":
            for i, (a, b) in enumerate(zip(json.loads(mine.read_text()), json.loads(theirs.read_text()), strict=True)):
                _assert_close_across_platforms(a, b, f"{path}[{i}]", b["tolerance"])
        else:
            _assert_close_across_platforms(json.loads(mine.read_text()), json.loads(theirs.read_text()), path)


def test_the_generator_run_in_place_keeps_every_recorded_answer(tmp_path, monkeypatch):
    shutil.copytree(CORPUS, tmp_path, dirs_exist_ok=True)
    generate = _generate()
    monkeypatch.setattr(generate, "CORPUS", tmp_path)
    monkeypatch.setattr(generate, "OUT", tmp_path)
    generate.main()
    for path in sorted(CORPUS.glob("*/cases.json")):
        mine, theirs = json.loads((tmp_path / path.relative_to(CORPUS)).read_text()), json.loads(path.read_text())
        assert [c["name"] for c in mine] == [c["name"] for c in theirs], path.parent.name
        for i, (a, b) in enumerate(zip(mine, theirs, strict=True)):
            _assert_close_across_platforms(a, b, f"{path.parent.name}[{i}]", b["tolerance"])
