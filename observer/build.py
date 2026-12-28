from __future__ import annotations

import argparse
import base64
import contextlib
import faulthandler
import hashlib
import importlib.util
import io
import json
import math
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zlib
from collections.abc import Callable
from html import escape
from pathlib import Path
from typing import NamedTuple

import numpy as np

import pytycho as ty
from pytycho.container import ContainerWriter
from pytycho.html import MAX_STRING

OBSERVER = Path(__file__).resolve().parent
ROOT = OBSERVER.parent
OUT = OBSERVER / "_build"
RUNTIME = ROOT / "web" / "dist" / "tycho.js"
RUNTIME_COLORS = ROOT / "web" / "src" / "runtime" / "colors.ts"
INTERACTION = re.compile(r"^export const INTERACTION = \{ dark: '(#[0-9a-f]{6})', light: '(#[0-9a-f]{6})' \} as const;$", re.MULTILINE)
RUNTIME_COLORMAPS = RUNTIME_COLORS.with_name("colormaps.ts")
TURBO = re.compile(r"^  turbo: parsed\(\[(.+)\]\),$", re.MULTILINE)
BRAND = ROOT / "talk" / "brand"
ICONS = ("favicon-32x32.png", "favicon-192x192.png", "apple-touch-icon-180x180.png")
CATALOG = OBSERVER / "catalog"
UNITS = json.loads((CATALOG / "units.json").read_text(encoding="utf-8"))
CATALOG_INPUT = CATALOG / "periodic-orbit-catalog-input.tyd"
CATALOG_FIXTURE = ROOT / "spec" / "catalog" / "fixture"
CATALOG_TOOL = ("index.html", "tool.css", "page.js", "catalog.js", "parameter-panel.js", "page.css")
SOLAR_SYSTEM_EPHEMERIS = "solar-system-ephemeris"
SOLAR_SYSTEM_EPHEMERIS_EXAMPLE = ROOT / "examples" / SOLAR_SYSTEM_EPHEMERIS
SOLAR_SYSTEM_EPHEMERIS_INPUT = SOLAR_SYSTEM_EPHEMERIS_EXAMPLE / "ephemeris.tyd"
SOLAR_SYSTEM_MOONS_INPUT = SOLAR_SYSTEM_EPHEMERIS_EXAMPLE / "inner-moons.tyd"
SOLAR_SYSTEM_SMALL_MOONS_INPUT = SOLAR_SYSTEM_EPHEMERIS_EXAMPLE / "small-moons.tyd"
KERNELS = SOLAR_SYSTEM_EPHEMERIS_EXAMPLE / "kernels.json"
HOME_MAP_BYTES = 150_000
STUB_SAMPLES = 8
MOON_ERROR_PX = 0.5
MOON_PICTURE_PX = 1440
MOON_CAMERA_WIDTHS = 0.8
MAPS = "maps"
SHIPPED_MAPS = ROOT / "src" / "pytycho" / "_maps"
NOTICES = ROOT / "THIRD_PARTY_NOTICES.md"
MAP_CARDS = '<ul class="maps"></ul>'
MAP_COUNT = "<span data-map-count></span>"
KINDS = {"Real": "real", "Enhanced": "enhanced", "Artwork": "artwork"}
MAP_KEYS = {"map", "body", "source", "website", "captured", "kind", "imagery", "note"}
NOTICE_ROW = re.compile(r"^\| `([\w-]+)\.webp` \| (.+?) \| (.+?) \|$", re.MULTILINE)
BYTES = "<span data-bytes></span>"
OBSERVER_ADDRESS = "https://tycho.observer/"
LICENSED_ADDRESS = "https://beeson-server.tail46620a.ts.net/"
SAVED_PAGE_SCRIPT = OBSERVER / "saved-page.js"
SAVED_TOOL = "saved.json"
NOT_COPIED = ("build.py", "preview.py", "README.md", "record.json", "_build", "__pycache__", "catalog", "maps.json", SAVED_PAGE_SCRIPT.name)
LOGO = "logo.png"
DOCS = "https://pytycho.readthedocs.io/"
GITHUB = "https://github.com/beeson-group/tycho"
LOCKED = "For holders of a DyLAN license."
ACCESS = "access/?for={folder}"
TILE = (1600, 1000)
RECORDING = (1280, 800)
PLACEHOLDER = re.compile(r'<header class="observer">(.*?)</header>', re.DOTALL)
GENERATED = re.compile(r'<header class="observer">.*?<div class="observer-page"[^>]*>(.*?)</div>.*?</header>', re.DOTALL)
TILES = '<ul class="tiles" aria-label="Tools"></ul>'
TITLE_COLORS = 'data-colormap=""'
COLORMAP_OF_PAGE = re.compile(r'<html [^>]*data-colormap="([^"]+)"')
PREVIEW = re.compile(r'<section class="preview" data-tool="([\w-]+)"></section>\n')
RECORDINGS = '<ul class="recordings"></ul>'
ACCESS_PAGE = '<main class="access">'
ICON_LINK = re.compile(r'[ \t]*<link rel="(?:icon|apple-touch-icon)"[^>]*>\n')
HINT = re.compile(r'<link rel="(?:modulepreload|preload)"[^>]*>\n')
STYLESHEET = re.compile(r'<link rel="stylesheet" href="([^"]+)">')
FIRST_STYLE = re.compile(r'<link rel="stylesheet"|<style|</head>')
SCRIPT = re.compile(r'<script(?=[^>]*\ssrc="([^"]+)")([^>]*)></script>')
EXPORT = re.compile(
    r"^export[ \t]+(?=(?:(?:async[ \t]+)?function(?:[ \t]*\*[ \t]*|[ \t]+)|(?:class|const)[ \t]+)((?:[^\W\d]|\$)[\w$]*))", re.MULTILINE
)
IMPORT = re.compile(r"^import\s*\{([^}]*)\}\s*from\s*(['\"])(\.\.?/[\w./-]+\.js)\2[ \t]*;?[ \t]*$", re.MULTILINE)
RUNTIME_IMPORT = re.compile(r"\bimport\s*([(.])")
MODULE_SYNTAX = re.compile(r"^[ \t]*(?:import|export)\b", re.MULTILINE)
VAR = re.compile(r"\bvar(?=\s+[\w$]|\s*[\[{])")
JOINED = "joined$"
OPENS_CATALOG = "Catalog.open("
LOADS_TEXTURES = "catalog.load("
DECLARES_AT_LOAD = re.compile(r"^const AT_LOAD = ", re.MULTILINE)
FETCHED = re.compile(r"\bfetch\w*\('([^'$]+)'\)")
PREFETCHED_MAP = re.compile(r"\bprefetch\('([\w-]+)'\)")
SCENE_OF_VIEWER = re.compile(r'<tycho-viewer[^>]*\sscene="([^"]+)" data="([^"]+)"')
HERO_MEDIA = re.compile(r"^@media ([^{]+) \{\n(?:(?!\}).*\n)*?\s+--hero-scene: ([a-z]+);", re.MULTILINE)
OBJECT_MAIN = re.compile(r'<main class="object"[^>]*>')


class Input(NamedTuple):
    path: Path
    folder: str
    sha256: str


INPUTS = (
    Input(CATALOG_INPUT, "releases/download/v0.5.0", "b0003e623ac863114010f43337a226f7bb626e08f3b5c42f11a3e97ce3f935a3"),
    Input(
        SOLAR_SYSTEM_EPHEMERIS_INPUT,
        "releases/download/ephemeris-2026-12",
        "275b4633ae19e3eaea9006a24137815f3c468fc6d2a62137a1893f7d9785f15b",
    ),
    Input(
        SOLAR_SYSTEM_MOONS_INPUT, "releases/download/ephemeris-2026-12", "e8b3f60e9111f96b8eafa3306182f0bce06e4000648fd642b342a3713007de6c"
    ),
    Input(
        SOLAR_SYSTEM_SMALL_MOONS_INPUT,
        "releases/download/ephemeris-2026-12",
        "d1d4d64f828c7b47e64cd479d8d79d884a6730f639fe93dbbc7dac74513cc715",
    ),
    Input(
        CATALOG / "maps" / "mars.webp",
        "raw/fcd1b189807ae9cafc91a0a68c960e92e2fa2bd1/src/pytycho/_maps",
        "8f3a0e5b6ff2e03f9a2e33204b85e083818fa532267b5368c855b5c86c529a15",
    ),
)


