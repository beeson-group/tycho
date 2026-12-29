from __future__ import annotations

import itertools
import json
import math
from pathlib import Path

import numpy as np
import pytest

import pytycho as ty
from pytycho import cr3bp
from pytycho.cr3bp import _with_variations, inverse, log_largest_singular_value, multipliers, node_factors, symplectic_defect

ROOT = Path(__file__).resolve().parents[1]
CASES = json.loads((ROOT / "spec" / "objects" / "manifolds.json").read_text())
COUNT = CASES["constants"]["count"]
REFLECTION = np.array([1, -1, 1, -1, 1, -1])
ARC_TOLERANCE = 1e-9


def _close(actual, expected, tolerance: float = 1e-12) -> None:
    actual = np.asarray(actual, dtype=np.float64)
    expected = np.asarray(expected, dtype=np.float64)
    assert actual.shape == expected.shape
    assert np.all(np.abs(actual - expected) <= tolerance * np.maximum(1, np.abs(expected)))


def _check_starts(result: ty.ManifoldStarts, expected: dict, mass_ratio: float) -> None:
    assert result.status == expected["status"]
    _close(result.multiplier, expected["multiplier"])
    assert [s.branch for s in result.starts] == [s["branch"] for s in expected["starts"]]
    for start, want in zip(result.starts, expected["starts"], strict=True):
        _close(start.phase, want["phase"])
        _close(start.state, want["state"])
    for arc in expected["arcs"]:
        a = ty.manifold_arc(result.starts[arc["start"]], mass_ratio, arc["duration"])
        assert a.stop == arc["stop"]
        _close(a.time[-1], arc["time"])
        _close(a.states[-1], arc["state"], ARC_TOLERANCE)


def _state(recipe: dict, t: float) -> np.ndarray:
    if t == 0:
        return np.array(recipe["state"], dtype=np.float64)
    return ty.propagate(recipe["state"], recipe["mass_ratio"], t, rtol=ty.CHECK_TOLERANCE, atol=ty.CHECK_TOLERANCE).states[-1]


def _orbit(name: str) -> dict:
    return CASES["orbits"][name]["recipe"]


def test_the_constants_are_those_of_the_shared_cases():
    constants = CASES["constants"]
    assert dict(ty.LOCAL_STABILITY) == constants["local_stability"]
    assert dict(ty.LIBRATION_MARKER) == constants["libration_marker"]
    assert (
        constants["routh_mass_ratio"],
        constants["manifold_offset"],
        constants["manifold_escape"],
    ) == (ty.ROUTH_MASS_RATIO, ty.MANIFOLD_OFFSET, ty.MANIFOLD_ESCAPE)


@pytest.mark.parametrize("name", CASES["orbits"])
def test_the_shared_cases_of_periodic_orbits(name):
    expected = CASES["orbits"][name]
    recipe = expected["recipe"]
    values = multipliers(ty.monodromy(recipe)[1])
    _close(np.stack([np.real(values), np.imag(values)], axis=1), expected["multipliers"])
    _close(ty.local_stability(recipe, expected["phases"]), expected["local_stability"])
    for horizon, row in zip(expected.get("horizons", []), expected.get("local_stability_at_horizons", []), strict=True):
        _close(ty.local_stability(recipe, expected["phases"], horizon=horizon), row, ARC_TOLERANCE)
    result = ty.manifold_starts(recipe, count=COUNT)
    assert result.period == recipe["period"]
    _check_starts(result, expected, recipe["mass_ratio"])


@pytest.mark.parametrize("name", CASES["equilibria"])
def test_the_shared_cases_of_libration_points(name):
    expected = CASES["equilibria"][name]
    result = ty.equilibrium_starts(expected["mass_ratio"], expected["point"], count=COUNT)
    _close(result.period, expected["period"])
    _check_starts(result, expected, expected["mass_ratio"])


