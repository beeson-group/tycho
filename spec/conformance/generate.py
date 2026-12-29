from __future__ import annotations

import copy
import functools
import json
from pathlib import Path

import numpy as np

import pytycho
from pytycho.container import ContainerWriter

CORPUS = Path(__file__).resolve().parent
OUT = CORPUS
RECORDED = "recorded"
TOL = 1e-12
TEAL = ["#004552", "#005b68", "#00717d", "#008993", "#00a1a8", "#00babd", "#56d0cc", "#95e1da", "#ccf1eb"]


def rz(a):
    return np.array([[np.cos(a), -np.sin(a), 0.0], [np.sin(a), np.cos(a), 0.0], [0.0, 0.0, 1.0]])


def rx(a):
    return np.array([[1.0, 0.0, 0.0], [0.0, np.cos(a), -np.sin(a)], [0.0, np.sin(a), np.cos(a)]])


@functools.cache
def recorded_answers(corpus, name):
    return {c["name"]: c["expected"] for c in json.loads((corpus / name / "cases.json").read_text())}


def write_cases(path, cases):
    recorded = recorded_answers(CORPUS, path.parent.name)
    if missing := [c["name"] for c in cases if c["expected"] == RECORDED and c["name"] not in recorded]:
        raise SystemExit(
            f"{path.parent.name}/cases.json does not contain a recorded answer for {missing}, write it into the committed file first"
        )
    cases = [{**c, "expected": recorded[c["name"]]} if c["expected"] == RECORDED else c for c in cases]
    path.write_text(json.dumps(cases, indent=1) + "\n")


def write(name, document, writer, cases):
    out = OUT / name
    out.mkdir(exist_ok=True)
    (out / "scene.tys").write_text(json.dumps(document, indent=1) + "\n")
    writer.write(out / "data.tyd")
    write_cases(out / "cases.json", cases)
    print(f"{name}: {len(cases)} cases")


def rotating_loop():
    pts = np.array([[1.0, 0.0], [0.0, 1.0], [-1.0, 0.0], [0.0, -1.0], [1.0, 0.0]])
    a = np.array([0.0, 0.5, 1.0, 1.5, 2.5])
    d, k, tilt = 0.5, 2.0, 0.25
    w = ContainerWriter(generator=f"pytycho {pytycho.__version__}, spec/conformance/generate.py")
    w.add_array("loop/offsets", np.array([0, 5]), dtype="uint32")
    w.add_array("loop/positions", pts, dtype="float32")
    w.add_array("loop/a", a, dtype="float32")
    doc = {
        "format": "tycho-scene",
        "version": "0.5",
        "generator": w.generator,
        "frames": {
            "rot": {"label": "rotating"},
            "inertial": {"parent": "rot", "rotation": {"axis": "z", "angle": {"channel": "a"}}},
            "scaled": {
                "parent": "rot",
                "origin": [{"attr": "d"}, 0.0, 0.0],
                "rotation": {"axis": "x", "angle": tilt},
                "scale": {"attr": "k"},
            },
        },
        "bodies": {"b1": {"frame": "rot", "position": [{"attr": "d"}, 0.0, 0.0]}},
        "trajectory_sets": {
            "loop": {
                "frame": "rot",
                "trajectories": 1,
                "offsets": "loop/offsets",
                "positions": "loop/positions",
                "channels": {"a": {"array": "loop/a", "interp": "linear"}},
                "attrs": {"d": d, "k": k},
                "periodic": True,
            }
        },
        "inputs": {"frame": {"kind": "choice", "values": ["rot", "inertial", "scaled"], "default": "rot", "scope": "per_panel"}},
        "clock": {"mode": "fraction", "channels": ["@index", "a"], "frame_count": 8},
        "panels": {
            "v": {
                "frame": {"input": "frame"},
                "reference": {"sets": {"set": "loop"}, "member": {"index": 0}},
                "layers": [
                    {"kind": "trajectories", "sets": {"set": "loop"}, "members": "all", "reveal": "none"},
                    {
                        "kind": "trajectories",
                        "sets": {"set": "loop"},
                        "members": "all",
                        "reveal": "trail",
                        "trail": {"fraction": 0.5},
                        "head": True,
                    },
                    {"kind": "body", "body": "b1", "trail": {"fraction": 0.5}},
                    {"kind": "axes"},
                ],
            }
        },
        "initial": {
            "inputs": {},
            "clock": {"channel": "@index"},
            "panels": {"p1": {"panel": "v"}},
            "layout": {"kind": "panel", "id": "p1"},
        },
    }
    P = np.hstack([pts, np.zeros((5, 1))])
    shift = a[-1] - a[0]
    b = np.array([d, 0.0, 0.0])

    def state(frame, channel="@index"):
        return {
            "inputs": {},
            "clock": {"channel": channel},
            "panels": {"p1": {"panel": "v", "inputs": {"frame": frame}}},
            "layout": {"kind": "panel", "id": "p1"},
        }

    def L(x):
        return [list(map(float, p)) for p in x]

    cases = []
    inertial = [rz(a[i]) @ P[i] for i in range(5)]
    scaled = [k * rx(tilt) @ (P[i] - b) for i in range(5)]
    for frame, line in (("inertial", inertial), ("scaled", scaled)):
        cases.append(
            {
                "name": f"edge equation, {frame}, reveal none",
                "source": "analytic",
                "state": state(frame),
                "frame_index": 0,
                "tolerance": TOL,
                "expected": {
                    "panels": {
                        "p1": {
                            "frame": frame,
                            "layers": [
                                {"kind": "trajectories", "set": "loop", "members": [{"index": 0, "line": L(line)}]},
                                None,
                                None,
                                {"kind": "axes"},
                            ],
                        }
                    }
                },
            }
        )
    sh = [rz(a[i] - shift) @ P[i] for i in range(5)]
    head = 0.5 * inertial[0] + 0.5 * inertial[1]
    trajectory_trail = [0.5 * sh[2] + 0.5 * sh[3], sh[3], inertial[0], head]
    bn = [rz(a[i]) @ b for i in range(5)]
    bs = [rz(a[i] - shift) @ b for i in range(5)]
    body_trail = [0.5 * bs[2] + 0.5 * bs[3], bs[3], bn[0], 0.5 * bn[0] + 0.5 * bn[1]]
    cases.append(
        {
            "name": "periodic trail wrap in a rotating frame, angle advance 2.5 rad, @index",
            "source": "analytic",
            "state": state("inertial"),
            "frame_index": 1,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "p1": {
                        "frame": "inertial",
                        "layers": [
                            None,
                            {
                                "kind": "trajectories",
                                "set": "loop",
                                "members": [{"index": 0, "line": L(trajectory_trail), "head": list(map(float, head))}],
                            },
                            {"kind": "body", "body": "b1", "position": list(map(float, 0.5 * bn[0] + 0.5 * bn[1])), "trail": L(body_trail)},
                            {"kind": "axes"},
                        ],
                    }
                }
            },
        }
    )
    for frame in ("rot", "inertial", "scaled"):
        for channel in ("@index", "a"):
            for i in range(-1, 9):
                s = state(frame, channel)
                cases.append(
                    {
                        "name": f"{frame}, {channel}, frame {i}",
                        "source": "reference",
                        "state": s,
                        "frame_index": i,
                        "tolerance": TOL,
                        "expected": RECORDED,
                    }
                )
    write("rotating-loop", doc, w, cases)


def epoch_clock():
    w = ContainerWriter(generator=f"pytycho {pytycho.__version__}, spec/conformance/generate.py")
    w.add_array("a/offsets", np.array([0, 5, 8]), dtype="uint32")
    w.add_array("a/positions", np.array([[0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [0, 1], [1, 1], [2, 1]], dtype=np.float64))
    w.add_array("a/t", np.array([4.0, 3, 2, 1, 0, 2, 3, 4]))
    w.add_array("a/p", np.array([0.0, 0.5]))
    w.add_array("b/offsets", np.array([0, 2]), dtype="uint32")
    w.add_array("b/positions", np.array([[0.0, 2.0, 1.0], [1.0, 2.0, 1.0]]))
    w.add_array("b/t", np.array([0.0, 1.0]))
    w.add_array("b/p", np.array([1.0]))

    def tset(sid, trajectories):
        return {
            "frame": "plane",
            "tags": {"family": sid},
            "trajectories": trajectories,
            "offsets": f"{sid}/offsets",
            "positions": f"{sid}/positions",
            "channels": {"t": {"array": f"{sid}/t"}},
            "parameters": {"p": {"array": f"{sid}/p"}},
        }

    doc = {
        "format": "tycho-scene",
        "version": "0.5",
        "generator": w.generator,
        "frames": {"plane": {}},
        "trajectory_sets": {"a": tset("a", 2), "b": tset("b", 1)},
        "inputs": {
            "fam": {"kind": "choice", "values": ["a", "b"], "default": "a", "scope": "shared"},
            "sel": {"kind": "parameter", "parameter": "p", "default": 0.25, "scope": "shared"},
            "show": {"kind": "toggle", "default": False, "scope": "per_panel"},
        },
        "clock": {"mode": "epoch", "channels": ["t"], "frame_count": 8, "range": [-1.0, 7.0]},
        "panels": {
            "v": {
                "frame": "plane",
                "reference": {"sets": {"tags": {"family": {"input": "fam"}}}, "member": {"input": "sel"}},
                "layers": [
                    {
                        "kind": "trajectories",
                        "sets": {"tags": {"family": {"input": "fam"}}},
                        "members": "all",
                        "reveal": "grow",
                        "head": True,
                        "before": "hidden",
                        "after": "hidden",
                    },
                    {
                        "kind": "trajectories",
                        "sets": {"tags": {"family": {"input": "fam"}}},
                        "members": {"input": "sel"},
                        "reveal": "grow",
                        "head": True,
                    },
                    {
                        "kind": "trajectories",
                        "sets": {"tags": {"family": {"input": "fam"}}},
                        "members": "all",
                        "reveal": "none",
                        "visible": {"input": "show"},
                    },
                ],
            }
        },
        "initial": {"inputs": {}, "clock": {"channel": "t"}, "panels": {"p1": {"panel": "v"}}, "layout": {"kind": "panel", "id": "p1"}},
    }

    def state(fam="a", show=False):
        return {
            "inputs": {"fam": fam},
            "clock": {"channel": "t"},
            "panels": {"p1": {"panel": "v", "inputs": {"show": show}}},
            "layout": {"kind": "panel", "id": "p1"},
        }

    cases = []
    grow = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [2.0, 0.0, 0.0], [3.0, 0.0, 0.0]]
    cases.append(
        {
            "name": "epoch mode, decreasing channel at an exact sample, hidden before, nearest tie to index 0",
            "source": "analytic",
            "state": state(),
            "frame_index": 2,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "p1": {
                        "frame": "plane",
                        "layers": [
                            {
                                "kind": "trajectories",
                                "set": "a",
                                "members": [{"index": 0, "line": grow, "head": grow[-1]}, {"index": 1, "line": [], "head": None}],
                            },
                            {"kind": "trajectories", "set": "a", "members": [{"index": 0, "line": grow, "head": grow[-1]}]},
                        ],
                    }
                }
            },
        }
    )
    cases.append(
        {
            "name": "epoch mode, before the trajectory, hidden and clamp",
            "source": "analytic",
            "state": state(),
            "frame_index": 6,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "p1": {
                        "frame": "plane",
                        "layers": [
                            {
                                "kind": "trajectories",
                                "set": "a",
                                "members": [{"index": 0, "line": [], "head": None}, {"index": 1, "line": [], "head": None}],
                            },
                            {
                                "kind": "trajectories",
                                "set": "a",
                                "members": [{"index": 0, "line": [[0.0, 0.0, 0.0]], "head": [0.0, 0.0, 0.0]}],
                            },
                        ],
                    }
                }
            },
        }
    )
    for fam in ("a", "b"):
        for show in (False, True):
            for i in range(8):
                s = state(fam, show)
                cases.append(
                    {
                        "name": f"family {fam}, show {show}, frame {i}",
                        "source": "reference",
                        "state": s,
                        "frame_index": i,
                        "tolerance": TOL,
                        "expected": RECORDED,
                    }
                )
    write("epoch-clock", doc, w, cases)


def two_panels():
    import pytycho as ty

    d, k, tilt = 0.5, 2.0, 0.3
    trajectories = [
        (np.array([[1.0, 0.0, 0.0], [0.0, 1.0, 0.5], [-1.0, 0.0, 1.0]]), np.array([0.0, 0.4, 0.8]), np.array([0.0, 1.0, 2.0])),
        (
            np.array([[2.0, 0.0, 0.0], [1.0, 1.0, 0.0], [0.0, 2.0, 0.25], [-1.0, 1.0, 0.5]]),
            np.array([0.1, 0.3, 0.9, 1.2]),
            np.array([0.0, 1.0, 3.0, 4.0]),
        ),
        (np.array([[0.0, 0.0, 1.0], [1.0, 1.0, 1.0]]), np.array([0.2, 1.0]), np.array([5.0, 3.0])),
    ]
    fixed_p, fixed_th = np.array([[3.0, 0.0, 0.0], [0.0, 3.0, 0.0], [0.0, 0.0, 3.0]]), np.array([0.0, 0.5, 1.0])

    scene = ty.Scene(title="two panels")
    root = scene.frame("root")
    rot = scene.frame("rot", parent=root, rotation=ty.rotation("z", ty.channel("th")))
    tilted = scene.frame("tilt", parent=rot, origin=[ty.attr("d"), 0.0, 0.0], rotation=ty.rotation("x", tilt))
    anchor = scene.body("anchor", frame=rot, position=[ty.attr("d"), 2 * ty.attr("d"), 0.0])
    scene.frame("shift", parent=root, origin=anchor, scale=ty.attr("k"))
    orbits = scene.trajectory_set("orbits", frame=tilted, tags={"group": "moving"}, attrs={"d": d, "k": k}, dtype="float64")
    for (p, th, t), e in zip(trajectories, (0.1, 0.2, 0.4), strict=True):
        orbits.add(p, channels={"th": th, "t": t}, parameters={"e": e})
    fixed = scene.trajectory_set("fixed", frame=root, tags={"group": "fixed"}, attrs={"d": d, "k": k}, dtype="float64")
    fixed.add(fixed_p, channels={"th": fixed_th})
    frame = scene.choice("frame", ["root", "rot", "tilt", "shift"], scope="per_panel")
    index = scene.parameter("k", parameter="@index", scope="per_panel")
    nearest = scene.parameter("e", parameter="e", default=0.2)
    group = scene.choice("group", ["moving", "absent"])
    scene.clock("fraction", channels=["t", "@index"], frame_count=6)
    scene.panel(
        "v",
        frame=frame,
        reference=ty.reference(ty.by_tags(group=group), index),
        layers=[
            ty.trajectories(fixed),
            ty.trajectories(orbits),
            ty.trajectories(ty.by_tags(group=group), index, trail=0.4, head=True),
            ty.trajectories(orbits, nearest, reveal="grow"),
            ty.body(anchor, trail=0.4),
            ty.grid(),
        ],
    )
    scene.show("p1", panel="v", inputs={"frame": "shift", "k": 1})
    scene.show("p2", panel="v", inputs={"frame": "tilt", "k": 2.5})
    scene.layout(ty.split("row", 0.5, "p1", "p2"))
    doc = scene.to_document()

    o, b = np.array([d, 0.0, 0.0]), np.array([d, 2 * d, 0.0])

    def in_root(p, th):
        return rz(th).T @ (o + rx(tilt).T @ p)

    def in_shift(p, th):
        return k * (in_root(p, th) - rz(th).T @ b)

    def L(x):
        return [list(map(float, p)) for p in x]

    def state(p1=None, p2=None, inputs=None, channel="t"):
        return {
            "inputs": inputs or {},
            "clock": {"channel": channel},
            "panels": {
                "p1": {"panel": "v", "inputs": {"frame": "shift", "k": 1} if p1 is None else p1},
                "p2": {"panel": "v", "inputs": {"frame": "tilt", "k": 2.5} if p2 is None else p2},
            },
            "layout": doc["initial"]["layout"],
        }

    cases = []
    shift_all = [{"index": i, "line": L([in_shift(q, a) for q, a in zip(p, th, strict=True)])} for i, (p, th, _) in enumerate(trajectories)]
    fixed_shift = L([k * (q - rz(a).T @ b) for q, a in zip(fixed_p, fixed_th, strict=True)])
    fixed_tilt = L([rx(tilt) @ (rz(a) @ q - o) for q, a in zip(fixed_p, fixed_th, strict=True)])
    cases.append(
        {
            "name": "a set displayed whole without the clock channel, and a path up to the root and down to an origin at a body",
            "source": "analytic",
            "state": state(),
            "frame_index": 0,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "p1": {
                        "frame": "shift",
                        "layers": [
                            {"kind": "trajectories", "set": "fixed", "members": [{"index": 0, "line": fixed_shift}]},
                            {"kind": "trajectories", "set": "orbits", "members": shift_all},
                            None,
                            None,
                            None,
                            {"kind": "grid"},
                        ],
                    },
                    "p2": {
                        "frame": "tilt",
                        "layers": [
                            {"kind": "trajectories", "set": "fixed", "members": [{"index": 0, "line": fixed_tilt}]},
                            {
                                "kind": "trajectories",
                                "set": "orbits",
                                "members": [{"index": i, "line": L(p)} for i, (p, _, _) in enumerate(trajectories)],
                            },
                            None,
                            None,
                            None,
                            {"kind": "grid"},
                        ],
                    },
                }
            },
        }
    )
    s1 = [in_shift(q, a) for q, a in zip(trajectories[1][0], trajectories[1][1], strict=True)]
    head1 = 0.5 * s1[1] + 0.5 * s1[2]
    t2 = trajectories[2][0]
    head2 = 0.5 * t2[0] + 0.5 * t2[1]
    anchor_tilt = list(map(float, rx(tilt) @ (b - o)))
    cases.append(
        {
            "name": "a parameter input over @index selects the nearest member, trail between samples of a nonperiodic trajectory",
            "source": "analytic",
            "state": state(),
            "frame_index": 3,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "p1": {
                        "frame": "shift",
                        "layers": [
                            None,
                            None,
                            {
                                "kind": "trajectories",
                                "set": "orbits",
                                "members": [
                                    {"index": 1, "line": L([0.6 * s1[0] + 0.4 * s1[1], s1[1], head1]), "head": list(map(float, head1))}
                                ],
                            },
                            None,
                            {"kind": "body", "body": "anchor", "position": [0.0, 0.0, 0.0], "trail": [[0.0, 0.0, 0.0]] * 3},
                            {"kind": "grid"},
                        ],
                    },
                    "p2": {
                        "frame": "tilt",
                        "layers": [
                            None,
                            None,
                            {
                                "kind": "trajectories",
                                "set": "orbits",
                                "members": [{"index": 2, "line": L([0.9 * t2[0] + 0.1 * t2[1], head2]), "head": list(map(float, head2))}],
                            },
                            None,
                            {"kind": "body", "body": "anchor", "position": anchor_tilt, "trail": [anchor_tilt] * 2},
                            {"kind": "grid"},
                        ],
                    },
                }
            },
        }
    )
    head1 = (1.0 / 3.0) * s1[0] + (2.0 / 3.0) * s1[1]
    cases.append(
        {
            "name": "a nonperiodic trail is cut at the first sample",
            "source": "analytic",
            "state": state(),
            "frame_index": 1,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "p1": {
                        "frame": "shift",
                        "layers": [
                            None,
                            None,
                            {
                                "kind": "trajectories",
                                "set": "orbits",
                                "members": [{"index": 1, "line": L([s1[0], head1]), "head": list(map(float, head1))}],
                            },
                            None,
                            None,
                            {"kind": "grid"},
                        ],
                    }
                }
            },
        }
    )
    absent = state(inputs={"group": "absent"})
    cases.append(
        {
            "name": "a reference trajectory and a layer whose set query matches nothing",
            "source": "analytic",
            "state": absent,
            "frame_index": 2,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "p1": {
                        "frame": "shift",
                        "layers": [
                            None,
                            None,
                            {"kind": "trajectories", "set": None, "members": []},
                            None,
                            {"kind": "body", "body": "anchor", "position": None, "trail": []},
                            {"kind": "grid"},
                        ],
                    }
                }
            },
        }
    )
    scoped = state(p1={"e": 0.1, "group": "absent"}, p2={"frame": "rot", "k": 1}, inputs={"k": 1, "frame": "rot", "e": 0.31})
    r0 = in_root(trajectories[0][0][0], trajectories[0][1][0])
    r2 = in_root(trajectories[2][0][0], trajectories[2][1][0])
    rot1 = o + rx(tilt).T @ trajectories[1][0][0]
    cases.append(
        {
            "name": "per-panel and shared inputs are not read across",
            "source": "analytic",
            "state": scoped,
            "frame_index": 0,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "p1": {
                        "frame": "root",
                        "layers": [
                            None,
                            None,
                            {
                                "kind": "trajectories",
                                "set": "orbits",
                                "members": [{"index": 0, "line": L([r0]), "head": list(map(float, r0))}],
                            },
                            {"kind": "trajectories", "set": "orbits", "members": [{"index": 2, "line": L([r2])}]},
                            None,
                            {"kind": "grid"},
                        ],
                    },
                    "p2": {
                        "frame": "rot",
                        "layers": [
                            None,
                            None,
                            {
                                "kind": "trajectories",
                                "set": "orbits",
                                "members": [{"index": 1, "line": L([rot1]), "head": list(map(float, rot1))}],
                            },
                            None,
                            None,
                            {"kind": "grid"},
                        ],
                    },
                }
            },
        }
    )
    states = {
        "initial": state(),
        "root and rot, k 1.6 and -0.6": state(p1={"frame": "root", "k": 1.6}, p2={"frame": "rot", "k": -0.6}),
        "no reference trajectory": absent,
        "scopes": scoped,
    }
    for label, base in states.items():
        for channel in ("t", "@index"):
            for i in (-7, 0, 1, 2, 3, 4, 5):
                s = {**base, "clock": {"channel": channel}}
                cases.append(
                    {
                        "name": f"{label}, {channel}, frame {i}",
                        "source": "reference",
                        "state": s,
                        "frame_index": i,
                        "tolerance": TOL,
                        "expected": RECORDED,
                    }
                )
    out = OUT / "two-panels"
    out.mkdir(exist_ok=True)
    scene.write(out / "scene.tys", out / "data.tyd")
    write_cases(out / "cases.json", cases)
    print(f"two-panels: {len(cases)} cases")


def _write_scene(name, scene, cases, rejections=None, strip_periodic=()):
    out = OUT / name
    out.mkdir(exist_ok=True)
    doc, data = scene.to_document(), scene.to_container()
    for sid in strip_periodic:
        del doc["trajectory_sets"][sid]["periodic"]
    (out / "scene.tys").write_text(json.dumps(doc, indent=1) + "\n")
    (out / "data.tyd").write_bytes(data)
    write_cases(out / "cases.json", cases)
    if rejections is not None:
        (out / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"{name}: {len(cases)} cases" + (f", {len(rejections)} rejections" if rejections else ""))
    return doc, data


def edge_fraction():
    import pytycho as ty

    scene = ty.Scene(title="edge cases, fraction mode")
    p = scene.frame("p")
    scene.frame("c", parent=p, origin=[1.0, 0.0, 0.0], rotation=ty.rotation("z", np.pi / 2))
    scene.frame("y", parent=p, rotation=ty.rotation("y", np.pi / 2))
    b = scene.body("b", frame=p, position=[1.0, 0.0, 0.0])
    tri = np.array([[0.0, 0.0], [1.0, 0.0], [1.0, 1.0]])
    opened = scene.trajectory_set("open", frame=p, periodic=True, dtype="float64")
    opened.add(tri)
    nokey = scene.trajectory_set("nokey", frame=p, dtype="float64")
    nokey.add(tri)
    off = scene.trajectory_set("off", frame=p, dtype="float64")
    off.add(np.array([[2.0, 0.0], [0.0, 0.0]]))
    yrot = scene.trajectory_set("yrot", frame=p, dtype="float64")
    yrot.add(np.array([[1.0, 0.0, 0.0], [0.0, 0.0, 1.0]]))
    scene.clock("fraction", channels=["@index"], frame_count=4)
    scene.panel(
        "open",
        frame=p,
        reference=ty.reference(opened, 0),
        layers=[
            ty.trajectories(opened, trail=0.75, head=True),
            ty.trajectories(nokey, trail=0.5),
            ty.trajectories(off, head=True),
            ty.body(b),
        ],
    )
    scene.panel("c", frame="c", reference=ty.reference(off, 0), layers=[ty.trajectories(off)])
    scene.panel("y", frame="y", reference=ty.reference(yrot, 0), layers=[ty.trajectories(yrot)])
    for pid in ("open", "c", "y"):
        scene.show(pid)
    initial = {
        "inputs": {},
        "clock": {"channel": "@index"},
        "panels": {pid: {"panel": pid} for pid in ("open", "c", "y")},
        "layout": ty.split("row", 0.5, "open", ty.split("row", 0.5, "c", "y")),
    }
    cases = [
        {
            "name": "trail-wrap joint on an open periodic loop, periodic absent periodic, head head on reveal none, a body without a "
            "trail, "
            "transform origin off the rotation axis, transform rotation about y",
            "source": "analytic",
            "state": initial,
            "frame_index": 1,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "open": {
                        "frame": "p",
                        "layers": [
                            {
                                "kind": "trajectories",
                                "set": "open",
                                "members": [
                                    {"index": 0, "line": [[1.0, 0.0, 0.0], [0.0, 0.0, 0.0], [0.5, 0.0, 0.0]], "head": [0.5, 0.0, 0.0]}
                                ],
                            },
                            {"kind": "trajectories", "set": "nokey", "members": [{"index": 0, "line": [[0.0, 0.0, 0.0], [0.5, 0.0, 0.0]]}]},
                            {
                                "kind": "trajectories",
                                "set": "off",
                                "members": [{"index": 0, "line": [[2.0, 0.0, 0.0], [0.0, 0.0, 0.0]], "head": [1.5, 0.0, 0.0]}],
                            },
                            {"kind": "body", "body": "b", "position": [1.0, 0.0, 0.0]},
                        ],
                    },
                    "c": {
                        "frame": "c",
                        "layers": [
                            {"kind": "trajectories", "set": "off", "members": [{"index": 0, "line": [[0.0, 1.0, 0.0], [0.0, -1.0, 0.0]]}]}
                        ],
                    },
                    "y": {
                        "frame": "y",
                        "layers": [
                            {"kind": "trajectories", "set": "yrot", "members": [{"index": 0, "line": [[0.0, 0.0, -1.0], [1.0, 0.0, 0.0]]}]}
                        ],
                    },
                }
            },
        }
    ]
    one = {"inputs": {}, "clock": {"channel": "@index"}, "panels": {"open": {"panel": "open"}}, "layout": {"kind": "panel", "id": "open"}}
    rejections = [
        {
            "name": "two-samples: a trajectory of one sample",
            "rule": "two-samples",
            "scene": {"trajectory_sets": {"open": {"trajectories": 2, "offsets": "bad/one"}}},
        },
        {
            "name": "trajectory-set: offsets[0] is not 0",
            "rule": "trajectory-set",
            "scene": {"trajectory_sets": {"off": {"offsets": "bad/offsets"}}},
        },
        {
            "name": "identifier: a set channel named @index",
            "rule": "identifier",
            "scene": {"trajectory_sets": {"off": {"channels": {"@index": {"array": "bad/time"}}}}},
        },
        {
            "name": "identifier: a set parameter named @index",
            "rule": "identifier",
            "scene": {"trajectory_sets": {"off": {"parameters": {"@index": {"array": "bad/time"}}}}},
        },
        {
            "name": "monotone-clock-channel: a clock channel that is not monotone",
            "rule": "monotone-clock-channel",
            "scene": {
                "trajectory_sets": {"open": {"channels": {"t": {"array": "bad/t"}}}},
                "clock": {"channels": ["t"]},
                "initial": {"clock": {"channel": "t"}},
            },
            "state": {**one, "clock": {"channel": "t"}},
        },
        {"name": "origin: a constant zero scale", "rule": "origin", "scene": {"frames": {"c": {"scale": 0}}}},
        {"name": "origin: an origin of two scalars", "rule": "origin", "scene": {"frames": {"c": {"origin": [1.0, 0.0]}}}},
        {"name": "frame: an edge field on the root", "rule": "frame", "scene": {"frames": {"p": {"scale": 2}}}},
        {
            "name": "context-number: @index in a frame edge",
            "rule": "context-number",
            "scene": {"frames": {"c": {"rotation": {"axis": "z", "angle": {"channel": "@index"}}}}},
        },
        {
            "name": "body-origin-cycle: an origin at a body in the frame it defines",
            "rule": "body-origin-cycle",
            "scene": {"bodies": {"loop": {"frame": "c", "position": [0, 0, 0]}}, "frames": {"c": {"origin": {"body": "loop"}}}},
        },
        {
            "name": "set-query: a {set} query naming no set",
            "rule": "set-query",
            "scene": {"panels": {"open": {"layers": [{"kind": "trajectories", "sets": {"set": "nope"}, "members": "all"}]}}},
        },
        {
            "name": "set-query: a reference trajectory query matching two sets",
            "rule": "set-query",
            "scene": {
                "trajectory_sets": {"open": {"tags": {"g": "x"}}, "nokey": {"tags": {"g": "x"}}},
                "panels": {"open": {"reference": {"sets": {"set": None, "tags": {"g": "x"}}}}},
            },
        },
        {
            "name": "members: a literal index past the last trajectory",
            "rule": "members",
            "scene": {"panels": {"open": {"reference": {"sets": {"set": "open"}, "member": {"index": 1}}}}},
        },
        {
            "name": "members: a reference trajectory member of all",
            "rule": "members",
            "scene": {"panels": {"open": {"reference": {"sets": {"set": "open"}, "member": "all"}}}},
        },
        {
            "name": "clock-channel-carried: a reference trajectory set without the clock channel",
            "rule": "clock-channel-carried",
            "scene": {
                "trajectory_sets": {"nokey": {"channels": {"t": {"array": "bad/time"}}}},
                "clock": {"channels": ["t"]},
                "initial": {"clock": {"channel": "t"}},
            },
            "state": {**one, "clock": {"channel": "t"}},
        },
        {"name": "clock-mode: epoch mode without a range", "rule": "clock-mode", "scene": {"clock": {"mode": "epoch"}}},
        {"name": "clock: a frame index that is not an integer", "rule": "clock", "frame_index": 0.5},
        {"name": "state: a panel showing an unknown panel", "rule": "state", "state": {**one, "panels": {"open": {"panel": "nope"}}}},
        {
            "name": "state: a layout showing a panel twice",
            "rule": "state",
            "state": {
                **one,
                "layout": {
                    "kind": "split",
                    "dir": "row",
                    "ratio": 0.5,
                    "a": {"kind": "panel", "id": "open"},
                    "b": {"kind": "panel", "id": "open"},
                },
            },
        },
        {
            "name": "input: a parameter input with a boolean value",
            "rule": "input",
            "scene": {
                "inputs": {"k": {"kind": "parameter", "parameter": "@index", "default": 0}},
                "panels": {"open": {"reference": {"sets": {"set": "open"}, "member": {"input": "k"}}}},
            },
            "state": {**one, "inputs": {"k": True}},
        },
        {
            "name": "visible: visible naming a choice",
            "rule": "visible",
            "scene": {
                "inputs": {"c": {"kind": "choice", "values": ["x"], "default": "x"}},
                "panels": {"open": {"layers": [{"kind": "grid", "visible": {"input": "c"}}]}},
            },
        },
        {
            "name": "version: a layer kind that is not implemented",
            "rule": "version",
            "scene": {"panels": {"open": {"layers": [{"kind": "mesh"}]}}},
        },
        {
            "name": "panel: a trail fraction above 1",
            "rule": "panel",
            "scene": {
                "panels": {
                    "open": {
                        "layers": [
                            {
                                "kind": "trajectories",
                                "sets": {"set": "open"},
                                "members": "all",
                                "reveal": "trail",
                                "trail": {"fraction": 1.5},
                            }
                        ]
                    }
                }
            },
        },
    ]
    doc, data = _write_scene("edge-fraction", scene, cases, rejections, strip_periodic=("nokey",))
    w = ty.ContainerWriter(generator=doc["generator"])
    c = ty.Container(data)
    for name in c.names:
        w.add_array(name, c.array(name))
    w.add_array("bad/t", np.array([0.0, 2.0, 1.0]))
    w.add_array("bad/offsets", np.array([1, 2]), dtype="uint32")
    w.add_array("bad/one", np.array([0, 1, 3]), dtype="uint32")
    w.add_array("bad/time", np.array([0.0, 1.0, 2.0]))
    (OUT / "edge-fraction" / "data.tyd").write_bytes(w.to_bytes())


