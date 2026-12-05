from __future__ import annotations

import importlib.util
from datetime import datetime
from pathlib import Path

import numpy as np
import pytest

from pytycho.container import Container

ROOT = Path(__file__).resolve().parents[1]
FIXTURES = Path(__file__).resolve().parent / "fixtures" / "solar-system"
EPHEMERIS = ROOT / "examples" / "solar-system" / "ephemeris.tyd"


def _fetch():
    spec = importlib.util.spec_from_file_location("solar_system_fetch", ROOT / "examples" / "solar-system" / "fetch.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


fetch = _fetch()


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


def test_the_mean_orbit_of_an_inclined_circle_sampled_four_times_a_turn_gives_its_rate_and_normal():
    rate, tilt = 2 * np.pi / 0.3, np.radians(30)
    t = np.arange(400) * 0.3 / 4.1
    circle = np.column_stack([np.cos(rate * t), np.sin(rate * t) * np.cos(tilt), np.sin(rate * t) * np.sin(tilt)])
    motion, normal = fetch.mean_orbit(t, 9000.0 * circle)
    assert motion == pytest.approx(rate, rel=1e-12)
    np.testing.assert_allclose(normal, [0.0, -np.sin(tilt), np.cos(tilt)], atol=1e-12)


@pytest.mark.skipif(
    not EPHEMERIS.is_file(), reason="needs examples/solar-system/ephemeris.tyd, written by fetch.py and attached to each GitHub Release"
)
def test_the_written_ephemeris_holds_every_body_in_km_and_days_from_j2000():
    container = Container.read(EPHEMERIS)
    bodies = container.meta["bodies"]
    names = [b[0] for b in fetch.PLANETS + fetch.SMALL_BODIES + fetch.SPACECRAFT + fetch.MOONS]
    assert sorted(bodies) == sorted(names)
    assert container.meta["positions"] == "km"
    for name in names:
        t = container.array(f"{name}/time")
        positions = container.array(f"{name}/positions")
        assert t.dtype == np.float64
        assert positions.dtype == np.float64
        assert positions.shape == (len(t), 3) == (bodies[name]["samples"], 3)
        assert bool(np.all(np.diff(t) > 0))
        assert t[-1] >= fetch.days_of(fetch.STOP)
    earth = np.linalg.norm(container.array("earth/positions"), axis=1) / 1.495978707e8
    assert earth.min() > 0.98
    assert earth.max() < 1.02
    moon = np.linalg.norm(container.array("moon/positions"), axis=1)
    assert moon.min() > 356_000
    assert moon.max() < 407_000
    for name, _, _, period, _ in fetch.MOONS:
        assert 2 * np.pi / bodies[name]["mean_motion"] == pytest.approx(period, rel=2e-3)
    voyager = {flyby["planet"]: flyby["date"][:10] for flyby in bodies["voyager-1"]["flybys"]}
    assert voyager == {"jupiter": "1979-03-05", "saturn": "1980-11-12"}
    assert all("kepler_from" in bodies[name] for name in ("pioneer-10", "pioneer-11", "new-horizons"))
