from __future__ import annotations

import numpy as np
import pytest

import pytycho as ty
from test_scene import assert_writes_the_corpus_scene

T = np.linspace(0.0, 1.0, 9)
CIRCLE = np.round(np.stack([np.cos(2 * np.pi * T), np.sin(2 * np.pi * T), 0 * T], axis=1), 12) + 0.0


def ray_scene(*, light: str | None = "sun", body: str = "planet", spin: bool = False) -> ty.Scene:
    scene = ty.Scene(light=light)
    ecl = scene.frame("ecl")
    planets = scene.trajectory_set("planets", frame=ecl, dtype="float64")
    planets.add(CIRCLE, channels={"t": T})
    planets.describe("t", interp="linear")
    probes = scene.trajectory_set("probes", frame=ecl, dtype="float64")
    probes.add(np.array([[2.0, 0.0, 0.0], [3.0, 0.0, 0.0]]), channels={"t": np.array([0.0, 0.5])})
    probes.describe("t", interp="linear")
    scene.body("sun", frame=ecl, position=[0.0, 0.0, 0.0])
    planet = scene.body("planet", trajectory=(planets, 0))
    planet_c = scene.frame("planet_c", parent=ecl, origin=planet)
    rock = scene.body("rock", frame=ecl, position=[0.0, 2.0, 0.0])
    probe = scene.body("probe", trajectory=(probes, 0), after="hidden")
    if spin:
        turning = scene.frame("turning", parent=ecl, rotation=ty.rotation("z", ty.channel("spin")))
        scene.body("lamp", frame=turning, position=[1.0, 0.0, 0.0])
    scene.clock("epoch", channels=["t"], frame_count=32, range=[0.0, 1.0])
    ref = ty.reference(planets, 0)
    layers = [ty.ray(body if body != "planet" else planet), ty.ray(rock), ty.ray(probe)]
    scene.panel("full", frame=ecl, reference=ref, layers=layers, camera={"kind": "3d"})
    scene.panel("planet", frame=planet_c, reference=ref, layers=layers, camera={"kind": "3d"})
    scene.panel("flat", frame=planet_c, reference=ref, layers=layers, camera={"kind": "2d", "plane": "xy"})
    scene.show("p1", panel="full")
    return scene


def test_the_api_writes_the_corpus_scene():
    doc = ray_scene().to_document()
    assert doc["panels"]["full"]["layers"][0] == {"kind": "ray", "body": "planet"}
    assert doc["requires"] == ["layers.ray", "bodies.trajectory", "bodies.light"]
    assert_writes_the_corpus_scene(ray_scene(), "ray")


def test_a_ray_layer_keeps_its_toggle_and_opacity():
    scene = ty.Scene()
    shown = scene.toggle("shown", default=True)
    assert ty.ray("planet", visible=shown, opacity=0.5) == {"kind": "ray", "body": "planet", "visible": {"input": "shown"}, "opacity": 0.5}


@pytest.mark.parametrize(
    ("kwargs", "message"),
    [
        ({"light": None}, "ray: a ray layer of panel 'full' is drawn in a scene without a light"),
        ({"body": "gone"}, "ray: a ray layer of panel 'full' starts at 'gone', which is not a body"),
        ({"body": "sun"}, "ray: a ray layer of panel 'full' starts at 'sun', which is the light"),
        (
            {"light": "lamp", "spin": True},
            r"ray: panel 'full': trajectory set 'planets' lacks \['spin'\] for the light 'lamp' on body 'rock'",
        ),
    ],
)
def test_a_ray_layer_that_breaks_the_rule_is_refused(kwargs, message):
    with pytest.raises(ty.SceneError, match=message):
        ray_scene(**kwargs).to_document()


@pytest.mark.parametrize(("value", "message"), [(2.0, r"opacity"), (None, "identifier")])
def test_a_ray_layer_with_a_wrong_value_is_refused(value, message):
    with pytest.raises(ty.SceneError, match=message):
        ty.ray("planet", opacity=value) if value is not None else ty.ray("not an id")
