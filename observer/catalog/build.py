from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import math
import sys
import time
from pathlib import Path
from typing import Any

import numpy as np

import pytycho as ty
from pytycho.catalog import COLUMNS, _locator_key, _member, _mirrored
from pytycho.objects import FORMAT, MODEL, VERSION

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
INPUT = HERE / "periodic-orbit-catalog-input.tyd"
RELEASES = HERE / "releases.json"
EXCLUDED = HERE / "excluded.json"
CORRECTED = HERE / "corrected.json"
UNITS = json.loads((HERE / "units.json").read_text(encoding="utf-8"))
CORRECTION = ("state", "period", "jacobi", "stability")
RELEASE = "2026.12"
DRAWN = 1000
SOURCES = ["JPL", "pydylan"]
CREDIT = "Data: NASA/JPL Solar System Dynamics"
GENERATOR = "site/catalog/build.py"
NAIF = {
    "Sun": 10,
    "Earth": 399,
    "Moon": 301,
    "Mars": 499,
    "Phobos": 401,
    "Jupiter": 599,
    "Europa": 502,
    "Saturn": 699,
    "Enceladus": 602,
    "Titan": 606,
}
NEGATE = {"z": [2, 5], "y": [1, 3, 5]}
ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz"


def load_pack():
    spec = importlib.util.spec_from_file_location("observer_catalog_pack", HERE / "pack.py")
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def thin_by_arc(points: np.ndarray, members: int) -> np.ndarray:
    n = len(points)
    if n <= members:
        return np.arange(n)
    steps = np.linalg.norm(np.diff(points, axis=0), axis=1)
    totals = np.cumsum(np.sort(steps))[n - members :]
    interval = np.min(totals / np.arange(1, members))
    arc = np.r_[0.0, np.cumsum(np.minimum(steps, interval) if interval > 0 else steps)]
    targets = np.linspace(0.0, arc[-1], members)
    after = np.clip(np.searchsorted(arc, targets), 1, n - 1)
    nearer = np.where(targets - arc[after - 1] < arc[after] - targets, after - 1, after)
    nearer[[0, -1]] = [0, n - 1]
    return np.unique(nearer)


def drawn_rows(columns: dict[str, np.ndarray], members: int) -> np.ndarray:
    if len(columns["period"]) <= members:
        return np.arange(len(columns["period"]))
    return thin_by_arc(load_pack().normalized(columns["state"], columns["period"]), members)


def undrawn_piece(pieces: list[int], count: int, rows: np.ndarray) -> int | None:
    bounds = [0, *pieces, count]
    at = np.searchsorted(rows, bounds)
    empty = np.flatnonzero(at[1:] == at[:-1])
    return bounds[empty[0]] if len(empty) else None


def text(value: Any) -> bytes:
    return (json.dumps(value, separators=(",", ":"), ensure_ascii=False, allow_nan=False) + "\n").encode("utf-8")


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def system_entry(meta: dict[str, Any]) -> dict[str, Any]:
    block = {
        "primary": meta["primary"],
        "secondary": meta["secondary"],
        "primary_naif": NAIF[meta["primary"]],
        "secondary_naif": NAIF[meta["secondary"]],
        **UNITS["systems"][meta["id"]],
    }
    recipe = {"model": MODEL, "mass_ratio": meta["mass_ratio"], "primary": block["primary_naif"], "secondary": block["secondary_naif"]}
    obj = {"kind": "system", "recipe": recipe, "system": block}
    return {"name": meta["id"], "identifier": ty.identifier(obj), "mass_ratio": meta["mass_ratio"], "system": block, "object": obj}


