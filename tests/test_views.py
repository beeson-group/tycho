from __future__ import annotations

from typing import Any

import numpy as np
import pytest

import pytycho as ty
from test_corpus import _generate
from test_scene import assert_writes_the_corpus_scene

_png = _generate()._png

T = np.linspace(0.0, 1.0, 9)
SUN_IMAGE = _png([[(250, 200, 60, 255)]])
PLANET_IMAGE = _png([[(60, 120, 220, 255)]])


def views_scene(*, planet_camera: str = "3d", sun_image: bool = True, views: list | None = None, speed: float = 0.25):
    scene = ty.Scene()
    ecl = scene.frame("ecl")
    planets = scene.trajectory_set("planets", frame=ecl, dtype="float64")
    planets.add(np.stack([np.cos(2 * np.pi * T), np.sin(2 * np.pi * T), 0 * T], axis=1), channels={"t": T})
    planets.describe("t", interp="linear")
    sun = scene.body("sun", frame=ecl, position=[0.0, 0.0, 0.0], image=SUN_IMAGE if sun_image else None)
    planet = scene.body("planet", trajectory=(planets, 0), image=PLANET_IMAGE)
    planet_c = scene.frame("planet_c", parent=ecl, origin=planet)
    scene.clock("epoch", channels=["t"], frame_count=32, range=[0.0, 1.0])
    ref = ty.reference(planets, 0)
    scene.panel("full", frame=ecl, reference=ref, layers=[ty.body(sun), ty.body(planet)], camera={"kind": "3d"})
    camera = {"kind": "3d"} if planet_camera == "3d" else {"kind": "2d", "plane": "xy"}
    scene.panel("planet", frame=planet_c, reference=ref, layers=[ty.body(planet), ty.body(sun)], camera=camera, speed=speed)
    scene.views_control(views if views is not None else [("full", sun), ("planet", planet)])
    scene.playback()
    scene.show("p1", panel="full")
    return scene


def test_the_api_writes_the_corpus_scene():
    doc = views_scene().to_document()
    assert doc["requires"] == ["controls.views", "bodies.trajectory"]
    assert doc["controls"][0] == {
        "kind": "views",
        "label": "View",
        "views": [{"panel": "full", "body": "sun"}, {"panel": "planet", "body": "planet"}],
    }
    assert doc["panels"]["planet"]["speed"] == 0.25
    assert "speed" not in doc["panels"]["full"]
    assert_writes_the_corpus_scene(views_scene(), "views")


@pytest.mark.parametrize(
    ("kwargs", "rule"),
    [
        ({"sun_image": False}, "views-control: the view of panel 'full' is drawn as body 'sun', which does not have an image"),
        ({"planet_camera": "xy"}, "views-control: a view shows panel 'planet', which does not have a 3d camera"),
        ({"views": [("full", "sun"), ("gone", "planet")]}, "views-control: a view shows panel 'gone', which is not declared"),
        ({"views": [("full", "sun"), ("full", "planet")]}, "views-control: two views show panel 'full'"),
        (
            {"views": [("full", "sun"), ("planet", "moon")]},
            "views-control: the view of panel 'planet' is drawn as body 'moon', which is not declared",
        ),
    ],
)
def test_the_rules_of_the_corpus_rejections_are_checked_when_a_scene_is_written(kwargs, rule):
    with pytest.raises(ty.SceneError, match=rule):
        views_scene(**kwargs).to_document()


def test_a_views_control_has_two_views_and_a_panel_a_speed_above_zero():
    with pytest.raises(ty.SceneError, match="views-control: a views control has 1 views, not two or more"):
        views_scene(views=[("full", "sun")])
    with pytest.raises(ty.SceneError, match="views-control: a view is"):
        views_scene(views=[("full", "sun"), "planet"])
    with pytest.raises(ty.SceneError, match=r"panel-speed: the speed of panel 'planet' is 0\.0, not positive"):
        views_scene(speed=0)


MOON_IMAGE = _png([[(200, 200, 200, 255)]])


