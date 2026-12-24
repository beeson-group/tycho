from __future__ import annotations

import importlib.util
import json
import re
import sys
from collections import Counter
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from pytycho.container import Container

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = Path(__file__).resolve().parent / "fixtures" / "solar-system-ephemeris"
EPHEMERIS = ROOT / "examples" / "solar-system-ephemeris" / "ephemeris.tyd"
MOONS = EPHEMERIS.with_name("inner-moons.tyd")
SMALL_MOONS = EPHEMERIS.with_name("small-moons.tyd")


def _load(name: str):
    spec = importlib.util.spec_from_file_location(
        f"solar_system_ephemeris_{name}", ROOT / "examples" / "solar-system-ephemeris" / f"{name}.py"
    )
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


fetch = _load("fetch")
build = _load("build")
sys.modules["fetch"] = fetch
fetch_moons = _load("fetch_moons")


def test_the_parser_reads_the_states_and_the_target_of_a_recorded_answer():
    rows, target = fetch.parse((FIXTURES / "earth-1972.json").read_bytes())
    assert target == "Earth (399) [DE441]"
    assert rows.shape == (3, 7)
    assert rows[:, 0].tolist() == [2441317.5, 2441318.5, 2441319.5]
    assert rows[0, 1:4].tolist() == [-2.568124530471227e07, 1.448299825574294e08, 8.724332384139299e03]
    assert rows[2, 4:7].tolist() == [-2.557829897198335e06, -5.481997083679037e05, 4.572789103956154e01]


def test_the_parser_reads_the_end_of_an_ephemeris_from_a_recorded_refusal():
    with pytest.raises(fetch.HorizonsError, match="Pioneer 10") as refusal:
        fetch.parse((FIXTURES / "pioneer-10-after-2050.json").read_bytes())
    assert refusal.value.ends == datetime(2050, 1, 1, 0, 10)


def test_the_parser_names_the_text_of_an_answer_without_a_table():
    with pytest.raises(fetch.HorizonsError, match="Cannot find a body") as refusal:
        fetch.parse('{"result": "header\\nCannot find a body named Vulcan\\n"}')
    assert refusal.value.ends is None


def test_a_circular_orbit_is_continued_by_a_quarter_turn_in_a_quarter_period():
    mu, radius = 1.0, 2.0
    speed = np.sqrt(mu / radius)
    period = 2 * np.pi * radius / speed
    positions = fetch.kepler(np.array([radius, 0.0, 0.0]), np.array([0.0, speed, 0.0]), np.array([period / 4, period / 2, period]), mu)
    np.testing.assert_allclose(positions, [[0.0, radius, 0.0], [-radius, 0.0, 0.0], [radius, 0.0, 0.0]], atol=1e-10)


def test_a_hyperbola_is_continued_from_its_periapsis_to_a_true_anomaly_of_ninety_degrees():
    mu, periapsis, eccentricity = 3.0, 1.5, 2.5
    semi_latus_rectum = periapsis * (1 + eccentricity)
    semi_major_axis = periapsis / (1 - eccentricity)
    speed = np.sqrt(mu * (2 / periapsis - 1 / semi_major_axis))
    anomaly = 2 * np.arctanh(np.sqrt((eccentricity - 1) / (eccentricity + 1)) * np.tan(np.pi / 4))
    flight = (eccentricity * np.sinh(anomaly) - anomaly) / np.sqrt(mu / (-semi_major_axis) ** 3)
    positions = fetch.kepler(np.array([periapsis, 0.0, 0.0]), np.array([0.0, speed, 0.0]), np.array([flight, -flight]), mu)
    np.testing.assert_allclose(positions, [[0.0, semi_latus_rectum, 0.0], [0.0, -semi_latus_rectum, 0.0]], atol=1e-10)


