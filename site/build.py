from __future__ import annotations

import argparse
import base64
import contextlib
import importlib.util
import io
import json
import math
import re
import shutil
import sys
import tempfile
from collections.abc import Callable
from pathlib import Path

import numpy as np

import pytycho as ty
from pytycho.html import MAX_STRING

SITE = Path(__file__).resolve().parent
ROOT = SITE.parent
OUT = SITE / "_build"
RUNTIME = ROOT / "web" / "dist" / "tycho.js"
BRAND = ROOT / "talk" / "brand"
ICONS = ("favicon-32x32.png", "favicon-192x192.png", "apple-touch-icon-180x180.png")
CATALOG = SITE / "catalog"
CATALOG_INPUT = CATALOG / "periodic-orbit-catalog-input.tyd"
CATALOG_FIXTURE = ROOT / "spec" / "catalog" / "fixture"
CATALOG_TOOL = ("index.html", "tool.css", "page.js", "catalog.js", "page.css")
BYTES = "<span data-bytes></span>"
SITE_ADDRESS = "https://tycho.observer/"
SAVED_PAGE_SCRIPT = SITE / "saved-page.js"
NOT_COPIED = ("build.py", "README.md", "_build", "__pycache__", "catalog", SAVED_PAGE_SCRIPT.name)
ICON_LINK = re.compile(r'[ \t]*<link rel="(?:icon|apple-touch-icon)"[^>]*>\n')
STYLESHEET = re.compile(r'<link rel="stylesheet" href="([^"]+)">')
SCRIPT = re.compile(r'<script(?=[^>]*\ssrc="([^"]+)")([^>]*)></script>')
EXPORT = re.compile(r"^export[ \t]+(?=(?:(?:async[ \t]+)?function|class|const|let|var)\b)", re.MULTILINE)
IMPORT = re.compile(r"^import\s*\{([^}]*)\}\s*from\s*(['\"])(\./[\w.-]+\.js)\2[ \t]*;?[ \t]*$", re.MULTILINE)
RUNTIME_IMPORT = re.compile(r"\bimport\s*([(.])")
MODULE_SYNTAX = re.compile(r"^[ \t]*(?:import|export)\b", re.MULTILINE)
DECLARED_NAME = re.compile(
    r"^(?:(?:async[ \t]+)?function(?:[ \t]*\*[ \t]*|[ \t]+)|(?:class|const|let|var)[ \t]+)((?:[^\W\d]|\$)[\w$]*)",
    re.MULTILINE,
)
OBJECT_EXAMPLE = re.compile(r'<a id="example" href="#([^"]+)">')
TOOL = re.compile(r'[ \t]*<li data-folder="([^"]+)">.*?</li>\n', re.DOTALL)

HERO_BRANCH = "earth-moon/halo/L1/N"
HERO_STATE = (0.8526066419152476, 0.0, 0.17824081444116183, 0.0, 0.2612165377249679, 0.0)
HERO_REVOLUTIONS = 5
HERO_MONTHS = 2
HERO_PERIOD = 2 * math.pi * HERO_MONTHS / HERO_REVOLUTIONS
HERO_EARTH_TURNS = 55
HERO_VIEW = {"azimuth": -58.0, "elevation": 22.0}
HERO_INERTIAL_VIEW = {"azimuth": -58.0, "elevation": 35.0}
HERO_ASPECT = re.compile(r"--hero-aspect-([a-z]+):\s*([0-9.]+);")
HERO_LAYOUTS = {
    "tall": {"dir": "row", "panels": ("inertial", "rotating"), "ratio": 0.4, "inertial_margin": 1.08, "inertial_raised": 0.24},
    "wide": {"dir": "row", "panels": ("rotating", "inertial"), "ratio": 0.62, "inertial_margin": 1.0, "inertial_raised": 0.0},
    "narrow": {"dir": "col", "panels": ("rotating", "inertial"), "ratio": 0.6, "inertial_margin": 1.3, "inertial_raised": 0.0},
}
HERO_FAINT_SAMPLES = 160
HERO_BOLD_SAMPLES = 600


class Skipped(Exception):
    pass


def load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def sources(out: Path) -> None:
    shutil.copytree(SITE, out, ignore=shutil.ignore_patterns(*NOT_COPIED), dirs_exist_ok=True)