def exclusions(path: Path, release: str, branches: dict[str, dict[str, Any]], count: dict[str, int]) -> list[dict[str, Any]]:
    entries = json.loads(path.read_text(encoding="utf-8")).get(release, [])
    seen = set()
    for entry in entries:
        where = f"{path}: {entry}"
        if set(entry) != {"path", "row", "reason"}:
            raise SystemExit(f"{where} does not have the keys path, row, and reason")
        branch = branches.get(entry["path"])
        if branch is None:
            raise SystemExit(f"{where} does not name a branch of the input")
        if branch["mirror_of"]:
            raise SystemExit(f"{where} names a mirrored branch. Exclude the member of {branch['mirror_of']}, its partner")
        if type(entry["row"]) is not int or not 0 <= entry["row"] < count[entry["path"]]:
            raise SystemExit(f"{where} does not name a row of the {count[entry['path']]} of the branch")
        if not isinstance(entry["reason"], str) or not entry["reason"].strip():
            raise SystemExit(f"{where} does not give a reason")
        if (entry["path"], entry["row"]) in seen:
            raise SystemExit(f"{where} names a member twice")
        seen.add((entry["path"], entry["row"]))
    return sorted(entries, key=lambda e: (list(branches).index(e["path"]), e["row"]))


def finite(value: Any) -> bool:
    return type(value) in (int, float) and math.isfinite(value)


def corrections(
    path: Path, release: str, branches: dict[str, dict[str, Any]], count: dict[str, int], left_out: list[dict[str, Any]]
) -> dict[str, dict[int, dict[str, Any]]]:
    entries = json.loads(path.read_text(encoding="utf-8")).get(release, [])
    excluded = {(e["path"], e["row"]) for e in left_out}
    found: dict[str, dict[int, dict[str, Any]]] = {}
    for entry in entries:
        where = f"{path}: {entry}"
        if set(entry) != {"path", "row", *CORRECTION}:
            raise SystemExit(f"{where} does not have the keys path, row, state, period, jacobi, and stability")
        branch = branches.get(entry["path"])
        if branch is None:
            raise SystemExit(f"{where} does not name a branch of the input")
        if branch["mirror_of"]:
            raise SystemExit(f"{where} names a mirrored branch. Correct the member of {branch['mirror_of']}, its partner")
        if type(entry["row"]) is not int or not 0 <= entry["row"] < count[entry["path"]]:
            raise SystemExit(f"{where} does not name a row of the {count[entry['path']]} of the branch")
        if not isinstance(entry["state"], list) or len(entry["state"]) != 6 or not all(map(finite, entry["state"])):
            raise SystemExit(f"{where} does not give a state of 6 numbers")
        if not finite(entry["period"]) or not entry["period"] > 0:
            raise SystemExit(f"{where} does not give a positive period")
        if not finite(entry["jacobi"]) or not finite(entry["stability"]):
            raise SystemExit(f"{where} does not give a Jacobi constant and a stability index")
        if (entry["path"], entry["row"]) in excluded:
            raise SystemExit(f"{where} names an excluded member")
        if entry["row"] in found.setdefault(entry["path"], {}):
            raise SystemExit(f"{where} names a member twice")
        found[entry["path"]][entry["row"]] = entry
    return found


def corrected_columns(
    columns: dict[str, np.ndarray], changed: dict[int, dict[str, Any]], key: str
) -> tuple[dict[str, np.ndarray], list[dict[str, Any]]]:
    columns = {name: np.array(columns[name]) for name in COLUMNS}
    moved = []
    for row, entry in sorted(changed.items()):
        before = columns["state"][row].tolist()
        moved.append(
            {"path": key, "row": row, "moved": math.sqrt(sum((a - b) * (a - b) for a, b in zip(entry["state"], before, strict=True)))}
        )
        for name in CORRECTION:
            columns[name][row] = entry[name]
    return columns, moved


def blob_of(columns: dict[str, np.ndarray]) -> tuple[bytes, dict[str, dict[str, Any]]]:
    references = {name: ty.array_reference(column) for name, column in columns.items()}
    writer = ty.ContainerWriter(generator=GENERATOR, meta={"columns": {name: r["sha256"] for name, r in references.items()}}, raw=True)
    for name, column in columns.items():
        if references[name]["sha256"] not in writer.arrays:
            writer.add_array(references[name]["sha256"], column)
    return writer.to_bytes(), references


def family_object(system: dict[str, Any], references: dict[str, dict[str, Any]], source: np.ndarray) -> dict[str, Any]:
    names = {"name": SOURCES[0], **({"continued": SOURCES[1]} if (source == 1).any() else {})}
    return {
        "kind": "family",
        "recipe": {"model": MODEL, "mass_ratio": system["mass_ratio"], "state": references["state"], "period": references["period"]},
        "parameters": {"jacobi": references["jacobi"], "stability": references["stability"]},
        "source": names,
        "system": system["system"],
    }


