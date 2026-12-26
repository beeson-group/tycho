from __future__ import annotations

import argparse
import hashlib
import inspect
import sys
import time
from collections.abc import Sequence
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, NamedTuple

import numpy as np

import pytycho as ty

HERE = Path(__file__).resolve().parent
INPUT_SHA256: str | None = "275b4633ae19e3eaea9006a24137815f3c468fc6d2a62137a1893f7d9785f15b"
MOONS_INPUT = "inner-moons.tyd"
MOONS_SHA256: str | None = "e8b3f60e9111f96b8eafa3306182f0bce06e4000648fd642b342a3713007de6c"
SMALL_MOONS_INPUT = "small-moons.tyd"
SMALL_MOONS_SHA256: str | None = "d1d4d64f828c7b47e64cd479d8d79d884a6730f639fe93dbbc7dac74513cc715"
TITLE = "Solar system ephemeris, 1972 to 2062"
AU_KM = 1.495978707e8
GM_SUN_AU3_PER_DAY2 = 2.959122082855911e-4
SECONDS_PER_DAY = 86400.0
START_DAY = -10227.5
STOP_DAY = 22645.5
SECONDS_PER_YEAR = 10.0
FRAMES_PER_DAY = 1440
DAYS_PER_YEAR = 365.25
SECONDS_PER_MOON_REVOLUTION = 4.0
SECONDS_PER_PLANET_TURN = 1.0
SECONDS_PER_TURN_WITHOUT_MOONS = 12.0
DAYS_PER_CENTURY = 36525.0
J2000 = datetime(2000, 1, 1, 12)
SUN_TOLERANCE_AU = 1e-4
ORBIT_POINTS = 721
REVOLUTION_POINTS = 181
PLUTO_SAMPLES_PER_CHARON_REVOLUTION = 3
TRAIL_REVOLUTIONS = 0.3
MOON_TRAIL_REVOLUTIONS = 0.9
HOME_ELEVATION = 25.0
HOME_AZIMUTH = -100.0
VIEW_MARGIN = 1.2
WIDEST_PANEL_ASPECT = 2.4
PERSPECTIVE_FOV_DEG = 35.0
MOONLESS_VIEW_RADII = 3.5
MOON_VIEW_GLOBES = 3.0
MOON_VIEW_ASPECT = 2.0
SATURN_RING_OUTER_RADII = 136775.0 / 60268.0
PLANET_VIEW_ELEVATION = 30.0
PHASE_ANGLE_DEG = 35.0
MIN_PLANE_OPENING_DEG = 15.0
DATE = {"epoch": "2000-01-01T12:00", "to": "minute"}
LABEL_SEPARATION_PX = 40.0
PHONE_WIDTH_PX = 390.0
THEME = {"background": "#000000", "foreground": "#d0d0d0", "grid": "#404040"}
ORBIT_COLOR = "#5a5a5a"
GRID_OPACITY = 0.6
STARS = "stars"
L_POINT_COLOR = "#8c8c8c"
SUN_SIZE = 14.0
PLANET_SIZE = 10.0
DOT_SIZE = 5.0
NO_DOT_SIZE = 0.5
MOON_SIZE = 7.0
LISTED_MOON_SIZE = 3.0
SMALL_MOON_SIZE = 4.0
SMALL_MOON_COLOR = "#a8a8a8"
L_POINT_SIZE = 4.0
PASSAGE_TOLERANCE_SHARE = 0.0025
PASSAGE_TOLERANCE_PX = 0.5


NAIF_ID = {
    "sun": 10,
    "mercury": 199,
    "venus": 299,
    "earth": 399,
    "mars": 499,
    "jupiter": 599,
    "saturn": 699,
    "uranus": 799,
    "neptune": 899,
    "pluto": 999,
    "moon": 301,
    "phobos": 401,
    "deimos": 402,
    "io": 501,
    "europa": 502,
    "ganymede": 503,
    "callisto": 504,
    "enceladus": 602,
    "titan": 606,
    "titania": 703,
    "oberon": 704,
    "triton": 801,
    "charon": 901,
}


class Planet(NamedTuple):
    name: str
    label: str
    radius_km: float
    gm: float
    color: str
    pole_deg: tuple[float, float]
    meridian_deg: tuple[float, float]
    rings: bool = False


class Moon(NamedTuple):
    name: str
    label: str
    planet: str
    radius_km: float
    gm: float
    color: str
    pole_deg: tuple[float, float]
    meridian_deg: tuple[float, float]


class InnerMoon(NamedTuple):
    name: str
    label: str
    planet: str
    radius_km: float
    gm: float | None
    color: str
    pole_deg: tuple[float, float] | None
    meridian_deg: tuple[float, float] | None
    mapped: bool = False


