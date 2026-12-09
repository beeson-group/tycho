from __future__ import annotations

import numpy as np
import pytest

import pytycho as ty
from pytycho.container import Container

START, STEP, M = -10227.5, 1 / 1440, 12


def uniform_scene(*, samples: int = M, periodic: bool = False, interpolation: str = "lagrange-8", stored_time: bool = False):
    scene = ty.Scene()
    ecl = scene.frame("ecl")
    spin = scene.frame("spin", parent=ecl, rotation=ty.rotation("z", ty.channel("phase")))
    uniform = {"phase": (0.3, 0.05)} if stored_time else {"t": (START, STEP), "phase": (0.3, 0.05)}
    spun = scene.trajectory_set(
        "spun", frame=spin, dtype="float64", periodic=periodic, interpolation=interpolation, uniform_channels=uniform
    )
    x = np.arange(samples, dtype=np.float64)
    spun.add(np.stack([np.cos(x), np.sin(x), 0 * x], axis=1), channels={"t": START + x * STEP} if stored_time else {})
    body = scene.body("b", trajectory=(spun, 0))
    scene.clock("epoch", channels=["t"], frame_count=44, range=[START, START + (samples - 1) * STEP])
    scene.panel("p", frame=ecl, reference=ty.reference(spun, 0), layers=[ty.body(body, trail=0.25)], camera={"kind": "3d"})
    return scene


def test_a_uniform_channel_is_written_as_start_and_step_without_an_array():
    scene = uniform_scene()
    doc = scene.to_document()
    spec = doc["trajectory_sets"]["spun"]
    assert spec["channels"] == {"t": {"start": START, "step": STEP}, "phase": {"start": 0.3, "step": 0.05}}
    assert spec["interpolation"] == "lagrange-8"
    assert doc["requires"] == ["bodies.trajectory", "trajectory_sets.interpolation", "channels.uniform"]
    assert sorted(Container(scene.to_container()).names) == ["spun/offsets", "spun/positions"]


def test_a_linear_set_writes_no_interpolation():
    doc = uniform_scene(interpolation="linear").to_document()
    assert "interpolation" not in doc["trajectory_sets"]["spun"]
    assert doc["requires"] == ["bodies.trajectory", "channels.uniform"]


@pytest.mark.parametrize(
    ("kwargs", "message"),
    [
        ({"samples": 7}, "lagrange-8: trajectory set 'spun' is read through 8 samples, and trajectories [0] have fewer than 8"),
        ({"periodic": True}, "lagrange-8: trajectory set 'spun' is read through 8 samples and is periodic"),
        (
            {"stored_time": True},
            "lagrange-8: trajectory set 'spun' is read through 8 samples, and its clock channels ['t'] are not uniform",
        ),
    ],
)
def test_a_set_read_through_8_samples_is_checked(kwargs, message):
    with pytest.raises(ty.SceneError, match=message.replace("[", r"\[").replace("]", r"\]")):
        uniform_scene(**kwargs).to_document()


def test_a_uniform_channel_has_a_step_that_is_not_zero():
    scene = ty.Scene()
    ecl = scene.frame("ecl")
    with pytest.raises(ty.SceneError, match="uniform-channel: channel 't' of trajectory set 's' has a step of zero"):
        scene.trajectory_set("s", frame=ecl, uniform_channels={"t": (0.0, 0.0)})


def test_a_uniform_channel_is_not_given_an_array():
    scene = ty.Scene()
    s = scene.trajectory_set("s", frame=scene.frame("ecl"), uniform_channels={"t": (0.0, 1.0)})
    with pytest.raises(ty.SceneError, match="uniform-channel: channel 't' of trajectory set 's' is uniform, and it is given an array"):
        s.add(np.zeros((3, 3)), channels={"t": [0.0, 1.0, 2.0]})


def test_a_set_with_a_uniform_channel_is_not_thinned():
    scene = ty.Scene()
    s = scene.trajectory_set("s", frame=scene.frame("ecl"), uniform_channels={"t": (0.0, 1.0)})
    s.add(np.zeros((3, 3)))
    with pytest.raises(ty.SceneError, match="uniform-channel: trajectory set 's' has uniform channels, which thinning would break"):
        s.thin(2)
