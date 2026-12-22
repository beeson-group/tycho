from __future__ import annotations

import importlib.util
import json
import shutil
import subprocess
from pathlib import Path

import numpy as np
import pytest

from pytycho.container import Container

ROOT = Path(__file__).resolve().parents[1]
HERE = ROOT / "observer" / "catalog"
SAMPLE = HERE / "sample"
INPUT = HERE / "periodic-orbit-catalog-input.tyd"
MODULE = HERE / "parameter-panel.js"
REAL = ("earth-moon/lyapunov/L1", "earth-moon/lyapunov/L2", "earth-moon/lyapunov/L3", "earth-moon/dro")
KINDS = {"tangent", "doubling", "tripling", "quadrupling"}

pytestmark = pytest.mark.skipif(shutil.which("node") is None, reason="needs Node.js to run the rule of the parameter panel")


def _load(name: str, path: Path):
    spec = importlib.util.spec_from_file_location(name, path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


bifurcations = _load("observer_catalog_bifurcations", HERE / "bifurcations.py")


def _in_and_out_of_plane(state: np.ndarray, period: np.ndarray, mu: float) -> np.ndarray:
    nu = bifurcations.indices(state, period, mu)
    nu[:, 0], nu[:, 1] = np.real(nu[:, 0] + nu[:, 1] - nu[:, 2]), nu[:, 2]
    return nu[:, :2]


def _case(nu: np.ndarray, jacobi: np.ndarray, pieces: list[int], stability: np.ndarray | None) -> tuple[dict, list]:
    marks = sorted(
        (at, kind, index == 1) for index in (0, 1) for at, kind in bifurcations.crossings(nu, jacobi, pieces, stability, index=index)
    )
    given = {
        "inPlane": np.real(nu[:, 0]).tolist(),
        "outOfPlane": np.real(nu[:, 1]).tolist(),
        "jacobi": jacobi.tolist(),
        "pieces": pieces,
        **({} if stability is None else {"stability": stability.tolist()}),
    }
    return given, [list(mark) for mark in marks]


def _marks_in_javascript(cases: list[dict]) -> list:
    marks = "(c) => bifurcations(c).map((b) => [b.at, b.type, b.outOfPlane])"
    script = f"{MODULE.read_text(encoding='utf-8')}\nprocess.stdout.write(JSON.stringify({json.dumps(cases)}.map({marks})));\n"
    result = subprocess.run(["node", "--input-type=module"], input=script, text=True, capture_output=True, check=False)
    assert result.returncode == 0, result.stderr
    return json.loads(result.stdout)


def test_the_rule_in_javascript_finds_the_marks_of_the_python_rule_on_the_sample_families_while_their_members_grow():
    cases, expected = [], []
    for path in sorted(SAMPLE.glob("earth-moon_*.json")):
        answer = json.loads(path.read_text(encoding="utf-8"))
        rows = np.array(answer["data"], dtype=float)
        nu = _in_and_out_of_plane(rows[:, :6], rows[:, 7], float(answer["system"]["mass_ratio"]))
        for count in range(1, len(rows) + 1):
            for stability in (rows[:count, 8], None):
                for pieces in ([], [count // 2]):
                    given, marks = _case(nu[:count], rows[:count, 6], pieces, stability)
                    cases.append(given)
                    expected.append(marks)
    found = _marks_in_javascript(cases)
    assert found == expected
    assert {kind for marks in expected for _, kind, _ in marks} == KINDS
    assert {out_of_plane for marks in expected for _, _, out_of_plane in marks} == {False, True}


def test_the_rule_in_javascript_leaves_out_what_the_python_rule_leaves_out_in_a_family_with_members_that_failed():
    s = np.linspace(0.0, 1.0, 60)
    nu = np.column_stack([1.6 - 3.2 * s, 0.4 + 1.5 * np.sin(7 * s)]).astype(complex)
    nu[[9, 33], 0] = np.nan
    nu[41, 1] = np.nan
    jacobi = 3.0 - (s - 0.39) ** 2
    stability = bifurcations.catalog_index(nu)
    stability[26:30] *= 1.5
    cases, expected = zip(*(_case(nu, jacobi, pieces, given) for pieces in ([], [24, 48]) for given in (stability, None)), strict=True)
    assert _marks_in_javascript(list(cases)) == list(expected)
    assert all(expected)
    assert {kind for marks in expected for _, kind, _ in marks} == {"fold", *KINDS}
    assert len({json.dumps(marks) for marks in expected}) == len(expected)


@pytest.mark.skipif(not INPUT.is_file(), reason=f"{INPUT} is missing. Download it with `uv run python observer/build.py --fetch`")
@pytest.mark.parametrize("key", REAL)
def test_the_rule_in_javascript_finds_the_marks_of_the_python_rule_on_a_planar_family_of_the_catalog(processes, key):
    data = Container.read(INPUT)
    branch = next(b for b in data.meta["catalog"]["branches"] if b["key"] == key)
    system = next(s for s in data.meta["catalog"]["systems"] if s["id"] == branch["system"])
    state, period = data.array(f"{key}/state"), data.array(f"{key}/period")
    members = [slice(k, None, 4) for k in range(4)]
    parts = processes.map(_in_and_out_of_plane, [state[k] for k in members], [period[k] for k in members], [system["mass_ratio"]] * 4)
    nu = np.empty((len(state), 2), dtype=complex)
    for k, part in zip(members, parts, strict=True):
        nu[k] = part
    given, marks = _case(nu, data.array(f"{key}/jacobi"), [int(i) for i in branch["pieces"]], data.array(f"{key}/stability"))
    assert _marks_in_javascript([given]) == [marks]
    assert len(marks) > 2


def test_each_kind_of_bifurcation_has_a_marker_shape_of_its_own_that_the_legend_of_the_runtime_draws():
    script = f"{MODULE.read_text(encoding='utf-8')}\nprocess.stdout.write(JSON.stringify(BIFURCATION));\n"
    result = subprocess.run(["node", "--input-type=module"], input=script, text=True, capture_output=True, check=False)
    assert result.returncode == 0, result.stderr
    kinds = json.loads(result.stdout)
    shapes = [kind.get("marker") for kind in kinds.values()]
    assert len(set(shapes)) == len(kinds), shapes
    legend = (ROOT / "web" / "src" / "runtime" / "legend.ts").read_text(encoding="utf-8")
    assert all(f"'{shape}'" in legend.split("LegendMarkerShape =")[1].split(";")[0] for shape in shapes), shapes
    assert all({"label", "name"} <= set(kind) for kind in kinds.values())