def test_the_libration_points_and_the_stability_index_are_those_of_the_runtime():
    fixture = json.loads((ROOT / "web" / "test" / "periodic-orbit-catalog.fixture.json").read_text())
    for system in fixture["systems"]:
        assert np.max(np.abs(ty.libration_points(system["mass_ratio"]) - system["L"])) < 1e-9
    branch = next(b for b in fixture["branches"] if b["key"] == "earth-moon/halo/L1/N")
    for row in branch["rows"]:
        index = ty.stability_index(ty.monodromy((row[:6], row[7], fixture["systems"][0]["mass_ratio"]))[1])
        assert abs(index - row[8]) / row[8] < 5e-3


@pytest.mark.parametrize("name", ["earth-moon-halo-l1", "earth-moon-resonant", "sun-earth-halo-l2"])
def test_the_node_factors_multiply_to_the_monodromy_matrix(name):
    nodes, factors = node_factors(_orbit(name))
    assert len(nodes) == len(factors)
    product = np.eye(6)
    for factor in factors:
        product = factor @ product
    matrix = ty.monodromy(_orbit(name))[1]
    assert np.max(np.abs(product - matrix)) < 1e-10 * np.linalg.norm(matrix)


def test_the_inverse_of_an_stm_comes_from_the_symplectic_structure():
    for factor in node_factors(_orbit("earth-moon-halo-l1"))[1]:
        assert np.max(np.abs(factor @ inverse(factor) - np.eye(6))) < 1e-12 * np.linalg.norm(factor) ** 2
    recipe = _orbit("earth-moon-dro")
    matrix = ty.monodromy((recipe["state"], 0.4, recipe["mass_ratio"]))[1]
    assert np.max(np.abs(inverse(matrix) @ matrix - np.eye(6))) < 1e-12


def test_the_largest_singular_value_of_a_diagonal_and_of_a_shear():
    assert log_largest_singular_value(np.diag([3, -7, 2, 7 - 1e-9, 0.5, 1])) == pytest.approx(math.log(7), abs=1e-14)
    shear = np.eye(6)
    shear[0, 1] = 2
    assert log_largest_singular_value(shear) == pytest.approx(math.log(1 + math.sqrt(2)), abs=1e-14)
    assert log_largest_singular_value(1e200 * shear) == pytest.approx(math.log(1 + math.sqrt(2)) + 200 * math.log(10), abs=1e-12)
    assert log_largest_singular_value(np.zeros((6, 6))) == -math.inf


@pytest.mark.parametrize("name", ["earth-moon-halo-l1", "sun-earth-halo-l2"])
def test_the_local_stability_is_the_exponent_of_the_stm_integrated_over_one_period(name):
    recipe = _orbit(name)
    period = recipe["period"]
    phases = [i * period / 8 + 0.01 for i in range(8)]
    for t, value in zip(phases, ty.local_stability(recipe, phases), strict=True):
        direct = log_largest_singular_value(ty.monodromy((_state(recipe, t), period, recipe["mass_ratio"]))[1]) / period
        assert abs(value - direct) < 1e-8


def test_the_local_stability_over_the_period_is_the_default():
    recipe = _orbit("earth-moon-halo-l1")
    phases = np.arange(16) * recipe["period"] / 16
    assert np.array_equal(ty.local_stability(recipe, phases, horizon=recipe["period"]), ty.local_stability(recipe, phases))


def test_the_shared_cases_have_a_horizon_below_and_a_horizon_above_the_period():
    expected = CASES["orbits"]["earth-moon-halo-l1"]
    below, above = expected["horizons"]
    assert below < expected["recipe"]["period"] < above


@pytest.mark.parametrize("side", [-1, 1])
def test_the_local_stability_is_continuous_at_the_period(side):
    recipe = _orbit("earth-moon-halo-l1")
    phases = np.arange(8) * recipe["period"] / 8
    beside = ty.local_stability(recipe, phases, horizon=(1 + side * 1e-6) * recipe["period"])
    assert np.all(np.abs(beside / ty.local_stability(recipe, phases) - 1) < 1e-5)


SITNIKOV = {"state": [0, 0, 0.1, 0, 0, 0], "period": 6.813382665320251, "mass_ratio": 0.5}


