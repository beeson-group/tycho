from pathlib import Path
from typing import NamedTuple

import numpy as np

FILE = Path(__file__).resolve().parent / "data" / "transfer.npz"
DAY = 86400.0
GM_JUPITER = 1.26686534e8
MASS_RATIO = {"ganymede": 7.8037e-5, "europa": 2.528e-5}
MOONS = tuple(MASS_RATIO)


class Moon(NamedTuple):
    place: np.ndarray
    angle: np.ndarray
    speed: np.ndarray
    distance: float
    hill: float
    manifold: np.ndarray
    manifold_speed: np.ndarray


class Flight(NamedTuple):
    stand_in: bool
    day: np.ndarray
    craft: np.ndarray
    speed: np.ndarray
    moons: dict[str, Moon]
    burn: float
    delta_v: float
    days: float


class Hohmann(NamedTuple):
    delta_v: float
    days: float
    outer: float
    inner: float


def load(path=FILE):
    file = np.load(path, allow_pickle=False)
    day = file["t_days"]
    moons = {}
    for name in MOONS:
        place = file[f"{name}_km"]
        distance = float(np.linalg.norm(place, axis=1).mean())
        angle = np.unwrap(np.arctan2(place[:, 1], place[:, 0]))
        moons[name] = Moon(
            place,
            angle,
            np.linalg.norm(np.gradient(place, day, axis=0), axis=1) / DAY,
            distance,
            distance * (MASS_RATIO[name] / 3) ** (1 / 3),
            file[f"manifold_{name}_km"],
            file[f"manifold_{name}_speed_km_s"],
        )
    return Flight(
        str(file["model"]) == "stand-in",
        day,
        file["craft_km"],
        np.linalg.norm(file["craft_km_s"], axis=1),
        moons,
        float(file["burn_day"]),
        float(file["delta_v_km_s"]),
        float(file["arrive_day"] - file["leave_day"]),
    )


def hohmann(outer, inner):
    half = (outer + inner) / 2
    speed = [np.sqrt(GM_JUPITER * (2 / r - 1 / half)) for r in (outer, inner)]
    circular = [np.sqrt(GM_JUPITER / r) for r in (outer, inner)]
    delta_v = sum(abs(a - b) for a, b in zip(speed, circular, strict=True))
    return Hohmann(float(delta_v), float(np.pi * np.sqrt(half**3 / GM_JUPITER) / DAY), outer, inner)
