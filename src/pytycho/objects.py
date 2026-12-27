"""Objects, i.e. astrodynamics results such as periodic orbits, and the ``.tyo`` files and links in which they are exchanged.

An object is a dict with a ``kind`` and a ``recipe``, i.e. what is needed to compute it again, and the optional blocks
``parameters``, ``source``, ``system``, and ``samples``. Its identifier is computed from the kind and the recipe alone. The
format, the identifier, and every rule named in an :class:`ObjectError` are given on the Objects page of the docs.
"""

from __future__ import annotations

import base64
import hashlib
import itertools
import json
import math
import numbers
import os
import re
import struct
import zlib
from collections.abc import Iterable, Mapping
from typing import Any, NoReturn

import numpy as np

from .container import DTYPES, Container, ContainerError, stored_array

FORMAT = "tycho-objects"
VERSION = "1.0"
MODEL = "cr3bp/1"
FROZEN_KINDS = ("system", "equilibrium-point", "periodic-orbit", "family", "trajectory", "transfer", "low-thrust-transfer")
LINK = "#tyo="
LINK_TEXT_LIMIT = 16 * 2**20
"""The largest length in bytes of the inflated text of a link, 16 MiB, above which :func:`decode_link` refuses the link."""

_OBJECT_KEYS = ("kind", "recipe", "parameters", "source", "system", "samples")
_BODIES = ("primary", "secondary")
_MASS_RATIO = (lambda x: 0 < x <= 0.5, "(0, 0.5]")
_UNIT = (lambda x: 0 <= x <= 1, "[0, 1]")
_POSITIVE = (lambda x: x > 0, "(0, inf)")
_MODELS = {
    "cr3bp/1": ({"mass_ratio": _MASS_RATIO}, False),
    "cr3bp/2": ({"mass_ratio": _MASS_RATIO, "secondary_parameter": _UNIT}, False),
    "s2bp/1": ({"mass_ratio": _MASS_RATIO}, False),
    "er3bp/1": ({"mass_ratio": _MASS_RATIO, "eccentricity": (lambda x: 0 <= x < 1, "[0, 1)")}, True),
    "bcr4bp/1": (
        {
            "mass_ratio": _MASS_RATIO,
            "sun_parameter": _UNIT,
            "sun_mass": _POSITIVE,
            "sun_distance": _POSITIVE,
            "initial_sun_angle": (lambda _: True, "(-inf, inf)"),
        },
        True,
    ),
    "hr4bp/1": ({"mass_ratio": _MASS_RATIO, "hill_parameter": (lambda x: x >= 0, "[0, inf)")}, True),
    "ephemeris/1": ({}, True),
}
_EPHEMERIS = "ephemeris/1"
_MODEL_KINDS = {_EPHEMERIS: ("trajectory",)}
_MODEL_KEYS = {_EPHEMERIS: {"kernels", "frame", "center", "bodies"}}
_KIND_KEYS = {
    "system": set(),
    "equilibrium-point": {"point"},
    "periodic-orbit": {"state", "period"},
    "family": {"state", "period"},
    "trajectory": {"state", "duration"},
    "transfer": {"departure", "arrival", "burns", "time_of_flight"},
    "low-thrust-transfer": {"departure", "arrival", "thrust_acceleration", "exhaust_velocity", "thrust", "time_of_flight"},
}
_TIMED_KINDS = ("periodic-orbit", "family", "trajectory")
_BOUNDARY_KINDS = ("periodic-orbit",)
_SYSTEM_KEYS = {
    "primary": "name",
    "secondary": "name",
    "primary_naif": "integer",
    "secondary_naif": "integer",
    "length_km": "positive",
    "time_s": "positive",
}
_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz"
_LARGEST = 2**53 - 1
_SHA256 = re.compile(r"[0-9a-f]{64}")
_BASE64URL = re.compile(r"[A-Za-z0-9_-]*")
_DATE = re.compile(r"([0-9]{4})-([0-9]{2})-([0-9]{2})")
_DECIMAL = re.compile(r"-?[0-9]+(\.[0-9]+)?")
_SURROGATE = re.compile("[\ud800-\udfff]")
_LEVELS = 64
_OBJECT_LEVEL = 3