PLANETS = (
    Planet("mercury", "Mercury", 2439.7, 22031.868551, "#B7A897", (281.0103, 61.4155), (329.5988, 6.1385108)),
    Planet("venus", "Venus", 6051.8, 324858.592, "#D5A870", (272.76, 67.16), (160.20, -1.4813688)),
    Planet("earth", "Earth", 6371.0, 398600.435507, "#82A2C3", (0.0, 90.0), (190.147, 360.9856235)),
    Planet("mars", "Mars", 3389.5, 42828.375816, "#BA8B81", (317.269202, 54.432516), (176.049863, 350.891982443297)),
    Planet("jupiter", "Jupiter", 69911.0, 126686531.9, "#D39C7E", (268.056595, 64.495303), (284.95, 870.5360000)),
    Planet("saturn", "Saturn", 58232.0, 37931206.234, "#A49B72", (40.589, 83.537), (38.90, 810.7939024), rings=True),
    Planet("uranus", "Uranus", 25362.0, 5793951.256, "#93B8BE", (257.311, -15.175), (203.81, -501.1600928)),
    Planet("neptune", "Neptune", 24622.0, 6835099.97, "#6BB797", (299.36, 43.46), (249.978, 541.1397757)),
    Planet("pluto", "Pluto", 1188.3, 869.6, "#c9b49a", (132.993, -6.163), (302.695, 56.3625225)),
)
MOONS = (
    Moon("moon", "Moon", "earth", 1737.4, 4902.800118, "#c8c8c8", (269.9949, 66.5392), (38.3213, 13.17635815)),
    Moon("phobos", "Phobos", "mars", 11.08, 7.087e-4, "#9a8a7a", (317.67071657, 52.88627266), (35.1877444, 1128.84475928)),
    Moon("deimos", "Deimos", "mars", 6.2, 9.615e-5, "#b0a090", (316.65705808, 53.50992033), (79.39932954, 285.16188899)),
    Moon("io", "Io", "jupiter", 1821.6, 5959.916, "#e8d36a", (268.05, 64.50), (200.39, 203.4889538)),
    Moon("europa", "Europa", "jupiter", 1560.8, 3202.739, "#c9b38f", (268.08, 64.51), (36.022, 101.3747235)),
    Moon("ganymede", "Ganymede", "jupiter", 2634.1, 9887.834, "#a09888", (268.20, 64.57), (44.064, 50.3176081)),
    Moon("callisto", "Callisto", "jupiter", 2410.3, 7179.289, "#7d7468", (268.72, 64.83), (259.51, 21.5710715)),
    Moon("enceladus", "Enceladus", "saturn", 252.1, 7.211, "#e8f0f8", (40.66, 83.52), (6.32, 262.7318996)),
    Moon("titan", "Titan", "saturn", 2574.7, 8978.1382, "#e0b060", (39.4827, 83.4279), (186.5855, 22.5769768)),
    Moon("titania", "Titania", "uranus", 788.4, 228.2, "#b8b0a8", (257.43, -15.10), (77.74, -41.3514316)),
    Moon("oberon", "Oberon", "uranus", 761.4, 192.4, "#a89890", (257.43, -15.10), (6.77, -26.7394932)),
    Moon("triton", "Triton", "neptune", 1353.4, 1428.495, "#d8c8c0", (299.36, 41.17), (296.53, -61.2572637)),
    Moon("charon", "Charon", "pluto", 606.0, 105.88, "#a8a098", (132.993, -6.163), (122.695, 56.3625225)),
)
INNER_MOONS = (
    InnerMoon("metis", "Metis", "jupiter", 21.5, None, "#8f5f4c", (268.05, 64.49), None),
    InnerMoon("adrastea", "Adrastea", "jupiter", 8.2, None, "#93644f", (268.05, 64.49), None),
    InnerMoon("amalthea", "Amalthea", "jupiter", 83.5, 0.1645635, "#a86c54", (268.05, 64.49), None, mapped=True),
    InnerMoon("thebe", "Thebe", "jupiter", 49.3, None, "#8a7060", (268.05, 64.49), None),
    InnerMoon("s-2009-s-2", "S/2009 S 2", "saturn", 7.5, None, "#c0b49c", None, None),
    InnerMoon("pan", "Pan", "saturn", 13.7, 0.00028, "#cabda8", (40.6, 83.5), None),
    InnerMoon("daphnis", "Daphnis", "saturn", 3.9, 4.54e-06, "#c9bda9", None, None),
    InnerMoon("atlas", "Atlas", "saturn", 14.9, 0.0003706118, "#c8bca8", (40.58, 83.53), None),
    InnerMoon("prometheus", "Prometheus", "saturn", 42.8, 0.01070896, "#d6cebf", (40.58, 83.53), None),
    InnerMoon("pandora", "Pandora", "saturn", 40.0, 0.009257607, "#d3ccbf", (40.58, 83.53), None),
    InnerMoon("epimetheus", "Epimetheus", "saturn", 58.6, 0.03513574, "#b6b1a8", (40.58, 83.52), None),
    InnerMoon("janus", "Janus", "saturn", 89.0, 0.1266171, "#bab5ac", (40.58, 83.52), None),
    InnerMoon("aegaeon", "Aegaeon", "saturn", 0.33, None, "#8c877f", None, None),
    InnerMoon("mimas", "Mimas", "saturn", 198.2, 2.503489, "#d2d1cd", (40.66, 83.52), None, mapped=True),
    InnerMoon("methone", "Methone", "saturn", 1.45, None, "#c2bfb8", None, None),
    InnerMoon("anthe", "Anthe", "saturn", 0.5, None, "#c0bdb6", None, None),
    InnerMoon("pallene", "Pallene", "saturn", 2.23, None, "#bfbcb5", None, None),
    InnerMoon("tethys", "Tethys", "saturn", 531.1, 41.21353, "#dddcd8", (40.66, 83.52), None, mapped=True),
    InnerMoon("telesto", "Telesto", "saturn", 12.3, None, "#dcdbd7", (50.51, 84.06), None),
    InnerMoon("calypso", "Calypso", "saturn", 9.5, None, "#e8e7e4", (36.41, 85.04), None),
    InnerMoon("helene", "Helene", "saturn", 18.1, 0.000475742, "#e3e2de", (40.85, 83.34), None),
    InnerMoon("polydeuces", "Polydeuces", "saturn", 1.53, None, "#c6c3bc", None, None),
    InnerMoon("dione", "Dione", "saturn", 561.4, 73.11607, "#cdcbc5", (40.66, 83.52), None, mapped=True),
    InnerMoon("rhea", "Rhea", "saturn", 763.5, 153.9418, "#d0cdc6", (40.38, 83.55), None, mapped=True),
    InnerMoon("hyperion", "Hyperion", "saturn", 135.0, 0.3704914, "#b39a80", None, None),
    InnerMoon("iapetus", "Iapetus", "saturn", 734.3, 120.5151, "#a3988a", (318.16, 75.03), None, mapped=True),
    InnerMoon("cordelia", "Cordelia", "uranus", 21.0, 0.00406, "#75716c", (257.31, -15.18), None),
    InnerMoon("ophelia", "Ophelia", "uranus", 23.0, 0.00238, "#75716c", (257.31, -15.18), None),
    InnerMoon("s-2025-u-1", "S/2025 U 1", "uranus", 5.0, None, "#74706c", None, None),
    InnerMoon("bianca", "Bianca", "uranus", 27.0, None, "#75716c", (257.31, -15.18), None),
    InnerMoon("cressida", "Cressida", "uranus", 41.0, 0.01227, "#75716c", (257.31, -15.18), None),
    InnerMoon("desdemona", "Desdemona", "uranus", 35.0, None, "#75716c", (257.31, -15.18), None),
    InnerMoon("juliet", "Juliet", "uranus", 53.0, None, "#75716c", (257.31, -15.18), None),
    InnerMoon("portia", "Portia", "uranus", 70.0, None, "#75716c", (257.31, -15.18), None),
    InnerMoon("rosalind", "Rosalind", "uranus", 36.0, None, "#7a6e65", (257.31, -15.18), None),
    InnerMoon("cupid", "Cupid", "uranus", 8.9, None, "#75716c", None, None),
    InnerMoon("belinda", "Belinda", "uranus", 45.0, None, "#75716c", (257.31, -15.18), None),
    InnerMoon("perdita", "Perdita", "uranus", 13.3, None, "#75716c", None, None),
    InnerMoon("puck", "Puck", "uranus", 81.0, None, "#7b7b7a", (257.31, -15.18), None),
    InnerMoon("mab", "Mab", "uranus", 12.4, None, "#8b99a6", None, None),
    InnerMoon("miranda", "Miranda", "uranus", 235.8, 4.105527, "#b9bbbb", (257.43, -15.08), None, mapped=True),
    InnerMoon("ariel", "Ariel", "uranus", 578.9, 83.43075, "#c2beb7", (257.43, -15.1), None, mapped=True),
    InnerMoon("umbriel", "Umbriel", "uranus", 584.7, 85.403, "#8f8b86", (257.43, -15.1), None, mapped=True),
    InnerMoon("naiad", "Naiad", "neptune", 33.0, 0.008530281, "#74726f", (299.36, 43.36), None),
    InnerMoon("thalassa", "Thalassa", "neptune", 41.0, 0.02358873, "#74726f", (299.36, 43.45), None),
    InnerMoon("despina", "Despina", "neptune", 75.0, None, "#74726f", (299.36, 43.45), None),
    InnerMoon("galatea", "Galatea", "neptune", 88.0, None, "#74726f", (299.36, 43.43), None),
    InnerMoon("larissa", "Larissa", "neptune", 97.0, None, "#74726f", (299.36, 43.41), None),
    InnerMoon("hippocamp", "Hippocamp", "neptune", 17.4, None, "#74726f", None, None),
    InnerMoon("proteus", "Proteus", "neptune", 210.0, None, "#7a7875", (299.27, 42.91), None),
    InnerMoon("styx", "Styx", "pluto", 5.2, None, "#c0beba", (196.0, 61.0), (0.0, 360.0 / 3.24)),
    InnerMoon("nix", "Nix", "pluto", 18.0, None, "#b8b5b1", (350.0, 42.0), (0.0, 360.0 / 1.829)),
    InnerMoon("kerberos", "Kerberos", "pluto", 6.0, None, "#b7b4b0", (222.0, 72.0), (0.0, 360.0 / 5.31)),
    InnerMoon("hydra", "Hydra", "pluto", 18.5, None, "#cdd0d3", (257.0, -24.0), (0.0, 360.0 / 0.4295)),
)
ALL_MOONS = (*MOONS, *INNER_MOONS)
TRITON_N7 = (177.85, 52.316 / DAYS_PER_CENTURY)
MARS_SLOW_RATE = 0.5042615 / DAYS_PER_CENTURY
PERIODIC_TERMS = {
    "mars": (
        ((79.398797, MARS_SLOW_RATE), 0.419057, 0.0, 0.0),
        ((166.325722, MARS_SLOW_RATE), 0.0, 1.591274, 0.0),
        ((95.391654, MARS_SLOW_RATE), 0.0, 0.0, 0.584542),
    ),
    "moon": (
        ((125.045, -0.0529921), -3.8787, 1.5419, 3.5610),
        ((250.089, -0.1059842), -0.1204, 0.0239, 0.1208),
        ((260.008, 13.0120009), 0.0700, -0.0278, -0.0642),
    ),
    "deimos": (
        ((121.46893664, 660.22803474 / DAYS_PER_CENTURY), 3.09217726, 1.83936004, -2.73954829),
        ((231.05028581, 660.99123540 / DAYS_PER_CENTURY), 0.22980637, 0.14325320, -0.39968606),
        ((251.37314025, 1320.50145245 / DAYS_PER_CENTURY), 0.06418655, 0.01911409, -0.06563259),
        ((217.98635955, 38.67776891 / DAYS_PER_CENTURY), 0.02533537, -0.01482590, -0.02912940),
        ((196.19729402, 77.39657188 / DAYS_PER_CENTURY), 0.00778695, 0.00192430, 0.01699160),
    ),
    "triton": tuple(
        ((k * TRITON_N7[0], k * TRITON_N7[1]), alpha, delta, w)
        for k, (alpha, delta, w) in enumerate(
            zip(
                (-32.35, -6.28, -2.08, -0.74, -0.28, -0.11, -0.07, -0.02, -0.01),
                (22.55, 2.10, 0.55, 0.16, 0.05, 0.02, 0.01, 0.0, 0.0),
                (22.25, 6.73, 2.05, 0.74, 0.28, 0.11, 0.05, 0.02, 0.01),
                strict=True,
            ),
            start=1,
        )
    ),
}
HELD_AT_MIDDLE = ("mars", "triton")
SMALL_BODIES = (("ceres", "Ceres", 469.7, "#b0aaa0"), ("halley", "Halley", None, "#d8ecff"))
SPACECRAFT = (
    ("pioneer-10", "Pioneer 10", "#ff9f40"),
    ("pioneer-11", "Pioneer 11", "#ffc94d"),
    ("voyager-1", "Voyager 1", "#7cf07c"),
    ("voyager-2", "Voyager 2", "#40d9c0"),
    ("new-horizons", "New Horizons", "#ff6ad5"),
)
SPACECRAFT_PATH_COLOR = "#808080"
SUN_RADIUS_KM = 695700.0
SUN_COLOR = "#FFCC33"
LEGEND_AT = (0.99, 0.99)
SUN_POLE_DEG = (286.13, 63.87)
SUN_MERIDIAN_DEG = (84.176, 14.1844000)
OBLIQUITY = inspect.signature(ty.Scene.body_fixed_frame).parameters["obliquity"].default
ROUND_MOONS = 6
FITTED_INNER_MOONS = ("hydra",)
LIBRATION_STEP_DAYS = 10.0
LIBRATION_TOLERANCE_DEG = 1.0
POSES_PER_ORBIT = 16
UNTIL = "until 2050"
ASSUMED_SPIN = "assumed spin"
L_POINTS = ("L1", "L2", "L3", "L4", "L5")
L_LABELS = {name: rf"$\mathcal{{L}}_{name[1]}$" for name in L_POINTS}
WINDOW = np.arange(-3, 5)


