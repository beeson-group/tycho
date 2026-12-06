from __future__ import annotations

import hashlib
import html
import importlib.util
import json
import math
import re
import runpy
import shutil
from html.parser import HTMLParser
from pathlib import Path
from typing import Any

import numpy as np
import pytest

import pytycho as ty
import pytycho.html

ROOT = Path(__file__).resolve().parents[1]
CATALOG_INPUT = ROOT / "site" / "catalog" / "periodic-orbit-catalog-input.tyd"
LINKED = ("href", "src", "scene", "data")
HERO_SCENES = ("tall", "wide", "narrow")
PYTHON = re.compile(r'<pre class="python"><code>(.*?)</code></pre>', re.DOTALL)
ICON = re.compile(r'<link rel="(?:icon|apple-touch-icon)" href="([^"]+)"')
ANY_ICON = re.compile(r"<link[^>]*\bicon\b")
ICONS = ["favicon-32x32.png", "favicon-192x192.png", "apple-touch-icon-180x180.png"]
BRAND = ROOT / "talk" / "brand"

SDIST = f"{BRAND} is missing, as in the source distribution of pytycho, hence the icons are missing from the built site"

needs_the_brand_files = pytest.mark.skipif(not BRAND.is_dir(), reason=SDIST)


def load_site() -> Any:
    spec = importlib.util.spec_from_file_location("site_build", ROOT / "site" / "build.py")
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
def site(tmp_path, monkeypatch):
    module = load_site()
    runtime = tmp_path / "tycho.js"
    runtime.write_text("var tycho = {};", encoding="utf-8")
    monkeypatch.setattr(module, "RUNTIME", runtime)
    monkeypatch.setattr(module, "CATALOG_INPUT", tmp_path / "missing.tyd")
    return module


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    module = load_site()
    runtime = tmp_path_factory.mktemp("runtime") / "tycho.js"
    runtime.write_text("var tycho = {};", encoding="utf-8")
    module.RUNTIME = runtime
    module.CATALOG_INPUT = runtime.with_name("missing.tyd")
    out = tmp_path_factory.mktemp("site")
    return out, module.build(out)


@pytest.fixture(scope="module")
def sampled(tmp_path_factory):
    module = load_site()
    runtime = tmp_path_factory.mktemp("runtime") / "tycho.js"
    runtime.write_text("var tycho = {};", encoding="utf-8")
    module.RUNTIME = runtime
    module.CATALOG_INPUT = runtime.with_name("missing.tyd")
    out = tmp_path_factory.mktemp("sampled")
    return out, module.build(out, sample=True)


def without_hero(site, monkeypatch, **replaced):
    steps = {"hero": lambda _out: None, **replaced}
    monkeypatch.setattr(site, "STEPS", tuple((name, steps.get(name, step)) for name, step in site.STEPS))


@needs_the_brand_files
def test_the_build_writes_the_runtime_the_landing_page_and_the_scene_of_its_viewer(built):
    out, skipped = built
    assert skipped == ["catalog"]
    assert (out / "tycho.js").read_text(encoding="utf-8") == "var tycho = {};"
    assert (out / "index.html").is_file()
    assert not (out / "build.py").exists()
    assert not (out / "README.md").exists()
    data = (out / "hero" / "data.tyd").read_bytes()
    ty.Container(data)
    assert sorted(p.name for p in (out / "hero").iterdir()) == sorted(["data.tyd", *(f"{name}.tys" for name in HERO_SCENES)])
    for name in HERO_SCENES:
        scene = (out / "hero" / f"{name}.tys").read_text(encoding="utf-8")
        assert '"tycho-scene"' in scene
        assert len(scene) + len(data) < 500_000, f"with the scene {name}, the viewer of the landing page fetches more than half a megabyte"


def test_the_box_of_the_viewer_has_one_ratio_and_one_scene_for_each_shape_of_window(site, built):
    out, _skipped = built
    css = (ROOT / "site" / "site.css").read_text(encoding="utf-8")
    assert set(site.hero_aspects()) == set(HERO_SCENES)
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
    assert [layouts["narrow"]["dir"], layouts["narrow"]["a"]["id"], layouts["narrow"]["b"]["id"]] == ["col", "rotating", "inertial"]
    assert layouts["tall"]["ratio"] < 0.5 < layouts["wide"]["ratio"]
    assert layouts["narrow"]["ratio"] > 0.5


