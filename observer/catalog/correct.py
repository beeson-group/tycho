from __future__ import annotations

import argparse
import importlib.util
import json
import math
import sys
import time
from collections.abc import Callable
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path
from typing import Any

import numpy as np

import pytycho as ty
from pytycho import cr3bp
from pytycho.catalog import _mirrored

HERE = Path(__file__).resolve().parent
INPUT = HERE / "periodic-orbit-catalog-input.tyd"
EXCLUDED = HERE / "excluded.json"
CORRECTED = HERE / "corrected.json"
RELEASE = "2026.12"
ITERATIONS = 20
GOAL = 0.01
STABILITY_TOLERANCE = 0.005
SHIFT_LIMIT = 0.1
CANDIDATE = "The member does not close with the mass ratio of its system"
MIRROR = "The mirror image of the member does not close with the mass ratio of its system"
NOT_CLOSED = f"{CANDIDATE}, and the corrector does not close it."
OTHER_ORBIT = f"{CANDIDATE}, and the periodic orbit nearest to it has another stability index."
DUPLICATE = f"{CANDIDATE}, and the periodic orbit nearest to it is the orbit of a neighbor."
FAR = (
    f"{CANDIDATE}, and the periodic orbit nearest to it is farther from it than a tenth of the distance to the nearer of its two neighbors."
)


