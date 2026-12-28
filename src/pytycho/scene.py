"""The Scene API, which takes declarations and arrays and writes ``scene.tys`` and ``data.tyd``.

A :class:`Scene` records frames, bodies, trajectory sets, inputs, the clock, declared panels, shown
panels, controls, and readouts, and writes them as the scene document and the data container of the
scene format. It does not contain any dynamics or frame formula, and it never interpolates.

Every builder checks what it can at the call and raises :class:`SceneError`, whose message refers to
the broken rule. The checks that depend on the whole scene, i.e. the cross-references and the rules
that must be met for every value the inputs can take, are made by :meth:`Scene.to_document`,
which reports every failure at once.
"""

from __future__ import annotations

import copy
import datetime as dt
import itertools
import json
import math
import os
import re
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

import numpy as np

from . import __version__
from ._complex import ZETA_MAX_TERMS, line_samples, region_samples, zeta
from ._frames import Context, FrameTree, _rotate
from ._thin import select
from .container import ContainerWriter

ID = re.compile(r"[A-Za-z0-9_.-]+")
HEX = re.compile(r"#[0-9a-fA-F]{6}")
COLORMAPS = ("viridis", "plasma", "magma", "cividis", "blues", "reds", "turbo", "acton", "batlow")
INDEX = "@index"
EASES = ("linear", "smooth", "in", "out", "in-out", "hold", "through")
SHAPES = ("disc", "ring", "square", "diamond", "triangle", "star", "cross", "plus", "soft")
THEME_DEFAULTS = {"background": "#000000", "foreground": "#d8d8d8"}
COLUMN_SPACING = 2.5
PULSE_TRAVEL = 0.7
PULSE_REST = 0.85
RESTING_CONNECTION_OPACITY = 0.2
LIT_CONNECTION_WIDTH = 1.5


class SceneError(ValueError):
    """A declaration that breaks a rule, with a message that opens with the name of the rule and a colon."""


RULE = re.compile(r"[a-z][a-z0-9-]*: ")


def _error(rule: str, message: str) -> SceneError:
    return SceneError(message if RULE.match(message) else f"{rule}: {message}")


def _check_id(value: Any, what: str) -> str:
    if not isinstance(value, str) or not ID.fullmatch(value):
        raise SceneError(f"identifier: {what} {value!r} does not match [A-Za-z0-9_.-]+")
    return value


_MAPS = Path(__file__).parent / "_maps"
_STARS = Path(__file__).parent / "_stars.npy"
_SHIPPED_MAPS = (
    "sun",
    "mercury",
    "venus",
    "earth",
    "moon",
    "mars",
    "phobos",
    "deimos",
    "ceres",
    "jupiter",
    "amalthea",
    "io",
    "europa",
    "ganymede",
    "callisto",
    "saturn",
    "mimas",
    "enceladus",
    "tethys",
    "dione",
    "rhea",
    "titan",
    "iapetus",
    "uranus",
    "miranda",
    "ariel",
    "umbriel",
    "titania",
    "oberon",
    "neptune",
    "triton",
    "pluto",
    "charon",
)
_PORTRAITS = {
    "mercury": {"longitude": math.radians(170.0), "latitude": 0.0},
    "venus": {"longitude": math.pi, "latitude": 0.0},
    "earth": {"longitude": -math.pi / 2, "latitude": 0.0},
    "mars": {"longitude": math.radians(-70.0), "latitude": 0.0},
    "ceres": {"longitude": math.radians(-121.0), "latitude": math.radians(10.0)},
    "jupiter": {"longitude": math.radians(-48.7), "latitude": 0.0},
    "amalthea": {"longitude": math.radians(-90.0), "latitude": 0.0},
    "io": {"longitude": math.radians(75.0), "latitude": 0.0},
    "ganymede": {"longitude": math.radians(-145.0), "latitude": math.radians(10.0)},
    "callisto": {"longitude": math.radians(-56.0), "latitude": math.radians(10.0)},
    "saturn": {"longitude": 0.0, "latitude": math.radians(27.0)},
    "mimas": {"longitude": math.radians(-100.0), "latitude": 0.0},
    "tethys": {"longitude": math.radians(-110.0), "latitude": math.radians(15.0)},
    "dione": {"longitude": math.radians(90.0), "latitude": 0.0},
    "rhea": {"longitude": math.radians(75.0), "latitude": 0.0},
    "iapetus": {"longitude": math.radians(160.0), "latitude": 0.0},
    "uranus": {"longitude": 0.0, "latitude": math.radians(35.0)},
    "miranda": {"longitude": math.radians(10.0), "latitude": math.radians(-50.0)},
    "ariel": {"longitude": math.radians(20.0), "latitude": math.radians(-40.0)},
    "umbriel": {"longitude": math.radians(-40.0), "latitude": math.radians(-40.0)},
    "titania": {"longitude": math.radians(30.0), "latitude": math.radians(-40.0)},
    "oberon": {"longitude": math.radians(35.0), "latitude": math.radians(-40.0)},
    "neptune": {"longitude": 0.0, "latitude": math.radians(-20.0)},
    "triton": {"longitude": math.radians(15.0), "latitude": math.radians(-30.0)},
    "pluto": {"longitude": math.pi, "latitude": math.radians(20.0)},
    "charon": {"longitude": 0.0, "latitude": math.radians(25.0)},
}
_SATURN_RADIUS_KM = 60268.0
_SATURN_RINGS_KM = (74658.0, 136775.0)
_OBLIQUITY_J2000 = math.radians(84381.448 / 3600)


def _image_bytes(value: str | os.PathLike[str] | bytes, what: str, rule: str, *, jpeg: bool = True, shipped: bool = True) -> bytes:
    if isinstance(value, (bytes, bytearray, memoryview)):
        raw = bytes(value)
    elif shipped and isinstance(value, str) and not os.path.isfile(value):
        raise SceneError(f"{rule}: {what} is {value!r}, which is neither a file nor one of the shipped maps {', '.join(_SHIPPED_MAPS)}")
    else:
        with open(value, "rb") as fh:
            raw = fh.read()
    png, webp = raw.startswith(b"\x89PNG\r\n\x1a\n"), raw[:4] == b"RIFF" and raw[8:12] == b"WEBP"
    if not (png or webp or (jpeg and raw.startswith(b"\xff\xd8\xff"))):
        raise SceneError(f"{rule}: {what} is not a {'PNG, JPEG, or WebP' if jpeg else 'PNG or WebP'} file")
    return raw


def _finite(value: Any, what: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float, np.integer, np.floating)):
        raise _error("scene", f"{what} is {value!r}, not a number")
    x = float(value)
    if not math.isfinite(x):
        raise SceneError(f"finite-number: {what} is {value!r}, not finite")
    return x


def _integer(value: Any, what: str) -> int:
    if isinstance(value, bool) or not isinstance(value, (int, np.integer)):
        raise _error("scene", f"{what} is {value!r}, not an integer")
    return int(value)


def _enum(value: Any, allowed: Sequence[str], what: str) -> str:
    if value not in allowed:
        raise _error("scene", f"{what} is {value!r}, not one of {', '.join(allowed)}")
    return value


def _text(value: Any, what: str) -> str:
    if not isinstance(value, str):
        raise _error("scene", f"{what} is {value!r}, not text")
    return value


def _color(value: Any, what: str) -> str:
    if not isinstance(value, str) or not HEX.fullmatch(value):
        raise _error("scene", f"{what} is {value!r}, not a #rrggbb color")
    return value


class Channel:
    """A per-sample channel, read at the context's sample."""

    def __init__(self, name: str) -> None:
        self.name = _text(name, "a channel name")

    def to_json(self) -> dict[str, Any]:
        return {"channel": self.name}


class Attr:
    """A set attribute, as ``factor * attrs[name] + offset``."""

    def __init__(self, name: str, factor: float = 1.0, offset: float = 0.0) -> None:
        self.name = _text(name, "an attribute name")
        self.factor, self.offset = _finite(factor, "an attribute factor"), _finite(offset, "an attribute offset")

    def __neg__(self) -> Attr:
        return Attr(self.name, -self.factor, -self.offset)

    def __mul__(self, k: float) -> Attr:
        return Attr(self.name, self.factor * k, self.offset * k)

    __rmul__ = __mul__

    def __add__(self, c: float) -> Attr:
        return Attr(self.name, self.factor, self.offset + c)

    __radd__ = __add__

    def __sub__(self, c: float) -> Attr:
        return Attr(self.name, self.factor, self.offset - c)

    def __rsub__(self, c: float) -> Attr:
        return Attr(self.name, -self.factor, c - self.offset)

    def to_json(self) -> dict[str, Any]:
        out: dict[str, Any] = {"attr": self.name}
        if self.factor != 1.0:
            out["factor"] = self.factor
        if self.offset != 0.0:
            out["offset"] = self.offset
        return out


class Rotation:
    """A rotation by ``angle`` radians about ``axis``."""

    def __init__(self, axis: str, angle: Any) -> None:
        self.axis = _enum(axis, ("x", "y", "z"), "transform: a rotation axis")
        self.angle = _scalar(angle, "a rotation angle")

    def to_json(self) -> dict[str, Any]:
        return {"axis": self.axis, "angle": self.angle}


class Pair:
    """The pair of a primary and a secondary body from which a frame is built (rule `pair-frame`)."""

    def __init__(self, primary: Any, secondary: Any, mu: float | None, at: float | None) -> None:
        self.primary, self.secondary = _id(primary), _id(secondary)
        if (mu is None) == (at is None):
            raise SceneError(f"pair-frame: a pair gives {'neither' if mu is None else 'both'} of mu and at, not one")
        if self.primary == self.secondary:
            raise SceneError(f"pair-frame: the primary and the secondary of a pair are both {self.primary!r}")
        self.mu = None if mu is None else _finite(mu, "the mu of a pair")
        if self.mu is not None and not 0.0 <= self.mu < 1.0:
            raise SceneError(f"pair-frame: the mu of a pair is {mu!r}, outside [0, 1)")
        self.at = None if at is None else _finite(at, "the date of a frozen pair")

    def to_json(self) -> dict[str, Any]:
        out: dict[str, Any] = {"primary": self.primary, "secondary": self.secondary}
        if self.mu is not None:
            out["mu"] = self.mu
        if self.at is not None:
            out["at"] = self.at
        return out


def channel(name: str) -> Channel:
    """A channel scalar."""
    return Channel(name)


def attr(name: str) -> Attr:
    """An attribute scalar. The expression ``1 - attr("mu")`` gives factor -1 and offset 1."""
    return Attr(name)


def rotation(axis: str, angle: Any) -> Rotation:
    """A rotation about ``axis`` by ``angle``, which is a number, an attribute, or a channel."""
    return Rotation(axis, angle)


def pair(primary: Any, secondary: Any, *, mu: float | None = None, at: float | None = None) -> Pair:
    """The pulsating frame of two bodies that move along trajectories, for the ``pair`` of :meth:`Scene.frame`.

    The x axis points from ``primary`` to ``secondary``, the z axis along the angular momentum of their relative motion, and the unit
    of length is their distance. With ``mu``, the origin is the barycenter, at ``mu`` of the way from the primary to the secondary,
    and the frame is the rotating frame of the circular restricted three-body problem (rules `pair-frame` and `pair-angle`). With
    ``at``, a value of the first clock channel, the axes and the unit are those at ``at``, and the origin is the primary (rule
    `pair-frozen`).
    """
    return Pair(primary, secondary, mu, at)


def _scalar(value: Any, what: str, *, constant: bool = False) -> Any:
    if isinstance(value, Channel):
        if constant:
            raise SceneError(f"origin: {what} takes a number or an attribute, not a channel")
        if value.name == INDEX:
            raise SceneError(f"context-number: {what} reads channel {INDEX}, which is not allowed in a frame edge")
        return value.to_json()
    if isinstance(value, Attr):
        return value.to_json()
    return _finite(value, what)


def _point(values: Any, what: str, *, channels: bool = False) -> list[Any]:
    if isinstance(values, (str, bytes, Mapping)) or not isinstance(values, (Sequence, np.ndarray)) or len(values) != 3:
        raise SceneError(f"origin: {what} is {values!r}, not three scalars")
    return [_scalar(v, what, constant=not channels) for v in values]


class Frame:
    """A declared frame."""

    def __init__(self, fid: str) -> None:
        self.id = fid


class Body:
    """A declared body."""

    def __init__(self, bid: str) -> None:
        self.id = bid


class Input:
    """A declared input."""

    def __init__(self, vid: str, kind: str) -> None:
        self.id, self.kind = vid, kind

    def to_json(self) -> dict[str, Any]:
        return {"input": self.id}


def _id(value: Any) -> str:
    return value.id if isinstance(value, (Frame, Body, Input, TrajectorySet)) else value


def _input_ref(value: Any, what: str, kind: str | None = None) -> dict[str, Any]:
    if isinstance(value, Input):
        if kind is not None and value.kind != kind:
            raise _error("input", f"{what} names {value.id!r}, which is a {value.kind}, not a {kind}")
        return value.to_json()
    return {"input": _check_id(value, what)}


def by_tags(tags: Mapping[str, Any] | None = None, **kw: Any) -> dict[str, Any]:
    """A tags query, with values that are strings or choice inputs."""
    merged = {**(tags or {}), **kw}
    out: dict[str, Any] = {}
    for k, v in merged.items():
        if isinstance(v, Input):
            out[_text(k, "a tag name")] = _input_ref(v, "set-query: a tag value", "choice")
        elif isinstance(v, Mapping) and set(v) == {"input"}:
            out[_text(k, "a tag name")] = _input_ref(v["input"], "set-query: a tag value", "choice")
        else:
            out[_text(k, "a tag name")] = _text(v, "a tag value")
    return {"tags": out}


def by_id(value: Any) -> dict[str, Any]:
    """A query for one trajectory set, by id or handle."""
    return {"set": _check_id(_id(value), "a trajectory set id")}


def _query(value: Any) -> dict[str, Any]:
    if isinstance(value, (str, TrajectorySet)):
        return by_id(value)
    if isinstance(value, Mapping) and set(value) == {"set"}:
        return by_id(value["set"])
    if isinstance(value, Mapping) and set(value) == {"tags"} and isinstance(value["tags"], Mapping):
        return {
            "tags": {
                k: (_input_ref(v["input"], "set-query: a tag value") if isinstance(v, Mapping) else _text(v, "a tag value"))
                for k, v in value["tags"].items()
            }
        }
    raise SceneError(f"set-query: a set query is a trajectory set id, a handle, or by_tags(...), not {value!r}")


def evenly_spaced(n: int) -> dict[str, int]:
    """A sparse member reference ``{"evenly_spaced": n}``, which selects every ``s``-th trajectory from the first, and the last (rule
    `members`).

    The step ``s`` is ``floor(trajectories / n + 0.5)``, or 1 when ``n`` is at least the number of trajectories.
    """
    k = _integer(n, "members: a member count")
    if k < 1:
        raise SceneError(f"members: a member count is {k}, fewer than one")
    return {"evenly_spaced": k}


def _member(value: Any, what: str, *, one: bool = False) -> Any:
    if isinstance(value, str) and value == "all":
        if one:
            raise SceneError(f"members: {what} is 'all', but a reference trajectory resolves to one trajectory")
        return "all"
    if isinstance(value, (Input, str)):
        return _input_ref(value, what, "parameter")
    if isinstance(value, Mapping) and set(value) == {"evenly_spaced"}:
        if one:
            raise SceneError(f"members: {what} is a count, but a reference trajectory resolves to one trajectory")
        return evenly_spaced(value["evenly_spaced"])
    if isinstance(value, Mapping) and set(value) == {"index"}:
        value = value["index"]
    if isinstance(value, Mapping) and set(value) == {"input"}:
        return _input_ref(value["input"], what, "parameter")
    k = _integer(value, f"members: {what}")
    if k < 0:
        raise SceneError(f"members: {what} is {k}, a negative trajectory index")
    return {"index": k}


def reference(sets: Any, member: Any) -> dict[str, Any]:
    """A panel's reference trajectory, given by a set query and a member, which is a trajectory index or a parameter input."""
    return {"sets": _query(sets), "member": _member(member, "the reference trajectory's member", one=True)}


def _fraction(value: Any, what: str) -> dict[str, Any]:
    if isinstance(value, (Mapping, list, tuple)):
        return {"fraction": _keyframed(value, what, low=0.0, high=1.0, positive=True)}
    f = _finite(value, what)
    if not 0.0 < f <= 1.0:
        raise SceneError(f"panel: {what} is {f}, not in (0, 1]")
    return {"fraction": f}


def _unit_interval(value: Any, what: str) -> float:
    x = _finite(value, what)
    if not 0.0 <= x <= 1.0:
        raise SceneError(f"panel: {what} is {x}, not in [0, 1]")
    return x


def _taper(value: Any, what: str) -> dict[str, float]:
    if isinstance(value, Mapping):
        spec = dict(value)
    elif isinstance(value, Sequence) and not isinstance(value, str) and len(value) == 2:
        spec = {"width": value[0], "opacity": value[1]}
    else:
        raise SceneError(f"panel: the taper of {what} is (width, opacity) or a dict of width and opacity, not {value!r}")
    if extra := set(spec) - {"width", "opacity"}:
        raise SceneError(f"panel: the taper of {what} has unknown keys {sorted(extra)}")
    return {k: _unit_interval(spec[k], f"the taper {k} of {what}") for k in ("width", "opacity") if k in spec}


def _trail(value: Any, what: str) -> dict[str, Any]:
    spec = dict(value) if isinstance(value, Mapping) and "keyframes" not in value else {"fraction": value}
    if "fraction" not in spec or set(spec) - {"fraction", "taper"}:
        raise SceneError(f"panel: {what} is a fraction or a dict of fraction and taper, not {value!r}")
    out = _fraction(spec["fraction"], f"{what} fraction")
    if "taper" in spec:
        out["taper"] = _taper(spec["taper"], what)
    return out


def _head(value: Any) -> bool | dict[str, Any]:
    if isinstance(value, bool):
        return value
    if not isinstance(value, Mapping):
        raise SceneError(f"head: a trajectories layer's head is {value!r}, not a boolean or a dict of color and size")
    if extra := set(value) - {"color", "size", "max_size", "shape", "edge", "edge_width", "opacity", "glow"}:
        raise SceneError(f"head: a head has unknown keys {sorted(extra)}")
    out: dict[str, Any] = {}
    if "color" in value:
        out["color"] = _color(value["color"], "a head color")
    if "size" in value:
        size = value["size"]
        if isinstance(size, (Mapping, list, tuple)):
            out["size"] = _size(size, "a head size")
        else:
            out["size"] = _finite(size, "a head size")
            if out["size"] <= 0.0:
                raise SceneError(f"head: a head size is {out['size']}, not positive")
    if "max_size" in value:
        out["max_size"] = _positive(value["max_size"], "the max_size of a head")
    rest = _marker({k: v for k, v in value.items() if k in ("shape", "edge", "edge_width", "opacity")}, "a head")
    out.update(rest)
    if "glow" in value:
        g = value["glow"]
        if not isinstance(g, Mapping) or "channel" not in g:
            raise SceneError(f"timeline: a head's glow is a dict of a channel, color, size, and opacity, not {g!r}")
        if extra := set(g) - {"channel", "color", "size", "opacity"}:
            raise SceneError(f"timeline: a head's glow has unknown keys {sorted(extra)}")
        glow: dict[str, Any] = {"channel": _text(g["channel"], "the channel of a glow")}
        if glow["channel"] == INDEX:
            raise SceneError(f"timeline: a head's glow names the built-in channel {INDEX}, which a glow does not read")
        if "color" in g:
            glow["color"] = _color(g["color"], "the color of a glow")
        if "size" in g:
            glow["size"] = _positive(g["size"], "the size of a glow")
        if "opacity" in g:
            glow["opacity"] = _unit_interval(g["opacity"], "the opacity of a glow")
        out["glow"] = glow
    return out


def _has_head(layer: Mapping[str, Any]) -> bool:
    head = layer.get("head", False)
    return head is True or isinstance(head, Mapping)


def _named_colormap(value: Any, what: str, rule: str) -> Any:
    if isinstance(value, str):
        return _enum(value, COLORMAPS, f"{rule}: {what}")
    if isinstance(value, (Sequence, np.ndarray)) and not isinstance(value, (bytes, Mapping)) and len(value) >= 2:
        return [str(_color(c, f"{rule}: a color of {what}")) for c in value]
    raise SceneError(f"{rule}: {what} is {value!r}, not a name or at least two colors")


def _colormap(value: Any, what: str) -> Any:
    if not isinstance(value, Mapping):
        return _named_colormap(value, f"the colormap of {what}", "panel")
    if set(value) != {"input", "map"} or not isinstance(value["map"], Mapping) or not value["map"]:
        raise SceneError(f"panel: the colormap of {what} is a colormap or a dict of input and a nonempty map, not {value!r}")
    names = {
        _text(_id(k), f"a value of the choice keying {what}"): _named_colormap(v, f"the colormap of {what} at {_id(k)!r}", "panel")
        for k, v in value["map"].items()
    }
    return {"input": _input_ref(value["input"], f"panel: the colormap of {what}", "choice")["input"], "map": names}


def _pair(value: Any, what: str, rule: str = "timeline") -> list[float]:
    if isinstance(value, (str, bytes, Mapping)) or not isinstance(value, (Sequence, np.ndarray)) or len(value) != 2:
        raise SceneError(f"{rule}: {what} is {value!r}, not two numbers")
    return [_finite(x, what) for x in value]


def _shift(value: Any, what: str) -> list[Any]:
    if isinstance(value, (str, bytes, Mapping)) or not isinstance(value, (Sequence, np.ndarray)) or len(value) != 2:
        raise SceneError(f"label: {what} is {value!r}, not two lengths")
    return [_keyframed(x, what) if isinstance(x, (Mapping, list, tuple)) else _finite(x, what) for x in value]


def _bool(value: Any, what: str, rule: str = "timeline") -> bool:
    if not isinstance(value, bool):
        raise SceneError(f"{rule}: {what} is {value!r}, not a boolean")
    return value


def _positive(value: Any, what: str, rule: str = "timeline") -> float:
    x = _finite(value, what)
    if x <= 0.0:
        raise SceneError(f"{rule}: {what} is {x}, not positive")
    return x


def _nonnegative(value: Any, what: str, rule: str = "timeline") -> float:
    x = _finite(value, what)
    if x < 0.0:
        raise SceneError(f"{rule}: {what} is {x}, not a nonnegative length")
    return x


def _keyframe_list(
    value: Any, what: str, *, low: float | None = None, high: float | None = None, positive: bool = False
) -> list[list[Any]]:
    if isinstance(value, Mapping):
        if set(value) != {"keyframes"}:
            raise SceneError(f"keyframes: {what} is {{'keyframes': [...]}}, not {dict(value)!r}")
        value = value["keyframes"]
    if isinstance(value, (str, bytes)) or not isinstance(value, (Sequence, np.ndarray)) or len(value) == 0:
        raise SceneError(f"keyframes: {what} has keyframes {value!r}, not a nonempty list of (t, v) or (t, v, ease)")
    out: list[list[Any]] = []
    for key in value:
        if isinstance(key, (str, bytes, Mapping)) or not isinstance(key, (Sequence, np.ndarray)) or len(key) not in (2, 3):
            raise SceneError(f"keyframes: a keyframe of {what} is {key!r}, not (t, v) or (t, v, ease)")
        t = _finite(key[0], f"keyframes: the time of a keyframe of {what}")
        v = _finite(key[1], f"keyframes: the value of a keyframe of {what}")
        if (low is not None and v < low) or (high is not None and v > high):
            raise SceneError(f"keyframes: a keyframe of {what} has the value {v}, not in [{low}, {high}]")
        if positive and v <= 0.0:
            raise SceneError(f"keyframes: a keyframe of {what} has the value {v}, not positive")
        entry: list[Any] = [t, v]
        if len(key) == 3:
            entry.append(_enum(key[2], EASES, f"ease: the ease of a keyframe of {what}"))
        if out and t < out[-1][0]:
            raise SceneError(f"keyframes: the keyframe times of {what} decrease from {out[-1][0]} to {t}")
        out.append(entry)
    return out


def _keyframed(value: Any, what: str, **bounds: Any) -> dict[str, Any]:
    return {"keyframes": _keyframe_list(value, what, **bounds)}


def _opacity(value: Any, what: str) -> Any:
    if isinstance(value, (Mapping, list, tuple)):
        return _keyframed(value, what, low=0.0, high=1.0)
    return _unit_interval(value, what)


def _size(value: Any, what: str) -> Any:
    if isinstance(value, (Mapping, list, tuple)):
        return _keyframed(value, what, positive=True)
    return _positive(value, what)


def keyframes(*items: Any) -> dict[str, Any]:
    """A value given as ``{"keyframes": [...]}``, from keyframes ``(t, v)`` or ``(t, v, ease)`` with times in seconds of the timeline
    (rule `keyframes`).

    The ease of a keyframe, ``linear`` by default, ``smooth``, ``in``, ``out``, ``in-out``, ``hold``, or ``through``, says how the value
    travels to it from the keyframe before (rule `ease`). With ``through`` the value does not stop at the
    keyframe. Two keyframes at the same time make a jump.
    """
    return _keyframed(list(items), "keyframes")


def fade(
    on: float, off: float | None = None, *, duration: float = 0.5, ease: str = "smooth", low: float = 0.0, high: float = 1.0
) -> dict[str, Any]:
    """Keyframes of an opacity that fades in from ``low`` to ``high`` over ``duration`` seconds from ``on``, and back out from ``off``
    when given."""
    d = _finite(duration, "a fade duration")
    items: list[Any] = [(on, low), (on + d, high, ease)]
    if off is not None:
        items += [(off, high), (off + d, low, ease)]
    return _keyframed(items, "a fade", low=0.0, high=1.0)


def _pulse_keyframes(place: float, last: int, starts: Sequence[float], duration: float) -> list[tuple[Any, ...]]:
    keys: list[tuple[Any, ...]] = []
    for start, following in zip(starts, [*starts[1:], math.inf], strict=True):
        length = min(duration, following - start)
        stop = min(start + length, following)
        step = PULSE_TRAVEL * length / last
        peak = start + place * step
        if place == 0:
            pulse: list[tuple[Any, ...]] = [(start, 0.0), (start, 1.0), (start + step, 0.0, "smooth")]
        elif place == last:
            pulse = [(peak - step, 0.0), (peak, 1.0, "smooth"), (start + PULSE_REST * length, 1.0), (stop, 0.0)]
        else:
            pulse = [(max(start, peak - step), 0.0), (peak, 1.0, "smooth"), (peak + step, 0.0, "smooth")]
        keys += [(min(time, stop), *rest) for time, *rest in pulse]
    return keys


def _layer_clock(value: Any, what: str) -> dict[str, Any]:
    if not isinstance(value, Mapping) or "channel" not in value:
        raise SceneError(f"layer-clock: the clock of {what} is a dict of a channel and a range, keyframes, or a frame, not {value!r}")
    if extra := set(value) - {"channel", "range", "keyframes", "frame", "since"}:
        raise SceneError(f"layer-clock: the clock of {what} has unknown keys {sorted(extra)}")
    if "frame" in value:
        if "range" in value or "keyframes" in value:
            raise SceneError(f"layer-clock: the clock of {what} reads the angle of a frame, and has a range or keyframes")
        out: dict[str, Any] = {"channel": _text(value["channel"], f"the clock channel of {what}"), "frame": _id(value["frame"])}
        if "since" in value:
            out["since"] = _finite(value["since"], f"the since of the clock of {what}")
        return out
    if "since" in value:
        raise SceneError(f"layer-clock: the clock of {what} has a since, and does not read the angle of a frame")
    if ("range" in value) == ("keyframes" in value):
        raise SceneError(
            f"layer-clock: the clock of {what} gives {'both' if 'range' in value else 'neither'} of a range and keyframes, not one"
        )
    out = {"channel": _text(value["channel"], f"the clock channel of {what}")}
    if "range" in value:
        out["range"] = _pair(value["range"], f"the clock range of {what}", "layer-clock")
    else:
        out["keyframes"] = _keyframe_list(value["keyframes"], f"the clock of {what}")
    return out


def layer_clock(
    channel: str, *, range: Sequence[float] | None = None, keyframes: Any = None, frame: Any = None, since: float | None = None
) -> dict[str, Any]:
    """The clock of a layer (rule `layer-clock`), which reads ``channel`` in epoch mode at the value that ``range`` or ``keyframes``
    gives at the progress.

    ``keyframes`` is :func:`keyframes` or a list of ``(t, v)`` and ``(t, v, ease)`` with times in seconds of the timeline.
    With ``frame``, a moving frame built by :func:`pair`, the layer reads ``channel`` at the angle that the line of the pair has
    turned since the value ``since`` of the first clock channel, which is the start of the span of the pair by default (rule
    `pair-angle`).
    """
    spec: dict[str, Any] = {"channel": channel}
    for key, value in (("range", range), ("keyframes", keyframes), ("frame", frame), ("since", since)):
        if value is not None:
            spec[key] = value
    return _layer_clock(spec, "a layer")


def _marker(value: Any, what: str, *, extra: Sequence[str] = (), color_spec: bool = False) -> dict[str, Any]:
    if not isinstance(value, Mapping):
        raise SceneError(f"timeline: {what} is a dict of shape, size, color, edge, edge_width, and opacity, not {value!r}")
    if unknown := set(value) - {"shape", "size", "color", "edge", "edge_width", "opacity", *extra}:
        raise SceneError(f"timeline: {what} has unknown keys {sorted(unknown)}")
    out: dict[str, Any] = {}
    if "shape" in value:
        out["shape"] = _enum(value["shape"], SHAPES, f"timeline: the shape of {what}")
    if "size" in value:
        out["size"] = _size(value["size"], f"the size of {what}")
    if "color" in value:
        out["color"] = (_color_spec if color_spec else _color)(value["color"], f"the color of {what}")
    if "edge" in value:
        out["edge"] = _color(value["edge"], f"the edge of {what}")
    if "edge_width" in value:
        w = value["edge_width"]
        out["edge_width"] = (
            _keyframed(w, f"the edge width of {what}", low=0.0)
            if isinstance(w, (Mapping, list, tuple))
            else _nonnegative(w, f"the edge width of {what}")
        )
    if "opacity" in value:
        out["opacity"] = _opacity(value["opacity"], f"the opacity of {what}")
    return out


def marker(
    shape: str | None = None,
    size: Any = None,
    color: Any = None,
    edge: str | None = None,
    edge_width: Any = None,
    opacity: Any = None,
) -> dict[str, Any]:
    """A marker for a points layer, a head, or a legend entry. ``size`` and ``opacity`` may be keyframes.

    On a points layer, ``color`` may also be any color of a trajectories layer, i.e. a colormap over a parameter, which colors each
    member, or a colormap over a channel or :func:`threshold_color`, which color each sample, e.g. ``{"colormap": "magma", "channel":
    "height", "range": (0.0, 0.8)}``. A head and a legend entry take a fixed color only.
    """
    spec = (("shape", shape), ("size", size), ("color", color), ("edge", edge), ("edge_width", edge_width), ("opacity", opacity))
    return _marker({k: v for k, v in spec if v is not None}, "a marker", color_spec=True)