def icons(out: Path) -> None:
    if not all((BRAND / name).is_file() for name in ICONS):
        raise Skipped(f"the icons are missing from {BRAND}, hence also from the output")
    (out / "brand").mkdir(exist_ok=True)
    for name in ICONS:
        shutil.copyfile(BRAND / name, out / "brand" / name)


def runtime(out: Path) -> None:
    if not RUNTIME.is_file():
        raise Skipped(f"{RUNTIME} does not exist. Build it with `npm --prefix web ci && npm --prefix web run build`")
    shutil.copyfile(RUNTIME, out / "tycho.js")


def hero_aspects() -> dict[str, float]:
    aspects = {name: float(value) for name, value in HERO_ASPECT.findall((SITE / "site.css").read_text(encoding="utf-8"))}
    if set(aspects) != set(HERO_LAYOUTS):
        raise SystemExit(
            f"site.css sets --hero-aspect-<name> for {sorted(aspects)}, and the layouts of the viewer are {sorted(HERO_LAYOUTS)}"
        )
    return aspects


def literal(name: str):
    match = re.search(rf"^const {name} = (.*?);$", (CATALOG / "page.js").read_text(encoding="utf-8"), re.MULTILINE | re.DOTALL)
    if match is None:
        raise SystemExit(f"catalog/page.js does not declare the constant {name} at column zero")
    if re.search(r'\\|//|/\*|["`]', match[1]):
        raise SystemExit(
            f"the constant {name} of catalog/page.js holds a comment, an escape, or a quote other than ', which cannot be read"
        )
    quoted = re.sub(r"([{,]\s*)([A-Za-z_$][\w$]*)\s*:", r'\1"\2":', match[1]).replace("'", '"')
    try:
        return json.loads(re.sub(r",(\s*[\]}])", r"\1", quoted))
    except json.JSONDecodeError as error:
        raise SystemExit(
            f"the constant {name} of catalog/page.js is not a literal of arrays, objects, strings, and numbers: {error}"
        ) from error


def sampled(state: np.ndarray, period: float, mu: float, options: dict) -> tuple[np.ndarray, np.ndarray]:
    tolerance = options.get("rtol", ty.INTEGRATOR_TOLERANCE)
    run = ty.propagate(
        state,
        mu,
        period,
        rtol=tolerance,
        atol=options.get("atol", tolerance),
        min_samples=options["minSamples"],
        max_samples=options["maxSamples"],
    )
    return run.states[:, :3], run.time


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


def hero_source() -> ty.Container:
    sample = CATALOG / "sample"
    if not sample.is_dir():
        raise Skipped(f"{sample} does not exist")
    with tempfile.TemporaryDirectory() as scratch, contextlib.redirect_stdout(io.StringIO()):
        packed = Path(scratch) / "sample.tyd"
        load("site_catalog_pack", CATALOG / "pack.py").pack(sample, None, packed)
        return ty.Container(packed.read_bytes())


def hero_system(source: ty.Container) -> dict:
    catalog = source.meta["catalog"]
    entry = next(b for b in catalog["branches"] if b["key"] == HERO_BRANCH)
    return next(s for s in catalog["systems"] if s["id"] == entry["system"])


def hero_raised(keyframe: dict, aspect: float, share: float) -> dict:
    a, e = np.radians(keyframe["azimuth"]), np.radians(keyframe["elevation"])
    normal = np.array([np.cos(e) * np.cos(a), np.cos(e) * np.sin(a), np.sin(e)])
    right = np.cross([0.0, 0.0, 1.0], normal)
    up = np.cross(normal, right / np.linalg.norm(right))
    return {**keyframe, "center": (np.array(keyframe["center"]) - up * share * keyframe["width"] / aspect).tolist()}


