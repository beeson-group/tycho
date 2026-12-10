from __future__ import annotations

import numpy as np
import pytest

import pytycho as ty
from pytycho._frames import Context

MU = 0.1
T = np.linspace(0.0, 4.0, 401)
LOOP_TAU = np.linspace(0.0, 2 * np.pi, 9)


def circle(t: np.ndarray) -> np.ndarray:
    return np.stack([2 * np.cos(t), 2 * np.sin(t), 0 * t], axis=1)


def pair_scene(*, since: float | None = 1.0, clock_frame: str = "c", primary_after: str | None = None, at: float = 2.5) -> ty.Scene:
    scene = ty.Scene()
    ecl = scene.frame("ecl")
    still = scene.trajectory_set("still", frame=ecl, dtype="float64")
    still.add(np.zeros((len(T), 3)), channels={"t": T})
    still.describe("t", interp="linear")
    moving = scene.trajectory_set("moving", frame=ecl, dtype="float64")
    moving.add(circle(T), channels={"t": T})
    moving.describe("t", interp="linear")
    primary = scene.body("primary", trajectory=(still, 0), after=primary_after)
    secondary = scene.body("secondary", trajectory=(moving, 0))
    c = scene.frame("c", parent=ecl, pair=ty.pair(primary, secondary, mu=MU))
    scene.frame("cf", parent=ecl, pair=ty.pair(primary, secondary, at=at))
    loop = scene.trajectory_set("loop", frame=c, dtype="float64", periodic=True)
    loop.add(np.stack([1 - MU + 0.1 * np.cos(LOOP_TAU), 0.1 * np.sin(LOOP_TAU), 0 * LOOP_TAU], axis=1), channels={"tau": LOOP_TAU})
    loop.describe("tau", interp="linear")
    m = scene.body("m", frame=c, position=[1 - MU, 0.0, 0.0])
    scene.clock("epoch", channels=["t"], frame_count=40, range=[0.0, 4.0])
    clock = ty.layer_clock("tau", frame=clock_frame, since=since)
    scene.panel(
        "p",
        frame=ecl,
        reference=ty.reference(moving, 0),
        layers=[ty.body(m), ty.trajectories(loop, head=True, read_from="reference", clock=clock)],
        camera={"kind": "3d"},
    )
    scene.show("a", panel="p")
    return scene


def test_a_pair_frame_is_written_with_its_feature():
    doc = pair_scene().to_document()
    assert doc["frames"]["c"] == {"parent": "ecl", "pair": {"primary": "primary", "secondary": "secondary", "mu": MU}}
    assert doc["frames"]["cf"]["pair"]["at"] == 2.5
    assert "frames.pair" in doc["requires"]
    assert doc["panels"]["p"]["layers"][1]["clock"] == {"channel": "tau", "frame": "c", "since": 1.0}


def test_the_frame_tree_puts_the_secondary_at_one_minus_mu_and_turns_with_the_line_of_the_pair():
    tree = pair_scene()._tree()
    t = np.array([0.3, 1.7, 3.2])
    ctx = Context({}, {"t": t}.get, len(t))
    points = np.array([[1 - MU, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]])
    for point, expected in (
        (points[0], circle(t)),
        (points[1], MU * circle(t) + 2 * np.stack([-np.sin(t), np.cos(t), 0 * t], axis=1)),
        (points[2], MU * circle(t) + np.array([0.0, 0.0, 2.0])),
    ):
        moved = tree.transform(np.tile(point, (len(t), 1)), "c", "ecl", ctx)
        assert np.allclose(moved, expected, atol=1e-3)
    back = tree.transform(circle(t), "ecl", "c", ctx)
    assert np.allclose(back, [[1 - MU, 0.0, 0.0]] * len(t), atol=1e-3)


def test_a_frozen_pair_frame_keeps_its_axes_and_its_origin_at_the_primary():
    tree = pair_scene()._tree()
    t = np.array([0.3, 3.2])
    ctx = Context({}, {"t": t}.get, len(t))
    moved = tree.transform(np.array([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]), "cf", "ecl", ctx)
    assert np.allclose(moved, [circle(np.array([2.5]))[0], 2 * np.array([-np.sin(2.5), np.cos(2.5), 0.0])], atol=1e-3)


def test_a_pair_takes_one_of_mu_and_at():
    with pytest.raises(ty.SceneError, match="pair-frame: a pair gives neither of mu and at"):
        ty.pair("a", "b")
    with pytest.raises(ty.SceneError, match="pair-frame: a pair gives both of mu and at"):
        ty.pair("a", "b", mu=0.1, at=1.0)
    with pytest.raises(ty.SceneError, match=r"pair-frame: the mu of a pair is 1, outside \[0, 1\)"):
        ty.pair("a", "b", mu=1)
    with pytest.raises(ty.SceneError, match="pair-frame: the primary and the secondary of a pair are both 'a'"):
        ty.pair("a", "a", mu=0.1)


def test_a_pair_frame_has_a_parent_declared_bodies_and_no_other_edge():
    scene = ty.Scene()
    ecl = scene.frame("ecl")
    scene.body("a", frame=ecl, position=[0.0, 0.0, 0.0])
    with pytest.raises(ty.SceneError, match="pair-frame: frame 'c' is built from body 'b', which is not declared"):
        scene.frame("c", parent=ecl, pair=ty.pair("a", "b", mu=0.1))
    scene.body("b", frame=ecl, position=[1.0, 0.0, 0.0])
    with pytest.raises(ty.SceneError, match="pair-frame: frame 'd' is built from a pair, and needs a parent and no origin"):
        scene.frame("d", parent=ecl, origin=[1.0, 0.0, 0.0], pair=ty.pair("a", "b", mu=0.1))


@pytest.mark.parametrize(
    ("kwargs", "rule"),
    [
        ({"since": 5.0}, r"pair-angle: the since 5.0 of a layer clock is outside the span \[0.0, 4.0\] of frame 'c'"),
        ({"clock_frame": "ecl"}, "layer-clock: the clock of a layer reads the angle of frame 'ecl', which is not a moving pair frame"),
        ({"clock_frame": "cf"}, "layer-clock: the clock of a layer reads the angle of frame 'cf', which is not a moving pair frame"),
        ({"primary_after": "hidden"}, "body-context: the primary 'primary' of frame 'c' can be hidden"),
        ({"at": 9.0}, r"pair-frozen: the date 9.0 of frame 'cf' is outside the span \[0.0, 4.0\] of its pair"),
    ],
)
def test_the_rules_of_the_pair_frame_are_checked_when_a_scene_is_written(kwargs, rule):
    with pytest.raises(ty.SceneError, match=rule):
        pair_scene(**kwargs).to_document()


def test_a_layer_clock_takes_since_only_with_a_frame():
    with pytest.raises(ty.SceneError, match="layer-clock: the clock of a layer has a since, and does not read the angle of a frame"):
        ty.layer_clock("tau", range=[0.0, 1.0], since=1.0)
    with pytest.raises(ty.SceneError, match="layer-clock: the clock of a layer reads the angle of a frame, and has a range or keyframes"):
        ty.layer_clock("tau", range=[0.0, 1.0], frame="c")