def edge_epoch():
    import pytycho as ty

    scene = ty.Scene(title="edge cases, epoch mode")
    p = scene.frame("p")
    scene.frame("th", parent=p, rotation=ty.rotation("z", ty.channel("th")))
    b = scene.body("b", frame=p, position=[1.0, 0.0, 0.0])
    dec = scene.trajectory_set("dec", frame=p, dtype="float64")
    dec.add(np.array([[0.0, 0.0], [1.0, 0.0]]), channels={"t": [1.0, 0.0]})
    drv = scene.trajectory_set("drv", frame=p, dtype="float64")
    drv.add(np.array([[0.0, 0.0], [1.0, 0.0]]), channels={"t": [0.0, 1.0], "th": [0.0, 0.5]})
    whole = scene.trajectory_set("whole", frame=p, dtype="float64")
    whole.add(np.array([[0.0, 0.0], [1.0, 0.0]]), channels={"t": [0.0, 1.0]})
    idx = scene.trajectory_set("idx", frame=p, dtype="float64")
    idx.add(np.array([[k, 0.0] for k in range(5)]), channels={"t": [0.0, 1.0, 2.0, 3.0, 4.0]})
    scene.clock("epoch", channels=["t", "@index"], frame_count=8, range=[2.0, 10.0])
    scene.panel(
        "v",
        frame=p,
        reference=ty.reference(drv, 0),
        layers=[
            ty.trajectories(dec, reveal="grow", head=True, before="hidden", after="clamp"),
            ty.trajectories(dec, reveal="grow", head=True, before="clamp", after="hidden"),
            ty.trajectories(whole, after="hidden"),
            ty.trajectories(idx, reveal="grow", head=True),
        ],
    )
    scene.panel("body", frame="th", reference=ty.reference(drv, 0), layers=[ty.body(b), ty.body(b, trail=0.5)])
    scene.show("v")
    scene.show("body")
    initial = {
        "inputs": {},
        "clock": {"channel": "t"},
        "panels": {"v": {"panel": "v"}, "body": {"panel": "body"}},
        "layout": ty.split("row", 0.5, "v", "body"),
    }
    c, s = float(np.cos(0.5)), float(np.sin(0.5))
    cases = [
        {
            "name": "before-after on a decreasing channel with before and after apart, before-after and clock-channel-carried on a "
            "reveal-none layer, "
            "body-layer clamp of the reference trajectory's reading, a body trail in epoch mode",
            "source": "analytic",
            "state": initial,
            "frame_index": 0,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "v": {
                        "frame": "p",
                        "layers": [
                            {"kind": "trajectories", "set": "dec", "members": [{"index": 0, "line": [], "head": None}]},
                            {
                                "kind": "trajectories",
                                "set": "dec",
                                "members": [{"index": 0, "line": [[0.0, 0.0, 0.0]], "head": [0.0, 0.0, 0.0]}],
                            },
                            {"kind": "trajectories", "set": "whole", "members": [{"index": 0, "line": []}]},
                            {
                                "kind": "trajectories",
                                "set": "idx",
                                "members": [
                                    {"index": 0, "line": [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [2.0, 0.0, 0.0]], "head": [2.0, 0.0, 0.0]}
                                ],
                            },
                        ],
                    },
                    "body": {
                        "frame": "th",
                        "layers": [
                            {"kind": "body", "body": "b", "position": [c, s, 0.0]},
                            {"kind": "body", "body": "b", "position": [c, s, 0.0], "trail": [[0.5 + 0.5 * c, 0.5 * s, 0.0], [c, s, 0.0]]},
                        ],
                    },
                }
            },
        },
        {
            "name": "index-channel: a value-mode clock on @index counts stored samples from 0",
            "source": "analytic",
            "state": {**initial, "clock": {"channel": "@index"}},
            "frame_index": 0,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "v": {
                        "frame": "p",
                        "layers": [
                            None,
                            None,
                            None,
                            {
                                "kind": "trajectories",
                                "set": "idx",
                                "members": [
                                    {"index": 0, "line": [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [2.0, 0.0, 0.0]], "head": [2.0, 0.0, 0.0]}
                                ],
                            },
                        ],
                    }
                }
            },
        },
    ]
    rejections = [
        {
            "name": "origin: a scale taken from a channel with a sample of zero",
            "rule": "origin",
            "scene": {"frames": {"th": {"scale": {"channel": "th"}}}},
        }
    ]
    _write_scene("edge-epoch", scene, cases, rejections)
    for channel in ("t", "@index"):
        for i in range(-1, 9):
            st = {**initial, "clock": {"channel": channel}}
            cases.append(
                {
                    "name": f"{channel}, frame {i}",
                    "source": "reference",
                    "state": st,
                    "frame_index": i,
                    "tolerance": TOL,
                    "expected": RECORDED,
                }
            )
    write_cases(OUT / "edge-epoch" / "cases.json", cases)
    print(f"edge-epoch: {len(cases)} cases with the reference ones")


def revolutions():
    import pytycho as ty

    pts = np.array([[1.0, 0.0], [0.0, 1.0], [-1.0, 0.0], [0.0, -1.0], [1.0, 0.0]])
    a = np.array([0.0, 0.5, 1.0, 1.5, 2.5])
    d, n, advance = 0.5, 3, 2.5
    scene = ty.Scene(title="three revolutions of the rotating loop")
    rot = scene.frame("rot", label="rotating", axes=("x", "y", "z"), unit="DU")
    scene.frame("inertial", parent=rot, rotation=ty.rotation("z", ty.channel("a")), label="inertial", axes=("X", "Y", "Z"), unit="DU")
    b1 = scene.body("b1", frame=rot, position=[ty.attr("d"), 0.0, 0.0])
    loop = scene.trajectory_set("loop", frame=rot, attrs={"d": d}, periodic=True, dtype="float64")
    loop.add(pts, channels={"a": a})
    fan = scene.trajectory_set("fan", frame=rot, dtype="float64")
    for j in range(5):
        fan.add(np.array([[j, 0.0], [j, 1.0]]), channels={"a": [0.0, 0.1 * (j + 1)]}, parameters={"e": 0.1 * j})
    frame = scene.choice("frame", ["rot", "inertial"], default="inertial", scope="per_panel")
    e = scene.parameter("e", parameter="e", default=0.2)
    by_frame = {"parameter": "e", "colormap": {"input": frame, "map": {"rot": "viridis", "inertial": TEAL}}}
    scene.clock("fraction", channels=["@index", "a"], frame_count=24, revolutions=n)
    scene.panel(
        "v",
        frame=frame,
        reference=ty.reference(loop, 0),
        camera={"kind": "2d", "plane": "xy"},
        layers=[
            ty.trajectories(loop),
            ty.trajectories(loop, trail=0.25, taper=(0, 0), head={"color": "#f0e442", "size": 9}),
            ty.trajectories(loop, reveal="grow"),
            ty.trajectories(loop, trail=0.5),
            ty.body(b1, trail=0.25),
            ty.trajectories(fan, ty.evenly_spaced(2), color=by_frame, opacity=0.4),
            ty.trajectories(
                fan, color=by_frame, opacity=0.05, highlight={"input": e, "width": 2.5, "kernel": {"width": 0.05, "opacity": 0.55}}
            ),
            ty.axes(span="full"),
            ty.grid(labels=True),
        ],
    )
    scene.show("p1", panel="v")

    P = np.hstack([pts, np.zeros((5, 1))])
    b = np.array([d, 0.0, 0.0])

    def L(j, i):
        return rz(a[i] + j * advance) @ P[i]

    def B(j, i):
        return rz(a[i] + j * advance) @ b

    def mid(x, y):
        return 0.5 * x + 0.5 * y

    def pts_(x):
        return [list(map(float, p)) for p in x]

    fan_lines = {j: pts_([np.array([j, 0.0, 0.0]), rz(0.1 * (j + 1)) @ np.array([j, 1.0, 0.0])]) for j in range(5)}
    whole = [L(j, i) for j in range(2) for i in range(4)] + [L(2, i) for i in range(5)]
    marks = [{"kind": "axes"}, {"kind": "grid"}]

    def state(frame="inertial", channel="@index"):
        return {
            "inputs": {},
            "clock": {"channel": channel},
            "panels": {"p1": {"panel": "v", "inputs": {"frame": frame}}},
            "layout": {"kind": "panel", "id": "p1"},
        }

    def expected(layers):
        return {"panels": {"p1": {"frame": "inertial", "layers": layers}}}

    head = mid(L(2, 1), L(2, 2))
    body = mid(B(2, 1), B(2, 2))
    cases = [
        {
            "name": "revolutions: reveal none is three revolutions joined, 13 vertices, a head mid-revolution 2, trails across one "
            "and two revolution joints, "
            "grow from revolution 0, a body trail across a joint, a nonperiodic set displayed once, members count 2 of 5 trajectories",
            "source": "analytic",
            "state": state(),
            "frame_index": 19,
            "tolerance": TOL,
            "expected": expected(
                [
                    {"kind": "trajectories", "set": "loop", "members": [{"index": 0, "line": pts_(whole)}]},
                    {
                        "kind": "trajectories",
                        "set": "loop",
                        "members": [
                            {
                                "index": 0,
                                "line": pts_([mid(L(1, 2), L(1, 3)), L(1, 3), L(2, 0), L(2, 1), head]),
                                "head": list(map(float, head)),
                            }
                        ],
                    },
                    {
                        "kind": "trajectories",
                        "set": "loop",
                        "members": [
                            {"index": 0, "line": pts_([L(0, i) for i in range(4)] + [L(1, i) for i in range(4)] + [L(2, 0), L(2, 1), head])}
                        ],
                    },
                    {
                        "kind": "trajectories",
                        "set": "loop",
                        "members": [
                            {"index": 0, "line": pts_([mid(L(0, 3), L(0, 4))] + [L(1, i) for i in range(4)] + [L(2, 0), L(2, 1), head])}
                        ],
                    },
                    {
                        "kind": "body",
                        "body": "b1",
                        "position": list(map(float, body)),
                        "trail": pts_([mid(B(1, 2), B(1, 3)), B(1, 3), B(2, 0), B(2, 1), body]),
                    },
                    {"kind": "trajectories", "set": "fan", "members": [{"index": j, "line": fan_lines[j]} for j in (0, 3, 4)]},
                    {"kind": "trajectories", "set": "fan", "members": [{"index": j, "line": fan_lines[j]} for j in range(5)]},
                    *marks,
                ]
            ),
        },
    ]
    head = mid(L(0, 0), L(0, 1))
    body = mid(B(0, 0), B(0, 1))
    cases.append(
        {
            "name": "revolutions and trail-wrap: a trail continues below revolution 0 into revolutions -1 and -2, each lowered by "
            "its number of advances",
            "source": "analytic",
            "state": state(),
            "frame_index": 1,
            "tolerance": TOL,
            "expected": expected(
                [
                    None,
                    {
                        "kind": "trajectories",
                        "set": "loop",
                        "members": [
                            {
                                "index": 0,
                                "line": pts_([mid(L(-1, 1), L(-1, 2)), L(-1, 2), L(-1, 3), L(0, 0), head]),
                                "head": list(map(float, head)),
                            }
                        ],
                    },
                    {"kind": "trajectories", "set": "loop", "members": [{"index": 0, "line": pts_([L(0, 0), head])}]},
                    {
                        "kind": "trajectories",
                        "set": "loop",
                        "members": [
                            {"index": 0, "line": pts_([mid(L(-2, 2), L(-2, 3)), L(-2, 3)] + [L(-1, i) for i in range(4)] + [L(0, 0), head])}
                        ],
                    },
                    {
                        "kind": "body",
                        "body": "b1",
                        "position": list(map(float, body)),
                        "trail": pts_([mid(B(-1, 1), B(-1, 2)), B(-1, 2), B(-1, 3), B(0, 0), body]),
                    },
                    None,
                    None,
                    *marks,
                ]
            ),
        }
    )
    cases.append(
        {
            "name": "revolutions: a reading on a revolution joint is the first sample of the higher revolution",
            "source": "analytic",
            "state": state(),
            "frame_index": 16,
            "tolerance": TOL,
            "expected": expected(
                [
                    None,
                    {
                        "kind": "trajectories",
                        "set": "loop",
                        "members": [{"index": 0, "line": pts_([L(1, 1), L(1, 2), L(1, 3), L(2, 0)]), "head": list(map(float, L(2, 0)))}],
                    },
                    {
                        "kind": "trajectories",
                        "set": "loop",
                        "members": [{"index": 0, "line": pts_([L(0, i) for i in range(4)] + [L(1, i) for i in range(4)] + [L(2, 0)])}],
                    },
                    None,
                    None,
                    None,
                    None,
                    *marks,
                ]
            ),
        }
    )
    doc, _ = _write_scene("revolutions", scene, cases)
    for fr in ("rot", "inertial"):
        for channel in ("@index", "a"):
            for i in range(-1, 25):
                st = state(fr, channel)
                cases.append(
                    {
                        "name": f"{fr}, {channel}, frame {i}",
                        "source": "reference",
                        "state": st,
                        "frame_index": i,
                        "tolerance": TOL,
                        "expected": RECORDED,
                    }
                )
    write_cases(OUT / "revolutions" / "cases.json", cases)

    def with_layer(k, **changes):
        layers = copy.deepcopy(doc["panels"]["v"]["layers"])
        layers[k].update(changes)
        return {"panels": {"v": {"layers": layers}}}

    def with_points(k):
        layers = copy.deepcopy(doc["panels"]["v"]["layers"])
        layers[k] = {"kind": "points", "sets": layers[k]["sets"], "members": layers[k]["members"], "reveal": "grow"}
        return {"panels": {"v": {"layers": layers}}}

    rejections = [
        {
            "name": "revolutions: revolutions on an epoch clock",
            "rule": "revolutions",
            "scene": {"clock": {"mode": "epoch", "range": [0.0, 1.0]}},
        },
        {"name": "revolutions: revolutions of zero", "rule": "revolutions", "scene": {"clock": {"revolutions": 0}}},
        {
            "name": "revolutions: revolutions 2 with a reference trajectory whose set is not periodic",
            "rule": "revolutions",
            "scene": {"clock": {"revolutions": 2}, "trajectory_sets": {"loop": {"periodic": False}}},
        },
        {
            "name": "revolutions: revolutions 3 with a reading taken on a set that is not periodic",
            "rule": "revolutions",
            "scene": with_layer(5, head=True),
        },
        {
            "name": "revolutions: revolutions 3 with a points layer that grows on a set that is not periodic",
            "rule": "revolutions",
            "scene": with_points(5),
        },
        {"name": "members: a member count of zero", "rule": "members", "scene": with_layer(5, members={"evenly_spaced": 0})},
        {
            "name": "members: a reference trajectory member that is a count",
            "rule": "members",
            "scene": {"panels": {"v": {"reference": {"member": {"index": None, "evenly_spaced": 2}}}}},
        },
    ]
    (OUT / "revolutions" / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"revolutions: {len(cases)} cases with the reference ones, {len(rejections)} rejections")


def read_from_reference():
    import pytycho as ty

    e, mu = 0.5, 0.25
    f = np.array([0.0, 1.0, 3.0, 4.5, 2.0 * np.pi])
    rho = (1.0 - e**2) / (1.0 + e * np.cos(f))
    orbit_rot = np.array([[0.9, 0.0], [0.8, 0.1], [0.7, 0.0], [0.8, -0.1], [0.9, 0.0]])
    grid_lines = [
        np.array([[-0.5, -1.0], [-0.5, 0.0], [-0.5, 1.0]]),
        np.array([[0.5, -1.0], [0.5, 0.0], [0.5, 1.0]]),
        np.array([[-1.0, 0.0], [1.0, 0.0]]),
    ]
    ring = np.array([[1.2, 0.0], [0.0, 1.2], [-1.2, 0.0], [0.0, -1.2], [1.2, 0.0]])

    scene = ty.Scene(title="a grid of the pulsating frame in the reference trajectory's context")
    pulsating = scene.frame("pulsating", label="rotating-pulsating", axes=("x", "y", "z"), unit="DU")
    rot = scene.frame("rotating", parent=pulsating, scale=ty.channel("rho"), label="rotating", axes=("xi", "eta", "z"))
    inertial = scene.frame("inertial", parent=rot, rotation=ty.rotation("z", ty.channel("f")), label="inertial", axes=("X", "Y", "Z"))
    m1 = scene.body("m1", frame=pulsating, position=[-ty.attr("mu"), 0.0, 0.0])
    axes_m1 = (["X", ty.sub("1")], ["Y", ty.sub("1")], ["Z", ty.sub("1")])
    scene.frame("inertial-m1", parent=inertial, origin=m1, label="inertial, centered on the primary", axes=axes_m1)
    orbit = scene.trajectory_set("orbit", frame=rot, tags={"family": "a"}, attrs={"mu": mu}, periodic=True, dtype="float64")
    orbit.add(orbit_rot, channels={"f": f, "rho": rho})
    grid = scene.trajectory_set("grid", frame=pulsating, dtype="float64")
    for line in grid_lines:
        grid.add(line)
    ring_set = scene.trajectory_set("ring", frame=pulsating, dtype="float64")
    ring_set.add(ring, channels={"f": [0.0, 0.5, 1.0, 1.5, 2.0]})
    frame = scene.choice("frame", ["pulsating", "rotating", "inertial", "inertial-m1"], default="inertial", scope="per_panel")
    family = scene.choice("family", ["a", "b"], default="a")
    scene.clock("fraction", channels=["f", "@index"], frame_count=8)
    scene.panel(
        "v",
        frame=frame,
        reference=ty.reference(ty.by_tags(family=family), 0),
        camera={"kind": "2d", "plane": "xy"},
        layers=[
            ty.trajectories(grid, read_from="reference", color="#3a4150"),
            ty.trajectories(ring_set, reveal="grow", head=True, read_from="reference"),
            ty.trajectories(orbit, head=True),
            ty.axes(),
        ],
    )
    scene.show("p1", panel="v")

    def to(display, k, p):
        p = np.array([p[0], p[1], 0.0])
        if display == "pulsating":
            return p
        if display == "rotating":
            return rho[k] * p
        if display == "inertial":
            return rz(f[k]) @ (rho[k] * p)
        return rz(f[k]) @ (rho[k] * (p - np.array([-mu, 0.0, 0.0])))

    def orbit_at(display, k):
        return to(display, k, orbit_rot[k] / rho[k])

    def reading(u):
        ui = (f - f[0]) / (f[-1] - f[0])
        k = min(int(np.searchsorted(ui, u, side="right")) - 1, 3)
        return k, (u - ui[k]) / (ui[k + 1] - ui[k])

    def blend(display, u, p):
        k, w = reading(u)
        return (1.0 - w) * to(display, k, p) + w * to(display, k + 1, p)

    def pts_(x):
        return [list(map(float, q)) for q in x]

    def state(display="inertial", channel="f", fam="a"):
        return {
            "inputs": {"family": fam},
            "clock": {"channel": channel},
            "panels": {"p1": {"panel": "v", "inputs": {"frame": display}}},
            "layout": {"kind": "panel", "id": "p1"},
        }

    cases = []
    for display, i in (("inertial", 1), ("rotating", 3), ("inertial-m1", 6), ("pulsating", 5)):
        u = i / 8
        grid_out = [{"index": j, "line": pts_([blend(display, u, q) for q in line])} for j, line in enumerate(grid_lines)]
        rk = min(int(u * 4), 3)
        rw = (u - rk / 4) / 0.25
        ring_head = (1.0 - rw) * blend(display, u, ring[rk]) + rw * blend(display, u, ring[rk + 1])
        ring_line = [blend(display, u, ring[j]) for j in range(rk + 1)] + ([ring_head] if rw > 0 else [])
        k, w = reading(u)
        orbit_head = (1.0 - w) * orbit_at(display, k) + w * orbit_at(display, k + 1)
        cases.append(
            {
                "name": f"read-from: in {display} at frame {i}, every grid vertex is transformed in the blended context of the "
                "reference trajectory's reading, "
                "a grown ring with a head is blended at its own reading, and the orbit is displayed in its own context",
                "source": "analytic",
                "state": state(display),
                "frame_index": i,
                "tolerance": TOL,
                "expected": {
                    "panels": {
                        "p1": {
                            "frame": display,
                            "layers": [
                                {"kind": "trajectories", "set": "grid", "members": grid_out},
                                {
                                    "kind": "trajectories",
                                    "set": "ring",
                                    "members": [{"index": 0, "line": pts_(ring_line), "head": list(map(float, ring_head))}],
                                },
                                {
                                    "kind": "trajectories",
                                    "set": "orbit",
                                    "members": [
                                        {
                                            "index": 0,
                                            "line": pts_([orbit_at(display, j) for j in range(5)]),
                                            "head": list(map(float, orbit_head)),
                                        }
                                    ],
                                },
                                {"kind": "axes"},
                            ],
                        }
                    }
                },
            }
        )
    cases.append(
        {
            "name": "read-from: when the reference trajectory's set query does not match any set, every member of a layer in the "
            "reference trajectory's context is empty",
            "source": "analytic",
            "state": state(fam="b"),
            "frame_index": 1,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "p1": {
                        "frame": "inertial",
                        "layers": [
                            {"kind": "trajectories", "set": "grid", "members": [{"index": j, "line": []} for j in range(3)]},
                            {"kind": "trajectories", "set": "ring", "members": [{"index": 0, "line": [], "head": None}]},
                            None,
                            {"kind": "axes"},
                        ],
                    }
                }
            },
        }
    )
    doc, _ = _write_scene("read-from-reference", scene, cases)
    for display in ("pulsating", "rotating", "inertial", "inertial-m1"):
        for channel in ("f", "@index"):
            for i in range(-1, 9):
                st = state(display, channel)
                cases.append(
                    {
                        "name": f"{display}, {channel}, frame {i}",
                        "source": "reference",
                        "state": st,
                        "frame_index": i,
                        "tolerance": TOL,
                        "expected": RECORDED,
                    }
                )
    write_cases(OUT / "read-from-reference" / "cases.json", cases)

    def with_layer(k, **changes):
        layers = copy.deepcopy(doc["panels"]["v"]["layers"])
        layers[k].update(changes)
        return {"panels": {"v": {"layers": layers}}}

    rejections = [
        {
            "name": "read-from: a context that is neither own nor reference trajectory",
            "rule": "read-from",
            "scene": with_layer(0, read_from="sample"),
        },
        {
            "name": "panel: a reveal that is neither none, grow, nor trail, on a layer whose context is neither own nor reference "
            "trajectory",
            "rule": "panel",
            "scene": with_layer(0, reveal="sweep", read_from="sample"),
        },
        {
            "name": "clock-channel-carried: a head on a layer in the reference trajectory's context whose set lacks the clock channel f",
            "rule": "clock-channel-carried",
            "scene": with_layer(0, head=True),
        },
        {
            "name": "transform-channels: the reference trajectory's set lacks the channel rho, which only the layer in the reference "
            "trajectory's context reads in the inertial frame",
            "rule": "transform-channels",
            "scene": {"trajectory_sets": {"orbit": {"channels": {"rho": None}}}},
        },
    ]
    (OUT / "read-from-reference" / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"read-from-reference: {len(cases)} cases with the reference ones, {len(rejections)} rejections")


def _segment(ui, u):
    k = min(int(np.searchsorted(ui, u, side="right")) - 1, len(ui) - 2)
    return k, (u - ui[k]) / (ui[k + 1] - ui[k])


def read_from_reference_revolutions():
    import pytycho as ty

    loop_pts = np.array([[1.0, 0.0], [0.0, 1.0], [-1.0, 0.0], [0.0, -1.0], [1.0, 0.0]])
    t, advance = np.array([0.0, 0.5, 1.0, 1.5, 2.5]), 2.5
    grid_lines = [np.array([[-0.5, -1.0], [-0.5, 1.0]]), np.array([[-1.0, 0.5], [1.0, 0.5]])]
    ring = np.array([[0.4, 0.0], [0.0, 0.4], [-0.4, 0.0], [0.0, -0.4], [0.4, 0.0]])
    ring_t = np.array([0.0, 0.6, 1.0, 1.4, 2.0])

    scene = ty.Scene(title="a grid and a grown ring in the reference trajectory's context over two revolutions")
    rot = scene.frame("rot", label="rotating", axes=("x", "y", "z"), unit="DU")
    scene.frame("inertial", parent=rot, rotation=ty.rotation("z", ty.channel("t")), label="inertial", axes=("X", "Y", "Z"), unit="DU")
    loop = scene.trajectory_set("loop", frame=rot, periodic=True, dtype="float64")
    loop.add(loop_pts, channels={"t": t})
    grid = scene.trajectory_set("grid", frame=rot, dtype="float64")
    for line in grid_lines:
        grid.add(line)
    ring_set = scene.trajectory_set("ring", frame=rot, periodic=True, dtype="float64")
    ring_set.add(ring, channels={"t": ring_t})
    frame = scene.choice("frame", ["rot", "inertial"], default="inertial", scope="per_panel")
    scene.clock("fraction", channels=["t", "@index"], frame_count=8, revolutions=2)
    scene.panel(
        "v",
        frame=frame,
        reference=ty.reference(loop, 0),
        camera={"kind": "2d", "plane": "xy"},
        layers=[
            ty.trajectories(grid, read_from="reference"),
            ty.trajectories(ring_set, reveal="grow", head=True, read_from="reference"),
            ty.trajectories(loop, head=True),
        ],
    )
    scene.show("p1", panel="v")

    ui, ring_ui = t / advance, (ring_t - ring_t[0]) / (ring_t[-1] - ring_t[0])

    def reference_map(display, i):
        if display == "rot":
            return np.eye(3)
        revolution = min(int(2 * i / 8), 1)
        k, w = _segment(ui, 2 * i / 8 - revolution)
        return (1.0 - w) * rz(t[k] + revolution * advance) + w * rz(t[k + 1] + revolution * advance)

    def pts_(x):
        return [list(map(float, x_ @ np.array([*p, 0.0]))) for x_, p in x]

    def state(display="inertial", channel="t"):
        return {
            "inputs": {},
            "clock": {"channel": channel},
            "panels": {"p1": {"panel": "v", "inputs": {"frame": display}}},
            "layout": {"kind": "panel", "id": "p1"},
        }

    cases = []
    for display, i in (("inertial", 3), ("inertial", 5), ("inertial", 7), ("rot", 5)):
        m = reference_map(display, i)
        revolution = min(int(2 * i / 8), 1)
        k, w = _segment(ring_ui, 2 * i / 8 - revolution)
        head = (1.0 - w) * ring[k] + w * ring[k + 1]
        ring_line = [ring[s] for s in range(4)] * revolution + [ring[s] for s in range(k + 1)] + [head]
        cases.append(
            {
                "name": f"read-from and revolutions: in {display} at frame {i}, in revolution {revolution}, the grid and the ring "
                "are transformed in the blended "
                "context of the reference trajectory's reading in its revolution, raised by the advance of the time channel, and "
                "every revolution of the ring "
                "is displayed in this context",
                "source": "analytic",
                "state": state(display),
                "frame_index": i,
                "tolerance": TOL,
                "expected": {
                    "panels": {
                        "p1": {
                            "frame": display,
                            "layers": [
                                {
                                    "kind": "trajectories",
                                    "set": "grid",
                                    "members": [{"index": j, "line": pts_((m, p) for p in g)} for j, g in enumerate(grid_lines)],
                                },
                                {
                                    "kind": "trajectories",
                                    "set": "ring",
                                    "members": [{"index": 0, "line": pts_((m, p) for p in ring_line), "head": pts_([(m, head)])[0]}],
                                },
                                None,
                            ],
                        }
                    }
                },
            }
        )
    _write_scene("read-from-reference-revolutions", scene, cases)
    for display in ("rot", "inertial"):
        for channel in ("t", "@index"):
            for i in range(-1, 9):
                st = state(display, channel)
                cases.append(
                    {
                        "name": f"{display}, {channel}, frame {i}",
                        "source": "reference",
                        "state": st,
                        "frame_index": i,
                        "tolerance": TOL,
                        "expected": RECORDED,
                    }
                )
    write_cases(OUT / "read-from-reference-revolutions" / "cases.json", cases)
    print(f"read-from-reference-revolutions: {len(cases)} cases with the reference ones")


def read_from_reference_epoch():
    import pytycho as ty

    drv_pts = np.array([[1.0, 0.0], [0.8, 0.3], [0.6, 0.0]])
    t, th = np.array([0.0, 1.0, 2.0]), np.array([0.0, 0.5, 1.5])
    grid_lines = [np.array([[-0.5, -1.0], [-0.5, 1.0]]), np.array([[-1.0, 0.5], [1.0, 0.5]])]
    ring = np.array([[0.4, 0.0], [0.0, 0.4], [-0.4, 0.0]])
    ring_t = np.array([0.25, 1.0, 1.75])

    scene = ty.Scene(title="a grid and a grown ring in the reference trajectory's context under an epoch clock")
    rot = scene.frame("rot", label="rotating", axes=("x", "y", "z"), unit="DU")
    inertial = scene.frame("inertial", parent=rot, rotation=ty.rotation("z", ty.channel("th")), label="inertial", axes=("X", "Y", "Z"))
    drv = scene.trajectory_set("drv", frame=rot, dtype="float64")
    drv.add(drv_pts, channels={"t": t, "th": th})
    grid = scene.trajectory_set("grid", frame=rot, dtype="float64")
    for line in grid_lines:
        grid.add(line)
    ring_set = scene.trajectory_set("ring", frame=rot, dtype="float64")
    ring_set.add(ring, channels={"t": ring_t})
    scene.clock("epoch", channels=["t", "@index"], frame_count=8, range=[-1.0, 3.0])
    scene.panel(
        "v",
        frame=inertial,
        reference=ty.reference(drv, 0),
        camera={"kind": "2d", "plane": "xy"},
        layers=[
            ty.trajectories(grid, read_from="reference"),
            ty.trajectories(ring_set, reveal="grow", head=True, before="hidden", read_from="reference"),
            ty.trajectories(drv, head=True),
        ],
    )
    scene.show("p1", panel="v")

    def pts_(m, x):
        return [list(map(float, m @ np.array([*p, 0.0]))) for p in x]

    def state(channel="t"):
        return {"inputs": {}, "clock": {"channel": channel}, "panels": {"p1": {"panel": "v"}}, "layout": {"kind": "panel", "id": "p1"}}

    cases = []
    for i, where in ((0, "below"), (3, "inside"), (7, "above")):
        v = -1.0 + 4.0 * i / 8
        k, w = _segment(t / 2.0, min(max(v / 2.0, 0.0), 1.0))
        m = (1.0 - w) * rz(th[k]) + w * rz(th[k + 1])
        u = (v - ring_t[0]) / (ring_t[-1] - ring_t[0])
        if u < 0.0:
            ring_member = {"index": 0, "line": [], "head": None}
        else:
            rk, rw = _segment((ring_t - ring_t[0]) / 1.5, min(u, 1.0))
            head = (1.0 - rw) * ring[rk] + rw * ring[rk + 1]
            line = [ring[s] for s in range(rk + 1)] + ([head] if rw > 0 else [])
            ring_member = {"index": 0, "line": pts_(m, line), "head": pts_(m, [head])[0]}
        cases.append(
            {
                "name": f"read-from and before-after: at frame {i} the value is {where} the reference trajectory's span, the "
                "reference trajectory's reading is clamped to [0, 1], "
                "and the ring is hidden or clamped by its own reading",
                "source": "analytic",
                "state": state(),
                "frame_index": i,
                "tolerance": TOL,
                "expected": {
                    "panels": {
                        "p1": {
                            "frame": "inertial",
                            "layers": [
                                {
                                    "kind": "trajectories",
                                    "set": "grid",
                                    "members": [{"index": j, "line": pts_(m, g)} for j, g in enumerate(grid_lines)],
                                },
                                {"kind": "trajectories", "set": "ring", "members": [ring_member]},
                                None,
                            ],
                        }
                    }
                },
            }
        )
    _write_scene("read-from-reference-epoch", scene, cases)
    for channel in ("t", "@index"):
        for i in range(-1, 9):
            st = state(channel)
            cases.append(
                {
                    "name": f"{channel}, frame {i}",
                    "source": "reference",
                    "state": st,
                    "frame_index": i,
                    "tolerance": TOL,
                    "expected": RECORDED,
                }
            )
    write_cases(OUT / "read-from-reference-epoch" / "cases.json", cases)
    print(f"read-from-reference-epoch: {len(cases)} cases with the reference ones")