def hero_scene(source: ty.Container, layout: dict, aspect: float) -> ty.Scene:
    system = hero_system(source)
    mu = system["mass_ratio"]
    state, period, jacobi = (source.array(f"{HERO_BRANCH}/{name}") for name in ("state", "period", "jacobi"))
    faint = {**literal("FAINT"), "maxSamples": HERO_FAINT_SAMPLES}
    bold = {"minSamples": HERO_BOLD_SAMPLES, "maxSamples": HERO_BOLD_SAMPLES}
    colormap, palette = literal("COLORMAP"), literal("PALETTE")["dark"]
    body_color = literal("BODY_COLOR")
    ground = "#05070a"

    scene = ty.Scene(
        title="Earth-Moon L1 halo family", theme={"background": ground, "foreground": palette["ink"], "grid": "#1a1d22", "gutter": ground}
    )
    rotating = scene.frame("rotating", label="rotating", axes=("x", "y", "z"), unit="DU")
    moon_fixed = scene.frame(
        "secondary-fixed", label=f"{system['secondary']}-fixed", parent=rotating, origin=(1 - mu, 0, 0), rotation=ty.rotation("z", np.pi)
    )
    inertial = scene.frame(
        "inertial-primary",
        label=f"inertial, {system['primary']}",
        axes=("x", "y", "z"),
        unit="DU",
        parent=rotating,
        origin=(-mu, 0, 0),
        rotation=ty.rotation("z", ty.channel("time")),
    )
    earth_fixed = scene.frame(
        "primary-fixed", label=f"{system['primary']}-fixed", parent=inertial, rotation=ty.rotation("z", ty.channel("spin"))
    )
    for key, frame in (("primary", earth_fixed), ("secondary", moon_fixed)):
        name, radius = system[key], system[f"radius_{key}"] / system["lunit"]
        scene.body(key, frame=frame, position=(0, 0, 0), label=name, color=body_color[name][0], radius=radius, texture=name.lower())
    for k in (0, 1):
        scene.body(f"L{k + 1}", frame=rotating, position=system["L"][k], label=f"L{k + 1}", color=palette["dim"])

    family = scene.trajectory_set("family", frame=rotating)
    drawn = []
    for i in range(len(jacobi)):
        positions, time = sampled(state[i], float(period[i]), mu, faint)
        for mirror in (1.0, -1.0):
            family.add(positions * [1.0, 1.0, mirror], channels={"time": time}, parameters={"jacobi": float(jacobi[i])})
        drawn.append(positions)
    orbit = scene.trajectory_set("orbit", frame=rotating, periodic=True)
    positions, time = sampled(np.array(HERO_STATE), HERO_PERIOD, mu, bold)
    spin = -2 * math.pi * HERO_EARTH_TURNS / (HERO_REVOLUTIONS * HERO_PERIOD) * time
    orbit.add(positions, channels={"time": time, "spin": spin}, parameters={"jacobi": float(ty.jacobi(np.array(HERO_STATE), mu))})
    for trajectory_set in (family, orbit):
        trajectory_set.describe("jacobi", label="C")

    color = {
        "parameter": "jacobi",
        "colormap": colormap,
        "range": [float(jacobi.min()), float(jacobi.max())],
        "truncate": palette["truncate"],
    }
    ink = palette["ink"]
    layers = {
        "rotating": [
            ty.trajectories(family, color=color, opacity=0.4, width=1),
            ty.trajectories(orbit, color=ink, width=2, head={"size": 6}),
            ty.body("primary", size=8, true_size=True),
            ty.body("secondary", size=6, true_size=True),
            ty.body("L1", size=3),
            ty.body("L2", size=3),
        ],
        "inertial": [
            ty.trajectories(orbit, trail=1.0, color=ink, opacity=0.35, width=1),
            ty.trajectories(orbit, trail=0.12, taper=(0.3, 0.0), color=ink, width=2, head={"size": 6}),
            ty.body("primary", size=8, true_size=True),
            ty.body("secondary", size=6, true_size=True, trail=1.0),
        ],
    }

    first = layout["ratio"]
    shares = dict(zip(layout["panels"], (first, 1 - first), strict=True))
    aspects = {name: aspect * share if layout["dir"] == "row" else aspect / share for name, share in shares.items()}
    turn = np.concatenate([time + j * HERO_PERIOD for j in range(HERO_REVOLUTIONS)])
    whole = np.concatenate([positions] * HERO_REVOLUTIONS) - [-mu, 0, 0]
    closed = np.column_stack(
        [np.cos(turn) * whole[:, 0] - np.sin(turn) * whole[:, 1], np.sin(turn) * whole[:, 0] + np.cos(turn) * whole[:, 1], whole[:, 2]]
    )
    of_the_moon = np.column_stack([np.cos(turn), np.sin(turn), 0 * turn])
    keyframes = {
        "rotating": framing(np.concatenate([*drawn, *(p * [1.0, 1.0, -1.0] for p in drawn)]), **HERO_VIEW, aspect=aspects["rotating"]),
        "inertial": framing(np.concatenate([closed, of_the_moon]), **HERO_INERTIAL_VIEW, aspect=aspects["inertial"]),
    }
    keyframes["inertial"]["width"] *= layout["inertial_margin"]
    keyframes["inertial"] = hero_raised(keyframes["inertial"], aspects["inertial"], layout["inertial_raised"])

    clock = literal("CLOCK")
    looped = {"frame_count": clock["frame_count"] * HERO_REVOLUTIONS, "seconds": clock["seconds"] * HERO_REVOLUTIONS}
    scene.clock(**{**clock, **looped, "revolutions": HERO_REVOLUTIONS})
    reference = ty.reference(orbit, 0)
    for name, frame in (("rotating", rotating), ("inertial", inertial)):
        scene.panel(name, frame=frame, reference=reference, layers=layers[name], camera={"kind": "3d", "keyframes": [keyframes[name]]})
    scene.layout(ty.split(layout["dir"], first, *layout["panels"]))
    return scene