class Tool(NamedTuple):
    folder: str
    short: str
    name: str
    line: str
    tip: str
    licensed: bool
    takes_object: bool = False
    preview: str = ""
    roles: tuple[str, ...] = ()
    header: str = "tools"


TOOLS = (
    Tool(
        SOLAR_SYSTEM_EPHEMERIS,
        "Solar system",
        "Solar system ephemeris",
        "472 bodies, 5 spacecraft, real ephemeris data, from 1972 to 2062",
        "The Sun, the planets, Pluto, Ceres, Halley's comet, 460 moons, and 5 spacecraft, "
        "at the positions of the SPICE kernels of NAIF and of JPL's Horizons. "
        "From 2050, Pioneer 10, Pioneer 11, and New Horizons follow a Kepler orbit about the Sun. "
        "A press of a button flies to its body. "
        "A long press hides the body, or shows it again, except for a planet, Pluto, or a moon in its own view.",
        False,
    ),
    Tool(
        "catalog",
        "Catalog",
        "Periodic orbit catalog",
        "{orbits} of {systems}",
        "JPL's catalog of periodic orbits of the circular restricted three-body problem, checked and extended by the Beeson Group, "
        "with the stability and the bifurcations of every family.",
        False,
        preview="?preview=saturn-titan/resonant/41",
    ),
    Tool(
        "propagator",
        "Propagator",
        "Astrodynamics propagator",
        "5 models, 5 integrators",
        "Pull an initial velocity from a point, and release it. "
        "Its trajectory is propagated with DyLAN in the S2BP, the CR3BP, the ER3BP, the BCR4BP, or the HR4BP of a planet and its moon.",
        True,
        True,
        "?preview",
    ),
    Tool(
        "corrector",
        "Corrector",
        "Differential corrector",
        "4 models, 1 periodic orbit",
        "Sketch an orbit. It is corrected with DyLAN into a periodic orbit of the CR3BP, "
        "and the orbit is continued to the ER3BP, the BCR4BP, or the HR4BP.",
        True,
        True,
        "?preview",
    ),
    Tool(
        "optimizer",
        "Optimizer",
        "Transfer optimizer",
        "2 models, 1 impulsive transfer",
        "Sketch a transfer from a departure orbit to an arrival orbit. It is fitted with impulsive burns in the S2BP or the CR3BP, "
        "and the burns are optimized with DyLAN for the least Δv or the shortest time of flight.",
        True,
        True,
        "?preview",
        ("departure", "arrival"),
    ),
    Tool(
        MAPS,
        "Surface maps",
        "Surface maps",
        "Every map that pytycho displays on a body",
        "The maps of the Sun, the planets, Pluto, Ceres, their moons, and the rings of Saturn, as pytycho ships them.",
        False,
        header="more",
    ),
    Tool(
        "o",
        "Single object",
        "Single object",
        "1 object, from a link or a .tyo file",
        "One object of the catalog, opened from its link, its identifier, or a .tyo file. "
        "The identifier is 32 characters long and is computed from the recipe of the object.",
        False,
        header="",
    ),
)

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
    "tall": {"dir": "row", "panels": ("inertial", "rotating"), "ratio": 0.4, "inertial_margin": 1.08, "inertial_raised": 0.17},
    "wide": {"dir": "row", "panels": ("rotating", "inertial"), "ratio": 0.62, "inertial_margin": 1.0},
    "narrow": {
        "dir": "col",
        "panels": ("inertial", "rotating"),
        "ratio": 0.3,
        "inertial_margin": 1.0,
        "inertial_share": 0.44,
    },
}
HERO_LEFT = 0.04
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


def interaction_of_runtime() -> str:
    match = INTERACTION.search(RUNTIME_COLORS.read_text(encoding="utf-8"))
    if match is None:
        raise SystemExit(f"{RUNTIME_COLORS.relative_to(ROOT)} does not declare INTERACTION as {{ dark: '#rrggbb', light: '#rrggbb' }}")
    return f"light-dark({match[2]}, {match[1]})"


def turbo_of_runtime() -> str:
    match = TURBO.search(RUNTIME_COLORMAPS.read_text(encoding="utf-8"))
    if match is None:
        raise SystemExit(f"{RUNTIME_COLORMAPS.relative_to(ROOT)} does not declare turbo as parsed(['#rrggbb', ...]) on one line")
    return ", ".join(re.findall(r"#[0-9a-f]{6}", match[1])[1:-1])


def sources(out: Path) -> None:
    shutil.copytree(OBSERVER, out, ignore=shutil.ignore_patterns(*NOT_COPIED), dirs_exist_ok=True)
    tokens = out / "tokens.css"
    text = tokens.read_text(encoding="utf-8")
    given = f"  --tycho-interaction: {interaction_of_runtime()};\n  --tycho-turbo: {turbo_of_runtime()};\n"
    tokens.write_text(text.replace(":root {\n", f":root {{\n{given}", 1), encoding="utf-8")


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
    aspects = {name: float(value) for name, value in HERO_ASPECT.findall((OBSERVER / "observer.css").read_text(encoding="utf-8"))}
    if set(aspects) != set(HERO_LAYOUTS):
        raise SystemExit(
            f"observer.css sets --hero-aspect-<name> for {sorted(aspects)}, and the layouts of the viewer are {sorted(HERO_LAYOUTS)}"
        )
    return aspects


def literal(name: str, script: Path | None = None):
    script = script or CATALOG / "page.js"
    file = f"{script.parent.name}/{script.name}"
    match = re.search(rf"^const {name} = (.*?);$", script.read_text(encoding="utf-8"), re.MULTILINE | re.DOTALL)
    if match is None:
        raise SystemExit(f"{file} does not declare the constant {name} at column zero")
    if re.search(r'\\|//|/\*|["`]', match[1]):
        raise SystemExit(f"the constant {name} of {file} contains a comment, an escape, or a quote other than ', which cannot be read")
    quoted = re.sub(r"([{,]\s*)([A-Za-z_$][\w$]*)\s*:", r'\1"\2":', match[1]).replace("'", '"')
    try:
        return json.loads(re.sub(r",(\s*[\]}])", r"\1", quoted))
    except json.JSONDecodeError as error:
        raise SystemExit(f"the constant {name} of {file} is not a literal of arrays, objects, strings, and numbers: {error}") from error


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


def basis(azimuth: float, elevation: float) -> tuple[np.ndarray, np.ndarray]:
    a, e = np.radians(azimuth), np.radians(elevation)
    normal = np.array([np.cos(e) * np.cos(a), np.cos(e) * np.sin(a), np.sin(e)])
    right = np.cross([0.0, 0.0, 1.0], normal)
    right /= np.linalg.norm(right)
    return right, np.cross(normal, right)


def framing(points: np.ndarray, azimuth: float, elevation: float, aspect: float) -> dict:
    right, up = basis(azimuth, elevation)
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
        load("observer_catalog_pack", CATALOG / "pack.py").pack(sample, None, packed)
        return ty.Container(packed.read_bytes())


def hero_system(source: ty.Container) -> dict:
    catalog = source.meta["catalog"]
    entry = next(b for b in catalog["branches"] if b["key"] == HERO_BRANCH)
    return next(s for s in catalog["systems"] if s["id"] == entry["system"])


def panel_aspects(layout: dict, aspect: float) -> dict:
    first = layout["ratio"]
    shares = dict(zip(layout["panels"], (first, 1 - first), strict=True))
    return {name: aspect * share if layout["dir"] == "row" else aspect / share for name, share in shares.items()}


def hero_raised(keyframe: dict, aspect: float, share: float) -> dict:
    _right, up = basis(keyframe["azimuth"], keyframe["elevation"])
    return {**keyframe, "center": (np.array(keyframe["center"]) - up * share * keyframe["width"] / aspect).tolist()}


def hero_at_left(points: np.ndarray, keyframe: dict, aspect: float, share: float) -> dict:
    right, up = basis(keyframe["azimuth"], keyframe["elevation"])
    across, upward = np.ptp(points @ right), np.ptp(points @ up)
    width = max(across / share, 1.12 * upward * aspect)
    shift = width / 2 - HERO_LEFT * width - across / 2
    return {**keyframe, "center": (np.array(keyframe["center"]) + right * shift).tolist(), "width": float(width)}