def inner_views_scene(*, moon2_camera: str = "3d", moon2_image: bool = True, inner: Any = None):
    scene = ty.Scene()
    ecl = scene.frame("ecl")
    planets = scene.trajectory_set("planets", frame=ecl, dtype="float64")
    planets.add(np.stack([np.cos(2 * np.pi * T), np.sin(2 * np.pi * T), 0 * T], axis=1), channels={"t": T})
    planets.describe("t", interp="linear")
    sun = scene.body("sun", frame=ecl, position=[0.0, 0.0, 0.0], image=SUN_IMAGE)
    planet = scene.body("planet", trajectory=(planets, 0), image=PLANET_IMAGE)
    planet_c = scene.frame("planet_c", parent=ecl, origin=planet)
    moon = scene.body("moon", frame=planet_c, position=[0.1, 0.0, 0.0], image=MOON_IMAGE)
    moon2 = scene.body("moon2", frame=planet_c, position=[0.0, 0.2, 0.0], image=MOON_IMAGE if moon2_image else None)
    moon_c = scene.frame("moon_c", parent=planet_c, origin=moon)
    moon2_c = scene.frame("moon2_c", parent=planet_c, origin=moon2)
    scene.clock("epoch", channels=["t"], frame_count=32, range=[0.0, 1.0])
    ref = ty.reference(planets, 0)
    scene.panel("full", frame=ecl, reference=ref, layers=[ty.body(sun), ty.body(planet)], camera={"kind": "3d"})
    layers = [ty.body(planet), ty.body(moon), ty.body(moon2), ty.body(sun)]
    scene.panel("planet", frame=planet_c, reference=ref, layers=layers, camera={"kind": "3d"}, speed=0.25)
    scene.panel(
        "moon", frame=moon_c, reference=ref, layers=[ty.body(moon), ty.body(planet), ty.body(sun)], camera={"kind": "3d"}, speed=0.125
    )
    camera = {"kind": "3d"} if moon2_camera == "3d" else {"kind": "2d", "plane": "xy"}
    scene.panel("moon2", frame=moon2_c, reference=ref, layers=[ty.body(moon2), ty.body(planet), ty.body(sun)], camera=camera, speed=0.125)
    scene.views_control([("full", sun), ("planet", planet, inner if inner is not None else [("moon", moon), ("moon2", moon2)])])
    scene.playback()
    scene.show("p1", panel="full")
    return scene


def test_the_api_writes_the_corpus_scene_with_inner_views():
    doc = inner_views_scene().to_document()
    assert doc["requires"] == ["controls.views", "controls.inner_views", "bodies.trajectory"]
    assert doc["controls"][0]["views"][1] == {
        "panel": "planet",
        "body": "planet",
        "views": [{"panel": "moon", "body": "moon"}, {"panel": "moon2", "body": "moon2"}],
    }
    assert "views" not in doc["controls"][0]["views"][0]
    assert_writes_the_corpus_scene(inner_views_scene(), "inner-views")


@pytest.mark.parametrize(
    ("kwargs", "rule"),
    [
        ({"moon2_image": False}, "views-control: the view of panel 'moon2' is drawn as body 'moon2', which does not have an image"),
        ({"moon2_camera": "xy"}, "views-control: a view shows panel 'moon2', which does not have a 3d camera"),
        ({"inner": [("moon", "moon"), ("gone", "moon2")]}, "views-control: a view shows panel 'gone', which is not declared"),
        ({"inner": [("moon", "moon"), ("full", "moon2")]}, "views-control: two views show panel 'full'"),
        ({"inner": [("moon", "moon"), ("planet", "moon2")]}, "views-control: two views show panel 'planet'"),
        ({"inner": [("moon", "moon"), ("moon", "moon2")]}, "views-control: two views show panel 'moon'"),
    ],
)
def test_the_rules_of_the_inner_views_rejections_are_checked_when_a_scene_is_written(kwargs, rule):
    with pytest.raises(ty.SceneError, match=rule):
        inner_views_scene(**kwargs).to_document()


def test_an_inner_view_does_not_have_inner_views_and_a_list_of_inner_views_is_not_empty():
    with pytest.raises(ty.SceneError, match="views-control: the view of panel 'planet' has 0 inner views, not one or more"):
        inner_views_scene(inner=[])
    with pytest.raises(
        ty.SceneError, match=r"views-control: the inner view \('moon', 'moon', \[\('moon2', 'moon2'\)\]\) has inner views of its own"
    ):
        inner_views_scene(inner=[("moon", "moon", [("moon2", "moon2")])])
    with pytest.raises(ty.SceneError, match="views-control: the inner views of panel 'planet' are 'moon', not a list of"):
        inner_views_scene(inner="moon")
    with pytest.raises(ty.SceneError, match="views-control: a view is"):
        views_scene(views=[("full", "sun"), ("planet", "planet", [], "x")])