def _box(value: Any, what: str) -> dict[str, Any]:
    if not isinstance(value, Mapping):
        raise SceneError(f"timeline: the box of {what} is a dict of fill, edge, edge_width, pad, radius, and opacity, not {value!r}")
    if unknown := set(value) - {"fill", "edge", "edge_width", "pad", "radius", "opacity"}:
        raise SceneError(f"timeline: the box of {what} has unknown keys {sorted(unknown)}")
    out: dict[str, Any] = {}
    for k in ("fill", "edge"):
        if k in value:
            out[k] = _color(value[k], f"the box {k} of {what}")
    for k in ("edge_width", "pad", "radius"):
        if k in value:
            out[k] = _nonnegative(value[k], f"the box {k} of {what}")
    if "opacity" in value:
        out["opacity"] = _unit_interval(value["opacity"], f"the box opacity of {what}")
    return out


def _text_style(value: Mapping[str, Any], what: str, out: dict[str, Any]) -> None:
    if "align" in value:
        out["align"] = _enum(value["align"], ("start", "center", "end"), f"timeline: the align of {what}")
    if "baseline" in value:
        out["baseline"] = _enum(value["baseline"], ("top", "middle", "bottom", "alphabetic"), f"timeline: the baseline of {what}")
    if "size" in value:
        out["size"] = _positive(value["size"], f"the size of {what}")
    if "color" in value:
        out["color"] = _color(value["color"], f"the color of {what}")
    if "weight" in value:
        out["weight"] = _enum(value["weight"], ("light", "normal", "bold"), f"timeline: the weight of {what}")
    if "linespacing" in value:
        out["linespacing"] = _positive(value["linespacing"], f"the linespacing of {what}")
    if "box" in value:
        out["box"] = _box(value["box"], what)
    if "opacity" in value:
        out["opacity"] = _opacity(value["opacity"], f"the opacity of {what}")


FORMAT_KEYS = ("width", "digits", "decimals", "grouping", "factor", "offset", "date")
EPOCH = re.compile(r"(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?")


def _civil(match: re.Match[str]) -> dt.datetime:
    y, m, d, hh, mm, ss = (int(g or 0) for g in match.groups())
    return dt.datetime(y, m, d, hh, mm, ss)


def _date(value: Any) -> dict[str, Any]:
    spec = {"epoch": value} if isinstance(value, str) else value
    if not isinstance(spec, Mapping) or "epoch" not in spec:
        raise SceneError(f"date: a date is an epoch string or a dict of epoch and to, not {value!r}")
    if extra := set(spec) - {"epoch", "to"}:
        raise SceneError(f"date: a date has unknown keys {sorted(extra)}")
    epoch = spec["epoch"]
    match = EPOCH.fullmatch(epoch) if isinstance(epoch, str) else None
    try:
        valid = match is not None and match.group(1) != "0000" and bool(_civil(match))
    except ValueError:
        valid = False
    if not valid:
        raise SceneError(
            f"date: the epoch {epoch!r} is not a date and time of the years 0001 to 9999 "
            "as YYYY-MM-DD, YYYY-MM-DDTHH:MM, or YYYY-MM-DDTHH:MM:SS"
        )
    out: dict[str, Any] = {"epoch": epoch}
    if "to" in spec:
        out["to"] = _enum(spec["to"], ("day", "minute"), "date: the to of a date")
    return out


def _has_date(value: Any) -> bool:
    if isinstance(value, Mapping):
        return isinstance(value.get("date"), Mapping) or any(_has_date(v) for v in value.values())
    return isinstance(value, list) and any(_has_date(v) for v in value)


def _format(p: Mapping[str, Any], out: dict[str, Any]) -> None:
    if "date" in p:
        if clash := [k for k in ("digits", "decimals", "grouping", "width") if k in p]:
            raise SceneError(f"date: a part gives a date and {', '.join(clash)}, which the date replaces")
        out["date"] = _date(p["date"])
    if "digits" in p and "decimals" in p:
        raise SceneError("timeline-parts: a part gives both digits and decimals, not one")
    if "digits" in p:
        out["digits"] = _integer(p["digits"], "control: readout digits")
        if not 1 <= out["digits"] <= 17:
            raise SceneError(f"control: readout digits is {out['digits']}, not in 1 to 17")
    if "decimals" in p:
        out["decimals"] = _integer(p["decimals"], "timeline-parts: the decimals of a part")
        if not 0 <= out["decimals"] <= 17:
            raise SceneError(f"timeline-parts: the decimals of a part is {out['decimals']}, not in 0 to 17")
    if "grouping" in p:
        out["grouping"] = _bool(p["grouping"], "the grouping of a part", "timeline-parts")
    if "width" in p:
        out["width"] = _integer(p["width"], "timeline-parts: the width of a part")
        if not 0 <= out["width"] <= 40:
            raise SceneError(f"timeline-parts: the width of a part is {out['width']}, not in 0 to 40")
    for k in ("factor", "offset"):
        if k in p:
            out[k] = _finite(p[k], f"the {k} of a part")


def _text_part(p: Any) -> Any:
    if isinstance(p, str):
        return p
    if isinstance(p, Input):
        return p.to_json()
    if isinstance(p, Channel):
        if p.name == INDEX:
            raise SceneError(f"control: a readout channel part names {INDEX}, which is not allowed in a readout")
        return p.to_json()
    if isinstance(p, Attr):
        return p.to_json()
    if not isinstance(p, Mapping):
        raise SceneError(f"control: a part is text, an input, a channel, an attribute, or a dict, not {p!r}")
    kinds = [k for k in ("input", "parameter", "attr", "channel", "clock", "keyframes", "timed_text", "sub", "sup", "roc_status") if k in p]
    if len(kinds) != 1:
        raise SceneError(
            f"control: the part {dict(p)!r} names {len(kinds)} of input, parameter, attr, channel, clock, keyframes, timed_text, "
            "sub, sup, and roc_status, not one"
        )
    kind = kinds[0]
    if kind == "roc_status":
        if extra := set(p) - {"roc_status"}:
            raise SceneError(f"control: a roc_status part has unknown keys {sorted(extra)}")
        spec = p["roc_status"]
        if not isinstance(spec, Mapping) or "poles" not in spec:
            raise SceneError(f"control: a roc_status part requires poles, not {spec!r}")
        if extra := set(spec) - {"poles", "period"}:
            raise SceneError(f"control: a roc_status spec has unknown keys {sorted(extra)}")
        poles_ref = spec["poles"]["input"] if isinstance(spec["poles"], Mapping) and set(spec["poles"]) == {"input"} else spec["poles"]
        rs: dict[str, Any] = {"poles": _input_ref(poles_ref, "control: a roc_status poles", "points_2d")}
        if "period" in spec and spec["period"] is not None:
            per = spec["period"]
            if isinstance(per, Input):
                rs["period"] = _input_ref(per, "control: a roc_status period", "number")
            elif isinstance(per, Mapping) and set(per) == {"input"}:
                rs["period"] = _input_ref(per["input"], "control: a roc_status period", "number")
            else:
                rs["period"] = _positive(per, "a roc_status period", "control")
        return {"roc_status": rs}
    if kind in ("sub", "sup"):
        if extra := set(p) - {kind}:
            raise SceneError(f"timeline-parts: a {kind} part has unknown keys {sorted(extra)}")
        return {kind: _text(p[kind], f"the text of a {kind} part")}
    allowed = {kind} if kind == "timed_text" else {kind, *FORMAT_KEYS}
    if extra := set(p) - allowed:
        raise SceneError(f"control: a {kind} part has unknown keys {sorted(extra)}")
    out: dict[str, Any] = {}
    if kind == "input":
        out = _input_ref(p["input"], "control: a readout")
    elif kind == "clock":
        out["clock"] = _enum(p["clock"], ("frame_index", "frame_count", "value", "time"), "control: a clock part")
    elif kind == "keyframes":
        out["keyframes"] = _keyframe_list(p["keyframes"], "a keyframes part")
    elif kind == "timed_text":
        pairs = p["timed_text"]
        if isinstance(pairs, (str, bytes, Mapping)) or not isinstance(pairs, Sequence):
            raise SceneError(f"timeline-parts: a timed_text part is a list of (t, text), not {pairs!r}")
        timed: list[list[Any]] = []
        for pair in pairs:
            if isinstance(pair, (str, bytes, Mapping)) or not isinstance(pair, Sequence) or len(pair) != 2:
                raise SceneError(f"timeline-parts: a pair of a timed_text part is (t, text), not {pair!r}")
            t = _finite(pair[0], "timeline-parts: the time of a timed text")
            if timed and t < timed[-1][0]:
                raise SceneError(f"timeline-parts: the times of a timed_text part decrease from {timed[-1][0]} to {t}")
            timed.append([t, _text(pair[1], "the text of a timed text")])
        out["timed_text"] = timed
    else:
        out[kind] = _text(p[kind], f"a readout {kind} name")
        if kind == "channel" and out[kind] == INDEX:
            raise SceneError(f"control: a readout channel part names {INDEX}, which is not allowed in a readout")
    _format(p, out)
    return out


def _text_parts(value: Any, what: str) -> Any:
    if isinstance(value, str):
        return value
    if isinstance(value, (Input, Channel, Attr, Mapping)):
        return [_text_part(value)]
    if not isinstance(value, Sequence):
        raise SceneError(f"timeline: the text of {what} is a string or a list of parts, not {value!r}")
    return [_text_part(p) for p in value]


def _static_text(value: Any, what: str) -> Any:
    if isinstance(value, str):
        return value
    if isinstance(value, (bytes, Mapping)) or not isinstance(value, Sequence):
        raise SceneError(f"{what} is text or a list of text, sub, and sup parts, not {value!r}")
    parts = [_text_part(p) for p in value]
    if any(not isinstance(p, str) and set(p) - {"sub", "sup"} for p in parts):
        raise SceneError(f"{what} takes text, sub, and sup parts only, not {value!r}")
    return parts


def _fmt(kw: Mapping[str, Any]) -> dict[str, Any]:
    if extra := set(kw) - set(FORMAT_KEYS):
        raise SceneError(f"timeline-parts: a part has unknown format keys {sorted(extra)}")
    return {k: v for k, v in kw.items() if v is not None}


def clock_value(**fmt: Any) -> dict[str, Any]:
    """The part ``{"clock": "value"}``, the shared value of the clock channel (rule `timeline-parts`). ``fmt`` takes digits or decimals,
    grouping, factor, and offset, e.g. ``clock_value(factor=4.3426, decimals=1)`` for a time in days.

    With ``date``, the value after ``factor`` and ``offset`` is a number of days after an epoch, and it is shown as a calendar date in place
    of digits, decimals, grouping, and width (rule `date`). ``date`` is the epoch as an ISO 8601 string, e.g.
    ``clock_value(date="2000-01-01T12:00")`` for days from J2000, or a dict ``{"epoch": ..., "to": "minute"}`` for the time of day too.
    The same ``date`` is taken by ``clock_time``, ``keyframed_number``, and every dict of a number part."""
    return _text_part({"clock": "value", **_fmt(fmt)})


def clock_time(**fmt: Any) -> dict[str, Any]:
    """The part ``{"clock": "time"}``, the time of the timeline in seconds (rule `timeline-parts`)."""
    return _text_part({"clock": "time", **_fmt(fmt)})


def keyframed_number(*items: Any, **fmt: Any) -> dict[str, Any]:
    """The part ``{"keyframes": [...]}``, the value of keyframes at the time of the timeline (rule `timeline-parts`), e.g. a counter."""
    return _text_part({"keyframes": list(items), **_fmt(fmt)})


def sub(text: str) -> dict[str, Any]:
    """The part ``{"sub": text}``, a subscript, e.g. the ``f`` of ``t_f`` in ``["Δt = t", ty.sub("f"), " / 100"]`` (rule
    `timeline-parts`)."""
    return _text_part({"sub": text})


def sup(text: str) -> dict[str, Any]:
    """The part ``{"sup": text}``, a superscript (rule `timeline-parts`)."""
    return _text_part({"sup": text})


def timed_text(*pairs: Any) -> dict[str, Any]:
    """The part ``{"timed_text": [[t, text], ...]}``, the text of the last pair whose time has passed (rule `timeline-parts`), e.g. a
    caption that changes at each step."""
    return _text_part({"timed_text": [list(p) for p in pairs]})


def roc_status(poles: Any, period: Any = 1.0) -> dict[str, Any]:
    """The readout part ``{"roc_status": {"poles": ..., "period": ...}}`` summarizing the causal ROC and convergence."""
    return _text_part({"roc_status": {"poles": poles, "period": period}})


def _anchor(value: Any) -> dict[str, Any]:
    if not isinstance(value, Mapping):
        raise SceneError(f"label: a label's anchor is at_point, at_member, or at_screen, not {value!r}")
    if "point" in value:
        if extra := set(value) - {"point", "frame"}:
            raise SceneError(f"label: a point anchor has unknown keys {sorted(extra)}")
        p = value["point"]
        if isinstance(p, (str, bytes, Mapping)) or not isinstance(p, (Sequence, np.ndarray)) or len(p) not in (2, 3):
            raise SceneError(f"label: a label's point is {p!r}, not three numbers")
        out: dict[str, Any] = {"point": [_finite(x, "label: a label's point") for x in p] + ([0.0] if len(p) == 2 else [])}
        if "frame" in value:
            out["frame"] = _check_id(_id(value["frame"]), "label: the frame of a label's point")
        return out
    if "sets" in value:
        if set(value) != {"sets", "member"}:
            raise SceneError(f"label: a member anchor is a dict of sets and member, not {dict(value)!r}")
        k = _integer(value["member"], "label: a label's member")
        if k < 0:
            raise SceneError(f"label: a label's member is {k}, a negative trajectory index")
        return {"sets": _query(value["sets"]), "member": k}
    if "screen" in value:
        if set(value) != {"screen"}:
            raise SceneError(f"label: a screen anchor has unknown keys {sorted(set(value) - {'screen'})}")
        return {"screen": _pair(value["screen"], "a label's screen place", "label")}
    raise SceneError(f"label: a label's anchor is a point, a member, or a screen place, not {dict(value)!r}")


def at_point(x: float, y: float, z: float = 0.0, frame: Any = None) -> dict[str, Any]:
    """A label anchor at a point of the display frame, or of ``frame`` taken into the display frame at the reference trajectory's reading
    (rule `label`)."""
    spec: dict[str, Any] = {"point": [x, y, z]}
    if frame is not None:
        spec["frame"] = _id(frame)
    return _anchor(spec)


def at_member(sets: Any, member: int) -> dict[str, Any]:
    """A label anchor at the point at the reading of trajectory ``member`` of ``sets``, clamped to the trajectory (rule `label`)."""
    return _anchor({"sets": sets, "member": member})


def at_screen(fx: float, fy: float) -> dict[str, Any]:
    """A label anchor at a fixed place of the panel, ``fx`` of its width from the left and ``fy`` of its height from the top (rule
    `label`)."""
    return _anchor({"screen": [fx, fy]})


def _color_spec(value: Any, what: str) -> Any:
    if isinstance(value, str):
        return _color(value, what)
    if isinstance(value, Mapping) and "thresholds" in value:
        if set(value) != {"channel", "thresholds", "colors"}:
            raise SceneError(f"timeline: {what} by thresholds is a dict of channel, thresholds, and colors, not {dict(value)!r}")
        cuts = value["thresholds"]
        if isinstance(cuts, (str, bytes, Mapping)) or not isinstance(cuts, (Sequence, np.ndarray)) or len(cuts) == 0:
            raise SceneError(f"timeline: the thresholds of {what} are {cuts!r}, not a nonempty list of numbers")
        thresholds = [_finite(x, f"a threshold of {what}") for x in cuts]
        if any(b <= a for a, b in itertools.pairwise(thresholds)):
            raise SceneError(f"timeline: the thresholds of {what} are {thresholds}, not increasing")
        colors = value["colors"]
        if isinstance(colors, (str, bytes, Mapping)) or not isinstance(colors, Sequence) or len(colors) != len(thresholds) + 1:
            raise SceneError(f"timeline: {what} gives {colors!r} for {len(thresholds)} thresholds, not one color more than thresholds")
        return {
            "channel": _text(value["channel"], f"the channel of {what}"),
            "thresholds": thresholds,
            "colors": [_color(c, f"a color of {what}") for c in colors],
        }
    if not isinstance(value, Mapping) or ("parameter" in value) == ("channel" in value):
        raise SceneError(f"panel: {what} is a #rrggbb color or a colormap over one parameter or channel, not {value!r}")
    out: dict[str, Any] = {"colormap": _colormap(value.get("colormap"), what)}
    key = "parameter" if "parameter" in value else "channel"
    out[key] = _text(value[key], f"the {key} of {what}")
    for k in ("range", "truncate"):
        if k in value:
            pair = value[k]
            if not isinstance(pair, Sequence) or isinstance(pair, str) or len(pair) != 2:
                raise SceneError(f"panel: the {k} of {what} is {pair!r}, not two numbers")
            out[k] = [_finite(x, f"the {k} of {what}") for x in pair]
            if k == "truncate" and not all(0.0 <= x <= 1.0 for x in out[k]):
                raise SceneError(f"panel: the truncate of {what} is outside [0, 1]")
    if extra := set(value) - {"colormap", key, "range", "truncate"}:
        raise SceneError(f"panel: {what} has unknown keys {sorted(extra)}")
    return out


def _color_data(ts: Any, color: Any, where: str, rule: str = "panel") -> list[str]:
    out = []
    if isinstance(color, Mapping):
        if "channel" in color and color["channel"] not in ts.channels[0]:
            out.append(f"{rule}: {where}: trajectory set {ts.id!r} lacks channel {color['channel']!r} for a layer's color")
        if "parameter" in color and color["parameter"] not in ts.parameters[0]:
            out.append(f"{rule}: {where}: trajectory set {ts.id!r} lacks parameter {color['parameter']!r} for a layer's color")
    return out


def threshold_color(channel: str, thresholds: Sequence[float], colors: Sequence[str]) -> dict[str, Any]:
    """A color by thresholds of a channel (section 2.7). A sample whose channel is ``x`` takes ``colors[j]``, where ``j`` counts the
    thresholds below ``x``, e.g. ``threshold_color("S", [0.0], ["#000000", "#d62728"])`` for coast and thrust by the sign of a
    switching function."""
    return _color_spec({"channel": channel, "thresholds": list(thresholds), "colors": list(colors)}, "a color by thresholds")


def _check_layer(layer: Any) -> dict[str, Any]:
    if not isinstance(layer, Mapping) or "kind" not in layer:
        raise SceneError(f"panel: a layer is a dict with a kind, not {layer!r}")
    kind = _enum(
        layer["kind"],
        ("trajectories", "arrow", "inset_box", "body", "axes", "grid", "label", "points", "morph", "surface", "stars"),
        "panel: a layer kind",
    )
    out: dict[str, Any] = {"kind": kind}
    allowed = {"kind", "visible"}
    if "visible" in layer:
        v = layer["visible"]
        out["visible"] = v if isinstance(v, Mapping) and set(v) == {"input"} else _input_ref(v, "visible: a layer's visible", "toggle")
    if kind == "trajectories":
        allowed |= {
            "sets",
            "members",
            "reveal",
            "trail",
            "head",
            "before",
            "after",
            "read_from",
            "fit",
            "color",
            "opacity",
            "width",
            "highlight",
            "clock",
            "line",
            "group_opacity",
            "dash",
            "fill",
            "sheet",
        }
        out["sets"] = _query(layer.get("sets"))
        out["members"] = _member(layer.get("members", "all"), "a trajectories layer's members")
        out["reveal"] = _enum(layer.get("reveal", "none"), ("none", "grow", "trail"), "panel: a trajectories layer's reveal")
        if "trail" in layer:
            out["trail"] = _trail(layer["trail"], "a trail")
        if out["reveal"] == "trail" and "trail" not in out:
            raise SceneError('panel: a trajectories layer has reveal "trail" but lacks a trail')
        if "head" in layer:
            out["head"] = _head(layer["head"])
        for key in ("before", "after"):
            if key in layer:
                out[key] = _enum(layer[key], ("clamp", "hidden"), f"before-after: a trajectories layer's {key}")
        if "read_from" in layer:
            out["read_from"] = _enum(layer["read_from"], ("own", "reference"), "read-from: a trajectories layer's read_from")
        if "fit" in layer:
            if not isinstance(layer["fit"], bool):
                raise SceneError(f"panel: a trajectories layer's fit is {layer['fit']!r}, not a boolean")
            out["fit"] = layer["fit"]
        if "color" in layer:
            out["color"] = _color_spec(layer["color"], "a trajectories layer's color")
        if "opacity" in layer:
            if isinstance(layer["opacity"], (Mapping, list, tuple)):
                out["opacity"] = _opacity(layer["opacity"], "a trajectories layer's opacity")
            else:
                out["opacity"] = _finite(layer["opacity"], "a trajectories layer's opacity")
                if not 0.0 <= out["opacity"] <= 1.0:
                    raise SceneError(f"panel: a trajectories layer's opacity is {out['opacity']}, not in [0, 1]")
        if "clock" in layer:
            out["clock"] = _layer_clock(layer["clock"], "a trajectories layer")
        if "line" in layer:
            out["line"] = _bool(layer["line"], "a trajectories layer's line")
        if "group_opacity" in layer:
            out["group_opacity"] = _bool(layer["group_opacity"], "a trajectories layer's group_opacity")
        if "dash" in layer:
            dash = _pair(layer["dash"], "a trajectories layer's dash")
            if min(dash) <= 0.0:
                raise SceneError(f"timeline: a trajectories layer's dash is {dash}, not two positive lengths")
            out["dash"] = dash
        if "fill" in layer:
            f = layer["fill"]
            if not isinstance(f, Mapping) or set(f) - {"base", "color", "opacity"}:
                raise SceneError(f"timeline: a trajectories layer's fill is a dict of base, color, and opacity, not {f!r}")
            fill: dict[str, Any] = {}
            if "base" in f:
                fill["base"] = _finite(f["base"], "the base of a fill")
            if "color" in f:
                fill["color"] = _color(f["color"], "the color of a fill")
            if "opacity" in f:
                fill["opacity"] = _unit_interval(f["opacity"], "the opacity of a fill")
            out["fill"] = fill
        if "sheet" in layer:
            f = layer["sheet"]
            if not isinstance(f, Mapping) or set(f) - {"opacity", "rim", "shade"}:
                raise SceneError(f"sheet: a trajectories layer's sheet is a dict of opacity, rim, and shade, not {f!r}")
            out["sheet"] = {}
            if "opacity" in f:
                out["sheet"]["opacity"] = _opacity(f["opacity"], "the opacity of a sheet")
            if "rim" in f:
                out["sheet"]["rim"] = _opacity(f["rim"], "the opacity of the rim of a sheet")
            if "shade" in f:
                out["sheet"]["shade"] = _check_id(_id(f["shade"]), "sheet: the shade of a sheet")
        if "width" in layer:
            out["width"] = _finite(layer["width"], "a trajectories layer's width")
            if out["width"] <= 0.0:
                raise SceneError(f"panel: a trajectories layer's width is {out['width']}, not positive")
        if "highlight" in layer:
            h = layer["highlight"]
            spec = dict(h) if isinstance(h, Mapping) else {"input": h}
            if extra := set(spec) - {"input", "width", "opacity", "kernel"}:
                raise SceneError(f"panel: a highlight has unknown keys {sorted(extra)}")
            hl: dict[str, Any] = _input_ref(spec.get("input"), "panel: a highlight", "parameter")
            if "width" in spec:
                hl["width"] = _finite(spec["width"], "a highlight width")
                if hl["width"] <= 0.0:
                    raise SceneError(f"panel: a highlight width is {hl['width']}, not positive")
            if "opacity" in spec:
                hl["opacity"] = _finite(spec["opacity"], "a highlight opacity")
                if not 0.0 <= hl["opacity"] <= 1.0:
                    raise SceneError(f"panel: a highlight opacity is {hl['opacity']}, not in [0, 1]")
            if "kernel" in spec:
                k = spec["kernel"]
                if not isinstance(k, Mapping) or set(k) != {"width", "opacity"}:
                    raise SceneError(f"panel: a highlight kernel is a dict of width and opacity, not {k!r}")
                w = _finite(k["width"], "a highlight kernel's width")
                if not 0.0 < w <= 1.0:
                    raise SceneError(f"panel: a highlight kernel's width is {w}, not in (0, 1]")
                hl["kernel"] = {"width": w, "opacity": _unit_interval(k["opacity"], "a highlight kernel's opacity")}
            out["highlight"] = hl
    elif kind == "arrow":
        allowed |= {"sets", "members", "vector", "scale", "before", "after", "color", "opacity", "width", "head", "clock"}
        out["sets"] = _query(layer.get("sets"))
        out["members"] = _member(layer.get("members", "all"), "an arrow layer's members")
        vector = layer.get("vector")
        if isinstance(vector, str) or not isinstance(vector, Sequence) or len(vector) not in (2, 3):
            raise SceneError(f"arrow: an arrow layer's vector is {vector!r}, not two or three channel names")
        out["vector"] = [_check_id(_id(c), "arrow: a vector channel") if c != INDEX else c for c in vector]
        if INDEX in out["vector"]:
            raise SceneError(f"arrow: {INDEX} is not allowed in the vector of an arrow layer")
        if "scale" in layer:
            if isinstance(layer["scale"], Channel) or (isinstance(layer["scale"], Mapping) and "channel" in layer["scale"]):
                raise SceneError("arrow: the scale of an arrow layer takes a number or an attribute, not a channel")
            scale = layer["scale"]
            if isinstance(scale, Mapping) and ("attr" not in scale or set(scale) - {"attr", "factor", "offset"}):
                raise SceneError(f"arrow: the scale of an arrow layer is {scale!r}, not a number or an attribute")
            out["scale"] = dict(scale) if isinstance(scale, Mapping) else _scalar(scale, "an arrow layer's scale", constant=True)
        for key in ("before", "after"):
            if key in layer:
                out[key] = _enum(layer[key], ("clamp", "hidden"), f"before-after: an arrow layer's {key}")
        if "color" in layer:
            out["color"] = _color(layer["color"], "arrow: an arrow layer's color")
        if "opacity" in layer:
            out["opacity"] = _opacity(layer["opacity"], "an arrow layer's opacity")
        if "clock" in layer:
            out["clock"] = _layer_clock(layer["clock"], "an arrow layer")
        if "width" in layer:
            out["width"] = _finite(layer["width"], "an arrow layer's width")
            if out["width"] <= 0.0:
                raise SceneError(f"panel: an arrow layer's width is {out['width']}, not positive")
        if "head" in layer:
            head = layer["head"]
            if not isinstance(head, Mapping) or set(head) - {"size"}:
                raise SceneError(f"arrow: an arrowhead is a dict of size, not {head!r}")
            out["head"] = {}
            if "size" in head:
                out["head"]["size"] = _finite(head["size"], "an arrowhead size")
                if out["head"]["size"] <= 0.0:
                    raise SceneError(f"arrow: an arrowhead size is {out['head']['size']}, not positive")
    elif kind == "inset_box":
        allowed |= {"panel", "color", "opacity", "width", "dash", "min_size"}
        out["panel"] = _check_id(_id(layer.get("panel")), "inset-box: an inset box layer's panel")
        if "color" in layer:
            out["color"] = _color(layer["color"], "inset-box: an inset box layer's color")
        if "opacity" in layer:
            out["opacity"] = _opacity(layer["opacity"], "an inset box layer's opacity")
        if "width" in layer:
            out["width"] = _finite(layer["width"], "an inset box layer's width")
            if out["width"] <= 0.0:
                raise SceneError(f"panel: an inset box layer's width is {out['width']}, not positive")
        if "dash" in layer:
            dash = layer["dash"]
            if isinstance(dash, (str, bytes, Mapping)) or not isinstance(dash, (Sequence, np.ndarray)) or len(dash) != 2:
                raise SceneError(f"inset-box: an inset box layer's dash is {dash!r}, not two lengths")
            out["dash"] = [_finite(d, "an inset box layer's dash") for d in dash]
            if min(out["dash"]) <= 0.0:
                raise SceneError(f"inset-box: an inset box layer's dash is {out['dash']}, not two positive lengths")
        if "min_size" in layer:
            out["min_size"] = _finite(layer["min_size"], "an inset box layer's min_size")
            if out["min_size"] < 0.0:
                raise SceneError(f"inset-box: an inset box layer's min_size is {out['min_size']}, not a nonnegative length")
    elif kind == "body":
        allowed |= {"body", "trail", "trail_origins", "size", "true_size", "opacity"}
        if "trail_origins" in layer:
            out["trail_origins"] = _enum(layer["trail_origins"], ("vertex", "clock"), "trail-origins: a body layer's trail_origins")
        if "opacity" in layer:
            out["opacity"] = _opacity(layer["opacity"], "a body layer's opacity")
        if "true_size" in layer:
            if not isinstance(layer["true_size"], bool):
                raise SceneError(f"true-size: a body layer's true_size is {layer['true_size']!r}, not a boolean")
            out["true_size"] = layer["true_size"]
        out["body"] = _check_id(_id(layer.get("body")), "body-layer: a body layer's body")
        if "trail" in layer:
            out["trail"] = _trail(layer["trail"], "a body trail")
        if "size" in layer:
            out["size"] = _finite(layer["size"], "a body layer's size")
            if out["size"] <= 0.0:
                raise SceneError(f"panel: a body layer's size is {out['size']}, not positive")
    elif kind == "axes":
        allowed |= {"span", "ticks", "size", "opacity", "titles"}
        if "titles" in layer:
            titles = layer["titles"]
            if isinstance(titles, (str, bytes, Mapping)) or not isinstance(titles, Sequence) or len(titles) != 2:
                raise SceneError(f"timeline: an axes layer's titles are {titles!r}, not two texts")
            out["titles"] = [_text_parts(t, "an axis title") for t in titles]
        if "span" in layer:
            out["span"] = _enum(layer["span"], ("positive", "full", "box"), "panel: an axes layer's span")
        if "ticks" in layer:
            ticks = layer["ticks"]
            if isinstance(ticks, (str, bytes, Mapping)) or not isinstance(ticks, Sequence) or len(set(ticks)) != len(ticks):
                raise SceneError(f"timeline: an axes layer's ticks are {ticks!r}, not a list of distinct axes x and y")
            out["ticks"] = [_enum(t, ("x", "y"), "timeline: an axis of an axes layer's ticks") for t in ticks]
        if "size" in layer:
            out["size"] = _positive(layer["size"], "an axes layer's size")
        if "opacity" in layer:
            out["opacity"] = _opacity(layer["opacity"], "an axes layer's opacity")
    elif kind == "grid":
        allowed |= {"labels", "opacity"}
        if "labels" in layer:
            if not isinstance(layer["labels"], bool):
                raise SceneError(f"panel: a grid layer's labels is {layer['labels']!r}, not a boolean")
            out["labels"] = layer["labels"]
        if "opacity" in layer:
            out["opacity"] = _opacity(layer["opacity"], "a grid layer's opacity")
    elif kind == "label":
        allowed |= {
            "text",
            "at",
            "offset",
            "align",
            "baseline",
            "size",
            "color",
            "weight",
            "linespacing",
            "box",
            "opacity",
            "leader",
            "clock",
            "max_width",
        }
        if "text" not in layer or "at" not in layer:
            raise SceneError("label: a label layer lacks a text or an anchor")
        out["text"] = _text_parts(layer["text"], "a label")
        out["at"] = _anchor(layer["at"])
        if "offset" in layer:
            out["offset"] = _shift(layer["offset"], "a label's offset")
        _text_style(layer, "a label", out)
        if "max_width" in layer:
            if "screen" in out["at"]:
                raise SceneError("label: a label at a place on the screen does not take a max_width")
            out["max_width"] = _positive(layer["max_width"], "the max_width of a label")
        if "leader" in layer:
            leader = layer["leader"]
            if isinstance(leader, bool):
                out["leader"] = leader
            elif isinstance(leader, Mapping) and not set(leader) - {"color", "width"}:
                spec: dict[str, Any] = {}
                if "color" in leader:
                    spec["color"] = _color(leader["color"], "the color of a leader")
                if "width" in leader:
                    spec["width"] = _positive(leader["width"], "the width of a leader", "label")
                out["leader"] = spec
            else:
                raise SceneError(f"label: a label's leader is a boolean or a dict of color and width, not {leader!r}")
        if "clock" in layer:
            out["clock"] = _layer_clock(layer["clock"], "a label layer")
    elif kind == "points":
        allowed |= {"sets", "members", "marker", "reveal", "before", "after", "clock", "fit", "opacity"}
        out["sets"] = _query(layer.get("sets"))
        out["members"] = _member(layer.get("members", "all"), "a points layer's members")
        if "marker" in layer:
            out["marker"] = _marker(layer["marker"], "a points layer's marker", color_spec=True)
        if "reveal" in layer:
            out["reveal"] = _enum(layer["reveal"], ("none", "grow"), "points: a points layer's reveal")
        for key in ("before", "after"):
            if key in layer:
                out[key] = _enum(layer[key], ("clamp", "hidden"), f"before-after: a points layer's {key}")
        if "clock" in layer:
            out["clock"] = _layer_clock(layer["clock"], "a points layer")
        if "fit" in layer:
            out["fit"] = _bool(layer["fit"], "a points layer's fit", "panel")
        if "opacity" in layer:
            out["opacity"] = _opacity(layer["opacity"], "a points layer's opacity")
    elif kind == "morph":
        allowed |= {"map", "alpha", "period", "terms", "items", "opacity"}
        out["map"] = _enum(layer.get("map"), ("conformal_exp", "zeta"), "morph: a morph layer's map")
        out["alpha"] = _opacity(layer.get("alpha"), "a morph layer's alpha")
        if out["map"] == "zeta":
            if "period" in layer:
                raise SceneError("morph: a zeta morph does not have a period")
            terms = _integer(layer.get("terms"), "morph: a zeta morph's terms")
            if not 1 <= terms <= ZETA_MAX_TERMS:
                raise SceneError(f"morph: a zeta morph's terms is {terms}, not from 1 to {ZETA_MAX_TERMS}")
            out["terms"] = terms
        else:
            if "terms" in layer:
                raise SceneError("morph: a conformal_exp morph does not have terms")
            out["period"] = _number_or_ref(layer.get("period"), "morph: a morph period", positive=True)
        raw_items = layer.get("items")
        if isinstance(raw_items, (str, bytes, Mapping)) or not isinstance(raw_items, Sequence):
            raise SceneError("morph: a morph layer's items must be a list")
        out["items"] = [_check_morph_item(it, nyquist=out["map"] == "conformal_exp") for it in raw_items]
        if out["map"] == "zeta":
            _check_zeta_samples(out["items"], out["terms"])
        if "opacity" in layer:
            out["opacity"] = _opacity(layer["opacity"], "a morph layer's opacity")
    elif kind == "stars":
        allowed |= {"array", "frame", "opacity"}
        out["array"] = _text(layer.get("array"), "stars: a stars layer's array")
        out["frame"] = _text(layer.get("frame"), "stars: a stars layer's frame")
        if "opacity" in layer:
            out["opacity"] = _opacity(layer["opacity"], "a stars layer's opacity")
    else:
        allowed |= {
            "source",
            "scale",
            "clamp",
            "height_scale",
            "colormap",
            "color_range",
            "grooves",
            "roc",
            "slices",
            "markers",
            "grow",
            "opacity",
        }
        out["source"] = _check_surface_source(layer.get("source"))
        if "scale" in layer:
            sc = layer["scale"]
            if isinstance(sc, Mapping) and set(sc) == {"input"}:
                out["scale"] = _input_ref(sc["input"], "surface: a surface scale", "choice")
            elif isinstance(sc, Input):
                out["scale"] = _input_ref(sc, "surface: a surface scale", "choice")
            else:
                out["scale"] = _enum(sc, ("linear", "log"), "surface: a surface scale")
        if "clamp" in layer:
            cl = layer["clamp"]
            if not isinstance(cl, Mapping) or set(cl) != {"max", "softness"}:
                raise SceneError(f"surface: clamp must have max and softness, not {cl!r}")
            out["clamp"] = {
                "max": _positive(cl["max"], "surface clamp max", "surface"),
                "softness": _positive(cl["softness"], "surface clamp softness", "surface"),
            }
        if "height_scale" in layer:
            out["height_scale"] = _positive(layer["height_scale"], "surface height_scale", "surface")
        if "colormap" in layer:
            out["colormap"] = _named_colormap(layer["colormap"], "a surface colormap", "surface")
        if "color_range" in layer:
            cr = _pair(layer["color_range"], "surface color_range", "surface")
            if cr[0] == cr[1]:
                raise SceneError("surface: color_range endpoints must differ")
            out["color_range"] = cr
        if "grooves" in layer:
            out["grooves"] = _check_grooves(layer["grooves"])
        if "roc" in layer:
            out["roc"] = _check_roc(layer["roc"])
        if "slices" in layer:
            out["slices"] = _check_slices(layer["slices"])
        if "markers" in layer:
            out["markers"] = _check_markers(layer["markers"])
        if "grow" in layer:
            out["grow"] = _opacity(layer["grow"], "a surface layer's grow")
        if "opacity" in layer:
            out["opacity"] = _opacity(layer["opacity"], "a surface layer's opacity")
    if extra := set(layer) - allowed:
        raise SceneError(f"panel: a {kind} layer has unknown keys {sorted(extra)}")
    return out