def hero_loop(positions: np.ndarray, time: np.ndarray, mu: float) -> np.ndarray:
    turn = np.concatenate([time + j * HERO_PERIOD for j in range(HERO_REVOLUTIONS)])
    whole = np.concatenate([positions] * HERO_REVOLUTIONS) - [-mu, 0, 0]
    closed = np.column_stack(
        [np.cos(turn) * whole[:, 0] - np.sin(turn) * whole[:, 1], np.sin(turn) * whole[:, 0] + np.cos(turn) * whole[:, 1], whole[:, 2]]
    )
    return np.concatenate([closed, np.column_stack([np.cos(turn), np.sin(turn), 0 * turn])])


def hero_scene(source: ty.Container, layout: dict, aspect: float) -> ty.Scene:
    system = hero_system(source)
    mu = system["mass_ratio"]
    state, period, jacobi = (source.array(f"{HERO_BRANCH}/{name}") for name in ("state", "period", "jacobi"))
    faint = {**literal("FAINT"), "maxSamples": HERO_FAINT_SAMPLES}
    bold = {"minSamples": HERO_BOLD_SAMPLES, "maxSamples": HERO_BOLD_SAMPLES}
    [colormap] = COLORMAP_OF_PAGE.findall((OBSERVER / "index.html").read_text(encoding="utf-8"))
    palette = literal("PALETTE")["dark"]
    body_color = literal("BODY_COLOR")
    ground = "#05070a"

    scene = ty.Scene(title=r"Earth-Moon $\mathcal{L}_1$ halo family", theme={"background": ground, "grid": "#1a1d22", "gutter": ground})
    rotating = scene.frame("rotating", label="rotating", axes=("$x$", "$y$", "$z$"), unit="DU")
    moon_fixed = scene.frame(
        "secondary-fixed", label=f"{system['secondary']}-fixed", parent=rotating, origin=(1 - mu, 0, 0), rotation=ty.rotation("z", np.pi)
    )
    inertial = scene.frame(
        "inertial-primary",
        label=f"inertial, {system['primary']}",
        axes=("$x$", "$y$", "$z$"),
        unit="DU",
        parent=rotating,
        origin=(-mu, 0, 0),
        rotation=ty.rotation("z", ty.channel("time")),
    )
    earth_fixed = scene.frame(
        "primary-fixed", label=f"{system['primary']}-fixed", parent=inertial, rotation=ty.rotation("z", ty.channel("spin"))
    )
    for key, frame in (("primary", earth_fixed), ("secondary", moon_fixed)):
        name, radius = system[key], UNITS["bodies"][system[key]]["radius_km"] / UNITS["systems"][system["id"]]["length_km"]
        scene.body(key, frame=frame, position=(0, 0, 0), label=name, color=body_color[name][0], radius=radius, texture=name.lower())
    for k in (0, 1):
        scene.body(f"L{k + 1}", frame=rotating, position=system["L"][k], label=rf"$\mathcal{{L}}_{k + 1}$", color=palette["dim"])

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
        trajectory_set.describe("jacobi", label="$C$")

    color = {
        "parameter": "jacobi",
        "colormap": colormap,
        "range": [float(jacobi.min()), float(jacobi.max())],
        "truncate": palette["truncate"],
    }
    layers = {
        "rotating": [
            ty.trajectories(family, color=color, opacity=0.4, width=1),
            ty.trajectories(orbit, width=2, head={"size": 6}),
            ty.body("primary", size=8, true_size=True),
            ty.body("secondary", size=6, true_size=True),
            ty.body("L1", size=3),
            ty.body("L2", size=3),
        ],
        "inertial": [
            ty.trajectories(orbit, trail=1.0, opacity=0.35, width=1),
            ty.trajectories(orbit, trail=0.12, taper=(0.3, 0.0), width=2, head={"size": 6}),
            ty.body("primary", size=8, true_size=True),
            ty.body("secondary", size=6, true_size=True, trail=1.0),
        ],
    }

    aspects = panel_aspects(layout, aspect)
    loop = hero_loop(positions, time, mu)
    keyframes = {
        "rotating": framing(np.concatenate([*drawn, *(p * [1.0, 1.0, -1.0] for p in drawn)]), **HERO_VIEW, aspect=aspects["rotating"]),
        "inertial": framing(loop, **HERO_INERTIAL_VIEW, aspect=aspects["inertial"]),
    }
    keyframes["inertial"]["width"] *= layout["inertial_margin"]
    keyframes["inertial"] = hero_raised(keyframes["inertial"], aspects["inertial"], layout.get("inertial_raised", 0.0))
    if "inertial_share" in layout:
        keyframes["inertial"] = hero_at_left(loop, keyframes["inertial"], aspects["inertial"], layout["inertial_share"])

    clock = literal("CLOCK")
    looped = {"frame_count": clock["frame_count"] * HERO_REVOLUTIONS, "seconds": clock["seconds"] * HERO_REVOLUTIONS}
    scene.clock(**{**clock, **looped, "revolutions": HERO_REVOLUTIONS})
    reference = ty.reference(orbit, 0)
    for name, frame in (("rotating", rotating), ("inertial", inertial)):
        scene.panel(name, frame=frame, reference=reference, layers=layers[name], camera={"kind": "3d", "keyframes": [keyframes[name]]})
    scene.layout(ty.split(layout["dir"], layout["ratio"], *layout["panels"]))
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
        raise Skipped(f"{CATALOG_INPUT} does not exist. Download it with --fetch")
    folder = out / "catalog"
    if sample:
        shutil.copytree(CATALOG_FIXTURE, folder)
    else:
        with contextlib.redirect_stdout(io.StringIO()):
            load("catalog_release_build", CATALOG / "build.py").build(folder, CATALOG_INPUT)
    for name in CATALOG_TOOL:
        shutil.copyfile(CATALOG / name, folder / name)


def flat_map(color: str) -> np.ndarray:
    def chunk(kind: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    row = b"\0" + bytes.fromhex(color.removeprefix("#")) * 2
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 2, 1, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(row))
    return np.frombuffer(png + chunk(b"IEND", b""), dtype=np.uint8)


def parts_of_view(panel: str) -> tuple[str, str, str]:
    return f"{panel}-moons", f"{panel}-hidden-moons", panel


def arrays_by_view(
    document: dict, source: ty.Container, home_map_bytes: int
) -> tuple[dict[str, np.ndarray], dict[str, dict[str, np.ndarray]]]:
    whole = {name: source.array(name) for name in source.names}
    color = {body["texture"]: body["color"] for body in document["bodies"].values() if "texture" in body}
    sets = document["trajectory_sets"]
    views = next(control for control in document["controls"] if control["kind"] == "views")["views"]
    home, later = dict(whole), {}
    for view in views[1:]:
        if "list_toggle" in view:
            toggle = view["list_toggle"]["input"]
            hidden = [
                layer["sets"]["set"] for layer in document["panels"][view["panel"]]["layers"] if layer.get("visible") == {"input": toggle}
            ]
            later[toggle] = {sets[name][part]: whole[sets[name][part]] for name in hidden for part in ("positions", "offsets")}
            for name in hidden:
                y = whole[sets[name]["positions"]]
                home[sets[name]["positions"]] = y.reshape(sets[name]["trajectories"], -1, 3)[:, :STUB_SAMPLES].reshape(-1, 3)
            home.update({sets[name]["offsets"]: STUB_SAMPLES * np.arange(sets[name]["trajectories"] + 1) for name in hidden})
        inner = [v["panel"] for v in view.get("views", ())]
        shown = {v["panel"] for v in view.get("views", ()) if document["inputs"][v["toggle"]]["default"]}
        maps = [f"maps/{name}" for name in inner if f"maps/{name}" in whole]
        if source.stored_size(f"maps/{view['panel']}") > home_map_bytes:
            maps.append(f"maps/{view['panel']}")
        moons, hidden_moons = {}, {}
        home.update({name: flat_map(color[name]) for name in maps})
        for moon in inner:
            offsets = sets[moon]["offsets"]
            paths = (sets[moon]["positions"], *(c["array"] for c in sets[moon]["channels"].values() if "array" in c))
            (moons if moon in shown else hidden_moons).update({name: whole[name] for name in (*paths, offsets)})
            home.update({name: whole[name][:STUB_SAMPLES] for name in paths})
            home[offsets] = np.array([0, STUB_SAMPLES])
        parts = (moons, hidden_moons, {name: whole[name] for name in maps})
        later.update({name: arrays for name, arrays in zip(parts_of_view(view["panel"]), parts, strict=True) if arrays})
    return home, later


