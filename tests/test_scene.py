from __future__ import annotations

import base64
import json
import re
from pathlib import Path
from typing import Any, cast

import numpy as np
import pytest

import pytycho as ty
from pytycho.scene import Input

CORPUS = Path(__file__).resolve().parents[1] / "spec" / "conformance"

LOOP = np.array([[1.0, 0.0], [0.0, 1.0], [-1.0, 0.0], [0.0, -1.0], [1.0, 0.0]])
ANGLE = np.array([0.0, 0.5, 1.0, 1.5, 2.5])


def arrays_by_value(document: Any, data: bytes) -> Any:
    container = ty.container.Container(data)

    def resolve(value: Any) -> Any:
        if isinstance(value, dict):
            return {k: resolve(v) for k, v in value.items() if k not in ("generator", "version")}
        if isinstance(value, list):
            return [resolve(v) for v in value]
        if isinstance(value, str) and value in container.names:
            array = container.array(value)
            return (str(array.dtype), array.shape, array.tobytes())
        return value

    return resolve(document)


def assert_writes_the_corpus_scene(scene: ty.Scene, name: str) -> None:
    corpus = CORPUS / name
    written = arrays_by_value(scene.to_document(), scene.to_container())
    assert written == arrays_by_value(json.loads((corpus / "scene.tys").read_text()), (corpus / "data.tyd").read_bytes())


def rotating_loop() -> ty.Scene:
    scene = ty.Scene()
    rot = scene.frame("rot", label="rotating")
    scene.frame("inertial", parent=rot, rotation=ty.rotation("z", ty.channel("a")))
    scene.frame("scaled", parent=rot, origin=[ty.attr("d"), 0.0, 0.0], rotation=ty.rotation("x", 0.25), scale=ty.attr("k"))
    b1 = scene.body("b1", frame=rot, position=[ty.attr("d"), 0.0, 0.0])
    loop = scene.trajectory_set("loop", frame=rot, attrs={"d": 0.5, "k": 2.0}, periodic=True)
    loop.add(LOOP, channels={"a": ANGLE})
    loop.describe("a", interp="linear")
    frame = scene.choice("frame", ["rot", "inertial", "scaled"], scope="per_panel")
    scene.clock("fraction", channels=["@index", "a"], frame_count=8)
    scene.panel(
        "v",
        frame=frame,
        reference=ty.reference(loop, 0),
        layers=[ty.trajectories(loop, reveal="none"), ty.trajectories(loop, trail=0.5, head=True), ty.body(b1, trail=0.5), ty.axes()],
    )
    scene.show("p1", panel="v")
    return scene


def test_rotating_loop_through_the_api_writes_the_corpus_scene():
    assert_writes_the_corpus_scene(rotating_loop(), "rotating-loop")


def test_attr_arithmetic():
    assert (1 - ty.attr("mu")).to_json() == {"attr": "mu", "factor": -1.0, "offset": 1.0}
    assert (-ty.attr("mu")).to_json() == {"attr": "mu", "factor": -1.0}
    assert (ty.attr("mu") * 2 + 3).to_json() == {"attr": "mu", "factor": 2.0, "offset": 3.0}


def test_identifier_and_two_samples_fail_at_the_call():
    scene = ty.Scene()
    with pytest.raises(ty.SceneError, match="identifier"):
        scene.frame("not an id")
    root = scene.frame("root")
    ts = scene.trajectory_set("s", frame=root)
    with pytest.raises(ty.SceneError, match="two-samples"):
        ts.add(np.zeros((1, 2)))
    with pytest.raises(ty.SceneError, match=r"^identifier: the parameter name @index is built in"):
        ts.add(np.zeros((2, 2)), parameters={"@index": 1.0})


def test_the_layout_shows_a_declared_panel_that_was_not_shown():
    scene, moving, _ = small()
    scene.panel("v", frame="root", reference=ty.reference(moving, 0), layers=[])
    scene.panel("w", frame="root", reference=ty.reference(moving, 0), layers=[])
    assert scene.to_document()["initial"]["panels"] == {"v": {"panel": "v"}, "w": {"panel": "w"}}
    scene.show("copy", panel="v")
    scene.layout(ty.split("row", 0.5, "copy", "w"))
    initial = scene.to_document()["initial"]
    assert initial["panels"] == {"copy": {"panel": "v"}, "w": {"panel": "w"}}
    with pytest.raises(ty.SceneError, match=r"^panel: the scene does not have a panel"):
        small()[0].to_document()


def test_thin_raises_a_scene_error_for_a_kept_index_that_is_not_an_integer():
    scene = ty.Scene()
    ts = scene.trajectory_set("s", frame=scene.frame("rot"), dtype="float64")
    ts.add(np.column_stack([np.linspace(0, 1, 10), np.zeros(10)]))
    with pytest.raises(ty.SceneError, match=r"kept index 1\.5 is not an integer"):
        ts.thin(5, keep=[[cast(Any, 1.5)]])


def test_thin_selects_stored_samples_in_other_frames():
    scene = ty.Scene()
    rot = scene.frame("rot")
    scene.frame("inertial", parent=rot, rotation=ty.rotation("z", ty.channel("f")))
    ts = scene.trajectory_set("s", frame=rot, dtype="float64")
    f = np.linspace(0, 6, 300)
    ts.add(np.column_stack([np.cos(3 * f), np.sin(f)]), channels={"f": f})
    ts.add(np.column_stack([f, f]), channels={"f": f})
    kept = ts.thin(20, frames=["rot", "inertial"], keep=[[7], []])
    assert all(len(k) <= 20 and k[0] == 0 and k[-1] == 299 for k in kept)
    assert 7 in kept[0]
    kept[0][1] = 0
    assert ts.kept is not None
    assert ts.kept[0][1] != 0
    scene.clock(channels=["f"], frame_count=4)
    scene.panel("v", frame="rot", reference=ty.reference(ts, 0), layers=[])
    scene.show("p", panel="v")
    stored = ty.Container(scene.to_container())
    np.testing.assert_array_equal(stored.array("s/channels/f"), np.concatenate([f[k] for k in ts.kept]))


def test_kept_must_count_the_trajectories():
    scene = ty.Scene()
    rot = scene.frame("rot")
    ts = scene.trajectory_set("s", frame=rot)
    f = np.linspace(0, 6, 50)
    ts.add(np.column_stack([np.cos(f), np.sin(f)]), channels={"f": f})
    ts.add(np.column_stack([f, f]), channels={"f": f})
    ts.thin(10)
    assert ts.kept is not None
    ts.kept = ts.kept[:1]
    scene.clock(channels=["f"], frame_count=4)
    scene.panel("v", frame="rot", reference=ty.reference(ts, 0), layers=[])
    scene.show("p", panel="v")
    with pytest.raises(ty.SceneError, match="two-samples: trajectory set 's' has kept indices for 1 trajectories, not 2"):
        scene.to_container()


def test_writer_lists_every_failure_with_its_rule():
    scene = ty.Scene()
    rot = scene.frame("rot")
    scene.frame("inertial", parent=rot, rotation=ty.rotation("z", ty.channel("f")))
    for sid in ("a", "b"):
        ts = scene.trajectory_set(sid, frame=rot, tags={"kind": "x"})
        ts.add(np.zeros((3, 2)), channels={"t": [0.0, 1.0, 1.0]})
    frame = scene.choice("frame", ["rot", "inertial"], scope="per_panel")
    scene.clock(channels=["t"], frame_count=4)
    scene.panel("v", frame=frame, reference=ty.reference(ty.by_id("a"), 0), layers=[ty.trajectories(ty.by_tags(kind="x"))])
    scene.show("p", panel="v")
    with pytest.raises(ty.SceneError) as info:
        scene.to_document()
    message = str(info.value)
    for expected in ("monotone-clock-channel:", "set-query:", "transform-channels:", "'inertial'"):
        assert expected in message


def small():
    scene = ty.Scene()
    root = scene.frame("root")
    moving = scene.trajectory_set("moving", frame=root, dtype="float64")
    moving.add(np.zeros((3, 2)), channels={"t": [0.0, 1.0, 2.0]}, parameters={"e": 0.1})
    still = scene.trajectory_set("still", frame=root)
    still.add(np.ones((2, 2)))
    scene.clock(channels=["t"], frame_count=4)
    return scene, moving, still


def test_clock_channel_carried_only_a_set_that_is_read_needs_the_clock_channels():
    scene, moving, still = small()
    scene.panel("v", frame="root", reference=ty.reference(moving, 0), layers=[ty.trajectories(still)])
    scene.show("p", panel="v")
    scene.to_document()
    reads: dict[str, Any]
    for reads in ({"head": True}, {"reveal": "grow"}, {"trail": 0.5}):
        scene, moving, still = small()
        scene.panel("v", frame="root", reference=ty.reference(moving, 0), layers=[ty.trajectories(still, **reads)])
        scene.show("p", panel="v")
        with pytest.raises(ty.SceneError, match="clock-channel-carried: panel 'v': trajectory set 'still'"):
            scene.to_document()
    scene, moving, still = small()
    scene.panel("v", frame="root", reference=ty.reference(still, 0), layers=[])
    scene.show("p", panel="v")
    with pytest.raises(ty.SceneError, match="clock-channel-carried: panel 'v': trajectory set 'still', the reference trajectory"):
        scene.to_document()


def breathing(driver_channels=("t", "rho")):
    scene = ty.Scene()
    pulsating = scene.frame("pulsating")
    rot = scene.frame("rot", parent=pulsating, scale=ty.channel("rho"))
    orbit = scene.trajectory_set("orbit", frame=rot, dtype="float64")
    channels = {"t": [0.0, 1.0, 2.0], "rho": [1.0, 2.0, 3.0]}
    orbit.add(np.zeros((3, 2)), channels={k: channels[k] for k in driver_channels})
    grid = scene.trajectory_set("grid", frame=pulsating, dtype="float64")
    grid.add(np.array([[1.0, 0.0], [1.0, 1.0]]))
    scene.clock(channels=["t"], frame_count=4)
    return scene, orbit, grid


def test_a_layer_read_from_the_reference_reads_the_frame_edges_on_the_reference_trajectory():
    scene, orbit, grid = breathing()
    scene.panel("v", frame="rot", reference=ty.reference(orbit, 0), layers=[ty.trajectories(grid, read_from="reference")])
    scene.show("p", panel="v")
    doc = scene.to_document()
    assert (doc["version"], doc["requires"]) == ("0.6", ["layers.read_from"])
    assert doc["panels"]["v"]["layers"][0]["read_from"] == "reference"
    scene, orbit, grid = breathing()
    scene.panel("v", frame="rot", reference=ty.reference(orbit, 0), layers=[ty.trajectories(grid)])
    scene.show("p", panel="v")
    with pytest.raises(ty.SceneError, match=r"transform-channels: panel 'v': .*'grid'"):
        scene.to_document()
    scene, orbit, grid = breathing(driver_channels=("t",))
    scene.panel("v", frame="rot", reference=ty.reference(orbit, 0), layers=[ty.trajectories(grid, read_from="reference")])
    scene.show("p", panel="v")
    with pytest.raises(ty.SceneError, match=r"transform-channels: .*in the reference trajectory's context"):
        scene.to_document()


def test_a_layer_read_from_the_reference_is_checked():
    scene, orbit, grid = breathing()
    scene.panel("v", frame="pulsating", reference=ty.reference(orbit, 0), layers=[ty.trajectories(orbit)])
    scene.show("p", panel="v")
    assert "requires" not in scene.to_document()
    with pytest.raises(ty.SceneError, match="read-from: a trajectories layer's read_from"):
        scene.panel("w", frame="pulsating", reference=ty.reference(orbit, 0), layers=[ty.trajectories(grid, read_from="sample")])
    scene, orbit, grid = breathing()
    scene.panel("v", frame="rot", reference=ty.reference(orbit, 0), layers=[ty.trajectories(grid, read_from="reference", head=True)])
    scene.show("p", panel="v")
    with pytest.raises(ty.SceneError, match="clock-channel-carried: panel 'v': trajectory set 'grid'"):
        scene.to_document()


def test_members_fail_at_the_write():
    scene, moving, still = small()
    e = scene.parameter("e", parameter="e")
    scene.panel("v", frame="root", reference=ty.reference(moving, 1), layers=[ty.trajectories(still, e), ty.trajectories(moving, 0)])
    scene.show("p", panel="v")
    with pytest.raises(ty.SceneError) as info:
        scene.to_document()
    message = str(info.value)
    assert (
        "members: panel 'v': member index 1 of the reference trajectory is not below the trajectory count 1 of trajectory set 'moving'"
        in message
    )
    assert "members: panel 'v': trajectory set 'still' lacks parameter 'e' for parameter input 'e'" in message


