"""JPL's Three-Body Periodic Orbit Catalog, continued with PyDyLAN, as one TyCHO page.

The script reads ``periodic-orbit-catalog-input.tyd``, which holds every member of every family branch of the seven
systems of the catalog, and thins every branch to at most ``MEMBERS`` members. It writes the thinned catalog as
``periodic-orbit-catalog.tyd`` and the page ``periodic-orbit-catalog.html`` next to this script. It imports only
NumPy, pytycho, and the standard library, and it loads ``pack.py`` from the same directory.

The input: Download ``periodic-orbit-catalog-input.tyd`` from the latest GitHub Release next to this script::

    gh release download --repo beeson-group/tycho --pattern periodic-orbit-catalog-input.tyd --dir examples/periodic-orbit-catalog

The file is packed from JPL's answers and the members computed with PyDyLAN.
Its layout is described in the docstring of ``pack.py``.

Thinning: By default, the members nearest to equal intervals of arc length in the space of ``pack.normalized`` are kept.
The arc is measured with each step capped at one interval.
With ``--rule every``, every k-th member is kept.
Both rules keep the two ends of a branch.
With ``--compare KEY``, the script prints which members of the branch ``KEY`` each rule keeps.

Page: the page is one HTML file without a template. The script writes into it ``page.css``, the thinned catalog as
base64, the TyCHO runtime, and one module of ``catalog.js`` followed by ``page.js``, and the body is built by
``page.js``. Before it joins the two files, the script removes the keyword ``export`` from the declarations of
``catalog.js`` and the import of ``./catalog.js`` from ``page.js``. It stops at any other ``import`` or ``export``.

Sample: the folder ``sample`` holds a few of JPL's answers of the Earth-Moon system, trimmed to about 40 members each,
whose origin is recorded in ``sample/manifest.json``. With ``--sample OUT``, the script packs and builds a small page
from them into ``OUT``, without the input file.
"""

from __future__ import annotations

import argparse
import base64
import copy
import functools
import hashlib
import importlib.util
import json
import re
import sys
import tempfile
from pathlib import Path

import numpy as np

import pytycho as ty
from pytycho.html import MAX_STRING, runtime_js

HERE = Path(__file__).resolve().parent
INPUT = HERE / "periodic-orbit-catalog-input.tyd"
# the SHA-256 of the released periodic-orbit-catalog-input.tyd, set in each release as described in
# .agents/skills/release/SKILL.md. read_input() checks the file against it if set
INPUT_SHA256: str | None = None
NAME = "periodic-orbit-catalog"
TITLE = "Periodic-orbit catalog"
MEMBERS = 1000
RULES = ("arc", "every")
PLACEHOLDER = "document.body.textContent = 'examples/periodic-orbit-catalog/page.js does not exist yet.';"
DECLARATION = re.compile(r"export\s+(?=(?:async\s+)?(?:function|class|const|let|var)\b)")
IMPORT = re.compile(r"import\s*\{([^}]*)\}\s*from\s*(['\"])\./catalog\.js\2[ \t]*;?")
JS_NAME = re.compile(r"(?:[^\W\d]|\$)[\w$]*")
JS_TOKEN = re.compile(
    r"""(?P<trivia>\s+|//[^\r\n]*|/\*.*?\*/)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|"""
    rf"{JS_NAME.pattern}|=>|.",
    re.DOTALL,
)
TEMPLATE_TEXT = re.compile(r"(?:\\.|[^\\\x60$]|\$(?!\{))*(\$\{|\x60)", re.DOTALL)
REGEXP_LITERAL = re.compile(r"/(?:\\.|[^/\\[\r\n]|\[(?:\\.|[^\]\\\r\n])*\])+/[a-z]*")


