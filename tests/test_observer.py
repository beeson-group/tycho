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
from html import unescape
from html.parser import HTMLParser
from pathlib import Path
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


HOUSE = '<span class="observer-icon" data-observer-icon="house"></span>'


def logo(root: str) -> str:
    return f'<img src="{root}brand/logo-84x84.webp" width="28" height="28" alt="">'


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
    monkeypatch.setattr(module, "INPUTS", (module.Input(module.CATALOG / "missing.tyd", "", ""),))
    monkeypatch.setattr(module, "SOLAR_SYSTEM_EPHEMERIS_INPUT", tmp_path / "missing.tyd")
    return module


@pytest.fixture(scope="module")
def built(tmp_path_factory):
    module = load_observer()
    runtime = tmp_path_factory.mktemp("runtime") / "tycho.js"
    runtime.write_text("var tycho = {};", encoding="utf-8")
    module.RUNTIME = runtime
    module.INPUTS = (module.Input(module.CATALOG / "missing.tyd", "", ""),)
    module.SOLAR_SYSTEM_EPHEMERIS_INPUT = runtime.with_name("missing.tyd")
    out = tmp_path_factory.mktemp("observer")
    return out, module.build(out)


@pytest.fixture(scope="module")
def sampled(tmp_path_factory):
    module = load_observer()
    runtime = tmp_path_factory.mktemp("runtime") / "tycho.js"
    runtime.write_text("var tycho = {};", encoding="utf-8")
    module.RUNTIME = runtime
    module.INPUTS = (module.Input(module.CATALOG / "missing.tyd", "", ""),)
    module.SOLAR_SYSTEM_EPHEMERIS_INPUT = runtime.with_name("missing.tyd")
    out = tmp_path_factory.mktemp("sampled")
    return out, module.build(out, sample=True)


def test_the_catalog_is_skipped_with_the_path_of_the_kept_map_that_is_missing(tmp_path, monkeypatch):
    observer = load_observer()
    table = tuple(entry._replace(path=tmp_path / entry.path.relative_to(ROOT)) for entry in observer.INPUTS)
    for entry in table:
        entry.path.parent.mkdir(parents=True, exist_ok=True)
        entry.path.touch()
    (kept,) = (entry.path for entry in table if entry.path.parent.name == "maps")
    kept.unlink()
    monkeypatch.setattr(observer, "INPUTS", table)
    monkeypatch.setattr(observer, "CATALOG", tmp_path / observer.CATALOG.relative_to(ROOT))
    monkeypatch.setattr(observer, "CATALOG_INPUT", tmp_path / observer.CATALOG_INPUT.relative_to(ROOT))
    monkeypatch.setattr(observer, "load", lambda *_: pytest.fail(f"the catalog is built without {kept}"))
    with pytest.raises(observer.Skipped, match=re.escape(f"{kept} does not exist. Download it with --fetch")):
        observer.catalog(tmp_path / "out")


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
    data = (out / "hero" / "data.tyd").read_bytes()
    ty.Container(data)
    assert sorted(p.name for p in (out / "hero").iterdir()) == sorted(["data.tyd", *(f"{name}.tys" for name in HERO_SCENES)])
    for name in HERO_SCENES:
        scene = (out / "hero" / f"{name}.tys").read_text(encoding="utf-8")
        assert '"tycho-scene"' in scene
        assert len(scene) + len(data) < 500_000, f"with the scene {name}, the viewer of the landing page fetches more than half a megabyte"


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


def test_tools_of_another_folder_are_never_written_into_this_checkout(observer, tmp_path):
    inside = observer.ROOT / "observer" / "_build-with-tools"
    with pytest.raises(SystemExit, match="outside this checkout"):
        observer.build(inside, given=made_up_tools(tmp_path / "tools"))
    assert not inside.exists()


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


def test_the_sample_is_never_written_without_its_flag(built):
    out, _skipped = built
    assert not (out / "catalog" / "index.html").exists()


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
    assert flat_color(home["maps/oberon"]) == observer.code_of(document["bodies"]["oberon"]["color"])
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
    inputs = json.loads((folder / "scene.tys").read_text(encoding="utf-8"))["inputs"]
    for moon in example.ALL_MOONS:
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
    asked = inputs_of(observer, tmp_path, monkeypatch, {}, {f"{observer.CATALOG}/missing.tyd": b"first"})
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