def test_a_spacecraft_leaving_the_solar_system_is_continued_for_twelve_years_without_a_loss_of_energy():
    mu = fetch.GM_SUN_KM3_PER_DAY2
    position = np.array([7298062001.301082, -23892405368.13302, 5985805984.878184])
    velocity = np.array([344011.5454793974, -854900.1628150782, 205680.2005164949])
    dt = np.arange(1.0, 4400.0)
    positions = fetch.kepler(position, velocity, dt, mu)
    speeds = np.linalg.norm(np.gradient(positions, dt, axis=0), axis=1)
    energy = speeds**2 / 2 - mu / np.linalg.norm(positions, axis=1)
    assert np.ptp(energy[1:-1]) < 1e-6 * abs(energy[1])
    np.testing.assert_allclose(np.cross(positions[2000], positions[2001] - positions[1999]) / 2, np.cross(position, velocity), rtol=1e-6)


def test_the_read_through_8_samples_is_exact_for_a_polynomial_of_degree_7():
    step, start = 0.37, -4.0
    t = start + np.arange(40) * step
    coefficients = np.random.default_rng(3).normal(size=(8, 3))
    y = np.polynomial.polynomial.polyval(t, coefficients).T
    at = np.linspace(t[0], t[-1], 301)
    np.testing.assert_allclose(fetch.read_through_8(start, step, y, at), np.polynomial.polynomial.polyval(at, coefficients).T, rtol=1e-9)


TURNING = {"pole_node": 0.4, "pole_tilt": 0.3, "node": 1.1, "node_rate": -0.002, "tilt": 0.05, "phase": 2.0, "phase_rate": 3.5}


def test_a_position_taken_into_the_turning_frame_of_a_moon_comes_back_out_of_it_in_fetch_and_in_build():
    t = np.linspace(-9000.0, 22000.0, 50)
    r = np.random.default_rng(5).normal(size=(50, 3)) * 4e5
    y = fetch.into_frame(TURNING, t, r)
    np.testing.assert_allclose(fetch.out_of_frame(TURNING, t, y), r, rtol=1e-12, atol=1e-6)
    np.testing.assert_allclose(build.out_of_frame(TURNING, t, y), r, rtol=1e-12, atol=1e-6)


def test_the_sphere_of_influence_of_saturn_is_about_54_million_km():
    assert fetch.sphere_of_influence_km("saturn") == pytest.approx(54.5e6, rel=0.01)


@pytest.mark.parametrize(
    ("gm", "periapsis", "eccentricity"), [(6836527.1, 29252.0, 2.4), (126712764.1, 112540.0, 1.2), (37940584.8, 184021.0, 4.1)]
)
def test_the_step_of_a_passage_keeps_the_linear_blend_at_the_periapsis_within_its_share_of_the_periapsis(gm, periapsis, eccentricity):
    mu = gm * 86400.0**2
    speed = np.sqrt(mu * (1 + eccentricity) / periapsis)
    step = fetch.passage_step_minutes(gm, periapsis) / fetch.DAY_MINUTES
    assert step <= fetch.FLYBY_STEP_MINUTES / fetch.DAY_MINUTES
    ends = fetch.kepler(np.array([periapsis, 0.0, 0.0]), np.array([0.0, speed, 0.0]), np.array([-step / 2, step / 2]), mu)
    assert periapsis - ends.mean(axis=0)[0] <= fetch.PASSAGE_ERROR_SHARE * periapsis


def _segment_distance(positions: np.ndarray) -> float:
    a, b = positions[:-1], positions[1:]
    along = np.clip(np.einsum("ij,ij->i", -a, b - a) / np.einsum("ij,ij->i", b - a, b - a), 0.0, 1.0)
    return float(np.linalg.norm(a + along[:, None] * (b - a), axis=1).min())


NEEDS_EPHEMERIS = pytest.mark.skipif(
    not EPHEMERIS.is_file() or "kernels" not in Container.read(EPHEMERIS).meta,
    reason="needs examples/solar-system-ephemeris/ephemeris.tyd, written by fetch.py from the SPICE kernels "
    "and attached to each GitHub Release",
)


