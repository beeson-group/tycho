"""Periodic orbits of the circular restricted three-body problem (CR3BP): the integrator, the closure, the distance of two orbits, the
local stability, and the invariant manifolds.

A state is ``x, y, z, vx, vy, vz``, nondimensional and in the rotating frame, with the primary at ``-mass_ratio`` and the secondary at
``1 - mass_ratio`` on the x axis. A periodic orbit is given as the recipe of an object of the kind ``periodic-orbit``, i.e. a mapping
with the keys ``mass_ratio``, ``state``, ``period``, and optionally ``model``, which is then ``cr3bp/1``. It may also be given as the
sequence ``(state, period, mass_ratio)``. The runtime of TyCHO computes the same numbers with the same method.
"""

from __future__ import annotations

import math
from collections.abc import Mapping, Sequence
from types import MappingProxyType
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

VARIATION_TOLERANCE = 1e-10
"""The relative and the absolute tolerance of a step on each entry of the state transition matrix.

The matrix is integrated together with the state in :func:`monodromy`, :func:`local_stability`, and :func:`manifold_starts`.
"""

SYMPLECTIC_TOLERANCE = 1e-6
"""The largest :func:`symplectic_defect` of the state transition matrix between two nodes of a periodic orbit.

It is relative to the square of the largest entry of the matrix. Above it, :func:`manifold_starts` gives the status ``unconverged``.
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


def _integrate(
    y: np.ndarray, right_hand_side: Any, mu: float, duration: float, rtol: float, atol: float, keep: int, after: Any = None
) -> tuple[int, int, np.ndarray, float]:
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
        size = np.maximum(np.abs(y), np.abs(stage))
        scale = np.concatenate([atol + rtol * size[:6], VARIATION_TOLERANCE * (1 + size[6:])])
        scaled = h * _weighted(_E, k) / scale
        errors = [math.sqrt(_sum_of_squares(scaled[:6]) / 6)]
        if y.size > 6:
            errors.append(math.sqrt(_sum_of_squares(scaled[6:]) / (y.size - 6)))
        error = float(np.max(errors))
        if not error <= 1:
            h /= min(5, _power_11_64(error) / 0.9) if math.isfinite(error) else 5
            rejected += 1
            after_reject = True
            if not h > 1e-14 * max(1, t):
                raise ValueError(f"the step of the integrator fell to {h} at time {t}")
            continue
        if keep:
            difference = stage[:keep] - y[:keep]
            bspl = h * k[0, :keep] - difference
            dense.append(
                np.concatenate([[t, h], y[:keep], difference, bspl, difference - h * k[6, :keep] - bspl, h * _weighted(_D, k[:, :keep])])
            )
        steps += 1
        t = duration if last else t + h
        y[:] = stage
        k[0] = k[6]
        if after is not None:
            go = after(y, t)
            if go == "stop":
                break
            if go == "changed":
                right_hand_side(y, mu, k[0])
        grow = 1 / max(0.1, min(5, _power_11_64(error) / _power_5_128(previous_error) / 0.9))
        h *= min(1, grow) if after_reject else grow
        previous_error = max(error, 1e-4)
        after_reject = False
    return steps, rejected, np.array(dense).reshape(-1, 2 + 5 * keep), t


def _dense_value(rows: np.ndarray, n: int, theta: Any) -> np.ndarray:
    c = rows[..., 2:]
    return c[..., :n] + theta * (
        c[..., n : 2 * n] + (1 - theta) * (c[..., 2 * n : 3 * n] + theta * (c[..., 3 * n : 4 * n] + (1 - theta) * c[..., 4 * n : 5 * n]))
    )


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
    steps, rejected, dense, _ = _integrate(y, _state_derivative, mass_ratio, float(duration), rtol, atol, 6)
    most = math.inf if max_samples is None else math.floor(max_samples)
    n = int(max(2, min(max(steps + 1, math.floor(min_samples)), most)))
    position = np.arange(n - 1) * steps / (n - 1)
    step = np.floor(position).astype(int)
    theta = (position - step)[:, None]
    rows = dense[step]
    time = np.empty(n)
    time[:-1] = rows[:, 0] + theta[:, 0] * rows[:, 1]
    time[-1] = duration
    states = np.empty((n, 6))
    states[:-1] = _dense_value(rows, 6, theta)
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
    _, _, dense, _ = _integrate(y, _variational, mass_ratio, period, CHECK_TOLERANCE, CHECK_TOLERANCE, 6 if keep else 0)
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


def _collinear(mu: float, x: float) -> float:
    for _ in range(50):
        r1 = abs(x + mu)
        r2 = abs(x - 1 + mu)
        f = x - (1 - mu) * (x + mu) / r1**3 - mu * (x - 1 + mu) / r2**3
        step = f / (1 + 2 * (1 - mu) / r1**3 + 2 * mu / r2**3)
        x -= step
        if abs(step) < 1e-15:
            break
    return x


LIBRATION_MARKER = MappingProxyType({"shape": "cross", "size": 7, "edge_width": 1})
"""The marker of a libration point, a cross 7 CSS pixels wide and stroked 1 CSS pixel wide. The color is chosen by the page.