def moon_tolerance(width: float, positions: np.ndarray) -> float:
    camera = MOON_CAMERA_WIDTHS * width
    nearest = camera - np.linalg.norm(positions, axis=1).max()
    return MOON_ERROR_PX * width / MOON_PICTURE_PX * nearest / camera


def moon_sums(document: dict, source: ty.Container) -> dict[str, dict]:
    sum_of_sines = load("sines", OBSERVER / "sines.py").sum_of_sines
    sets = document["trajectory_sets"]
    views = next(control for control in document["controls"] if control["kind"] == "views")["views"]
    widths = {}
    for view in views[1:]:
        width = document["panels"][view["panel"]]["camera"]["keyframes"][0]["width"]
        moons = [v["panel"] for v in view.get("views", ()) if all("start" in c for c in sets[v["panel"]]["channels"].values())]
        widths |= dict.fromkeys(moons, width)

    positions = {moon: source.array(sets[moon]["positions"]) for moon in widths}
    if Path("/proc/cpuinfo").exists():
        faulthandler.enable()
        sys.stderr.write("".join({x for x in Path("/proc/cpuinfo").read_text().splitlines(keepends=True) if x.startswith("model name")}))
        pinned = dict(os.environ)
        free = {k: v for k, v in pinned.items() if k != "OPENBLAS_CORETYPE"}
        for rows in (256, 3000):
            code = f"import numpy as np; np.ones((400, {rows})) @ np.full(({rows}, 400), 2.0)"
            for name, env in (("pinned", pinned), ("free", free)):
                ended = subprocess.run([sys.executable, "-c", code], env=env, check=False, capture_output=True)
                sys.stderr.write(f"product over {rows} rows, {name}: exit code {ended.returncode}\n")
    return {moon: sum_of_sines(positions[moon], moon_tolerance(width, positions[moon])) for moon, width in widths.items()}


def container(arrays: dict[str, np.ndarray], source: ty.Container) -> bytes:
    writer = ContainerWriter(generator=source.header["generator"])
    for name, array in arrays.items():
        writer.add_array(name, array, dtype=source.header["arrays"][name]["dtype"])
    return writer.to_bytes()


def sample_solar_system_ephemeris() -> ty.Scene:
    days = np.linspace(0.0, 360.0, 181)

    def circle(radius: float, period: float) -> np.ndarray:
        angle = 2 * np.pi * days / period
        return radius * np.column_stack([np.cos(angle), np.sin(angle), np.zeros_like(angle)])

    def camera(width: float) -> dict:
        return {
            "kind": "3d",
            "keyframes": [ty.camera_keyframe_3d(0.0, center=(0.0, 0.0, 0.0), width=width, azimuth=-100.0, elevation=25.0)],
        }

    scene = ty.Scene(
        title="A sample of the solar system", theme={"background": "#000000", "foreground": "#d0d0d0", "grid": "#404040"}, light="sun"
    )
    ecliptic = scene.frame("ecliptic", label="inertial, Sun", unit="AU")
    bodies = scene.trajectory_set("bodies", frame=ecliptic, label="planets")
    still = bodies.add(np.zeros((len(days), 3)), channels={"t": days})
    scene.body("sun", trajectory=(bodies, still), label="Sun", color="#ffcc33", radius=0.05, texture="sun", image="sun")
    planets = (("uranus", "Uranus", "#9fd3d6", 1.0, 360.0), ("neptune", "Neptune", "#4f6fd8", 1.5, 720.0))
    for name, label, color, radius, period in planets:
        member = bodies.add(circle(radius, period), channels={"t": days})
        scene.body(name, trajectory=(bodies, member), label=label, color=color, radius=0.03, texture=name, image=name)
    points = (("voyager-2", "Voyager 2", "#40d9c0", 1.2, 480.0), ("halley", "Halley", "#d8ecff", 0.7, 240.0))
    for name, label, color, radius, period in points:
        member = bodies.add(circle(radius, period), channels={"t": days})
        scene.body(name, trajectory=(bodies, member), label=label, color=color)
    scene.clock("epoch", channels=["t"], labels=["days from J2000"], frame_count=3600, range=(0.0, 360.0), seconds=60.0)
    shown = {name: scene.toggle(f"show-{name}", default=True) for name in ("sun", "uranus", "neptune", "oberon")}
    shown |= {name: scene.toggle(f"show-{name}", default=False) for name in ("spacecraft", "halley")}
    around = [ty.body("sun", size=14.0, true_size=True, visible=shown["sun"])]
    around += [ty.body(name, size=10.0, true_size=True, visible=shown[name]) for name in ("uranus", "neptune")]
    reference = ty.reference({"set": "bodies"}, {"index": 1})
    hidden = [ty.body("voyager-2", size=5.0, visible=shown["spacecraft"]), ty.body("halley", size=5.0, visible=shown["halley"])]
    scene.panel("full", frame=ecliptic, label="Solar system", reference=reference, layers=around + hidden, camera=camera(4.0))
    centered = scene.frame("uranus-centered", label="inertial, Uranus", parent=ecliptic, origin={"body": "uranus"})
    orbit = scene.trajectory_set("oberon", frame=centered, label="Oberon")
    orbit.add(circle(0.2, 30.0), channels={"t": days})
    scene.body("oberon", trajectory=(orbit, 0), label="Oberon", color="#a09890", radius=0.01, texture="oberon", image="oberon")
    moon = [ty.body("oberon", size=7.0, trail=0.05, true_size=True, visible=shown["oberon"])]
    far = scene.toggle("small-moons-of-uranus")
    small = scene.trajectory_set(
        "uranus-small", frame=centered, label="small moons of Uranus", interpolation="lagrange-8", uniform_channels={"t": (days[0], 2.0)}
    )
    for name, radius, period in (("Caliban", 0.7, 180.0), ("Sycorax", 0.8, 240.0)):
        small.add(circle(radius, period), label=name)
    moon.append(ty.trajectories(small, "all", line=False, head={"size": 4.0}, read_from="reference", after="hidden", visible=far))
    wide = camera(0.6) | {"wide": {"input": far, "width": 3.0}}
    scene.panel("uranus", frame=centered, label="Uranus", reference=reference, layers=around + moon, camera=wide)
    scene.panel(
        "oberon",
        frame=scene.frame("oberon-centered", label="inertial, Oberon", parent=centered, origin={"body": "oberon"}),
        label="Oberon",
        reference=reference,
        layers=around + moon,
        camera=camera(0.1),
    )
    centered = scene.frame("neptune-centered", label="inertial, Neptune", parent=ecliptic, origin={"body": "neptune"})
    scene.panel("neptune", frame=centered, label="Neptune", reference=reference, layers=around, camera=camera(0.3))
    scene.show("view", panel="full")
    inner = [{"panel": "oberon", "body": "oberon", "toggle": shown["oberon"]}]
    scene.views_control(
        [
            {"panel": "full", "body": "sun", "toggle": shown["sun"]},
            {
                "panel": "uranus",
                "body": "uranus",
                "toggle": shown["uranus"],
                "views": inner,
                "list_toggle": {"input": far, "label": "2 small moons"},
            },
            {"panel": "neptune", "body": "neptune", "toggle": shown["neptune"]},
        ]
    )
    entries = [("Sun", "#ffcc33", "sun"), *((label, color, name) for name, label, color, _, _ in planets)]
    entries += [("Spacecraft", "#808080", "spacecraft"), ("Halley", "#d8ecff", "halley")]
    scene.legend(
        [ty.entry(label, marker=ty.marker("disc", color=color), toggle=shown[name]) for label, color, name in entries],
        (0.99, 0.99),
        columns=1,
        align="end",
        baseline="bottom",
    )
    scene.playback()
    scene.readout("panel", "Date [TDB] ", ty.clock_value(date={"epoch": "2000-01-01T12:00", "to": "minute"}))
    scene.step("equinox", value=60.0, label="Equinox")
    scene.step("voyager-2-launch", value=120.0, label="Voyager 2 launched")
    scene.step("halley-2000", value=180.0, label="Halley at perihelion")
    scene.step("voyager-2-uranus", value=240.0, label="Voyager 2 at Uranus")
    return scene