@NEEDS_EPHEMERIS
@pytest.mark.parametrize(
    ("spacecraft", "planet", "distance_km"),
    [
        ("voyager-1", "saturn", 184_000),
        ("voyager-2", "neptune", 29_000),
        ("new-horizons", "pluto", 13_700),
        ("pioneer-11", "saturn", 80_000),
    ],
)
def test_the_drawn_path_of_a_passage_comes_as_close_to_the_center_of_the_planet_as_the_spacecraft_did(spacecraft, planet, distance_km):
    container = Container.read(EPHEMERIS)
    (flyby,) = [f for f in container.meta["bodies"][spacecraft]["flybys"] if f["planet"] == planet]
    assert _segment_distance(container.array(f"{flyby['passage']}/positions")) == pytest.approx(distance_km, rel=0.02)


@NEEDS_EPHEMERIS
def test_every_passage_starts_and_ends_at_the_sphere_of_influence_of_its_planet_to_within_one_step():
    container = Container.read(EPHEMERIS)
    flybys = [f for name, _, _ in fetch.SPACECRAFT for f in container.meta["bodies"][name]["flybys"]]
    assert len(flybys) == 11
    for flyby in flybys:
        r = np.linalg.norm(container.array(f"{flyby['passage']}/positions"), axis=1)
        sphere = fetch.sphere_of_influence_km(flyby["planet"])
        assert flyby["sphere_of_influence_km"] == sphere
        assert r.max() <= sphere
        assert r[0] + abs(r[1] - r[0]) >= sphere, flyby["passage"]
        assert r[-1] + abs(r[-1] - r[-2]) >= sphere, flyby["passage"]
        t = container.array(f"{flyby['passage']}/time")
        np.testing.assert_allclose(np.diff(t), flyby["passage_step_minutes"] / fetch.DAY_MINUTES, rtol=1e-6)
        assert t[0] < flyby["time"] < t[-1]


@NEEDS_EPHEMERIS
def test_the_written_ephemeris_holds_every_body_in_km_and_days_from_j2000():
    container = Container.read(EPHEMERIS)
    bodies = container.meta["bodies"]
    series = [b[0] for b in fetch.SMALL_BODIES + fetch.SPACECRAFT]
    assert sorted(bodies) == sorted([b.name for b in fetch.BODIES] + series)
    assert container.meta["positions"] == "km"
    for body in fetch.BODIES:
        meta = bodies[body.name]
        assert container.array(f"{body.name}/positions").shape == (meta["samples"], 3)
        assert meta["start"] <= fetch.days_of(fetch.START) - 3 * meta["step"]
        assert meta["start"] + (meta["samples"] - 4) * meta["step"] >= fetch.days_of(fetch.STOP)
        assert meta["largest_error_km"] <= meta["target_km"] == max(fetch.FLOOR_KM, body.uncertainty_km)
    for name in series:
        t = container.array(f"{name}/time")
        positions = container.array(f"{name}/positions")
        assert t.dtype == np.float64
        assert positions.dtype == np.float64
        assert positions.shape == (len(t), 3) == (bodies[name]["samples"], 3)
        assert bool(np.all(np.diff(t) > 0))
        assert t[-1] >= fetch.days_of(fetch.STOP)
    days = np.linspace(fetch.days_of(fetch.START), fetch.days_of(fetch.STOP), 20001)
    earth = np.linalg.norm(build.positions_at(container, "earth", days), axis=1) / 1.495978707e8
    assert earth.min() > 0.98
    assert earth.max() < 1.02
    moon = np.linalg.norm(build.positions_at(container, "moon", days), axis=1)
    assert moon.min() > 356_000
    assert moon.max() < 407_000
    for body in fetch.BODIES:
        if body.turning:
            assert build.sidereal_period(bodies[body.name]["frame"]) == pytest.approx(body.period_days, rel=2e-3)
    voyager = {flyby["planet"]: flyby["date"][:10] for flyby in bodies["voyager-1"]["flybys"]}
    assert voyager == {"jupiter": "1979-03-05", "saturn": "1980-11-12"}
    assert all("kepler_from" in bodies[name] for name in ("pioneer-10", "pioneer-11", "new-horizons"))