def test_cross_references_fail_at_the_write_all_at_once():
    scene, moving, _ = small()
    scene.toggle("show")
    scene.parameter("e", parameter="e")
    scene.panel(
        "v",
        frame="nowhere",
        reference=ty.reference(moving, "show"),
        layers=[
            ty.body("ghost"),
            ty.trajectories(ty.by_tags({"kind": {"input": "show"}})),
            ty.trajectories("unset"),
            ty.trajectories(moving, highlight="show"),
        ],
    )
    scene.show("p", panel="missing", inputs={"show": 3, "e": 0.1})
    scene.layout(ty.split("row", 0.5, "p", "q"))
    scene.tabs("show", label="show")
    scene.readout("caption", {"parameter": "nope"})
    with pytest.raises(ty.SceneError) as info:
        scene.to_document()
    message = str(info.value)
    for expected in (
        "'nowhere', which is not a frame",
        "members: the reference trajectory of panel 'v' names 'show', which is a toggle, not a parameter",
        "'ghost', which is not a body",
        "set-query: a trajectories layer of panel 'v' names 'show', which is a toggle, not a choice",
        "'unset', which is not a trajectory set",
        "panel: a highlight of panel 'v' names 'show', which is a toggle, not a parameter",
        "'missing', which is not a declared panel",
        "sets toggle 'show' to 3",
        "input-scope: shown panel 'p' sets 'e', which is shared and never read there",
        "the layout shows 'q', which is not a shown panel",
        "control: a tabs control names 'show', which is a toggle, not a choice",
    ):
        assert expected in message


def test_handles_of_the_wrong_kind_fail_at_the_call():
    scene, moving, _ = small()
    show = scene.toggle("show")
    with pytest.raises(ty.SceneError, match="toggle, not a parameter"):
        ty.reference(moving, show)
    with pytest.raises(ty.SceneError, match="toggle, not a choice"):
        ty.by_tags(kind=show)
    with pytest.raises(ty.SceneError, match="but lacks a trail"):
        ty.trajectories(moving, reveal="trail")
    with pytest.raises(ty.SceneError, match="toggle, not a choice"):
        scene.tabs(show, label="show")
    with pytest.raises(ty.SceneError, match="members: the reference trajectory's member"):
        ty.reference(moving, "all")
    with pytest.raises(ty.SceneError, match="negative"):
        ty.trajectories(moving, -1)
    with pytest.raises(ty.SceneError, match="not in \\(0, 1\\]"):
        ty.trajectories(moving, trail=1.5)
    with pytest.raises(ty.SceneError, match=r"panel: a camera kind"):
        scene.panel("v", frame="root", reference=ty.reference(moving, 0), layers=[], camera={"kind": "fisheye"})


def test_a_2d_camera_takes_an_aspect_and_a_3d_camera_does_not():
    scene, moving, _ = small()
    scene.panel(
        "v", frame="root", reference=ty.reference(moving, 0), layers=[ty.trajectories(moving)], camera={"kind": "2d", "aspect": "free"}
    )
    scene.show("p", panel="v")
    doc = scene.to_document()
    assert doc["panels"]["v"]["camera"] == {"kind": "2d", "aspect": "free"}
    assert doc["version"] == "0.6"
    with pytest.raises(ty.SceneError, match=r"panel: a camera aspect is 'stretch', not one of equal, free"):
        scene.panel("w", frame="root", reference=ty.reference(moving, 0), layers=[], camera={"kind": "2d", "aspect": "stretch"})
    with pytest.raises(ty.SceneError, match=r"panel: .* camera has unknown keys \['aspect'\]"):
        scene.panel("w", frame="root", reference=ty.reference(moving, 0), layers=[], camera={"kind": "3d", "aspect": "free"})


def test_a_panel_leaves_the_camera_switch_out_and_a_shown_panel_starts_with_a_chosen_camera():
    jsonschema = pytest.importorskip("jsonschema")
    schema = json.loads((CORPUS.parent / "scene.schema.json").read_text())
    scene, moving, _ = small()
    layers = [ty.trajectories(moving)]
    scene.panel("v", frame="root", reference=ty.reference(moving, 0), layers=layers, camera={"kind": "3d"})
    scene.panel("flat", frame="root", reference=ty.reference(moving, 0), layers=layers, camera_switch=False)
    scene.show("p", panel="v", camera="xz")
    scene.show("q", panel="flat")
    doc = scene.to_document()
    jsonschema.Draft202012Validator(schema).validate(doc)
    assert "camera_switch" not in doc["panels"]["v"]
    assert doc["panels"]["flat"]["camera_switch"] is False
    assert doc["initial"]["panels"] == {"p": {"panel": "v", "camera": "xz"}, "q": {"panel": "flat"}}
    with pytest.raises(ty.SceneError, match=r"camera-switch: the camera_switch of panel 'w' is 'off', not True or False"):
        scene.panel("w", frame="root", reference=ty.reference(moving, 0), layers=layers, camera_switch=cast(Any, "off"))
    with pytest.raises(ty.SceneError, match=r"state: the camera of shown panel 'r' is 'zx', not one of 3d, xy, xz, yz"):
        scene.show("r", panel="v", camera="zx")
    scene.show("r", panel="flat", camera="xy")
    with pytest.raises(ty.SceneError, match=r"state: shown panel 'r' has the camera 'xy', but its declared panel 'flat' leaves the camera"):
        scene.to_document()


def test_a_3d_camera_takes_keyframes_of_a_center_a_width_and_two_angles():
    jsonschema = pytest.importorskip("jsonschema")
    scene, moving, _ = small()
    keys = [
        ty.camera_keyframe_3d(0, center=[1, 0, 0], width=2, azimuth=-90, elevation=90),
        ty.camera_keyframe_3d(4, center=[0, 0, 0], width=20, azimuth=-50, elevation=30, ease="linear"),
    ]
    scene.panel(
        "v", frame="root", reference=ty.reference(moving, 0), layers=[ty.trajectories(moving)], camera={"kind": "3d", "keyframes": keys}
    )
    scene.show("p", panel="v")
    doc = scene.to_document()
    assert doc["panels"]["v"]["camera"]["keyframes"][1] == {
        "at": 4.0,
        "center": [0.0, 0.0, 0.0],
        "width": 20.0,
        "azimuth": -50.0,
        "elevation": 30.0,
        "ease": "linear",
    }
    assert "camera.keyframes_3d" in doc["requires"]
    assert "camera.keyframes" not in doc["requires"]
    jsonschema.Draft202012Validator(json.loads((CORPUS.parent / "scene.schema.json").read_text())).validate(doc)

    def camera(**changes):
        return {"kind": "3d", "keyframes": [{"at": 0, "center": [0, 0, 0], "width": 1, "azimuth": 0, "elevation": 0, **changes}]}

    for changes, message in (
        ({"elevation": 91}, r"camera-keyframes-3d: the elevation of a camera keyframe is 91.0, not in \[-90, 90\]"),
        ({"width": 0}, r"camera-keyframes-3d: the width of a camera keyframe is 0.0, not positive"),
        ({"center": [0, 0]}, r"camera-keyframes-3d: the center of a camera keyframe is three coordinates"),
        ({"offset": [0, 0]}, r"camera-keyframes-3d: a camera keyframe of a 3d camera has unknown keys \['offset'\]"),
        ({"follow": []}, r"camera-keyframes-3d: a camera target is a dict of body, or of layer and member, not \[\]"),
        ({"stretch": -1}, r"camera-keyframes-3d: the stretch of a camera keyframe is -1.0, not a nonnegative factor"),
        ({"portrait": {"at": 1}}, r"camera-keyframes-3d: the portrait of a camera keyframe is a dict with keys of"),
        ({"portrait": {"width": 0}}, r"camera-keyframes-3d: the width of the portrait of a camera keyframe is 0.0, not positive"),
    ):
        with pytest.raises(ty.SceneError, match=message):
            scene.panel("w", frame="root", reference=ty.reference(moving, 0), layers=[], camera=camera(**changes))
    with pytest.raises(ty.SceneError, match=r"camera-keyframes-3d: a 3d camera has both keyframes and auto_rotate"):
        scene.panel("w", frame="root", reference=ty.reference(moving, 0), layers=[], camera={**camera(), "auto_rotate": 90})
    late = [ty.camera_keyframe_3d(t, center=[0, 0, 0], width=1, azimuth=0, elevation=0) for t in (2, 1)]
    with pytest.raises(ty.SceneError, match=r"camera-keyframes-3d: the times of the camera keyframes decrease from 2.0 to 1.0"):
        scene.panel("w", frame="root", reference=ty.reference(moving, 0), layers=[], camera={"kind": "3d", "keyframes": late})


def test_a_3d_camera_is_widened_by_a_shared_toggle():
    jsonschema = pytest.importorskip("jsonschema")
    keys = [ty.camera_keyframe_3d(0, center=[0, 0, 0], width=2, azimuth=0, elevation=30)]

    def written(wide, **camera):
        scene, moving, _ = small()
        toggles = {
            "far": scene.toggle("far"),
            "local": scene.toggle("local", scope="per_panel"),
            "n": scene.number("n", min=0, max=1, default=0),
        }
        named = {**wide, "input": toggles[wide["input"]]} if wide.get("input") == "far" else wide
        camera = {"kind": "3d", "keyframes": keys, "wide": named, **camera}
        scene.panel("v", frame="root", reference=ty.reference(moving, 0), layers=[ty.trajectories(moving)], camera=camera)
        scene.show("p", panel="v")
        return scene.to_document()

    doc = written({"input": "far", "width": 50})
    assert doc["panels"]["v"]["camera"]["wide"] == {"input": "far", "width": 50.0}
    jsonschema.Draft202012Validator(json.loads((CORPUS.parent / "scene.schema.json").read_text())).validate(doc)
    for wide, message in (
        ({"input": "gone", "width": 50}, "camera-wide: the camera of panel 'v' names 'gone', which is not a declared toggle"),
        ({"input": "n", "width": 50}, "camera-wide: the camera of panel 'v' names 'n', which is not a declared toggle"),
        (
            {"input": "local", "width": 50},
            "camera-wide: the camera of panel 'v' names toggle 'local', whose scope is per_panel, not shared",
        ),
        ({"input": "far", "width": 0}, "camera-wide: the width of a wide camera is 0.0, not positive"),
        ({"input": "far"}, "camera-wide: the wide of a 3d camera is a dict of input and width, not {"),
    ):
        with pytest.raises(ty.SceneError, match=re.escape(message)):
            written(wide)
    scene, moving, _ = small()
    wide = {"input": scene.toggle("far"), "width": 50}
    with pytest.raises(ty.SceneError, match=r"camera-wide: a 3d camera has a wide without keyframes"):
        scene.panel("v", frame="root", reference=ty.reference(moving, 0), layers=[], camera={"kind": "3d", "wide": wide})


def test_either_every_trajectory_of_a_set_has_a_label_or_none_has():
    def labelled(*labels):
        scene, _, _ = small()
        moons = scene.trajectory_set("moons", frame="root")
        for label in labels:
            moons.add(LOOP, channels={"th": ANGLE, "t": ANGLE}, label=label)
        scene.panel("v", frame="root", reference=ty.reference(moons, 0), layers=[])
        scene.show("p", panel="v")
        return scene.to_document()["trajectory_sets"]["moons"]

    assert labelled("Ymir", "S/2004 S 13")["labels"] == ["Ymir", "S/2004 S 13"]
    assert "labels" not in labelled(None, None)
    for labels in (("Ymir", None), (None, "Ymir")):
        with pytest.raises(
            ty.SceneError, match=r"trajectory-set: trajectory set 'moons': only some of the added trajectories have a label"
        ):
            labelled(*labels)
    with pytest.raises(ty.SceneError, match=r"a label is 13, not text"):
        labelled(13)


def test_a_3d_camera_takes_a_stretch_and_an_auto_rotate_and_a_2d_camera_does_not():
    jsonschema = pytest.importorskip("jsonschema")
    scene, moving, _ = small()
    scene.panel(
        "v",
        frame="root",
        reference=ty.reference(moving, 0),
        layers=[ty.trajectories(moving)],
        camera={"kind": "3d", "stretch": [1, 1, 5], "auto_rotate": -90},
    )
    scene.show("p", panel="v")
    doc = scene.to_document()
    assert doc["panels"]["v"]["camera"] == {"kind": "3d", "stretch": [1.0, 1.0, 5.0], "auto_rotate": -90.0}
    jsonschema.Draft202012Validator(json.loads((CORPUS.parent / "scene.schema.json").read_text())).validate(doc)
    for stretch in ([1, 1], [1, 0, 1], [1, 1, float("inf")], "5"):
        with pytest.raises(ty.SceneError, match=r"panel: a camera stretch"):
            scene.panel("w", frame="root", reference=ty.reference(moving, 0), layers=[], camera={"kind": "3d", "stretch": stretch})
    with pytest.raises(ty.SceneError, match=r"panel: a camera auto_rotate"):
        scene.panel("w", frame="root", reference=ty.reference(moving, 0), layers=[], camera={"kind": "3d", "auto_rotate": float("nan")})
    with pytest.raises(ty.SceneError, match=r"panel: .* camera has unknown keys \['auto_rotate', 'stretch'\]"):
        scene.panel(
            "w", frame="root", reference=ty.reference(moving, 0), layers=[], camera={"kind": "2d", "stretch": [1, 1, 5], "auto_rotate": 90}
        )