The same marker is displayed on every page on which libration points are marked.
"""


def libration_points(mass_ratio: float) -> np.ndarray:
    """The five libration points of the CR3BP with the mass ratio ``mass_ratio``, one row ``x, y, z`` per point in the rotating frame, in
    the order L1 to L5.

    L1 lies between the primary and the secondary, L2 beyond the secondary, and L3 beyond the primary. L4 leads the secondary at positive y,
    and L5 trails it. The runtime gives the same points.
    """
    mu = mass_ratio
    hill = (mu / 3) ** (1 / 3)
    h = math.sqrt(3) / 2
    return np.array(
        [
            [_collinear(mu, 1 - mu - hill), 0, 0],
            [_collinear(mu, 1 - mu + hill), 0, 0],
            [_collinear(mu, -1 - 5 * mu / 12), 0, 0],
            [0.5 - mu, h, 0],
            [0.5 - mu, -h, 0],
        ]
    )


def multipliers(matrix: Any) -> np.ndarray:
    """The six multipliers of a monodromy matrix, as complex numbers sorted by decreasing modulus.

    Two of them are the trivial pair 1 and 1. The four others are computed from the traces of the matrix and of its square, as in
    :func:`stability_index`.
    """
    m = np.asarray(matrix, dtype=np.float64).reshape(6, 6).tolist()
    trace = 0.0
    squared = 0.0
    for i in range(6):
        trace += m[i][i]
        for k in range(6):
            squared += m[i][k] * m[k][i]
    total = trace - 2
    product = (total * total - squared - 2) / 2
    discriminant = total * total - 4 * product
    root = math.sqrt(abs(discriminant))
    if discriminant >= 0:
        first = (total + (-root if total < 0 else root)) / 2
        sums = [complex(first), complex(product / first if first != 0 else 0.0)]
    else:
        sums = [complex(total / 2, root / 2), complex(total / 2, -root / 2)]
    values = [complex(1), complex(1)]
    for s in sums:
        d = _complex_sqrt(s * s - 4)
        if s.real * d.real + s.imag * d.imag < 0:
            d = -d
        large = (s + d) / 2
        modulus = large.real * large.real + large.imag * large.imag
        values += [large, complex(large.real / modulus, -large.imag / modulus)]
    return np.array(sorted(values, key=lambda v: (-abs(v), -v.real, -v.imag)))


def _complex_sqrt(z: complex) -> complex:
    r = math.hypot(z.real, z.imag)
    a = math.sqrt(max(0.0, (r + z.real) / 2))
    b = math.sqrt(max(0.0, (r - z.real) / 2))
    return complex(a, -b if z.imag < 0 else b)


def stability_index(matrix: Any) -> float:
    r"""The stability index of a monodromy matrix, i.e. the half of :math:`|\lambda| + 1 / |\lambda|`.

    The multiplier :math:`\lambda` is the one of the largest modulus among :func:`multipliers`. The index is 1 when every multiplier lies on
    the unit circle.
    """
    largest = max(1.0, *(abs(v) for v in multipliers(matrix)))
    return (largest + 1 / largest) / 2


LOCAL_STABILITY = MappingProxyType(
    {
        "label": "Local stability",
        "title": "Local stability (FTLE)",
        "formula": r"$\ln\sigma_\max(\Phi(t+\Delta t, t))/\Delta t$",
        "unit": "TU⁻¹",
        "colormap": "magma",
        "truncate": {"dark": [0.2, 1], "light": [0.2, 0.785]},
        "span": 0.05,
        "info": r"The finite-time Lyapunov exponent over the horizon $\Delta t$, $\ln\sigma_\max(\Phi(t+\Delta t, t))/\Delta t$."
        "\n"
        r"$\Phi$ is the state transition matrix, and $\sigma_\max$ is its largest singular value.",
    }
)
"""The label, the title of a section or an axis, the formula, the unit, the colormap, the part of the colormap used in each theme, the least
span of a range as a fraction of the mean, and the text of the info tooltip of the local stability.