def _arrow_doc(w, clock, trajectory_sets, layers, panels=("rot", "inertial")):
    return {
        "format": "tycho-scene",
        "version": "0.5",
        "requires": ["layers.arrows"],
        "generator": w.generator,
        "frames": {"rot": {}, "inertial": {"parent": "rot", "rotation": {"axis": "z", "angle": {"channel": "th"}}}},
        "trajectory_sets": trajectory_sets,
        "clock": clock,
        "panels": {
            v: {"frame": v, "reference": {"sets": {"set": next(iter(trajectory_sets))}, "member": {"index": 0}}, "layers": layers}
            for v in panels
        },
        "initial": {
            "inputs": {},
            "clock": {"channel": clock["channels"][0]},
            "panels": {v: {"panel": v} for v in panels},
            "layout": {
                "kind": "split",
                "dir": "row",
                "ratio": 0.5,
                "a": {"kind": "panel", "id": panels[0]},
                "b": {"kind": "panel", "id": panels[1]},
            },
        },
    }


def _arrow(P, V, th, k, w, scale, frame):
    R = [rz(a) if frame == "inertial" else np.eye(3) for a in th]
    base = (1.0 - w) * R[k] @ P[k] + w * R[k + 1] @ P[k + 1]
    tip = (1.0 - w) * R[k] @ (P[k] + scale * V[k]) + w * R[k + 1] @ (P[k + 1] + scale * V[k + 1])
    return list(map(float, base)), list(map(float, tip))


def arrows():
    w = ContainerWriter(generator=f"pytycho {pytycho.__version__}, spec/conformance/generate.py")
    vel_p = np.array([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [-1.0, 0.0, 0.0]])
    vel_v = np.array([[0.0, 1.0, 0.0], [-1.0, 0.0, 0.0], [0.0, -1.0, 0.0]])
    vel_t, vel_th = np.array([0.0, 1.0, 2.0]), np.array([0.0, 0.5, 1.5])
    w.add_array("vel/offsets", np.array([0, 3]), dtype="uint32")
    w.add_array("vel/positions", vel_p[:, :2])
    w.add_array("vel/t", vel_t)
    w.add_array("vel/th", vel_th)
    w.add_array("vel/vx", vel_v[:, 0])
    w.add_array("vel/vy", vel_v[:, 1])
    sticks = [((2.0, 0.0, 0.0), (0.0, 1.0, 0.5), (0.5, 1.0), (0.2, 0.4)), ((0.0, 2.0, 0.0), (1.0, 0.0, 0.5), (1.5, 2.0), (0.6, 1.0))]
    w.add_array("sticks/offsets", np.array([0, 2, 4]), dtype="uint32")
    w.add_array("sticks/positions", np.array([p for p, _, _, _ in sticks for _ in range(2)]))
    for j, name in enumerate(("vx", "vy", "vz")):
        w.add_array(f"sticks/{name}", np.array([v[j] for _, v, _, _ in sticks for _ in range(2)]))
    w.add_array("sticks/t", np.array([t for _, _, window, _ in sticks for t in window]))
    w.add_array("sticks/th", np.array([a for _, _, _, angles in sticks for a in angles]))

    def tset(sid, trajectories, channels, attrs=None):
        spec = {
            "frame": "rot",
            "tags": {"g": sid},
            "trajectories": trajectories,
            "offsets": f"{sid}/offsets",
            "positions": f"{sid}/positions",
            "channels": {c: {"array": f"{sid}/{c}"} for c in channels},
            "periodic": False,
        }
        if attrs:
            spec["attrs"] = attrs
        return spec

    layers = [
        {"kind": "arrow", "sets": {"set": "vel"}, "members": "all", "vector": ["vx", "vy"], "scale": {"attr": "s"}},
        {
            "kind": "arrow",
            "sets": {"set": "sticks"},
            "members": "all",
            "vector": ["vx", "vy", "vz"],
            "scale": 0.25,
            "before": "hidden",
            "after": "hidden",
            "color": "#ffffff",
            "width": 1.8,
            "head": {"size": 12},
        },
        {"kind": "arrow", "sets": {"tags": {"g": "none"}}, "members": "all", "vector": ["vx", "vy"]},
    ]
    doc = _arrow_doc(
        w,
        {"mode": "epoch", "channels": ["t"], "frame_count": 8, "range": [0.0, 2.0]},
        {"vel": tset("vel", 1, ("t", "th", "vx", "vy"), {"s": 0.5}), "sticks": tset("sticks", 2, ("t", "th", "vx", "vy", "vz"))},
        layers,
    )
    cases = []
    for i in range(8):
        v = 0.25 * i
        panels = {}
        for frame in ("rot", "inertial"):
            k, wt = _segment(vel_t / 2.0, v / 2.0)
            base, tip = _arrow(vel_p, vel_v, vel_th, k, wt, 0.5, frame)
            members = []
            for j, (p, vec, (a, b), angles) in enumerate(sticks):
                if not a <= v <= b:
                    members.append({"index": j, "base": None, "tip": None})
                    continue
                P, V = np.array([p, p]), np.array([vec, vec])
                sb, st = _arrow(P, V, angles, 0, (v - a) / (b - a), 0.25, frame)
                members.append({"index": j, "base": sb, "tip": st})
            panels[frame] = {
                "frame": frame,
                "layers": [
                    {"kind": "arrow", "set": "vel", "members": [{"index": 0, "base": base, "tip": tip}]},
                    {"kind": "arrow", "set": "sticks", "members": members},
                    {"kind": "arrow", "set": None, "members": []},
                ],
            }
        cases.append(
            {
                "name": f"arrow: at value {v}, the arrow at the reading of a trajectory, and the sticks shown in their windows of t "
                "(before-after)",
                "source": "analytic",
                "state": doc["initial"],
                "frame_index": i,
                "tolerance": TOL,
                "expected": {"panels": panels},
            }
        )

    def with_layer(patch):
        return {"panels": {v: {"layers": [{**layers[0], **patch}, *layers[1:]]} for v in ("rot", "inertial")}}

    rejections = [
        {"name": "arrow: @index in the vector of an arrow layer", "rule": "arrow", "scene": with_layer({"vector": ["vx", "@index"]})},
        {"name": "arrow: a vector channel that the set lacks", "rule": "arrow", "scene": with_layer({"vector": ["vx", "vz"]})},
        {"name": "arrow: a channel as the scale of an arrow layer", "rule": "arrow", "scene": with_layer({"scale": {"channel": "t"}})},
        {
            "name": "clock-channel-carried: an arrow layer on a set without the clock channel",
            "rule": "clock-channel-carried",
            "scene": {"trajectory_sets": {"sticks": {"channels": {"t": None}}}},
        },
    ]
    out = OUT / "arrows"
    out.mkdir(exist_ok=True)
    (out / "scene.tys").write_text(json.dumps(doc, indent=1) + "\n")
    w.write(out / "data.tyd")
    write_cases(out / "cases.json", cases)
    (out / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"arrows: {len(cases)} cases, {len(rejections)} rejections")


def arrows_revolutions():
    w = ContainerWriter(generator=f"pytycho {pytycho.__version__}, spec/conformance/generate.py")
    P = np.array([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [-1.0, 0.0, 0.0], [0.0, -1.0, 0.0], [1.0, 0.0, 0.0]])
    V = np.array([[0.0, 1.0, 0.0], [1.0, 1.0, 0.0], [2.0, 1.0, 0.0], [3.0, 1.0, 0.0], [4.0, 1.0, 0.0]])
    th = np.array([0.0, 0.5, 1.0, 1.5, 2.0])
    w.add_array("loop/offsets", np.array([0, 5]), dtype="uint32")
    w.add_array("loop/positions", P[:, :2])
    w.add_array("loop/th", th)
    w.add_array("loop/vx", V[:, 0])
    w.add_array("loop/vy", V[:, 1])
    trajectory_sets = {
        "loop": {
            "frame": "rot",
            "trajectories": 1,
            "offsets": "loop/offsets",
            "positions": "loop/positions",
            "channels": {c: {"array": f"loop/{c}"} for c in ("th", "vx", "vy")},
            "periodic": True,
        }
    }
    layers = [{"kind": "arrow", "sets": {"set": "loop"}, "members": {"index": 0}, "vector": ["vx", "vy"], "scale": 0.5}]
    doc = _arrow_doc(w, {"mode": "fraction", "channels": ["@index"], "frame_count": 10, "revolutions": 2}, trajectory_sets, layers)
    ui = np.arange(5) / 4.0
    cases = []
    for i in range(10):
        loop_reading = 2.0 * i / 10
        revolution = min(int(np.floor(loop_reading)), 1)
        k, wt = _segment(ui, loop_reading - revolution)
        panels = {}
        for frame in ("rot", "inertial"):
            base, tip = _arrow(P, V, th + revolution * (th[-1] - th[0]), k, wt, 0.5, frame)
            panels[frame] = {
                "frame": frame,
                "layers": [{"kind": "arrow", "set": "loop", "members": [{"index": 0, "base": base, "tip": tip}]}],
            }
        cases.append(
            {
                "name": f"arrow and revolutions: at frame {i}, revolution {revolution}, the edge angle is raised by the revolution "
                "and the vector is not",
                "source": "analytic",
                "state": doc["initial"],
                "frame_index": i,
                "tolerance": TOL,
                "expected": {"panels": panels},
            }
        )
    rejections = [
        {
            "name": "revolutions: an arrow layer on a set that is not periodic, under two revolutions",
            "rule": "revolutions",
            "scene": {
                "trajectory_sets": {"open": {**doc["trajectory_sets"]["loop"], "periodic": False}},
                "panels": {
                    pid: {"layers": [{**layer, "sets": {"set": "open"}} for layer in panel["layers"]]}
                    for pid, panel in doc["panels"].items()
                },
            },
        },
    ]
    out = OUT / "arrows-revolutions"
    out.mkdir(exist_ok=True)
    (out / "scene.tys").write_text(json.dumps(doc, indent=1) + "\n")
    w.write(out / "data.tyd")
    write_cases(out / "cases.json", cases)
    (out / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"arrows-revolutions: {len(cases)} cases, {len(rejections)} rejections")


def inset_boxes():
    w = ContainerWriter(generator=f"pytycho {pytycho.__version__}, spec/conformance/generate.py")
    P = np.array([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [-1.0, 0.5, 0.0]])
    t = np.array([0.0, 1.0, 2.0])
    mx, my, k, th = np.array([0.5, 0.0, -0.5]), np.array([0.0, 0.25, 0.5]), np.array([2.0, 4.0, 10.0]), np.array([0.0, 0.5, 1.5])
    w.add_array("drv/offsets", np.array([0, 3]), dtype="uint32")
    w.add_array("drv/positions", P[:, :2])
    for name, values in (("t", t), ("mx", mx), ("my", my), ("k", k), ("th", th)):
        w.add_array(f"drv/{name}", values)
    inset_box = {"kind": "inset_box", "panel": "closeup", "color": "#ffffff", "opacity": 0.5, "width": 1.5, "dash": [4, 3], "min_size": 12}
    drawn = {"kind": "trajectories", "sets": {"set": "drv"}, "members": "all"}

    def declared(frame, layers, reference=None):
        return {"frame": frame, "reference": {"sets": reference or {"set": "drv"}, "member": {"index": 0}}, "layers": layers}

    doc = {
        "format": "tycho-scene",
        "version": "0.5",
        "requires": ["layers.inset_box", "frames.origin_channel"],
        "generator": w.generator,
        "frames": {
            "rot": {},
            "zoom": {"parent": "rot", "origin": [{"channel": "mx"}, {"channel": "my"}, 0.0], "scale": {"channel": "k"}},
            "inertial": {"parent": "rot", "rotation": {"axis": "z", "angle": {"channel": "th"}}},
        },
        "trajectory_sets": {
            "drv": {
                "frame": "rot",
                "tags": {"g": "drv"},
                "trajectories": 1,
                "offsets": "drv/offsets",
                "positions": "drv/positions",
                "channels": {c: {"array": f"drv/{c}"} for c in ("t", "mx", "my", "k", "th")},
                "periodic": False,
            }
        },
        "clock": {"mode": "epoch", "channels": ["t"], "frame_count": 8, "range": [0.0, 2.0]},
        "panels": {
            "rot": declared("rot", [drawn, inset_box]),
            "inertial": declared("inertial", [drawn, inset_box]),
            "closeup": {**declared("zoom", [drawn]), "camera": {"kind": "2d", "plane": "xy"}},
            "lost": declared("rot", [inset_box], {"tags": {"g": "none"}}),
        },
    }

    def state(panels, layout):
        return {"inputs": {}, "clock": {"channel": "t"}, "panels": {pid: {"panel": v} for pid, v in panels.items()}, "layout": layout}

    def leaf(pid):
        return {"kind": "panel", "id": pid}

    def row(a, b):
        return {"kind": "split", "dir": "row", "ratio": 0.5, "a": a, "b": b}

    doc["initial"] = state(
        {"rot": "rot", "inertial": "inertial", "closeup": "closeup"}, row(leaf("rot"), row(leaf("inertial"), leaf("closeup")))
    )

    def mapped(frame, i):
        R = rz(th[i]) if frame == "inertial" else np.eye(3)
        o = np.array([mx[i], my[i], 0.0])
        return R @ o, [R @ e / k[i] for e in np.eye(3)]

    def expected_inset_box(frame, v, panel="closeup"):
        s, wt = _segment(t / 2.0, v / 2.0)
        (oa, xa), (ob, xb) = mapped(frame, s), mapped(frame, s + 1)
        origin = (1.0 - wt) * oa + wt * ob
        axes = [list(map(float, (1.0 - wt) * a + wt * b)) for a, b in zip(xa, xb, strict=True)]
        return {
            "kind": "inset_box",
            "panel": "closeup",
            "shown_panel": panel,
            "frame": "zoom",
            "origin": list(map(float, origin)),
            "axes": axes,
        }

    def line(frame):
        if frame == "zoom":
            return [list(map(float, k[i] * (P[i] - np.array([mx[i], my[i], 0.0])))) for i in range(3)]
        return [list(map(float, (rz(th[i]) if frame == "inertial" else np.eye(3)) @ P[i])) for i in range(3)]

    def drawn_in(frame):
        return {"kind": "trajectories", "set": "drv", "members": [{"index": 0, "line": line(frame)}]}

    cases = []
    for i in range(8):
        v = 0.25 * i
        panels = {f: {"frame": f, "layers": [drawn_in(f), expected_inset_box(f, v)]} for f in ("rot", "inertial")}
        panels["closeup"] = {"frame": "zoom", "layers": [drawn_in("zoom")]}
        cases.append(
            {
                "name": f"inset-box and origin: at value {v}, the map from the frame zoom, whose edge reads reference trajectory "
                "channels, blended at the reading",
                "source": "analytic",
                "state": doc["initial"],
                "frame_index": i,
                "tolerance": TOL,
                "expected": {"panels": panels},
            }
        )
    absent = {"kind": "inset_box", "panel": "closeup", "shown_panel": None, "frame": None, "origin": None, "axes": None}
    cases.append(
        {
            "name": "inset-box: the layout does not show the panel closeup, hence the inset box does not have a target panel",
            "source": "analytic",
            "state": state({"rot": "rot"}, leaf("rot")),
            "frame_index": 3,
            "tolerance": TOL,
            "expected": {"panels": {"rot": {"frame": "rot", "layers": [drawn_in("rot"), absent]}}},
        }
    )
    cases.append(
        {
            "name": "inset-box: two panels show the panel closeup, and the target panel is the first in layout order",
            "source": "analytic",
            "state": state({"rot": "rot", "zb": "closeup", "za": "closeup"}, row(leaf("rot"), row(leaf("zb"), leaf("za")))),
            "frame_index": 5,
            "tolerance": TOL,
            "expected": {"panels": {"rot": {"frame": "rot", "layers": [drawn_in("rot"), expected_inset_box("rot", 1.25, "zb")]}}},
        }
    )
    cases.append(
        {
            "name": "inset-box: the reference trajectory's set query does not match any set, hence the map is null",
            "source": "analytic",
            "state": state({"lost": "lost", "closeup": "closeup"}, row(leaf("lost"), leaf("closeup"))),
            "frame_index": 2,
            "tolerance": TOL,
            "expected": {"panels": {"lost": {"frame": "rot", "layers": [{**absent, "shown_panel": "closeup", "frame": "zoom"}]}}},
        }
    )

    def with_inset_box(patch):
        return {"panels": {"rot": {"layers": [drawn, {**inset_box, **patch}]}}}

    rejections = [
        {
            "name": "inset-box: an inset box layer names a panel that is not declared",
            "rule": "inset-box",
            "scene": with_inset_box({"panel": "nowhere"}),
        },
        {
            "name": "inset-box: an inset box layer names the panel that contains it",
            "rule": "inset-box",
            "scene": with_inset_box({"panel": "rot"}),
        },
        {
            "name": "inset-box: an inset box layer names a panel with an 3d camera",
            "rule": "inset-box",
            "scene": {"panels": {"closeup": {"camera": {"kind": "3d"}}}},
        },
        {
            "name": "transform-channels: the reference trajectory's set lacks a channel of the origin of the frame zoom",
            "rule": "transform-channels",
            "scene": {"trajectory_sets": {"drv": {"channels": {"my": None}}}},
        },
        {
            "name": "context-number: @index in the origin of a frame",
            "rule": "context-number",
            "scene": {"frames": {"zoom": {"origin": [{"channel": "@index"}, {"channel": "my"}, 0.0]}}},
        },
    ]
    out = OUT / "inset-boxes"
    out.mkdir(exist_ok=True)
    (out / "scene.tys").write_text(json.dumps(doc, indent=1) + "\n")
    w.write(out / "data.tyd")
    write_cases(out / "cases.json", cases)
    (out / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"inset-boxes: {len(cases)} cases, {len(rejections)} rejections")


def timeline():
    import pytycho as ty

    scene = ty.Scene(title="the timeline")
    root = scene.frame("root")
    scene.frame("spin", parent=root, rotation=ty.rotation("z", ty.channel("t")))
    a = scene.trajectory_set("a", frame=root, dtype="float64")
    t = np.arange(9.0)
    for y, name in ((0.0, "lower"), (2.0, "upper")):
        a.add(np.column_stack([t, np.full(9, y)]), channels={"t": t, "tau": 10.0 - t}, label=name)
    pts = scene.trajectory_set("pts", frame=root, dtype="float64")
    pts.add(np.column_stack([np.arange(5.0), np.full(5, -1.0)]), channels={"t": np.arange(1.0, 6.0)})
    clock_keys = [(1, 0), (3, 2, "smooth"), (5, 2), (5, 3), (7, 4, "in-out"), (8, 6, "hold"), (9, 8, "out")]
    scene.clock("epoch", channels=["t"], frame_count=20, seconds=10.0, keyframes=clock_keys)
    tau = ty.layer_clock("tau", keyframes=[(0, 10), (10, 0, "in")])
    layers = [
        ty.trajectories(a, reveal="grow", head=True),
        ty.trajectories(a, reveal="grow", head=True, clock=tau),
        ty.points(pts, reveal="grow", before="hidden", marker=ty.marker(color={"colormap": TEAL, "channel": "t", "truncate": [1.0, 0.0]})),
        ty.points(
            pts,
            reveal="grow",
            clock=ty.layer_clock("@index", range=[0.0, 4.0]),
            marker=ty.marker(color=ty.threshold_color("t", [2.5], ["#3b0f70", "#febb81"])),
        ),
        ty.label("fixed", ty.at_point(1.0, 2.0)),
        ty.label("turning", ty.at_point(1.0, 0.0, frame="spin")),
        ty.label("member 1", ty.at_member(a, 1)),
        ty.label("screen", ty.at_screen(0.5, 0.1)),
        ty.label("member 0 by tau", ty.at_member(a, 0), clock=tau),
    ]
    camera = {
        "kind": "2d",
        "keyframes": [
            ty.camera_keyframe(1.0, center=(0.0, 0.0), width=2.0),
            ty.camera_keyframe(3.0, follow=[ty.follow(0, 0), ty.follow(0, 1)], offset=(0.5, 0.0), width=4.0, ease="smooth"),
            ty.camera_keyframe(6.0, follow=ty.follow(1, 0), width=4.0, ease="in-out"),
            ty.camera_keyframe(8.0, center=(4.0, 1.0), width=8.0, ease="linear"),
        ],
    }
    scene.panel("main", frame=root, reference=ty.reference(a, 0), layers=layers, camera=camera)
    plot = {
        "kind": "2d",
        "aspect": "free",
        "keyframes": [
            ty.camera_keyframe(0.0, center=(0.0, 0.0), width=2.0, height=1.0),
            ty.camera_keyframe(10.0, center=(4.0, 2.0), width=8.0, height=4.0),
        ],
    }
    scene.panel("plot", frame=root, reference=ty.reference(a, 0), layers=[ty.trajectories(a, 0)], camera=plot)
    scene.show("p1", panel="main")
    scene.show("p2", panel="plot")
    doc, data = scene.to_document(), scene.to_container()
    state = doc["initial"]

    def P(*xyz):
        return [float(x) for x in xyz]

    def smooth(x):
        return x * x * (3.0 - 2.0 * x)

    cases = []
    e = smooth(0.5)
    mid = (1.5, 1.0)
    cases.append(
        {
            "name": "keyframes to points: at s = 2, a smooth clock keyframe, a layer clock, points, labels, and a blend into a "
            "follow keyframe",
            "source": "analytic",
            "state": state,
            "frame_index": 4,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "p1": {
                        "frame": "root",
                        "layers": [
                            {
                                "kind": "trajectories",
                                "set": "a",
                                "members": [
                                    {"index": 0, "line": [P(0, 0, 0), P(1, 0, 0)], "head": P(1, 0, 0)},
                                    {"index": 1, "line": [P(0, 2, 0), P(1, 2, 0)], "head": P(1, 2, 0)},
                                ],
                            },
                            {
                                "kind": "trajectories",
                                "set": "a",
                                "members": [
                                    {"index": 0, "line": [P(0, 0, 0), P(0.08, 0, 0)], "head": P(0.08, 0, 0)},
                                    {"index": 1, "line": [P(0, 2, 0), P(0.08, 2, 0)], "head": P(0.08, 2, 0)},
                                ],
                            },
                            {"kind": "points", "set": "pts", "members": [{"index": 0, "points": [P(0, -1, 0)]}]},
                            {"kind": "points", "set": "pts", "members": [{"index": 0, "points": [P(0, -1, 0)]}]},
                            {"kind": "label", "position": P(1, 2, 0)},
                            {"kind": "label", "position": P(np.cos(1.0), -np.sin(1.0), 0)},
                            {"kind": "label", "position": P(1, 2, 0)},
                            {"kind": "label", "position": None},
                            {"kind": "label", "position": P(0.08, 0, 0)},
                        ],
                        "camera": {
                            "center": [(1 - e) * 0.0 + e * mid[0], (1 - e) * 0.0 + e * mid[1]],
                            "width": np.sqrt(8.0),
                            "height": None,
                        },
                    },
                    "p2": {
                        "frame": "root",
                        "camera": {
                            "center": [4.0 * smooth(0.2), 2.0 * smooth(0.2)],
                            "width": 2.0 * 4.0 ** smooth(0.2),
                            "height": 1.0 * 4.0 ** smooth(0.2),
                        },
                    },
                }
            },
        }
    )
    y = 2.0 - 2.0 * (2.0 / 3.0)
    e = 1.0 - y * y * y / 2.0
    c1, c2 = (3.5, 1.0), (1.25, 0.0)
    cases.append(
        {
            "name": "keyframes, ease, camera-keyframes: at s = 5, a jump of the clock, and an in-out blend between two follow keyframes",
            "source": "analytic",
            "state": state,
            "frame_index": 10,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "p1": {
                        "frame": "root",
                        "layers": [
                            {
                                "kind": "trajectories",
                                "set": "a",
                                "members": [
                                    {"index": 0, "line": [P(i, 0, 0) for i in range(4)], "head": P(3, 0, 0)},
                                    {"index": 1, "line": [P(i, 2, 0) for i in range(4)], "head": P(3, 2, 0)},
                                ],
                            },
                            None,
                            {"kind": "points", "set": "pts", "members": [{"index": 0, "points": [P(0, -1, 0), P(1, -1, 0), P(2, -1, 0)]}]},
                            {"kind": "points", "set": "pts", "members": [{"index": 0, "points": [P(0, -1, 0), P(1, -1, 0), P(2, -1, 0)]}]},
                            None,
                            {"kind": "label", "position": P(np.cos(3.0), -np.sin(3.0), 0)},
                            {"kind": "label", "position": P(3, 2, 0)},
                            None,
                            {"kind": "label", "position": P(1.25, 0, 0)},
                        ],
                        "camera": {"center": [(1 - e) * c1[0] + e * c2[0], (1 - e) * c1[1] + e * c2[1]], "width": 4.0, "height": None},
                    }
                }
            },
        }
    )
    cases.append(
        {
            "name": "keyframes, camera-keyframes, points: at s = 0, before the first keyframes, and a points member hidden before "
            "its range",
            "source": "analytic",
            "state": state,
            "frame_index": 0,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "p1": {
                        "frame": "root",
                        "layers": [
                            None,
                            None,
                            {"kind": "points", "set": "pts", "members": [{"index": 0, "points": []}]},
                            {"kind": "points", "set": "pts", "members": [{"index": 0, "points": [P(0, -1, 0)]}]},
                            None,
                            {"kind": "label", "position": P(1, 0, 0)},
                            {"kind": "label", "position": P(0, 2, 0)},
                            None,
                            {"kind": "label", "position": P(0, 0, 0)},
                        ],
                        "camera": {"center": [0.0, 0.0], "width": 2.0, "height": None},
                    },
                    "p2": {"frame": "root", "camera": {"center": [0.0, 0.0], "width": 2.0, "height": 1.0}},
                }
            },
        }
    )
    cases.append(
        {
            "name": "keyframes, camera-keyframes, points: at s = 9.5, after the last keyframes",
            "source": "analytic",
            "state": state,
            "frame_index": 19,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "p1": {
                        "frame": "root",
                        "layers": [
                            None,
                            None,
                            {"kind": "points", "set": "pts", "members": [{"index": 0, "points": [P(i, -1, 0) for i in range(5)]}]},
                            None,
                            None,
                            None,
                            {"kind": "label", "position": P(8, 2, 0)},
                            None,
                            None,
                        ],
                        "camera": {"center": [4.0, 1.0], "width": 8.0, "height": None},
                    }
                }
            },
        }
    )

    def chosen(**cameras):
        out = copy.deepcopy(state)
        for pid, name in cameras.items():
            out["panels"][pid]["camera"] = name
        return out

    cases.append(
        {
            "name": "camera-switch: a shown panel that shows another camera than its declared one does not have a window",
            "source": "analytic",
            "state": chosen(p1="xz", p2="3d"),
            "frame_index": 0,
            "tolerance": TOL,
            "expected": {"panels": {"p1": {"frame": "root", "layers": [None] * 9}, "p2": {"frame": "root", "layers": [None]}}},
        }
    )
    cases.append(
        {
            "name": "camera-switch: a shown panel whose camera is the name of its declared camera keeps the window of the keyframes",
            "source": "analytic",
            "state": chosen(p1="xy", p2="xy"),
            "frame_index": 0,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "p1": {"frame": "root", "layers": [None] * 9, "camera": {"center": [0.0, 0.0], "width": 2.0, "height": None}},
                    "p2": {"frame": "root", "layers": [None], "camera": {"center": [0.0, 0.0], "width": 2.0, "height": 1.0}},
                }
            },
        }
    )
    for i in range(-1, 21):
        cases.append(
            {
                "name": f"frame {i}",
                "source": "reference",
                "state": state,
                "frame_index": i,
                "tolerance": TOL,
                "expected": RECORDED,
            }
        )

    def with_layers(**changes):
        main = copy.deepcopy(doc["panels"]["main"]["layers"])
        for index, layer in changes.items():
            main[int(index[1:])] = layer
        return {"panels": {"main": {"layers": main}}}

    def with_keys(i, **changes):
        keys = copy.deepcopy(doc["panels"]["main"]["camera"]["keyframes"])
        keys[i].update(changes)
        return {"panels": {"main": {"camera": {"keyframes": keys}}}}

    tau_layer = doc["panels"]["main"]["layers"][1]
    rejections = [
        {
            "name": "trajectory-set: fewer labels than trajectories",
            "rule": "trajectory-set",
            "scene": {"trajectory_sets": {"a": {"labels": ["lower"]}}},
        },
        {
            "name": "trajectory-set: a label that is not a text",
            "rule": "trajectory-set",
            "scene": {"trajectory_sets": {"a": {"labels": ["lower", 2]}}},
        },
        {
            "name": "keyframes: clock keyframes whose times decrease",
            "rule": "keyframes",
            "scene": {"clock": {"keyframes": [[2.0, 0.0], [1.0, 1.0]]}},
        },
        {
            "name": "ease: a clock keyframe with an ease that is not defined",
            "rule": "ease",
            "scene": {"clock": {"keyframes": [[0.0, 0.0], [1.0, 1.0, "bounce"]]}},
        },
        {
            "name": "clock-keyframes: an epoch clock with both a range and keyframes",
            "rule": "clock-keyframes",
            "scene": {"clock": {"range": [0.0, 8.0]}},
        },
        {"name": "clock-keyframes: a fraction clock with keyframes", "rule": "clock-keyframes", "scene": {"clock": {"mode": "fraction"}}},
        {
            "name": "layer-clock: a layer clock with both a range and keyframes",
            "rule": "layer-clock",
            "scene": with_layers(l1={**tau_layer, "clock": {**tau_layer["clock"], "range": [10.0, 0.0]}}),
        },
        {
            "name": "clock-channel-carried: a layer clock on a channel that the layer's set lacks",
            "rule": "clock-channel-carried",
            "scene": with_layers(l1={**tau_layer, "clock": {"channel": "nope", "range": [0.0, 1.0]}}),
        },
        {"name": "camera-keyframes: camera keyframes whose times decrease", "rule": "camera-keyframes", "scene": with_keys(3, at=0.5)},
        {
            "name": "camera-keyframes: a camera keyframe follows a points layer",
            "rule": "camera-keyframes",
            "scene": with_keys(2, follow=[{"layer": 2, "member": 0}]),
        },
        {
            "name": "camera-keyframes: a camera keyframe follows a member past the trajectory count",
            "rule": "camera-keyframes",
            "scene": with_keys(2, follow=[{"layer": 1, "member": 5}]),
        },
        {"name": "ease: a camera keyframe with an ease that is not defined", "rule": "ease", "scene": with_keys(1, ease="bounce")},
        {
            "name": "label: a label at a member past the trajectory count",
            "rule": "label",
            "scene": with_layers(l6={"kind": "label", "text": "member 7", "at": {"sets": {"set": "a"}, "member": 7}}),
        },
        {
            "name": "points: a points layer whose reveal is trail",
            "rule": "points",
            "scene": with_layers(l2={"kind": "points", "sets": {"set": "pts"}, "members": "all", "reveal": "trail"}),
        },
        {"name": "state: a camera of a shown panel that is not 3d, xy, xz, or yz", "rule": "state", "state": chosen(p1="zx")},
        {
            "name": "state: a camera of a shown panel whose declared panel leaves the camera switch out",
            "rule": "state",
            "scene": {"panels": {"main": {"camera_switch": False}}},
            "state": chosen(p1="xy"),
        },
        {
            "name": "camera-switch: a camera_switch that is not a boolean",
            "rule": "camera-switch",
            "scene": {"panels": {"main": {"camera_switch": "off"}}},
        },
        {
            "name": "camera-switch: a camera_switch that is not a boolean, on a declared panel that is not shown",
            "rule": "camera-switch",
            "scene": {"panels": {"plot": {"camera_switch": "off"}}},
            "state": {**state, "panels": {"p1": {"panel": "main"}}, "layout": {"kind": "panel", "id": "p1"}},
        },
    ]
    out = OUT / "timeline"
    out.mkdir(exist_ok=True)
    (out / "scene.tys").write_text(json.dumps(doc, indent=1) + "\n")
    (out / "data.tyd").write_bytes(data)
    write_cases(out / "cases.json", cases)
    (out / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"timeline: {len(cases)} cases with the reference ones, {len(rejections)} rejections")