@pytest.mark.parametrize("fraction", [1 / 16, 1 / 4, 3 / 2, 4])
def test_the_local_stability_is_that_of_the_matrix_integrated_over_the_horizon_at_a_multiplier_of_1e10(fraction):
    period = SITNIKOV["period"]
    assert abs(multipliers(ty.monodromy(SITNIKOV)[1])[0]) > 1e10
    phases = (np.arange(6) + 0.3) * period / 6
    horizon = fraction * period
    values = ty.local_stability(SITNIKOV, phases, horizon=horizon)
    for t, value in zip(phases, values, strict=True):
        direct = log_largest_singular_value(ty.monodromy((_state(SITNIKOV, t), horizon, SITNIKOV["mass_ratio"]))[1]) / horizon
        assert abs(value - direct) < 1e-9


@pytest.mark.parametrize("name", ["earth-moon-halo-l1", "earth-moon-dro", "earth-moon-lyapunov-l1"])
def test_the_local_stability_over_a_sixteenth_of_the_period_is_that_of_the_integrated_matrix(name):
    recipe = _orbit(name)
    horizon = recipe["period"] / 16
    phases = (np.arange(6) + 0.3) * recipe["period"] / 6
    values = ty.local_stability(recipe, phases, horizon=horizon)
    for t, value in zip(phases, values, strict=True):
        direct = log_largest_singular_value(ty.monodromy((_state(recipe, t), horizon, recipe["mass_ratio"]))[1]) / horizon
        assert abs(value - direct) < 1e-8


def test_the_local_stability_tends_to_the_floquet_exponent_as_the_horizon_grows():
    period = SITNIKOV["period"]
    floquet = math.log(abs(multipliers(ty.monodromy(SITNIKOV)[1])[0])) / period
    excess = [ty.local_stability(SITNIKOV, [0.3], horizon=turns * period)[0] - floquet for turns in (1, 4, 32, 100)]
    assert all(later < earlier for earlier, later in itertools.pairwise(excess))
    assert 0 < excess[-1] < 2e-3


def test_the_local_stability_tends_to_the_largest_eigenvalue_of_the_symmetric_part_of_the_jacobian():
    recipe = _orbit("earth-moon-halo-l1")
    period, mu = recipe["period"], recipe["mass_ratio"]
    t = 0.3 * period
    x = _state(recipe, t)
    h = 1e-6
    jacobian = np.stack([(ty.derivative(x + h * e, mu) - ty.derivative(x - h * e, mu)) / (2 * h) for e in np.eye(6)], axis=1)
    limit = float(np.max(np.linalg.eigvalsh((jacobian + jacobian.T) / 2)))
    frozen = float(np.max(np.real(np.linalg.eigvals(jacobian))))
    errors = [abs(ty.local_stability(recipe, [t], horizon=fraction * period)[0] - limit) for fraction in (1e-3, 1e-4)]
    assert 0.05 < errors[1] / errors[0] < 0.2
    assert errors[1] < 1e-2 * abs(limit - frozen)


@pytest.mark.parametrize("horizon", [0, -1, math.nan, math.inf])
def test_a_horizon_that_is_not_above_0_and_finite_is_refused(horizon):
    recipe = _orbit("earth-moon-halo-l1")
    with pytest.raises(ValueError, match="horizon"):
        ty.local_stability(recipe, [0], horizon=horizon * recipe["period"])


def test_the_local_stability_is_never_negative_and_positive_on_a_stable_dro():
    for name in CASES["orbits"]:
        recipe = _orbit(name)
        values = ty.local_stability(recipe, np.arange(50) * recipe["period"] / 50)
        assert np.all(values >= 0)
        if name == "earth-moon-dro":
            assert np.all(values > 0)


@pytest.mark.parametrize("name", ["earth-moon-halo-l1", "sun-earth-halo-l2"])
def test_the_starts_lie_along_the_eigenvectors_of_the_monodromy_matrix_at_each_phase(name):
    recipe = _orbit(name)
    assert ty.closure(recipe) < 1e-10
    result = ty.manifold_starts(recipe, count=6)
    for i in range(6):
        matrix = ty.monodromy((_state(recipe, result.starts[i].phase), recipe["period"], recipe["mass_ratio"]))[1]
        for plus, minus, mapping in ((12 + i, 18 + i, matrix), (i, 6 + i, inverse(matrix))):
            v = (result.starts[plus].state - result.starts[minus].state) / (2 * ty.MANIFOLD_OFFSET)
            residual = np.linalg.norm(mapping @ v - result.multiplier * v)
            assert residual / (np.linalg.norm(mapping) * np.linalg.norm(v)) < 1e-8
            assert np.linalg.norm(v[:3]) == pytest.approx(1, abs=1e-5)


