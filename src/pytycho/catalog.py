"""The catalog of periodic orbits of TyCHO, read from the static files of its releases with :func:`get` and :func:`query`.

The files and the addresses are described on the Catalog page of the docs. The catalog is read from a URL or from a local folder,
e.g. a downloaded release, and the files of a release are checked against the SHA-256 with which they are pinned.
"""

from __future__ import annotations

import base64
import functools
import hashlib
import json
import os
import re
import urllib.error
import urllib.request
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

import numpy as np

from .container import Container
from .objects import MODEL, identifier, read

CATALOG = "https://tycho.observer/catalog/"
COLUMNS = ("state", "period", "jacobi", "stability", "source")
ENTRY = 9

_IDENTIFIER = re.compile(r"[0-9a-hjkmnp-tv-z]{32}")
_RELEASE = re.compile(r"[0-9]{4}\.(0[1-9]|1[0-2])")
_LIBRATION_POINT = re.compile(r"L[0-9]")
_TO_RFC4648 = str.maketrans("0123456789abcdefghjkmnpqrstvwxyz", "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567")
_TIMEOUT = 60


def _split_path(path: str) -> tuple[str, str, int | None, str | None]:
    system, family, *rest = path.split("/")
    libr = next((int(p[1:]) for p in rest if _LIBRATION_POINT.fullmatch(p)), None)
    branch = next((p for p in rest if not _LIBRATION_POINT.fullmatch(p)), None)
    return system, family, libr, branch


def _member(system: Mapping[str, Any], state: list[float], period: float, jacobi: float, stability: float, source: str) -> dict[str, Any]:
    return {
        "kind": "periodic-orbit",
        "recipe": {"model": MODEL, "mass_ratio": system["mass_ratio"], "state": state, "period": period},
        "parameters": {"jacobi": jacobi, "stability": stability},
        "source": {"name": source},
        "system": dict(system["system"]),
    }


def _mirrored(state: np.ndarray, negate: Sequence[int]) -> np.ndarray:
    out = np.array(state, dtype=np.float64)
    out[:, list(negate)] *= -1.0
    return out


def _digest(ident: str) -> bytes:
    return base64.b32decode(ident.translate(_TO_RFC4648))


def _locator_key(ident: str) -> int:
    return (int.from_bytes(_digest(ident)[:6], "big") >> 6) & 0xFFFFFFFF


def _is_url(catalog: str) -> bool:
    return catalog.startswith(("http://", "https://"))


def _fetch(catalog: str, path: str) -> bytes:
    try:
        if _is_url(catalog):
            with urllib.request.urlopen(catalog.rstrip("/") + "/" + path, timeout=_TIMEOUT) as response:
                return response.read()
        return (Path(catalog) / path).read_bytes()
    except OSError as error:
        if isinstance(error, urllib.error.HTTPError):
            error.close()
        raise OSError(f"catalog-fetch: {path} of {catalog} could not be fetched: {error}") from error


def _checked(data: bytes, sha256: str, what: str) -> bytes:
    if hashlib.sha256(data).hexdigest() != sha256:
        raise ValueError(f"catalog-hash: the SHA-256 of {what} is not {sha256}, with which it is pinned")
    return data


def _releases(catalog: str) -> list[dict[str, Any]]:
    data = json.loads(_fetch(catalog, "releases.json"))
    if data.get("format") != "tycho-releases" or not data.get("releases"):
        raise ValueError(f"catalog-file: releases.json of {catalog} is not a list of releases of the catalog")
    return data["releases"]


@functools.lru_cache(maxsize=16)
def _manifest(catalog: str, release: str, sha256: str) -> dict[str, Any]:
    path = f"{release}/manifest.json"
    manifest = json.loads(_checked(_fetch(catalog, path), sha256, path))
    systems = {s["name"] for s in manifest["systems"]}
    for branch in manifest["branches"]:
        if _split_path(branch["path"])[0] not in systems:
            raise ValueError(f"catalog-file: {path} has the branch {branch['path']}, whose system is not among its systems")
    return manifest


@functools.lru_cache(maxsize=32)
def _blob(catalog: str, sha256: str) -> Container:
    path = f"blob/{sha256}.tyd"
    return Container(_checked(_fetch(catalog, path), sha256, path))