SAMPLE_PAIRS = [
    {
        "primary": "sun",
        "secondary": "uranus",
        "naif": [10, 799],
        "mu": 4.365e-5,
        "time_s": 4950355.3,
        "parent": "ecliptic",
        "views": ["full", "uranus"],
        "length_km": 149597870.7,
    },
    {
        "primary": "sun",
        "secondary": "neptune",
        "naif": [10, 899],
        "mu": 5.150e-5,
        "time_s": 9900710.7,
        "parent": "ecliptic",
        "views": ["full", "neptune"],
        "length_km": 224396806,
    },
    {
        "primary": "uranus",
        "secondary": "oberon",
        "naif": [799, 704],
        "mu": 3.321e-5,
        "time_s": 412529.6,
        "parent": "uranus-centered",
        "views": ["uranus"],
        "length_km": 29919574.14,
    },
]


def solar_system_ephemeris(out: Path, *, sample: bool = False) -> None:
    folder = out / SOLAR_SYSTEM_EPHEMERIS
    if not sample and not SOLAR_SYSTEM_EPHEMERIS_INPUT.is_file():
        shutil.rmtree(folder)
        raise Skipped(f"{SOLAR_SYSTEM_EPHEMERIS_INPUT} does not exist. Download it with --fetch")
    if sample:
        scene, pairs = sample_solar_system_ephemeris(), SAMPLE_PAIRS
    else:
        example = load("solar_system_ephemeris_example", SOLAR_SYSTEM_EPHEMERIS_EXAMPLE / "build.py")
        try:
            source = example.read_input(SOLAR_SYSTEM_EPHEMERIS_INPUT)
        except example.OlderInput as error:
            shutil.rmtree(folder)
            raise Skipped(str(error)) from None
        scene = example.solar_system_ephemeris(source)
        pairs = [{**pair, **UNITS["systems"][f"{pair['primary']}-{pair['secondary']}"]} for pair in example.pairs()]
    document = {**scene.to_document(), "title": next(t.name for t in TOOLS if t.folder == SOLAR_SYSTEM_EPHEMERIS)}
    source = ty.Container(scene.to_container())
    home, later = arrays_by_view(document, source, HOME_MAP_BYTES)
    views = next(control for control in document["controls"] if control["kind"] == "views")["views"]
    files = {}
    for view in views:
        parts = [f"{name}.tyd" for name in parts_of_view(view["panel"]) if name in later]
        files |= {v["panel"]: parts for v in (view, *view.get("views", ())) if parts}
    files |= {name: [f"{name}.tyd"] for name in later if name in document["inputs"]}
    (folder / "scene.tys").write_text(json.dumps(document, ensure_ascii=False, allow_nan=False, separators=(",", ":")), encoding="utf-8")
    (folder / "views.json").write_text(json.dumps(files), encoding="utf-8")
    (folder / "moons.json").write_text(json.dumps(moon_sums(document, source), separators=(",", ":")), encoding="utf-8")
    kernels = hashlib.sha256(KERNELS.read_bytes()).hexdigest()
    (folder / "pairs.json").write_text(json.dumps({"kernels": kernels, "pairs": pairs}, allow_nan=False), encoding="utf-8")
    (folder / "home.tyd").write_bytes(container(home, source))
    for panel, arrays in later.items():
        (folder / f"{panel}.tyd").write_bytes(container(arrays, source))


def webp_size(data: bytes) -> tuple[int, int]:
    if data[:4] != b"RIFF" or data[8:12] != b"WEBP":
        raise SystemExit("a map is not a WebP file")
    kind = data[12:16]
    if kind == b"VP8X":
        return 1 + int.from_bytes(data[24:27], "little"), 1 + int.from_bytes(data[27:30], "little")
    if kind == b"VP8L":
        bits = int.from_bytes(data[21:25], "little")
        return (bits & 0x3FFF) + 1, ((bits >> 14) & 0x3FFF) + 1
    if kind == b"VP8 " and data[23:26] == b"\x9d\x01\x2a":
        return int.from_bytes(data[26:28], "little") & 0x3FFF, int.from_bytes(data[28:30], "little") & 0x3FFF
    raise SystemExit(f"a map is not a WebP file of a known kind: {kind!r}")


def map_credits() -> dict[str, str]:
    return {name: credit for name, _source, credit in NOTICE_ROW.findall(NOTICES.read_text(encoding="utf-8"))}


def map_scales() -> dict[str, float]:
    example = load("solar_system_ephemeris_example", SOLAR_SYSTEM_EPHEMERIS_EXAMPLE / "build.py")
    radii = {"sun": example.SUN_RADIUS_KM}
    radii.update({body.name: body.radius_km for body in (*example.PLANETS, *example.MOONS, *example.INNER_MOONS)})
    radii.update({name: radius for name, _label, radius, _color in example.SMALL_BODIES if radius is not None})
    scales = {name: 2 * math.pi * radius for name, radius in radii.items()}
    inner, outer = ty.scene._SATURN_RINGS_KM
    scales["saturn-rings"] = outer - inner
    return scales


def significant(value: float) -> str:
    rounded = float(f"{value:.2g}")
    digits = max(0, 1 - math.floor(math.log10(rounded)))
    return f"{rounded:,.{digits}f}"


MAP_FACTS = (("resolution", "Resolution", "px"), ("scale", "Scale", "km/px"), ("captured", "Captured", ""))


def map_values(entry: dict, size: tuple[int, int], span_km: float) -> dict[str, str]:
    width, height = size
    return {
        "resolution": f"{width:,} \N{MULTIPLICATION SIGN} {height:,}",
        "scale": significant(span_km / width),
        "captured": entry["captured"] or "\N{EN DASH}",
    }


def map_items(values: list[dict[str, str]]) -> str:
    items = [
        {"key": key, "label": label, **({"unit": unit} if unit else {}), "chars": max(len(v[key]) for v in values)}
        for key, label, unit in MAP_FACTS
    ]
    return escape(json.dumps(items, ensure_ascii=False))


def map_card(entry: dict, size: tuple[int, int], credit: str, values: dict[str, str]) -> str:
    name, body = entry["map"], entry.get("title", entry["body"])
    width, height = size
    note = escape(f"{entry['imagery']}, from {entry['source']}. {entry['note']}")
    kind = (
        f'<span class="kind" data-kind="{KINDS[entry["kind"]]}">{entry["kind"]}</span>'
        f'<tycho-info text="{note}" label="About the {escape(body)} map"></tycho-info>'
    )
    facts = f'<tycho-readouts class="facts" stack data-values="{escape(json.dumps(values, ensure_ascii=False))}"></tycho-readouts>'
    source = (
        f'<div><dt>Source</dt><dd><a href="{escape(entry["website"])}">{escape(entry["source"])}</a></dd></div>\n'
        f"<div><dt>Credit</dt><dd>{escape(credit)}</dd></div>"
    )
    return (
        f'<li class="map" id="{name}">\n<h2>{escape(body)}</h2>\n<p class="facticity">{kind}</p>\n'
        f'<a class="picture{" strip" if height * 2 != width else ""}" href="{name}.webp">'
        f'<img src="{name}.webp" width="{width}" height="{height}" alt="{escape(body)} map" loading="lazy" decoding="async"></a>\n'
        f'{facts}\n<dl class="source">\n{source}\n</dl>\n</li>\n'
    )


