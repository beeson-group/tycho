import argparse
from datetime import datetime, timedelta
from pathlib import Path
from typing import NamedTuple

import numpy as np
from transfer import FILE, load

import pytycho as ty

HERE = Path(__file__).resolve().parent
PAGE = HERE / "ganymede-europa.html"

COLORS = {
    "background": "#050505",
    "text": "#f2f2ef",
    "gray": "#999999",
    "stable": "#8b5cf6",
    "unstable": "#ee7410",
    "jupiter": "#d39c7e",
    "ganymede": "#a09888",
    "europa": "#c2ac88",
}
MANIFOLD = {"ganymede": COLORS["unstable"], "europa": COLORS["stable"]}
RADIUS_KM = {"jupiter": 69911.0, "ganymede": 2634.1, "europa": 1560.8}
JUPITER_POLE_DEG, JUPITER_MERIDIAN_DEG = (268.056595, 64.495303), (284.95, 870.536)
SUN_FROM_JUPITER_ICRF_KM, SUN_DAY = (-2.857e8, -6.447e8, -2.694e8), 13347.8
NAME_LEFT = 11
MANIFOLD_DEGREES = {"ganymede": (80.0, 120.0), "europa": (120.0, 180.0)}
LONGER_FROM = 13.3

FRAMES_PER_SECOND = 60
SIDE, BURN = (8.6, 15.8), 18.0
STILL = (BURN - 2.0, BURN + 4.0)
SHORTEST, LONGEST, DAYS_PER_SECOND = 8.0, 14.0, 1.25
AT_EUROPA, OUT, LAST_PICTURE = 5.0, 4.5, 4.0
LEAST_ELEVATION = 11.0

NEAR_GANYMEDE, ON_THE_WAY, WHOLE, NEAR_EUROPA = 3.2e5, 9.4e5, 2.4e6, 1.7e5
LET_GO = (2.2, 8.0)
KM_PER_KM_S, LOW = 1.0e5, 10.5
CAMERA_STEP = 0.1
BEHIND = 0.16


class Times(NamedTuple):
    arrival: float
    pull_out: float
    stop: float
    end: float
    wide: float
    clock: list


class Film(NamedTuple):
    second: np.ndarray
    day: np.ndarray
    height: np.ndarray
    toward_jupiter: np.ndarray
    azimuth: np.ndarray
    elevation: np.ndarray
    stretch: np.ndarray


def glide(keys, at):
    x, y = np.array(keys, dtype=float).T
    h, slope = np.diff(x), np.diff(y) / np.diff(x)
    a, b = 2 * h[1:] + h[:-1], h[1:] + 2 * h[:-1]
    rising = slope[:-1] * slope[1:] > 0
    inside = np.divide(a + b, a / np.where(rising, slope[:-1], 1) + b / np.where(rising, slope[1:], 1)) * rising
    m = np.concatenate([[0.0], inside, [0.0]])
    at = np.atleast_1d(at)
    k = np.clip(np.searchsorted(x, at, side="right") - 1, 0, len(x) - 2)
    u = (at - x[k]) / h[k]
    ends = y[k] * (1 + 2 * u) * (1 - u) ** 2 + y[k + 1] * u * u * (3 - 2 * u)
    return ends + h[k] * u * (1 - u) * (m[k] * (1 - u) - m[k + 1] * u)


def eased(at, first, last):
    x = np.clip((np.asarray(at) - first) / (last - first), 0, 1)
    return x**3 * (x * (6 * x - 15) + 10)


def share_of_moon(away):
    x = np.clip(np.log(away / LET_GO[0]) / np.log(LET_GO[1] / LET_GO[0]), 0, 1)
    return 1 - x * x * (3 - 2 * x)


def shares(flight):
    away = {name: np.linalg.norm(flight.craft - moon.place, axis=1) / moon.hill for name, moon in flight.moons.items()}
    leaving = np.minimum.accumulate(share_of_moon(away["ganymede"]))
    arriving = np.minimum.accumulate(share_of_moon(away["europa"])[::-1])[::-1]
    return {"ganymede": leaving, "europa": np.where(flight.day > flight.burn, arriving, 0.0)}


def line_angle(flight):
    share = shares(flight)
    turned = np.zeros(len(flight.day))
    for name, moon in flight.moons.items():
        middle = (share[name][1:] + share[name][:-1]) / 2
        turned[1:] += np.cumsum(middle * np.diff(moon.angle))
    return turned


