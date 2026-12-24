from __future__ import annotations

from typing import Any

import numpy as np
import pytest

import pytycho as ty

DEG = np.pi / 180
EPS = 84381.448 / 3600 * DEG
EARTH: dict[str, Any] = {"pole": (0.0, 90 * DEG), "prime_meridian": (190.147 * DEG, 360.9856235 * DEG)}


def ecliptic(alpha: float, delta: float) -> np.ndarray:
    x, y, z = np.cos(delta) * np.cos(alpha), np.cos(delta) * np.sin(alpha), np.sin(delta)
    return np.array([x, np.cos(EPS) * y + np.sin(EPS) * z, -np.sin(EPS) * y + np.cos(EPS) * z])


def globe(id: str, **model) -> tuple[ty.Scene, list[str]]:
    scene = ty.Scene()
    scene.frame("ecl")
    scene.clock("epoch", channels=["t"], frame_count=10, range=[-100.0, 100.0])
    track = scene.body_fixed_frame(id, parent="ecl", clock_span=(-100.0, 100.0), **model)
    scene.body(f"{id}_globe", trajectory=track, frame=id, radius=1.0)
    return scene, [f"{id}_globe"]


def to_ecliptic(scene: ty.Scene, frame: str, point: list[float], days: float) -> np.ndarray:
    tree = scene._tree()
    _, ctx = tree.track_context(f"{frame}_globe", np.array([days]))
    return tree.transform(np.array([point]), frame, "ecl", ctx)[0]


@pytest.mark.parametrize(("alpha0", "delta0"), [(317.68143, 52.88650), (257.311, -15.175)])
def test_the_z_axis_of_the_body_fixed_frame_is_the_pole_of_the_iau_model(alpha0, delta0):
    scene, _ = globe("body", pole=(alpha0 * DEG, delta0 * DEG), prime_meridian=(0.3, 0.1))
    for days in (-50.0, 0.0, 70.0):
        assert np.allclose(to_ecliptic(scene, "body", [0.0, 0.0, 1.0], days), ecliptic(alpha0 * DEG, delta0 * DEG), atol=1e-12)


def test_the_prime_meridian_of_the_earth_faces_the_sun_at_noon_of_j2000_and_turns_east():
    scene, _ = globe("earth", **EARTH)
    north = ecliptic(0.0, 90 * DEG)
    noon = to_ecliptic(scene, "earth", [1.0, 0.0, 0.0], 0.0)
    sun = np.array([np.cos(280.4 * DEG), np.sin(280.4 * DEG), 0.0])
    sun_over_equator = sun - (sun @ north) * north
    subsolar_longitude = np.arctan2(np.cross(noon, sun_over_equator) @ north, noon @ sun_over_equator)
    assert abs(subsolar_longitude) < 2 * DEG
    later = to_ecliptic(scene, "earth", [1.0, 0.0, 0.0], 90 / 360.9856235)
    assert abs(noon @ later) < 1e-9
    assert np.cross(noon, later) @ north == pytest.approx(1.0)


def test_a_libration_is_added_to_the_prime_meridian_between_its_clock_values_and_held_outside_them():
    steady, _ = globe("moon", pole=(0.4, 1.2), prime_meridian=(0.3, 0.1))
    swinging, _ = globe("moon", pole=(0.4, 1.2), prime_meridian=(0.3, 0.1), libration=([-200.0, -40.0, 0.0, 60.0], [0.0, 0.8, -0.6, 0.2]))
    north = ecliptic(0.4, 1.2)
    for days, angle in ((-100.0, 0.5), (-70.0, 0.65), (-40.0, 0.8), (-20.0, 0.1), (0.0, -0.6), (30.0, -0.2), (60.0, 0.2), (90.0, 0.2)):
        before, after = (to_ecliptic(scene, "moon", [1.0, 0.0, 0.0], days) for scene in (steady, swinging))
        assert np.arctan2(np.cross(before, after) @ north, before @ after) == pytest.approx(angle), days
    assert len(steady._sets["spin"].positions[0]) == 2
    assert swinging._sets["spin"].channels[0]["t"].tolist() == [-100.0, -40.0, 0.0, 60.0, 100.0]