def _object(catalog: str, ident: str) -> dict[str, Any]:
    objects = read(_fetch(catalog, f"object/{ident}.tyo"))
    if len(objects) != 1 or identifier(objects[0]) != ident:
        raise ValueError(f"catalog-hash: object/{ident}.tyo does not contain one object with the identifier {ident}")
    return objects[0]


def _catalog(catalog: str | os.PathLike[str]) -> str:
    return catalog if isinstance(catalog, str) and _is_url(catalog) else os.fspath(catalog)


def _release(catalog: str, release: str | None) -> dict[str, Any]:
    releases = _releases(catalog)
    if release is None:
        entry = releases[-1]
    else:
        entry = next((r for r in releases if r["release"] == release), None)
        if entry is None:
            raise LookupError(
                f"catalog-release: the catalog does not have the release {release}, but {', '.join(r['release'] for r in releases)}"
            )
    return _manifest(catalog, entry["release"], entry["manifest"])


def _columns(catalog: str, entry: Mapping[str, Any]) -> dict[str, np.ndarray]:
    blob = _blob(catalog, entry["blob"])
    columns = {name: blob.array(sha256) for name, sha256 in blob.meta["columns"].items()}
    if "mirror" in entry:
        columns["state"] = _mirrored(columns["state"], entry["mirror"]["negate"])
    return columns


def _members(
    manifest: Mapping[str, Any], entry: Mapping[str, Any], columns: Mapping[str, np.ndarray], rows: Sequence[int]
) -> list[dict[str, Any]]:
    name = _split_path(entry["path"])[0]
    system = next(s for s in manifest["systems"] if s["name"] == name)
    sources = manifest["sources"]
    state, period, jacobi, stability, source = (columns[c] for c in COLUMNS)
    return [
        _member(system, state[i].tolist(), float(period[i]), float(jacobi[i]), float(stability[i]), sources[int(source[i])]) for i in rows
    ]


def _locate(catalog: str, manifest: Mapping[str, Any], ident: str, path: str | None) -> dict[str, Any] | None:
    stored = next((s for s in manifest["systems"] if s["identifier"] == ident), None) or next(
        (b for b in manifest["branches"] if b["identifier"] == ident), None
    )
    if stored is not None:
        return _object(catalog, ident)
    data = _fetch(catalog, f"{manifest['release']}/locator/{ident[:2]}.bin")
    entries = np.frombuffer(data, np.uint8).reshape(-1, ENTRY).astype(np.uint32)
    keys = entries[:, 0] << 24 | entries[:, 1] << 16 | entries[:, 2] << 8 | entries[:, 3]
    key = _locator_key(ident)
    found = entries[np.searchsorted(keys, key, "left") : np.searchsorted(keys, key, "right")]
    candidates = [(int(e[4] << 8 | e[5]), int(e[6] << 16 | e[7] << 8 | e[8])) for e in found]
    candidates.sort(key=lambda c: manifest["branches"][c[0]]["path"] != path)
    for number, row in candidates:
        entry = manifest["branches"][number]
        (member,) = _members(manifest, entry, _columns(catalog, entry), [row])
        if identifier(member) == ident:
            return member
    return None