def test_a_clock_takes_the_seconds_of_one_loop_in_either_mode():
    jsonschema = pytest.importorskip("jsonschema")
    scene, moving, _ = small()
    scene.clock("epoch", channels=["t"], frame_count=4, range=[0.0, 2.0], seconds=24)
    scene.panel("v", frame="root", reference=ty.reference(moving, 0), layers=[ty.trajectories(moving)])
    scene.show("p", panel="v")
    doc = scene.to_document()
    assert doc["clock"]["seconds"] == 24.0
    jsonschema.Draft202012Validator(json.loads((CORPUS.parent / "scene.schema.json").read_text())).validate(doc)
    scene.clock(channels=["t"], frame_count=4, revolutions=2, seconds=30)
    assert scene._clock is not None
    assert scene._clock["seconds"] == 30.0
    for seconds in (0, -1, float("inf")):
        with pytest.raises(ty.SceneError, match=r"clock: the clock seconds"):
            scene.clock(channels=["t"], frame_count=4, seconds=seconds)


def test_a_point_has_three_scalars_and_every_number_is_finite():
    scene = ty.Scene()
    root = scene.frame("root")
    with pytest.raises(ty.SceneError, match="origin"):
        scene.frame("shift", parent=root, origin=[1.0, 2.0])
    with pytest.raises(ty.SceneError, match="origin"):
        scene.body("b", frame=root, position=[1.0, 2.0, 3.0, 4.0])
    with pytest.raises(ty.SceneError, match="finite-number"):
        scene.trajectory_set("s", frame=root, attrs={"mu": float("nan")})
    with pytest.raises(ty.SceneError, match="finite-number"):
        scene.clock("epoch", channels=["t"], frame_count=4, range=[0.0, float("inf")])
    with pytest.raises(ty.SceneError, match="origin"):
        scene.frame("z", parent=root, scale=np.int64(0))
    with pytest.raises(ty.SceneError, match="origin"):
        scene.frame("z", parent=root, scale=ty.attr("k") * 0)
    ts = scene.trajectory_set("s", frame=root)
    with pytest.raises(ty.SceneError, match="not all finite"):
        ts.add([[0.0, 0.0], [float("nan"), 1.0]])
    with pytest.raises(ty.SceneError, match="identifier"):
        scene.frame("a\n")


def test_an_attribute_scale_that_is_zero_for_a_drawn_set_fails_at_the_write():
    scene = ty.Scene()
    root = scene.frame("root")
    scene.frame("z", parent=root, scale=ty.attr("k"))
    ts = scene.trajectory_set("s", frame=root, attrs={"k": 0.0}, dtype="float64")
    ts.add(np.zeros((2, 2)), channels={"t": [0.0, 1.0]})
    scene.clock(channels=["t"], frame_count=2)
    scene.panel("v", frame="z", reference=ty.reference(ts, 0), layers=[ty.trajectories(ts)])
    scene.show("p", panel="v")
    with pytest.raises(ty.SceneError, match="origin: panel 'v': the scale of frame 'z' is zero for trajectory set 's'"):
        scene.to_document()


@pytest.mark.parametrize("s", [[-1.0, 0.0, 1.0], [-1.0, -0.5, 1.0]], ids=["a zero sample", "a sign change"])
def test_a_channel_scale_that_is_zero_or_changes_sign_for_a_drawn_set_fails_at_the_write(s):
    scene = ty.Scene()
    root = scene.frame("root")
    scene.frame("z", parent=root, scale=ty.channel("s"))
    ts = scene.trajectory_set("arc", frame="z", dtype="float64")
    ts.add(np.zeros((3, 2)), channels={"t": [0.0, 1.0, 2.0], "s": s})
    scene.clock("epoch", channels=["t"], frame_count=5, range=[0.0, 2.0])
    scene.panel("v", frame=root, reference=ty.reference(ts, 0), layers=[ty.trajectories(ts)])
    scene.show("p", panel="v")
    with pytest.raises(
        ty.SceneError, match="origin: panel 'v': the scale of frame 'z' is zero or changes sign on trajectory 0 of trajectory set 'arc'"
    ):
        scene.to_document()


def test_a_channel_scale_that_is_zero_on_a_later_trajectory_fails_at_the_write():
    scene = ty.Scene()
    root = scene.frame("root")
    scene.frame("z", parent=root, scale=ty.channel("s"))
    ts = scene.trajectory_set("arc", frame="z", dtype="float64")
    ts.add(np.zeros((3, 2)), channels={"t": [0.0, 1.0, 2.0], "s": [1.0, 2.0, 3.0]})
    ts.add(np.zeros((3, 2)), channels={"t": [0.0, 1.0, 2.0], "s": [1.0, 0.0, 1.0]})
    scene.clock("epoch", channels=["t"], frame_count=5, range=[0.0, 2.0])
    scene.panel("v", frame=root, reference=ty.reference(ts, 0), layers=[ty.trajectories(ts)])
    scene.show("p", panel="v")
    with pytest.raises(ty.SceneError, match="changes sign on trajectory 1 of trajectory set 'arc'"):
        scene.to_document()


def test_add_copies_its_arrays_and_the_document_shares_nothing():
    scene, moving, _ = small()
    buf = np.zeros((3, 2))
    t = np.array([0.0, 1.0, 2.0])
    for k in range(3):
        buf[:] = [[k, 0], [k, 1], [k, 2]]
        moving.add(buf, channels={"t": t}, parameters={"e": 0.1 * k})
    t[:] = 5
    scene.panel("v", frame="root", reference=ty.reference(moving, 0), layers=[ty.trajectories(moving)])
    scene.show("p", panel="v")
    data = ty.Container(scene.to_container())
    np.testing.assert_array_equal(data.array("moving/positions")[3:6, 0], [0.0, 0.0, 0.0])
    np.testing.assert_array_equal(data.array("moving/channels/t")[3:6], [0.0, 1.0, 2.0])
    doc = scene.to_document()
    doc["frames"]["root"]["scale"] = 0.0
    assert "scale" not in scene.to_document()["frames"]["root"]


def test_describe_keeps_channels_and_parameters_apart():
    scene, moving, _ = small()
    moving.describe("t", interp="hold", unit="TU")
    moving.describe("e", label="eccentricity")
    with pytest.raises(ty.SceneError, match="only a parameter takes one"):
        moving.describe("t", label="time")
    with pytest.raises(ty.SceneError, match="only a channel takes one"):
        moving.describe("e", interp="hold")
    with pytest.raises(ty.SceneError, match="not one of linear, hold"):
        moving.describe("t", interp="cubic")
    with pytest.raises(ty.SceneError, match="lacks a channel or a parameter named"):
        moving.describe("nope", unit="x")
    scene.panel("v", frame="root", reference=ty.reference(moving, 0), layers=[])
    scene.show("p", panel="v")
    doc = scene.to_document()
    assert doc["trajectory_sets"]["moving"]["channels"]["t"] == {"array": "moving/channels/t", "interp": "hold", "unit": "TU"}
    assert doc["trajectory_sets"]["moving"]["parameters"]["e"] == {"array": "moving/parameters/e", "label": "eccentricity"}


def test_readouts_and_sliders_are_checked_against_the_reference_trajectory():
    scene, moving, still = small()
    e = scene.parameter("e", parameter="e")
    k = scene.parameter("k", parameter="@index")
    scene.panel("v", frame="root", reference=ty.reference(moving, e), layers=[])
    scene.show("p", panel="v")
    scene.readout("panel", "e = ", {"parameter": "e", "digits": 3}, " at ", ty.channel("t"), " of ", 2 * ty.attr("mu") + 1)
    scene.readout("caption", {"parameter": "nope"}, {"channel": "nope"}, {"attr": "nope"})
    scene.slider(e, label="e", domain=still)
    scene.slider(k, label="k", domain=moving)
    with pytest.raises(ty.SceneError) as info:
        scene.to_document()
    message = str(info.value)
    for expected in (
        "names parameter 'nope', which trajectory set 'moving' lacks",
        "names channel 'nope', which trajectory set 'moving' lacks",
        "names attribute 'nope', which trajectory set 'moving' lacks",
        "names attribute 'mu', which trajectory set 'moving' lacks",
        "control: the slider over 'e' has trajectory set 'still' in its domain, which lacks parameter 'e'",
    ):
        assert expected in message
    with pytest.raises(
        ty.SceneError, match="of input, parameter, attr, channel, clock, keyframes, timed_text, sub, sup, and roc_status, not one"
    ):
        scene.readout("panel", {"parameter": "e", "attr": "mu"})
    with pytest.raises(ty.SceneError, match="digits"):
        scene.readout("panel", {"parameter": "e", "digits": 0})


def test_declarations_fail_at_the_call():
    scene = ty.Scene()
    with pytest.raises(ty.SceneError, match=r"^input: parameter input 'e' names an empty parameter"):
        scene.parameter("e", parameter="")
    with pytest.raises(ty.SceneError, match=r"input"):
        scene.choice("c", ["a", "b"], default="z")
    with pytest.raises(ty.SceneError, match="array-dtype"):
        scene.trajectory_set("s", frame=scene.frame("root"), dtype="int32")


def clocked(time, **kwargs):
    scene = ty.Scene()
    root = scene.frame("root")
    ts = scene.trajectory_set("s", frame=root, **kwargs)
    ts.add(np.column_stack([np.linspace(0.0, 1.0, len(time)), np.zeros(len(time))]), channels={"time": time, "rho": np.ones(len(time))})
    scene.clock(channels=["time"], frame_count=10)
    scene.panel("v", frame="root", reference=ty.reference(ts, 0), layers=[ty.trajectories(ts)])
    scene.show("p", panel="v")
    return scene


def test_a_clock_in_seconds_past_j2000_is_stored_as_float64():
    time = 8.2e8 + np.linspace(0.0, 2 * 365.25 * 86400.0, 1_000_000)
    scene = clocked(time)
    scene.to_document()
    data = ty.Container(scene.to_container())
    stored = data.array("s/channels/time")
    assert stored.dtype == np.float64
    assert np.array_equal(stored, time)
    assert data.array("s/positions").dtype == np.float32
    assert data.array("s/channels/rho").dtype == np.float32


def test_a_nondimensional_clock_stays_float32():
    scene = clocked(np.linspace(0.0, 2 * np.pi, 1000))
    scene.to_document()
    assert ty.Container(scene.to_container()).array("s/channels/time").dtype == np.float32


def test_channel_dtypes_win():
    scene = clocked(np.linspace(0.0, 2 * np.pi, 1000), channel_dtypes={"time": "float64", "rho": "float64"})
    data = ty.Container(scene.to_container())
    assert data.array("s/channels/time").dtype == np.float64
    assert data.array("s/channels/rho").dtype == np.float64
    assert data.array("s/positions").dtype == np.float32
    scene = clocked(8.2e8 + np.linspace(0.0, 1000.0, 1000), channel_dtypes={"time": "float32"})
    with pytest.raises(ty.SceneError, match="monotone-clock-channel: clock channel 'time' of trajectory set 's' is not strictly monotone"):
        scene.to_document()


def test_a_bad_channel_dtypes_mapping_is_refused():
    scene = ty.Scene()
    root = scene.frame("root")
    for bad in ({"time": "int32"}, {"time": np.float64}, ["time"], {"@index": "float64"}):
        with pytest.raises(ty.SceneError, match="array-dtype: channel"):
            scene.trajectory_set("s", frame=root, channel_dtypes=cast(Any, bad))
    ts = scene.trajectory_set("s", frame=root, channel_dtypes={"tim": "float64"})
    with pytest.raises(ty.SceneError, match=r"array-dtype: channel_dtypes of trajectory set 's' names channels \['tim'\]"):
        ts.add(np.zeros((2, 2)), channels={"time": [0.0, 1.0]})


def test_write_html_embeds_both_files_and_reports_sizes(tmp_path):
    scene = rotating_loop()
    sizes = scene.write_html(tmp_path / "page.html", runtime="console.log('tycho')")
    page = (tmp_path / "page.html").read_text(encoding="utf-8")
    assert 'data-tycho="scene"' in page
    assert 'data-tycho="data"' in page
    assert page.count('data-encoding="base64"') == 2
    assert "console.log('tycho')" in page
    assert sizes["loop/positions"] == ty.Container(scene.to_container()).stored_size("loop/positions") < 5 * 2 * 4
    assert sizes["page"] == len(page.encode("utf-8"))
    with pytest.raises(ValueError, match="closing script tag"):
        ty.build_html(scene.to_document(), scene.to_container(), runtime="</script>")


def test_build_embed_holds_the_element_its_blocks_and_attributes_but_not_the_runtime():
    scene = rotating_loop()
    document, data = scene.to_document(), scene.to_container()
    embed = ty.build_embed(document, data, theme="light", autoplay=True, kiosk=False, class_="wide", data_note='a "b"')
    assert embed.startswith('<tycho-viewer theme="light" autoplay class="wide" data-note="a &quot;b&quot;">\n')
    assert embed.endswith("</tycho-viewer>")
    for kind, payload in (("scene", json.dumps(document, separators=(",", ":"), ensure_ascii=False).encode()), ("data", data)):
        encoded = base64.b64encode(payload).decode()
        assert embed.count(f'<script type="application/octet-stream" data-tycho="{kind}" data-encoding="base64">{encoded}</script>') == 1
    assert embed.count("<script") == 2
    assert "<html" not in embed
    assert 'id="tycho' not in embed
    assert "customElements" not in embed