def hero(out: Path) -> None:
    source = hero_source()
    (out / "hero").mkdir(exist_ok=True)
    scenes = {name: hero_scene(source, HERO_LAYOUTS[name], aspect) for name, aspect in hero_aspects().items()}
    containers = {scene.to_container() for scene in scenes.values()}
    if len(containers) != 1:
        raise SystemExit("the scenes of the viewer of the landing page do not share one data container")
    for name, scene in scenes.items():
        (out / "hero" / f"{name}.tys").write_text(json.dumps(scene.to_document(), ensure_ascii=False, allow_nan=False), encoding="utf-8")
    (out / "hero" / "data.tyd").write_bytes(containers.pop())


def catalog(out: Path, *, sample: bool = False) -> None:
    if not sample and not CATALOG_INPUT.is_file():
        raise Skipped(f"{CATALOG_INPUT} does not exist. Download it as site/README.md describes")
    folder = out / "catalog"
    if sample:
        shutil.copytree(CATALOG_FIXTURE, folder)
    else:
        with contextlib.redirect_stdout(io.StringIO()):
            load("catalog_release_build", CATALOG / "build.py").build(folder, CATALOG_INPUT)
    for name in CATALOG_TOOL:
        shutil.copyfile(CATALOG / name, folder / name)


def catalog_data(folder: Path) -> list[str]:
    latest = json.loads((folder / "releases.json").read_text(encoding="utf-8"))["releases"][-1]["release"]
    manifest = json.loads((folder / latest / "manifest.json").read_text(encoding="utf-8"))
    blobs = [branch["drawn"]["blob"] for branch in manifest["branches"]]
    if "maps" in manifest:
        blobs.append(manifest["maps"])
    return ["releases.json", f"{latest}/manifest.json", *(f"blob/{blob}.tyd" for blob in dict.fromkeys(blobs))]


def module(entry: Path, seen: tuple[Path, ...] = ()) -> str:
    if not entry.is_file():
        raise SystemExit(f"{entry.name}, which {seen[-1].name} imports, does not exist")
    script = entry.read_text(encoding="utf-8")
    if match := RUNTIME_IMPORT.search(script):
        syntax = "dynamic import" if match[1] == "(" else "import.meta"
        raise SystemExit(f"{entry.name}:{script.count(chr(10), 0, match.start()) + 1} uses {syntax}")
    if entry in seen:
        raise SystemExit(f"{entry.name} imports itself through {', '.join(p.name for p in seen)}")
    imports = IMPORT.findall(script)
    if any(re.search(r"\bas\b", names) for names, _, _ in imports):
        raise SystemExit(f"{entry.name} imports a name with renaming")
    joined = [module(entry.parent / path, (*seen, entry)) for path in dict.fromkeys(path for _, _, path in imports)]
    own = IMPORT.sub(lambda m: "\n" * m[0].count("\n"), EXPORT.sub("", script) if seen else script)
    for part in (*joined, own):
        if match := MODULE_SYNTAX.search(part):
            raise SystemExit(f"{entry.name} or a module that it imports has an unsupported {match[0].strip()}")
    declared = [set(DECLARED_NAME.findall(part)) for part in (*joined, own)]
    shared = {name for k, names in enumerate(declared) for name in names if any(name in other for other in declared[k + 1 :])}
    if shared:
        raise SystemExit(f"{entry.name} and the modules that it imports declare {', '.join(sorted(shared))} more than once")
    return "\n;\n".join((*joined, own))


def inlined(name: str, text: str, tag: str) -> str:
    if tag in text.lower():
        raise SystemExit(f"{name} holds {tag}, which would end its element of the saved page")
    return text