def test_a_near_tie_of_the_unstable_multipliers_still_gives_the_starts_of_a_hyperbolic_orbit():
    recipe = {"state": [0, 0, 0.991403, 0, 0, 0], "period": 5.9460920310183685, "mass_ratio": 0.5}
    result = ty.manifold_starts(recipe, count=2)
    assert result.status == "hyperbolic"
    assert len(result.starts) == 8
    matrix = ty.monodromy(recipe)[1]
    for plus, minus, mapping in ((4, 6, matrix), (0, 2, inverse(matrix))):
        v = (result.starts[plus].state - result.starts[minus].state) / (2 * ty.MANIFOLD_OFFSET)
        assert np.linalg.norm(mapping @ v) / np.linalg.norm(v) == pytest.approx(result.multiplier, rel=1e-4)


def test_the_stable_multiplier_is_the_reciprocal_of_the_unstable_one():
    values = multipliers(ty.monodromy({"state": [0, 0, 0.1, 0, 0, 0], "period": 6.813382665320251, "mass_ratio": 0.5})[1])
    assert abs(values[0]) > 1e10
    assert abs(values[0] * values[-1] - 1) < 1e-12


def test_the_dense_output_of_the_candidate_check_holds_the_state_only():
    recipe = _orbit("earth-moon-resonant")
    _, dense = _with_variations(np.array(recipe["state"]), recipe["period"], recipe["mass_ratio"], True)
    assert dense.shape[1] == 2 + 5 * 6


def test_the_starts_begin_at_the_phase_zero_with_a_positive_x_and_follow_the_orbit():
    recipe = _orbit("earth-moon-halo-l1")
    result = ty.manifold_starts(recipe, count=12)
    assert [s.branch for s in result.starts] == [b for b in ("Ws+", "Ws-", "Wu+", "Wu-") for _ in range(12)]
    phases = [s.phase for s in result.starts[:12]]
    assert phases[0] == 0
    assert np.all(np.diff(phases) > 0)
    assert phases[-1] < recipe["period"]
    assert result.starts[0].state[0] > recipe["state"][0]
    assert result.starts[24].state[0] > recipe["state"][0]
    assert ty.manifold_starts(_orbit("earth-moon-halo-krein")).starts == []
    assert ty.manifold_starts(_orbit("earth-moon-dro")).starts == []


@pytest.mark.parametrize("name", ["earth-moon-halo-l1", "sun-earth-halo-l2"])
def test_a_power_iteration_that_does_not_converge_gives_a_stable_status_and_no_starts(monkeypatch, name):
    expected = CASES["orbits"][name]
    recipe = expected["recipe"]
    monkeypatch.setattr(cr3bp, "_MOST_ITERATIONS", 1)
    result = ty.manifold_starts(recipe, count=4)
    assert result.status == "stable"
    assert result.multiplier == pytest.approx(abs(expected["multiplier"]))
    assert result.period == pytest.approx(recipe["period"])
    assert result.starts == []


