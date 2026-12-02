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
Top-level declarations are checked for shared names at column zero.
Destructuring declarations are outside this check.

Bifurcations: the bifurcations and collisions of every branch are read from its entry in the meta of the input, where ``pack.py``
stores them. The build DOES NOT integrate. The place ``at`` of a bifurcation is a fractional index among all members of the branch in the
input, and among the kept members in the thinned catalog. ``on_kept`` describes how one is turned into the other, and which
bifurcations are left out because the members between them are not kept.

Sample: the folder ``sample`` holds a few of JPL's answers of the Earth-Moon system, trimmed to about 40 members each,
whose origin is recorded in ``sample/manifest.json``. With ``--sample OUT``, the script packs them with ``pack.py``,
their bifurcations included, and builds a small page from the result into ``OUT``, without the input file.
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
INPUT_SHA256: str | None = "56ce6ff090967ba9c9cff27e5ec32d16db0acc84a0f5469d2136e1b8ab70bdb6"
NAME = "periodic-orbit-catalog"
TITLE = "Periodic orbit catalog"
MEMBERS = 1000
# the least number of kept members between two bifurcations of one type, as MERGE of bifurcations.py among all members
MERGE = 2
RULES = ("arc", "every")
PLACEHOLDER = "document.body.textContent = 'examples/periodic-orbit-catalog/page.js does not exist yet.';"
EXPORT = re.compile(r"^export[ \t]+(?=(?:(?:async[ \t]+)?function|class|const|let|var)\b)", re.MULTILINE)
IMPORT = re.compile(r"^import\s*\{([^}]*)\}\s*from\s*(['\"])\./catalog\.js\2[ \t]*;?[ \t]*$", re.MULTILINE)
RUNTIME_IMPORT = re.compile(r"\bimport\s*([(.])")
MODULE_SYNTAX = re.compile(r"^[ \t]*(?:import|export)\b", re.MULTILINE)
DECLARED_NAME = re.compile(
    r"^(?:(?:async[ \t]+)?function(?:[ \t]*\*[ \t]*|[ \t]+)|(?:class|const|let|var)[ \t]+)((?:[^\W\d]|\$)[\w$]*)",
    re.MULTILINE,
)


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
    stored, keeps = {}, {}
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
        keeps[key] = keep
    for entry, packed in zip(catalog["branches"], source.meta["catalog"]["branches"], strict=True):
        if entry["mirror_of"]:
            entry["count"], entry["pieces"] = stored[entry["mirror_of"]]["count"], stored[entry["mirror_of"]]["pieces"]
        entry["bifurcations"] = on_kept(packed["bifurcations"], keeps[entry["mirror_of"] or entry["key"]], packed["pieces"])
    catalog["thinning"] = {"rule": rule, "members": members}
    return writer


def on_kept(bifurcations: list[dict], keep: np.ndarray, pieces: list[int]) -> list[dict]:
    """The bifurcations of a branch, with the place ``at`` of each as a fractional index among the kept members ``keep``.

    Each place is given as a fractional index among all members of the branch, of which ``pieces`` start a new piece. A place
    between two kept members of its piece is interpolated linearly between them. Any other place is moved to the nearest kept
    member of its piece, since the page draws a bifurcation between the two kept members around its place. A bifurcation in a
    piece without a kept member is left out.

    Of a run of bifurcations of one type, each within ``MERGE`` kept members of the one before, only the first is kept, as
    ``bifurcations.py`` does among all members. A fold is a tangent bifurcation in this rule.
    """
    bounds = [0, *pieces, int(keep[-1]) + 1]
    out, last = [], {}
    for bifurcation in bifurcations:
        piece = int(np.searchsorted(bounds, int(bifurcation["at"]), side="right")) - 1
        inside = np.flatnonzero((keep >= bounds[piece]) & (keep < bounds[piece + 1]))
        if len(inside) == 0:
            continue
        at = round(float(np.interp(bifurcation["at"], keep[inside], inside)), 3)
        kind = "tangent" if bifurcation["type"] == "fold" else bifurcation["type"]
        previous, last[kind] = last.get(kind, -np.inf), int(at)
        if int(at) - previous >= MERGE:
            out.append({**bifurcation, "at": at})
    return out


def module(catalog_js: str, page_js: str) -> str:
    """The page module with the catalog declarations in the same scope."""
    for filename, script in (("catalog.js", catalog_js), ("page.js", page_js)):
        if match := RUNTIME_IMPORT.search(script):
            syntax = "dynamic import" if match[1] == "(" else "import.meta"
            line = script.count("\n", 0, match.start()) + 1
            raise SystemExit(f"{filename}:{line} uses {syntax}")

    catalog = EXPORT.sub("", catalog_js)
    imports = IMPORT.findall(page_js)
    if len(imports) > 1 or any(re.search(r"\bas\b", names) for names, _ in imports):
        raise SystemExit("page.js must import from ./catalog.js at most once, by name and without renaming")
    page = IMPORT.sub(lambda match: "\n" * match[0].count("\n"), page_js)
    for filename, script in (("catalog.js", catalog), ("page.js", page)):
        if match := MODULE_SYNTAX.search(script):
            line = script.count("\n", 0, match.start()) + 1
            raise SystemExit(f"{filename}:{line} has an unsupported {match[0].strip()}")

    shared = set(DECLARED_NAME.findall(catalog)) & set(DECLARED_NAME.findall(page))
    if shared:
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