def save_as_html(out: Path, folder: str, name: str, data: list[str]) -> Path:
    tool = out / folder
    page = (tool / "index.html").read_text(encoding="utf-8")

    def style(match: re.Match) -> str:
        return f"<style>\n{inlined(match[1], (tool / match[1]).read_text(encoding='utf-8'), '</style')}\n</style>"

    def script(match: re.Match) -> str:
        source, attributes = tool / match[1], match[2].replace(f' src="{match[1]}"', "").replace(" defer", "")
        text = module(source) if 'type="module"' in attributes else source.read_text(encoding="utf-8")
        return f"<script{attributes}>\n{inlined(match[1], text, '</script')}\n</script>"

    embedded = []
    for path in data:
        encoded = base64.b64encode((tool / path).read_bytes()).decode("ascii")
        if len(encoded) > MAX_STRING:
            raise SystemExit(
                f"the base64 of {folder}/{path} has {len(encoded):,} characters, over the {MAX_STRING:,} of a string in Chrome"
            )
        embedded.append(f'<script type="application/octet-stream" data-path="{path}">{encoded}</script>\n')
    shim = inlined(SAVED_PAGE_SCRIPT.name, SAVED_PAGE_SCRIPT.read_text(encoding="utf-8"), "</script")
    page = ICON_LINK.sub("", page)
    page = page.replace('<meta charset="utf-8">\n', f'<meta charset="utf-8">\n<base href="{SITE_ADDRESS}{folder}/">\n', 1)
    page = SCRIPT.sub(script, STYLESHEET.sub(style, page))
    page = page.replace("</body>", f"{''.join(embedded)}<script>\n{shim}\n</script>\n</body>", 1)
    saved = tool / name
    saved.write_text(page, encoding="utf-8")
    return saved


SAVED: tuple[tuple[str, str, Callable[[Path], list[str]]], ...] = (("catalog", "periodic-orbit-catalog.html", catalog_data),)


def save(out: Path) -> None:
    if not (out / "tycho.js").is_file():
        raise Skipped("the runtime was not built, and a saved page holds it")
    for folder, name, data in SAVED:
        if not (out / folder / "index.html").is_file():
            continue
        saved = save_as_html(out, folder, name, data(out / folder))
        tool = out / folder / "index.html"
        size = f"<span data-bytes>, {saved.stat().st_size / 1e6:.1f} MB</span>"
        tool.write_text(tool.read_text(encoding="utf-8").replace(BYTES, size), encoding="utf-8")


def object_page(out: Path) -> None:
    page = (out / "o" / "index.html").read_text(encoding="utf-8")
    match = OBJECT_EXAMPLE.search(page)
    if match is None:
        raise SystemExit('o/index.html does not have the example link <a id="example" href="#<address>">')
    if (out / "catalog" / "releases.json").is_file():
        ty.get(match[1], catalog=out / "catalog")


def tools(out: Path) -> None:
    for page in out.rglob("*.html"):
        text = page.read_text(encoding="utf-8")
        kept = TOOL.sub(lambda m, here=page.parent: m[0] if (here / m[1] / "index.html").is_file() else "", text)
        if kept != text:
            page.write_text(kept, encoding="utf-8")


STEPS: tuple[tuple[str, Callable[[Path], None]], ...] = (
    ("sources", sources),
    ("icons", icons),
    ("runtime", runtime),
    ("hero", hero),
    ("catalog", catalog),
    ("o", object_page),
    ("save", save),
    ("tools", tools),
)


def build(out: Path = OUT, *, sample: bool = False) -> list[str]:
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    skipped = []
    for name, step in STEPS:
        try:
            if sample and step is catalog:
                catalog(out, sample=True)
            else:
                step(out)
        except Skipped as reason:
            skipped.append(name)
            print(f"skipped {name}: {reason}")
        else:
            print(f"built {name}")
    return skipped


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Assembles the site into one folder, ready to be served.")
    parser.add_argument("--out", type=Path, default=OUT, help="the folder to write the site into, emptied first")
    parser.add_argument(
        "--sample", action="store_true", help="write the small catalog of spec/catalog/fixture, for tests, in place of the release"
    )
    args = parser.parse_args(argv)
    build(args.out, sample=args.sample)
    sizes = sorted((p.stat().st_size, p.relative_to(args.out).as_posix()) for p in args.out.rglob("*") if p.is_file())
    for size, path in sizes:
        print(f"{size:>10,}  {path}")


if __name__ == "__main__":
    sys.exit(main())