def test_the_bold_orbit_of_the_landing_page_closes_in_the_rotating_frame_and_clears_the_moon(site):
    source = site.hero_source()
    system = site.hero_system(source)
    mu = system["mass_ratio"]
    run = ty.propagate(site.HERO_STATE, mu, site.HERO_PERIOD, rtol=1e-13, atol=1e-13, min_samples=4000, max_samples=4000)
    assert np.abs(run.states[-1] - site.HERO_STATE).max() < 1e-8
    lowest = np.linalg.norm(run.states[:, :3] - [1 - mu, 0, 0], axis=1).min() * system["lunit"] - system["radius_secondary"]
    assert lowest > 20_000, f"the bold orbit passes {lowest:.0f} km above the surface of the Moon"


def test_the_loop_of_the_landing_page_closes_in_the_inertial_frame_and_on_the_map_of_the_earth(built, site):
    out, _skipped = built
    for name in HERO_SCENES:
        scene = json.loads((out / "hero" / f"{name}.tys").read_text(encoding="utf-8"))
        assert scene["frames"]["inertial-primary"]["rotation"] == {"axis": "z", "angle": {"channel": "time"}}
        assert scene["frames"]["primary-fixed"]["rotation"] == {"axis": "z", "angle": {"channel": "spin"}}
        assert scene["clock"]["revolutions"] == site.HERO_REVOLUTIONS
        assert scene["clock"]["seconds"] == 60
        assert scene["trajectory_sets"]["orbit"]["periodic"] is True
        assert all("texture" in scene["bodies"][key] for key in ("primary", "secondary"))
    container = ty.Container((out / "hero" / "data.tyd").read_bytes())
    time = container.array("orbit/channels/time")
    turns_of_the_frame = site.HERO_REVOLUTIONS * (time[-1] - time[0]) / (2 * math.pi)
    assert turns_of_the_frame == pytest.approx(site.HERO_MONTHS, abs=1e-5)
    spin = container.array("orbit/channels/spin")
    turns_of_the_earth = (spin[-1] - spin[0]) / (2 * math.pi)
    assert turns_of_the_earth == pytest.approx(round(turns_of_the_earth), abs=1e-5)
    assert abs(round(turns_of_the_earth)) * site.HERO_REVOLUTIONS == site.HERO_EARTH_TURNS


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


@needs_the_brand_files
@pytest.mark.parametrize("page", ["index.html", "catalog/index.html", "o/index.html"])
def test_each_page_of_the_site_has_the_icons_of_the_beeson_group_copied_from_the_brand_files_of_tycho_talk(page, sampled):
    out, _skipped = sampled
    linked = ICON.findall((out / page).read_text(encoding="utf-8"))
    assert [Path(link).name for link in linked] == ICONS
    for link in linked:
        assert ((out / page).parent / link).read_bytes() == (BRAND / Path(link).name).read_bytes()


def test_the_catalog_is_saved_as_html_without_the_icons_of_the_beeson_group(sampled):
    out, _skipped = sampled
    single = (out / "catalog" / "periodic-orbit-catalog.html").read_text(encoding="utf-8")
    assert ANY_ICON.search(single) is None
    assert ANY_ICON.search((out / "catalog" / "index.html").read_text(encoding="utf-8"))