def containers():
    rng = np.random.default_rng(78)
    t = np.linspace(0.0, 2.0 * np.pi, 401)
    special = np.array([np.nan, -0.0, np.inf, -np.inf, 5e-324, np.finfo(np.float64).max])
    orbit = np.stack([np.cos(t), np.sin(t)], axis=1)
    orbit[50:56, 0] = special
    orbit[200, 1] = np.frombuffer(np.array([0x7FF8DEADBEEF0001], "<u8").tobytes(), "<f8")[0]
    with np.errstate(over="ignore"):
        orbit32 = orbit.astype(np.float32)
    arrays = [
        ("float64/orbit", orbit, None, 64),
        ("float32/orbit", orbit32, None, 401),
        ("float32/still", np.full((6, 4), 1.5, np.float32), None, 10),
        ("uint32/offsets", np.array([0, 170, 401]), "uint32", None),
        ("uint32/fall", np.arange(4_000_000_000, 0, -40_000_000), "uint32", 7),
        ("int32/steps", np.repeat(np.arange(-20, 20), 3).reshape(-1, 3) * 1000, "int32", 9),
        ("uint16/ramp", np.arange(100) * 655, "uint16", 30),
        ("int16/wave", np.round(np.sin(np.arange(600) / 200.0) * 32000).reshape(200, 3), "int16", 64),
        ("uint8/bytes", np.arange(200) % 256, "uint8", 64),
        ("int8/wave", np.round(np.sin(np.arange(800) / 200.0) * 127).reshape(400, 2), "int8", 150),
        ("uint8/noise", rng.integers(0, 256, 64), "uint8", None),
        ("float64/cube", np.linspace(-1.0, 1.0, 60).reshape(5, 3, 4), None, 2),
        ("int16/empty", np.zeros((0, 3)), "int16", None),
    ]
    generator = f"pytycho {pytycho.__version__}, spec/conformance/generate.py"
    encoded, raw = ContainerWriter(generator=generator), ContainerWriter(generator=generator, raw=True)
    for name, array, dtype, rows in arrays:
        encoded.add_array(name, array, dtype, chunk_rows=rows)
        raw.add_array(name, array, dtype)
    kinds = {name: v["encoding"] for name, v in encoded.arrays.items()}
    assert kinds["uint32/offsets"] == kinds["uint8/noise"] == kinds["int16/empty"] == "raw", kinds
    assert sum(k == "shuffle-delta-deflate" for k in kinds.values()) == len(arrays) - 3, kinds
    out = OUT / "containers"
    out.mkdir(exist_ok=True)
    encoded.write(out / "encoded.tyd")
    raw.write(out / "raw.tyd")
    print(f"containers: {len(arrays)} arrays, {len(encoded.to_bytes())} bytes encoded, {len(raw.to_bytes())} raw")


def complex_domains():
    import cmath
    import math
    from fractions import Fraction

    scene = pytycho.Scene(title="Complex domains conformance")
    s_frame = scene.frame("s_plane")
    ref = scene.trajectory_set("ref", frame=s_frame, dtype="float64")
    ref.add(np.array([[0.0, 0.0], [1.0, 0.0]]), channels={"t": [0.0, 10.0]})
    scene.clock("epoch", channels=["t"], frame_count=10, range=(0.0, 10.0), seconds=10.0)

    T_in = scene.number("T", min=0.25, max=2.0, step=0.05, default=1.0)
    poles_in = scene.points_2d("poles", default=[[-0.7, 0.0]], min_points=1, max_points=6, bounds=[[-3.0, 2.0], [-3.5, 3.5]])
    zeros_in = scene.points_2d("zeros", default=[], min_points=0, max_points=5, bounds=[[-3.0, 2.0], [-3.5, 3.5]])
    gain_in = scene.number("gain", min=-10.0, max=10.0, default=1.0)
    scale_in = scene.choice("scale", ["linear", "log"], default="linear")
    show_extra = scene.toggle("extra", default=True)

    grid_arr = np.array([[0.0, 1.0, 2.0, 5.0], [0.5, 2.0, 4.0, 10.0], [1.0, 3.0, 6.0, 12.0]], dtype=np.float64)
    scene.array("grid2d", grid_arr, dtype="float64")

    x_dom = [-2.0, 2.0]
    y_dom = [-2.0, 2.0]
    res = [3, 3]
    scene.panel(
        "main",
        frame=s_frame,
        reference=pytycho.reference(ref, 0),
        layers=[
            pytycho.morph(
                alpha=pytycho.keyframes((0.0, 0.0), (5.0, 0.5), (9.0, 1.0)),
                period=T_in,
                items=[
                    pytycho.morph_line([0.0, pytycho.nyquist(-1)], [0.0, pytycho.nyquist(1)], samples=3),
                    pytycho.morph_line([-1.0, 0.0], [1.0, 0.0], samples=3, visible=show_extra),
                    pytycho.morph_region([-1.0, 0.0], [0.0, 1.0], samples=[2, 2]),
                    pytycho.morph_line([1e-5, 0.0], [2e-5, 1e-5], samples=2),
                ],
            ),
            pytycho.surface(
                {"kind": "grid", "array": "grid2d", "x": [0.0, 3.0], "y": [0.0, 2.0]},
                scale=scale_in,
                clamp={"max": 4.0, "softness": 0.5},
                height_scale=2.0,
                grow=pytycho.keyframes((0.0, 0.5), (9.0, 1.0)),
            ),
            pytycho.surface(
                {
                    "kind": "rational_s",
                    "poles": poles_in,
                    "zeros": zeros_in,
                    "gain": gain_in,
                    "period": T_in,
                    "x": x_dom,
                    "y": y_dom,
                    "resolution": res,
                },
                scale=scale_in,
                clamp={"max": 4.0, "softness": 0.5},
            ),
            pytycho.surface(
                {
                    "kind": "rational_z",
                    "poles": poles_in,
                    "zeros": zeros_in,
                    "gain": gain_in,
                    "period": T_in,
                    "x": x_dom,
                    "y": y_dom,
                    "resolution": res,
                },
                scale=scale_in,
                clamp={"max": 4.0, "softness": 0.5},
            ),
        ],
    )
    zeta_terms = 30
    scene.panel(
        "zeta",
        frame=s_frame,
        reference=pytycho.reference(ref, 0),
        layers=[
            pytycho.morph(
                map="zeta",
                terms=zeta_terms,
                alpha=pytycho.keyframes((0.0, 0.0), (5.0, 0.5), (9.0, 1.0)),
                items=[
                    pytycho.morph_line([0.5, 13.0], [0.5, 15.0], samples=3),
                    pytycho.morph_line([-1.0, 2.0], [2.0, 2.0], samples=3, visible=show_extra),
                    pytycho.morph_region([-1.0, 0.0], [1.0, 2.0], samples=[2, 2]),
                ],
            ),
        ],
    )
    scene.panel(
        "zeta_wide",
        frame=s_frame,
        reference=pytycho.reference(ref, 0),
        layers=[
            pytycho.morph(
                map="zeta",
                terms=40,
                alpha=pytycho.keyframes((0.0, 0.0), (5.0, 0.5), (9.0, 1.0)),
                items=[
                    pytycho.morph_line([-3.5, 2.0], [-3.0, 2.0], samples=3),
                    pytycho.morph_line([-9.23, 0.0], [-9.0, 0.0], samples=3),
                ],
            ),
        ],
    )
    scene.show("p1", panel="main")
    doc = scene.to_document()
    data = scene.to_container()

    def zeta_weights(n):
        d = [sum(Fraction(n * 4**i * math.comb(n + i, 2 * i), n + i) for i in range(k + 1)) for k in range(n + 1)]
        return [float(1 - d[k] / d[n]) for k in range(n)]

    def zeta_bound(s, n):
        top = sum(w * math.exp(-s.real * math.log(k + 1)) for k, w in enumerate(zeta_weights(n)))
        return top / abs(1 - cmath.exp((1 - s) * math.log(2)))

    assert 0.9e11 <= zeta_bound(complex(-9.23, 0.0), 40) <= 1.1e11
    assert 0.9e13 <= zeta_bound(complex(-10.97, 0.0), 40) <= 1.1e13
    assert zeta_bound(complex(-3.5, 2.0), 40) < 1e5

    def zeta_n(s, n):
        d = [sum(Fraction(n * 4**i * math.comb(n + i, 2 * i), n + i) for i in range(k + 1)) for k in range(n + 1)]
        total = sum((-1) ** k * float(1 - d[k] / d[n]) * cmath.exp(-s * math.log(k + 1)) for k in range(n))
        return total / (1 - cmath.exp((1 - s) * math.log(2)))

    def zeta_point(u, v, alpha, n=zeta_terms):
        z = zeta_n(complex(u, v), n)
        return [(1.0 - alpha) * u + alpha * z.real, (1.0 - alpha) * v + alpha * z.imag, 0.0]

    def zeta_wide_case(name, frame_idx):
        alpha = {0: 0.0, 5: 0.5, 9: 1.0}[frame_idx]
        st = copy.deepcopy(doc["initial"])
        st["panels"] = {"p1": {"panel": "zeta_wide"}}
        lines = (((-3.5, -3.25, -3.0), 2.0), ((-9.23, -9.115, -9.0), 0.0))
        items = [{"kind": "line", "points": [zeta_point(u, v, alpha, 40) for u in us]} for us, v in lines]
        return {
            "name": name,
            "source": "analytic",
            "state": st,
            "frame_index": frame_idx,
            "tolerance": 1e-3,
            "expected": {"panels": {"p1": {"frame": "s_plane", "layers": [{"kind": "morph", "alpha": alpha, "items": items}]}}},
        }

    def zeta_case(name, frame_idx, extra):
        alpha = {0: 0.0, 5: 0.5, 9: 1.0}[frame_idx]
        st = copy.deepcopy(doc["initial"])
        st["inputs"] = {"extra": extra}
        st["panels"] = {"p1": {"panel": "zeta"}}
        items = [{"kind": "line", "points": [zeta_point(0.5, v, alpha) for v in (13.0, 14.0, 15.0)]}]
        if extra:
            items.append({"kind": "line", "points": [zeta_point(u, 2.0, alpha) for u in (-1.0, 0.5, 2.0)]})
        items.append(
            {
                "kind": "region",
                "grid": [2, 2],
                "points": [zeta_point(u, v, alpha) for v in (1.0, 1.5, 2.0) for u in (-1.0, -0.5, 0.0)],
            }
        )
        return {
            "name": name,
            "source": "analytic",
            "state": st,
            "frame_index": frame_idx,
            "tolerance": 1e-10,
            "expected": {"panels": {"p1": {"frame": "s_plane", "layers": [{"kind": "morph", "alpha": alpha, "items": items}]}}},
        }

    def sc_clamp(r, ceil_max=4.0, soft=0.5):
        t = (ceil_max - r) / soft
        sp = t + math.log1p(math.exp(-t)) if t > 0.0 else math.log1p(math.exp(t))
        return max(0.0, ceil_max - soft * sp)

    def h_alpha(u, v, alpha, T):
        if alpha == 0.0:
            return [u, v, 0.0]
        w = complex(u, v) * (alpha * T)
        d = (1.0 - alpha) * T + alpha
        z = alpha + (cmath.exp(w) - 1.0) / (alpha * d)
        return [z.real, z.imag, 0.0]

    def eval_poly_c(coeffs, z):
        acc = 0j
        for c in reversed(coeffs):
            acc = acc * z + complex(c[0], c[1])
        return acc

    def analytic_case(name, inputs, frame_idx, z_num_fn, z_den_roots):
        st = copy.deepcopy(doc["initial"])
        st["inputs"] = dict(inputs)
        T = inputs.get("T", 1.0)
        poles = inputs.get("poles", [[-0.7, 0.0]])
        zeros = inputs.get("zeros", [])
        gain = inputs.get("gain", 1.0)
        scale_mode = inputs.get("scale", "linear")
        extra = inputs.get("extra", True)
        alpha = {0: 0.0, 5: 0.5, 9: 1.0}[frame_idx]
        grow = {0: 0.5, 5: 0.5 + 0.5 * (5.0 / 9.0), 9: 1.0}[frame_idx]

        m_items = [
            {
                "kind": "line",
                "points": [h_alpha(0.0, (-1.0 + t) * math.pi / T, alpha, T) for t in (0.0, 1.0, 2.0)],
            }
        ]
        if extra:
            m_items.append({"kind": "line", "points": [h_alpha(u, 0.0, alpha, T) for u in (-1.0, 0.0, 1.0)]})
        m_items.append(
            {
                "kind": "region",
                "grid": [2, 2],
                "points": [h_alpha(u, v, alpha, T) for v in (0.0, 0.5, 1.0) for u in (-1.0, -0.5, 0.0)],
            }
        )
        m_items.append({"kind": "line", "points": [h_alpha(1e-5, 0.0, alpha, T), h_alpha(2e-5, 1e-5, alpha, T)]})

        grid_h = [sc_clamp(math.log1p(float(v)) if scale_mode == "log" else float(v)) * 2.0 * grow for v in grid_arr.ravel()]
        xs = np.linspace(x_dom[0], x_dom[1], res[0])
        ys = np.linspace(y_dom[0], y_dom[1], res[1])
        s_heights = []
        for y in ys:
            for x in xs:
                s = complex(x, y)
                num = complex(gain)
                for z0 in zeros:
                    num *= s - complex(z0[0], z0[1])
                den = 1.0 + 0.0j
                for p0 in poles:
                    den *= s - complex(p0[0], p0[1])
                an, ad = abs(num), abs(den)
                mag = (0.0 if an < 1e-12 else 1e12) if ad < 1e-12 * max(1.0, an) else an / ad
                s_heights.append(sc_clamp(math.log1p(mag) if scale_mode == "log" else mag))

        z_num, z_den = z_num_fn(T)
        z_poles = [[r.real, r.imag] for r in z_den_roots(T)]
        z_heights = []
        for y in ys:
            for x in xs:
                z = complex(x, y)
                num = eval_poly_c(z_num, z)
                den = eval_poly_c(z_den, z)
                an, ad = abs(num), abs(den)
                mag = (0.0 if an < 1e-12 else 1e12) if ad < 1e-12 * max(1.0, an) else an / ad
                z_heights.append(sc_clamp(math.log1p(mag) if scale_mode == "log" else mag))

        sigma_max = max(p[0] for p in poles)
        return {
            "name": name,
            "source": "analytic",
            "state": st,
            "frame_index": frame_idx,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "p1": {
                        "frame": "s_plane",
                        "layers": [
                            {"kind": "morph", "alpha": alpha, "items": m_items},
                            {"kind": "surface", "source": "grid", "grid": [4, 3], "heights": grid_h},
                            {
                                "kind": "surface",
                                "source": "rational_s",
                                "sigma_max": sigma_max,
                                "converges": sigma_max < -1e-9,
                                "grid": res,
                                "heights": s_heights,
                            },
                            {
                                "kind": "surface",
                                "source": "rational_z",
                                "sigma_max": sigma_max,
                                "r_max": math.exp(sigma_max * T),
                                "converges": sigma_max < -1e-9,
                                "z_poles": z_poles,
                                "z_num": z_num,
                                "z_den": z_den,
                                "grid": res,
                                "heights": z_heights,
                            },
                        ],
                    }
                }
            },
        }

    cases = [
        analytic_case(
            "exp(-a t) morph alpha=0 and rational s/z",
            {"T": 1.5, "poles": [[-0.7, 0.0]], "zeros": [], "gain": 1.0, "extra": True},
            0,
            lambda T: ([[0.0, 0.0], [1.0, 0.0]], [[-math.exp(-0.7 * T), 0.0], [1.0, 0.0]]),
            lambda T: [complex(math.exp(-0.7 * T), 0.0)],
        ),
        analytic_case(
            "u(t) step morph alpha=0.5 extra hidden",
            {"T": 1.2, "poles": [[0.0, 0.0]], "zeros": [], "gain": 1.0, "extra": False},
            5,
            lambda _T: ([[0.0, 0.0], [1.0, 0.0]], [[-1.0, 0.0], [1.0, 0.0]]),
            lambda _T: [1.0 + 0j],
        ),
        analytic_case(
            "ramp t double pole morph alpha=1",
            {"T": 1.5, "poles": [[0.0, 0.0], [0.0, 0.0]], "zeros": [], "gain": 1.0},
            9,
            lambda T: ([[0.0, 0.0], [T, 0.0], [0.0, 0.0]], [[1.0, 0.0], [-2.0, 0.0], [1.0, 0.0]]),
            lambda _T: [1.0 + 0j, 1.0 + 0j],
        ),
        analytic_case(
            "quadratic t^2/2 triple pole log scale",
            {"T": 1.4, "poles": [[0.0, 0.0], [0.0, 0.0], [0.0, 0.0]], "zeros": [], "gain": 1.0, "scale": "log"},
            9,
            lambda T: (
                [[0.0, 0.0], [0.5 * T * T, 0.0], [0.5 * T * T, 0.0], [0.0, 0.0]],
                [[-1.0, 0.0], [3.0, 0.0], [-3.0, 0.0], [1.0, 0.0]],
            ),
            lambda _T: [1.0 + 0j, 1.0 + 0j, 1.0 + 0j],
        ),
        analytic_case(
            "cos(a t) marginal pair with zero at origin",
            {"T": 0.8, "poles": [[0.0, 1.2], [0.0, -1.2]], "zeros": [[0.0, 0.0]], "gain": 1.0},
            9,
            lambda T: (
                [[0.0, 0.0], [-math.cos(1.2 * T), 0.0], [1.0, 0.0]],
                [[1.0, 0.0], [-2.0 * math.cos(1.2 * T), 0.0], [1.0, 0.0]],
            ),
            lambda T: [cmath.exp(1.2j * T), cmath.exp(-1.2j * T)],
        ),
        analytic_case(
            "sin(a t) marginal pair",
            {"T": 0.8, "poles": [[0.0, 1.2], [0.0, -1.2]], "zeros": [], "gain": 1.2},
            9,
            lambda T: (
                [[0.0, 0.0], [math.sin(1.2 * T), 0.0], [0.0, 0.0]],
                [[1.0, 0.0], [-2.0 * math.cos(1.2 * T), 0.0], [1.0, 0.0]],
            ),
            lambda T: [cmath.exp(1.2j * T), cmath.exp(-1.2j * T)],
        ),
        analytic_case(
            "e^(-a t) sin(b t) damped pair",
            {"T": 0.9, "poles": [[-0.4, 1.1], [-0.4, -1.1]], "zeros": [], "gain": 1.1},
            9,
            lambda T: (
                [[0.0, 0.0], [math.exp(-0.4 * T) * math.sin(1.1 * T), 0.0], [0.0, 0.0]],
                [[math.exp(-0.8 * T), 0.0], [-2.0 * math.exp(-0.4 * T) * math.cos(1.1 * T), 0.0], [1.0, 0.0]],
            ),
            lambda T: [cmath.exp((-0.4 + 1.1j) * T), cmath.exp((-0.4 - 1.1j) * T)],
        ),
        analytic_case(
            "e^(-a t) cos(b t) damped pair with real zero",
            {"T": 0.9, "poles": [[-0.4, 1.1], [-0.4, -1.1]], "zeros": [[-0.4, 0.0]], "gain": 1.0},
            9,
            lambda T: (
                [[0.0, 0.0], [-math.exp(-0.4 * T) * math.cos(1.1 * T), 0.0], [1.0, 0.0]],
                [[math.exp(-0.8 * T), 0.0], [-2.0 * math.exp(-0.4 * T) * math.cos(1.1 * T), 0.0], [1.0, 0.0]],
            ),
            lambda T: [cmath.exp((-0.4 + 1.1j) * T), cmath.exp((-0.4 - 1.1j) * T)],
        ),
        analytic_case(
            "unpaired complex pole",
            {"T": 0.75, "poles": [[-0.5, 1.2]], "zeros": [], "gain": 1.0},
            9,
            lambda T: (
                [[0.0, 0.0], [1.0, 0.0]],
                [[-cmath.exp((-0.5 + 1.2j) * T).real, -cmath.exp((-0.5 + 1.2j) * T).imag], [1.0, 0.0]],
            ),
            lambda T: [cmath.exp((-0.5 + 1.2j) * T)],
        ),
        analytic_case(
            "biproper single pole and single zero",
            {"T": 1.0, "poles": [[-0.8, 0.0]], "zeros": [[-0.2, 0.0]], "gain": 2.0},
            9,
            lambda T: (
                [[-2.0 * math.exp(-0.8 * T), 0.0], [0.8, 0.0]],
                [[-math.exp(-0.8 * T), 0.0], [1.0, 0.0]],
            ),
            lambda T: [complex(math.exp(-0.8 * T), 0.0)],
        ),
        analytic_case(
            "unstable pole converges=false",
            {"T": 1.0, "poles": [[0.3, 0.0]], "zeros": [], "gain": 1.0},
            9,
            lambda T: ([[0.0, 0.0], [1.0, 0.0]], [[-math.exp(0.3 * T), 0.0], [1.0, 0.0]]),
            lambda T: [complex(math.exp(0.3 * T), 0.0)],
        ),
    ]

    cases += [
        zeta_case("zeta morph alpha=0 is the plane", 0, True),
        zeta_case("zeta morph alpha=0.5 extra hidden", 5, False),
        zeta_case("zeta morph alpha=1 is the truncated zeta function", 9, True),
        zeta_wide_case("zeta morph of 40 terms at the left edge of the example and where M is 1e11, alpha=1", 9),
        zeta_wide_case("zeta morph of 40 terms at the left edge of the example and where M is 1e11, alpha=0.5", 5),
    ]

    def with_surface(source, change):
        layers = copy.deepcopy(doc["panels"]["main"]["layers"])
        change(next(layer for layer in layers if layer["kind"] == "surface" and layer["source"]["kind"] == source))
        return {"panels": {"main": {"layers": layers}}}

    def zeta_rejections():
        layer = doc["panels"]["zeta"]["layers"][0]
        shown = {**doc["initial"], "panels": {"p1": {"panel": "zeta"}}}

        def reject(name, state=shown, **change):
            patched = {key: value for key, value in {**layer, **change}.items() if value is not None}
            return {"name": name, "rule": "morph", "state": state, "scene": {"panels": {"zeta": {"layers": [patched]}}}}

        def line(start, end, **extra):
            return {"kind": "line", "from": start, "to": end, "samples": 3, **extra}

        zero_over_zero = [1.0, 2.0 * math.pi / math.log(2.0)]
        near = [1.0 + 5e-5, zero_over_zero[1]]
        hidden = {**shown, "inputs": {"extra": False}}
        yield reject("morph: a sample of a zeta morph at the pole s = 1", items=[line([0.0, 0.0], [2.0, 0.0])])
        yield reject("morph: a sample of a zeta morph at s = 1 + 2 pi j / ln 2", items=[line(zero_over_zero, [2.0, zero_over_zero[1]])])
        yield reject("morph: a sample of a zeta morph within 1e-4 of 1 - 2^(1 - s) = 0", items=[line(near, [2.0, near[1]])])
        yield reject(
            "morph: a hidden item of a zeta morph at the pole s = 1",
            state=hidden,
            items=[line([0.0, 0.0], [2.0, 0.0], visible={"input": "extra"})],
        )
        yield reject(
            "morph: a sample of a zeta morph where M overflows, s = -800 and 400 terms",
            terms=400,
            items=[line([-800.0, 0.0], [-799.0, 0.0])],
        )
        yield reject(
            "morph: a sample of a zeta morph whose denominator overflows, s = -2000",
            terms=400,
            items=[line([-2000.0, 0.0], [-1999.0, 0.0])],
        )
        yield reject(
            "morph: a sample of a zeta morph whose sum is not finite, s = 0.5 + 4e307 j and 400 terms",
            terms=400,
            items=[line([0.5, 4e307], [0.6, 4e307])],
        )
        yield reject(
            "morph: a sample of a zeta morph where M is above 1e12, s = -100 + 3j and 400 terms",
            terms=400,
            items=[line([-100.0, 3.0], [-99.0, 3.0])],
        )
        yield reject(
            "morph: a sample of a zeta morph where M is above 1e12, s = -21.08 and 400 terms",
            terms=400,
            items=[line([-21.08, 0.0], [0.5, 0.0])],
        )
        yield reject(
            "morph: a sample of a zeta morph where M is 1e13, s = -10.97 and 40 terms", terms=40, items=[line([-10.97, 0.0], [-10.9, 0.0])]
        )
        yield reject(
            "morph: a hidden item of a zeta morph where M overflows",
            state=hidden,
            items=[line([-800.0, 0.0], [-799.0, 0.0], visible={"input": "extra"})],
        )
        yield reject("morph: a zeta morph with terms 0", terms=0)
        yield reject("morph: a zeta morph with terms 401, one past the greatest", terms=401)
        yield reject("morph: a zeta morph with terms 2.5", terms=2.5)
        yield reject("morph: a zeta morph without terms", terms=None)
        yield reject("morph: a zeta morph with a period", period=1.0)
        yield reject("morph: a zeta morph with a Nyquist coordinate", items=[line([0.0, {"nyquist": 1}], [1.0, 2.0])])
        yield reject("morph: a conformal_exp morph with terms and a period", map="conformal_exp", alpha=0.0, period=1.0)

    rejections = [
        {
            "name": "number-input: min not less than max",
            "rule": "number-input",
            "scene": {"inputs": {"T": {"kind": "number", "min": 2.0, "max": 1.0, "default": 1.0}}},
        },
        {
            "name": "number-input: a default above the maximum",
            "rule": "number-input",
            "scene": {"inputs": {"T": {"default": 3.0}}},
        },
        {
            "name": "keyframes: a morph alpha with a keyframe above 1, read before this keyframe",
            "rule": "keyframes",
            "scene": {
                "panels": {
                    "main": {
                        "layers": [
                            {**doc["panels"]["main"]["layers"][0], "alpha": {"keyframes": [[0.0, 0.0], [5.0, 2.0]]}},
                            *doc["panels"]["main"]["layers"][1:],
                        ]
                    },
                }
            },
        },
        {
            "name": "points-2d: empty poles list violates min_points",
            "rule": "input",
            "state": {**doc["initial"], "inputs": {"poles": []}},
        },
        {
            "name": "input: seven points for an input of kind points_2d without max_points, which is 6 by default",
            "rule": "input",
            "scene": {"inputs": {"poles": {"max_points": None}}},
            "state": {**doc["initial"], "inputs": {"poles": [[-0.1 * k, 0.0] for k in range(1, 8)]}},
        },
        {
            "name": "morph: unknown map kind",
            "rule": "morph",
            "scene": {
                "panels": {
                    "main": {
                        **doc["panels"]["main"],
                        "layers": [{"kind": "morph", "map": "linear", "alpha": 0.0, "period": 1.0, "items": []}],
                    }
                }
            },
        },
        *zeta_rejections(),
        {
            "name": "surface: improper transfer function (more zeros than poles)",
            "rule": "surface",
            "state": {**doc["initial"], "inputs": {"poles": [[-1.0, 0.0]], "zeros": [[-0.5, 0.0], [-0.2, 0.0]]}},
        },
        {
            "name": "surface: rational_z missing required period",
            "rule": "surface",
            "scene": {
                "panels": {
                    "main": {
                        **doc["panels"]["main"],
                        "layers": [
                            {
                                "kind": "surface",
                                "source": {"kind": "rational_z", "poles": {"input": "poles"}, "x": [-2, 2], "y": [-2, 2]},
                            }
                        ],
                    }
                }
            },
        },
        {
            "name": "surface: a rational surface over a domain whose x interval is empty",
            "rule": "surface",
            "scene": with_surface("rational_s", lambda layer: layer["source"].update(x=[1.0, 1.0])),
        },
        {
            "name": "surface: a rational surface with a resolution below 2",
            "rule": "surface",
            "scene": with_surface("rational_s", lambda layer: layer["source"].update(resolution=[1, 8])),
        },
        {
            "name": "surface: a clamp whose softness is not positive",
            "rule": "surface",
            "scene": with_surface("rational_s", lambda layer: layer.update(clamp={"max": 5.0, "softness": 0.0})),
        },
        {
            "name": "surface: a height_scale that is not positive",
            "rule": "surface",
            "scene": with_surface("rational_z", lambda layer: layer.update(height_scale=0.0)),
        },
    ]

    out = OUT / "complex-domains"
    out.mkdir(exist_ok=True)
    (out / "scene.tys").write_text(json.dumps(doc, indent=1) + "\n")
    (out / "data.tyd").write_bytes(data)
    write_cases(out / "cases.json", cases)
    (out / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"complex-domains: {len(cases)} analytic cases, {len(rejections)} rejections")


