from __future__ import annotations

import argparse
import importlib
import json
import sys
from collections import Counter
from collections.abc import Callable
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import numpy as np

import pytycho as ty

HERE = Path(__file__).resolve().parent
OUT = HERE / "periodic-orbit-catalog-input.tyd"
TITLE = "Three-Body Periodic Orbit Catalog"
ADDRESS = "https://ssd.jpl.nasa.gov/tools/periodic_orbits.html"
SYSTEMS = {
    "sun-earth": ("Sun-Earth", "Sun", "Earth", 695700.0),
    "sun-mars": ("Sun-Mars", "Sun", "Mars", 695700.0),
    "earth-moon": ("Earth-Moon", "Earth", "Moon", 6378.1366),
    "mars-phobos": ("Mars-Phobos", "Mars", "Phobos", 3396.19),
    "jupiter-europa": ("Jupiter-Europa", "Jupiter", "Europa", 71492.0),
    "saturn-enceladus": ("Saturn-Enceladus", "Saturn", "Enceladus", 60268.0),
    "saturn-titan": ("Saturn-Titan", "Saturn", "Titan", 60268.0),
}
FAMILIES = {
    "lyapunov": "Lyapunov",
    "halo": "Halo",
    "vertical": "Vertical",
    "axial": "Axial",
    "longp": "Long period",
    "short": "Short period",
    "butterfly": "Butterfly",
    "dragonfly": "Dragonfly",
    "dro": "Distant retrograde",
    "dpo": "Distant prograde",
    "lpo": "Low prograde",
    "resonant": "Resonant",
}
PLANAR_FAMILIES = {"lyapunov", "longp", "short", "dro", "dpo", "lpo", "resonant"}
FIELDS = ("x", "y", "z", "vx", "vy", "vz", "jacobi", "period", "stability")
MIRRORS = {
    **{(f, None, "S"): ((f, None, "N"), "z") for f in ("butterfly", "dragonfly")},
    **{("halo", p, "S"): (("halo", p, "N"), "z") for p in (1, 2, 3)},
    **{(f, 5, None): ((f, 4, None), "y") for f in ("vertical", "axial", "longp", "short")},
}
MIRROR = 1e-7
MIRROR_STABILITY = 1e-4
DUPLICATE = 1e-10
JUMP = 10.0
SMOOTH_COSINE = 0.98
NEIGHBORHOOD = 25


def key_of(system: str, family: str, libr: int | None, branch: str | None) -> str:
    return "/".join([system, family] + ([f"L{libr}"] if libr else []) + ([branch] if branch else []))


def parse_name(name: str) -> tuple[str, str, int | None, str | None]:
    system, family, *rest = Path(name).stem.split("_")
    libr = next((int(p[1:]) for p in rest if p[0] == "L" and p[1:].isdigit()), None)
    branch = next((p for p in rest if not (p[0] == "L" and p[1:].isdigit())), None)
    return system, family, libr, branch


def mirror(state: np.ndarray, plane: str) -> np.ndarray:
    out = np.array(state, dtype=float)
    out[:, [2, 5] if plane == "z" else [1, 3, 5]] *= -1
    return out


def normalized(state: np.ndarray, period: np.ndarray) -> np.ndarray:

    def scaled(block: np.ndarray) -> np.ndarray:
        span = float(np.ptp(block, axis=0).max()) if len(block) else 0.0
        return block / span if span > 0 else block

    return np.column_stack([scaled(state[:, :3]), scaled(state[:, 3:]), scaled(period[:, None])])