def test_a_planet_and_its_moon_share_one_spin_set_and_pass_the_checks():
    scene = ty.Scene()
    ecl = scene.frame("ecl")
    t = np.linspace(0.0, 30.0, 31)
    planets = scene.trajectory_set("planets", frame=ecl, dtype="float64")
    planets.add(np.column_stack([np.cos(t / 58), np.sin(t / 58), 0 * t]), channels={"t": t})
    earth = scene.body("earth", trajectory=(planets, 0))
    earth_c = scene.frame("earth_c", parent=ecl, origin=earth)
    moons = scene.trajectory_set("moons", frame=earth_c, dtype="float64")
    moons.add(np.column_stack([0.01 * np.cos(t / 4.4), 0.01 * np.sin(t / 4.4), 0 * t]), channels={"t": t})
    moon = scene.body("moon", trajectory=(moons, 0))
    moon_c = scene.frame("moon_c", parent=earth_c, origin=moon)
    scene.clock("epoch", channels=["t"], frame_count=30, range=[0.0, 30.0])
    earth_globe = scene.body(
        "earth_globe",
        trajectory=scene.body_fixed_frame("earth_fixed", parent=earth_c, clock_span=(0, 30), **EARTH),
        frame="earth_fixed",
        radius=1e-3,
    )
    moon_spin = scene.body_fixed_frame(
        "moon_fixed",
        parent=moon_c,
        clock_span=(0, 30),
        pole=(269.9949 * DEG, 66.5392 * DEG),
        prime_meridian=(38.3213 * DEG, 13.17635815 * DEG),
    )
    moon_globe = scene.body("moon_globe", trajectory=moon_spin, frame="moon_fixed", radius=3e-4)
    scene.panel(
        "v",
        frame=earth_c,
        reference=ty.reference(planets, 0),
        layers=[ty.body(earth_globe, true_size=True), ty.body(moon_globe, true_size=True)],
        camera={"kind": "3d"},
    )
    scene.show("v", panel="v")
    doc = scene.to_document()
    assert doc["bodies"]["moon_globe"] == {"trajectory": {"set": "spin", "member": 1}, "frame": "moon_fixed", "radius": 3e-4}
    assert doc["frames"]["moon_fixed"] == {"parent": "moon_fixed_equator", "rotation": {"axis": "z", "angle": {"channel": "spin"}}}
    assert scene._sets["spin"].trajectories == 2
    assert all(c.keys() == {"t", "spin"} for c in scene._sets["spin"].channels)


@pytest.mark.parametrize(
    ("kwargs", "message"),
    [
        ({"clock_span": (5.0, 5.0)}, "the clock span of frame 'f' goes from 5.0 to 5.0, not forward"),
        ({"pole": (0.0,)}, "transform: the pole of frame 'f' is a right ascension and a declination"),
        ({"prime_meridian": "W"}, "transform: the prime meridian of frame 'f' is"),
        ({"libration": ([0.0, 0.5], [0.1])}, "transform: the libration of frame 'f' is not a pair of clock values and as many angles"),
        ({"libration": ([0.5, 0.5], [0.1, 0.2])}, "transform: the clock values of the libration of frame 'f' do not increase"),
    ],
)
def test_the_rotation_model_is_checked(kwargs, message):
    scene = ty.Scene()
    scene.frame("ecl")
    with pytest.raises(ty.SceneError, match=message):
        scene.body_fixed_frame("f", parent="ecl", clock_channel="t", **{"clock_span": (0.0, 1.0), **EARTH, **kwargs})


def test_the_clock_channel_is_read_from_the_clock_or_given():
    scene = ty.Scene()
    scene.frame("ecl")
    with pytest.raises(ty.SceneError, match="body-trajectory: frame 'f' needs a clock channel, and the scene does not have a clock yet"):
        scene.body_fixed_frame("f", parent="ecl", clock_span=(0.0, 1.0), **EARTH)
    scene.body_fixed_frame("f", parent="ecl", clock_span=(0.0, 1.0), clock_channel="d", **EARTH)
    assert scene._sets["spin"].channels[0].keys() == {"d", "spin"}