def released(entry: dict[str, Any], keep: np.ndarray) -> dict[str, Any]:
    rows = np.flatnonzero(keep)
    count = len(rows)
    starts = sorted({int(np.searchsorted(rows, start)) for start in entry["pieces"]} - {0, count})
    ends = [end if keep[row] else None for end, row in zip(entry["ends"], (0, len(keep) - 1), strict=True)]
    bifurcations = []
    for bifurcation in entry["bifurcations"]:
        below, above = math.floor(bifurcation["at"]), math.ceil(bifurcation["at"])
        if keep[below] and keep[above]:
            at = int(np.searchsorted(rows, below)) + bifurcation["at"] - below
            bifurcations.append({**bifurcation, "at": round(at, 3)})
    return {"pieces": starts, "ends": ends, "bifurcations": bifurcations}


def mirrored_facts(facts: dict[str, Any], mirror: str, mirrors: dict[tuple[str, str], str]) -> dict[str, Any]:
    bifurcations = [{**b, "into": [mirrors.get((path, mirror), path) for path in b["into"]]} for b in facts["bifurcations"]]
    return {**facts, "bifurcations": bifurcations}


def bodies_and_maps(names: list[str]) -> tuple[dict[str, dict[str, Any]], dict[str, bytes]]:
    scene = ty.Scene()
    surface = scene.frame("surface")
    for name in names:
        scene.body(name, frame=surface, position=(0, 0, 0), radius=1.0, texture=name.lower(), rings="saturn" if name == "Saturn" else None)
    unused = scene.trajectory_set("unused", frame=surface)
    unused.add(np.zeros((2, 3)))
    scene.clock("fraction", channels=["@index"], frame_count=2)
    scene.panel("unused", frame=surface, reference=ty.reference(unused, 0), layers=[])
    container = ty.Container(scene.to_container())
    maps: dict[str, bytes] = {}

    def named(texture: str) -> str:
        kept = HERE / "maps" / f"{Path(texture).name}.webp"
        data = kept.read_bytes() if kept.is_file() else container.array(texture).tobytes()
        maps[f"map/{sha256(data)}.webp"] = data
        return sha256(data)

    bodies = {}
    for name, body in scene.to_document()["bodies"].items():
        bodies[name] = {
            **UNITS["bodies"][name],
            "texture": named(body["texture"]),
            **({"portrait": body["portrait"]} if "portrait" in body else {}),
        }
        if "rings" in body:
            bodies[name]["rings"] = {**body["rings"], "texture": named(body["rings"]["texture"])}
    return bodies, maps


def limits(columns: dict[str, np.ndarray]) -> dict[str, list[float]]:
    return {name: [float(columns[name].min()), float(columns[name].max())] for name in ("period", "jacobi", "stability")}


def locator(identifiers: list[tuple[int, list[str]]]) -> list[bytes]:
    total = sum(len(ids) for _, ids in identifiers)
    prefix = np.empty(total, np.uint16)
    key = np.empty(total, np.uint32)
    branch = np.empty(total, np.uint16)
    row = np.empty(total, np.uint32)
    at = 0
    for number, ids in identifiers:
        n = len(ids)
        prefix[at : at + n] = [ALPHABET.index(i[0]) << 5 | ALPHABET.index(i[1]) for i in ids]
        key[at : at + n] = [_locator_key(i) for i in ids]
        branch[at : at + n] = number
        row[at : at + n] = np.arange(n)
        at += n
    order = np.lexsort((row, branch, key, prefix))
    prefix, key, branch, row = prefix[order], key[order], branch[order], row[order]
    entries = np.concatenate(
        [
            key.astype(">u4").view(np.uint8).reshape(-1, 4),
            branch.astype(">u2").view(np.uint8).reshape(-1, 2),
            row.astype(">u4").view(np.uint8).reshape(-1, 4)[:, 1:],
        ],
        axis=1,
    )
    bounds = np.searchsorted(prefix, np.arange(1025))
    return [entries[bounds[p] : bounds[p + 1]].tobytes() for p in range(1024)]