class ObjectError(ValueError):
    """An object, a ``.tyo`` file, a link, or an array reference that breaks one of the rules `object-json` to `object-link`."""


def _fail(rule: str, message: str) -> NoReturn:
    raise ObjectError(f"{rule}: {message}")


def _is_number(v: Any) -> bool:
    return isinstance(v, numbers.Real) and not isinstance(v, (bool, np.bool_))


def _is_finite(v: Any) -> bool:
    try:
        return _is_number(v) and math.isfinite(float(v))
    except OverflowError:
        return False


def _shown(v: Any) -> str:
    try:
        return repr(v)
    except ValueError:
        return "an integer of more digits than Python converts to text"


def _is_integer(v: Any) -> bool:
    return _is_number(v) and -_LARGEST <= v <= _LARGEST and float(v).is_integer()


def _is_count(v: Any) -> bool:
    return _is_integer(v) and v >= 0


def _string(s: str, where: str) -> str:
    if s.startswith("="):
        _fail("object-canonical", f"{where}: the string {s!r} begins with =, which marks a number in canonical bytes")
    if any(c in '"\\' or not " " <= c <= "~" for c in s):
        _fail("object-canonical", f'{where}: the string {s!r} has a character outside printable ASCII, a ", or a \\')
    return s


def _number(v: Any, where: str) -> str:
    if isinstance(v, numbers.Integral) and abs(int(v)) > _LARGEST:
        _fail("object-canonical", f"{where}: the integer {_shown(v)} is above 2**53 - 1 in magnitude")
    x = float(v)
    if not math.isfinite(x):
        _fail("object-canonical", f"{where}: {x} is not a finite number")
    if abs(x) > _LARGEST:
        _fail("object-canonical", f"{where}: {x!r} is above 2**53 - 1 in magnitude")
    return "=" + struct.pack(">d", x + 0.0).hex()


def _too_deep(level: int, where: str, rule: str) -> None:
    if level > _LEVELS:
        _fail(rule, f"{where}: the arrays and objects nest deeper than {_LEVELS} levels in a file")


def _canonical(v: Any, where: str, level: int) -> str:
    if isinstance(v, Mapping):
        _too_deep(level, where, "object-canonical")
        for key in v:
            if not isinstance(key, str):
                _fail("object-canonical", f"{where}: the key {key!r} is not a string")
            _string(key, where)
        return "{" + ",".join(f'"{k}":{_canonical(v[k], f"{where}.{k}", level + 1)}' for k in sorted(v)) + "}"
    if isinstance(v, (list, tuple)):
        _too_deep(level, where, "object-canonical")
        return "[" + ",".join(_canonical(x, f"{where}[{i}]", level + 1) for i, x in enumerate(v)) + "]"
    if isinstance(v, str):
        return f'"{_string(v, where)}"'
    if _is_number(v):
        return f'"{_number(v, where)}"'
    _fail("object-canonical", f"{where}: {_shown(v)} is not an object, an array, a string, or a number")


def canonical_bytes(obj: Mapping[str, Any]) -> bytes:
    """The canonical bytes of the kind and the recipe of ``obj``, from which its identifier is computed.

    Every other key of ``obj`` is left out, and the kind may be any string. Each number is written as ``=`` followed by the 16
    lowercase hexadecimal digits of its big-endian binary64 bits, and the keys are sorted. Raises :class:`ObjectError` with
    rule `object-canonical` on a value that cannot be written, e.g. a boolean, a NaN, or a string outside printable ASCII.
    """
    if not isinstance(obj, Mapping) or not isinstance(obj.get("kind"), str) or not isinstance(obj.get("recipe"), Mapping):
        _fail("object-canonical", "the object lacks a string kind or an object recipe")
    return _canonical({"kind": obj["kind"], "recipe": obj["recipe"]}, "object", _OBJECT_LEVEL).encode("ascii")


