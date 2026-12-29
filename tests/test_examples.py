from __future__ import annotations

import ast
import importlib.util
import json
import sys
from pathlib import Path

import numpy as np
import pytest

from pytycho import LIBRATION_MARKER
from pytycho.container import Container
from pytycho.scene import _offers_camera_switch

ROOT = Path(__file__).resolve().parents[1]
EXAMPLES = ROOT / "examples"
SCHEMA = json.loads((ROOT / "spec" / "scene.schema.json").read_text())
BROUCKE_INPUT = EXAMPLES / "broucke" / "broucke-input.tyd"
MANIFOLDS_INPUT = EXAMPLES / "manifolds" / "manifolds-input.tyd"


def _example(name: str):
    spec = importlib.util.spec_from_file_location(f"{name}_build", EXAMPLES / name / "build.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


@pytest.mark.parametrize(
    ("script", "also"),
    [
        ("broucke/build.py", set()),
        ("manifolds/build.py", set()),
        ("s-to-z/build.py", set()),
        ("zeta/build.py", set()),
        ("board/build.py", set()),
        ("solar-system-ephemeris/fetch.py", {"spiceypy"}),
        ("solar-system-ephemeris/build.py", set()),
    ],
)
def test_an_example_imports_only_numpy_pytycho_the_standard_library_and_its_reader_of_inputs(script, also):
    tree = ast.parse((EXAMPLES / script).read_text(encoding="utf-8"))
    imported = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            imported.update(alias.name.split(".")[0] for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            assert node.level == 0, "the script imports nothing relative to itself"
            assert node.module is not None
            imported.add(node.module.split(".")[0])
    assert imported, "the script imports nothing, so the walk found no import"
    assert imported - sys.stdlib_module_names - {"numpy", "pytycho"} == also


@pytest.mark.parametrize("name", ["broucke", "manifolds"])
def test_an_example_without_its_input_prints_the_command_that_downloads_it(name, tmp_path):
    with pytest.raises(SystemExit) as stop:
        _example(name).read_input(tmp_path / f"{name}-input.tyd")
    command = f"gh release download --repo beeson-group/tycho --pattern {name}-input.tyd --dir examples/{name}"
    assert command in str(stop.value).splitlines()


@pytest.mark.parametrize(
    "script",
    [
        "broucke/build.py",
        "manifolds/build.py",
        "s-to-z/build.py",
        "zeta/build.py",
        "board/build.py",
        "solar-system-ephemeris/build.py",
    ],
)
def test_an_example_prints_its_help(script, capsys):
    spec = importlib.util.spec_from_file_location(script.replace("/", "_").removesuffix(".py"), EXAMPLES / script)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    with pytest.raises(SystemExit) as exit:
        module.main(["--help"])
    assert exit.value.code == 0
    assert "usage:" in capsys.readouterr().out


@pytest.mark.skipif(not BROUCKE_INPUT.is_file(), reason="needs examples/broucke/broucke-input.tyd, attached to each GitHub Release")
def test_broucke_example_builds_a_valid_scene(tmp_path):
    jsonschema = pytest.importorskip("jsonschema")
    build = _example("broucke")
    build.build(BROUCKE_INPUT, tmp_path, 1, False)
    doc = json.loads((tmp_path / "broucke.tys").read_text())
    jsonschema.Draft202012Validator(SCHEMA).validate(doc)
    container = Container.read(tmp_path / "broucke.tyd")
    assert all(s["trajectories"] == 3 for s in doc["trajectory_sets"].values())
    assert len(doc["trajectory_sets"]) == 6
    assert sorted(doc["panels"]) == sorted(build.PANELS)
    assert doc["panels"]["inertial-m2"]["layers"][0]["color"]["colormap"] == "cividis"
    current = [layer for layer in doc["panels"]["pulsating"]["layers"] if "head" in layer]
    assert [(layer.get("color"), layer["head"]) for layer in current] == [(None, {"size": 9})]
    assert all(panel["camera_switch"] is False for panel in doc["panels"].values())
    assert "requires" not in doc
    rho = container.array("family-7-periapsis/channels/rho")
    assert rho.shape == container.array("family-7-periapsis/channels/time").shape
    assert float(rho.min()) > 0.0
    assert int(np.diff(container.array("family-7-periapsis/offsets")).max()) <= 480


@pytest.mark.skipif(not BROUCKE_INPUT.is_file(), reason="needs examples/broucke/broucke-input.tyd, attached to each GitHub Release")
def test_the_broucke_preview_shows_the_panels_alone_with_their_headers_and_camera_switches_and_without_titles(tmp_path):
    jsonschema = pytest.importorskip("jsonschema")
    build = _example("broucke")
    page = build.build(BROUCKE_INPUT, tmp_path, 1, True, preview=True, runtime="")
    assert page == tmp_path / "broucke-preview.html"
    assert '<tycho-viewer kiosk="panels gradients" kiosk-phone="gradients">' in page.read_text(encoding="utf-8")
    assert build.PHONE_COLORBARS in page.read_text(encoding="utf-8")
    assert "::part(colorbars-inertial-m2) { display: flex; }" in build.PHONE_COLORBARS
    doc = json.loads((tmp_path / "broucke-preview.tys").read_text())
    jsonschema.Draft202012Validator(SCHEMA).validate(doc)
    assert [doc.get(k) for k in ("title", "controls", "readouts")] == [None, None, None]
    assert all(frame["axes"] == ["", "", ""] for frame in doc["frames"].values())
    assert sorted(doc["panels"]) == sorted(build.PANELS)
    assert [_offers_camera_switch(panel) for panel in doc["panels"].values()] == [True] * len(build.PANELS)


@pytest.mark.skipif(not MANIFOLDS_INPUT.is_file(), reason="needs examples/manifolds/manifolds-input.tyd, attached to each GitHub Release")
def test_manifolds_example_builds_a_valid_scene(tmp_path):
    jsonschema = pytest.importorskip("jsonschema")
    build = _example("manifolds")
    build.build(MANIFOLDS_INPUT, tmp_path, 3, False)
    doc = json.loads((tmp_path / "manifolds.tys").read_text())
    jsonschema.Draft202012Validator(SCHEMA).validate(doc)
    container = Container.read(tmp_path / "manifolds.tyd")
    sets = doc["trajectory_sets"]
    assert len(sets) == 15
    assert all(sets[s]["trajectories"] == (1 if s.endswith("-orbit") else 3) for s in sets)
    assert doc["panels"]["main"]["camera"] == {
        "kind": "3d",
        "projection": "perspective",
        "up": "z",
        "stretch": [1.0, 1.0, build.STRETCH_Z],
        "auto_rotate": build.AUTO_ROTATE,
    }
    assert {id: body["color"] for id, body in doc["bodies"].items()} == {"earth": "earth", "moon": "moon"}
    clock = doc["clock"]
    assert clock["mode"] == "epoch"
    assert clock["seconds"] == 24.0
    manifold_time = float(Container(MANIFOLDS_INPUT.read_bytes()).meta["manifold_time"])
    assert clock["range"][0] == -manifold_time

    offsets = container.array("halo-L1-stable-left/offsets")
    stable_time = container.array("halo-L1-stable-left/channels/time")[offsets[0] : offsets[1]]
    departure = container.array("halo-L1-stable-left/parameters/departure")
    assert bool(np.all(np.diff(stable_time) > 0))
    assert stable_time[0] == pytest.approx(departure[0] - manifold_time)
    assert stable_time[-1] < departure[0]
    orbit = Container(MANIFOLDS_INPUT.read_bytes()).array("halo-L1-orbit/positions")
    for set_id, end in (("halo-L1-stable-left", -1), ("halo-L1-unstable-left", 0)):
        bounds = container.array(f"{set_id}/offsets")
        arc = container.array(f"{set_id}/positions")[bounds[0] : bounds[1]]
        gap = float(np.min(np.linalg.norm(orbit - arc[end], axis=1)))
        assert build.CLEARANCE <= gap < 1.5 * build.CLEARANCE
    orbit_time = container.array("halo-L1-orbit/channels/time")
    assert orbit_time[0] < clock["range"][0]
    assert orbit_time[-1] > clock["range"][1]
    assert bool(np.all(np.diff(orbit_time) > 0))


@pytest.mark.skipif(not MANIFOLDS_INPUT.is_file(), reason="needs examples/manifolds/manifolds-input.tyd, attached to each GitHub Release")
def test_manifolds_slide_variant_holds_the_halo_alone_in_two_stacked_panels(tmp_path):
    build = _example("manifolds")
    page = build.build(MANIFOLDS_INPUT, tmp_path, 3, True, "light", runtime="")
    doc = json.loads((tmp_path / "manifolds-slide-light.tys").read_text())
    assert sorted(doc["trajectory_sets"]) == sorted(["halo-L1-orbit"] + [f"halo-L1-{a}-{b}" for a, b in build.LEGS])
    assert "theme" not in doc
    assert '<tycho-viewer theme="light">' in page.read_text(encoding="utf-8")
    assert doc["initial"]["layout"] == {
        "kind": "split",
        "dir": "col",
        "ratio": 0.5,
        "a": {"kind": "panel", "id": "inertial"},
        "b": {"kind": "panel", "id": "rotating"},
    }
    assert [r["place"] for r in doc["readouts"]] == ["panel"]
    trajectory_layers = [layer for layer in doc["panels"]["main"]["layers"] if layer["kind"] == "trajectories"]
    assert all("highlight" not in layer for layer in trajectory_layers)
    assert [layer.get("color") for layer in trajectory_layers] == ["stable", "stable", "unstable", "unstable", None]


@pytest.mark.skipif(not MANIFOLDS_INPUT.is_file(), reason="needs examples/manifolds/manifolds-input.tyd, attached to each GitHub Release")
def test_the_manifolds_preview_keeps_the_orbit_tabs_and_the_playback_bar_alone(tmp_path):
    jsonschema = pytest.importorskip("jsonschema")
    build = _example("manifolds")
    page = build.build(MANIFOLDS_INPUT, tmp_path, 3, True, preview=True, runtime="")
    assert page == tmp_path / "manifolds-preview.html"
    assert '<tycho-viewer kiosk-phone autoplay minimal="slide">' in page.read_text(encoding="utf-8")
    doc = json.loads((tmp_path / "manifolds-preview.tys").read_text())
    jsonschema.Draft202012Validator(SCHEMA).validate(doc)
    assert len(doc["trajectory_sets"]) == 15
    assert [doc.get(k) for k in ("title", "readouts")] == [None, None]
    assert [(c["kind"], c.get("input")) for c in doc["controls"]] == [("tabs", "case"), ("tabs", "frame"), ("playback", None)]
    assert all("highlight" not in layer for layer in doc["panels"]["main"]["layers"])


def test_board_example_builds_a_page_with_a_board_on_the_earth_moon_rotating_frame(tmp_path):
    jsonschema = pytest.importorskip("jsonschema")
    build = _example("board")
    runtime = None if (ROOT / "src" / "pytycho" / "_static" / "tycho.js").is_file() else ""
    html_path = build.build(tmp_path, runtime=runtime)
    doc = json.loads((tmp_path / "board.tys").read_text(encoding="utf-8"))
    jsonschema.Draft202012Validator(SCHEMA).validate(doc)
    jpl = [
        [0.836915125772357, 0.0],
        [1.15568216544488, 0.0],
        [-1.00506264581028, 0.0],
        [0.487849414390376, 0.866025403784439],
        [0.487849414390376, -0.866025403784439],
    ]
    np.testing.assert_allclose(build.libration_points(build.MU), jpl, rtol=0, atol=1e-12)
    assert doc["bodies"]["earth"]["position"] == [-build.MU, 0.0, 0.0]
    assert doc["bodies"]["moon"]["position"] == [1 - build.MU, 0.0, 0.0]
    assert doc["frames"]["rotating"]["unit"] == "DU"
    panel = doc["panels"][build.PANEL]
    assert panel["camera"]["kind"] == "2d"
    assert [doc["initial"]["panels"][key]["panel"] for key in doc["initial"]["panels"]] == [build.PANEL]
    kinds = [layer["kind"] for layer in panel["layers"]]
    assert kinds.count("body") == 2
    assert [layer["marker"] for layer in panel["layers"] if layer["kind"] == "points"] == [{**LIBRATION_MARKER, "color": "gray"}]
    assert {id: body["color"] for id, body in doc["bodies"].items()} == {"earth": "earth", "moon": "moon"}
    html = html_path.read_text(encoding="utf-8")
    assert f'<tycho-viewer board="{build.PANEL}">' in html
    assert "<script src=" not in html


def test_s_to_z_example_builds_a_valid_scene(tmp_path):
    build = _example("s-to-z")
    runtime = None if (ROOT / "src" / "pytycho" / "_static" / "tycho.js").is_file() else ""
    html_path = build.build(tmp_path, write_page=True, runtime=runtime)
    doc = json.loads((tmp_path / "s-to-z.tys").read_text(encoding="utf-8"))
    assert doc["version"] == "0.6"
    assert len(doc["steps"]) == 10
    assert "theme" not in doc
    colors = {c["label"]: c.get("color") for c in doc["controls"] if c["kind"] == "toggle"}
    assert [colors[label] for label in ("\u03c3 < 0", "\u03c3 > 0", "\u03c3 = 0", "ROC")] == ["stable", "unstable", "center", "stable"]
    jsonschema = pytest.importorskip("jsonschema")
    jsonschema.validate(doc, SCHEMA)
    assert doc["panels"]["s_panel"]["layers"][0]["kind"] == "morph"
    z_layers = doc["panels"]["z_panel"]["layers"]
    assert any(layer["kind"] == "surface" and layer["source"]["kind"] == "rational_z" for layer in z_layers)
    grooves = [layer["grooves"] for panel in doc["panels"].values() for layer in panel["layers"] if layer["kind"] == "surface"]
    assert grooves == [{"step": [0.5, 0.5], "opacity": 0.22}] * 2
    assert any(layer.get("kind") == "arrow" for layer in z_layers)
    assert doc["inputs"]["poles"]["bounds"] == [[-2.4, 1.6], [-3.2, 3.2]]
    assert all(panel["camera_switch"] is False for panel in doc["panels"].values())
    html = html_path.read_text(encoding="utf-8")
    assert 'data-tycho="scene"' in html
    assert 'data-tycho="data"' in html
    assert "<script src=" not in html

    slide_html_path = build.build(tmp_path, write_page=True, slide=True, runtime=runtime)
    slide_doc = json.loads((tmp_path / "s-to-z-slide.tys").read_text(encoding="utf-8"))
    jsonschema.validate(slide_doc, SCHEMA)
    assert slide_doc["clock"]["seconds"] == 25.0
    assert slide_doc["clock"]["end"] == "stop"
    assert len(slide_doc["steps"]) == 8
    assert slide_doc.get("readouts", []) == []
    assert "preset" not in slide_doc["inputs"]
    assert slide_doc["inputs"]["show_time"]["default"] is True
    for name in ("show_ft", "show_dtft", "show_fs", "show_dft"):
        assert slide_doc["inputs"][name]["default"] is False
    ctrl_labels = [c.get("label") for c in slide_doc["controls"]]
    for forbidden in ("T", "N", "Preset", "ROC", "Aliasing", "Replay Morph"):
        assert forbidden not in ctrl_labels
    for p_name in ("s_panel", "z_panel"):
        surfs = [layer for layer in slide_doc["panels"][p_name]["layers"] if layer["kind"] == "surface"]
        assert len(surfs) == 1
        assert "roc" not in surfs[0]
    slide_html = slide_html_path.read_text(encoding="utf-8")
    assert '<tycho-viewer minimal="slide" theme="dark">' in slide_html

    preview_path = build.build(tmp_path, write_page=True, preview=True, runtime=runtime)
    assert preview_path == tmp_path / "s-to-z-preview.html"
    assert '<tycho-viewer kiosk="picker replay" theme="dark">' in preview_path.read_text(encoding="utf-8")
    preview_doc = json.loads((tmp_path / "s-to-z-preview.tys").read_text(encoding="utf-8"))
    jsonschema.validate(preview_doc, SCHEMA)
    assert "title" not in preview_doc
    assert {k: v for k, v in preview_doc.items() if k != "generator"} == {k: v for k, v in slide_doc.items() if k != "generator"}


def test_zeta_example_builds_a_valid_scene(tmp_path):
    build = _example("zeta")
    runtime = None if (ROOT / "src" / "pytycho" / "_static" / "tycho.js").is_file() else ""
    html_path = build.build(tmp_path, write_page=True, runtime=runtime)
    doc = json.loads((tmp_path / "zeta.tys").read_text(encoding="utf-8"))
    assert doc["version"] == "0.6"
    jsonschema = pytest.importorskip("jsonschema")
    jsonschema.validate(doc, SCHEMA)
    assert doc["panels"]["zeta"]["camera_switch"] is False
    layer = doc["panels"]["zeta"]["layers"][1]
    assert (layer["map"], layer["terms"]) == ("zeta", build.TERMS)
    html = html_path.read_text(encoding="utf-8")
    assert 'data-tycho="scene"' in html
    assert "<script src=" not in html
    assert not any(placeholder in html for placeholder in ("{{TERMS}}", "{{VIEWER}}", "{{RUNTIME}}"))
    assert f"<output>{build.TERMS}</output>" in html
    assert '<tycho-viewer theme="dark">' in html


def test_the_zeta_example_shows_the_whole_plane_first_and_the_image_by_the_middle_of_its_loop(tmp_path):
    build = _example("zeta")
    build.build(tmp_path, write_page=False)
    doc = json.loads((tmp_path / "zeta.tys").read_text(encoding="utf-8"))
    seconds = doc["clock"]["seconds"]
    steps = {step["id"]: step["at"] for step in doc["steps"]}
    layer = doc["panels"]["zeta"]["layers"][1]
    ramp = layer["alpha"]["keyframes"]
    assert (ramp[0][0], ramp[-1][0], ramp[-1][1]) == (0.0, steps["image"], 1.0)
    assert steps["image"] <= seconds / 2
    for item in layer["items"]:
        assert item["reveal"]["keyframes"][-1][0] <= steps["morph"]
    first = doc["panels"]["zeta"]["camera"]["keyframes"][0]
    assert first["width"] / 1.9 >= 2 * 16.8
    assert doc["panels"]["zeta"]["camera"]["keyframes"][-1]["at"] == steps["image"]