def release_files(source: Path, release: str, excluded: Path, corrected: Path, drawn: int) -> dict[str, bytes]:
    data = source.read_bytes()
    container = ty.Container(data)
    meta = container.meta["catalog"]
    systems = {s["id"]: system_entry(s) for s in meta["systems"]}
    entries = {b["key"]: b for b in meta["branches"]}
    count = {key: b["count"] for key, b in entries.items()}
    left_out = exclusions(excluded, release, entries, count)
    changed = corrections(corrected, release, entries, count, left_out)
    moved: list[dict[str, Any]] = []
    files: dict[str, bytes] = {}
    stored: dict[str, dict[str, np.ndarray]] = {}
    choices: dict[str, dict[str, Any]] = {}
    facts: dict[str, dict[str, Any]] = {}
    mirrors = {(b["mirror_of"], b["mirror"]): key for key, b in entries.items() if b["mirror_of"]}
    branches, identifiers = [], []
    for number, (key, b) in enumerate(entries.items()):
        system = systems[b["system"]]
        if b["mirror_of"]:
            partner = stored[b["mirror_of"]]
            columns = {**partner, "state": _mirrored(partner["state"], NEGATE[b["mirror"]])}
            blob = branches[list(entries).index(b["mirror_of"])]["blob"]
            references = {name: ty.array_reference(columns[name]) for name in COLUMNS}
        else:
            keep = np.ones(b["count"], dtype=bool)
            keep[[e["row"] for e in left_out if e["path"] == key]] = False
            columns = {name: container.array(f"{key}/{name}") for name in COLUMNS}
            if key in changed:
                columns, rows = corrected_columns(columns, changed[key], key)
                moved += rows
            columns = {name: np.ascontiguousarray(columns[name][keep]) for name in COLUMNS}
            stored[key] = columns
            facts[key] = released(b, keep)
            content, references = blob_of(columns)
            blob = sha256(content)
            files[f"blob/{blob}.tyd"] = content
            rows = drawn_rows(columns, drawn)
            start = undrawn_piece(facts[key]["pieces"], len(columns["period"]), rows)
            if start is not None:
                raise SystemExit(
                    f"{source}: no displayed member is in the piece of {key} that starts at member {start}. Show more than {drawn} members"
                )
            choices[key] = {"blob": blob, "count": len(rows)}
            if len(rows) < len(columns["period"]):
                chosen, _ = blob_of(
                    {**{name: np.ascontiguousarray(columns[name][rows]) for name in COLUMNS}, "row": rows.astype(np.uint32)}
                )
                files[f"blob/{sha256(chosen)}.tyd"] = chosen
                choices[key]["blob"] = sha256(chosen)
        family = family_object(system, references, columns["source"])
        ident = ty.identifier(family)
        files[f"object/{ident}.tyo"] = text({"format": FORMAT, "version": VERSION, "objects": [family]})
        entry = {"path": key, "identifier": ident, "blob": blob, "count": len(columns["period"]), **limits(columns)}
        if b["mirror_of"]:
            entry["mirror"] = {"of": b["mirror_of"], "negate": NEGATE[b["mirror"]]}
        entry["drawn"] = choices[b["mirror_of"] or key]
        entry.update(mirrored_facts(facts[b["mirror_of"]], b["mirror"], mirrors) if b["mirror_of"] else facts[key])
        branches.append(entry)
        state, period, jacobi, stability = (columns[name].tolist() for name in COLUMNS[:4])
        names = [SOURCES[s] for s in columns["source"].tolist()]
        identifiers.append(
            (number, [ty.identifier(_member(system, state[i], period[i], jacobi[i], stability[i], names[i])) for i in range(len(period))])
        )
    unknown = sorted({path for b in branches for f in b["bifurcations"] for path in f["into"]} - set(entries))
    if unknown:
        raise SystemExit(f"{source}: a bifurcation is born into {', '.join(unknown)}, which is not a branch of the input")
    bodies, maps = bodies_and_maps(sorted({s["system"][k] for s in systems.values() for k in ("primary", "secondary")}))
    files.update(maps)
    for system in systems.values():
        obj = system.pop("object")
        ty.validate_object(obj)
        files[f"object/{system['identifier']}.tyo"] = text({"format": FORMAT, "version": VERSION, "objects": [obj]})
    for name, content in files.items():
        if name.startswith("object/"):
            ty.read(content)
    shards = locator(identifiers)
    for p, shard in enumerate(shards):
        files[f"{release}/locator/{ALPHABET[p >> 5]}{ALPHABET[p & 31]}.bin"] = shard
    objects = sorted(name for name in files if name.startswith("object/"))
    manifest = {
        "format": "tycho-catalog",
        "version": "1.0",
        "release": release,
        "source": {"title": meta["title"], "address": meta["address"], "retrieved": meta["retrieved"], "credit": CREDIT},
        "input": sha256(data),
        "sources": SOURCES,
        "systems": list(systems.values()),
        "branches": branches,
        "excluded": left_out,
        "corrected": moved,
        "bodies": bodies,
        "locator": sha256(b"".join(shards)),
        "objects": sha256(b"".join(files[name] for name in objects)),
    }
    files[f"{release}/manifest.json"] = text(manifest)
    return files


