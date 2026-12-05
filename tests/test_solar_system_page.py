from __future__ import annotations

import importlib.util
import json
import shutil
import subprocess
from datetime import datetime, timedelta
from pathlib import Path

import numpy as np
import pytest

import pytycho as ty
from pytycho._frames import Context

ROOT = Path(__file__).resolve().parents[1]
EPHEMERIS = ROOT / "examples" / "solar-system" / "ephemeris.tyd"
SCHEMA = json.loads((ROOT / "spec" / "scene.schema.json").read_text())
NEEDS_EPHEMERIS = pytest.mark.skipif(
    not EPHEMERIS.is_file(), reason="needs examples/solar-system/ephemeris.tyd, written by fetch.py and attached to each GitHub Release"
)


def _build():
    spec = importlib.util.spec_from_file_location("solar_system_build", ROOT / "examples" / "solar-system" / "build.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


build = _build()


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


def _orbit(per_revolution: int, revolutions: int = 40):
    period, e, inclination = 3.0, 0.05, np.radians(30.0)
    t = np.arange(revolutions * per_revolution + 1) * period / per_revolution
    anomaly = 2 * np.pi * t / period
    eccentric = anomaly.copy()
    for _ in range(30):
        eccentric = anomaly + e * np.sin(eccentric)
    x, y = np.cos(eccentric) - e, np.sqrt(1 - e * e) * np.sin(eccentric)
    node = np.radians(40.0) + 0.01 * t
    plane = np.column_stack([x, y * np.cos(inclination), y * np.sin(inclination)])
    c, s = np.cos(node), np.sin(node)
    inertial = np.column_stack([c * plane[:, 0] - s * plane[:, 1], s * plane[:, 0] + c * plane[:, 1], plane[:, 2]])
    return t, 1000.0 * inertial


def _scene_of(frame, t):
    scene = ty.Scene()
    scene.frame("planet")
    mean = build.moon_frames(scene, "m", "planet", 0.01215058)
    channels = {"node": frame["node"], "tilt": frame["tilt"], "phase": frame["phase"], "t": t}
    return scene._tree(), mean, Context({}, channels.get, len(t))


def test_the_mean_frame_of_an_eccentric_precessing_orbit_holds_the_moon_near_its_minus_x_axis_and_maps_back_through_the_frames():
    t, inertial = _orbit(8)
    frame = build.mean_frame(t, inertial, 8)
    tree, mean, context = _scene_of(frame, t)
    np.testing.assert_allclose(tree.transform(frame["positions"], mean, "planet", context), inertial, atol=0.1)
    angle = np.arctan2(frame["positions"][:, 1], frame["positions"][:, 0])
    assert np.all(np.abs(np.abs(angle) - np.pi) < 3 * 0.05)
    assert np.abs(frame["positions"][:, 2]).max() < 0.02 * 1000.0


@pytest.mark.parametrize("per_revolution", [4, 8, 16])
def test_the_blend_in_the_mean_frame_stays_within_the_bound_of_its_epicycle(per_revolution):
    t, inertial = _orbit(per_revolution)
    dense_t, dense = _orbit(per_revolution * 16)
    frame = build.mean_frame(t, inertial, per_revolution)
    inside = (dense_t > t[2 * per_revolution]) & (dense_t < t[-2 * per_revolution])
    got = build.from_mean_frame(frame, t, dense_t[inside])
    error = np.linalg.norm(got - dense[inside], axis=1) / 1000.0
    assert error.max() < 2 * 0.05 * np.pi**2 / (2 * per_revolution**2) + 1e-4
    chord = np.linalg.norm(0.5 * (inertial[:-1] + inertial[1:]), axis=1).min() / 1000.0
    assert error.max() < 1 - chord


def test_the_fourth_and_fifth_points_lead_and_trail_the_moon_by_sixty_degrees_and_the_collinear_points_sit_on_its_line():
    t, inertial = _orbit(8)
    frame = build.mean_frame(t, inertial, 8)
    tree, _, context = _scene_of(frame, t)
    moon = inertial / np.linalg.norm(inertial, axis=1)[:, None]
    ahead = np.gradient(inertial, axis=0)
    for name, sign in (("l4", 1.0), ("l5", -1.0)):
        point = tree.transform(frame["positions"], f"m-{name}", "planet", context)
        unit = point / np.linalg.norm(point, axis=1)[:, None]
        np.testing.assert_allclose(np.degrees(np.arccos(np.sum(moon * unit, axis=1))), 60.0, atol=0.2)
        assert np.all(sign * np.sum(unit * ahead, axis=1) > 0)
    for name, r in zip(("l1", "l2", "l3"), build.collinear_points(0.01215058), strict=True):
        point = tree.transform(frame["positions"], f"m-{name}", "planet", context)
        np.testing.assert_allclose(point, r * inertial, atol=0.1)


@NEEDS_EPHEMERIS
def test_the_page_declares_the_full_view_and_one_view_per_planet_and_fits_in_its_budget(tmp_path):
    jsonschema = pytest.importorskip("jsonschema")
    scene = build.solar_system(build.read_input(EPHEMERIS), "jupiter")
    doc = scene.to_document()
    jsonschema.Draft202012Validator(SCHEMA).validate(doc)
    assert list(doc["panels"]) == ["full"] + [p.name for p in build.PLANETS]
    assert doc["initial"]["panels"]["view"]["panel"] == "jupiter"
    assert all(doc["bodies"][name]["before"] == "hidden" for name, _, _ in build.SPACECRAFT)
    assert {f"{m.name}-l{k}" for m in build.MOONS for k in range(1, 6)} <= set(doc["bodies"])
    sizes = scene.write_html(tmp_path / "page.html")
    assert sizes["page"] < 27e6
    assert sum(v for k, v in sizes.items() if k.split("/")[0] in {m.name for m in build.MOONS}) < 12e6


@pytest.fixture(scope="module")
def solar():
    source = build.read_input(EPHEMERIS)
    scene = build.solar_system(source)
    return scene, scene._tree(), source


def _direction(tree, point_frame, frame, body, day, point=(0.0, 0.0, 0.0)):
    _, ctx = tree.track_context(body, np.array([day]))
    d = tree.transform(np.array([point]), point_frame, frame, ctx)[0]
    return d / np.linalg.norm(d)


@NEEDS_EPHEMERIS
@pytest.mark.parametrize(("planet", "degrees"), [("earth", 23.44), ("saturn", 26.73), ("uranus", 180 - 97.77), ("pluto", 119.6)])
def test_the_pole_of_a_planet_is_tilted_against_its_orbit_by_its_obliquity(solar, planet, degrees):
    _, tree, source = solar
    t, p = source.array(f"{planet}/time"), source.array(f"{planet}/positions")
    k = int(np.searchsorted(t, 0.0))
    normal = np.cross(p[k], p[k + 1] - p[k - 1])
    pole = _direction(tree, f"{planet}-fixed", planet, f"{planet}-globe", 0.0, (0.0, 0.0, 1.0))
    assert np.degrees(np.arccos(pole @ normal / np.linalg.norm(normal))) == pytest.approx(degrees, abs=0.2)


@NEEDS_EPHEMERIS
def test_the_sun_is_over_the_meridian_of_greenwich_and_the_equator_at_noon_of_the_march_equinox_of_2015(solar):
    _, tree, _ = solar
    day = (build.J2000.replace(year=2015, month=3, day=20) - build.J2000).total_seconds() / 86400
    sun = _direction(tree, "ecliptic", "earth-fixed", "earth-globe", day)
    assert abs(np.degrees(np.arctan2(sun[1], sun[0]))) < 3.0
    assert abs(np.degrees(np.arcsin(sun[2]))) < 1.0


@NEEDS_EPHEMERIS
@pytest.mark.parametrize("day", [-9000.0, 0.0, 5673.0, 20000.0])
def test_each_moon_shows_its_prime_meridian_to_its_planet_and_pluto_shows_its_own_to_charon(solar, day):
    _, tree, _ = solar
    for moon in build.MOONS:
        planet = _direction(tree, moon.planet, f"{moon.name}-fixed", f"{moon.name}-globe", day)
        assert abs(np.degrees(np.arctan2(planet[1], planet[0]))) < 8.0, moon.name
    charon = _direction(tree, "charon-fixed", "pluto-fixed", "pluto-globe", day)
    assert abs(np.degrees(np.arctan2(charon[1], charon[0]))) < 8.0


@NEEDS_EPHEMERIS
def test_the_views_control_starts_at_the_sun_and_shows_the_planets_in_order(solar):
    doc = solar[0].to_document()
    (views,) = [c for c in doc["controls"] if c["kind"] == "views"]
    assert [(v["panel"], v["body"]) for v in views["views"]] == [("full", "sun")] + [(p.name, p.name) for p in build.PLANETS]
    assert doc["initial"]["panels"]["view"]["panel"] == "full"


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
    speed = build.view_speed(found, innermost_period)
    assert _seconds(build.planet_day(found), speed) == pytest.approx(turn, abs=0.1)
    assert _seconds(innermost_period, speed) == pytest.approx(revolution, abs=0.1)


def test_mercury_and_venus_turn_once_in_twelve_seconds():
    for planet in build.PLANETS[:2]:
        assert _seconds(build.planet_day(planet), build.view_speed(planet, None)) == pytest.approx(12.0)


def test_the_pole_of_triton_is_held_at_its_iau_pole_of_2017_and_stays_within_ten_degrees_of_it():
    triton = next(m for m in build.MOONS if m.name == "triton")
    alpha, delta, _ = build.iau_rotation(triton, np.array(6209.0))
    assert build.held_rotation(triton)[0] == pytest.approx((float(alpha), float(delta)), abs=1e-3)
    assert build.pole_error_deg(triton) < 10.0


@NEEDS_EPHEMERIS
def test_the_steps_are_the_launches_the_flybys_and_the_perihelia_of_halley_in_order(solar):
    scene, _, source = solar
    steps = scene.to_document()["steps"]
    flybys = sum(len(source.meta["bodies"][name]["flybys"]) for name, _, _ in build.SPACECRAFT)
    assert len(steps) == len(build.SPACECRAFT) + flybys + 2
    assert [s["at"] for s in steps] == sorted(s["at"] for s in steps)
    labels = [s["label"] for s in steps]
    assert "Voyager 2 at Neptune, 1989-08-25" in labels
    assert "Halley at perihelion, 1986-02-09" in labels
    assert "Halley at perihelion, 2061-07-28" in labels


@NEEDS_EPHEMERIS
@pytest.mark.parametrize("planet", [p.name for p in build.PLANETS])
def test_the_camera_of_a_planet_view_has_the_sun_behind_it_at_the_phase_angle_on_the_first_date(solar, planet):
    scene, tree, _ = solar
    keyframe = scene.to_document()["panels"][planet]["camera"]["keyframes"][0]
    camera = build.camera_direction(keyframe["azimuth"], keyframe["elevation"])
    sun = _direction(tree, "ecliptic", f"{planet}-view", planet, build.START_DAY)
    assert np.degrees(np.arccos(camera @ sun)) == pytest.approx(build.PHASE_ANGLE_DEG, abs=2.0)
    assert abs(keyframe["elevation"]) == build.PLANET_VIEW_ELEVATION


def _date(doc, value: float) -> str:
    (readout,) = doc["readouts"]
    (part,) = [p for p in readout["parts"] if isinstance(p, dict) and "date" in p]
    epoch = datetime.fromisoformat(part["date"]["epoch"])
    return (epoch + timedelta(days=value)).strftime("%Y-%m-%d %H:%M")


@NEEDS_EPHEMERIS
def test_the_sun_lights_the_scene_and_the_date_reads_1972_at_the_first_image_and_the_perihelion_of_halley_at_its_step(solar):
    doc = solar[0].to_document()
    assert doc["light"] == "sun"
    assert doc["readouts"][0]["place"] == "panel"
    clock = doc["clock"]
    (start, stop), seconds = clock["range"], clock["seconds"]
    assert _date(doc, start) == "1972-01-01 00:00"
    (step,) = [s for s in doc["steps"] if s["id"] == "halley-1986"]
    assert _date(doc, start + step["at"] / seconds * (stop - start)).startswith("1986-02-09")


LABEL_VIEWS = ("earth", "mars", "jupiter", "saturn", "uranus", "neptune", "pluto")
PANEL_SIZES = ((1280, 720), (1440, 800), (390, 844))


def _panel_labels(doc, panel: str) -> list[str]:
    labels = []
    for layer in doc["panels"][panel]["layers"]:
        if layer["kind"] == "label":
            labels.append(layer["text"])
        elif layer["kind"] == "body" and doc["bodies"][layer["body"]].get("label"):
            labels.append(doc["bodies"][layer["body"]]["label"])
    return labels


@NEEDS_EPHEMERIS
@pytest.mark.skipif(not (ROOT / "src" / "pytycho" / "_static" / "tycho.js").is_file(), reason="needs the built runtime")
@pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js")
def test_every_label_of_a_planet_view_lies_in_its_panel_at_every_size_at_the_first_date_and_half_a_revolution_later(solar, tmp_path):
    scene, _, source = solar
    doc = scene.to_document()
    (views,) = [c for c in doc["controls"] if c["kind"] == "views"]
    buttons = [v["panel"] for v in views["views"]]
    (start, stop), seconds = doc["clock"]["range"], doc["clock"]["seconds"]
    jobs = []
    for planet in LABEL_VIEWS:
        outermost = [m for m in build.MOONS if m.planet == planet][-1]
        half = np.pi / abs(source.meta["bodies"][outermost.name]["mean_motion"])
        jobs.append(
            {"button": buttons.index(planet), "labels": _panel_labels(doc, planet), "seconds": [0.0, half / (stop - start) * seconds]}
        )
    scene.write_html(tmp_path / "page.html")
    job = tmp_path / "job.json"
    job.write_text(json.dumps({"page": str(tmp_path / "page.html"), "sizes": PANEL_SIZES, "views": jobs}))
    script = ROOT / "tests" / "fixtures" / "solar-system" / "labels-in-panel.ts"
    run = subprocess.run(["node", str(script), str(job)], capture_output=True, text=True, timeout=600, check=False)
    assert run.returncode == 0, run.stderr
    result = json.loads(run.stdout.strip().splitlines()[-1])
    if "skip" in result:
        pytest.skip(result["skip"])
    assert result["failures"] == []
