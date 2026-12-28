from __future__ import annotations

import hashlib
import importlib.util
import io
import json
import math
import re
import shutil
import urllib.error
import zlib
from email.message import Message
from html import escape, unescape
from html.parser import HTMLParser
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import numpy as np
import pytest

import pytycho as ty
from pytycho.container import ContainerWriter

ROOT = Path(__file__).resolve().parents[1]
EPHEMERIS = ROOT / "examples" / "solar-system-ephemeris" / "ephemeris.tyd"
PNG = b"\x89PNG\r\n\x1a\n"
LINKED = ("href", "src", "scene", "data", "poster")
HERO_SCENES = ("tall", "wide", "narrow")
ANY_ICON = re.compile(r"<link[^>]*\bicon\b")
BRAND = ROOT / "talk" / "brand"

SDIST = f"{BRAND} is missing, as in the source distribution of pytycho, hence the icons are missing from the built tycho.observer"

needs_the_brand_files = pytest.mark.skipif(not BRAND.is_dir(), reason=SDIST)


def load_observer() -> Any:
    spec = importlib.util.spec_from_file_location("observer_build", ROOT / "observer" / "build.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Links(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.found: list[str] = []

    def handle_starttag(self, tag, attrs):
        self.found += [
            value
            for name, value in attrs
            if name in LINKED and value is not None and (tag == "tycho-viewer") == (name in ("scene", "data"))
        ]


def links(page: Path) -> list[str]:
    parser = Links()
    parser.feed(page.read_text(encoding="utf-8"))
    return parser.found


@pytest.fixture
def observer(tmp_path, monkeypatch):
    module = load_observer()
    runtime = tmp_path / "tycho.js"
    runtime.write_text("var tycho = {};", encoding="utf-8")
    monkeypatch.setattr(module, "RUNTIME", runtime)
    monkeypatch.setattr(module, "CATALOG_INPUT", tmp_path / "missing.tyd")
    monkeypatch.setattr(module, "SOLAR_SYSTEM_EPHEMERIS_INPUT", tmp_path / "missing.tyd")
    return module


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    module = load_observer()
    runtime = tmp_path_factory.mktemp("runtime") / "tycho.js"
    runtime.write_text("var tycho = {};", encoding="utf-8")
    module.RUNTIME = runtime
    module.CATALOG_INPUT = module.SOLAR_SYSTEM_EPHEMERIS_INPUT = runtime.with_name("missing.tyd")
    out = tmp_path_factory.mktemp("observer")
    return out, module.build(out)


@pytest.fixture(scope="module")
def sampled(tmp_path_factory):
    module = load_observer()
    runtime = tmp_path_factory.mktemp("runtime") / "tycho.js"
    runtime.write_text("var tycho = {};", encoding="utf-8")
    module.RUNTIME = runtime
    module.CATALOG_INPUT = module.SOLAR_SYSTEM_EPHEMERIS_INPUT = runtime.with_name("missing.tyd")
    out = tmp_path_factory.mktemp("sampled")
    return out, module.build(out, sample=True)


def without_hero(observer, monkeypatch, **replaced):
    steps = {"hero": lambda _out: None, **replaced}
    monkeypatch.setattr(observer, "STEPS", tuple((name, steps.get(name, step)) for name, step in observer.STEPS))


def samples(observer) -> dict:
    return {
        "catalog": lambda out: observer.catalog(out, sample=True),
        "solar-system-ephemeris": lambda out: observer.solar_system_ephemeris(out, sample=True),
    }


@needs_the_brand_files
def test_the_build_writes_the_runtime_the_landing_page_and_the_scene_of_its_viewer(built):
    out, skipped = built
    assert skipped == ["catalog", "solar-system-ephemeris"]
    assert (out / "tycho.js").read_text(encoding="utf-8") == "var tycho = {};"
    assert (out / "index.html").is_file()
    assert not (out / "build.py").exists()
    assert not (out / "preview.py").exists()
    assert not (out / "README.md").exists()
    data = (out / "hero" / "data.tyd").read_bytes()
    ty.Container(data)
    assert sorted(p.name for p in (out / "hero").iterdir()) == sorted(["data.tyd", *(f"{name}.tys" for name in HERO_SCENES)])
    for name in HERO_SCENES:
        scene = (out / "hero" / f"{name}.tys").read_text(encoding="utf-8")
        assert '"tycho-scene"' in scene
        assert len(scene) + len(data) < 500_000, f"with the scene {name}, the viewer of the landing page fetches more than half a megabyte"


def test_the_box_of_the_viewer_has_one_ratio_and_one_scene_for_each_shape_of_window(observer, built):
    out, _skipped = built
    css = (ROOT / "observer" / "observer.css").read_text(encoding="utf-8")
    assert set(observer.hero_aspects()) == set(HERO_SCENES)
    assert set(re.findall(r"--hero-scene:\s*([a-z]+);", css)) == set(HERO_SCENES)
    assert set(re.findall(r"--hero-aspect:\s*var\(--hero-aspect-([a-z]+)\);", css)) == set(HERO_SCENES)
    page = (out / "index.html").read_text(encoding="utf-8")
    [scene] = re.findall(r'<tycho-viewer[^>]* scene="hero/(\w+)\.tys"', page)
    assert scene in HERO_SCENES


def test_the_panels_of_each_scene_of_the_landing_page_are_laid_out_for_its_shape_of_window(built):
    out, _skipped = built
    layouts = {name: json.loads((out / "hero" / f"{name}.tys").read_text(encoding="utf-8"))["initial"]["layout"] for name in HERO_SCENES}
    assert [layouts["tall"]["dir"], layouts["tall"]["a"]["id"], layouts["tall"]["b"]["id"]] == ["row", "inertial", "rotating"]
    assert [layouts["wide"]["dir"], layouts["wide"]["a"]["id"], layouts["wide"]["b"]["id"]] == ["row", "rotating", "inertial"]
    assert [layouts["narrow"]["dir"], layouts["narrow"]["a"]["id"], layouts["narrow"]["b"]["id"]] == ["col", "inertial", "rotating"]
    assert layouts["tall"]["ratio"] < 0.5 < layouts["wide"]["ratio"]
    assert layouts["narrow"]["ratio"] < 0.5


def test_on_a_phone_the_inertial_panel_draws_the_orbit_in_its_left_part(built, observer):
    out, _skipped = built
    scene = json.loads((out / "hero" / "narrow.tys").read_text(encoding="utf-8"))
    keyframe = scene["panels"]["inertial"]["camera"]["keyframes"][0]
    mu = observer.hero_system(observer.hero_source())["mass_ratio"]
    positions, time = observer.sampled(np.array(observer.HERO_STATE), observer.HERO_PERIOD, mu, {"minSamples": 600, "maxSamples": 600})
    right, _up = observer.basis(keyframe["azimuth"], keyframe["elevation"])
    across = (observer.hero_loop(positions, time, mu) - keyframe["center"]) @ right / keyframe["width"]
    assert across.min() + 0.5 == pytest.approx(observer.HERO_LEFT, abs=1e-6)
    assert np.ptp(across) == pytest.approx(observer.HERO_LAYOUTS["narrow"]["inertial_share"], abs=0.01)


@pytest.mark.parametrize("name", HERO_SCENES)
def test_the_inertial_panel_of_the_landing_page_draws_the_orbit_centered_vertically_and_raised_by_its_layout(built, observer, name):
    out, _skipped = built
    keyframe = json.loads((out / "hero" / f"{name}.tys").read_text(encoding="utf-8"))["panels"]["inertial"]["camera"]["keyframes"][0]
    mu = observer.hero_system(observer.hero_source())["mass_ratio"]
    positions, time = observer.sampled(np.array(observer.HERO_STATE), observer.HERO_PERIOD, mu, {"minSamples": 600, "maxSamples": 600})
    _right, up = observer.basis(keyframe["azimuth"], keyframe["elevation"])
    upward = (observer.hero_loop(positions, time, mu) - keyframe["center"]) @ up
    layout = observer.HERO_LAYOUTS[name]
    height = keyframe["width"] / observer.panel_aspects(layout, observer.hero_aspects()[name])["inertial"]
    raised = layout.get("inertial_raised", 0.0) * height
    assert (upward.min() + upward.max()) / 2 == pytest.approx(raised, abs=1e-3 * np.ptp(upward))


def test_the_bold_orbit_of_the_landing_page_closes_in_the_rotating_frame_and_clears_the_moon(observer):
    source = observer.hero_source()
    system = observer.hero_system(source)
    mu = system["mass_ratio"]
    run = ty.propagate(observer.HERO_STATE, mu, observer.HERO_PERIOD, rtol=1e-13, atol=1e-13, min_samples=4000, max_samples=4000)
    assert np.abs(run.states[-1] - observer.HERO_STATE).max() < 1e-8
    lowest = np.linalg.norm(run.states[:, :3] - [1 - mu, 0, 0], axis=1).min() * observer.UNITS["systems"]["earth-moon"]["length_km"]
    lowest -= observer.UNITS["bodies"]["Moon"]["radius_km"]
    assert lowest > 20_000, f"the bold orbit passes {lowest:.0f} km above the surface of the Moon"


def test_the_loop_of_the_landing_page_closes_in_the_inertial_frame_and_on_the_map_of_the_earth(built, observer):
    out, _skipped = built
    for name in HERO_SCENES:
        scene = json.loads((out / "hero" / f"{name}.tys").read_text(encoding="utf-8"))
        assert scene["frames"]["inertial-primary"]["rotation"] == {"axis": "z", "angle": {"channel": "time"}}
        assert scene["frames"]["primary-fixed"]["rotation"] == {"axis": "z", "angle": {"channel": "spin"}}
        assert scene["clock"]["revolutions"] == observer.HERO_REVOLUTIONS
        assert scene["clock"]["seconds"] == 60
        assert scene["trajectory_sets"]["orbit"]["periodic"] is True
        assert all("texture" in scene["bodies"][key] for key in ("primary", "secondary"))
    container = ty.Container((out / "hero" / "data.tyd").read_bytes())
    time = container.array("orbit/channels/time")
    turns_of_the_frame = observer.HERO_REVOLUTIONS * (time[-1] - time[0]) / (2 * math.pi)
    assert turns_of_the_frame == pytest.approx(observer.HERO_MONTHS, abs=1e-5)
    spin = container.array("orbit/channels/spin")
    turns_of_the_earth = (spin[-1] - spin[0]) / (2 * math.pi)
    assert turns_of_the_earth == pytest.approx(round(turns_of_the_earth), abs=1e-5)
    assert abs(round(turns_of_the_earth)) * observer.HERO_REVOLUTIONS == observer.HERO_EARTH_TURNS


@needs_the_brand_files
@pytest.mark.parametrize("which", ["built", "sampled"])
def test_every_link_of_the_built_pages_is_relative_and_points_to_a_file_of_the_output(which, request):
    out = request.getfixturevalue(which)[0]
    pages = sorted(out.rglob("*.html"))
    assert pages
    for page in pages:
        for link in links(page):
            if link.startswith("https://"):
                continue
            assert not link.startswith("/"), f"{page.relative_to(out)} links to {link}, which is not relative"
            assert ":" not in link, f"{page.relative_to(out)} links to {link}, which is not relative"
            target = (page.parent / link.split("#")[0].split("?")[0]).resolve()
            target = target / "index.html" if link.endswith("/") or target.is_dir() else target
            assert target.is_file(), f"{page.relative_to(out)} links to {link}, which is not a file of the output"
            assert target.is_relative_to(out.resolve()), f"{page.relative_to(out)} links to {link}, outside the output"


def test_the_catalog_is_saved_as_html_without_the_icons_of_the_beeson_group(sampled):
    out, _skipped = sampled
    single = (out / "catalog" / "periodic-orbit-catalog.html").read_text(encoding="utf-8")
    assert ANY_ICON.search(single) is None
    assert ANY_ICON.search((out / "catalog" / "index.html").read_text(encoding="utf-8"))


def test_the_icons_are_skipped_with_a_message_while_the_brand_files_are_missing(observer, tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(observer, "BRAND", tmp_path / "brand")
    without_hero(observer, monkeypatch)
    out = tmp_path / "out"
    assert "icons" in observer.build(out)
    assert "skipped icons: " in capsys.readouterr().out
    assert not (out / "brand").exists()


def made_up_tools(root: Path) -> Path:
    for folder in ("propagator", "corrector", "optimizer"):
        (root / folder).mkdir(parents=True)
        page = f'<!doctype html>\n<html>\n<head>\n<meta charset="utf-8">\n<title>{folder}</title>\n</head>\n'
        (root / folder / "index.html").write_text(f'{page}<body>\n<header class="observer"></header>\n</body>\n</html>\n', encoding="utf-8")
    (root / "notes").mkdir()
    (root / "notes" / "index.html").write_text("<!doctype html>", encoding="utf-8")
    return root


def header_of(page: Path) -> str:
    [header] = re.findall(r'<header class="observer">.*?</header>', page.read_text(encoding="utf-8"), re.DOTALL)
    return header


def entries(header: str, nav: str = "observer-tools") -> list[tuple[str, str, bool]]:
    tools = re.search(rf'<nav class="{nav}".*?</nav>', header, re.DOTALL)
    assert tools
    return [
        (href, name, "observer-locked" in li)
        for li, href, name in re.findall(
            r'(<li[^>]*>)<a href="([^"]+)"[^>]*>(?:<span class="observer-icon"[^>]*></span>)?([^<]+)</a>', tools[0]
        )
    ]


@needs_the_brand_files
def test_every_page_gets_the_one_header_with_the_tools_and_the_dylan_licensed_tools_locked(sampled):
    out, _skipped = sampled
    pages = {
        "index.html": "",
        "catalog/index.html": "../",
        "o/index.html": "../",
        "maps/index.html": "../",
        "solar-system-ephemeris/index.html": "../",
        "access/index.html": "../",
    }
    for page, root in pages.items():
        header = header_of(out / page)
        assert entries(header) == [
            (f"{root}solar-system-ephemeris/", "Solar system", False),
            (f"{root}catalog/", "Catalog", False),
            (f"{root}access/?for=propagator", "Propagator", True),
            (f"{root}access/?for=corrector", "Corrector", True),
            (f"{root}access/?for=optimizer", "Optimizer", True),
        ]
        assert entries(header, "observer-more") == [(f"{root}maps/", "Surface maps", False)]
        assert ('class="observer-more-button" aria-expanded="false" aria-controls="observer-more-list" data-current>' in header) == (
            page == "maps/index.html"
        )
        assert header.count('data-tip="For holders of a DyLAN license."') == 3
        assert re.findall(r'<nav class="observer-elsewhere".*?href="([^"]+)">Docs<.*?href="([^"]+)">GitHub<', header, re.DOTALL) == [
            ("https://pytycho.readthedocs.io/", "https://github.com/beeson-group/tycho")
        ]
        assert '<span class="observer-logo"></span>' in header
        assert re.findall(r'<li[^>]* data-send="([^"]+)"', header) == [
            "Astrodynamics propagator",
            "Differential corrector",
            "Transfer optimizer",
        ]
        assert re.findall(r'data-send="Transfer optimizer" data-roles="([^"]+)"', header) == ["departure arrival"]
        assert re.search(
            r'<div class="observer-links"[^>]*>.*<div class="observer-page"[^>]*>.*</div>\n'
            r'<nav class="observer-more".*</nav>\n<nav class="observer-elsewhere"',
            header,
            re.DOTALL,
        )
        text = (out / page).read_text(encoding="utf-8")
        assert '<meta name="tycho-observer" content="https://tycho.observer/">' in text
        assert f'<link rel="stylesheet" href="{root}header.css">' in text
        stylesheets = re.findall(r'<link rel="stylesheet" href="([^"]+)">', text)
        assert stylesheets[0] == f"{root}tokens.css", f"{page} links {stylesheets[0]} before the tokens of tycho.observer"
        assert f'<script src="{root}header.js" defer></script>' in text
    assert re.findall(r'<a href="([^"]+)" aria-current="page">', header_of(out / "catalog" / "index.html")) == ["../catalog/"]
    assert re.findall(r'<a href="([^"]+)" aria-current="page">', header_of(out / "o" / "index.html")) == []
    assert re.findall(r'<a href="([^"]+)" aria-current="page">', header_of(out / "maps" / "index.html")) == ["../maps/"]
    assert '<a class="observer-mark" href="./" aria-current="page">' in header_of(out / "index.html")
    assert 'class="single" href="periodic-orbit-catalog.html" download' in header_of(out / "catalog" / "index.html")
    assert not (out / "brand" / "logo.png").exists()


def test_the_header_is_written_once_in_the_builder_and_not_in_a_page():
    for page in ("index.html", "catalog/index.html", "o/index.html", "maps/index.html"):
        source = (ROOT / "observer" / page).read_text(encoding="utf-8")
        assert re.findall(r"<header[^>]*>", source) == ['<header class="observer">']
        assert "observer-tools" not in source


def test_tools_of_another_folder_are_never_written_into_this_checkout(observer, tmp_path):
    inside = observer.ROOT / "observer" / "_build-with-tools"
    with pytest.raises(SystemExit, match="outside this checkout"):
        observer.build(inside, given=made_up_tools(tmp_path / "tools"))
    assert not inside.exists()


@needs_the_brand_files
def test_the_tools_of_another_folder_are_built_open_with_the_logo_of_the_group(observer, tmp_path, monkeypatch, capsys):
    without_hero(observer, monkeypatch, **samples(observer))
    out = tmp_path / "out"
    assert observer.build(out, given=made_up_tools(tmp_path / "tools")) == []
    assert "left out " in capsys.readouterr().out
    assert not (out / "notes").exists()
    pages = {
        "index.html": "",
        "catalog/index.html": "../",
        "o/index.html": "../",
        "solar-system-ephemeris/index.html": "../",
        "propagator/index.html": "../",
    }
    for page, root in pages.items():
        header = header_of(out / page)
        assert [href for href, _name, locked in entries(header) if not locked] == [
            f"{root}{f}/" for f in ("solar-system-ephemeris", "catalog", "propagator", "corrector", "optimizer")
        ]
        assert [href for href, _name, _locked in entries(header, "observer-more")] == [f"{root}maps/"]
        assert "For holders of a DyLAN license." not in header
        assert "observer-lock" not in header
        assert re.findall(r'<li data-send="([^"]+)"(?: data-roles="[^"]+")?><a', header) == [
            "Astrodynamics propagator",
            "Differential corrector",
            "Transfer optimizer",
        ]
        assert f'<span class="observer-logo"><img src="{root}brand/logo.png" width="28" height="28" alt="Beeson Group"></span>' in header
    assert (out / "brand" / "logo.png").read_bytes() == (BRAND / "logo.png").read_bytes()
    assert re.findall(r'<a href="([^"]+)" aria-current="page">', header_of(out / "propagator" / "index.html")) == ["../propagator/"]
    landing = (out / "index.html").read_text(encoding="utf-8")
    assert 'class="tile locked"' not in landing
    assert re.findall(r'<h2><a href="([^"]+)">', landing) == ["catalog/", "propagator/", "corrector/", "optimizer/"]
    assert re.findall(r'<figure class="pv" data-tool="([^"]+)" data-name="[^"]+"([^>]*)>', landing) == [
        ("catalog", ' data-live="catalog/?preview=saturn-titan/resonant/41"'),
        ("propagator", ' data-live="propagator/?preview" data-video="tiles/propagator.mp4"'),
        ("corrector", ' data-live="corrector/?preview" data-video="tiles/corrector.mp4"'),
        ("optimizer", ' data-live="optimizer/?preview" data-video="tiles/optimizer.mp4"'),
    ]


@needs_the_brand_files
def test_a_tool_saved_as_html_shows_the_header_of_the_public_build_without_the_logo(observer, tmp_path, monkeypatch):
    without_hero(observer, monkeypatch, **samples(observer))
    out = tmp_path / "out"
    assert observer.build(out, given=made_up_tools(tmp_path / "tools")) == []
    saved = out / "catalog" / "periodic-orbit-catalog.html"
    header = header_of(saved)
    assert entries(header) == [
        ("../solar-system-ephemeris/", "Solar system", False),
        ("../catalog/", "Catalog", False),
        ("../access/?for=propagator", "Propagator", True),
        ("../access/?for=corrector", "Corrector", True),
        ("../access/?for=optimizer", "Optimizer", True),
    ]
    assert entries(header, "observer-more") == [("../maps/", "Surface maps", False)]
    assert "../o/" not in header
    assert "<img" not in header
    assert "brand/logo.png" not in saved.read_text(encoding="utf-8")
    assert 'class="single" href="periodic-orbit-catalog.html" download' in header


def test_the_title_is_marked_for_the_fire_only_while_a_dylan_licensed_tool_is_built(observer, sampled, tmp_path, monkeypatch):
    without_hero(observer, monkeypatch, **samples(observer))
    out = tmp_path / "out"
    observer.build(out, given=made_up_tools(tmp_path / "tools"))
    for folder in (".", "catalog", "o", "maps", "access", "solar-system-ephemeris"):
        page = f"{folder}/index.html"
        assert " data-fire>TyCHO</a>" in header_of(out / page)
        assert "data-fire" not in header_of(sampled[0] / page)
    assert " data-fire>TyCHO</a>" in header_of(out / "propagator" / "index.html")
    assert "data-fire" not in header_of(out / "catalog" / "periodic-orbit-catalog.html")


def test_each_page_names_the_colormap_of_its_title(sampled, observer):
    out, _skipped = sampled
    example = observer.load("solar_system_ephemeris_example", EPHEMERIS.with_name("build.py"))
    planets = {planet.name: planet.color for planet in example.PLANETS}
    order = ("mercury", "venus", "earth", "mars", "jupiter", "saturn", "uranus", "neptune")
    maps = {f"{folder}/index.html": "turbo" for folder in (".", "catalog", "o", "maps", "access")}
    maps["solar-system-ephemeris/index.html"] = " ".join([example.SUN_COLOR, *(planets[name] for name in order)])
    for page, colors in maps.items():
        assert re.findall(r'<html [^>]*data-colormap="([^"]*)"', (out / page).read_text(encoding="utf-8")) == [colors], page


def test_the_family_of_the_landing_page_is_colored_by_the_colormap_of_the_landing_page(built):
    out, _skipped = built
    [named] = re.findall(r'<html [^>]*data-colormap="([^"]*)"', (out / "index.html").read_text(encoding="utf-8"))
    for name in HERO_SCENES:
        scene = json.loads((out / "hero" / f"{name}.tys").read_text(encoding="utf-8"))
        maps = [
            layer["color"]["colormap"]
            for panel in scene["panels"].values()
            for layer in panel["layers"]
            if "colormap" in str(layer.get("color"))
        ]
        assert maps
        assert set(maps) == {named}


@needs_the_brand_files
def test_a_tool_of_another_folder_is_saved_as_html_with_the_files_and_the_part_of_the_release_that_its_saved_json_names(
    observer, tmp_path, monkeypatch
):
    without_hero(observer, monkeypatch, **samples(observer))
    tools = made_up_tools(tmp_path / "tools")
    corrector = tools / "corrector"
    page = (
        (corrector / "index.html").read_text(encoding="utf-8").replace("</head>", '<script type="module" src="tool.js"></script>\n</head>')
    )
    page = page.replace("</body>", '<script src="start.js"></script>\n</body>')
    single = '<a class="single" href="differential-corrector.html" download>Save as HTML<span data-bytes></span></a>'
    (corrector / "index.html").write_text(
        page.replace('<header class="observer"></header>', f'<header class="observer">{single}</header>'), encoding="utf-8"
    )
    (corrector / "tool.js").write_text(
        "import { Catalog, branchName } from '../catalog/catalog.js';\nconst named = branchName('N');\n"
        "const AT_LOAD = { a: { family: 'lyapunov', libr: 1 } };\nconst catalog = await Catalog.open('../catalog/');\n",
        encoding="utf-8",
    )
    (corrector / "worker.js").write_text("self.onmessage = () => {};\n", encoding="utf-8")
    (corrector / "start.js").write_text("const started = fetch('worker.js');\n", encoding="utf-8")
    wanted = {
        "name": "differential-corrector.html",
        "files": ["worker.js"],
        "catalog": {"branches": ["earth-moon/lyapunov/"], "bodies": ["Moon"]},
    }
    (corrector / "saved.json").write_text(json.dumps(wanted), encoding="utf-8")
    out = tmp_path / "out"
    assert observer.build(out, given=tools) == []
    saved = (out / "corrector" / "differential-corrector.html").read_text(encoding="utf-8")
    manifest = json.loads((observer.CATALOG_FIXTURE / "2026.12" / "manifest.json").read_text(encoding="utf-8"))
    [blob] = [b["drawn"]["blob"] for b in manifest["branches"] if b["path"].startswith("earth-moon/lyapunov/")]
    assert re.findall(r'data-path="([^"]+)"', saved) == [
        "worker.js",
        "../catalog/releases.json",
        "../catalog/2026.12/manifest.json",
        f"../catalog/blob/{blob}.tyd",
        f"../catalog/map/{manifest['bodies']['Moon']['texture']}.webp",
    ]
    assert f'<base href="{observer.LICENSED_ADDRESS}corrector/">' in saved
    assert saved.index('data-path="worker.js"') < saved.index("globalThis.fetch =") < saved.index("fetch('worker.js')")
    assert "function branchName(" in saved
    assert "from '../catalog/catalog.js'" not in saved
    assert [(href, locked) for href, _name, locked in entries(header_of(out / "corrector" / "differential-corrector.html"))] == [
        (f"../{f}/", False) for f in ("solar-system-ephemeris", "catalog", "propagator", "corrector", "optimizer")
    ]
    assert not (out / "corrector" / "saved.json").exists()
    hint = re.compile(r'<link rel="(modulepreload|preload)" href="([^"]+)"')
    assert hint.findall((out / "corrector" / "index.html").read_text(encoding="utf-8")) == [
        ("modulepreload", "../catalog/catalog.js"),
        ("preload", "../catalog/releases.json"),
        ("preload", "../catalog/2026.12/manifest.json"),
        ("preload", f"../catalog/blob/{blob}.tyd"),
        ("preload", "worker.js"),
    ]
    assert hint.search(saved) is None
    assert hint.search((out / "catalog" / "periodic-orbit-catalog.html").read_text(encoding="utf-8")) is None
    assert re.search(r"Save as HTML<span data-bytes>, \d+\.\d MB</span>", (out / "corrector" / "index.html").read_text(encoding="utf-8"))


@needs_the_brand_files
def test_a_tool_is_shown_only_when_its_folder_is_built_and_a_dylan_licensed_tool_is_shown_locked(observer, tmp_path, monkeypatch):
    without_hero(observer, monkeypatch, save=lambda _out: None)
    out = tmp_path / "out"
    assert observer.build(out) == ["catalog", "solar-system-ephemeris"]
    landing = (out / "index.html").read_text(encoding="utf-8")
    assert re.findall(r'<h2><a href="([^"]+)">', landing) == [
        "access/?for=propagator",
        "access/?for=corrector",
        "access/?for=optimizer",
    ]
    assert re.findall(r'<figure class="pv" data-tool="([^"]+)" data-name="[^"]+"([^>]*)>', landing) == [
        ("propagator", ' data-video="tiles/propagator.mp4"'),
        ("corrector", ' data-video="tiles/corrector.mp4"'),
        ("optimizer", ' data-video="tiles/optimizer.mp4"'),
    ]
    assert [name for _href, name, _locked in entries(header_of(out / "index.html"))] == ["Propagator", "Corrector", "Optimizer"]
    assert [name for _href, name, _locked in entries(header_of(out / "index.html"), "observer-more")] == ["Surface maps"]
    assert landing.count('class="tile locked"') == 3


@needs_the_brand_files
def test_the_dylan_access_verification_page_shows_a_recording_of_each_dylan_licensed_tool_with_its_tooltip_as_caption(sampled, observer):
    out, _skipped = sampled
    page = (out / "access" / "index.html").read_text(encoding="utf-8")
    assert f'<main class="access" data-address="{observer.LICENSED_ADDRESS}">' in page
    shown = re.findall(r'<li data-tool="([^"]+)">\n<video ([^>]*)></video>\n<h2>([^<]+)</h2>\n<p>([^<]+)</p>', page)
    licensed = [t for t in observer.TOOLS if t.licensed]
    assert [(folder, name, caption) for folder, _video, name, caption in shown] == [(t.folder, t.name, escape(t.tip)) for t in licensed]
    for folder, video, _name, _caption in shown:
        assert re.findall(r'(\w+)="([^"]*)"', video) == [
            ("src", f"{folder}.mp4"),
            ("poster", f"{folder}.webp"),
            ("width", "1280"),
            ("height", "800"),
            ("preload", "none"),
        ]
        assert set(re.findall(r"\s(\w+)(?=\s|$)", f" {video} ")) == {"muted", "playsinline", "controls"}
        recorded = (out / "access" / f"{folder}.mp4").read_bytes()
        assert recorded[4:8] == b"ftyp"
        assert b"avc1" in recorded
        assert b"mp4a" not in recorded
        assert (out / "access" / f"{folder}.webp").read_bytes()[8:12] == b"WEBP"


def test_the_table_of_tools_holds_the_names_and_the_texts_of_the_landing_page(observer):
    assert [(t.folder, t.short, t.name, t.licensed, t.takes_object, t.header) for t in observer.TOOLS] == [
        ("solar-system-ephemeris", "Solar system", "Solar system ephemeris", False, False, "tools"),
        ("catalog", "Catalog", "Periodic orbit catalog", False, False, "tools"),
        ("propagator", "Propagator", "Astrodynamics propagator", True, True, "tools"),
        ("corrector", "Corrector", "Differential corrector", True, True, "tools"),
        ("optimizer", "Optimizer", "Transfer optimizer", True, True, "tools"),
        ("maps", "Surface maps", "Surface maps", False, False, "more"),
        ("o", "Single object", "Single object", False, False, ""),
    ]
    assert [t.line for t in observer.TOOLS if t.folder != "catalog"] == [
        "472 bodies, 5 spacecraft, real ephemeris data, from 1972 to 2062",
        "5 models, 5 integrators",
        "4 models, 1 periodic orbit",
        "2 models, 1 impulsive transfer",
        "Every map that pytycho displays on a body",
        "1 object, from a link or a .tyo file",
    ]
    assert not [t.folder for t in observer.TOOLS if t.header != "tools" and (t.preview or t.licensed)]


def test_the_texts_of_the_tools_say_initial_velocity_and_never_launch(observer):
    assert [t.folder for t in observer.TOOLS if "launch" in f"{t.short} {t.name} {t.line} {t.tip}".lower()] == []
    assert "initial velocity" in next(t.tip for t in observer.TOOLS if t.folder == "propagator").lower()


@needs_the_brand_files
def test_the_line_of_the_catalog_tile_counts_the_orbits_and_the_systems_of_the_latest_release(sampled, observer):
    out, _skipped = sampled
    manifest = json.loads((ROOT / "spec" / "catalog" / "fixture" / "2026.12" / "manifest.json").read_text(encoding="utf-8"))
    orbits = sum(branch["count"] for branch in manifest["branches"])
    assert (orbits, len(manifest["systems"])) == (205, 1)
    landing = (out / "index.html").read_text(encoding="utf-8")
    assert "<p>205 periodic orbits of 1 system</p>" in landing
    assert observer.catalog_line(out, "{orbits} of {systems}") == "205 periodic orbits of 1 system"
    assert observer.counted(831937, "periodic orbit") + " of " + observer.counted(7, "system") == "831,937 periodic orbits of 7 systems"


def test_each_tool_with_a_preview_has_a_small_still_of_the_size_written_in_the_markup_and_a_dylan_licensed_one_a_small_video(observer):
    previewed = [t for t in observer.TOOLS if t.preview]
    assert [t.folder for t in previewed] == ["catalog", "propagator", "corrector", "optimizer"]
    assert sorted(p.name for p in (ROOT / "observer" / "tiles").iterdir()) == sorted(
        [f"{t.folder}.webp" for t in previewed] + [f"{t.folder}.mp4" for t in previewed if t.licensed]
    )
    for tool in previewed:
        data = (ROOT / "observer" / "tiles" / f"{tool.folder}.webp").read_bytes()
        assert data[:4] == b"RIFF"
        assert data[8:16] == b"WEBPVP8X"
        assert (int.from_bytes(data[24:27], "little") + 1, int.from_bytes(data[27:30], "little") + 1) == observer.TILE
        assert len(data) < 150_000, f"the still of {tool.folder} has {len(data):,} bytes"
        if tool.licensed:
            video = (ROOT / "observer" / "tiles" / f"{tool.folder}.mp4").read_bytes()
            assert video[4:8] == b"ftyp"
            assert len(video) < 900_000, f"the video of {tool.folder} has {len(video):,} bytes"


def test_the_stage_of_a_phone_shows_the_first_tool_with_a_preview_before_the_tiles(sampled):
    out, _skipped = sampled
    landing = (out / "index.html").read_text(encoding="utf-8")
    section = landing[landing.index('<section class="tools"') : landing.index("</section>", landing.index('<section class="tools"'))]
    assert re.findall(r'<figure class="([^"]+)" data-tool="([^"]+)"', section) == [
        ("pv pv-stage", "catalog"),
        ("pv", "catalog"),
        ("pv", "propagator"),
        ("pv", "corrector"),
        ("pv", "optimizer"),
    ]
    assert section.count('<button type="button" class="pv-pill" aria-pressed="false" aria-label="Play the preview of ') == 5
    assert '<script src="previews.js" defer></script>' in landing
    assert (out / "previews.js").read_bytes() == (ROOT / "observer" / "previews.js").read_bytes()


def test_the_files_of_the_builder_of_the_catalog_are_not_copied(built):
    out, _skipped = built
    assert [p for p in (out / "catalog").rglob("*") if p.is_file()] == []


@needs_the_brand_files
def test_the_sample_writes_the_catalog_tool_on_the_small_catalog_of_the_fixture(sampled):
    out, skipped = sampled
    assert skipped == []
    folder = out / "catalog"
    fixture = ROOT / "spec" / "catalog" / "fixture"
    assert (folder / "releases.json").read_bytes() == (fixture / "releases.json").read_bytes()
    for name in ("tool.css", "page.js", "catalog.js", "parameter-panel.js", "page.css"):
        assert (folder / name).read_bytes() == (ROOT / "observer" / "catalog" / name).read_bytes()
    single = (folder / "periodic-orbit-catalog.html").read_text(encoding="utf-8")
    manifest = json.loads((fixture / "2026.12" / "manifest.json").read_text(encoding="utf-8"))
    drawn = sorted({f"blob/{b['drawn']['blob']}.tyd" for b in manifest["branches"]})
    assert sorted(re.findall(r'data-path="(blob/[^"]+)"', single)) == drawn
    assert re.findall(r'data-path="([^"]+\.json)"', single) == ["releases.json", "2026.12/manifest.json"]
    assert '<base href="https://tycho.observer/catalog/">' in single
    assert "var tycho = {};" in single
    assert re.search(r"<script[^>]*\ssrc=|<link[^>]*stylesheet", single) is None
    page = (folder / "index.html").read_text(encoding="utf-8")
    assert f"<span data-bytes>, {len(single.encode()) / 1e6:.1f} MB</span>" in page
    assert 'href="catalog/"' in (out / "index.html").read_text(encoding="utf-8")


def test_the_object_tool_is_saved_as_html_by_the_step_that_saves_the_catalog(sampled):
    out, _skipped = sampled
    saved = load_observer().save_as_html(out, "o", "object.html", [])
    page = saved.read_text(encoding="utf-8")
    saved.unlink()
    assert '<base href="https://tycho.observer/o/">' in page
    assert re.search(r"<script[^>]*\ssrc=|<link[^>]*stylesheet", page) is None
    for name in ("observer.css", "o/object.css"):
        assert (ROOT / "observer" / name).read_text(encoding="utf-8") in page


def test_the_sample_is_never_written_without_its_flag(built):
    out, _skipped = built
    assert not (out / "catalog" / "index.html").exists()


@needs_the_brand_files
def test_the_object_page_is_built_with_the_kernels_and_the_licensed_address_on_its_main(observer, tmp_path, monkeypatch):
    without_hero(observer, monkeypatch)
    out = tmp_path / "out"
    assert "o" not in observer.build(out)
    assert (out / "o" / "index.html").is_file()
    page = (out / "o" / "index.html").read_text(encoding="utf-8")
    kernels = hashlib.sha256((ROOT / "examples" / "solar-system-ephemeris" / "kernels.json").read_bytes()).hexdigest()
    assert page.count("<main") == 1
    assert f'<main class="object" data-kernels="{kernels}" data-licensed="{observer.LICENSED_ADDRESS}o/">' in page
    (out / "o" / "index.html").write_text(page.replace("</main>", "</main><main></main>"), encoding="utf-8")
    with pytest.raises(SystemExit, match="exactly one <main>"):
        observer.object_page(out)


def test_a_step_without_its_input_is_skipped_with_a_message(observer, tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(observer, "RUNTIME", tmp_path / "missing.js")
    without_hero(observer, monkeypatch)
    out = tmp_path / "out"
    assert "runtime" in observer.build(out)
    assert "skipped runtime: " in capsys.readouterr().out
    assert not (out / "tycho.js").exists()


def arrays_of(path: Path) -> dict[str, np.ndarray]:
    stored = ty.Container(path.read_bytes())
    return {name: stored.array(name) for name in stored.names}


def flat_color(png: np.ndarray) -> str:
    data = png.tobytes()
    assert data[:8] == PNG
    assert data[16:24] == (2).to_bytes(4, "big") + (1).to_bytes(4, "big")
    start = data.index(b"IDAT") + 4
    row = zlib.decompress(data[start : start + int.from_bytes(data[start - 8 : start - 4], "big")])
    assert row[1:4] == row[4:7]
    return "#" + row[1:4].hex()


@needs_the_brand_files
def test_the_sample_writes_the_arrays_of_the_solar_system_ephemeris_page_as_one_file_for_the_home_view_and_two_for_each_view_with_moons(
    sampled, observer
):
    out, _skipped = sampled
    folder = out / "solar-system-ephemeris"
    scene = observer.sample_solar_system_ephemeris()
    document = json.loads((folder / "scene.tys").read_text(encoding="utf-8"))
    assert document == {**scene.to_document(), "title": "Solar system ephemeris"}
    whole = ty.Container(scene.to_container())
    assert json.loads((folder / "views.json").read_text(encoding="utf-8")) == {
        "uranus": ["uranus-moons.tyd", "uranus.tyd"],
        "oberon": ["uranus-moons.tyd", "uranus.tyd"],
        "small-moons-of-uranus": ["small-moons-of-uranus.tyd"],
    }
    assert sorted(p.name for p in folder.glob("*.tyd")) == ["home.tyd", "small-moons-of-uranus.tyd", "uranus-moons.tyd", "uranus.tyd"]
    assert json.loads((folder / "moons.json").read_text(encoding="utf-8")) == {}
    written = json.loads((folder / "pairs.json").read_text(encoding="utf-8"))
    assert written["kernels"] == hashlib.sha256(observer.KERNELS.read_bytes()).hexdigest()
    pairs = written["pairs"]
    assert [(p["primary"], p["secondary"], p["naif"], p["parent"], p["views"]) for p in pairs] == [
        ("sun", "uranus", [10, 799], "ecliptic", ["full", "uranus"]),
        ("sun", "neptune", [10, 899], "ecliptic", ["full", "neptune"]),
        ("uranus", "oberon", [799, 704], "uranus-centered", ["uranus"]),
    ]
    assert [p["length_km"] / 1.495978707e8 for p in pairs] == pytest.approx([1.0, 1.5, 0.2])
    views = {w["panel"] for c in document["controls"] if c["kind"] == "views" for v in c["views"] for w in [v, *v.get("views", [])]}
    assert {view for p in pairs for view in p["views"]} <= views
    assert {name for p in pairs for name in (p["primary"], p["secondary"])} <= set(document["bodies"])
    assert all(document["bodies"][name].get("trajectory") is not None for p in pairs for name in (p["primary"], p["secondary"]))
    home, moons, late = (arrays_of(folder / name) for name in ("home.tyd", "uranus-moons.tyd", "uranus.tyd"))
    assert sorted(home) == sorted(whole.names)
    orbit = document["trajectory_sets"]["oberon"]
    paths = [orbit["positions"], *(channel["array"] for channel in orbit["channels"].values())]
    assert sorted(moons) == sorted([orbit["offsets"], *paths])
    assert sorted(late) == ["maps/oberon"]
    assert flat_color(home["maps/oberon"]) == document["bodies"]["oberon"]["color"]
    assert home[orbit["offsets"]].tolist() == [0, observer.STUB_SAMPLES]
    for name in paths:
        assert home[name].tolist() == whole.array(name)[: observer.STUB_SAMPLES].tolist()
    small, switched = document["trajectory_sets"]["uranus-small"], arrays_of(folder / "small-moons-of-uranus.tyd")
    assert sorted(switched) == sorted([small["offsets"], small["positions"]])
    assert home[small["offsets"]].tolist() == [0, observer.STUB_SAMPLES, 2 * observer.STUB_SAMPLES]
    first, full = home[small["positions"]].reshape(2, -1, 3), whole.array(small["positions"]).reshape(2, -1, 3)
    assert first.tolist() == full[:, : observer.STUB_SAMPLES].tolist()
    for name in whole.names:
        assert np.array_equal((home | moons | late | switched)[name], whole.array(name)), name
    assert ty.Container((folder / "home.tyd").read_bytes()).header["arrays"].keys() == whole.header["arrays"].keys()
    for file in ("uranus-moons.tyd", "uranus.tyd"):
        for name, entry in ty.Container((folder / file).read_bytes()).header["arrays"].items():
            assert entry["dtype"] == whole.header["arrays"][name]["dtype"]


def test_a_moon_that_is_hidden_at_first_is_written_into_a_file_of_its_own_between_the_shown_moons_and_the_maps(observer):
    scene = observer.sample_solar_system_ephemeris()
    document, whole = scene.to_document(), ty.Container(scene.to_container())
    document["inputs"]["show-oberon"]["default"] = False
    _home, later = observer.arrays_by_view(document, whole, observer.HOME_MAP_BYTES)
    assert sorted(later) == ["small-moons-of-uranus", "uranus", "uranus-hidden-moons"]
    assert observer.parts_of_view("uranus") == ("uranus-moons", "uranus-hidden-moons", "uranus")
    assert document["trajectory_sets"]["oberon"]["positions"] in later["uranus-hidden-moons"]
    assert sorted(later["uranus"]) == ["maps/oberon"]


def test_a_sum_of_sines_is_within_the_tolerance_of_the_positions_at_every_sample(observer):
    sines = observer.load("sines", observer.OBSERVER / "sines.py")
    rows = np.arange(20_000)
    angle = 0.0123 * rows + 0.4
    circle = np.column_stack([np.cos(angle), np.sin(angle), 0.1 * np.sin(angle + 0.7)]) * 400_000
    positions = circle * (1 + 0.01 * np.cos(0.00171 * rows))[:, None] + [1_000, -2_000, 300]
    sum_ = sines.sum_of_sines(positions, 1.0)
    assert np.linalg.norm(sines.evaluated(sum_) - positions, axis=1).max() <= 1.0
    assert sum_["samples"] == len(rows)
    assert sum_["mean"] == pytest.approx([1_000, -2_000, 300], abs=1.0)
    assert sorted(line[0] for line in sum_["sines"])[:3] == pytest.approx([0.0123 - 0.00171, 0.0123, 0.0123 + 0.00171], abs=1e-8)


def test_a_fit_gives_no_product_over_more_rows_than_the_buffer_of_the_pinned_openblas_kernel_has(observer, monkeypatch):
    sines = observer.load("sines", observer.OBSERVER / "sines.py")
    rows, solve = [], np.linalg.lstsq
    monkeypatch.setattr(np.linalg, "lstsq", lambda matrix, *args, **options: rows.append(len(matrix)) or solve(matrix, *args, **options))
    angle = 0.0123 * np.arange(20_000)
    sines.sum_of_sines(np.column_stack([np.cos(angle), np.sin(angle), np.sin(angle)]) * 400_000, 1.0)
    assert max(2 * sines.LINES + 1, sines.BLOCK_ROWS, *rows) <= 298


def test_the_build_ends_when_the_positions_of_a_moon_are_not_a_sum_of_sines(observer, monkeypatch):
    sines = observer.load("sines", observer.OBSERVER / "sines.py")
    monkeypatch.setattr(sines, "LINES", 5)
    walk = np.cumsum(np.random.default_rng(814).normal(size=(5_000, 3)), axis=0)
    with pytest.raises(ValueError, match="away from the positions"):
        sines.sum_of_sines(walk, 1e-3)


def test_a_moon_whose_positions_are_not_in_steps_of_time_has_no_sum_and_the_others_have_the_tolerance_of_their_view(observer, monkeypatch):
    moons = {name: {"channels": {"time": {"start": 0}}, "positions": name} for name in ("io", "europa", "ganymede")}
    document = {
        "controls": [
            {"kind": "views", "views": [{"panel": "full"}, {"panel": "jupiter", "views": [{"panel": m} for m in (*moons, "small")]}]}
        ],
        "panels": {"jupiter": {"camera": {"keyframes": [{"width": 1440.0}]}}},
        "trajectory_sets": {**moons, "small": {"channels": {"time": {}}, "positions": "small"}},
    }
    source = SimpleNamespace(array=lambda _name: np.array([[576.0, 0, 0]]))
    fits = []
    fitted = SimpleNamespace(sum_of_sines=lambda _positions, tolerance: fits.append(tolerance))
    monkeypatch.setattr(observer, "load", lambda _name, _path: fitted)
    assert list(observer.moon_sums(document, source)) == list(moons)
    assert fits == pytest.approx([0.25] * 3)


def test_a_map_over_the_limit_of_the_home_file_is_written_into_the_file_of_its_view(observer):
    scene = observer.sample_solar_system_ephemeris()
    document, whole = scene.to_document(), ty.Container(scene.to_container())
    home, later = observer.arrays_by_view(document, whole, 1000)
    assert sorted(later) == ["neptune", "small-moons-of-uranus", "uranus", "uranus-moons"]
    assert sorted(later["neptune"]) == ["maps/neptune"]
    assert {"maps/uranus", "maps/oberon"} <= set(later["uranus"])
    assert flat_color(home["maps/neptune"]) == document["bodies"]["neptune"]["color"]
    assert np.array_equal(home["maps/sun"], whole.array("maps/sun"))
    for arrays in later.values():
        for name, array in arrays.items():
            assert np.array_equal(array, whole.array(name)), name


@needs_the_brand_files
def test_the_landing_page_shows_the_solar_system_ephemeris_page_as_a_preview_with_the_views_and_the_camera_buttons_and_not_as_a_tile(
    sampled,
):
    out, _skipped = sampled
    landing = (out / "index.html").read_text(encoding="utf-8")
    assert (
        landing.count(
            '<tycho-viewer data-arrays="solar-system-ephemeris/" kiosk="views camera" theme="dark" noexport pagescroll></tycho-viewer>'
        )
        == 1
    )
    assert landing.count('<script src="solar-system-ephemeris/arrays.js" defer></script>') == 1
    assert '<a href="solar-system-ephemeris/">Solar system ephemeris</a>' in landing
    assert "<p>472 bodies, 5 spacecraft, real ephemeris data, from 1972 to 2062</p>" in landing
    assert "tiles/solar-system-ephemeris" not in landing
    assert landing.index('<section class="tools"') < landing.index('<section class="preview"') < landing.index('<section class="install"')
    assert ("solar-system-ephemeris/", "Solar system", False) in entries(header_of(out / "index.html"))
    page = (out / "solar-system-ephemeris" / "index.html").read_text(encoding="utf-8")
    assert '<tycho-viewer data-arrays="" autoplay true-size theme="dark" tools="reset zoom"><tycho-history-buttons slot="title"' in page
    assert "kiosk" not in page


def test_without_the_ephemeris_neither_the_page_nor_the_preview_of_the_solar_system_ephemeris_page_is_written(built):
    out, skipped = built
    assert "solar-system-ephemeris" in skipped
    assert not (out / "solar-system-ephemeris").exists()
    landing = (out / "index.html").read_text(encoding="utf-8")
    assert "solar-system-ephemeris" not in landing
    assert 'class="preview"' not in landing


def test_an_ephemeris_written_before_the_spice_kernels_skips_the_solar_system_ephemeris_page(observer, tmp_path, monkeypatch):
    older = tmp_path / "ephemeris.tyd"
    ContainerWriter("solar-system-ephemeris/fetch.py", {"bodies": {}}).write(older)
    monkeypatch.setattr(observer, "SOLAR_SYSTEM_EPHEMERIS_INPUT", older)
    (tmp_path / "solar-system-ephemeris").mkdir()
    with pytest.raises(observer.Skipped, match="without SPICE kernels"):
        observer.solar_system_ephemeris(tmp_path)
    assert not (tmp_path / "solar-system-ephemeris").exists()


@pytest.mark.skipif(
    not EPHEMERIS.is_file() or "kernels" not in ty.Container.read(EPHEMERIS).meta,
    reason=f"{EPHEMERIS} is missing or older than the SPICE kernels. Download it with `uv run python observer/build.py --fetch`",
)
def test_the_home_file_of_the_solar_system_ephemeris_page_stays_under_2_mb_and_the_files_of_the_views_complete_every_array(
    observer, tmp_path, monkeypatch
):
    monkeypatch.setattr(observer, "SOLAR_SYSTEM_EPHEMERIS_INPUT", EPHEMERIS)
    folder = tmp_path / "solar-system-ephemeris"
    folder.mkdir()
    observer.solar_system_ephemeris(tmp_path)
    example = observer.load("solar_system_ephemeris_example", EPHEMERIS.with_name("build.py"))
    whole = ty.Container(example.solar_system_ephemeris(example.read_input(EPHEMERIS)).to_container())
    assert (folder / "home.tyd").stat().st_size < 2_000_000
    files = json.loads((folder / "views.json").read_text(encoding="utf-8"))
    assert {files[p.name][-1] for p in example.PLANETS} == {f"{p.name}.tyd" for p in example.PLANETS}
    assert all(files[m.name] == files[m.planet] and files[m.name][0] == f"{m.planet}-moons.tyd" for m in example.MOONS)
    assert files["saturn"] == ["saturn-moons.tyd", "saturn-hidden-moons.tyd", "saturn.tyd"]
    document = json.loads((folder / "scene.tys").read_text(encoding="utf-8"))
    inputs = document["inputs"]
    sums = json.loads((folder / "moons.json").read_text(encoding="utf-8"))
    evaluated = observer.load("sines", observer.OBSERVER / "sines.py").evaluated
    assert sorted(sums) == sorted(moon.name for moon in example.ALL_MOONS)
    for moon in example.ALL_MOONS:
        width = document["panels"][moon.planet]["camera"]["keyframes"][0]["width"]
        positions = whole.array(f"{moon.name}/positions")
        away = np.linalg.norm(evaluated(sums[moon.name]) - positions, axis=1).max()
        assert away <= observer.moon_tolerance(width, positions), moon.name
        part = "moons" if inputs[f"show-{moon.name}"]["default"] else "hidden-moons"
        assert f"{moon.name}/positions" in ty.Container((folder / f"{moon.planet}-{part}.tyd").read_bytes()).names, moon.name
    assert "full" not in files
    shown = arrays_of(folder / "home.tyd")
    for name in sorted({file for of_view in files.values() for file in of_view}):
        shown |= arrays_of(folder / name)
    assert sorted(shown) == sorted(whole.names)
    for name in whole.names:
        assert np.array_equal(shown[name], whole.array(name)), name


class Answer(io.BytesIO):
    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()


def inputs_of(observer, tmp_path, monkeypatch, served: dict[str, bytes], named: dict[str, bytes]) -> list[str]:
    asked = []

    def urlopen(url: str):
        asked.append(url)
        name = url.rsplit("/", 1)[1]
        if name not in served:
            raise urllib.error.HTTPError(url, 404, "Not Found", Message(), io.BytesIO())
        return Answer(served[name])

    monkeypatch.setattr(observer.urllib.request, "urlopen", urlopen)
    table = tuple(
        observer.Input(tmp_path / name, "releases/download/v9.9.9", hashlib.sha256(data).hexdigest()) for name, data in named.items()
    )
    monkeypatch.setattr(observer, "INPUTS", table)
    return asked


def test_fetch_downloads_an_input_that_is_missing_or_has_another_sha_256_and_leaves_one_that_matches(
    observer, tmp_path, monkeypatch, capsys
):
    named = {"missing.tyd": b"first", "stale.tyd": b"second", "present.tyd": b"third"}
    asked = inputs_of(observer, tmp_path, monkeypatch, named, named)
    (tmp_path / "stale.tyd").write_bytes(b"an older input")
    (tmp_path / "present.tyd").write_bytes(b"third")
    observer.fetch()
    release = "https://github.com/beeson-group/tycho/releases/download/v9.9.9/"
    assert asked == [release + "missing.tyd", release + "stale.tyd"]
    assert {name: (tmp_path / name).read_bytes() for name in named} == named
    assert sorted(p.name for p in tmp_path.iterdir() if p.suffix != ".js") == sorted(named)
    assert capsys.readouterr().out == "fetched missing.tyd\nfetched stale.tyd\n"


def test_fetch_makes_the_folder_of_an_input_that_is_missing(observer, tmp_path, monkeypatch):
    inputs_of(observer, tmp_path, monkeypatch, {"mars.webp": b"a map"}, {"maps/mars.webp": b"a map"})
    observer.fetch()
    assert (tmp_path / "maps" / "mars.webp").read_bytes() == b"a map"


def test_fetch_keeps_the_input_it_has_and_ends_the_build_when_the_download_has_another_sha_256(observer, tmp_path, monkeypatch):
    inputs_of(observer, tmp_path, monkeypatch, {"stale.tyd": b"not what the table names"}, {"stale.tyd": b"second"})
    (tmp_path / "stale.tyd").write_bytes(b"an older input")
    out = tmp_path / "out"
    with pytest.raises(SystemExit) as ended:
        observer.main(["--fetch", "--out", str(out)])
    assert "SHA-256" in str(ended.value)
    assert ended.value.code not in (None, 0)
    assert (tmp_path / "stale.tyd").read_bytes() == b"an older input"
    assert not (tmp_path / "stale.tyd.download").exists()
    assert not out.exists()


def test_fetch_ends_the_build_when_an_input_is_not_downloaded_also_for_the_tools_of_another_folder(observer, tmp_path, monkeypatch):
    inputs_of(observer, tmp_path, monkeypatch, {}, {"missing.tyd": b"first"})
    out = tmp_path / "out"
    with pytest.raises(SystemExit) as ended:
        observer.main(["--fetch", "--tools", str(made_up_tools(tmp_path)), "--out", str(out)])
    assert "missing.tyd was not downloaded" in str(ended.value)
    refused = ended.value.__cause__
    assert isinstance(refused, urllib.error.HTTPError)
    assert refused.closed
    assert not (tmp_path / "missing.tyd").exists()
    assert not (tmp_path / "missing.tyd.download").exists()
    assert not out.exists()


def answers_in_turn(observer, tmp_path, monkeypatch, answers: list[bytes | int | OSError]) -> list[float]:
    inputs_of(observer, tmp_path, monkeypatch, {}, {"mars.webp": b"a map"})
    waits = []

    def urlopen(url: str):
        answer = answers.pop(0)
        if isinstance(answer, int):
            raise urllib.error.HTTPError(url, answer, "Backend.max_conn reached", Message(), io.BytesIO())
        if isinstance(answer, OSError):
            raise answer
        return Answer(answer)

    monkeypatch.setattr(observer.urllib.request, "urlopen", urlopen)
    monkeypatch.setattr(observer.time, "sleep", waits.append)
    return waits


@pytest.mark.parametrize("error", [503, 429, urllib.error.URLError("no route to host"), TimeoutError("timed out")], ids=str)
def test_fetch_tries_again_after_a_temporary_error(observer, tmp_path, monkeypatch, error):
    waits = answers_in_turn(observer, tmp_path, monkeypatch, [error, b"a map"])
    observer.fetch()
    assert (tmp_path / "mars.webp").read_bytes() == b"a map"
    assert waits == [1]


@pytest.mark.parametrize(("status", "attempts"), [(404, 1), (503, 4)])
def test_fetch_ends_the_build_after_one_attempt_at_a_missing_file_and_after_four_at_a_busy_server(
    observer, tmp_path, monkeypatch, status, attempts
):
    answers: list[bytes | int | OSError] = [status] * 5
    waits = answers_in_turn(observer, tmp_path, monkeypatch, answers)
    with pytest.raises(SystemExit, match=rf"mars\.webp was not downloaded: HTTP Error {status}: Backend\.max_conn reached$"):
        observer.fetch()
    assert len(answers) == 5 - attempts
    assert waits == [1, 2, 4][: attempts - 1]
    assert not (tmp_path / "mars.webp.download").exists()


def test_the_build_fetches_nothing_without_the_flag(observer, tmp_path, monkeypatch):
    asked = inputs_of(observer, tmp_path, monkeypatch, {}, {"missing.tyd": b"first"})
    without_hero(observer, monkeypatch)
    observer.main(["--out", str(tmp_path / "out")])
    assert asked == []


def cards(page: Path) -> list[dict[str, str]]:
    found = re.findall(
        r'<li class="map" id="([\w-]+)">\n<h2>([^<]+)</h2>\n<p class="facticity"><span class="kind" data-kind="(\w+)">([^<]+)</span>'
        r'<tycho-info text="([^"]+)" label="About the [^"]+ map"></tycho-info></p>\n'
        r'<a class="picture[^"]*" href="([^"]+)"><img src="([^"]+)" width="(\d+)" height="(\d+)"[^>]*></a>\n'
        r'<tycho-readouts class="facts" stack data-values="([^"]+)"></tycho-readouts>\n<dl class="source">\n'
        r'<div><dt>Source</dt><dd><a href="([^"]+)">([^<]+)</a></dd></div>\n'
        r"<div><dt>Credit</dt><dd>([^<]+)</dd></div>",
        page.read_text(encoding="utf-8"),
    )
    keys = ("map", "title", "kind", "label", "note", "href", "src", "width", "height", "values", "website", "source", "credit")
    shown = [dict(zip(keys, map(unescape, card), strict=True)) for card in found]
    return [{**card, **json.loads(card.pop("values"))} for card in shown]


def test_the_maps_page_shows_every_shipped_map_from_its_own_bytes_with_its_size_source_capture_and_kind(built, observer):
    out, _skipped = built
    shipped = ROOT / "src" / "pytycho" / "_maps"
    shown = cards(out / "maps" / "index.html")
    listed = {entry["map"]: entry for entry in json.loads((ROOT / "observer" / "maps" / "maps.json").read_text(encoding="utf-8"))}
    assert sorted(card["map"] for card in shown) == sorted(path.stem for path in shipped.glob("*.webp"))
    notices = (ROOT / "THIRD_PARTY_NOTICES.md").read_text(encoding="utf-8")
    for card in shown:
        assert card["href"] == card["src"] == f"{card['map']}.webp"
        data = (out / "maps" / card["src"]).read_bytes()
        assert data == (shipped / card["src"]).read_bytes()
        width, height = observer.webp_size(data)
        assert (card["width"], card["height"]) == (str(width), str(height))
        assert card["resolution"] == f"{width:,} \N{MULTIPLICATION SIGN} {height:,}"
        assert re.fullmatch(r"[\d,]+(\.\d+)?", card["scale"])
        assert card["website"].startswith("https://")
        assert card["label"] in observer.KINDS
        assert observer.KINDS[card["label"]] == card["kind"]
        assert card["note"] == f"{listed[card['map']]['imagery']}, from {card['source']}. {listed[card['map']]['note']}"
        assert f"| `{card['map']}.webp` |" in notices
        assert notices.count(f" | {unescape(card['credit'])} |") >= 1
        assert card["captured"]
    page = (out / "maps" / "index.html").read_text(encoding="utf-8")
    assert "34 maps of 33 bodies" in page
    [items] = re.findall(r'<ul class="maps" data-items="([^"]+)">', page)
    assert [(item["key"], item["label"], item.get("unit"), item["chars"]) for item in json.loads(unescape(items))] == [
        (key, label, unit or None, max(len(card[key]) for card in shown)) for key, label, unit in observer.MAP_FACTS
    ]


def test_a_map_is_real_enhanced_or_artwork_and_its_info_names_the_finer_imagery_of_the_five():
    listed = json.loads((ROOT / "observer" / "maps" / "maps.json").read_text(encoding="utf-8"))
    kinds = {"Real": "real", "Enhanced": "enhanced", "Artwork": "artwork"}
    assert kinds == load_observer().KINDS
    real = {"earth", "moon", "jupiter", "saturn", "saturn-rings"}
    artwork = {"phobos", "deimos", "amalthea"}
    assert {e["map"]: e["kind"] for e in listed} == {
        e["map"]: "Real" if e["map"] in real else "Artwork" if e["map"] in artwork else "Enhanced" for e in listed
    }
    imagery = {"Real": {"Real color"}, "Enhanced": {"Enhanced color", "Tinted", "Simulated"}, "Artwork": {"Artistic"}}
    assert all(e["imagery"] in imagery[e["kind"]] for e in listed)
    assert [e["map"] for e in listed if e["imagery"] == "Simulated"] == ["venus"]


def test_the_size_of_a_webp_file_is_read_from_its_header_for_each_kind_of_webp():
    observer = load_observer()
    assert observer.webp_size((ROOT / "src" / "pytycho" / "_maps" / "mars.webp").read_bytes()) == (4096, 2048)
    assert observer.webp_size((ROOT / "src" / "pytycho" / "_maps" / "saturn-rings.webp").read_bytes()) == (1024, 4)
    extended = b"RIFF\0\0\0\0WEBPVP8X" + bytes(8) + (639).to_bytes(3, "little") + (479).to_bytes(3, "little")
    assert observer.webp_size(extended) == (640, 480)
    with pytest.raises(SystemExit, match="not a WebP file"):
        observer.webp_size(b"RIFF\0\0\0\0AVIFVP8X" + bytes(14))
    with pytest.raises(SystemExit, match="known kind"):
        observer.webp_size(b"RIFF\0\0\0\0WEBPVP8 " + bytes(18))


def test_a_scale_is_written_with_two_significant_digits():
    observer = load_observer()
    assert [observer.significant(value) for value in (2134.3, 9.96, 7.46, 0.0342)] == ["2,100", "10", "7.5", "0.034"]


def test_the_maps_step_refuses_a_list_that_misses_a_shipped_map_a_fact_a_known_kind_or_a_notices_row(observer, tmp_path, monkeypatch):
    listed = json.loads((ROOT / "observer" / "maps" / "maps.json").read_text(encoding="utf-8"))
    out = tmp_path / "out"
    shutil.copytree(ROOT / "observer" / "maps", out / "maps")
    (out / "maps" / "maps.json").write_text(json.dumps(listed[1:]), encoding="utf-8")
    monkeypatch.setattr(observer, "OBSERVER", out)
    with pytest.raises(SystemExit, match="pytycho ships"):
        observer.maps(out)
    (out / "maps" / "maps.json").write_text(json.dumps([{**listed[0], "kind": "Photoshopped"}, *listed[1:]]), encoding="utf-8")
    with pytest.raises(SystemExit, match="Photoshopped"):
        observer.maps(out)
    (out / "maps" / "maps.json").write_text(
        json.dumps([{key: value for key, value in listed[0].items() if key != "note"}, *listed[1:]]), encoding="utf-8"
    )
    with pytest.raises(SystemExit, match=f"lacks one of .* the entries of \\['{listed[0]['map']}'\\]"):
        observer.maps(out)
    (out / "maps" / "maps.json").write_text(
        json.dumps([{key: value for key, value in listed[0].items() if key != "imagery"}, *listed[1:]]), encoding="utf-8"
    )
    with pytest.raises(SystemExit, match=f"lacks one of .* the entries of \\['{listed[0]['map']}'\\]"):
        observer.maps(out)
    (out / "maps" / "maps.json").write_text(json.dumps(listed), encoding="utf-8")
    notices = tmp_path / "NOTICES.md"
    notices.write_text(
        "\n".join(line for line in observer.NOTICES.read_text(encoding="utf-8").splitlines() if "`sun.webp`" not in line), encoding="utf-8"
    )
    monkeypatch.setattr(observer, "NOTICES", notices)
    with pytest.raises(SystemExit, match=r"no row for the maps \['sun'\]"):
        observer.maps(out)


def test_tycho_observer_takes_the_blue_of_interaction_from_the_runtime(tmp_path):
    declared = re.search(
        r"INTERACTION = \{ dark: '(#[0-9a-f]{6})', light: '(#[0-9a-f]{6})' \}",
        (ROOT / "web" / "src" / "runtime" / "colors.ts").read_text(encoding="utf-8"),
    )
    assert declared is not None
    dark, light = declared[1], declared[2]
    assert light not in (ROOT / "observer" / "tokens.css").read_text(encoding="utf-8")
    load_observer().sources(tmp_path)
    assert f"  --tycho-interaction: light-dark({light}, {dark});\n" in (tmp_path / "tokens.css").read_text(encoding="utf-8")


def test_the_line_below_the_claim_of_the_landing_page_takes_the_colors_of_turbo_from_the_runtime(tmp_path):
    declared = re.search(r"turbo: parsed\(\[(.+)\]\)", (ROOT / "web" / "src" / "runtime" / "colormaps.ts").read_text(encoding="utf-8"))
    assert declared is not None
    colors = re.findall(r"#[0-9a-f]{6}", declared[1])
    assert len(colors) == 10
    load_observer().sources(tmp_path)
    assert f"  --tycho-turbo: {', '.join(colors[1:-1])};\n" in (tmp_path / "tokens.css").read_text(encoding="utf-8")
    assert "linear-gradient(90deg, var(--tycho-turbo))" in (tmp_path / "observer.css").read_text(encoding="utf-8")


def test_each_color_and_font_of_tycho_observer_is_defined_once_in_its_stylesheet_of_tokens():
    tokens = ROOT / "observer" / "tokens.css"
    names = set(re.findall(r"^\s*(--[\w-]+):", tokens.read_text(encoding="utf-8"), re.MULTILINE))
    assert {
        "--tycho-background",
        "--tycho-foreground",
        "--bg",
        "--fg",
        "--interaction",
        "--highlight",
        "--surface",
        "--line",
        "--dim",
    } <= names
    for css in sorted((ROOT / "observer").rglob("*.css")):
        if css == tokens or "_build" in css.parts:
            continue
        defined = set(re.findall(r"(--[\w-]+)\s*:", css.read_text(encoding="utf-8"))) & names
        assert not defined, f"{css.relative_to(ROOT)} defines {sorted(defined)} again, which observer/tokens.css defines"
