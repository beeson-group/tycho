"""The bifurcations of the family branches of the periodic orbit catalog, for the parameter panel of its page.

This module is imported by ``pack.py``, which calls ``find`` once per system with all members of every branch, and stores the
result in the input of ``build.py``. The module imports only NumPy.

Monodromy: the state of every member and its state transition matrix are integrated over one period in the circular restricted
three-body problem (CR3BP), with the 5(4) pair of Dormand and Prince in adaptive steps. The members of a branch are integrated
together, each with its own steps, in the time divided by the period. The state transition matrix after one period is the monodromy
matrix.

Stability indices: the eigenvalues of the monodromy matrix are 1 twice and two pairs of a value and its reciprocal. Each pair gives
one stability index, half the sum of its two values. Both indices are computed from the traces of the matrix and of its square, as in
the stability diagram of `Broucke 1969 <https://doi.org/10.2514/3.5267>`_, without eigenvalues.

Crossings: a bifurcation is found between two neighbors of a branch where one of the two indices crosses one of the critical values of
``CRITICAL``. An index crosses a critical value where the product of the differences of the two indices from it changes sign. This
product is real also for a complex pair of indices. The place of the crossing is a fractional index along the branch, interpolated
linearly in the index nearest to the critical value. A tangent bifurcation where the Jacobi constant turns along the family is a fold.
Crossings over a gap between two pieces of a branch are left out. Of a run of crossings of one type, each within ``MERGE`` members of
the one before, only the first is kept. A member whose largest index differs from the index in the catalog by more than ``AGREEMENT`` is
left out, since its monodromy matrix is not accurate.

Families: the families born at a bifurcation of period multiple n are the other branches of the same system with a member that lies on
the bifurcating orbit within ``MATCH``, and whose period is n times its period within the relative ``PERIOD``. The bifurcating orbit
is the orbit of the member nearest to the crossing. The distance of a state from the orbit is taken in the position and in the
velocity, each divided by its largest range over the orbit. A branch that is the mirror image of another one is tested with its
mirrored states. A fold where a family is born is a tangent bifurcation.
"""

from __future__ import annotations

from collections.abc import Callable

import numpy as np

TOLERANCE = 1e-10
# each type maps to the stability index at which it takes place, and to the multiple of the period of the families born there
CRITICAL = {"tangent": (1.0, 1), "doubling": (-1.0, 2), "tripling": (-0.5, 3), "quadrupling": (0.0, 4)}
MULTIPLE = {"fold": 1, **{kind: n for kind, (_, n) in CRITICAL.items()}}
PERIOD = 0.02
AGREEMENT = 0.01
MERGE = 2
MATCH = 0.05
MAX_STEPS = 100_000
CHUNK = 64

_A = [
    [],
    [1 / 5],
    [3 / 40, 9 / 40],
    [44 / 45, -56 / 15, 32 / 9],
    [19372 / 6561, -25360 / 2187, 64448 / 6561, -212 / 729],
    [9017 / 3168, -355 / 33, 46732 / 5247, 49 / 176, -5103 / 18656],
]
_B = [35 / 384, 0.0, 500 / 1113, 125 / 192, -2187 / 6784, 11 / 84]
_E = [71 / 57600, 0.0, -71 / 16695, 71 / 1920, -17253 / 339200, 22 / 525, -1 / 40]


def derivative(y: np.ndarray, mu: float) -> np.ndarray:
    """The derivative of states in the nondimensional rotating frame, one per row.

    A row of 42 entries is a state followed by its state transition matrix, row by row.
    """
    x, yy, z, vx, vy = y[:, 0], y[:, 1], y[:, 2], y[:, 3], y[:, 4]
    p = np.stack([x + mu, yy, z], axis=1)
    q = np.stack([x - 1 + mu, yy, z], axis=1)
    r1, r2 = (p * p).sum(1), (q * q).sum(1)
    a, b = (1 - mu) * r1**-1.5, mu * r2**-1.5
    out = np.empty_like(y)
    out[:, :3] = y[:, 3:6]
    out[:, 3:6] = -a[:, None] * p - b[:, None] * q
    out[:, 3] += 2 * vy + x
    out[:, 4] += -2 * vx + yy
    if y.shape[1] == 6:
        return out
    hessian = 3 * (a / r1)[:, None, None] * p[:, :, None] * p[:, None, :] + 3 * (b / r2)[:, None, None] * q[:, :, None] * q[:, None, :]
    hessian[:, [0, 1, 2], [0, 1, 2]] -= (a + b)[:, None]
    hessian[:, [0, 1], [0, 1]] += 1
    phi = y[:, 6:].reshape(-1, 6, 6)
    d = np.empty_like(phi)
    d[:, :3] = phi[:, 3:]
    d[:, 3:] = hessian @ phi[:, :3]
    d[:, 3] += 2 * phi[:, 4]
    d[:, 4] -= 2 * phi[:, 3]
    out[:, 6:] = d.reshape(-1, 36)
    return out