def parameter_panel():
    w = ContainerWriter(generator=f"pytycho {pytycho.__version__}, spec/conformance/generate.py")
    parameters = {
        "fam-a": {"period": [1.0, 2.0, 4.0, 8.0], "ecc": [0.125, 0.25, 0.375, 0.5], "energy": [-1.5, -0.5, 0.5, 1.5]},
        "fam-b": {"period": [3.0, 5.0, 7.0], "ecc": [0.1875, 0.3125, 0.4375], "energy": [-2.0, -1.0, 0.5]},
        "lone": {"period": [1.0, 2.0]},
    }
    tags = {"fam-a": {"family": "a", "kind": "family"}, "fam-b": {"family": "b", "kind": "family"}, "lone": {"kind": "lone"}}
    sets = {}
    for sid, values in parameters.items():
        n = len(values["period"])
        w.add_array(f"{sid}/offsets", 2 * np.arange(n + 1), dtype="uint32")
        w.add_array(f"{sid}/positions", np.array([[float(i), float(j)] for i in range(n) for j in range(2)]))
        for name, column in values.items():
            w.add_array(f"{sid}/{name}", np.array(column))
        sets[sid] = {
            "frame": "F",
            "tags": tags[sid],
            "trajectories": n,
            "offsets": f"{sid}/offsets",
            "positions": f"{sid}/positions",
            "parameters": {name: {"array": f"{sid}/{name}"} for name in values},
        }
    curves = {"x": [0.0, 2.0, 6.0, 10.0], "lower": [0.0, 0.125, 0.25, 0.5], "upper": [1.0, 0.75, 0.5, 0.5]}
    for name, column in curves.items():
        w.add_array(f"curve/{name}", np.array(column))
    chosen = {"tags": {"family": {"input": "family"}}}
    doc = {
        "format": "tycho-scene",
        "version": "0.6",
        "requires": ["panels.parameters"],
        "generator": w.generator,
        "frames": {"F": {}},
        "trajectory_sets": sets,
        "inputs": {
            "e": {"kind": "parameter", "parameter": "ecc", "default": 0.3125},
            "k": {"kind": "parameter", "parameter": "@index", "default": 1},
            "family": {"kind": "choice", "values": ["a", "b"], "default": "a"},
            "xaxis": {"kind": "choice", "values": ["period", "energy", "@index"], "default": "period"},
            "yaxis": {"kind": "choice", "values": ["ecc", "energy"], "default": "ecc", "scope": "per_panel"},
        },
        "clock": {"mode": "fraction", "channels": ["@index"], "frame_count": 4},
        "panels": {
            "orbits": {
                "frame": "F",
                "reference": {"sets": chosen, "member": {"input": "e"}},
                "layers": [{"kind": "trajectories", "sets": chosen, "members": "all"}],
            },
            "chart": {
                "kind": "parameters",
                "label": "Family",
                "x": "period",
                "y": "ecc",
                "log": ["period"],
                "layers": [
                    {"sets": chosen, "input": "e", "color": {"parameter": "ecc", "colormap": "viridis"}},
                    {"sets": {"set": "fam-b"}, "color": "#aa3300", "line": False},
                ],
            },
            "axes": {
                "kind": "parameters",
                "x": {"input": "xaxis"},
                "y": {"input": "yaxis"},
                "log": ["period", "ecc"],
                "layers": [
                    {"sets": {"tags": {"kind": "family"}}, "input": "e"},
                    {"sets": {"tags": {"kind": "none"}}},
                    {"sets": {"set": "fam-a"}, "input": "k"},
                ],
            },
            "section": {
                "kind": "parameters",
                "x": "period",
                "y": "ecc",
                "range": {"x": [0.5, 9.0], "y": [0.0, 1.0]},
                "forbidden_region": {name: f"curve/{name}" for name in curves},
                "layers": [
                    {"sets": {"set": "fam-b"}, "color": "#888888", "line": False},
                    {
                        "sets": {"set": "fam-a"},
                        "color": {"parameter": "energy", "colormap": "plasma", "range": [-1.5, 1.5]},
                        "line": False,
                        "marker": {"shape": "dot"},
                        "colorbar": True,
                    },
                    {"sets": {"set": "fam-a"}, "line": False, "marker": {"shape": "ring"}},
                ],
            },
        },
    }

    def leaf(pid):
        return {"kind": "panel", "id": pid}

    def row(a, b):
        return {"kind": "split", "dir": "row", "ratio": 0.5, "a": a, "b": b}

    def state(panels, layout, inputs=None):
        return {"inputs": inputs or {}, "clock": {"channel": "@index"}, "panels": panels, "layout": layout}

    doc["initial"] = state({"orbits": {"panel": "orbits"}, "chart": {"panel": "chart"}}, row(leaf("orbits"), leaf("chart")))

    def column(sid, name):
        return [float(i) for i in range(len(parameters[sid]["period"]))] if name == "@index" else parameters[sid][name]

    def plotted(sid, x, y, current):
        return {"set": sid, "x": column(sid, x), "y": column(sid, y), "current": current}

    def chart(sid, current):
        return {
            "kind": "parameters",
            "x": {"parameter": "period", "log": True},
            "y": {"parameter": "ecc", "log": False},
            "layers": [{"sets": [plotted(sid, "period", "ecc", current)]}, {"sets": [plotted("fam-b", "period", "ecc", None)]}],
        }

    def axes(x, y, current_k, log_x=False, log_y=False):
        return {
            "kind": "parameters",
            "x": {"parameter": x, "log": log_x},
            "y": {"parameter": y, "log": log_y},
            "layers": [
                {"sets": [plotted("fam-a", x, y, 1), plotted("fam-b", x, y, 1)]},
                {"sets": []},
                {"sets": [plotted("fam-a", x, y, current_k)]},
            ],
        }

    def case(name, st, expected):
        return {"name": name, "source": "analytic", "state": st, "frame_index": 0, "tolerance": TOL, "expected": {"panels": expected}}

    shown = {"orbits": {"panel": "orbits"}, "chart": {"panel": "chart"}}
    both = row(leaf("orbits"), leaf("chart"))
    cases = [
        case(
            "parameter-panel: the members of the set that a choice picks, and the lower member of a tie as the current member",
            doc["initial"],
            {"chart": chart("fam-a", 1)},
        ),
        case(
            "parameter-panel: another value of the choice and of the input of the layer",
            state(shown, both, {"family": "b", "e": 0.4}),
            {"chart": chart("fam-b", 2)},
        ),
        case(
            "parameter-panel: a value of the input beyond the last member",
            state(shown, both, {"e": 100.0}),
            {"chart": chart("fam-a", 3)},
        ),
        case(
            "parameter-panel: axes by a shared and a per-panel choice, a query that matches two sets, a query without a match, and @index",
            state(
                {"p1": {"panel": "axes", "inputs": {"yaxis": "energy"}}, "p2": {"panel": "axes"}},
                row(leaf("p1"), leaf("p2")),
                {"xaxis": "@index"},
            ),
            {"p1": axes("@index", "energy", 1), "p2": axes("@index", "ecc", 1, log_y=True)},
        ),
        case(
            "parameter-panel: two logarithmic axes, and an input over @index between two members",
            state({"axes": {"panel": "axes"}}, leaf("axes"), {"k": 2.6}),
            {"axes": axes("period", "ecc", 3, log_x=True, log_y=True)},
        ),
        case(
            "parameter-panel: axes with a range of the scene, and a forbidden region between a lower and an upper curve",
            state({"section": {"panel": "section"}}, leaf("section")),
            {
                "section": {
                    "kind": "parameters",
                    "x": {"parameter": "period", "log": False, "range": [0.5, 9.0]},
                    "y": {"parameter": "ecc", "log": False, "range": [0.0, 1.0]},
                    "forbidden_region": curves,
                    "layers": [{"sets": [plotted(sid, "period", "ecc", None)]} for sid in ("fam-b", "fam-a", "fam-a")],
                }
            },
        ),
    ]

    def with_chart(patch):
        return {"panels": {"chart": patch}}

    def with_section(patch):
        return {"panels": {"section": patch}}

    section = state({"section": {"panel": "section"}}, leaf("section"))

    rejections = [
        {
            "name": "parameter-panel: a matched set lacks the parameter of an axis",
            "rule": "parameter-panel",
            "scene": with_chart({"layers": [{"sets": {"set": "lone"}}]}),
        },
        {
            "name": "parameter-panel: a matched set lacks the parameter of the input of a layer",
            "rule": "parameter-panel",
            "scene": with_chart({"y": "period", "layers": [{"sets": {"set": "lone"}, "input": "e"}]}),
        },
        {
            "name": "parameter-panel: a parameter with a logarithmic axis has a value that is not positive",
            "rule": "parameter-panel",
            "scene": with_chart({"x": "energy", "log": ["energy"]}),
        },
        {
            "name": "parameter-panel: a parameter with a logarithmic axis is not positive for the axis that a state chooses",
            "rule": "parameter-panel",
            "scene": {"panels": {"axes": {"log": ["energy"]}}},
            "state": state({"axes": {"panel": "axes", "inputs": {"yaxis": "energy"}}}, leaf("axes")),
        },
        {
            "name": "parameter-panel: the input of a layer is not of kind parameter",
            "rule": "parameter-panel",
            "scene": with_chart({"layers": [{"sets": chosen, "input": "family"}]}),
        },
        {
            "name": "parameter-panel: the input of a layer is not shared",
            "rule": "parameter-panel",
            "scene": {"inputs": {"e": {"scope": "per_panel"}}},
        },
        {
            "name": "parameter-panel: an axis refers to an input that is not of kind choice",
            "rule": "parameter-panel",
            "scene": with_chart({"x": {"input": "e"}}),
        },
        {
            "name": "parameter-panel: a parameter panel lacks an axis",
            "rule": "parameter-panel",
            "scene": with_chart({"y": None}),
        },
        {
            "name": "parameter-panel: the range of an axis does not increase",
            "rule": "parameter-panel",
            "scene": with_section({"range": {"x": [9.0, 0.5]}}),
        },
        {
            "name": "parameter-panel: the range of a logarithmic axis starts at zero",
            "rule": "parameter-panel",
            "scene": with_section({"range": {"y": [0.0, 1.0]}, "log": ["ecc"]}),
        },
        {
            "name": "parameter-panel: an axis with a range is given by a choice",
            "rule": "parameter-panel",
            "scene": {"panels": {"axes": {"range": {"x": [1.0, 2.0]}}}},
        },
        {
            "name": "parameter-panel: an axis of a panel with a forbidden region is given by a choice",
            "rule": "parameter-panel",
            "scene": {"panels": {"axes": {"forbidden_region": {name: f"curve/{name}" for name in curves}}}},
        },
        {
            "name": "parameter-panel: a forbidden region lacks its upper curve",
            "rule": "parameter-panel",
            "scene": with_section({"forbidden_region": {"upper": None}}),
        },
        {
            "name": "parameter-panel: the curves of a forbidden region differ in length",
            "rule": "parameter-panel",
            "scene": with_section({"forbidden_region": {"upper": "fam-b/ecc"}}),
            "state": section,
        },
        {
            "name": "parameter-panel: the lower curve of a forbidden region is above the upper one",
            "rule": "parameter-panel",
            "scene": with_section({"forbidden_region": {"lower": "curve/upper", "upper": "curve/lower"}}),
            "state": section,
        },
        {
            "name": "parameter-panel: the places at which a forbidden region is given do not increase",
            "rule": "parameter-panel",
            "scene": with_section({"forbidden_region": {"x": "curve/upper"}}),
            "state": section,
        },
        {
            "name": "parameter-panel: the marker of a layer has a shape other than a ring or a dot",
            "rule": "parameter-panel",
            "scene": with_chart({"layers": [{"sets": chosen, "marker": {"shape": "star"}}]}),
        },
        {
            "name": "parameter-panel: a layer of a fixed color has a colorbar",
            "rule": "parameter-panel",
            "scene": with_chart({"layers": [{"sets": chosen, "color": "#aa3300", "colorbar": True}]}),
        },
        {
            "name": "state: a camera of a shown parameter panel, which leaves the camera switch out",
            "rule": "state",
            "state": state({"chart": {"panel": "chart", "camera": "xy"}}, leaf("chart")),
        },
        {
            "name": "version: a declared panel of an unknown kind",
            "rule": "version",
            "scene": with_chart({"kind": "plot"}),
        },
        {
            "name": "inset-box: an inset box layer names a parameter panel",
            "rule": "inset-box",
            "scene": {"panels": {"orbits": {"layers": [{"kind": "inset_box", "panel": "chart"}]}}},
        },
    ]
    out = OUT / "parameter-panel"
    out.mkdir(exist_ok=True)
    (out / "scene.tys").write_text(json.dumps(doc, indent=1) + "\n")
    w.write(out / "data.tyd")
    write_cases(out / "cases.json", cases)
    (out / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"parameter-panel: {len(cases)} cases, {len(rejections)} rejections")


def _png(rgba):
    import struct
    import zlib

    h, w = len(rgba), len(rgba[0])
    raw = b"".join(b"\x00" + bytes(c for px in row for c in px) for row in rgba)

    def chunk(kind, body):
        return struct.pack(">I", len(body)) + kind + body + struct.pack(">I", zlib.crc32(kind + body))

    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 6, 0, 0, 0))
        + chunk(b"IDAT", zlib.compress(raw))
        + chunk(b"IEND", b"")
    )


def true_size():
    pts = np.array([[1.0, 0.0], [0.0, 1.0], [-1.0, 0.0], [0.0, -1.0], [1.0, 0.0]])
    a = np.array([0.0, 0.5, 1.0, 1.5, 2.5])
    d, k, tilt, r, r2 = 0.5, 2.0, 0.25, 0.1, 0.05
    w = ContainerWriter(generator=f"pytycho {pytycho.__version__}, spec/conformance/generate.py")
    w.add_array("loop/offsets", np.array([0, 5]), dtype="uint32")
    w.add_array("loop/positions", pts, dtype="float32")
    w.add_array("loop/a", a, dtype="float32")
    w.add_array("b1/texture", np.frombuffer(_png([[(40, 90, 200, 255), (200, 160, 90, 255)]]), dtype=np.uint8), dtype="uint8")
    w.add_array("b1/rings", np.frombuffer(_png([[(220, 210, 180, 200), (220, 210, 180, 60)]]), dtype=np.uint8), dtype="uint8")
    w.add_array("loop/not-bytes", np.zeros(4), dtype="float32")
    doc = {
        "format": "tycho-scene",
        "version": "0.6",
        "requires": ["bodies.radius"],
        "generator": w.generator,
        "frames": {
            "rot": {"label": "rotating"},
            "inertial": {"parent": "rot", "rotation": {"axis": "z", "angle": {"channel": "a"}}},
            "scaled": {
                "parent": "rot",
                "origin": [{"attr": "d"}, 0.0, 0.0],
                "rotation": {"axis": "x", "angle": tilt},
                "scale": {"attr": "k"},
            },
            "turned": {"parent": "rot", "origin": [{"attr": "d"}, 0.0, 0.0], "rotation": {"axis": "z", "angle": np.pi}},
        },
        "bodies": {
            "b1": {
                "frame": "turned",
                "position": [0.0, 0.0, 0.0],
                "radius": r,
                "texture": "b1/texture",
                "rings": {"inner": 1.5 * r, "outer": 2.5 * r, "texture": "b1/rings"},
                "portrait": {"longitude": 0.5, "latitude": 0.2},
            },
            "b2": {"frame": "rot", "position": [-0.3, 0.0, 0.0], "radius": r2},
            "b3": {"frame": "rot", "position": [0.0, 0.4, 0.0]},
        },
        "trajectory_sets": {
            "loop": {
                "frame": "rot",
                "trajectories": 1,
                "offsets": "loop/offsets",
                "positions": "loop/positions",
                "channels": {"a": {"array": "loop/a", "interp": "linear"}},
                "attrs": {"d": d, "k": k},
                "periodic": True,
            }
        },
        "inputs": {"frame": {"kind": "choice", "values": ["rot", "inertial", "scaled"], "default": "rot", "scope": "per_panel"}},
        "clock": {"mode": "fraction", "channels": ["@index", "a"], "frame_count": 8},
        "panels": {
            "v": {
                "frame": {"input": "frame"},
                "camera": {"kind": "3d"},
                "reference": {"sets": {"set": "loop"}, "member": {"index": 0}},
                "layers": [
                    {"kind": "body", "body": "b1", "true_size": True},
                    {"kind": "body", "body": "b2", "true_size": True, "trail": {"fraction": 0.5}},
                    {"kind": "body", "body": "b1"},
                    {"kind": "body", "body": "b3", "true_size": False},
                ],
            }
        },
        "initial": {
            "inputs": {},
            "clock": {"channel": "@index"},
            "panels": {"p1": {"panel": "v"}},
            "layout": {"kind": "panel", "id": "p1"},
        },
    }

    def state(frame, channel="@index"):
        return {
            "inputs": {},
            "clock": {"channel": channel},
            "panels": {"p1": {"panel": "v", "inputs": {"frame": frame}}},
            "layout": {"kind": "panel", "id": "p1"},
        }

    def V(x):
        return [float(c) for c in x]

    b1, b3 = np.array([d, 0.0, 0.0]), np.array([0.0, 0.4, 0.0])
    turned = np.diag([-1.0, -1.0, 1.0])
    maps = {
        "rot": [(np.eye(3), np.zeros(3))] * 2,
        "inertial": [(rz(a[i]), np.zeros(3)) for i in (0, 1)],
        "scaled": [(k * rx(tilt), -k * rx(tilt) @ b1)] * 2,
    }
    cases = []
    for frame in ("rot", "inertial", "scaled"):
        (M0, c0), (M1, c1) = maps[frame]
        M = 0.5 * M0 + 0.5 * M1

        def to(p, M0=M0, c0=c0, M1=M1, c1=c1):
            return 0.5 * (M0 @ p + c0) + 0.5 * (M1 @ p + c1)

        at1 = to(b1)
        cases.append(
            {
                "name": f"true size, {frame}, the axes of a body in a frame turned by pi",
                "source": "analytic",
                "state": state(frame),
                "frame_index": 1,
                "tolerance": TOL,
                "expected": {
                    "panels": {
                        "p1": {
                            "frame": frame,
                            "layers": [
                                {"kind": "body", "body": "b1", "position": V(at1), "axes": [V(r * M @ turned[:, j]) for j in range(3)]},
                                None,
                                {"kind": "body", "body": "b1", "position": V(at1)},
                                {"kind": "body", "body": "b3", "position": V(to(b3))},
                            ],
                        }
                    }
                },
            }
        )
    for frame in ("rot", "inertial", "scaled"):
        for channel in ("@index", "a"):
            for i in range(-1, 9):
                s = state(frame, channel)
                cases.append(
                    {
                        "name": f"{frame}, {channel}, frame {i}",
                        "source": "reference",
                        "state": s,
                        "frame_index": i,
                        "tolerance": TOL,
                        "expected": RECORDED,
                    }
                )

    def body(patch):
        return {"bodies": {"b1": patch}}

    rejections = [
        {"name": "body-radius: a radius that is not positive", "rule": "body-radius", "scene": body({"radius": 0})},
        {
            "name": "body-radius: a texture on a body without a radius",
            "rule": "body-radius",
            "scene": {"bodies": {"b3": {"texture": "b1/texture"}}},
        },
        {
            "name": "body-radius: a portrait on a body without a radius",
            "rule": "body-radius",
            "scene": {"bodies": {"b3": {"portrait": {"longitude": 1.0}}}},
        },
        {
            "name": "body-radius: rings whose inner radius is not smaller than the outer radius",
            "rule": "body-radius",
            "scene": body({"rings": {"inner": 0.3, "outer": 0.3}}),
        },
        {
            "name": "body-radius: rings whose inner radius is not positive",
            "rule": "body-radius",
            "scene": body({"rings": {"inner": 0}}),
        },
        {
            "name": "body-radius: a texture that is not in the data container",
            "rule": "body-radius",
            "scene": body({"texture": "b1/missing"}),
        },
        {
            "name": "body-radius: a texture that is not an array of uint8 bytes",
            "rule": "body-radius",
            "scene": body({"texture": "loop/not-bytes"}),
        },
        {
            "name": "body-radius: a texture of the rings that is not an array of uint8 bytes",
            "rule": "body-radius",
            "scene": body({"rings": {"texture": "loop/not-bytes"}}),
        },
        {
            "name": "true-size: a true_size layer whose body does not have a radius",
            "rule": "true-size",
            "scene": {"panels": {"v": {"layers": [{"kind": "body", "body": "b3", "true_size": True}]}}},
        },
        {
            "name": "true-size: a true_size that is not a boolean",
            "rule": "true-size",
            "scene": {"panels": {"v": {"layers": [{"kind": "body", "body": "b1", "true_size": 1}]}}},
        },
    ]
    write("true-size", doc, w, cases)
    (OUT / "true-size" / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"true-size: {len(rejections)} rejections")


def unit_circle(t):
    return np.round(np.stack([np.cos(2 * np.pi * t), np.sin(2 * np.pi * t), 0 * t], axis=1), 12) + 0.0


def body_trajectory():
    P, M, R, GAMMA = 0.25, 1.0, 0.01, 0.15
    t_p = np.linspace(0.0, 1.0, 9)
    t_m = np.linspace(0.0, 1.0, 17)
    t_c = np.array([0.25, 0.5, 0.75])
    planet = unit_circle(t_p / M)
    moon = np.tile([R, 0.0, 0.0], (len(t_m), 1))
    theta = -2 * np.pi * t_m / P
    craft = np.array([[0.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 2.0, 0.0]])

    def tau(t):
        return 4 * t - 1

    w = ContainerWriter(generator=f"pytycho {pytycho.__version__}, spec/conformance/generate.py")
    sets = {}
    for name, pos, channels, frame in (
        ("planets", planet, {"t": t_p, "tau": tau(t_p)}, "ecl"),
        ("moons", moon, {"t": t_m, "tau": tau(t_m), "theta": theta}, "moon_mean"),
        ("craft", craft, {"t": t_c, "tau": tau(t_c)}, "ecl"),
    ):
        w.add_array(f"{name}/offsets", np.array([0, len(pos)]), dtype="uint32")
        w.add_array(f"{name}/positions", pos, dtype="float64")
        for c, v in channels.items():
            w.add_array(f"{name}/{c}", v, dtype="float64")
        sets[name] = {
            "frame": frame,
            "trajectories": 1,
            "offsets": f"{name}/offsets",
            "positions": f"{name}/positions",
            "channels": {c: {"array": f"{name}/{c}", "interp": "linear"} for c in channels},
            "periodic": False,
        }
    doc = {
        "format": "tycho-scene",
        "version": "0.6",
        "requires": ["layers.label", "bodies.trajectory"],
        "generator": w.generator,
        "frames": {
            "ecl": {},
            "planet_c": {"parent": "ecl", "origin": {"body": "planet"}},
            "moon_mean": {"parent": "planet_c", "rotation": {"axis": "z", "angle": {"channel": "theta"}}},
            "moon_l1": {"parent": "moon_mean", "scale": 1 / (1 - GAMMA)},
            "moon_l4": {"parent": "moon_mean", "rotation": {"axis": "z", "angle": -np.pi / 3}},
        },
        "bodies": {
            "sun": {"frame": "ecl", "position": [0.0, 0.0, 0.0]},
            "planet": {"trajectory": {"set": "planets", "member": 0}},
            "moon": {"trajectory": {"set": "moons", "member": 0}},
            "l1": {"trajectory": {"set": "moons", "member": 0}, "frame": "moon_l1"},
            "l4": {"trajectory": {"set": "moons", "member": 0}, "frame": "moon_l4"},
            "probe": {"trajectory": {"set": "craft", "member": 0}, "before": "hidden", "after": "hidden"},
            "beacon": {"trajectory": {"set": "craft", "member": 0}},
        },
        "trajectory_sets": sets,
        "clock": {"mode": "epoch", "channels": ["t", "tau"], "frame_count": 32, "range": [0.0, 1.0]},
        "panels": {
            "ecl": {
                "frame": "ecl",
                "camera": {"kind": "3d"},
                "reference": {"sets": {"set": "planets"}, "member": {"index": 0}},
                "layers": [
                    {"kind": "body", "body": "planet"},
                    {"kind": "body", "body": "moon"},
                    {"kind": "body", "body": "probe"},
                ],
            },
            "planet": {
                "frame": "planet_c",
                "camera": {"kind": "3d"},
                "reference": {"sets": {"set": "planets"}, "member": {"index": 0}},
                "layers": [
                    {"kind": "body", "body": "moon", "trail": {"fraction": 0.125}},
                    {"kind": "body", "body": "l1"},
                    {"kind": "body", "body": "l4"},
                    {"kind": "body", "body": "sun"},
                ],
            },
            "late": {
                "frame": "planet_c",
                "camera": {"kind": "3d"},
                "reference": {"sets": {"set": "craft"}, "member": {"index": 0}},
                "layers": [
                    {"kind": "body", "body": "sun", "trail": {"fraction": 0.5}},
                    {"kind": "label", "text": "Sun", "at": {"point": [0.0, 0.0, 0.0], "frame": "ecl"}},
                ],
            },
            "clamp": {
                "frame": "ecl",
                "camera": {"kind": "3d"},
                "reference": {"sets": {"set": "craft"}, "member": {"index": 0}},
                "layers": [
                    {"kind": "body", "body": "beacon"},
                    {"kind": "body", "body": "probe"},
                ],
            },
        },
        "initial": {
            "inputs": {},
            "clock": {"channel": "t"},
            "panels": {"a": {"panel": "ecl"}, "b": {"panel": "planet"}},
            "layout": {
                "kind": "split",
                "dir": "row",
                "ratio": 0.5,
                "a": {"kind": "panel", "id": "a"},
                "b": {"kind": "panel", "id": "b"},
            },
        },
    }

    def V(x):
        return [float(c) for c in x]

    def lerp(ts, xs, t):
        return np.array([np.interp(t, ts, xs[:, j]) for j in range(3)])

    def moon_c(t):
        return rz(2 * np.pi * t / P) @ np.array([R, 0.0, 0.0])

    def craft_at(t):
        return None if not t_c[0] <= t <= t_c[-1] else V(lerp(t_c, craft, t))

    def shown_pair(channel, t, first=0.0):
        tail = max(0.0, t - 0.125, first)
        trail = [V(moon_c(tail + (t - tail) * j / 64)) for j in range(65)]
        state = {**doc["initial"], "clock": {"channel": channel}}
        return state, {
            "a": {
                "frame": "ecl",
                "layers": [
                    {"kind": "body", "body": "planet", "position": V(lerp(t_p, planet, t))},
                    {"kind": "body", "body": "moon", "position": V(lerp(t_p, planet, t) + moon_c(t))},
                    {"kind": "body", "body": "probe", "position": craft_at(t)},
                ],
            },
            "b": {
                "frame": "planet_c",
                "layers": [
                    {"kind": "body", "body": "moon", "position": V(moon_c(t)), "trail": trail},
                    {"kind": "body", "body": "l1", "position": V((1 - GAMMA) * moon_c(t))},
                    {"kind": "body", "body": "l4", "position": V(rz(np.pi / 3) @ moon_c(t))},
                    {"kind": "body", "body": "sun", "position": V(-lerp(t_p, planet, t))},
                ],
            },
        }

    cases = []
    for i in (1, 3, 16, 24, 28):
        t = i / 32
        state, panels = shown_pair("t", t)
        cases.append(
            {
                "name": f"body-trajectory and body-context, frame {i}: the moon stays at its distance between samples, "
                "L1 and L4 are taken in their own frames, and the probe is hidden outside its trajectory",
                "source": "analytic",
                "state": state,
                "frame_index": i,
                "tolerance": TOL,
                "expected": {"panels": panels},
            }
        )
    for i in (4, 16):
        t = (i / 32 + 1) / 4
        state, panels = shown_pair("tau", t, first=0.25)
        cases.append(
            {
                "name": f"body-trajectory and body-layer, frame {i} on the clock channel tau: "
                "every body is located by tau along its own trajectory, "
                "and the trail of the moon starts at the first value of the clock",
                "source": "analytic",
                "state": state,
                "frame_index": i,
                "tolerance": TOL,
                "expected": {"panels": panels},
            }
        )
    late_state = {
        **doc["initial"],
        "panels": {"c": {"panel": "late"}, "d": {"panel": "clamp"}},
        "layout": {"kind": "split", "dir": "row", "ratio": 0.5, "a": {"kind": "panel", "id": "c"}, "b": {"kind": "panel", "id": "d"}},
    }
    for i in (4, 12, 28):
        t = i / 32
        u = min(max((t - t_c[0]) / (t_c[-1] - t_c[0]), 0.0), 1.0)
        trail_times = {4: [0.25], 12: [0.25, 0.375], 28: [0.5, 0.75]}[i]
        cases.append(
            {
                "name": f"sample-context and body-trajectory, frame {i}: at the fraction along a reference on another time grid, "
                "an origin at a body with a trajectory is taken at the clock value, also before and after the reference, "
                "and a body with a trajectory is clamped to its ends",
                "source": "analytic",
                "state": late_state,
                "frame_index": i,
                "tolerance": TOL,
                "expected": {
                    "panels": {
                        "c": {
                            "frame": "planet_c",
                            "layers": [
                                {
                                    "kind": "body",
                                    "body": "sun",
                                    "position": V(-lerp(t_p, planet, t)),
                                    "trail": [V(-lerp(t_p, planet, s)) for s in trail_times],
                                },
                                {"kind": "label", "position": V(-lerp(t_p, planet, t))},
                            ],
                        },
                        "d": {
                            "frame": "ecl",
                            "layers": [
                                {"kind": "body", "body": "beacon", "position": V(lerp(t_c, craft, t_c[0] + u * (t_c[-1] - t_c[0])))},
                                {"kind": "body", "body": "probe", "position": craft_at(t)},
                            ],
                        },
                    }
                },
            }
        )
    tau_only = {
        "frame": "ecl",
        "trajectories": 1,
        "offsets": "craft/offsets",
        "positions": "craft/positions",
        "channels": {"tau": {"array": "craft/tau", "interp": "linear"}},
        "periodic": False,
    }
    rejections = [
        {
            "name": "body-trajectory: a body with a trajectory on a fraction clock",
            "rule": "body-trajectory",
            "scene": {"clock": {"mode": "fraction", "range": None}},
        },
        {
            "name": "body-trajectory: the set of a body lacks the clock channel",
            "rule": "body-trajectory",
            "scene": {"trajectory_sets": {"moons": {"channels": {"t": None}}}},
        },
        {
            "name": "body-trajectory: the set of a body lacks the second clock channel",
            "rule": "body-trajectory",
            "scene": {"trajectory_sets": {"moons": {"channels": {"tau": None}}}},
        },
        {
            "name": "body-trajectory: a body with a trajectory on a clock whose first channel is @index",
            "rule": "body-trajectory",
            "scene": {"clock": {"channels": ["@index", "t", "tau"]}},
        },
        {
            "name": "body-trajectory: a member past the trajectories of the set",
            "rule": "body-trajectory",
            "scene": {"bodies": {"moon": {"trajectory": {"member": 1}}}},
        },
        {
            "name": "body-trajectory: a body in its own frame along a set that is not declared",
            "rule": "body-trajectory",
            "scene": {"bodies": {"l1": {"trajectory": {"set": "gone"}}}},
        },
        {
            "name": "body-trajectory: a body with a position and a before",
            "rule": "body-trajectory",
            "scene": {"bodies": {"sun": {"before": "hidden"}}},
        },
        {
            "name": "body-trajectory: a body with a position and an after",
            "rule": "body-trajectory",
            "scene": {"bodies": {"sun": {"after": "hidden"}}},
        },
        {
            "name": "body-trajectory: a body with a position and a before of clamp",
            "rule": "body-trajectory",
            "scene": {"bodies": {"sun": {"before": "clamp"}}},
        },
        {
            "name": "body: a body with both a position and a trajectory",
            "rule": "body",
            "scene": {"bodies": {"sun": {"trajectory": {"set": "planets", "member": 0}}}},
        },
        {
            "name": "body: a body with neither a position nor a trajectory",
            "rule": "body",
            "scene": {"bodies": {"sun": {"position": None}}},
        },
        {
            "name": "body-context: a body that can be hidden as an origin",
            "rule": "body-context",
            "scene": {"bodies": {"planet": {"after": "hidden"}}},
        },
        {
            "name": "transform-channels: the set of a body with a trajectory lacks a channel on the path from the frame of the body",
            "rule": "transform-channels",
            "scene": {"bodies": {"l4": {"trajectory": {"set": "planets"}}}},
        },
        {
            "name": "transform-channels: the reference set lacks the first clock channel in a display frame about a body with a trajectory",
            "rule": "transform-channels",
            "scene": {
                "trajectory_sets": {"tau_only": tau_only},
                "panels": {"planet": {"reference": {"sets": {"set": "tau_only"}}}},
                "initial": {"clock": {"channel": "tau"}},
            },
        },
    ]
    write("body-trajectory", doc, w, cases)
    (OUT / "body-trajectory" / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"body-trajectory: {len(rejections)} rejections")