def _number_or_ref(value: Any, what: str, *, positive: bool) -> Any:
    if isinstance(value, Input):
        return _input_ref(value, what, "number")
    if isinstance(value, Mapping) and set(value) == {"input"}:
        return _input_ref(value["input"], what, "number")
    if not positive:
        return _finite(value, what)
    rule, _, name = what.partition(": ")
    return _positive(value, name, rule)


def _morph_coord(value: Any, *, nyquist: bool = True) -> Any:
    if isinstance(value, Mapping) and set(value) == {"nyquist"}:
        if not nyquist:
            raise SceneError("morph: a Nyquist multiple needs the period of a conformal_exp morph")
        return {"nyquist": _finite(value["nyquist"], "morph: Nyquist multiple")}
    return _finite(value, "morph: coordinate")


def _check_zeta_samples(items: Sequence[Mapping[str, Any]], terms: int) -> None:
    for item in items:
        if item["kind"] == "line":
            (u0, v0), (u1, v1) = item["from"], item["to"]
            points = line_samples(u0, v0, u1, v1, item.get("samples", 64))
        else:
            nu, nv = item.get("samples", [24, 24])
            (u0, u1), (v0, v1) = item["u"], item["v"]
            points = region_samples(u0, u1, v0, v1, nu, nv)
        for u, v in points:
            try:
                zeta(complex(u, v), terms)
            except ValueError as err:
                raise SceneError(f"morph: {err}") from None


def _check_morph_item(item: Any, *, nyquist: bool = True) -> dict[str, Any]:
    if not isinstance(item, Mapping) or "kind" not in item:
        raise SceneError(f"morph: an item is a dict with kind, not {item!r}")
    kind = _enum(item["kind"], ("line", "region"), "morph: item kind")
    out: dict[str, Any] = {"kind": kind}
    allowed = {"kind", "color", "opacity", "visible"}
    if "visible" in item:
        v = item["visible"]
        out["visible"] = v if isinstance(v, Mapping) and set(v) == {"input"} else _input_ref(v, "visible: morph item visible", "toggle")
    if "color" in item:
        out["color"] = _color(item["color"], "morph: item color")
    if "opacity" in item:
        out["opacity"] = _opacity(item["opacity"], "morph item opacity")
    if kind == "line":
        allowed |= {"from", "to", "samples", "width", "reveal", "dash"}
        for key in ("from", "to"):
            pt = item.get(key)
            if isinstance(pt, (str, bytes, Mapping)) or not isinstance(pt, Sequence) or len(pt) != 2:
                raise SceneError(f"morph: line {key} must be a 2-element list, not {pt!r}")
            out[key] = [_morph_coord(pt[0], nyquist=nyquist), _morph_coord(pt[1], nyquist=nyquist)]
        if "samples" in item:
            s = _integer(item["samples"], "morph: line samples")
            if s < 2:
                raise SceneError(f"morph: line samples {s} is less than 2")
            out["samples"] = s
        if "width" in item:
            out["width"] = _positive(item["width"], "morph line width", "morph")
        if "reveal" in item:
            out["reveal"] = _opacity(item["reveal"], "morph line reveal")
        if "dash" in item:
            dash = _pair(item["dash"], "morph line dash", "morph")
            if min(dash) <= 0.0:
                raise SceneError("morph: line dash lengths must be positive")
            out["dash"] = dash
    else:
        allowed |= {"u", "v", "samples", "reveal", "reveal_origin"}
        for key in ("u", "v"):
            iv = item.get(key)
            if isinstance(iv, (str, bytes, Mapping)) or not isinstance(iv, Sequence) or len(iv) != 2:
                raise SceneError(f"morph: region {key} must be a 2-element list, not {iv!r}")
            out[key] = [_morph_coord(iv[0], nyquist=nyquist), _morph_coord(iv[1], nyquist=nyquist)]
        if "samples" in item:
            sp = item["samples"]
            if isinstance(sp, (str, bytes, Mapping)) or not isinstance(sp, Sequence) or len(sp) != 2:
                raise SceneError(f"morph: region samples {sp!r} must be two positive integers")
            nu, nv = _integer(sp[0], "morph: nu"), _integer(sp[1], "morph: nv")
            if nu < 1 or nv < 1:
                raise SceneError("morph: region sample counts must be positive")
            out["samples"] = [nu, nv]
        if "reveal" in item:
            out["reveal"] = _opacity(item["reveal"], "morph region reveal")
        if "reveal_origin" in item:
            ro = item["reveal_origin"]
            if isinstance(ro, (str, bytes, Mapping)) or not isinstance(ro, Sequence) or len(ro) != 2:
                raise SceneError(f"morph: region reveal_origin must be a 2-element list, not {ro!r}")
            out["reveal_origin"] = [_morph_coord(ro[0], nyquist=nyquist), _morph_coord(ro[1], nyquist=nyquist)]
    if extra := set(item) - allowed:
        raise SceneError(f"morph: {kind} item has unknown keys {sorted(extra)}")
    return out


def _domain_pair(vals: Any, what: str) -> list[float]:
    p = _pair(vals, what, "surface")
    if not p[0] < p[1]:
        raise SceneError(f"surface: {what} requires lo < hi, got {p}")
    return p


def _check_surface_source(src: Any) -> dict[str, Any]:
    if not isinstance(src, Mapping) or "kind" not in src:
        raise SceneError(f"surface: source must be a dict with kind, not {src!r}")
    skind = _enum(src["kind"], ("grid", "rational_s", "rational_z"), "surface: source kind")
    if skind == "grid":
        if extra := set(src) - {"kind", "array", "x", "y"}:
            raise SceneError(f"surface: grid source has unknown keys {sorted(extra)}")
        return {
            "kind": "grid",
            "array": _text(src.get("array"), "surface grid array name"),
            "x": _domain_pair(src.get("x"), "grid x"),
            "y": _domain_pair(src.get("y"), "grid y"),
        }
    allowed = {"kind", "poles", "zeros", "gain", "period", "x", "y", "resolution"}
    if extra := set(src) - allowed:
        raise SceneError(f"surface: {skind} source has unknown keys {sorted(extra)}")
    poles_val = src.get("poles")
    poles_id = poles_val["input"] if isinstance(poles_val, Mapping) and set(poles_val) == {"input"} else poles_val
    out: dict[str, Any] = {
        "kind": skind,
        "poles": _input_ref(poles_id, "surface: poles", "points_2d"),
        "x": _domain_pair(src.get("x"), "surface x"),
        "y": _domain_pair(src.get("y"), "surface y"),
    }
    if "zeros" in src and src["zeros"] is not None:
        zv = src["zeros"]
        zid = zv["input"] if isinstance(zv, Mapping) and set(zv) == {"input"} else zv
        out["zeros"] = _input_ref(zid, "surface: zeros", "points_2d")
    if "gain" in src and src["gain"] is not None:
        out["gain"] = _number_or_ref(src["gain"], "surface: gain", positive=False)
    if skind == "rational_z" or ("period" in src and src["period"] is not None):
        out["period"] = _number_or_ref(src.get("period"), "surface: period", positive=True)
    if "resolution" in src and src["resolution"] is not None:
        res = src["resolution"]
        if isinstance(res, (str, bytes, Mapping)) or not isinstance(res, Sequence) or len(res) != 2:
            raise SceneError("surface: resolution must be two integers >= 2")
        nx, ny = _integer(res[0], "surface: nx"), _integer(res[1], "surface: ny")
        if nx < 2 or ny < 2:
            raise SceneError("surface: resolution counts must be at least 2")
        out["resolution"] = [nx, ny]
    return out


def _check_grooves(g: Any) -> dict[str, Any]:
    if not isinstance(g, Mapping) or set(g) - {"step", "color", "opacity"}:
        raise SceneError(f"surface: grooves invalid {g!r}")
    out: dict[str, Any] = {}
    if "step" in g:
        st = _pair(g["step"], "grooves step", "surface")
        if min(st) <= 0.0:
            raise SceneError("surface: grooves step must be positive")
        out["step"] = st
    if "color" in g:
        out["color"] = _color(g["color"], "surface grooves color")
    if "opacity" in g:
        out["opacity"] = _unit_interval(g["opacity"], "surface grooves opacity")
    return out


def _check_roc(r: Any) -> dict[str, Any]:
    if not isinstance(r, Mapping) or set(r) - {"visible", "color", "opacity"}:
        raise SceneError(f"surface: roc invalid {r!r}")
    out: dict[str, Any] = {}
    if "visible" in r and r["visible"] is not None:
        v = r["visible"]
        out["visible"] = v if isinstance(v, Mapping) and set(v) == {"input"} else _input_ref(v, "visible: roc visible", "toggle")
    if "color" in r:
        out["color"] = _color(r["color"], "surface roc color")
    if "opacity" in r:
        out["opacity"] = _opacity(r["opacity"], "surface roc opacity")
    return out


def _check_slices(s: Any) -> dict[str, Any]:
    if not isinstance(s, Mapping) or set(s) - {"continuous", "discrete", "clip"}:
        raise SceneError(f"surface: slices invalid {s!r}")
    out: dict[str, Any] = {}
    if "continuous" in s and s["continuous"] is not None:
        c = s["continuous"]
        if not isinstance(c, Mapping) or set(c) - {"visible", "color", "divergent_color", "opacity"}:
            raise SceneError(f"surface: continuous slice invalid {c!r}")
        co: dict[str, Any] = {}
        if "visible" in c and c["visible"] is not None:
            v = c["visible"]
            co["visible"] = v if isinstance(v, Mapping) and set(v) == {"input"} else _input_ref(v, "visible: continuous slice", "toggle")
        if "color" in c:
            co["color"] = _color(c["color"], "continuous slice color")
        if "divergent_color" in c:
            co["divergent_color"] = _color(c["divergent_color"], "continuous slice divergent_color")
        if "opacity" in c:
            co["opacity"] = _opacity(c["opacity"], "continuous slice opacity")
        out["continuous"] = co
    if "discrete" in s and s["discrete"] is not None:
        d = s["discrete"]
        if not isinstance(d, Mapping) or set(d) - {"visible", "count", "color", "opacity"}:
            raise SceneError(f"surface: discrete slice invalid {d!r}")
        do: dict[str, Any] = {}
        if "visible" in d and d["visible"] is not None:
            v = d["visible"]
            do["visible"] = v if isinstance(v, Mapping) and set(v) == {"input"} else _input_ref(v, "visible: discrete slice", "toggle")
        if "count" in d and d["count"] is not None:
            cnt = d["count"]
            if isinstance(cnt, Mapping) and set(cnt) == {"input"}:
                do["count"] = _input_ref(cnt["input"], "surface: discrete slice count", "number")
            elif isinstance(cnt, Input):
                do["count"] = _input_ref(cnt, "surface: discrete slice count", "number")
            else:
                iv = _integer(cnt, "surface: discrete slice count")
                if iv < 2:
                    raise SceneError("surface: discrete slice count must be >= 2")
                do["count"] = iv
        if "color" in d:
            do["color"] = _color(d["color"], "discrete slice color")
        if "opacity" in d:
            do["opacity"] = _opacity(d["opacity"], "discrete slice opacity")
        out["discrete"] = do
    if "clip" in s and s["clip"] is not None:
        out["clip"] = _bool(s["clip"], "surface slices clip", "surface")
    return out


def _check_markers(m: Any) -> dict[str, Any]:
    if not isinstance(m, Mapping) or set(m) - {"visible", "opacity"}:
        raise SceneError(f"surface: markers invalid {m!r}")
    out: dict[str, Any] = {}
    if "visible" in m and m["visible"] is not None:
        v = m["visible"]
        out["visible"] = v if isinstance(v, Mapping) and set(v) == {"input"} else _input_ref(v, "visible: surface markers", "toggle")
    if "opacity" in m:
        out["opacity"] = _opacity(m["opacity"], "surface markers opacity")
    return out