def integrate(y: np.ndarray, period: np.ndarray, mu: float, tol: float = TOLERANCE, record: bool = False) -> tuple[np.ndarray, np.ndarray]:
    """The rows of ``y`` integrated over their periods, with NaN in a row that is not finished within ``MAX_STEPS`` steps.

    The second array holds, with ``record``, the states of the first row at the ends of its accepted steps, the initial state
    included. It is empty without ``record``.
    """
    y = np.array(y, dtype=float)
    period = np.asarray(period, dtype=float)
    n = len(y)
    time, step, steps = np.zeros(n), np.full(n, 1e-3), np.zeros(n, dtype=int)
    active = np.flatnonzero(np.isfinite(y).all(1) & (period > 0))
    y[np.setdiff1d(np.arange(n), active)] = np.nan
    states = [y[0, :6].copy()] if record else []
    while len(active):
        ya, h, scale = y[active], np.minimum(step[active], 1 - time[active]), period[active][:, None]
        k = [scale * derivative(ya, mu)]
        for row in _A[1:]:
            k.append(scale * derivative(ya + h[:, None] * sum(c * kj for c, kj in zip(row, k, strict=False) if c), mu))
        new = ya + h[:, None] * sum(c * kj for c, kj in zip(_B, k, strict=False) if c)
        k.append(scale * derivative(new, mu))
        error = h[:, None] * sum(c * kj for c, kj in zip(_E, k, strict=False) if c)
        size = np.sqrt(np.mean((error / (tol + tol * np.maximum(np.abs(ya), np.abs(new)))) ** 2, axis=1))
        size = np.where(np.isfinite(size), size, np.inf)
        accepted = size <= 1
        done = active[accepted]
        y[done], time[done], steps[done] = new[accepted], time[done] + h[accepted], steps[done] + 1
        if record and active[0] == 0 and accepted[0]:
            states.append(new[0, :6].copy())
        step[active] = h * np.clip(0.9 * np.maximum(size, 1e-10) ** -0.2, 0.2, 5.0)
        failed = active[(steps[active] >= MAX_STEPS) | ~(step[active] > 1e-15)]
        y[failed] = np.nan
        time[failed] = 1.0
        active = active[time[active] < 1 - 1e-13]
    return y, np.array(states)


def monodromy(state: np.ndarray, period: np.ndarray, mu: float, tol: float = TOLERANCE) -> np.ndarray:
    """The monodromy matrix of every member, n by 6 by 6."""
    y = np.column_stack([state, np.tile(np.eye(6).ravel(), (len(state), 1))])
    return integrate(y, period, mu, tol)[0][:, 6:].reshape(-1, 6, 6)


def stability_indices(m: np.ndarray) -> np.ndarray:
    """The two nontrivial stability indices of every monodromy matrix, n by 2 and complex, the larger in size first.

    A matrix with NaN, of a member whose integration failed, gives NaN indices.
    """
    with np.errstate(all="ignore"):
        return _indices(m)


def _indices(m: np.ndarray) -> np.ndarray:
    trace = np.trace(m, axis1=-2, axis2=-1)
    square = np.einsum("...ij,...ji->...", m, m)
    alpha = 2 - trace
    beta = (alpha**2 + 2 - square) / 2
    # the sums of the two pairs are the roots s of s * s + alpha * s + beta - 2. the larger in size is taken without cancellation,
    # and the smaller from their product
    root = np.sqrt((alpha**2 - 4 * (beta - 2)).astype(complex))
    large = (-alpha - np.where(alpha >= 0, 1, -1) * root) / 2
    small = np.divide(beta - 2, large, out=np.zeros_like(large), where=large != 0)
    return np.stack([large, small], axis=-1) / 2