def deduplicate(rows: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    n = len(rows)
    stands_for = np.arange(n)
    jacobi = rows[:, 6]
    window = int(np.max(np.searchsorted(jacobi, jacobi + DUPLICATE, side="right") - np.arange(n))) if n else 0
    flipped = rows.copy()
    flipped[:, [2, 5]] *= -1
    for k in range(1, window):
        a, b = rows[:-k], rows[k:]
        same = np.abs(a[:, [6, 7]] - b[:, [6, 7]]).max(1) <= DUPLICATE
        identical = same & (np.abs(a[:, :6] - b[:, :6]).max(1) <= DUPLICATE)
        mirrored = same & (np.abs(a[:, :6] - flipped[k:, :6]).max(1) <= DUPLICATE)
        for i in np.flatnonzero(identical | mirrored):
            j = i + k
            first, second = stands_for[i], stands_for[j]
            if first == second:
                continue
            keep, drop = (first, second) if rows[first, 5] >= rows[second, 5] or identical[i] else (second, first)
            stands_for[stands_for == drop] = keep
    return np.flatnonzero(stands_for == np.arange(n)), stands_for


def spanning_tree(points: np.ndarray) -> np.ndarray:
    n = len(points)
    parent = np.full(n, -1)
    best = np.full(n, np.inf)
    done = np.zeros(n, dtype=bool)
    current = 0
    for _ in range(n - 1):
        done[current] = True
        best[current] = np.inf
        d = np.sqrt(((points - points[current]) ** 2).sum(1))
        closer = (d < best) & ~done
        best[closer] = d[closer]
        parent[closer] = current
        current = int(np.argmin(np.where(done, np.inf, best)))
    return parent


def _farthest(neighbors: list[list[tuple[int, float]]], start: int) -> tuple[int, np.ndarray]:
    n = len(neighbors)
    distance = np.full(n, -1.0)
    previous = np.full(n, -1)
    distance[start] = 0.0
    stack = [start]
    while stack:
        node = stack.pop()
        for other, length in neighbors[node]:
            if distance[other] < 0:
                distance[other] = distance[node] + length
                previous[other] = node
                stack.append(other)
    return int(np.argmax(distance)), previous


def order_along_curve(points: np.ndarray) -> np.ndarray:
    n = len(points)
    if n < 3:
        return np.arange(n)
    order = tree_path(points)
    if steps(points).sum() < 2 * steps(points[order]).sum():
        order = min([order, untangle(points, np.arange(n))], key=lambda o: float(steps(points[o]).sum()))
    return order if order[0] < order[-1] else order[::-1]


def tree_path(points: np.ndarray) -> np.ndarray:
    n = len(points)
    parent = spanning_tree(points)
    neighbors: list[list[tuple[int, float]]] = [[] for _ in range(n)]
    for child, p in enumerate(parent):
        if p >= 0:
            length = float(np.linalg.norm(points[child] - points[p]))
            neighbors[child].append((int(p), length))
            neighbors[p].append((child, length))
    a, _ = _farthest(neighbors, 0)
    b, previous = _farthest(neighbors, a)
    path = [b]
    while path[-1] != a:
        path.append(int(previous[path[-1]]))
    on_path = np.zeros(n, dtype=bool)
    on_path[path] = True
    for spur in np.flatnonzero(~on_path):
        p = points[path]
        to_spur = np.linalg.norm(p - points[spur], axis=1)
        inner = to_spur[:-1] + to_spur[1:] - np.linalg.norm(np.diff(p, axis=0), axis=1)
        costs = np.concatenate([[to_spur[0]], inner, [to_spur[-1]]])
        at = int(np.argmin(costs))
        path.insert(at, int(spur))
    return untangle(points, np.array(path))


def steps(points: np.ndarray) -> np.ndarray:
    return np.linalg.norm(np.diff(points, axis=0), axis=1)


def jumps(points: np.ndarray) -> np.ndarray:
    delta = np.diff(points, axis=0)
    d = np.linalg.norm(delta, axis=1)
    if len(d) == 0:
        return np.array([], dtype=int)
    padded = np.pad(d, NEIGHBORHOOD, constant_values=np.nan)
    local = np.nanmedian(np.lib.stride_tricks.sliding_window_view(padded, 2 * NEIGHBORHOOD + 1), axis=1)
    candidates = np.flatnonzero(d > JUMP * local)
    alignment = np.einsum("ij,ij->i", delta[:-1], delta[1:]) >= SMOOTH_COSINE * d[:-1] * d[1:]
    turns = np.r_[False, ~alignment] | np.r_[~alignment, False]
    return candidates[turns[candidates]]


def untangle(points: np.ndarray, order: np.ndarray) -> np.ndarray:
    n = len(order)
    for _ in range(n):
        p = points[order]

        def length(i: int, j: int, p: np.ndarray = p) -> float:
            return float(np.linalg.norm(p[i] - p[j])) if 0 <= i < n and 0 <= j < n else 0.0

        cuts = [-1, *jumps(p).tolist(), n - 1]
        delta, a, b = (
            min(
                (length(a, b) + length(a + 1, b + 1) - length(a, a + 1) - length(b, b + 1), a, b)
                for i, a in enumerate(cuts)
                for b in cuts[i + 1 :]
                if (a, b) != (-1, n - 1)
            )
            if len(cuts) > 2
            else (0.0, -1, -1)
        )
        if delta >= -1e-12 * float(steps(p).sum()):
            break
        order = np.concatenate([order[: a + 1], order[a + 1 : b + 1][::-1], order[b + 1 :]])
    return order


def pieces(points: np.ndarray) -> list[int]:
    return [int(i) + 1 for i in jumps(points)]


def rows_of(members: list[list[float | None]]) -> np.ndarray:
    return np.array([[np.nan if v is None else float(v) for v in row] for row in members], dtype=float).reshape(-1, len(FIELDS))


def read_added(path: Path) -> dict:
    added = json.loads(path.read_text())
    if tuple(added.get("fields", ())) != FIELDS:
        raise SystemExit(f"{path} has the fields {added.get('fields')}, not {list(FIELDS)}")
    for field, expected in zip(("system", "family", "libr", "branch"), parse_name(path.name), strict=True):
        if field not in added or added[field] != expected:
            raise SystemExit(f"{path} has {field} {added.get(field)!r}. Its file name requires {expected!r}")
    return added


def attach(rows: np.ndarray, source: np.ndarray, ends: list, start: np.ndarray, added: dict, name: str):
    last = len(rows) - 1
    for end in added["ends"]:
        index = end.get("start_index")
        position = start[index] if type(index) is int and 0 <= index < len(start) else -1
        if position not in (0, last):
            first_row = np.flatnonzero(start == 0)[0]
            last_row = np.flatnonzero(start == last)[0]
            raise SystemExit(f"{name}: start_index {index!r} must be {first_row} or {last_row} to start at a branch end")
        side = 0 if position == 0 and (last != 0 or ends[0] is None) else 1
        if ends[side] is not None:
            raise SystemExit(f"{name}: start_index {index} continues the same end twice")
        members = rows_of(end["members"])
        ends[side] = {"reason": end.get("reason"), "detail": end.get("detail")}
        if side == 0:
            rows, source = np.vstack([members[::-1], rows]), np.concatenate([np.ones(len(members), np.uint8), source])
        else:
            rows, source = np.vstack([rows, members]), np.concatenate([source, np.ones(len(members), np.uint8)])
    return rows, source, ends


def read_branch(path: Path) -> dict | None:
    answer = json.loads(path.read_text())
    data = rows_of(answer.get("data", []))
    if len(data) == 0:
        return None
    system, family, libr, branch = parse_name(path.name)
    by_jacobi = np.argsort(data[:, 6], kind="stable")
    rank = np.empty(len(data), dtype=int)
    rank[by_jacobi] = np.arange(len(data))
    data = data[by_jacobi]
    kept, stands_for = deduplicate(data)
    rows = data[kept]
    order = order_along_curve(normalized(rows[:, :6], rows[:, 7]))
    rows = rows[order]
    position = np.empty(len(kept), dtype=int)
    position[order] = np.arange(len(order))
    return {
        "key": key_of(system, family, libr, branch),
        "system": system,
        "family": family,
        "libr": libr,
        "branch": branch,
        "answer": answer,
        "rows": rows,
        "start": position[np.searchsorted(kept, stands_for)][rank],
        "duplicates": len(data) - len(kept),
    }


def mirror_difference(branch: dict, partner: dict, plane: str) -> tuple[float, float]:
    a, b = branch["rows"], partner["rows"]
    if a.shape != b.shape or len(a) == 0:
        return np.inf, np.inf
    states = np.abs(a[:, :6] - mirror(b[:, :6], plane)).max()
    others = np.abs(a[:, 6:8] - b[:, 6:8]).max()
    stability = (np.abs(a[:, 8] - b[:, 8]) / np.maximum(np.abs(b[:, 8]), 1.0)).max()
    return float(max(states, others)), float(stability)


def limits(rows: np.ndarray) -> dict[str, list[float]]:
    return {f: [float(np.nanmin(rows[:, i])), float(np.nanmax(rows[:, i]))] for f, i in (("period", 7), ("jacobi", 6), ("stability", 8))}


def system_meta(system: str, answer: dict) -> dict:
    name, primary, secondary, radius = SYSTEMS[system]
    s = answer["system"]
    return {
        "id": system,
        "name": name,
        "primary": primary,
        "secondary": secondary,
        "mass_ratio": float(s["mass_ratio"]),
        "lunit": float(s["lunit"]),
        "tunit": float(s["tunit"]),
        "radius_primary": radius,
        "radius_secondary": float(s["radius_secondary"]),
        "L": [[float(v) for v in s[f"L{i}"]] for i in range(1, 6)],
    }


def find_bifurcations(branches: dict[str, dict], systems: dict[str, dict], map: Callable = map) -> dict[str, list[dict]]:
    if str(HERE) not in sys.path:
        sys.path.insert(0, str(HERE))
    bifurcations = importlib.import_module("bifurcations")

    found: dict[str, list[dict]] = {}
    for system in systems.values():
        members, mirrors = {}, {}
        for key, branch in branches.items():
            if branch["system"] != system["id"]:
                continue
            source = branches[branch.get("mirror_of", key)]
            rows = source["rows"]
            state = mirror(rows[:, :6], branch["mirror"]) if "mirror_of" in branch else rows[:, :6]
            members[key] = {
                "state": state,
                "period": rows[:, 7],
                "jacobi": rows[:, 6],
                "stability": rows[:, 8],
                "pieces": source["pieces"],
                "planar": branch["family"] in PLANAR_FAMILIES,
            }
            if "mirror_of" in branch:
                mirrors[key] = branch["mirror_of"]
        of_system = bifurcations.find(members, system["mass_ratio"], mirrors, map)
        print(f"{system['id']:32} {sum(len(b) for b in of_system.values()):6d} bifurcations and collisions", flush=True)
        found.update(of_system)
    return found


def sort_key(path: Path) -> tuple:
    system, family, libr, branch = parse_name(path.name)
    return (list(SYSTEMS).index(system), list(FAMILIES).index(family), libr or 0, branch or "")


def pack(jpl: Path, added: Path | None, out: Path, map: Callable = map) -> dict:
    manifest = json.loads((jpl / "manifest.json").read_text()) if (jpl / "manifest.json").is_file() else {}
    paths = sorted((p for p in jpl.glob("*.json") if p.name != "manifest.json"), key=sort_key)
    added_paths = {path.name: path for path in added.glob("*.json")} if added is not None else {}
    branches: dict[str, dict] = {}
    systems: dict[str, dict] = {}
    for path in paths:
        branch = read_branch(path)
        if branch is None:
            continue
        branch["added_path"] = added_paths.pop(path.name, None)
        systems.setdefault(branch["system"], system_meta(branch["system"], branch["answer"]))
        branches[branch["key"]] = branch
    if added_paths:
        raise SystemExit(f"{added_paths[min(added_paths)]} has no JPL answer with members")

    for branch in branches.values():
        rule = MIRRORS.get((branch["family"], branch["libr"], branch["branch"]))
        if rule is None:
            continue
        (family, libr, side), plane = rule
        partner = branches.get(key_of(branch["system"], family, libr, side))
        if partner is None:
            continue
        states, stability = mirror_difference(branch, partner, plane)
        print(f"{branch['key']:32} mirror of {partner['key']}: {states:.2e} in the state, {stability:.2e} in the stability", flush=True)
        copy = plane == "z" and mirror_difference(branch, partner, "y")[0] <= MIRROR
        if copy:
            print(f"{branch['key']:32} holds the orbits of {partner['key']}, and it is computed as their mirror image", flush=True)
        if copy or (states <= MIRROR and stability <= MIRROR_STABILITY):
            branch.update(mirror_of=partner["key"], mirror=plane, mirror_difference=[states, stability])

    for branch in branches.values():
        path = branch["added_path"]
        if "mirror_of" in branch:
            if path is not None:
                print(f"skipping {path.name}. The mirrored branch takes its continuation from {branch['mirror_of']}", flush=True)
            continue
        rows = branch["rows"]
        count = len(rows)
        source = np.zeros(count, dtype=np.uint8)
        ends: list = [None, None]
        if path is not None:
            continuation = read_added(path)
            rows, source, ends = attach(rows, source, ends, branch["start"], continuation, path.name)
            branch["generator"] = continuation.get("generator")
        points = normalized(rows[:, :6], rows[:, 7])
        d = steps(points)
        cuts = pieces(points)
        branch.update(rows=rows, source=source, ends=ends, pieces=cuts)
        print(
            f"{branch['key']:32} {len(rows):6d} members, {count:6d} from JPL, {branch['duplicates']:5d} duplicates, "
            f"largest step {float(d.max() / np.median(d)) if len(d) else 0.0:7.1f} medians, {len(cuts) + 1} pieces",
            flush=True,
        )

    bifurcations = find_bifurcations(branches, systems, map)
    writer = ty.ContainerWriter(generator=f"pytycho {ty.__version__}, examples/periodic-orbit-catalog/pack.py")
    entries = []
    for branch in branches.values():
        source = branches[branch["mirror_of"]] if "mirror_of" in branch else branch
        rows = source["rows"]
        entries.append(
            {
                "key": branch["key"],
                "system": branch["system"],
                "family": branch["family"],
                "libr": branch["libr"],
                "branch": branch["branch"],
                "count": len(rows),
                "whole": len(rows),
                "jpl": int((source["source"] == 0).sum()),
                "added": int((source["source"] == 1).sum()),
                "mirror_of": branch.get("mirror_of"),
                **({"mirror": branch["mirror"]} if "mirror_of" in branch else {}),
                "limits": limits(rows),
                "ends": source["ends"],
                "pieces": source["pieces"],
                "bifurcations": bifurcations[branch["key"]],
            }
        )
        if "mirror_of" in branch:
            continue
        key = branch["key"]
        writer.add_array(f"{key}/state", rows[:, :6], "float64")
        writer.add_array(f"{key}/period", rows[:, 7], "float64")
        writer.add_array(f"{key}/jacobi", rows[:, 6], "float64")
        writer.add_array(f"{key}/stability", rows[:, 8], "float64")
        writer.add_array(f"{key}/source", branch["source"], "uint8")

    present = {b["family"] for b in branches.values()}
    families = [{"id": f, "name": name, "planar": f in PLANAR_FAMILIES} for f, name in FAMILIES.items() if f in present]
    generators = Counter(b["generator"] for b in branches.values() if b.get("generator"))
    retrieved = sorted(entry["retrieved"][:10] for entry in manifest.values())
    meta = {
        "title": TITLE,
        "address": ADDRESS,
        "retrieved": retrieved[-1] if retrieved else None,
        "added_by": ", ".join(generators) or None,
        "systems": list(systems.values()),
        "families": families,
        "branches": entries,
    }
    writer.meta["catalog"] = meta
    writer.meta["answers"] = {name: entry["sha256"] for name, entry in manifest.items()}
    out.parent.mkdir(parents=True, exist_ok=True)
    writer.write(out)
    stored = [e for e in entries if not e["mirror_of"]]
    members, size = sum(e["count"] for e in stored), out.stat().st_size / 1e6
    print(f"wrote {out}: {len(stored)} stored and {len(entries) - len(stored)} mirrored branches, {members} members, {size:.1f} MB")
    return meta


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("--jpl", type=Path, default=HERE / "data" / "jpl", help="the folder of JPL's answers that fetch.py keeps")
    parser.add_argument("--added", type=Path, default=None, help="the folder of the members computed with PyDyLAN")
    parser.add_argument("--out", type=Path, default=OUT, help="the container to write")
    args = parser.parse_args(argv)
    with ProcessPoolExecutor() as pool:
        pack(args.jpl, args.added, args.out, pool.map)


if __name__ == "__main__":
    sys.exit(main())