def trajectories(
    sets: Any,
    members: Any = "all",
    *,
    reveal: str | None = None,
    trail: Any = None,
    taper: Any = None,
    head: bool | Mapping[str, Any] = False,
    before: str | None = None,
    after: str | None = None,
    read_from: str | None = None,
    fit: bool | None = None,
    color: Any = None,
    opacity: Any = None,
    width: float | None = None,
    highlight: Any = None,
    visible: Any = None,
    clock: Any = None,
    line: bool | None = None,
    group_opacity: bool | None = None,
    dash: Sequence[float] | None = None,
    fill: Mapping[str, Any] | None = None,
    sheet: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """A trajectories layer. A ``trail`` fraction, which may be keyframes, implies ``reveal="trail"``.

    ``color`` is a ``#rrggbb`` color or a colormap over a parameter or a channel, e.g. ``{"colormap": "viridis", "parameter": "e"}``.
    A colormap is one of the names ``viridis``, ``plasma``, ``magma``, ``cividis``, ``blues``, ``reds``, ``turbo``, ``acton``, and
    ``batlow``, or a list of at least two colors, e.g. ``["#004552", "#56d0cc", "#ccf1eb"]``, which the viewer interpolates at equal
    steps.
    ``taper`` gives the fractions of the layer's width and opacity left at the tail of the trail, as
    ``(width, opacity)`` or as a dict. ``head`` is True or a dict of ``color`` and ``size``.
    ``read_from="reference"`` transforms every sample in the context of the reading of the panel's reference trajectory rather than
    in its own (rule `read-from`), so that a static polyline of one frame, e.g. a grid line, follows this frame in the display frame.
    Its set then does not need the channels of the frame edges. ``fit=False`` leaves the layer out of the camera fit, e.g. for a
    whole curve displayed on a close-up whose camera is fitted to a window given by another layer.

    Section 2.11 adds ``clock``, a :func:`layer_clock` on which the layer takes its readings (rule `layer-clock`), ``line=False``,
    which displays the heads alone, ``group_opacity=True``, which blends each pixel that the layer's lines cover once, as one
    translucent path of a plot, rather than once per segment over it, ``dash=(on, off)`` in CSS pixels,
    ``fill={"base": b, "color": c, "opacity": o}``, which shades the area between the line and the value ``b`` of the plane's
    second axis where the line lies above it, a head with a ``shape``, ``edge``, ``edge_width``, ``opacity``, and ``glow``, keyframes
    of the ``opacity``, and a color by thresholds of a channel (:func:`threshold_color`).

    ``sheet={"opacity": o, "rim": r, "shade": channel}`` joins each member to the next one, and the last to the first, by a transparent
    surface, e.g. the tube of an invariant manifold (rule `sheet`). The surface has the opacity ``o`` where neighboring members are at
    their mean distance, and it is more opaque where they are seen closer to each other, e.g. at the edges of a tube. Its outline is
    displayed as a line that fades inward over a few CSS pixels, with the opacity ``r``, by default 0. The optical depth is multiplied by
    the values of the channel ``shade`` in [0, 1], and the surface is not seen where the channel is 0.
    Every member has the same count of samples.
    """
    if taper is not None:
        if trail is None:
            raise SceneError("panel: a taper is given without a trail")
        spec = dict(trail) if isinstance(trail, Mapping) and "keyframes" not in trail else {"fraction": trail}
        if "taper" in spec:
            raise SceneError("panel: the taper is given twice, in the trail and as taper")
        trail = {**spec, "taper": taper}
    layer: dict[str, Any] = {
        "kind": "trajectories",
        "sets": sets,
        "members": members,
        "reveal": reveal or ("trail" if trail is not None else "none"),
    }
    if head is not False:
        layer["head"] = head
    for key, value in (
        ("trail", trail),
        ("before", before),
        ("after", after),
        ("read_from", read_from),
        ("fit", fit),
        ("color", color),
        ("opacity", opacity),
        ("width", width),
        ("highlight", highlight),
        ("visible", visible),
        ("clock", clock),
        ("line", line),
        ("group_opacity", group_opacity),
        ("dash", None if dash is None else list(dash)),
        ("fill", fill),
        ("sheet", sheet),
    ):
        if value is not None:
            layer[key] = value
    return _check_layer(layer)


def _sheet_data(ts: Any, sheet: Mapping[str, Any] | None, where: str) -> list[str]:
    if sheet is None:
        return []
    out = []
    counts = sorted({len(p) for p in ts.positions})
    if len(ts.positions) < 3:
        out.append(f"sheet: {where}: a sheet joins the {len(ts.positions)} members of trajectory set {ts.id!r}, fewer than three")
    if len(counts) > 1:
        out.append(f"sheet: {where}: the members of trajectory set {ts.id!r} that a sheet joins have {counts} samples, not one count")
    if (shade := sheet.get("shade")) is not None and shade not in ts.channels[0]:
        out.append(f"sheet: {where}: trajectory set {ts.id!r} lacks channel {shade!r} for a sheet")
    return out


def arrow(
    sets: Any,
    vector: Sequence[str],
    members: Any = "all",
    *,
    scale: Any = None,
    before: str | None = None,
    after: str | None = None,
    color: str | None = None,
    opacity: Any = None,
    width: float | None = None,
    head: float | None = None,
    visible: Any = None,
    clock: Any = None,
) -> dict[str, Any]:
    """An arrow layer (rule `arrow`), displayed on each member at the reading from the point to the point displaced by ``scale`` times the
    vector.

    ``vector`` names two or three channels of the set, e.g. ``("vx", "vy")``, which are read without the raise of the revolution. ``scale``
    is a
    number or an attribute, by default 1. ``head`` is the arrowhead's length in CSS pixels, by default 10. A member is hidden before or
    after its
    range of clock values when ``before`` or ``after`` is ``"hidden"``, which shows a trajectory of two samples for a window of the clock.
    """
    layer: dict[str, Any] = {"kind": "arrow", "sets": sets, "members": members, "vector": list(vector)}
    for key, value in (
        ("scale", scale),
        ("before", before),
        ("after", after),
        ("color", color),
        ("opacity", opacity),
        ("width", width),
        ("head", None if head is None else {"size": head}),
        ("visible", visible),
        ("clock", clock),
    ):
        if value is not None:
            layer[key] = value
    return _check_layer(layer)


def inset_box(
    panel: Any,
    *,
    color: str | None = None,
    opacity: Any = None,
    width: float | None = None,
    dash: Sequence[float] | None = None,
    min_size: float | None = None,
    visible: Any = None,
) -> dict[str, Any]:
    """An inset box layer (rule `inset-box`), which displays the rectangle that the first shown panel of the declared panel ``panel``
    shows, as the person at the page pans and zooms it.

    ``panel`` is the id of another declared panel with a 2d camera. The rectangle is mapped from the display frame of that panel into
    the display frame of the panel that contains the layer, at the reading of this panel's reference trajectory, hence the set of the
    reference trajectory carries the channels of the frames between them. ``width`` is in CSS pixels, by default 1, ``dash`` is
    ``(on, off)`` in CSS pixels, and ``min_size`` is the least width and height of the inset box on the screen, by default 8 CSS
    pixels. The inset box is not part of the camera fit, and it is not displayed while the layout does not show ``panel``.
    """
    layer: dict[str, Any] = {"kind": "inset_box", "panel": panel}
    for key, value in (
        ("color", color),
        ("opacity", opacity),
        ("width", width),
        ("dash", None if dash is None else list(dash)),
        ("min_size", min_size),
        ("visible", visible),
    ):
        if value is not None:
            layer[key] = value
    return _check_layer(layer)


def body(
    body: Any,
    *,
    trail: float | None = None,
    size: float | None = None,
    true_size: bool | None = None,
    visible: Any = None,
    opacity: Any = None,
    trail_origins: str | None = None,
) -> dict[str, Any]:
    """A body layer, with an optional trail fraction. The image of a body is displayed ``size`` CSS pixels across.

    With ``true_size=True``, a body with a radius is displayed at its radius, as its sphere under a 3d camera and as its portrait under a
    2d camera. The dot of ``size`` is displayed while the sphere is smaller than the dot on the screen.

    With ``trail_origins="clock"``, the trail of a body with a trajectory takes every origin at a body with a trajectory at the clock
    value, and the other transforms at each vertex. The trail of a moon in a frame whose origin is the moon is thus its path about its
    planet, displayed through the center of the moon. The default is ``"vertex"``.
    """
    layer: dict[str, Any] = {"kind": "body", "body": _id(body)}
    for key, value in (
        ("trail", trail),
        ("trail_origins", trail_origins),
        ("size", size),
        ("true_size", true_size),
        ("visible", visible),
        ("opacity", opacity),
    ):
        if value is not None:
            layer[key] = value
    return _check_layer(layer)


def axes(
    span: str | None = None,
    visible: Any = None,
    *,
    ticks: Sequence[str] | None = None,
    size: float | None = None,
    opacity: Any = None,
    titles: Sequence[Any] | None = None,
) -> dict[str, Any]:
    """An axes layer. ``span`` is ``"full"`` or ``"positive"``, by default full under a 2d camera, or ``"box"``, a plot box with
    ticks outside and tick numbers on the axes of ``ticks`` (``"x"`` and ``"y"``, by default both), ``size`` CSS pixels high.
    ``titles``, two texts of parts, replace the titles of the frame's axes, e.g. ``(["Time [days]"], ["λ", ty.sub("r")])``.
    """
    layer: dict[str, Any] = {"kind": "axes"}
    for key, value in (
        ("span", span),
        ("visible", visible),
        ("ticks", None if ticks is None else list(ticks)),
        ("size", size),
        ("opacity", opacity),
        ("titles", None if titles is None else list(titles)),
    ):
        if value is not None:
            layer[key] = value
    return _check_layer(layer)


def grid(labels: bool | None = None, visible: Any = None, *, opacity: Any = None) -> dict[str, Any]:
    """A grid layer. ``labels`` numbers its lines, by default under a 2d camera.

    Under a 2d camera, the grid fills the visible rectangle, with square cells unless the aspect is free.
    Under a 3d camera, the grid is a plane without an edge, displayed under the data.
    The plane runs to the horizon and fades out with the distance from the camera.
    Under an orthographic camera, it fades out as under the perspective camera of the same view.
    """
    layer: dict[str, Any] = {"kind": "grid"}
    for key, value in (("labels", labels), ("visible", visible), ("opacity", opacity)):
        if value is not None:
            layer[key] = value
    return _check_layer(layer)


def label(
    text: Any,
    at: Mapping[str, Any],
    *,
    offset: Sequence[Any] | None = None,
    align: str | None = None,
    baseline: str | None = None,
    size: float | None = None,
    color: str | None = None,
    weight: str | None = None,
    linespacing: float | None = None,
    max_width: float | None = None,
    box: Mapping[str, Any] | None = None,
    leader: Any = None,
    opacity: Any = None,
    clock: Any = None,
    visible: Any = None,
) -> dict[str, Any]:
    """A label layer (rule `label`), which writes ``text`` at the anchor ``at`` (:func:`at_point`, :func:`at_member`, or :func:`at_screen`).

    ``text`` is a string or a list of parts, e.g. ``["t = ", clock_value(factor=4.34, decimals=1), " days"]``. It is displayed ``offset``
    CSS pixels from the anchor, ``(dx, dy)`` with ``dy`` down the screen, aligned by ``align`` (start, center, end) and ``baseline``
    (top, middle, bottom), ``size`` CSS pixels high, with a ``leader`` line from the anchor and a ``box`` behind it when given.
    ``opacity`` and each of ``dx`` and ``dy`` may be keyframes, e.g. :func:`fade`, and ``clock`` is the clock of a member anchor
    (rule `layer-clock`). ``linespacing`` spaces the lines of a text as matplotlib's does, 1.2 by default, and ``weight`` is light,
    normal, or bold. A text that would be wider than ``max_width``, in the unit of the display frame, is written smaller, with its
    offset scaled alike.
    """
    layer: dict[str, Any] = {"kind": "label", "text": text, "at": at}
    for key, value in (
        ("offset", None if offset is None else list(offset)),
        ("align", align),
        ("baseline", baseline),
        ("size", size),
        ("color", color),
        ("weight", weight),
        ("linespacing", linespacing),
        ("max_width", max_width),
        ("box", box),
        ("leader", leader),
        ("opacity", opacity),
        ("clock", clock),
        ("visible", visible),
    ):
        if value is not None:
            layer[key] = value
    return _check_layer(layer)


def points(
    sets: Any,
    members: Any = "all",
    *,
    marker: Mapping[str, Any] | None = None,
    reveal: str | None = None,
    before: str | None = None,
    after: str | None = None,
    clock: Any = None,
    fit: bool | None = None,
    opacity: Any = None,
    visible: Any = None,
) -> dict[str, Any]:
    """A points layer (rule `points`), which displays the stored samples of its members as markers.

    With ``reveal="grow"``, a sample is displayed once the reading passes it, so that points appear one after another. ``before`` and
    ``after`` hide a member outside its range of clock values, as on a trajectories layer, and ``clock`` is a :func:`layer_clock`.
    """
    layer: dict[str, Any] = {"kind": "points", "sets": sets, "members": members}
    for key, value in (
        ("marker", marker),
        ("reveal", reveal),
        ("before", before),
        ("after", after),
        ("clock", clock),
        ("fit", fit),
        ("opacity", opacity),
        ("visible", visible),
    ):
        if value is not None:
            layer[key] = value
    return _check_layer(layer)


def nyquist(k: float) -> dict[str, float]:
    """A morph coordinate evaluating to ``k * pi / T`` in terms of the active sampling period."""
    return {"nyquist": _finite(k, "morph: Nyquist multiple")}


def morph_line(
    start: Sequence[Any],
    end: Sequence[Any],
    *,
    samples: int | None = None,
    color: str | None = None,
    width: float | None = None,
    opacity: Any = None,
    reveal: Any = None,
    dash: Sequence[float] | None = None,
    visible: Any = None,
) -> dict[str, Any]:
    """A line item deformed by a :func:`morph` layer."""
    item: dict[str, Any] = {"kind": "line", "from": list(start), "to": list(end)}
    for key, value in (
        ("samples", samples),
        ("color", color),
        ("width", width),
        ("opacity", opacity),
        ("reveal", reveal),
        ("dash", None if dash is None else list(dash)),
        ("visible", visible),
    ):
        if value is not None:
            item[key] = value
    return item


def morph_region(
    u: Sequence[Any],
    v: Sequence[Any],
    *,
    samples: Sequence[int] | None = None,
    color: str | None = None,
    opacity: Any = None,
    reveal: Any = None,
    reveal_origin: Sequence[Any] | None = None,
    visible: Any = None,
) -> dict[str, Any]:
    """A rectangular region item deformed by a :func:`morph` layer."""
    item: dict[str, Any] = {"kind": "region", "u": list(u), "v": list(v)}
    for key, value in (
        ("samples", None if samples is None else list(samples)),
        ("color", color),
        ("opacity", opacity),
        ("reveal", reveal),
        ("reveal_origin", None if reveal_origin is None else list(reveal_origin)),
        ("visible", visible),
    ):
        if value is not None:
            item[key] = value
    return item


def morph(
    *,
    alpha: Any,
    items: Sequence[Mapping[str, Any]],
    period: Any = None,
    terms: int | None = None,
    map: str = "conformal_exp",
    opacity: Any = None,
    visible: Any = None,
) -> dict[str, Any]:
    """A morph layer deforming declared lines and regions under a homotopy.

    The map ``"conformal_exp"`` takes the sampling ``period``, and the map ``"zeta"`` takes the number of ``terms`` of the sum that
    approximates the Riemann zeta function.
    """
    layer: dict[str, Any] = {"kind": "morph", "map": map, "alpha": alpha, "items": list(items)}
    for key, value in (("period", period), ("terms", terms), ("opacity", opacity), ("visible", visible)):
        if value is not None:
            layer[key] = value
    return _check_layer(layer)


def surface(
    source: Mapping[str, Any],
    *,
    scale: Any = None,
    clamp: Mapping[str, float] | None = None,
    height_scale: float | None = None,
    colormap: str | Sequence[str] | None = None,
    color_range: Sequence[float] | None = None,
    grooves: Mapping[str, Any] | None = None,
    roc: Mapping[str, Any] | None = None,
    slices: Mapping[str, Any] | None = None,
    markers: Mapping[str, Any] | None = None,
    grow: Any = None,
    opacity: Any = None,
    visible: Any = None,
) -> dict[str, Any]:
    """A surface layer, which displays a three-dimensional height field over a two-dimensional domain."""
    layer: dict[str, Any] = {"kind": "surface", "source": dict(source)}
    for key, value in (
        ("scale", scale),
        ("clamp", clamp),
        ("height_scale", height_scale),
        ("colormap", colormap),
        ("color_range", None if color_range is None else list(color_range)),
        ("grooves", grooves),
        ("roc", roc),
        ("slices", slices),
        ("markers", markers),
        ("grow", grow),
        ("opacity", opacity),
        ("visible", visible),
    ):
        if value is not None:
            layer[key] = value
    return _check_layer(layer)


def stars(array: str, *, frame: Any, opacity: Any = None, visible: Any = None) -> dict[str, Any]:
    """A stars layer, which displays stars at infinite distance behind the other layers of a 3d camera.

    ``array`` is the name given to :meth:`Scene.array` for an array of shape ``(n, 5)``.
    Each row contains a direction in ``frame``, the visual magnitude V, and the color index B-V of one star.
    Only the rotation from ``frame`` to the display frame turns the stars.
    """
    layer: dict[str, Any] = {"kind": "stars", "array": array, "frame": _id(frame)}
    for key, value in (("opacity", opacity), ("visible", visible)):
        if value is not None:
            layer[key] = value
    return _check_layer(layer)


def bright_stars(axes: str = "equatorial") -> np.ndarray:
    """The 1630 stars of the Yale Bright Star Catalog with a visual magnitude V of at most 5.0, as a float32 array of shape ``(1630, 5)``.

    Each row contains the unit direction of one star, its V, and its color index B-V, in the rows that :func:`stars` takes.
    The directions are in the mean equator and equinox of J2000 for ``axes="equatorial"``.
    For ``axes="ecliptic"``, they are turned about x by the obliquity of J2000, 84381.448 arcseconds, into the axes of the ecliptic of
    J2000.
    """
    if axes not in ("equatorial", "ecliptic"):
        raise ValueError(f"axes is {axes!r}, not 'equatorial' or 'ecliptic'")
    rows = np.load(_STARS).astype(np.float64)
    if axes == "ecliptic":
        c, s = math.cos(_OBLIQUITY_J2000), math.sin(_OBLIQUITY_J2000)
        rows[:, 1], rows[:, 2] = c * rows[:, 1] + s * rows[:, 2], c * rows[:, 2] - s * rows[:, 1]
    return rows.astype(np.float32)


def _offers_camera_switch(panel: Mapping[str, Any]) -> bool:
    return panel.get("kind") != "parameters" and panel.get("camera_switch", True)


def _check_parameter_layer(layer: Any) -> dict[str, Any]:
    if not isinstance(layer, Mapping) or "sets" not in layer:
        raise SceneError(f"parameter-panel: a layer of a parameter panel is {layer!r}, not parameter_layer(sets)")
    if extra := set(layer) - {"sets", "input", "color", "line", "marker", "colorbar"}:
        raise SceneError(f"parameter-panel: a layer of a parameter panel has unknown keys {sorted(extra)}")
    out: dict[str, Any] = {"sets": _query(layer["sets"])}
    if "input" in layer:
        out["input"] = _input_ref(layer["input"], "parameter-panel: a parameter layer's input", "parameter")["input"]
    if "color" in layer:
        color = layer["color"]
        if isinstance(color, Mapping) and "parameter" not in color:
            raise SceneError(
                f"parameter-panel: a parameter layer's color is a #rrggbb color or a colormap over a parameter, not {dict(color)!r}"
            )
        out["color"] = _color_spec(color, "a parameter layer's color")
    if "line" in layer:
        out["line"] = _bool(layer["line"], "a parameter layer's line", "parameter-panel")
    if "marker" in layer:
        if layer["marker"] not in ({"shape": "ring"}, {"shape": "dot"}):
            raise SceneError(
                f'parameter-panel: a parameter layer\'s marker is {layer["marker"]!r}, not {{"shape": "ring"}} or {{"shape": "dot"}}'
            )
        out["marker"] = dict(layer["marker"])
    if "colorbar" in layer:
        out["colorbar"] = _bool(layer["colorbar"], "a parameter layer's colorbar", "parameter-panel")
        if out["colorbar"] and not isinstance(out.get("color"), Mapping):
            raise SceneError("parameter-panel: a parameter layer with a colorbar has a fixed color, not a colormap over a parameter")
    return out


def parameter_layer(
    sets: Any,
    *,
    input: Any = None,
    color: Any = None,
    line: bool | None = None,
    marker: Mapping[str, Any] | None = None,
    colorbar: bool | None = None,
) -> dict[str, Any]:
    """A layer of a parameter panel (rule `parameter-panel`), in which every member of the trajectory sets matched by ``sets`` is
    plotted as one point.

    ``input`` is a shared parameter input. The member that it selects is marked, and a click, a drag, or an arrow key on the panel sets
    it to the value of its parameter at the member that is picked. ``color`` is a ``#rrggbb`` color or a colormap over a parameter,
    e.g. ``{"colormap": "viridis", "parameter": "e"}``, and the foreground color of the theme by default. With ``line=False``, the
    members of a set are not joined by a line. With ``marker={"shape": "ring"}``, each member is marked with a ring in place of a
    small square. With ``marker={"shape": "dot"}``, the squares are smaller in the whole plot, and they are larger in a view that is
    zoomed in. With ``colorbar=True``, the colorbar of a layer with a colormap is shown beside the plot.
    """
    layer: dict[str, Any] = {"sets": sets}
    for key, value in (("input", input), ("color", color), ("line", line), ("marker", marker), ("colorbar", colorbar)):
        if value is not None:
            layer[key] = value
    return _check_parameter_layer(layer)


def split(dir: str, ratio: float, a: Any, b: Any, keyframes: Any = None) -> dict[str, Any]:
    """A layout split. A leaf is the id of a shown panel. ``keyframes`` are keyframes of the ratio, with values in [0, 1]
    (section 2.11)."""
    node: dict[str, Any] = {"kind": "split", "dir": dir, "ratio": ratio, "a": a, "b": b}
    if keyframes is not None:
        node["keyframes"] = keyframes
    return _node(node)


def inset(a: Any, b: str, *, at: Sequence[float], size: float, portrait: Mapping[str, Any] | None = None) -> dict[str, Any]:
    """A layout that places the shown panel ``b`` over the area of the layout ``a``, as an inset of a figure (rule `inset`).

    The panel is a square whose side is the fraction ``size`` of the shorter side of the area, with its center at the fractions ``at`` of
    the width and the height of the area. ``portrait`` is a dict of ``at`` and ``size`` that take the place of these values on an area
    higher than wide. The background of the panel is transparent, and its frame has the color of its :func:`inset_box`. The panel is not
    shown while its opacity is 0.
    """
    node: dict[str, Any] = {"kind": "inset", "a": a, "b": b, "at": at, "size": size}
    if portrait is not None:
        node["portrait"] = portrait
    return _node(node)


def _inset_place(value: Mapping[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if "at" in value:
        out["at"] = _pair(value["at"], "the place of an inset", "inset")
        if not all(0.0 <= x <= 1.0 for x in out["at"]):
            raise SceneError(f"inset: an inset is placed at {out['at']}, not at two fractions in [0, 1]")
    if "size" in value:
        out["size"] = _finite(value["size"], "inset: the size of an inset")
        if not 0.0 < out["size"] <= 1.0:
            raise SceneError(f"inset: the size of an inset is {out['size']}, not in (0, 1]")
    return out


def _node(value: Any) -> dict[str, Any]:
    if isinstance(value, str):
        return {"kind": "panel", "id": _check_id(value, "state: a panel id")}
    if isinstance(value, Mapping) and value.get("kind") == "panel" and set(value) == {"kind", "id"}:
        return _node(value["id"])
    inset_keys = {"kind", "a", "b", "at", "size"}
    if isinstance(value, Mapping) and value.get("kind") == "inset" and inset_keys <= set(value) <= inset_keys | {"portrait"}:
        over = _node(value["b"])
        if over["kind"] != "panel":
            raise SceneError(f"inset: an inset contains {value['b']!r}, not one panel")
        place = {"kind": "inset", "a": _node(value["a"]), "b": over, **_inset_place(value)}
        if "portrait" in value:
            if not isinstance(value["portrait"], Mapping) or set(value["portrait"]) - {"at", "size"}:
                raise SceneError(f"inset: the portrait of an inset is a dict of at and size, not {value['portrait']!r}")
            place["portrait"] = _inset_place(value["portrait"])
        return place
    split_keys = {"kind", "dir", "ratio", "a", "b"}
    if isinstance(value, Mapping) and value.get("kind") == "split" and split_keys <= set(value) <= split_keys | {"keyframes"}:
        ratio = _finite(value["ratio"], "state: a split ratio")
        if not 0.0 < ratio < 1.0:
            raise SceneError(f"state: a split ratio is {ratio}, not in (0, 1)")
        out: dict[str, Any] = {
            "kind": "split",
            "dir": _enum(value["dir"], ("row", "col"), "state: a split direction"),
            "ratio": ratio,
            "a": _node(value["a"]),
            "b": _node(value["b"]),
        }
        if "keyframes" in value:
            out["keyframes"] = _keyframe_list(value["keyframes"], "a split's ratio", low=0.0, high=1.0)
        return out
    raise SceneError(f"state: a layout node is a panel id, a split, or an inset, not {value!r}")


def _leaves(node: Mapping[str, Any]) -> list[str]:
    return [node["id"]] if node["kind"] == "panel" else _leaves(node["a"]) + _leaves(node["b"])


def _camera(value: Mapping[str, Any]) -> dict[str, Any]:
    if not isinstance(value, Mapping):
        raise SceneError(f"panel: a camera is a dict, not {value!r}")
    kind = _enum(value.get("kind"), ("2d", "3d"), "panel: a camera kind")
    out: dict[str, Any] = {"kind": kind}
    if kind == "2d":
        allowed = {"kind", "plane", "aspect", "keyframes"}
        if "plane" in value:
            out["plane"] = _enum(value["plane"], ("xy", "xz", "yz"), "panel: a camera plane")
        if "aspect" in value:
            out["aspect"] = _enum(value["aspect"], ("equal", "free"), "panel: a camera aspect")
        if "keyframes" in value:
            out["keyframes"] = _camera_keyframes(value["keyframes"], out.get("aspect", "equal"))
    else:
        allowed = {"kind", "projection", "up", "stretch", "auto_rotate", "keyframes", "wide"}
        if "keyframes" in value:
            if "auto_rotate" in value:
                raise SceneError("camera-keyframes-3d: a 3d camera has both keyframes and auto_rotate")
            out["keyframes"] = _camera_keyframes_3d(value["keyframes"])
        if "projection" in value:
            out["projection"] = _enum(value["projection"], ("orthographic", "perspective"), "panel: a camera projection")
        if "up" in value:
            out["up"] = _enum(value["up"], ("x", "y", "z"), "panel: a camera up axis")
        if "stretch" in value:
            k = value["stretch"]
            if isinstance(k, (str, Mapping)) or not isinstance(k, Sequence) or len(k) != 3:
                raise SceneError(f"panel: a camera stretch is three factors along x, y, and z, not {k!r}")
            out["stretch"] = [_finite(x, "panel: a camera stretch factor") for x in k]
            if any(x <= 0 for x in out["stretch"]):
                raise SceneError(f"panel: a camera stretch is {out['stretch']}, not three positive factors")
        if "auto_rotate" in value:
            out["auto_rotate"] = _finite(value["auto_rotate"], "panel: a camera auto_rotate")
        if "wide" in value:
            wide = value["wide"]
            if not isinstance(wide, Mapping) or set(wide) != {"input", "width"}:
                raise SceneError(f"camera-wide: the wide of a 3d camera is a dict of input and width, not {wide!r}")
            if "keyframes" not in value:
                raise SceneError("camera-wide: a 3d camera has a wide without keyframes")
            out["wide"] = {
                "input": _input_ref(wide["input"], "camera-wide: the toggle of a wide camera")["input"],
                "width": _positive(wide["width"], "the width of a wide camera", "camera-wide"),
            }
    if extra := set(value) - allowed:
        raise SceneError(f"panel: a {kind} camera has unknown keys {sorted(extra)}")
    return out


def follow(layer: int, member: int) -> dict[str, int]:
    """A target of a camera keyframe: the point at the reading of trajectory ``member`` of the trajectories layer at index ``layer`` of the
    panel
    (rule `camera-keyframes`)."""
    i = _integer(layer, "camera-keyframes: the layer of a camera target")
    k = _integer(member, "camera-keyframes: the member of a camera target")
    if i < 0 or k < 0:
        raise SceneError(f"camera-keyframes: a camera target is layer {i}, member {k}, not two nonnegative indices")
    return {"layer": i, "member": k}


def camera_keyframe(
    at: float,
    *,
    width: float,
    center: Sequence[float] | None = None,
    follow: Any = None,
    offset: Sequence[float] | None = None,
    height: float | None = None,
    ease: str = "smooth",
) -> dict[str, Any]:
    """A camera keyframe of a 2d camera (rule `camera-keyframes`): at time ``at`` of the timeline, the panel shows a window ``width``
    units wide (and ``height`` units tall under a free aspect), centered on ``center`` or on the mean of the points of ``follow`` plus
    ``offset``.

    ``follow`` is a :func:`follow` target or a list of them, and ``ease`` says how the camera travels to this keyframe from the
    keyframe before. A keyframe with both ``center`` and ``follow`` takes ``center`` while none of its targets resolves.
    """
    key: dict[str, Any] = {"at": at, "width": width, "ease": ease}
    if center is not None:
        key["center"] = list(center)
    if follow is not None:
        key["follow"] = [follow] if isinstance(follow, Mapping) else list(follow)
    if offset is not None:
        key["offset"] = list(offset)
    if height is not None:
        key["height"] = height
    return _camera_keyframe(key)


def _camera_keyframe(value: Any) -> dict[str, Any]:
    if not isinstance(value, Mapping) or "at" not in value or "width" not in value:
        raise SceneError(f"camera-keyframes: a camera keyframe is a dict with at and width, not {value!r}")
    if extra := set(value) - {"at", "width", "height", "center", "follow", "offset", "ease"}:
        raise SceneError(f"camera-keyframes: a camera keyframe has unknown keys {sorted(extra)}")
    out: dict[str, Any] = {
        "at": _finite(value["at"], "camera-keyframes: the time of a camera keyframe"),
        "width": _positive(value["width"], "the width of a camera keyframe", "camera-keyframes"),
    }
    if "height" in value:
        out["height"] = _positive(value["height"], "the height of a camera keyframe", "camera-keyframes")
    if "center" in value:
        out["center"] = _pair(value["center"], "the center of a camera keyframe", "camera-keyframes")
    if "follow" in value:
        targets = value["follow"]
        if isinstance(targets, (str, bytes, Mapping)) or not isinstance(targets, Sequence) or len(targets) == 0:
            raise SceneError(f"camera-keyframes: the follow of a camera keyframe is a nonempty list of targets, not {targets!r}")
        chosen = []
        for t in targets:
            if not isinstance(t, Mapping) or set(t) != {"layer", "member"}:
                raise SceneError(f"camera-keyframes: a camera target is a dict of layer and member, not {t!r}")
            chosen.append(follow(t["layer"], t["member"]))
        out["follow"] = chosen
    if "center" not in out and "follow" not in out:
        raise SceneError("camera-keyframes: a camera keyframe has neither a center nor a follow")
    if "offset" in value:
        out["offset"] = _pair(value["offset"], "the offset of a camera keyframe", "camera-keyframes")
    if "ease" in value:
        out["ease"] = _enum(value["ease"], EASES, "ease: the ease of a camera keyframe")
    return out


def camera_keyframe_3d(
    at: float,
    *,
    width: float,
    azimuth: float,
    elevation: float,
    center: Sequence[float] | None = None,
    follow: Any = None,
    height: float | None = None,
    stretch: float | None = None,
    portrait: Mapping[str, Any] | None = None,
    ease: str = "smooth",
) -> dict[str, Any]:
    """A camera keyframe of a 3d camera (rule `camera-keyframes-3d`): at time ``at`` of the timeline, the camera looks at the point
    ``center`` of the display frame from ``azimuth`` degrees about its up axis and ``elevation`` degrees above the plane normal to it,
    and the panel shows ``width`` units across at the center.

    At an elevation of 90 the camera looks down its up axis, and the azimuth turns the picture. ``ease`` says how the camera
    travels to this keyframe from the keyframe before.

    ``follow`` is a target that the camera looks at at every time: ``{"body": id}``, or the :func:`follow` target of a trajectory. The
    ``center`` is then an offset from the target. Between two keyframes of which one follows a target, the center moves in proportion to
    the width, so that both targets stay in the picture. The view is at least ``height`` units high, ``stretch`` multiplies the stretch
    along the up axis, so that the content is flat at 0, and ``portrait`` is a dict of ``center``, ``width``, ``height``, ``azimuth``, and
    ``elevation`` that take the place of these values on a panel higher than wide.
    """
    key: dict[str, Any] = {"at": at, "width": width, "azimuth": azimuth, "elevation": elevation, "ease": ease}
    for name, value in (("center", center), ("follow", follow), ("height", height), ("stretch", stretch), ("portrait", portrait)):
        if value is not None:
            key[name] = value
    return _camera_keyframe_3d(key)


def _view_3d(value: Mapping[str, Any], what: str) -> dict[str, Any]:
    out: dict[str, Any] = {}
    if "center" in value:
        center = value["center"]
        if isinstance(center, (str, bytes, Mapping)) or not isinstance(center, (Sequence, np.ndarray)) or len(center) != 3:
            raise SceneError(f"camera-keyframes-3d: the center of {what} is three coordinates, not {center!r}")
        out["center"] = [_finite(x, f"camera-keyframes-3d: a coordinate of the center of {what}") for x in center]
    for name in ("width", "height"):
        if name in value:
            out[name] = _positive(value[name], f"the {name} of {what}", "camera-keyframes-3d")
    for name in ("azimuth", "elevation"):
        if name in value:
            out[name] = _finite(value[name], f"camera-keyframes-3d: the {name} of {what}")
    if abs(out.get("elevation", 0.0)) > 90.0:
        raise SceneError(f"camera-keyframes-3d: the elevation of {what} is {out['elevation']}, not in [-90, 90]")
    return out


def _camera_keyframe_3d(value: Any) -> dict[str, Any]:
    required = {"at", "width", "azimuth", "elevation"}
    view = {"center", "width", "height", "azimuth", "elevation"}
    if not isinstance(value, Mapping) or not required <= set(value):
        raise SceneError(f"camera-keyframes-3d: a camera keyframe of a 3d camera is a dict with {sorted(required)}, not {value!r}")
    if extra := set(value) - required - view - {"follow", "stretch", "portrait", "ease"}:
        raise SceneError(f"camera-keyframes-3d: a camera keyframe of a 3d camera has unknown keys {sorted(extra)}")
    if "center" not in value and "follow" not in value:
        raise SceneError("camera-keyframes-3d: a camera keyframe of a 3d camera has neither a center nor a follow")
    out: dict[str, Any] = {
        "at": _finite(value["at"], "camera-keyframes-3d: the time of a camera keyframe"),
        **_view_3d(value, "a camera keyframe"),
    }
    if "follow" in value:
        t = value["follow"]
        if isinstance(t, Mapping) and set(t) == {"body"}:
            out["follow"] = {"body": _check_id(_id(t["body"]), "camera-keyframes-3d: the body of a camera target")}
        elif isinstance(t, Mapping) and set(t) == {"layer", "member"}:
            out["follow"] = follow(t["layer"], t["member"])
        else:
            raise SceneError(f"camera-keyframes-3d: a camera target is a dict of body, or of layer and member, not {t!r}")
    if "stretch" in value:
        out["stretch"] = _finite(value["stretch"], "camera-keyframes-3d: the stretch of a camera keyframe")
        if out["stretch"] < 0.0:
            raise SceneError(f"camera-keyframes-3d: the stretch of a camera keyframe is {out['stretch']}, not a nonnegative factor")
    if "portrait" in value:
        portrait = value["portrait"]
        if not isinstance(portrait, Mapping) or set(portrait) - view:
            raise SceneError(
                f"camera-keyframes-3d: the portrait of a camera keyframe is a dict with keys of {sorted(view)}, not {portrait!r}"
            )
        out["portrait"] = _view_3d(portrait, "the portrait of a camera keyframe")
    if "ease" in value:
        out["ease"] = _enum(value["ease"], EASES, "ease: the ease of a camera keyframe")
    return out


def _camera_keyframes_3d(value: Any) -> list[dict[str, Any]]:
    if isinstance(value, (str, bytes, Mapping)) or not isinstance(value, Sequence) or len(value) == 0:
        raise SceneError(f"camera-keyframes-3d: the keyframes of a 3d camera are a nonempty list of camera keyframes, not {value!r}")
    keys = [_camera_keyframe_3d(k) for k in value]
    for a, b in itertools.pairwise(keys):
        if b["at"] < a["at"]:
            raise SceneError(f"camera-keyframes-3d: the times of the camera keyframes decrease from {a['at']} to {b['at']}")
    return keys


def _camera_targets(panel: Mapping[str, Any]) -> tuple[str, list[Mapping[str, Any]]]:
    camera = panel.get("camera") or {}
    follows = [key.get("follow", []) for key in camera.get("keyframes", [])]
    targets = [t for f in follows for t in ([f] if isinstance(f, Mapping) else f)]
    return "camera-keyframes-3d" if camera.get("kind") == "3d" else "camera-keyframes", targets


def _camera_keyframes(value: Any, aspect: str) -> list[dict[str, Any]]:
    if isinstance(value, (str, bytes, Mapping)) or not isinstance(value, Sequence) or len(value) == 0:
        raise SceneError(f"camera-keyframes: the keyframes of a camera are a nonempty list of camera keyframes, not {value!r}")
    keys = [_camera_keyframe(k) for k in value]
    for a, b in itertools.pairwise(keys):
        if b["at"] < a["at"]:
            raise SceneError(f"camera-keyframes: the times of the camera keyframes decrease from {a['at']} to {b['at']}")
    heights = [("height" in k) for k in keys]
    if any(heights) and not all(heights):
        raise SceneError("camera-keyframes: some keyframes of a camera give a height and others do not")
    if any(heights) and aspect != "free":
        raise SceneError('camera-keyframes: a camera keyframe gives a height, which only a camera with "aspect": "free" takes')
    return keys


def _entry(value: Any) -> dict[str, Any]:
    if not isinstance(value, Mapping) or "label" not in value:
        raise SceneError(f"timeline: a legend entry is a dict with a label, not {value!r}")
    if extra := set(value) - {"label", "line", "marker", "colors", "colormap", "toggle"}:
        raise SceneError(f"timeline: a legend entry has unknown keys {sorted(extra)}")
    out: dict[str, Any] = {"label": _static_text(value["label"], "timeline: the label of a legend entry")}
    if "line" in value:
        line = value["line"]
        if not isinstance(line, Mapping) or set(line) - {"color", "width", "dash", "opacity"}:
            raise SceneError(f"timeline: the line of a legend entry is a dict of color, width, dash, and opacity, not {line!r}")
        spec: dict[str, Any] = {}
        if "color" in line:
            spec["color"] = _color(line["color"], "the color of a legend line")
        if "width" in line:
            spec["width"] = _positive(line["width"], "the width of a legend line")
        if "dash" in line:
            spec["dash"] = _pair(line["dash"], "the dash of a legend line")
            if min(spec["dash"]) <= 0.0:
                raise SceneError(f"timeline: the dash of a legend line is {spec['dash']}, not two positive lengths")
        if "opacity" in line:
            spec["opacity"] = _unit_interval(line["opacity"], "the opacity of a legend line")
        out["line"] = spec
    if "marker" in value:
        out["marker"] = _marker(value["marker"], "the marker of a legend entry")
    if "colors" in value:
        colors = value["colors"]
        if isinstance(colors, (str, bytes, Mapping)) or not isinstance(colors, Sequence) or len(colors) == 0:
            raise SceneError(f"timeline: the colors of a legend entry are a nonempty list of colors, not {colors!r}")
        out["colors"] = [_color(c, "a color of a legend entry") for c in colors]
    if "colormap" in value:
        out["colormap"] = _named_colormap(value["colormap"], "the colormap of a legend entry", "timeline")
    if "toggle" in value:
        toggle = value["toggle"]
        out["toggle"] = _input_ref(toggle, "legend: the toggle of a legend entry", "toggle")["input"]
    return out


def entry(
    label: Any,
    *,
    line: Mapping[str, Any] | None = None,
    marker: Mapping[str, Any] | None = None,
    colors: Sequence[str] | None = None,
    colormap: str | Sequence[str] | None = None,
    toggle: Any = None,
) -> dict[str, Any]:
    """A legend entry: ``label`` with a ``line`` (``{"color", "width", "dash", "opacity"}``), a :func:`marker`, ``colors``, a list of
    colors displayed as short lines side by side, or ``colormap``, a colormap displayed as a bar, given by its name or as at least two
    colors. With ``toggle``, a shared input of kind toggle, the entry is the hide/show button of the toggle, and it is shown as hidden
    while the toggle is false."""
    spec: dict[str, Any] = {"label": label}
    entries = (
        ("line", line),
        ("marker", marker),
        ("colors", None if colors is None else list(colors)),
        ("colormap", colormap),
        ("toggle", toggle),
    )
    for key, value in entries:
        if value is not None:
            spec[key] = value
    return _entry(spec)


def _check_points2d_list(value: Any, what: str, min_p: int, max_p: int | None) -> list[list[float]]:
    if isinstance(value, np.ndarray):
        value = value.tolist()
    if isinstance(value, (str, bytes, Mapping)) or not isinstance(value, Sequence):
        raise SceneError(f"points-2d: {what} must be a list of [x, y] pairs, not {value!r}")
    out: list[list[float]] = []
    for pt in (p.tolist() if isinstance(p, np.ndarray) else p for p in value):
        if isinstance(pt, (str, bytes, Mapping)) or not isinstance(pt, Sequence) or len(pt) != 2:
            raise SceneError(f"points-2d: coordinate {pt!r} in {what} is not a pair")
        out.append([_finite(pt[0], what), _finite(pt[1], what)])
    if len(out) < min_p or (max_p is not None and len(out) > max_p):
        raise SceneError(f"points-2d: {what} length {len(out)} lies outside [{min_p}, {max_p}]")
    return out


class TrajectorySet:
    """A collection of trajectories that share a frame. Each :meth:`add` gives one trajectory."""

    def __init__(
        self,
        scene: Scene,
        sid: str,
        frame: str,
        tags: Mapping[str, str],
        attrs: Mapping[str, float],
        periodic: bool,
        dtype: str,
        label: str | None,
        channel_dtypes: Mapping[str, str],
        interpolation: str = "linear",
        uniform_channels: Mapping[str, tuple[float, float]] | None = None,
    ) -> None:
        self.scene, self.id, self.frame = scene, sid, frame
        self.tags = {_text(k, "a tag name"): _text(v, f"tag {k!r} of trajectory set {sid!r}") for k, v in tags.items()}
        self.attrs = {_text(k, "an attribute name"): _finite(v, f"attribute {k!r} of trajectory set {sid!r}") for k, v in attrs.items()}
        if not isinstance(periodic, bool):
            raise SceneError(f"periodic: trajectory set {sid!r} has periodic {periodic!r}, not a boolean")
        self.periodic, self.dtype, self.label = periodic, dtype, label
        self.channel_dtypes = dict(channel_dtypes)
        self.interpolation = _enum(interpolation, ("linear", "lagrange-8"), f"lagrange-8: the interpolation of trajectory set {sid!r}")
        self.uniform: dict[str, tuple[float, float]] = {}
        for name, pair in (uniform_channels or {}).items():
            if _text(name, "a channel name") == INDEX:
                raise SceneError(f"identifier: the channel name {INDEX} is reserved")
            if name in self.channel_dtypes:
                raise SceneError(
                    f"uniform-channel: channel {name!r} of trajectory set {sid!r} is uniform, hence it is not stored in a dtype"
                )
            start, step = (_finite(v, f"uniform-channel: channel {name!r} of trajectory set {sid!r}") for v in pair)
            if step == 0:
                raise SceneError(f"uniform-channel: channel {name!r} of trajectory set {sid!r} has a step of zero")
            self.uniform[name] = (start, step)
        self.positions: list[np.ndarray] = []
        self.channels: list[dict[str, np.ndarray]] = []
        self.parameters: list[dict[str, float]] = []
        self.labels: list[str] = []
        self.channel_info: dict[str, dict[str, str]] = {}
        self.parameter_info: dict[str, dict[str, str]] = {}
        self.kept: list[np.ndarray] | None = None

    @property
    def trajectories(self) -> int:
        """The number of trajectories added so far."""
        return len(self.positions)

    def add(
        self,
        positions: Any,
        *,
        channels: Mapping[str, Any] | None = None,
        parameters: Mapping[str, float] | None = None,
        label: str | None = None,
    ) -> int:
        """Adds one trajectory, copying its arrays, and returns its index. Every trajectory must give the same channel and parameter
        names. The ``label``, e.g. the name of a moon, is shown beside the head of the trajectory after a click or a tap on the head.
        Either every trajectory of the set has a label or none has."""
        if self.kept is not None:
            raise SceneError(f"trajectory-set: trajectory set {self.id!r} is already thinned")
        p = np.array(positions, dtype=np.float64, copy=True)
        if p.ndim != 2 or p.shape[1] not in (2, 3):
            raise SceneError(f"trajectory-set: trajectory set {self.id!r}: positions have shape {p.shape}, not (m, 2) or (m, 3)")
        if len(p) < 2:
            raise SceneError(
                f"two-samples: trajectory set {self.id!r}: the sample count of the added trajectory is {len(p)}, fewer than two"
            )
        if not np.all(np.isfinite(p)):
            raise SceneError(f"trajectory-set: trajectory set {self.id!r}: positions are not all finite")
        if self.positions and p.shape[1] != self.positions[0].shape[1]:
            raise SceneError(f"trajectory-set: trajectory set {self.id!r} mixes 2D and 3D positions")
        chans = {}
        for k, v in (channels or {}).items():
            if _text(k, "a channel name") == INDEX:
                raise SceneError(f"identifier: the channel name {INDEX} is reserved")
            c = np.array(v, dtype=np.float64, copy=True)
            if c.shape != (len(p),):
                raise SceneError(f"trajectory-set: trajectory set {self.id!r}: channel {k!r} has shape {c.shape}, not ({len(p)},)")
            if not np.all(np.isfinite(c)):
                raise SceneError(f"trajectory-set: trajectory set {self.id!r}: channel {k!r} is not all finite")
            if k in self.uniform:
                raise SceneError(f"uniform-channel: channel {k!r} of trajectory set {self.id!r} is uniform, and it is given an array")
            chans[k] = c
        for k, (start, step) in self.uniform.items():
            chans[k] = start + np.arange(len(p), dtype=np.float64) * step
        if not self.positions and (missing := sorted(set(self.channel_dtypes) - set(chans))):
            raise SceneError(
                f"array-dtype: channel_dtypes of trajectory set {self.id!r} names channels {missing}, which the trajectory set lacks"
            )
        params = {
            _text(k, "a parameter name"): _finite(v, f"trajectory-set: parameter {k!r} of trajectory set {self.id!r}")
            for k, v in (parameters or {}).items()
        }
        if INDEX in params:
            raise SceneError(f"identifier: the parameter name {INDEX} is built in, hence trajectory set {self.id!r} cannot declare it")
        if self.positions and (set(chans) != set(self.channels[0]) or set(params) != set(self.parameters[0])):
            raise SceneError(
                f"trajectory-set: trajectory set {self.id!r}: the added trajectory gives other channel or parameter names than the first"
            )
        if self.positions and (label is None) == bool(self.labels):
            raise SceneError(f"trajectory-set: trajectory set {self.id!r}: only some of the added trajectories have a label")
        if label is not None:
            self.labels.append(_text(label, f"trajectory-set: trajectory set {self.id!r}: a label"))
        self.positions.append(p)
        self.channels.append(chans)
        self.parameters.append(params)
        return len(self.positions) - 1

    def describe(self, name: str, *, interp: str | None = None, unit: str | None = None, label: str | None = None) -> None:
        """Sets the ``interp`` and ``unit`` of a channel, or the ``label`` and ``unit`` of a parameter, after the first :meth:`add`."""
        if not self.positions:
            raise SceneError(
                f"trajectory-set: trajectory set {self.id!r} does not have a trajectory yet, hence {name!r} cannot be described"
            )
        is_channel, is_parameter = name in self.channels[0], name in self.parameters[0]
        if is_channel and is_parameter:
            raise SceneError(
                f"trajectory-set: {name!r} is both a channel and a parameter of trajectory set {self.id!r}. Describe it under one name"
            )
        if not (is_channel or is_parameter):
            raise SceneError(f"trajectory-set: trajectory set {self.id!r} lacks a channel or a parameter named {name!r}")
        info = self.channel_info if is_channel else self.parameter_info
        entry = info.setdefault(name, {})
        if interp is not None:
            if is_parameter:
                raise SceneError(
                    f"trajectory-set: an interp is given for parameter {name!r} of trajectory set {self.id!r}, and only a channel takes one"
                )
            entry["interp"] = _enum(interp, ("linear", "hold"), f"trajectory-set: the interp of channel {name!r}")
        if label is not None:
            if is_channel:
                raise SceneError(
                    f"trajectory-set: a label is given for channel {name!r} of trajectory set {self.id!r}, and only a parameter takes one"
                )
            entry["label"] = _text(label, "a label")
        if unit is not None:
            entry["unit"] = _text(unit, "a unit")

    def _context(self, i: int) -> Context:
        chans = dict(self.channels[i])
        m = len(self.positions[i])
        chans[INDEX] = np.arange(m, dtype=np.float64)
        return Context(self.attrs, chans.get, m)

    def thin(
        self,
        n: int | None = None,
        *,
        tolerance: float | None = None,
        keep: Sequence[Sequence[int]] | Callable[[int], Sequence[int]] | None = None,
        frames: Sequence[Any] | None = None,
    ) -> list[np.ndarray]:
        """Selects a subset of the stored samples of each trajectory, and does not create new samples. Returns a copy of the kept indices.

        In count mode, ``n`` samples are kept per trajectory at equal steps of blended arclength. The arclength is measured
        in every frame of ``frames`` (by default the trajectory set's frame), relative to the trajectory set's extent in the same frame.
        In tolerance mode, the samples are chosen by the Douglas-Peucker algorithm, relative to the same extent. Both
        endpoints and every index in ``keep`` are always kept, even when they number more than ``n``.
        """
        if not self.positions:
            raise SceneError(f"trajectory-set: trajectory set {self.id!r} does not have a trajectory to thin")
        if self.kept is not None:
            raise SceneError(f"trajectory-set: trajectory set {self.id!r} is already thinned")
        if self.uniform:
            raise SceneError(f"uniform-channel: trajectory set {self.id!r} has uniform channels, which thinning would break")
        frame_ids = [_check_id(_id(f), "a frame id") for f in (frames or [self.frame])]
        for fid in frame_ids:
            if fid not in self.scene._frames:
                raise SceneError(f"frame: thin measures in {fid!r}, which is not a declared frame")
        if keep is not None and not callable(keep) and len(keep) != len(self.positions):
            raise SceneError(
                f"trajectory-set: keep has {len(keep)} entries for the {len(self.positions)} trajectories of trajectory set {self.id!r}"
            )
        try:
            tree = self.scene._tree()
            in_frames = []
            for fid in frame_ids:
                per_trajectory = []
                for i, p in enumerate(self.positions):
                    p3 = np.hstack([p, np.zeros((len(p), 1))]) if p.shape[1] == 2 else p
                    per_trajectory.append(tree.transform(p3, self.frame, fid, self._context(i)))
                in_frames.append(per_trajectory)
            kept = select(in_frames, n=n, tolerance=tolerance, keep=keep)
        except (ValueError, TypeError) as exc:
            raise SceneError(f"trajectory-set: trajectory set {self.id!r} cannot be thinned: {exc}") from None
        self.kept = [np.array(k, dtype=np.int64) for k in kept]
        for k in self.kept:
            k.flags.writeable = False
        return [k.copy() for k in self.kept]

    def _stored(self) -> tuple[list[np.ndarray], list[dict[str, np.ndarray]]]:
        if self.kept is None:
            return self.positions, self.channels
        return (
            [p[k] for p, k in zip(self.positions, self.kept, strict=True)],
            [{n: v[k] for n, v in c.items()} for c, k in zip(self.channels, self.kept, strict=True)],
        )


class Scene:
    r"""A TyCHO scene under construction.

    The title, the labels, and the texts of a scene can contain symbols between dollar signs, as in matplotlib, e.g.
    ``label=r"Velocity, $\dot{x}_0$"``. The supported commands are listed in the definition ``label`` of the scene reference. A dollar sign
    itself is written as ``\$``.

    With ``light``, a body or its id, the spheres of the bodies with a ``radius`` are lit from the position of this body under a 3d
    camera, e.g. from the Sun, so that a planet has a day side and a night side. The sphere of this body is displayed bright over its whole
    disc with a glow around it. The spheres under a 2d camera and all spheres without ``light`` are displayed unlit. The body is declared
    with :meth:`body` before the scene is written, and it cannot be hidden by ``before`` or ``after``.
    """

    def __init__(self, title: str | None = None, theme: Mapping[str, Any] | None = None, light: str | Body | None = None) -> None:
        self.title = _text(title, "a title") if title is not None else None
        self.theme: dict[str, Any] | None = None
        if theme is not None:
            if extra := set(theme) - {"background", "foreground", "grid", "font", "gutter", "light"}:
                raise SceneError(f"scene: a theme has unknown keys {sorted(extra)}")
            swaps = theme.get("light", {})
            if not isinstance(swaps, Mapping):
                raise SceneError(f"scene: the light colors of a theme are {swaps!r}, not a dict from color to color")
            self.theme = {
                k: (_text(v, "the theme font") if k == "font" else _color(v, f"theme {k}")) for k, v in theme.items() if k != "light"
            }
            if swaps:
                self.theme["light"] = {_color(k, "a theme color"): _color(v, "a light theme color") for k, v in swaps.items()}
        self.light = None if light is None else _check_id(_id(light), "the light")
        self._frames: dict[str, dict[str, Any]] = {}
        self._bodies: dict[str, dict[str, Any]] = {}
        self._sets: dict[str, TrajectorySet] = {}
        self._inputs: dict[str, dict[str, Any]] = {}
        self._clock: dict[str, Any] | None = None
        self._panels: dict[str, dict[str, Any]] = {}
        self._controls: list[dict[str, Any]] = []
        self._readouts: list[dict[str, Any]] = []
        self._shown: dict[str, dict[str, Any]] = {}
        self._layout: dict[str, Any] | None = None
        self._steps: list[dict[str, Any]] = []
        self._overlays: list[dict[str, Any]] = []
        self._images: dict[str, bytes] = {}
        self._arrays: dict[str, tuple[np.ndarray, str]] = {}

    def array(self, name: str, values: Any, *, dtype: str = "float32") -> str:
        """Stores a two-dimensional array in ``data.tyd`` for a surface grid source or a stars layer, and returns its name."""
        name = _text(name, "an array name")
        if dtype not in ("float32", "float64"):
            raise SceneError(f"array-dtype: array {name!r} dtype must be float32 or float64, not {dtype!r}")
        arr = np.asarray(values, dtype=np.float64)
        with np.errstate(over="ignore"):
            stored = arr.astype(dtype)
        if not np.all(np.isfinite(stored)):
            raise SceneError(f"finite-number: array {name!r} has non-finite values as {dtype}")
        self._arrays[name] = (stored, dtype)
        return name

    def _check_stars(self, layer: Mapping[str, Any], where: str) -> list[str]:
        out = []
        if layer["frame"] not in self._frames:
            out.append(f"stars: a stars layer of {where} is in frame {layer['frame']!r}, which is not declared")
        if layer["array"] not in self._arrays:
            return [*out, f"stars: a stars layer of {where} names array {layer['array']!r}, which was not added to the scene"]
        rows = self._arrays[layer["array"]][0]
        if rows.ndim != 2 or rows.shape[0] < 1 or rows.shape[1] != 5:
            return [*out, f"stars: a stars layer of {where} names array {layer['array']!r} of shape {rows.shape}, not (n, 5)"]
        if (zero := np.flatnonzero(np.all(rows[:, :3] == 0.0, axis=1))).size:
            out.append(f"stars: row {zero[0]} of array {layer['array']!r} has a direction of length zero")
        return out

    def _check_rational_defaults(self, src: Mapping[str, Any], where: str) -> list[str]:

        def default(ref: Mapping[str, Any]) -> list[Any] | None:
            spec = self._inputs.get(ref["input"])
            return spec["default"] if spec is not None and spec["kind"] == "points_2d" else None

        poles = default(src["poles"])
        zeros = default(src["zeros"]) if "zeros" in src else []
        if poles is None or zeros is None:
            return []
        out: list[str] = []
        if not 1 <= len(poles) <= 6:
            out.append(f"surface: the poles of {where} default to {len(poles)} points, outside [1, 6]")
        if len(zeros) > 5:
            out.append(f"surface: the zeros of {where} default to {len(zeros)} points, outside [0, 5]")
        if len(zeros) > len(poles):
            out.append(f"surface: {where} defaults to {len(zeros)} zeros and {len(poles)} poles, which is improper")
        return out

    def _new(self, table: Mapping[str, Any], value: str, what: str) -> str:
        _check_id(value, what)
        if value in table:
            raise SceneError(f"identifier: {what} {value!r} is declared twice")
        return value

    def frame(
        self,
        id: str,
        *,
        label: str | None = None,
        axes: Sequence[Any] | None = None,
        unit: str | None = None,
        parent: Any = None,
        origin: Any = None,
        rotation: Rotation | None = None,
        scale: Any = None,
        pair: Pair | None = None,
    ) -> Frame:
        """Declares a frame, defined against ``parent`` by ``origin``, ``rotation``, and ``scale`` (rule `transform`), or by a
        :func:`pair` of bodies.

        ``axes`` gives up to three axis titles, each a string or a list of strings, :func:`sub` parts, and :func:`sup` parts, e.g.
        ``("Jacobi constant C", ["initial x", ty.sub("0")])``.
        """
        self._new(self._frames, id, "frame")
        out: dict[str, Any] = {}
        if label is not None:
            out["label"] = _text(label, "a frame label")
        if axes is not None:
            names = [_static_text(a, f"frame: an axis title of frame {id!r}") for a in axes]
            if len(names) > 3:
                raise SceneError(f"frame: frame {id!r} has {len(names)} axis labels, more than three")
            out["axes"] = names + [""] * (3 - len(names))
        if unit is not None:
            out["unit"] = _text(unit, "a unit")
        if parent is None:
            if any(x is not None for x in (origin, rotation, scale)):
                raise SceneError(f"frame: frame {id!r} has an edge but does not have a parent")
            if any("parent" not in f for f in self._frames.values()):
                raise SceneError(f"frame: frame {id!r} would be a second root")
        else:
            if _id(parent) not in self._frames:
                raise SceneError(f"frame: the parent {_id(parent)!r} of frame {id!r} is not declared")
            out["parent"] = _id(parent)
        if isinstance(origin, Body) or (isinstance(origin, Mapping) and set(origin) == {"body"}):
            bid = _id(origin) if isinstance(origin, Body) else origin["body"]
            if bid not in self._bodies:
                raise SceneError(f"origin: the origin of frame {id!r} is at {bid!r}, which is not a declared body")
            out["origin"] = {"body": bid}
        elif origin is not None:
            out["origin"] = _point(origin, f"the origin of frame {id!r}", channels=True)
        if rotation is not None:
            if not isinstance(rotation, Rotation):
                raise SceneError(f"transform: the rotation of frame {id!r} is {rotation!r}, not rotation(axis, angle)")
            out["rotation"] = rotation.to_json()
        if scale is not None:
            s = _scalar(scale, f"the scale of frame {id!r}")
            if s == 0.0 or (isinstance(s, Mapping) and "attr" in s and s.get("factor", 1.0) == 0.0 and s.get("offset", 0.0) == 0.0):
                raise SceneError(f"origin: the scale of frame {id!r} is zero")
            out["scale"] = s
        if pair is not None:
            if not isinstance(pair, Pair):
                raise SceneError(f"pair-frame: the pair of frame {id!r} is {pair!r}, not pair(primary, secondary, mu=...)")
            if parent is None or any(x is not None for x in (origin, rotation, scale)):
                raise SceneError(f"pair-frame: frame {id!r} is built from a pair, and needs a parent and no origin, rotation, or scale")
            for bid in (pair.primary, pair.secondary):
                if bid not in self._bodies:
                    raise SceneError(f"pair-frame: frame {id!r} is built from body {bid!r}, which is not declared")
            out["pair"] = pair.to_json()
        self._frames[id] = out
        return Frame(id)

    def body(
        self,
        id: str,
        *,
        frame: Any = None,
        position: Sequence[Any] | None = None,
        trajectory: tuple[TrajectorySet | str, int] | None = None,
        before: str | None = None,
        after: str | None = None,
        label: str | None = None,
        color: str | None = None,
        image: str | os.PathLike[str] | bytes | None = None,
        radius: float | None = None,
        texture: str | os.PathLike[str] | bytes | None = None,
        rings: str | Mapping[str, Any] | None = None,
        portrait: Sequence[float] | None = None,
    ) -> Body:
        """Declares a body, a point at three numbers or attributes in ``frame``, or a point that moves along a trajectory.

        With ``trajectory``, a trajectory set and the index of one of its trajectories, in place of ``position``, the body is at the
        point of this trajectory at the clock value, on an epoch clock. Its position and every channel are interpolated linearly
        between the two neighboring samples before the transforms, and the body is read in ``frame``, which is the frame of the set by
        default. A libration point is thus the trajectory of a moon in a frame that is scaled or rotated about the planet.
        ``before`` and ``after`` are "clamp", the default, which keeps the body at the end of its trajectory, or "hidden", which
        hides it. A body that can be hidden is not allowed as the origin of a frame.

        ``image`` is the path or the bytes of a PNG, JPEG, or WebP file, e.g. a photograph of the Earth, stored in the data container
        and displayed in place of the body's disc. It is also the name of a map that TyCHO ships, and the image is then the disk of its
        portrait, 128 by 128 pixels, i.e. the sphere seen from its portrait longitude and latitude with north up.

        With a ``radius``, in the length unit of ``frame``, the body is also a sphere, which a body layer with ``true_size`` displays.
        Its surface is fixed in ``frame``, with the north pole on +z and longitude 0 on +x.
        ``texture`` is the equirectangular map of the surface, with longitude 0 at its center and north at its top. It is the name
        of a map that TyCHO ships ("sun", "mercury", "venus", "earth", "moon", "mars", "phobos", "deimos", "ceres", "jupiter",
        "amalthea", "io", "europa", "ganymede", "callisto", "saturn", "mimas", "enceladus", "tethys", "dione", "rhea", "titan",
        "iapetus", "uranus", "miranda", "ariel", "umbriel", "titania", "oberon", "neptune", "triton", "pluto", or "charon"),
        or the path or the bytes of a PNG, JPEG, or WebP file. Without a texture, the sphere is shaded in ``color``.
        ``rings`` are "saturn", the shipped rings of Saturn scaled to ``radius``, or a dict with ``inner`` and ``outer`` radii and a
        ``texture``, the path or the bytes of a PNG or WebP strip from the inner edge on the left to the outer edge on the right, whose
        alpha is the opacity of the rings. The rings lie in the xy plane of ``frame``.
        ``portrait``, a longitude and a latitude in radians, is the point of the surface at the center of the body under a 2d camera.
        A shipped map sets it, e.g. Jupiter at its Great Red Spot, and it is (0, 0) otherwise.
        """
        self._new(self._bodies, id, "body")
        if (position is None) == (trajectory is None):
            raise SceneError(
                f"body: body {id!r} has {'neither a position nor' if position is None else 'both a position and'} a trajectory"
            )
        if frame is not None and _id(frame) not in self._frames:
            raise SceneError(f"body: the frame {_id(frame)!r} of body {id!r} is not declared")
        out: dict[str, Any] = {}
        if position is not None:
            if frame is None:
                raise SceneError(f"body: body {id!r} has a position but not a frame")
            if before is not None or after is not None:
                raise SceneError(f"body-trajectory: body {id!r} has a before or an after but not a trajectory")
            out = {"frame": _id(frame), "position": _point(position, f"the position of body {id!r}")}
        else:
            if isinstance(trajectory, (str, bytes)) or not isinstance(trajectory, Sequence) or len(trajectory) != 2:
                raise SceneError(f"body-trajectory: the trajectory of body {id!r} is a trajectory set and a member, not {trajectory!r}")
            member = trajectory[1]
            if isinstance(member, bool) or not isinstance(member, (int, np.integer)) or member < 0:
                raise SceneError(f"body-trajectory: the member of the trajectory of body {id!r} is {member!r}, not an index")
            out = {"trajectory": {"set": _check_id(_id(trajectory[0]), "a trajectory set id"), "member": int(member)}}
            if frame is not None:
                out["frame"] = _id(frame)
            for key, value in (("before", before), ("after", after)):
                if value not in (None, "clamp", "hidden"):
                    raise SceneError(f"body-trajectory: the {key} of body {id!r} is {value!r}, not clamp or hidden")
                if value is not None:
                    out[key] = value
        if label is not None:
            out["label"] = _text(label, "a body label")
        if color is not None:
            out["color"] = _color(color, f"the color of body {id!r}")
        if isinstance(image, str) and image in _SHIPPED_MAPS:
            out["image"] = self._shipped(image, "disks")
        elif image is not None:
            name = f"bodies/{id}/image"
            self._images[name] = _image_bytes(image, f"the image of body {id!r}", "timeline")
            out["image"] = name
        if radius is None:
            if texture is not None or rings is not None or portrait is not None:
                raise SceneError(f"body-radius: body {id!r} has a texture, rings, or a portrait but not a radius")
        else:
            out.update(self._sphere(id, radius, texture, rings, portrait))
        self._bodies[id] = out
        return Body(id)

    def _shipped(self, name: str, kind: str = "maps") -> str:
        key = f"{kind}/{name}"
        if key not in self._images:
            self._images[key] = (_MAPS / ("" if kind == "maps" else kind) / f"{name}.webp").read_bytes()
        return key

    def _sphere(self, id: str, radius: float, texture: Any, rings: Any, portrait: Sequence[float] | None) -> dict[str, Any]:
        r = _finite(radius, f"the radius of body {id!r}")
        if r <= 0.0:
            raise SceneError(f"body-radius: body {id!r} has radius {r}, which is not positive")
        out: dict[str, Any] = {"radius": r}
        if isinstance(texture, str) and texture in _SHIPPED_MAPS:
            out["texture"] = self._shipped(texture)
            if texture in _PORTRAITS:
                out["portrait"] = dict(_PORTRAITS[texture])
        elif texture is not None:
            name = f"bodies/{id}/texture"
            self._images[name] = _image_bytes(texture, f"the texture of body {id!r}", "body-radius")
            out["texture"] = name
        if rings == "saturn":
            inner, outer = (r * km / _SATURN_RADIUS_KM for km in _SATURN_RINGS_KM)
            out["rings"] = {"inner": inner, "outer": outer, "texture": self._shipped("saturn-rings")}
        elif rings is not None:
            if not isinstance(rings, Mapping) or set(rings) != {"inner", "outer", "texture"}:
                raise SceneError(f'body-radius: the rings of body {id!r} are "saturn" or a dict with inner, outer, and texture')
            inner, outer = _finite(rings["inner"], "the inner radius of rings"), _finite(rings["outer"], "the outer radius of rings")
            if not 0.0 < inner < outer:
                raise SceneError(f"body-radius: the rings of body {id!r} go from {inner} to {outer}, not from a positive inner radius out")
            name = f"bodies/{id}/rings"
            self._images[name] = _image_bytes(
                rings["texture"], f"the texture of the rings of body {id!r}", "body-radius", jpeg=False, shipped=False
            )
            out["rings"] = {"inner": inner, "outer": outer, "texture": name}
        if portrait is not None:
            if isinstance(portrait, (str, bytes)) or len(portrait) != 2:
                raise SceneError(f"body-radius: the portrait of body {id!r} is a longitude and a latitude, not {portrait!r}")
            out["portrait"] = {
                "longitude": _finite(portrait[0], "a portrait longitude"),
                "latitude": _finite(portrait[1], "a portrait latitude"),
            }
        return out

    def body_fixed_frame(
        self,
        id: str,
        *,
        parent: Any,
        pole: Sequence[float],
        prime_meridian: Sequence[float],
        clock_span: Sequence[float],
        libration: tuple[Any, Any] | None = None,
        clock_channel: str | None = None,
        obliquity: float = _OBLIQUITY_J2000,
        spin_set: str = "spin",
    ) -> tuple[TrajectorySet, int]:
        """Declares the body-fixed frame ``id`` of a planet or a moon, which turns with its surface, and returns its spin trajectory.

        The body-fixed frame follows the rotation model of the IAU Working Group on Cartographic Coordinates and Rotational Elements.
        Its z axis is the north pole of the body, and its x axis points to longitude 0 on the prime meridian. ``parent`` is a frame
        centered on the body with the axes of the ecliptic of J2000, e.g. a frame whose origin is the body of the planet in an
        ephemeris. ``obliquity`` is the angle in radians between this ecliptic and the equator of J2000, 84381.448 arcseconds by
        default. ``pole`` is the right ascension and the declination of the north pole, ``alpha0`` and ``delta0``, in radians in the
        equatorial frame of J2000. ``prime_meridian`` is ``(W0, Wdot)``, and the angle of the prime meridian east of the node of the
        equator of the body on the equator of J2000 is ``W = W0 + Wdot * v`` at the clock value ``v``. On a clock in days from J2000,
        the IAU values go in directly, e.g. the Earth has the pole (0, pi/2) and the prime meridian (190.147 degrees, 360.9856235
        degrees per day), both in radians. The pole is kept at its value of J2000.

        ``libration`` is a pair of clock values in increasing order and angles in radians, e.g. for a moon that runs ahead of its mean
        motion and behind it over the years. These angles are added to ``W``, linearly between the clock values and as the first or the
        last angle outside them.

        The frame is the last of the frames ``id + "_node"``, ``id + "_equator"``, and ``id``, each turned about one axis against the
        one before, the last one by the channel ``spin``. The angle of the frame is piecewise linear in the clock value, hence it is
        stored at the two ends of ``clock_span``, the first and the last clock value of the page, and at the clock values of the
        ``libration`` between them, as one trajectory of the trajectory set ``spin_set``, which this method declares at its first call
        and which all bodies of a scene share. Its positions are zeros, and its channels are ``spin`` and ``clock_channel``, the first
        clock channel of the scene by default. The return value is the trajectory set and the index of the trajectory, as
        ``trajectory`` of :meth:`body` takes them. A body with this trajectory, the frame ``id``, and a ``radius`` is the globe of the
        planet, at its center and turning at its true rate.
        """
        if isinstance(pole, (str, bytes)) or len(pole) != 2:
            raise SceneError(f"transform: the pole of frame {id!r} is a right ascension and a declination, not {pole!r}")
        if isinstance(prime_meridian, (str, bytes)) or len(prime_meridian) != 2:
            raise SceneError(f"transform: the prime meridian of frame {id!r} is (W0, Wdot), not {prime_meridian!r}")
        if isinstance(clock_span, (str, bytes)) or len(clock_span) != 2:
            raise SceneError(f"body-trajectory: the clock span of frame {id!r} is two clock values, not {clock_span!r}")
        alpha0, delta0 = (_finite(x, f"the pole of frame {id!r}") for x in pole)
        w0, w_rate = (_finite(x, f"the prime meridian of frame {id!r}") for x in prime_meridian)
        start, stop = (_finite(x, f"the clock span of frame {id!r}") for x in clock_span)
        if not start < stop:
            raise SceneError(f"body-trajectory: the clock span of frame {id!r} goes from {start} to {stop}, not forward")
        values = np.array([start, stop])
        angles = w_rate * values
        if libration is not None:
            at, swing = (np.array(x, dtype=np.float64) for x in libration)
            if at.ndim != 1 or at.shape != swing.shape or len(at) == 0 or not (np.isfinite(at).all() and np.isfinite(swing).all()):
                raise SceneError(f"transform: the libration of frame {id!r} is not a pair of clock values and as many angles")
            if not np.all(np.diff(at) > 0):
                raise SceneError(f"transform: the clock values of the libration of frame {id!r} do not increase")
            values = np.concatenate([[start], at[(at > start) & (at < stop)], [stop]])
            angles = w_rate * values + np.interp(values, at, swing)
        eps = _finite(obliquity, "the obliquity")
        if clock_channel is None:
            if self._clock is None:
                raise SceneError(f"body-trajectory: frame {id!r} needs a clock channel, and the scene does not have a clock yet")
            clock_channel = self._clock["channels"][0]
        clock_channel = _text(clock_channel, "a clock channel")
        if spin_set in self._sets and self._sets[spin_set].channels and set(self._sets[spin_set].channels[0]) != {"spin", clock_channel}:
            raise SceneError(f"body-trajectory: trajectory set {spin_set!r} has other channels than spin and {clock_channel!r}")

        def turn(p: np.ndarray, *steps: tuple[str, float, bool]) -> np.ndarray:
            for axis, angle, inverse in steps:
                p = _rotate(p, axis, np.array([[angle]]), inverse=inverse)
            return p

        equatorial_pole = np.array([[math.cos(delta0) * math.cos(alpha0), math.cos(delta0) * math.sin(alpha0), math.sin(delta0)]])
        x, y, z = turn(equatorial_pole, ("x", eps, True))[0]
        longitude, latitude = math.atan2(y, x), math.asin(max(-1.0, min(1.0, z)))
        node, tilt = -(longitude + math.pi / 2), latitude - math.pi / 2
        meridian = turn(
            np.array([[1.0, 0.0, 0.0]]),
            ("x", delta0 - math.pi / 2, True),
            ("z", -(alpha0 + math.pi / 2), True),
            ("x", eps, True),
            ("z", node, False),
            ("x", tilt, False),
        )[0]
        offset = math.atan2(meridian[1], meridian[0])
        node_frame = self.frame(f"{id}_node", parent=parent, rotation=rotation("z", node))
        equator = self.frame(f"{id}_equator", parent=node_frame, rotation=rotation("x", tilt))
        self.frame(id, parent=equator, rotation=rotation("z", channel("spin")))
        if spin_set not in self._sets:
            root = next(fid for fid, f in self._frames.items() if "parent" not in f)
            self.trajectory_set(spin_set, frame=root, dtype="float64")
        ts = self._sets[spin_set]
        member = ts.add(np.zeros((len(values), 3)), channels={clock_channel: values, "spin": -(w0 + offset + angles)})
        return ts, member

    def trajectory_set(
        self,
        id: str,
        *,
        frame: Any,
        tags: Mapping[str, str] | None = None,
        attrs: Mapping[str, float] | None = None,
        periodic: bool = False,
        dtype: str = "float32",
        label: str | None = None,
        channel_dtypes: Mapping[str, str] | None = None,
        interpolation: str = "linear",
        uniform_channels: Mapping[str, tuple[float, float]] | None = None,
    ) -> TrajectorySet:
        """Declares a trajectory set. ``dtype`` is the stored dtype of its positions and channels (rule `array-dtype`).

        ``uniform_channels`` maps a channel name to a pair ``(start, step)``, and the channel then has the value
        ``start + i * step`` at sample ``i`` of each trajectory without storing an array (rule `uniform-channel`).
        With ``interpolation="lagrange-8"``, the set is read between samples through the 8 nearest samples (rule `lagrange-8`).

        The default is float32, and the cast is recorded in the ``meta`` of the data container. A clock channel is stored as
        float64 instead when, on some trajectory, float32 would make the channel nonmonotone or would round either end of a step
        between consecutive samples by more than 1% of the step. ``channel_dtypes`` maps a channel name to float32 or float64,
        and a dtype given there overrides both ``dtype`` and the switch of a clock channel to float64. Parameters are stored
        as float64, since each is one number per trajectory and a parameter input compares against it.
        """
        if dtype not in ("float32", "float64"):
            raise SceneError(
                f"array-dtype: positions and channels of trajectory set {id!r} are stored as float32 or float64, not {dtype!r}"
            )
        if channel_dtypes is None:
            channel_dtypes = {}
        if not isinstance(channel_dtypes, Mapping):
            raise SceneError(
                f"array-dtype: channel_dtypes of trajectory set {id!r} is a dict of channel names to dtypes, not {channel_dtypes!r}"
            )
        for name, cd in channel_dtypes.items():
            if _text(name, "a channel name") == INDEX:
                raise SceneError(f"array-dtype: channel_dtypes of trajectory set {id!r} names {INDEX}, which is not stored")
            if cd not in ("float32", "float64"):
                raise SceneError(f"array-dtype: channel {name!r} of trajectory set {id!r} is stored as float32 or float64, not {cd!r}")
        self._new(self._sets, id, "trajectory set")
        if _id(frame) not in self._frames:
            raise SceneError(f"trajectory-set: the frame {_id(frame)!r} of trajectory set {id!r} is not declared")
        ts = TrajectorySet(
            self,
            id,
            _id(frame),
            tags or {},
            attrs or {},
            periodic,
            dtype,
            _text(label, "a trajectory set label") if label is not None else None,
            channel_dtypes,
            interpolation,
            uniform_channels,
        )
        self._sets[id] = ts
        return ts

    def _declare_input(self, id: str, spec: dict[str, Any]) -> Input:
        self._new(self._inputs, id, "input")
        spec["scope"] = _enum(spec["scope"], ("shared", "per_panel"), f"input: the scope of input {id!r}")
        self._inputs[id] = spec
        return Input(id, spec["kind"])

    def parameter(self, id: str, *, parameter: str, default: float = 0.0, scope: str = "shared") -> Input:
        """A parameter input, whose value is a value of ``parameter``, and which selects the member whose value is nearest.

        The built-in parameter ``"@index"`` is the number of the member in its set, starting at 0.
        """
        if not _text(parameter, "input: a parameter name"):
            raise SceneError(f"input: parameter input {id!r} names an empty parameter")
        spec: dict[str, Any] = {
            "kind": "parameter",
            "parameter": parameter,
            "default": _finite(default, f"input: the default of parameter input {id!r}"),
            "scope": scope,
        }
        return self._declare_input(id, spec)

    def choice(
        self, id: str, values: Sequence[Any], *, default: Any = None, labels: Sequence[str] | None = None, scope: str = "shared"
    ) -> Input:
        """A choice among strings, or among frames given as handles."""
        vals = [_id(v) for v in values]
        if not vals or len(set(vals)) != len(vals) or not all(isinstance(v, str) for v in vals):
            raise SceneError(f"input: the values of choice {id!r} are not distinct strings: {vals!r}")
        spec: dict[str, Any] = {
            "kind": "choice",
            "values": vals,
            "default": _id(default) if default is not None else vals[0],
            "scope": scope,
        }
        if spec["default"] not in vals:
            raise SceneError(f"input: choice {id!r} defaults to {spec['default']!r}, which is not one of its values")
        if labels is not None:
            spec["labels"] = [_text(x, "a choice label") for x in labels]
            if len(spec["labels"]) != len(vals):
                raise SceneError(f"input: choice {id!r} has {len(spec['labels'])} labels for {len(vals)} values")
        return self._declare_input(id, spec)

    def toggle(self, id: str, *, default: bool = False, scope: str = "shared") -> Input:
        """A boolean input."""
        if not isinstance(default, bool):
            raise SceneError(f"input: toggle {id!r} defaults to {default!r}, not a boolean")
        return self._declare_input(id, {"kind": "toggle", "default": default, "scope": scope})

    def number(
        self,
        id: str,
        *,
        min: float,
        max: float,
        default: float,
        step: float | None = None,
        scope: str = "shared",
    ) -> Input:
        """A bounded numeric input."""
        lo = _finite(min, f"number-input: min of {id!r}")
        hi = _finite(max, f"number-input: max of {id!r}")
        if not lo < hi:
            raise SceneError(f"number-input: input {id!r} requires min < max, got {lo} >= {hi}")
        d = _finite(default, f"number-input: default of {id!r}")
        if not lo <= d <= hi:
            raise SceneError(f"number-input: default {d} of {id!r} lies outside [{lo}, {hi}]")
        spec: dict[str, Any] = {"kind": "number", "min": lo, "max": hi, "default": d, "scope": scope}
        if step is not None:
            spec["step"] = _positive(step, f"step of number input {id!r}", "number-input")
        return self._declare_input(id, spec)

    def points_2d(
        self,
        id: str,
        *,
        default: Sequence[Sequence[float]],
        min_points: int | None = None,
        max_points: int | None = None,
        bounds: Sequence[Sequence[float]] | None = None,
        scope: str = "shared",
    ) -> Input:
        """A mutable list of two-dimensional point coordinates."""
        min_p = 0 if min_points is None else _integer(min_points, "points-2d: min_points")
        max_p = 6 if max_points is None else _integer(max_points, "points-2d: max_points")
        if min_p < 0 or max_p < min_p:
            raise SceneError(f"points-2d: input {id!r} has invalid counts [{min_p}, {max_p}]")
        pts = _check_points2d_list(default, f"default of {id!r}", min_p, max_p)
        spec: dict[str, Any] = {"kind": "points_2d", "default": pts, "scope": scope}
        if min_points is not None:
            spec["min_points"] = min_p
        if max_points is not None:
            spec["max_points"] = max_p
        if bounds is not None:
            if isinstance(bounds, (str, bytes, Mapping)) or not isinstance(bounds, Sequence) or len(bounds) != 2:
                raise SceneError(f"points-2d: bounds of {id!r} must be [[x0, x1], [y0, y1]]")
            bx = _domain_pair(bounds[0], f"bounds x of {id!r}")
            by = _domain_pair(bounds[1], f"bounds y of {id!r}")
            spec["bounds"] = [bx, by]
        return self._declare_input(id, spec)

    def clock(
        self,
        mode: str = "fraction",
        *,
        channels: Sequence[str],
        frame_count: int,
        range: Sequence[float] | None = None,
        labels: Sequence[str] | None = None,
        revolutions: int | None = None,
        seconds: float | None = None,
        keyframes: Any = None,
        end: str | None = None,
    ) -> None:
        """The clock (section 2.6). The first channel is the initial one.

        ``revolutions``, in fraction mode only, is the number of revolutions of every periodic trajectory that one loop of
        ``frame_count`` frame indices covers (rule `revolutions`). ``seconds`` is how long one loop lasts at speed 1, in either
        mode, in place of 8 seconds for each revolution. In epoch mode, ``keyframes`` give the shared value of the channel at the
        times of the timeline in place of ``range`` (rule `clock-keyframes`), so that the clock can pause and change pace.
        ``end="stop"`` stops playback at the end of the loop (rule `steps`).
        """
        _enum(mode, ("fraction", "epoch"), "clock: the clock mode")
        if isinstance(channels, str) or not channels:
            raise SceneError(f"clock: the clock channels are a list of names, not {channels!r}")
        names = [_text(c, "a clock channel") for c in channels]
        if len(set(names)) != len(names):
            raise SceneError(f"clock: the clock channels repeat a name: {names!r}")
        n = _integer(frame_count, "clock: the frame count of the clock")
        if n < 1:
            raise SceneError(f"clock: the frame count of the clock is {n}, less than one")
        out: dict[str, Any] = {"mode": mode, "channels": names, "frame_count": n}
        if revolutions is not None:
            if mode == "epoch":
                raise SceneError("revolutions: the clock is in epoch mode but has revolutions")
            out["revolutions"] = _integer(revolutions, "revolutions: the clock revolutions")
            if out["revolutions"] < 1:
                raise SceneError(f"revolutions: the clock has {out['revolutions']} revolutions, fewer than one")
        if seconds is not None:
            out["seconds"] = _finite(seconds, "clock: the clock seconds")
            if out["seconds"] <= 0:
                raise SceneError(f"clock: the clock seconds are {out['seconds']}, not positive")
        if mode == "epoch":
            if range is not None and keyframes is not None:
                raise SceneError("clock-keyframes: the clock is in epoch mode and has both a range and keyframes, not one")
            if keyframes is not None:
                out["keyframes"] = _keyframe_list(keyframes, "the clock")
            else:
                if range is None or isinstance(range, str) or len(range) != 2:
                    raise SceneError("clock-mode: the clock is in epoch mode but does not have a range of two numbers")
                out["range"] = [_finite(x, "clock-mode: a clock range value") for x in range]
        elif keyframes is not None:
            raise SceneError("clock-keyframes: the clock is in fraction mode and has keyframes, which only an epoch clock takes")
        if end is not None:
            out["end"] = _enum(end, ("loop", "stop"), "steps: the clock's end")
        if labels is not None:
            out["labels"] = [_text(x, "a clock label") for x in labels]
            if len(out["labels"]) != len(names):
                raise SceneError(f"clock: the clock has {len(out['labels'])} labels for {len(names)} channels")
        self._clock = out

    def panel(
        self,
        id: str,
        *,
        frame: Any,
        reference: Mapping[str, Any],
        layers: Sequence[Mapping[str, Any]],
        camera: Mapping[str, Any] | None = None,
        camera_switch: bool = True,
        label: str | None = None,
        opacity: Any = None,
        margin: Mapping[str, float] | None = None,
        speed: float | None = None,
    ) -> str:
        """Declares a panel, given by a frame or a choice input over frames, a reference trajectory, and layers.

        ``margin`` contains the fractions ``top``, ``right``, ``bottom``, and ``left`` of the panel in which the camera does not display
        anything, and ``opacity``, a number or keyframes, fades every shown copy of the panel (section 2.11). A declared panel is put
        on the page by :meth:`show`, or by naming its id in the :meth:`layout`.

        The header of a shown panel offers the camera switch, with which the person at the page chooses a 3d camera or a 2d camera of
        the plane xy, xz, or yz (rule `camera-switch`). With ``camera_switch=False`` the switch is left out, e.g. for data that have
        only two dimensions.

        A 3d camera with keyframes may have ``"wide": {"input": far, "width": 5e7}``, where ``far`` is a toggle input with the scope
        shared. While the toggle is true, the view is at least as wide as ``width``, e.g. so that the distant moons that the toggle shows
        are inside the picture (rule `camera-wide`).

        With ``speed``, a number above 0, the clock advances at the playback speed times ``speed`` while the panel is the first shown
        panel, e.g. a slower clock in a panel about a moon than in a panel of the whole system (rule `panel-speed`).
        """
        self._new(self._panels, id, "panel")
        if not isinstance(reference, Mapping) or set(reference) != {"sets", "member"}:
            raise SceneError(f"panel: the reference trajectory of panel {id!r} is {reference!r}, not reference(sets, member)")
        out: dict[str, Any] = {
            "frame": _input_ref(frame, f"panel: the frame of panel {id!r}", "choice")
            if isinstance(frame, Input)
            else _check_id(_id(frame), f"panel: the frame of panel {id!r}"),
            "reference": {
                "sets": _query(reference["sets"]),
                "member": _member(reference["member"], "the reference trajectory's member", one=True),
            },
            "layers": [_check_layer(x) for x in layers],
        }
        if camera is not None:
            out["camera"] = _camera(camera)
        if not isinstance(camera_switch, bool):
            raise SceneError(f"camera-switch: the camera_switch of panel {id!r} is {camera_switch!r}, not True or False")
        if not camera_switch:
            out["camera_switch"] = False
        if speed is not None:
            out["speed"] = _positive(speed, f"the speed of panel {id!r}", "panel-speed")
        if label is not None:
            out["label"] = _text(label, "a panel label")
        if margin is not None:
            if not isinstance(margin, Mapping) or set(margin) - {"top", "right", "bottom", "left"}:
                raise SceneError(f"timeline: the margin of panel {id!r} is a dict of top, right, bottom, and left, not {margin!r}")
            out["margin"] = {}
            for k, v in margin.items():
                x = _finite(v, f"the {k} margin of panel {id!r}")
                if not 0.0 <= x < 1.0:
                    raise SceneError(f"timeline: the {k} margin of panel {id!r} is {x}, not in [0, 1)")
                out["margin"][k] = x
        if opacity is not None:
            out["opacity"] = _opacity(opacity, f"the opacity of panel {id!r}")
        self._panels[id] = out
        return id

    def parameter_panel(
        self,
        id: str,
        *,
        x: Any,
        y: Any,
        layers: Sequence[Mapping[str, Any]],
        log: Sequence[str] = (),
        range: Mapping[str, Sequence[float]] | None = None,
        forbidden_region: Mapping[str, Any] | None = None,
        label: str | None = None,
    ) -> str:
        """Declares a parameter panel (rule `parameter-panel`), in which one parameter is plotted against another for the members of
        trajectory sets.

        ``x`` and ``y`` are each the name of a parameter, or a choice input whose values are names of parameters. For an axis given
        by a choice, the header of the panel has a menu of the parameters. The axis of each parameter named in ``log`` is logarithmic.
        ``range`` gives the values [lo, hi] over which an axis spans, e.g. ``{"x": [0, 1]}``, and an axis without a range spans its
        members. ``forbidden_region`` gives equally long arrays ``x``, ``lower``, and ``upper``. The values of the vertical axis below
        ``lower`` and above ``upper`` cannot be reached and are shaded, as is every value where a curve is NaN.
        ``layers`` are made by :func:`parameter_layer`. The panel is put on the page as every declared panel, by :meth:`show` or by
        naming its id in the :meth:`layout`.
        """
        self._new(self._panels, id, "panel")

        def axis(value: Any, key: str) -> Any:
            what = f"parameter-panel: the {key} axis of parameter panel {id!r}"
            if isinstance(value, Input) or (isinstance(value, Mapping) and set(value) == {"input"}):
                return _input_ref(value["input"] if isinstance(value, Mapping) else value, what, "choice")
            if not isinstance(value, str) or not value:
                raise SceneError(f"{what} is {value!r}, not the name of a parameter or a choice input")
            return value

        if isinstance(log, (str, bytes, Mapping)) or not isinstance(log, Sequence) or not all(isinstance(n, str) and n for n in log):
            raise SceneError(f"parameter-panel: the log of parameter panel {id!r} is {log!r}, not a list of names of parameters")
        out: dict[str, Any] = {"kind": "parameters"}
        if label is not None:
            out["label"] = _text(label, "a panel label")
        out.update({"x": axis(x, "x"), "y": axis(y, "y")})
        if log:
            out["log"] = list(log)
        if range is not None:
            out["range"] = self._parameter_range(id, out, range)
        curves: dict[str, tuple[np.ndarray, str]] = {}
        if forbidden_region is not None:
            out["forbidden_region"], curves = self._forbidden_region(id, out, forbidden_region)
        if isinstance(layers, (str, bytes, Mapping)) or not isinstance(layers, Sequence):
            raise SceneError(f"parameter-panel: the layers of parameter panel {id!r} are {layers!r}, not a list of parameter_layer(sets)")
        out["layers"] = [_check_parameter_layer(x) for x in layers]
        self._arrays.update(curves)
        self._panels[id] = out
        return id

    @staticmethod
    def _parameter_range(id: str, panel: Mapping[str, Any], given: Any) -> dict[str, list[float]]:
        if not isinstance(given, Mapping) or not given or set(given) - {"x", "y"}:
            raise SceneError(f"parameter-panel: the range of parameter panel {id!r} is {given!r}, not a dict with x or y")
        out = {}
        for key, pair in given.items():
            what = f"the range of the {key} axis of parameter panel {id!r}"
            if not isinstance(panel[key], str):
                raise SceneError(f"parameter-panel: {what} is given, and this axis is given by an input")
            lo, hi = _pair(pair, what, "parameter-panel")
            if not lo < hi:
                raise SceneError(f"parameter-panel: {what} is {[lo, hi]}, which does not increase")
            if panel[key] in panel.get("log", ()) and not lo > 0.0:
                raise SceneError(f"parameter-panel: {what} starts at {lo}, and this axis is logarithmic")
            out[key] = [lo, hi]
        return out

    @staticmethod
    def _forbidden_region(id: str, panel: Mapping[str, Any], given: Any) -> tuple[dict[str, str], dict[str, tuple[np.ndarray, str]]]:
        what = f"the forbidden region of parameter panel {id!r}"
        if not isinstance(given, Mapping) or set(given) != {"x", "lower", "upper"}:
            raise SceneError(f"parameter-panel: {what} is not a dict with x, lower, and upper")
        if not all(isinstance(panel[key], str) for key in ("x", "y")):
            raise SceneError(f"parameter-panel: {what} is given, and an axis is given by an input")
        curves = {key: np.array(given[key], dtype=np.float64) for key in ("x", "lower", "upper")}
        x, lower, upper = curves["x"], curves["lower"], curves["upper"]
        if x.ndim != 1 or x.size < 2 or lower.shape != x.shape or upper.shape != x.shape:
            raise SceneError(
                f"parameter-panel: {what} has shapes {x.shape}, {lower.shape}, and {upper.shape}, not one length of two or more"
            )
        if not np.all(np.isfinite(x)) or not np.all(np.diff(x) > 0.0):
            raise SceneError(f"parameter-panel: the values of x of {what} are not finite and increasing")
        if panel["x"] in panel.get("log", ()) and not x[0] > 0.0:
            raise SceneError(f"parameter-panel: the values of x of {what} start at {x[0]}, and this axis is logarithmic")
        if np.any(lower > upper):
            raise SceneError(f"parameter-panel: the lower curve of {what} is above the upper one")
        names = {key: f"panels/{id}/forbidden_region/{key}" for key in curves}
        return names, {names[key]: (curves[key], "float64") for key in curves}

    def network_diagram(
        self,
        id: str,
        *,
        frame: Any,
        neurons: Sequence[int],
        pulses: Sequence[float] = (),
        duration: float = 0.4,
        color: str = "#e69f00",
        size: float = 9.0,
    ) -> list[dict[str, Any]]:
        """Declares a network diagram, a picture of a feed-forward neural network, and returns its layers for the ``layers`` of a
        :meth:`panel`.

        ``neurons`` gives the number of neurons of each column, from the inputs to the outputs, e.g. ``(3, 5, 5, 3)``. A neuron is
        displayed as a circle ``size`` CSS pixels wide, and a connection, a straight line, joins it to every neuron of the next column.
        In ``frame``, column ``k`` lies at ``x = 2.5 * k``, and the neurons of a column are 1 apart along y and centered on
        ``y = 0``. At rest, a neuron is filled with the background of the theme and outlined in its foreground, and the connections
        are displayed faintly in the foreground.

        ``pulses`` are times in seconds of the timeline, at each of which a pulse starts and lights the diagram in ``color`` from
        the first column to the last. A pulse lasts ``duration`` seconds, or until the next pulse where this one starts sooner. The
        first column is lit as the pulse starts, and the front of the pulse reaches the last column after 70 percent of this
        length. Every other neuron and every connection brightens as the front comes near, and dims as it leaves. The last column
        stays lit until 85 percent of the length, and it has faded out at the end.

        The diagram is built from layers that every scene takes. The connections are ``trajectories`` layers, the neurons are
        ``points`` layers, and a pulse is written as keyframes of the opacity (rule `keyframes`) of a lit copy of each column and of
        the connections between each two columns. The diagram thus has two layers without pulses and ``2 * len(neurons) + 1``
        layers with them. Its points are stored in the trajectory sets ``{id}-neurons`` and ``{id}-connections``, and with pulses
        also in one set ``{id}-connections-{k}`` for the connections that leave column ``k``. These sets do not carry a channel,
        hence the reference trajectory of the panel is taken from another set unless ``@index`` is the only clock channel.

        E.g. ``scene.panel("network", frame=net, reference=ty.reference(flight, 0), layers=scene.network_diagram("policy",
        frame=net, neurons=(3, 5, 5, 3), pulses=[1.0, 2.5]), camera={"kind": "2d"}, camera_switch=False)`` shows a diagram in a
        panel of its own, where ``net`` is a frame declared for it.
        """
        _check_id(id, "network diagram")
        if isinstance(neurons, (str, bytes, Mapping)) or not isinstance(neurons, (Sequence, np.ndarray)) or len(neurons) < 2:
            raise SceneError(
                f"scene: the neurons of network diagram {id!r} are {neurons!r}, not the numbers of neurons of at least two columns"
            )
        counts = [_integer(n, f"the number of neurons of a column of network diagram {id!r}") for n in neurons]
        if min(counts) < 1:
            raise SceneError(f"scene: a column of network diagram {id!r} has {min(counts)} neurons, fewer than one")
        if isinstance(pulses, (str, bytes, Mapping)) or not isinstance(pulses, (Sequence, np.ndarray)):
            raise SceneError(f"keyframes: the pulses of network diagram {id!r} are {pulses!r}, not a list of times")
        starts = sorted(_finite(t, f"keyframes: the time of a pulse of network diagram {id!r}") for t in pulses)
        length = _positive(duration, f"the duration of a pulse of network diagram {id!r}")
        theme = {**THEME_DEFAULTS, **(self.theme or {})}
        resting = marker("disc", size=size, color=theme["background"], edge=theme["foreground"])
        lit = marker("disc", size=size, color=color, edge=color)

        last = len(counts) - 1
        columns = [np.array([[COLUMN_SPACING * k, (n - 1) / 2 - i] for i in range(n)]) for k, n in enumerate(counts)]
        neuron_set = self.trajectory_set(f"{id}-neurons", frame=frame)
        for column in columns:
            neuron_set.add(column if len(column) > 1 else np.repeat(column, 2, axis=0))
        connection_set = self.trajectory_set(f"{id}-connections", frame=frame)
        leaving = [self.trajectory_set(f"{id}-connections-{k}", frame=frame) for k in range(last)] if starts else []
        for k in range(last):
            for a, b in itertools.product(columns[k], columns[k + 1]):
                connection_set.add([a, b])
                if starts:
                    leaving[k].add([a, b])

        return [
            trajectories(connection_set, opacity=RESTING_CONNECTION_OPACITY, group_opacity=True),
            *(
                trajectories(
                    s,
                    color=color,
                    width=LIT_CONNECTION_WIDTH,
                    opacity=keyframes(*_pulse_keyframes(k + 0.5, last, starts, length)),
                    group_opacity=True,
                )
                for k, s in enumerate(leaving)
            ),
            points(neuron_set, marker=resting),
            *(
                points(neuron_set, k, marker=lit, opacity=keyframes(*_pulse_keyframes(k, last, starts, length)))
                for k in (range(len(counts)) if starts else ())
            ),
        ]

    def show(self, id: str, *, panel: str | None = None, inputs: Mapping[str | Input, Any] | None = None, camera: str | None = None) -> str:
        """Adds a shown panel ``id`` to the initial state, which shows the declared ``panel`` (by default ``id``) with the values
        that it gives to its per-panel inputs.

        ``camera`` is the camera that the camera switch of the panel starts at, one of ``"3d"``, ``"xy"``, ``"xz"``, and ``"yz"``
        (rule `camera-switch`). By default the panel starts at its declared camera.
        """
        self._new(self._shown, id, "shown panel")
        out: dict[str, Any] = {
            "panel": _check_id(_id(panel if panel is not None else id), f"state: the declared panel of shown panel {id!r}")
        }
        if camera is not None:
            out["camera"] = _enum(camera, ("3d", "xy", "xz", "yz"), f"state: the camera of shown panel {id!r}")
        if inputs:
            out["inputs"] = {
                _check_id(_id(k), "an input id"): self._value(v, f"input: the value of {_id(k)!r} in shown panel {id!r}")
                for k, v in inputs.items()
            }
        self._shown[id] = out
        return id

    def _value(self, value: Any, what: str) -> Any:
        if isinstance(value, bool):
            return value
        if isinstance(value, (Frame, Body, TrajectorySet, Input)):
            return value.id
        if isinstance(value, str):
            return value
        if isinstance(value, Sequence):
            return _check_points2d_list(value, what, 0, None)
        return _finite(value, what)

    def layout(self, node: Any) -> None:
        """The initial layout, given as the id of a shown panel or a :func:`split`. A leaf that names a declared panel that has
        not been passed to :meth:`show` shows this declared panel under its own id."""
        self._layout = _node(node)

    def _add_show_range(self, control: dict[str, Any], show_range: Sequence[float] | None) -> None:
        if show_range is not None:
            sr = _pair(show_range, "a control's show_range", "control")
            if sr[0] > sr[1]:
                raise SceneError(f"control: show_range {sr} has start > end")
            control["show_range"] = sr

    def slider(self, input: Any, *, label: str, domain: Any = None, show_range: Sequence[float] | None = None) -> None:
        """A slider over a parameter input with ``domain``, or a continuous number input without ``domain``."""
        iid = _id(input)
        spec = self._inputs.get(iid)
        if spec is not None and spec["kind"] == "number":
            if domain is not None:
                raise SceneError(f"control: slider over number input {iid!r} does not take domain")
            ctrl: dict[str, Any] = {"kind": "slider", "input": iid, "label": _text(label, "a label")}
        elif spec is None and domain is None:
            ctrl = {"kind": "slider", "input": _input_ref(input, "control: a slider")["input"], "label": _text(label, "a label")}
        else:
            ctrl = {
                "kind": "slider",
                "input": _input_ref(input, "control: a slider", "parameter")["input"],
                "label": _text(label, "a label"),
                "domain": _query(domain),
            }
        self._add_show_range(ctrl, show_range)
        self._controls.append(ctrl)

    def tabs(self, input: Any, *, label: str, show_range: Sequence[float] | None = None) -> None:
        """Tabs over a choice."""
        ctrl: dict[str, Any] = {
            "kind": "tabs",
            "input": _input_ref(input, "control: tabs", "choice")["input"],
            "label": _text(label, "a label"),
        }
        self._add_show_range(ctrl, show_range)
        self._controls.append(ctrl)

    def toggle_control(self, input: Any, *, label: str, color: str | None = None, show_range: Sequence[float] | None = None) -> None:
        """A toggle control over a toggle input."""
        ctrl: dict[str, Any] = {
            "kind": "toggle",
            "input": _input_ref(input, "control: a toggle control", "toggle")["input"],
            "label": _text(label, "a label"),
        }
        if color is not None:
            ctrl["color"] = _color(color, "control: toggle color")
        self._add_show_range(ctrl, show_range)
        self._controls.append(ctrl)

    def points_2d_control(
        self,
        input: Any,
        *,
        label: str,
        secondary_input: Any = None,
        gain_input: Any = None,
        period_input: Any = None,
        preset_input: Any = None,
        conjugate_lock: bool | None = None,
        presets: Sequence[Mapping[str, Any]] | None = None,
        show_time_domain: Any = None,
        show_range: Sequence[float] | None = None,
    ) -> None:
        """A two-dimensional pole-zero picker pad control."""
        ctrl: dict[str, Any] = {
            "kind": "points_2d",
            "input": _input_ref(input, "control: points_2d control", "points_2d")["input"],
            "label": _text(label, "a label"),
        }
        if secondary_input is not None:
            ctrl["secondary_input"] = _input_ref(secondary_input, "control: secondary_input", "points_2d")["input"]
        if gain_input is not None:
            ctrl["gain_input"] = _input_ref(gain_input, "control: gain_input", "number")["input"]
        if period_input is not None:
            ctrl["period_input"] = _input_ref(period_input, "control: period_input", "number")["input"]
        if preset_input is not None:
            ctrl["preset_input"] = _input_ref(preset_input, "control: preset_input", "choice")["input"]
        if conjugate_lock is not None:
            ctrl["conjugate_lock"] = _bool(conjugate_lock, "control: conjugate_lock", "control")
        if presets is not None:
            clean_presets = []
            for p in presets:
                if not isinstance(p, Mapping) or set(p) - {"id", "label", "poles", "zeros", "gain"}:
                    raise SceneError(f"control: invalid preset {p!r}")
                item: dict[str, Any] = {
                    "id": _check_id(_id(p.get("id")), "preset id"),
                    "label": _text(p.get("label"), "preset label"),
                    "poles": _check_points2d_list(p.get("poles"), "preset poles", 1, 6),
                }
                if "zeros" in p and p["zeros"] is not None:
                    item["zeros"] = _check_points2d_list(p["zeros"], "preset zeros", 0, 5)
                    if len(item["zeros"]) > len(item["poles"]):
                        counts = f"{len(item['zeros'])} zeros and {len(item['poles'])} poles"
                        raise SceneError(f"control: preset {item['id']!r} has {counts}, which is improper")
                if "gain" in p and p["gain"] is not None:
                    item["gain"] = _finite(p["gain"], "preset gain")
                clean_presets.append(item)
            ctrl["presets"] = clean_presets
        if show_time_domain is not None:
            ctrl["show_time_domain"] = _input_ref(show_time_domain, "control: show_time_domain", "toggle")["input"]
        self._add_show_range(ctrl, show_range)
        self._controls.append(ctrl)

    def action_control(
        self,
        label: str,
        from_time: float | str,
        to_time: float | str,
        *,
        show_range: Sequence[float] | None = None,
    ) -> None:
        """A button control that seeks to ``from_time`` and plays to ``to_time``."""

        def _target(v: Any) -> float | str:
            if isinstance(v, str):
                return _check_id(v, "action target step")
            return _finite(v, "action target time")

        ctrl: dict[str, Any] = {
            "kind": "action",
            "label": _text(label, "an action label"),
            "from": _target(from_time),
            "to": _target(to_time),
        }
        self._add_show_range(ctrl, show_range)
        self._controls.append(ctrl)

    def views_control(self, views: Sequence[Any], *, label: str = "View") -> None:
        """A views control, a row of round buttons, one per view ``(panel, body)``, each displayed as the ``image`` of its body.

        A body without an image is displayed as a disc in its color.

        A press of a button shows the declared panel of its view in the first shown panel (rule `views-control`). Each panel has a 3d
        camera. The first view is the home view, e.g. the whole system, and the others are e.g. one view per planet, each a panel in a
        frame centered on the planet with a ``speed`` of its own. The ``label`` names the group of buttons for a screen reader and is
        not printed.

        A view ``(panel, body, inner)`` has the inner views ``inner``, a list of at least one ``(panel, body)``, e.g. one per moon of
        the planet. The buttons of the inner views of the shown view, or of the view that the shown inner view belongs to, are shown
        in a second row. A declared panel is the panel of one view or inner view of the control only.

        A view may also be given as a mapping with the keys ``panel``, ``body``, ``toggle``, and ``views``, e.g.
        ``{"panel": "saturn", "body": saturn, "toggle": show_saturn, "views": [{"panel": "titan", "body": titan, "toggle": show_titan}]}``.

        An inner view given as a mapping with ``"listed": True`` does not have a round button. It is an entry of a list, which is opened
        with a last button, e.g. ``+18``, and its ``note``, e.g. ``"until 2050"``, is displayed at the right of the entry. The
        ``list_toggle`` of a view, e.g. ``{"input": show_small, "label": "268 small moons"}``, is the last entry of this list, a switch
        of a toggle input with the scope shared, which is not the toggle of a view of the control. A view without inner views may have
        one too.

        The ``toggle`` is a toggle input with the scope shared, and either every view and inner view names a toggle or none does.
        In a control with toggles, a press of a button shows its view, and a long press of the button flips its toggle, e.g. one that is
        the ``visible`` of the body and its trail. The toggle does not need a control of its own. A long press does not flip a toggle that
        no layer of the shown panel reads, e.g. the one of the body of the shown view, and its button is then marked as on.

        A view of a control with toggles may also name ``off``, a list of toggles of the control, e.g. ``{"panel": "mars", "body":
        mars, "toggle": show_mars, "off": [show_venus, show_earth]}``. When a view names ``off``, the control keeps the values of its
        toggles per view. A view that is first shown starts with the toggles in its ``off`` false and the others at their default,
        and a view that is shown again has the values that it was left with.
        """

        def listed(v: Any) -> bool:
            return not isinstance(v, (str, bytes, Mapping)) and isinstance(v, Sequence)

        def view(v: Any, inner: bool) -> dict[str, Any]:
            what = "an inner view" if inner else "a view"
            own, others = (("listed", "note"), ("views", "list_toggle")) if inner else (("views", "list_toggle"), ("listed", "note"))
            more: Mapping[str, Any] = {}
            if isinstance(v, Mapping):
                for key in others:
                    if key in v:
                        raise SceneError(f"views-control: {what} has the key {key}, which only {'a' if inner else 'an inner'} view has")
                if not {"panel", "body"} <= set(v) or not set(v) <= {"panel", "body", "toggle", "off", *own}:
                    raise SceneError(
                        f"views-control: {what} has the keys {sorted(v)}, not panel, body, toggle, off, {own[0]}, and {own[1]}"
                    )
                panel, body, toggle, off, nested, more = v["panel"], v["body"], v.get("toggle"), v.get("off"), v.get("views"), v
            elif listed(v) and len(v) == 3 and inner:
                raise SceneError(f"views-control: the inner view {v!r} has inner views of its own")
            elif listed(v) and len(v) in ((2,) if inner else (2, 3)):
                panel, body, toggle, off, nested = v[0], v[1], None, None, v[2] if len(v) == 3 else None
            else:
                pairs = "a (panel, body) pair" if inner else "a (panel, body) pair or a (panel, body, inner views) triple"
                raise SceneError(f"views-control: {what} is {v!r}, not {pairs}")
            out: dict[str, Any] = {
                "panel": _check_id(panel, f"views-control: the panel of {what}"),
                "body": _check_id(_id(body), f"views-control: the body of {what}"),
            }
            if toggle is not None:
                out["toggle"] = _input_ref(toggle, f"views-control: the toggle of {what}")["input"]
            if off is not None:
                if not listed(off):
                    raise SceneError(f"views-control: the off of {what} is {off!r}, not a list of toggles")
                out["off"] = [_input_ref(t, f"views-control: the off of {what}")["input"] for t in off]
            if nested is not None:
                if not listed(nested):
                    raise SceneError(
                        f"views-control: the inner views of panel {out['panel']!r} are {nested!r}, not a list of (panel, body) pairs"
                    )
                if len(nested) == 0:
                    raise SceneError(f"views-control: the view of panel {out['panel']!r} has 0 inner views, not one or more")
                out["views"] = [view(w, True) for w in nested]
            if not isinstance(more.get("listed", False), bool):
                raise SceneError(
                    f"views-control: the listed of the inner view of panel {out['panel']!r} is {more['listed']!r}, not true or false"
                )
            if more.get("listed", False):
                out["listed"] = True
            if "note" in more:
                if "listed" not in out:
                    raise SceneError(f"views-control: the inner view of panel {out['panel']!r} has a note and is not listed")
                out["note"] = _text(more["note"], "views-control: the note of an inner view")
            if "list_toggle" in more:
                switch = more["list_toggle"]
                if not isinstance(switch, Mapping) or set(switch) != {"input", "label"}:
                    raise SceneError(f"views-control: the list_toggle of a view is {switch!r}, not an input and a label")
                out["list_toggle"] = {
                    **_input_ref(switch["input"], "views-control: the list_toggle of a view"),
                    "label": _text(switch["label"], "views-control: the label of the list_toggle of a view"),
                }
            return out

        if not listed(views):
            raise SceneError(f"views-control: the views are {views!r}, not a list of (panel, body) pairs")
        out = [view(v, False) for v in views]
        if len(out) < 2:
            raise SceneError(f"views-control: a views control has {len(out)} views, not two or more")
        self._controls.append({"kind": "views", "label": _text(label, "a views label"), "views": out})

    def playback(self) -> None:
        """The playback, bound to the clock."""
        self._controls.append({"kind": "playback"})

    def readout(self, place: str, *parts: Any) -> None:
        """A readout made of strings, inputs, channels, attributes, or part dicts (section 2.9 and rule `timeline-parts`)."""
        _enum(place, ("caption", "panel"), "control: a readout place")
        self._readouts.append({"place": place, "parts": [_text_part(p) for p in parts]})

    def step(self, id: str, at: float | None = None, *, value: float | None = None, label: str | None = None) -> str:
        """A step, a named time ``at`` of the timeline at which a presentation stops (rule `steps`).

        A step is placed by ``value``, a value of the clock channel, in place of ``at`` on an epoch clock with a ``range``, which is
        declared before the step. Its time is then the first time of the timeline at which the clock shows this value, e.g. the day of
        a flyby on a clock in days.
        """
        _check_id(id, "a step id")
        if any(st["id"] == id for st in self._steps):
            raise SceneError(f"steps: step {id!r} is declared twice")
        if (at is None) == (value is None):
            raise SceneError(f"steps: step {id!r} has {'neither a time nor' if at is None else 'both a time and'} a clock value")
        if value is not None:
            at = self._time_of_value(_finite(value, f"steps: the clock value of step {id!r}"), f"step {id!r}")
        spec: dict[str, Any] = {"id": id, "at": _finite(at, f"steps: the time of step {id!r}")}
        if self._steps and spec["at"] < self._steps[-1]["at"]:
            raise SceneError(f"steps: step {id!r} at {spec['at']} comes before step {self._steps[-1]['id']!r} at {self._steps[-1]['at']}")
        if label is not None:
            spec["label"] = _text(label, "a step label")
        self._steps.append(spec)
        return id

    def _time_of_value(self, value: float, what: str) -> float:
        clock = self._clock
        if clock is None or clock["mode"] != "epoch":
            raise SceneError(f"steps: {what} is placed by a clock value, and the scene does not have an epoch clock yet")
        if "range" not in clock:
            raise SceneError(f"steps: {what} is placed by a clock value, and the clock has keyframes in place of a range")
        a, b = clock["range"]
        if not min(a, b) <= value <= max(a, b):
            raise SceneError(f"steps: {what} is placed at the clock value {value}, outside the clock range [{a}, {b}]")
        return 0.0 if a == b else clock.get("seconds", 8.0) * (value - a) / (b - a)

    def text(self, text: Any, at: Sequence[float], **style: Any) -> None:
        """A text overlay over the whole panel area at the fractions ``at = (fx, fy)`` of its width and height.

        ``style`` takes the ``align``, ``baseline``, ``size``, ``color``, ``weight``, ``linespacing``, ``box``, and ``opacity`` of a
        label.
        """
        if extra := set(style) - {"align", "baseline", "size", "color", "weight", "linespacing", "box", "opacity"}:
            raise SceneError(f"timeline: a text overlay has unknown keys {sorted(extra)}")
        out: dict[str, Any] = {"kind": "text", "text": _text_parts(text, "a text overlay"), "at": _pair(at, "the place of a text overlay")}
        _text_style(style, "a text overlay", out)
        self._overlays.append(out)

    def legend(
        self,
        entries: Sequence[Mapping[str, Any]],
        at: Sequence[float],
        *,
        columns: int | None = None,
        size: float | None = None,
        color: str | None = None,
        align: str | None = None,
        baseline: str | None = None,
        opacity: Any = None,
        handle_length: float | None = None,
        handle_pad: float | None = None,
        column_spacing: float | None = None,
    ) -> None:
        """A legend overlay of :func:`entry` items at the fractions ``at = (fx, fy)`` of the panel area, ``columns`` entries a row.
        ``handle_length``, ``handle_pad``, and ``column_spacing`` are matplotlib's ``handlelength``,
        ``handletextpad``, and ``columnspacing``, in units of the text size, by default 2, 0.8, and 2."""
        out: dict[str, Any] = {"kind": "legend", "at": _pair(at, "the place of a legend"), "entries": [_entry(e) for e in entries]}
        if columns is not None:
            out["columns"] = _integer(columns, "timeline: the columns of a legend")
            if out["columns"] < 1:
                raise SceneError(f"timeline: a legend has {out['columns']} columns, fewer than one")
        for key, value in (("handle_length", handle_length), ("handle_pad", handle_pad), ("column_spacing", column_spacing)):
            if value is not None:
                out[key] = _finite(value, f"timeline: the {key} of a legend")
                if out[key] < 0:
                    raise SceneError(f"timeline: the {key} of a legend is {out[key]}, not a nonnegative length")
        _text_style(
            {k: v for k, v in (("size", size), ("color", color), ("align", align), ("baseline", baseline)) if v is not None},
            "a legend",
            out,
        )
        if opacity is not None:
            out["opacity"] = _opacity(opacity, "the opacity of a legend")
        self._overlays.append(out)

    def to_document(self) -> dict[str, Any]:
        """The scene document, ``scene.tys``, as a plain dict that does not share any object with the scene."""
        if self._clock is None:
            raise SceneError("clock: the scene does not have a clock")
        if not self._panels:
            raise SceneError("panel: the scene does not have a panel")
        if self.light is not None:
            if self.light not in self._bodies:
                raise SceneError(f"light: the light is body {self.light!r}, which is not declared")
            if "hidden" in (self._bodies[self.light].get("before"), self._bodies[self.light].get("after")):
                raise SceneError(f"light: the light is body {self.light!r}, which can be hidden")
        doc: dict[str, Any] = {"format": "tycho-scene", "version": "0.6"}
        layers = [layer for panel in self._panels.values() if "kind" not in panel for layer in panel["layers"]]
        requires = [
            f
            for f, used in (
                ("layers.arrows", any(layer["kind"] == "arrow" for layer in layers)),
                ("layers.read_from", any(layer.get("read_from") == "reference" for layer in layers)),
                ("layers.trail_origins", any(layer.get("trail_origins") == "clock" for layer in layers)),
                ("layers.inset_box", any(layer["kind"] == "inset_box" for layer in layers)),
                (
                    "frames.origin_channel",
                    any(
                        isinstance(x, Mapping) and "channel" in x
                        for f in self._frames.values()
                        if isinstance(f.get("origin"), list)
                        for x in f["origin"]
                    ),
                ),
                ("clock.keyframes", "keyframes" in self._clock),
                ("layers.clock", any("clock" in layer for layer in layers)),
                (
                    "camera.keyframes",
                    any("keyframes" in c and c["kind"] == "2d" for c in (panel.get("camera") or {} for panel in self._panels.values())),
                ),
                (
                    "camera.keyframes_3d",
                    any("keyframes" in c and c["kind"] == "3d" for c in (panel.get("camera") or {} for panel in self._panels.values())),
                ),
                ("layers.label", any(layer["kind"] == "label" for layer in layers)),
                ("layers.points", any(layer["kind"] == "points" for layer in layers)),
                ("inputs.number", any(spec["kind"] == "number" for spec in self._inputs.values())),
                ("inputs.points_2d", any(spec["kind"] == "points_2d" for spec in self._inputs.values())),
                ("layers.morph", any(layer["kind"] == "morph" for layer in layers)),
                ("layers.surface", any(layer["kind"] == "surface" for layer in layers)),
                ("layers.stars", any(layer["kind"] == "stars" for layer in layers)),
                ("controls.action", any(c["kind"] == "action" for c in self._controls)),
                ("controls.views", any(c["kind"] == "views" for c in self._controls)),
                ("controls.inner_views", any("views" in v for c in self._controls if c["kind"] == "views" for v in c["views"])),
                ("controls.view_toggles", any("toggle" in v for c in self._controls if c["kind"] == "views" for v in c["views"])),
                (
                    "controls.view_list",
                    any(
                        "list_toggle" in v or any("listed" in w for w in v.get("views", []))
                        for c in self._controls
                        if c["kind"] == "views"
                        for v in c["views"]
                    ),
                ),
                ("panels.parameters", any("kind" in panel for panel in self._panels.values())),
                ("bodies.radius", any("radius" in b for b in self._bodies.values())),
                ("bodies.trajectory", any("trajectory" in b for b in self._bodies.values())),
                ("bodies.light", self.light is not None),
                ("parts.date", _has_date([self._readouts, list(self._panels.values()), self._overlays])),
                ("trajectory_sets.interpolation", any(ts.interpolation != "linear" for ts in self._sets.values())),
                ("channels.uniform", any(ts.uniform for ts in self._sets.values())),
                ("frames.pair", any("pair" in f for f in self._frames.values())),
            )
            if used
        ]
        if requires:
            doc["requires"] = requires
        doc["generator"] = f"pytycho {__version__}"
        if self.title is not None:
            doc["title"] = self.title
        if self.theme is not None:
            doc["theme"] = self.theme
        doc["frames"] = self._frames
        if self._bodies:
            doc["bodies"] = self._bodies
        if self.light is not None:
            doc["light"] = self.light
        doc["trajectory_sets"] = {}
        for ts in self._sets.values():
            spec: dict[str, Any] = {}
            if ts.label is not None:
                spec["label"] = ts.label
            spec["frame"] = ts.frame
            if ts.tags:
                spec["tags"] = ts.tags
            if ts.attrs:
                spec["attrs"] = ts.attrs
            spec["trajectories"] = len(ts.positions)
            if ts.labels:
                spec["labels"] = ts.labels
            spec.update({"offsets": f"{ts.id}/offsets", "positions": f"{ts.id}/positions"})
            if ts.positions and ts.channels[0]:
                spec["channels"] = {
                    n: {
                        **(
                            {"start": ts.uniform[n][0], "step": ts.uniform[n][1]} if n in ts.uniform else {"array": f"{ts.id}/channels/{n}"}
                        ),
                        **ts.channel_info.get(n, {}),
                    }
                    for n in ts.channels[0]
                }
            if ts.interpolation != "linear":
                spec["interpolation"] = ts.interpolation
            if ts.positions and ts.parameters[0]:
                spec["parameters"] = {n: {"array": f"{ts.id}/parameters/{n}", **ts.parameter_info.get(n, {})} for n in ts.parameters[0]}
            spec["periodic"] = ts.periodic
            doc["trajectory_sets"][ts.id] = spec
        if self._inputs:
            doc["inputs"] = self._inputs
        doc["clock"] = self._clock
        doc["panels"] = self._panels
        if self._controls:
            doc["controls"] = self._controls
        if self._readouts:
            doc["readouts"] = self._readouts
        shown = dict(self._shown)
        layout = self._layout
        if layout is None:
            if not shown:
                shown = {pid: {"panel": pid} for pid in self._panels}
            ids = list(shown)
            layout = _node(ids[-1])
            for j in range(len(ids) - 2, -1, -1):
                layout = split("row", 1.0 / (len(ids) - j), ids[j], layout)
        else:
            for leaf in _leaves(layout):
                if leaf not in shown and leaf in self._panels:
                    shown[leaf] = {"panel": leaf}
        doc["initial"] = {"inputs": {}, "clock": {"channel": self._clock["channels"][0]}, "panels": shown, "layout": layout}
        if self._steps:
            doc["steps"] = self._steps
        if self._overlays:
            doc["overlays"] = self._overlays
        failures = self._check(doc)
        if failures:
            raise SceneError("scene: the scene breaks these rules:\n" + "\n".join(f"  {f}" for f in failures))
        return copy.deepcopy(doc)

    def _check(self, doc: dict[str, Any]) -> list[str]:
        failures: list[str] = []
        if not self._sets:
            failures.append("trajectory-set: the scene does not have a trajectory set")
        for ts in self._sets.values():
            if not ts.positions:
                failures.append(f"two-samples: trajectory set {ts.id!r} does not have a trajectory")
            elif ts.kept is not None:
                failures += self._check_kept(ts)
        failures += self._check_clock_channels(doc["clock"])
        failures += self._check_lagrange(doc["clock"])
        failures += self._check_tracks(doc["clock"])
        tree: FrameTree | None
        try:
            tree = self._tree()
            for fid in self._frames:
                tree.requirements(fid, tree.root)
        except ValueError as exc:
            failures.append(str(exc))
            tree = None
        for panel in self._panels.values():
            for layer in panel["layers"]:
                if "frame" in layer.get("clock", {}):
                    failures += self._angle_problems(layer["clock"], tree)
        choices = {k: v["values"] for k, v in self._inputs.items() if v["kind"] == "choice"}

        def combos(used: set[str]) -> list[dict[str, str]]:
            keys = sorted(used)
            return (
                [{k: choices[k][j] for k, j in zip(keys, combo, strict=True)} for combo in np.ndindex(*[len(choices[k]) for k in keys])]
                if keys
                else [{}]
            )

        panel_ok: dict[str, bool] = {}
        for pid, panel in self._panels.items():
            if "kind" in panel:
                failures += self._check_parameter_panel(pid, panel, combos)
                continue
            broken = self._check_references(pid, panel)
            failures += broken
            panel_ok[pid] = not broken
            if broken:
                continue
            for values in combos(self._choices_of(panel)):
                failures += self._check_panel(pid, panel, values, tree, doc["clock"])
        failures += self._check_state(doc["initial"])
        for control in self._controls:
            failures += self._check_control(control, combos)
        for readout in self._readouts:
            failures += self._check_readout(readout, doc["initial"], panel_ok, combos)
        for overlay in self._overlays:
            for e in overlay.get("entries", []) if overlay["kind"] == "legend" else []:
                spec = self._inputs.get(e.get("toggle")) if "toggle" in e else {"kind": "toggle"}
                if spec is None or spec["kind"] != "toggle":
                    failures.append(f"legend: an entry of a legend names {e['toggle']!r} as its toggle, which is not a declared toggle")
                elif spec.get("scope") == "per_panel":
                    failures.append(f"legend: an entry of a legend names toggle {e['toggle']!r}, whose scope is per_panel, not shared")
            if overlay["kind"] == "text" and isinstance(overlay["text"], list):
                failures += self._check_readout({"place": "caption", "parts": overlay["text"]}, doc["initial"], panel_ok, combos)
        clock = doc["clock"]
        length = clock.get("seconds", 8.0 * clock.get("revolutions", 1))
        for st in self._steps:
            if not 0.0 <= st["at"] <= length:
                failures.append(f"steps: step {st['id']!r} is at {st['at']} s, outside the loop of [0, {length}] s")
        return sorted(set(failures))

    def _angle_problems(self, own: Mapping[str, Any], tree: FrameTree | None) -> list[str]:
        frame = self._frames.get(own["frame"])
        if frame is None or "pair" not in frame or "at" in frame["pair"]:
            return [f"layer-clock: the clock of a layer reads the angle of frame {own['frame']!r}, which is not a moving pair frame"]
        if "since" not in own or tree is None:
            return []
        try:
            start, stop = tree.pair_span(own["frame"])
        except ValueError as exc:
            return [str(exc)]
        if not start <= own["since"] <= stop:
            return [
                f"pair-angle: the since {own['since']} of a layer clock is outside the span [{start}, {stop}] of frame {own['frame']!r}"
            ]
        return []

    def _tree(self) -> FrameTree:
        clock = self._clock
        time = clock["channels"][0] if clock is not None and clock.get("mode") == "epoch" else None
        return FrameTree(self._frames, self._bodies, self._sets, time)

    def _check_tracks(self, clock: Mapping[str, Any]) -> list[str]:
        out = []
        for bid, body in self._bodies.items():
            if "trajectory" not in body:
                continue
            where = f"body-trajectory: body {bid!r} moves along trajectory set {body['trajectory']['set']!r}"
            ts = self._sets.get(body["trajectory"]["set"])
            if clock.get("mode") != "epoch":
                out.append(f"body-trajectory: body {bid!r} has a trajectory, and the clock is not in epoch mode")
            elif clock["channels"][0] == INDEX:
                out.append(f"body-trajectory: body {bid!r} has a trajectory, and the first clock channel is {INDEX}")
            elif ts is None:
                out.append(f"{where}, which is not declared")
            elif body["trajectory"]["member"] >= len(ts.positions):
                out.append(f"{where}, which has {len(ts.positions)} trajectories, and not member {body['trajectory']['member']}")
            elif missing := [c for c in clock["channels"] if c != INDEX and c not in ts.channels[0]]:
                out.append(f"{where}, which lacks clock channels {missing}")
        return out

    def _check_lagrange(self, clock: Mapping[str, Any]) -> list[str]:
        out = []
        for ts in self._sets.values():
            if ts.interpolation != "lagrange-8" or not ts.positions:
                continue
            if ts.periodic:
                out.append(f"lagrange-8: trajectory set {ts.id!r} is read through 8 samples and is periodic")
            if short := [i for i, p in enumerate(ts.positions) if len(p) < 8]:
                out.append(f"lagrange-8: trajectory set {ts.id!r} is read through 8 samples, and trajectories {short} have fewer than 8")
            if stored := [c for c in clock["channels"] if c != INDEX and c in ts.channels[0] and c not in ts.uniform]:
                out.append(
                    f"lagrange-8: trajectory set {ts.id!r} is read through 8 samples, and its clock channels {stored} are not uniform"
                )
        return out

    def _check_kept(self, ts: TrajectorySet) -> list[str]:
        kept = ts.kept or []
        if len(kept) != len(ts.positions):
            return [f"two-samples: trajectory set {ts.id!r} has kept indices for {len(kept)} trajectories, not {len(ts.positions)}"]
        out = []
        for i, (k, p) in enumerate(zip(kept, ts.positions, strict=True)):
            if len(k) < 2 or k[0] != 0 or k[-1] != len(p) - 1 or np.any(np.diff(k) <= 0) or np.any(k < 0):
                out.append(
                    f"two-samples: trajectory set {ts.id!r}: the kept indices of trajectory {i} are not strictly increasing from 0 "
                    f"to {len(p) - 1}"
                )
        return out

    def _check_clock_channels(self, clock: Mapping[str, Any]) -> list[str]:
        out = []
        for name in clock["channels"]:
            if name == INDEX:
                continue
            for ts in self._sets.values():
                if not ts.positions or name not in ts.channels[0] or name in ts.uniform:
                    continue
                dtype = self._channel_dtype(ts, name)
                for i, c in enumerate(ts._stored()[1]):
                    stored = c[name].astype(dtype).astype(np.float64)
                    d = np.diff(stored)
                    if not (np.all(d > 0) or np.all(d < 0)):
                        out.append(
                            f"monotone-clock-channel: clock channel {name!r} of trajectory set {ts.id!r} is not strictly monotone "
                            f"along trajectory {i}"
                        )
                    elif not np.isfinite(stored[-1] - stored[0]):
                        out.append(
                            f"monotone-clock-channel: clock channel {name!r} of trajectory set {ts.id!r} has an infinite span along "
                            f"trajectory {i}"
                        )
        return out

    def _channel_dtype(self, ts: TrajectorySet, name: str) -> str:
        if name in ts.channel_dtypes:
            return ts.channel_dtypes[name]
        if ts.dtype == "float64" or self._clock is None or name not in self._clock_names():
            return ts.dtype
        for c in ts._stored()[1]:
            exact = c[name]
            rounded = exact.astype(np.float32).astype(np.float64)
            d = np.diff(rounded)
            if not (np.all(d > 0) or np.all(d < 0)):
                return "float64"
            error = np.abs(rounded - exact)
            if np.any(np.maximum(error[:-1], error[1:]) > 0.01 * np.abs(np.diff(exact))):
                return "float64"
        return ts.dtype

    def _clock_names(self) -> set[str]:
        names = set(self._clock["channels"]) if self._clock is not None else set()
        for panel in self._panels.values():
            for layer in panel["layers"]:
                if "clock" in layer:
                    names.add(layer["clock"]["channel"])
        return names

    def _check_input(self, iid: Any, kind: str | None, what: str) -> list[str]:
        spec = self._inputs.get(iid)
        if spec is None:
            return [f"{what} names {iid!r}, which is not an input"]
        if kind is not None and spec["kind"] != kind:
            return [f"{what} names {iid!r}, which is a {spec['kind']}, not a {kind}"]
        return []

    def _check_text(self, text: Any, what: str) -> list[str]:
        out = []
        for part in text if isinstance(text, list) else []:
            if isinstance(part, Mapping) and "input" in part:
                out += self._check_input(part["input"], None, f"control: {what}")
                kind = self._inputs.get(part["input"], {}).get("kind")
                if "date" in part and kind not in (None, "number", "parameter"):
                    out.append(f"date: {what} gives a date to the {kind} input {part['input']!r}, whose value is not a number")
        return out

    def _check_query(self, query: Mapping[str, Any], what: str) -> list[str]:
        if "set" in query:
            return [] if query["set"] in self._sets else [f"{what} names {query['set']!r}, which is not a trajectory set"]
        out = []
        for value in query["tags"].values():
            if isinstance(value, Mapping):
                out += self._check_input(value["input"], "choice", what)
        return out

    def _check_references(self, pid: str, panel: Mapping[str, Any]) -> list[str]:
        out = []
        where = f"panel {pid!r}"
        if isinstance(panel["frame"], Mapping):
            out += self._check_input(panel["frame"]["input"], "choice", f"panel: the frame of {where}")
            for value in self._inputs.get(panel["frame"]["input"], {}).get("values", []):
                if value not in self._frames:
                    out.append(f"panel: the frame of {where} can be {value!r}, which is not a frame")
        elif panel["frame"] not in self._frames:
            out.append(f"panel: {where} displays {panel['frame']!r}, which is not a frame")
        if "wide" in panel.get("camera", {}):
            iid = panel["camera"]["wide"]["input"]
            spec = self._inputs.get(iid)
            if spec is None or spec["kind"] != "toggle":
                out.append(f"camera-wide: the camera of {where} names {iid!r}, which is not a declared toggle")
            elif spec.get("scope") == "per_panel":
                out.append(f"camera-wide: the camera of {where} names toggle {iid!r}, whose scope is per_panel, not shared")
        out += self._check_query(panel["reference"]["sets"], f"set-query: the reference trajectory of {where}")
        if "input" in panel["reference"]["member"]:
            out += self._check_input(panel["reference"]["member"]["input"], "parameter", f"members: the reference trajectory of {where}")
        for layer in panel["layers"]:
            if "visible" in layer:
                out += self._check_input(layer["visible"]["input"], "toggle", f"visible: a layer of {where}")
            if layer["kind"] == "trajectories":
                out += self._check_query(layer["sets"], f"set-query: a trajectories layer of {where}")
                if isinstance(layer["members"], Mapping) and "input" in layer["members"]:
                    out += self._check_input(layer["members"]["input"], "parameter", f"members: a trajectories layer of {where}")
                if "highlight" in layer:
                    broken = self._check_input(layer["highlight"]["input"], "parameter", f"panel: a highlight of {where}")
                    out += broken
                color = layer.get("color")
                if isinstance(color, Mapping) and isinstance(color.get("colormap"), Mapping):
                    out += self._check_colormap(color["colormap"], where)
            elif layer["kind"] == "arrow":
                out += self._check_query(layer["sets"], f"set-query: an arrow layer of {where}")
                if isinstance(layer["members"], Mapping) and "input" in layer["members"]:
                    out += self._check_input(layer["members"]["input"], "parameter", f"members: an arrow layer of {where}")
            elif layer["kind"] == "inset_box":
                target = self._panels.get(layer["panel"])
                if target is None:
                    out.append(f"inset-box: an inset box layer of {where} names {layer['panel']!r}, which is not a declared panel")
                elif layer["panel"] == pid:
                    out.append(f"inset-box: an inset box layer of {where} names its own panel")
                elif "kind" in target:
                    out.append(f"inset-box: an inset box layer of {where} names panel {layer['panel']!r}, which is a parameter panel")
                elif (target.get("camera") or {"kind": "2d"})["kind"] != "2d":
                    out.append(f"inset-box: an inset box layer of {where} names panel {layer['panel']!r}, whose camera is not a 2d camera")
            elif layer["kind"] == "body" and layer["body"] not in self._bodies:
                out.append(f"body-layer: {where} displays {layer['body']!r}, which is not a body")
            elif layer["kind"] == "body" and layer.get("true_size") and "radius" not in self._bodies[layer["body"]]:
                out.append(f"true-size: a true_size layer of {where} displays {layer['body']!r}, which does not have a radius")
            elif layer["kind"] == "body" and layer.get("trail_origins") == "clock" and "trajectory" not in self._bodies[layer["body"]]:
                out.append(
                    f"trail-origins: a trail_origins clock layer of {where} displays {layer['body']!r}, which does not have a trajectory"
                )
            elif layer["kind"] == "points":
                out += self._check_query(layer["sets"], f"set-query: a points layer of {where}")
                if isinstance(layer["members"], Mapping) and "input" in layer["members"]:
                    out += self._check_input(layer["members"]["input"], "parameter", f"members: a points layer of {where}")
                color = layer.get("marker", {}).get("color")
                if isinstance(color, Mapping) and isinstance(color.get("colormap"), Mapping):
                    out += self._check_colormap(color["colormap"], where)
            elif layer["kind"] == "label":
                at = layer["at"]
                if "sets" in at:
                    out += self._check_query(at["sets"], f"set-query: a label of {where}")
                if "frame" in at and at["frame"] not in self._frames:
                    out.append(f"label: a label of {where} has a point in {at['frame']!r}, which is not a frame")
                out += self._check_text(layer["text"], f"a label of {where}")
            elif layer["kind"] == "axes":
                for title in layer.get("titles", []):
                    out += self._check_text(title, f"an axes title of {where}")
            elif layer["kind"] == "morph":
                if isinstance(layer.get("period"), Mapping):
                    out += self._check_input(layer["period"]["input"], "number", f"morph: a morph period of {where}")
                for item in layer["items"]:
                    if "visible" in item:
                        out += self._check_input(item["visible"]["input"], "toggle", f"visible: a morph item of {where}")
            elif layer["kind"] == "stars":
                out += self._check_stars(layer, where)
            elif layer["kind"] == "surface":
                src = layer["source"]
                if src["kind"] == "grid":
                    if src["array"] not in self._arrays:
                        out.append(f"surface: {where} names grid array {src['array']!r}, which was not added to the scene")
                    elif len(shape := self._arrays[src["array"]][0].shape) != 2 or min(shape) < 2:
                        out.append(f"surface: grid array {src['array']!r} must have at least 2x2 samples, got {shape}")
                else:
                    out += self._check_input(src["poles"]["input"], "points_2d", f"surface: poles of {where}")
                    if "zeros" in src:
                        out += self._check_input(src["zeros"]["input"], "points_2d", f"surface: zeros of {where}")
                    out += self._check_rational_defaults(src, where)
                    if "gain" in src and isinstance(src["gain"], Mapping):
                        out += self._check_input(src["gain"]["input"], "number", f"surface: gain of {where}")
                    if "period" in src and isinstance(src["period"], Mapping):
                        out += self._check_input(src["period"]["input"], "number", f"surface: period of {where}")
                if isinstance(layer.get("scale"), Mapping):
                    sc_iid = layer["scale"]["input"]
                    out += self._check_input(sc_iid, "choice", f"surface: scale of {where}")
                    if sc_iid in self._inputs and any(v not in ("linear", "log") for v in self._inputs[sc_iid].get("values", [])):
                        out.append(f"surface: {where} scale choice {sc_iid!r} may only contain 'linear' or 'log'")
                if "roc" in layer and "visible" in layer["roc"]:
                    out += self._check_input(layer["roc"]["visible"]["input"], "toggle", f"visible: roc of {where}")
                if "markers" in layer and "visible" in layer["markers"]:
                    out += self._check_input(layer["markers"]["visible"]["input"], "toggle", f"visible: markers of {where}")
                if "slices" in layer:
                    if "continuous" in layer["slices"] and "visible" in layer["slices"]["continuous"]:
                        out += self._check_input(
                            layer["slices"]["continuous"]["visible"]["input"], "toggle", f"visible: continuous slice of {where}"
                        )
                    if "discrete" in layer["slices"]:
                        ds = layer["slices"]["discrete"]
                        if "visible" in ds:
                            out += self._check_input(ds["visible"]["input"], "toggle", f"visible: discrete slice of {where}")
                        if "count" in ds and isinstance(ds["count"], Mapping):
                            out += self._check_input(ds["count"]["input"], "number", f"surface: discrete slice count of {where}")
        rule, targets = _camera_targets(panel)
        for target in targets:
            if "body" in target:
                if target["body"] not in self._bodies:
                    out.append(f"{rule}: a camera keyframe of {where} follows body {target['body']!r}, which is not declared")
                continue
            i = target["layer"]
            if i >= len(panel["layers"]):
                out.append(f"{rule}: a camera keyframe of {where} follows layer {i}, past its {len(panel['layers'])} layers")
            elif panel["layers"][i]["kind"] != "trajectories":
                out.append(
                    f"{rule}: a camera keyframe of {where} follows layer {i}, which is a {panel['layers'][i]['kind']} "
                    "layer, not a trajectories layer"
                )
        return out

    def _check_colormap(self, cmap: Mapping[str, Any], where: str) -> list[str]:
        what = f"panel: a colormap of {where}"
        broken = self._check_input(cmap["input"], "choice", what)
        if broken:
            return broken
        values = self._inputs[cmap["input"]]["values"]
        out = []
        if missing := [v for v in values if v not in cmap["map"]]:
            out.append(f"{what} keyed on {cmap['input']!r} does not name a colormap for {missing}")
        if extra := [k for k in cmap["map"] if k not in values]:
            out.append(f"{what} keyed on {cmap['input']!r} maps {extra}, which are not its values")
        return out

    def _choices_of(self, panel: Mapping[str, Any]) -> set[str]:
        used = set()
        if isinstance(panel["frame"], Mapping):
            used.add(panel["frame"]["input"])
        for layer in panel["layers"]:
            target = self._panels.get(layer["panel"]) if layer["kind"] == "inset_box" else None
            if target is not None and isinstance(target.get("frame"), Mapping):
                used.add(target["frame"]["input"])
        queries = [layer["sets"] for layer in panel["layers"] if layer["kind"] in ("trajectories", "arrow", "points")]
        queries += [layer["at"]["sets"] for layer in panel["layers"] if layer["kind"] == "label" and "sets" in layer["at"]]
        for query in [panel["reference"]["sets"], *queries]:
            used |= self._choices_in(query)
        return used

    def _choices_in(self, query: Mapping[str, Any]) -> set[str]:
        return {v["input"] for v in query.get("tags", {}).values() if isinstance(v, Mapping)}

    def _check_state(self, state: Mapping[str, Any]) -> list[str]:
        out = []

        def held(values: Mapping[str, Any], where: str, scope: str) -> None:
            for iid, value in values.items():
                spec = self._inputs.get(iid)
                if spec is None:
                    out.append(f"state: {where} sets {iid!r}, which is not an input")
                    continue
                if scope == "per_panel" and spec["scope"] == "shared":
                    out.append(f"input-scope: {where} sets {iid!r}, which is shared and never read there")
                if spec["kind"] == "choice" and value not in spec["values"]:
                    out.append(f"input: {where} sets choice {iid!r} to {value!r}, which is not one of its values")
                elif spec["kind"] == "parameter" and (isinstance(value, bool) or not isinstance(value, (int, float))):
                    out.append(f"input: {where} sets parameter input {iid!r} to {value!r}, which is not a number")
                elif spec["kind"] == "number" and (
                    isinstance(value, bool)
                    or not isinstance(value, (int, float))
                    or not float(spec["min"]) <= float(value) <= float(spec["max"])
                ):
                    out.append(f"input: {where} sets number input {iid!r} to {value!r}, outside [{spec['min']}, {spec['max']}]")
                elif spec["kind"] == "toggle" and not isinstance(value, bool):
                    out.append(f"input: {where} sets toggle {iid!r} to {value!r}, which is not a boolean")
                elif spec["kind"] == "points_2d":
                    try:
                        _check_points2d_list(value, f"{where} input {iid!r}", spec.get("min_points", 0), spec.get("max_points", 6))
                    except SceneError as exc:
                        out.append(str(exc))

        held(state.get("inputs", {}), "the initial state", "shared")
        for sid, shown_panel in state["panels"].items():
            if shown_panel["panel"] not in self._panels:
                out.append(f"state: shown panel {sid!r} shows {shown_panel['panel']!r}, which is not a declared panel")
            elif "camera" in shown_panel and not _offers_camera_switch(self._panels[shown_panel["panel"]]):
                out.append(
                    f"state: shown panel {sid!r} has the camera {shown_panel['camera']!r}, but its declared panel "
                    f"{shown_panel['panel']!r} leaves the camera switch out"
                )
            held(shown_panel.get("inputs", {}), f"shown panel {sid!r}", "per_panel")

        shown = _leaves(state["layout"])
        for sid in shown:
            if sid not in state["panels"]:
                out.append(f"state: the layout shows {sid!r}, which is not a shown panel")
        for sid in state["panels"]:
            if sid not in shown:
                out.append(f"state: the layout does not show panel {sid!r}")
        if len(set(shown)) != len(shown):
            out.append("state: the layout shows a panel twice")
        return out

    def _match(self, query: Mapping[str, Any], values: Mapping[str, str]) -> list[TrajectorySet]:
        if "set" in query:
            return [self._sets[query["set"]]] if query["set"] in self._sets else []
        want = {k: values[v["input"]] if isinstance(v, Mapping) else v for k, v in query["tags"].items()}
        return [ts for ts in self._sets.values() if ts.positions and all(ts.tags.get(k) == v for k, v in want.items())]

    def _reference_of(self, panel: Mapping[str, Any], values: Mapping[str, str], where: str) -> tuple[list[TrajectorySet], list[str]]:
        references = self._match(panel["reference"]["sets"], values)
        if len(references) > 1:
            return references, [
                (
                    f"set-query: {where}: the reference trajectory's set query matches the trajectory sets {[t.id for t in references]}, "
                    "where one is needed"
                )
            ]
        return references, []

    def _check_panel(
        self, pid: str, panel: Mapping[str, Any], values: Mapping[str, str], tree: FrameTree | None, clock: Mapping[str, Any]
    ) -> list[str]:
        out = []
        frame = values[panel["frame"]["input"]] if isinstance(panel["frame"], Mapping) else panel["frame"]
        where = f"panel {pid!r} with {dict(values)}" if values else f"panel {pid!r}"

        def through(ts: TrajectorySet, src: str, what: str, body: str | None = None) -> None:
            if tree is None:
                return
            channels, attrs = tree.requirements(src, frame) if body is None else tree.body_requirements(body, frame)
            missing = sorted(channels - set(ts.channels[0]) - {INDEX}) + sorted(attrs - set(ts.attrs))
            if missing:
                out.append(f"transform-channels: {where}: trajectory set {ts.id!r} lacks {missing} for {what} in frame {frame!r}")
                return
            for fid in _edges_used(tree, src, frame):
                scale = self._frames[fid].get("scale")
                if isinstance(scale, Mapping) and "attr" in scale:
                    if scale.get("factor", 1.0) * ts.attrs[scale["attr"]] + scale.get("offset", 0.0) == 0.0:
                        out.append(f"origin: {where}: the scale of frame {fid!r} is zero for trajectory set {ts.id!r}")
                elif isinstance(scale, Mapping) and "channel" in scale:
                    revolutions = range(-clock.get("revolutions", 1), clock.get("revolutions", 1)) if ts.periodic else range(1)
                    for i, c in enumerate(ts._stored()[1]):
                        stored = c[scale["channel"]].astype(ts.dtype).astype(np.float64)
                        advance = stored[-1] - stored[0]
                        values = np.concatenate([stored + j * advance for j in revolutions])
                        if not (np.all(values > 0.0) or np.all(values < 0.0)):
                            out.append(
                                f"origin: {where}: the scale of frame {fid!r} is zero or changes sign"
                                f" on trajectory {i} of trajectory set {ts.id!r}"
                            )
                            break

        def clocked(ts: TrajectorySet, what: str, layer: Mapping[str, Any] | None = None) -> None:
            own = layer.get("clock") if layer is not None else None
            if own is not None:
                name = own["channel"]
                if name == INDEX:
                    return
                if name not in ts.channels[0]:
                    out.append(
                        f"clock-channel-carried: {where}: trajectory set {ts.id!r}, {what}, lacks channel {name!r} of its layer's clock"
                    )
                    return
                dtype = self._channel_dtype(ts, name)
                for i, c in enumerate(ts._stored()[1]):
                    stored = c[name].astype(dtype).astype(np.float64)
                    d = np.diff(stored)
                    if not (np.all(d > 0) or np.all(d < 0)):
                        out.append(
                            f"monotone-clock-channel: {where}: the layer clock channel {name!r} of trajectory set {ts.id!r} is not "
                            f"strictly monotone along trajectory {i}"
                        )
                        break
                return
            missing = [c for c in clock["channels"] if c != INDEX and c not in ts.channels[0]]
            if missing:
                out.append(f"clock-channel-carried: {where}: trajectory set {ts.id!r}, {what}, lacks clock channels {missing}")
            if clock.get("revolutions", 1) > 1 and not ts.periodic:
                out.append(
                    f"revolutions: {where}: trajectory set {ts.id!r}, {what}, is not periodic, and the clock has "
                    f"{clock['revolutions']} revolutions"
                )

        def member(ts: TrajectorySet, ref: Any, what: str) -> None:
            if ref == "all" or "evenly_spaced" in ref:
                return
            if "index" in ref:
                if ref["index"] >= len(ts.positions):
                    out.append(
                        f"members: {where}: member index {ref['index']} of {what} is not below the trajectory count {len(ts.positions)} "
                        f"of trajectory set {ts.id!r}"
                    )
                return
            spec = self._inputs[ref["input"]]
            if spec["parameter"] != INDEX and spec["parameter"] not in ts.parameters[0]:
                out.append(
                    f"members: {where}: trajectory set {ts.id!r} lacks parameter {spec['parameter']!r} for parameter input {ref['input']!r}"
                )

        references, broken = self._reference_of(panel, values, where)
        out += broken
        if len(references) == 1:
            d = references[0]
            through(d, d.frame, "the reference trajectory")
            clocked(d, "the reference trajectory")
            member(d, panel["reference"]["member"], "the reference trajectory")
        for layer in panel["layers"]:
            if layer["kind"] == "trajectories":
                matched = self._match(layer["sets"], values)
                if len(matched) > 1:
                    out.append(
                        f"set-query: {where}: a trajectories layer's set query matches the trajectory sets "
                        f"{[t.id for t in matched]}, where one is needed"
                    )
                elif matched:
                    ts = matched[0]
                    if layer.get("read_from") != "reference":
                        through(ts, ts.frame, "its trajectories")
                    elif len(references) == 1:
                        through(references[0], ts.frame, f"a layer of trajectory set {ts.id!r} in the reference trajectory's context")
                    member(ts, layer["members"], "a trajectories layer")
                    if "highlight" in layer:
                        member(ts, layer["highlight"], "a highlight")
                    hides = (clock["mode"] == "epoch" or "clock" in layer) and "hidden" in (layer.get("before"), layer.get("after"))
                    if layer.get("reveal", "none") != "none" or _has_head(layer) or hides:
                        clocked(ts, "on which a reading is taken", layer)
                    head = layer.get("head")
                    if isinstance(head, Mapping) and "glow" in head:
                        name = head["glow"]["channel"]
                        if name != INDEX and name not in ts.channels[0]:
                            out.append(f"timeline: {where}: trajectory set {ts.id!r} lacks channel {name!r} for a head's glow")
                    out += _color_data(ts, layer.get("color"), where)
                    out += _sheet_data(ts, layer.get("sheet"), where)
            elif layer["kind"] == "arrow":
                matched = self._match(layer["sets"], values)
                if len(matched) > 1:
                    out.append(
                        f"set-query: {where}: an arrow layer's set query matches the trajectory sets {[t.id for t in matched]}, "
                        "where one is needed"
                    )
                elif matched:
                    ts = matched[0]
                    through(ts, ts.frame, "its arrows")
                    member(ts, layer["members"], "an arrow layer")
                    clocked(ts, "on which a reading is taken", layer)
                    if missing := [c for c in layer["vector"] if c not in ts.channels[0]]:
                        out.append(f"arrow: {where}: trajectory set {ts.id!r} lacks channels {missing} of an arrow layer's vector")
                    scale = layer.get("scale")
                    if isinstance(scale, Mapping) and scale["attr"] not in ts.attrs:
                        out.append(
                            f"transform-channels: {where}: trajectory set {ts.id!r} lacks attribute {scale['attr']!r} for an arrow "
                            "layer's scale"
                        )
            elif layer["kind"] == "inset_box" and len(references) == 1:
                target = self._panels[layer["panel"]]["frame"]
                target = values[target["input"]] if isinstance(target, Mapping) else target
                through(references[0], target, f"the inset box of panel {layer['panel']!r}")
            elif layer["kind"] == "body" and "trajectory" in self._bodies[layer["body"]]:
                if tree is not None:
                    try:
                        tree.body_requirements(layer["body"], frame)
                    except ValueError as exc:
                        rule, _, message = str(exc).partition(": ")
                        out.append(f"{rule}: {where}: {message}")
            elif layer["kind"] == "body" and len(references) == 1:
                d = references[0]
                through(d, self._bodies[layer["body"]]["frame"], f"body {layer['body']!r}", layer["body"])
            elif layer["kind"] == "points":
                matched = self._match(layer["sets"], values)
                if len(matched) > 1:
                    out.append(
                        f"set-query: {where}: a points layer's set query matches the trajectory sets {[t.id for t in matched]}, "
                        "where one is needed"
                    )
                elif matched:
                    ts = matched[0]
                    through(ts, ts.frame, "its points")
                    member(ts, layer["members"], "a points layer")
                    out += _color_data(ts, layer.get("marker", {}).get("color"), where)
                    hides = (clock["mode"] == "epoch" or "clock" in layer) and "hidden" in (layer.get("before"), layer.get("after"))
                    if layer.get("reveal", "none") == "grow" or hides:
                        clocked(ts, "on which a reading is taken", layer)
            elif layer["kind"] == "label":
                at = layer["at"]
                if "sets" in at:
                    matched = self._match(at["sets"], values)
                    if len(matched) > 1:
                        out.append(
                            f"set-query: {where}: a label's set query matches the trajectory sets {[t.id for t in matched]}, where "
                            "one is needed"
                        )
                    elif matched:
                        ts = matched[0]
                        if at["member"] >= len(ts.positions):
                            out.append(
                                f"label: {where}: a label's member {at['member']} is not below the trajectory count {len(ts.positions)} "
                                f"of trajectory set {ts.id!r}"
                            )
                        through(ts, ts.frame, "a label's anchor")
                        clocked(ts, "on which a label takes a reading", layer)
                elif "frame" in at and len(references) == 1:
                    through(references[0], at["frame"], "a label's point")
                parts = [x for x in layer["text"] if isinstance(x, Mapping)] if isinstance(layer["text"], list) else []
                if len(references) == 1:
                    d = references[0]
                    for part in parts:
                        if "parameter" in part and part["parameter"] not in (*d.parameters[0], INDEX):
                            out.append(
                                f"control: {where}: a label names parameter {part['parameter']!r}, which trajectory set {d.id!r} lacks"
                            )
                        if "attr" in part and part["attr"] not in d.attrs:
                            out.append(f"control: {where}: a label names attribute {part['attr']!r}, which trajectory set {d.id!r} lacks")
                        if "channel" in part and part["channel"] not in d.channels[0]:
                            out.append(f"control: {where}: a label names channel {part['channel']!r}, which trajectory set {d.id!r} lacks")
        shows_3d = (panel.get("camera") or {}).get("kind") == "3d" or _offers_camera_switch(panel)
        if tree is not None and len(references) == 1 and shows_3d:
            d = references[0]
            for layer in panel["layers"]:
                if layer["kind"] != "stars" or layer["frame"] not in self._frames:
                    continue
                channels, attrs = tree.turn_requirements(layer["frame"], frame)
                if missing := sorted(channels - set(d.channels[0]) - {INDEX}) + sorted(attrs - set(d.attrs)):
                    out.append(f"transform-channels: {where}: trajectory set {d.id!r} lacks {missing} for a stars layer in frame {frame!r}")
        if tree is not None and self.light is not None and shows_3d:
            for layer in panel["layers"]:
                body = layer["body"] if layer["kind"] == "body" else None
                if body is None or not layer.get("true_size") or body == self.light or "radius" not in self._bodies[body]:
                    continue
                own = self._bodies[body].get("trajectory")
                context = self._sets.get(own["set"]) if own is not None else references[0] if len(references) == 1 else None
                if context is None:
                    continue
                channels, attrs = tree.body_requirements(self.light, frame)
                if missing := sorted(channels - set(context.channels[0]) - {INDEX}) + sorted(attrs - set(context.attrs)):
                    out.append(
                        f"light: {where}: trajectory set {context.id!r} lacks {missing} for the light {self.light!r} on body {body!r} "
                        f"in frame {frame!r}"
                    )
        rule, targets = _camera_targets(panel)
        for target in targets:
            if "body" in target:
                continue
            layer = panel["layers"][target["layer"]]
            matched = self._match(layer["sets"], values)
            if len(matched) != 1:
                continue
            ts = matched[0]
            if target["member"] >= len(ts.positions):
                out.append(
                    f"{rule}: {where}: a camera keyframe follows member {target['member']} of layer {target['layer']}, "
                    f"which is not below the trajectory count {len(ts.positions)} of trajectory set {ts.id!r}"
                )
            else:
                clocked(ts, "which a camera keyframe follows", layer)
        return out

    def _check_parameter_panel(self, pid: str, panel: Mapping[str, Any], combos: Callable[[set[str]], list[dict[str, str]]]) -> list[str]:
        out = []
        used: set[str] = set()
        for key in ("x", "y"):
            if isinstance(panel[key], Mapping):
                out += self._check_input(panel[key]["input"], "choice", f"parameter-panel: the {key} axis of parameter panel {pid!r}")
                used.add(panel[key]["input"])
        for layer in panel["layers"]:
            what = f"a layer of parameter panel {pid!r}"
            out += self._check_query(layer["sets"], f"set-query: {what}")
            used |= self._choices_in(layer["sets"])
            if "input" in layer:
                broken = self._check_input(layer["input"], "parameter", f"parameter-panel: {what}")
                if not broken and self._inputs[layer["input"]]["scope"] != "shared":
                    broken = [f"parameter-panel: {what} names {layer['input']!r}, which is not a shared input"]
                out += broken
            color = layer.get("color")
            if isinstance(color, Mapping) and isinstance(color.get("colormap"), Mapping):
                out += self._check_colormap(color["colormap"], f"panel {pid!r}")
        if out:
            return out
        log = panel.get("log", [])
        for values in combos(used):
            where = f"panel {pid!r} with {dict(values)}" if values else f"panel {pid!r}"
            axes = {key: values[panel[key]["input"]] if isinstance(panel[key], Mapping) else panel[key] for key in ("x", "y")}
            for layer in panel["layers"]:
                names = {f"the {key} axis": name for key, name in axes.items()}
                if "input" in layer:
                    names[f"input {layer['input']!r}"] = self._inputs[layer["input"]]["parameter"]
                for ts in self._match(layer["sets"], values):
                    if not ts.positions:
                        continue
                    for what, name in names.items():
                        if name not in (*ts.parameters[0], INDEX):
                            out.append(f"parameter-panel: {where}: trajectory set {ts.id!r} lacks parameter {name!r} for {what}")
                        elif what.endswith("axis") and name in log:
                            column = range(len(ts.positions)) if name == INDEX else [member[name] for member in ts.parameters]
                            if any(v <= 0.0 for v in column):
                                positive = f"parameter {name!r} of trajectory set {ts.id!r} is not positive on every member"
                                out.append(f"parameter-panel: {where}: {positive}, and {what} is logarithmic")
                    out += _color_data(ts, layer.get("color"), where, "parameter-panel")
        return out

    def _check_views(self, control: Mapping[str, Any]) -> list[str]:
        out: list[str] = []
        seen: set[str] = set()
        toggles = "toggle" in control["views"][0]
        every = [w for view in control["views"] for w in (view, *view.get("views", ()))]
        named = {w["toggle"] for w in every if "toggle" in w}
        for v in every:
            panel, body = self._panels.get(v["panel"]), self._bodies.get(v["body"])
            if panel is None:
                out.append(f"views-control: a view shows panel {v['panel']!r}, which is not declared")
            elif (panel.get("camera") or {}).get("kind") != "3d":
                out.append(f"views-control: a view shows panel {v['panel']!r}, which does not have a 3d camera")
            if v["panel"] in seen:
                out.append(f"views-control: two views show panel {v['panel']!r}")
            seen.add(v["panel"])
            if body is None:
                out.append(f"views-control: the view of panel {v['panel']!r} is displayed as body {v['body']!r}, which is not declared")
            if "off" in v and not toggles:
                out.append(f"views-control: the view of panel {v['panel']!r} names off in a control without toggles")
            elif "off" in v:
                of = f"views-control: the off of the view of panel {v['panel']!r} names"
                for i, t in enumerate(v["off"]):
                    if t not in named:
                        out.append(f"{of} {t!r}, which no view of the control names as its toggle")
                    elif t in v["off"][:i]:
                        out.append(f"{of} toggle {t!r} twice")
            if ("toggle" in v) != toggles:
                unlike = "does not name" if toggles else "names"
                out.append(f"views-control: the view of panel {v['panel']!r} {unlike} a toggle, unlike the first view")
            elif "toggle" in v:
                spec, of = self._inputs.get(v["toggle"]), f"views-control: the view of panel {v['panel']!r} names"
                if spec is None or spec["kind"] != "toggle":
                    out.append(f"{of} {v['toggle']!r} as its toggle, which is not a declared toggle")
                elif spec.get("scope") == "per_panel":
                    out.append(f"{of} toggle {v['toggle']!r}, whose scope is per_panel, not shared")
            if "list_toggle" in v:
                id = v["list_toggle"]["input"]
                spec, of = self._inputs.get(id), f"views-control: the list_toggle of the view of panel {v['panel']!r} names"
                if spec is None or spec["kind"] != "toggle":
                    out.append(f"{of} {id!r}, which is not a declared toggle")
                elif spec.get("scope") == "per_panel":
                    out.append(f"{of} toggle {id!r}, whose scope is per_panel, not shared")
                elif id in named:
                    out.append(f"{of} {id!r}, which a view of the control names as its toggle")
        return out

    def _check_control(self, control: Mapping[str, Any], combos: Callable[[set[str]], list[dict[str, str]]]) -> list[str]:
        ckind = control["kind"]
        if ckind == "playback":
            return []
        if ckind == "views":
            return self._check_views(control)
        if ckind == "action":
            out: list[str] = []
            step_ids = {st["id"] for st in self._steps}
            clock = self._clock or {}
            seconds = clock.get("seconds", 8.0 * clock.get("revolutions", 1))
            for end_key in ("from", "to"):
                v = control[end_key]
                if isinstance(v, str) and v not in step_ids:
                    out.append(f"action-control: action target {v!r} is not a step id")
                elif isinstance(v, (int, float)) and not (0.0 <= float(v) <= float(seconds)):
                    out.append(f"action-control: action target time {v} lies outside [0, {seconds}]")
            return out
        if ckind == "points_2d":
            out = self._check_input(control["input"], "points_2d", "control: a points_2d control")
            if "secondary_input" in control:
                out += self._check_input(control["secondary_input"], "points_2d", "control: secondary_input")
            if "gain_input" in control:
                out += self._check_input(control["gain_input"], "number", "control: gain_input")
            if "period_input" in control:
                out += self._check_input(control["period_input"], "number", "control: period_input")
            if "preset_input" in control:
                out += self._check_input(control["preset_input"], "choice", "control: preset_input")
            if "show_time_domain" in control:
                out += self._check_input(control["show_time_domain"], "toggle", "control: show_time_domain")
            for preset in control.get("presets", []):
                for key, iid in (("poles", control["input"]), ("zeros", control.get("secondary_input"))):
                    spec = self._inputs.get(iid) if iid is not None else None
                    if key not in preset or spec is None or spec["kind"] != "points_2d":
                        continue
                    lo, hi = spec.get("min_points", 0), spec.get("max_points", 6)
                    if not lo <= len(preset[key]) <= hi:
                        counts = f"{len(preset[key])} {key}, outside the counts [{lo}, {hi}] of input {iid!r}"
                        out.append(f"control: preset {preset['id']!r} has {counts}")
            return out
        if ckind == "slider":
            out = self._check_input(control["input"], None, "control: a slider control")
            if out:
                return out
            spec = self._inputs[control["input"]]
            if spec["kind"] == "number":
                if "domain" in control:
                    out.append(f"control: slider over number input {control['input']!r} cannot have a domain")
                return out
            if spec["kind"] != "parameter":
                return [f"control: a slider control names {control['input']!r}, which is a {spec['kind']}, not a parameter or number"]
            if "domain" not in control:
                return [f"control: slider over parameter {control['input']!r} lacks a domain"]
            out += self._check_query(control["domain"], "control: a slider's domain")
            if out:
                return out
            for values in combos(self._choices_in(control["domain"])):
                for ts in self._match(control["domain"], values):
                    if spec["parameter"] not in (*ts.parameters[0], INDEX):
                        out.append(
                            f"control: the slider over {control['input']!r} has trajectory set {ts.id!r} in its domain, "
                            f"which lacks parameter {spec['parameter']!r}"
                        )
            return out
        kind = {"tabs": "choice", "toggle": "toggle"}.get(ckind)
        if kind is None:
            return []
        return self._check_input(control["input"], kind, f"control: a {ckind} control")

    def _check_readout(
        self,
        readout: Mapping[str, Any],
        state: Mapping[str, Any],
        panel_ok: Mapping[str, bool],
        combos: Callable[[set[str]], list[dict[str, str]]],
    ) -> list[str]:
        out = []
        parts = [p for p in readout["parts"] if isinstance(p, Mapping)]
        out += self._check_text(parts, "a readout")
        for part in parts:
            if "roc_status" in part:
                rs = part["roc_status"]
                out += self._check_input(rs["poles"]["input"], "points_2d", "control: a roc_status part")
                if "period" in rs and isinstance(rs["period"], Mapping):
                    out += self._check_input(rs["period"]["input"], "number", "control: a roc_status period")
        relative = [p for p in parts if any(k in p for k in ("parameter", "attr", "channel"))]
        if not relative:
            return out
        shown_ids = list(state["panels"])
        if readout["place"] != "panel":
            declared = {sid: self._panels.get(shown["panel"], {}) for sid, shown in state["panels"].items()}
            shown_ids = [sid for sid in _leaves(state["layout"]) if "kind" not in declared.get(sid, {})][:1]
        for sid in shown_ids:
            shown = state["panels"].get(sid)
            if shown is None or not panel_ok.get(shown["panel"], False):
                continue
            panel = self._panels[shown["panel"]]
            for values in combos(self._choices_in(panel["reference"]["sets"])):
                references, _ = self._reference_of(panel, values, "")
                if len(references) != 1:
                    continue
                ts = references[0]
                where = f"the {readout['place']} readout through panel {sid!r}" + (f" with {values}" if values else "")
                for part in relative:
                    if "parameter" in part and part["parameter"] not in (*ts.parameters[0], INDEX):
                        out.append(f"control: {where} names parameter {part['parameter']!r}, which trajectory set {ts.id!r} lacks")
                    if "attr" in part and part["attr"] not in ts.attrs:
                        out.append(f"control: {where} names attribute {part['attr']!r}, which trajectory set {ts.id!r} lacks")
                    if "channel" in part and part["channel"] not in ts.channels[0]:
                        out.append(f"control: {where} names channel {part['channel']!r}, which trajectory set {ts.id!r} lacks")
        return out

    def to_container(self) -> bytes:
        """The data container, ``data.tyd``, as bytes."""
        w = ContainerWriter(generator=f"pytycho {__version__}")
        for ts in self._sets.values():
            if not ts.positions:
                raise SceneError(f"two-samples: trajectory set {ts.id!r} does not have a trajectory")
            if ts.kept is not None and (bad := self._check_kept(ts)):
                raise SceneError(bad[0])
            positions, channels = ts._stored()
            offsets = np.concatenate([[0], np.cumsum([len(p) for p in positions])])
            w.add_array(f"{ts.id}/offsets", offsets, dtype="uint32")
            w.add_array(f"{ts.id}/positions", np.vstack(positions), dtype=ts.dtype)
            for n in (n for n in channels[0] if n not in ts.uniform):
                w.add_array(f"{ts.id}/channels/{n}", np.concatenate([c[n] for c in channels]), dtype=self._channel_dtype(ts, n))
            for n in ts.parameters[0]:
                w.add_array(f"{ts.id}/parameters/{n}", np.array([p[n] for p in ts.parameters]), dtype="float64")
        for name, raw in self._images.items():
            w.add_array(name, np.frombuffer(raw, dtype=np.uint8), dtype="uint8")
        for name, (arr, dtype) in self._arrays.items():
            w.add_array(name, arr, dtype=dtype)
        return w.to_bytes()

    def write(self, tys_path: str | os.PathLike[str], tyd_path: str | os.PathLike[str]) -> None:
        """Writes ``scene.tys`` and ``data.tyd``, serializing both before opening either file."""
        try:
            text = json.dumps(self.to_document(), indent=1, ensure_ascii=False, allow_nan=False) + "\n"
        except ValueError as exc:
            raise SceneError(f"finite-number: {exc}") from None
        data = self.to_container()
        with open(tys_path, "w", encoding="utf-8") as fh:
            fh.write(text)
        with open(tyd_path, "wb") as fh:
            fh.write(data)

    def write_html(
        self,
        path: str | os.PathLike[str],
        *,
        title: str | None = None,
        kiosk: bool | str = False,
        kiosk_phone: bool | str = False,
        autoplay: bool = False,
        minimal: bool | str = False,
        board: str | None = None,
        runtime: str | None = None,
    ) -> dict[str, int]:
        """Writes the scene as one self-contained page, and returns the stored size in bytes of every array and of the page.

        ``title``, ``kiosk``, ``kiosk_phone``, ``autoplay``, ``minimal``, ``board``, and ``runtime`` are those of
        :func:`pytycho.build_html`.
        """
        from .html import write_html

        return write_html(
            path,
            self.to_document(),
            self.to_container(),
            title=title,
            kiosk=kiosk,
            kiosk_phone=kiosk_phone,
            autoplay=autoplay,
            minimal=minimal,
            board=board,
            runtime=runtime,
        )


def _edges_used(tree: FrameTree, src: str, dst: str, _stack: tuple[str, ...] = ()) -> set[str]:
    up, down = tree.path(src, dst)
    used: set[str] = set()
    for fid in up + down:
        if fid in _stack:
            continue
        used.add(fid)
        origin = tree.frames[fid].get("origin")
        if isinstance(origin, Mapping) and "trajectory" not in tree.bodies[origin["body"]]:
            used |= _edges_used(tree, tree.body_frame(origin["body"]), tree.frames[fid]["parent"], (*_stack, fid))
    return used