def identifier(obj: Mapping[str, Any]) -> str:
    """The identifier of ``obj``, i.e. the first 160 bits of the SHA-256 of its :func:`canonical_bytes`, as 32 characters.

    The characters are taken from the lowercase Crockford base32 alphabet ``0123456789abcdefghjkmnpqrstvwxyz``, 5 bits each, the
    most significant first.
    """
    digest = int.from_bytes(hashlib.sha256(canonical_bytes(obj)).digest()[:20], "big")
    return "".join(_ALPHABET[(digest >> (155 - 5 * i)) & 31] for i in range(32))


def _check_reference(ref: Any, where: str) -> None:
    if not isinstance(ref, Mapping) or set(ref) != {"sha256", "dtype", "shape"}:
        _fail("object-array", f"{where} is not an array reference, i.e. an object with the keys sha256, dtype, and shape")
    if not isinstance(ref["sha256"], str) or not _SHA256.fullmatch(ref["sha256"]):
        _fail("object-array", f"{where} has sha256 {ref['sha256']!r}, not 64 lowercase hexadecimal digits")
    if not isinstance(ref["dtype"], str) or ref["dtype"] not in DTYPES:
        _fail("object-array", f"{where} has dtype {ref['dtype']!r}, not one of {', '.join(DTYPES)}")
    shape = ref["shape"]
    if not isinstance(shape, list) or not shape or not all(map(_is_count, shape)):
        _fail("object-array", f"{where} has shape {shape!r}, not a nonempty list of counts")


def _naif_codes_of_the_bodies(recipe: Mapping[str, Any]) -> dict[str, int]:
    given = [body for body in _BODIES if body in recipe]
    if len(given) == 1:
        _fail("object-recipe", f"the recipe of a system gives {given[0]} alone, while primary and secondary are given both or not at all")
    for body in given:
        if not _is_integer(recipe[body]):
            _fail("object-recipe", f"the {body} {_shown(recipe[body])} of the recipe of a system is not an integer NAIF ID code")
    return {body: recipe[body] for body in given}


def _check_ephemeris(recipe: Mapping[str, Any]) -> None:
    kernels, frame, center, bodies = recipe["kernels"], recipe["frame"], recipe["center"], recipe["bodies"]
    if not isinstance(kernels, str) or not _SHA256.fullmatch(kernels):
        _fail("object-recipe", f"the kernels {_shown(kernels)} are not a SHA-256 of 64 lowercase hexadecimal digits")
    if frame != "ECLIPJ2000":
        _fail("object-recipe", f"the frame {_shown(frame)} is not 'ECLIPJ2000'")
    if not _is_integer(center):
        _fail("object-recipe", f"the center {_shown(center)} is not an integer NAIF ID code")
    if not isinstance(bodies, list) or not all(map(_is_integer, bodies)) or any(b <= a for a, b in itertools.pairwise(bodies)):
        _fail("object-recipe", "the bodies are not a list of integer NAIF ID codes in increasing order")
    if center not in bodies:
        _fail("object-recipe", f"the center {_shown(center)} is not one of the bodies")


def _check_ephemeris_samples(samples: Mapping[str, Any]) -> None:
    time, state = samples.get("time"), samples.get("state")
    n = time["shape"][0] if time is not None else 0
    if (
        time is None
        or time["dtype"] != "float64"
        or len(time["shape"]) != 1
        or n < 2
        or state is None
        or state["dtype"] != "float64"
        or state["shape"] != [n, 6]
    ):
        _fail(
            "object-envelope",
            "the samples of an ephemeris trajectory are not time, float64 of shape [n], and state, float64 of shape [n, 6], "
            "with n of at least 2",
        )


def _is_state(v: Any) -> bool:
    return isinstance(v, list) and len(v) == 6 and all(map(_is_number, v))


