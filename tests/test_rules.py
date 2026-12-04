from __future__ import annotations

import io
import json
import re
import tokenize
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RULES = [ROOT / "docs" / "format.md", ROOT / "docs" / "objects.md", ROOT / "docs" / "catalog.md"]
CORPUS = ROOT / "spec" / "conformance"
PREFIX = re.compile(r"\^?([a-z][a-z0-9-]*): ")
CITATION = re.compile(r"\brules? ((?:`[a-z][a-z0-9-]*`(?:,? and |,? or |, )?)+)")
FSTRING_START = getattr(tokenize, "FSTRING_START", None)
FSTRING_MIDDLE = getattr(tokenize, "FSTRING_MIDDLE", None)


def defined() -> set[str]:
    return {
        name for page in RULES for name in re.findall(r"^\s*- `([a-z][a-z0-9-]*)`\.", page.read_text(encoding="utf-8"), flags=re.MULTILINE)
    }


def _opening(tokens: list[tokenize.TokenInfo], i: int) -> str | None:
    tok = tokens[i]
    if tok.type == tokenize.STRING:
        quoted = re.match(r"[rbfuRBFU]*('|\")(?!\1\1)", tok.string)
        return tok.string[quoted.end() :] if quoted else None
    if tok.type == FSTRING_MIDDLE and i > 0 and tokens[i - 1].type == FSTRING_START and not tokens[i - 1].string.endswith(("'''", '"""')):
        return tok.string
    return None


def cited_in_python(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    tokens = list(tokenize.generate_tokens(io.StringIO(path.read_text(encoding="utf-8")).readline))
    for i, tok in enumerate(tokens):
        where = f"{path.relative_to(ROOT)}:{tok.start[0]}"
        opening = _opening(tokens, i)
        if opening is not None and (m := PREFIX.match(opening)):
            out.setdefault(m.group(1), where)
        if tok.type in (tokenize.STRING, FSTRING_MIDDLE):
            for group in CITATION.findall(tok.string):
                for name in re.findall(r"`([a-z][a-z0-9-]*)`", group):
                    out.setdefault(name, where)
    return out


def cited() -> dict[str, str]:
    out: dict[str, str] = {}
    for path in sorted((ROOT / "src" / "pytycho").glob("*.py")) + sorted((ROOT / "tests").glob("*.py")):
        out.update({k: v for k, v in cited_in_python(path).items() if k not in out})
    for path in sorted(CORPUS.glob("*/rejections.json")):
        for i, case in enumerate(json.loads(path.read_text(encoding="utf-8"))):
            out.setdefault(case["rule"], f"{path.relative_to(ROOT)}[{i}]")
    return out


def test_every_cited_rule_is_defined_in_the_format_page_the_objects_page_or_the_catalog_page():
    names = defined()
    missing = {name: where for name, where in cited().items() if name not in names}
    assert not missing, f"rules cited but not defined in docs/format.md, docs/objects.md, or docs/catalog.md: {missing}"


def test_the_scan_finds_the_rules_of_messages_docstrings_and_rejections():
    found = cited()
    assert {"identifier", "layer-clock", "container-version", "input-scope"} <= set(found)
    assert "pytycho" not in found
