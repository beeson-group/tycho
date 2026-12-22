from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
SCHEMA = json.loads((ROOT / "spec" / "scene.schema.json").read_text(encoding="utf-8"))


def _described(node: Any, path: str, out: dict[str, str]) -> None:
    if not isinstance(node, dict):
        return
    for group in ("properties", "$defs"):
        for name, child in node.get(group, {}).items():
            out[f"{path}/{group}/{name}"] = child.get("description", "")
            _described(child, f"{path}/{group}/{name}", out)
    for key in ("items", "additionalProperties"):
        _described(node.get(key), f"{path}/{key}", out)
    for key in ("oneOf", "anyOf"):
        for i, child in enumerate(node.get(key, [])):
            if isinstance(child, dict) and "properties" in child:
                out[f"{path}/{key}/{i}"] = child.get("description", "")
            _described(child, f"{path}/{key}/{i}", out)


DESCRIPTIONS: dict[str, str] = {}
_described(SCHEMA, "#", DESCRIPTIONS)


def test_every_key_is_described() -> None:
    assert len(DESCRIPTIONS) > 100
    assert [path for path, description in DESCRIPTIONS.items() if not description.strip()] == []


def test_reference_page_lists_every_definition(tmp_path: Path) -> None:
    spec = importlib.util.spec_from_file_location("reference", ROOT / "docs" / "reference.py")
    assert spec is not None
    assert spec.loader is not None
    reference = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(reference)
    page = tmp_path / "reference.md"
    reference.write(page)
    text = page.read_text(encoding="utf-8")
    assert text.startswith("# Scene reference\n")
    for name in SCHEMA["$defs"]:
        assert f"\n## {name}\n" in text, f"the reference page lacks a section for {name}"
    for name in SCHEMA["properties"]:
        assert f"`{name}`" in text
