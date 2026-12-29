from __future__ import annotations

import json
from pathlib import Path
from typing import Any, cast

import numpy as np
import pytest

import pytycho as ty
from pytycho.container import Container

CORPUS = Path(__file__).resolve().parents[1] / "spec" / "conformance"
PNG = b"\x89PNG\r\n\x1a\n" + bytes(range(32))


def base(*, layers: Any = None, camera: Any = None, clock: dict[str, Any] | None = None) -> tuple[ty.Scene, ty.TrajectorySet]:
    scene = ty.Scene(title="timeline", theme={"background": "#ffffff", "foreground": "#000000", "font": "serif", "gutter": "#ffffff"})
    root = scene.frame("root", axes=("x", "y", "z"))
    a = scene.trajectory_set("a", frame=root, dtype="float64")
    t = np.arange(5.0)
    for y in (0.0, 1.0):
        a.add(np.column_stack([t, np.full(5, y)]), channels={"t": t, "tau": 10.0 - t, "S": np.array([1.0, -1.0, 1.0, -1.0, 1.0])})
    scene.clock(
        **(clock or {"mode": "epoch", "channels": ["t"], "frame_count": 10, "seconds": 5.0, "keyframes": [(0, 0), (5, 4, "smooth")]})
    )
    scene.panel("v", frame=root, reference=ty.reference(a, 0), layers=layers if layers is not None else [ty.trajectories(a)], camera=camera)
    scene.show("p", panel="v")
    return scene, a


def test_keyframes_and_fade_write_keyframes():
    assert ty.keyframes((0, 1), (2, 3, "smooth")) == {"keyframes": [[0.0, 1.0], [2.0, 3.0, "smooth"]]}
    assert ty.fade(1.0, 3.0, duration=0.5) == {"keyframes": [[1.0, 0.0], [1.5, 1.0, "smooth"], [3.0, 1.0], [3.5, 0.0, "smooth"]]}
    with pytest.raises(ty.SceneError, match=r"^keyframes:"):
        ty.keyframes((1, 0), (0, 1))
    with pytest.raises(ty.SceneError, match=r"^ease:"):
        ty.keyframes((0, 0), (1, 1, "bounce"))
    with pytest.raises(ty.SceneError, match=r"^keyframes:"):
        ty.keyframes()


def test_clock_keyframes_and_requires():
    scene, _ = base()
    doc = scene.to_document()
    assert doc["version"] == "0.6"
    assert doc["requires"] == ["clock.keyframes"]
    assert doc["clock"]["keyframes"] == [[0.0, 0.0], [5.0, 4.0, "smooth"]]
    with pytest.raises(ty.SceneError, match=r"^clock-keyframes:"):
        ty.Scene().clock("epoch", channels=["t"], frame_count=4, range=(0, 1), keyframes=[(0, 0)])
    with pytest.raises(ty.SceneError, match=r"^clock-keyframes:"):
        ty.Scene().clock("fraction", channels=["t"], frame_count=4, keyframes=[(0, 0)])
    with pytest.raises(ty.SceneError, match=r"^clock-mode:"):
        ty.Scene().clock("epoch", channels=["t"], frame_count=4)
    with pytest.raises(ty.SceneError, match=r"^steps:"):
        ty.Scene().clock("fraction", channels=["t"], frame_count=4, end="pause")


def test_a_layer_clock_reads_its_own_channel():
    assert ty.layer_clock("tau", range=(10, 0)) == {"channel": "tau", "range": [10.0, 0.0]}
    with pytest.raises(ty.SceneError, match=r"^layer-clock:"):
        ty.layer_clock("tau")
    with pytest.raises(ty.SceneError, match=r"^layer-clock:"):
        ty.layer_clock("tau", range=(0, 1), keyframes=[(0, 0)])
    scene, _ = base(layers=[ty.trajectories("a", reveal="grow", head=True, clock=ty.layer_clock("tau", keyframes=[(0, 10), (5, 6)]))])
    assert scene.to_document()["requires"] == ["clock.keyframes", "layers.clock"]