def test_the_starts_at_the_collinear_points_lie_along_the_eigenvectors_and_reflect_in_time():
    mu = CASES["equilibria"]["earth-moon-l1"]["mass_ratio"]
    for point in (1, 2, 3):
        base = np.concatenate([ty.libration_points(mu)[point - 1], np.zeros(3)])
        result = ty.equilibrium_starts(mu, point)
        assert [s.branch for s in result.starts] == ["Ws+", "Ws-", "Wu+", "Wu-"]
        rate = math.log(result.multiplier) / result.period
        for k, value in ((0, -rate), (2, rate)):
            v = (result.starts[k].state - base) / ty.MANIFOLD_OFFSET
            h = 1e-6
            d = (ty.derivative(base + h * v, mu) - ty.derivative(base - h * v, mu)) / (2 * h)
            assert np.max(np.abs(d - value * v)) < 1e-6 * abs(value)
    starts = ty.equilibrium_starts(mu, 1).starts
    period = ty.equilibrium_starts(mu, 1).period
    for s, u in ((0, 2), (1, 3)):
        assert np.array_equal(starts[s].state, starts[u].state * REFLECTION)
        stable = ty.manifold_arc(starts[s], mu, period)
        unstable = ty.manifold_arc(starts[u], mu, period)
        assert np.array_equal(stable.time, -unstable.time)
        assert np.array_equal(stable.states, unstable.states * REFLECTION)


def test_the_starts_at_the_triangular_points_are_spirals_above_the_routh_critical_mass_ratio_only():
    assert pytest.approx(0.0385208965, abs=1e-10) == ty.ROUTH_MASS_RATIO
    for point in (4, 5):
        assert ty.equilibrium_starts(ty.ROUTH_MASS_RATIO * 0.999, point).status == "stable"
        result = ty.equilibrium_starts(0.10878, point, count=8)
        assert result.status == "spiral"
        assert [s.branch for s in result.starts] == ["Ws+"] * 8 + ["Wu+"] * 8
        base = np.concatenate([ty.libration_points(0.10878)[point - 1], np.zeros(3)])
        rate = math.log(result.multiplier) / result.period
        beta = 2 * math.pi / result.period
        for half, alpha in ((0, -rate), (8, rate)):
            major = (result.starts[half].state - base) / ty.MANIFOLD_OFFSET
            minor = (result.starts[half + 2].state - base) / ty.MANIFOLD_OFFSET
            assert abs(major @ minor) < 1e-9
            assert np.linalg.norm(major[:3]) == pytest.approx(1, abs=1e-9)
            assert major[0] > 0
            h = 1e-6
            jacobian = [(ty.derivative(base + h * v, 0.10878) - ty.derivative(base - h * v, 0.10878)) / (2 * h) for v in (major, minor)]
            assert np.max(np.abs(jacobian[0] - (alpha * major - beta * minor))) < 1e-6
            assert np.max(np.abs(jacobian[1] - (beta * major + alpha * minor))) < 1e-6
            basis = np.stack([major, minor], axis=1) * ty.MANIFOLD_OFFSET
            for start in result.starts[half : half + 8]:
                coordinates, *_ = np.linalg.lstsq(basis, start.state - base, rcond=None)
                assert np.max(np.abs(basis @ coordinates - (start.state - base))) < 1e-15
                assert np.linalg.norm(coordinates) == pytest.approx(1, abs=1e-9)
    for k in range(-8, 9):
        mu = ty.ROUTH_MASS_RATIO + k * math.ulp(ty.ROUTH_MASS_RATIO)
        for point in (4, 5):
            result = ty.equilibrium_starts(mu, point, count=4)
            assert result.status == ("spiral" if mu > ty.ROUTH_MASS_RATIO else "stable")
            assert all(np.all(np.isfinite(s.state)) for s in result.starts)
    with pytest.raises(ValueError, match="libration point"):
        ty.equilibrium_starts(0.0121, 6)


def test_an_arc_comes_back_to_its_start_when_propagated_back_in_time():
    recipe = _orbit("earth-moon-halo-l1")
    mu = recipe["mass_ratio"]
    start = ty.manifold_starts(recipe, count=4).starts[8]
    unstable = ty.manifold_arc(start, mu, recipe["period"] / 3)
    back = ty.manifold_arc(ty.ManifoldStart("Ws+", 0.0, unstable.states[-1]), mu, recipe["period"] / 3, rtol=1e-13, atol=1e-13)
    assert back.time[-1] == -recipe["period"] / 3
    assert np.max(np.abs(back.states[-1] - start.state)) < 1e-9


