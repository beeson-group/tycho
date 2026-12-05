from __future__ import annotations

import numpy as np
import pytest

import pytycho as ty
from test_scene import assert_writes_the_corpus_scene

T = np.linspace(0.0, 1.0, 9)


def light_scene(*, light: str | None = "sun", globe_after: str | None = None) -> ty.Scene:
    scene = ty.Scene(light=light)
    ecl = scene.frame("ecl")
    planets = scene.trajectory_set("planets", frame=ecl, dtype="float64")
    planets.add(np.stack([np.cos(2 * np.pi * T), np.sin(2 * np.pi * T), 0 * T], axis=1), channels={"t": T})
    planets.describe("t", interp="linear")
    spin = scene.trajectory_set("spin", frame=ecl, dtype="float64")
    spin.add(np.zeros((2, 3)), channels={"t": np.array([0.0, 1.0]), "spin": np.array([0.0, 10 * np.pi])})
    spin.describe("t", interp="linear")
    spin.describe("spin", interp="linear")
    sun = scene.body("sun", frame=ecl, position=[0.0, 0.0, 0.0], radius=0.1)
    planet = scene.body("planet", trajectory=(planets, 0), radius=0.05)
    planet_c = scene.frame("planet_c", parent=ecl, origin=planet)
    fixed = scene.frame("planet_fixed", parent=planet_c, rotation=ty.rotation("z", ty.channel("spin")))
    globe = scene.body("globe", trajectory=(spin, 0), frame=fixed, radius=0.05, after=globe_after)
    rock = scene.body("rock", frame=ecl, position=[0.0, 2.0, 0.0], radius=0.02)
    scene.clock("epoch", channels=["t"], frame_count=32, range=[0.0, 1.0])
    ref = ty.reference(planets, 0)
    layers = [ty.body(b, true_size=True) for b in (sun, planet, globe, rock)]
    scene.panel("full", frame=ecl, reference=ref, layers=layers, camera={"kind": "3d"})
    scene.panel("planet", frame=planet_c, reference=ref, layers=layers, camera={"kind": "3d"})
    scene.panel("flat", frame=planet_c, reference=ref, layers=layers, camera={"kind": "2d", "plane": "xy"})
    scene.show("p1", panel="full")
    return scene


def test_the_api_writes_the_corpus_scene():
    doc = light_scene().to_document()
    assert doc["light"] == "sun"
    assert doc["requires"] == ["bodies.radius", "bodies.trajectory", "bodies.light"]
    assert_writes_the_corpus_scene(light_scene(), "light")


def test_a_scene_without_a_light_writes_no_light():
    doc = light_scene(light=None).to_document()
    assert "light" not in doc
    assert "bodies.light" not in doc["requires"]


@pytest.mark.parametrize(
    ("kwargs", "message"),
    [
        ({"light": "gone"}, "light: the light is body 'gone', which is not declared"),
        ({"light": "globe", "globe_after": "hidden"}, "light: the light is body 'globe', which can be hidden"),
        ({"light": "not an id"}, "identifier: the light 'not an id' does not match"),
    ],
)
def test_a_light_that_breaks_the_rule_is_refused(kwargs, message):
    with pytest.raises(ty.SceneError, match=message):
        light_scene(**kwargs).to_document()


def test_the_light_may_be_given_as_a_body():
    scene = ty.Scene()
    ecl = scene.frame("ecl")
    sun = scene.body("sun", frame=ecl, position=[0.0, 0.0, 0.0])
    assert ty.Scene(light=sun).light == "sun"


def lamp_scene(camera: dict, *, camera_switch: bool = True) -> ty.Scene:
    scene = ty.Scene(light="lamp")
    ecl = scene.frame("ecl")
    planets = scene.trajectory_set("planets", frame=ecl, dtype="float64")
    planets.add(np.stack([np.cos(2 * np.pi * T), np.sin(2 * np.pi * T), 0 * T], axis=1), channels={"t": T})
    planets.describe("t", interp="linear")
    planet = scene.body("planet", trajectory=(planets, 0), radius=0.05)
    planet_c = scene.frame("planet_c", parent=ecl, origin=planet)
    fixed = scene.frame("planet_fixed", parent=planet_c, rotation=ty.rotation("z", ty.channel("spin")))
    scene.body("lamp", frame=fixed, position=[1.0, 0.0, 0.0])
    scene.clock("epoch", channels=["t"], frame_count=32, range=[0.0, 1.0])
    layers = [ty.body(planet, true_size=True)]
    scene.panel("view", frame=planet_c, reference=ty.reference(planets, 0), layers=layers, camera=camera, camera_switch=camera_switch)
    scene.show("p1", panel="view")
    return scene


@pytest.mark.parametrize("camera", [{"kind": "3d"}, {"kind": "2d", "plane": "xy"}])
def test_a_panel_that_can_be_shown_under_a_3d_camera_needs_the_channels_of_the_light(camera):
    with pytest.raises(ty.SceneError, match=r"light: panel 'view': trajectory set 'planets' lacks \['spin'\] for the light 'lamp'"):
        lamp_scene(camera).to_document()


def test_a_panel_that_is_only_shown_under_a_2d_camera_does_not_need_the_channels_of_the_light():
    assert lamp_scene({"kind": "2d", "plane": "xy"}, camera_switch=False).to_document()["light"] == "lamp"