def test_a_layer_clock_needs_its_channel_and_not_the_scene_clock():
    scene = ty.Scene()
    root = scene.frame("root")
    a = scene.trajectory_set("a", frame=root, dtype="float64")
    a.add(np.zeros((3, 2)) + np.arange(3.0)[:, None], channels={"t": np.arange(3.0)})
    b = scene.trajectory_set("b", frame=root, dtype="float64")
    b.add(np.zeros((3, 2)), channels={"k": np.array([0.0, 1.0, 0.5])})
    scene.clock("epoch", channels=["t"], frame_count=4, range=(0, 2))
    scene.panel(
        "v", frame=root, reference=ty.reference(a, 0), layers=[ty.trajectories(b, reveal="grow", clock=ty.layer_clock("k", range=(0, 1)))]
    )
    scene.show("p", panel="v")
    with pytest.raises(ty.SceneError, match=r"monotone-clock-channel: .*layer clock channel 'k'"):
        scene.to_document()
    scene._panels["v"]["layers"] = [ty.trajectories(b, reveal="grow", clock=ty.layer_clock("nope", range=(0, 1)))]
    with pytest.raises(ty.SceneError, match=r"clock-channel-carried: .*lacks channel 'nope'"):
        scene.to_document()
    scene._panels["v"]["layers"] = [ty.trajectories(b, reveal="grow", clock=ty.layer_clock("@index", range=(0, 2)))]
    assert scene.to_document()["requires"] == ["layers.clock"]


def test_camera_keyframe_checks_its_keyframes():
    key = ty.camera_keyframe(1.0, center=(0, 1), width=2.0)
    assert key == {"at": 1.0, "width": 2.0, "center": [0.0, 1.0], "ease": "smooth"}
    assert ty.camera_keyframe(0.0, follow=ty.follow(0, 1), width=1.0)["follow"] == [{"layer": 0, "member": 1}]
    with pytest.raises(ty.SceneError, match=r"^camera-keyframes:"):
        ty.camera_keyframe(0.0, width=1.0)
    with pytest.raises(ty.SceneError, match=r"^camera-keyframes:"):
        ty.camera_keyframe(0.0, center=(0, 0), width=0.0)
    with pytest.raises(ty.SceneError, match=r"^camera-keyframes:"):
        base(
            camera={
                "kind": "2d",
                "keyframes": [ty.camera_keyframe(2.0, center=(0, 0), width=1.0), ty.camera_keyframe(1.0, center=(0, 0), width=1.0)],
            }
        )
    with pytest.raises(ty.SceneError, match=r"^camera-keyframes: a camera keyframe gives a height"):
        base(camera={"kind": "2d", "keyframes": [ty.camera_keyframe(0.0, center=(0, 0), width=1.0, height=1.0)]})
    with pytest.raises(ty.SceneError, match=r"^camera-keyframes: some keyframes"):
        base(
            camera={
                "kind": "2d",
                "aspect": "free",
                "keyframes": [
                    ty.camera_keyframe(0.0, center=(0, 0), width=1.0, height=1.0),
                    ty.camera_keyframe(1.0, center=(0, 0), width=1.0),
                ],
            }
        )


def test_camera_targets_are_checked_against_the_panel():
    keys = [ty.camera_keyframe(0.0, follow=ty.follow(1, 0), width=1.0)]
    scene, _ = base(layers=[ty.trajectories("a"), ty.axes()], camera={"kind": "2d", "keyframes": keys})
    with pytest.raises(ty.SceneError, match=r"camera-keyframes: .*axes layer, not a trajectories layer"):
        scene.to_document()
    scene, _ = base(
        layers=[ty.trajectories("a")], camera={"kind": "2d", "keyframes": [ty.camera_keyframe(0.0, follow=ty.follow(0, 2), width=1.0)]}
    )
    with pytest.raises(ty.SceneError, match=r"camera-keyframes: .*member 2 .*not below the trajectory count 2"):
        scene.to_document()