def jupiter_angle(flight):
    alpha, delta = np.radians(JUPITER_POLE_DEG)
    pole = np.array([np.cos(delta) * np.cos(alpha), np.cos(delta) * np.sin(alpha), np.sin(delta)])
    node = np.array([-np.sin(alpha), np.cos(alpha), 0.0])
    first, rate = np.radians(JUPITER_MERIDIAN_DEG)
    w = first + rate * flight.departure
    x, y, _ = flight.axes_from_icrf @ (np.cos(w) * node + np.sin(w) * np.cross(pole, node))
    return np.arctan2(y, x) + rate * flight.day


def off_circle(flight):
    share = shares(flight)
    off = np.zeros_like(flight.craft)
    for name, moon in flight.moons.items():
        circle = moon.distance * np.column_stack([np.cos(moon.angle), np.sin(moon.angle), 0 * moon.angle])
        off += share[name][:, None] * (moon.place - circle)
    return off


def turned_by(place, angle):
    c, s = np.cos(angle), np.sin(angle)
    x, y, z = np.moveaxis(np.asarray(place, dtype=float), -1, 0)
    return np.stack([c * x - s * y, s * x + c * y, z], -1)


def lifted(place, speed):
    out = np.array(place, dtype=float)
    out[..., 2] += KM_PER_KM_S * (speed - LOW)
    return out


def times(flight):
    day, burn = flight.day, flight.burn
    share = shares(flight)
    let_go = float(day[np.flatnonzero(share["ganymede"] < 1)[0]])
    taken = float(day[np.flatnonzero(share["europa"] >= 1)[0]])
    coast = taken + 0.5 - burn
    seconds = float(np.clip(4 + coast / DAYS_PER_SECOND, SHORTEST, LONGEST))
    near = min(0.42, 1.1 * coast / seconds)
    middle = (coast - 3.25 * near) / (seconds - 3.25)
    since_burn = [
        (2.0, 1.5 * near + 0.5 * middle),
        (4.0, 2 * near + 2 * middle),
        (seconds - 2.5, 2 * near + (seconds - 4.5) * middle),
        (seconds, coast),
    ]
    arrival = BURN + seconds
    left = min(1.0, (day[-1] - burn - coast) / 4.0)
    pull_out, stop = arrival + AT_EUROPA, arrival + AT_EUROPA + OUT
    clock = [
        (0.0, max(float(day[0]), let_go - 6.9)),
        (SIDE[0] - 0.1, let_go - 0.55),
        (STILL[0], burn - 1.8 * near),
        (BURN, burn),
        *[(BURN + at, burn + value) for at, value in since_burn],
        (pull_out, burn + coast + 2.9 * left),
        (stop, burn + coast + 4.0 * left),
        (stop + LAST_PICTURE, burn + coast + 4.0 * left),
    ]
    wide = float(eased(seconds, SHORTEST, SHORTEST + 3.0))
    return Times(arrival, pull_out, stop, stop + LAST_PICTURE, wide, clock)


def burn_at_the_left(flight, at):
    burn, stop = np.searchsorted(flight.day, [flight.burn, at.clock[-1][1]])
    angle = line_angle(flight)
    x, y, _ = flight.craft[burn]
    return float(np.degrees(np.arctan2(y, x) + angle[stop] - angle[burn])) + 90


def direct(flight):
    at = times(flight)
    second = np.arange(round(at.end * FRAMES_PER_SECOND) + 1) / FRAMES_PER_SECOND
    farthest = ON_THE_WAY * (WHOLE / ON_THE_WAY) ** at.wide
    keys = [
        (0.0, NEAR_GANYMEDE),
        (5.0, 1.12 * NEAR_GANYMEDE),
        (12.0, 0.8 * ON_THE_WAY),
        (STILL[0], ON_THE_WAY),
        (STILL[1], ON_THE_WAY),
        *([(STILL[1] + 3.0, farthest), (at.arrival - 3.7, farthest)] if at.wide > 0 else []),
        (at.arrival, NEAR_EUROPA),
        (at.pull_out, NEAR_EUROPA),
        (at.stop, WHOLE),
        (at.end, WHOLE),
    ]
    height = np.exp(glide([(x, np.log(value)) for x, value in keys], second))
    out_and_back = eased(second, STILL[1], STILL[1] + 3.5) - eased(second, at.arrival - 4.2, at.arrival - 0.4)
    toward = at.wide * out_and_back + eased(second, at.pull_out, at.stop - 0.3)
    down = eased(second, SIDE[0], SIDE[0] + 3.2) * (1 - eased(second, SIDE[1] - 3.2, SIDE[1]))
    return Film(
        second,
        glide(at.clock, second),
        height,
        toward * np.minimum(1, height / WHOLE),
        burn_at_the_left(flight, at) + 360 * eased(second, SIDE[0] - 0.4, SIDE[1] + 0.2),
        90 - (90 - LEAST_ELEVATION) * down,
        eased(second, SIDE[0] - 1.6, SIDE[0] + 0.6) * (1 - eased(second, SIDE[1] - 0.6, STILL[0] + 1.4)),
    )