class OlderInput(SystemExit):
    pass


class Ephemeris:
    def __init__(self, *containers: ty.Container) -> None:
        self.meta = {"bodies": {name: meta for container in containers for name, meta in container.meta["bodies"].items()}}
        self.holder = {name: container for container in containers for name in container.names}

    def array(self, name: str) -> np.ndarray:
        return self.holder[name].array(name)


def read_input(path: Path) -> Ephemeris:
    if not path.is_file():
        raise SystemExit(
            f"{path} does not exist. Download ephemeris.tyd from the GitHub Release or write it with fetch.py, as README.md says"
        )
    source = ty.Container(path.read_bytes())
    if "kernels" not in source.meta:
        raise OlderInput(f"{path} was written by a fetch.py without SPICE kernels. Download it again, or write it with fetch.py")
    moons, small = path.with_name(MOONS_INPUT), path.with_name(SMALL_MOONS_INPUT)
    for file in (moons, small):
        if not file.is_file():
            raise OlderInput(f"{file} does not exist. Download it from the GitHub Release, or write it with fetch_moons.py")
    for file, expected in ((path, INPUT_SHA256), (moons, MOONS_SHA256), (small, SMALL_MOONS_SHA256)):
        if expected is not None and (digest := hashlib.sha256(file.read_bytes()).hexdigest()) != expected:
            raise SystemExit(f"{file} has SHA-256 {digest}, not the {expected} of the released input")
    return Ephemeris(source, ty.Container.read(moons), ty.Container.read(small))


def collinear_points(mu: float) -> tuple[float, float, float]:
    def force(x: float) -> float:
        return x - (1 - mu) * (x + mu) / abs(x + mu) ** 3 - mu * (x - 1 + mu) / abs(x - 1 + mu) ** 3

    def root(lo: float, hi: float) -> float:
        for _ in range(200):
            mid = (lo + hi) / 2
            if (force(lo) < 0) == (force(mid) < 0):
                lo = mid
            else:
                hi = mid
        return (lo + hi) / 2

    hill = (mu / 3) ** (1 / 3)
    l1 = root(1 - mu - 3 * hill, 1 - mu - 1e-6 * hill)
    l2 = root(1 - mu + 1e-6 * hill, 1 - mu + 3 * hill)
    l3 = root(-1 - mu - 0.5, -mu - 0.5)
    return l1 + mu, l2 + mu, l3 + mu


def rotation_matrix(axis: str, angle: np.ndarray) -> np.ndarray:
    c, s = np.cos(angle), np.sin(angle)
    one, zero = np.ones_like(c), np.zeros_like(c)
    rows = {
        "x": ((one, zero, zero), (zero, c, -s), (zero, s, c)),
        "z": ((c, -s, zero), (s, c, zero), (zero, zero, one)),
    }[axis]
    return np.moveaxis(np.array(rows, dtype=np.float64), (0, 1), (-2, -1))


def lagrange_weights(s: np.ndarray) -> np.ndarray:
    w = np.ones((*np.shape(s), len(WINDOW)))
    for j, node in enumerate(WINDOW):
        for other in WINDOW:
            if other != node:
                w[..., j] *= (s - other) / (node - other)
    return w


def out_of_frame(frame: dict[str, float] | None, t: np.ndarray, y: np.ndarray) -> np.ndarray:
    if frame is None:
        return y
    turn = (
        rotation_matrix("z", -(frame["phase"] + frame["phase_rate"] * t))
        @ rotation_matrix("x", np.full(np.shape(t), -frame["tilt"]))
        @ rotation_matrix("z", -(frame["node"] + frame["node_rate"] * t))
        @ rotation_matrix("x", np.array(-frame["pole_tilt"]))
        @ rotation_matrix("z", np.array(-frame["pole_node"]))
    )
    return np.einsum("...ji,...j->...i", turn, y)


def positions_at(source: Ephemeris, name: str, at: np.ndarray) -> np.ndarray:
    meta = source.meta["bodies"][name]
    at = np.asarray(at, dtype=np.float64)
    y = source.array(f"{name}/positions").astype(np.float64)
    if "step" not in meta:
        t = source.array(f"{name}/time")
        return np.column_stack([np.interp(at, t, y[:, k]) for k in range(3)])
    x = (at - meta["start"]) / meta["step"]
    k = np.clip(np.floor(x).astype(np.int64), 3, len(y) - 5)
    read = np.einsum("nj,njc->nc", lagrange_weights(x - k), y[k[:, None] + WINDOW[None, :]])
    return out_of_frame(meta.get("frame"), at, read)


def sidereal_period(frame: dict[str, float]) -> float:
    return float(2 * np.pi / abs(frame["phase_rate"] + frame["node_rate"]))


def center_of_pluto(source: Ephemeris) -> tuple[np.ndarray, float, float]:
    pluto = next(p for p in PLANETS if p.name == "pluto")
    charon = next(m for m in MOONS if m.name == "charon")
    share = charon.gm / (pluto.gm + charon.gm)
    step = sidereal_period(source.meta["bodies"]["charon"]["frame"]) / PLUTO_SAMPLES_PER_CHARON_REVOLUTION
    t = START_DAY - 3 * step + np.arange(int(np.ceil((STOP_DAY - START_DAY) / step)) + 7) * step
    y = positions_at(source, "pluto", t) - share * positions_at(source, "charon", t)
    quantum = source.meta["bodies"]["pluto"]["quantum_km"]
    return np.round(y / quantum) * quantum, float(t[0]), step


def stored_dtype(y: np.ndarray) -> str:
    return "float32" if np.array_equal(y.astype(np.float32), y) else "float64"