def test_a_camera_follows_the_midpoint_and_blends_geometrically():
    keys = [
        ty.camera_keyframe(0.0, center=(0, 0), width=1.0),
        ty.camera_keyframe(4.0, follow=[ty.follow(0, 0), ty.follow(0, 1)], offset=(0, 1), width=4.0, ease="linear"),
    ]
    scene, _ = base(layers=[ty.trajectories("a", reveal="grow", head=True)], camera={"kind": "2d", "keyframes": keys})
    doc = scene.to_document()
    assert doc["requires"] == ["clock.keyframes", "camera.keyframes"]
    assert doc["panels"]["v"]["camera"]["keyframes"][1]["follow"] == [{"layer": 0, "member": 0}, {"layer": 0, "member": 1}]


def test_labels_take_parts_and_anchors():
    layer = ty.label(
        ["t = ", ty.clock_value(factor=2.0, decimals=1), " days, ", ty.keyframed_number((0, 0), (5, 1000), decimals=0, grouping=True)],
        ty.at_member("a", 1),
        offset=(4, -4),
        align="end",
        baseline="bottom",
        size=15,
        color="#123456",
        weight="bold",
        box={"fill": "#ffffff", "edge": "#999999", "pad": 3, "radius": 2, "opacity": 0.9},
        leader={"color": "#000000", "width": 1.0},
        opacity=ty.fade(1.0, 3.0),
    )
    assert layer["text"][1] == {"clock": "value", "decimals": 1, "factor": 2.0}
    assert layer["at"] == {"sets": {"set": "a"}, "member": 1}
    assert ty.timed_text((0, "one"), (2, "two")) == {"timed_text": [[0.0, "one"], [2.0, "two"]]}
    with pytest.raises(ty.SceneError, match=r"^timeline-parts:"):
        ty.timed_text((2, "two"), (0, "one"))
    with pytest.raises(ty.SceneError, match=r"^timeline-parts:"):
        ty.clock_value(digits=3, decimals=1)
    with pytest.raises(ty.SceneError, match=r"^label:"):
        ty.label("x", {"nowhere": 1})
    scene, _ = base(
        layers=[ty.trajectories("a"), layer, ty.label("far", ty.at_point(0, 0, frame="nope")), ty.label("s", ty.at_screen(0.5, 0.5))]
    )
    with pytest.raises(ty.SceneError, match=r"label: .*'nope', which is not a frame"):
        scene.to_document()
    scene, _ = base(layers=[ty.trajectories("a"), ty.label("seven", ty.at_member("a", 7))])
    with pytest.raises(ty.SceneError, match=r"label: .*member 7 is not below"):
        scene.to_document()
    scene, _ = base(layers=[ty.trajectories("a"), layer, ty.label("s", ty.at_screen(0.5, 0.5))])
    assert "layers.label" in scene.to_document()["requires"]


def test_points_appear_as_the_reading_passes_them():
    scene, _ = base(
        layers=[
            ty.points("a", 0, reveal="grow", marker=ty.marker("diamond", 9, "#ffffff", "#1f4e79", 2.0)),
            ty.points("a", 1, after="hidden"),
        ]
    )
    assert "layers.points" in scene.to_document()["requires"]
    with pytest.raises(ty.SceneError, match=r"^points:"):
        ty.points("a", reveal="trail")