def swept(line, distance):
    angle = np.unwrap(np.arctan2(line.place[:, 1], line.place[:, 0] + distance))
    return np.degrees(np.abs(angle - angle[0]))


def up_to(line, distance, degrees):
    past = np.flatnonzero(swept(line, distance) > degrees)
    end = past[0] + 1 if len(past) else len(line.speed)
    return line._replace(place=line.place[:end], speed=line.speed[:end])


def on_orbit(moon, at):
    revolution = moon.angle < moon.angle[0] + 2 * np.pi
    turned = moon.angle[revolution] - moon.angle[0]
    return np.array([np.interp((at - moon.angle[0]) % (2 * np.pi), turned, x) for x in moon.place[revolution].T])


def two_burns_on_the_line(flight, left, angle, off):
    ganymede, europa = flight.two_burns.ganymede, flight.two_burns.europa
    turn = np.arctan2(left[1], left[0]) - np.arctan2(ganymede[1], ganymede[0])
    at_europa = turn + np.arctan2(europa[1], europa[0])
    seen_europa = turned_by(on_orbit(flight.moons["europa"], at_europa + angle) - off, -angle)
    from_loop = turned_by(ganymede, turn) * (flight.moons["ganymede"].distance / np.linalg.norm(ganymede) - 1)
    onto_loop = seen_europa - turned_by(europa, turn)
    way = np.linspace(0, 1, len(flight.two_burns.path))[:, None]
    path = turned_by(flight.two_burns.path, turn) + (1 - way) * from_loop + way * onto_loop
    loop = seen_europa + turned_by(flight.two_burns.loop_at_europa, at_europa)
    return path * [1, 1, 0], np.vstack([loop, loop[:1]]) * [1, 1, 0]


def month(day):
    return (datetime(2000, 1, 1, 12) + timedelta(days=day)).strftime("%b %Y")


def written(value, empty):
    width, decimals = len(empty), len(empty.split(".")[1])
    return empty if value is None else f"{value:0{width}.{decimals}f}"


def seen(*keys):
    return ty.keyframes(*[(at, value, "smooth") if k else (at, value) for k, (at, value) in enumerate(keys)])


def camera_keys(film, sight):
    keys = []
    for k in range(0, len(film.second), round(CAMERA_STEP * FRAMES_PER_SECOND)):
        height = float(film.height[k])
        keys.append(
            ty.camera_keyframe_3d(
                float(film.second[k]),
                width=height,
                height=height,
                follow=sight,
                azimuth=float(film.azimuth[k]),
                elevation=float(film.elevation[k]),
                stretch=float(film.stretch[k]),
                ease="through",
            )
        )
    return keys


def surface(name):
    return {"color": COLORS[name], "radius": RADIUS_KM[name], "texture": name, "image": name}


