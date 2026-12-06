from __future__ import annotations

import json
import math
from pathlib import Path

import numpy as np
import pytest

import pytycho as ty

ROOT = Path(__file__).resolve().parents[1]
REFERENCE = json.loads((ROOT / "web" / "test" / "periodic-orbit-catalog.pydylan.json").read_text())
FIXTURE = json.loads((ROOT / "web" / "test" / "periodic-orbit-catalog.fixture.json").read_text())
SHARED = json.loads((ROOT / "spec" / "objects" / "orbits.json").read_text())


def test_each_tolerance_is_one_constant():
    tolerances = (ty.INTEGRATOR_TOLERANCE, ty.CHECK_TOLERANCE, ty.CLOSURE_TOLERANCE, ty.EXTENT_TOLERANCE, ty.SAME_ORBIT_TOLERANCE)
    assert tolerances == (1e-12, 1e-14, 1e-10, 1e-2, 1e-9)


@pytest.mark.parametrize("orbit", REFERENCE["orbits"], ids=lambda o: f"{o['system']}/{o['family']}/{o['period']!r}")
def test_propagate_gives_the_states_of_pydylan_after_half_a_period_and_after_a_period(orbit):
    for duration, expected in ((orbit["period"] / 2, orbit["half_state"]), (orbit["period"], orbit["full_state"])):
        end = ty.propagate(orbit["state"], orbit["mass_ratio"], duration).states[-1]
        assert np.max(np.abs(end - expected)) < 1e-9


def test_propagate_keeps_the_jacobi_constant_and_samples_from_zero_to_the_duration():
    orbit = SHARED["orbits"]["earth-moon-halo"]["recipe"]
    time, states, steps, _ = ty.propagate(orbit["state"], orbit["mass_ratio"], orbit["period"])
    assert len(time) == steps + 1
    assert states.shape == (steps + 1, 6)
    assert time[0] == 0
    assert time[-1] == orbit["period"]
    assert np.all(np.diff(time) > 0)
    assert states[0].tolist() == orbit["state"]
    assert np.max(np.abs(ty.jacobi(states, orbit["mass_ratio"]) - ty.jacobi(orbit["state"], orbit["mass_ratio"]))) < 1e-10


def test_propagate_bounds_the_number_of_samples_and_samples_inside_a_step_by_the_dense_output():
    orbit = SHARED["orbits"]["earth-moon-halo"]["recipe"]
    whole = ty.propagate(orbit["state"], orbit["mass_ratio"], orbit["period"])
    capped = ty.propagate(orbit["state"], orbit["mass_ratio"], orbit["period"], min_samples=30, max_samples=60)
    assert len(capped.time) == 60
    assert capped.states[-1].tolist() == whole.states[-1].tolist()
    middle = 25
    position = middle * whole.steps / 59
    step = math.floor(position)
    exact = ty.propagate(whole.states[step], orbit["mass_ratio"], capped.time[middle] - whole.time[step]).states[-1]
    assert np.max(np.abs(capped.states[middle] - exact)) < 1e-9


def test_propagate_raises_at_a_body():
    with pytest.raises(ValueError, match="the step of the integrator"):
        ty.propagate([1 - 0.0121, 0, 0, 0, 0, 0], 0.0121, 10)


@pytest.mark.parametrize("duration", [0, -1, math.inf, math.nan])
def test_propagate_refuses_a_duration_that_is_not_positive_and_finite(duration):
    with pytest.raises(ValueError, match="the duration of a propagation"):
        ty.propagate([0.8, 0, 0, 0, 0.3, 0], 0.0121, duration)


def test_derivative_is_zero_at_the_libration_points_and_jacobi_gives_the_constant_of_jpl():
    for system in FIXTURE["systems"]:
        points = np.hstack([system["L"], np.zeros((5, 3))])
        assert np.max(np.abs(ty.derivative(points, system["mass_ratio"]))) < 1e-9
    for branch in FIXTURE["branches"]:
        rows = np.array(branch["rows"])
        mu = next(s["mass_ratio"] for s in FIXTURE["systems"] if s["id"] == branch["key"].split("/")[0])
        assert np.max(np.abs(ty.jacobi(rows[:, :6], mu) - rows[:, 6])) < 1e-13