def test_an_arc_stops_at_the_propagation_time_at_the_escape_radius_and_at_the_bodies():
    recipe = _orbit("earth-moon-halo-l1")
    mu = recipe["mass_ratio"]
    start = ty.manifold_starts(recipe, count=4).starts[8]
    arc = ty.manifold_arc(start, mu, 6 * recipe["period"])
    assert arc.stop == "time"
    assert arc.time[-1] == 6 * recipe["period"]
    assert arc.states.shape == (len(arc.time), 6)
    assert np.array_equal(arc.states[0], start.state)
    escaping = ty.manifold_arc(ty.ManifoldStart("Wu+", 0.0, np.array([1.2, 0, 0, 0, 2, 0])), mu, 20, escape=2)
    assert escaping.stop == "escape"
    assert np.linalg.norm(escaping.states[-1, :3]) > 2 >= np.linalg.norm(escaping.states[-2, :3])
    falling = ty.ManifoldStart("Wu-", 0.0, np.array([1 - mu + 0.01, 0, 0, 0, -0.01, 0]))
    moon = ty.manifold_arc(falling, mu, 1, radii=(0, 0.005))
    assert moon.stop == "secondary"
    assert math.hypot(moon.states[-1, 0] - 1 + mu, moon.states[-1, 1], moon.states[-1, 2]) <= 0.005
    collision = ty.manifold_arc(falling, mu, 1)
    assert collision.stop == "secondary"
    assert collision.time[-1] < 1
    toward_earth = falling._replace(state=np.array([-mu + 0.1, 0, 0, 0, -0.1, 0]))
    assert ty.manifold_arc(toward_earth, mu, 1, radii=(0.05, 0)).stop == "primary"
    assert ty.manifold_arc(toward_earth, mu, 1).stop == "primary"
    with pytest.raises(ValueError, match="duration"):
        ty.manifold_arc(falling, mu, -1)
    with pytest.raises(ValueError, match="step of the integrator"):
        ty.manifold_arc(ty.ManifoldStart("Wu+", 0.0, np.array([1.2, 0, 0, 0, 2, 0])), mu, 0.01, rtol=1e-50, atol=1e-50)


@pytest.mark.parametrize(
    ("mass_ratio", "state", "period"),
    [
        (
            1.901109735892602e-7,
            [0.499999809889026, 0.8660254070428111, 0, 3.6656248320294763e-9, -2.1164528053456255e-9, 0],
            5546.620800718956,
        ),
        (3.0542e-6, [0.4999942487691803, -0.8660254037844387, 0, 1.751761699168951e-6, 1.0114085412626295e-6, 0], 1383.806760607603),
        (
            2.366393158331484e-4,
            [0.4998870605967501, 0.8660254037844338, 0, 8.030867452908317e-5, -4.649858486797473e-5, 0],
            157.1045475300433,
        ),
    ],
    ids=["saturn-enceladus-longp-l4", "sun-earth-longp-l5", "saturn-titan-longp-l4"],
)
def test_a_long_period_orbit_about_l4_or_l5_is_stable_as_jpl_gives_it(monkeypatch, mass_ratio, state, period):
    recipe = {"model": "cr3bp/1", "state": state, "period": period, "mass_ratio": mass_ratio}
    factorize, factorizations = cr3bp._factorize, []
    monkeypatch.setattr(cr3bp, "_factorize", lambda orbit: factorizations.append(factorize(orbit)) or factorizations[-1])
    result = ty.manifold_starts(recipe, count=4)
    assert result.status == "stable"
    assert result.starts == []
    (factorization,) = factorizations
    assert all(symplectic_defect(factor) < ty.SYMPLECTIC_TOLERANCE for factor in factorization.factors)


def test_the_symplectic_defect_is_near_0_for_a_monodromy_matrix_and_above_the_tolerance_for_a_perturbed_one():
    matrix = ty.monodromy(_orbit("earth-moon-dro"))[1]
    assert symplectic_defect(matrix) < 1e-12
    perturbed = matrix.copy()
    perturbed[0, 3] += 1e-3 * np.max(np.abs(matrix))
    assert symplectic_defect(perturbed) > ty.SYMPLECTIC_TOLERANCE
    perturbed[0, 5] = np.nan
    assert math.isnan(symplectic_defect(perturbed))