def test_the_kernels_of_the_moons_hold_54_inner_and_393_small_moons_each_once():
    listed = json.loads((EPHEMERIS.parent / "moon-kernels.json").read_text(encoding="utf-8"))
    inner = [str(target) for targets in listed["inner_moons"].values() for target in targets]
    small = [target for moons in listed["small_moons"].values() for target in moons]
    from_horizons = {b.target for b in fetch_moons.INNER_MOONS if b.name in fetch_moons.HORIZONS_STEP_MINUTES}
    assert sorted([*inner, *from_horizons]) == sorted(b.target for b in fetch_moons.INNER_MOONS)
    assert len(fetch_moons.INNER_MOONS) == 54
    assert Counter(target[0] for target in small) == {"5": 107, "6": 268, "7": 10, "8": 8}
    today = {b.target for b in fetch.BODIES}
    assert len({*inner, *from_horizons, *small, *today}) == 54 + 393 + len(today)
    named = {
        k["name"] for path in ("kernels.json", "moon-kernels.json") for k in json.loads((EPHEMERIS.parent / path).read_text())["kernels"]
    }
    assert {*listed["inner_moons"], *listed["small_moons"]} <= named


def test_the_page_shows_each_inner_moon_that_is_sampled_about_its_planet():
    planets = {b.name: f"{b.target[0]}99" for b in fetch.BODIES}
    shown = {m.name: planets[m.planet] for m in build.INNER_MOONS}
    assert shown == {b.name: b.center for b in fetch_moons.INNER_MOONS}


NEEDS_MOONS = pytest.mark.skipif(
    not all(path.is_file() for path in (EPHEMERIS, MOONS, SMALL_MOONS)),
    reason="needs ephemeris.tyd, inner-moons.tyd, and small-moons.tyd in examples/solar-system-ephemeris, "
    "which observer/build.py --fetch downloads",
)


@NEEDS_MOONS
def test_the_54_inner_moons_are_written_within_a_thousandth_of_their_distance_and_turn_in_their_periods():
    container = Container.read(MOONS)
    moons = container.meta["bodies"]
    assert list(moons) == [b.name for b in fetch_moons.INNER_MOONS]
    for body in fetch_moons.INNER_MOONS:
        meta = moons[body.name]
        assert container.array(f"{body.name}/positions").shape == (meta["samples"], 3)
        assert meta["largest_error_km"] <= meta["target_km"] == body.tolerance_km
        assert meta["start"] - 1e-6 <= fetch.days_of(fetch.START) - 3 * meta["step"]
        assert meta["start"] + (meta["samples"] - 4) * meta["step"] + 1e-6 >= fetch.days_of(body.stop)
        assert build.sidereal_period(meta["frame"]) == pytest.approx(body.period_days, rel=2e-3), body.name
    assert sum(body.stop < fetch.STOP for body in fetch_moons.INNER_MOONS) == 11


@NEEDS_MOONS
def test_the_393_small_moons_are_written_with_their_names_over_all_years_within_a_thousandth_of_their_distance():
    container = Container.read(SMALL_MOONS)
    listed = json.loads((EPHEMERIS.parent / "moon-kernels.json").read_text(encoding="utf-8"))["small_moons"]
    sets = container.meta["bodies"]
    written = {(str(t), label) for meta in sets.values() for t, label in zip(meta["targets"], meta["labels"], strict=True)}
    assert written == {(target, re.sub(" 0", " ", label)) for moons in listed.values() for target, label in moons.items()}
    assert {t for meta in sets.values() for t in meta["targets_of_horizons"]} == set(fetch_moons.SMALL_MOONS_OF_HORIZONS)
    assert len(written) == sum(len(meta["targets"]) for meta in sets.values()) == 393
    for name, meta in sets.items():
        assert {fetch_moons.PLANETS[str(target)[0]] for target in meta["targets"]} == {meta["planet"]}
        assert container.array(f"{name}/positions").shape == (len(meta["targets"]), meta["samples"], 3)
        assert meta["largest_error_share"] <= fetch_moons.ORBIT_SHARE
        assert meta["start"] <= fetch.days_of(fetch.START) - 3 * meta["step"]
        assert meta["start"] + (meta["samples"] - 4) * meta["step"] >= fetch.days_of(fetch.STOP)


