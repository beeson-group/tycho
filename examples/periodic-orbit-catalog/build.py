"""JPL's Three-Body Periodic Orbit Catalog, continued with PyDyLAN, as one TyCHO page.

The script reads ``periodic-orbit-catalog-input.tyd``, which holds every member of every family branch of the seven
systems of the catalog, and thins every branch to at most ``MEMBERS`` members. It writes the thinned catalog as
``periodic-orbit-catalog.tyd`` and the page ``periodic-orbit-catalog.html`` next to this script. It imports only
NumPy, pytycho, and the standard library, and it loads ``pack.py`` and ``bifurcations.py`` from the same directory.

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
stores them. The build of the page DOES NOT integrate. The place ``at`` of a bifurcation is a fractional index among all members of
the branch in the input, and among the kept members in the thinned catalog. ``on_kept`` describes how one is turned into the other,
and which bifurcations are left out because the members between them are not kept.

Sample: the folder ``sample`` holds a few of JPL's answers of the Earth-Moon system, trimmed to about 40 members each,
whose origin is recorded in ``sample/manifest.json``. With ``--sample OUT``, the script packs them with ``pack.py``,
their bifurcations included, and builds a small page from the result into ``OUT``, without the input file.

Slide: with ``--slide``, the script writes only ``periodic-orbit-catalog-slide.html``, a page for a slide of a talk.
Its ``<tycho-viewer minimal="slide">`` is written in its HTML, so that a host page can set ``autoplay`` and ``noexport`` on it.
The page does not hold the catalog, the side panel, or ``page.js``.
The viewer shows the branch ``SLIDE`` in the colors of the dark page, in the rotating frame.
Its camera looks from where the camera of the page looks at first, and it frames the family in a panel of 16:9.
The ``SLIDE_MEMBERS`` members that the page previews are drawn faint.
They are taken from the members that the page built with the same ``--members`` and ``--rule`` keeps.
The current member of the page is drawn bold, with a head that goes around it once in each loop of the clock.
The script integrates these members with the integrator of ``bifurcations.py`` and samples them as the page does.
It reads the colors, the clock, the tolerances, and the numbers of samples from ``page.js`` and ``catalog.js``.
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
INPUT_SHA256: str | None = "1a7faa1d22bca9ee35957cd27ec06094450539679d14d7f05185acaa3a810698"
NAME = "periodic-orbit-catalog"
TITLE = "Periodic orbit catalog"
MEMBERS = 1000
# the least number of kept members between two bifurcations of one type, as MERGE of bifurcations.py among all members
MERGE = 2
RULES = ("arc", "every")
# the branch that the page shows at first, which the slide variant shows alone, and the number of members that the page previews at
# first, i.e. `count` of `view` in page.js
SLIDE = {"system": "earth-moon", "family": "halo", "libr": 1, "branch": "N"}
SLIDE_MEMBERS = 30
# the angles in degrees at which a 3d camera stands at first, at which the camera of the slide frames the family in a panel of 16:9
SLIDE_VIEW = {"azimuth": -58.0, "elevation": 25.5}
SLIDE_ASPECT = 16 / 9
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
def load(name: str):
    """The module ``name`` of this example, from the file ``name.py`` in the same directory."""
    spec = importlib.util.spec_from_file_location(f"periodic_orbit_catalog_{name}", HERE / f"{name}.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_pack():
    """The module ``pack.py`` of this example."""
    return load("pack")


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


def literal(name: str, file: str = "page.js"):
    """The value of the top-level constant ``name`` of ``file``, a literal of arrays, objects, strings in single quotes, and numbers.

    A constant with a comment, an escape, or another quote is refused, since it would be read wrong.
    """
    match = re.search(rf"^(?:export )?const {name} = (.*?);$", _read(file, ""), re.MULTILINE | re.DOTALL)
    if match is None:
        raise SystemExit(f"{file} does not declare the constant {name} at column zero")
    if re.search(r'\\|//|/\*|["`]', match[1]):
        raise SystemExit(f"the constant {name} of {file} holds a comment, an escape, or a quote other than ', which build.py cannot read")
    quoted = re.sub(r"([{,]\s*)([A-Za-z_$][\w$]*)\s*:", r'\1"\2":', match[1]).replace("'", '"')
    try:
        return json.loads(re.sub(r",(\s*[\]}])", r"\1", quoted))
    except json.JSONDecodeError as error:
        raise SystemExit(f"the constant {name} of {file} is not a literal of arrays, objects, strings, and numbers: {error}") from None


def sampled(state: np.ndarray, period: float, mu: float, options: dict) -> tuple[np.ndarray, np.ndarray]:
    """The positions and the times of the orbit from ``state`` over one ``period``, sampled as ``propagate`` of ``catalog.js`` samples it.

    The orbit is integrated with the integrator of ``bifurcations.py`` at the tolerance ``rtol`` of ``options``, which is also its
    absolute tolerance. The number of samples is the number of accepted steps plus one, raised to ``minSamples`` and capped at
    ``maxSamples``. The samples lie at equal fractions of the steps, as on the page. Between the ends of a step, they are
    interpolated by the cubic Hermite polynomial of the positions and the velocities at these ends, in place of the dense output.
    """
    if options.get("atol", options["rtol"]) != options["rtol"]:
        raise SystemExit(f"the integrator of bifurcations.py takes one tolerance, but rtol is {options['rtol']} and atol {options['atol']}")
    steps = load("bifurcations").integrate(state[None], np.array([period]), mu, options["rtol"], record=True)[1]
    n = max(2, min(max(len(steps), options["minSamples"]), options["maxSamples"]))
    at = np.linspace(0, len(steps) - 1, n)
    k = np.minimum(at.astype(int), len(steps) - 2)
    f = (at - k)[:, None]
    h = (steps[k + 1, 0] - steps[k, 0])[:, None] * period
    positions = (
        (2 * f**3 - 3 * f**2 + 1) * steps[k, 1:4]
        + (f**3 - 2 * f**2 + f) * h * steps[k, 4:7]
        + (3 * f**2 - 2 * f**3) * steps[k + 1, 1:4]
        + (f**3 - f**2) * h * steps[k + 1, 4:7]
    )
    return positions, (steps[k, 0] + f[:, 0] * (steps[k + 1, 0] - steps[k, 0])) * period


def framing(points: np.ndarray, azimuth: float, elevation: float, aspect: float) -> dict:
    """The camera keyframe at ``azimuth`` and ``elevation`` that frames ``points`` in a panel whose width over height is ``aspect``."""
    a, e = np.radians(azimuth), np.radians(elevation)
    normal = np.array([np.cos(e) * np.cos(a), np.cos(e) * np.sin(a), np.sin(e)])
    right = np.cross([0.0, 0.0, 1.0], normal)
    right /= np.linalg.norm(right)
    up = np.cross(normal, right)
    across, upward = points @ right, points @ up
    middle = points.mean(0)
    center = middle + right * ((across.min() + across.max()) / 2 - middle @ right) + up * ((upward.min() + upward.max()) / 2 - middle @ up)
    width = 1.12 * max(np.ptp(across), np.ptp(upward) * aspect)
    return {"at": 0, "center": center.tolist(), "width": float(width), "azimuth": azimuth, "elevation": elevation}


def slide_scene(source: ty.Container, members: int = MEMBERS, rule: str = "arc") -> ty.Scene:
    """The scene of the slide variant, i.e. the branch ``SLIDE`` in the colors of the dark page, without the side panel.

    The faint family is the ``SLIDE_MEMBERS`` members that the page spreads evenly over the members kept by the thinning with
    ``members`` and ``rule``. The bold orbit is the current member of the page, the middle one of the kept members, and its head
    goes around it once in each loop of the clock. Both are integrated over one period and sampled as on the page, by
    :func:`sampled` with the options ``FAINT`` and ``BOLD`` of ``page.js``. The colors and the clock are read from ``page.js``,
    the layers are styled as in ``page.js``, and the positions are in the nondimensional rotating frame, as on the page in its
    first units. The camera looks from where a 3d camera looks at first, and it frames the family and the bold orbit in a panel of
    16:9.
    """
    catalog = source.meta["catalog"]
    entry = next(b for b in catalog["branches"] if all(b[k] == v for k, v in SLIDE.items()))
    if entry["mirror_of"]:
        raise SystemExit(
            f"the branch {entry['key']} of the slide is the mirror image of {entry['mirror_of']}, which is stored in its place"
        )
    system = next(s for s in catalog["systems"] if s["id"] == SLIDE["system"])
    mu = system["mass_ratio"]
    key = entry["key"]
    state, period, jacobi = source.array(f"{key}/state"), source.array(f"{key}/period"), source.array(f"{key}/jacobi")
    keep = kept(source, key, members, rule)
    shown = keep[np.unique(np.round(np.linspace(0, len(keep) - 1, min(SLIDE_MEMBERS, len(keep)))).astype(int))]
    current = keep[len(keep) >> 1]

    colormap, body_color, palette = literal("COLORMAP"), literal("BODY_COLOR"), literal("PALETTE")["dark"]
    faint, bold = literal("FAINT"), {"rtol": literal("TOLERANCE", "catalog.js"), **literal("BOLD")}
    scene = ty.Scene(theme={"background": "#050505", "foreground": palette["ink"], "grid": "#232320"})
    rotating = scene.frame("rotating", label="rotating", axes=("x", "y", "z"), unit="DU")
    primary, secondary = system["primary"], system["secondary"]
    scene.body("primary", frame=rotating, position=(-mu, 0, 0), label=primary, color=body_color[primary][0])
    scene.body("secondary", frame=rotating, position=(1 - mu, 0, 0), label=secondary, color=body_color[secondary][0])
    for k, point in enumerate(system["L"]):
        scene.body(f"L{k + 1}", frame=rotating, position=point, label=f"L{k + 1}", color=palette["dim"])

    family = scene.trajectory_set("family", frame=rotating)
    drawn = []
    for i in shown:
        positions, time = sampled(state[i], float(period[i]), mu, faint)
        family.add(positions, channels={"time": time}, parameters={"jacobi": float(jacobi[i])})
        drawn.append(positions)
    family.describe("jacobi", label="C")
    orbit = scene.trajectory_set("orbit", frame=rotating)
    positions, time = sampled(state[current], float(period[current]), mu, bold)
    orbit.add(positions, channels={"time": time}, parameters={"jacobi": float(jacobi[current])})
    drawn.append(positions)
    orbit.describe("jacobi", label="C")
    surfaces = scene.trajectory_set("surfaces", frame=rotating)
    circle = np.linspace(0, 2 * np.pi, 49)
    for center, radius in ((-mu, system["radius_primary"]), (1 - mu, system["radius_secondary"])):
        for u, v in ((0, 1), (0, 2), (1, 2)):
            points = np.zeros((len(circle), 3))
            points[:, 0] = center
            points[:, u] += radius / system["lunit"] * np.cos(circle)
            points[:, v] += radius / system["lunit"] * np.sin(circle)
            surfaces.add(points)

    color = {
        "parameter": "jacobi",
        "colormap": colormap,
        "range": [float(jacobi[keep].min()), float(jacobi[keep].max())],
        "truncate": palette["truncate"],
    }
    layers = [
        ty.trajectories(family, color=color, opacity=0.35, width=1),
        ty.trajectories(orbit, color=color, width=2.5, head={"size": 11, "edge": palette["ink"], "edge_width": 1.5}),
        ty.trajectories(orbit, trail={"fraction": 0.06}, color=palette["ink"], width=2),
        ty.trajectories(surfaces, read_from="reference", fit=False, color=palette["ink"], opacity=0.7, width=1),
        ty.body("primary", size=8),
        ty.body("secondary", size=6),
        *(ty.body(f"L{k + 1}", size=4) for k in range(len(system["L"]))),
        ty.axes(),
        ty.grid(),
    ]
    scene.clock(**literal("CLOCK"))
    camera = {"kind": "3d", "keyframes": [framing(np.concatenate(drawn), **SLIDE_VIEW, aspect=SLIDE_ASPECT)]}
    scene.panel("rotating", frame=rotating, reference=ty.reference(orbit, 0), layers=layers, camera=camera, label="rotating")
    scene.layout("rotating")
    scene.playback()
    return scene


def build_slide(input_path: Path, out_dir: Path, members: int = MEMBERS, rule: str = "arc", runtime: str | None = None) -> Path:
    """Writes the slide variant into ``out_dir``, and returns its path."""
    scene = slide_scene(read_input(input_path), members, rule)
    out_dir.mkdir(parents=True, exist_ok=True)
    page = out_dir / f"{NAME}-slide.html"
    sizes = scene.write_html(page, title=TITLE, minimal="slide", runtime=runtime)
    print(f"wrote {page} ({sizes['page'] / 1e6:.2f} MB)")
    return page


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("--input", type=Path, default=INPUT, help="the input container from the GitHub Release")
    parser.add_argument("--out", type=Path, default=HERE, help="the directory to write the page and the thinned catalog into")
    parser.add_argument("--members", type=int, default=MEMBERS, help="the most members kept per branch")
    parser.add_argument("--rule", choices=RULES, default="arc", help="equal steps of arc length, or every k-th member")
    parser.add_argument("--compare", metavar="KEY", help="print the members of the branch KEY that each rule keeps, and write nothing")
    parser.add_argument("--sample", type=Path, metavar="OUT", help="build a small page from the answers in sample/ into OUT")
    parser.add_argument("--slide", action="store_true", help=f"write the variant for a slide of a talk, {NAME}-slide.html, alone")
    args = parser.parse_args(argv)
    if args.members < 2:
        parser.error("--members must be at least 2")
    if args.sample:
        build_sample(args.sample)
    elif args.slide:
        build_slide(args.input, args.out, args.members, args.rule)
    elif args.compare:
        print(json.dumps(compare(read_input(args.input), args.compare, args.members)))
    else:
        build(args.input, args.out, args.members, args.rule)


if __name__ == "__main__":
    sys.exit(main())
