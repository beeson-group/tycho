from __future__ import annotations

import math
from collections.abc import Callable, Mapping
from typing import Any

import numpy as np

INDEX = "@index"


class FrameError(ValueError):
    pass


class Context:
    __slots__ = ("_channel", "attrs", "n")

    def __init__(self, attrs: Mapping[str, float], channel: Callable[[str], np.ndarray | None], n: int) -> None:
        self.attrs = attrs
        self.n = n
        self._channel = channel

    def channel(self, name: str) -> np.ndarray:
        values = self._channel(name)
        if values is None:
            raise FrameError(f"transform-channels: the context's trajectory set lacks channel {name!r}")
        return values

    def attr(self, name: str) -> float:
        try:
            return float(self.attrs[name])
        except KeyError:
            raise FrameError(f"transform-channels: the context's trajectory set lacks attribute {name!r}") from None


def _number(value: Any, what: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise FrameError(f"scene: {what} is {value!r}, not a number")
    if not math.isfinite(value):
        raise FrameError(f"finite-number: {what} is {value!r}, not finite")
    return float(value)


def scalar(spec: Any, ctx: Context) -> float | np.ndarray:
    if isinstance(spec, Mapping) and "attr" in spec:
        return _number(spec.get("factor", 1.0), "a factor") * ctx.attr(spec["attr"]) + _number(spec.get("offset", 0.0), "an offset")
    if isinstance(spec, Mapping) and "channel" in spec:
        if spec["channel"] == INDEX:
            raise FrameError(f"context-number: {INDEX} is not allowed in a frame edge")
        return ctx.channel(spec["channel"])
    return _number(spec, "a scalar")


def _point(spec: Any, ctx: Context, *, channels: bool = False) -> np.ndarray:
    if not isinstance(spec, list) or len(spec) != 3:
        raise FrameError(f"origin: an origin or a position is three scalars, not {spec!r}")
    out = np.empty((ctx.n, 3))
    for j, value in enumerate(spec):
        if not channels and isinstance(value, Mapping) and "channel" in value:
            raise FrameError("origin: the position of a body takes a number or an attribute, not a channel")
        out[:, j] = scalar(value, ctx)
    return out


class FrameTree:
    def __init__(self, frames: Mapping[str, Any], bodies: Mapping[str, Any] | None = None) -> None:
        self.frames = frames
        self.bodies = bodies or {}
        roots = [fid for fid, f in frames.items() if "parent" not in f]
        if len(roots) != 1:
            raise FrameError(f"frame: the frames have {len(roots)} roots, not one: {roots}")
        self.root = roots[0]
        for fid in frames:
            self.ancestors(fid)
        root = frames[self.root]
        if any(k in root for k in ("origin", "rotation", "scale")):
            raise FrameError(f"frame: the root frame {self.root!r} has an origin, a rotation, or a scale")
        for fid, frame in frames.items():
            scale = frame.get("scale")
            if scale == 0 or (
                isinstance(scale, Mapping) and "attr" in scale and scale.get("factor", 1) == 0 and scale.get("offset", 0) == 0
            ):
                raise FrameError(f"origin: the scale of frame {fid!r} is zero")
        for fid in frames:
            self.requirements(fid, self.root)

    def ancestors(self, fid: str) -> list[str]:
        chain = [fid]
        while "parent" in self._frame(chain[-1]):
            parent = self._frame(chain[-1])["parent"]
            if parent in chain:
                raise FrameError(f"frame: the parents of frame {fid!r} form a cycle")
            chain.append(parent)
        return chain

    def _frame(self, fid: str) -> Mapping[str, Any]:
        try:
            return self.frames[fid]
        except KeyError:
            raise FrameError(f"frame: frame {fid!r} is not declared") from None

    def path(self, src: str, dst: str) -> tuple[list[str], list[str]]:
        up, down = self.ancestors(src), self.ancestors(dst)
        common = next(f for f in up if f in down)
        return up[: up.index(common)], list(reversed(down[: down.index(common)]))

    def transform(self, points: np.ndarray, src: str, dst: str, ctx: Context, _stack: tuple[str, ...] = ()) -> np.ndarray:
        p = np.array(points, dtype=np.float64, copy=True).reshape(ctx.n, 3)
        up, down = self.path(src, dst)
        for fid in up:
            o, axis, angle, s = self._edge(fid, ctx, _stack)
            p = p / s
            if axis is not None and angle is not None:
                p = _rotate(p, axis, angle, inverse=True)
            p = o + p
        for fid in down:
            o, axis, angle, s = self._edge(fid, ctx, _stack)
            p = p - o
            if axis is not None and angle is not None:
                p = _rotate(p, axis, angle, inverse=False)
            p = s * p
        return p

    def body_position(
        self, body: str, frame: str, ctx: Context, _stack: tuple[str, ...] = (), offset: np.ndarray | None = None
    ) -> np.ndarray:
        try:
            spec = self.bodies[body]
        except KeyError:
            raise FrameError(f"body: body {body!r} is not declared") from None
        p = _point(spec.get("position"), ctx)
        if offset is not None:
            p = p + offset
        return self.transform(p, spec["frame"], frame, ctx, _stack)

    def _edge(self, fid: str, ctx: Context, stack: tuple[str, ...]):
        frame = self._frame(fid)
        origin = frame.get("origin")
        if origin is None:
            o: Any = 0.0
        elif isinstance(origin, Mapping):
            if fid in stack:
                raise FrameError(f"body-origin-cycle: the origin of frame {fid!r} depends on itself")
            o = self.body_position(origin["body"], frame["parent"], ctx, (*stack, fid))
        else:
            o = _point(origin, ctx, channels=True)
        rotation = frame.get("rotation")
        axis = angle = None
        if rotation is not None:
            axis = rotation["axis"]
            angle = np.broadcast_to(np.asarray(scalar(rotation["angle"], ctx), dtype=np.float64), (ctx.n,))[:, None]
        s = frame.get("scale")
        s = 1.0 if s is None else np.broadcast_to(np.asarray(scalar(s, ctx), dtype=np.float64), (ctx.n,))[:, None]
        if np.any(np.asarray(s) == 0.0):
            raise FrameError(f"origin: the scale of frame {fid!r} is zero")
        return o, axis, angle, s

    def requirements(self, src: str, dst: str, _stack: tuple[str, ...] = ()) -> tuple[set[str], set[str]]:
        channels: set[str] = set()
        attrs: set[str] = set()
        up, down = self.path(src, dst)
        for fid in up + down:
            frame = self._frame(fid)
            for spec in (frame.get("rotation", {}).get("angle"), frame.get("scale")):
                _collect(spec, channels, attrs)
            origin = frame.get("origin")
            if isinstance(origin, Mapping):
                if fid in _stack:
                    raise FrameError(f"body-origin-cycle: the origin of frame {fid!r} depends on itself")
                c, a = self.body_requirements(origin["body"], frame["parent"], (*_stack, fid))
                channels |= c
                attrs |= a
            elif origin is not None:
                for spec in origin:
                    _collect(spec, channels, attrs)
        return channels, attrs

    def body_requirements(self, body: str, frame: str, _stack: tuple[str, ...] = ()) -> tuple[set[str], set[str]]:
        spec = self.bodies.get(body)
        if spec is None:
            raise FrameError(f"body: body {body!r} is not declared")
        if spec.get("frame") not in self.frames:
            raise FrameError(f"body: body {body!r} is in frame {spec.get('frame')!r}, which is not declared")
        channels, attrs = self.requirements(spec["frame"], frame, _stack)
        position = spec.get("position")
        if not isinstance(position, list) or len(position) != 3:
            raise FrameError(f"body: the position of body {body!r} is three scalars, not {position!r}")
        for value in position:
            _collect(value, channels, attrs)
        return channels, attrs


def _collect(spec: Any, channels: set[str], attrs: set[str]) -> None:
    if isinstance(spec, Mapping):
        if "attr" in spec:
            attrs.add(spec["attr"])
        elif "channel" in spec:
            channels.add(spec["channel"])


def _rotate(p: np.ndarray, axis: str, angle: np.ndarray, *, inverse: bool) -> np.ndarray:
    c, s = np.cos(angle), np.sin(angle)
    if inverse:
        s = -s
    x, y, z = p[:, 0:1], p[:, 1:2], p[:, 2:3]
    if axis == "z":
        return np.hstack([c * x - s * y, s * x + c * y, z])
    if axis == "x":
        return np.hstack([x, c * y - s * z, s * y + c * z])
    if axis == "y":
        return np.hstack([c * x + s * z, y, -s * x + c * z])
    raise FrameError(f"transform: rotation axis {axis!r} is not x, y, or z")