def osculating_orbit(position: np.ndarray, velocity: np.ndarray, gm: float, points: int = ORBIT_POINTS) -> np.ndarray:
    momentum = np.cross(position, velocity)
    eccentricity = np.cross(velocity, momentum) / gm - position / np.linalg.norm(position)
    e = float(np.linalg.norm(eccentricity))
    a = 1.0 / (2.0 / np.linalg.norm(position) - velocity @ velocity / gm)
    periapsis = eccentricity / e
    side = np.cross(momentum / np.linalg.norm(momentum), periapsis)
    anomaly = np.linspace(0.0, 2 * np.pi, points)
    x = a * (np.cos(anomaly) - e)
    y = a * np.sqrt(1 - e * e) * np.sin(anomaly)
    return x[:, None] * periapsis + y[:, None] * side


def period_days(positions_au: np.ndarray, velocity: np.ndarray) -> float:
    a = 1.0 / (2.0 / np.linalg.norm(positions_au) - velocity @ velocity / GM_SUN_AU3_PER_DAY2)
    return float(2 * np.pi * np.sqrt(a**3 / GM_SUN_AU3_PER_DAY2))


def state_at_j2000(source: Ephemeris, name: str) -> tuple[np.ndarray, np.ndarray]:
    before, at, after = positions_at(source, name, np.array([-0.5, 0.0, 0.5]))
    return at, after - before


def pole(pole_deg: tuple[float, float]) -> np.ndarray:
    ra, dec = np.radians(pole_deg)
    equatorial = np.array([np.cos(dec) * np.cos(ra), np.cos(dec) * np.sin(ra), np.sin(dec)])
    return rotation_matrix("x", np.array(-OBLIQUITY)) @ equatorial


def plane_angles(normal: np.ndarray) -> tuple[float, float]:
    return float(-np.pi / 2 - np.arctan2(normal[1], normal[0])), float(-np.arccos(np.clip(normal[2], -1.0, 1.0)))


def view_rotation(normal: np.ndarray) -> np.ndarray:
    node, tilt = plane_angles(normal)
    return rotation_matrix("x", np.array(tilt)) @ rotation_matrix("z", np.array(node))


def sun_in_view(source: Ephemeris, planet: Planet, normal: np.ndarray, day: np.ndarray) -> np.ndarray:
    sun = -positions_at(source, planet.name, day)
    return sun @ view_rotation(normal).T / np.linalg.norm(sun, axis=1, keepdims=True)


def day_side_camera(sun: np.ndarray, plane: np.ndarray | None = None) -> tuple[float, float]:
    sun_azimuth, sun_elevation = np.arctan2(sun[1], sun[0]), np.arcsin(np.clip(sun[2], -1.0, 1.0))
    above = PLANET_VIEW_ELEVATION - np.degrees(sun_elevation) <= PHASE_ANGLE_DEG
    candidates = []
    for elevation_deg in (PLANET_VIEW_ELEVATION, -PLANET_VIEW_ELEVATION) if above else (-PLANET_VIEW_ELEVATION, PLANET_VIEW_ELEVATION):
        elevation = np.radians(elevation_deg)
        turn = (np.cos(np.radians(PHASE_ANGLE_DEG)) - np.sin(elevation) * np.sin(sun_elevation)) / (
            np.cos(elevation) * np.cos(sun_elevation)
        )
        for side in (1.0, -1.0):
            candidates.append((float(np.degrees(sun_azimuth + side * np.arccos(np.clip(turn, -1.0, 1.0)))), elevation_deg))
    if plane is None or plane_opening(candidates[0], plane) >= MIN_PLANE_OPENING_DEG:
        return candidates[0]
    return max(candidates, key=lambda c: plane_opening(c, plane))


def plane_opening(camera: tuple[float, float], plane: np.ndarray) -> float:
    return float(np.degrees(np.arcsin(min(1.0, abs(camera_direction(*camera) @ plane)))))


def camera_direction(azimuth: float, elevation: float) -> np.ndarray:
    a, e = np.radians(azimuth), np.radians(elevation)
    return np.array([np.cos(e) * np.cos(a), np.cos(e) * np.sin(a), np.sin(e)])


def screen_axes(azimuth: float, elevation: float) -> tuple[np.ndarray, np.ndarray]:
    normal = camera_direction(azimuth, elevation)
    right = np.cross([0.0, 0.0, 1.0], normal)
    right /= np.linalg.norm(right)
    return right, np.cross(normal, right)


def fitted_width(points: np.ndarray, azimuth: float, elevation: float) -> float:
    right, up = screen_axes(azimuth, elevation)
    nearer = 2 * np.tan(np.radians(PERSPECTIVE_FOV_DEG) / 2) * WIDEST_PANEL_ASPECT * (points @ camera_direction(azimuth, elevation))
    across = 2 * VIEW_MARGIN * np.abs(points @ right) + np.maximum(nearer, 0.0)
    upward = 2 * VIEW_MARGIN * WIDEST_PANEL_ASPECT * np.abs(points @ up) + nearer
    return float(max(across.max(), upward.max()))


def plane_frame(scene: ty.Scene, id: str, parent: Any, normal: np.ndarray, label: str | None = None) -> str:
    node, tilt = plane_angles(normal)
    scene.frame(f"{id}-node", parent=parent, rotation=ty.rotation("z", float(node)))
    scene.frame(id, label=label, parent=f"{id}-node", rotation=ty.rotation("x", float(tilt)), unit="km")
    return id


def iau_rotation(moon: Planet | Moon, day: np.ndarray) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    day = np.asarray(day, dtype=float)
    alpha = np.full(day.shape, moon.pole_deg[0])
    delta = np.full(day.shape, moon.pole_deg[1])
    w = moon.meridian_deg[0] + moon.meridian_deg[1] * day
    for (phase, rate), a, d, m in PERIODIC_TERMS.get(moon.name, ()):
        argument = np.radians(phase + rate * day)
        alpha, delta, w = alpha + a * np.sin(argument), delta + d * np.cos(argument), w + m * np.sin(argument)
    return alpha, delta, w


def held_rotation(moon: Planet | Moon) -> tuple[tuple[float, float], tuple[float, float]]:
    if moon.name not in HELD_AT_MIDDLE:
        return moon.pole_deg, moon.meridian_deg
    alpha, delta, _ = iau_rotation(moon, np.array((START_DAY + STOP_DAY) / 2))
    _, _, (w_start, w_stop) = iau_rotation(moon, np.array([START_DAY, STOP_DAY]))
    rate = (w_stop - w_start) / (STOP_DAY - START_DAY)
    return (float(alpha), float(delta)), (float(w_start - rate * START_DAY), float(rate))


def pole_error_deg(moon: Planet | Moon) -> float:
    days = np.arange(START_DAY, STOP_DAY + 1.0)
    alpha, delta, _ = iau_rotation(moon, days)
    held = pole(held_rotation(moon)[0])
    poles = np.array([pole((a, d)) for a, d in zip(alpha, delta, strict=True)])
    return float(np.degrees(np.arccos(np.clip(poles @ held, -1.0, 1.0)).max()))


def thinned(t: np.ndarray, y: np.ndarray, tolerance: float) -> np.ndarray:
    kept, stack = {0, len(t) - 1}, [(0, len(t) - 1)]
    while stack:
        i, j = stack.pop()
        off = np.abs(y[i : j + 1] - np.interp(t[i : j + 1], t[[i, j]], y[[i, j]]))
        if off.max() > tolerance:
            k = i + int(off.argmax())
            kept.add(k)
            stack += [(i, k), (k, j)]
    return np.array(sorted(kept))


def spin_of(source: Ephemeris, moon: InnerMoon) -> dict[str, Any]:
    meta = source.meta["bodies"][moon.name]
    pole_deg = moon.pole_deg
    if pole_deg is None:
        x, y, z = rotation_matrix("x", np.array(OBLIQUITY)) @ np.array(meta["normal"])
        pole_deg = float(np.degrees(np.arctan2(y, x)) % 360), float(np.degrees(np.arcsin(z)))
    if moon.meridian_deg is not None:
        return {"pole_deg": pole_deg, "meridian_deg": moon.meridian_deg}
    axis = pole(pole_deg)
    node = np.cross(rotation_matrix("x", np.array(-OBLIQUITY)) @ np.array([0.0, 0.0, 1.0]), axis)
    node /= np.linalg.norm(node)
    period = sidereal_period(meta["frame"])
    rate = float(np.sign(axis @ np.array(meta["normal"])) * 360.0 / period)
    days = np.arange(START_DAY + period / 2, min(STOP_DAY, meta["last"]) - period / 2, LIBRATION_STEP_DAYS)
    around = days[:, None] + period * ((np.arange(POSES_PER_ORBIT) + 0.5) / POSES_PER_ORBIT - 0.5)
    toward = -positions_at(source, moon.name, around.ravel())
    turned = np.arctan2(toward @ np.cross(axis, node), toward @ node) - np.radians(rate * around.ravel())
    ahead = np.degrees(np.unwrap(np.angle(np.exp(1j * turned).reshape(around.shape).mean(axis=1))))
    kept = thinned(days, ahead, LIBRATION_TOLERANCE_DEG)
    return {"pole_deg": pole_deg, "meridian_deg": (0.0, rate), "libration_deg": (days[kept], ahead[kept])}


