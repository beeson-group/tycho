"""Periodic orbits of the circular restricted three-body problem (CR3BP): the integrator, the closure, and the distance of two orbits.

A state is ``x, y, z, vx, vy, vz``, nondimensional and in the rotating frame, with the primary at ``-mass_ratio`` and the secondary at
``1 - mass_ratio`` on the x axis. A periodic orbit is given as the recipe of an object of the kind ``periodic-orbit``, i.e. a mapping
with the keys ``mass_ratio``, ``state``, ``period``, and optionally ``model``, which is then ``cr3bp/1``. It may also be given as the
sequence ``(state, period, mass_ratio)``. The runtime of TyCHO computes the same numbers with the same method.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from typing import Any, NamedTuple

import numpy as np

INTEGRATOR_TOLERANCE = 1e-12
"""The relative and the absolute tolerance of :func:`propagate` by default, with which an orbit is displayed."""

CHECK_TOLERANCE = 1e-14
"""The relative and the absolute tolerance of :func:`propagate` in :func:`closure`, :func:`monodromy`, and :func:`distance`."""

CLOSURE_TOLERANCE = 1e-10
"""The largest :func:`closure` of a periodic orbit of the catalog, relative to the Frobenius norm of its monodromy matrix.

A periodic orbit whose closure is larger is a candidate, as :func:`is_candidate` tells.
"""

EXTENT_TOLERANCE = 1e-2
"""The largest :func:`closure` of a periodic orbit of the catalog, relative to its extent.

