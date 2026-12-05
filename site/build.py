from __future__ import annotations

import argparse
import contextlib
import importlib.util
import io
import re
import shutil
import sys
import tempfile
from collections.abc import Callable
from pathlib import Path

import numpy as np

import pytycho as ty

SITE = Path(__file__).resolve().parent
ROOT = SITE.parent
OUT = SITE / "_build"
RUNTIME = ROOT / "web" / "dist" / "tycho.js"
BRAND = ROOT / "talk" / "brand"
ICONS = ("favicon-32x32.png", "favicon-192x192.png", "apple-touch-icon-180x180.png")
CATALOG_EXAMPLE = ROOT / "examples" / "periodic-orbit-catalog"
CATALOG_INPUT = CATALOG_EXAMPLE / "periodic-orbit-catalog-input.tyd"
CATALOG_FIXTURE = ROOT / "spec" / "catalog" / "fixture"
CATALOG_MODULES = ("page.js", "catalog.js", "page.css")
CATALOG_TOOL = ("index.html", "tool.css")
SINGLE = "periodic-orbit-catalog.html"
BYTES = "<span data-bytes></span>"
NOT_COPIED = ("build.py", "README.md", "_build", "__pycache__", "catalog")
OBJECT_EXAMPLE = re.compile(r'<a id="example" href="#([^"]+)">')
TOOL = re.compile(r'[ \t]*<li data-folder="([^"]+)">.*?</li>\n', re.DOTALL)

HERO_BRANCH = "earth-moon/halo/L1/N"
HERO_JACOBI = 2.8
HERO_VIEW = {"azimuth": -58.0, "elevation": 22.0}
HERO_ASPECT = re.compile(r"--hero-aspect:\s*([0-9.]+);")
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


def hero_aspect() -> float:
    match = HERO_ASPECT.search((SITE / "site.css").read_text(encoding="utf-8"))
    if match is None:
        raise SystemExit("site.css does not set --hero-aspect, the width over the height of the box of the viewer of the landing page")
    return float(match[1])


def hero_scene(source: ty.Container, example) -> ty.Scene:
    catalog = source.meta["catalog"]
    entry = next(b for b in catalog["branches"] if b["key"] == HERO_BRANCH)
    system = next(s for s in catalog["systems"] if s["id"] == entry["system"])
    mu = system["mass_ratio"]
    state, period, jacobi = (source.array(f"{HERO_BRANCH}/{name}") for name in ("state", "period", "jacobi"))
    shown = np.arange(len(jacobi))
    current = int(np.argmin(np.abs(jacobi - HERO_JACOBI)))
    faint = {**example.literal("FAINT"), "maxSamples": HERO_FAINT_SAMPLES}
    bold = {"minSamples": HERO_BOLD_SAMPLES, "maxSamples": HERO_BOLD_SAMPLES}
    colormap, palette = example.literal("COLORMAP"), example.literal("PALETTE")["dark"]
    body_color = example.literal("BODY_COLOR")

    scene = ty.Scene(title="Earth-Moon L1 halo family", theme={"background": "#05070a", "foreground": palette["ink"], "grid": "#1a1d22"})
    rotating = scene.frame("rotating", label="rotating", axes=("x", "y", "z"), unit="DU")
    for key, x in (("primary", -mu), ("secondary", 1 - mu)):
        name, radius = system[key], system[f"radius_{key}"] / system["lunit"]
        scene.body(key, frame=rotating, position=(x, 0, 0), label=name, color=body_color[name][0], radius=radius)
    for k in (0, 1):
        scene.body(f"L{k + 1}", frame=rotating, position=system["L"][k], label=f"L{k + 1}", color=palette["dim"])

    family = scene.trajectory_set("family", frame=rotating)
    drawn = []
    for i in shown:
        positions, time = example.sampled(state[i], float(period[i]), mu, faint)
        for mirror in (1.0, -1.0):
            family.add(positions * [1.0, 1.0, mirror], channels={"time": time}, parameters={"jacobi": float(jacobi[i])})
        drawn.append(positions)
    orbit = scene.trajectory_set("orbit", frame=rotating)
    positions, time = example.sampled(state[current], float(period[current]), mu, bold)
    orbit.add(positions, channels={"time": time}, parameters={"jacobi": float(jacobi[current])})
    for trajectory_set in (family, orbit):
        trajectory_set.describe("jacobi", label="C")

    color = {
        "parameter": "jacobi",
        "colormap": colormap,
        "range": [float(jacobi[shown].min()), float(jacobi[shown].max())],
        "truncate": palette["truncate"],
    }
    layers = [
        ty.trajectories(family, color=color, opacity=0.4, width=1),
        ty.trajectories(orbit, color=palette["ink"], width=2, head={"size": 6}),
        ty.body("primary", size=8, true_size=True),
        ty.body("secondary", size=6, true_size=True),
        ty.body("L1", size=3),
        ty.body("L2", size=3),
    ]
    points = np.concatenate([*drawn, *(p * [1.0, 1.0, -1.0] for p in drawn)])
    keyframe = example.framing(points, **HERO_VIEW, aspect=hero_aspect())
    camera = {"kind": "3d", "keyframes": [keyframe]}
    scene.clock(**example.literal("CLOCK"))
    scene.panel("rotating", frame=rotating, reference=ty.reference(orbit, 0), layers=layers, camera=camera)
    scene.layout("rotating")
    return scene


def hero(out: Path) -> None:
    sample = CATALOG_EXAMPLE / "sample"
    if not sample.is_dir():
        raise Skipped(f"{sample} does not exist")
    example = load("periodic_orbit_catalog_build", CATALOG_EXAMPLE / "build.py")
    with tempfile.TemporaryDirectory() as scratch, contextlib.redirect_stdout(io.StringIO()):
        packed = Path(scratch) / "sample.tyd"
        example.load_pack().pack(sample, None, packed)
        source = ty.Container(packed.read_bytes())
    (out / "hero").mkdir(exist_ok=True)
    hero_scene(source, example).write(out / "hero" / "scene.tys", out / "hero" / "data.tyd")


def catalog(out: Path, *, sample: bool = False) -> None:
    if not sample and not CATALOG_INPUT.is_file():
        raise Skipped(f"{CATALOG_INPUT} does not exist. Download it as examples/periodic-orbit-catalog/README.md describes")
    if not (out / "tycho.js").is_file():
        raise Skipped("the runtime was not built, and the single-file page holds it")
    folder = out / "catalog"
    example = load("periodic_orbit_catalog_build", CATALOG_EXAMPLE / "build.py")
    runtime_text = (out / "tycho.js").read_text(encoding="utf-8")
    with tempfile.TemporaryDirectory() as scratch, contextlib.redirect_stdout(io.StringIO()):
        if sample:
            shutil.copytree(CATALOG_FIXTURE, folder)
            single = example.build_sample(Path(scratch), runtime=runtime_text)
        else:
            load("catalog_release_build", SITE / "catalog" / "build.py").build(folder, CATALOG_INPUT)
            single = example.build(CATALOG_INPUT, Path(scratch), runtime=runtime_text)
        shutil.copyfile(single, folder / SINGLE)
    for name in CATALOG_MODULES:
        shutil.copyfile(CATALOG_EXAMPLE / name, folder / name)
    for name in CATALOG_TOOL:
        shutil.copyfile(SITE / "catalog" / name, folder / name)
    page = folder / "index.html"
    size = f"<span data-bytes>, {(folder / SINGLE).stat().st_size / 1e6:.1f} MB</span>"
    page.write_text(page.read_text(encoding="utf-8").replace(BYTES, size), encoding="utf-8")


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