def _check_boundary(end: Any, role: str, outer: Mapping[str, Any], whole: str = "transfer") -> None:
    if not isinstance(end, Mapping) or set(end) != {"kind", "recipe"} or not isinstance(end["recipe"], Mapping):
        _fail("object-recipe", f"the {role} of a {whole} is not an object with the keys kind and recipe")
    if end["kind"] not in _BOUNDARY_KINDS:
        _fail("object-recipe", f"the {role} of a {whole} is of the kind {_shown(end['kind'])}, not one of {', '.join(_BOUNDARY_KINDS)}")
    recipe = end["recipe"]
    _check_recipe(end["kind"], recipe)
    for key in ("model", *_MODELS[outer["model"]][0]):
        if recipe[key] != outer[key]:
            _fail("object-recipe", f"the {key} of the {role} of a {whole} differs from the {key} of the {whole}")


def _check_burns(burns: Any, flight: Any) -> None:
    if not isinstance(burns, list) or not burns:
        _fail("object-recipe", "the burns of a transfer are not a nonempty list")
    last = -math.inf
    for burn in burns:
        if not isinstance(burn, Mapping) or set(burn) != {"time", "dv"}:
            _fail("object-recipe", "a burn of a transfer is not an object with the keys time and dv")
        time, dv = burn["time"], burn["dv"]
        if not _is_number(time) or not time > last:
            _fail("object-recipe", f"the time {_shown(time)} of a burn is not a number after the time of the burn before")
        if not isinstance(dv, list) or len(dv) != 3 or not all(map(_is_number, dv)):
            _fail("object-recipe", "the dv of a burn is not a list of 3 numbers")
        last = time
    if not _is_number(flight) or not flight > 0:
        _fail("object-recipe", f"the time of flight {_shown(flight)} is not a positive number")
    if last - burns[0]["time"] > flight:
        _fail("object-recipe", f"the burns of a transfer span {last - burns[0]['time']}, more than its time of flight {flight}")


def _check_thrust(thrust: Any, flight: Any) -> None:
    if not isinstance(thrust, list) or not thrust:
        _fail("object-recipe", "the thrust of a low-thrust transfer is not a nonempty list")
    last = -math.inf
    for setting in thrust:
        if not isinstance(setting, Mapping) or set(setting) != {"time", "throttle", "direction"}:
            _fail("object-recipe", "a setting of the thrust is not an object with the keys time, throttle, and direction")
        time, throttle, direction = setting["time"], setting["throttle"], setting["direction"]
        if not _is_number(time) or not time > last:
            _fail(
                "object-recipe", f"the time {_shown(time)} of a setting of the thrust is not a number after the time of the setting before"
            )
        if not _is_number(throttle) or not 0 <= throttle <= 1:
            _fail("object-recipe", f"the throttle {_shown(throttle)} is not a number in [0, 1]")
        if not isinstance(direction, list) or len(direction) != 3 or not all(map(_is_number, direction)):
            _fail("object-recipe", "the direction of the thrust is not a list of 3 numbers")
        if throttle > 0 and not any(direction):
            _fail("object-recipe", "the direction of a setting that thrusts is zero")
        last = time
    if not _is_number(flight) or not flight > 0:
        _fail("object-recipe", f"the time of flight {_shown(flight)} is not a positive number")
    if last - thrust[0]["time"] > flight:
        _fail("object-recipe", f"the settings of the thrust span {last - thrust[0]['time']}, more than the time of flight {flight}")


