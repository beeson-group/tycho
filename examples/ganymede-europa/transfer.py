from pathlib import Path
from typing import NamedTuple

import numpy as np

FILE = Path(__file__).resolve().parent / "data" / "transfer.npz"
DAY = 86400.0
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


class TwoBurns(NamedTuple):
    path: np.ndarray
    delta_v: float | None
    days: float | None


class Flight(NamedTuple):
    stand_in: bool
    day: np.ndarray
    craft: np.ndarray
    speed: np.ndarray
    moons: dict[str, Moon]
    burn: float
    delta_v: float | None
    days: float | None
    two_burns: TwoBurns


def number(file, name):
    value = float(file[name]) if name in file.files else np.nan
    return value if np.isfinite(value) else None


def load(path=FILE):
    file = np.load(path, allow_pickle=False)
    day = file["t_days"]
    moons = {}
    for name in MOONS:
        place = file[f"{name}_km"]
        distance = float(np.linalg.norm(place, axis=1).mean())
        moons[name] = Moon(
            place,
            np.unwrap(np.arctan2(place[:, 1], place[:, 0])),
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
        number(file, "delta_v_km_s"),
        number(file, "duration_days"),
        TwoBurns(file["two_burns_km"], number(file, "two_burns_delta_v_km_s"), number(file, "two_burns_duration_days")),
    )