def test_points_take_the_colors_of_a_trajectories_layer():
    by_height = {"colormap": "magma", "channel": "t", "range": (0.0, 4.0), "truncate": (1.0, 0.0)}
    cuts = ty.threshold_color("S", [0.0], ["#3b0f70", "#febb81"])
    scene, _ = base(
        layers=[
            ty.points("a", marker=ty.marker("disc", 1.6, by_height)),
            ty.points("a", 0, reveal="grow", marker=ty.marker(color=cuts)),
            ty.points("a", after="hidden", marker=ty.marker(color=ty.threshold_color("t", [2.0], ["#000000", "#ffffff"]))),
        ]
    )
    layers = scene.to_document()["panels"]["v"]["layers"]
    assert layers[0]["marker"]["color"] == {"colormap": "magma", "channel": "t", "range": [0.0, 4.0], "truncate": [1.0, 0.0]}
    assert layers[1]["marker"]["color"] == {"channel": "S", "thresholds": [0.0], "colors": ["#3b0f70", "#febb81"]}
    with pytest.raises(ty.SceneError, match=r"panel: .*lacks channel 'height' for a layer's color"):
        base(layers=[ty.points("a", marker=ty.marker(color={"colormap": "magma", "channel": "height"}))])[0].to_document()
    with pytest.raises(ty.SceneError, match=r"panel: .*lacks parameter 'C' for a layer's color"):
        base(layers=[ty.points("a", marker=ty.marker(color={"colormap": "magma", "parameter": "C"}))])[0].to_document()
    scene = ty.Scene(title="members")
    root = scene.frame("root")
    fam = scene.trajectory_set("fam", frame=root)
    for c in (0.0, 1.0):
        fam.add(np.array([[c, 0.0], [c, 1.0]]), channels={"t": np.array([0.0, 1.0])}, parameters={"C": c})
    pick = scene.parameter("pick", parameter="C")
    scene.clock("fraction", channels=["t"], frame_count=4)
    layer = ty.points(fam, pick, marker=ty.marker(color={"colormap": "viridis", "parameter": "C"}))
    scene.panel("v", frame=root, reference=ty.reference(fam, 0), layers=[layer])
    scene.show("p", panel="v")
    assert scene.to_document()["panels"]["v"]["layers"][0]["marker"]["color"] == {"colormap": "viridis", "parameter": "C"}
    with pytest.raises(ty.SceneError, match=r"^panel:"):
        ty.marker(color={"colormap": "jet", "channel": "t"})
    with pytest.raises(ty.SceneError):
        ty.trajectories("a", head={"color": by_height})
    with pytest.raises(ty.SceneError):
        ty.entry("a", marker=ty.marker(color=by_height))


def test_drawing_keyframes_are_written_as_given():
    glow = {"channel": "S", "color": "#d62728", "size": 22, "opacity": 0.35}
    head = {"shape": "ring", "size": ty.keyframes((0, 9), (1, 12)), "edge": "#000000", "edge_width": 1.5, "opacity": 1.0, "glow": glow}
    layers = [
        ty.trajectories(
            "a",
            reveal="grow",
            head=head,
            color=ty.threshold_color("S", [0.0], ["#000000", "#d62728"]),
            dash=(4, 2),
            opacity=ty.fade(0.5),
            group_opacity=True,
        ),
        ty.trajectories("a", 0, line=False, head=True, fill={"base": 0.0, "color": "#d62728", "opacity": 0.25}),
        ty.axes("box", ticks=["y"], size=11),
        ty.grid(opacity=0.5),
    ]
    scene, _ = base(layers=layers)
    scene.body("earth", frame="root", position=[0, 0, 0], image=PNG)
    scene._panels["v"]["layers"].append(ty.body("earth", size=24, opacity=0.8))
    scene._panels["v"]["margin"] = {"top": 0.1}
    scene.step("start", 0.0)
    scene.step("end", 5.0, label="the end")
    scene.text(["step ", ty.timed_text((0, "one"), (2, "two"))], (0.98, 0.05), align="end", size=17, opacity=ty.fade(1.0))
    scene.legend(
        [
            ty.entry("Thrust", line={"color": "#d62728", "width": 2}),
            ty.entry("query", marker=ty.marker("diamond")),
            ty.entry("anchors", colors=["#6a3d9a", "#33a02c"]),
            ty.entry("family", colormap="viridis"),
        ],
        (0.5, 0.0),
        columns=4,
    )
    scene.layout(ty.split("row", 0.5, "p", "q", keyframes=[(0, 1), (1, 0.5, "smooth")]))
    scene.show("q", panel="v")
    doc, data = scene.to_document(), scene.to_container()
    assert doc["bodies"]["earth"]["image"] == "bodies/earth/image"
    assert Container(data).array("bodies/earth/image").tobytes() == PNG
    assert doc["steps"] == [{"id": "start", "at": 0.0}, {"id": "end", "at": 5.0, "label": "the end"}]
    assert [o["kind"] for o in doc["overlays"]] == ["text", "legend"]
    assert doc["overlays"][1]["entries"][3] == {"label": "family", "colormap": "viridis"}
    assert doc["initial"]["layout"]["keyframes"] == [[0.0, 1.0], [1.0, 0.5, "smooth"]]
    assert doc["theme"]["font"] == "serif"
    assert doc["panels"]["v"]["layers"][0]["group_opacity"] is True
    jsonschema = pytest.importorskip("jsonschema")
    schema = json.loads((CORPUS.parent / "scene.schema.json").read_text())
    jsonschema.Draft202012Validator(schema).validate(doc)


