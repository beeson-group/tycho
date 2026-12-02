"""Tests for TyCHO 0.6 complex-domain evaluators, builders, and validations."""

from __future__ import annotations

import json
import math
from pathlib import Path
from typing import Any

import numpy as np
import pytest

import pytycho as ty
from pytycho._complex import (
    companion_system,
    conformal_exp,
    eval_rational_s,
    eval_rational_z,
    eval_time_response,
    impulse_invariant_z,
    map_height,
    zeta,
)
from pytycho._evaluate import evaluate


def _eval_poly(coeffs: list[complex], z: complex) -> complex:
    acc = 0j
    for c in reversed(coeffs):
        acc = acc * z + c
    return acc


def test_conformal_exp_endpoints():
    for u, v, period in [(-1.5, 2.0, 0.8), (0.5, -3.1, 1.3), (0.0, 0.0, 2.0)]:
        x0, y0 = conformal_exp(u, v, 0.0, period)
        assert math.isclose(x0, u, abs_tol=1e-12)
        assert math.isclose(y0, v, abs_tol=1e-12)
        x1, y1 = conformal_exp(u, v, 1.0, period)
        z = np.exp((u + 1j * v) * period)
        assert math.isclose(x1, float(z.real), rel_tol=1e-12, abs_tol=1e-12)
        assert math.isclose(y1, float(z.imag), rel_tol=1e-12, abs_tol=1e-12)


@pytest.mark.parametrize(
    ("name", "poles", "zeros", "gain", "period", "exact_fn"),
    [
        ("exp(-at)", [(-0.8, 0.0)], [], 1.0, 0.7, lambda z, t: z / (z - np.exp(-0.8 * t))),
        ("u(t)", [(0.0, 0.0)], [], 1.0, 0.9, lambda z, _t: z / (z - 1.0)),
        ("t", [(0.0, 0.0), (0.0, 0.0)], [], 1.0, 0.8, lambda z, t: (t * z) / (z - 1.0) ** 2),
        ("t^2/2", [(0.0, 0.0), (0.0, 0.0), (0.0, 0.0)], [], 1.0, 0.6, lambda z, t: (t**2 * z * (z + 1.0)) / (2.0 * (z - 1.0) ** 3)),
        (
            "cos(at)",
            [(0.0, 1.4), (0.0, -1.4)],
            [(0.0, 0.0)],
            1.0,
            0.5,
            lambda z, t: (z * (z - math.cos(1.4 * t))) / (z**2 - 2.0 * math.cos(1.4 * t) * z + 1.0),
        ),
        (
            "sin(at)",
            [(0.0, 1.4), (0.0, -1.4)],
            [],
            1.4,
            0.5,
            lambda z, t: (z * math.sin(1.4 * t)) / (z**2 - 2.0 * math.cos(1.4 * t) * z + 1.0),
        ),
        (
            "e^(-at)sin(bt)",
            [(-0.5, 1.8), (-0.5, -1.8)],
            [],
            1.8,
            0.65,
            lambda z, t: (np.exp(-0.5 * t) * math.sin(1.8 * t) * z) / (z**2 - 2.0 * np.exp(-0.5 * t) * math.cos(1.8 * t) * z + np.exp(-t)),
        ),
        (
            "e^(-at)cos(bt)",
            [(-0.5, 1.8), (-0.5, -1.8)],
            [(-0.5, 0.0)],
            1.0,
            0.65,
            lambda z, t: (
                (z * (z - np.exp(-0.5 * t) * math.cos(1.8 * t))) / (z**2 - 2.0 * np.exp(-0.5 * t) * math.cos(1.8 * t) * z + np.exp(-t))
            ),
        ),
    ],
)
def test_impulse_invariant_matches_hlt_table(name, poles, zeros, gain, period, exact_fn):
    res = impulse_invariant_z(poles, zeros, gain, period)
    z_poles = [complex(r, i) for r, i in res["z_poles"]]
    z_num = [complex(r, i) for r, i in res["z_num"]]
    for z in (1.3 + 0.7j, -0.8 + 1.4j, 0.4 - 0.9j):
        num = _eval_poly(z_num, z)
        den = 1.0 + 0j
        for p in z_poles:
            den *= z - p
        got = num / den
        want = exact_fn(z, period)
        assert abs(got - want) < 1e-10, f"{name}: mismatch at z={z}: got {got}, want {want}"
        assert math.isclose(eval_rational_z(res["z_poles"], res["z_num"], z.real, z.imag), abs(want), rel_tol=1e-10)