def _check_recipe(kind: str, recipe: Mapping[str, Any]) -> None:
    model = recipe.get("model")
    if not isinstance(model, str) or model not in _MODELS:
        _fail("object-recipe", f"the model {_shown(model)} is not one of {', '.join(_MODELS)}")
    if kind in ("system", "equilibrium-point") and model != "cr3bp/1":
        _fail("object-recipe", f"the model of a {kind} is 'cr3bp/1', not {model!r}")
    parameters, forced = _MODELS[model]
    kinds = _MODEL_KINDS.get(model)
    if kinds is not None and kind not in kinds:
        _fail("object-recipe", f"the model {model} is given to a {' or a '.join(kinds)} alone, not to a {kind}")
    keys = {"model", *parameters, *_MODEL_KEYS.get(model, ()), *_KIND_KEYS[kind], *(("epoch",) if forced and kind in _TIMED_KINDS else ())}
    named = set(recipe) - set(_BODIES) if kind == "system" else set(recipe)
    if named != keys:
        _fail("object-recipe", f"the recipe of a {kind} in {model} has the keys {sorted(named)}, not {sorted(keys)}")
    for name, (inside, interval) in parameters.items():
        v = recipe[name]
        if not _is_number(v) or not inside(v):
            _fail("object-recipe", f"the {name} {_shown(v)} is not a number in {interval}")
    if kind == "system":
        _naif_codes_of_the_bodies(recipe)
    elif kind == "equilibrium-point":
        point = recipe["point"]
        if not _is_number(point) or point not in (1, 2, 3, 4, 5):
            _fail("object-recipe", f"the point {_shown(point)} is not an integer from 1 to 5")
    elif kind in ("periodic-orbit", "trajectory"):
        if not _is_state(recipe["state"]):
            _fail("object-recipe", "the state is not a list of 6 numbers")
        if kind == "periodic-orbit" and (not _is_number(recipe["period"]) or not recipe["period"] > 0):
            _fail("object-recipe", f"the period {_shown(recipe['period'])} is not a positive number")
        if kind == "trajectory" and (not _is_number(recipe["duration"]) or recipe["duration"] == 0):
            _fail("object-recipe", f"the duration {_shown(recipe['duration'])} is not a nonzero number")
        if forced and not _is_number(recipe["epoch"]):
            _fail("object-recipe", f"the epoch {_shown(recipe['epoch'])} is not a number")
        if model == _EPHEMERIS:
            _check_ephemeris(recipe)
    elif kind == "family":
        state = recipe["state"]
        _check_reference(state, "the state")
        rows = state["shape"][0]
        if state["dtype"] != "float64" or state["shape"] != [rows, 6] or rows < 1:
            _fail("object-recipe", f"the state of a family is {state['dtype']} of shape {state['shape']}, not float64 of shape [n, 6]")
        for name in ("period", "epoch") if forced else ("period",):
            ref = recipe[name]
            _check_reference(ref, f"the {name}")
            if ref["dtype"] != "float64" or ref["shape"] != [rows]:
                _fail("object-recipe", f"the {name} of a family is {ref['dtype']} of shape {ref['shape']}, not float64 of shape [{rows}]")
    elif kind == "transfer":
        _check_boundary(recipe["departure"], "departure", recipe)
        _check_boundary(recipe["arrival"], "arrival", recipe)
        _check_burns(recipe["burns"], recipe["time_of_flight"])
    elif kind == "low-thrust-transfer":
        _check_boundary(recipe["departure"], "departure", recipe, "low-thrust transfer")
        _check_boundary(recipe["arrival"], "arrival", recipe, "low-thrust transfer")
        for name in ("thrust_acceleration", "exhaust_velocity"):
            if not _is_number(recipe[name]) or not recipe[name] > 0:
                _fail("object-recipe", f"the {name} {_shown(recipe[name])} is not a positive number")
        _check_thrust(recipe["thrust"], recipe["time_of_flight"])


def _check_tree(v: Any, where: str, level: int) -> None:
    if isinstance(v, str):
        if _SURROGATE.search(v):
            _fail("object-envelope", f"{where}: a string contains a lone surrogate, which UTF-8 does not encode")
    elif isinstance(v, Mapping):
        _too_deep(level, where, "object-envelope")
        for k, item in v.items():
            _check_tree(k, where, level)
            _check_tree(item, where, level + 1)
    elif isinstance(v, (list, tuple)):
        _too_deep(level, where, "object-envelope")
        for item in v:
            _check_tree(item, where, level + 1)


def _check_json(v: Any, where: str) -> None:
    if isinstance(v, Mapping):
        for k, item in v.items():
            if not isinstance(k, str):
                _fail("object-envelope", f"{where}: the key {k!r} is not a string")
            _check_json(item, where)
    elif isinstance(v, (list, tuple)):
        for item in v:
            _check_json(item, where)
    elif not (v is None or isinstance(v, (str, bool, np.bool_)) or _is_finite(v)):
        _fail("object-envelope", f"{where}: {_shown(v)} is not a value that JSON text contains")