def test_drawing_keyframes_are_checked():
    scene = ty.Scene()
    scene.frame("root")
    with pytest.raises(ty.SceneError, match=r"^timeline: the image"):
        scene.body("b", frame="root", position=[0, 0, 0], image=b"GIF89a")
    with pytest.raises(ty.SceneError, match=r"^timeline:"):
        ty.threshold_color("S", [1.0, 0.0], ["#000000", "#111111", "#222222"])
    with pytest.raises(ty.SceneError, match=r"^timeline:"):
        ty.trajectories("a", dash=(1, 0))
    assert ty.label("a\nb", ty.at_screen(0.5, 0.5), linespacing=1.5)["linespacing"] == 1.5
    with pytest.raises(ty.SceneError, match=r"linespacing"):
        ty.label("a\nb", ty.at_screen(0.5, 0.5), linespacing=0)
    with pytest.raises(ty.SceneError, match=r"^timeline: a trajectories layer's group_opacity"):
        ty.trajectories("a", group_opacity=cast(Any, "yes"))
    with pytest.raises(ty.SceneError, match=r"^keyframes:"):
        ty.trajectories("a", opacity=ty.keyframes((0, 0), (1, 2)))
    with pytest.raises(ty.SceneError, match=r"^timeline: .*@index"):
        ty.trajectories("a", head={"glow": {"channel": "@index"}})
    scene, _ = base(layers=[ty.trajectories("a", head={"glow": {"channel": "nope"}})])
    with pytest.raises(ty.SceneError, match=r"timeline: .*'nope' for a head's glow"):
        scene.to_document()
    scene, _ = base(layers=[ty.trajectories("a", color=ty.threshold_color("nope", [0.0], ["#000000", "#ffffff"]))])
    with pytest.raises(ty.SceneError, match=r"panel: .*lacks channel 'nope'"):
        scene.to_document()
    scene, _ = base()
    scene.step("late", 6.0)
    with pytest.raises(ty.SceneError, match="steps: step 'late'"):
        scene.to_document()
    with pytest.raises(ty.SceneError, match=r"^steps:"):
        scene.step("late", 7.0)
    with pytest.raises(ty.SceneError, match=r"^steps:"):
        scene.step("early", 1.0)
    with pytest.raises(ty.SceneError, match="a theme has unknown keys"):
        ty.Scene(theme={"fonts": "serif"})
    with pytest.raises(ty.SceneError, match=r"^timeline:"):
        base()[0].panel("w", frame="root", reference=ty.reference("a", 0), layers=[], margin={"top": 1.0})