def test_companion_system_and_time_response():
    with pytest.raises(ValueError, match="at least one pole"):
        companion_system([], [], 1.0)
    with pytest.raises(ValueError, match="proper rational"):
        companion_system([-1.0 + 0j], [0j, -2.0 + 0j], 1.0)

    resp = eval_time_response([(-0.5, 1.8), (-0.5, -1.8)], [], 1.8, 0.5, t_max=4.0, n_cont=41)
    assert len(resp["t"]) == 41
    for t_val, f_val in zip(resp["t"], resp["f"], strict=True):
        want = math.exp(-0.5 * t_val) * math.sin(1.8 * t_val)
        assert math.isclose(f_val, want, abs_tol=1e-10)
    for tk, fk in zip(resp["tk"], resp["fk"], strict=True):
        want = math.exp(-0.5 * tk) * math.sin(1.8 * tk)
        assert math.isclose(fk, want, abs_tol=1e-10)

    mag_s = eval_rational_s([(-1.0, 0.0)], [], 2.0, 0.0, 0.0)
    assert math.isclose(mag_s, 2.0, rel_tol=1e-12)
    h = map_height(10.0, "linear", (4.0, 0.45), height_scale=0.5, grow=0.5)
    assert math.isclose(h, 1.0, rel_tol=1e-3)


def test_06_builders_and_validation_errors():
    scene = ty.Scene("test")
    f = scene.frame("s")
    ts = scene.trajectory_set("pts", frame=f)
    ts.add(np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]]), channels={"t": np.array([0.0, 1.0])})
    ts.describe("t")
    scene.clock("epoch", channels=["t"], range=[0.0, 1.0], frame_count=10, seconds=2.0)

    with pytest.raises(ty.SceneError, match="number-input"):
        scene.number("bad_step", min=0.0, max=1.0, step=0.0, default=0.5)
    with pytest.raises(ty.SceneError, match="number-input"):
        scene.number("bad_default", min=0.0, max=1.0, default=2.0)
    with pytest.raises(ty.SceneError, match=r"^morph: a morph period is 0.0, not positive"):
        ty.morph(alpha=0.0, period=0.0, items=[])
    with pytest.raises(ty.SceneError, match="points-2d"):
        scene.points_2d("bad_pts", default=[[0.0, 0.0], [1.0, 0.0]], min_points=3, max_points=4)

    p = scene.points_2d("p", default=[[-0.5, 0.0]])
    n = scene.number("T", min=0.1, max=2.0, default=1.0)
    tog = scene.toggle("vis", default=True)
    scene.step("start", 0.0)
    bad_action_scene = ty.Scene("bad_action")
    bf = bad_action_scene.frame("s")
    bts = bad_action_scene.trajectory_set("pts", frame=bf)
    bts.add(np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]]), channels={"t": np.array([0.0, 1.0])})
    bts.describe("t")
    bad_action_scene.clock("epoch", channels=["t"], range=[0.0, 1.0], frame_count=10, seconds=2.0)
    bad_action_scene.panel("main", frame=bf, reference=ty.reference(ty.by_id("pts"), 0), layers=[])
    bad_action_scene.show("main")
    bad_action_scene.action_control("Replay", "missing_step", 1.0)
    with pytest.raises(ty.SceneError, match="action-control"):
        bad_action_scene.to_document()
    scene.action_control("Go", "start", 1.0, show_range=(0.0, 2.0))
    scene.toggle_control(tog, label="V", color="#b06ef3", show_range=(0.0, 1.0))
    scene.readout("caption", ty.roc_status(p, n))

    scene.panel(
        "main",
        frame=f,
        reference=ty.reference(ty.by_id("pts"), 0),
        layers=[
            ty.morph(
                alpha=0.5,
                period=n,
                items=[
                    ty.morph_line((-1, 0), (1, 0)),
                    ty.morph_region([-2, 0], [-1, 1], reveal=ty.keyframes((0.0, 0.0), (1.0, 1.0)), reveal_origin=(-1.0, 0.0)),
                ],
            ),
            ty.surface(
                {"kind": "rational_s", "poles": p, "x": [-2.0, 2.0], "y": [-2.0, 2.0]},
                slices={"continuous": {"visible": tog}, "clip": True},
            ),
        ],
    )
    scene.show("main")
    doc = scene.to_document()
    assert doc["version"] == "0.6"
    assert {"inputs.number", "inputs.points_2d", "layers.morph", "layers.surface", "controls.action"}.issubset(doc["requires"])

    bad_origin = ty.Scene("bad_origin")
    bf2 = bad_origin.frame("s")
    bts2 = bad_origin.trajectory_set("pts", frame=bf2)
    bts2.add(np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]]), channels={"t": np.array([0.0, 1.0])})
    bts2.describe("t")
    bad_origin.clock("epoch", channels=["t"], range=[0.0, 1.0], frame_count=10, seconds=2.0)
    with pytest.raises(ty.SceneError, match="reveal_origin"):
        bad_origin.panel(
            "main",
            frame=bf2,
            reference=ty.reference(ty.by_id("pts"), 0),
            layers=[ty.morph(alpha=0.0, period=1.0, items=[ty.morph_region([-1, 0], [-1, 1], reveal_origin=[0.0])])],
        )

    bad_clip = ty.Scene("bad_clip")
    bf3 = bad_clip.frame("s")
    bts3 = bad_clip.trajectory_set("pts", frame=bf3)
    bts3.add(np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]]), channels={"t": np.array([0.0, 1.0])})
    bts3.describe("t")
    bad_clip.clock("epoch", channels=["t"], range=[0.0, 1.0], frame_count=10, seconds=2.0)
    p3 = bad_clip.points_2d("p", default=[[-0.5, 0.0]])
    with pytest.raises(ty.SceneError, match="clip"):
        bad_clip.panel(
            "main",
            frame=bf3,
            reference=ty.reference(ty.by_id("pts"), 0),
            layers=[ty.surface({"kind": "rational_s", "poles": p3, "x": [-2, 2], "y": [-2, 2]}, slices={"clip": "yes"})],
        )