def releases_text(release: str, manifest: str, pinned: dict[str, Any] | None) -> bytes:
    listed = [r for r in (pinned or {}).get("releases", []) if r["release"] != release]
    doi = next((r["doi"] for r in (pinned or {}).get("releases", []) if r["release"] == release), None)
    listed = sorted([*listed, {"release": release, "manifest": manifest, "doi": doi}], key=lambda r: r["release"])
    return text({"format": "tycho-releases", "version": "1.0", "releases": listed})


def build(
    root: Path,
    source: Path = INPUT,
    *,
    release: str = RELEASE,
    excluded: Path = EXCLUDED,
    corrected: Path = CORRECTED,
    releases: Path | None = RELEASES,
    drawn: int = DRAWN,
) -> dict[str, Any]:
    if not source.is_file():
        raise FileNotFoundError(f"{source} does not exist. Download it with `uv run python observer/build.py --fetch`")
    files = release_files(source, release, excluded, corrected, drawn)
    manifest = sha256(files[f"{release}/manifest.json"])
    if releases is None:
        files["releases.json"] = releases_text(release, manifest, None)
    else:
        pinned = json.loads(releases.read_text(encoding="utf-8"))
        entry = next((r for r in pinned["releases"] if r["release"] == release), None)
        if entry is None or entry["manifest"] != manifest:
            raise SystemExit(
                f"the build does not reproduce the manifest of release {release} pinned in {releases}: its SHA-256 is {manifest}. "
                "Run observer/catalog/build.py --pin only when the release is not yet published"
            )
        files["releases.json"] = releases.read_bytes()
    for name, content in files.items():
        path = root / name
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
    return {"manifest": manifest, "files": len(files), "bytes": sum(map(len, files.values()))}


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Writes a release of the catalog as static files.")
    parser.add_argument("--out", type=Path, required=True, help="the root of the catalog, into which the files are written")
    parser.add_argument("--input", type=Path, default=INPUT, help="the data container of the periodic orbit catalog")
    parser.add_argument("--release", default=RELEASE, help="the name of the release")
    parser.add_argument("--pin", action="store_true", help=f"write the SHA-256 of the manifest into {RELEASES.relative_to(ROOT)}")
    args = parser.parse_args(argv)
    started = time.perf_counter()
    if args.pin:
        files = release_files(args.input, args.release, EXCLUDED, CORRECTED, DRAWN)
        pinned = json.loads(RELEASES.read_text(encoding="utf-8")) if RELEASES.is_file() else None
        RELEASES.write_bytes(releases_text(args.release, sha256(files[f"{args.release}/manifest.json"]), pinned))
    summary = build(args.out, args.input, release=args.release)
    seconds = time.perf_counter() - started
    print(f"wrote {summary['files']} files of {summary['bytes']:,} bytes in {seconds:.1f} s, manifest {summary['manifest']}")


if __name__ == "__main__":
    sys.exit(main())