def maps(out: Path) -> None:
    folder = out / MAPS
    entries = json.loads((OBSERVER / MAPS / "maps.json").read_text(encoding="utf-8"))
    shipped = sorted(path.stem for path in SHIPPED_MAPS.glob("*.webp"))
    if incomplete := [entry.get("map") for entry in entries if not entry.keys() >= MAP_KEYS]:
        raise SystemExit(f"observer/maps/maps.json lacks one of {sorted(MAP_KEYS)} in the entries of {incomplete}")
    listed = [entry["map"] for entry in entries]
    if sorted(listed) != shipped:
        raise SystemExit(f"observer/maps/maps.json lists {sorted(listed)}, and pytycho ships {shipped}")
    if unknown := sorted({entry["kind"] for entry in entries} - set(KINDS)):
        raise SystemExit(f"observer/maps/maps.json uses the kinds {unknown}, which are not among {list(KINDS)}")
    credits, scales = map_credits(), map_scales()
    if missing := [name for name in listed if name not in credits]:
        raise SystemExit(f"THIRD_PARTY_NOTICES.md has no row for the maps {missing}")
    if missing := [name for name in listed if name not in scales]:
        raise SystemExit(f"the Solar system ephemeris example does not give the radius of the bodies of the maps {missing}")
    shown = []
    for entry in entries:
        data = (SHIPPED_MAPS / f"{entry['map']}.webp").read_bytes()
        (folder / f"{entry['map']}.webp").write_bytes(data)
        size = webp_size(data)
        shown.append((entry, size, map_values(entry, size, scales[entry["map"]])))
    cards = [map_card(entry, size, credits[entry["map"]], values) for entry, size, values in shown]
    page = folder / "index.html"
    count = f"{len(entries)} maps of {len({entry['body'] for entry in entries})} bodies"
    text = page.read_text(encoding="utf-8").replace(MAP_COUNT, count)
    listed = f'<ul class="maps" data-items="{map_items([values for _entry, _size, values in shown])}">\n{"".join(cards)}</ul>'
    page.write_text(text.replace(MAP_CARDS, listed), encoding="utf-8")


def catalog_data(
    folder: Path, branches: tuple[str, ...] = ("",), names: tuple[str, ...] | None = None, families: bool = False
) -> list[str]:
    path, manifest = latest_manifest(folder)
    latest = path.parent.name
    chosen = [branch for branch in manifest["branches"] if branch["path"].startswith(tuple(branches))]
    blobs = dict.fromkeys(branch["drawn"]["blob"] for branch in chosen)
    listed = manifest.get("bodies", {})
    if unknown := sorted(set(names or ()) - set(listed)):
        raise SystemExit(f"the release {latest} does not have a map of {', '.join(unknown)}")
    bodies = [body for name, body in listed.items() if names is None or name in names]
    maps = dict.fromkeys(
        texture for body in bodies for texture in (body["texture"], *([body["rings"]["texture"]] if "rings" in body else []))
    )
    return [
        "releases.json",
        f"{latest}/manifest.json",
        *(f"blob/{blob}.tyd" for blob in blobs),
        *(f"object/{branch['identifier']}.tyo" for branch in chosen if families),
        *(f"map/{texture}.webp" for texture in maps),
    ]


def module(entry: Path) -> str:
    parts: list[str] = []
    exported: dict[Path, tuple[str, list[str]]] = {}

    def add(path: Path, seen: tuple[Path, ...]) -> None:
        if not path.is_file():
            raise SystemExit(f"{path.name}, which {seen[-1].name} imports, does not exist")
        if path in seen:
            raise SystemExit(f"{path.name} imports itself through {', '.join(p.name for p in seen)}")
        if path in exported:
            return
        script = path.read_text(encoding="utf-8")
        if match := RUNTIME_IMPORT.search(script):
            syntax = "dynamic import" if match[1] == "(" else "import.meta"
            raise SystemExit(f"{path.name}:{script.count(chr(10), 0, match.start()) + 1} uses {syntax}")
        if JOINED in script:
            raise SystemExit(f"{path.name} contains {JOINED}, with which the names of the joined modules start")
        if seen and (match := VAR.search(script)):
            raise SystemExit(f"{path.name}:{script.count(chr(10), 0, match.start()) + 1} uses var, which is visible in the other modules")
        bound = []
        for names, _, source in IMPORT.findall(script):
            if re.search(r"\bas\b", names):
                raise SystemExit(f"{path.name} imports a name with renaming")
            imported = (path.parent / source).resolve()
            add(imported, (*seen, path))
            name, known = exported[imported]
            if unknown := sorted({n.strip() for n in names.split(",")} - {"", *known}):
                raise SystemExit(f"{path.name} imports {', '.join(unknown)}, which {imported.name} does not export")
            bound.append(f"const {{{' '.join(names.split())}}} = {name};")
        own = IMPORT.sub(lambda m: "\n" * m[0].count("\n"), EXPORT.sub("", script) if seen else script)
        if match := MODULE_SYNTAX.search(own):
            raise SystemExit(f"{path.name} has an unsupported {match[0].strip()}")
        own = " ".join((*bound, own))
        if seen:
            exported[path] = f"{JOINED}{len(exported)}", EXPORT.findall(script)
            name, known = exported[path]
            own = f"let {name}; {{ {own}\n;{name} = {{ {', '.join(known)} }}; }}"
        parts.append(own)

    add(entry.resolve(), ())
    return "\n;\n".join(parts)


def inlined(name: str, text: str, tag: str) -> str:
    if tag in text.lower():
        raise SystemExit(f"{name} contains {tag}, which would end its element of the saved page")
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
    page = HINT.sub("", ICON_LINK.sub("", page))
    licensed = any(t.licensed for t in TOOLS if t.folder == folder)
    public = {t.folder for t in TOOLS if (licensed or not t.licensed) and (out / t.folder / "index.html").is_file()}
    page = GENERATED.sub(lambda m: observer_header("../", folder, public, logo=False, page=m[1]), page, 1)
    address = LICENSED_ADDRESS if licensed else OBSERVER_ADDRESS
    page = page.replace('<meta charset="utf-8">\n', f'<meta charset="utf-8">\n<base href="{address}{folder}/">\n', 1)
    page = SCRIPT.sub(script, STYLESHEET.sub(style, page))
    body = page.index("<body")
    first_script = page.find("<script", body)
    at = first_script if first_script != -1 else page.index("</body>", body)
    page = f"{page[:at]}{''.join(embedded)}<script>\n{shim}\n</script>\n{page[at:]}"
    saved = tool / name
    saved.write_text(page, encoding="utf-8")
    return saved


SAVED: tuple[tuple[str, str, Callable[[Path], list[str]]], ...] = (
    ("catalog", "periodic-orbit-catalog.html", lambda folder: catalog_data(folder, families=True)),
)


def named_saved(out: Path) -> list[tuple[str, str, Callable[[Path], list[str]]]]:
    named = []
    for spec in sorted(out.glob(f"*/{SAVED_TOOL}")):
        wanted = json.loads(spec.read_text(encoding="utf-8"))
        spec.unlink()
        release = wanted.get("catalog")
        if release is not None and not (out / "catalog" / "releases.json").is_file():
            raise SystemExit(f"{spec.parent.name}/{SAVED_TOOL} names files of the catalog, which was not built")

        def data(_tool: Path, wanted=wanted) -> list[str]:
            release = wanted.get("catalog")
            if release is None:
                return list(wanted.get("files", []))
            chosen = catalog_data(out / "catalog", tuple(release.get("branches", ())), tuple(release.get("bodies", ())))
            return [*wanted.get("files", []), *(f"../catalog/{path}" for path in chosen)]

        named.append((spec.parent.name, wanted["name"], data))
    return named


def save(out: Path) -> None:
    if not (out / "tycho.js").is_file():
        raise Skipped("the runtime was not built, and a saved page contains it")
    for folder, name, data in (*SAVED, *named_saved(out)):
        if not (out / folder / "index.html").is_file():
            continue
        saved = save_as_html(out, folder, name, data(out / folder))
        tool = out / folder / "index.html"
        size = f"<span data-bytes>, {saved.stat().st_size / 1e6:.1f} MB</span>"
        tool.write_text(tool.read_text(encoding="utf-8").replace(BYTES, size), encoding="utf-8")


def object_page(out: Path) -> None:
    page = (out / "o" / "index.html").read_text(encoding="utf-8")
    if page.count("<main") != 1 or OBJECT_MAIN.search(page) is None:
        raise SystemExit(
            'o/index.html does not have exactly one <main>, the <main class="object"> into which the worker of a licensed build is written'
        )
    kernels = hashlib.sha256(KERNELS.read_bytes()).hexdigest()
    main = f'<main class="object" data-kernels="{kernels}" data-licensed="{LICENSED_ADDRESS}o/">'
    (out / "o" / "index.html").write_text(OBJECT_MAIN.sub(main, page, count=1), encoding="utf-8")


def tools(out: Path, given: Path | None = None) -> None:
    if given is None:
        return
    folders = {t.folder for t in TOOLS}
    for source in sorted(given.iterdir()):
        if source.name not in folders or not (source / "index.html").is_file():
            print(f"left out {source}, which is not a folder of a tool of TOOLS with an index.html")
            continue
        if (out / source.name).exists():
            raise SystemExit(f"the tool {source.name} of {given} is also written by another step")
        shutil.copytree(source, out / source.name, ignore=shutil.ignore_patterns("__pycache__"))