The same values are displayed on every page that colors an orbit by :func:`local_stability`.
"""

ROUTH_MASS_RATIO = (1 - math.sqrt(23 / 27)) / 2
r"""The Routh critical mass ratio, :math:`(1 - \sqrt{23 / 27}) / 2` or about 0.0385.

Above it, L4 and L5 are unstable and their manifolds are spirals.
"""

MANIFOLD_OFFSET = 1e-5
"""The offset of the start of a manifold arc from its base point along the eigenvector by default, in DU."""

MANIFOLD_ESCAPE = 5.0
"""The distance from the origin beyond which a manifold arc is stopped by default, in DU."""

_NODE_NORM = 1e3
_NEARLY_STABLE = 1e-3
_CONVERGED = 1e-13
_ACCEPTED = 1e-5
_MOST_ITERATIONS = 50000
_COLLISION = 1e-2
_BRANCHES = ("Ws+", "Ws-", "Wu+", "Wu-")


class ManifoldStart(NamedTuple):
    """The start of a manifold arc, as given by :func:`manifold_starts` and :func:`equilibrium_starts`."""

    branch: str
    """The branch, i.e. ``Ws+`` or ``Ws-`` of the stable manifold, or ``Wu+`` or ``Wu-`` of the unstable manifold.

    The signs ``+`` and ``-`` are the two sides of the orbit along the eigenvector.
    """
    phase: float
    """The time of the base point along the periodic orbit from its initial state, in TU. At L1 to L3 the phase is 0, and at L4 and L5 it is
    the angle of the start on its circle divided by the imaginary part of the eigenvalue.
    """
    state: np.ndarray
    """The state of the base point, displaced by the offset along the eigenvector."""


class ManifoldStarts(NamedTuple):
    """The starts of the manifold arcs of a periodic orbit or of a libration point."""

    status: str
    """The linear stability. It is ``hyperbolic`` when the multiplier of the largest modulus is real and above 1, and ``mobius`` when it is
    below -1, in which case the two sides form one sheet. It is ``spiral`` at L4 and L5 above :data:`ROUTH_MASS_RATIO`, and ``krein`` for
    a quartet of complex multipliers off the unit circle. It is ``stable`` when every multiplier is within 1e-3 of the unit circle, or
    when the power iteration does not converge. It is ``unconverged`` when the state transition matrix between two nodes is not symplectic
    within :data:`SYMPLECTIC_TOLERANCE`. Starts are given only for the first three statuses.
    """
    multiplier: float
    """The multiplier of the largest modulus over one period, or its modulus when the status is ``krein`` or ``stable``, and NaN when it is
    ``unconverged``.
    """
    period: float
    """The period of the orbit, in TU. At L1 to L3 it is 2 pi divided by the frequency of the planar center, and at L4 and L5 it is 2 pi
    divided by the imaginary part of the eigenvalue.
    """
    starts: list[ManifoldStart]
    """The starts of the branches ``Ws+``, ``Ws-``, ``Wu+``, and ``Wu-`` in this order, with ``count`` starts each, or of ``Ws+`` and
    ``Wu+`` at L4 and L5.
    """


class ManifoldArc(NamedTuple):
    """A manifold arc, i.e. a start propagated over a duration, as returned by :func:`manifold_arc`."""

    branch: str
    """The branch, i.e. ``Ws+`` or ``Ws-`` of the stable manifold, or ``Wu+`` or ``Wu-`` of the unstable manifold.

    The signs ``+`` and ``-`` are the two sides of the orbit along the eigenvector.
    """
    phase: float
    """The time of the base point along the periodic orbit from its initial state, in TU. At L1 to L3 the phase is 0, and at L4 and L5 it is
    the angle of the start on its circle divided by the imaginary part of the eigenvalue.
    """
    state: np.ndarray
    """The state of the base point, displaced by the offset along the eigenvector."""
    time: np.ndarray
    """The time of every sample from 0, in TU, negative on a stable branch."""
    states: np.ndarray
    """The state of every sample, one row per sample, from the start."""
    stop: str
    """The reason of the stop, i.e. ``time`` at the duration, ``primary`` or ``secondary`` at a body, or ``escape`` beyond the escape
    radius.
    """


def _velocity_shift(sign: float) -> np.ndarray:
    out = np.eye(6)
    out[3, 1] = -sign
    out[4, 0] = sign
    return out


_TO_CANONICAL = _velocity_shift(1)
_FROM_CANONICAL = _velocity_shift(-1)


def _product(a: np.ndarray, b: np.ndarray) -> np.ndarray:
    rows, columns = a.tolist(), b.T.tolist()
    out = []
    for row in rows:
        for column in columns:
            total = 0.0
            for x, y in zip(row, column, strict=True):
                total += x * y
            out.append(total)
    return np.array(out).reshape(6, 6)


def symplectic_defect(matrix: Any) -> float:
    """The symplectic defect of a state transition matrix of the CR3BP.

    It is the largest entry of ``C^T J C - J`` divided by the square of the largest entry of ``C``, at least 1. ``C`` is the matrix in the
    canonical coordinates, whose momenta are ``vx - y``, ``vy + x``, and ``vz``, and ``J`` is the symplectic matrix of three pairs. The
    defect is 0 for an exact state transition matrix, and NaN when an entry is NaN.
    """
    c = _product(_product(_TO_CANONICAL, np.asarray(matrix, dtype=np.float64).reshape(6, 6)), _FROM_CANONICAL)
    j = np.block([[np.zeros((3, 3)), np.eye(3)], [-np.eye(3), np.zeros((3, 3))]])
    residual = c.T @ j @ c - j
    if np.isnan(residual).any():
        return math.nan
    return float(np.max(np.abs(residual)) / max(1.0, float(np.max(np.abs(c)))) ** 2)


def inverse(matrix: Any) -> np.ndarray:
    """The inverse of a state transition matrix of the CR3BP, from its symplectic structure.

    The matrix is transformed to the canonical coordinates, in which the momentum is the velocity plus ``(-y, x, 0)``, and its inverse is
    the symplectic transpose there. A linear system is not solved.
    """
    canonical = _product(_product(_TO_CANONICAL, np.asarray(matrix, dtype=np.float64).reshape(6, 6)), _FROM_CANONICAL)
    swapped = np.block([[canonical[3:, 3:].T, -canonical[:3, 3:].T], [-canonical[3:, :3].T, canonical[:3, :3].T]])
    return _product(_product(_FROM_CANONICAL, swapped), _TO_CANONICAL)


def log_largest_singular_value(matrix: Any) -> float:
    """The natural logarithm of the largest singular value of a 6 by 6 matrix, from cyclic Jacobi rotations of its Gram matrix.

    The matrix is first divided by the power of 2 at or below its largest absolute entry, so that the product does not overflow. Unlike a
    power iteration, the rotations are not slowed down when the two largest singular values are close.
    """
    b = np.asarray(matrix, dtype=np.float64).reshape(6, 6)
    largest = float(np.max(np.abs(b)))
    if largest == 0:
        return -math.inf
    scale = 2.0 ** math.floor(math.log2(largest))
    b = b / scale
    c = _product(b.T.copy(), b)
    total = _sum_of_squares(c.ravel())
    for _ in range(50):
        off = 0.0
        for p in range(6):
            for q in range(p + 1, 6):
                off += 2 * c[p, q] * c[p, q]
        if not off > 1e-32 * total:
            break
        for p in range(5):
            for q in range(p + 1, 6):
                cpq = c[p, q]
                if cpq == 0:
                    continue
                theta = (c[q, q] - c[p, p]) / (2 * cpq)
                t = (1 if theta >= 0 else -1) / (abs(theta) + math.hypot(theta, 1))
                cos = 1 / math.sqrt(t * t + 1)
                sin = t * cos
                cp, cq = c[:, p].copy(), c[:, q].copy()
                c[:, p], c[:, q] = cos * cp - sin * cq, sin * cp + cos * cq
                rp, rq = c[p].copy(), c[q].copy()
                c[p], c[q] = cos * rp - sin * rq, sin * rp + cos * rq
    return math.log(float(np.max(np.diag(c)))) / 2 + math.log(scale)


class _Factorization(NamedTuple):
    state: np.ndarray
    period: float
    mass_ratio: float
    dense: np.ndarray
    nodes: list[float]
    first_steps: list[int]
    factors: list[np.ndarray]


def _factorize(orbit: Any) -> _Factorization:
    state, period, mass_ratio = _periodic_orbit(orbit)
    y = np.concatenate([state, np.eye(6).ravel()])
    nodes, first_steps, factors = [0.0], [0], []
    count = 0

    def after(y: np.ndarray, t: float) -> str:
        nonlocal count
        count += 1
        if not (t < period and _norm(y[6:]) > _NODE_NORM):
            return "go"
        factors.append(y[6:].reshape(6, 6).copy())
        y[6:] = np.eye(6).ravel()
        nodes.append(t)
        first_steps.append(count)
        return "changed"

    _, _, dense, _ = _integrate(y, _variational, mass_ratio, period, CHECK_TOLERANCE, CHECK_TOLERANCE, 42, after)
    factors.append(y[6:].reshape(6, 6).copy())
    return _Factorization(state, period, mass_ratio, dense, nodes, first_steps, factors)


def node_factors(orbit: Any) -> tuple[list[float], list[np.ndarray]]:
    """The node times of a periodic orbit and the state transition matrix of each segment between two nodes.

    A segment is ended after the first step at which the Frobenius norm of its matrix exceeds 1000. The steps are those of
    :func:`monodromy`, and the product of the factors, the last one first, is the monodromy matrix.
    """
    f = _factorize(orbit)
    return f.nodes, f.factors


def _cyclic(f: _Factorization, k: int) -> np.ndarray:
    m = len(f.factors)
    out = np.eye(6)
    for j in range(m):
        out = _product(f.factors[(k + j) % m], out)
    return out


def _at(f: _Factorization, tau: float) -> tuple[np.ndarray, int]:
    step = max(0, int(np.searchsorted(f.dense[:, 0], tau, side="right")) - 1)
    row = f.dense[step]
    theta = min(1.0, max(0.0, (tau - row[0]) / row[1]))
    segment = int(np.searchsorted(f.first_steps, step, side="right")) - 1
    return _dense_value(row, 42, theta), segment


def _wrap(t: float, period: float) -> float:
    tau = t - math.floor(t / period) * period
    return tau if tau < period else 0.0


def _log_stretch(f: _Factorization, cycles: dict[int, np.ndarray], start: np.ndarray, k: int, end: np.ndarray, j: int, turns: int) -> float:
    m = len(f.factors)
    count = j - k + m * turns
    if count >= m and k not in cycles:
        cycles[k] = _cyclic(f, k)
    parts = [cycles[k]] * (count // m) if count >= m else []
    parts += [f.factors[(k + i) % m] for i in range(count % m)]
    if not parts:
        return log_largest_singular_value(_product(end, inverse(start)))
    middle, exponent = parts[0], 0
    for part in parts[1:]:
        middle = _product(part, middle)
        shift = math.floor(math.log2(float(np.max(np.abs(middle)))))
        middle = middle / 2.0**shift
        exponent += shift
    return log_largest_singular_value(_product(_product(end, middle), inverse(start))) + exponent * math.log(2)


def local_stability(orbit: Any, times: Any, horizon: float | None = None) -> np.ndarray:
    r"""The local stability of a periodic orbit at the times ``times`` in TU.

    The local stability is the natural logarithm of the largest singular value of the state transition matrix from :math:`t` to :math:`t +
    \Delta t`, divided by the horizon :math:`\Delta t`. The singular value is taken in the nondimensional Euclidean norm of the full state.
    The horizon is the period :math:`T` by default, and the times are taken modulo the period. The orbit is integrated once, over one
    period, and the matrix of every horizon is the product :math:`\Phi(t + \Delta t, t_m) F_{m-1} \cdots F_k \Phi(t, t_k)^{-1}` of the
    factors :math:`F` of :func:`node_factors`, taken cyclically, where :math:`t_k` is the last node before :math:`t` and :math:`t_m` is
    the last node before :math:`t + \Delta t`. The accuracy of this form is not lost at large multipliers. The local stability tends to
    the largest eigenvalue of the symmetric part of the Jacobian as the horizon shrinks, and to the Floquet exponent
    :math:`\ln|\lambda_{\max}|/T` as the horizon grows. The local stability is never negative. Raises ``ValueError`` when the horizon is
    not above 0 and finite. The runtime computes the same numbers.
    """
    f = _factorize(orbit)
    h = f.period if horizon is None else float(horizon)
    if not 0 < h < math.inf:
        raise ValueError(f"the horizon of the local stability is above 0 and finite, not {h}")
    whole = math.floor(h / f.period)
    rest = max(0.0, h - whole * f.period)
    cycles: dict[int, np.ndarray] = {}
    out = []
    for t in np.atleast_1d(np.asarray(times, dtype=np.float64)).tolist():
        tau = _wrap(t, f.period)
        values, k = _at(f, tau)
        start = end = values[6:].reshape(6, 6)
        j, turns = k, whole
        if rest > 0:
            tau += rest
            while tau >= f.period:
                tau -= f.period
                turns += 1
            values, j = _at(f, tau)
            end = values[6:].reshape(6, 6)
        out.append(_log_stretch(f, cycles, start, k, end, j, turns) / h)
    return np.array(out)


def _unit(v: np.ndarray) -> np.ndarray:
    return v / _norm(v)


def _iterate(start: np.ndarray, cycle: Any) -> np.ndarray | None:
    v = _unit(start)
    change = math.inf
    for _ in range(_MOST_ITERATIONS):
        w = cycle(v)
        if float(w @ v) < 0:
            w = -w
        change = _norm(w - v)
        v = w
        if change < _CONVERGED:
            return v
    return v if change < _ACCEPTED else None


def _largest_column(matrix: np.ndarray) -> np.ndarray:
    return matrix[:, int(np.argmax(np.sum(matrix * matrix, axis=0)))].copy()


def _anchored(v: np.ndarray) -> bool:
    position = math.hypot(*v[:3].tolist())
    whole = _norm(v)
    for i in range(6):
        if abs(v[i]) > 1e-9 * (position if i < 3 else whole):
            return bool(v[i] > 0)
    return True


def _normalized(v: np.ndarray) -> np.ndarray:
    position = math.hypot(*v[:3].tolist())
    whole = _norm(v)
    return v / (whole if position < 1e-3 * whole else position)


def _directions(f: _Factorization, stable: bool, sign: float) -> list[np.ndarray] | None:
    m = len(f.factors)
    inverses = [inverse(a) for a in f.factors] if stable else []

    def cycle(v: np.ndarray) -> np.ndarray:
        for k in range(m - 1, -1, -1) if stable else range(m):
            v = _unit((inverses if stable else f.factors)[k] @ v)
        return v

    monodromy_matrix = _cyclic(f, 0)
    first = _iterate(_largest_column(inverse(monodromy_matrix) if stable else monodromy_matrix), cycle)
    if first is None:
        return None
    nodes = [first]
    if stable:
        v = sign * first
        backward = []
        for k in range(m - 1, 0, -1):
            v = _unit(inverses[k] @ v)
            backward.insert(0, v)
        nodes += backward
    else:
        for k in range(m - 1):
            nodes.append(_unit(f.factors[k] @ nodes[k]))
    return nodes if _anchored(first) else [-v for v in nodes]


def _dominant(matrix: np.ndarray) -> tuple[str, float]:
    value = complex(multipliers(matrix)[0])
    modulus = math.hypot(value.real, value.imag)
    if modulus < 1 + _NEARLY_STABLE:
        return "stable", modulus
    if value.imag != 0:
        return "krein", modulus
    return ("mobius" if value.real < 0 else "hyperbolic"), value.real


def _phases(f: _Factorization, count: int) -> list[float]:
    parts = 8
    theta = (np.arange(1, parts + 1) / parts)[None, :, None]
    rows = f.dense[:, None, :]
    points = _dense_value(rows, 42, theta)[..., :3].reshape(-1, 3)
    times = (f.dense[:, None, 0] + theta[..., 0] * f.dense[:, None, 1]).ravel()
    chords = np.diff(np.vstack([f.state[:3], points]), axis=0)
    lengths = np.concatenate([[0.0], np.cumsum(np.sqrt(np.sum(chords * chords, axis=1)))])
    times = np.concatenate([[0.0], times])
    total = lengths[-1]
    out = []
    r = 0
    for i in range(count):
        target = i * total / count
        while lengths[r + 1] < target:
            r += 1
        span = lengths[r + 1] - lengths[r]
        out.append(float(times[r] + (target - lengths[r]) / span * (times[r + 1] - times[r]) if span > 0 else times[r]))
    return out


def manifold_starts(orbit: Any, *, count: int = 24, offset: float = MANIFOLD_OFFSET) -> ManifoldStarts:
    """The starts of the manifold arcs of a periodic orbit, ``count`` per branch, with the offset ``offset`` in DU.

    The base points are spaced at equal arc length along the orbit from its initial state. The stable and the unstable direction are found
    by power iteration through the factors of :func:`node_factors` and carried along the orbit with the state transition matrix. Each
    direction is scaled to a unit position part, or to a unit state when its position part is below 1e-3 of the state. Its sign is chosen at
    the phase 0, so that the first nonzero component of the position part, in the order x, y, and z, is positive. The runtime computes the
    same starts.
    """
    f = _factorize(orbit)
    if not all(symplectic_defect(a) <= SYMPLECTIC_TOLERANCE for a in f.factors):
        return ManifoldStarts("unconverged", math.nan, f.period, [])
    status, multiplier = _dominant(_cyclic(f, 0))
    if status not in ("hyperbolic", "mobius"):
        return ManifoldStarts(status, multiplier, f.period, [])
    sign = -1.0 if multiplier < 0 else 1.0
    stable_nodes = _directions(f, True, sign)
    if stable_nodes is None:
        return ManifoldStarts("stable", abs(multiplier), f.period, [])
    unstable_nodes = _directions(f, False, sign)
    if unstable_nodes is None:
        return ManifoldStarts("stable", abs(multiplier), f.period, [])
    taus = _phases(f, count)
    points = [_at(f, tau) for tau in taus]
    starts = []
    for branch in _BRANCHES:
        nodes = stable_nodes if branch[1] == "s" else unstable_nodes
        side = offset if branch[2] == "+" else -offset
        for phase, (values, segment) in zip(taus, points, strict=True):
            direction = _normalized(values[6:].reshape(6, 6) @ nodes[segment])
            starts.append(ManifoldStart(branch, phase, values[:6] + side * direction))
    return ManifoldStarts(status, multiplier, f.period, starts)


def _planar_hessian(point: np.ndarray, mu: float) -> tuple[float, float, float]:
    x1 = point[0] + mu
    x2 = point[0] - 1 + mu
    py = point[1]
    r1 = x1 * x1 + py * py
    r2 = x2 * x2 + py * py
    g1 = (1 - mu) / (r1 * math.sqrt(r1))
    g2 = mu / (r2 * math.sqrt(r2))
    h1 = 3 * g1 / r1
    h2 = 3 * g2 / r2
    return 1 - g1 - g2 + h1 * x1 * x1 + h2 * x2 * x2, (h1 * x1 + h2 * x2) * py, 1 - g1 - g2 + (h1 + h2) * py * py


def _eigenvector(s: complex, uxx: float, uxy: float) -> np.ndarray:
    x = uxy + 2 * s
    y = s * s - uxx
    return np.array([x, y, 0, s * x, s * y, 0])


def _orthogonal_axes(v: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    a, b = np.real(v).copy(), np.imag(v).copy()
    phi = -math.atan2(2 * float(a @ b), float(a @ a - b @ b)) / 2
    major = math.cos(phi) * a - math.sin(phi) * b
    minor = math.sin(phi) * a + math.cos(phi) * b
    if _norm(minor) > _norm(major):
        major, minor = minor, -major
    if not _anchored(major):
        major, minor = -major, -minor
    position = math.hypot(*major[:3].tolist())
    by = _norm(major) if position < 1e-3 * _norm(major) else position
    return major / by, minor / by


def equilibrium_starts(mass_ratio: float, point: int, *, count: int = 24, offset: float = MANIFOLD_OFFSET) -> ManifoldStarts:
    """The starts of the manifold arcs of the libration point ``point`` of the mass ratio ``mass_ratio``, with the offset ``offset`` in DU.

    The starts are computed from the eigenvectors of the planar linearized equations of motion. At L1 to L3, four starts are given at the
    phase 0. At L4 and L5 above :data:`ROUTH_MASS_RATIO`, ``count`` starts of ``Ws+`` and of ``Wu+`` are placed on a circle in the plane of
    the real and the imaginary part of each complex eigenvector. Below it, the status is ``stable`` and starts are not given. Raises
    ``ValueError`` when the point is not 1, 2, 3, 4, or 5.
    """
    if point not in (1, 2, 3, 4, 5):
        raise ValueError(f"a libration point is 1, 2, 3, 4, or 5, not {point}")
    base = np.concatenate([libration_points(mass_ratio)[point - 1], np.zeros(3)])
    uxx, uxy, uyy = _planar_hessian(base, mass_ratio)
    b = 4 - uxx - uyy
    c = uxx * uyy - uxy * uxy
    discriminant = b * b - 4 * c
    if point <= 3:
        root = math.sqrt(discriminant)
        rate = math.sqrt((-b + root) / 2)
        period = 2 * math.pi / math.sqrt((b + root) / 2)
        starts = []
        for branch in _BRANCHES:
            v = np.real(_eigenvector(complex(-rate if branch[1] == "s" else rate), uxx, uxy))
            direction = _normalized(v if _anchored(v) else -v)
            starts.append(ManifoldStart(branch, 0.0, base + (offset if branch[2] == "+" else -offset) * direction))
        return ManifoldStarts("hyperbolic", math.exp(rate * period), period, starts)
    if not mass_ratio > ROUTH_MASS_RATIO:
        return ManifoldStarts("stable", 1.0, 2 * math.pi / math.sqrt((b + math.sqrt(max(0.0, discriminant))) / 2), [])
    root = _complex_sqrt(complex(-b / 2, math.sqrt(max(0.0, -discriminant)) / 2))
    alpha, beta = root.real, root.imag
    period = 2 * math.pi / beta
    starts = []
    for branch in ("Ws+", "Wu+"):
        major, minor = _orthogonal_axes(_eigenvector(complex(alpha if branch == "Wu+" else -alpha, beta), uxx, uxy))
        for i in range(count):
            angle = 2 * math.pi * i / count
            starts.append(ManifoldStart(branch, angle / beta, base + offset * (math.cos(angle) * major + math.sin(angle) * minor)))
    return ManifoldStarts("spiral", math.exp(alpha * period), period, starts)


_REFLECTION = np.array([1.0, -1.0, 1.0, -1.0, 1.0, -1.0])


def manifold_arc(
    start: ManifoldStart,
    mass_ratio: float,
    duration: float,
    *,
    radii: tuple[float, float] = (0, 0),
    escape: float = MANIFOLD_ESCAPE,
    rtol: float = INTEGRATOR_TOLERANCE,
    atol: float = INTEGRATOR_TOLERANCE,
) -> ManifoldArc:
    """The manifold arc of a start, propagated over the positive duration ``duration`` in TU, with the steps of :func:`propagate`.

    A stable branch is propagated backward in time through the time reversal of the CR3BP, in which y, vx, vz, and t are negated. After each
    step, the arc is stopped within ``radii[0]`` of the primary or ``radii[1]`` of the secondary in DU, where 0 turns the test off, beyond
    ``escape`` from the origin, or at the duration. A step that falls below 1e-14 of the time within 0.01 DU of a body is reported as a stop
    at that body. Raises ``ValueError`` when the duration is not positive and finite, or when the step falls elsewhere.
    """
    stable = start.branch[1] == "s"
    mu = mass_ratio
    initial = np.array(start.state, dtype=np.float64).reshape(6)
    y = initial * _REFLECTION if stable else initial.copy()
    times = [0.0]
    states = [y.copy()]
    stop = "time"

    def distances(y: np.ndarray) -> tuple[float, float, float]:
        s = y[1] * y[1] + y[2] * y[2]
        return math.sqrt((y[0] + mu) ** 2 + s), math.sqrt((y[0] - 1 + mu) ** 2 + s), math.sqrt(y[0] * y[0] + s)

    def after(y: np.ndarray, t: float) -> str:
        nonlocal stop
        times.append(t)
        states.append(y.copy())
        rho1, rho2, r = distances(y)
        if rho1 <= radii[0]:
            stop = "primary"
        elif rho2 <= radii[1]:
            stop = "secondary"
        elif r > escape:
            stop = "escape"
        return "go" if stop == "time" else "stop"

    try:
        _integrate(y, _state_derivative, mu, float(duration), rtol, atol, 0, after)
    except ValueError as error:
        if not str(error).startswith("the step of the integrator"):
            raise
        rho1, rho2, _ = distances(states[-1])
        if min(rho1, rho2) > _COLLISION:
            raise
        stop = "primary" if rho1 <= rho2 else "secondary"
    time = np.array(times)
    path = np.array(states)
    if stable:
        time, path = -time, path * _REFLECTION
    return ManifoldArc(start.branch, start.phase, initial, time, path, stop)
