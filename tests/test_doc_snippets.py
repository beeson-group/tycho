from __future__ import annotations

import re
import runpy
from pathlib import Path

import pytest

import pytycho.html

ROOT = Path(__file__).resolve().parents[1]
MINIMAL_SCENE = re.compile(r"<!-- minimal-scene:start -->\n```python\n(.*?)```\n<!-- minimal-scene:end -->", re.DOTALL)


@pytest.mark.parametrize("markdown", ["skills/tycho/SKILL.md", "README.md"])
def test_the_minimal_scene_writes_its_page(markdown, tmp_path, monkeypatch):
    text = (ROOT / markdown).read_text(encoding="utf-8")
    match = MINIMAL_SCENE.search(text)
    assert match, f"the python fence between the minimal-scene markers of {markdown} was not found"
    assert text.index("```python") == match.start() + len("<!-- minimal-scene:start -->\n")
    script = tmp_path / "minimal_scene.py"
    script.write_text(match.group(1), encoding="utf-8")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(pytycho.html, "runtime_js", lambda: "console.log('tycho')")
    runpy.run_path(str(script), run_name="__main__")
    assert "<tycho-viewer" in (tmp_path / "loop.html").read_text(encoding="utf-8")


QUICKSTART = ROOT / "docs" / "quickstart.md"
LITERALINCLUDE = re.compile(r"````\{literalinclude\} (\S+)\n:language: python\n:start-after: \"(.+)\"\n:end-before: \"(.+)\"\n````")


def test_the_quickstart_includes_the_minimal_scene_and_it_writes_its_page(tmp_path, monkeypatch):
    match = LITERALINCLUDE.search(QUICKSTART.read_text(encoding="utf-8"))
    assert match, "the literalinclude of the python snippet of docs/quickstart.md was not found"
    source, start, end = match.groups()
    text = (QUICKSTART.parent / source).read_text(encoding="utf-8")
    code = text.split(start, 1)[1].split(end, 1)[0]
    assert "write_html" in code
    script = tmp_path / "quickstart.py"
    script.write_text(code, encoding="utf-8")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(pytycho.html, "runtime_js", lambda: "console.log('tycho')")
    runpy.run_path(str(script), run_name="__main__")
    assert "<tycho-viewer" in (tmp_path / "loop.html").read_text(encoding="utf-8")