def get(address: str, *, release: str | None = None, catalog: str | os.PathLike[str] = CATALOG) -> dict[str, Any]:
    """The object of an identifier, of an address, or of a name, from a release of the catalog.

    An address is an identifier, optionally followed by ``@`` and a release, and then by ``/`` and the path of a branch, e.g.
    ``egn1g3arpztp66sd2syq5q84f6yj1340@2026.12/earth-moon/halo/L1/N``. A name is the path of a branch, e.g. ``earth-moon/halo/L1/N``,
    or the name of a system, e.g. ``earth-moon``, optionally followed by ``@`` and a release. A name gives the family object of the
    branch or the system object. A link to the Single object tool, whose fragment is an address, is read as this address.

    A periodic orbit is found through the locator of the release, and its identifier is checked. When a release is given neither
    in the address nor in ``release``, an identifier is looked for from the latest release to the oldest, and a name is taken
    from the latest release. ``catalog`` is the URL or the local folder of the root of the catalog. Raises :class:`LookupError`
    when the object is not in the catalog, :class:`OSError` when a file cannot be fetched, and :class:`ValueError` when a file
    differs from the SHA-256 with which it is pinned.
    """
    root = _catalog(catalog)
    text = address.rpartition("#")[2]
    head, at, tail = text.partition("@")
    given, _, path = tail.partition("/") if at else ("", "", "")
    if given and not _RELEASE.fullmatch(given):
        raise ValueError(f"catalog-address: {given!r} in {address!r} is not a release, i.e. a year and a month such as 2026.12")
    if given and release is not None and given != release:
        raise ValueError(f"catalog-address: the address {address!r} gives the release {given}, while release is {release}")
    release = release or given or None
    if _IDENTIFIER.fullmatch(head):
        names = [release] if release else [r["release"] for r in reversed(_releases(root))]
        for name in names:
            found = _locate(root, _release(root, name), head, path or None)
            if found is not None:
                return found
        raise LookupError(f"catalog-identifier: the identifier {head} is not in the release {' or '.join(names)} of the catalog")
    if path:
        raise ValueError(
            f"catalog-address: {address!r} is neither an address nor a name, since a path does not follow the release of a name"
        )
    manifest = _release(root, release)
    system = next((s for s in manifest["systems"] if s["name"] == head), None)
    branch = next((b for b in manifest["branches"] if b["path"] == head), None)
    if system is None and branch is None:
        raise LookupError(
            f"catalog-name: {head!r} is neither an identifier nor a system or a branch of the release {manifest['release']} of the catalog"
        )
    return _object(root, (system or branch or {})["identifier"])


def _overlaps(limits: Sequence[float], low: float | None, high: float | None) -> bool:
    return (low is None or limits[1] >= low) and (high is None or limits[0] <= high)


def query(
    sys: str,
    family: str,
    libr: int | str | None = None,
    branch: str | None = None,
    *,
    periodmin: float | None = None,
    periodmax: float | None = None,
    jacobimin: float | None = None,
    jacobimax: float | None = None,
    stabmin: float | None = None,
    stabmax: float | None = None,
    release: str | None = None,
    catalog: str | os.PathLike[str] = CATALOG,
) -> list[dict[str, Any]]:
    """The periodic orbits of a family of the catalog within the bounds, with the parameter names of the periodic orbit API of JPL.

    ``sys`` is the system, e.g. ``"earth-moon"``, ``family`` the family, e.g. ``"halo"``, ``libr`` the libration point, e.g. ``1``,
    and ``branch`` the branch, e.g. ``"N"``. Without ``libr`` or ``branch``, every libration point or every branch of the family is
    taken. The bounds of the period, the Jacobi constant, and the stability index are inclusive, in the normalized units of the
    system. Each orbit is an object of the kind ``periodic-orbit``, with the Jacobi constant and the stability index in
    ``parameters``, and with ``source`` and ``system``. The orbits are given in the order of the branches and of the members along
    each branch.

    Without ``release``, the latest release is read. ``catalog`` is the URL or the local folder of the root of the catalog. Raises
    :class:`LookupError` when the release does not have a branch of this family, :class:`OSError` when a file cannot be fetched,
    and :class:`ValueError` when a file differs from the SHA-256 with which it is pinned.
    """
    root = _catalog(catalog)
    manifest = _release(root, release)
    point = None if libr is None else int(str(libr).removeprefix("L"))
    named = [
        e
        for e in manifest["branches"]
        if _split_path(e["path"])[:2] == (sys, family)
        and (point is None or _split_path(e["path"])[2] == point)
        and (branch is None or _split_path(e["path"])[3] == str(branch))
    ]
    if not named:
        wanted = "/".join([sys, family] + ([f"L{point}"] if point is not None else []) + ([str(branch)] if branch is not None else []))
        raise LookupError(f"catalog-name: the release {manifest['release']} of the catalog does not have a branch {wanted}")
    bounds = {"period": (periodmin, periodmax), "jacobi": (jacobimin, jacobimax), "stability": (stabmin, stabmax)}
    orbits: list[dict[str, Any]] = []
    for entry in named:
        if not all(_overlaps(entry[name], low, high) for name, (low, high) in bounds.items()):
            continue
        columns = _columns(root, entry)
        keep = np.ones(entry["count"], dtype=bool)
        for name, (low, high) in bounds.items():
            if low is not None:
                keep &= columns[name] >= low
            if high is not None:
                keep &= columns[name] <= high
        orbits += _members(manifest, entry, columns, np.flatnonzero(keep).tolist())
    return orbits