def trail_origins():
    P, M, R = 0.25, 1.0, 0.01
    t_p = np.linspace(0.0, 1.0, 9)
    t_m = np.linspace(0.0, 1.0, 17)
    planet = unit_circle(t_p / M)
    moon = np.tile([R, 0.0, 0.0], (len(t_m), 1))
    theta = -2 * np.pi * t_m / P
    w = ContainerWriter(generator=f"pytycho {pytycho.__version__}, spec/conformance/generate.py")
    sets = {}
    for name, pos, channels, frame in (
        ("planets", planet, {"t": t_p}, "ecl"),
        ("moons", moon, {"t": t_m, "theta": theta}, "moon_mean"),
    ):
        w.add_array(f"{name}/offsets", np.array([0, len(pos)]), dtype="uint32")
        w.add_array(f"{name}/positions", pos, dtype="float64")
        for c, v in channels.items():
            w.add_array(f"{name}/{c}", v, dtype="float64")
        sets[name] = {
            "frame": frame,
            "trajectories": 1,
            "offsets": f"{name}/offsets",
            "positions": f"{name}/positions",
            "channels": {c: {"array": f"{name}/{c}", "interp": "linear"} for c in channels},
            "periodic": False,
        }
    doc = {
        "format": "tycho-scene",
        "version": "0.6",
        "requires": ["layers.trail_origins", "bodies.trajectory"],
        "generator": w.generator,
        "frames": {
            "ecl": {},
            "planet_c": {"parent": "ecl", "origin": {"body": "planet"}},
            "moon_mean": {"parent": "planet_c", "rotation": {"axis": "z", "angle": {"channel": "theta"}}},
            "moon_c": {"parent": "planet_c", "origin": {"body": "moon"}},
        },
        "bodies": {
            "sun": {"frame": "ecl", "position": [0.0, 0.0, 0.0]},
            "planet": {"trajectory": {"set": "planets", "member": 0}},
            "moon": {"trajectory": {"set": "moons", "member": 0}},
        },
        "trajectory_sets": sets,
        "clock": {"mode": "epoch", "channels": ["t"], "frame_count": 32, "range": [0.0, 1.0]},
        "panels": {
            "moon": {
                "frame": "moon_c",
                "camera": {"kind": "3d"},
                "reference": {"sets": {"set": "planets"}, "member": {"index": 0}},
                "layers": [
                    {"kind": "body", "body": "moon", "trail": {"fraction": 0.125}, "trail_origins": "clock"},
                    {"kind": "body", "body": "moon", "trail": {"fraction": 0.125}},
                    {"kind": "body", "body": "planet", "trail": {"fraction": 0.125}, "trail_origins": "clock"},
                ],
            },
        },
        "initial": {"inputs": {}, "clock": {"channel": "t"}, "panels": {"a": {"panel": "moon"}}, "layout": {"kind": "panel", "id": "a"}},
    }

    def V(x):
        return [float(c) for c in x]

    def moon_c(t):
        return rz(2 * np.pi * t / P) @ np.array([R, 0.0, 0.0])

    def planet_at(t):
        return np.array([np.interp(t, t_p, planet[:, j]) for j in range(3)])

    cases = []
    for i in (1, 6, 16, 28):
        t = i / 32
        tail = max(0.0, t - 0.125)
        times = [tail + (t - tail) * j / 64 for j in range(65)]
        moon_tail = max(0.0, t - 0.125)
        moon_times = [moon_tail + (t - moon_tail) * j / 64 for j in range(65)]
        cases.append(
            {
                "name": f"trail-origins, frame {i}: in the frame about the moon, the trail of the moon with origins at the clock value "
                "is its path about its planet, ending at the moon, the trail of the moon with origins at each vertex is a point, "
                "and the trail of the planet is the planet seen from the moon at the clock value",
                "source": "analytic",
                "state": doc["initial"],
                "frame_index": i,
                "tolerance": TOL,
                "expected": {
                    "panels": {
                        "a": {
                            "frame": "moon_c",
                            "layers": [
                                {
                                    "kind": "body",
                                    "body": "moon",
                                    "position": [0.0, 0.0, 0.0],
                                    "trail": [V(moon_c(s) - moon_c(t)) for s in moon_times],
                                },
                                {"kind": "body", "body": "moon", "position": [0.0, 0.0, 0.0], "trail": [[0.0, 0.0, 0.0]] * 65},
                                {
                                    "kind": "body",
                                    "body": "planet",
                                    "position": V(-moon_c(t)),
                                    "trail": [V(planet_at(s) - planet_at(t) - moon_c(t)) for s in times],
                                },
                            ],
                        }
                    }
                },
            }
        )
    rejections = [
        {
            "name": "trail-origins: a trail_origins that is neither vertex nor clock",
            "rule": "trail-origins",
            "scene": {
                "panels": {"moon": {"layers": [{"kind": "body", "body": "moon", "trail": {"fraction": 0.125}, "trail_origins": "sample"}]}}
            },
        },
        {
            "name": "trail-origins: trail_origins clock on a body without a trajectory",
            "rule": "trail-origins",
            "scene": {
                "panels": {"moon": {"layers": [{"kind": "body", "body": "sun", "trail": {"fraction": 0.125}, "trail_origins": "clock"}]}}
            },
        },
    ]
    write("trail-origins", doc, w, cases)
    (OUT / "trail-origins" / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"trail-origins: {len(rejections)} rejections")


def views():
    t = np.linspace(0.0, 1.0, 9)
    planet = unit_circle(t)
    w = ContainerWriter(generator=f"pytycho {pytycho.__version__}, spec/conformance/generate.py")
    w.add_array("planets/offsets", np.array([0, len(t)]), dtype="uint32")
    w.add_array("planets/positions", planet, dtype="float64")
    w.add_array("planets/t", t, dtype="float64")
    w.add_array("sun/image", np.frombuffer(_png([[(250, 200, 60, 255)]]), dtype=np.uint8), dtype="uint8")
    w.add_array("planet/image", np.frombuffer(_png([[(60, 120, 220, 255)]]), dtype=np.uint8), dtype="uint8")
    reference = {"sets": {"set": "planets"}, "member": {"index": 0}}
    doc = {
        "format": "tycho-scene",
        "version": "0.6",
        "requires": ["controls.views", "bodies.trajectory"],
        "generator": w.generator,
        "frames": {"ecl": {}, "planet_c": {"parent": "ecl", "origin": {"body": "planet"}}},
        "bodies": {
            "sun": {"frame": "ecl", "position": [0.0, 0.0, 0.0], "image": "sun/image"},
            "planet": {"trajectory": {"set": "planets", "member": 0}, "image": "planet/image"},
        },
        "trajectory_sets": {
            "planets": {
                "frame": "ecl",
                "trajectories": 1,
                "offsets": "planets/offsets",
                "positions": "planets/positions",
                "channels": {"t": {"array": "planets/t", "interp": "linear"}},
                "periodic": False,
            }
        },
        "clock": {"mode": "epoch", "channels": ["t"], "frame_count": 32, "range": [0.0, 1.0]},
        "panels": {
            "full": {
                "frame": "ecl",
                "reference": reference,
                "layers": [{"kind": "body", "body": "sun"}, {"kind": "body", "body": "planet"}],
                "camera": {"kind": "3d"},
            },
            "planet": {
                "frame": "planet_c",
                "reference": reference,
                "layers": [{"kind": "body", "body": "planet"}, {"kind": "body", "body": "sun"}],
                "camera": {"kind": "3d"},
                "speed": 0.25,
            },
        },
        "controls": [
            {"kind": "views", "label": "View", "views": [{"panel": "full", "body": "sun"}, {"panel": "planet", "body": "planet"}]},
            {"kind": "playback"},
        ],
        "initial": {
            "inputs": {},
            "clock": {"channel": "t"},
            "panels": {"p1": {"panel": "full"}},
            "layout": {"kind": "panel", "id": "p1"},
        },
    }

    def V(x):
        return [float(c) for c in x]

    cases = []
    for panel in ("full", "planet"):
        for i in (0, 4, 12):
            p = np.array([np.cos(2 * np.pi * i / 32), np.sin(2 * np.pi * i / 32), 0.0])
            layers = (
                [{"kind": "body", "body": "sun", "position": [0.0, 0.0, 0.0]}, {"kind": "body", "body": "planet", "position": V(p)}]
                if panel == "full"
                else [{"kind": "body", "body": "planet", "position": [0.0, 0.0, 0.0]}, {"kind": "body", "body": "sun", "position": V(-p)}]
            )
            cases.append(
                {
                    "name": f"views-control and panel-speed, view {panel}, frame {i}: "
                    "the frame index gives the clock value whatever the speed",
                    "source": "analytic",
                    "state": {**doc["initial"], "panels": {"p1": {"panel": panel}}},
                    "frame_index": i,
                    "tolerance": TOL,
                    "expected": {"panels": {"p1": {"frame": "ecl" if panel == "full" else "planet_c", "layers": layers}}},
                }
            )
    views_of = doc["controls"][0]["views"]
    rejections = [
        {
            "name": "views-control: the body of a view is not declared",
            "rule": "views-control",
            "scene": {"controls": [{"kind": "views", "label": "View", "views": [views_of[0], {"panel": "planet", "body": "gone"}]}]},
        },
        {
            "name": "views-control: the panel of a view has a 2d camera",
            "rule": "views-control",
            "scene": {"panels": {"planet": {"camera": {"kind": "2d", "plane": "xy"}}}},
        },
        {
            "name": "views-control: the panel of a view is not declared",
            "rule": "views-control",
            "scene": {"controls": [{"kind": "views", "label": "View", "views": [views_of[0], {"panel": "gone", "body": "planet"}]}]},
        },
        {
            "name": "views-control: two views show one panel",
            "rule": "views-control",
            "scene": {"controls": [{"kind": "views", "label": "View", "views": [views_of[0], {"panel": "full", "body": "planet"}]}]},
        },
        {
            "name": "views-control: a views control with one view",
            "rule": "views-control",
            "scene": {"controls": [{"kind": "views", "label": "View", "views": [views_of[0]]}]},
        },
        {
            "name": "panel-speed: a panel with a speed of 0",
            "rule": "panel-speed",
            "scene": {"panels": {"planet": {"speed": 0}}},
        },
    ]
    write("views", doc, w, cases)
    (OUT / "views" / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"views: {len(rejections)} rejections")


def light():
    t = np.linspace(0.0, 1.0, 9)
    planet = unit_circle(t)
    turns = 10 * np.pi
    r_sun, r_planet, r_rock = 0.1, 0.05, 0.02
    rock = np.array([0.0, 2.0, 0.0])
    w = ContainerWriter(generator=f"pytycho {pytycho.__version__}, spec/conformance/generate.py")
    w.add_array("planets/offsets", np.array([0, len(t)]), dtype="uint32")
    w.add_array("planets/positions", planet, dtype="float64")
    w.add_array("planets/t", t, dtype="float64")
    w.add_array("spin/offsets", np.array([0, 2]), dtype="uint32")
    w.add_array("spin/positions", np.zeros((2, 3)), dtype="float64")
    w.add_array("spin/t", np.array([0.0, 1.0]), dtype="float64")
    w.add_array("spin/spin", np.array([0.0, turns]), dtype="float64")
    reference = {"sets": {"set": "planets"}, "member": {"index": 0}}
    layers = [
        {"kind": "body", "body": "sun", "true_size": True},
        {"kind": "body", "body": "planet", "true_size": True},
        {"kind": "body", "body": "globe", "true_size": True},
        {"kind": "body", "body": "rock", "true_size": True},
    ]
    doc = {
        "format": "tycho-scene",
        "version": "0.6",
        "requires": ["bodies.radius", "bodies.trajectory", "bodies.light"],
        "generator": w.generator,
        "frames": {
            "ecl": {},
            "planet_c": {"parent": "ecl", "origin": {"body": "planet"}},
            "planet_fixed": {"parent": "planet_c", "rotation": {"axis": "z", "angle": {"channel": "spin"}}},
        },
        "bodies": {
            "sun": {"frame": "ecl", "position": [0.0, 0.0, 0.0], "radius": r_sun},
            "planet": {"trajectory": {"set": "planets", "member": 0}, "radius": r_planet},
            "globe": {"trajectory": {"set": "spin", "member": 0}, "frame": "planet_fixed", "radius": r_planet},
            "rock": {"frame": "ecl", "position": V3(rock), "radius": r_rock},
        },
        "light": "sun",
        "trajectory_sets": {
            "planets": {
                "frame": "ecl",
                "trajectories": 1,
                "offsets": "planets/offsets",
                "positions": "planets/positions",
                "channels": {"t": {"array": "planets/t", "interp": "linear"}},
                "periodic": False,
            },
            "spin": {
                "frame": "ecl",
                "trajectories": 1,
                "offsets": "spin/offsets",
                "positions": "spin/positions",
                "channels": {"t": {"array": "spin/t", "interp": "linear"}, "spin": {"array": "spin/spin", "interp": "linear"}},
                "periodic": False,
            },
        },
        "clock": {"mode": "epoch", "channels": ["t"], "frame_count": 32, "range": [0.0, 1.0]},
        "panels": {
            "full": {"frame": "ecl", "reference": reference, "layers": layers, "camera": {"kind": "3d"}},
            "planet": {"frame": "planet_c", "reference": reference, "layers": layers, "camera": {"kind": "3d"}},
            "flat": {"frame": "planet_c", "reference": reference, "layers": layers, "camera": {"kind": "2d", "plane": "xy"}},
        },
        "initial": {
            "inputs": {},
            "clock": {"channel": "t"},
            "panels": {"p1": {"panel": "full"}},
            "layout": {"kind": "panel", "id": "p1"},
        },
    }

    cases = []
    for panel in ("full", "planet", "flat"):
        for i in (0, 4, 12):
            v = i / 32
            p = np.array([np.cos(2 * np.pi * v), np.sin(2 * np.pi * v), 0.0])
            o = np.zeros(3) if panel == "full" else p
            spin = turns * v
            lit = panel != "flat"

            def layer(body, at, r, light, m, o=o, lit=lit):
                return {
                    "kind": "body",
                    "body": body,
                    "position": V3(at - o),
                    "axes": [V3(r * m[:, j]) for j in range(3)],
                    "light": V3(light) if lit and light is not None else None,
                }

            cases.append(
                {
                    "name": f"light, panel {panel}, frame {i}: the spheres are lit from the sun"
                    + ("" if lit else ", except under a 2d camera")
                    + ", and the globe turning under it is lit from the same direction",
                    "source": "analytic",
                    "state": {**doc["initial"], "panels": {"p1": {"panel": panel}}},
                    "frame_index": i,
                    "tolerance": 1e-9,
                    "expected": {
                        "panels": {
                            "p1": {
                                "frame": "ecl" if panel == "full" else "planet_c",
                                "layers": [
                                    layer("sun", np.zeros(3), r_sun, None, np.eye(3)),
                                    layer("planet", p, r_planet, -p, np.eye(3)),
                                    layer("globe", p, r_planet, -p, rz(-spin)),
                                    layer("rock", rock, r_rock, -rock / np.linalg.norm(rock), np.eye(3)),
                                ],
                            }
                        }
                    },
                }
            )
    rejections = [
        {"name": "light: the light names a body that is not declared", "rule": "light", "scene": {"light": "gone"}},
        {"name": "light: the light is not an id", "rule": "light", "scene": {"light": 3}},
        {
            "name": "light: the light is a body that can be hidden",
            "rule": "light",
            "scene": {"light": "globe", "bodies": {"globe": {"after": "hidden"}}},
        },
        {
            "name": "light: a panel that can be shown under a 3d camera displays a sphere, and its reference lacks a channel of the light",
            "rule": "light",
            "scene": {"light": "lamp", "bodies": {"lamp": {"frame": "planet_fixed", "position": [1.0, 0.0, 0.0]}}},
        },
    ]
    write("light", doc, w, cases)
    (OUT / "light" / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"light: {len(rejections)} rejections")


def stars():
    t = np.array([0.0, 1.0, 2.0])
    spin = np.array([0.0, 1.0, 3.0])
    tilt = 0.5
    sky = np.array(
        [
            [2.0, 0.0, 0.0, -1.5, 0.0],
            [0.0, 3.0, 0.0, 0.25, 0.5],
            [0.0, 0.0, 0.5, 4.5, 1.5],
            [1.0, 1.0, 1.0, 2.0, 0.75],
        ]
    )
    unit = sky[:, :3] / np.linalg.norm(sky[:, :3], axis=1)[:, None]
    w = ContainerWriter(generator=f"pytycho {pytycho.__version__}, spec/conformance/generate.py")
    w.add_array("ref/offsets", np.array([0, 3]), dtype="uint32")
    w.add_array("ref/positions", np.array([[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [-1.0, 0.0, 0.0]]), dtype="float64")
    w.add_array("ref/t", t, dtype="float64")
    w.add_array("ref/spin", spin, dtype="float64")
    w.add_array("bare/offsets", np.array([0, 3]), dtype="uint32")
    w.add_array("bare/positions", np.zeros((3, 3)), dtype="float64")
    w.add_array("bare/t", t, dtype="float64")
    w.add_array("stars/sky", sky, dtype="float32")
    w.add_array("stars/double", sky, dtype="float64")
    w.add_array("stars/four", sky[:, :4], dtype="float32")
    w.add_array("stars/line", sky[0], dtype="float32")
    w.add_array("stars/whole", np.array([[1, 0, 0, 2, 1]]), dtype="int32")
    w.add_array("stars/nan", np.array([[1.0, 0.0, 0.0, np.nan, 0.5]]), dtype="float32")
    w.add_array("stars/inf", np.array([[1.0, np.inf, 0.0, 2.0, 0.5]]), dtype="float32")
    w.add_array("stars/nowhere", np.array([[1.0, 0.0, 0.0, 2.0, 0.5], [0.0, 0.0, 0.0, 2.0, 0.5]]), dtype="float32")

    def stored(sid, *names):
        return {
            "frame": "ecl",
            "trajectories": 1,
            "offsets": f"{sid}/offsets",
            "positions": f"{sid}/positions",
            "channels": {n: {"array": f"{sid}/{n}", "interp": "linear"} for n in names},
            "periodic": False,
        }

    def layer(frame, array="stars/sky"):
        return {"kind": "stars", "array": array, "frame": frame}

    def panel(frame, layers, camera="3d", sets="ref"):
        return {
            "frame": frame,
            "reference": {"sets": {"set": sets} if sets is not None else {"tags": {"group": "none"}}, "member": {"index": 0}},
            "layers": layers,
            "camera": {"kind": "3d"} if camera == "3d" else {"kind": "2d", "plane": "xy"},
        }

    doc = {
        "format": "tycho-scene",
        "version": "0.6",
        "requires": ["frames.origin_channel", "layers.stars"],
        "generator": w.generator,
        "frames": {
            "ecl": {},
            "rot": {"parent": "ecl", "rotation": {"axis": "z", "angle": {"channel": "spin"}}},
            "tilted": {"parent": "rot", "origin": [0.5, 0.0, 0.0], "rotation": {"axis": "x", "angle": tilt}, "scale": 2.0},
            "loose": {
                "parent": "rot",
                "origin": [{"channel": "ox"}, 0.0, 0.0],
                "rotation": {"axis": "x", "angle": tilt},
                "scale": {"channel": "k"},
            },
        },
        "trajectory_sets": {"ref": stored("ref", "t", "spin"), "bare": stored("bare", "t")},
        "clock": {"mode": "epoch", "channels": ["t"], "frame_count": 8, "range": [0.0, 2.0]},
        "panels": {
            "same": panel("ecl", [layer("ecl"), layer("ecl", "stars/double")]),
            "rot": panel("rot", [layer("ecl")]),
            "tilted": panel("tilted", [layer("ecl")]),
            "up": panel("ecl", [layer("loose")]),
            "flat": panel("rot", [layer("ecl")], camera="2d"),
            "alone": panel("rot", [layer("ecl"), layer("rot")], sets=None),
            "bare": panel("ecl", [layer("ecl")], sets="bare"),
        },
        "initial": {
            "inputs": {},
            "clock": {"channel": "t"},
            "panels": {"p1": {"panel": "same"}},
            "layout": {"kind": "panel", "id": "p1"},
        },
    }

    def answer(directions):
        return {"kind": "stars", "directions": None if directions is None else [V3(d) for d in directions]}

    notes = {
        "same": "the directions of the rows are answered with the length 1, for a float32 and for a float64 array",
        "rot": "the stars are turned by the angle of the rotation, which is interpolated linearly between two samples",
        "tilted": "the origin and the scale on the path are not applied",
        "up": "the rotations are inverted on the way up the tree, and the channels of the origin and of the scale are not needed",
        "flat": "the stars are not displayed under a 2d camera",
        "alone": "without a reference trajectory, the stars are displayed only in the frame of their layer",
        "bare": "the reference trajectory does not need a channel when the path does not have a rotation",
    }
    cases = []
    for i, a in ((0, 0.0), (1, 0.25), (4, 1.0), (6, 2.0), (7, 2.5)):
        down = rz(a)
        expected = {
            "same": ("ecl", [answer(unit), answer(unit)]),
            "rot": ("rot", [answer(unit @ down.T)]),
            "tilted": ("tilted", [answer(unit @ (rx(tilt) @ down).T)]),
            "up": ("ecl", [answer(unit @ (rx(tilt) @ down))]),
            "flat": ("rot", [answer(None)]),
            "alone": ("rot", [answer(None), answer(unit)]),
            "bare": ("ecl", [answer(unit)]),
        }
        for pid, (frame, layers) in expected.items():
            cases.append(
                {
                    "name": f"stars, panel {pid}, frame {i}: {notes[pid]}",
                    "source": "analytic",
                    "state": {**doc["initial"], "panels": {"p1": {"panel": pid}}},
                    "frame_index": i,
                    "tolerance": 1e-9,
                    "expected": {"panels": {"p1": {"frame": frame, "layers": layers}}},
                }
            )

    def rejected(name, patch):
        return {"name": f"stars: {name}", "rule": "stars", "scene": {"panels": {"same": {"layers": [patch]}}}}

    rejections = [
        rejected("the frame of the layer is not declared", layer("gone")),
        rejected("the layer does not have a frame", {"kind": "stars", "array": "stars/sky"}),
        rejected("the array is not stored", layer("ecl", "stars/gone")),
        rejected("the array has four columns", layer("ecl", "stars/four")),
        rejected("the array has one dimension", layer("ecl", "stars/line")),
        rejected("the array is of integers", layer("ecl", "stars/whole")),
        rejected("a magnitude is not a number", layer("ecl", "stars/nan")),
        rejected("a direction is infinite", layer("ecl", "stars/inf")),
        rejected("a direction has the length zero", layer("ecl", "stars/nowhere")),
        {
            "name": "stars: the reference trajectory lacks the channel of a rotation on the path",
            "rule": "transform-channels",
            "scene": {"panels": {"bare": {"frame": "rot"}}},
            "state": {**doc["initial"], "panels": {"p1": {"panel": "bare"}}},
        },
    ]
    write("stars", doc, w, cases)
    (OUT / "stars" / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"stars: {len(rejections)} rejections")


def date():
    w = ContainerWriter(generator=f"pytycho {pytycho.__version__}, spec/conformance/generate.py")
    w.add_array("days/offsets", np.array([0, 2]), dtype="uint32")
    w.add_array("days/positions", np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]]), dtype="float64")
    w.add_array("days/t", np.array([0.0, 400.0]), dtype="float64")
    minute = {"epoch": "2000-01-01T00:00", "to": "minute"}
    doc = {
        "format": "tycho-scene",
        "version": "0.6",
        "requires": ["layers.label", "parts.date"],
        "generator": w.generator,
        "frames": {"ecl": {}},
        "trajectory_sets": {
            "days": {
                "frame": "ecl",
                "trajectories": 1,
                "offsets": "days/offsets",
                "positions": "days/positions",
                "channels": {"t": {"array": "days/t", "interp": "linear"}},
                "periodic": False,
            }
        },
        "clock": {"mode": "epoch", "channels": ["t"], "frame_count": 400 * 1440, "range": [0.0, 400.0]},
        "panels": {
            "main": {
                "frame": "ecl",
                "reference": {"sets": {"set": "days"}, "member": {"index": 0}},
                "layers": [{"kind": "label", "text": [{"clock": "value", "date": minute}], "at": {"point": [0.5, 0.0, 0.0]}}],
                "camera": {"kind": "2d", "plane": "xy"},
            }
        },
        "readouts": [
            {"place": "caption", "parts": ["Date ", {"clock": "value", "date": minute}]},
            {"place": "panel", "parts": ["Day ", {"channel": "t", "date": {"epoch": "2000-01-01"}}]},
        ],
        "initial": {
            "inputs": {},
            "clock": {"channel": "t"},
            "panels": {"p1": {"panel": "main"}},
            "layout": {"kind": "panel", "id": "p1"},
        },
    }
    cases = [
        {
            "name": "date: a label whose text is a date is placed at its anchor",
            "source": "analytic",
            "state": doc["initial"],
            "frame_index": 31 * 1440,
            "tolerance": 1e-12,
            "expected": {"panels": {"p1": {"frame": "ecl", "layers": [{"kind": "label", "position": [0.5, 0.0, 0.0]}]}}},
        }
    ]

    def part(**date):
        return {"readouts": [{"place": "caption", "parts": [{"clock": "value", **date}]}]}

    rejections = [
        {"name": f"date: the epoch {e!r} is {why}", "rule": "date", "scene": part(date={"epoch": e})}
        for e, why in (
            ("2001-02-29", "a day that 2001 does not have"),
            ("0000-12-31", "before the year 0001"),
            ("2000-01-01T24:00", "an hour that a day does not have"),
            ("2000-01-01T00:00Z", "written with a time zone"),
            ("2000-01-01T00:00:00.5", "written with a fraction of a second"),
            ("1 January 2000", "not written as YYYY-MM-DD"),
        )
    ] + [
        {"name": "date: a date is to the second", "rule": "date", "scene": part(date={"epoch": "2000-01-01", "to": "second"})},
        {"name": "date: a date is a string", "rule": "date", "scene": part(date="2000-01-01")},
        {"name": "date: a date has an unknown key", "rule": "date", "scene": part(date={"epoch": "2000-01-01", "zone": "UTC"})},
        {"name": "date: a part has a date and decimals", "rule": "date", "scene": part(date={"epoch": "2000-01-01"}, decimals=1)},
        {"name": "date: a part has a date and a width", "rule": "date", "scene": part(date={"epoch": "2000-01-01"}, width=12)},
        {
            "name": "date: a date is given to a toggle",
            "rule": "date",
            "scene": {
                "inputs": {"on": {"kind": "toggle", "default": True, "scope": "shared"}},
                "readouts": [{"place": "caption", "parts": [{"input": "on", "date": {"epoch": "2000-01-01"}}]}],
            },
        },
    ]
    write("date", doc, w, cases)
    (OUT / "date" / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"date: {len(rejections)} rejections")


def V3(x):
    return [float(c) for c in x]


def _inner_views_doc():
    t = np.linspace(0.0, 1.0, 9)
    planet = unit_circle(t)
    w = ContainerWriter(generator=f"pytycho {pytycho.__version__}, spec/conformance/generate.py")
    w.add_array("planets/offsets", np.array([0, len(t)]), dtype="uint32")
    w.add_array("planets/positions", planet, dtype="float64")
    w.add_array("planets/t", t, dtype="float64")
    w.add_array("sun/image", np.frombuffer(_png([[(250, 200, 60, 255)]]), dtype=np.uint8), dtype="uint8")
    w.add_array("planet/image", np.frombuffer(_png([[(60, 120, 220, 255)]]), dtype=np.uint8), dtype="uint8")
    w.add_array("moon/image", np.frombuffer(_png([[(200, 200, 200, 255)]]), dtype=np.uint8), dtype="uint8")
    reference = {"sets": {"set": "planets"}, "member": {"index": 0}}
    moon_at, moon2_at = [0.1, 0.0, 0.0], [0.0, 0.2, 0.0]

    def panel(frame, layers, speed=None):
        out = {"frame": frame, "reference": reference, "layers": [{"kind": "body", "body": b} for b in layers], "camera": {"kind": "3d"}}
        return out if speed is None else {**out, "speed": speed}

    views_of = [
        {"panel": "full", "body": "sun"},
        {"panel": "planet", "body": "planet", "views": [{"panel": "moon", "body": "moon"}, {"panel": "moon2", "body": "moon2"}]},
    ]
    doc = {
        "format": "tycho-scene",
        "version": "0.6",
        "requires": ["controls.views", "controls.inner_views", "bodies.trajectory"],
        "generator": w.generator,
        "frames": {
            "ecl": {},
            "planet_c": {"parent": "ecl", "origin": {"body": "planet"}},
            "moon_c": {"parent": "planet_c", "origin": {"body": "moon"}},
            "moon2_c": {"parent": "planet_c", "origin": {"body": "moon2"}},
        },
        "bodies": {
            "sun": {"frame": "ecl", "position": [0.0, 0.0, 0.0], "image": "sun/image"},
            "planet": {"trajectory": {"set": "planets", "member": 0}, "image": "planet/image"},
            "moon": {"frame": "planet_c", "position": moon_at, "image": "moon/image"},
            "moon2": {"frame": "planet_c", "position": moon2_at, "image": "moon/image"},
        },
        "trajectory_sets": {
            "planets": {
                "frame": "ecl",
                "trajectories": 1,
                "offsets": "planets/offsets",
                "positions": "planets/positions",
                "channels": {"t": {"array": "planets/t", "interp": "linear"}},
                "periodic": False,
            }
        },
        "clock": {"mode": "epoch", "channels": ["t"], "frame_count": 32, "range": [0.0, 1.0]},
        "panels": {
            "full": panel("ecl", ["sun", "planet"]),
            "planet": panel("planet_c", ["planet", "moon", "moon2", "sun"], 0.25),
            "moon": panel("moon_c", ["moon", "planet", "sun"], 0.125),
            "moon2": panel("moon2_c", ["moon2", "planet", "sun"], 0.125),
        },
        "controls": [{"kind": "views", "label": "View", "views": views_of}, {"kind": "playback"}],
        "initial": {
            "inputs": {},
            "clock": {"channel": "t"},
            "panels": {"p1": {"panel": "full"}},
            "layout": {"kind": "panel", "id": "p1"},
        },
    }
    return doc, w, views_of


def inner_views():
    doc, w, views_of = _inner_views_doc()
    moon_at, moon2_at = [0.1, 0.0, 0.0], [0.0, 0.2, 0.0]

    def V(x):
        return [float(c) for c in x]

    cases = []
    for name, at, frame in (("moon", np.array(moon_at), "moon_c"), ("moon2", np.array(moon2_at), "moon2_c")):
        for i in (0, 12):
            p = np.array([np.cos(2 * np.pi * i / 32), np.sin(2 * np.pi * i / 32), 0.0])
            layers = [
                {"kind": "body", "body": name, "position": [0.0, 0.0, 0.0]},
                {"kind": "body", "body": "planet", "position": V(-at)},
                {"kind": "body", "body": "sun", "position": V(-p - at)},
            ]
            cases.append(
                {
                    "name": f"views-control, inner view {name}, frame {i}: the panel of an inner view is displayed as any declared panel",
                    "source": "analytic",
                    "state": {**doc["initial"], "panels": {"p1": {"panel": name}}},
                    "frame_index": i,
                    "tolerance": TOL,
                    "expected": {"panels": {"p1": {"frame": frame, "layers": layers}}},
                }
            )

    def inner(*views):
        return {"controls": [{"kind": "views", "label": "View", "views": [views_of[0], {**views_of[1], "views": list(views)}]}]}

    moon, moon2 = views_of[1]["views"]
    rejections = [
        {
            "name": "views-control: an inner view has inner views",
            "rule": "views-control",
            "scene": inner({**moon, "views": [moon2]}),
        },
        {
            "name": "views-control: a view has an empty list of inner views",
            "rule": "views-control",
            "scene": inner(),
        },
        {
            "name": "views-control: the panel of an inner view has a 2d camera",
            "rule": "views-control",
            "scene": {"panels": {"moon2": {"camera": {"kind": "2d", "plane": "xy"}}}},
        },
        {
            "name": "views-control: the panel of an inner view is not declared",
            "rule": "views-control",
            "scene": inner(moon, {"panel": "gone", "body": "moon2"}),
        },
        {
            "name": "views-control: the panel of an inner view is the panel of another view",
            "rule": "views-control",
            "scene": inner(moon, {"panel": "full", "body": "moon2"}),
        },
        {
            "name": "views-control: the panel of an inner view is the panel of its view",
            "rule": "views-control",
            "scene": inner(moon, {"panel": "planet", "body": "moon2"}),
        },
        {
            "name": "views-control: two inner views show one panel",
            "rule": "views-control",
            "scene": inner(moon, {"panel": "moon", "body": "moon2"}),
        },
    ]
    write("inner-views", doc, w, cases)
    (OUT / "inner-views" / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"inner-views: {len(rejections)} rejections")


def _view_toggles_doc():
    doc, w, _ = _inner_views_doc()
    bodies = ("sun", "planet", "moon", "moon2")
    doc["requires"] = ["controls.views", "controls.inner_views", "controls.view_toggles", "bodies.trajectory"]
    doc["inputs"] = {f"show_{b}": {"kind": "toggle", "default": True, "scope": "shared"} for b in bodies}
    for panel in doc["panels"].values():
        for layer in panel["layers"]:
            layer["visible"] = {"input": f"show_{layer['body']}"}
    views_of = [
        {"panel": "full", "body": "sun", "toggle": "show_sun"},
        {
            "panel": "planet",
            "body": "planet",
            "toggle": "show_planet",
            "views": [
                {"panel": "moon", "body": "moon", "toggle": "show_moon"},
                {"panel": "moon2", "body": "moon2", "toggle": "show_moon2"},
            ],
        },
    ]
    doc["controls"] = [{"kind": "views", "label": "View", "views": views_of}, {"kind": "playback"}]
    return doc, w, views_of