def test_a_step_placed_by_a_clock_value_is_written_at_its_time_on_the_timeline():
    scene, _ = base(clock={"mode": "epoch", "channels": ["t"], "frame_count": 10, "seconds": 5.0, "range": [4.0, 0.0]})
    scene.step("start", 0.0)
    scene.step("flyby", value=3.0, label="flyby")
    scene.step("end", value=0.0)
    assert scene.to_document()["steps"] == [
        {"id": "start", "at": 0.0},
        {"id": "flyby", "at": 1.25, "label": "flyby"},
        {"id": "end", "at": 5.0},
    ]


def test_a_step_placed_by_a_clock_value_on_a_constant_clock_is_at_the_first_time():
    scene, _ = base(clock={"mode": "epoch", "channels": ["t"], "frame_count": 10, "seconds": 5.0, "range": [42.0, 42.0]})
    scene.step("hold", value=42.0)
    assert scene.to_document()["steps"] == [{"id": "hold", "at": 0.0}]


@pytest.mark.parametrize(
    ("clock", "kwargs", "message"),
    [
        (None, {"value": 1.0}, "the clock has keyframes in place of a range"),
        ({"channels": ["t"], "frame_count": 10}, {"value": 1.0}, "does not have an epoch clock yet"),
        (
            {"mode": "epoch", "channels": ["t"], "frame_count": 10, "range": [0.0, 4.0]},
            {"value": 4.5},
            r"outside the clock range \[0.0, 4.0\]",
        ),
        (
            {"mode": "epoch", "channels": ["t"], "frame_count": 10, "range": [0.0, 4.0]},
            {"at": 1.0, "value": 1.0},
            "both a time and a clock value",
        ),
        ({"mode": "epoch", "channels": ["t"], "frame_count": 10, "range": [0.0, 4.0]}, {}, "neither a time nor a clock value"),
    ],
)
def test_a_step_placed_by_a_clock_value_needs_one_value_inside_the_range_of_an_epoch_clock(clock, kwargs, message):
    scene, _ = base(clock=clock)
    with pytest.raises(ty.SceneError, match=f"^steps: step 'x' .*{message}"):
        scene.step("x", **kwargs)


def test_a_step_placed_by_a_clock_value_needs_a_clock():
    scene = ty.Scene()
    with pytest.raises(ty.SceneError, match=r"^steps: step 'x' is placed by a clock value, and the scene does not have an epoch clock yet"):
        scene.step("x", value=1.0)


def test_legend_spacing_is_written_in_units_of_the_text_size():
    scene = ty.Scene()
    scene.legend([ty.entry("a", line={"color": "#ff0000"})], at=(0.5, 0.0), handle_length=1.8, handle_pad=0.8, column_spacing=1.2)
    assert scene._overlays[0]["handle_length"] == 1.8
    assert scene._overlays[0]["column_spacing"] == 1.2
    with pytest.raises(ty.SceneError, match=r"^timeline:"):
        scene.legend([ty.entry("a")], at=(0.5, 0.0), handle_pad=-1)


def test_sub_and_sup_parts_are_written_as_parts():
    assert ty.sub("f") == {"sub": "f"}
    assert ty.sup("scene") == {"sup": "scene"}
    scene = ty.Scene()
    scene.text(["\u0394t = t", ty.sub("f"), " / 100"], at=(0.5, 0.5))
    assert scene._overlays[0]["text"][1] == {"sub": "f"}
    with pytest.raises(ty.SceneError, match=r"^timeline-parts:"):
        scene.text([{"sub": "f", "decimals": 1}], at=(0.5, 0.5))