def test_build_html_and_build_embed_write_the_same_element(tmp_path):
    scene = rotating_loop()
    document, data = scene.to_document(), scene.to_container()
    assert ty.build_embed(document, data, kiosk=True) in ty.build_html(document, data, runtime="", kiosk=True)
    assert ty.build_embed(document, data, minimal="slide") in ty.build_html(document, data, runtime="", minimal="slide")
    out = tmp_path / "slide.html"
    scene.write_html(out, title="Slide Title", minimal="slide", runtime="")
    page = out.read_text(encoding="utf-8")
    assert "<title>Slide Title</title>" in page
    assert '<tycho-viewer minimal="slide">' in page


def test_a_page_plays_on_load_and_keeps_the_parts_named_in_its_kiosk_attribute(tmp_path):
    scene = rotating_loop()
    document, data = scene.to_document(), scene.to_container()
    assert "<tycho-viewer autoplay>" in ty.build_html(document, data, runtime="", autoplay=True)
    assert '<tycho-viewer kiosk="panels picker">' in ty.build_html(document, data, runtime="", kiosk="panels picker")
    assert ty.build_embed(document, data, kiosk="panels picker") in ty.build_html(document, data, runtime="", kiosk="panels picker")
    assert "<tycho-viewer>" in ty.build_html(document, data, runtime="", kiosk="", autoplay=False)
    out = tmp_path / "preview.html"
    scene.write_html(out, kiosk="gradients", autoplay=True, runtime="")
    assert '<tycho-viewer kiosk="gradients" autoplay>' in out.read_text(encoding="utf-8")
    assert "<tycho-viewer kiosk-phone>" in ty.build_html(document, data, runtime="", kiosk_phone=True)
    scene.write_html(out, kiosk="panels gradients", kiosk_phone="gradients", runtime="")
    assert '<tycho-viewer kiosk="panels gradients" kiosk-phone="gradients">' in out.read_text(encoding="utf-8")


def test_a_page_follows_the_device_unless_its_builder_sets_dark_or_light(tmp_path):
    scene = rotating_loop()
    document, data = scene.to_document(), scene.to_container()
    page = ty.build_html(document, data, runtime="")
    assert "<tycho-viewer>" in page
    assert '<html lang="en" data-tycho-page="{}">' in page
    own = {**document, "theme": {"background": "#102030", "font": "serif"}}
    for text in (own, json.dumps(own)):
        assert 'data-tycho-page="{&quot;background&quot;: &quot;#102030&quot;}">' in ty.build_html(text, data, runtime="")
    for theme in ("dark", "light"):
        assert ty.build_embed(document, data, theme=theme) in ty.build_html(document, data, runtime="", theme=theme)
        out = tmp_path / f"{theme}.html"
        scene.write_html(out, theme=theme, runtime="")
        assert f'<tycho-viewer theme="{theme}">' in out.read_text(encoding="utf-8")
    for write in (lambda: ty.build_html(document, data, runtime="", theme="auto"), lambda: ty.build_embed(document, data, theme="auto")):
        with pytest.raises(ValueError, match='the theme is "dark" or "light", not \'auto\''):
            write()


def test_the_board_of_a_page_is_a_declared_panel_with_a_2d_camera(tmp_path):
    scene = rotating_loop()
    document, data = scene.to_document(), scene.to_container()
    assert "<tycho-viewer>" in ty.build_html(document, data, runtime="")
    assert '<tycho-viewer board="v">' in ty.build_html(document, data, runtime="", board="v")
    assert '<tycho-viewer kiosk minimal="slide" board="v">' in ty.build_html(
        json.dumps(document), data, runtime="", kiosk=True, minimal="slide", board="v"
    )
    assert ty.build_embed(document, data, board="v") in ty.build_html(document, data, runtime="", board="v")
    assert ty.build_embed(document, data, board=None) == ty.build_embed(document, data)
    out = tmp_path / "board.html"
    scene.write_html(out, board="v", runtime="")
    assert '<tycho-viewer board="v">' in out.read_text(encoding="utf-8")
    document["panels"]["s"] = {**document["panels"]["v"], "camera": {"kind": "3d"}}
    for write in (
        lambda board: ty.build_html(document, data, runtime="", board=board),
        lambda board: ty.build_embed(document, data, board=board),
    ):
        with pytest.raises(ValueError, match=r"the board is the id of a declared panel, and 'w' is not one of \['s', 'v'\]"):
            write("w")
        with pytest.raises(ValueError, match="the board is the id of a declared panel, and True is not one of"):
            write(True)
        with pytest.raises(ValueError, match="a board needs a 2d camera, and the panel 's' has a 3d camera"):
            write("s")
    with pytest.raises(ValueError, match="the board is the id of a declared panel, and 'w' is not one of"):
        scene.write_html(out, board="w", runtime="")
    charted = parameter_panel_scene()
    with pytest.raises(ValueError, match=r"^a board needs a 2d camera, and the panel 'chart' is a parameter panel$"):
        ty.build_html(charted.to_document(), charted.to_container(), runtime="", board="chart")


@pytest.mark.parametrize("attributes", [{"theme": "sepia"}, {"scene": "a.tys"}, {"data": "a.tyd"}, {"onload x": "container"}])
def test_build_embed_refuses_attributes_that_would_not_work(attributes):
    scene = rotating_loop()
    with pytest.raises(ValueError, match=r"theme|attribute"):
        ty.build_embed(scene.to_document(), scene.to_container(), **attributes)


def test_build_embed_refuses_an_element_over_the_string_limit(monkeypatch):
    scene = rotating_loop()
    document, data = scene.to_document(), scene.to_container()
    monkeypatch.setattr("pytycho.html.MAX_STRING", 1)
    with pytest.raises(ValueError, match="the base64 of the scene"):
        ty.build_embed(document, data)


def test_build_html_refuses_a_page_over_the_string_limit(monkeypatch):
    import pytycho.html

    scene = rotating_loop()
    document, data = scene.to_document(), scene.to_container()
    monkeypatch.setattr(pytycho.html, "MAX_STRING", 100)
    with pytest.raises(ValueError, match=r"base64 of the scene is .* over the 100 that Chrome allows"):
        ty.build_html(document, data, runtime="")
    scene_chars = len(base64.b64encode(json.dumps(document, separators=(",", ":"), ensure_ascii=False).encode()))
    monkeypatch.setattr(pytycho.html, "MAX_STRING", scene_chars)
    ty.build_html(document, data, runtime="")
    with pytest.raises(ValueError, match=r"base64 of the data .* Thin the scene"):
        ty.build_html(document, data + bytes(scene_chars), runtime="")


def test_a_full_document_with_controls_readouts_theme_and_camera_validates_against_the_schema():
    jsonschema = pytest.importorskip("jsonschema")
    scene = ty.Scene(title="full", theme={"background": "#000000", "foreground": "#dddddd", "grid": "#333333"})
    root = scene.frame("root", label="root", axes=("x", "y", "z"), unit="DU")
    scene.frame("inertial", parent=root, rotation=ty.rotation("z", ty.channel("f")), label="inertial")
    b = scene.body("b", frame=root, position=[1.0, 0.0, 0.0], label="b", color="#e69f00")
    ts = scene.trajectory_set("s", frame=root, tags={"kind": "x"}, attrs={"mu": 0.1}, periodic=True, dtype="float64", label="s")
    f = np.linspace(0, 2 * np.pi, 10)
    for e in (0.1, 0.2):
        ts.add(np.column_stack([np.cos(f), np.sin(f)]), channels={"f": f, "t": f * 2}, parameters={"e": e})
    ts.describe("f", interp="linear", unit="rad")
    ts.describe("e", label="eccentricity")
    kind = scene.choice("kind", ["x", "y"], labels=["ex", "why"])
    frame = scene.choice("frame", ["root", "inertial"], scope="per_panel")
    e = scene.parameter("e", parameter="e", default=0.1)
    show = scene.toggle("show", default=True)
    scene.clock("fraction", channels=["f", "t", "@index"], labels=["anomaly", "time", "sample"], frame_count=16)
    scene.panel(
        "v",
        frame=frame,
        reference=ty.reference(ty.by_tags(kind=kind), e),
        camera={"kind": "2d", "plane": "xy", "aspect": "free"},
        layers=[
            ty.trajectories(
                ty.by_tags(kind=kind),
                color={"parameter": "e", "colormap": "viridis", "range": [0, 1]},
                opacity=0.4,
                highlight={"input": e, "width": 2.0, "opacity": 1.0},
            ),
            ty.trajectories(ty.by_tags(kind=kind), e, trail=0.3, head=True, color="#ffffff", width=2.0, visible=show),
            ty.body(b, trail=0.3, size=5.0),
            ty.axes(),
            ty.grid(visible=show),
        ],
    )
    scene.panel(
        "orbit",
        frame=root,
        reference=ty.reference(ts, 0),
        camera={"kind": "3d", "projection": "perspective", "up": "z"},
        layers=[ty.trajectories(ts)],
    )
    scene.show("p1", panel="v", inputs={frame: "root"})
    scene.show("p2", panel="orbit")
    scene.layout(ty.split("row", 0.5, "p1", "p2"))
    scene.tabs(kind, label="kind")
    scene.tabs(frame, label="frame")
    scene.slider(e, label="e", domain=ty.by_tags(kind=kind))
    scene.toggle_control(show, label="show")
    scene.playback()
    scene.readout(
        "caption",
        "e = ",
        {"parameter": "e", "digits": 3},
        " at ",
        ty.channel("f"),
        " mu ",
        1 - ty.attr("mu"),
        " ",
        kind,
        " frame ",
        {"clock": "frame_index"},
        " of ",
        {"clock": "frame_count"},
    )
    scene.readout("panel", {"channel": "t", "digits": 2})
    doc = scene.to_document()
    schema = json.loads((CORPUS.parent / "scene.schema.json").read_text())
    jsonschema.Draft202012Validator(schema).validate(doc)
    assert doc["controls"][0] == {"kind": "tabs", "input": "kind", "label": "kind"}
    assert doc["readouts"][0]["parts"][5] == {"attr": "mu", "factor": -1.0, "offset": 1.0}


def periodic_pair(**clock_kw):
    scene = ty.Scene()
    root = scene.frame("root")
    for sid, periodic in (("closed", True), ("open", False)):
        ts = scene.trajectory_set(sid, frame=root, tags={"kind": sid}, periodic=periodic, dtype="float64")
        for k in range(5):
            ts.add(np.array([[k, 0.0], [k, 1.0], [k, 0.0]]), channels={"t": [0.0, 1.0, 2.0]}, parameters={"e": 0.1 * k})
    kind = scene.choice("kind", ["closed", "open"])
    scene.clock(channels=["t"], frame_count=4, **clock_kw)
    return scene, kind


def test_revolutions_are_for_a_fraction_clock_and_periodic_read_sets():
    scene = ty.Scene()
    with pytest.raises(ty.SceneError, match="revolutions: the clock is in epoch mode but has revolutions"):
        scene.clock("epoch", channels=["t"], frame_count=4, range=[0.0, 1.0], revolutions=1)
    with pytest.raises(ty.SceneError, match="revolutions: the clock has 0 revolutions"):
        scene.clock(channels=["t"], frame_count=4, revolutions=0)
    scene, kind = periodic_pair(revolutions=3)
    assert scene._clock is not None
    assert scene._clock["revolutions"] == 3
    scene.panel(
        "v", frame="root", reference=ty.reference("closed", 0), layers=[ty.trajectories("open"), ty.trajectories("closed", trail=0.5)]
    )
    scene.show("p", panel="v")
    assert scene.to_document()["clock"]["revolutions"] == 3
    scene, kind = periodic_pair(revolutions=3)
    scene.panel(
        "v",
        frame="root",
        reference=ty.reference(ty.by_tags(kind=kind), 0),
        layers=[ty.trajectories(ty.by_tags(kind=kind), head={"size": 4})],
    )
    scene.show("p", panel="v")
    with pytest.raises(ty.SceneError) as info:
        scene.to_document()
    message = str(info.value)
    assert "revolutions: panel 'v' with {'kind': 'open'}: trajectory set 'open', the reference trajectory, is not periodic" in message
    assert "revolutions: panel 'v' with {'kind': 'open'}: trajectory set 'open', on which a reading is taken, is not periodic" in message
    assert "'closed'" not in message


def test_members_evenly_spaced_names_a_sparse_reference():
    assert ty.evenly_spaced(40) == {"evenly_spaced": 40}
    scene, _ = periodic_pair()
    assert ty.trajectories("closed", ty.evenly_spaced(2))["members"] == {"evenly_spaced": 2}
    assert ty.trajectories("closed", {"evenly_spaced": 3})["members"] == {"evenly_spaced": 3}
    with pytest.raises(ty.SceneError, match="members: a member count is 0"):
        ty.evenly_spaced(0)
    with pytest.raises(ty.SceneError, match="members"):
        ty.evenly_spaced(cast(Any, 2.5))
    with pytest.raises(
        ty.SceneError, match="members: the reference trajectory's member is a count, but a reference trajectory resolves to one trajectory"
    ):
        ty.reference("closed", {"evenly_spaced": 2})
    scene.panel("v", frame="root", reference=ty.reference("closed", 0), layers=[ty.trajectories("closed", ty.evenly_spaced(2))])
    scene.show("p", panel="v")
    assert scene.to_document()["panels"]["v"]["layers"][0]["members"] == {"evenly_spaced": 2}