def _negate() -> dict[str, list[int]]:
    spec = importlib.util.spec_from_file_location("observer_catalog_build", HERE / "build.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module.NEGATE


NEGATE = _negate()


def is_candidate(state: Any, period: float, mass_ratio: float, negations: list[list[int]]) -> bool:
    states = [np.array(state, dtype=np.float64), *(_mirrored(np.array([state], dtype=np.float64), n)[0] for n in negations)]
    return any(cr3bp.is_candidate((s, period, mass_ratio)) for s in states)


def left_out(path: str, row: int, reason: str, state: Any, period: float, mass_ratio: float, negations: list[list[int]]) -> dict[str, Any]:
    mirror = not cr3bp.is_candidate((state, period, mass_ratio)) and is_candidate(state, period, mass_ratio, negations)
    return {"path": path, "row": row, "reason": reason.replace(CANDIDATE, MIRROR, 1) if mirror else reason}


def miss(state: np.ndarray, period: float, mass_ratio: float) -> tuple[np.ndarray, np.ndarray, float]:
    after, matrix = cr3bp.monodromy((state, period, mass_ratio))
    return after, matrix, float(np.linalg.norm(after - state) / (cr3bp.CLOSURE_TOLERANCE * np.linalg.norm(matrix)))


def nearest_periodic_orbit(state: Any, period: float, mass_ratio: float) -> tuple[np.ndarray, float, np.ndarray, float]:
    x = np.array(state, dtype=np.float64)
    t = float(period)
    best: tuple[np.ndarray, float, np.ndarray, float] | None = None
    for _ in range(ITERATIONS):
        try:
            after, matrix, ratio = miss(x, t, mass_ratio)
        except ValueError:
            break
        if best is None or ratio < best[3]:
            best = (x.copy(), t, matrix, ratio)
        if ratio <= GOAL:
            break
        jacobian = np.column_stack([matrix - np.eye(6), cr3bp.derivative(after, mass_ratio)])
        u, s, vt = np.linalg.svd(jacobian)
        step = -vt[:5].T @ ((u[:, :5].T @ (after - x)) / s[:5])
        x = x + step[:6]
        t = t + step[6]
        if not (t > 0 and np.isfinite(x).all()):
            break
    if best is None:
        raise ValueError("the member cannot be propagated over its period")
    return best


def stability_index(matrix: np.ndarray) -> float:
    total = float(np.trace(matrix)) - 2
    product = (total * total - float(np.trace(matrix @ matrix)) - 2) / 2
    discriminant = total * total - 4 * product
    root = math.sqrt(abs(discriminant))
    sums = (
        [complex((total + root) / 2), complex((total - root) / 2)]
        if discriminant >= 0
        else [complex(total / 2, root / 2), complex(total / 2, -root / 2)]
    )
    largest = 1.0
    for value in sums:
        spread = np.sqrt(complex(value * value - 4))
        largest = max(largest, abs((value + spread) / 2), abs((value - spread) / 2))
    return (largest + 1 / largest) / 2


def orbit_stability_index(state: Any, period: float, mass_ratio: float) -> float:
    points = cr3bp.propagate(state, mass_ratio, period, rtol=1e-13, atol=1e-13).states
    r1 = np.sqrt((points[:, 0] + mass_ratio) ** 2 + points[:, 1] ** 2 + points[:, 2] ** 2)
    r2 = np.sqrt((points[:, 0] - 1.0 + mass_ratio) ** 2 + points[:, 1] ** 2 + points[:, 2] ** 2)
    point = points[int(np.argmax(np.minimum(r1, r2)))]
    _, matrix = cr3bp.monodromy((point, period, mass_ratio))
    flow = cr3bp.derivative(point, mass_ratio)
    gradient = np.array([flow[3] - 2 * point[4], flow[4] + 2 * point[3], flow[5], -point[3], -point[4], -point[5]])
    e = flow / np.linalg.norm(flow)
    h = gradient - float(gradient @ e) * e
    h /= np.linalg.norm(h)
    projected = matrix - np.outer(matrix @ e, e) - np.outer(matrix @ h, h)
    total = float(np.trace(projected))
    product = (total * total - float(np.trace(projected @ projected))) / 2.0 - 2.0
    root = np.sqrt(complex(total * total - 4.0 * product))
    large = (total + (1.0 if total >= 0 else -1.0) * root) / 2.0
    small = product / large if large != 0 else 0.0
    largest = 1.0
    for nu in (large / 2.0, small / 2.0):
        size = abs(nu + np.sqrt(complex(nu * nu - 1.0)))
        largest = max(largest, size, 1.0 / size)
    index = float((largest + 1.0 / largest) / 2.0)
    return 1.0 if index - 1.0 < 1e-4 else index


def corrected_member(task: tuple[str, int, float, list[float], float, float, float, list[list[int]]]) -> dict[str, Any]:
    path, row, mass_ratio, state, period, stability, spacing, negations = task
    if not is_candidate(state, period, mass_ratio, negations):
        return {
            "path": path,
            "row": row,
            "state": list(state),
            "period": period,
            "jacobi": float(cr3bp.jacobi(state, mass_ratio)),
            "stability": orbit_stability_index(state, period, mass_ratio),
        }
    try:
        x, t, matrix, _ = nearest_periodic_orbit(state, period, mass_ratio)
    except ValueError:
        return left_out(path, row, NOT_CLOSED, state, period, mass_ratio, negations)
    if is_candidate(x, t, mass_ratio, negations):
        return left_out(path, row, NOT_CLOSED, state, period, mass_ratio, negations)
    index = stability_index(matrix)
    if abs(index - stability) > STABILITY_TOLERANCE * stability:
        return left_out(path, row, OTHER_ORBIT, state, period, mass_ratio, negations)
    if float(np.linalg.norm(x - state)) > SHIFT_LIMIT * spacing:
        return left_out(path, row, FAR, state, period, mass_ratio, negations)
    return {"path": path, "row": row, "state": x.tolist(), "period": t, "jacobi": float(cr3bp.jacobi(x, mass_ratio)), "stability": index}


def same_orbit(task: tuple[float, list[float], float, list[float], float]) -> bool:
    mass_ratio, state, period, other, other_period = task
    return cr3bp.distance((state, period, mass_ratio), (other, other_period, mass_ratio)) <= cr3bp.SAME_ORBIT_TOLERANCE


def listed(path: Path, release: str) -> list[dict[str, Any]]:
    return json.loads(path.read_text(encoding="utf-8")).get(release, []) if path.is_file() else []


def written(path: Path, release: str, entries: list[dict[str, Any]]) -> None:
    others = {k: v for k, v in (json.loads(path.read_text(encoding="utf-8")) if path.is_file() else {}).items() if k != release}
    blocks = []
    for name, rows in sorted({**others, release: entries}.items()):
        lines = ",\n".join(json.dumps(row, allow_nan=False) for row in rows)
        blocks.append(f"{json.dumps(name)}: [\n{lines}\n]" if rows else f"{json.dumps(name)}: []")
    path.write_text("{" + ",\n".join(blocks) + "}\n", encoding="utf-8")


def mapped(function: Callable[[Any], Any], tasks: list[Any], processes: int | None) -> list[Any]:
    if processes == 1:
        return [function(task) for task in tasks]
    with ProcessPoolExecutor(processes) as pool:
        return list(pool.map(function, tasks, chunksize=4))


def correct(source: Path, release: str, excluded: Path, corrected: Path, processes: int | None = None) -> dict[str, int]:
    container = ty.Container(source.read_bytes())
    meta = container.meta["catalog"]
    mass_ratio = {s["id"]: s["mass_ratio"] for s in meta["systems"]}
    branches = {b["key"]: b for b in meta["branches"]}
    order = list(branches)
    members = sorted(
        {(e["path"], e["row"]) for e in [*listed(excluded, release), *listed(corrected, release)]}, key=lambda m: (order.index(m[0]), m[1])
    )
    columns = {
        path: {name: container.array(f"{path}/{name}") for name in ("state", "period", "stability")} for path in {m[0] for m in members}
    }

    def spacing(path: str, row: int) -> float:
        states = columns[path]["state"]
        return min((float(np.linalg.norm(states[row] - states[r])) for r in (row - 1, row + 1) if 0 <= r < len(states)), default=math.inf)

    def negations(path: str) -> list[list[int]]:
        return [NEGATE[b["mirror"]] for b in branches.values() if b["mirror_of"] == path]

    tasks = [
        (
            path,
            row,
            mass_ratio[branches[path]["system"]],
            columns[path]["state"][row].tolist(),
            float(columns[path]["period"][row]),
            float(columns[path]["stability"][row]),
            spacing(path, row),
            negations(path),
        )
        for path, row in members
    ]
    results = {(r["path"], r["row"]): r for r in mapped(corrected_member, tasks, processes)}

    def stored(path: str, row: int) -> tuple[list[float], float]:
        member = results.get((path, row))
        if member is None:
            return columns[path]["state"][row].tolist(), float(columns[path]["period"][row])
        return member["state"], member["period"]

    while True:
        pairs = []
        for (path, row), member in results.items():
            if "state" not in member:
                continue
            count = len(columns[path]["period"])
            below = next((r for r in range(row - 1, -1, -1) if "reason" not in results.get((path, r), {})), None)
            above = next((r for r in range(row + 1, count) if "reason" not in results.get((path, r), {})), None)
            pairs += [
                ((path, row), (mass_ratio[branches[path]["system"]], *stored(path, row), *stored(path, r)))
                for r in (below, above)
                if r is not None
            ]
        same = mapped(same_orbit, [task for _, task in pairs], processes)
        duplicates = {key for (key, _), found in zip(pairs, same, strict=True) if found}
        if not duplicates:
            break
        for path, row in duplicates:
            state, period = columns[path]["state"][row], float(columns[path]["period"][row])
            results[(path, row)] = left_out(path, row, DUPLICATE, state, period, mass_ratio[branches[path]["system"]], negations(path))
    kept = [results[key] for key in results if "state" in results[key]]
    out = [results[key] for key in results if "state" not in results[key]]
    written(corrected, release, kept)
    written(excluded, release, out)
    return {"corrected": len(kept), "excluded": len(out)}


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(
        description="Corrects the members of the input that do not close, and writes the corrected and the excluded members of a release."
    )
    parser.add_argument("--input", type=Path, default=INPUT, help="the data container of the periodic orbit catalog")
    parser.add_argument("--release", default=RELEASE, help="the name of the release")
    parser.add_argument("--processes", type=int, default=None, help="the number of processes, by default one per core")
    args = parser.parse_args(argv)
    started = time.perf_counter()
    summary = correct(args.input, args.release, EXCLUDED, CORRECTED, args.processes)
    print(f"corrected {summary['corrected']} members and left out {summary['excluded']} in {time.perf_counter() - started:.0f} s")


if __name__ == "__main__":
    sys.exit(main())