def _norm(values: list[float]) -> float:
    total = 0.0
    for value in values:
        total += value * value
    return math.sqrt(total)


def _extent(recipe):
    states = ty.propagate(recipe["state"], recipe["mass_ratio"], recipe["period"], rtol=ty.CHECK_TOLERANCE, atol=ty.CHECK_TOLERANCE).states
    x, y, z = recipe["state"][:3]
    return max(math.sqrt((s[0] - x) * (s[0] - x) + (s[1] - y) * (s[1] - y) + (s[2] - z) * (s[2] - z)) for s in states.tolist())


@pytest.mark.parametrize("name", SHARED["orbits"])
def test_closure_the_monodromy_norm_the_extent_and_candidates_of_the_shared_cases_to_the_last_bit(name):
    orbit = SHARED["orbits"][name]
    assert _norm(ty.monodromy(orbit["recipe"])[1].ravel().tolist()) == orbit["monodromy_norm"]
    assert _extent(orbit["recipe"]) == orbit["extent"]
    assert ty.closure(orbit["recipe"]) == orbit["closure"]
    assert ty.is_candidate(orbit["recipe"]) is orbit["candidate"]


def test_closure_takes_a_recipe_or_the_state_the_period_and_the_mass_ratio():
    recipe = SHARED["orbits"]["earth-moon-halo"]["recipe"]
    plain = (recipe["state"], recipe["period"], recipe["mass_ratio"])
    assert ty.closure(plain) == ty.closure(recipe)
    with pytest.raises(ValueError, match="cr3bp/1"):
        ty.closure({**recipe, "model": "er3bp/1"})


def test_monodromy_comes_from_the_steps_of_propagate_and_matches_finite_differences():
    recipe = SHARED["orbits"]["earth-moon-halo"]["recipe"]
    state, matrix = ty.monodromy(recipe)
    end = ty.propagate(recipe["state"], recipe["mass_ratio"], recipe["period"], rtol=ty.CHECK_TOLERANCE, atol=ty.CHECK_TOLERANCE).states[-1]
    assert state.tolist() == end.tolist()
    h = 1e-7
    for c in range(6):
        step = np.eye(6)[c] * h
        up = ty.monodromy({**recipe, "state": np.add(recipe["state"], step).tolist()})[0]
        down = ty.monodromy({**recipe, "state": np.subtract(recipe["state"], step).tolist()})[0]
        assert np.max(np.abs((up - down) / (2 * h) - matrix[:, c])) < 1e-4 * np.linalg.norm(matrix)


def test_an_orbit_that_cannot_be_propagated_is_a_candidate():
    assert ty.is_candidate(([1 - 0.0121, 0, 0, 0, 0, 0], 10, 0.0121))


@pytest.mark.parametrize("pair", SHARED["pairs"], ids=lambda p: f"{p['a']}-{p['b']}")
def test_distance_of_the_shared_cases(pair):
    a, b = SHARED["orbits"][pair["a"]]["recipe"], SHARED["orbits"][pair["b"]]["recipe"]
    d = ty.distance(a, b)
    assert (d <= ty.SAME_ORBIT_TOLERANCE) is pair["same"]
    assert (d == math.inf) is pair.get("infinite", False)
    assert ty.distance(b, a) == d


def test_distance_is_infinite_for_two_mass_ratios_and_the_difference_of_the_periods_on_one_curve():
    recipe = SHARED["orbits"]["earth-moon-halo"]["recipe"]
    assert ty.distance(recipe, {**recipe, "mass_ratio": recipe["mass_ratio"] * (1 + 2**-52)}) == math.inf
    assert ty.distance(recipe, {**recipe, "period": recipe["period"] + 1e-6}) == pytest.approx(1e-6, abs=1e-12)