def test_a_colormap_keyed_on_a_choice_names_every_value_and_nothing_else():
    def write(cmap, choice_values=("closed", "open")):
        scene = ty.Scene()
        root = scene.frame("root")
        ts = scene.trajectory_set("s", frame=root, dtype="float64")
        ts.add(np.zeros((2, 2)), channels={"t": [0.0, 1.0]}, parameters={"e": 0.1})
        look = scene.choice("look", list(choice_values), scope="per_panel")
        scene.parameter("sel", parameter="@index")
        scene.clock(channels=["t"], frame_count=4)
        spec = {
            "parameter": "e",
            "colormap": {"input": look if cmap.pop("handle", False) else cmap.pop("input", "look"), "map": cmap["map"]},
        }
        scene.panel("v", frame=root, reference=ty.reference(ts, 0), layers=[ty.trajectories(ts, color=spec)])
        scene.show("p", panel="v")
        return scene.to_document()

    doc = write({"map": {"closed": "viridis", "open": "reds"}, "handle": True})
    assert doc["panels"]["v"]["layers"][0]["color"]["colormap"] == {"input": "look", "map": {"closed": "viridis", "open": "reds"}}
    with pytest.raises(ty.SceneError, match=r"panel: a colormap of panel 'v' keyed on 'look' does not name a colormap for \['open'\]"):
        write({"map": {"closed": "viridis"}})
    with pytest.raises(ty.SceneError, match=r"maps \['shut'\], which are not its values"):
        write({"map": {"closed": "viridis", "open": "reds", "shut": "blues"}})
    with pytest.raises(ty.SceneError, match="names 'sel', which is a parameter, not a choice"):
        write({"input": "sel", "map": {"closed": "viridis", "open": "reds"}})
    with pytest.raises(ty.SceneError, match="not one of viridis"):
        write({"map": {"closed": "jet", "open": "reds"}})
    scene, _ = periodic_pair()
    e = scene.parameter("e", parameter="e")
    with pytest.raises(ty.SceneError, match="parameter, not a choice"):
        ty.trajectories("closed", color={"parameter": "e", "colormap": {"input": e, "map": {"x": "viridis"}}})


TEAL = ["#004552", "#005b68", "#00717d", "#008993", "#00a1a8", "#00babd", "#56d0cc", "#95e1da", "#ccf1eb"]


@pytest.mark.parametrize("name", ["turbo", "acton", "batlow"])
def test_a_colormap_of_the_runtime_that_matplotlib_or_crameri_names_is_taken_by_its_name(name):
    assert ty.trajectories("a", color={"parameter": "e", "colormap": name})["color"]["colormap"] == name


def test_the_names_of_the_colormaps_are_those_of_the_schema():
    schema = json.loads((Path(__file__).resolve().parents[1] / "spec" / "scene.schema.json").read_text(encoding="utf-8"))
    assert list(ty.scene.COLORMAPS) == schema["$defs"]["colormapName"]["enum"]


def test_the_names_of_the_colors_are_those_of_the_schema():
    schema = json.loads((Path(__file__).resolve().parents[1] / "spec" / "scene.schema.json").read_text(encoding="utf-8"))
    assert list(ty.scene.COLORS) == schema["$defs"]["colorName"]["enum"]


def test_a_color_is_a_code_or_a_name_of_the_list_and_a_color_of_the_theme_is_a_code():
    assert ty.trajectories("a", color="stable")["color"] == "stable"
    assert ty.marker(color="earth", edge="text") == {"color": "earth", "edge": "text"}
    assert ty.trajectories("a", color={"parameter": "e", "colormap": ["stable", "#ffffff"]})["color"]["colormap"] == ["stable", "#ffffff"]
    for unknown in ("teal", "Earth", "#82a2c", ""):
        with pytest.raises(ty.SceneError, match=r"^scene: the color of .*, not a #rrggbb color or one of text, gray, stable, .*, halley$"):
            ty.label("L", ty.at_point(0, 0), color=unknown)
    with pytest.raises(ty.SceneError, match=r"^scene: theme foreground is 'text', not a #rrggbb color$"):
        ty.Scene(theme={"foreground": "text"})


def over_time(colormap):
    return {"channel": "t", "colormap": colormap}


@pytest.mark.parametrize(
    ("place", "named"),
    [
        pytest.param(lambda s, _: s.body("b", frame="a", position=[0, 0, 0], color="earth"), True, id="body"),
        pytest.param(lambda s, _: s.text("T", at=(0.5, 0.5), color="text"), True, id="overlay"),
        pytest.param(lambda s, _: s.legend([ty.entry("E", colors=["#ffffff", "gray"])], at=(0.5, 0.5)), True, id="legend"),
        pytest.param(lambda _, a: a.append(ty.trajectories("a", head={"glow": {"channel": "t", "color": "error"}})), True, id="glow"),
        pytest.param(lambda _, a: a.append(ty.trajectories("a", color=over_time(["stable", "#ffffff"]))), True, id="colormap"),
        pytest.param(
            lambda s, a: a.append(
                ty.trajectories("a", color=over_time({"input": s.choice("c", ["x", "y"]), "map": {"x": "viridis", "y": ["sun", "moon"]}}))
            ),
            True,
            id="colormap by choice",
        ),
        pytest.param(lambda _, a: a.append(ty.trajectories("a", color="#8b5cf6")), False, id="code"),
        pytest.param(lambda _, a: a.append(ty.trajectories("a", color={"channel": "error", "colormap": "viridis"})), False, id="channel"),
        pytest.param(lambda _, a: a.append(ty.trajectories(ty.by_tags(color="stable"))), False, id="tag"),
        pytest.param(lambda s, _: s.body("earth", label="moon", frame="a", position=[0, 0, 0]), False, id="body without a color"),
        pytest.param(lambda s, _: s.body("tags", frame="a", position=[0, 0, 0], color="earth"), True, id="body named tags"),
        pytest.param(lambda s, _: s.body("map", label="moon", frame="a", position=[0, 0, 0]), False, id="body named map without a color"),
    ],
)
def test_a_scene_requires_the_names_of_the_colors_only_when_a_color_is_written_by_name(place, named):
    scene = ty.Scene()
    scene.frame("a")
    scene.trajectory_set("a", frame="a", tags={"color": "stable"}).add([[0, 0], [1, 1]], channels={"t": [0, 1], "error": [0, 1]})
    scene.clock("epoch", channels=["t"], frame_count=2, range=(0, 1))
    layers = [ty.trajectories("a")]
    place(scene, layers)
    scene.panel("p", frame="a", reference=ty.reference("a", 0), layers=layers)
    scene.show("p")
    assert ("colors.names" in scene.to_document().get("requires", [])) is named


def test_a_colormap_is_a_name_or_a_list_of_colors_wherever_a_name_is_taken():
    look = ty.Scene().choice("look", ["closed", "open"])
    over_e = ty.trajectories("a", color={"parameter": "e", "colormap": tuple(TEAL), "truncate": (1.0, 0.0)})
    assert over_e["color"] == {"parameter": "e", "colormap": TEAL, "truncate": [1.0, 0.0]}
    by_look = ty.trajectories("a", color={"parameter": "e", "colormap": {"input": look, "map": {"closed": "viridis", "open": TEAL[:2]}}})
    assert by_look["color"]["colormap"]["map"] == {"closed": "viridis", "open": TEAL[:2]}
    marker = ty.marker(color={"colormap": np.array(TEAL), "channel": "t"})
    assert marker["color"]["colormap"] == TEAL
    surface = ty.surface({"kind": "rational_s", "poles": "p", "x": [-2, 2], "y": [-2, 2]}, colormap=TEAL)
    assert surface["colormap"] == TEAL
    with pytest.raises(ty.SceneError, match=r"^panel: a color of the colormap of .* is 'teal', not a #rrggbb color"):
        ty.trajectories("a", color={"parameter": "e", "colormap": ["#004552", "teal"]})
    with pytest.raises(ty.SceneError, match=r"^panel: the colormap of .* at 'open' is \['#004552'\], not a name or at least two colors"):
        ty.trajectories("a", color={"parameter": "e", "colormap": {"input": look, "map": {"closed": "viridis", "open": ["#004552"]}}})
    with pytest.raises(ty.SceneError, match=r"^surface: a color of a surface colormap is '#00455'"):
        ty.surface({"kind": "rational_s", "poles": "p", "x": [-2, 2], "y": [-2, 2]}, colormap=["#00455", "#ccf1eb"])
    with pytest.raises(ty.SceneError, match=r"^surface: a surface colormap is .jet., not one of viridis"):
        ty.surface({"kind": "rational_s", "poles": "p", "x": [-2, 2], "y": [-2, 2]}, colormap="jet")


def test_drawing_options_kernel_taper_head_axes_and_grid():
    scene, _ = periodic_pair()
    e = scene.parameter("e", parameter="e")
    k = scene.parameter("k", parameter="@index")
    layer = ty.trajectories("closed", e, trail=0.3, taper=(0, 0), head={"color": "#f0e442", "size": 9})
    assert layer["trail"] == {"fraction": 0.3, "taper": {"width": 0.0, "opacity": 0.0}}
    assert layer["head"] == {"color": "#f0e442", "size": 9.0}
    assert ty.trajectories("closed", trail={"fraction": 0.3, "taper": {"opacity": 0.5}})["trail"] == {
        "fraction": 0.3,
        "taper": {"opacity": 0.5},
    }
    assert ty.trajectories("closed", head={})["head"] == {}
    assert ty.trajectories("closed", head={"max_size": 2})["head"] == {"max_size": 2.0}
    assert ty.axes(span="full") == {"kind": "axes", "span": "full"}
    assert ty.grid(labels=True) == {"kind": "grid", "labels": True}
    for call, match in (
        (lambda: ty.trajectories("closed", taper=(0, 0)), "panel: a taper is given without a trail"),
        (lambda: ty.trajectories("closed", trail=0.3, taper=(0, 1.5)), r"panel: the taper opacity of a trail is 1.5, not in \[0, 1\]"),
        (lambda: ty.trajectories("closed", trail={"fraction": 0.3, "taper": (0, 0)}, taper=(0, 0)), "given twice"),
        (lambda: ty.trajectories("closed", head={"size": 0}), "head: a head size is 0.0, not positive"),
        (lambda: ty.trajectories("closed", head={"max_size": 0}), "the max_size of a head is 0"),
        (lambda: ty.trajectories("closed", head={"colour": "#ffffff"}), "head: a head has unknown keys"),
        (lambda: ty.trajectories("closed", head=cast(Any, "yes")), "head"),
        (
            lambda: ty.trajectories("closed", highlight={"input": e, "kernel": {"width": 0.0, "opacity": 0.5}}),
            r"kernel's width is 0.0, not in \(0, 1\]",
        ),
        (lambda: ty.trajectories("closed", highlight={"input": e, "kernel": {"width": 0.1, "opacity": 1.5}}), "kernel's opacity"),
        (lambda: ty.trajectories("closed", highlight={"input": e, "kernel": {"width": 0.1}}), "a dict of width and opacity"),
        (lambda: ty.axes(span="half"), "an axes layer's span"),
        (lambda: ty.grid(labels=cast(Any, "yes")), "labels is 'yes', not a boolean"),
    ):
        with pytest.raises(ty.SceneError, match=match):
            call()
    scene.panel(
        "v",
        frame="root",
        reference=ty.reference("closed", 0),
        layers=[ty.trajectories("closed", highlight={"input": k, "kernel": {"width": 0.1, "opacity": 0.5}})],
    )
    scene.show("p", panel="v")
    assert scene.to_document()["panels"]["v"]["layers"][0]["highlight"] == {"input": "k", "kernel": {"width": 0.1, "opacity": 0.5}}


def arrows_scene() -> ty.Scene:
    scene = ty.Scene()
    rot = scene.frame("rot")
    scene.frame("inertial", parent=rot, rotation=ty.rotation("z", ty.channel("th")))
    vel = scene.trajectory_set("vel", frame=rot, tags={"g": "vel"}, attrs={"s": 0.5}, dtype="float64")
    vel.add(
        [[1.0, 0.0], [0.0, 1.0], [-1.0, 0.0]],
        channels={"t": [0.0, 1.0, 2.0], "th": [0.0, 0.5, 1.5], "vx": [0.0, -1.0, 0.0], "vy": [1.0, 0.0, -1.0]},
    )
    sticks = scene.trajectory_set("sticks", frame=rot, tags={"g": "sticks"}, dtype="float64")
    sticks.add([[2.0, 0.0, 0.0]] * 2, channels={"t": [0.5, 1.0], "th": [0.2, 0.4], "vx": [0.0] * 2, "vy": [1.0] * 2, "vz": [0.5] * 2})
    sticks.add([[0.0, 2.0, 0.0]] * 2, channels={"t": [1.5, 2.0], "th": [0.6, 1.0], "vx": [1.0] * 2, "vy": [0.0] * 2, "vz": [0.5] * 2})
    scene.clock("epoch", channels=["t"], frame_count=8, range=[0.0, 2.0])
    layers = [
        ty.arrow(vel, ("vx", "vy"), scale=ty.attr("s")),
        ty.arrow(sticks, ("vx", "vy", "vz"), scale=0.25, before="hidden", after="hidden", color="#ffffff", width=1.8, head=12),
        ty.arrow(ty.by_tags(g="none"), ("vx", "vy")),
    ]
    for frame in ("rot", "inertial"):
        scene.panel(frame, frame=frame, reference=ty.reference(vel, 0), layers=layers)
        scene.show(frame)
    scene.layout(ty.split("row", 0.5, "rot", "inertial"))
    return scene


