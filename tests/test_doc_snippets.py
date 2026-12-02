from __future__ import annotations

import re
import runpy
from pathlib import Path

import pytycho.html

ROOT = Path(__file__).resolve().parents[1]
SKILL = ROOT / "skills" / "tycho" / "SKILL.md"
MINIMAL_SCENE = re.compile(r"<!-- minimal-scene:start -->\n```python\n(.*?)```\n<!-- minimal-scene:end -->", re.DOTALL)


def test_the_minimal_scene_writes_its_page(tmp_path, monkeypatch):
    text = SKILL.read_text(encoding="utf-8")
    match = MINIMAL_SCENE.search(text)
    assert match, "the python fence between the minimal-scene markers of SKILL.md was not found"
    assert text.index("```python") == match.start() + len("<!-- minimal-scene:start -->\n")
    script = tmp_path / "minimal_scene.py"
    script.write_text(match.group(1), encoding="utf-8")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(pytycho.html, "runtime_js", lambda: "console.log('tycho')")
    runpy.run_path(str(script), run_name="__main__")
    assert "<tycho-viewer" in (tmp_path / "loop.html").read_text(encoding="utf-8")
