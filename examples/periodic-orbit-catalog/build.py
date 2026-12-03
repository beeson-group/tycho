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
INPUT_SHA256: str | None = "b0003e623ac863114010f43337a226f7bb626e08f3b5c42f11a3e97ce3f935a3"
NAME = "periodic-orbit-catalog"
TITLE = "Periodic orbit catalog"
MEMBERS = 1000
RULES = ("arc", "every")
SLIDE = {"system": "earth-moon", "family": "halo", "libr": 1, "branch": "N"}
SLIDE_MEMBERS = 30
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
    spec = importlib.util.spec_from_file_location(f"periodic_orbit_catalog_{name}", HERE / f"{name}.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def load_pack():
    return load("pack")


def read_input(path: Path) -> ty.Container:
    if not path.is_file():
        raise SystemExit(f"{path} does not exist. Download {INPUT.name} from the GitHub Release, as the docstring of {__file__} says")
    data = path.read_bytes()
    if path.resolve() == INPUT.resolve() and INPUT_SHA256 is not None:
        digest = hashlib.sha256(data).hexdigest()
        if digest != INPUT_SHA256:
            raise SystemExit(f"{path} has SHA-256 {digest}. The released input has SHA-256 {INPUT_SHA256}")
    return ty.Container(data)


def thin_by_arc(points: np.ndarray, members: int) -> np.ndarray:
    n = len(points)
    if n <= members:
        return np.arange(n)
    steps = load_pack().steps(points)
    totals = np.cumsum(np.sort(steps))[n - members :]
    interval = np.min(totals / np.arange(1, members))
    arc = np.r_[0.0, np.cumsum(np.minimum(steps, interval) if interval > 0 else steps)]
    targets = np.linspace(0.0, arc[-1], members)
    after = np.clip(np.searchsorted(arc, targets), 1, n - 1)
    nearer = np.where(targets - arc[after - 1] < arc[after] - targets, after - 1, after)
    nearer[[0, -1]] = [0, n - 1]
    return np.unique(nearer)


def thin_by_count(n: int, members: int) -> np.ndarray:
    if n <= members:
        return np.arange(n)
    k = -(-(n - 1) // (members - 1))
    return np.unique(np.concatenate([np.arange(0, n, k), [n - 1]]))


def kept(source: ty.Container, key: str, members: int, rule: str) -> np.ndarray:
    state, period = source.array(f"{key}/state"), source.array(f"{key}/period")
    if rule == "every":
        return thin_by_count(len(period), members)
    return thin_by_arc(load_pack().normalized(state, period), members)


def compare(source: ty.Container, key: str, members: int) -> dict[str, list[int]]:
    return {rule: kept(source, key, members, rule).tolist() for rule in RULES}


def spheres(names: list[str]) -> tuple[dict[str, dict], ty.Container]:
    scene = ty.Scene()
    surface = scene.frame("surface")
    for name in names:
        scene.body(name, frame=surface, position=(0, 0, 0), radius=1.0, texture=name.lower(), rings="saturn" if name == "Saturn" else None)
    unused = scene.trajectory_set("unused", frame=surface)
    unused.add(np.zeros((2, 3)))
    scene.clock("fraction", channels=["@index"], frame_count=2)
    scene.panel("unused", frame=surface, reference=ty.reference(unused, 0), layers=[])
    kept = ("texture", "portrait", "rings")
    bodies = {name: {k: v for k, v in body.items() if k in kept} for name, body in scene.to_document()["bodies"].items()}
    return bodies, ty.Container(scene.to_container())


def page_container(source: ty.Container, members: int, rule: str) -> ty.ContainerWriter:
    catalog = copy.deepcopy(source.meta["catalog"])
    writer = ty.ContainerWriter(generator=f"pytycho {ty.__version__}, examples/periodic-orbit-catalog/build.py", meta={"catalog": catalog})
    catalog["bodies"], maps = spheres(sorted({s[k] for s in catalog["systems"] for k in ("primary", "secondary")}))
    for name in maps.names:
        writer.add_array(name, maps.array(name), "uint8")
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
    bounds = [0, *pieces, int(keep[-1]) + 1]
    out = []
    for bifurcation in bifurcations:
        piece = int(np.searchsorted(bounds, int(bifurcation["at"]), side="right")) - 1
        inside = np.flatnonzero((keep >= bounds[piece]) & (keep < bounds[piece + 1]))
        if len(inside):
            out.append({**bifurcation, "at": round(float(np.interp(bifurcation["at"], keep[inside], inside)), 3)})
    return out


def module(catalog_js: str, page_js: str) -> str:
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


def page_html(data: bytes, css: str, script: str, runtime: str, preview: bool = False) -> str:
    for name, text, tag in (("page.css", css, "</style"), ("the module", script, "</script"), ("the runtime", runtime, "</script")):
        if tag in text.lower():
            raise SystemExit(f"{name} holds {tag}, which would end its element of the page")
    encoded = base64.b64encode(data).decode("ascii")
    if len(encoded) > MAX_STRING:
        raise SystemExit(
            f"the base64 of the catalog is {len(encoded):,} characters, over the {MAX_STRING:,} that Chrome holds in one string"
        )
    return (
        f'<!doctype html>\n<html lang="en"{" data-preview" if preview else ""}>\n<head>\n<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width, initial-scale=1">\n'
        f"<title>{TITLE}</title>\n<style>\n{css}\n</style>\n</head>\n<body>\n"
        f'<script type="application/octet-stream" id="catalog-data" data-encoding="base64">{encoded}</script>\n'
        f"<script>{runtime}</script>\n"
        f'<script type="module">\n{script}\n</script>\n</body>\n</html>\n'
    )


def _read(name: str, fallback: str) -> str:
    path = HERE / name
    return path.read_text(encoding="utf-8") if path.is_file() else fallback


def build(
    input_path: Path, out_dir: Path, members: int = MEMBERS, rule: str = "arc", runtime: str | None = None, preview: bool = False
) -> Path:
    source = read_input(input_path)
    writer = page_container(source, members, rule)
    data = writer.to_bytes()
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / f"{NAME}.tyd").write_bytes(data)
    script = module(_read("catalog.js", ""), _read("page.js", PLACEHOLDER))
    html = page_html(data, _read("page.css", ""), script, runtime_js() if runtime is None else runtime, preview)
    page = out_dir / f"{NAME}-preview.html" if preview else out_dir / f"{NAME}.html"
    page.write_text(html, encoding="utf-8")
    branches = writer.meta["catalog"]["branches"]
    count = sum(b["count"] for b in branches if not b["mirror_of"])
    print(f"wrote {page} ({len(html) / 1e6:.1f} MB) and {out_dir / f'{NAME}.tyd'} ({len(data) / 1e6:.1f} MB), {count} members stored")
    return page


def build_sample(out_dir: Path, runtime: str | None = None, preview: bool = False) -> Path:
    out_dir.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as scratch:
        packed = Path(scratch) / "sample-input.tyd"
        load_pack().pack(HERE / "sample", None, packed)
        return build(packed, out_dir, runtime=runtime, preview=preview)


def literal(name: str, file: str = "page.js"):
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
    a, e = np.radians(azimuth), np.radians(elevation)
    normal = np.array([np.cos(e) * np.cos(a), np.cos(e) * np.sin(a), np.sin(e)])
    right = np.cross([0.0, 0.0, 1.0], normal)
    right /= np.linalg.norm(right)
    up = np.cross(normal, right)
    across, upward = (points * right).sum(1), (points * up).sum(1)
    middle = points.mean(0)
    center = middle + right * ((across.min() + across.max()) / 2 - middle @ right) + up * ((upward.min() + upward.max()) / 2 - middle @ up)
    width = 1.12 * max(np.ptp(across), np.ptp(upward) * aspect)
    return {"at": 0, "center": center.tolist(), "width": float(width), "azimuth": azimuth, "elevation": elevation}


def slide_scene(source: ty.Container, members: int = MEMBERS, rule: str = "arc") -> ty.Scene:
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
    turned = ty.rotation("z", np.pi)
    fixed = scene.frame("secondary-fixed", label=f"{system['secondary']}-fixed", parent=rotating, origin=(1 - mu, 0, 0), rotation=turned)
    for key, frame, position in (("primary", rotating, (-mu, 0, 0)), ("secondary", fixed, (0, 0, 0))):
        name, radius = system[key], system[f"radius_{key}"] / system["lunit"]
        sphere = {"radius": radius, "texture": name.lower(), "rings": "saturn" if name == "Saturn" else None}
        scene.body(key, frame=frame, position=position, label=name, color=body_color[name][0], **sphere)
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

    color = {
        "parameter": "jacobi",
        "colormap": colormap,
        "range": [float(jacobi[keep].min()), float(jacobi[keep].max())],
        "truncate": palette["truncate"],
    }
    layers = [
        ty.trajectories(family, color=color, opacity=0.35, width=1),
        ty.trajectories(orbit, color=color, width=2.5, head={"size": 7, "edge": palette["ink"], "edge_width": 1}),
        ty.trajectories(orbit, trail={"fraction": 0.06}, color=palette["ink"], width=2),
        ty.body("primary", size=8, true_size=True),
        ty.body("secondary", size=6, true_size=True),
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
    scene = slide_scene(read_input(input_path), members, rule)
    out_dir.mkdir(parents=True, exist_ok=True)
    page = out_dir / f"{NAME}-slide.html"
    sizes = scene.write_html(page, title=TITLE, minimal="slide", runtime=runtime)
    print(f"wrote {page} ({sizes['page'] / 1e6:.2f} MB)")
    return page


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", type=Path, default=INPUT, help="the input container from the GitHub Release")
    parser.add_argument("--out", type=Path, default=HERE, help="the directory to write the page and the thinned catalog into")
    parser.add_argument("--members", type=int, default=MEMBERS, help="the most members kept per branch")
    parser.add_argument("--rule", choices=RULES, default="arc", help="equal steps of arc length, or every k-th member")
    parser.add_argument("--compare", metavar="KEY", help="print the members of the branch KEY that each rule keeps, and write nothing")
    parser.add_argument("--sample", type=Path, metavar="OUT", help="build a small page from the answers in sample/ into OUT")
    parser.add_argument("--slide", action="store_true", help=f"write the variant for a slide of a talk, {NAME}-slide.html, alone")
    parser.add_argument("--preview", action="store_true", help=f"write the variant for the preview on a website, {NAME}-preview.html")
    args = parser.parse_args(argv)
    if args.members < 2:
        parser.error("--members must be at least 2")
    if args.sample:
        build_sample(args.sample, preview=args.preview)
    elif args.slide:
        build_slide(args.input, args.out, args.members, args.rule)
    elif args.preview:
        build(args.input, args.out, args.members, args.rule, preview=True)
    elif args.compare:
        print(json.dumps(compare(read_input(args.input), args.compare, args.members)))
    else:
        build(args.input, args.out, args.members, args.rule)


if __name__ == "__main__":
    sys.exit(main())