def spin_frame(
    scene: ty.Scene,
    id: str,
    parent: Any,
    pole_deg: tuple[float, float],
    meridian_deg: tuple[float, float],
    libration_deg: tuple[np.ndarray, np.ndarray] | None = None,
    stop: float = STOP_DAY,
) -> Any:
    return scene.body_fixed_frame(
        id,
        parent=parent,
        pole=tuple(np.radians(pole_deg)),
        prime_meridian=tuple(np.radians(meridian_deg)),
        clock_span=(START_DAY, stop),
        libration=None if libration_deg is None else (libration_deg[0], np.radians(libration_deg[1])),
        clock_channel="t",
    )


def trail_fraction(revolutions: float, period: float, span: float) -> float:
    return float(min(1.0, revolutions * period / span))


def declare_sun_bodies(scene: ty.Scene, source: Ephemeris) -> tuple[dict[str, float], np.ndarray]:
    ecliptic = scene.frame("ecliptic", label="inertial, Sun", unit="AU")
    in_km = scene.frame("ecliptic-km", parent=ecliptic, scale=AU_KM, unit="km")
    scene.array(STARS, ty.bright_stars("ecliptic"))
    spin = spin_frame(scene, "sun-fixed", ecliptic, SUN_POLE_DEG, SUN_MERIDIAN_DEG)
    scene.body(
        "sun", trajectory=spin, frame="sun-fixed", label="Sun", color=SUN_COLOR, radius=SUN_RADIUS_KM / AU_KM, texture="sun", image="sun"
    )
    bodies = scene.trajectory_set("bodies", frame=ecliptic, label="Ceres and Halley", channel_dtypes={"t": "float64"})
    craft = scene.trajectory_set("spacecraft", frame=ecliptic, label="spacecraft", channel_dtypes={"t": "float64"})
    orbits = scene.trajectory_set("orbits", frame=ecliptic, label="orbits")
    periods: dict[str, float] = {}
    planet_orbits = []
    for planet in PLANETS:
        meta = source.meta["bodies"][planet.name]
        y, start, step = (
            center_of_pluto(source) if planet.name == "pluto" else (source.array(f"{planet.name}/positions"), meta["start"], meta["step"])
        )
        path = scene.trajectory_set(
            planet.name,
            frame=in_km,
            label=planet.label,
            dtype=stored_dtype(y),
            interpolation="lagrange-8",
            uniform_channels={"t": (start, step)},
        )
        path.add(y)
        scene.body(planet.name, trajectory=(path, 0), color=planet.color, image=planet.name)
    for name, label, radius, color in SMALL_BODIES:
        sphere = {} if radius is None else {"radius": radius / AU_KM, "texture": name, "image": name}
        member = bodies.add(source.array(f"{name}/positions") / AU_KM, channels={"t": source.array(f"{name}/time")})
        scene.body(name, trajectory=(bodies, member), label=label, color=color, **sphere)
    for name in [*(p.name for p in PLANETS), *(name for name, _, _, _ in SMALL_BODIES)]:
        position, velocity = (x / AU_KM for x in state_at_j2000(source, name))
        orbit = osculating_orbit(position, velocity, GM_SUN_AU3_PER_DAY2)
        orbits.add(orbit)
        if name in {p.name for p in PLANETS}:
            planet_orbits.append(orbit)
        periods[name] = period_days(position, velocity)
    bodies.thin(tolerance=SUN_TOLERANCE_AU / extent(bodies.positions))
    for name, label, color in SPACECRAFT:
        member = craft.add(source.array(f"{name}/positions") / AU_KM, channels={"t": source.array(f"{name}/time")})
        scene.body(name, trajectory=(craft, member), before="hidden", label=label, color=color)
    craft.thin(tolerance=SUN_TOLERANCE_AU / extent(craft.positions))
    return periods, np.vstack(planet_orbits)


def far_globe(planet: Planet) -> str:
    return f"{planet.name}-far" if planet.rings else f"{planet.name}-globe"


def declare_globes(scene: ty.Scene) -> None:
    for planet in PLANETS:
        centered = scene.frame(
            planet.name, label=f"{planet.label}, ecliptic", parent="ecliptic", origin={"body": planet.name}, scale=AU_KM, unit="km"
        )
        spin = spin_frame(scene, f"{planet.name}-fixed", centered, *held_rotation(planet))
        for id in dict.fromkeys((f"{planet.name}-globe", far_globe(planet))):
            scene.body(
                id,
                trajectory=spin,
                frame=f"{planet.name}-fixed",
                label=planet.label if id == far_globe(planet) else None,
                color=planet.color,
                image=planet.name,
                radius=planet.radius_km,
                texture=planet.name,
                rings="saturn" if planet.rings else None,
            )


def extent(positions: list[np.ndarray]) -> float:
    stacked = np.vstack(positions)
    return float(np.linalg.norm(stacked.max(axis=0) - stacked.min(axis=0)))


def full_panel(scene: ty.Scene, periods: dict[str, float], planet_orbits: np.ndarray, shown: dict[str, Any]) -> str:
    span = STOP_DAY - START_DAY
    orbits = [p.name for p in PLANETS] + [name for name, _, _, _ in SMALL_BODIES]
    layers = [
        ty.stars(STARS, frame="ecliptic"),
        *(
            ty.trajectories("orbits", k, color=ORBIT_COLOR, width=1.0, opacity=0.6, fit=False, visible=shown.get(name))
            for k, name in enumerate(orbits)
        ),
    ]
    layers.append(
        ty.trajectories(
            "spacecraft",
            "all",
            reveal="grow",
            before="hidden",
            color=SPACECRAFT_PATH_COLOR,
            width=1.0,
            opacity=0.5,
            fit=False,
            visible=shown["spacecraft"],
        )
    )
    for planet in PLANETS:
        trail = trail_fraction(TRAIL_REVOLUTIONS, periods[planet.name], span)
        layers.append(ty.body(planet.name, size=NO_DOT_SIZE, trail=trail, visible=shown[planet.name]))
        layers.append(ty.body(far_globe(planet), size=PLANET_SIZE, visible=shown[planet.name]))
    layers.append(
        ty.body("ceres", size=DOT_SIZE + 2, trail=trail_fraction(TRAIL_REVOLUTIONS, periods["ceres"], span), visible=shown["ceres"])
    )
    layers.append(ty.body("halley", size=DOT_SIZE, trail=trail_fraction(0.05, periods["halley"], span), visible=shown["halley"]))
    for name, _, _ in SPACECRAFT:
        layers.append(ty.body(name, size=DOT_SIZE, visible=shown["spacecraft"]))
    layers.append(ty.body("sun", size=SUN_SIZE, true_size=True, visible=shown["sun"]))
    camera = {
        "kind": "3d",
        "keyframes": [
            ty.camera_keyframe_3d(
                0.0,
                center=(0.0, 0.0, 0.0),
                width=fitted_width(planet_orbits, HOME_AZIMUTH, HOME_ELEVATION),
                azimuth=HOME_AZIMUTH,
                elevation=HOME_ELEVATION,
            )
        ],
    }
    reference = ty.reference({"set": "earth"}, {"index": 0})
    return scene.panel("full", frame="ecliptic", label="Solar system", reference=reference, layers=layers, camera=camera)


def ends_early(source: Ephemeris, moon: Moon | InnerMoon) -> bool:
    return source.meta["bodies"][moon.name]["last"] < STOP_DAY


