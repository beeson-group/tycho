from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

import pytycho as ty

SCHEMA = json.loads((Path(__file__).resolve().parents[1] / "spec" / "scene.schema.json").read_text(encoding="utf-8"))
NEURONS = (3, 5, 5, 3)


def diagram(**arguments: Any) -> tuple[ty.Scene, list[dict[str, Any]]]:
    scene = ty.Scene(**({"theme": arguments.pop("theme")} if "theme" in arguments else {}))
    net = scene.frame("net")
    scene.clock("fraction", channels=["@index"], frame_count=240, seconds=4.0)
    layers = scene.network_diagram("policy", frame=net, **{"neurons": NEURONS, **arguments})
    scene.panel(
        "network", frame=net, reference=ty.reference("policy-neurons", 0), layers=layers, camera={"kind": "2d"}, camera_switch=False
    )
    scene.show("p", panel="network")
    return scene, layers


EASES = {"linear": lambda x: x, "smooth": lambda x: x * x * (3.0 - 2.0 * x)}


def opacity_at(layer: dict[str, Any], s: float) -> float:
    keys = layer["opacity"]["keyframes"]
    passed = [key for key in keys if key[0] <= s]
    if not passed:
        return keys[0][1]
    if len(passed) == len(keys):
        return keys[-1][1]
    (t0, v0, *_), (t1, v1, *ease) = passed[-1], keys[len(passed)]
    return v0 + EASES[ease[0] if ease else "linear"]((s - t0) / (t1 - t0)) * (v1 - v0)


def test_a_network_diagram_is_written_with_layers_that_every_scene_takes():
    jsonschema = pytest.importorskip("jsonschema")
    scene, layers = diagram(pulses=[1.0, 2.5])
    doc = scene.to_document()
    jsonschema.Draft202012Validator(SCHEMA).validate(doc)
    assert doc["requires"] == ["layers.points"]
    assert [layer["kind"] for layer in layers] == ["trajectories"] * 4 + ["points"] * 5
    assert len(layers) == 2 * len(NEURONS) + 1
    assert {sid: s["trajectories"] for sid, s in doc["trajectory_sets"].items()} == {
        "policy-neurons": 4,
        "policy-connections": 55,
        "policy-connections-0": 15,
        "policy-connections-1": 25,
        "policy-connections-2": 15,
    }
    assert [layer["sets"] for layer in layers[:4]] == [
        {"set": "policy-connections"},
        *({"set": f"policy-connections-{k}"} for k in range(3)),
    ]
    assert [layer["members"] for layer in layers[4:]] == ["all", *({"index": k} for k in range(4))]


def test_a_network_diagram_checks_its_arguments():
    for neurons in ((3,), (), 5, "35", (3, 0), (3, -1)):
        with pytest.raises(ty.SceneError, match=r"^scene: .*network diagram 'policy'"):
            diagram(neurons=neurons)
    with pytest.raises(ty.SceneError, match=r"^scene: .*not an integer"):
        diagram(neurons=(3, 2.5))
    with pytest.raises(ty.SceneError, match=r"^identifier:"):
        ty.Scene().network_diagram("not an id", frame="net", neurons=NEURONS)
    with pytest.raises(ty.SceneError, match=r"^timeline: the duration of a pulse"):
        diagram(pulses=[1.0], duration=0.0)
    with pytest.raises(ty.SceneError, match=r"^keyframes: the pulses"):
        diagram(pulses=1.0)
    with pytest.raises(ty.SceneError, match=r"^keyframes: the time of a pulse"):
        diagram(pulses=["soon"])
    with pytest.raises(ty.SceneError, match=r"^finite-number:"):
        diagram(pulses=[float("nan")])
    with pytest.raises(ty.SceneError, match=r"not a #rrggbb color"):
        diagram(color="orange")
    with pytest.raises(ty.SceneError, match=r"not positive"):
        diagram(size=0)
    scene = ty.Scene()
    with pytest.raises(ty.SceneError, match=r"^trajectory-set: the frame 'net'"):
        scene.network_diagram("policy", frame="net", neurons=NEURONS)
    scene, _ = diagram()
    with pytest.raises(ty.SceneError, match=r"^identifier: trajectory set 'policy-neurons' is declared twice"):
        scene.network_diagram("policy", frame="net", neurons=NEURONS)


def test_a_failed_network_diagram_leaves_the_scene_as_it_was():
    scene = ty.Scene()
    scene.frame("net")
    refused: list[dict[str, Any]] = [{"neurons": (3,)}, {"neurons": NEURONS, "color": "orange"}, {"neurons": NEURONS, "size": -1}]
    for arguments in refused:
        with pytest.raises(ty.SceneError):
            scene.network_diagram("policy", frame="net", **arguments)
    assert len(scene.network_diagram("policy", frame="net", neurons=NEURONS)) == 2
