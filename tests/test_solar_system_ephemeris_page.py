from __future__ import annotations

import importlib.util
import itertools
import json
import re
import shutil
import subprocess
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import numpy as np
import pytest

import pytycho as ty
from pytycho._frames import Context
from pytycho.scene import COLORS

ROOT = Path(__file__).resolve().parents[1]
EPHEMERIS = ROOT / "examples" / "solar-system-ephemeris" / "ephemeris.tyd"
SCHEMA = json.loads((ROOT / "spec" / "scene.schema.json").read_text())
NEEDS_EPHEMERIS = pytest.mark.skipif(
    not all(path.is_file() for path in (EPHEMERIS, EPHEMERIS.with_name("inner-moons.tyd"), EPHEMERIS.with_name("small-moons.tyd")))
    or "kernels" not in ty.Container.read(EPHEMERIS).meta,
    reason="needs ephemeris.tyd, inner-moons.tyd, and small-moons.tyd in examples/solar-system-ephemeris, "
    "which observer/build.py --fetch downloads",
)


SMALL_MOONS = {"jupiter": 107, "saturn": 268, "uranus": 10, "neptune": 8}


def _moons_without_a_map() -> set[str]:
    maps = {entry["map"] for entry in json.loads((ROOT / "observer" / "maps" / "maps.json").read_text(encoding="utf-8"))}
    moons = {moon.name for moon in build.ALL_MOONS}
    assert len(moons & maps) == 22
    return moons - maps