def moon_frames(scene: ty.Scene, moon: str, parent: Any, frame: dict[str, float]) -> str:
    pole_node = scene.frame(f"{moon}-pole-node", parent=parent, rotation=ty.rotation("z", -frame["pole_node"]))
    pole = scene.frame(f"{moon}-pole", parent=pole_node, rotation=ty.rotation("x", -frame["pole_tilt"]))
    turning = ty.channel("node") if frame["node_rate"] != 0 else -frame["node"]
    node = scene.frame(f"{moon}-node", parent=pole, rotation=ty.rotation("z", turning))
    plane = scene.frame(f"{moon}-plane", parent=node, rotation=ty.rotation("x", -frame["tilt"]))
    scene.frame(f"{moon}-mean", parent=plane, rotation=ty.rotation("z", ty.channel("phase")))
    return f"{moon}-mean"


def mass_ratio(primary_gm: float, secondary_gm: float) -> float:
    return secondary_gm / (primary_gm + secondary_gm)


def libration_points(mu: float) -> np.ndarray:
    r1, r2, r3 = collinear_points(mu)
    side = np.sqrt(3) / 2
    return np.array([[r1 - mu, 0, 0], [r2 - mu, 0, 0], [r3 - mu, 0, 0], [0.5 - mu, side, 0], [0.5 - mu, -side, 0]])


def declare_moon(scene: ty.Scene, source: Ephemeris, moon: Moon | InnerMoon, planet: Planet, parent: Any) -> dict[str, Any]:
    meta = source.meta["bodies"][moon.name]
    frame = meta["frame"]
    y = source.array(f"{moon.name}/positions")
    mean = moon_frames(scene, moon.name, parent, frame)
    start, step = meta["start"], meta["step"]
    uniform = {
        "t": (start, step),
        "phase": (-(frame["phase"] + frame["phase_rate"] * start), -frame["phase_rate"] * step),
    } | ({"node": (-(frame["node"] + frame["node_rate"] * start), -frame["node_rate"] * step)} if frame["node_rate"] != 0 else {})
    orbit = scene.trajectory_set(
        moon.name, frame=mean, label=moon.label, dtype=stored_dtype(y), interpolation="lagrange-8", uniform_channels=uniform
    )
    orbit.add(y)
    ends = ends_early(source, moon)
    scene.body(moon.name, trajectory=(orbit, 0), color=moon.color)
    if ends:
        scene.body(f"{moon.name}-path", trajectory=(orbit, 0), after="hidden", color=moon.color)
    center = scene.frame(f"{moon.name}-center", parent=parent, origin={"body": moon.name})
    turning: dict[str, Any] = (
        spin_of(source, moon) if isinstance(moon, InnerMoon) else dict(zip(("pole_deg", "meridian_deg"), held_rotation(moon), strict=True))
    )
    spin = spin_frame(scene, f"{moon.name}-fixed", center, **turning, stop=min(STOP_DAY, meta["last"]))
    maps: dict[str, Any] = {"texture": moon.name, "image": moon.name} if isinstance(moon, Moon) or moon.mapped else {}
    scene.body(
        f"{moon.name}-globe",
        trajectory=spin,
        after="hidden" if ends else None,
        frame=f"{moon.name}-fixed",
        label=moon.label,
        color=moon.color,
        radius=moon.radius_km,
        **maps,
    )
    period = sidereal_period(frame)
    found = {
        "period": period,
        "distance": float(np.median(np.linalg.norm(y, axis=1))),
        "turn": planet_day(moon) if isinstance(moon, Moon) else 360.0 / abs(turning["meridian_deg"][1]),
    }
    path = positions_at(source, moon.name, np.linspace(START_DAY, START_DAY + period, REVOLUTION_POINTS))
    if moon.gm is None:
        return found | {"reach": path}
    mu = mass_ratio(planet.gm, moon.gm)
    scene.frame(f"pair-{moon.name}", parent=parent, pair=ty.pair(planet.name, moon.name, mu=mu))
    r1, r2, r3 = collinear_points(mu)
    return found | {"gap": r2 - r1, "reach": np.vstack([path * r for r in (1.0, r1, r2, r3)])}


def path_about_the_sun(planet: Planet, periods: dict[str, float]) -> dict[str, Any]:
    trail = trail_fraction(TRAIL_REVOLUTIONS, periods[planet.name], STOP_DAY - START_DAY)
    return ty.trajectories(planet.name, 0, trail=trail, read_from="reference", color=planet.color, width=1.0, opacity=0.6, fit=False)


def far_planets(near: str, periods: dict[str, float], shown: dict[str, Any]) -> list[dict[str, Any]]:
    layers = []
    for planet in PLANETS:
        if planet.name != near:
            layers.append(path_about_the_sun(planet, periods) | {"visible": shown[planet.name]})
            layers.append(ty.body(far_globe(planet), size=PLANET_SIZE, visible=shown[planet.name]))
    return layers


def trail_span(source: Ephemeris, moon: Moon | InnerMoon) -> float:
    meta = source.meta["bodies"][moon.name]
    return meta["step"] * (meta["samples"] - 1)


def path_body(source: Ephemeris, moon: Moon | InnerMoon) -> str:
    return f"{moon.name}-path" if ends_early(source, moon) else moon.name


def round_moons(planet: str) -> list[Moon | InnerMoon]:
    return sorted((moon for moon in ALL_MOONS if moon.planet == planet), key=lambda moon: -moon.radius_km)[:ROUND_MOONS]


class SmallMoons(NamedTuple):
    toggle: Any
    moons: int
    layers: list[dict[str, Any]]
    reach: np.ndarray


def declare_small_moons(scene: ty.Scene, source: Ephemeris, planet: Planet, parent: Any) -> SmallMoons | None:
    sets = {name: meta for name, meta in source.meta["bodies"].items() if "labels" in meta and meta["planet"] == planet.name}
    if not sets:
        return None
    toggle = scene.toggle(f"small-moons-of-{planet.name}")
    positions = {name: source.array(f"{name}/positions") for name in sets}
    layers = []
    for name, meta in sets.items():
        found = scene.trajectory_set(
            name,
            frame=parent,
            label=f"small moons of {planet.label}",
            dtype="float32",
            interpolation="lagrange-8",
            uniform_channels={"t": (meta["start"], meta["step"])},
        )
        for label, y in zip(meta["labels"], positions[name], strict=True):
            found.add(y, label=label)
        layers.append(
            ty.trajectories(
                found,
                "all",
                line=False,
                head={"color": SMALL_MOON_COLOR, "size": SMALL_MOON_SIZE},
                read_from="reference",
                before="hidden",
                after="hidden",
                fit=False,
                visible=toggle,
            )
        )
    count = sum(len(y) for y in positions.values())
    return SmallMoons(toggle, count, layers, np.vstack([y.reshape(-1, 3) for y in positions.values()]))


def moon_globe(moon: Moon | InnerMoon, visible: Any = None) -> dict[str, Any]:
    size = MOON_SIZE if moon in round_moons(moon.planet) else LISTED_MOON_SIZE
    return ty.body(f"{moon.name}-globe", size=size, true_size=True, visible=visible)