def test_arrows_through_the_api_write_the_corpus_scene():
    scene = arrows_scene()
    document = scene.to_document()
    assert document["requires"] == ["layers.arrows"]
    assert document["panels"]["rot"]["layers"][1] == json.loads((CORPUS / "arrows" / "scene.tys").read_text())["panels"]["rot"]["layers"][1]
    jsonschema = pytest.importorskip("jsonschema")
    jsonschema.Draft202012Validator(json.loads((CORPUS.parent / "scene.schema.json").read_text())).validate(document)
    assert_writes_the_corpus_scene(scene, "arrows")


def inset_boxes_scene() -> ty.Scene:
    scene = ty.Scene()
    rot = scene.frame("rot")
    scene.frame("zoom", parent=rot, origin=[ty.channel("mx"), ty.channel("my"), 0.0], scale=ty.channel("k"))
    scene.frame("inertial", parent=rot, rotation=ty.rotation("z", ty.channel("th")))
    drv = scene.trajectory_set("drv", frame=rot, tags={"g": "drv"}, dtype="float64")
    drv.add(
        [[1.0, 0.0], [0.0, 1.0], [-1.0, 0.5]],
        channels={"t": [0.0, 1.0, 2.0], "mx": [0.5, 0.0, -0.5], "my": [0.0, 0.25, 0.5], "k": [2.0, 4.0, 10.0], "th": [0.0, 0.5, 1.5]},
    )
    scene.clock("epoch", channels=["t"], frame_count=8, range=[0.0, 2.0])
    box = ty.inset_box("closeup", color="#ffffff", opacity=0.5, width=1.5, dash=(4, 3), min_size=12)
    for frame in ("rot", "inertial"):
        scene.panel(frame, frame=frame, reference=ty.reference(drv, 0), layers=[ty.trajectories(drv), box])
    scene.panel(
        "closeup", frame="zoom", camera={"kind": "2d", "plane": "xy"}, reference=ty.reference(drv, 0), layers=[ty.trajectories(drv)]
    )
    for pid in ("rot", "inertial", "closeup"):
        scene.show(pid)
    scene.layout(ty.split("row", 0.5, "rot", ty.split("row", 0.5, "inertial", "closeup")))
    return scene


def test_inset_boxes_through_the_api_write_the_frames_and_layers_of_the_corpus_scene():
    scene = inset_boxes_scene()
    document = scene.to_document()
    corpus = json.loads((CORPUS / "inset-boxes" / "scene.tys").read_text())
    assert document["requires"] == ["layers.inset_box", "frames.origin_channel"]
    assert document["frames"]["zoom"] == corpus["frames"]["zoom"]
    assert document["panels"]["rot"]["layers"][1] == corpus["panels"]["rot"]["layers"][1]
    jsonschema = pytest.importorskip("jsonschema")
    jsonschema.Draft202012Validator(json.loads((CORPUS.parent / "scene.schema.json").read_text())).validate(document)


def test_a_trajectories_layer_left_out_of_the_fit():
    assert ty.trajectories("s", fit=False)["fit"] is False
    assert "fit" not in ty.trajectories("s")
    with pytest.raises(ty.SceneError, match=r"panel: a trajectories layer's fit is 'no', not a boolean"):
        ty.trajectories("s", fit=cast(Any, "no"))
    scene = inset_boxes_scene()
    scene._panels["closeup"]["layers"].append(ty.trajectories("drv", fit=False))
    jsonschema = pytest.importorskip("jsonschema")
    jsonschema.Draft202012Validator(json.loads((CORPUS.parent / "scene.schema.json").read_text())).validate(scene.to_document())


def test_an_inset_box_layer_fails_at_the_call_and_at_the_write():
    calls: tuple[tuple[dict[str, Any], str], ...] = (
        ({"dash": (4,)}, "inset-box: an inset box layer's dash"),
        ({"dash": (4, 0)}, "inset-box: an inset box layer's dash"),
        ({"min_size": -1}, "inset-box: an inset box layer's min_size"),
        ({"color": "white"}, "inset-box: an inset box layer's color"),
        ({"width": 0}, "panel: an inset box layer's width"),
        ({"opacity": 2}, "opacity"),
    )
    for kwargs, message in calls:
        with pytest.raises(ty.SceneError, match=message):
            ty.inset_box("closeup", **kwargs)
    scene = ty.Scene()
    rot = scene.frame("rot")
    with pytest.raises(ty.SceneError, match="origin: the position of body"):
        scene.body("b", frame=rot, position=[ty.channel("x"), 0.0, 0.0])
    with pytest.raises(ty.SceneError, match=r"context-number: the origin of frame"):
        scene.frame("zoom", parent=rot, origin=[ty.channel("@index"), 0.0, 0.0])
    for patch, message in (
        (
            {"layers": [ty.inset_box("nowhere")]},
            "inset-box: an inset box layer of panel 'rot' names 'nowhere', which is not a declared panel",
        ),
        ({"layers": [ty.inset_box("rot")]}, "inset-box: an inset box layer of panel 'rot' names its own panel"),
    ):
        scene = inset_boxes_scene()
        scene._panels["rot"] = {**scene._panels["rot"], **patch}
        with pytest.raises(ty.SceneError, match=message):
            scene.to_document()
    scene = inset_boxes_scene()
    other = scene.trajectory_set("other", frame="rot", tags={"g": "other"}, dtype="float64")
    other.add([[1.0, 0.0], [0.0, 1.0]], channels={"t": [0.0, 2.0], "mx": [0.0, 0.0], "k": [1.0, 1.0]})
    scene._panels["rot"] = {**scene._panels["rot"], "reference": {"sets": {"set": "other"}, "member": {"index": 0}}}
    with pytest.raises(
        ty.SceneError,
        match=r"transform-channels: panel 'rot': trajectory set 'other' lacks \['my'\] for the inset box of panel 'closeup' in frame 'rot'",
    ):
        scene.to_document()


def test_an_arrow_layer_fails_at_the_call_and_at_the_write():
    for kwargs, message in (
        ({"vector": ("vx",)}, "arrow: an arrow layer's vector"),
        ({"vector": ("vx", "@index")}, "arrow: @index is not allowed"),
        ({"scale": ty.channel("t")}, "arrow: the scale of an arrow layer takes a number or an attribute"),
        ({"head": 0.0}, "arrow: an arrowhead size"),
        ({"color": "white"}, "arrow: an arrow layer's color"),
        ({"before": "fade"}, "before-after: an arrow layer's before"),
    ):
        with pytest.raises(ty.SceneError, match=message):
            ty.arrow("vel", **{"vector": ("vx", "vy"), **kwargs})
    scene, moving, still = small()
    scene.panel("v", frame="root", reference=ty.reference(moving, 0), layers=[ty.arrow(still, ("vx", "vz"), scale=ty.attr("k"))])
    scene.show("p", panel="v")
    with pytest.raises(ty.SceneError) as e:
        scene.to_document()
    for expected in (
        "arrow: panel 'v': trajectory set 'still' lacks channels ['vx', 'vz']",
        "clock-channel-carried: panel 'v': trajectory set 'still'",
        "transform-channels: panel 'v'",
    ):
        assert expected in str(e.value)


def parameter_panel_scene() -> ty.Scene:
    scene = ty.Scene()
    frame = scene.frame("F")
    columns = {
        "fam-a": {"period": [1.0, 2.0, 4.0, 8.0], "ecc": [0.125, 0.25, 0.375, 0.5], "energy": [-1.5, -0.5, 0.5, 1.5]},
        "fam-b": {"period": [3.0, 5.0, 7.0], "ecc": [0.1875, 0.3125, 0.4375], "energy": [-2.0, -1.0, 0.5]},
        "lone": {"period": [1.0, 2.0]},
    }
    tags = {"fam-a": {"family": "a", "kind": "family"}, "fam-b": {"family": "b", "kind": "family"}, "lone": {"kind": "lone"}}
    for sid, values in columns.items():
        ts = scene.trajectory_set(sid, frame=frame, tags=tags[sid], dtype="float64")
        for i in range(len(values["period"])):
            ts.add(np.array([[float(i), 0.0], [float(i), 1.0]]), parameters={name: column[i] for name, column in values.items()})
    e = scene.parameter("e", parameter="ecc", default=0.3125)
    k = scene.parameter("k", parameter="@index", default=1)
    family = scene.choice("family", ["a", "b"])
    xaxis = scene.choice("xaxis", ["period", "energy", "@index"])
    yaxis = scene.choice("yaxis", ["ecc", "energy"], scope="per_panel")
    scene.clock("fraction", channels=["@index"], frame_count=4)
    chosen = ty.by_tags(family=family)
    scene.panel("orbits", frame=frame, reference=ty.reference(chosen, e), layers=[ty.trajectories(chosen)])
    scene.parameter_panel(
        "chart",
        x="period",
        y="ecc",
        log=["period"],
        label="Family",
        layers=[
            ty.parameter_layer(chosen, input=e, color={"parameter": "ecc", "colormap": "viridis"}),
            ty.parameter_layer("fam-b", color="#aa3300", line=False),
        ],
    )
    scene.parameter_panel(
        "axes",
        x=xaxis,
        y=yaxis,
        log=["period", "ecc"],
        layers=[
            ty.parameter_layer(ty.by_tags(kind="family"), input=e),
            ty.parameter_layer(ty.by_tags(kind="none")),
            ty.parameter_layer("fam-a", input=k),
        ],
    )
    scene.parameter_panel(
        "section",
        x="period",
        y="ecc",
        range={"x": [0.5, 9.0], "y": [0.0, 1.0]},
        forbidden_region={"x": [0.0, 2.0, 6.0, 10.0], "lower": [0.0, 0.125, 0.25, 0.5], "upper": [1.0, 0.75, 0.5, 0.5]},
        layers=[
            ty.parameter_layer("fam-b", color="#888888", line=False),
            ty.parameter_layer(
                "fam-a",
                color={"parameter": "energy", "colormap": "plasma", "range": [-1.5, 1.5]},
                line=False,
                marker={"shape": "dot"},
                colorbar=True,
            ),
            ty.parameter_layer("fam-a", line=False, marker={"shape": "ring"}),
        ],
    )
    scene.layout(ty.split("row", 0.5, "orbits", "chart"))
    return scene


def test_a_parameter_panel_through_the_api_writes_the_panels_of_the_corpus_scene():
    scene = parameter_panel_scene()
    document = scene.to_document()
    corpus = json.loads((CORPUS / "parameter-panel" / "scene.tys").read_text())
    assert document["requires"] == ["panels.parameters"]
    assert {pid: document["panels"][pid] for pid in ("chart", "axes")} == {pid: corpus["panels"][pid] for pid in ("chart", "axes")}
    names = {key: f"panels/section/forbidden_region/{key}" for key in ("x", "lower", "upper")}
    assert document["panels"]["section"] == corpus["panels"]["section"] | {"forbidden_region": names}
    jsonschema = pytest.importorskip("jsonschema")
    jsonschema.Draft202012Validator(json.loads((CORPUS.parent / "scene.schema.json").read_text())).validate(document)


def test_the_schema_refuses_a_color_of_a_parameter_layer_that_is_not_over_a_parameter():
    jsonschema = pytest.importorskip("jsonschema")
    validator = jsonschema.Draft202012Validator(json.loads((CORPUS.parent / "scene.schema.json").read_text()))
    document = parameter_panel_scene().to_document()
    layer = document["panels"]["chart"]["layers"][0]
    for color in ("#aa3300", {"parameter": "ecc", "colormap": "viridis", "range": [0.0, 1.0], "truncate": [1.0, 0.0]}):
        layer["color"] = color
        validator.validate(document)
    for color in ({"channel": "t", "colormap": "viridis"}, {"channel": "t", "thresholds": [0.0], "colors": ["#000000", "#ffffff"]}):
        layer["color"] = color
        with pytest.raises(jsonschema.ValidationError):
            validator.validate(document)


def test_a_scene_without_a_parameter_panel_does_not_require_the_feature():
    assert "panels.parameters" not in rotating_loop().to_document().get("requires", [])


