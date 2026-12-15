from __future__ import annotations

import itertools
import math
from collections.abc import Callable

import numpy as np

TOLERANCE = 1e-12
CRITICAL = {"tangent": (1.0, 1), "doubling": (-1.0, 2), "tripling": (-0.5, 3), "quadrupling": (0.0, 4)}
MULTIPLE = {"fold": 1, **{kind: n for kind, (_, n) in CRITICAL.items()}}
PERIOD = 0.005
MATCH = {1: 0.05, 2: 0.005, 3: 0.005, 4: 0.005}
AGREEMENT = 0.01
NOISE = 8.0
DEPTH = 1e-5
COLLISION = 1e-3
ORDER = 6
WINDOW = 32
MERGE = 2
COARSE = 0.5
MAX_STEPS = 1_000_000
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
    y = np.array(y, dtype=float)
    period = np.asarray(period, dtype=float)
    n = len(y)
    time, step, steps = np.zeros(n), np.full(n, 1e-3), np.zeros(n, dtype=int)
    active = np.flatnonzero(np.isfinite(y).all(1) & (period > 0))
    y[np.setdiff1d(np.arange(n), active)] = np.nan
    states = [np.r_[0.0, y[0, :6]]] if record else []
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
            states.append(np.r_[time[0], new[0, :6]])
        step[active] = h * np.clip(0.9 * np.maximum(size, 1e-10) ** -0.2, 0.2, 5.0)
        failed = active[(steps[active] >= MAX_STEPS) | ~(step[active] > 1e-15)]
        y[failed] = np.nan
        time[failed] = 1.0
        active = active[time[active] < 1 - 1e-13]
    return y, np.array(states)


def monodromy(state: np.ndarray, period: np.ndarray, mu: float, tol: float = TOLERANCE) -> np.ndarray:
    y = np.column_stack([state, np.tile(np.eye(6).ravel(), (len(state), 1))])
    return integrate(y, period, mu, tol)[0][:, 6:].reshape(-1, 6, 6)


def trivial(state: np.ndarray, mu: float) -> tuple[np.ndarray, np.ndarray]:
    flow = derivative(state, mu)
    gradient = np.column_stack([flow[:, 3] - 2 * state[:, 4], flow[:, 4] + 2 * state[:, 3], flow[:, 5], -state[:, 3:]])
    return flow, gradient


def stability_indices(m: np.ndarray, flow: np.ndarray, gradient: np.ndarray) -> np.ndarray:
    with np.errstate(all="ignore"):
        return _indices(m, flow, gradient)


def _indices(m: np.ndarray, flow: np.ndarray, gradient: np.ndarray) -> np.ndarray:
    e = flow / np.linalg.norm(flow, axis=-1, keepdims=True)
    h = gradient - (gradient * e).sum(-1, keepdims=True) * e
    h /= np.linalg.norm(h, axis=-1, keepdims=True)
    projected = m - (m @ e[..., None]) * e[..., None, :] - (m @ h[..., None]) * h[..., None, :]
    total = np.trace(projected, axis1=-2, axis2=-1)
    product = (total**2 - np.einsum("...ij,...ji->...", projected, projected)) / 2 - 2
    root = np.sqrt((total**2 - 4 * product).astype(complex))
    large = (total + np.where(total >= 0, 1, -1) * root) / 2
    small = np.divide(product, large, out=np.zeros_like(large), where=large != 0)
    return np.stack([large, small], axis=-1) / 2


def catalog_index(nu: np.ndarray) -> np.ndarray:
    with np.errstate(all="ignore"):
        size = np.abs(nu + np.sqrt(nu * nu - 1))
        size = np.maximum(size, 1 / size).max(1)
        return (size + 1 / size) / 2


def scatter(value: np.ndarray) -> np.ndarray:
    if len(value) <= ORDER:
        return np.zeros(len(value))
    rough = np.abs(np.diff(np.where(np.isfinite(value), value, 0.0), ORDER))
    before = WINDOW + ORDER // 2
    windows = np.lib.stride_tricks.sliding_window_view(np.pad(rough, (before, 2 * WINDOW + ORDER - before), mode="reflect"), 2 * WINDOW + 1)
    return np.median(windows, axis=1) / (0.6745 * math.sqrt(math.comb(2 * ORDER, ORDER)))