def test_a_marker_edge_width_may_be_keyframed():
    m = ty.marker(shape="ring", size=ty.keyframes((0, 12), (1, 62)), edge_width=ty.keyframes((0, 3.5), (1, 0.5)))
    assert m["edge_width"] == {"keyframes": [[0.0, 3.5], [1.0, 0.5]]}
    with pytest.raises(ty.SceneError):
        ty.marker(edge_width=ty.keyframes((0, 1), (1, -1)))


def test_axes_titles_take_parts():
    layer = ty.axes(span="box", titles=("Time [days]", ["\u03bb", ty.sub("r")]))
    assert layer["titles"] == ["Time [days]", ["\u03bb", {"sub": "r"}]]
    with pytest.raises(ty.SceneError, match=r"^timeline:"):
        ty.axes(span="box", titles=("only one",))


def test_a_frame_axis_title_takes_sub_and_sup_parts():
    scene, _ = base()
    scene.frame("phase", parent="root", axes=(["initial x", ty.sub("0")], ["initial ", "ẏ", ty.sub("0")], ["t", ty.sup("2")]))
    assert scene._frames["phase"]["axes"] == [["initial x", {"sub": "0"}], ["initial ", "ẏ", {"sub": "0"}], ["t", {"sup": "2"}]]
    document = scene.to_document()
    jsonschema = pytest.importorskip("jsonschema")
    schema = json.loads((CORPUS.parent / "scene.schema.json").read_text())
    jsonschema.Draft202012Validator(schema).validate(document)
    with pytest.raises(ty.SceneError, match=r"^frame:"):
        scene.frame("other", parent="root", axes=(["t = ", ty.clock_value()],))


def test_a_legend_label_takes_sub_and_sup_parts():
    assert ty.entry(["\u03bb", ty.sub("r1")], line={"color": "#1b9e77"})["label"] == ["\u03bb", {"sub": "r1"}]
    with pytest.raises(ty.SceneError, match=r"^timeline:"):
        ty.entry(["t = ", ty.clock_value()])


def test_a_legend_entry_names_a_shared_toggle_that_its_button_sets():
    from test_corpus import _generate

    generate = _generate()
    doc = generate.legend_toggles_scene().to_document()
    toggles = [e.get("toggle") for e in doc["overlays"][0]["entries"]]
    assert toggles[:2] == ["show_a", "show_b"]
    assert set(toggles[2:]) == {None}
    assert [e.get("with_layers") for e in doc["overlays"][0]["entries"][:3]] == [None, True, None]
    assert "legend.with_layers" in doc["requires"]
    with pytest.raises(ty.SceneError, match=r"legend: a legend entry has with_layers and no toggle"):
        ty.entry("N", with_layers=True)
    with pytest.raises(ty.SceneError, match=r"legend: an entry of a legend names 'gone' as its toggle, which is not a declared toggle"):
        generate.legend_toggles_scene(toggle_b="gone").to_document()
    scene = generate.legend_toggles_scene()
    scene.toggle("near", scope="per_panel")
    scene.legend([ty.entry("Near", line={"color": "#ffffff"}, toggle="near")], at=(0.5, 0.5))
    with pytest.raises(ty.SceneError, match=r"legend: an entry of a legend names toggle 'near', whose scope is per_panel, not shared"):
        scene.to_document()
    number = ty.Scene().number("n", min=0.0, max=1.0, default=0.5)
    with pytest.raises(ty.SceneError, match=r"legend: the toggle of a legend entry names 'n', which is a number, not a toggle"):
        ty.entry("N", line={"color": "#ffffff"}, toggle=number)


def test_a_legend_entry_takes_a_colormap_by_name_or_as_colors():
    assert ty.entry("family", colormap=["#30123b", "#7a0403"])["colormap"] == ["#30123b", "#7a0403"]
    with pytest.raises(ty.SceneError, match="colormap"):
        ty.entry("family", colormap=["#30123b"])
    with pytest.raises(ty.SceneError, match="colormap"):
        ty.entry("family", colormap="rainbowish")