def test_a_parameter_panel_fails_at_the_call():
    scene = parameter_panel_scene()
    layer = ty.parameter_layer("fam-a")
    calls: tuple[tuple[dict[str, Any], str], ...] = (
        ({"x": 3}, "parameter-panel: the x axis of parameter panel 'p' is 3, not the name of a parameter or a choice input"),
        ({"y": ""}, "parameter-panel: the y axis of parameter panel 'p' is '', not the name of a parameter or a choice input"),
        (
            {"x": Input("e", "parameter")},
            "parameter-panel: the x axis of parameter panel 'p' names 'e', which is a parameter, not a choice",
        ),
        ({"log": "period"}, "parameter-panel: the log of parameter panel 'p' is 'period', not a list of names of parameters"),
        ({"log": [1]}, "parameter-panel: the log of parameter panel 'p' is"),
        ({"layers": [{"input": "e"}]}, "parameter-panel: a layer of a parameter panel is"),
        (
            {"layers": [{"kind": "trajectories", "sets": {"set": "fam-a"}}]},
            "parameter-panel: a layer of a parameter panel has unknown keys",
        ),
        ({"label": 3}, "a panel label"),
        ({"range": {"z": [0, 1]}}, "parameter-panel: the range of parameter panel 'p' is"),
        ({"range": {"x": [1, 1]}}, "the range of the x axis of parameter panel 'p' is [1.0, 1.0], which does not increase"),
        ({"range": {"x": [0, 1]}, "log": ["period"]}, "the range of the x axis of parameter panel 'p' starts at 0.0"),
        ({"range": {"x": [0, 1]}, "x": Input("xaxis", "choice")}, "is given, and this axis is given by an input"),
        ({"forbidden_region": {"x": [0, 1]}}, "is not a dict with x, lower, and upper"),
        ({"forbidden_region": {"x": [0, 1], "lower": [0, 0], "upper": [1]}}, "not one length of two or more"),
        ({"forbidden_region": {"x": [1, 1], "lower": [0, 0], "upper": [1, 1]}}, "are not finite and increasing"),
        ({"forbidden_region": {"x": [0, 1], "lower": [2, 0], "upper": [1, 1]}}, "is above the upper one"),
        ({"forbidden_region": {"x": [0, 1], "lower": [0, 0], "upper": [1, 1]}, "log": ["period"]}, "start at 0.0"),
        (
            {"forbidden_region": {"x": [0, 1], "lower": [0, 0], "upper": [1, 1]}, "y": Input("yaxis", "choice")},
            "is given, and an axis is given by an input",
        ),
    )
    for kwargs, message in calls:
        with pytest.raises(ty.SceneError, match=re.escape(message)):
            scene.parameter_panel("p", **{"x": "period", "y": "ecc", "layers": [layer], **kwargs})
    with pytest.raises(ty.SceneError, match="identifier: panel 'chart' is declared twice"):
        scene.parameter_panel("chart", x="period", y="ecc", layers=[layer])
    layers: tuple[tuple[dict[str, Any], str], ...] = (
        ({"color": "red"}, "a parameter layer's color"),
        (
            {"color": {"colormap": "viridis", "channel": "t"}},
            "parameter-panel: a parameter layer's color is a #rrggbb color, a name of the list, or a colormap over a parameter",
        ),
        (
            {"color": ty.threshold_color("t", [0.0], ["#000000", "#ffffff"])},
            "parameter-panel: a parameter layer's color is a #rrggbb color",
        ),
        ({"line": "no"}, "parameter-panel: a parameter layer's line is 'no', not a boolean"),
        ({"marker": {"shape": "star"}}, "parameter-panel: a parameter layer's marker is {'shape': 'star'}, not"),
        ({"colorbar": True, "color": "#aa3300"}, "parameter-panel: a parameter layer with a colorbar has a fixed color"),
        ({"input": Input("family", "choice")}, "a parameter layer's input names 'family', which is a choice, not a parameter"),
    )
    for kwargs, message in layers:
        with pytest.raises(ty.SceneError, match=re.escape(message)):
            ty.parameter_layer("fam-a", **kwargs)
    with pytest.raises(ty.SceneError, match="set-query"):
        ty.parameter_layer(3)


def test_the_curves_of_a_forbidden_region_may_be_infinite_or_nan():
    scene = parameter_panel_scene()
    upper = [1.0, np.inf, np.nan]
    scene.parameter_panel(
        "p",
        x="period",
        y="ecc",
        forbidden_region={"x": [1, 2, 3], "lower": np.negative(upper), "upper": upper},
        layers=[ty.parameter_layer("fam-a")],
    )
    stored = ty.Container(scene.to_container()).array("panels/p/forbidden_region/upper")
    np.testing.assert_array_equal(stored, upper)


def test_a_parameter_panel_fails_at_the_write():
    def broken(declare) -> str:
        scene = parameter_panel_scene()
        declare(scene)
        with pytest.raises(ty.SceneError) as failure:
            scene.to_document()
        return str(failure.value)

    def panel(**kwargs):
        return lambda scene: scene.parameter_panel("p", **{"x": "period", "y": "ecc", "layers": [ty.parameter_layer("fam-a")], **kwargs})

    assert "parameter-panel: the x axis of parameter panel 'p' names 'nothing', which is not an input" in broken(
        panel(x={"input": "nothing"})
    )
    assert "parameter-panel: the y axis of parameter panel 'p' names 'e', which is a parameter, not a choice" in broken(
        panel(y={"input": "e"})
    )
    lacks = broken(panel(layers=[ty.parameter_layer("lone")]))
    assert "parameter-panel: panel 'p': trajectory set 'lone' lacks parameter 'ecc' for the y axis" in lacks
    lacks = broken(lambda scene: scene.parameter_panel("p", x=Input("xaxis", "choice"), y="period", layers=[ty.parameter_layer("lone")]))
    assert "parameter-panel: panel 'p' with {'xaxis': 'energy'}: trajectory set 'lone' lacks parameter 'energy' for the x axis" in lacks
    assert "{'xaxis': '@index'}" not in lacks
    assert "set-query: a layer of parameter panel 'p' names 'gone', which is not a trajectory set" in broken(
        panel(layers=[ty.parameter_layer("gone")])
    )
    assert "parameter-panel: a layer of parameter panel 'p' names 'gone', which is not an input" in broken(
        panel(layers=[ty.parameter_layer("fam-a", input="gone")])
    )
    assert "parameter-panel: a layer of parameter panel 'p' names 'family', which is a choice, not a parameter" in broken(
        panel(layers=[ty.parameter_layer("fam-a", input="family")])
    )

    def per_panel(scene):
        own = scene.parameter("own", parameter="ecc", scope="per_panel")
        scene.parameter_panel("p", x="period", y="ecc", layers=[ty.parameter_layer("fam-a", input=own)])

    assert "parameter-panel: a layer of parameter panel 'p' names 'own', which is not a shared input" in broken(per_panel)
    assert "parameter-panel: panel 'p': trajectory set 'lone' lacks parameter 'ecc' for input 'e'" in broken(
        panel(y="period", layers=[ty.parameter_layer("lone", input="e")])
    )
    positive = "parameter-panel: panel 'p': parameter 'energy' of trajectory set 'fam-a' is not positive on every member"
    assert f"{positive}, and the y axis is logarithmic" in broken(panel(y="energy", log=["energy"]))
    assert "parameter-panel: panel 'p': parameter '@index' of trajectory set 'fam-a' is not positive on every member" in broken(
        panel(x="@index", log=["@index"])
    )
    lacks = broken(panel(layers=[ty.parameter_layer("fam-a", color={"colormap": "viridis", "parameter": "gone"})]))
    assert re.search(
        r"^  parameter-panel: panel 'p': trajectory set 'fam-a' lacks parameter 'gone' for a layer's color$", lacks, re.MULTILINE
    ), lacks
    assert "panel: a colormap of panel 'p' names 'gone', which is not an input" in broken(
        panel(layers=[ty.parameter_layer("fam-a", color={"colormap": {"input": "gone", "map": {"a": "viridis"}}, "parameter": "ecc"})])
    )

    def camera(scene):
        panel()(scene)
        scene.show("q", panel="p", camera="xy")

    assert "state: shown panel 'q' has the camera 'xy', but its declared panel 'p' leaves the camera switch out" in broken(camera)


def test_an_inset_box_does_not_name_a_parameter_panel():
    scene = parameter_panel_scene()
    scene._panels["orbits"]["layers"].append(ty.inset_box("chart"))
    with pytest.raises(
        ty.SceneError, match="inset-box: an inset box layer of panel 'orbits' names panel 'chart', which is a parameter panel"
    ):
        scene.to_document()


def test_a_caption_readout_is_checked_through_the_first_panel_that_is_not_a_parameter_panel():
    scene = parameter_panel_scene()
    scene.layout(ty.split("row", 0.5, "chart", "orbits"))
    scene.readout("caption", "e = ", {"parameter": "ecc"})
    scene.readout("panel", "T = ", {"parameter": "period"})
    scene.to_document()
    scene.readout("caption", {"parameter": "gone"})
    with pytest.raises(
        ty.SceneError, match=re.escape("the caption readout through panel 'orbits' with {'family': 'a'} names parameter 'gone'")
    ):
        scene.to_document()


def test_a_parameter_panel_alone_is_a_scene():
    scene = parameter_panel_scene()
    del scene._panels["orbits"], scene._panels["axes"]
    scene.layout("chart")
    scene.slider("e", label="e", domain="fam-a")
    scene.readout("caption", "e = ", {"parameter": "ecc"})
    document = scene.to_document()
    assert list(document["initial"]["panels"]) == ["chart"]
    scene.readout("caption", {"parameter": "gone"})
    scene.readout("panel", {"channel": "gone"})
    assert len(scene.to_document()["readouts"]) == 3


PNG = b"\x89PNG\r\n\x1a\n" + bytes(range(32))
WEBP = b"RIFF\x00\x00\x00\x00WEBPVP8 " + bytes(16)


def true_size(**body: Any) -> ty.Scene:
    scene = ty.Scene()
    rot = scene.frame("rot", label="rotating")
    scene.frame("inertial", parent=rot, rotation=ty.rotation("z", ty.channel("a")))
    scene.frame("scaled", parent=rot, origin=[ty.attr("d"), 0.0, 0.0], rotation=ty.rotation("x", 0.25), scale=ty.attr("k"))
    turned = scene.frame("turned", parent=rot, origin=[ty.attr("d"), 0.0, 0.0], rotation=ty.rotation("z", np.pi))
    b1 = scene.body("b1", frame=turned, position=[0.0, 0.0, 0.0], **body)
    b2 = scene.body("b2", frame=rot, position=[-0.3, 0.0, 0.0], radius=0.05)
    b3 = scene.body("b3", frame=rot, position=[0.0, 0.4, 0.0])
    loop = scene.trajectory_set("loop", frame=rot, attrs={"d": 0.5, "k": 2.0}, periodic=True)
    loop.add(LOOP, channels={"a": ANGLE})
    loop.describe("a", interp="linear")
    frame = scene.choice("frame", ["rot", "inertial", "scaled"], scope="per_panel")
    scene.clock("fraction", channels=["@index", "a"], frame_count=8)
    layers = [ty.body(b1, true_size=True), ty.body(b2, true_size=True, trail=0.5), ty.body(b1), ty.body(b3, true_size=False)]
    scene.panel("v", frame=frame, reference=ty.reference(loop, 0), layers=layers, camera={"kind": "3d"})
    scene.show("p1", panel="v")
    return scene


def test_true_size_through_the_api_writes_the_corpus_scene():
    corpus = ty.container.Container.read(CORPUS / "true-size" / "data.tyd")
    texture, rings = corpus.array("b1/texture").tobytes(), corpus.array("b1/rings").tobytes()
    scene = true_size(radius=0.1, texture=texture, rings={"inner": 1.5 * 0.1, "outer": 2.5 * 0.1, "texture": rings}, portrait=(0.5, 0.2))
    document = scene.to_document()
    assert document["requires"] == ["bodies.radius"]
    assert document["bodies"]["b1"]["portrait"] == {"longitude": 0.5, "latitude": 0.2}
    jsonschema = pytest.importorskip("jsonschema")
    jsonschema.Draft202012Validator(json.loads((CORPUS.parent / "scene.schema.json").read_text())).validate(document)
    assert_writes_the_corpus_scene(scene, "true-size")


def test_a_texture_is_stored_from_bytes_or_a_path(tmp_path):
    path = tmp_path / "map.webp"
    path.write_bytes(WEBP)
    for texture in (WEBP, path, str(path)):
        scene = true_size(radius=0.1, texture=texture)
        document, data = scene.to_document(), scene.to_container()
        assert document["bodies"]["b1"]["texture"] == "bodies/b1/texture"
        assert "portrait" not in document["bodies"]["b1"]
        assert ty.container.Container(data).array("bodies/b1/texture").tobytes() == WEBP