def _build():
    spec = importlib.util.spec_from_file_location("solar_system_ephemeris_build", ROOT / "examples" / "solar-system-ephemeris" / "build.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


build = _build()


@pytest.mark.parametrize(("azimuth", "elevation"), [(-100.0, 25.0), (40.0, 30.0), (170.0, 75.0)])
def test_the_fitted_width_holds_every_point_within_the_margin_of_every_panel_under_the_perspective_camera_and_is_not_wider(
    azimuth, elevation
):
    points = np.random.default_rng(3).normal(size=(200, 3)) * [3.0, 2.0, 0.4]
    width = build.fitted_width(points, azimuth, elevation)
    right, up = build.screen_axes(azimuth, elevation)

    def reach(aspect: float) -> float:
        distance = width / (2 * np.tan(np.radians(build.PERSPECTIVE_FOV_DEG) / 2) * aspect)
        shrink = distance / (distance - points @ build.camera_direction(azimuth, elevation))
        return float(max((np.abs(points @ right) * shrink).max(), (np.abs(points @ up) * shrink).max() * aspect))

    reaches = [reach(aspect) for aspect in (1e-9, 0.5, 1.0, build.WIDEST_PANEL_ASPECT)]
    assert max(reaches) == pytest.approx(width / 2 / build.VIEW_MARGIN)
    assert max(reaches[0], reaches[-1]) == max(reaches)


def _collinear_force(x: float, mu: float) -> float:
    return x - (1 - mu) * (x + mu) / abs(x + mu) ** 3 - mu * (x - 1 + mu) / abs(x - 1 + mu) ** 3


@pytest.mark.parametrize("mu", [1.65e-8, 4.7e-5, 0.01215058, 0.108])
def test_the_collinear_points_solve_the_collinear_equation_about_the_planet(mu):
    r1, r2, r3 = build.collinear_points(mu)
    for r in (r1, r2, r3):
        assert abs(_collinear_force(r - mu, mu)) < 1e-9
    assert r3 < 0 < r1 < 1 < r2
    hill = (mu / 3) ** (1 / 3)
    if mu < 1e-4:
        assert 1 - r1 == pytest.approx(hill, rel=0.05)
        assert r2 - 1 == pytest.approx(hill, rel=0.05)
        assert -r3 == pytest.approx(1 - 7 * mu / 12, rel=1e-6)


def test_the_libration_points_of_the_earth_and_the_moon_are_at_their_known_distances():
    r1, r2, r3 = build.collinear_points(0.01215058)
    assert (1 - r1, r2 - 1, r3) == pytest.approx((0.150934, 0.167833, -0.992912), abs=2e-6)


TURNING = {"pole_node": 0.4, "pole_tilt": 0.3, "node": 1.1, "node_rate": -0.002, "tilt": 0.05, "phase": 2.0, "phase_rate": 3.5}


def _turning_scene(t: np.ndarray):
    scene = ty.Scene()
    scene.frame("planet")
    mean = build.moon_frames(scene, "m", "planet", TURNING)
    channels = {
        "node": -(TURNING["node"] + TURNING["node_rate"] * t),
        "phase": -(TURNING["phase"] + TURNING["phase_rate"] * t),
        "t": t,
    }
    return scene._tree(), mean, Context({}, channels.get, len(t))


def test_a_position_in_the_turning_frame_of_a_moon_maps_back_through_the_frames_of_the_scene_as_build_reads_it():
    t = np.linspace(-9000.0, 22000.0, 50)
    y = np.random.default_rng(5).normal(size=(50, 3)) * 4e5
    tree, mean, context = _turning_scene(t)
    np.testing.assert_allclose(tree.transform(y, mean, "planet", context), build.out_of_frame(TURNING, t, y), rtol=1e-9, atol=1e-6)


@pytest.mark.parametrize("mu", [1.65e-8, 0.01215058, 0.108])
def test_the_fourth_and_fifth_points_lead_and_trail_the_moon_by_sixty_degrees_and_the_collinear_points_sit_on_its_line(mu):
    points = build.libration_points(mu)
    primary, secondary = np.array([-mu, 0.0, 0.0]), np.array([1 - mu, 0.0, 0.0])
    for point, sign in zip(points[3:], (1.0, -1.0), strict=True):
        np.testing.assert_allclose([np.linalg.norm(point - primary), np.linalg.norm(point - secondary)], [1.0, 1.0], atol=1e-12)
        assert sign * point[1] > 0
    np.testing.assert_allclose(points[:3, 0] + mu, build.collinear_points(mu), atol=1e-12)
    assert not points[:3, 1:].any()
    assert not points[:, 2].any()


@NEEDS_EPHEMERIS
def test_the_page_declares_the_full_view_one_view_per_planet_and_one_per_moon_and_fits_in_its_budget(tmp_path):
    jsonschema = pytest.importorskip("jsonschema")
    scene = build.solar_system_ephemeris(build.read_input(EPHEMERIS), "jupiter")
    doc = scene.to_document()
    jsonschema.Draft202012Validator(SCHEMA).validate(doc)
    assert sorted(doc["panels"]) == sorted(["full"] + [p.name for p in build.PLANETS] + [m.name for m in build.ALL_MOONS])
    assert doc["initial"]["panels"]["view"]["panel"] == "jupiter"
    assert all(doc["bodies"][name]["before"] == "hidden" for name, _, _ in build.SPACECRAFT)
    assert {f"{m.name}-view-l{k}" for m in build.MOONS for k in range(1, 6)} <= set(doc["bodies"])
    sizes = scene.write_html(tmp_path / "page.html")
    assert sizes["page"] < 45e6
    assert sum(v for k, v in sizes.items() if k.split("/")[0] in {m.name for m in build.MOONS}) < 12e6
    assert sum(v for k, v in sizes.items() if k.split("/")[0] in {m.name for m in build.INNER_MOONS}) < 14e6


@pytest.fixture(scope="module")
def solar_system_ephemeris():
    source = build.read_input(EPHEMERIS)
    scene = build.solar_system_ephemeris(source)
    return scene, scene._tree(), source


def _direction(tree, point_frame, frame, body, day, point=(0.0, 0.0, 0.0)):
    _, ctx = tree.track_context(body, np.array([day]))
    d = tree.transform(np.array([point]), point_frame, frame, ctx)[0]
    return d / np.linalg.norm(d)


@NEEDS_EPHEMERIS
@pytest.mark.parametrize(("planet", "degrees"), [("earth", 23.44), ("saturn", 26.73), ("uranus", 180 - 97.77), ("pluto", 119.6)])
def test_the_pole_of_a_planet_is_tilted_against_its_orbit_by_its_obliquity(solar_system_ephemeris, planet, degrees):
    _, tree, source = solar_system_ephemeris
    normal = np.cross(*build.state_at_j2000(source, planet))
    pole = _direction(tree, f"{planet}-fixed", planet, f"{planet}-globe", 0.0, (0.0, 0.0, 1.0))
    assert np.degrees(np.arccos(pole @ normal / np.linalg.norm(normal))) == pytest.approx(degrees, abs=0.2)


@NEEDS_EPHEMERIS
@pytest.mark.parametrize("planet", ["earth", "saturn", "uranus", "pluto"])
def test_the_pole_of_the_rings_and_orbits_is_the_pole_of_the_globe(solar_system_ephemeris, planet):
    _, tree, _ = solar_system_ephemeris
    (declared,) = [p for p in build.PLANETS if p.name == planet]
    globe = _direction(tree, f"{planet}-fixed", planet, f"{planet}-globe", 0.0, (0.0, 0.0, 1.0))
    assert np.abs(build.pole(declared.pole_deg) - globe).max() < 1e-12


@NEEDS_EPHEMERIS
def test_the_sun_is_over_the_meridian_of_greenwich_and_the_equator_at_noon_of_the_march_equinox_of_2015(solar_system_ephemeris):
    _, tree, _ = solar_system_ephemeris
    day = (build.J2000.replace(year=2015, month=3, day=20) - build.J2000).total_seconds() / 86400
    sun = _direction(tree, "ecliptic", "earth-fixed", "earth-globe", day)
    assert abs(np.degrees(np.arctan2(sun[1], sun[0]))) < 3.0
    assert abs(np.degrees(np.arcsin(sun[2]))) < 1.0


@NEEDS_EPHEMERIS
@pytest.mark.parametrize("day", [-9000.0, 0.0, 5673.0, 20000.0])
def test_each_moon_shows_its_prime_meridian_to_its_planet_and_pluto_shows_its_own_to_charon(solar_system_ephemeris, day):
    _, tree, _ = solar_system_ephemeris
    for moon in build.MOONS:
        planet = _direction(tree, moon.planet, f"{moon.name}-fixed", f"{moon.name}-globe", day)
        assert abs(np.degrees(np.arctan2(planet[1], planet[0]))) < 8.0, moon.name
    charon = _direction(tree, "charon-fixed", "pluto-fixed", "pluto-globe", day)
    assert abs(np.degrees(np.arctan2(charon[1], charon[0]))) < 8.0


@NEEDS_EPHEMERIS
def test_every_inner_moon_faces_its_planet_through_all_years_but_the_four_of_pluto_that_were_seen_to_spin_faster(solar_system_ephemeris):
    _, tree, source = solar_system_ephemeris
    for moon in build.INNER_MOONS:
        meta = source.meta["bodies"][moon.name]
        days = np.linspace(build.START_DAY, min(build.STOP_DAY, meta["last"]), 200)
        _, ctx = tree.track_context(f"{moon.name}-globe", days)
        planet = tree.transform(np.zeros((len(days), 3)), moon.planet, f"{moon.name}-fixed", ctx)
        angle = np.exp(1j * np.arctan2(planet[:, 1], planet[:, 0]))
        if moon.planet == "pluto":
            assert abs(angle.mean()) < 0.2, moon.name
            continue
        swing = np.degrees(np.abs(np.angle(angle))).max()
        assert swing < (15.0 if moon.name == "hyperion" else 5.0), moon.name


@NEEDS_EPHEMERIS
def test_the_spin_of_a_moon_is_marked_as_assumed_exactly_where_none_is_published(solar_system_ephemeris):
    panels = solar_system_ephemeris[0].to_document()["panels"]
    marks = {name: [layer for layer in panel["layers"] if layer.get("text") == build.ASSUMED_SPIN] for name, panel in panels.items()}
    assumed = {name for name, layers in marks.items() if layers}
    assert {name for name in assumed if "opacity" in marks[name][0]} == assumed & UNTIL_2050
    assert assumed == {
        *("s-2009-s-2", "daphnis", "aegaeon", "methone", "anthe", "pallene", "polydeuces", "hyperion"),
        *("s-2025-u-1", "cupid", "perdita", "mab", "hippocamp"),
    }


UNTIL_2050 = {
    *("s-2009-s-2", "pan", "daphnis", "atlas", "prometheus", "pandora", "epimetheus", "janus", "aegaeon", "anthe", "pallene"),
}


@NEEDS_EPHEMERIS
def test_eleven_moons_of_saturn_end_with_2049_and_are_hidden_with_their_paths_and_points_from_then_on(solar_system_ephemeris):
    scene, _, source = solar_system_ephemeris
    doc = scene.to_document()
    new_year = (datetime(2050, 1, 1) - build.J2000) / timedelta(days=1)
    for moon in build.ALL_MOONS:
        early = moon.name in UNTIL_2050
        assert build.ends_early(source, moon) == early
        assert (doc["bodies"][f"{moon.name}-globe"].get("after") == "hidden") == early
        assert "after" not in doc["bodies"][moon.name]
        drawn = {layer.get("body") for pid in (moon.name, moon.planet) for layer in doc["panels"][pid]["layers"]}
        assert (f"{moon.name}-path" in drawn, moon.name in drawn) == (early, not early)
        if early:
            assert -1.0 < source.meta["bodies"][moon.name]["last"] - new_year < 2.0
            hidden = [f"{moon.name}-path", *(b for b in doc["bodies"] if b.startswith(f"{moon.name}-view-l"))]
            assert all(doc["bodies"][b]["after"] == "hidden" for b in hidden)


@NEEDS_EPHEMERIS
def test_the_six_largest_moons_of_a_planet_are_round_buttons_and_the_others_are_listed_all_in_the_order_of_their_distance(
    solar_system_ephemeris,
):
    doc = solar_system_ephemeris[0].to_document()
    (views,) = [c for c in doc["controls"] if c["kind"] == "views"]
    found = {v["panel"]: v.get("views", []) for v in views["views"]}
    assert [w["panel"] for w in found["saturn"] if not w.get("listed")] == ["enceladus", "tethys", "dione", "rhea", "titan", "iapetus"]
    dots = {layer["body"]: layer["size"] for p in doc["panels"].values() for layer in p["layers"] if layer.get("true_size")}
    for w in (w for inner in found.values() for w in inner):
        assert dots[w["body"]] == (build.LISTED_MOON_SIZE if w.get("listed") else build.MOON_SIZE)
    assert {p: sum(1 for w in inner if w.get("listed")) for p, inner in found.items() if inner} == {
        "earth": 0,
        "mars": 0,
        "jupiter": 2,
        "saturn": 18,
        "uranus": 13,
        "neptune": 2,
        "pluto": 0,
    }
    assert {w["panel"] for inner in found.values() for w in inner if w.get("note") == "until 2050"} == UNTIL_2050
    source = solar_system_ephemeris[2]
    for inner in found.values():
        distances = [np.median(np.linalg.norm(source.array(f"{w['panel']}/positions"), axis=1)) for w in inner]
        assert distances == sorted(distances)


@NEEDS_EPHEMERIS
def test_the_views_control_starts_at_the_sun_and_shows_the_planets_in_order_each_with_its_moons_as_inner_views(solar_system_ephemeris):
    doc = solar_system_ephemeris[0].to_document()
    (views,) = [c for c in doc["controls"] if c["kind"] == "views"]
    assert [(v["panel"], v["body"]) for v in views["views"]] == [("full", "sun")] + [(p.name, p.name) for p in build.PLANETS]
    for view in views["views"]:
        moons = [m.name for m in build.ALL_MOONS if m.planet == view["panel"]]
        assert sorted((w["panel"], w["body"]) for w in view.get("views", [])) == sorted((m, f"{m}-globe") for m in moons)
    assert doc["initial"]["panels"]["view"]["panel"] == "full"


@NEEDS_EPHEMERIS
def test_the_list_of_a_planet_with_small_moons_ends_with_a_switch_that_is_off_at_first_and_widens_the_view_to_all_of_them(
    solar_system_ephemeris,
):
    doc = solar_system_ephemeris[0].to_document()
    source = solar_system_ephemeris[2]
    (views,) = [c for c in doc["controls"] if c["kind"] == "views"]
    switches = {v["panel"]: v["list_toggle"] for v in views["views"] if "list_toggle" in v}
    assert switches == {p: {"input": f"small-moons-of-{p}", "label": f"{n} small moons"} for p, n in SMALL_MOONS.items()}
    for planet, switch in switches.items():
        assert doc["inputs"][switch["input"]] == {"kind": "toggle", "default": False, "scope": "shared"}
        sets = {name: s for name, s in doc["trajectory_sets"].items() if name.startswith(f"{planet}-small-")}
        assert sum(s["trajectories"] for s in sets.values()) == len({x for s in sets.values() for x in s["labels"]}) == SMALL_MOONS[planet]
        camera = doc["panels"][planet]["camera"]
        assert camera["wide"]["input"] == switch["input"]
        farthest = max(np.linalg.norm(source.array(f"{name}/positions"), axis=-1).max() for name in sets)
        assert 2 * farthest < camera["wide"]["width"] < 8 * farthest
        assert camera["wide"]["width"] > 10 * camera["keyframes"][0]["width"]


def _hidden_by(doc) -> dict[str, list[tuple[str, str, Any]]]:
    found: dict[str, list[tuple[str, str, Any]]] = {}
    for pid, panel in doc["panels"].items():
        for layer in panel["layers"]:
            if "visible" in layer:
                what = layer["body"] if layer["kind"] == "body" else layer["sets"]["set"]
                found.setdefault(layer["visible"]["input"], []).append((pid, what, layer.get("members")))
    return found


def _far_globe(name: str) -> str:
    return "saturn-far" if name == "saturn" else f"{name}-globe"


def _far_planet(panel: str, name: str) -> list[tuple[str, str, Any]]:
    return [(panel, name, {"index": 0}), (panel, _far_globe(name), None)]


def _every_view(doc) -> list[dict[str, Any]]:
    (views,) = [c for c in doc["controls"] if c["kind"] == "views"]
    return [*views["views"], *(w for v in views["views"] for w in v.get("views", []))]


def _buttons_shown(doc, panel: str) -> list[dict[str, Any]]:
    (views,) = [c for c in doc["controls"] if c["kind"] == "views"]
    owner = next((v for v in views["views"] if v["panel"] == panel or panel in {w["panel"] for w in v.get("views", [])}), None)
    return [*views["views"], *(owner or {}).get("views", [])]


def _named(value: Any) -> set[str]:
    if isinstance(value, list):
        return set().union(*(_named(x) for x in value))
    if isinstance(value, dict):
        return set().union(*({x} if k == "input" and isinstance(x, str) else _named(x) for k, x in value.items()))
    return set()


@NEEDS_EPHEMERIS
def test_in_every_view_the_button_of_a_body_is_lit_exactly_while_the_body_is_drawn(solar_system_ephemeris):
    doc = solar_system_ephemeris[0].to_document()
    wrong = []
    for view in _every_view(doc):
        panel = doc["panels"][view["panel"]]
        read = _named(panel)
        for button in _buttons_shown(doc, view["panel"]):
            bodies = {button["body"], f"{button['body']}-globe", _far_globe(button["body"])}
            drawing = [layer for layer in panel["layers"] if layer.get("body") in bodies]
            always = [layer for layer in drawing if "visible" not in layer]
            toggled = [layer for layer in drawing if layer.get("visible") == {"input": button["toggle"]}]
            if button["toggle"] in read and (always or not toggled):
                wrong.append(f"{view['panel']}: {button['body']} reads {button['toggle']} but is displayed always or never by it")
            if button["toggle"] not in read and not always:
                wrong.append(f"{view['panel']}: {button['body']} is lit but not displayed")
    assert wrong == []


@NEEDS_EPHEMERIS
def test_a_planet_view_starts_with_the_other_planets_off_and_a_moon_view_with_the_other_planets_and_the_sibling_moons_off(
    solar_system_ephemeris,
):
    doc = solar_system_ephemeris[0].to_document()
    (views,) = [c for c in doc["controls"] if c["kind"] == "views"]
    home, *planets = views["views"]
    assert "off" not in home
    for planet in planets:
        others = [f"show-{p.name}" for p in build.PLANETS if p.name != planet["panel"]]
        assert planet["off"] == others
        for inner in planet.get("views", []):
            siblings = [f"show-{w['panel']}" for w in planet["views"] if w != inner]
            assert inner["off"] == others + siblings


@NEEDS_EPHEMERIS
def test_every_view_names_a_shared_toggle_that_is_true_at_first_except_for_a_moon_without_a_map_and_hides_its_body_where_it_is_not_the_view(
    solar_system_ephemeris,
):
    doc = solar_system_ephemeris[0].to_document()
    (views,) = [c for c in doc["controls"] if c["kind"] == "views"]
    every = [*views["views"], *(w for v in views["views"] for w in v.get("views", []))]
    named = {v["panel"]: v["toggle"] for v in every}
    assert set(named) == set(doc["panels"])
    assert {name: doc["inputs"][t] for name, t in named.items()} == {
        name: {"kind": "toggle", "default": name not in _moons_without_a_map(), "scope": "shared"} for name in named
    }
    expected: dict[str, list[tuple[str, str, Any]]] = {named["full"]: [(pid, "sun", None) for pid in doc["panels"]]}
    for k, planet in enumerate(build.PLANETS):
        bodies = [("full", id, None) for id in (planet.name, _far_globe(planet.name))]
        expected[named[planet.name]] = [("full", "orbits", {"index": k}), *bodies]
        for other in build.PLANETS:
            if other != planet:
                expected[named[planet.name]] += _far_planet(other.name, planet.name)
        for moon in build.ALL_MOONS:
            drawn = [(moon.name, f"{planet.name}-globe", None)] if moon.planet == planet.name else _far_planet(moon.name, planet.name)
            expected[named[planet.name]] += drawn
    for moon in build.ALL_MOONS:
        siblings = [(m.name, f"{moon.name}-globe", None) for m in build.ALL_MOONS if m.planet == moon.planet and m != moon]
        path = f"{moon.name}-path" if moon.name in UNTIL_2050 else moon.name
        expected[named[moon.name]] = [(moon.planet, path, None), (moon.planet, f"{moon.name}-globe", None), *siblings]
    expected |= _small_body_layers(solar_system_ephemeris[2])
    expected["show-libration-points"] = [
        (panel, what, members)
        for moon in build.ALL_MOONS
        if moon.gm is not None
        for panel, prefix in ((moon.planet, moon.name), (moon.name, f"{moon.name}-view"))
        for what, members in [
            (f"{moon.name}-points", "all"),
            *((b, None) for b in (f"{prefix}-l{k}" for k in range(1, 6)) if b in doc["bodies"]),
        ]
    ]
    for planet in SMALL_MOONS:
        sets = [name for name in doc["trajectory_sets"] if name.startswith(f"{planet}-small-")]
        panels = [planet, *(m.name for m in build.ALL_MOONS if m.planet == planet)]
        expected[f"small-moons-of-{planet}"] = [(panel, name, "all") for panel in panels for name in sets]
    found = _hidden_by(doc)
    assert {t: sorted(found.get(t, []), key=str) for t in expected} == {t: sorted(v, key=str) for t, v in expected.items()}
    assert set(found) == set(expected)


def _small_body_layers(source) -> dict[str, list[tuple[str, str, Any]]]:
    flybys = [flyby for name, _, _ in build.SPACECRAFT for flyby in source.meta["bodies"][name]["flybys"]]
    passages = [(f["planet"], f"{f['planet']}-passages", "all") for f in {f["planet"]: f for f in flybys}.values()]
    probes = [("full", name, None) for name, _, _ in build.SPACECRAFT] + [(f["planet"], f["passage"], None) for f in flybys]
    orbit = {name: ("full", "orbits", {"index": len(build.PLANETS) + k}) for k, (name, _, _, _) in enumerate(build.SMALL_BODIES)}
    return {
        "show-spacecraft": [("full", "spacecraft", "all"), *passages, *probes],
        "show-halley": [orbit["halley"], ("full", "halley", None)],
        "show-ceres": [orbit["ceres"], ("full", "ceres", None)],
    }


def _drawing(layer: dict[str, Any]) -> tuple[str, Any]:
    return (layer["body"], None) if layer["kind"] == "body" else (layer["sets"]["set"], layer.get("members"))


@NEEDS_EPHEMERIS
def test_the_legend_shows_the_spacecraft_halley_and_ceres_hidden_at_first_with_their_trails_and_orbits_in_the_full_and_flyby_views(
    solar_system_ephemeris,
):
    doc = solar_system_ephemeris[0].to_document()
    (legend,) = [o for o in doc["overlays"] if o["kind"] == "legend"]
    entries = {e["label"]: e["toggle"] for e in legend["entries"]}
    assert [entries.get(label) for label in ("Spacecraft", "Halley", "Ceres")] == ["show-spacecraft", "show-halley", "show-ceres"]
    for toggle, drawn in _small_body_layers(solar_system_ephemeris[2]).items():
        assert doc["inputs"][toggle] == {"kind": "toggle", "default": False, "scope": "shared"}
        panels = {panel for panel, _, _ in drawn}
        assert "full" in panels
        assert toggle != "show-spacecraft" or panels > {"full"}
        for panel in panels:
            gone = [_drawing(layer) for layer in doc["panels"][panel]["layers"] if layer.get("visible") == {"input": toggle}]
            assert sorted(gone, key=str) == sorted([(what, members) for p, what, members in drawn if p == panel], key=str), (toggle, panel)
            left = [
                _drawing(layer)
                for layer in doc["panels"][panel]["layers"]
                if layer["kind"] in {"body", "trajectories"} and layer.get("visible") != {"input": toggle}
            ]
            assert [d for d in left if d in gone] == [], (toggle, panel)


@NEEDS_EPHEMERIS
def test_the_full_view_draws_the_orbit_of_each_planet_ceres_and_halley_once(solar_system_ephemeris):
    doc = solar_system_ephemeris[0].to_document()
    layers = doc["panels"]["full"]["layers"]
    orbits = [layer["members"] for layer in layers if layer["kind"] == "trajectories" and layer["sets"]["set"] == "orbits"]
    assert sorted(m["index"] for m in orbits) == list(range(len(build.PLANETS) + len(build.SMALL_BODIES)))


@NEEDS_EPHEMERIS
@pytest.mark.parametrize("moon", build.ALL_MOONS, ids=[m.name for m in build.ALL_MOONS])
def test_a_moon_view_is_centered_on_the_moon_and_draws_its_globe_its_planet_and_the_sun_at_true_size(solar_system_ephemeris, moon):
    scene, tree, _ = solar_system_ephemeris
    doc = scene.to_document()
    panel = doc["panels"][moon.name]
    assert panel["label"] == moon.label
    assert doc["bodies"][f"{moon.name}-globe"]["label"] == moon.label
    spheres = [layer["body"] for layer in panel["layers"] if layer["kind"] == "body" and layer.get("true_size")]
    siblings = [f"{m.name}-globe" for m in build.ALL_MOONS if m.planet == moon.planet and m != moon]
    assert sorted(spheres) == sorted([f"{moon.name}-globe", f"{moon.planet}-globe", "sun", *siblings])
    dots = [layer["body"] for layer in panel["layers"] if layer["kind"] == "body" and doc["bodies"][layer["body"]].get("radius")]
    assert sorted(set(dots) - set(spheres)) == sorted(_far_globe(p.name) for p in build.PLANETS if p.name != moon.planet)
    day = 1000.0
    _, ctx = tree.track_context(moon.planet, np.array([day]))
    moon_at = tree.transform(np.zeros((1, 3)), f"{moon.name}-center", panel["frame"], ctx)[0]
    planet_at = tree.transform(np.zeros((1, 3)), moon.planet, panel["frame"], ctx)[0]
    assert np.linalg.norm(moon_at) < 1e-6 * np.linalg.norm(planet_at)


@NEEDS_EPHEMERIS
@pytest.mark.parametrize("moon", build.ALL_MOONS, ids=[m.name for m in build.ALL_MOONS])
def test_the_globe_of_a_moon_takes_a_third_of_the_height_of_a_panel_of_the_widest_aspect_and_turns_once_in_twelve_seconds(
    solar_system_ephemeris, moon
):
    panel = solar_system_ephemeris[0].to_document()["panels"][moon.name]
    (keyframe,) = panel["camera"]["keyframes"]
    assert 2 * moon.radius_km / (keyframe["width"] / build.MOON_VIEW_ASPECT) == pytest.approx(1 / 3)
    assert _seconds(_moon_day(solar_system_ephemeris[2], moon), panel["speed"]) == pytest.approx(12.0)


def _moon_view_points(doc, moon) -> list[dict[str, Any]]:
    layers = doc["panels"][moon.name]["layers"]
    return [doc["bodies"][layer["body"]] | {"layer": layer} for layer in layers if layer["kind"] == "body" and "-l" in layer["body"]]


@NEEDS_EPHEMERIS
@pytest.mark.parametrize("moon", build.ALL_MOONS, ids=[m.name for m in build.ALL_MOONS])
def test_a_moon_view_draws_the_five_libration_points_of_its_own_planet_and_moon_with_their_labels_and_no_others(
    solar_system_ephemeris, moon
):
    doc = solar_system_ephemeris[0].to_document()
    points = _moon_view_points(doc, moon)
    if moon.gm is None:
        assert points == []
        return
    if moon not in build.MOONS:
        points = [p | {"frame": doc["trajectory_sets"][p.pop("trajectory")["set"]]["frame"]} for p in points]
    assert [p["frame"] for p in points] == [f"pair-{moon.name}"] * 5
    assert [p["label"] for p in points] == list(build.L_LABELS.values())
    assert all("trajectory" not in p for p in points)
    assert all(p["layer"]["size"] == build.L_POINT_SIZE and p["layer"]["visible"] == {"input": "show-libration-points"} for p in points)
    assert {p["layer"]["beside"] for p in points} == {f"{moon.name}-globe"}


@NEEDS_EPHEMERIS
def test_the_libration_points_of_every_moon_are_the_crosses_of_the_other_pages_at_the_places_of_their_labels(solar_system_ephemeris):
    scene, tree, _source = solar_system_ephemeris
    doc = scene.to_document()
    for moon in build.ALL_MOONS:
        id = f"{moon.name}-points"
        for panel, prefix in ((moon.planet, f"{moon.name}-l"), (moon.name, f"{moon.name}-view-l")):
            layers = doc["panels"][panel]["layers"]
            crosses = [layer for layer in layers if layer["kind"] == "trajectories" and layer["sets"] == {"set": id}]
            discs = [layer for layer in layers if layer["kind"] == "body" and layer["body"].startswith(prefix)]
            if moon.gm is None:
                assert crosses == discs == []
                continue
            (cross,) = crosses
            assert cross["head"] == {**ty.LIBRATION_MARKER, "size": build.L_POINT_SIZE, "color": "gray"}
            assert (cross["members"], cross["line"], cross["read_from"], cross["after"]) == ("all", False, "reference", "hidden")
            assert all(disc["opacity"] == 0.0 and doc["bodies"][disc["body"]]["label"] for disc in discs)
            assert panel == moon.planet or len(discs) == 5
            assert [layer["visible"] for layer in (cross, *discs)] == [{"input": "show-libration-points"}] * (1 + len(discs))
            assert [layer["beside"] for layer in (cross, *discs)] == [f"{moon.name}-globe"] * (1 + len(discs))
            frame = f"pair-{moon.name}"
            assert doc["trajectory_sets"][id]["frame"] == frame
            context = Context({}, {"t": np.array([0.0])}.get, 1)
            places = np.vstack([tree.body_position(f"{moon.name}-view-l{k}", frame, context) for k in range(1, 6)])
            positions = np.asarray(scene._sets[id].positions).reshape(5, 2, 3)
            np.testing.assert_allclose(positions, np.repeat(places[:, None], 2, axis=1), rtol=0, atol=1e-12)


@NEEDS_EPHEMERIS
@pytest.mark.parametrize("moon", build.ALL_MOONS, ids=[m.name for m in build.ALL_MOONS])
def test_the_z_axis_of_a_moon_view_is_the_normal_of_the_orbit_of_the_moon_about_its_planet_at_j2000(solar_system_ephemeris, moon):
    _, tree, source = solar_system_ephemeris
    r, v = build.state_at_j2000(source, moon.name)
    _, ctx = tree.track_context(moon.planet, np.array([0.0]))
    origin, tip = (tree.transform(np.array([p]), f"{moon.name}-view", moon.planet, ctx)[0] for p in ((0.0, 0.0, 0.0), (0.0, 0.0, 1.0)))
    assert _angle_deg(tip - origin, np.cross(r, v)) < 1e-5


@NEEDS_EPHEMERIS
@pytest.mark.parametrize("moon", build.ALL_MOONS, ids=[m.name for m in build.ALL_MOONS])
def test_every_moon_view_draws_one_grid_under_its_other_layers(solar_system_ephemeris, moon):
    layers = solar_system_ephemeris[0].to_document()["panels"][moon.name]["layers"]
    grid = {"kind": "grid", "opacity": build.GRID_OPACITY}
    assert [layer for layer in layers if layer["kind"] == "grid"] == [grid]
    assert layers[0] == grid


@NEEDS_EPHEMERIS
def test_every_view_draws_the_bright_stars_in_the_axes_of_the_ecliptic_once_and_without_a_toggle(solar_system_ephemeris):
    scene = solar_system_ephemeris[0]
    panels = scene.to_document()["panels"]
    stars = {"kind": "stars", "array": build.STARS, "frame": "ecliptic"}
    assert {pid: [layer for layer in panel["layers"] if layer["kind"] == "stars"] for pid, panel in panels.items()} == {
        pid: [stars] for pid in panels
    }
    np.testing.assert_array_equal(scene._arrays[build.STARS][0], ty.bright_stars("ecliptic"))


@NEEDS_EPHEMERIS
def test_the_sun_is_drawn_true_to_size_once_in_every_view(solar_system_ephemeris):
    doc = solar_system_ephemeris[0].to_document()
    suns = {pid: [layer for layer in p["layers"] if layer["kind"] == "body" and layer["body"] == "sun"] for pid, p in doc["panels"].items()}
    assert set(suns) == {"full", *(p.name for p in build.PLANETS), *(m.name for m in build.ALL_MOONS)}
    drawn = {"kind": "body", "body": "sun", "size": build.SUN_SIZE, "true_size": True, "visible": {"input": "show-sun"}}
    assert all(layers == [drawn] for layers in suns.values())


@NEEDS_EPHEMERIS
def test_the_sun_the_planets_ceres_and_the_moons_with_a_view_have_a_radius_and_no_other_body_has_one(solar_system_ephemeris):
    doc = solar_system_ephemeris[0].to_document()
    moons = {f"{m.name}-globe" for m in build.ALL_MOONS}
    assert len(moons) == 67
    planets = {f"{p.name}-globe" for p in build.PLANETS}
    assert {id for id, body in doc["bodies"].items() if "radius" in body} == {"sun", "ceres", "saturn-far"} | planets | moons


@NEEDS_EPHEMERIS
def test_a_body_that_only_has_a_trail_beside_a_globe_is_displayed_without_a_dot(solar_system_ephemeris):
    doc = solar_system_ephemeris[0].to_document()
    globes = {id.removesuffix("-globe") for id in doc["bodies"] if id.endswith("-globe")}
    trails = [
        layer
        for panel in doc["panels"].values()
        for layer in panel["layers"]
        if layer["kind"] == "body" and layer["body"].removesuffix("-path") in globes
    ]
    assert len(trails) == 2 * len(build.ALL_MOONS) + len(build.PLANETS)
    assert all("trail" in layer and layer["size"] < 1 for layer in trails)


@NEEDS_EPHEMERIS
def test_a_planet_in_the_view_of_the_sun_is_the_globe_of_its_own_view_at_its_place_about_the_sun_and_saturn_has_its_rings(
    solar_system_ephemeris,
):
    scene, tree, source = solar_system_ephemeris
    doc = scene.to_document()
    displayed = {layer["body"] for layer in doc["panels"]["full"]["layers"] if layer["kind"] == "body"}
    for planet in build.PLANETS:
        id = _far_globe(planet.name)
        assert id in displayed
        far, near = doc["bodies"][id], doc["bodies"][f"{planet.name}-globe"]
        assert {**far, "label": None} == {**near, "label": None}
        assert far["label"] == planet.label
        assert ("rings" in far) == (planet.name == "saturn")
        if planet.name == "pluto":
            continue
        meta = source.meta["bodies"][planet.name]
        samples = np.linspace(4, len(source.array(f"{planet.name}/positions")) - 5, 5).astype(int)
        _, ctx = tree.track_context(id, meta["start"] + meta["step"] * samples)
        at = tree.transform(np.zeros((5, 3)), far["frame"], "ecliptic-km", ctx)
        off = np.linalg.norm(at - source.array(f"{planet.name}/positions")[samples], axis=1)
        assert off.max() < planet.radius_km / 100, planet.name


def _moon_day(source, moon) -> float:
    return build.planet_day(moon) if moon in build.MOONS else 360.0 / abs(build.spin_of(source, moon)["meridian_deg"][1])


def _seconds(days: float, speed: float) -> float:
    return days * build.SECONDS_PER_YEAR / build.DAYS_PER_YEAR / speed


@pytest.mark.parametrize(
    ("planet", "innermost_period", "turn", "revolution"),
    [("earth", 27.32, 1.0, 27.4), ("jupiter", 1.769, 1.0, 4.3), ("uranus", 8.706, 1.0, 12.1), ("mars", 0.3189, 12.9, 4.0)],
)
def test_a_planet_view_turns_the_globe_in_a_second_at_most_and_the_innermost_moon_in_four_seconds_at_most(
    planet, innermost_period, turn, revolution
):
    found = next(p for p in build.PLANETS if p.name == planet)
    speed = build.view_speed(build.planet_day(found), innermost_period)
    assert _seconds(build.planet_day(found), speed) == pytest.approx(turn, abs=0.1)
    assert _seconds(innermost_period, speed) == pytest.approx(revolution, abs=0.1)


def test_mercury_and_venus_turn_once_in_twelve_seconds():
    for planet in build.PLANETS[:2]:
        assert _seconds(build.planet_day(planet), build.view_speed(build.planet_day(planet), None)) == pytest.approx(12.0)


def test_the_pole_of_triton_is_held_at_its_iau_pole_of_2017_and_stays_within_ten_degrees_of_it():
    triton = next(m for m in build.MOONS if m.name == "triton")
    alpha, delta, _ = build.iau_rotation(triton, np.array(6209.0))
    assert build.held_rotation(triton)[0] == pytest.approx((float(alpha), float(delta)), abs=1e-3)
    assert build.pole_error_deg(triton) < 10.0


def test_mars_turns_about_its_iau_pole_with_the_term_of_71000_years_and_not_about_the_constant_term_alone():
    mars = next(p for p in build.PLANETS if p.name == "mars")
    pole, (w0, rate) = build.held_rotation(mars)
    assert pole == pytest.approx((317.68143, 52.88650), abs=1e-3)
    assert w0 == pytest.approx(176.630, abs=5e-3)
    assert rate == pytest.approx(350.89198226, abs=1e-6)


@NEEDS_EPHEMERIS
def test_the_steps_are_the_launches_the_flybys_and_the_perihelia_of_halley_in_order(solar_system_ephemeris):
    scene, _, source = solar_system_ephemeris
    document = scene.to_document()
    steps = document["steps"]
    flybys = sum(len(source.meta["bodies"][name]["flybys"]) for name, _, _ in build.SPACECRAFT)
    assert len(steps) == len(build.SPACECRAFT) + flybys + 2
    assert [s["at"] for s in steps] == sorted(s["at"] for s in steps)
    labels = [s["label"] for s in steps]
    assert "Voyager 2 at Neptune, 1989-08-25" in labels
    assert "Halley at perihelion, 1986-02-09" in labels
    assert "Halley at perihelion, 2061-07-28" in labels
    bodies = [layer for panel in document["panels"].values() for layer in panel["layers"] if layer["kind"] == "body"]
    entries = [next(layer["visible"]["input"] for layer in bodies if s["id"].startswith(f"{layer['body']}-")) for s in steps]
    assert entries == ["show-halley" if label.startswith("Halley") else "show-spacecraft" for label in labels]


@NEEDS_EPHEMERIS
def test_each_spacecraft_is_shown_at_its_launch_step(solar_system_ephemeris, tmp_path):
    scene = solar_system_ephemeris[0]
    scene.write(tmp_path / "scene.tys", tmp_path / "data.tyd")
    doc = json.loads((tmp_path / "scene.tys").read_text())
    data = ty.Container.read(tmp_path / "data.tyd")
    craft = doc["trajectory_sets"]["spacecraft"]
    first = data.array(craft["channels"]["t"]["array"]).astype(np.float64)[data.array(craft["offsets"])[:-1]]
    (start, stop), seconds = doc["clock"]["range"], doc["clock"]["seconds"]
    at = {s["id"]: start + s["at"] / seconds * (stop - start) for s in doc["steps"]}
    for member, (name, _, _) in enumerate(build.SPACECRAFT):
        assert at[f"{name}-launch"] >= first[member], name


@NEEDS_EPHEMERIS
def test_pluto_is_drawn_at_its_center_the_barycenter_of_its_system_less_the_share_of_charon_within_its_target(
    solar_system_ephemeris, tmp_path
):
    scene, _, source = solar_system_ephemeris
    scene.write(tmp_path / "scene.tys", tmp_path / "data.tyd")
    doc = json.loads((tmp_path / "scene.tys").read_text())
    data = ty.Container.read(tmp_path / "data.tyd")
    pluto = doc["trajectory_sets"]["pluto"]
    y = data.array(pluto["positions"]).astype(np.float64)
    start, step = pluto["channels"]["t"]["start"], pluto["channels"]["t"]["step"]
    at = np.random.default_rng(11).uniform(build.START_DAY, build.STOP_DAY, 4000)
    x = (at - start) / step
    k = np.clip(np.floor(x).astype(np.int64), 3, len(y) - 5)
    drawn = np.einsum("nj,njc->nc", build.lagrange_weights(x - k), y[k[:, None] + build.WINDOW[None, :]])
    charon = next(m for m in build.MOONS if m.name == "charon")
    share = charon.gm / (build.PLANETS[-1].gm + charon.gm)
    barycenter = build.positions_at(source, "pluto", at)
    center = barycenter - share * build.positions_at(source, "charon", at)
    assert np.linalg.norm(drawn - center, axis=1).max() <= source.meta["bodies"]["pluto"]["target_km"]
    assert np.median(np.linalg.norm(drawn - barycenter, axis=1)) > 1500.0


@NEEDS_EPHEMERIS
def test_the_orbit_of_charon_in_the_pluto_view_is_centered_on_the_globe_of_pluto_within_a_pixel(solar_system_ephemeris):
    scene, _, source = solar_system_ephemeris
    doc = scene.to_document()
    frames = doc["frames"]
    assert frames["pluto"]["origin"] == {"body": "pluto"}
    assert frames["charon-pole-node"]["parent"] == "pluto"
    assert frames["pluto-fixed_node"]["parent"] == "pluto"
    km_per_px = doc["panels"]["pluto"]["camera"]["keyframes"][0]["width"] / 1280.0
    period = build.sidereal_period(source.meta["bodies"]["charon"]["frame"])
    for first in (build.START_DAY, 5000.0, build.STOP_DAY - period):
        orbit = build.positions_at(source, "charon", np.linspace(first, first + period, 721)[:-1])
        assert np.linalg.norm(orbit.mean(axis=0)) <= km_per_px


@NEEDS_EPHEMERIS
@pytest.mark.parametrize("planet", [p.name for p in build.PLANETS] + [m.name for m in build.ALL_MOONS])
def test_the_camera_of_a_planet_view_has_the_sun_behind_it_at_the_phase_angle_on_the_first_date(solar_system_ephemeris, planet):
    scene, tree, _ = solar_system_ephemeris
    keyframe = scene.to_document()["panels"][planet]["camera"]["keyframes"][0]
    camera = build.camera_direction(keyframe["azimuth"], keyframe["elevation"])
    view = next((m for m in build.ALL_MOONS if m.name == planet), None)
    body = planet if view is None else view.planet
    sun = _direction(tree, "ecliptic", f"{planet}-view", body, build.START_DAY)
    assert np.degrees(np.arccos(camera @ sun)) == pytest.approx(build.PHASE_ANGLE_DEG, abs=2.0)
    assert abs(keyframe["elevation"]) == build.PLANET_VIEW_ELEVATION


def _plane_of_moons(tree, source, planet) -> np.ndarray:
    moons = [m for m in build.MOONS if m.planet == planet.name]
    if planet.rings or not moons:
        return _direction(tree, f"{planet.name}-fixed", f"{planet.name}-view", f"{planet.name}-globe", build.START_DAY, (0.0, 0.0, 1.0))
    normal = source.meta["bodies"][moons[-1].name]["normal"]
    return _direction(tree, planet.name, f"{planet.name}-view", planet.name, build.START_DAY, normal)


@NEEDS_EPHEMERIS
@pytest.mark.parametrize("planet", build.PLANETS, ids=[p.name for p in build.PLANETS])
def test_the_camera_of_a_planet_view_sees_the_plane_of_its_moons_at_least_15_degrees_open_and_stays_north_where_it_can(
    solar_system_ephemeris, planet
):
    scene, tree, source = solar_system_ephemeris
    keyframe = scene.to_document()["panels"][planet.name]["camera"]["keyframes"][0]
    camera = build.camera_direction(keyframe["azimuth"], keyframe["elevation"])
    opening = np.degrees(np.arcsin(abs(camera @ _plane_of_moons(tree, source, planet))))
    assert build.MIN_PLANE_OPENING_DEG == 15.0
    assert opening >= build.MIN_PLANE_OPENING_DEG
    assert (keyframe["elevation"] > 0) == (planet.name not in ("saturn", "neptune"))


@NEEDS_EPHEMERIS
def test_the_saturn_view_sees_the_lit_face_of_the_rings_on_the_first_date(solar_system_ephemeris):
    scene, tree, source = solar_system_ephemeris
    keyframe = scene.to_document()["panels"]["saturn"]["camera"]["keyframes"][0]
    camera = build.camera_direction(keyframe["azimuth"], keyframe["elevation"])
    saturn = next(p for p in build.PLANETS if p.name == "saturn")
    rings = _plane_of_moons(tree, source, saturn)
    sun = _direction(tree, "ecliptic", "saturn-view", "saturn", build.START_DAY)
    assert np.sign(camera @ rings) == np.sign(sun @ rings)
    assert np.degrees(np.arcsin(abs(camera @ rings))) > 45.0


def _date(doc, value: float) -> str:
    (readout,) = doc["readouts"]
    (part,) = [p for p in readout["parts"] if isinstance(p, dict) and "date" in p]
    epoch = datetime.fromisoformat(part["date"]["epoch"])
    return (epoch + timedelta(days=value)).strftime("%Y-%m-%d %H:%M")


@NEEDS_EPHEMERIS
def test_the_sun_lights_the_scene_and_the_date_reads_1972_at_the_first_image_and_the_perihelion_of_halley_at_its_step(
    solar_system_ephemeris,
):
    doc = solar_system_ephemeris[0].to_document()
    assert doc["light"] == "sun"
    assert doc["readouts"][0]["place"] == "panel"
    clock = doc["clock"]
    (start, stop), seconds = clock["range"], clock["seconds"]
    assert _date(doc, start) == "1972-01-01 00:00"
    (step,) = [s for s in doc["steps"] if s["id"] == "halley-1986"]
    assert _date(doc, start + step["at"] / seconds * (stop - start)).startswith("1986-02-09")


def _l_labels(doc, planet: str) -> list[str]:
    ids = [f"{m.name}-l{k}" for m in build.ALL_MOONS if m.planet == planet for k in range(1, 6)]
    return sorted(doc["bodies"][id]["label"] for id in ids if id in doc["bodies"])


@NEEDS_EPHEMERIS
def test_the_collinear_l1_and_l2_are_labeled_where_they_stand_apart_and_l3_to_l5_where_the_planet_has_one_moon(solar_system_ephemeris):
    doc = solar_system_ephemeris[0].to_document()
    assert _l_labels(doc, "earth") == [rf"$\mathcal{{L}}_{k}$" for k in (3, 4, 5)]
    assert _l_labels(doc, "pluto") == []
    assert _l_labels(doc, "neptune") == [rf"$\mathcal{{L}}_{k}$" for k in (3, 4, 5)]
    assert _l_labels(doc, "mars") == []
    assert _l_labels(doc, "jupiter") == []
    assert _l_labels(doc, "saturn") == []
    assert _l_labels(doc, "uranus") == []


@NEEDS_EPHEMERIS
def test_the_libration_points_of_a_moon_are_at_the_same_places_in_the_view_of_its_planet_as_in_its_own_view(solar_system_ephemeris):
    doc = solar_system_ephemeris[0].to_document()
    known = [m for m in build.ALL_MOONS if m.gm is not None]
    assert {"amalthea", "mimas", "tethys", "dione", "rhea", "iapetus", "miranda", "ariel", "umbriel", "hyperion"} < {m.name for m in known}
    for moon in known:
        for k in range(1, 6):
            if f"{moon.name}-l{k}" in doc["bodies"]:
                assert doc["bodies"][f"{moon.name}-l{k}"] == doc["bodies"][f"{moon.name}-view-l{k}"]


def _view_normal(tree, planet: str) -> np.ndarray:
    return _direction(tree, f"{planet}-view", planet, planet, 0.0, (0.0, 0.0, 1.0))


def _angle_deg(a: np.ndarray, b: np.ndarray) -> float:
    return float(np.degrees(np.arccos(np.clip(a @ b / np.linalg.norm(a) / np.linalg.norm(b), -1.0, 1.0))))


@NEEDS_EPHEMERIS
@pytest.mark.parametrize("planet", [p.name for p in build.PLANETS])
def test_the_z_axis_of_a_planet_view_is_the_normal_of_the_orbit_of_the_planet_about_the_sun_at_j2000(solar_system_ephemeris, planet):
    _, tree, source = solar_system_ephemeris
    r, v = build.state_at_j2000(source, planet)
    assert _angle_deg(_view_normal(tree, planet), np.cross(r, v)) < 1e-5


@NEEDS_EPHEMERIS
@pytest.mark.parametrize("planet", [p.name for p in build.PLANETS])
def test_the_sun_lies_within_half_a_degree_of_the_xy_plane_of_a_planet_view_from_1972_to_2062(solar_system_ephemeris, planet):
    _, tree, _ = solar_system_ephemeris
    for day in np.linspace(build.START_DAY, build.STOP_DAY, 7):
        sun = _direction(tree, "ecliptic", f"{planet}-view", planet, day)
        assert abs(np.degrees(np.arcsin(sun[2]))) < 0.5, (planet, build.date(day))


@NEEDS_EPHEMERIS
def test_the_xy_plane_of_the_earth_view_is_the_ecliptic(solar_system_ephemeris):
    assert _angle_deg(_view_normal(solar_system_ephemeris[1], "earth"), np.array([0.0, 0.0, 1.0])) < 0.01


@NEEDS_EPHEMERIS
@pytest.mark.parametrize(("planet", "moon", "degrees", "tolerance"), [("earth", "moon", 5.1, 0.3), ("uranus", "titania", 97.8, 1.0)])
def test_the_orbit_of_a_moon_at_j2000_is_tilted_against_the_xy_plane_of_its_planet_view_by_its_known_inclination(
    solar_system_ephemeris, planet, moon, degrees, tolerance
):
    _, tree, source = solar_system_ephemeris
    r, v = build.state_at_j2000(source, moon)
    assert _angle_deg(_view_normal(tree, planet), np.cross(r, v)) == pytest.approx(degrees, abs=tolerance)


@NEEDS_EPHEMERIS
@pytest.mark.parametrize("planet", build.PLANETS, ids=[p.name for p in build.PLANETS])
def test_every_planet_view_draws_one_grid_under_its_other_layers_and_no_dashed_rings_or_label_of_its_orbit_plane(
    solar_system_ephemeris, planet
):
    doc = solar_system_ephemeris[0].to_document()
    layers = doc["panels"][planet.name]["layers"]
    grid = {"kind": "grid", "opacity": build.GRID_OPACITY}
    assert [layer for layer in layers if layer["kind"] == "grid"] == [grid]
    assert layers[0] == grid
    assert [name for name in doc["trajectory_sets"] if name.endswith("-orbit-plane")] == []
    assert [layer["text"] for layer in layers if layer["kind"] == "label" and "Orbit plane" in layer["text"]] == []


def test_the_legend_lists_the_sun_and_the_planets_each_as_the_hide_show_button_of_its_toggle_at_the_bottom_right():
    scene = ty.Scene()
    shown = {name: scene.toggle(f"show-{name}", default=True) for name in ("sun", "earth")}
    points = scene.toggle("show-libration-points", default=False)
    build.legend(scene, [("Sun", "sun", shown["sun"]), ("Earth", "earth", shown["earth"])], points)
    (legend,) = scene._overlays
    assert [(e["label"], e["marker"]["color"], e["toggle"]) for e in legend["entries"]] == [
        ("Sun", "sun", "show-sun"),
        ("Earth", "earth", "show-earth"),
        ("Libration points", "gray", "show-libration-points"),
    ]
    assert legend["entries"][-1]["marker"] == {**ty.LIBRATION_MARKER, "color": "gray"}
    assert (legend["at"], legend["align"], legend["baseline"], legend["columns"]) == ([0.99, 0.99], "end", "bottom", 1)


@NEEDS_EPHEMERIS
def test_the_legend_names_a_toggle_of_the_sun_each_planet_the_small_bodies_and_the_points_and_the_frame_of_each_panel_names_its_origin(
    solar_system_ephemeris,
):
    doc = solar_system_ephemeris[0].to_document()
    (legend,) = [o for o in doc["overlays"] if o["kind"] == "legend"]
    planets = [f"show-{p.name}" for p in build.PLANETS]
    assert [e["toggle"] for e in legend["entries"]] == [
        "show-sun",
        *planets,
        "show-spacecraft",
        "show-halley",
        "show-ceres",
        "show-libration-points",
    ]
    assert doc["inputs"]["show-libration-points"] == {"kind": "toggle", "default": False, "scope": "shared"}
    assert [e.get("with_layers", False) for e in legend["entries"]] == [False] * (len(legend["entries"]) - 1) + [True]
    listed = {
        pid for pid, panel in doc["panels"].items() if {"input": "show-libration-points"} in [x.get("visible") for x in panel["layers"]]
    }
    known = [m for m in build.ALL_MOONS if m.gm is not None]
    assert listed == {m.name for m in known} | {m.planet for m in known}
    assert listed.isdisjoint({"full", "mercury", "venus", "metis"})
    labels = {pid: doc["frames"][panel["frame"]]["label"] for pid, panel in doc["panels"].items()}
    assert labels["full"] == "inertial, Sun"
    assert all(labels[p.name] == f"inertial, {p.label}" for p in build.PLANETS)
    assert all(labels[m.name] == f"inertial, {m.label}" for m in build.MOONS)


@NEEDS_EPHEMERIS
@pytest.mark.parametrize("planet", build.PLANETS, ids=[p.name for p in build.PLANETS])
def test_a_planet_view_draws_the_trail_of_the_planet_about_the_sun_read_from_the_planet_below_its_globe_and_moons(
    solar_system_ephemeris, planet
):
    doc = solar_system_ephemeris[0].to_document()
    layers = doc["panels"][planet.name]["layers"]
    (full,) = [layer for layer in doc["panels"]["full"]["layers"] if layer.get("body") == planet.name]
    (path,) = [
        layer for layer in layers if layer["kind"] == "trajectories" and layer["sets"] == {"set": planet.name} and "visible" not in layer
    ]
    assert doc["panels"][planet.name]["reference"] == {"sets": {"set": planet.name}, "member": {"index": 0}}
    assert path["members"] == {"index": 0}
    assert (path["reveal"], path["trail"], path["read_from"], path["fit"]) == ("trail", full["trail"], "reference", False)
    assert path["color"] == planet.color
    drawn = [layer.get("body", "") for layer in layers]
    assert layers.index(path) < drawn.index(f"{planet.name}-globe")
    assert all(layers.index(path) < drawn.index(f"{m.name}-globe") for m in build.ALL_MOONS if m.planet == planet.name)


LABEL_VIEWS = tuple(p.name for p in build.PLANETS)
MOON_LABEL_VIEWS = build.ALL_MOONS
DISTANT_FLYBYS = ("new-horizons-at-jupiter",)
OUTSIDE_THE_PLANET_VIEW = ("iapetus",)
PANEL_SIZES = ((1280, 720), (390, 844))


def _off(doc, panel: str) -> list[str]:
    return next(v.get("off", []) for v in _every_view(doc) if v["panel"] == panel)


def _hidden_at_first(doc, panel: str) -> list[str]:
    off = _off(doc, panel)
    return [*off, "show-libration-points", *(f"show-{name}" for name in sorted(_moons_without_a_map()) if f"show-{name}" not in off)]


SHOWN_L_LABELS = dict(zip(build.L_LABELS.values(), ("ℒ₁", "ℒ₂", "ℒ₃", "ℒ₄", "ℒ₅"), strict=True))


def _panel_labels(doc, panel: str, hidden: list[str] | None = None) -> list[str]:
    labels = []
    for layer in doc["panels"][panel]["layers"]:
        if layer.get("visible", {}).get("input") in (_hidden_at_first(doc, panel) if hidden is None else hidden):
            continue
        if layer["kind"] == "label":
            labels.append(layer["text"])
        elif (
            layer["kind"] == "body" and doc["bodies"][layer["body"]].get("label") and doc["bodies"][layer["body"]].get("before") != "hidden"
        ):
            label = doc["bodies"][layer["body"]]["label"]
            labels.append(SHOWN_L_LABELS.get(label, label))
    return labels


def _flybys(source):
    labels = {name: label for name, label, _ in build.SPACECRAFT}
    return [(name, labels[name], flyby) for name, _, _ in build.SPACECRAFT for flyby in source.meta["bodies"][name]["flybys"]]


def _label_boxes(solar_system_ephemeris, tmp_path, sizes, flybys=False, **job) -> dict:
    probe = tmp_path / "probe.ts"
    probe.write_text("const typed: number = 1;\n")
    stripped = subprocess.run(["node", str(probe)], capture_output=True, text=True, timeout=60, check=False)
    if stripped.returncode != 0:
        reason = stripped.stderr.strip().splitlines()[0]
        pytest.skip(f"needs a Node.js that runs a TypeScript file without flags (22.18, or 23.6 and later): {reason}")
    scene, _, source = solar_system_ephemeris
    doc = scene.to_document()
    (start, stop), seconds = doc["clock"]["range"], doc["clock"]["seconds"]
    jobs = []

    def at(day: float) -> float:
        return (day - start) / (stop - start) * seconds

    def reveal(panel: str) -> dict[str, Any]:
        if "zoomOut" in job:
            return {}
        revealed = _panel_labels(doc, panel, hidden=[])
        return {
            "reveal": _hidden_at_first(doc, panel),
            "revealed": revealed,
            "anywhere": sorted(set(revealed) - set(_panel_labels(doc, panel, hidden=_off(doc, panel)))),
        }

    for _, label, flyby in _flybys(source) if flybys else []:
        planet = flyby["planet"]
        t = source.array(f"{flyby['passage']}/time")
        base = {"name": flyby["passage"], "view": planet, "labels": _panel_labels(doc, planet)}
        base["unchecked"] = [m.label for m in build.ALL_MOONS if m.name in OUTSIDE_THE_PLANET_VIEW]
        unchecked = base["unchecked"] + ([label] if flyby["passage"] in DISTANT_FLYBYS else [])
        closest = {"seconds": [at(flyby["time"])], "distances": {label: flyby["distance_km"]}, "unchecked": unchecked}
        jobs.append(base | closest | {"labels": [*base["labels"], label]})
        jobs.append(base | {"seconds": [at(t[0] - 1.0), at(t[-1] + 1.0)]})
    for planet in [] if flybys else LABEL_VIEWS:
        moons = [m for m in build.MOONS if m.planet == planet]
        half = (
            build.sidereal_period(source.meta["bodies"][moons[-1].name]["frame"]) / 2
            if moons
            else build.planet_day(next(p for p in build.PLANETS if p.name == planet)) / 2
        )
        jobs.append(
            {
                "name": planet,
                "view": planet,
                "labels": _panel_labels(doc, planet),
                "seconds": [0.0, half / (stop - start) * seconds],
                "unchecked": [m.label for m in build.ALL_MOONS if m.name in OUTSIDE_THE_PLANET_VIEW],
            }
            | reveal(planet)
        )
    for moon in [] if flybys or "zoomOut" in job else MOON_LABEL_VIEWS:
        planet = next(p for p in build.PLANETS if p.name == moon.planet)
        jobs.append(
            {
                "name": moon.name,
                "view": moon.name,
                "labels": _panel_labels(doc, moon.name),
                "seconds": [0.0, _moon_day(source, moon) / 2 / (stop - start) * seconds],
                "outside": [] if planet.rings else [planet.label],
                "unchecked": list(SHOWN_L_LABELS.values()),
            }
            | reveal(moon.name)
        )
    scene.write_html(tmp_path / "page.html")
    script = ROOT / "tests" / "fixtures" / "solar-system-ephemeris" / "labels-in-panel.ts"
    count = 3
    phone = min(sizes)
    planet_views = [view for view in jobs if view["view"] in LABEL_VIEWS]
    parts = (
        [([size], jobs if size == phone else planet_views) for size in sizes]
        if len(sizes) > 1
        else [(sizes, jobs[k::count]) for k in range(count)]
    )

    def run(k: int) -> subprocess.CompletedProcess[str]:
        path = tmp_path / f"job-{k}.json"
        path.write_text(json.dumps({"page": str(tmp_path / "page.html"), "sizes": parts[k][0], "views": parts[k][1], **job}))
        return subprocess.run(["node", str(script), str(path)], capture_output=True, text=True, timeout=900, check=False)

    if "zoomOut" in job:
        for view in jobs:
            view["seconds"] = view["seconds"][:1]
    with ThreadPoolExecutor(count) as threads:
        runs = list(threads.map(run, range(len(parts))))
    results = []
    for done in runs:
        assert done.returncode == 0, done.stderr
        results.append(json.loads(done.stdout.strip().splitlines()[-1]))
    if "skip" in results[0]:
        pytest.skip(results[0]["skip"])
    return {found: [line for result in results for line in result[found]] for found in ("failures", "overlaps")}


@NEEDS_EPHEMERIS
@pytest.mark.skipif(not (ROOT / "src" / "pytycho" / "_static" / "tycho.js").is_file(), reason="needs the built runtime")
@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js")
def test_every_label_but_the_sun_lies_in_its_panel_in_planet_views_at_every_size_and_in_moon_views_on_a_phone_at_two_dates(
    solar_system_ephemeris, tmp_path
):
    result = _label_boxes(solar_system_ephemeris, tmp_path, PANEL_SIZES, outside=["Sun"])
    assert result["failures"] == [], "\n".join(result["failures"])
    assert [o for o in result["overlaps"] if re.search(r"[₃₄₅] at ", o)] == []
    assert [o for o in result["overlaps"] if o.split(" ")[1] in {m.name for m in build.MOONS}] == []
    doc = solar_system_ephemeris[0].to_document()

    def added(overlap: str) -> bool:
        found = re.match(r"\S+ (\S+) revealed [^:]+:\d\d: (.+?) at \S+ overlaps (.+?) at ", overlap)
        if found is None:
            return False
        panel, a, b = found.groups()
        return bool({a, b} & (set(_panel_labels(doc, panel, hidden=[])) - set(_panel_labels(doc, panel))))

    revealed = [o for o in result["overlaps"] if added(o)]
    assert revealed == []
    assert result["overlaps"] == [], "\n".join(result["overlaps"])


@NEEDS_EPHEMERIS
@pytest.mark.skipif(not (ROOT / "src" / "pytycho" / "_static" / "tycho.js").is_file(), reason="needs the built runtime")
@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js")
def test_the_wheel_zooms_every_planet_view_out_until_the_label_of_the_sun_lies_in_its_panel_clear_of_every_other_label(
    solar_system_ephemeris, tmp_path
):
    result = _label_boxes(solar_system_ephemeris, tmp_path, ((1280, 720),), zoomOut="Sun")
    assert result["failures"] == [], "\n".join(result["failures"])


@NEEDS_EPHEMERIS
def test_every_flyby_has_one_hidden_body_and_one_member_in_a_set_of_passages_in_the_frame_centered_on_its_planet(solar_system_ephemeris):
    scene, tree, source = solar_system_ephemeris
    doc = scene.to_document()
    colors = {name: color for name, _, color in build.SPACECRAFT}
    for name, label, flyby in _flybys(source):
        planet = flyby["planet"]
        body = doc["bodies"][flyby["passage"]]
        assert body["trajectory"]["set"] == f"{planet}-passages"
        assert doc["trajectory_sets"][f"{planet}-passages"]["frame"] == planet
        assert (body["label"], body["color"], body["before"], body["after"]) == (label, colors[name], "hidden", "hidden")
        layers = doc["panels"][planet]["layers"]
        assert {"kind": "body", "body": flyby["passage"], "size": build.DOT_SIZE, "visible": {"input": "show-spacecraft"}} in layers
        (path,) = [layer for layer in layers if layer["kind"] == "trajectories" and layer["sets"] == {"set": f"{planet}-passages"}]
        assert (path["reveal"], path["before"], path.get("after"), path["fit"]) == ("grow", "hidden", "hidden", False)
        t = source.array(f"{flyby['passage']}/time")
        p, _ = tree.track_context(flyby["passage"], np.array([t[0], t[-1]]))
        np.testing.assert_allclose(p, source.array(f"{flyby['passage']}/positions")[[0, -1]])
        positions, ctx = tree.track_context(flyby["passage"], np.array([flyby["time"]]))
        at = tree.transform(positions, planet, planet, ctx)[0]
        assert np.linalg.norm(at) == pytest.approx(flyby["distance_km"], rel=0.01), flyby["passage"]


@NEEDS_EPHEMERIS
@pytest.mark.skipif(not (ROOT / "src" / "pytycho" / "_static" / "tycho.js").is_file(), reason="needs the built runtime")
@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js")
def test_at_each_flyby_step_the_spacecraft_is_in_its_planet_panel_but_the_distant_flyby_at_its_closest_distance_and_hidden_a_day_outside(
    solar_system_ephemeris, tmp_path
):
    result = _label_boxes(solar_system_ephemeris, tmp_path, PANEL_SIZES, flybys=True, show=["show-spacecraft"], outside=["Sun"])
    assert result["failures"] == [], "\n".join(result["failures"])
    assert result["overlaps"] == [], "\n".join(result["overlaps"])


def _node_fixture(tmp_path, script: str, job: dict) -> dict:
    probe = tmp_path / "probe.ts"
    probe.write_text("const typed: number = 1;\n")
    stripped = subprocess.run(["node", str(probe)], capture_output=True, text=True, timeout=60, check=False)
    if stripped.returncode != 0:
        reason = stripped.stderr.strip().splitlines()[0]
        pytest.skip(f"needs a Node.js that runs a TypeScript file without flags (22.18, or 23.6 and later): {reason}")
    path = tmp_path / "job.json"
    path.write_text(json.dumps(job))
    run = subprocess.run(
        ["node", str(ROOT / "tests" / "fixtures" / "solar-system-ephemeris" / script), str(path)],
        capture_output=True,
        text=True,
        timeout=900,
        check=False,
    )
    assert run.returncode == 0, run.stderr
    result = json.loads(run.stdout.strip().splitlines()[-1])
    if "skip" in result:
        pytest.skip(result["skip"])
    return result


@NEEDS_EPHEMERIS
@pytest.mark.skipif(not (ROOT / "src" / "pytycho" / "_static" / "tycho.js").is_file(), reason="needs the built runtime")
@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js")
@pytest.mark.parametrize("planet", ["earth", "pluto"])
def test_the_trail_of_a_planet_about_the_sun_runs_from_the_center_of_its_globe_without_jitter(solar_system_ephemeris, tmp_path, planet):
    scene = solar_system_ephemeris[0]
    doc = scene.to_document()
    (start, stop), seconds = doc["clock"]["range"], doc["clock"]["seconds"]
    scene.write_html(tmp_path / "page.html")
    job = {
        "page": str(tmp_path / "page.html"),
        "size": [1280, 720],
        "view": planet,
        "seconds": (5000.0 - start) / (stop - start) * seconds,
        "step": doc["panels"][planet]["speed"] / 60.0,
        "frames": 8,
        "reach": 60,
    }
    frames = _node_fixture(tmp_path, "trail-through-planet.ts", job)["frames"]
    assert [f for f in frames if "error" in f] == []
    assert max(abs(f["across"]) for f in frames) <= 1.0, frames
    assert max(abs(f["head"]) for f in frames) <= 1.0, frames
    for a, b in itertools.pairwise(frames):
        assert abs(a["across"] - b["across"]) <= 1.0, (a, b)
        assert abs(a["head"] - b["head"]) <= 1.0, (a, b)


@NEEDS_EPHEMERIS
@pytest.mark.skipif(not (ROOT / "src" / "pytycho" / "_static" / "tycho.js").is_file(), reason="needs the built runtime")
@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js")
def test_a_hold_of_saturn_hides_it_in_place_a_second_shows_it_and_presses_fly_to_jupiter_and_europa_under_a_header_of_one_height(
    solar_system_ephemeris, tmp_path
):
    scene = solar_system_ephemeris[0]
    doc = scene.to_document()
    (start, stop), seconds = doc["clock"]["range"], doc["clock"]["seconds"]
    scene.write_html(tmp_path / "page.html")
    job = {
        "page": str(tmp_path / "page.html"),
        "sizes": [[1280, 720], [320, 640]],
        "seconds": (6000.0 - start) / (stop - start) * seconds,
        "hide": "Saturn",
        "fly": "Jupiter",
        "inner": "Europa",
    }
    off = {f"small-moons-of-{planet}" for planet in SMALL_MOONS} | {f"show-{moon}" for moon in _moons_without_a_map()}
    off |= {*_small_body_layers(solar_system_ephemeris[2]), "show-libration-points"}
    full = doc["panels"]["full"]["layers"]
    saturn = [k for k, layer in enumerate(full) if layer.get("visible") == {"input": "show-saturn"}]
    globe = next(k for k, layer in enumerate(doc["panels"]["jupiter"]["layers"]) if layer.get("body") == "jupiter-globe")
    for size, (first, held, back, flown, inner) in _node_fixture(tmp_path, "view-toggles.ts", job).items():
        assert first["shown"] == held["shown"] == back["shown"] == "full", size
        assert first["toggles"] == {id: id not in off for id in doc["inputs"]}, size
        assert held["toggles"] == first["toggles"] | {"show-saturn": False}, size
        assert set(saturn) <= set(first["drawn"]), size
        assert held["drawn"] == [k for k in first["drawn"] if k not in saturn], size
        assert "Saturn" in first["labels"] or size == "320x640", size
        assert held["labels"] == [x for x in first["labels"] if x != "Saturn"], size
        assert (back["toggles"], back["drawn"], back["labels"]) == (first["toggles"], first["drawn"], first["labels"]), size
        assert held["moved"] == back["moved"] == [], size
        assert (flown["shown"], flown["toggles"]) == ("jupiter", first["toggles"] | dict.fromkeys(_off(doc, "jupiter"), False)), size
        assert globe in flown["drawn"], size
        assert (inner["shown"], inner["toggles"]) == ("europa", first["toggles"] | dict.fromkeys(_off(doc, "europa"), False)), size
        assert all(not seen["scroll"] and seen["overlaps"] == [] for seen in (first, held, back, flown, inner)), size
        assert all(seen["header"] == first["header"] for seen in (held, back, flown, inner)), size


@NEEDS_EPHEMERIS
def test_each_body_in_the_list_of_colors_of_the_runtime_has_its_own_name_as_color(solar_system_ephemeris):
    bodies = solar_system_ephemeris[0].to_document()["bodies"]
    named = {id: body["color"] for id, body in bodies.items() if id.removesuffix("-globe").removesuffix("-path") in COLORS}
    assert {"sun", "pluto-globe", "moon", "charon-globe", "ceres", "halley"} <= set(named)
    assert named == {id: id.removesuffix("-globe").removesuffix("-path") for id in named}


@NEEDS_EPHEMERIS
def test_the_pairs_of_the_page_are_the_sun_with_each_planet_and_each_planet_with_its_moons(solar_system_ephemeris):
    pairs = {(p["primary"], p["secondary"]): p for p in build.pairs()}
    assert len(pairs) == len(build.PLANETS) + len(build.MOONS)
    document = solar_system_ephemeris[0].to_document()
    views = {w["panel"] for c in document["controls"] if c["kind"] == "views" for v in c["views"] for w in [v, *v.get("views", [])]}
    assert {view for p in pairs.values() for view in p["views"]} <= views
    earth, moon = pairs["sun", "earth"], pairs["earth", "moon"]
    assert earth["naif"] == [10, 399]
    assert earth["parent"] == "ecliptic"
    assert earth["views"] == ["full", "earth"]
    assert earth["mu"] == pytest.approx(3.0035e-6, rel=1e-3)
    assert earth["gm_km3_s2"] == pytest.approx([1.32712440041e11, 398600.4], rel=1e-6)
    assert moon["naif"] == [399, 301]
    assert moon["parent"] == "earth"
    assert moon["views"] == ["earth"]
    assert moon["mu"] == pytest.approx(0.012150, rel=1e-3)
    assert moon["gm_km3_s2"] == pytest.approx([398600.4, 4902.8], rel=1e-6)
    units = json.loads((ROOT / "observer" / "catalog" / "units.json").read_text(encoding="utf-8"))["systems"]
    assert set(units) == {"-".join(names) for names in pairs}
    for names, p in pairs.items():
        unit = units["-".join(names)]
        assert unit["time_s"] == pytest.approx((unit["length_km"] ** 3 / sum(p["gm_km3_s2"])) ** 0.5, rel=2e-3)
    assert pairs["pluto", "charon"]["naif"] == [999, 901]
    assert len({code for p in pairs.values() for code in p["naif"]}) == 1 + len(build.PLANETS) + len(build.MOONS)


@NEEDS_EPHEMERIS
@pytest.mark.parametrize("moon", build.ALL_MOONS, ids=[m.name for m in build.ALL_MOONS])
def test_a_moon_view_draws_the_path_of_the_moon_about_its_planet_over_about_one_revolution(solar_system_ephemeris, moon):
    scene, _, source = solar_system_ephemeris
    doc = scene.to_document()
    path = f"{moon.name}-path" if moon.name in UNTIL_2050 else moon.name
    trails = [layer for layer in doc["panels"][moon.name]["layers"] if layer["kind"] == "body" and layer["body"] == path]
    assert [layer.get("trail_origins") for layer in trails] == ["clock"]
    assert [s["positions"] for s in doc["trajectory_sets"].values()].count(doc["trajectory_sets"][moon.name]["positions"]) == 1
    meta = source.meta["bodies"][moon.name]
    span = meta["step"] * (len(source.array(f"{moon.name}/positions")) - 1)
    revolutions = trails[0]["trail"]["fraction"] * span / build.sidereal_period(meta["frame"])
    assert revolutions == pytest.approx(build.MOON_TRAIL_REVOLUTIONS)


@NEEDS_EPHEMERIS
@pytest.mark.skipif(not (ROOT / "src" / "pytycho" / "_static" / "tycho.js").is_file(), reason="needs the built runtime")
@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js")
@pytest.mark.parametrize(
    ("planet", "moon", "day"),
    [("earth", "moon", 4995.0), ("pluto", "charon", 5000.0), ("saturn", "aegaeon", 5000.35), ("neptune", "naiad", 5000.1)],
)
def test_the_path_of_a_moon_about_its_planet_runs_from_the_center_of_its_globe_without_jitter(
    solar_system_ephemeris, tmp_path, planet, moon, day
):
    scene = solar_system_ephemeris[0]
    doc = scene.to_document()
    (start, stop), seconds = doc["clock"]["range"], doc["clock"]["seconds"]
    scene.write_html(tmp_path / "page.html")
    job = {
        "page": str(tmp_path / "page.html"),
        "size": [1280, 720],
        "via": planet,
        "view": moon,
        "seconds": (day - start) / (stop - start) * seconds,
        "step": doc["panels"][moon]["speed"] / 60.0,
        "frames": 8,
        "reach": 60,
        "trail": "trail_origins",
    }
    frames = _node_fixture(tmp_path, "trail-through-planet.ts", job)["frames"]
    assert [f for f in frames if "error" in f] == []
    assert max(abs(f["across"]) for f in frames) <= 1.0, frames
    assert max(abs(f["head"]) for f in frames) <= 1.0, frames
    for a, b in itertools.pairwise(frames):
        assert abs(a["across"] - b["across"]) <= 1.0, (a, b)
        assert abs(a["head"] - b["head"]) <= 1.0, (a, b)


def _libration_points_of_an_object(tree, pair: dict[str, Any], day: float) -> np.ndarray:
    start, stop = tree.pair_span(f"pair-{pair['secondary']}")
    h = 1e-6 * (stop - start)
    days = np.array([day - h, day, day + h])
    context = Context({}, {"t": days}.get, len(days))
    primary, secondary = (tree.body_position(pair[role], pair["parent"], context) for role in ("primary", "secondary"))
    r = secondary - primary
    x = r[1] / np.linalg.norm(r[1])
    z = np.cross(r[1], r[2] - r[0])
    z /= np.linalg.norm(z)
    axes = np.stack([x, np.cross(z, x), z])
    mu = pair["mu"]
    r1, r2, r3 = build.collinear_points(mu)
    rotating = np.array([[r1 - mu, 0, 0], [r2 - mu, 0, 0], [r3 - mu, 0, 0], [0.5 - mu, np.sqrt(3) / 2, 0], [0.5 - mu, -np.sqrt(3) / 2, 0]])
    return primary[1] + mu * r[1] + np.linalg.norm(r[1]) * rotating @ axes


@NEEDS_EPHEMERIS
@pytest.mark.parametrize("day", [-8000.0, 0.0, 20000.0])
def test_the_libration_points_of_the_page_and_of_an_object_of_the_same_pair_coincide(solar_system_ephemeris, day):
    scene, tree, _source = solar_system_ephemeris
    document = scene.to_document()
    for pair in build.pairs():
        if pair["primary"] == "sun":
            continue
        moon = pair["secondary"]
        frame = f"pair-{moon}"
        assert document["frames"][frame] == {"parent": pair["parent"], "pair": {k: pair[k] for k in ("primary", "secondary", "mu")}}
        expected = _libration_points_of_an_object(tree, pair, day)
        context = Context({}, {"t": np.array([day])}.get, 1)
        for prefix in (f"{moon}-l", f"{moon}-view-l"):
            points = [k for k in range(5) if prefix.endswith("-view-l") or f"{prefix}{k + 1}" in document["bodies"]]
            if points == []:
                continue
            bodies = [f"{prefix}{k + 1}" for k in points]
            assert all(document["bodies"][b]["frame"] == frame for b in bodies)
            page = np.vstack([tree.body_position(b, pair["parent"], context) for b in bodies])
            scale = np.linalg.norm(expected[0] - expected[2])
            np.testing.assert_allclose(page, expected[points], rtol=0, atol=1e-6 * scale, err_msg=f"{prefix} at {day}")