def planet_panel(scene: ty.Scene, source: Ephemeris, planet: Planet, periods: dict[str, float], shown: dict[str, Any]) -> dict[str, Any]:
    span = STOP_DAY - START_DAY
    layers = [
        ty.grid(opacity=GRID_OPACITY),
        ty.stars(STARS, frame="ecliptic"),
        *far_planets(planet.name, periods, shown),
        path_about_the_sun(planet, periods),
        ty.body(f"{planet.name}-globe", size=PLANET_SIZE, true_size=True),
        ty.body("sun", size=SUN_SIZE, true_size=True, visible=shown["sun"]),
    ]
    moons = [(moon, declare_moon(scene, source, moon, planet, planet.name)) for moon in MOONS if moon.planet == planet.name]
    inner = [(moon, declare_moon(scene, source, moon, planet, planet.name)) for moon in INNER_MOONS if moon.planet == planet.name]
    small = declare_small_moons(scene, source, planet, planet.name)
    distant = [] if small is None else small.layers
    layers += distant
    r, v = state_at_j2000(source, planet.name)
    normal = np.cross(r, v) / np.linalg.norm(np.cross(r, v))
    plane = pole(held_rotation(planet)[0]) if planet.rings or not moons else np.array(source.meta["bodies"][moons[-1][0].name]["normal"])
    azimuth, elevation = day_side_camera(sun_in_view(source, planet, normal, np.array([START_DAY]))[0], view_rotation(normal) @ plane)
    fitted = [found["reach"] for moon, found in [*moons, *inner] if isinstance(moon, Moon) or moon.name in FITTED_INNER_MOONS]
    seen = [reach @ view_rotation(normal).T for reach in fitted] or [
        MOONLESS_VIEW_RADII * planet.radius_km * np.vstack([np.eye(3), -np.eye(3)])
    ]
    width = fitted_width(np.vstack(seen), azimuth, elevation)
    if planet.rings:
        tip = screen_axes(azimuth, elevation)[0] * SATURN_RING_OUTER_RADII * planet.radius_km
        layers.append(ty.label(planet.label, ty.at_point(*tip), offset=(3.0, 0.0), size=12.0, color=THEME["foreground"]))
    for moon, found in moons:
        trail = trail_fraction(MOON_TRAIL_REVOLUTIONS, found["period"], span)
        layers.append(ty.body(moon.name, size=NO_DOT_SIZE, trail=trail, visible=shown[moon.name]))
        layers.append(moon_globe(moon, shown[moon.name]))
    for moon, found in inner:
        trail = trail_fraction(MOON_TRAIL_REVOLUTIONS, found["period"], trail_span(source, moon))
        layers.append(ty.body(path_body(source, moon), size=NO_DOT_SIZE, trail=trail, visible=shown[moon.name]))
        layers.append(moon_globe(moon, shown[moon.name]))
    for moon, found in moons:
        collinear = found["gap"] * found["distance"] / width * PHONE_WIDTH_PX >= LABEL_SEPARATION_PX
        far = len(moons) == 1 and found["distance"] / width * PHONE_WIDTH_PX >= LABEL_SEPARATION_PX
        for name, position in zip(L_POINTS, libration_points(mass_ratio(planet.gm, moon.gm)), strict=True):
            labeled = collinear if name in ("L1", "L2") else far
            point = scene.body(
                f"{moon.name}-{name.lower()}",
                frame=f"pair-{moon.name}",
                position=position,
                label=L_LABELS[name] if labeled else None,
                color=L_POINT_COLOR,
            )
            layers.append(ty.body(point, size=L_POINT_SIZE, opacity=0.8, visible=shown[moon.name]))
    flybys = [
        (f, label, color) for name, label, color in SPACECRAFT for f in source.meta["bodies"][name]["flybys"] if f["planet"] == planet.name
    ]
    if flybys:
        passages = scene.trajectory_set(f"{planet.name}-passages", frame=planet.name, label=f"passages of {planet.label}")
        for flyby, label, color in flybys:
            path = flyby["passage"]
            member = passages.add(source.array(f"{path}/positions"), channels={"t": source.array(f"{path}/time")})
            scene.body(path, trajectory=(passages, member), before="hidden", after="hidden", label=label, color=color)
        closest = min(flyby["distance_km"] for flyby, _, _ in flybys)
        passages.thin(tolerance=min(PASSAGE_TOLERANCE_SHARE * closest, PASSAGE_TOLERANCE_PX * width / 1280.0) / extent(passages.positions))
        layers.append(
            ty.trajectories(
                passages,
                "all",
                reveal="grow",
                before="hidden",
                after="hidden",
                color=SPACECRAFT_PATH_COLOR,
                width=1.0,
                opacity=0.5,
                fit=False,
                visible=shown["spacecraft"],
            )
        )
        layers += [ty.body(flyby["passage"], size=DOT_SIZE, visible=shown["spacecraft"]) for flyby, _, _ in flybys]
    view = plane_frame(scene, f"{planet.name}-view", planet.name, normal, f"inertial, {planet.label}")
    camera = {
        "kind": "3d",
        "keyframes": [ty.camera_keyframe_3d(0.0, center=(0.0, 0.0, 0.0), width=width, azimuth=azimuth, elevation=elevation)],
    }
    if small is not None:
        camera["wide"] = {"input": small.toggle, "width": fitted_width(small.reach @ view_rotation(normal).T, azimuth, elevation)}
    reference = ty.reference({"set": planet.name}, {"index": 0})
    speed = view_speed(planet_day(planet), moons[0][1]["period"] if moons else None)
    scene.panel(planet.name, frame=view, label=planet.label, reference=reference, layers=layers, camera=camera, speed=speed)
    around = sorted([*moons, *inner], key=lambda pair: pair[1]["distance"])
    for moon, found in around:
        moon_panel(scene, source, moon, planet, found, periods, shown, distant)
    largest = round_moons(planet.name)
    inner_views = [
        {"panel": moon.name} | ({} if moon in largest else {"listed": True} | ({"note": UNTIL} if ends_early(source, moon) else {}))
        for moon, _ in around
    ]
    switch = {} if small is None else {"list_toggle": {"input": small.toggle, "label": f"{small.moons} small moons"}}
    return {"panel": planet.name, "views": inner_views} | switch


def libration_layers(scene: ty.Scene, source: Ephemeris, moon: Moon | InnerMoon, planet: Planet) -> list[dict[str, Any]]:
    if moon.gm is None:
        return []
    frame, positions = f"pair-{moon.name}", libration_points(mass_ratio(planet.gm, moon.gm))
    points = [f"{moon.name}-view-{name.lower()}" for name in L_POINTS]
    if isinstance(moon, Moon):
        for point, name, position in zip(points, L_POINTS, positions, strict=True):
            scene.body(point, frame=frame, position=position, label=L_LABELS[name], color=L_POINT_COLOR)
    else:
        still = scene.trajectory_set(f"{moon.name}-points", frame=frame, label=f"libration points of {moon.label}")
        span = np.array([START_DAY, min(STOP_DAY, source.meta["bodies"][moon.name]["last"])])
        for point, name, position in zip(points, L_POINTS, positions, strict=True):
            member = still.add(np.array([position, position]), channels={"t": span})
            scene.body(point, trajectory=(still, member), after="hidden", label=L_LABELS[name], color=L_POINT_COLOR)
    return [ty.body(point, size=L_POINT_SIZE, opacity=0.8) for point in points]


def assumed_spin(source: Ephemeris, moon: Moon | InnerMoon) -> list[dict[str, Any]]:
    if isinstance(moon, Moon) or moon.pole_deg is not None:
        return []
    end = (source.meta["bodies"][moon.name]["last"] - START_DAY) / DAYS_PER_YEAR * SECONDS_PER_YEAR
    opacity = ty.keyframes((0.0, 1.0), (end, 1.0), (end, 0.0)) if ends_early(source, moon) else None
    return [ty.label(ASSUMED_SPIN, ty.at_screen(0.0, 1.0), offset=(8.0, -26.0), baseline="bottom", size=12.0, opacity=opacity)]


def moon_panel(
    scene: ty.Scene,
    source: Ephemeris,
    moon: Moon | InnerMoon,
    planet: Planet,
    found: dict[str, Any],
    periods: dict[str, float],
    shown: dict[str, Any],
    distant: Sequence[dict[str, Any]],
) -> None:
    r, v = state_at_j2000(source, moon.name)
    normal = np.cross(r, v) / np.linalg.norm(np.cross(r, v))
    azimuth, elevation = day_side_camera(sun_in_view(source, planet, normal, np.array([START_DAY]))[0], np.array([0.0, 0.0, 1.0]))
    view = plane_frame(scene, f"{moon.name}-view", f"{moon.name}-center", normal, f"inertial, {moon.label}")
    siblings = [m for m in ALL_MOONS if m.planet == planet.name and m != moon]
    layers = [
        ty.grid(opacity=GRID_OPACITY),
        ty.stars(STARS, frame="ecliptic"),
        *far_planets(planet.name, periods, shown),
        ty.body(f"{planet.name}-globe", size=PLANET_SIZE, true_size=True, visible=shown[planet.name]),
        ty.body("sun", size=SUN_SIZE, true_size=True, visible=shown["sun"]),
        *distant,
        *(moon_globe(m, shown[m.name]) for m in siblings),
        moon_globe(moon),
        path_about_the_planet(source, moon),
        *libration_layers(scene, source, moon, planet),
        *assumed_spin(source, moon),
    ]
    width = MOON_VIEW_GLOBES * 2 * moon.radius_km * MOON_VIEW_ASPECT
    camera = {
        "kind": "3d",
        "keyframes": [ty.camera_keyframe_3d(0.0, center=(0.0, 0.0, 0.0), width=width, azimuth=azimuth, elevation=elevation)],
    }
    reference = ty.reference({"set": planet.name}, {"index": 0})
    speed = view_speed(found["turn"], None)
    scene.panel(moon.name, frame=view, label=moon.label, reference=reference, layers=layers, camera=camera, speed=speed)