def _surface_scene(poles=((-0.5, 0.0),), zeros=None, *, source="rational_s", poles_kwargs=None, zeros_kwargs=None):
    """A scene with one rational surface over the inputs ``poles`` and ``zeros``, and these two inputs."""
    scene = ty.Scene("surface")
    f = scene.frame("s")
    ts = scene.trajectory_set("pts", frame=f)
    ts.add(np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]]), channels={"t": np.array([0.0, 1.0])})
    ts.describe("t")
    scene.clock("epoch", channels=["t"], range=[0.0, 1.0], frame_count=10, seconds=2.0)
    p = scene.points_2d("poles", default=[list(pt) for pt in poles], **(poles_kwargs or {}))
    src = {"kind": source, "poles": p, "x": [-2.0, 2.0], "y": [-2.0, 2.0]}
    z = None
    if zeros is not None:
        z = scene.points_2d("zeros", default=[list(pt) for pt in zeros], **(zeros_kwargs or {}))
        src["zeros"] = z
    if source == "rational_z":
        src["period"] = 1.0
    scene.panel("main", frame=f, reference=ty.reference(ty.by_id("pts"), 0), layers=[ty.surface(src)])
    scene.show("main")
    return scene, p, z


@pytest.mark.parametrize(
    ("poles", "zeros", "kwargs", "message"),
    [
        ((), None, {}, r"surface: .*poles.*0 points"),
        ([(-0.1 * k, 0.0) for k in range(1, 8)], None, {"poles_kwargs": {"max_points": 8}}, r"surface: .*poles.*7 points"),
        (((-0.5, 0.0),), ((0.0, 0.0), (1.0, 0.0)), {}, r"surface: .*2 zeros and 1 poles"),
        ([(-0.1 * k, 0.0) for k in range(1, 7)], [(0.1 * k, 0.0) for k in range(1, 7)], {}, r"surface: .*zeros.*6 points"),
    ],
)
def test_the_writer_rejects_a_rational_surface_whose_defaults_the_evaluators_reject(poles, zeros, kwargs, message):
    scene, _, _ = _surface_scene(poles, zeros, **kwargs)
    with pytest.raises(ty.SceneError, match=message):
        scene.to_document()