def _check_system_against_recipe(obj: Mapping[str, Any]) -> None:
    if obj["kind"] != "system":
        return
    codes = _naif_codes_of_the_bodies(obj["recipe"])
    for body in _BODIES:
        given = obj.get("system", {}).get(f"{body}_naif")
        if given is not None and given != codes.get(body):
            _fail(
                "object-envelope",
                f"the key {body}_naif of the block system is {given}, while the {body} of the recipe is {codes.get(body)}",
            )


def _check_blocks(obj: Mapping[str, Any]) -> None:
    for name in ("parameters", "source", "system", "samples"):
        if name in obj and not isinstance(obj[name], Mapping):
            _fail("object-envelope", f"the block {name} is not an object")
    _check_json(obj.get("source", {}), "the block source")
    for name, v in obj.get("parameters", {}).items():
        if isinstance(v, Mapping):
            _check_reference(v, f"the parameter {name}")
        elif not _is_finite(v):
            _fail("object-envelope", f"the parameter {name} is {_shown(v)}, not a finite number or an array reference")
    for name, v in obj.get("samples", {}).items():
        _check_reference(v, f"the sample {name}")
    if obj["recipe"].get("model") == _EPHEMERIS:
        _check_ephemeris_samples(obj.get("samples", {}))
    for name, v in obj.get("system", {}).items():
        need = _SYSTEM_KEYS.get(name)
        if need is None:
            _fail("object-envelope", f"the block system has the key {name!r}, not one of {', '.join(_SYSTEM_KEYS)}")
        ok = isinstance(v, str) if need == "name" else _is_integer(v) if need == "integer" else _is_finite(v) and v > 0
        if not ok:
            _fail(
                "object-envelope",
                f"the key {name} of the block system is {_shown(v)}, not a {'string' if need == 'name' else need + ' number'}",
            )


def validate_object(obj: Any) -> None:
    """Raises :class:`ObjectError` when ``obj`` is not an object that a ``.tyo`` file may contain.

    The kind must be one of the frozen kinds ``system``, ``equilibrium-point``, ``periodic-orbit``, ``family``, ``trajectory``, and
    ``transfer`` (rule `object-kind`). The recipe must be the frozen recipe of its kind for one of the models ``cr3bp/1``, ``cr3bp/2``,
    ``s2bp/1``, ``er3bp/1``, ``bcr4bp/1``, ``hr4bp/1``, and ``ephemeris/1`` (rule `object-recipe`).
    """
    if not isinstance(obj, Mapping):
        _fail("object-envelope", f"the object {_shown(obj)} is not a JSON object")
    _check_tree(obj, "the object", _OBJECT_LEVEL)
    if extra := [k for k in obj if k not in _OBJECT_KEYS]:
        _fail("object-envelope", f"the object has the keys {extra}, not among {', '.join(_OBJECT_KEYS)}")
    if not isinstance(obj.get("kind"), str) or not isinstance(obj.get("recipe"), Mapping):
        _fail("object-envelope", "the object lacks a string kind or an object recipe")
    if obj["kind"] not in FROZEN_KINDS:
        _fail("object-kind", f"the kind {obj['kind']!r} is not one of the frozen kinds {', '.join(FROZEN_KINDS)}")
    canonical_bytes(obj)
    _check_recipe(obj["kind"], obj["recipe"])
    _check_blocks(obj)
    _check_system_against_recipe(obj)


def _python_scalar(v: Any) -> Any:
    if isinstance(v, np.generic):
        return v.item()
    raise TypeError(f"{v!r} is not a value that JSON text contains")


def _envelope_text(objects: Iterable[Mapping[str, Any]]) -> str:
    objects = list(objects)
    for obj in objects:
        validate_object(obj)
    envelope = {"format": FORMAT, "version": VERSION, "objects": objects}
    return json.dumps(envelope, separators=(",", ":"), ensure_ascii=False, allow_nan=False, default=_python_scalar)


def _check_levels(v: Any, level: int) -> None:
    if isinstance(v, (dict, list)):
        _too_deep(level, "the file", "object-json")
        for item in v.values() if isinstance(v, dict) else v:
            _check_levels(item, level + 1)


