from pathlib import Path
from typing import NamedTuple

import numpy as np

FILE = Path(__file__).resolve().parent / "data" / "transfer.npz"
DAY = 86400.0
MASS_RATIO = {"ganymede": 7.8037e-5, "europa": 2.528e-5}
MOONS = tuple(MASS_RATIO)


class Line(NamedTuple):
    place: np.ndarray
    speed: np.ndarray


class Moon(NamedTuple):
    place: np.ndarray
    angle: np.ndarray
    speed: np.ndarray
    distance: float
    hill: float
    manifold: list[Line]


class TwoBurns(NamedTuple):
    path: np.ndarray
    ganymede: np.ndarray
    europa: np.ndarray
    loop_at_europa: np.ndarray
    delta_v: float | None
    days: float | None


class Flight(NamedTuple):
    axes_from_icrf: np.ndarray
    departure: float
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


def moon_of(file, name):
    day, place = file["t_days"], file[f"{name}_km"]
    distance = float(np.linalg.norm(place, axis=1).mean())
    from_moon = (file[f"manifold_{name}"] - [1, 0, 0]) * distance
    return Moon(
        place,
        np.unwrap(np.arctan2(place[:, 1], place[:, 0])),
        np.linalg.norm(np.gradient(place, day, axis=0), axis=1) / DAY,
        distance,
        distance * (MASS_RATIO[name] / 3) ** (1 / 3),
        [Line(*line) for line in zip(from_moon, file[f"manifold_{name}_speed_km_s"], strict=True)],
    )


def load(path=FILE):
    file = np.load(path, allow_pickle=False)
    day = file["t_days"]
    first, last = np.searchsorted(day, file["two_burns_t_days"][[0, -1]])
    return Flight(
        file["axes_from_icrf"],
        float(file["departure_day"]),
        day - float(file["departure_day"]),
        file["craft_km"],
        np.linalg.norm(file["craft_km_s"], axis=1),
        {name: moon_of(file, name) for name in MOONS},
        float(file["burn_day"] - file["departure_day"]),
        number(file, "delta_v_km_s"),
        number(file, "duration_days"),
        TwoBurns(
            file["two_burns_km"],
            file["ganymede_km"][first],
            file["europa_km"][last],
            (file["orbit_europa"] - [1, 0, 0]) * np.linalg.norm(file["europa_km"][last]),
            number(file, "two_burns_delta_v_km_s"),
            number(file, "two_burns_duration_days"),
        ),
    )
