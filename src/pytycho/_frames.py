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
    def __init__(
        self,
        frames: Mapping[str, Any],
        bodies: Mapping[str, Any] | None = None,
        sets: Mapping[str, Any] | None = None,
        time: str | None = None,
    ) -> None:
        self.frames = frames
        self.bodies = bodies or {}
        self.sets = sets or {}
        self.time = time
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
        for fid, frame in frames.items():
            if "pair" in frame:
                _check_pair(fid, frame)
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
            if axis is None and angle is not None:
                p = np.einsum("nji,nj->ni", angle, p)
            elif axis is not None and angle is not None:
                p = _rotate(p, axis, angle, inverse=True)
            p = o + p
        for fid in down:
            o, axis, angle, s = self._edge(fid, ctx, _stack)
            p = p - o
            if axis is None and angle is not None:
                p = np.einsum("nij,nj->ni", angle, p)
            elif axis is not None and angle is not None:
                p = _rotate(p, axis, angle, inverse=False)
            p = s * p
        return p

    def pair_span(self, fid: str) -> tuple[float, float]:
        pair = self._frame(fid)["pair"]
        spans = [self._track_span(pair[role]) for role in ("primary", "secondary")]
        start, stop = max(s[0] for s in spans), min(s[1] for s in spans)
        if not start < stop:
            raise FrameError(f"pair-frame: the trajectories of the bodies of frame {fid!r} do not overlap in the first clock channel")
        return start, stop

    def _track_span(self, body: str) -> tuple[float, float]:
        if "trajectory" not in self._body(body):
            raise FrameError(f"pair-frame: body {body!r} of a pair frame does not have a trajectory")
        ts = self._track_set(body)
        member = self._body(body)["trajectory"]["member"]
        c = np.asarray(ts._stored()[1][member][self.time], dtype=np.float64)
        return float(min(c[0], c[-1])), float(max(c[0], c[-1]))

    def _pair_edge(self, fid: str, ctx: Context, stack: tuple[str, ...]):
        frame = self._frame(fid)
        pair = frame["pair"]
        start, stop = self.pair_span(fid)
        t = np.clip(np.broadcast_to(np.asarray(ctx.channel(str(self.time)), dtype=np.float64), (ctx.n,)), start, stop)

        def relative(values: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
            at = Context(ctx.attrs, lambda name: values if name == self.time else ctx._channel(name), len(values))
            primary = self.body_position(pair["primary"], frame["parent"], at, (*stack, fid))
            return primary, self.body_position(pair["secondary"], frame["parent"], at, (*stack, fid)) - primary

        h = 1e-6 * max(stop - start, 1e-300)
        frozen = "at" in pair
        if frozen and not start <= pair["at"] <= stop:
            raise FrameError(f"pair-frozen: the date {pair['at']} of frame {fid!r} is outside the span [{start}, {stop}] of its pair")
        anchor = np.full(ctx.n, float(pair["at"])) if frozen else t
        _, r = relative(anchor)
        v = (relative(np.minimum(anchor + h, stop))[1] - relative(np.maximum(anchor - h, start))[1]) / 2
        distance = np.linalg.norm(r, axis=1)
        normal = np.cross(r, v)
        size = np.linalg.norm(normal, axis=1)
        if np.any(distance == 0.0) or np.any(size == 0.0):
            raise FrameError(f"pair-frame: the bodies of frame {fid!r} meet, or move along the line between them")
        x = r / distance[:, None]
        z = normal / size[:, None]
        rows = np.stack([x, np.cross(z, x), z], axis=1)
        primary, now = relative(t)
        o = primary if frozen else primary + float(pair["mu"]) * now
        return o, None, rows, (1.0 / distance)[:, None]

    def _body(self, body: str) -> Mapping[str, Any]:
        try:
            return self.bodies[body]
        except KeyError:
            raise FrameError(f"body: body {body!r} is not declared") from None

    def _track_set(self, body: str) -> Any:
        spec = self._body(body)["trajectory"]
        if self.time is None:
            raise FrameError(f"body-trajectory: body {body!r} has a trajectory, and the clock is not in epoch mode")
        if self.time == INDEX:
            raise FrameError(f"body-trajectory: body {body!r} has a trajectory, and the first clock channel is {INDEX}")
        ts = self.sets.get(spec["set"])
        if ts is None:
            raise FrameError(f"body-trajectory: body {body!r} moves along trajectory set {spec['set']!r}, which is not declared")
        return ts

    def body_frame(self, body: str) -> str:
        spec = self._body(body)
        frame = spec.get("frame")
        if frame is None and "trajectory" in spec:
            frame = self._track_set(body).frame
        if not isinstance(frame, str) or frame not in self.frames:
            raise FrameError(f"body: body {body!r} is in frame {frame!r}, which is not declared")
        return frame

    def track_context(self, body: str, values: np.ndarray) -> tuple[np.ndarray, Context]:
        ts = self._track_set(body)
        member = self._body(body)["trajectory"]["member"]
        positions, channels = (stored[member] for stored in ts._stored())
        c = np.asarray(channels[self.time], dtype=np.float64)
        index = np.arange(len(c), dtype=np.float64)
        x = np.interp(values, c, index) if c[-1] > c[0] else np.interp(values, c[::-1], index[::-1])
        k = np.minimum(np.floor(x).astype(np.int64), len(c) - 2)
        w = x - k

        def blend(a: np.ndarray) -> np.ndarray:
            a = np.asarray(a, dtype=np.float64)
            ww = w if a.ndim == 1 else w[:, None]
            return (1 - ww) * a[k] + ww * a[k + 1]

        chans = {name: blend(v) for name, v in channels.items()}
        chans[INDEX] = x
        p = blend(positions)
        if p.shape[1] == 2:
            p = np.hstack([p, np.zeros((len(p), 1))])
        return p, Context(ts.attrs, chans.get, len(x))

    def body_position(
        self, body: str, frame: str, ctx: Context, _stack: tuple[str, ...] = (), offset: np.ndarray | None = None
    ) -> np.ndarray:
        spec = self._body(body)
        if "trajectory" in spec:
            values = np.broadcast_to(np.asarray(ctx.channel(self._track_time(body)), dtype=np.float64), (ctx.n,))
            p, ctx = self.track_context(body, values)
        else:
            p = _point(spec.get("position"), ctx)
        if offset is not None:
            p = p + offset
        return self.transform(p, self.body_frame(body), frame, ctx, _stack)

    def _track_time(self, body: str) -> str:
        self._track_set(body)
        return str(self.time)

    def _edge(self, fid: str, ctx: Context, stack: tuple[str, ...]):
        frame = self._frame(fid)
        if "pair" in frame:
            return self._pair_edge(fid, ctx, stack)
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
            if "pair" in frame:
                c, a = self._pair_requirements(fid, _stack)
                channels |= c
                attrs |= a
                continue
            for spec in (frame.get("rotation", {}).get("angle"), frame.get("scale")):
                _collect(spec, channels, attrs)
            origin = frame.get("origin")
            if isinstance(origin, Mapping):
                if fid in _stack:
                    raise FrameError(f"body-origin-cycle: the origin of frame {fid!r} depends on itself")
                hidden = self.bodies.get(origin["body"], {})
                if "hidden" in (hidden.get("before"), hidden.get("after")):
                    raise FrameError(f"body-context: frame {fid!r} has its origin at body {origin['body']!r}, which can be hidden")
                c, a = self.body_requirements(origin["body"], frame["parent"], (*_stack, fid))
                channels |= c
                attrs |= a
            elif origin is not None:
                for spec in origin:
                    _collect(spec, channels, attrs)
        return channels, attrs

    def turn_requirements(self, src: str, dst: str) -> tuple[set[str], set[str]]:
        channels: set[str] = set()
        attrs: set[str] = set()
        up, down = self.path(src, dst)
        for fid in up + down:
            frame = self._frame(fid)
            if "pair" in frame:
                c, a = self._pair_requirements(fid, ())
                channels |= c
                attrs |= a
            _collect(frame.get("rotation", {}).get("angle"), channels, attrs)
        return channels, attrs

    def _pair_requirements(self, fid: str, stack: tuple[str, ...]) -> tuple[set[str], set[str]]:
        frame = self._frame(fid)
        if fid in stack:
            raise FrameError(f"body-origin-cycle: the pair of frame {fid!r} depends on itself")
        channels: set[str] = {str(self.time)} if self.time is not None else set()
        attrs: set[str] = set()
        for role in ("primary", "secondary"):
            body = frame["pair"][role]
            spec = self._body(body)
            if "trajectory" not in spec:
                raise FrameError(f"pair-frame: the {role} {body!r} of frame {fid!r} does not have a trajectory")
            if "hidden" in (spec.get("before"), spec.get("after")):
                raise FrameError(f"body-context: the {role} {body!r} of frame {fid!r} can be hidden")
            up, down = self.path(self.body_frame(body), frame["parent"])
            if crossed := [f for f in up + down if "pair" in self._frame(f)]:
                raise FrameError(f"pair-frame: the {role} {body!r} of frame {fid!r} is read through the pair frame {crossed[0]!r}")
            c, a = self.body_requirements(body, frame["parent"], (*stack, fid))
            channels |= c
            attrs |= a
        if "at" in frame["pair"]:
            start, stop = self.pair_span(fid)
            if not start <= frame["pair"]["at"] <= stop:
                raise FrameError(
                    f"pair-frozen: the date {frame['pair']['at']} of frame {fid!r} is outside the span [{start}, {stop}] of its pair"
                )
        return channels, attrs

    def body_requirements(self, body: str, frame: str, _stack: tuple[str, ...] = ()) -> tuple[set[str], set[str]]:
        spec = self._body(body)
        channels, attrs = self.requirements(self.body_frame(body), frame, _stack)
        if "trajectory" in spec:
            ts = self._track_set(body)
            missing = sorted(channels - set(ts.channels[0] if ts.channels else ()) - {INDEX}) + sorted(attrs - set(ts.attrs))
            if missing:
                raise FrameError(f"transform-channels: trajectory set {ts.id!r} lacks {missing} for body {body!r} in frame {frame!r}")
            return {self._track_time(body)}, set()
        position = spec.get("position")
        if not isinstance(position, list) or len(position) != 3:
            raise FrameError(f"body: the position of body {body!r} is three scalars, not {position!r}")
        for value in position:
            _collect(value, channels, attrs)
        return channels, attrs


def _check_pair(fid: str, frame: Mapping[str, Any]) -> None:
    pair = frame["pair"]
    if any(k in frame for k in ("origin", "rotation", "scale")):
        raise FrameError(f"pair-frame: frame {fid!r} is built from a pair, and has an origin, a rotation, or a scale")
    if "parent" not in frame:
        raise FrameError(f"pair-frame: frame {fid!r} is built from a pair, and does not have a parent")
    if not isinstance(pair, Mapping) or set(pair) - {"primary", "secondary", "mu", "at"} or not {"primary", "secondary"} <= set(pair):
        raise FrameError(f"pair-frame: the pair of frame {fid!r} is a dict of a primary, a secondary, and mu or at, not {pair!r}")
    if pair["primary"] == pair["secondary"]:
        raise FrameError(f"pair-frame: the primary and the secondary of frame {fid!r} are both {pair['primary']!r}")
    if ("mu" in pair) == ("at" in pair):
        raise FrameError(f"pair-frame: frame {fid!r} gives {'both' if 'mu' in pair else 'neither'} of mu and at, not one")
    if "mu" in pair and not 0.0 <= _number(pair["mu"], "mu") < 1.0:
        raise FrameError(f"pair-frame: the mu of frame {fid!r} is {pair['mu']!r}, outside [0, 1)")
    if "at" in pair:
        try:
            _number(pair["at"], "at")
        except FrameError as exc:
            raise FrameError(f"pair-frozen: the date of frame {fid!r} is {pair['at']!r}, not a finite number") from exc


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