def _parse(data: bytes) -> list[dict[str, Any]]:
    def pairs(items: list[tuple[str, Any]]) -> dict[str, Any]:
        out = dict(items)
        if len(out) != len(items):
            seen: set[str] = set()
            twice = next(k for k, _ in items if k in seen or seen.add(k))
            _fail("object-json", f"an object has the key {twice!r} twice")
        return out

    def finite(text: str) -> float:
        x = float(text)
        if not math.isfinite(x):
            _fail("object-json", f"the number {text} is not finite as a binary64")
        return x

    def integer(text: str) -> int:
        finite(text)
        return int(text)

    def constant(name: str) -> Any:
        _fail("object-json", f"{name} is not JSON")

    try:
        envelope = json.loads(data.decode("utf-8"), object_pairs_hook=pairs, parse_float=finite, parse_int=integer, parse_constant=constant)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        _fail("object-json", f"the text is not UTF-8 JSON: {exc}")
    except RecursionError:
        _fail("object-json", f"the arrays and objects nest deeper than {_LEVELS} levels")
    _check_levels(envelope, 1)
    if not isinstance(envelope, dict) or set(envelope) != {"format", "version", "objects"}:
        _fail("object-envelope", "the file is not an object with the keys format, version, and objects")
    if envelope["format"] != FORMAT:
        _fail("object-envelope", f"the format {envelope['format']!r} is not {FORMAT!r}")
    if envelope["version"] != VERSION:
        _fail("object-envelope", f"the version {envelope['version']!r} is not {VERSION!r}")
    if not isinstance(envelope["objects"], list):
        _fail("object-envelope", "objects is not a list")
    for obj in envelope["objects"]:
        validate_object(obj)
    return envelope["objects"]


def read(source: str | os.PathLike[str] | bytes) -> list[dict[str, Any]]:
    """The objects of a ``.tyo`` file, given by its path or by its bytes.

    The file must be UTF-8 JSON without a duplicate key (rule `object-json`), of the form
    ``{"format": "tycho-objects", "version": "1.0", "objects": [...]}`` (rule `object-envelope`). Every object is checked with
    :func:`validate_object`.
    """
    if isinstance(source, bytes):
        return _parse(source)
    with open(source, "rb") as fh:
        return _parse(fh.read())


def write(path: str | os.PathLike[str], objects: Iterable[Mapping[str, Any]]) -> None:
    """Writes ``objects`` to the ``.tyo`` file at ``path``, after checking each with :func:`validate_object`."""
    text = _envelope_text(objects)
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text + "\n")


def encode_link(objects: Iterable[Mapping[str, Any]]) -> str:
    """The fragment ``#tyo=`` followed by the base64url of the zlib-compressed ``.tyo`` text of ``objects``, without padding.

    The objects travel in a link when this fragment is appended to the URL of a page. A ``.tyo`` file is exchanged instead when
    the link would be longer than about 1,800 characters.
    """
    packed = zlib.compress(_envelope_text(objects).encode("utf-8"), 9)
    return LINK + base64.urlsafe_b64encode(packed).decode("ascii").rstrip("=")


def _is_date(text: str) -> bool:
    match = _DATE.fullmatch(text)
    if match is None:
        return False
    year, month, day = (int(g) for g in match.groups())
    leap = year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)
    days = [31, 29 if leap else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]
    return year >= 1 and 1 <= month <= 12 and 1 <= day <= days[month - 1]


def link_keys(link: str) -> dict[str, Any]:
    """The keys of ``link`` after its objects or its address, i.e. after the first ``&`` of its fragment.

    ``link`` may be a whole URL or its fragment. The keys are returned as a dictionary with ``"epoch"``, a date ``YYYY-MM-DD``
    read as 00:00:00 TDB of that day, and ``"duration"``, a span in days, when the link gives them. Raises
    :class:`ObjectError` with rule `object-link` on a key other than ``epoch=YYYY-MM-DD`` and ``duration=<days>``, on a key
    given twice, and on a value that is not a date of the Gregorian calendar or a nonzero decimal number. The key ``send`` of
    older links is accepted and is not returned.
    """
    fragment = link[link.find("#") + 1 :]
    keys: dict[str, Any] = {}
    seen: set[str] = set()
    for part in fragment.split("&")[1:]:
        name, equals, value = part.partition("=")
        if name in seen:
            _fail("object-link", f"the key {name} is given twice")
        seen.add(name)
        if name == "send" and not equals:
            continue
        if name == "epoch" and equals and _is_date(value):
            keys["epoch"] = value
        elif name == "duration" and equals and _DECIMAL.fullmatch(value) and float(value) != 0:
            keys["duration"] = float(value)
        else:
            _fail("object-link", f"the key {part} is neither epoch=YYYY-MM-DD nor duration=<days>")
    return keys


