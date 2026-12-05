from __future__ import annotations

import numpy as np
import pytest

import pytycho as ty
from pytycho._frames import Context
from test_scene import assert_writes_the_corpus_scene

P, GAMMA = 0.25, 0.15
T_PLANET = np.linspace(0.0, 1.0, 9)
T_MOON = np.linspace(0.0, 1.0, 17)
T_CRAFT = np.array([0.25, 0.5, 0.75])


def moons_scene(
    *,
    clock: str = "epoch",
    clock_channels: tuple[str, ...] = ("t", "tau"),
    moon_channels: tuple[str, ...] = ("t", "tau", "theta"),
    member: int = 0,
    origin_after: str | None = None,
    moon_set: str = "moons",
):
    scene = ty.Scene()
    ecl = scene.frame("ecl")
    planets = scene.trajectory_set("planets", frame=ecl, dtype="float64")
    planets.add(
        np.round(np.stack([np.cos(2 * np.pi * T_PLANET), np.sin(2 * np.pi * T_PLANET), 0 * T_PLANET], axis=1), 12) + 0.0,
        channels={"t": T_PLANET, "tau": 4 * T_PLANET - 1},
    )
    planets.describe("t", interp="linear")
    planets.describe("tau", interp="linear")
    planet = scene.body("planet", trajectory=(planets, 0), after=origin_after)
    planet_c = scene.frame("planet_c", parent=ecl, origin=planet)
    moon_mean = scene.frame("moon_mean", parent=planet_c, rotation=ty.rotation("z", ty.channel("theta")))
    l1_frame = scene.frame("moon_l1", parent=moon_mean, scale=1 / (1 - GAMMA))
    l4_frame = scene.frame("moon_l4", parent=moon_mean, rotation=ty.rotation("z", -np.pi / 3))
    moons = scene.trajectory_set("moons", frame=moon_mean, dtype="float64")
    channels = {"t": T_MOON, "tau": 4 * T_MOON - 1, "theta": -2 * np.pi * T_MOON / P}
    moons.add(np.tile([0.01, 0.0, 0.0], (len(T_MOON), 1)), channels={c: channels[c] for c in moon_channels})
    for c in moon_channels:
        moons.describe(c, interp="linear")
    craft = scene.trajectory_set("craft", frame=ecl, dtype="float64")
    craft.add(np.array([[0.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 2.0, 0.0]]), channels={"t": T_CRAFT, "tau": 4 * T_CRAFT - 1})
    craft.describe("t", interp="linear")
    craft.describe("tau", interp="linear")
    sun = scene.body("sun", frame=ecl, position=[0.0, 0.0, 0.0])
    moon = scene.body("moon", trajectory=(moon_set, member))
    l1 = scene.body("l1", trajectory=(moons, 0), frame=l1_frame)
    l4 = scene.body("l4", trajectory=(moons, 0), frame=l4_frame)
    probe = scene.body("probe", trajectory=(craft, 0), before="hidden", after="hidden")
    beacon = scene.body("beacon", trajectory=(craft, 0))
    if clock == "epoch":
        scene.clock("epoch", channels=list(clock_channels), frame_count=32, range=[0.0, 1.0])
    else:
        scene.clock("fraction", channels=list(clock_channels), frame_count=32)
    ref = ty.reference(planets, 0)
    scene.panel("ecl", frame=ecl, reference=ref, layers=[ty.body(planet), ty.body(moon), ty.body(probe)], camera={"kind": "3d"})
    scene.panel(
        "planet",
        frame=planet_c,
        reference=ref,
        layers=[ty.body(moon, trail=0.125), ty.body(l1), ty.body(l4), ty.body(sun)],
        camera={"kind": "3d"},
    )
    late = ty.reference(craft, 0)
    scene.panel(
        "late",
        frame=planet_c,
        reference=late,
        layers=[ty.body(sun, trail=0.5), ty.label("Sun", {"point": [0.0, 0.0, 0.0], "frame": "ecl"})],
        camera={"kind": "3d"},
    )
    scene.panel("clamp", frame=ecl, reference=late, layers=[ty.body(beacon), ty.body(probe)], camera={"kind": "3d"})
    scene.show("a", panel="ecl")
    scene.show("b", panel="planet")
    scene.layout(ty.split("row", 0.5, "a", "b"))
    return scene