@pytest.mark.parametrize("name", ty.scene._SHIPPED_MAPS)
def test_a_shipped_map_is_stored_once_with_its_portrait(name):
    scene = true_size(radius=0.1, texture=name)
    scene.body("twin", frame="rot", position=[0.0, -0.4, 0.0], radius=0.02, texture=name)
    document, data = scene.to_document(), scene.to_container()
    assert document["bodies"]["b1"]["texture"] == document["bodies"]["twin"]["texture"] == f"maps/{name}"
    stored = ty.container.Container(data).array(f"maps/{name}").tobytes()
    assert stored[:4] == b"RIFF"
    assert stored[8:12] == b"WEBP"
    assert document["bodies"]["b1"].get("portrait") == ty.scene._PORTRAITS.get(name)


MAP_SIZES_OTHER_THAN_2048_BY_1024 = {
    "mars": (4096, 2048),
    "deimos": (1440, 720),
    "miranda": (1440, 720),
    "ariel": (1440, 720),
    "umbriel": (1440, 720),
    "titania": (1440, 720),
    "oberon": (1440, 720),
    "uranus": (720, 360),
    "neptune": (720, 360),
}


@pytest.mark.parametrize("name", ty.scene._SHIPPED_MAPS)
def test_each_globe_is_shipped_at_2048_by_1024_or_at_the_size_of_its_source(name):
    data = (Path(ty.scene.__file__).parent / "_maps" / f"{name}.webp").read_bytes()
    assert data[12:16] == b"VP8 "
    size = tuple(int.from_bytes(data[at : at + 2], "little") & 0x3FFF for at in (26, 28))
    assert size == MAP_SIZES_OTHER_THAN_2048_BY_1024.get(name, (2048, 1024))


@pytest.mark.parametrize("name", ty.scene._SHIPPED_MAPS)
def test_the_image_named_after_a_shipped_map_is_its_portrait_disk_of_128_by_128_pixels(name):
    scene = true_size(radius=0.1, image=name)
    scene.body("twin", frame="rot", position=[0.0, -0.4, 0.0], image=name)
    document = scene.to_document()
    assert document["bodies"]["b1"]["image"] == document["bodies"]["twin"]["image"] == f"disks/{name}"
    stored = document_bytes(scene, f"disks/{name}")
    assert stored == (Path(ty.scene.__file__).parent / "_maps" / "disks" / f"{name}.webp").read_bytes()
    assert stored[12:16] == b"VP8X"
    assert tuple(1 + int.from_bytes(stored[at : at + 3], "little") for at in (24, 27)) == (128, 128)


@pytest.mark.parametrize("name", ["eris", "Io", "disks/io"])
@pytest.mark.parametrize(("key", "rule"), [("image", "timeline"), ("texture", "body-radius")])
def test_a_name_that_is_neither_a_file_nor_a_shipped_map_is_refused_with_the_shipped_names(name, key, rule):
    with pytest.raises(
        ty.SceneError,
        match=rf"^{rule}: the {key} of body 'b1' is {name!r}, which is neither a file nor one of the shipped maps "
        r"sun, mercury, .*, pluto, charon$",
    ):
        true_size(radius=0.1, **{key: name})


def test_every_map_in_the_package_is_shipped():
    disks = {p.stem for p in (Path(ty.scene.__file__).parent / "_maps" / "disks").glob("*.webp")}
    assert disks == set(ty.scene._SHIPPED_MAPS)
    names = {p.stem for p in (Path(ty.scene.__file__).parent / "_maps").glob("*.webp")}
    assert names == {*ty.scene._SHIPPED_MAPS, "saturn-rings"}


def test_the_rings_of_saturn_scale_with_its_radius():
    scene = true_size(radius=2.0, texture="saturn", rings="saturn")
    rings = scene.to_document()["bodies"]["b1"]["rings"]
    assert rings["texture"] == "maps/saturn-rings"
    assert rings["inner"] == pytest.approx(2.0 * 74658 / 60268)
    assert rings["outer"] == pytest.approx(2.0 * 136775 / 60268)
    assert document_bytes(scene, "maps/saturn-rings")[:4] == b"RIFF"


def document_bytes(scene: ty.Scene, name: str) -> bytes:
    return ty.container.Container(scene.to_container()).array(name).tobytes()


def test_true_size_is_checked():
    with pytest.raises(ty.SceneError, match=r"^body-radius: .*radius"):
        true_size(radius=0.0)
    with pytest.raises(ty.SceneError, match=r"^body-radius: .*not a radius"):
        true_size(texture=PNG)
    with pytest.raises(ty.SceneError, match=r"^body-radius: .*not a radius"):
        true_size(portrait=(0.1, 0.0))
    with pytest.raises(ty.SceneError, match=r"^body-radius: .*rings"):
        true_size(radius=0.1, rings={"inner": 0.3, "outer": 0.2, "texture": PNG})
    with pytest.raises(ty.SceneError, match=r"^body-radius: .*PNG"):
        true_size(radius=0.1, texture=b"GIF89a")
    with pytest.raises(ty.SceneError, match=r"^body-radius: .*PNG or WebP"):
        true_size(radius=0.1, rings={"inner": 0.15, "outer": 0.25, "texture": b"\xff\xd8\xff" + bytes(8)})
    with pytest.raises(ty.SceneError, match=r"^true-size:"):
        ty.body("b1", true_size=cast(Any, 1))
    scene = true_size(radius=0.1)
    scene._panels["v"]["layers"].append(ty.body("b3", true_size=True))
    with pytest.raises(ty.SceneError, match=r"true-size: .*b3"):
        scene.to_document()


def moon_about_its_planet(**layer: Any) -> ty.Scene:
    scene = ty.Scene()
    ecl = scene.frame("ecl")
    planets = scene.trajectory_set("planets", frame=ecl)
    planets.add(np.array([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0]]), channels={"t": np.array([0.0, 1.0])})
    planet = scene.body("planet", trajectory=(planets, 0))
    centered = scene.frame("planet-c", parent=ecl, origin={"body": "planet"})
    moons = scene.trajectory_set("moons", frame=centered)
    moons.add(np.array([[0.01, 0.0, 0.0], [0.0, 0.01, 0.0]]), channels={"t": np.array([0.0, 1.0])})
    moon = scene.body("moon", trajectory=(moons, 0))
    scene.body("sun", frame=ecl, position=[0.0, 0.0, 0.0])
    view = scene.frame("moon-c", parent=centered, origin={"body": "moon"})
    scene.clock("epoch", channels=["t"], frame_count=8, range=(0.0, 1.0))
    scene.panel("v", frame=view, reference=ty.reference(planets, 0), layers=[ty.body(moon, trail=0.5, **layer), ty.body(planet)])
    scene.show("p1", panel="v")
    return scene


def test_a_trail_with_origins_at_the_clock_value_requires_its_feature():
    document = moon_about_its_planet(trail_origins="clock").to_document()
    assert document["panels"]["v"]["layers"][0]["trail_origins"] == "clock"
    assert "layers.trail_origins" in document["requires"]
    jsonschema = pytest.importorskip("jsonschema")
    jsonschema.Draft202012Validator(json.loads((CORPUS.parent / "scene.schema.json").read_text())).validate(document)
    assert "layers.trail_origins" not in moon_about_its_planet().to_document()["requires"]
    assert "layers.trail_origins" not in moon_about_its_planet(trail_origins="vertex").to_document()["requires"]


def test_trail_origins_is_checked():
    with pytest.raises(ty.SceneError, match=r"^trail-origins: .*'sample'"):
        ty.body("moon", trail=0.5, trail_origins="sample")
    scene = moon_about_its_planet()
    scene._panels["v"]["layers"].append(ty.body("sun", trail=0.5, trail_origins="clock"))
    with pytest.raises(ty.SceneError, match=r"trail-origins: .*'sun'"):
        scene.to_document()


def test_a_label_with_symbols_is_stored_as_typed():
    jsonschema = pytest.importorskip("jsonschema")
    label = r"Initial $\dot{x}_0$ for \$5"
    scene = ty.Scene(title=label)
    frame = scene.frame("root", label=label, axes=[label, [label, ty.sub("0")], "z"])
    scene.body("b", frame=frame, position=[0, 0, 0], label=label)
    ts = scene.trajectory_set("s", frame=frame, label=label)
    ts.add(np.array([[0.0, 0, 0], [1.0, 0, 0]]), channels={"t": [0.0, 1.0]}, parameters={"jacobi": 3.0}, label=label)
    ts.describe("jacobi", label=label)
    choice = scene.choice("side", ["a", "b"], labels=[label, label])
    member = scene.parameter("member", parameter="jacobi", default=3.0)
    shown = scene.toggle("shown", default=True)
    scene.clock(channels=["t"], labels=[label], frame_count=4, seconds=4)
    scene.panel(
        "v",
        label=label,
        frame=frame,
        reference=ty.reference(ts, member),
        layers=[ty.trajectories(ts), ty.label(label, ty.at_point(0, 0))],
    )
    scene.slider(member, label=label, domain=ts)
    scene.tabs(choice, label=label)
    scene.toggle_control(shown, label=label)
    scene.action_control(label, 0, 1)
    scene.step("first", 1, label=label)
    scene.text(label, at=[0.5, 0.5])
    scene.legend([ty.entry(label, line={"color": "#ffffff"}), ty.entry([label, ty.sub("0")], colors=["#ffffff"])], at=[0.5, 0.5])
    scene.show("p", panel="v")
    doc = scene.to_document()
    stored = [
        doc["title"],
        doc["frames"]["root"]["label"],
        doc["frames"]["root"]["axes"][0],
        doc["frames"]["root"]["axes"][1][0],
        doc["bodies"]["b"]["label"],
        doc["trajectory_sets"]["s"]["label"],
        *doc["trajectory_sets"]["s"]["labels"],
        doc["trajectory_sets"]["s"]["parameters"]["jacobi"]["label"],
        *doc["inputs"]["side"]["labels"],
        *doc["clock"]["labels"],
        doc["panels"]["v"]["label"],
        doc["panels"]["v"]["layers"][1]["text"],
        *(c["label"] for c in doc["controls"]),
        doc["steps"][0]["label"],
        doc["overlays"][0]["text"],
        doc["overlays"][1]["entries"][0]["label"],
        doc["overlays"][1]["entries"][1]["label"][0],
    ]
    assert stored == [label] * len(stored)
    jsonschema.Draft202012Validator(json.loads((CORPUS.parent / "scene.schema.json").read_text())).validate(doc)


def test_a_camera_that_follows_and_an_inset_are_written_as_declared():
    corpus = json.loads((CORPUS / "follow-camera" / "scene.tys").read_text())
    scene = ty.Scene(title="a camera that follows", theme=corpus["theme"])
    assert scene.theme == corpus["theme"]
    node = ty.inset("main", "close", at=(0.2, 0.5), size=0.4, portrait={"at": [0.5, 0.2]})
    assert node == {
        "kind": "inset",
        "a": {"kind": "panel", "id": "main"},
        "b": {"kind": "panel", "id": "close"},
        "at": [0.2, 0.5],
        "size": 0.4,
        "portrait": {"at": [0.5, 0.2]},
    }
    layer = ty.label("Network", ty.at_point(0, 0, 0), weight="light", max_width=2)
    assert (layer["weight"], layer["max_width"]) == ("light", 2.0)
    slide = ty.keyframes((0.0, -12.0), (1.0, 12.0, "smooth"))
    assert ty.label("Earth", ty.at_point(0, 0, 0), offset=(slide, 10))["offset"] == [slide, 10.0]
    fade = ty.keyframes((0.0, 0.05), (4.0, 0.3))
    assert ty.trajectories("craft", trail=fade, taper=(1, 0.7))["trail"] == {"fraction": fade, "taper": {"width": 1.0, "opacity": 0.7}}
    assert ty.trajectories("craft", trail=fade)["trail"] == {"fraction": fade}
    assert ty.marker("soft", 40)["shape"] == "soft"


@pytest.mark.parametrize(
    ("make", "message"),
    [
        (lambda: ty.trajectories("craft", trail=ty.keyframes((0, 0.5), (1, 0))), "trail fraction"),
        (lambda: ty.label("a", ty.at_point(0, 0, 0), offset=(1, 2, 3)), "label: a label's offset is [1, 2, 3], not two lengths"),
        (lambda: ty.label("a", ty.at_point(0, 0, 0), max_width=0), "the max_width of a label is 0"),
        (lambda: ty.label("a", ty.at_screen(0, 0), max_width=1), "label: a label at a place on the screen does not take a max_width"),
        (lambda: ty.label("a", ty.at_point(0, 0, 0), weight="heavy"), "timeline: the weight of a label"),
        (lambda: ty.inset("a", "b", at=(1.2, 0.5), size=0.4), "inset: an inset is placed at"),
        (lambda: ty.inset("a", "b", at=(0.2, 0.5), size=0), "inset: the size of an inset is 0.0"),
        (
            lambda: ty.inset("a", "b", at=(0.2, 0.5), size=0.4, portrait={"width": 1}),
            "inset: the portrait of an inset is a dict of at and size",
        ),
        (lambda: ty.Scene(theme={"light": "#ffffff"}), "scene: the light colors of a theme"),
        (lambda: ty.Scene(theme={"light": {"#ffe680": "ochre"}}), "a light theme color"),
    ],
)
def test_the_fields_of_an_inset_a_fitted_label_and_a_light_theme_are_checked(make, message):
    with pytest.raises(ty.SceneError, match=re.escape(message)):
        make()