def decode_link(link: str) -> list[dict[str, Any]]:
    """The objects of a link, i.e. of the text after ``#tyo=`` in ``link`` up to its keys, which may be a whole URL or its fragment.

    Raises :class:`ObjectError` with rule `object-link` on a link without ``#tyo=``, on text that is not base64url without
    padding, on bytes that do not inflate as one zlib stream, on an inflated text longer than :data:`LINK_TEXT_LIMIT`
    bytes, and on keys that :func:`link_keys` refuses. The inflated text is checked as :func:`read` checks a file.
    """
    at = link.find(LINK)
    if at < 0:
        _fail("object-link", f"the link does not contain {LINK}")
    link_keys(link)
    end = link.find("&", at)
    payload = link[at + len(LINK) : None if end < 0 else end]
    if not _BASE64URL.fullmatch(payload) or len(payload) % 4 == 1:
        _fail("object-link", "the text after #tyo= is not base64url without padding")
    stream = zlib.decompressobj()
    try:
        data = stream.decompress(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)), LINK_TEXT_LIMIT + 1)
    except zlib.error as exc:
        _fail("object-link", f"the bytes after #tyo= do not inflate: {exc}")
    if len(data) > LINK_TEXT_LIMIT:
        _fail("object-link", f"the bytes after #tyo= inflate to more than {LINK_TEXT_LIMIT} bytes")
    if not stream.eof or stream.unused_data:
        _fail("object-link", "the bytes after #tyo= are not one whole zlib stream")
    return _parse(data)


def array_reference(array: Any, dtype: str | None = None) -> dict[str, Any]:
    """The reference ``{"sha256", "dtype", "shape"}`` to ``array`` as stored in a data container (rule `array-dtype`).

    The SHA-256 is taken of the little-endian bytes in C order. In an array of a floating dtype, -0 is written as +0 before, and
    NaN and the infinities are refused with rule `object-array`. Store the array under the name ``reference["sha256"]`` with the
    same values, e.g. with ``writer.add_array(reference["sha256"], array + 0.0, dtype)`` for a floating dtype, so that
    :func:`resolve_array` finds it.
    """
    try:
        stored = stored_array(array, dtype)
    except ContainerError as exc:
        _fail("object-array", str(exc))
    if stored.dtype.kind == "f":
        if not np.isfinite(stored).all():
            _fail("object-array", "the array contains NaN or an infinity, which a reference does not take")
        stored = (stored + 0.0).astype(stored.dtype)
    return {"sha256": hashlib.sha256(stored.tobytes()).hexdigest(), "dtype": stored.dtype.name, "shape": [int(n) for n in stored.shape]}


def resolve_array(reference: Mapping[str, Any], container: Container) -> np.ndarray:
    """The array of ``container`` named by the SHA-256 of ``reference``, after its dtype, its shape, and its SHA-256 are checked."""
    _check_reference(reference, "the reference")
    digest = reference["sha256"]
    if digest not in container.names:
        _fail("object-array", f"the data container lacks the array {digest}")
    array = container.array(digest)
    if array.dtype.name != reference["dtype"] or list(array.shape) != reference["shape"]:
        _fail("object-array", f"the array {digest} is {array.dtype.name} of shape {list(array.shape)}, not as its reference says")
    if hashlib.sha256(array.tobytes()).hexdigest() != digest:
        _fail("object-array", f"the bytes of the array {digest} do not have this SHA-256")
    return array