def test_the_api_writes_the_corpus_scene():
    scene = moons_scene()
    assert scene.to_document()["requires"] == ["layers.label", "bodies.trajectory"]
    assert scene.to_document()["bodies"]["l1"] == {"trajectory": {"set": "moons", "member": 0}, "frame": "moon_l1"}
    assert_writes_the_corpus_scene(scene, "body-trajectory")


@pytest.mark.parametrize(
    ("kwargs", "rule"),
    [
        ({"clock": "fraction"}, "body-trajectory: body 'planet' has a trajectory, and the clock is not in epoch mode"),
        (
            {"moon_channels": ("tau", "theta")},
            "body-trajectory: body 'moon' moves along trajectory set 'moons', which lacks clock channels",
        ),
        (
            {"moon_channels": ("t", "theta")},
            r"body-trajectory: body 'moon' moves along trajectory set 'moons', which lacks clock channels \['tau'\]",
        ),
        (
            {"clock_channels": ("@index", "t", "tau")},
            "body-trajectory: body 'planet' has a trajectory, and the first clock channel is @index",
        ),
        ({"moon_set": "gone"}, "body-trajectory: body 'moon' moves along trajectory set 'gone', which is not declared"),
        ({"member": 1}, "body-trajectory: body 'moon' moves along trajectory set 'moons', which has 1 trajectories"),
        ({"origin_after": "hidden"}, "body-context: frame 'planet_c' has its origin at body 'planet', which can be hidden"),
        ({"moon_channels": ("t", "tau")}, "transform-channels: panel 'planet': trajectory set 'moons' lacks"),
    ],
)
def test_the_rules_of_the_corpus_rejections_are_checked_when_a_scene_is_written(kwargs, rule):
    with pytest.raises(ty.SceneError, match=rule):
        moons_scene(**kwargs).to_document()


def test_a_body_has_a_position_or_a_trajectory():
    scene = ty.Scene()
    ecl = scene.frame("ecl")
    with pytest.raises(ty.SceneError, match="body: body 'a' has neither a position nor a trajectory"):
        scene.body("a", frame=ecl)
    with pytest.raises(ty.SceneError, match="body: body 'b' has both a position and a trajectory"):
        scene.body("b", frame=ecl, position=[0, 0, 0], trajectory=("s", 0))
    for before, after in (("hidden", None), (None, "hidden"), ("clamp", None), (None, "clamp"), ("hidden", "hidden")):
        with pytest.raises(ty.SceneError, match="body-trajectory: body 'c' has a before or an after but not a trajectory"):
            scene.body("c", frame=ecl, position=[0, 0, 0], before=before, after=after)
    with pytest.raises(ty.SceneError, match="body-trajectory: the after of body 'd' is 'gone', not clamp or hidden"):
        scene.body("d", trajectory=("s", 0), after="gone")
    with pytest.raises(ty.SceneError, match="body-trajectory: the member of the trajectory of body 'e' is -1, not an index"):
        scene.body("e", trajectory=("s", -1))


def test_the_frame_tree_interpolates_a_moon_before_its_turning_frame():
    tree = moons_scene()._tree()
    t = np.array([1 / 32, 3 / 32])
    ctx = Context({}, {"t": t}.get, len(t))
    moon = tree.body_position("moon", "planet_c", ctx)
    assert np.allclose(np.hypot(moon[:, 0], moon[:, 1]), 0.01, rtol=1e-12)
    assert np.allclose(moon[:, 0] + 1j * moon[:, 1], 0.01 * np.exp(2j * np.pi * t / P))
    l4 = tree.body_position("l4", "planet_c", ctx)
    assert np.allclose(l4[:, 0] + 1j * l4[:, 1], 0.01 * np.exp(1j * (2 * np.pi * t / P + np.pi / 3)))


def test_a_set_in_a_frame_about_a_body_with_a_trajectory_is_thinned_in_the_root_frame():
    scene = moons_scene()
    kept = scene._sets["moons"].thin(5, frames=["ecl"])
    assert kept[0][0] == 0
    assert kept[0][-1] == len(T_MOON) - 1