HORIZONS = json.loads((FIXTURES / "moons.json").read_text(encoding="utf-8"))
MOON_OF_TARGET = {b.target: b for b in (*fetch.BODIES, *fetch_moons.INNER_MOONS)}
SMALL_MOONS_OF_HORIZONS = [target for target in HORIZONS if target not in MOON_OF_TARGET]


@NEEDS_MOONS
@pytest.mark.parametrize("target", SMALL_MOONS_OF_HORIZONS)
def test_a_small_moon_is_where_horizons_places_it(target):
    container, states = Container.read(SMALL_MOONS), np.array(HORIZONS[target])
    name, meta = next((name, meta) for name, meta in container.meta["bodies"].items() if int(target) in meta["targets"])
    y = container.array(f"{name}/positions")[meta["targets"].index(int(target))]
    at = build.positions_at(SimpleNamespace(meta={"bodies": {name: meta}}, array=lambda _: y), name, states[:, 0] - 2451545.0)
    distance = np.linalg.norm(states[:, 1:4], axis=1)
    assert np.all(np.linalg.norm(at - states[:, 1:4], axis=1) <= fetch_moons.ORBIT_SHARE * distance)


@NEEDS_MOONS
@pytest.mark.parametrize("target", [target for target in HORIZONS if target in MOON_OF_TARGET])
def test_a_moon_is_where_horizons_places_it_and_moves_and_tilts_as_in_horizons(target):
    source, body = build.read_input(EPHEMERIS), MOON_OF_TARGET[target]
    states = np.array(HORIZONS[target])
    t, r, v = states[:, 0] - 2451545.0, states[:, 1:4], states[:, 4:7] * fetch.SECONDS_PER_DAY
    distance = np.linalg.norm(r, axis=1)
    half = 1e-3 * body.period_days
    before, at, after = (build.positions_at(source, body.name, t + dt) for dt in (-half, 0.0, half))
    velocity = (after - before) / (2 * half)
    assert np.all(np.linalg.norm(at - r, axis=1) <= 1.05 * fetch_moons.ORBIT_SHARE * distance)
    turn = np.einsum("ij,ij->i", velocity, v) / np.linalg.norm(velocity, axis=1) / np.linalg.norm(v, axis=1)
    assert np.all(np.degrees(np.arccos(np.clip(turn, -1.0, 1.0))) < 0.5)
    ours, theirs = np.cross(at, velocity), np.cross(r, v)
    inclinations = [np.degrees(np.arccos(h[:, 2] / np.linalg.norm(h, axis=1))) for h in (ours, theirs)]
    np.testing.assert_allclose(inclinations[0], inclinations[1], atol=0.1)


IAU_MERIDIANS_AT_URANUS = {
    "cordelia": (127.69, -1074.520573),
    "ophelia": (130.35, -956.406815),
    "bianca": (105.46, -828.391476),
    "cressida": (59.16, -776.581632),
    "desdemona": (95.08, -760.053169),
    "juliet": (302.56, -730.125366),
    "portia": (25.03, -701.486587),
    "rosalind": (314.90, -644.631126),
    "belinda": (297.46, -577.362817),
    "puck": (91.24, -472.545069),
}


@NEEDS_MOONS
@pytest.mark.parametrize("name", IAU_MERIDIANS_AT_URANUS)
def test_an_inner_moon_of_uranus_is_where_voyager_2_saw_it_in_january_1986(name):
    days = fetch.days_of(datetime(1986, 1, 24)) + np.linspace(-1.5, 1.5, 1501)
    axis = build.pole((257.31, -15.18))
    node = np.cross(build.rotation_matrix("x", np.array(-build.OBLIQUITY)) @ np.array([0.0, 0.0, 1.0]), axis)
    node /= np.linalg.norm(node)
    toward = -build.positions_at(build.read_input(EPHEMERIS), name, days)
    seen = np.degrees(np.arctan2(toward @ np.cross(axis, node), toward @ node))
    at_epoch, rate = IAU_MERIDIANS_AT_URANUS[name]
    apart = np.degrees(np.angle(np.exp(1j * np.radians(seen - at_epoch - rate * days)).mean()))
    assert abs(apart) < 2.0