def crossings(
    nu: np.ndarray, jacobi: np.ndarray, pieces, stability: np.ndarray | None = None, index: int | None = None
) -> list[tuple[float, str]]:
    breaks = {int(i) for i in pieces}
    turn = np.diff(jacobi)
    trusted = np.isfinite(nu).all(1)
    if stability is not None:
        trusted &= np.abs(catalog_index(nu) - stability) <= AGREEMENT * np.abs(stability)
    blocked = np.cumsum(~trusted)

    def changes(value: np.ndarray, sided: np.ndarray):
        above = value >= 0
        for i, j in itertools.pairwise(sided):
            if above[i] == above[j] or blocked[i] != blocked[j] or any(k in breaks for k in range(i + 1, j + 1)):
                continue
            signs = i + np.flatnonzero(above[i:j] != above[i + 1 : j + 1])
            k = signs[len(signs) // 2]
            yield i, j, k, round(float(k + value[k] / (value[k] - value[k + 1])), 3)

    found = []
    followed = nu if index is None else nu[:, [index]]
    for kind, (critical, _) in CRITICAL.items():
        value = np.prod(followed - critical, axis=1).real
        depth = np.abs(followed - critical).min(1)
        last = -np.inf
        for i, j, k, at in changes(value, np.flatnonzero(trusted & (np.abs(value) > NOISE * scatter(value)) & (depth > DEPTH))):
            if kind != "tangent" and step(followed[k], followed[k + 1], critical) > COARSE:
                continue
            last, previous = int(at), last
            if int(at) - previous < MERGE:
                continue
            near = turn[max(i - 1, 0) : j + 1]
            fold = kind == "tangent" and (near > 0).any() and (near < 0).any()
            found.append((at, "fold" if fold else kind))
    if index is not None:
        return sorted(found)
    gap = (((nu[:, 0] - nu[:, 1]) / 2) ** 2).real
    half = ((nu[:, 0] + nu[:, 1]) / 2).real
    last = {}
    for _, _, k, at in changes(gap, np.flatnonzero(trusted & (np.abs(gap) > COLLISION**2))):
        kind = "krein" if abs(np.interp(at, [k, k + 1], half[k : k + 2])) < 1 else "hyperbolic"
        last[kind], previous = int(at), last.get(kind, -np.inf)
        if int(at) - previous >= MERGE:
            found.append((at, kind))
    return sorted(found)


def step(before: np.ndarray, after: np.ndarray, critical: float) -> float:
    changes = [np.inf]
    for paired in (after, after[::-1]):
        crossed = (np.real(before) - critical) * (np.real(paired) - critical) <= 0
        if crossed.any():
            changes.append(np.abs(paired - before)[crossed].max())
    return float(min(changes))


def distance(points: np.ndarray, orbit: np.ndarray) -> np.ndarray:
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
    m = monodromy(state, period, mu)
    return np.column_stack([stability_indices(m, *trivial(state, mu)), (m[:, 2, 2] + m[:, 5, 5]) / 2])


def born(samples: np.ndarray, period: float, multiple: int, branches: dict[str, dict]) -> list[str]:
    into = []
    for key, branch in branches.items():
        if len(samples) <= 2:
            continue
        near = np.flatnonzero(np.abs(branch["period"] / (multiple * period) - 1) <= PERIOD)
        if len(near) and distance(branch["state"][near], samples).min() <= MATCH[multiple]:
            into.append(key)
    return into


def orbit(state: np.ndarray, period: float, mu: float) -> np.ndarray:
    return integrate(state[None], np.array([period]), mu, record=True)[1][:, 1:]


def find(branches: dict[str, dict], mu: float, mirrors: dict[str, str], map: Callable = map) -> dict[str, list[dict]]:
    chunks = [(key, start) for key in branches if key not in mirrors for start in range(0, len(branches[key]["period"]), CHUNK)]
    parts = map(
        indices,
        [branches[key]["state"][start : start + CHUNK] for key, start in chunks],
        [branches[key]["period"][start : start + CHUNK] for key, start in chunks],
        [mu] * len(chunks),
    )
    split: dict[str, list[np.ndarray]] = {}
    for (key, _), part in zip(chunks, parts, strict=True):
        split.setdefault(key, []).append(part)
    nu = {key: np.concatenate(parts) for key, parts in split.items()}
    found: dict[str, list[tuple[float, str, bool]]] = {}
    for key, value in nu.items():
        given = (branches[key]["jacobi"], branches[key]["pieces"], branches[key].get("stability"))
        if branches[key]["planar"]:
            value[:, 0], value[:, 1] = np.real(value[:, 0] + value[:, 1] - value[:, 2]), value[:, 2]
            found[key] = sorted((at, kind, index == 1) for index in (0, 1) for at, kind in crossings(value[:, :2], *given, index=index))
        else:
            found[key] = [(at, kind, False) for at, kind in crossings(value[:, :2], *given)]
    places = [
        (key, at, kind, round(at), out_of_plane) for key in branches for at, kind, out_of_plane in found.get(mirrors.get(key, key), [])
    ]
    births = [place for place in places if place[2] in MULTIPLE]
    orbits = iter(
        map(
            orbit,
            [branches[key]["state"][member] for key, _, _, member, _ in births],
            [branches[key]["period"][member] for key, _, _, member, _ in births],
            [mu] * len(births),
        )
    )
    out: dict[str, list[dict]] = {key: [] for key in branches}
    for key, at, kind, member, out_of_plane in places:
        if kind not in MULTIPLE:
            out[key].append({"at": at, "type": kind, "into": []})
            continue
        samples = next(orbits)
        source, planar = mirrors.get(key, key), branches[key]["planar"]
        others = {
            other: branch
            for other, branch in branches.items()
            if mirrors.get(other, other) != source and not (planar and branch["planar"] == out_of_plane)
        }
        into = born(samples, branches[key]["period"][member], MULTIPLE[kind], others)
        out[key].append({"at": at, "type": "tangent" if kind == "fold" and into else kind, "into": into})
    return out