def path_about_the_planet(source: Ephemeris, moon: Moon | InnerMoon) -> dict[str, Any]:
    trail = trail_fraction(MOON_TRAIL_REVOLUTIONS, sidereal_period(source.meta["bodies"][moon.name]["frame"]), trail_span(source, moon))
    return ty.body(path_body(source, moon), size=NO_DOT_SIZE, trail=trail, trail_origins="clock")


def view_speed(day: float, innermost_period: float | None) -> float:
    days_per_second = DAYS_PER_YEAR / SECONDS_PER_YEAR
    if innermost_period is None:
        return day / SECONDS_PER_TURN_WITHOUT_MOONS / days_per_second
    return min(innermost_period / SECONDS_PER_MOON_REVOLUTION, day / SECONDS_PER_PLANET_TURN) / days_per_second


def planet_day(planet: Planet | Moon) -> float:
    return 360.0 / abs(planet.meridian_deg[1])


def date(day: float) -> str:
    return (J2000 + timedelta(days=day)).strftime("%Y-%m-%d")


def perihelia(source: Ephemeris, name: str) -> list[float]:
    t = source.array(f"{name}/time")
    r = np.linalg.norm(source.array(f"{name}/positions"), axis=1)
    inner = np.flatnonzero((r[1:-1] < r[:-2]) & (r[1:-1] <= r[2:])) + 1
    shift = 0.5 * (r[inner - 1] - r[inner + 1]) / (r[inner - 1] - 2 * r[inner] + r[inner + 1])
    return [float(x) for x in t[inner] + shift * (t[inner + 1] - t[inner - 1]) / 2]


def steps(scene: ty.Scene, source: Ephemeris) -> None:
    found = []
    labels = {name: label for name, label, _ in SPACECRAFT} | {p.name: p.label for p in PLANETS}
    for name, label, _ in SPACECRAFT:
        meta = source.meta["bodies"][name]
        found.append((float(meta["first"]), f"{name}-launch", f"{label} launched, {date(float(meta['first']))}"))
        for flyby in meta["flybys"]:
            day = float(flyby["time"])
            found.append((day, f"{name}-{flyby['planet']}", f"{label} at {labels[flyby['planet']]}, {date(day)}"))
    for day in perihelia(source, "halley"):
        found.append((day, f"halley-{date(day)[:4]}", f"Halley at perihelion, {date(day)}"))
    for day, id, label in sorted(found):
        scene.step(id, value=max(day, START_DAY), label=label)


def legend(scene: ty.Scene, bodies: Sequence[tuple[str, str, Any]]) -> None:
    entries = [ty.entry(label, marker=ty.marker("disc", color=color), toggle=toggle) for label, color, toggle in bodies]
    scene.legend(entries, LEGEND_AT, columns=1, align="end", baseline="bottom")


def pair(primary: str, secondary: str, gm: tuple[float, float], period: float, parent: str, distance: dict[str, float]) -> dict[str, Any]:
    return {
        "primary": primary,
        "secondary": secondary,
        "naif": [NAIF_ID[primary], NAIF_ID[secondary]],
        "mu": mass_ratio(*gm),
        "period": period,
        "parent": parent,
        "views": list(distance),
        "distance": distance,
    }


def pairs(source: Ephemeris) -> list[dict[str, Any]]:
    gm_sun = GM_SUN_AU3_PER_DAY2 * AU_KM**3 / SECONDS_PER_DAY**2
    found = []
    for planet in PLANETS:
        position, velocity = (x / AU_KM for x in state_at_j2000(source, planet.name))
        period = period_days(position, velocity)
        au = float(np.cbrt(GM_SUN_AU3_PER_DAY2 * (period / (2 * np.pi)) ** 2))
        found.append(pair("sun", planet.name, (gm_sun, planet.gm), period, "ecliptic", {"full": au, planet.name: au * AU_KM}))
    for moon in MOONS:
        planet = next(p for p in PLANETS if p.name == moon.planet)
        period = sidereal_period(source.meta["bodies"][moon.name]["frame"])
        km = float(np.median(np.linalg.norm(source.array(f"{moon.name}/positions"), axis=1)))
        found.append(pair(planet.name, moon.name, (planet.gm, moon.gm), period, planet.name, {planet.name: km}))
    return found


def solar_system_ephemeris(source: Ephemeris, show: str = "full") -> ty.Scene:
    span = STOP_DAY - START_DAY
    scene = ty.Scene(title=TITLE, theme=THEME, light="sun")
    periods, planet_orbits = declare_sun_bodies(scene, source)
    declare_globes(scene)
    scene.clock(
        "epoch",
        channels=["t"],
        labels=["days from J2000"],
        frame_count=round(span * FRAMES_PER_DAY),
        range=(START_DAY, STOP_DAY),
        seconds=SECONDS_PER_YEAR * span / DAYS_PER_YEAR,
    )
    names = ["sun", *(p.name for p in PLANETS), *(m.name for m in ALL_MOONS), "spacecraft", "halley", "ceres"]
    hidden = {"spacecraft", "halley", "ceres", *(m.name for m in INNER_MOONS if not m.mapped)}
    shown = {name: scene.toggle(f"show-{name}", default=name not in hidden) for name in names}
    home = full_panel(scene, periods, planet_orbits, shown)
    views = [planet_panel(scene, source, planet, periods, shown) for planet in PLANETS]
    panels = [home] + [id for planet in views for id in (planet["panel"], *(moon["panel"] for moon in planet["views"]))]
    if show not in panels:
        raise SystemExit(f"--show is one of {', '.join(panels)}, not {show!r}")
    scene.show("view", panel=show)

    def view(panel: str, body: str, inner: Sequence[dict[str, Any]] = (), off: Sequence[str] = ()) -> dict[str, Any]:
        toggle = shown["sun" if panel == home else panel]
        names = [moon["panel"] for moon in inner]
        nested = [
            view(name, f"{name}-globe", off=[*off, *(m for m in names if m != name)]) | moon
            for name, moon in zip(names, inner, strict=True)
        ]
        hidden = {"off": [shown[name] for name in off]} if off else {}
        return {"panel": panel, "body": body, "toggle": toggle} | hidden | ({"views": nested} if nested else {})

    others = {p.name: [q.name for q in PLANETS if q != p] for p in PLANETS}
    scene.views_control(
        [view(home, "sun")]
        + [
            {key: value for key, value in planet.items() if key == "list_toggle"}
            | view(planet["panel"], planet["panel"], planet["views"], others[planet["panel"]])
            for planet in views
        ]
    )
    small = {name: (label, color) for name, label, _, color in SMALL_BODIES}
    legend(
        scene,
        [("Sun", SUN_COLOR, shown["sun"])]
        + [(p.label, p.color, shown[p.name]) for p in PLANETS]
        + [("Spacecraft", SPACECRAFT_PATH_COLOR, shown["spacecraft"])]
        + [(*small[name], shown[name]) for name in ("halley", "ceres")],
    )
    scene.playback()
    scene.readout("panel", "Date [TDB] ", ty.clock_value(date=DATE))
    steps(scene, source)
    return scene


def build(input_path: Path, out: Path, show: str = "full") -> dict[str, int]:
    t0 = time.time()
    sizes = solar_system_ephemeris(read_input(input_path), show).write_html(out, title=TITLE)
    print(f"wrote {out} ({sizes['page'] / 1e6:.1f} MB) in {time.time() - t0:.0f} s, opening on {show}")
    return sizes


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(description="Writes solar-system-ephemeris.html from ephemeris.tyd.")
    parser.add_argument(
        "--input", type=Path, default=HERE / "ephemeris.tyd", help="the ephemeris container from the GitHub Release or fetch.py"
    )
    parser.add_argument("--out", type=Path, default=HERE / "solar-system-ephemeris.html", help="the page to write")
    parser.add_argument(
        "--show", default="full", help="the panel that the page opens on: full, a planet, or a moon, e.g. jupiter or europa"
    )
    args = parser.parse_args(argv)
    build(args.input, args.out, args.show)


if __name__ == "__main__":
    sys.exit(main())