@functools.cache
def load_pack():
    """The module ``pack.py`` of this example."""
    spec = importlib.util.spec_from_file_location("periodic_orbit_catalog_pack", HERE / "pack.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def read_input(path: Path) -> ty.Container:
    """The input container, checked against ``INPUT_SHA256`` when the hash is set."""
    if not path.is_file():
        raise SystemExit(f"{path} does not exist. Download {INPUT.name} from the GitHub Release, as the docstring of {__file__} says")
    data = path.read_bytes()
    if path.resolve() == INPUT.resolve() and INPUT_SHA256 is not None:
        digest = hashlib.sha256(data).hexdigest()
        if digest != INPUT_SHA256:
            raise SystemExit(f"{path} has SHA-256 {digest}. The released input has SHA-256 {INPUT_SHA256}")
    return ty.Container(data)


def thin_by_arc(points: np.ndarray, members: int) -> np.ndarray:
    """The members nearest to equal intervals of arc length, with each step capped at one interval."""
    n = len(points)
    if n <= members:
        return np.arange(n)
    steps = load_pack().steps(points)
    # Each possible number of clipped steps gives an upper bound on the interval.
    totals = np.cumsum(np.sort(steps))[n - members :]
    interval = np.min(totals / np.arange(1, members))
    arc = np.r_[0.0, np.cumsum(np.minimum(steps, interval) if interval > 0 else steps)]
    targets = np.linspace(0.0, arc[-1], members)
    after = np.clip(np.searchsorted(arc, targets), 1, n - 1)
    nearer = np.where(targets - arc[after - 1] < arc[after] - targets, after - 1, after)
    nearer[[0, -1]] = [0, n - 1]
    return np.unique(nearer)


def thin_by_count(n: int, members: int) -> np.ndarray:
    """Every k-th member of an ordered branch of ``n`` members, with the smallest k that keeps at most about ``members``, the two
    ends included."""
    if n <= members:
        return np.arange(n)
    k = -(-(n - 1) // (members - 1))
    return np.unique(np.concatenate([np.arange(0, n, k), [n - 1]]))


def kept(source: ty.Container, key: str, members: int, rule: str) -> np.ndarray:
    """The members of the stored branch ``key`` that the thinning rule ``rule`` keeps."""
    state, period = source.array(f"{key}/state"), source.array(f"{key}/period")
    if rule == "every":
        return thin_by_count(len(period), members)
    return thin_by_arc(load_pack().normalized(state, period), members)


def compare(source: ty.Container, key: str, members: int) -> dict[str, list[int]]:
    """The members of the stored branch ``key`` that each thinning rule keeps."""
    return {rule: kept(source, key, members, rule).tolist() for rule in RULES}


def page_container(source: ty.Container, members: int, rule: str) -> ty.ContainerWriter:
    """The thinned catalog, without the Jacobi constants, which the page computes from the states."""
    catalog = copy.deepcopy(source.meta["catalog"])
    writer = ty.ContainerWriter(generator=f"pytycho {ty.__version__}, examples/periodic-orbit-catalog/build.py", meta={"catalog": catalog})
    stored = {}
    for entry in catalog["branches"]:
        if entry["mirror_of"]:
            continue
        key = entry["key"]
        keep = kept(source, key, members, rule)
        writer.add_array(f"{key}/state", source.array(f"{key}/state")[keep], "float64")
        writer.add_array(f"{key}/period", source.array(f"{key}/period")[keep], "float64")
        writer.add_array(f"{key}/stability", source.array(f"{key}/stability")[keep], "float64")
        writer.add_array(f"{key}/source", source.array(f"{key}/source")[keep], "uint8")
        starts = np.searchsorted(keep, entry["pieces"])
        entry["count"] = len(keep)
        entry["pieces"] = sorted({int(i) for i in starts if 0 < i < len(keep)})
        stored[key] = entry
    for entry in catalog["branches"]:
        if entry["mirror_of"]:
            entry["count"], entry["pieces"] = stored[entry["mirror_of"]]["count"], stored[entry["mirror_of"]]["pieces"]
    catalog["thinning"] = {"rule": rule, "members": members}
    return writer


def js_tokens(script: str) -> list[tuple[str, int]]:
    """The tokens and offsets of the script, with comments and literal template text omitted."""
    tokens: list[tuple[str, int]] = []
    braces: list[str] = []
    in_template = False
    offset = 0
    while offset < len(script):
        if in_template:
            text = TEMPLATE_TEXT.match(script, offset)
            if text is None:
                raise SystemExit("The module has an unclosed template literal")
            in_template = False
            offset = text.end()
            if text[1] == "${":
                braces.append(text[1])
                tokens.append(("{", text.start(1)))
            else:
                tokens.append((")", text.start(1)))
            continue
        match = JS_TOKEN.match(script, offset)
        assert match is not None
        offset = match.end()
        if match.lastgroup == "trivia":
            continue
        token = match[0]
        if token == "\x60":
            in_template = True
            token = "("
        elif token == "{":
            braces.append(token)
        elif token == "}" and braces:
            in_template = braces.pop() == "${"
        elif token == "/" and (not tokens or tokens[-1][0] in ("(", "[", "{", "=", ",", ":", "?", "!", "return", "=>", ";")):
            if literal := REGEXP_LITERAL.match(script, match.start()):
                token, offset = literal[0], literal.end()
        tokens.append((token, match.start()))
    return tokens


def module_source(script: str, filename: str) -> tuple[str, set[str]]:
    """The script without its module declarations, and the names declared at the top level."""
    tokens = js_tokens(script)
    words = [word for word, _ in tokens] + ["", ""]
    names = set()
    removed = []
    depth = 0
    imported = False
    variables = False
    for i, (word, offset) in enumerate(tokens):
        previous, following = words[i - 1], words[i + 1]
        if word == "import" and previous != ".":
            if following == "(":
                raise SystemExit(f"{filename} uses dynamic import")
            if following == ".":
                raise SystemExit(f"{filename} uses import.meta")
            match = IMPORT.match(script, offset) if filename == "page.js" and depth == 0 else None
            if imported or match is None or any(not JS_NAME.fullmatch(name.strip()) for name in match[1].rstrip(", \t\r\n").split(",")):
                raise SystemExit(f"{filename} must import from ./catalog.js at most once, by name and without renaming")
            imported = True
            removed.append(match.span())
        elif word == "export" and previous != ".":
            declaration = DECLARATION.match(script, offset) if filename == "catalog.js" and depth == 0 else None
            if declaration is None:
                raise SystemExit(f"{filename} has an unsupported export. Only catalog.js can export declarations")
            removed.append(declaration.span())

        if depth == 0:
            if (word in ("let", "const", "var") and previous != ".") or (variables and word == ","):
                if not JS_NAME.fullmatch(following):
                    raise SystemExit(f"{filename} must declare top-level variables by name")
                names.add(following)
                variables = True
            elif word in ("function", "class") and previous not in (".", "=", ":", ",", "?", "=>"):
                name = words[i + 2] if following == "*" else following
                if JS_NAME.fullmatch(name):
                    names.add(name)
                variables = False
            elif word == ";":
                variables = False
        if word in ("(", "[", "{"):
            depth += 1
        elif word in (")", "]", "}"):
            depth -= 1

    for first, last in reversed(removed):
        script = script[:first] + script[last:]
    return script, names


def module(catalog_js: str, page_js: str) -> str:
    """The page module with the catalog declarations in the same scope."""
    catalog, catalog_names = module_source(catalog_js, "catalog.js")
    page, page_names = module_source(page_js, "page.js")
    if shared := catalog_names & page_names:
        raise SystemExit(f"Both catalog.js and page.js declare {', '.join(sorted(shared))}")
    return f"{catalog}\n;\n{page}"


def page_html(data: bytes, css: str, script: str, runtime: str) -> str:
    """The page, with the container ``data`` embedded as base64."""
    for name, text, tag in (("page.css", css, "</style"), ("the module", script, "</script"), ("the runtime", runtime, "</script")):
        if tag in text.lower():
            raise SystemExit(f"{name} holds {tag}, which would end its element of the page")
    encoded = base64.b64encode(data).decode("ascii")
    if len(encoded) > MAX_STRING:
        raise SystemExit(
            f"the base64 of the catalog is {len(encoded):,} characters, over the {MAX_STRING:,} that Chrome holds in one string"
        )
    return (
        '<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
        f"<title>{TITLE}</title>\n<style>\n{css}\n</style>\n</head>\n<body>\n"
        f'<script type="application/octet-stream" id="catalog-data" data-encoding="base64">{encoded}</script>\n'
        f"<script>{runtime}</script>\n"
        f'<script type="module">\n{script}\n</script>\n</body>\n</html>\n'
    )


def _read(name: str, fallback: str) -> str:
    path = HERE / name
    return path.read_text(encoding="utf-8") if path.is_file() else fallback


def build(input_path: Path, out_dir: Path, members: int = MEMBERS, rule: str = "arc", runtime: str | None = None) -> Path:
    """Writes the thinned catalog and the page into ``out_dir``, and returns the path of the page."""
    source = read_input(input_path)
    writer = page_container(source, members, rule)
    data = writer.to_bytes()
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / f"{NAME}.tyd").write_bytes(data)
    script = module(_read("catalog.js", ""), _read("page.js", PLACEHOLDER))
    html = page_html(data, _read("page.css", ""), script, runtime_js() if runtime is None else runtime)
    page = out_dir / f"{NAME}.html"
    page.write_text(html, encoding="utf-8")
    branches = writer.meta["catalog"]["branches"]
    count = sum(b["count"] for b in branches if not b["mirror_of"])
    print(f"wrote {page} ({len(html) / 1e6:.1f} MB) and {out_dir / f'{NAME}.tyd'} ({len(data) / 1e6:.1f} MB), {count} members stored")
    return page


def build_sample(out_dir: Path, runtime: str | None = None) -> Path:
    """Packs the answers in ``sample`` and builds a page from them into ``out_dir``, and returns the path of the page."""
    out_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as scratch:
        packed = Path(scratch) / "sample-input.tyd"
        load_pack().pack(HERE / "sample", None, packed)
        return build(packed, out_dir, runtime=runtime)


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("--input", type=Path, default=INPUT, help="the input container from the GitHub Release")
    parser.add_argument("--out", type=Path, default=HERE, help="the directory to write the page and the thinned catalog into")
    parser.add_argument("--members", type=int, default=MEMBERS, help="the most members kept per branch")
    parser.add_argument("--rule", choices=RULES, default="arc", help="equal steps of arc length, or every k-th member")
    parser.add_argument("--compare", metavar="KEY", help="print the members of the branch KEY that each rule keeps, and write nothing")
    parser.add_argument("--sample", type=Path, metavar="OUT", help="build a small page from the answers in sample/ into OUT")
    args = parser.parse_args(argv)
    if args.members < 2:
        parser.error("--members must be at least 2")
    if args.sample:
        build_sample(args.sample)
    elif args.compare:
        print(json.dumps(compare(read_input(args.input), args.compare, args.members)))
    else:
        build(args.input, args.out, args.members, args.rule)


if __name__ == "__main__":
    sys.exit(main())
