from __future__ import annotations

import importlib.util
import json
from pathlib import Path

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
        name: {k: v for k, v in info.items() if k not in ("offset", "length", "chunks")} | {"bytes": container.array(name).tobytes()}
        for name, info in container.header["arrays"].items()
    }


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
            assert _layout(a) == _layout(b), path
        elif path.suffix == ".tys":
            assert _without_generator(json.loads(mine.read_text())) == _without_generator(json.loads(theirs.read_text())), path
        else:
            assert json.loads(mine.read_text()) == json.loads(theirs.read_text()), path