def test_a_preset_of_a_points_2d_control_is_a_proper_rational_function_within_the_counts_of_its_inputs():
    scene, p, z = _surface_scene(((-0.5, 0.0),), (), poles_kwargs={"max_points": 2})
    improper = {"id": "a", "label": "A", "poles": [[-1, 0]], "zeros": [[0, 0], [1, 0]]}
    with pytest.raises(ty.SceneError, match=r"control: preset 'a' has 2 zeros and 1 poles"):
        scene.points_2d_control(p, label="Poles", secondary_input=z, presets=[improper])
    scene.points_2d_control(p, label="Poles", secondary_input=z, presets=[{"id": "b", "label": "B", "poles": [[-1, 0], [-2, 0], [-3, 0]]}])
    with pytest.raises(ty.SceneError, match=r"control: .*preset 'b'.*3 poles.*\[0, 2\]"):
        scene.to_document()


def test_points_2d_takes_numpy_arrays():
    scene, p, _ = _surface_scene(np.array([[-0.5, 0.25], [-0.5, -0.25]]))
    assert scene.to_document()["inputs"]["poles"]["default"] == [[-0.5, 0.25], [-0.5, -0.25]]
    scene.points_2d_control(p, label="Poles", presets=[{"id": "a", "label": "A", "poles": np.array([[-1.0, 0.0]])}])
    assert scene.to_document()["controls"][0]["presets"][0]["poles"] == [[-1.0, 0.0]]


def test_an_array_of_a_surface_grid_is_finite_at_the_dtype_it_is_stored_in():
    scene = ty.Scene("grid")
    with pytest.raises(ty.SceneError, match=r"finite-number: grid array 'big' has non-finite values as float32"):
        scene.array("big", np.full((2, 2), 1e39))
    assert scene.array("big", np.full((2, 2), 1e39), dtype="float64") == "big"


def test_a_points_2d_input_does_not_take_a_conjugate_lock_which_belongs_to_the_control():
    scene = ty.Scene("lock")
    lock: dict[str, Any] = {"conjugate_lock": True}
    with pytest.raises(TypeError):
        scene.points_2d("poles", default=[[-0.5, 0.0]], **lock)


ZETA_TERMS = 40


@pytest.mark.parametrize(
    ("s", "exact", "tolerance"),
    [
        (2.0 + 0.0j, math.pi**2 / 6.0, 1e-12),
        (0.0 + 0.0j, -0.5, 1e-12),
        (-1.0 + 0.0j, -1.0 / 12.0, 1e-12),
        (-2.0 + 0.0j, 0.0, 1e-12),
        (0.5 + 14.134725141734693j, 0.0, 1e-9),
        (0.5 + 21.022039638771555j, 0.0, 1e-9),
    ],
)
def test_the_truncated_zeta_matches_its_known_values(s, exact, tolerance):
    assert abs(zeta(s, ZETA_TERMS) - exact) < tolerance


def test_the_truncated_zeta_converges_with_its_terms_away_from_the_pole():
    s = complex(-0.5, 6.0)
    errors = [abs(zeta(s, n) - zeta(s, 80)) for n in (4, 8, 16, 32)]
    assert errors == sorted(errors, reverse=True)
    assert errors[-1] < 1e-9


def test_the_truncated_zeta_has_no_value_at_its_pole():
    with pytest.raises(ValueError, match="pole"):
        zeta(1.0 + 0.0j, ZETA_TERMS)


def _zeta_scene(alpha, items, **layer):
    """Evaluates a zeta morph layer of ``items`` at the start of the clock, in a scene that holds nothing else."""
    scene = ty.Scene("zeta")
    f = scene.frame("s")
    ts = scene.trajectory_set("pts", frame=f)
    ts.add(np.array([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]]), channels={"t": np.array([0.0, 1.0])})
    ts.describe("t")
    scene.clock("epoch", channels=["t"], range=[0.0, 1.0], frame_count=10, seconds=2.0)
    morph = ty.morph(map="zeta", terms=ZETA_TERMS, alpha=alpha, items=items, **layer)
    scene.panel("main", frame=f, reference=ty.reference(ty.by_id("pts"), 0), layers=[morph])
    scene.show("main")
    state = {"inputs": {}, "clock": {"channel": "t"}, "panels": {"p": {"panel": "main"}}, "layout": {"kind": "panel", "id": "p"}}
    return evaluate(scene.to_document(), scene.to_container(), state, 0)["panels"]["p"]["layers"][0]