def counted(count: int, noun: str) -> str:
    return f"{count:,} {noun}" + ("" if count == 1 else "s")


def catalog_line(out: Path, line: str) -> str:
    _path, manifest = latest_manifest(out / "catalog")
    orbits = sum(branch["count"] for branch in manifest["branches"])
    return line.format(orbits=counted(orbits, "periodic orbit"), systems=counted(len(manifest["systems"]), "system"))


def icon(name: str) -> str:
    return f'<span class="observer-icon" data-observer-icon="{name}"></span>'


def lock() -> str:
    return f'<button type="button" class="observer-info observer-lock" data-tip="{LOCKED}" aria-label="{LOCKED}">{icon("lock")}</button>'


def address(tool: Tool, present: set[str]) -> str:
    return f"{tool.folder}/" if tool.folder in present else ACCESS.format(folder=tool.folder)


def shown(present: set[str]) -> list[Tool]:
    return [t for t in TOOLS if t.licensed or t.folder in present]


def entry(tool: Tool, root: str, current: str, present: set[str]) -> str:
    here = ' aria-current="page"' if tool.folder == current else ""
    link = f'<a href="{root}{address(tool, present)}"{here}>{tool.short}</a>'
    roles = f' data-roles="{" ".join(tool.roles)}"' if tool.roles else ""
    send = f' data-send="{tool.name}"{roles}' if tool.takes_object else ""
    if tool.folder not in present:
        return f'<li class="observer-locked"{send}>{link}{lock()}</li>'
    return f"<li{send}>{link}</li>"


def more(root: str, current: str, present: set[str]) -> str:
    pages = [t for t in shown(present) if t.header == "more"]
    if not pages:
        return ""
    here = " data-current" if current in {t.folder for t in pages} else ""
    button = (
        f'<button type="button" class="observer-more-button" aria-expanded="false" aria-controls="observer-more-list"{here}>'
        f"More{icon('chevronDown')}</button>"
    )
    entries = "".join(entry(t, root, current, present) for t in pages)
    return f'<nav class="observer-more" aria-label="More">{button}<ul id="observer-more-list">{entries}</ul></nav>\n'


def observer_header(root: str, current: str, present: set[str], *, logo: bool, fire: bool = False, page: str = "") -> str:
    entries = "".join(entry(tool, root, current, present) for tool in shown(present) if tool.header == "tools")
    picture = f'<img src="{root}brand/{LOGO}" width="28" height="28" alt="Beeson Group">' if logo else ""
    mark = (' aria-current="page"' if current == "" else "") + (" data-fire" if fire else "")
    elsewhere = f'<li><a href="{DOCS}">Docs</a></li><li><a href="{GITHUB}">GitHub</a></li>'
    menu = (
        f'<button type="button" class="observer-menu" aria-expanded="false" aria-controls="observer-links">'
        f"Tools{icon('chevronDown')}</button>"
    )
    return (
        f'<header class="observer">\n<a class="observer-mark" href="{root or "./"}"{mark}>TyCHO</a>\n'
        f'<span class="observer-logo">{picture}</span>\n{menu}\n'
        f'<div class="observer-links" id="observer-links">\n<nav class="observer-tools" aria-label="Tools"><ul>{entries}</ul></nav>\n'
        f'<div class="observer-page">{page}</div>\n{more(root, current, present)}'
        f'<nav class="observer-elsewhere" aria-label="Elsewhere"><ul>{elsewhere}</ul></nav>\n</div>\n</header>'
    )


PLAY = (
    '<svg class="play" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 1.2v9.6L10.6 6z"/></svg>'
    '<svg class="stop" viewBox="0 0 12 12" aria-hidden="true"><rect x="2" y="2" width="8" height="8" rx="1"/></svg>'
)


def screen(tool: Tool, present: set[str], *, stage: bool = False) -> str:
    width, height = TILE
    sources = f' data-live="{tool.folder}/{escape(tool.preview)}"' if tool.folder in present else ""
    if tool.licensed:
        sources += f' data-video="tiles/{tool.folder}.mp4"'
    return (
        f'<figure class="pv{" pv-stage" if stage else ""}" data-tool="{tool.folder}" data-name="{tool.name}"{sources}>\n'
        f'<img class="pv-still" src="tiles/{tool.folder}.webp" width="{width}" height="{height}" alt="" decoding="async">'
        f'<span class="pv-cover" aria-hidden="true"></span>'
        f'<button type="button" class="pv-pill" aria-pressed="false" aria-label="Play the preview of {tool.name}">'
        f"{PLAY}<span>Play</span></button>\n</figure>\n"
    )


def tile(tool: Tool, present: set[str], line: str) -> str:
    href, locked = address(tool, present), tool.folder not in present
    return (
        f'<li class="tile{" locked" if locked else ""}">\n{screen(tool, present)}'
        f'{lock() + chr(10) if locked else ""}<h2><a href="{href}">{tool.name}</a>{about(tool)}</h2>\n<p>{escape(line)}</p>\n</li>\n'
    )


def tiles(out: Path, present: set[str]) -> str:
    previewed = [t for t in shown(present) if t.preview]
    if not previewed:
        return ""
    listed = "".join(tile(t, present, catalog_line(out, t.line) if t.folder == "catalog" else t.line) for t in previewed)
    stage = screen(previewed[0], present, stage=True)
    return f'<section class="tools" aria-label="Tools">\n{stage}<ul class="tiles">\n{listed}</ul>\n</section>'


def about(tool: Tool) -> str:
    return (
        f'<button type="button" class="observer-info" data-tip="{escape(tool.tip)}" aria-label="About {tool.name}">{icon("info")}</button>'
    )


def preview(tool: Tool) -> str:
    return (
        f'<section class="preview" aria-labelledby="preview-{tool.folder}">\n'
        f'<h2 id="preview-{tool.folder}"><a href="{tool.folder}/">{tool.name}</a>{about(tool)}</h2>\n<p>{escape(tool.line)}</p>\n'
        f'<tycho-viewer data-arrays="{tool.folder}/" kiosk="views camera" theme="dark" noexport pagescroll></tycho-viewer>\n'
        f'<script src="{tool.folder}/arrays.js" defer></script>\n</section>\n'
    )


def recording(tool: Tool) -> str:
    width, height = RECORDING
    return (
        f'<li data-tool="{tool.folder}">\n<video src="{tool.folder}.mp4" poster="{tool.folder}.webp" width="{width}" height="{height}" '
        f'muted playsinline controls preload="none"></video>\n<h2>{tool.name}</h2>\n<p>{escape(tool.tip)}</p>\n</li>\n'
    )


def header(out: Path) -> None:
    present = {t.folder for t in TOOLS if (out / t.folder / "index.html").is_file()}
    fire = any(t.licensed for t in TOOLS if t.folder in present)
    logo = fire and (BRAND / LOGO).is_file()
    if logo:
        (out / "brand").mkdir(exist_ok=True)
        shutil.copyfile(BRAND / LOGO, out / "brand" / LOGO)
    for page in sorted(out.rglob("*.html")):
        text = page.read_text(encoding="utf-8")
        if PLACEHOLDER.search(text) is None:
            continue
        where = page.parent.relative_to(out).parts
        root = "../" * len(where)
        current = where[0] if where else ""
        text = PLACEHOLDER.sub(
            lambda m, root=root, current=current: observer_header(root, current, present, logo=logo, fire=fire, page=m[1]), text, 1
        )
        links = (
            f'<meta name="tycho-observer" content="{OBSERVER_ADDRESS}">\n<link rel="stylesheet" href="{root}header.css">\n'
            f'<script src="{root}header.js" defer></script>\n</head>'
        )
        text = text.replace("</head>", links, 1)
        first = next(FIRST_STYLE.finditer(text)).start()
        text = f'{text[:first]}<link rel="stylesheet" href="{root}tokens.css">\n{text[first:]}'
        text = PREVIEW.sub(lambda m: "".join(preview(t) for t in TOOLS if t.folder == m[1] and t.folder in present), text)
        if TITLE_COLORS in text:
            example = load("solar_system_ephemeris_example", SOLAR_SYSTEM_EPHEMERIS_EXAMPLE / "build.py")
            text = text.replace(TITLE_COLORS, f'data-colormap="{" ".join(example.TITLE_COLORS)}"', 1)
        if TILES in text:
            text = text.replace(TILES, tiles(out, present))
        if RECORDINGS in text:
            text = text.replace(RECORDINGS, f'<ul class="recordings">\n{"".join(recording(t) for t in TOOLS if t.licensed)}</ul>')
            text = text.replace(ACCESS_PAGE, f'<main class="access" data-address="{LICENSED_ADDRESS}">', 1)
        page.write_text(text, encoding="utf-8")


