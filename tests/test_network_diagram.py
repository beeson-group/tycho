from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import numpy as np
import pytest

import pytycho as ty
from pytycho.scene import THEME_DEFAULTS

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


def test_a_network_diagram_without_pulses_has_two_layers_and_two_sets():
    scene, layers = diagram()
    assert [layer["kind"] for layer in layers] == ["trajectories", "points"]
    assert all("keyframes" not in json.dumps(layer) for layer in layers)
    assert sorted(scene.to_document()["trajectory_sets"]) == ["policy-connections", "policy-neurons"]


def test_a_pulse_lights_the_columns_from_the_first_to_the_last():
    _, layers = diagram(pulses=[1.0], duration=0.6)
    connections, columns = layers[1:4], layers[5:]
    step = 0.7 * 0.6 / 3
    for layer in connections + columns:
        assert opacity_at(layer, 0.99) == 0.0
        assert opacity_at(layer, 1.61) == 0.0
        values = [opacity_at(layer, s) for s in np.linspace(0.9, 1.7, 400)]
        assert min(values) == 0.0
        assert 0.99 < max(values) <= 1.0
    assert [opacity_at(layer, 1.0) for layer in columns] == [1.0, 0.0, 0.0, 0.0]
    for k, layer in enumerate(columns):
        assert opacity_at(layer, 1.0 + k * step) == pytest.approx(1.0)
    for k, layer in enumerate(connections):
        assert opacity_at(layer, 1.0 + (k + 0.5) * step) == pytest.approx(1.0)
        assert opacity_at(layer, 1.0 + (k + 1.5) * step + 1e-9) == 0.0
    assert opacity_at(columns[1], 1.0 + 0.5 * step) == pytest.approx(0.5)
    assert [opacity_at(columns[-1], 1.0 + f * 0.6) for f in (0.7, 0.8, 0.85)] == pytest.approx([1.0, 1.0, 1.0])
    assert opacity_at(columns[-1], 1.0 + 0.925 * 0.6) == pytest.approx(0.5)
    assert [opacity_at(layer, 1.0 + 0.8 * 0.6) for layer in columns[:-1]] == [0.0, 0.0, 0.0]


def test_a_pulse_ends_where_the_next_pulse_starts():
    _, layers = diagram(pulses=[2.0, 1.0, 1.1], duration=0.4)
    for layer in layers[1:4] + layers[5:]:
        keys = layer["opacity"]["keyframes"]
        times = [key[0] for key in keys]
        assert times == sorted(times)
        per_pulse = len(times) // 3
        for pulse, (start, end) in enumerate(((1.0, 1.1), (1.1, 1.5), (2.0, 2.4))):
            assert all(start <= t <= end + 1e-12 for t in times[pulse * per_pulse : (pulse + 1) * per_pulse])
    assert opacity_at(layers[5], 1.1) == 1.0
    assert opacity_at(layers[-1], 1.0 + 0.7 * 0.1) == pytest.approx(1.0)
    assert opacity_at(layers[-1], 1.1) == 0.0
    every = 0.1
    scene, _ = diagram(pulses=np.arange(0.0, 3.0, every).tolist(), duration=every)
    scene.to_document()
    scene, _ = diagram(pulses=np.linspace(0.0, 3.0, 31).tolist(), duration=every)
    scene.to_document()


def test_a_column_of_one_neuron_is_stored_as_two_samples():
    scene, layers = diagram(neurons=(2, 4, 1), pulses=[1.0])
    neurons = ty.container.Container(scene.to_container())
    doc = scene.to_document()
    offsets = neurons.array(doc["trajectory_sets"]["policy-neurons"]["offsets"])
    positions = neurons.array(doc["trajectory_sets"]["policy-neurons"]["positions"])
    assert positions[offsets[2] : offsets[3]].tolist() == [[5.0, 0.0], [5.0, 0.0]]
    assert positions[offsets[0] : offsets[1]].tolist() == [[0.0, 0.5], [0.0, -0.5]]
    assert len(layers) == 7


def test_a_resting_neuron_takes_the_colors_of_the_theme():
    properties = SCHEMA["$defs"]["theme"]["properties"]
    for key, color in THEME_DEFAULTS.items():
        assert f"{color} by default" in properties[key]["description"]
    _, layers = diagram(pulses=[1.0], color="#56b4e9", size=7)
    assert layers[4]["marker"] == {"shape": "disc", "size": 7.0, "color": "#000000", "edge": "#d8d8d8"}
    assert layers[5]["marker"] == {"shape": "disc", "size": 7.0, "color": "#56b4e9", "edge": "#56b4e9"}
    assert layers[1]["color"] == "#56b4e9"
    assert layers[1]["width"] > layers[0].get("width", 1.0)
    assert "color" not in layers[0]
    assert layers[0]["group_opacity"] is True
    _, layers = diagram(theme={"background": "#ffffff", "foreground": "#141413"})
    assert layers[1]["marker"] == {"shape": "disc", "size": 9.0, "color": "#ffffff", "edge": "#141413"}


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