def test_the_icons_are_skipped_with_a_message_while_the_brand_files_are_missing(site, tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(site, "BRAND", tmp_path / "brand")
    without_hero(site, monkeypatch)
    out = tmp_path / "out"
    assert "icons" in site.build(out)
    assert "skipped icons: " in capsys.readouterr().out
    assert not (out / "brand").exists()


@needs_the_brand_files
def test_a_tool_is_listed_only_when_its_folder_is_built(site, tmp_path, monkeypatch):
    def catalog(out: Path) -> None:
        (out / "catalog").mkdir(exist_ok=True)
        (out / "catalog" / "index.html").write_text("<!doctype html>", encoding="utf-8")

    without_hero(site, monkeypatch, catalog=catalog, save=lambda _out: None)
    out = tmp_path / "out"
    assert site.build(out) == []
    page = (out / "index.html").read_text(encoding="utf-8")
    assert 'href="catalog/"' in page
    (out / "o" / "index.html").unlink()
    site.tools(out)
    assert 'href="o/"' not in (out / "index.html").read_text(encoding="utf-8")
    source = (ROOT / "site" / "index.html").read_text(encoding="utf-8")
    assert len(re.findall(r"<li data-folder=", source)) == 2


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
    for name in ("tool.css", "page.js", "catalog.js", "page.css"):
        assert (folder / name).read_bytes() == (ROOT / "site" / "catalog" / name).read_bytes()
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
    saved = load_site().save_as_html(out, "o", "object.html", [])
    page = saved.read_text(encoding="utf-8")
    saved.unlink()
    assert '<base href="https://tycho.observer/o/">' in page
    assert re.search(r"<script[^>]*\ssrc=|<link[^>]*stylesheet", page) is None
    for name in ("site.css", "o/object.css"):
        assert (ROOT / "site" / name).read_text(encoding="utf-8") in page


def test_the_sample_is_never_written_without_its_flag(built):
    out, _skipped = built
    assert not (out / "catalog" / "index.html").exists()


@pytest.mark.skipif(not CATALOG_INPUT.is_file(), reason=f"{CATALOG_INPUT} is missing. Download it as site/README.md describes")
def test_the_catalog_step_writes_the_pinned_release(site, tmp_path, monkeypatch):
    monkeypatch.setattr(site, "CATALOG_INPUT", CATALOG_INPUT)
    without_hero(site, monkeypatch)
    out = tmp_path / "out"
    assert site.build(out) == []
    pinned = (ROOT / "site" / "catalog" / "releases.json").read_bytes()
    assert (out / "catalog" / "releases.json").read_bytes() == pinned
    release = json.loads(pinned)["releases"][-1]
    manifest = (out / "catalog" / release["release"] / "manifest.json").read_bytes()
    assert hashlib.sha256(manifest).hexdigest() == release["manifest"]
    assert not (out / "catalog" / "excluded.json").exists()
    assert (out / "catalog" / "periodic-orbit-catalog.html").stat().st_size > 10_000_000
    assert 'href="catalog/"' in (out / "index.html").read_text(encoding="utf-8")


@needs_the_brand_files
def test_the_object_page_is_built_with_an_example_that_the_fixture_catalog_resolves(site, tmp_path, monkeypatch):
    def catalog(out: Path) -> None:
        shutil.copytree(ROOT / "spec" / "catalog" / "fixture", out / "catalog", dirs_exist_ok=True)

    without_hero(site, monkeypatch, catalog=catalog)
    out = tmp_path / "out"
    assert site.build(out) == []
    assert (out / "o" / "index.html").is_file()
    assert 'href="o/"' in (out / "index.html").read_text(encoding="utf-8")
    page = (out / "o" / "index.html").read_text(encoding="utf-8")
    broken = page.replace('href="#p15hh', 'href="#zzzzz')
    (out / "o" / "index.html").write_text(broken, encoding="utf-8")
    with pytest.raises(LookupError):
        site.object_page(out)


def test_a_step_without_its_input_is_skipped_with_a_message(site, tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(site, "RUNTIME", tmp_path / "missing.js")
    without_hero(site, monkeypatch)
    out = tmp_path / "out"
    assert "runtime" in site.build(out)
    assert "skipped runtime: " in capsys.readouterr().out
    assert not (out / "tycho.js").exists()


def test_the_script_of_the_landing_page_writes_its_page(tmp_path, monkeypatch):
    match = PYTHON.search((ROOT / "site" / "index.html").read_text(encoding="utf-8"))
    assert match, 'the <pre class="python"> block of site/index.html was not found'
    script = tmp_path / "landing.py"
    script.write_text(html.unescape(match[1]), encoding="utf-8")
    monkeypatch.chdir(tmp_path)
    monkeypatch.setattr(pytycho.html, "runtime_js", lambda: "console.log('tycho')")
    runpy.run_path(str(script), run_name="__main__")
    assert "<tycho-viewer" in (tmp_path / "orbit.html").read_text(encoding="utf-8")