The extent is the largest distance of the positions of the samples of :func:`propagate` at :data:`CHECK_TOLERANCE` over one period from
the initial position. A periodic orbit whose closure is larger is a candidate, as :func:`is_candidate` tells.
"""

SAME_ORBIT_TOLERANCE = 1e-9
"""The largest :func:`distance` of two periodic orbits that are the same orbit."""

_A = [
    np.array([1 / 5]),
    np.array([3 / 40, 9 / 40]),
    np.array([44 / 45, -56 / 15, 32 / 9]),
    np.array([19372 / 6561, -25360 / 2187, 64448 / 6561, -212 / 729]),
    np.array([9017 / 3168, -355 / 33, 46732 / 5247, 49 / 176, -5103 / 18656]),
    np.array([35 / 384, 0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84]),
]
_E = np.array([71 / 57600, 0, -71 / 16695, 71 / 1920, -17253 / 339200, 22 / 525, -1 / 40])
_D = np.array(
    [
        -12715105075 / 11282082432,
        0,
        87487479700 / 32700410799,
        -10690763975 / 1880347072,
        701980252875 / 199316789632,
        -1453857185 / 822651844,
        69997945 / 29380423,
    ]
)


class Propagation(NamedTuple):
    """A propagated state, as returned by :func:`propagate`."""

    time: np.ndarray
    """The time of every sample, from 0 to the duration."""
    states: np.ndarray
    """The state of every sample, one row per sample."""
    steps: int
    """The number of accepted steps."""
    rejected: int
    """The number of rejected steps."""


def derivative(state: Any, mass_ratio: float) -> np.ndarray:
    """The derivative of a state of the CR3BP, or of each row of an array of states."""
    y = np.asarray(state, dtype=np.float64)
    mu = mass_ratio
    x, py, z, vx, vy, vz = (y[..., i] for i in range(6))
    x1 = x + mu
    x2 = x - 1 + mu
    s = py * py + z * z
    rho1 = np.sqrt(x1 * x1 + s)
    rho2 = np.sqrt(x2 * x2 + s)
    g1 = (1 - mu) / (rho1 * rho1 * rho1)
    g2 = mu / (rho2 * rho2 * rho2)
    return np.stack([vx, vy, vz, 2 * vy + x - g1 * x1 - g2 * x2, -2 * vx + py - (g1 + g2) * py, -(g1 + g2) * z], axis=-1)


def jacobi(state: Any, mass_ratio: float) -> np.ndarray | float:
    """The Jacobi constant of a state of the CR3BP, or of each row of an array of states."""
    y = np.asarray(state, dtype=np.float64)
    mu = mass_ratio
    x, py, z = y[..., 0], y[..., 1], y[..., 2]
    s = py * py + z * z
    rho1 = np.sqrt((x + mu) * (x + mu) + s)
    rho2 = np.sqrt((x - 1 + mu) * (x - 1 + mu) + s)
    v2 = y[..., 3] * y[..., 3] + y[..., 4] * y[..., 4] + y[..., 5] * y[..., 5]
    value = x * x + py * py + (2 * (1 - mu)) / rho1 + (2 * mu) / rho2 - v2
    return float(value) if np.ndim(value) == 0 else value


def _state_derivative(y: np.ndarray, mu: float, out: np.ndarray) -> None:
    x, py, z, vx, vy, vz = y[:6].tolist()
    x1 = x + mu
    x2 = x - 1 + mu
    s = py * py + z * z
    rho1 = math.sqrt(x1 * x1 + s)
    rho2 = math.sqrt(x2 * x2 + s)
    g1 = (1 - mu) / (rho1 * rho1 * rho1) if rho1 > 0 else math.inf
    g2 = mu / (rho2 * rho2 * rho2) if rho2 > 0 else math.inf
    out[:6] = (vx, vy, vz, 2 * vy + x - g1 * x1 - g2 * x2, -2 * vx + py - (g1 + g2) * py, -(g1 + g2) * z)


def _variational(y: np.ndarray, mu: float, out: np.ndarray) -> None:
    _state_derivative(y, mu, out)
    x, py, z = y[:3].tolist()
    x1 = x + mu
    x2 = x - 1 + mu
    s = py * py + z * z
    r1 = x1 * x1 + s
    r2 = x2 * x2 + s
    if not (r1 > 0 and r2 > 0):
        out[6:] = math.nan
        return
    g1 = (1 - mu) / (r1 * math.sqrt(r1))
    g2 = mu / (r2 * math.sqrt(r2))
    h1 = 3 * g1 / r1
    h2 = 3 * g2 / r2
    uxx = 1 - g1 - g2 + h1 * x1 * x1 + h2 * x2 * x2
    uyy = 1 - g1 - g2 + (h1 + h2) * py * py
    uzz = -g1 - g2 + (h1 + h2) * z * z
    uxy = (h1 * x1 + h2 * x2) * py
    uxz = (h1 * x1 + h2 * x2) * z
    uyz = (h1 + h2) * py * z
    phi = y[6:].reshape(6, 6)
    rate = out[6:].reshape(6, 6)
    rate[:3] = phi[3:]
    rate[3] = uxx * phi[0] + uxy * phi[1] + uxz * phi[2] + 2 * phi[4]
    rate[4] = uxy * phi[0] + uyy * phi[1] + uyz * phi[2] - 2 * phi[3]
    rate[5] = uxz * phi[0] + uyz * phi[1] + uzz * phi[2]


def _weighted(weights: np.ndarray, rows: np.ndarray) -> np.ndarray:
    total = weights[0] * rows[0]
    for j in range(1, len(weights)):
        total = total + weights[j] * rows[j]
    return total


def _sum_of_squares(values: np.ndarray) -> float:
    total = 0.0
    for value in values.tolist():
        total += value * value
    return total


def _norm(values: np.ndarray) -> float:
    return math.sqrt(_sum_of_squares(values.ravel()))


def _roots(x: float) -> tuple[float, float, float, float, float]:
    eighth = math.sqrt(math.sqrt(math.sqrt(x)))
    sixteenth = math.sqrt(eighth)
    thirty_second = math.sqrt(sixteenth)
    sixty_fourth = math.sqrt(thirty_second)
    return eighth, sixteenth, thirty_second, sixty_fourth, math.sqrt(sixty_fourth)


def _power_11_64(x: float) -> float:
    eighth, _, thirty_second, sixty_fourth, _ = _roots(x)
    return eighth * thirty_second * sixty_fourth


def _power_5_128(x: float) -> float:
    _, _, thirty_second, _, last = _roots(x)
    return thirty_second * last


def _power_13_64(x: float) -> float:
    eighth, sixteenth, _, sixty_fourth, _ = _roots(x)
    return eighth * sixteenth * sixty_fourth


def _first_step(y: np.ndarray, f0: np.ndarray, mu: float, duration: float, rtol: float, atol: float) -> float:
    scale = atol + rtol * np.abs(y[:6])
    d0 = _sum_of_squares(y[:6] / scale)
    d1 = _sum_of_squares(f0[:6] / scale)
    h = 1e-6 if d0 < 1e-10 or d1 < 1e-10 else 0.01 * math.sqrt(d0 / d1)
    h = min(h, duration)
    f1 = np.empty(6)
    _state_derivative(y[:6] + h * f0[:6], mu, f1)
    d2 = math.sqrt(_sum_of_squares((f1 - f0[:6]) / scale)) / h
    largest = max(math.sqrt(d1), d2)
    h1 = max(1e-6, h * 1e-3) if largest <= 1e-15 else _power_13_64(0.01 / largest)
    return min(100 * h, h1, duration)


def _integrate(y: np.ndarray, right_hand_side: Any, mu: float, duration: float, rtol: float, atol: float, keep: bool):
    if not 0 < duration < math.inf:
        raise ValueError(f"the duration of a propagation is positive and finite, not {duration}")
    k = np.zeros((7, y.size))
    dense: list[np.ndarray] = []
    steps = rejected = 0
    right_hand_side(y, mu, k[0])
    h = _first_step(y, k[0], mu, duration, rtol, atol)
    t = 0.0
    previous_error = 1e-4
    after_reject = False
    stage = y
    while t < duration:
        last = t + 1.01 * h >= duration
        if last:
            h = duration - t
        for s in range(1, 7):
            stage = y + h * _weighted(_A[s - 1], k)
            right_hand_side(stage, mu, k[s])
        scale = atol + rtol * np.maximum(np.abs(y[:6]), np.abs(stage[:6]))
        error = math.sqrt(_sum_of_squares(h * _weighted(_E, k[:, :6]) / scale) / 6)
        if not error <= 1:
            h /= min(5, _power_11_64(error) / 0.9) if math.isfinite(error) else 5
            rejected += 1
            after_reject = True
            if not h > 1e-14 * max(1, t):
                raise ValueError(f"the step of the integrator fell to {h} at time {t}")
            continue
        if keep:
            difference = stage[:6] - y[:6]
            bspl = h * k[0, :6] - difference
            dense.append(np.concatenate([[t, h], y[:6], difference, bspl, difference - h * k[6, :6] - bspl, h * _weighted(_D, k[:, :6])]))
        steps += 1
        t = duration if last else t + h
        y[:] = stage
        k[0] = k[6]
        grow = 1 / max(0.1, min(5, _power_11_64(error) / _power_5_128(previous_error) / 0.9))
        h *= min(1, grow) if after_reject else grow
        previous_error = max(error, 1e-4)
        after_reject = False
    return steps, rejected, np.array(dense).reshape(-1, 32)


def propagate(
    state: Any,
    mass_ratio: float,
    duration: float,
    *,
    rtol: float = INTEGRATOR_TOLERANCE,
    atol: float = INTEGRATOR_TOLERANCE,
    min_samples: int = 0,
    max_samples: int | None = None,
) -> Propagation:
    """A state of the CR3BP propagated over a duration, with the 5(4) pair of Dormand and Prince in adaptive steps.

    The samples are the initial state and the end of every step, unless their number is changed by ``min_samples`` or ``max_samples``.
    Samples inside a step are then taken from the dense output of the pair. The last sample is always the state at the end of the last
    step. Raises ``ValueError`` when the duration is not positive and finite, and when the step falls below 1e-14 of the time, e.g. at a
    body. The runtime takes the same steps.
    """
    y = np.array(state, dtype=np.float64).reshape(6)
    steps, rejected, dense = _integrate(y, _state_derivative, mass_ratio, float(duration), rtol, atol, True)
    most = math.inf if max_samples is None else math.floor(max_samples)
    n = int(max(2, min(max(steps + 1, math.floor(min_samples)), most)))
    position = np.arange(n - 1) * steps / (n - 1)
    step = np.floor(position).astype(int)
    theta = (position - step)[:, None]
    rows = dense[step]
    c = rows[:, 2:]
    time = np.empty(n)
    time[:-1] = rows[:, 0] + theta[:, 0] * rows[:, 1]
    time[-1] = duration
    states = np.empty((n, 6))
    states[:-1] = c[:, :6] + theta * (c[:, 6:12] + (1 - theta) * (c[:, 12:18] + theta * (c[:, 18:24] + (1 - theta) * c[:, 24:30])))
    states[-1] = y
    return Propagation(time, states, steps, rejected)


def _periodic_orbit(orbit: Any) -> tuple[np.ndarray, float, float]:
    if isinstance(orbit, Mapping):
        model = orbit.get("model", "cr3bp/1")
        if model != "cr3bp/1":
            raise ValueError(f"the model of a periodic orbit is cr3bp/1, not {model}")
        state, period, mass_ratio = orbit["state"], orbit["period"], orbit["mass_ratio"]
    elif isinstance(orbit, Sequence) and len(orbit) == 3:
        state, period, mass_ratio = orbit
    else:
        raise TypeError(
            "a periodic orbit is a recipe with the keys mass_ratio, state, and period, or the sequence (state, period, mass_ratio)"
        )
    return np.array(state, dtype=np.float64).reshape(6), float(period), float(mass_ratio)


def _final_state(state: np.ndarray, mass_ratio: float, duration: float) -> np.ndarray:
    if not duration > 0:
        return state.copy()
    return propagate(state, mass_ratio, duration, rtol=CHECK_TOLERANCE, atol=CHECK_TOLERANCE).states[-1]


def closure(orbit: Any) -> float:
    """The closure of a periodic orbit, i.e. the norm of the difference between its state after one period and its initial state.

    The state after one period is computed with :func:`propagate` at :data:`CHECK_TOLERANCE`.
    """
    state, period, mass_ratio = _periodic_orbit(orbit)
    return _norm(_final_state(state, mass_ratio, period) - state)


def monodromy(orbit: Any) -> tuple[np.ndarray, np.ndarray]:
    """The state of a periodic orbit after one period and its monodromy matrix, propagated together at :data:`CHECK_TOLERANCE`.

    The steps are those of :func:`propagate`, hence the state is the one of :func:`closure`.
    """
    state, period, mass_ratio = _periodic_orbit(orbit)
    y, _ = _with_variations(state, period, mass_ratio, False)
    return y[:6].copy(), y[6:].reshape(6, 6).copy()


def _with_variations(state: np.ndarray, period: float, mass_ratio: float, keep: bool) -> tuple[np.ndarray, np.ndarray]:
    y = np.concatenate([state, np.eye(6).ravel()])
    _, _, dense = _integrate(y, _variational, mass_ratio, period, CHECK_TOLERANCE, CHECK_TOLERANCE, keep)
    return y, dense


def is_candidate(orbit: Any) -> bool:
    """Whether a periodic orbit is a candidate.

    A candidate is a periodic orbit whose :func:`closure` is above :data:`CLOSURE_TOLERANCE` times the Frobenius norm of its monodromy
    matrix, or above :data:`EXTENT_TOLERANCE` times its extent, or that cannot be propagated over its period. The steps are those of
    :func:`monodromy`.
    """
    state, period, mass_ratio = _periodic_orbit(orbit)
    try:
        y, dense = _with_variations(state, period, mass_ratio, True)
    except ValueError:
        return True
    apart = np.vstack([dense[:, 2:5], y[:3]]) - state[:3]
    extent = float(np.max(np.sqrt(apart[:, 0] * apart[:, 0] + apart[:, 1] * apart[:, 1] + apart[:, 2] * apart[:, 2])))
    closure = _norm(y[:6] - state)
    return not (closure <= CLOSURE_TOLERANCE * _norm(y[6:]) and closure <= EXTENT_TOLERANCE * extent)


def _along_step(start: np.ndarray, length: float, point: np.ndarray, mu: float) -> float:
    tau = 0.0
    least = math.inf
    for _ in range(16):
        x = _final_state(start, mu, tau)
        least = min(least, float(np.linalg.norm(x - point)))
        f = derivative(x, mu)
        following = min(max(tau + float((point - x) @ f) / float(f @ f), 0.0), length)
        if not abs(following - tau) > 1e-15 * length:
            break
        tau = following
    return least


def _from_curve(point: np.ndarray, state: np.ndarray, period: float, mu: float) -> float:
    time, states, _, _ = propagate(state, mu, period, rtol=CHECK_TOLERANCE, atol=CHECK_TOLERANCE)
    n = len(time) - 1
    nearest = int(np.argmin(np.linalg.norm(states[:n] - point, axis=1)))
    least = float(np.linalg.norm(states[nearest] - point))
    for r in ((nearest + n - 1) % n, nearest):
        least = min(least, _along_step(states[r], float(time[r + 1] - time[r]), point, mu))
    return least


def distance(a: Any, b: Any) -> float:
    """The distance of two periodic orbits, which is at most :data:`SAME_ORBIT_TOLERANCE` when they are the same orbit.

    The distance does not depend on the first points of the two orbits. It is infinite when their mass ratios differ. Otherwise it is the
    larger of two numbers, i.e. the difference of the periods and the distance of the initial state of one orbit from the other orbit
    propagated at :data:`CHECK_TOLERANCE`, in the six numbers of the state. Of the two orders of the orbits, the order with the smaller
    distance is taken.
    """
    state_a, period_a, mu_a = _periodic_orbit(a)
    state_b, period_b, mu_b = _periodic_orbit(b)
    if mu_a != mu_b:
        return math.inf
    states = min(_from_curve(state_b, state_a, period_a, mu_a), _from_curve(state_a, state_b, period_b, mu_b))
    return max(abs(period_a - period_b), states)