def relative(file: Path, folder: Path) -> str:
    return Path(os.path.relpath(file, folder)).as_posix()


def latest_manifest(folder: Path) -> tuple[Path, dict]:
    latest = json.loads((folder / "releases.json").read_text(encoding="utf-8"))["releases"][-1]["release"]
    path = folder / latest / "manifest.json"
    return path, json.loads(path.read_text(encoding="utf-8"))


def catalog_at_load(folder: Path, wishes: list[dict], *, textures: bool) -> list[Path]:
    path, manifest = latest_manifest(folder)
    branches = {branch["path"]: branch for branch in manifest["branches"]}
    systems = {system["name"]: system["system"] for system in manifest["systems"]}
    files = [folder / "releases.json", path]
    maps = []
    for wish in ({"system": "earth-moon", "libr": None, "branch": None, **wish} for wish in wishes):
        point = f"L{wish['libr']}" if wish["libr"] else None
        first = branches.get("/".join(filter(None, (wish["system"], wish["family"], point, wish["branch"]))))
        if first is None:
            continue
        drawn = [first["path"]]
        if textures:
            drawn += [into for bifurcation in first["bifurcations"] for into in bifurcation["into"]]
            bodies = [manifest["bodies"][systems[wish["system"]][body]] for body in ("primary", "secondary")]
            maps += [part["texture"] for body in bodies for part in (body, body.get("rings")) if part]
        files += [folder / "blob" / f"{branches[key]['drawn']['blob']}.tyd" for key in drawn]
    return [*files, *(folder / "map" / f"{texture}.webp" for texture in maps)]


def scripts_of(page: Path, text: str) -> tuple[list[Path], list[Path]]:
    own = [(page.parent / source).resolve() for source, _attributes in SCRIPT.findall(text) if "/" not in source and source != "tycho.js"]
    scripts = list(own)
    for script in scripts:
        imported = ((script.parent / source).resolve() for _names, _quote, source in IMPORT.findall(script.read_text(encoding="utf-8")))
        scripts += dict.fromkeys(module for module in imported if module not in scripts)
    return scripts, scripts[len(own) :]


def files_at_load(out: Path, page: Path, scripts: list[Path]) -> list[Path]:
    files, maps = [], []
    for script in scripts:
        code = script.read_text(encoding="utf-8")
        at_load = literal("AT_LOAD", script) if DECLARES_AT_LOAD.search(code) else []
        at_load = list(at_load.values()) if isinstance(at_load, dict) else at_load
        if OPENS_CATALOG in code and (out / "catalog" / "releases.json").is_file():
            files += catalog_at_load(out / "catalog", [w for w in at_load if isinstance(w, dict)], textures=LOADS_TEXTURES in code)
        files += [page.parent / name for name in (*(n for n in at_load if isinstance(n, str)), *FETCHED.findall(code))]
        maps += [out / MAPS / f"{name}.webp" for name in PREFETCHED_MAP.findall(code)]
    return [file for file in dict.fromkeys(file.resolve() for file in (*files, *maps)) if file.is_file()]


def scenes_at_load(out: Path, text: str) -> list[tuple[str, str]]:
    hinted = []
    for scene, data in SCENE_OF_VIEWER.findall(text):
        media = {name: query for query, name in HERO_MEDIA.findall((out / "observer.css").read_text(encoding="utf-8"))}
        folder, default = scene.removesuffix(".tys").rsplit("/", 1)
        queries = {**media, default: f"not ({' or '.join(f'({query})' for query in media.values())})"}
        hinted += [(data, ""), *((f"{folder}/{name}.tys", f' media="{query}"') for name, query in queries.items())]
    return hinted


def hints(out: Path) -> None:
    for page in sorted(out.rglob("index.html")):
        text = page.read_text(encoding="utf-8")
        scripts, imported = scripts_of(page, text)
        files = [(relative(file, page.resolve().parent), "") for file in files_at_load(out.resolve(), page.resolve(), scripts)]
        links = [f'<link rel="modulepreload" href="{relative(module, page.resolve().parent)}">\n' for module in imported]
        links += [
            f'<link rel="preload" href="{file}" as="fetch" crossorigin fetchpriority="low"{media}>\n'
            for file, media in (*scenes_at_load(out, text), *files)
        ]
        page.write_text(text.replace("</head>", f"{''.join(links)}</head>", 1), encoding="utf-8")


STEPS: tuple[tuple[str, Callable[[Path], None]], ...] = (
    ("sources", sources),
    ("icons", icons),
    ("runtime", runtime),
    ("hero", hero),
    ("catalog", catalog),
    ("solar-system-ephemeris", solar_system_ephemeris),
    (MAPS, maps),
    ("o", object_page),
    ("tools", tools),
    ("header", header),
    ("save", save),
    ("hints", hints),
)


def build(out: Path = OUT, *, sample: bool = False, given: Path | None = None) -> list[str]:
    if given is not None and out.resolve().is_relative_to(ROOT):
        raise SystemExit(
            f"{out} is inside this checkout. The tools of --tools are DyLAN-licensed. Name a folder outside this checkout with --out"
        )
    if out.exists():
        shutil.rmtree(out)
    out.mkdir(parents=True)
    skipped = []
    for name, step in STEPS:
        try:
            if sample and step is catalog:
                catalog(out, sample=True)
            elif sample and step is solar_system_ephemeris:
                solar_system_ephemeris(out, sample=True)
            elif step is tools:
                tools(out, given)
            else:
                step(out)
        except Skipped as reason:
            skipped.append(name)
            print(f"skipped {name}: {reason}")
        else:
            print(f"built {name}")
    return skipped


def fetch() -> None:
    for path, folder, sha256 in INPUTS:
        if path.is_file() and hashlib.sha256(path.read_bytes()).hexdigest() == sha256:
            continue
        url = f"{GITHUB}/{folder}/{path.name}"
        path.parent.mkdir(parents=True, exist_ok=True)
        beside = path.with_name(f"{path.name}.download")
        for wait in (1, 2, 4, None):
            try:
                with urllib.request.urlopen(url) as response, beside.open("wb") as file:
                    shutil.copyfileobj(response, file)
                break
            except OSError as error:
                beside.unlink(missing_ok=True)
                temporary = isinstance(error, (urllib.error.URLError, TimeoutError, ConnectionError))
                if isinstance(error, urllib.error.HTTPError):
                    error.close()
                    temporary = error.code == 429 or error.code >= 500
                if wait is None or not temporary:
                    raise SystemExit(f"{url} was not downloaded: {error}") from error
                time.sleep(wait)
        found = hashlib.sha256(beside.read_bytes()).hexdigest()
        if found != sha256:
            beside.unlink()
            raise SystemExit(f"{url} has the SHA-256 {found}, and observer/build.py names {sha256}")
        beside.replace(path)
        print(f"fetched {path.name}")


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Assembles tycho.observer into one folder, ready to be served.")
    parser.add_argument("--out", type=Path, default=OUT, help="the folder to write tycho.observer into, emptied first")
    parser.add_argument(
        "--sample", action="store_true", help="write the small catalog of spec/catalog/fixture, for tests, in place of the release"
    )
    parser.add_argument(
        "--tools",
        type=Path,
        help="a folder whose subfolders, each named after a tool of TOOLS and with an index.html, are built as tools",
    )
    parser.add_argument(
        "--fetch",
        action="store_true",
        help="first download each input that is missing, or that differs from its SHA-256 in INPUTS, from GitHub",
    )
    args = parser.parse_args(argv)
    if args.fetch:
        fetch()
    build(args.out, sample=args.sample, given=args.tools)
    sizes = sorted((p.stat().st_size, p.relative_to(args.out).as_posix()) for p in args.out.rglob("*") if p.is_file())
    for size, path in sizes:
        print(f"{size:>10,}  {path}")


if __name__ == "__main__":
    sys.exit(main())