KERNELS = ROOT / "examples" / "solar-system-ephemeris" / "data" / "kernels"
NEEDS_KERNELS = pytest.mark.skipif(
    not all((KERNELS / k["name"]).is_file() for k in json.loads(fetch.KERNELS.read_text(encoding="utf-8"))["kernels"]),
    reason="needs the SPICE kernels of examples/solar-system-ephemeris/kernels.json "
    "in examples/solar-system-ephemeris/data/kernels, which fetch.py downloads",
)


@pytest.fixture(scope="module")
def spice():
    import spiceypy

    spiceypy.kclear()
    fetch.load_kernels(KERNELS)
    yield spiceypy
    spiceypy.kclear()


@NEEDS_EPHEMERIS
@NEEDS_KERNELS
@pytest.mark.usefixtures("spice")
@pytest.mark.parametrize("body", fetch.BODIES, ids=lambda body: body.name)
def test_a_body_read_through_8_samples_of_the_ephemeris_is_within_its_target_of_the_spice_kernels(body):
    container = Container.read(EPHEMERIS)
    target_km = container.meta["bodies"][body.name]["target_km"]
    days = np.random.default_rng(11).uniform(fetch.days_of(fetch.START), fetch.days_of(fetch.STOP), 10_000)
    error = np.linalg.norm(build.positions_at(container, body.name, days) - fetch.position(body, days), axis=1)
    assert error.max() <= target_km


@NEEDS_EPHEMERIS
@NEEDS_KERNELS
def test_the_sun_and_the_earth_of_the_ephemeris_are_those_of_de440s_alone(spice):
    container = Container.read(EPHEMERIS)
    days = np.random.default_rng(13).uniform(fetch.days_of(fetch.START), fetch.days_of(fetch.STOP), 10_000)
    seconds = days * fetch.SECONDS_PER_DAY
    every = {code: np.asarray(spice.spkpos(code, seconds, "ECLIPJ2000", "NONE", "0")[0]) for code in ("10", "399")}
    earth = fetch.position(next(body for body in fetch.BODIES if body.name == "earth"), days)
    spice.kclear()
    spice.furnsh(str(KERNELS / "de440s.bsp"))
    alone = {code: np.asarray(spice.spkpos(code, seconds, "ECLIPJ2000", "NONE", "0")[0]) for code in ("10", "399")}
    spice.kclear()
    fetch.load_kernels(KERNELS)
    for code in ("10", "399"):
        np.testing.assert_array_equal(every[code], alone[code])
    target_km = container.meta["bodies"]["earth"]["target_km"]
    assert np.linalg.norm(earth - (alone["399"] - alone["10"]), axis=1).max() < 1e-6
    assert np.linalg.norm(build.positions_at(container, "earth", days) - (alone["399"] - alone["10"]), axis=1).max() <= target_km


def test_a_kernel_with_another_sha_256_is_refused_and_not_kept(tmp_path, monkeypatch):
    served = tmp_path / "served.bsp"
    served.write_bytes(b"not the kernel")
    listing = tmp_path / "kernels.json"
    kernel = {"name": "k.bsp", "url": served.as_uri(), "sha256": "0" * 64, "bytes": 14}
    listing.write_text(json.dumps({"kernels": [kernel]}), encoding="utf-8")
    monkeypatch.setattr(fetch, "KERNELS", listing)
    with pytest.raises(fetch.KernelError, match=r"the list of kernels names 0{64}"):
        fetch.load_kernels(tmp_path / "kernels")
    assert list((tmp_path / "kernels").iterdir()) == []