def crossings(nu: np.ndarray, jacobi: np.ndarray, pieces, stability: np.ndarray | None = None) -> list[tuple[float, str]]:
    """The bifurcations along an ordered branch, as the fractional index and the type of each, in their order along the branch.

    ``nu`` holds the indices of ``stability_indices``, and ``pieces`` the members that start a new piece of the branch. With
    ``stability``, the index of each member in the catalog, a member whose largest index differs from it by more than the relative
    ``AGREEMENT`` is left out, together with the crossings on both sides of it.
    """
    breaks = {int(i) for i in pieces}
    turn = np.diff(jacobi)
    trusted = np.isfinite(nu).all(1)
    if stability is not None:
        trusted &= np.abs(np.abs(nu).max(1) - stability) <= AGREEMENT * np.abs(stability)
    found = []
    for kind, (critical, _) in CRITICAL.items():
        product = np.where(trusted, ((critical - nu[:, 0]) * (critical - nu[:, 1])).real, np.nan)
        nearest = np.real(nu)[np.arange(len(nu)), np.argmin(np.abs(nu - critical), axis=1)]
        last = -np.inf
        for i in np.flatnonzero(product[:-1] * product[1:] < 0):
            if i + 1 in breaks:
                continue
            # a run of crossings, each within MERGE members of the one before, is kept as its first crossing
            last, previous = i, last
            if i - previous < MERGE:
                continue
            a, b = nearest[i] - critical, nearest[i + 1] - critical
            fraction = float(np.clip(a / (a - b), 0, 1)) if a != b else 0.5
            near = turn[max(i - 1, 0) : i + 2]
            fold = kind == "tangent" and (near > 0).any() and (near < 0).any()
            found.append((round(int(i) + fraction, 3), "fold" if fold else kind))
    return sorted(found)


def distance(points: np.ndarray, orbit: np.ndarray) -> np.ndarray:
    """The distance of each state of ``points`` from the closed polyline through the states of ``orbit``.

    The position and the velocity are each divided by their largest range over the orbit.
    """
    scale = np.repeat([max(np.ptp(orbit[:, :3], axis=0).max(), 1e-12), max(np.ptp(orbit[:, 3:], axis=0).max(), 1e-12)], 3)
    a = orbit / scale
    segment = np.roll(a, -1, axis=0) - a
    length = np.maximum((segment**2).sum(1), 1e-300)
    out = np.empty(len(points))
    for k, p in enumerate(points / scale):
        t = np.clip(((p - a) * segment).sum(1) / length, 0, 1)
        out[k] = np.sqrt(((a + t[:, None] * segment - p) ** 2).sum(1)).min()
    return out


def indices(state: np.ndarray, period: np.ndarray, mu: float) -> np.ndarray:
    """The two nontrivial stability indices of every member, n by 2 and complex."""
    return stability_indices(monodromy(state, period, mu))


def orbit(state: np.ndarray, period: float, mu: float) -> np.ndarray:
    """The states of one member at the ends of the steps of its integration over one period, the initial state included."""
    return integrate(state[None], np.array([period]), mu, record=True)[1]


def find(branches: dict[str, dict], mu: float, mirrors: dict[str, str], map: Callable = map) -> dict[str, list[dict]]:
    """The bifurcations of every branch of one system, each with ``at``, ``type``, and ``into``, the keys of the families born there.

    Each key of ``branches`` maps to the ``state``, ``period``, ``jacobi``, ``stability``, and ``pieces`` of its branch. Each key of
    ``mirrors`` is a branch that is the mirror image of the branch it maps to, and its crossings are taken from this branch. The
    integrations are run with ``map``, in chunks of at most ``CHUNK`` members, and ``pack.py`` passes the ``map`` of a process pool.
    """
    chunks = [(key, start) for key in branches if key not in mirrors for start in range(0, len(branches[key]["period"]), CHUNK)]
    parts = map(
        indices,
        [branches[key]["state"][start : start + CHUNK] for key, start in chunks],
        [branches[key]["period"][start : start + CHUNK] for key, start in chunks],
        [mu] * len(chunks),
    )
    nu: dict[str, list[np.ndarray]] = {}
    for (key, _), part in zip(chunks, parts, strict=True):
        nu.setdefault(key, []).append(part)
    found = {
        key: crossings(np.concatenate(parts), branches[key]["jacobi"], branches[key]["pieces"], branches[key].get("stability"))
        for key, parts in nu.items()
    }
    places = [(key, at, kind, round(at)) for key in branches for at, kind in found.get(mirrors.get(key, key), [])]
    orbits = map(
        orbit,
        [branches[key]["state"][member] for key, _, _, member in places],
        [branches[key]["period"][member] for key, _, _, member in places],
        [mu] * len(places),
    )
    out: dict[str, list[dict]] = {key: [] for key in branches}
    for (key, at, kind, member), samples in zip(places, orbits, strict=True):
        period = MULTIPLE[kind] * branches[key]["period"][member]
        into = []
        for other, candidate in branches.items():
            near = np.flatnonzero(np.abs(candidate["period"] / period - 1) <= PERIOD)
            if other != key and len(near) and len(samples) > 2 and distance(candidate["state"][near], samples).min() <= MATCH:
                into.append(other)
        out[key].append({"at": at, "type": "tangent" if kind == "fold" and into else kind, "into": into})
    return out