def _views_control(*views):
    return {"controls": [{"kind": "views", "label": "View", "views": list(views)}]}


def view_toggles():
    doc, w, views_of = _view_toggles_doc()
    cases = []
    for panel, hidden, shown in (
        ("full", "planet", [("sun", [0.0, 0.0, 0.0])]),
        ("moon", "sun", [("moon", [0.0, 0.0, 0.0]), ("planet", [-0.1, 0.0, 0.0])]),
    ):
        cases.append(
            {
                "name": (f"views-control, toggle of {hidden} false in panel {panel}: the layer with the toggle as its visible is hidden"),
                "source": "analytic",
                "state": {**doc["initial"], "inputs": {f"show_{hidden}": False}, "panels": {"p1": {"panel": panel}}},
                "frame_index": 0,
                "tolerance": TOL,
                "expected": {
                    "panels": {
                        "p1": {
                            "frame": "ecl" if panel == "full" else "moon_c",
                            "layers": [{"kind": "body", "body": b, "position": at} for b, at in shown],
                        }
                    }
                },
            }
        )

    control = _views_control
    full, planet = views_of
    rejections = [
        {
            "name": "views-control: a view names a toggle that is not declared",
            "rule": "views-control",
            "scene": control({**full, "toggle": "gone"}, planet),
        },
        {
            "name": "views-control: a view names an input that is not a toggle",
            "rule": "views-control",
            "scene": {
                "inputs": {"n": {"kind": "number", "min": 0.0, "max": 1.0, "default": 0.5}},
                **control({**full, "toggle": "n"}, planet),
            },
        },
        {
            "name": "views-control: a view names a toggle with the scope per_panel",
            "rule": "views-control",
            "scene": {"inputs": {"show_sun": {"scope": "per_panel"}}},
        },
        {
            "name": "views-control: an inner view does not name a toggle while the views do",
            "rule": "views-control",
            "scene": control(full, {**planet, "views": [planet["views"][0], {"panel": "moon2", "body": "moon2"}]}),
        },
        {
            "name": "views-control: a view does not name a toggle while its inner views do",
            "rule": "views-control",
            "scene": control(full, {k: v for k, v in planet.items() if k != "toggle"}),
        },
    ]
    write("view-toggles", doc, w, cases)
    (OUT / "view-toggles" / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"view-toggles: {len(rejections)} rejections")


def view_values():
    doc, w, views_of = _view_toggles_doc()
    doc["inputs"]["show_grid"] = {"kind": "toggle", "default": True, "scope": "shared"}
    full, planet = views_of
    moon, moon2 = planet["views"]
    planet["off"] = ["show_sun", "show_moon2"]
    moon["off"] = ["show_sun"]
    cases = [
        {
            "name": "views-control, toggles of sun and moon2 false in panel planet, as the off of its view: the layers are not displayed",
            "source": "analytic",
            "state": {**doc["initial"], "inputs": {"show_sun": False, "show_moon2": False}, "panels": {"p1": {"panel": "planet"}}},
            "frame_index": 0,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "p1": {
                        "frame": "planet_c",
                        "layers": [
                            {"kind": "body", "body": "planet", "position": [0.0, 0.0, 0.0]},
                            {"kind": "body", "body": "moon", "position": [0.1, 0.0, 0.0]},
                        ],
                    }
                }
            },
        }
    ]
    rejections = [
        {
            "name": "views-control: the off of a view names a toggle that no view of the control names",
            "rule": "views-control",
            "scene": _views_control(full, {**planet, "off": ["show_grid"]}),
        },
        {
            "name": "views-control: the off of an inner view names a toggle twice",
            "rule": "views-control",
            "scene": _views_control(full, {**planet, "views": [{**moon, "off": ["show_sun", "show_sun"]}, moon2]}),
        },
        {
            "name": "views-control: a view of a control without toggles names off",
            "rule": "views-control",
            "scene": _views_control(
                {"panel": "full", "body": "sun"},
                {
                    "panel": "planet",
                    "body": "planet",
                    "off": ["show_sun"],
                    "views": [{"panel": "moon", "body": "moon"}, {"panel": "moon2", "body": "moon2"}],
                },
            ),
        },
    ]
    write("view-values", doc, w, cases)
    (OUT / "view-values" / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"view-values: {len(rejections)} rejections")


def view_list():
    doc, w, views_of = _view_toggles_doc()
    doc["inputs"] |= {f"show_{b}": {"kind": "toggle", "default": False, "scope": "shared"} for b in ("small", "belt")}
    doc["requires"].insert(3, "controls.view_list")
    del doc["bodies"]["moon2"]["image"]
    doc["bodies"]["moon2"]["color"] = "#50c878"
    doc["bodies"]["small"] = {"frame": "planet_c", "position": [0.0, 0.0, 0.3]}
    doc["panels"]["planet"]["layers"].append({"kind": "body", "body": "small", "visible": {"input": "show_small"}})
    full, planet = views_of
    moon, moon2 = planet["views"]
    full["list_toggle"] = {"input": "show_belt", "label": "Asteroid belt"}
    planet["list_toggle"] = {"input": "show_small", "label": "3 small moons"}
    moon2 |= {"listed": True, "note": "until 2050"}
    at = {"planet": [0.0, 0.0, 0.0], "moon": [0.1, 0.0, 0.0], "moon2": [0.0, 0.2, 0.0], "sun": [-1.0, 0.0, 0.0], "small": [0.0, 0.0, 0.3]}
    cases = [
        {
            "name": f"views-control, toggle of the list of panel planet {on}: the layer with the toggle as its visible is {seen}",
            "source": "analytic",
            "state": {**doc["initial"], "inputs": {"show_small": on}, "panels": {"p1": {"panel": "planet"}}},
            "frame_index": 0,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "p1": {
                        "frame": "planet_c",
                        "layers": [{"kind": "body", "body": b, "position": at[b]} for b in at if on or b != "small"],
                    }
                }
            },
        }
        for on, seen in ((True, "displayed"), (False, "hidden"))
    ]

    def switch(input):
        return _views_control(full, {**planet, "list_toggle": {"input": input, "label": "3 small moons"}})

    def inner(view):
        return _views_control(full, {**planet, "views": [moon, view]})

    noted = {k: v for k, v in moon2.items() if k != "listed"}
    plain_moon2 = {k: v for k, v in noted.items() if k != "note"}
    rejections = [
        {
            "name": "views-control: an inner view has a note and is not listed",
            "rule": "views-control",
            "scene": inner(noted),
        },
        {
            "name": "views-control: the note of a listed inner view is not a text",
            "rule": "views-control",
            "scene": inner({**moon2, "note": 2050}),
        },
        {
            "name": "views-control: the listed of an inner view is not true or false",
            "rule": "views-control",
            "scene": inner({**plain_moon2, "listed": "yes"}),
        },
        {
            "name": "views-control: an inner view has a list_toggle",
            "rule": "views-control",
            "scene": inner({**moon2, "list_toggle": planet["list_toggle"]}),
        },
        {
            "name": "views-control: a view that is not an inner view is listed",
            "rule": "views-control",
            "scene": _views_control(full, {**planet, "listed": True}),
        },
        {
            "name": "views-control: a list_toggle does not have a label",
            "rule": "views-control",
            "scene": _views_control(full, {**planet, "list_toggle": {"input": "show_small"}}),
        },
        {
            "name": "views-control: a list_toggle names a toggle that is not declared",
            "rule": "views-control",
            "scene": switch("gone"),
        },
        {
            "name": "views-control: a list_toggle names a toggle with the scope per_panel",
            "rule": "views-control",
            "scene": {"inputs": {"show_small": {"scope": "per_panel"}}},
        },
        {
            "name": "views-control: a list_toggle names the toggle of a view of the control",
            "rule": "views-control",
            "scene": switch("show_moon"),
        },
    ]
    write("view-list", doc, w, cases)
    (OUT / "view-list" / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"view-list: {len(rejections)} rejections")


def legend_toggles_scene(toggle_b="show_b"):
    scene = pytycho.Scene()
    ecl = scene.frame("ecl")
    still = scene.trajectory_set("still", frame=ecl, dtype="float64")
    still.add(np.zeros((2, 3)), channels={"t": np.array([0.0, 1.0])})
    still.describe("t", interp="linear")
    a = scene.body("a", frame=ecl, position=[1.0, 0.0, 0.0])
    b = scene.body("b", frame=ecl, position=[0.0, 2.0, 0.0])
    show_a = scene.toggle("show_a", default=True)
    show_b = scene.toggle("show_b", default=True)
    scene.clock("epoch", channels=["t"], frame_count=2, range=[0.0, 1.0])
    scene.panel(
        "main", frame=ecl, reference=pytycho.reference(still, 0), layers=[pytycho.body(a, visible=show_a), pytycho.body(b, visible=show_b)]
    )
    scene.show("p1", panel="main")
    scene.legend(
        [
            pytycho.entry("A", marker=pytycho.marker("disc", color="#ffffff"), toggle=show_a),
            pytycho.entry("B", line={"color": "#808080", "dash": [4.0, 2.0]}, toggle=toggle_b),
            pytycho.entry("Reference", line={"color": "#808080"}),
            pytycho.entry("Family", colormap="viridis"),
            *(pytycho.entry(name, colormap=name) for name in ("turbo", "acton", "batlow")),
        ],
        at=(0.02, 0.98),
        align="start",
        baseline="bottom",
    )
    return scene


def legend_toggles():
    scene = legend_toggles_scene()
    doc = scene.to_document()
    a = {"kind": "body", "body": "a", "position": [1.0, 0.0, 0.0]}
    b = {"kind": "body", "body": "b", "position": [0.0, 2.0, 0.0]}
    cases = [
        {
            "name": f"legend, show_a {sa} and show_b {sb}: the layers whose toggle an entry sets are displayed while it is true",
            "source": "analytic",
            "state": {**doc["initial"], "inputs": {"show_a": sa, "show_b": sb}},
            "frame_index": 0,
            "tolerance": TOL,
            "expected": {"panels": {"p1": {"frame": "ecl", "layers": [layer for layer, on in ((a, sa), (b, sb)) if on]}}},
        }
        for sa, sb in ((True, True), (False, True), (True, False), (False, False))
    ]
    entries = doc["overlays"][0]["entries"]

    def with_toggle(toggle, inputs=None):
        patch = {"overlays": [{**doc["overlays"][0], "entries": [entries[0], {**entries[1], "toggle": toggle}, *entries[2:]]}]}
        return patch if inputs is None else {"inputs": inputs, **patch}

    rejections = [
        {"name": "legend: an entry names a toggle that is not declared", "rule": "legend", "scene": with_toggle("gone")},
        {
            "name": "legend: an entry names an input that is not a toggle",
            "rule": "legend",
            "scene": with_toggle("n", {"n": {"kind": "number", "min": 0.0, "max": 1.0, "default": 0.5}}),
        },
        {
            "name": "legend: an entry names a toggle with the scope per_panel",
            "rule": "legend",
            "scene": {"inputs": {"show_b": {"scope": "per_panel"}}},
        },
        {
            "name": "legend: an entry has a colormap of one color",
            "rule": "timeline",
            "scene": {"overlays": [{**doc["overlays"][0], "entries": [*entries[:3], {"label": "Family", "colormap": ["#ffffff"]}]}]},
        },
    ]
    _write_scene("legend-toggles", scene, cases, rejections)


def lagrange():
    start, step, m, frames = -10227.5, 4.0, 15, 87
    phase0, phase_step, turn_step = 0.3, 0.05, 0.5
    x = np.arange(m, dtype=np.float64)

    def poly(x):
        s = x / (m - 1)
        return np.stack([s**7 - 0.5 * s**3 + 0.25, 2 * s**5 - s, s**2], axis=-1)

    w = ContainerWriter(generator=f"pytycho {pytycho.__version__}, spec/conformance/generate.py")
    for name in ("poly", "spun", "turned"):
        w.add_array(f"{name}/offsets", np.array([0, m]), dtype="uint32")
        w.add_array(f"{name}/positions", poly(x), dtype="float64")
    w.add_array("poly/t_array", start + x * step, dtype="float64")
    w.add_array("short/offsets", np.array([0, 7]), dtype="uint32")
    w.add_array("short/positions", poly(np.arange(7.0)), dtype="float64")
    uniform_t = {"start": start, "step": step}
    doc = {
        "format": "tycho-scene",
        "version": "0.6",
        "requires": ["bodies.trajectory", "trajectory_sets.interpolation", "channels.uniform"],
        "generator": w.generator,
        "frames": {"ecl": {}, "spin": {"parent": "ecl", "rotation": {"axis": "z", "angle": {"channel": "phase"}}}},
        "bodies": {"b": {"trajectory": {"set": "spun", "member": 0}}, "fixed": {"frame": "spin", "position": [0.5, 0.0, 0.0]}},
        "trajectory_sets": {
            "poly": {
                "frame": "ecl",
                "trajectories": 1,
                "offsets": "poly/offsets",
                "positions": "poly/positions",
                "channels": {"t": uniform_t},
                "interpolation": "lagrange-8",
                "periodic": False,
            },
            "turned": {
                "frame": "spin",
                "trajectories": 1,
                "offsets": "turned/offsets",
                "positions": "turned/positions",
                "channels": {"t": uniform_t, "phase": {"start": phase0, "step": turn_step}},
                "interpolation": "lagrange-8",
                "periodic": False,
            },
            "spun": {
                "frame": "spin",
                "trajectories": 1,
                "offsets": "spun/offsets",
                "positions": "spun/positions",
                "channels": {"t": uniform_t, "phase": {"start": phase0, "step": phase_step}},
                "interpolation": "lagrange-8",
                "periodic": False,
            },
        },
        "clock": {"mode": "epoch", "channels": ["t"], "frame_count": frames, "range": [start, start + (m - 1) * step]},
        "panels": {
            "ecl": {
                "frame": "ecl",
                "camera": {"kind": "3d"},
                "reference": {"sets": {"set": "turned"}, "member": {"index": 0}},
                "layers": [
                    {
                        "kind": "trajectories",
                        "sets": {"set": "poly"},
                        "members": "all",
                        "reveal": "trail",
                        "trail": {"fraction": 0.25},
                        "head": True,
                    },
                    {"kind": "body", "body": "b", "trail": {"fraction": 0.25}},
                    {
                        "kind": "trajectories",
                        "sets": {"set": "turned"},
                        "members": "all",
                        "reveal": "trail",
                        "trail": {"fraction": 0.25},
                        "head": True,
                    },
                    {"kind": "body", "body": "fixed", "trail": {"fraction": 0.25}},
                ],
            },
        },
        "initial": {"inputs": {}, "clock": {"channel": "t"}, "panels": {"p": {"panel": "ecl"}}, "layout": {"kind": "panel", "id": "p"}},
    }

    def V(p):
        return [float(c) for c in p]

    def spun(xi):
        return rz(-(phase0 + xi * phase_step)) @ poly(np.array(xi))

    def turned(xi):
        return rz(-(phase0 + xi * turn_step)) @ poly(np.array(xi))

    def fixed(xi):
        return rz(-(phase0 + xi * turn_step)) @ np.array([0.5, 0.0, 0.0])

    def through_8(f, xi):
        k = min(int(np.floor(xi)), m - 2)
        first = min(max(k - 3, 0), m - 8)
        window = range(first, first + 8)
        weights = [np.prod([(xi - i) / (j - i) for i in window if i != j]) for j in window]
        return sum(w * f(float(j)) for w, j in zip(weights, window, strict=True))

    def along(f, tail, xi, read=through_8):
        if tail == xi:
            return [V(read(f, xi))]
        head = [xi - 2.0**-j for j in range(17)]
        inner = sorted([(float(i), f(float(i))) for i in range(m) if tail < i < xi] + [(x, read(f, x)) for x in head if x > tail])
        return [V(read(f, tail)), *(V(p) for _, p in inner), V(read(f, xi))]

    def exactly(f, xi):
        return f(xi)

    cases = []
    for i, where in (
        (5, "in the window moved to the first sample"),
        (40, "mid-trajectory"),
        (69, "in the window moved to the last sample"),
        (0, "at the first sample"),
    ):
        xi = i * (m - 1) / frames
        tail = max(0.0, xi - 0.25 * (m - 1))
        trail = [V(spun(tail + (xi - tail) * j / 64)) for j in range(65)]
        cases.append(
            {
                "name": (
                    f"lagrange-8, uniform-channel, and polyline, frame {i}, {where}:"
                    " a polynomial of degree 7 and an angle of a uniform channel are read exactly,"
                    " at the head, the polyline to the head passes through 17 points read as the head is,"
                    " and a body with a position in a frame is placed at the date of the clock"
                ),
                "source": "analytic",
                "state": doc["initial"],
                "frame_index": i,
                "tolerance": 1e-9,
                "expected": {
                    "panels": {
                        "p": {
                            "frame": "ecl",
                            "layers": [
                                {
                                    "kind": "trajectories",
                                    "set": "poly",
                                    "members": [{"index": 0, "line": along(poly, tail, xi), "head": V(poly(np.array(xi)))}],
                                },
                                {"kind": "body", "body": "b", "position": V(spun(xi)), "trail": trail},
                                {
                                    "kind": "trajectories",
                                    "set": "turned",
                                    "members": [{"index": 0, "line": along(turned, tail, xi), "head": V(through_8(turned, xi))}],
                                },
                                {
                                    "kind": "body",
                                    "body": "fixed",
                                    "position": V(fixed(xi)),
                                    "trail": along(fixed, tail, xi, exactly),
                                },
                            ],
                        }
                    }
                },
            }
        )
    short = {
        "frame": "ecl",
        "trajectories": 1,
        "offsets": "short/offsets",
        "positions": "short/positions",
        "channels": {"t": uniform_t},
        "interpolation": "lagrange-8",
        "periodic": False,
    }
    rejections = [
        {"name": "lagrange-8: a trajectory of 7 samples", "rule": "lagrange-8", "scene": {"trajectory_sets": {"short": short}}},
        {"name": "lagrange-8: a periodic set", "rule": "lagrange-8", "scene": {"trajectory_sets": {"poly": {"periodic": True}}}},
        {
            "name": "lagrange-8: a clock channel stored in an array",
            "rule": "lagrange-8",
            "scene": {"trajectory_sets": {"poly": {"channels": {"t": {"array": "poly/t_array", "start": None, "step": None}}}}},
        },
        {
            "name": "lagrange-8: an unknown interpolation",
            "rule": "lagrange-8",
            "scene": {"trajectory_sets": {"poly": {"interpolation": "cubic"}}},
        },
        {
            "name": "uniform-channel: a step of zero",
            "rule": "uniform-channel",
            "scene": {"trajectory_sets": {"spun": {"channels": {"phase": {"step": 0}}}}},
        },
        {
            "name": "uniform-channel: a channel with both an array and a start",
            "rule": "uniform-channel",
            "scene": {"trajectory_sets": {"poly": {"channels": {"t": {"array": "poly/t_array"}}}}},
        },
    ]
    write("lagrange", doc, w, cases)
    (OUT / "lagrange" / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"lagrange: {len(rejections)} rejections")


def pair_frame():
    t0, n, a, tilt, mu = 10.0, 0.5, 2.0, np.pi / 6, 0.1
    span = 2.5 * 2 * np.pi / n
    m = 641
    h = span / (m - 1)
    frames = 100
    times = t0 + h * np.arange(m)
    kmu, e, inc, node, peri, kphase0, kphase_step = 0.2, 0.3, np.pi / 6, 0.4, 0.7, 0.2, 0.03
    t_frozen = t0 + 7.3
    since = t0 + 1.3
    tau_count = 9
    tau_start = 0.3
    period = 2 * np.pi
    loop_tau = np.linspace(0.0, period, tau_count)
    loop = np.stack([1 - mu + 0.1 * np.cos(loop_tau), 0.15 * np.sin(loop_tau), 0.05 * np.sin(2 * loop_tau)], axis=-1)
    loop[-1] = loop[0]
    poly_t = t0 + span * np.array([0.0, 0.2, 0.45, 0.7, 1.0])
    poly_angle = np.array([0.0, 1.0, 2.5, 3.5, 5.0])
    poly_radius = np.array([1.0, 1.5, 0.8, 1.2, 1.0])
    poly = np.stack([poly_radius * np.cos(poly_angle), poly_radius * np.sin(poly_angle), np.zeros(5)], axis=-1)

    def circ(t):
        f = n * (np.asarray(t) - t0)
        return np.stack([a * np.cos(f), a * np.sin(f) * np.cos(tilt), a * np.sin(f) * np.sin(tilt)], axis=-1)

    orbit_turn = rz(node) @ rx(inc) @ rz(peri)

    def anomaly(t):
        mean = n * (np.asarray(t, dtype=np.float64) - t0)
        big = mean.copy()
        for _ in range(60):
            big = big - (big - e * np.sin(big) - mean) / (1 - e * np.cos(big))
        return 2 * np.arctan2(np.sqrt(1 + e) * np.sin(big / 2), np.sqrt(1 - e) * np.cos(big / 2)), big

    def kepler(t):
        f, big = anomaly(t)
        r = 1 - e * np.cos(big)
        return (orbit_turn @ np.stack([r * np.cos(f), r * np.sin(f), np.zeros_like(f)], axis=0)).T

    def unwrapped(t):
        mean = n * (np.asarray(t, dtype=np.float64) - t0)
        f, _ = anomaly(t)
        return f + 2 * np.pi * np.round((mean - f) / (2 * np.pi))

    kphase = kphase0 + kphase_step * np.arange(m)
    rel = kepler(times)
    stored = np.stack([rz(p) @ (r) for p, r in zip(kphase, rel, strict=True)])
    w = ContainerWriter(generator=f"pytycho {pytycho.__version__}, spec/conformance/generate.py")
    for name, positions in (
        ("still", np.zeros((m, 3))),
        ("circ", circ(times)),
        ("kprimary", -kmu * rel),
        ("ksecondary", stored),
    ):
        w.add_array(f"{name}/offsets", np.array([0, m]), dtype="uint32")
        w.add_array(f"{name}/positions", np.round(positions, 12) + 0.0, dtype="float64")
    w.add_array("loop/offsets", np.array([0, tau_count]), dtype="uint32")
    w.add_array("loop/positions", loop, dtype="float64")
    w.add_array("poly/offsets", np.array([0, 5]), dtype="uint32")
    w.add_array("poly/positions", poly, dtype="float64")
    w.add_array("poly/t", poly_t, dtype="float64")
    w.add_array("fixed/offsets", np.array([0, 2]), dtype="uint32")
    w.add_array("fixed/positions", np.zeros((2, 3)), dtype="float64")
    w.add_array("fixed/t", np.array([t0, t0 + span]), dtype="float64")
    w.add_array("coarse/offsets", np.array([0, 8]), dtype="uint32")
    w.add_array("coarse/positions", np.outer(np.arange(8.0), [1.0, 0.0, 0.0]), dtype="float64")
    uniform_t = {"start": t0, "step": h}

    body_layers = [{"kind": "body", "body": b} for b in ("m0", "y0", "f0", "m1", "y1", "f1", "m2", "y2")]

    def lagrange_set(name, frame, channels=None):
        return {
            "frame": frame,
            "trajectories": 1,
            "offsets": f"{name}/offsets",
            "positions": f"{name}/positions",
            "channels": {"t": uniform_t, **(channels or {})},
            "interpolation": "lagrange-8",
        }

    def linear_set(name):
        return {
            "frame": "ecl",
            "trajectories": 1,
            "offsets": f"{name}/offsets",
            "positions": f"{name}/positions",
            "channels": {"t": {"array": f"{name}/t", "interp": "linear"}},
        }

    def loop_set(frame):
        return {
            "frame": frame,
            "trajectories": 1,
            "offsets": "loop/offsets",
            "positions": "loop/positions",
            "channels": {"tau": {"start": tau_start, "step": period / (tau_count - 1)}},
            "periodic": True,
        }

    def angled(frame, set=None, **extra):
        return {
            "kind": "trajectories",
            "sets": {"set": set or f"loop_{frame}"},
            "members": "all",
            "read_from": "reference",
            "head": True,
            "clock": {"channel": "tau", "frame": frame, **extra},
        }

    doc = {
        "format": "tycho-scene",
        "version": "0.6",
        "requires": [
            "bodies.trajectory",
            "trajectory_sets.interpolation",
            "channels.uniform",
            "layers.read_from",
            "layers.clock",
            "frames.pair",
        ],
        "generator": w.generator,
        "frames": {
            "ecl": {},
            "c": {"parent": "ecl", "pair": {"primary": "p0", "secondary": "s0", "mu": mu}},
            "cf": {"parent": "ecl", "pair": {"primary": "p0", "secondary": "s0", "at": t_frozen}},
            "kspin": {"parent": "ecl", "origin": {"body": "p1"}, "rotation": {"axis": "z", "angle": {"channel": "phase"}}},
            "k": {"parent": "ecl", "pair": {"primary": "p1", "secondary": "s1", "mu": kmu}},
            "kf": {"parent": "ecl", "pair": {"primary": "p1", "secondary": "s1", "at": t_frozen}},
            "l": {"parent": "ecl", "pair": {"primary": "p2", "secondary": "s2", "mu": 0.0}},
        },
        "bodies": {
            "p0": {"trajectory": {"set": "still", "member": 0}},
            "s0": {"trajectory": {"set": "circ", "member": 0}},
            "p1": {"trajectory": {"set": "kprimary", "member": 0}},
            "s1": {"trajectory": {"set": "ksecondary", "member": 0}},
            "p2": {"trajectory": {"set": "fixed", "member": 0}},
            "s2": {"trajectory": {"set": "poly", "member": 0}},
            "m0": {"frame": "c", "position": [1 - mu, 0.0, 0.0]},
            "y0": {"frame": "c", "position": [0.0, 1.0, 0.0]},
            "f0": {"frame": "cf", "position": [0.5, 0.2, 0.1]},
            "m1": {"frame": "k", "position": [1 - kmu, 0.0, 0.0]},
            "y1": {"frame": "k", "position": [0.0, 1.0, 0.0]},
            "f1": {"frame": "kf", "position": [0.5, 0.2, 0.1]},
            "m2": {"frame": "l", "position": [1.0, 0.0, 0.0]},
            "y2": {"frame": "l", "position": [0.0, 1.0, 0.0]},
        },
        "trajectory_sets": {
            "still": lagrange_set("still", "ecl"),
            "circ": lagrange_set("circ", "ecl"),
            "kprimary": lagrange_set("kprimary", "ecl"),
            "ksecondary": lagrange_set("ksecondary", "kspin", {"phase": {"start": kphase0, "step": kphase_step}}),
            "fixed": linear_set("fixed"),
            "poly": linear_set("poly"),
            "coarse": lagrange_set("coarse", "ecl", {"t": {"start": t0, "step": span / 7}}),
            "loop_c": loop_set("c"),
            "loop_k": loop_set("k"),
        },
        "clock": {"mode": "epoch", "channels": ["t"], "frame_count": frames, "range": [t0, t0 + span]},
        "panels": {
            "ecl": {
                "frame": "ecl",
                "camera": {"kind": "3d"},
                "reference": {"sets": {"set": "circ"}, "member": {"index": 0}},
                "layers": [
                    *body_layers,
                    angled("c"),
                    angled("c", since=since),
                    angled("k"),
                ],
            },
            "coarse": {
                "frame": "ecl",
                "camera": {"kind": "3d"},
                "reference": {"sets": {"set": "coarse"}, "member": {"index": 0}},
                "layers": body_layers,
            },
        },
        "initial": {"inputs": {}, "clock": {"channel": "t"}, "panels": {"p": {"panel": "ecl"}}, "layout": {"kind": "panel", "id": "p"}},
    }

    def V(p):
        return [float(c) for c in p]

    def axes(r, v):
        x = r / np.linalg.norm(r)
        z = np.cross(r, v)
        z = z / np.linalg.norm(z)
        return np.stack([x, np.cross(z, x), z]), np.linalg.norm(r)

    def place(o, rows, d, q):
        return o + d * rows.T @ np.asarray(q, dtype=np.float64)

    def circ_frame(t):
        r = circ(t)
        f = n * (t - t0)
        v = a * n * np.array([-np.sin(f), np.cos(f) * np.cos(tilt), np.cos(f) * np.sin(tilt)])
        rows, d = axes(r, v)
        return mu * r, rows, d

    knormal = orbit_turn @ np.array([0.0, 0.0, 1.0])

    def kepler_frame(t):
        r = kepler(t)
        x = r / np.linalg.norm(r)
        rows = np.stack([x, np.cross(knormal, x), knormal])
        return np.zeros(3), rows, np.linalg.norm(r)

    def poly_at(t):
        j = min(int(np.searchsorted(poly_t, t, side="right")) - 1, 3)
        u = (t - poly_t[j]) / (poly_t[j + 1] - poly_t[j])
        return j, (1 - u) * poly[j] + u * poly[j + 1]

    def head(theta):
        u = (theta - tau_start) / period
        u -= np.floor(u)
        x = u * (tau_count - 1)
        k = min(int(np.floor(x)), tau_count - 2)
        return (1 - (x - k)) * loop[k] + (x - k) * loop[k + 1]

    cases = []
    for i in (0, 13, 50, 87):
        t = t0 + i / frames * span
        o, rows, d = circ_frame(t)
        _, frows, fd = circ_frame(t_frozen)
        ko, krows, kd = kepler_frame(t)
        _, kfrows, kfd = kepler_frame(t_frozen)
        j, r2 = poly_at(t)
        v2 = poly[j + 1] - poly[j]
        lrows, ld = axes(r2, v2)
        theta_c = n * (t - t0)
        theta_k = float(unwrapped(t) - unwrapped(t0))
        loop_c = [V(place(o, rows, d, q)) for q in loop]
        loop_k = [V(place(ko, krows, kd, q)) for q in loop]
        bodies = [
            {"kind": "body", "body": "m0", "position": V(circ(t))},
            {"kind": "body", "body": "y0", "position": V(place(o, rows, d, [0.0, 1.0, 0.0]))},
            {"kind": "body", "body": "f0", "position": V(place(np.zeros(3), frows, fd, [0.5, 0.2, 0.1]))},
            {"kind": "body", "body": "m1", "position": V((1 - kmu) * kepler(t))},
            {"kind": "body", "body": "y1", "position": V(place(ko, krows, kd, [0.0, 1.0, 0.0]))},
            {"kind": "body", "body": "f1", "position": V(place(-kmu * kepler(t), kfrows, kfd, [0.5, 0.2, 0.1]))},
            {"kind": "body", "body": "m2", "position": V(r2)},
            {"kind": "body", "body": "y2", "position": V(place(np.zeros(3), lrows, ld, [0.0, 1.0, 0.0]))},
        ]
        cases.append(
            {
                "name": (
                    f"pair-frame, pair-frozen, and pair-angle, frame {i}: a body at (1 - mu, 0, 0) is the secondary,"
                    " the axes follow r and r x v, the frozen frame keeps its axes and moves with the primary,"
                    " and the head of a loop is moved by the angle of the pair"
                ),
                "source": "analytic",
                "state": doc["initial"],
                "frame_index": i,
                "tolerance": 1e-8,
                "expected": {
                    "panels": {
                        "p": {
                            "frame": "ecl",
                            "layers": [
                                *bodies,
                                {
                                    "kind": "trajectories",
                                    "set": "loop_c",
                                    "members": [{"index": 0, "line": loop_c, "head": V(place(o, rows, d, head(theta_c)))}],
                                },
                                {
                                    "kind": "trajectories",
                                    "set": "loop_c",
                                    "members": [
                                        {"index": 0, "line": loop_c, "head": V(place(o, rows, d, head(theta_c - n * (since - t0))))}
                                    ],
                                },
                                {
                                    "kind": "trajectories",
                                    "set": "loop_k",
                                    "members": [{"index": 0, "line": loop_k, "head": V(place(ko, krows, kd, head(theta_k)))}],
                                },
                            ],
                        }
                    }
                },
            }
        )
        cases.append(
            {
                "name": (
                    f"pair-frame, frame {i}: a body with a position in a pair frame is placed at the date of the clock,"
                    " also when the samples of the reference trajectory are further apart than a revolution of the pair allows"
                ),
                "source": "analytic",
                "state": doc["initial"] | {"panels": {"p": {"panel": "coarse"}}},
                "frame_index": i,
                "tolerance": 1e-8,
                "expected": {"panels": {"p": {"frame": "ecl", "layers": bodies}}},
            }
        )
    rejections = [
        {"name": "pair-frame: a pair frame with an origin", "rule": "pair-frame", "scene": {"frames": {"c": {"origin": [0.0, 0.0, 0.0]}}}},
        {
            "name": "pair-frame: a pair on the root frame",
            "rule": "pair-frame",
            "scene": {"frames": {"ecl": {"pair": {"primary": "p0", "secondary": "s0", "mu": 0.5}}}},
        },
        {"name": "pair-frame: a mu of 1", "rule": "pair-frame", "scene": {"frames": {"c": {"pair": {"mu": 1.0}}}}},
        {"name": "pair-frame: both mu and at", "rule": "pair-frame", "scene": {"frames": {"cf": {"pair": {"mu": 0.5}}}}},
        {"name": "pair-frame: the primary is the secondary", "rule": "pair-frame", "scene": {"frames": {"c": {"pair": {"primary": "s0"}}}}},
        {
            "name": "pair-frame: a secondary without a trajectory",
            "rule": "pair-frame",
            "scene": {"frames": {"k": {"pair": {"secondary": "m0"}}}},
        },
        {
            "name": "pair-frozen: a frozen frame at a date outside the span",
            "rule": "pair-frozen",
            "scene": {"frames": {"cf": {"pair": {"at": t0 - 1.0}}}},
        },
        {
            "name": "layer-clock: a layer clock that reads a frame without a pair",
            "rule": "layer-clock",
            "scene": {
                "panels": {
                    "ecl": {"layers": [*doc["panels"]["ecl"]["layers"][:8], angled("ecl", "loop_c"), *doc["panels"]["ecl"]["layers"][9:]]}
                }
            },
        },
        {
            "name": "layer-clock: a layer clock that reads a frozen pair frame",
            "rule": "layer-clock",
            "scene": {
                "panels": {
                    "ecl": {"layers": [*doc["panels"]["ecl"]["layers"][:8], angled("cf", "loop_c"), *doc["panels"]["ecl"]["layers"][9:]]}
                }
            },
        },
        {
            "name": "layer-clock: a layer clock with both a pair frame and a range",
            "rule": "layer-clock",
            "scene": {
                "panels": {
                    "ecl": {
                        "layers": [*doc["panels"]["ecl"]["layers"][:8], angled("c", range=[0.0, 1.0]), *doc["panels"]["ecl"]["layers"][9:]]
                    }
                }
            },
        },
        {
            "name": "pair-angle: an angle counted from a date outside the span",
            "rule": "pair-angle",
            "scene": {
                "panels": {
                    "ecl": {
                        "layers": [
                            *doc["panels"]["ecl"]["layers"][:8],
                            angled("c", since=t0 + span + 1.0),
                            *doc["panels"]["ecl"]["layers"][9:],
                        ]
                    }
                }
            },
        },
    ]
    write("pair-frame", doc, w, cases)
    (OUT / "pair-frame" / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"pair-frame: {len(rejections)} rejections")