def test_a_zeta_morph_runs_from_the_plane_to_the_values_of_zeta():
    s = [complex(-1.5, 3.0), complex(0.5, 14.134725141734693), complex(2.0, -2.0)]
    items = [
        ty.morph_line((-1.5, 3.0), (2.0, -2.0), samples=2),
        ty.morph_line((0.5, 14.134725141734693), (0.5, 14.134725141734693), samples=2),
    ]
    start = _zeta_scene(0.0, items)
    assert start["items"][0]["points"][0][:2] == pytest.approx([-1.5, 3.0], abs=1e-12)
    end = _zeta_scene(1.0, items)
    for point, value in zip(end["items"][0]["points"], (zeta(s[0], ZETA_TERMS), zeta(s[2], ZETA_TERMS)), strict=True):
        assert point[:2] == pytest.approx([value.real, value.imag], abs=1e-12)
    assert end["items"][1]["points"][0][:2] == pytest.approx([0.0, 0.0], abs=1e-9)
    half = _zeta_scene(0.5, items)
    expect = 0.5 * s[0] + 0.5 * zeta(s[0], ZETA_TERMS)
    assert half["items"][0]["points"][0][:2] == pytest.approx([expect.real, expect.imag], abs=1e-12)


def test_a_zeta_morph_reads_the_terms_and_has_no_period():
    items = [ty.morph_line((-1.0, 2.0), (1.0, 2.0), samples=2)]
    assert ty.morph(map="zeta", terms=24, alpha=0.0, items=items)["terms"] == 24
    with pytest.raises(ty.SceneError, match="period"):
        ty.morph(map="zeta", terms=24, alpha=0.0, period=1.0, items=items)
    with pytest.raises(ty.SceneError, match="terms"):
        ty.morph(map="zeta", alpha=0.0, items=items)
    with pytest.raises(ty.SceneError, match="terms"):
        ty.morph(map="zeta", terms=0, alpha=0.0, items=items)
    with pytest.raises(ty.SceneError, match="terms"):
        ty.morph(map="conformal_exp", terms=24, alpha=0.0, period=1.0, items=items)
    with pytest.raises(ty.SceneError, match="period"):
        ty.morph(map="conformal_exp", alpha=0.0, items=items)
    with pytest.raises(ty.SceneError, match="Nyquist"):
        ty.morph(map="zeta", terms=24, alpha=0.0, items=[ty.morph_line((ty.nyquist(1), 0.0), (1.0, 0.0))])


def test_a_zeta_morph_rejects_a_sample_at_the_pole():
    # the writer rejects it, and the evaluators do too, which the corpus tests with scenes that the writer would not write
    with pytest.raises(ty.SceneError, match="pole"):
        _zeta_scene(1.0, [ty.morph_line((0.0, 0.0), (2.0, 0.0), samples=3)])


def test_the_truncated_zeta_has_no_value_where_the_denominator_of_the_sum_is_nearly_zero():
    # the points s = 1 + 2 pi j k / ln 2 are zeros of 1 - 2^(1 - s), where the sum is 0 divided by 0
    s_k = complex(1.0, 2.0 * math.pi / math.log(2.0))
    for s in (s_k, s_k + 5e-5, s_k - 5e-5j):
        with pytest.raises(ValueError, match="pole"):
            zeta(s, 30)
    assert math.isfinite(abs(zeta(s_k + 3e-4, 30)))


def test_the_truncated_zeta_takes_up_to_400_terms():
    items = [ty.morph_line((-1.0, 2.0), (1.0, 2.0), samples=2)]
    assert ty.morph(map="zeta", terms=400, alpha=0.0, items=items)["terms"] == 400
    with pytest.raises(ty.SceneError, match="terms"):
        ty.morph(map="zeta", terms=401, alpha=0.0, items=items)
    assert math.isfinite(abs(zeta(complex(0.5, 14.0), 400)))
    with pytest.raises(ValueError, match="terms"):
        zeta(complex(0.5, 14.0), 401)