def scene_of(flight, note=""):
    at = times(flight)
    film = direct(flight)
    day, angle = flight.day, line_angle(flight)
    share = shares(flight)
    moving = film.second < at.stop
    until = int(np.searchsorted(day, flight.burn, side="right"))
    let_go = int(np.flatnonzero(share["ganymede"] < 1)[0])

    theme = {"background": COLORS["background"], "foreground": COLORS["text"]}
    scene = ty.Scene(title="Ganymede to Europa", theme=theme, light="sun")
    jupiter = scene.frame("jupiter", label="Jupiter", unit="km")

    def moving_frame(name):
        origin = [ty.channel(f"{name}-{axis}") for axis in "xyz"]
        return scene.frame(name, parent=jupiter, origin=origin, rotation=ty.rotation("z", ty.channel(name)), unit="km")

    line = moving_frame("line")
    turning = {name: moving_frame(name) for name in flight.moons}
    here = {"read_from": "reference", "fit": False}

    off = off_circle(flight)
    path = lifted(turned_by(flight.craft - off, -angle), flight.speed)
    channels = {"t": day, "line": -angle, "jupiter-surface": -jupiter_angle(flight)}
    for name, moon in flight.moons.items():
        channels |= {name: -moon.angle, f"{name}-surface": np.pi - moon.angle}
    for name, place in (("line", off), *((name, moon.place) for name, moon in flight.moons.items())):
        channels |= {f"{name}-{axis}": place[:, k] for k, axis in enumerate("xyz")}
    dtypes = {"t": "float64"}
    scene.trajectory_set("craft", frame=line, label="Spacecraft", channel_dtypes=dtypes).add(path, channels=channels)
    fine = np.unique(np.concatenate([day, film.day]))
    toward = np.interp(fine, film.day[moving], film.toward_jupiter[moving])
    sight = np.column_stack([np.interp(fine, day, x) for x in path.T]) * (1 - toward[:, None])
    scene.trajectory_set("sight", frame=line, channel_dtypes=dtypes).add(sight, channels={"t": fine})

    def still(name, place, frame=line):
        scene.trajectory_set(name, frame=frame).add(np.array([place, place]), channels={"t": day[[0, -1]]})

    still("burn", path[until - 1])
    left = turned_by(flight.moons["ganymede"].place[let_go] - off[let_go], -angle[let_go])
    still("ring", lifted(left, flight.moons["ganymede"].speed[let_go]))
    stars = ty.bright_stars("equatorial")
    stars[:, :3] = stars[:, :3] @ flight.axes_from_icrf.T
    scene.array("stars", stars)
    scene.body("sun", frame=jupiter, position=tuple(flight.axes_from_icrf @ SUN_FROM_JUPITER_ICRF_KM))
    turned = scene.frame("jupiter-surface", parent=jupiter, rotation=ty.rotation("z", ty.channel("jupiter-surface")), unit="km")
    scene.body("jupiter", frame=turned, position=(0, 0, 0), **surface("jupiter"))
    side = np.radians(film.azimuth[moving])
    edge = RADIUS_KM["jupiter"] * np.column_stack([-np.sin(side), np.cos(side), 0 * side])
    scene.trajectory_set("jupiter-edge", frame=jupiter, channel_dtypes=dtypes).add(edge, channels={"t": film.day[moving]})
    for name, moon in flight.moons.items():
        places = lifted(moon.place, moon.speed)
        scene.trajectory_set(f"{name}-path", frame=jupiter, channel_dtypes=dtypes).add(places, channels={"t": day})
        scene.body(name, trajectory=(f"{name}-path", 0), color=COLORS[name])
        fixed = scene.frame(
            f"{name}-surface", parent=jupiter, origin={"body": name}, rotation=ty.rotation("z", ty.channel(f"{name}-surface")), unit="km"
        )
        scene.body(f"{name}-globe", frame=fixed, position=(0, 0, 0), **surface(name))
        once = moon.angle < moon.angle[0] + 2 * np.pi if name == "ganymede" else moon.angle > moon.angle[-1] - 2 * np.pi
        scene.trajectory_set(f"{name}-orbit", frame=jupiter).add(places[once])
        for part, degrees in zip(("short", "long"), MANIFOLD_DEGREES[name], strict=True):
            lines = scene.trajectory_set(f"{name}-manifold-{part}", frame=turning[name])
            for manifold_line in moon.manifold:
                lines.add(lifted(*up_to(manifold_line, moon.distance, degrees)))
        way = slice(0, until) if name == "ganymede" else slice(until, None)
        strand = turned_by(flight.craft[way] - moon.place[way], -moon.angle[way])
        scene.trajectory_set(f"{name}-way", frame=turning[name]).add(lifted(strand, flight.speed[way]))

    stop = int(np.searchsorted(day, at.clock[-1][1]))
    two_burns, loop = two_burns_on_the_line(flight, left, angle[stop], off[stop])
    scene.trajectory_set("two-burns", frame=line).add(two_burns)
    scene.trajectory_set("two-burns-loop", frame=line).add(loop)
    still("two-burns-begin", two_burns[0])
    still("two-burns-end", two_burns[-1])

    gone = float(np.interp(day[let_go], film.day[moving], film.second[moving]))
    last = seen((0, 0), (at.stop - 1.2, 0), (at.stop, 1))
    table = [
        (note or month(flight.departure), "Δv [km/s]", "Time [d]", COLORS["gray"]),
        ("Manifolds", written(flight.delta_v, "0.00"), written(flight.days, "00.0"), None),
        ("Hohmann", written(flight.two_burns.delta_v, "0.00"), written(flight.two_burns.days, "00.0"), COLORS["gray"]),
    ]
    opacity = {
        "ganymede": [
            (0, 0.5),
            (BURN + 1.0, 0.5),
            (BURN + 4.0, BEHIND),
            (at.arrival - 1.5, BEHIND),
            (at.arrival, 0),
            (at.pull_out + 1.0, 0),
            (at.stop, BEHIND),
        ],
        "europa": [(0, 0.1), (BURN - 1.6, 0.1), (BURN + 0.6, 0.5), (at.stop - 1.6, 0.5), (at.stop + 0.4, BEHIND)],
    }
    ways = {
        "ganymede": seen((0, 0.9), (BURN + 0.2, 0.9), (BURN + 3.0, 0)),
        "europa": seen((0, 0), (BURN - 1.0, 0), (BURN + 0.4, 0.95), (at.stop - 1.6, 0.95), (at.stop + 0.4, 0)),
    }
    layers = [
        ty.trajectories("sight", 0, line=False, **here),
        ty.stars("stars", frame=jupiter),
        *(ty.trajectories(f"{name}-orbit", 0, color=COLORS["gray"], opacity=0.35, width=1.0, **here) for name in flight.moons),
        *(
            ty.trajectories(f"{name}-manifold-{part}", "all", color=MANIFOLD[name], opacity=keys, width=1.0, **here)
            for name, (first, *later) in opacity.items()
            for part, keys in (
                ("short", seen(first, (LONGER_FROM, first[1]), (LONGER_FROM, 0))),
                ("long", seen((0, 0), (LONGER_FROM, 0), (LONGER_FROM, first[1]), *later)),
            )
        ),
        ty.trajectories("two-burns", 0, color=COLORS["gray"], dash=(9, 7), width=2.0, opacity=last, **here),
        ty.trajectories("two-burns-loop", 0, color=COLORS["gray"], width=1.2, opacity=last, **here),
        *(ty.trajectories(f"{name}-way", 0, color=MANIFOLD[name], opacity=ways[name], width=1.6, **here) for name in flight.moons),
        ty.trajectories("craft", 0, reveal="grow", width=2.4, before="hidden", **here),
        *(
            ty.trajectories(
                name, 0, line=False, head={"shape": "ring", "size": 14, "edge_width": 1.8, "color": COLORS[color]}, opacity=shown, **here
            )
            for name, color, shown in (
                ("ring", "ganymede", seen((0, 0), (gone, 0), (gone + 0.8, 1), (at.arrival, 1), (at.arrival + 1.0, 0))),
                ("two-burns-begin", "gray", last),
                ("two-burns-end", "gray", last),
            )
        ),
        *(ty.body(name, size=1, true_size=True) for name in ("jupiter", *(f"{name}-globe" for name in flight.moons))),
        *(
            ty.label(name.title(), ty.at_member(place, 0), offset=(NAME_LEFT, 0), align="start", baseline="middle", size=13)
            for name, place in (("jupiter", "jupiter-edge"), *((name, f"{name}-path") for name in flight.moons))
        ),
        ty.trajectories("burn", 0, line=False, head={"size": 9}, opacity=seen((0, 0), (BURN, 0), (BURN + 0.25, 1)), **here),
        ty.trajectories("craft", 0, line=False, head={"size": 8}, **here),
        ty.label(
            "Height: speed about Jupiter",
            ty.at_screen(0.5, 0.0),
            offset=(0, 48),
            align="center",
            size=14,
            color=COLORS["gray"],
            opacity=seen((0, 0), (10.6, 0), (11.2, 1), (13.4, 1), (14.0, 0)),
        ),
        *(
            ty.label(
                word,
                ty.at_screen(0.0, 0.0),
                offset=(x, 48 + 22 * row),
                align="start",
                baseline="top",
                size=14,
                **({} if color is None else {"color": color}),
                opacity=last,
            )
            for row, (*words, color) in enumerate(table)
            for x, word in zip((58, 146, 230), words, strict=True)
            if word
        ),
    ]
    scene.panel(
        "film",
        frame=jupiter,
        reference=ty.reference("craft", 0),
        layers=layers,
        camera={"kind": "3d", "up": "z", "keyframes": camera_keys(film, ty.follow(0, 0))},
        label="Transfer",
    )
    scene.clock(
        "epoch",
        channels=["t"],
        labels=["Time [d]"],
        keyframes=[(second, value, "through") for second, value in at.clock],
        frame_count=round(FRAMES_PER_SECOND * at.end),
        seconds=at.end,
        end="stop",
    )
    scene.playback()
    return scene


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Write the film of the transfer from Ganymede to Europa.")
    parser.add_argument("--out", type=Path, default=PAGE)
    parser.add_argument("--transfer", type=Path, default=FILE)
    parser.add_argument("--note", default="", help="the text in place of the month of the departure, e.g. Preliminary")
    args = parser.parse_args()
    print(scene_of(load(args.transfer), args.note).write_html(args.out, autoplay=False))