def trail_start():
    t = np.linspace(0.0, 1.0, 11)
    first, frames, fraction = 0.4, 10, 0.5
    grown = [[0.0, 0.12], [8.0, 0.62]]

    def line(x):
        return np.stack([x, 2 * x, np.zeros_like(x)], axis=-1)

    def trajectory(fraction):
        layer = {"kind": "trajectories", "sets": {"set": "coarse"}, "members": "all", "reveal": "trail"}
        return {**layer, "trail": {"fraction": fraction}}

    w = ContainerWriter(generator=f"pytycho {pytycho.__version__}, spec/conformance/generate.py")
    w.add_array("line/offsets", np.array([0, len(t)]), dtype="uint32")
    w.add_array("line/positions", line(t), dtype="float64")
    w.add_array("line/t", t, dtype="float64")
    few = np.linspace(0.0, 1.0, 9)
    w.add_array("coarse/offsets", np.array([0, len(few)]), dtype="uint32")
    w.add_array("coarse/positions", line(few), dtype="float64")
    w.add_array("coarse/t", few, dtype="float64")
    sets = {
        name: {
            "frame": "ecl",
            "trajectories": 1,
            "offsets": f"{name}/offsets",
            "positions": f"{name}/positions",
            "channels": {"t": {"array": f"{name}/t", "interp": "linear"}},
            "periodic": False,
        }
        for name in ("line", "coarse")
    }
    doc = {
        "format": "tycho-scene",
        "version": "0.6",
        "requires": ["bodies.trajectory"],
        "generator": w.generator,
        "frames": {"ecl": {}},
        "bodies": {"b": {"trajectory": {"set": "line", "member": 0}}},
        "trajectory_sets": sets,
        "clock": {"mode": "epoch", "channels": ["t"], "frame_count": frames, "range": [first, 1.0]},
        "panels": {
            "ecl": {
                "frame": "ecl",
                "camera": {"kind": "3d"},
                "reference": {"sets": {"set": "line"}, "member": {"index": 0}},
                "layers": [{"kind": "body", "body": "b", "trail": {"fraction": fraction}}, trajectory({"keyframes": grown})],
            }
        },
        "initial": {"inputs": {}, "clock": {"channel": "t"}, "panels": {"p": {"panel": "ecl"}}, "layout": {"kind": "panel", "id": "p"}},
    }
    cases = []
    frames_shown = ((0, "at the first frame"), (2, "while the trail would reach before the first frame"), (9, "once the trail is shorter"))
    for i, where in frames_shown:
        u = first + (1.0 - first) * i / frames
        tail = max(0.0, u - fraction, first)
        trail = line(tail + (u - tail) * np.arange(65) / 64)
        start = max(0.0, u - (0.12 + 0.5 * i / frames))
        vertices = [start, *(x for x in few if start < x < u), u]
        cases.append(
            {
                "name": f"body-layer, frame {i}, {where}: "
                "the trail of a body with a trajectory starts at the first value of an epoch clock, "
                "and the length of the trail of a trajectory follows its keyframes",
                "source": "analytic",
                "state": doc["initial"],
                "frame_index": i,
                "tolerance": 1e-12,
                "expected": {
                    "panels": {
                        "p": {
                            "frame": "ecl",
                            "layers": [
                                {
                                    "kind": "body",
                                    "body": "b",
                                    "position": [float(c) for c in line(np.array(u))],
                                    "trail": [[float(c) for c in q] for q in trail],
                                },
                                {
                                    "kind": "trajectories",
                                    "set": "coarse",
                                    "members": [{"index": 0, "line": [[float(c) for c in q] for q in line(np.array(vertices))]}],
                                },
                            ],
                        }
                    }
                },
            }
        )
    write("trail-start", doc, w, cases)
    rejections = [
        {
            "name": f"keyframes: a trail whose length goes {where}",
            "rule": "keyframes",
            "scene": {"panels": {"ecl": {"layers": [trajectory({"keyframes": [[0.0, 0.5], [1.0, value]]})]}}},
        }
        for where, value in (("to 0", 0.0), ("above 1", 1.5))
    ]
    (OUT / "trail-start" / "rejections.json").write_text(json.dumps(rejections, indent=1) + "\n")
    print(f"trail-start: {len(rejections)} rejections")


def wide_camera():
    import pytycho as ty

    scene = ty.Scene(title="a wide camera")
    ecl = scene.frame("ecl")
    planet = scene.body("planet", frame=ecl, position=[0.0, 0.0, 0.0], label="planet")
    t = np.linspace(0.0, 1.0, 9)
    orbits = (("inner", 10.0, 0.0), ("outer", 20.0, 0.25))
    moons = scene.trajectory_set("moons", frame=ecl, dtype="float64")
    for name, radius, phase in orbits:
        moons.add(radius * unit_circle(t + phase), channels={"t": t}, label=name)
    far = scene.toggle("far", default=False)
    scene.toggle("local", default=False, scope="per_panel")
    scene.number("n", min=0.0, max=1.0, default=0.5)
    scene.clock("epoch", channels=["t"], frame_count=8, range=[0.0, 1.0])
    scene.panel(
        "planet",
        frame=ecl,
        reference=ty.reference(moons, 0),
        layers=[ty.body(planet), ty.trajectories(moons, "all", line=False, head={"size": 4}, fit=False, visible=far)],
        camera={
            "kind": "3d",
            "keyframes": [ty.camera_keyframe_3d(0.0, center=[0.0, 0.0, 0.0], width=4.0, azimuth=-90.0, elevation=30.0)],
            "wide": {"input": far, "width": 50.0},
        },
    )
    scene.toggle_control(far, label="Distant moons")
    scene.show("p1", panel="planet")
    doc = scene.to_document()
    body = {"kind": "body", "body": "planet", "position": [0.0, 0.0, 0.0]}
    cases = []
    for on in (False, True):
        for i in (0, 3):
            lines = [[V3(p) for p in radius * unit_circle(t + phase)] for _, radius, phase in orbits]
            members = [{"index": j, "line": line, "head": line[i]} for j, line in enumerate(lines)]
            dots = {"kind": "trajectories", "set": "moons", "members": members}
            cases.append(
                {
                    "name": f"camera-wide, far {on}, frame {i}: the layer of the toggle is displayed, and is not moved by the camera",
                    "source": "analytic",
                    "state": {**doc["initial"], "inputs": {"far": on}},
                    "frame_index": i,
                    "tolerance": TOL,
                    "expected": {"panels": {"p1": {"frame": "ecl", "layers": [body, dots] if on else [body]}}},
                }
            )

    def wide(**changes):
        return {"panels": {"planet": {"camera": {"wide": changes}}}}

    rejections = [
        {"name": "camera-wide: an input that is not declared", "rule": "camera-wide", "scene": wide(input="gone")},
        {"name": "camera-wide: an input that is not a toggle", "rule": "camera-wide", "scene": wide(input="n")},
        {"name": "camera-wide: a toggle with the scope per_panel", "rule": "camera-wide", "scene": wide(input="local")},
        {"name": "camera-wide: a width of zero", "rule": "camera-wide", "scene": wide(width=0.0)},
        {
            "name": "camera-wide: a camera without keyframes",
            "rule": "camera-wide",
            "scene": {"panels": {"planet": {"camera": {"keyframes": None}}}},
        },
    ]
    _write_scene("wide-camera", scene, cases, rejections)


def follow_camera():
    import pytycho as ty

    dark = {"background": "#0f1e29", "foreground": "#eef4f5", "grid": "#31434e", "light": {"#ffe680": "#a67c00", "#31434e": "#c5cdd2"}}
    scene = ty.Scene(title="a camera that follows", theme=dark)
    ecl = scene.frame("ecl")
    planet = scene.body("planet", frame=ecl, position=[0.0, 1.0, 0.0], label="planet")
    s = np.arange(5.0)
    arcs = scene.trajectory_set("arcs", frame=ecl, dtype="float64")
    for angle in (0.0, 120.0, 240.0):
        a = np.radians(angle)
        arcs.add(np.column_stack([s, np.full(5, np.cos(a)), np.full(5, np.sin(a))]))
    craft = scene.trajectory_set("craft", frame=ecl, dtype="float64")
    craft.add(np.column_stack([s, 0 * s, 0 * s]), channels={"t": s})
    pace = [(0.0, 0.0), (2.0, 1.0, "through"), (6.0, 2.0, "through"), (8.0, 4.0, "through")]
    scene.clock("epoch", channels=["t"], frame_count=16, seconds=8.0, keyframes=pace)
    camera = {
        "kind": "3d",
        "keyframes": [
            ty.camera_keyframe_3d(0.0, follow={"body": "planet"}, width=2.0, azimuth=-90.0, elevation=90.0, stretch=0.0),
            ty.camera_keyframe_3d(
                4.0, follow=ty.follow(1, 0), center=[0.0, 0.1, 0.0], width=8.0, azimuth=0.0, elevation=5.0, ease="through"
            ),
            ty.camera_keyframe_3d(
                8.0, center=[0.0, 0.0, 0.0], width=20.0, height=12.0, azimuth=90.0, elevation=90.0, portrait={"width": 12.0}
            ),
        ],
    }
    reference = ty.reference(craft, 0)
    boxed = {"fill": "#0f1e29", "edge": "#31434e", "pad": 5, "radius": 5, "opacity": 0.85}
    shown = [
        ty.trajectories(arcs, "all", color="#ffe680", read_from="reference"),
        ty.trajectories(craft, head={"shape": "soft", "size": 24, "max_size": 0.5}),
        ty.body(planet, opacity=ty.keyframes((0.0, 1.0), (5.0, 1.0), (6.0, 0.0))),
        ty.label(
            "Network",
            ty.at_point(0.0, 0.0, 0.0),
            offset=(ty.keyframes((0.0, 0.0), (4.0, 30.0)), -20),
            align="center",
            size=80,
            weight="light",
            max_width=2.0,
        ),
        ty.label(["Day ", ty.clock_value(decimals=0, width=4)], ty.at_screen(0.0, 1.0), offset=(14, -14), baseline="bottom", box=boxed),
        ty.inset_box("close", color="#ffe680", min_size=20),
    ]
    scene.panel("main", frame=ecl, reference=reference, layers=shown, camera=camera)
    scene.panel(
        "close",
        frame=ecl,
        reference=reference,
        layers=[ty.body(planet)],
        camera={"kind": "2d"},
        label="Close",
        opacity=ty.keyframes((0.0, 0.0), (2.0, 0.0), (3.0, 1.0)),
        camera_switch=False,
    )
    scene.layout(ty.inset("main", "close", at=(0.2, 0.5), size=0.4, portrait={"at": [0.5, 0.2]}))
    doc = scene.to_document()

    def reading(seconds):
        at, value = np.array([k[0] for k in pace]), np.array([k[1] for k in pace])
        h, d = np.diff(at), np.diff(value) / np.diff(at)
        inner = [(3 * (h[i] + h[i + 1])) / ((2 * h[i + 1] + h[i]) / d[i] + (h[i + 1] + 2 * h[i]) / d[i + 1]) for i in range(len(d) - 1)]
        slope = np.array([0.0, *inner, 0.0])
        i = min(int(np.searchsorted(at, seconds, side="right")) - 1, len(h) - 1)
        x = (seconds - at[i]) / h[i]
        basis = [(1 + 2 * x) * (1 - x) ** 2, x * (1 - x) ** 2, x * x * (3 - 2 * x), x * x * (x - 1)]
        return float(np.dot(basis, [value[i], h[i] * slope[i], value[i + 1], h[i] * slope[i + 1]]))

    members = [
        {"index": k, "line": [[float(x), float(np.cos(np.radians(120.0 * k))), float(np.sin(np.radians(120.0 * k)))] for x in s]}
        for k in range(3)
    ]
    line = [[float(x), 0.0, 0.0] for x in s]
    axes = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
    body = {"kind": "body", "body": "planet", "position": [0.0, 1.0, 0.0]}
    cases = [
        {
            "name": f"timeline, frame {i}: the ease through goes through its keyframes with one slope on both sides, {where}",
            "source": "analytic",
            "state": doc["initial"],
            "frame_index": i,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "main": {
                        "frame": "ecl",
                        "layers": [
                            {"kind": "trajectories", "set": "arcs", "members": members},
                            {
                                "kind": "trajectories",
                                "set": "craft",
                                "members": [{"index": 0, "line": line, "head": [reading(i / 2), 0.0, 0.0]}],
                            },
                            body,
                            {"kind": "label", "position": [0.0, 0.0, 0.0]},
                            {"kind": "label", "position": None},
                            {
                                "kind": "inset_box",
                                "panel": "close",
                                "shown_panel": "close",
                                "frame": "ecl",
                                "origin": [0.0] * 3,
                                "axes": axes,
                            },
                        ],
                    },
                    "close": {"frame": "ecl", "layers": [body]},
                }
            },
        }
        for i, where in ((3, "before the first of them"), (4, "at one of them"), (9, "between two of them"), (15, "after the last of them"))
    ]
    camera_rule, keys = "camera-keyframes-3d", doc["panels"]["main"]["camera"]["keyframes"]
    layers = doc["panels"]["main"]["layers"]

    def key(**changes):
        kept = {k: v for k, v in {**keys[0], **changes}.items() if v is not None}
        return {"panels": {"main": {"camera": {"keyframes": [kept, *keys[1:]]}}}}

    def placed(**changes):
        return {"initial": {"layout": changes}}

    def written(**changes):
        return {"panels": {"main": {"layers": [*layers[:3], {**layers[3], **changes}, *layers[4:]]}}}

    rejections = [
        {"name": f"{rule}: {name}", "rule": rule, "scene": patch}
        for rule, name, patch in (
            (camera_rule, "a target that is not a body of the scene", key(follow={"body": "gone"})),
            (camera_rule, "a target in a layer that does not display trajectories", key(follow={"layer": 2, "member": 0})),
            (camera_rule, "a target that is not a member of the set", key(follow={"layer": 1, "member": 1})),
            (camera_rule, "a keyframe with neither a center nor a target", key(follow=None)),
            (camera_rule, "a negative stretch", key(stretch=-1.0)),
            (camera_rule, "a height of zero", key(height=0.0)),
            (camera_rule, "a portrait of width zero", key(portrait={"width": 0.0})),
            ("label", "an offset of three lengths", written(offset=[0.0, 0.0, 0.0])),
            ("label", "an offset that is not a number", written(offset=["left", 0.0])),
            ("label", "a max_width of zero", written(max_width=0.0)),
            ("label", "a max_width at a place on the screen", written(at={"screen": [0.5, 0.5]})),
            ("label", "a weight that is not light, normal, or bold", written(weight="heavy")),
            (
                "head",
                "a max_size of zero",
                {"panels": {"main": {"layers": [layers[0], {**layers[1], "head": {"max_size": 0.0}}, *layers[2:]]}}},
            ),
            ("scene", "a light color that is not a color", {"theme": {"light": {"#ffe680": "ochre"}}}),
            ("inset", "a place outside the area", placed(at=[1.2, 0.5])),
            ("inset", "a size of zero", placed(size=0.0)),
            ("inset", "a size above 1 in the portrait", placed(portrait={"size": 1.5})),
        )
    ]
    _write_scene("follow-camera", scene, cases, rejections)


def symbols():
    w = ContainerWriter(generator=f"pytycho {pytycho.__version__}, spec/conformance/generate.py")
    w.add_array("orbits/offsets", np.array([0, 3, 6]), dtype="uint32")
    w.add_array(
        "orbits/positions",
        np.array([[0.0, 0.0, 0.0], [1.0, 1.0, 0.0], [2.0, 0.0, 0.0], [0.0, 0.0, 0.0], [1.0, -1.0, 0.0], [2.0, 0.0, 0.0]]),
        dtype="float64",
    )
    w.add_array("orbits/t", np.array([0.0, 1.0, 2.0, 0.0, 1.0, 2.0]), dtype="float64")
    w.add_array("orbits/jacobi", np.array([3.0, 3.5]), dtype="float64")
    w.add_array("orbits/velocity", np.array([0.25, 0.75]), dtype="float64")
    query = {"set": "orbits"}
    doc = {
        "format": "tycho-scene",
        "version": "0.6",
        "requires": ["layers.label", "inputs.number", "controls.action", "panels.parameters"],
        "generator": w.generator,
        "title": "Orbits about $\\mathcal{L}_1$",
        "frames": {
            "rot": {"label": "Rotating, $\\xi$", "axes": ["Initial $x_0$", ["$\\dot{y}$", {"sub": "0"}], "$z$"], "unit": "DU"},
            "turned": {
                "label": "Turned by $\\theta$",
                "axes": ["$\\xi$", "$\\eta$", "$\\zeta$"],
                "parent": "rot",
                "rotation": {"axis": "z", "angle": 0.5},
            },
        },
        "bodies": {"b1": {"label": "Body, $m_1$", "frame": "rot", "position": [0.5, 0.0, 0.0]}},
        "trajectory_sets": {
            "orbits": {
                "label": "Orbits, $\\gamma$",
                "labels": ["Orbit $\\alpha$", "Orbit $\\beta$"],
                "frame": "rot",
                "trajectories": 2,
                "offsets": "orbits/offsets",
                "positions": "orbits/positions",
                "channels": {"t": {"array": "orbits/t", "interp": "linear", "unit": "TU"}},
                "parameters": {
                    "jacobi": {"array": "orbits/jacobi", "label": "Jacobi constant, $C$"},
                    "velocity": {"array": "orbits/velocity", "label": "Velocity, $\\dot{x}_0$", "unit": "VU"},
                },
                "periodic": False,
            }
        },
        "inputs": {
            "frame": {
                "kind": "choice",
                "values": ["rot", "turned"],
                "labels": ["Frame, $\\xi$", "Frame, $\\theta$"],
                "default": "rot",
                "scope": "per_panel",
            },
            "side": {
                "kind": "choice",
                "values": ["a", "b"],
                "labels": ["Side $\\alpha$", "Side $\\beta$"],
                "default": "a",
                "scope": "shared",
            },
            "jacobi": {"kind": "parameter", "parameter": "jacobi", "default": 3.0, "scope": "shared"},
            "angle": {"kind": "number", "min": 0.0, "max": 1.0, "default": 0.5, "scope": "shared"},
            "shown": {"kind": "toggle", "default": True, "scope": "shared"},
        },
        "clock": {
            "mode": "fraction",
            "channels": ["t", "@index"],
            "labels": ["Time, $t$", "Sample, $k$"],
            "frame_count": 101,
            "seconds": 10.0,
        },
        "panels": {
            "main": {
                "label": "Plane of $x$ and $\\dot{y}$",
                "frame": {"input": "frame"},
                "reference": {"sets": query, "member": {"input": "jacobi"}},
                "camera": {"kind": "2d", "plane": "xy"},
                "layers": [
                    {
                        "kind": "trajectories",
                        "sets": query,
                        "members": "all",
                        "reveal": "none",
                        "color": {"parameter": "velocity", "colormap": "viridis"},
                        "head": True,
                    },
                    {
                        "kind": "label",
                        "text": ["Point $\\frac{1}{2}\\lambda_\\max$ = ", {"input": "angle", "decimals": 2}],
                        "at": {"point": [0.5, 0.25, 0.0]},
                    },
                    {"kind": "label", "text": "Unknown $\\sqrt{2}$", "at": {"point": [1.0, 0.5, 0.0]}},
                    {"kind": "label", "text": "Price \\$5 and \\$6", "at": {"point": [1.5, 0.25, 0.0]}},
                    {"kind": "body", "body": "b1", "visible": {"input": "shown"}},
                    {"kind": "axes"},
                ],
            },
            "family": {
                "kind": "parameters",
                "label": "Family of $\\mathcal{L}_1$",
                "x": "jacobi",
                "y": "velocity",
                "layers": [{"sets": query, "line": True, "input": "jacobi"}],
            },
        },
        "controls": [
            {"kind": "slider", "input": "jacobi", "label": "Constant, $C$", "domain": query},
            {"kind": "slider", "input": "angle", "label": "Angle, $\\theta$"},
            {"kind": "toggle", "input": "shown", "label": "Show $m_1$"},
            {"kind": "tabs", "input": "side", "label": "Side of $\\Sigma$"},
            {"kind": "action", "label": "Go to $t_1$", "from": 0.0, "to": "first"},
            {"kind": "playback"},
        ],
        "readouts": [
            {"place": "caption", "parts": ["Time $t$ = ", {"channel": "t", "decimals": 2}, " TU"]},
            {"place": "panel", "parts": ["Speed $v$ ", {"channel": "t", "decimals": 2}]},
        ],
        "steps": [{"id": "first", "at": 5.0, "label": "First, $t_1$"}],
        "overlays": [
            {"kind": "text", "text": "Overlay $\\omega^2$", "at": [0.25, 0.95]},
            {
                "kind": "legend",
                "at": [0.02, 0.5],
                "align": "start",
                "columns": 1,
                "entries": [
                    {"label": "Shown $m_1$", "marker": {"shape": "disc", "color": "#5b8bd0"}, "toggle": "shown"},
                    {"label": ["Orbit $\\dot{x}$", {"sub": "0"}], "line": {"color": "#5b8bd0"}},
                ],
            },
        ],
        "initial": {
            "inputs": {},
            "clock": {"channel": "t"},
            "panels": {"p1": {"panel": "main"}, "p2": {"panel": "family"}},
            "layout": {"kind": "split", "dir": "row", "ratio": 0.6, "a": {"kind": "panel", "id": "p1"}, "b": {"kind": "panel", "id": "p2"}},
        },
    }
    label = {"kind": "label"}
    cases = [
        {
            "name": "symbols: labels with symbols, with an unknown command, and with a dollar sign",
            "source": "analytic",
            "state": doc["initial"],
            "frame_index": 50,
            "tolerance": 1e-12,
            "expected": {
                "panels": {
                    "p1": {
                        "frame": "rot",
                        "layers": [
                            None,
                            {**label, "position": [0.5, 0.25, 0.0]},
                            {**label, "position": [1.0, 0.5, 0.0]},
                            {**label, "position": [1.5, 0.25, 0.0]},
                            {"kind": "body", "body": "b1", "position": [0.5, 0.0, 0.0]},
                            None,
                        ],
                    }
                }
            },
        }
    ]
    write("symbols", doc, w, cases)


def colors():
    ty = pytycho
    scene = ty.Scene(title="Named colors")
    plane = scene.frame("plane", unit="DU")
    x = np.linspace(-1.0, 1.0, 5)
    legs = []
    for k, offset in enumerate((-0.6, -0.2, 0.2, 0.6)):
        leg = scene.trajectory_set(f"leg-{k}", frame=plane, dtype="float64")
        leg.add(
            np.column_stack([x, np.full(5, offset)]),
            channels={"t": np.linspace(0.0, 4.0, 5), "vx": np.ones(5), "vy": np.full(5, 0.5)},
            parameters={"rank": float(k)},
        )
        leg.describe("t", interp="linear", unit="TU")
        legs.append(leg)
    earth = scene.body("earth", label="Earth", frame=plane, position=[-1.0, 0.0, 0.0], color="earth")
    moon = scene.body("moon", label="Moon", frame=plane, position=[1.0, 0.0, 0.0], color="moon")
    shown = scene.toggle("shown", default=True)
    scene.clock("epoch", channels=["t"], frame_count=5, range=(0.0, 4.0))
    layers = [
        ty.trajectories(legs[0], color="stable", head={"color": "text", "edge": "gray", "glow": {"channel": "vx", "color": "error"}}),
        ty.trajectories(legs[1], color=ty.threshold_color("t", [2.0], ["text", "unstable"]), fill={"base": -0.4, "color": "center"}),
        ty.trajectories(legs[2], color={"parameter": "rank", "colormap": ["stable", "gray", "text"], "range": (0.0, 3.0)}),
        ty.points(legs[3], marker=ty.marker("disc", size=8, color="center", edge="text")),
        ty.arrow(legs[3], ("vx", "vy"), scale=0.2, color="mars"),
        ty.label(
            "Unstable",
            ty.at_point(0.0, 0.4),
            offset=(40.0, -10.0),
            color="unstable",
            box={"fill": "gray", "edge": "text"},
            leader={"color": "error"},
        ),
        ty.body(earth),
        ty.body(moon),
    ]
    scene.panel("main", frame=plane, reference=ty.reference(legs[0], 0), layers=layers)
    surface = {"kind": "rational_s", "period": 1.0, "x": [-2.0, 2.0], "y": [-2.0, 2.0], "resolution": [9, 9]}
    look = {
        "colormap": ["center", "sun"],
        "grooves": {"color": "text", "opacity": 0.5},
        "roc": {"color": "stable"},
        "slices": {"continuous": {"color": "center", "divergent_color": "error"}, "discrete": {"color": "gray"}},
    }
    lines = ty.morph(
        alpha=0.0,
        period=1.0,
        items=[ty.morph_line([-3.0, -1.0], [-3.0, 1.0], color="unstable"), ty.morph_region([2.2, 3.0], [-1.0, 1.0], color="center")],
    )
    for name, pole, others in (("surface", -0.5, [lines]), ("divergent", 0.5, [])):
        poles = scene.points_2d(f"poles-{name}", default=[[pole, 0.0]], min_points=1, max_points=6, bounds=[[-1.0, 1.0], [-1.0, 1.0]])
        layers = [ty.surface({**surface, "poles": poles}, **look), *others]
        scene.panel(name, frame=plane, reference=ty.reference(legs[0], 0), camera={"kind": "3d"}, layers=layers)
    scene.toggle_control(shown, label="Shown", color="stable")
    scene.legend(
        [
            ty.entry("Stable", line={"color": "stable"}, toggle=shown),
            ty.entry("Earth", marker=ty.marker("disc", color="earth", edge="text")),
            ty.entry("Family", colormap=["stable", "unstable"]),
            ty.entry("Bodies", colors=["earth", "moon"]),
        ],
        at=(0.25, 0.85),
        columns=2,
        color="gray",
    )
    scene.text("Overlay", at=(0.5, 0.05), color="unstable")
    scene.show("p1", panel="main")
    scene.show("p2", panel="surface")
    scene.show("p3", panel="divergent")
    scene.layout(ty.split("row", 0.5, "p1", ty.split("col", 0.5, "p2", "p3")))
    doc = scene.to_document()
    cases = [
        {
            "name": "colors: a scene whose colors are names of the list is read, and the names do not change its geometry",
            "source": "analytic",
            "state": doc["initial"],
            "frame_index": 0,
            "tolerance": TOL,
            "expected": {
                "panels": {
                    "p1": {
                        "frame": "plane",
                        "layers": [
                            *[None] * 6,
                            {"kind": "body", "body": "earth", "position": [-1.0, 0.0, 0.0]},
                            {"kind": "body", "body": "moon", "position": [1.0, 0.0, 0.0]},
                        ],
                    }
                }
            },
        }
    ]
    surface_layer = doc["panels"]["surface"]["layers"][0]

    def body(color):
        return {"bodies": {"earth": {"color": color}}}

    def main_layer(k, patch):
        found = doc["panels"]["main"]["layers"]
        return {"panels": {"main": {"layers": [*found[:k], {**found[k], **patch}, *found[k + 1 :]]}}}

    rejections = [
        {"name": "colors: the color of a body is not a name of the list", "rule": "body", "scene": body("teal")},
        {"name": "colors: a name of the list is written with a capital letter", "rule": "body", "scene": body("Earth")},
        {"name": "colors: the color of a body is a name that every object of JavaScript has", "rule": "body", "scene": body("constructor")},
        {
            "name": "colors: a color by thresholds has a name that is not of the list",
            "rule": "timeline",
            "scene": main_layer(1, {"color": {"channel": "t", "thresholds": [2.0], "colors": ["gray", "teal"]}}),
        },
        {
            "name": "colors: a colormap has a name that is not of the list",
            "rule": "panel",
            "scene": main_layer(2, {"color": {"parameter": "rank", "colormap": ["stable", "teal"]}}),
        },
        {
            "name": "colors: the region of convergence of a surface has a name that is not of the list",
            "rule": "surface",
            "scene": {"panels": {"surface": {"layers": [{**surface_layer, "roc": {"color": "teal"}}]}}},
        },
        {
            "name": "colors: the text of a legend has a name that is not of the list",
            "rule": "timeline",
            "scene": {"overlays": [{**doc["overlays"][0], "color": "teal"}]},
        },
        {"name": "colors: a color of the theme is a name", "rule": "scene", "scene": {"theme": {"foreground": "text"}}},
    ]
    _write_scene("colors", scene, cases, rejections)


def main():
    rotating_loop()
    epoch_clock()
    two_panels()
    edge_fraction()
    edge_epoch()
    revolutions()
    read_from_reference()
    read_from_reference_revolutions()
    read_from_reference_epoch()
    arrows()
    arrows_revolutions()
    inset_boxes()
    timeline()
    containers()
    complex_domains()
    parameter_panel()
    true_size()
    body_trajectory()
    trail_origins()
    views()
    inner_views()
    view_toggles()
    view_values()
    view_list()
    light()
    stars()
    date()
    legend_toggles()
    lagrange()
    pair_frame()
    trail_start()
    wide_camera()
    follow_camera()
    symbols()
    colors()


if __name__ == "__main__":
    main()