@pytest.mark.parametrize(
    ("change", "valid"),
    [
        ({}, True),
        ({"terms": 400}, True),
        ({"terms": 401}, False),
        ({"terms": 0}, False),
        ({"terms": 2.5}, False),
        ({"terms": None}, False),
        ({"period": 1.0}, False),
        ({"map": "conformal_exp", "terms": None, "period": 1.0}, True),
        ({"map": "conformal_exp", "terms": None}, False),
        ({"map": "conformal_exp", "period": 1.0}, False),
    ],
)
def test_the_schema_ties_the_keys_of_a_morph_layer_to_its_map(change, valid):
    jsonschema = pytest.importorskip("jsonschema")
    root = Path(__file__).resolve().parent.parent
    schema = json.loads((root / "spec" / "scene.schema.json").read_text(encoding="utf-8"))
    doc = json.loads((root / "spec" / "conformance" / "complex-domains" / "scene.tys").read_text(encoding="utf-8"))
    layer = doc["panels"]["zeta"]["layers"][0]
    layer.update(change)
    for key in [key for key, value in layer.items() if value is None]:
        del layer[key]
    errors = list(jsonschema.Draft202012Validator(schema).iter_errors(doc))
    assert (errors == []) is valid


@pytest.mark.parametrize(
    ("terms", "start", "end"),
    [
        (30, (0.0, 0.0), (2.0, 0.0)),
        (30, (1.0, 2.0 * math.pi / math.log(2.0)), (2.0, 2.0 * math.pi / math.log(2.0))),
        (30, (1.0 + 5e-5, 2.0 * math.pi / math.log(2.0)), (2.0, 2.0 * math.pi / math.log(2.0))),
        (400, (-800.0, 0.0), (-799.0, 0.0)),
        (400, (-2000.0, 0.0), (-1999.0, 0.0)),
        (400, (-100.0, 3.0), (-99.0, 3.0)),
    ],
)
def test_the_writer_rejects_a_zeta_sample_that_the_evaluators_reject(terms, start, end):
    line = ty.morph_line(start, end, samples=3)
    with pytest.raises(ty.SceneError, match=r"^morph: .*no value"):
        ty.morph(map="zeta", terms=terms, alpha=0.0, items=[line])
    # a toggle that hides the item does not let it through, and a region is checked at each of its vertices
    scene = ty.Scene("hidden")
    toggle = scene.toggle("extra", default=False)
    with pytest.raises(ty.SceneError, match="no value"):
        ty.morph(map="zeta", terms=terms, alpha=0.0, items=[ty.morph_line(start, end, samples=3, visible=toggle)])
    with pytest.raises(ty.SceneError, match="no value"):
        ty.morph(map="zeta", terms=terms, alpha=0.0, items=[ty.morph_region((start[0], end[0]), (start[1], end[1] + 1.0), samples=(2, 2))])


def test_the_truncated_zeta_has_no_value_where_its_bound_is_not_finite_or_above_1e12():
    for s, terms in ((complex(-800.0, 0.0), 400), (complex(-2000.0, 0.0), 400), (complex(-150.0, 3.0), 400), (complex(-100.0, 3.0), 400)):
        with pytest.raises(ValueError, match="no value"):
            zeta(s, terms)
    # the cancelled sum was 7e29 at -21.08 for 400 terms, which is rounding noise, and the bound M of rule `morph` is far above 1e12 there
    with pytest.raises(ValueError, match="no value"):
        zeta(complex(-21.08, 0.0), 400)
    assert abs(zeta(complex(-9.23, 0.0), 40)) < 1e12
    # the denominator overflows at -2000, however few the terms are
    with pytest.raises(ValueError, match="no value"):
        zeta(complex(-2000.0, 0.0), 1)


@pytest.mark.parametrize(
    ("terms", "last", "first"),
    [(40, -10.0, -10.2), (100, -7.2, -7.4), (400, -4.8, -5.0)],
)
def test_the_truncated_zeta_has_a_value_down_to_a_real_part_that_the_terms_set(terms, last, first):
    # on the real axis, M of rule `morph` passes 1e12 near -10.1 for 40 terms, near -7.3 for 100, and near -4.9 for 400
    assert math.isfinite(abs(zeta(complex(last, 0.0), terms)))
    with pytest.raises(ValueError, match="no value"):
        zeta(complex(first, 0.0), terms)
