from __future__ import annotations

import argparse
import functools
import gzip
import hashlib
import http.client
import json
import re
import ssl
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta
from pathlib import Path
from typing import NamedTuple

import numpy as np
import spiceypy

from pytycho.container import ContainerWriter

HERE = Path(__file__).resolve().parent
KERNELS = HERE / "kernels.json"
API = "https://ssd.jpl.nasa.gov/api/horizons.api"
AGENT = "solar-system-ephemeris-example-fetch/1.0"
START = datetime(1972, 1, 1)
STOP = datetime(2062, 1, 1)
J2000 = datetime(2000, 1, 1, 12)
JD_J2000 = 2451545.0
SUN = "500@10"
DAY_MINUTES = 1440
ROWS_PER_REQUEST = 80_000
PAUSE = 1.0
ERRORS_IN_A_ROW = 5
FIRST_WAIT = 10.0
GM_SUN_KM3_PER_DAY2 = 1.32712440041279419e11 * 86400.0**2
FLYBY_DISTANCE_KM = 1.5e7
FLYBY_HALF_WINDOW = timedelta(days=5)
FLYBY_STEP_MINUTES = 60
PASSAGE_ERROR_SHARE = 0.005
AU_KM = 1.495978707e8
GM_SUN_KM3_PER_S2 = 1.32712440041279419e11
FLYBY_PLANETS = {
    "jupiter": (5.20288700, 126712764.1),
    "saturn": (9.53667594, 37940584.8418),
    "uranus": (19.18916464, 5794556.4),
    "neptune": (30.06992276, 6836527.10058),
    "pluto": (39.48211675, 975.5),
}

SECONDS_PER_DAY = 86400.0
WINDOW = np.arange(-3, 5)
PAD_STEPS = 3
CHECK_DATES = 4000
CONFIRM_DATES = 100_000
FLOOR_KM = 0.1
STEP_GRID = np.unique(np.round(np.geomspace(1.5, 20000.0, 200), 2))


class Body(NamedTuple):
    name: str
    target: str
    center: str
    period_days: float
    uncertainty_km: float | None
    source: str
    turning: bool
    tolerance_km: float | None = None
    stop: datetime = STOP


BODIES = (
    Body("mercury", "199", "10", 87.969, 1.0, "about 1 km, Folkner et al. 2014, IPN Progress Report 42-196 (DE430)", False),
    Body("venus", "299", "10", 224.701, 1.0, "about 1 km, Folkner et al. 2014", False),
    Body("earth", "399", "10", 365.256, 0.5, "0.5 km, Folkner et al. 2014", False),
    Body("mars", "499", "10", 686.98, 1.0, "about 1 km, Brozovic et al. 2025, AJ 170:42", False),
    Body("jupiter", "599", "10", 4332.59, 10.0, "tens of km, Folkner et al. 2014", False),
    Body("saturn", "699", "10", 10759.22, 20.0, "tens of km, Folkner et al. 2014", False),
    Body("uranus", "799", "10", 30685.4, 3600.0, "3,600 km at 1 sigma, Jacobson and Park 2025, AJ 169:65", False),
    Body("neptune", "899", "10", 60189.0, 3000.0, "several thousand km, Folkner et al. 2014", False),
    Body("pluto", "9", "10", 90560.0, 3000.0, "several thousand km, Folkner et al. 2014, for the barycenter of Pluto", False),
    Body("moon", "301", "399", 27.321661, 0.01, "0.01 km from lunar laser ranging, Folkner et al. 2014", True),
    Body("phobos", "401", "499", 0.31891023, 3.0, "3 km at 1 sigma, Brozovic et al. 2025", True),
    Body("deimos", "402", "499", 1.2624407, 2.0, "2 km at 1 sigma, Brozovic et al. 2025", True),
    Body(
        "io", "501", "599", 1.769137786, 10.0, "about 10 km, an estimate from the radar residuals of Brozovic et al. 2020, AJ 159:149", True
    ),
    Body("europa", "502", "599", 3.551181041, 10.0, "about 10 km, an estimate from Brozovic et al. 2020", True),
    Body("ganymede", "503", "599", 7.15455296, 10.0, "about 10 km, an estimate from Brozovic et al. 2020", True),
    Body("callisto", "504", "599", 16.6890184, 40.0, "about 40 km, an estimate from Brozovic et al. 2020", True),
    Body("enceladus", "602", "699", 1.370218, 15.0, "15 km at 1 sigma, Jacobson 2022, AJ 164:199, Table 13", True),
    Body("titan", "606", "699", 15.945421, 3.0, "3 km at 1 sigma, Jacobson 2022, Table 13", True),
    Body("titania", "703", "799", 8.7058717, 210.0, "210 km at 1 sigma, Jacobson and Park 2025, Table 7", True),
    Body("oberon", "704", "799", 13.4632389, 210.0, "210 km at 1 sigma, Jacobson and Park 2025, Table 7", True),
    Body("triton", "801", "899", 5.876854, 180.0, "about 180 km by 2062, Jacobson 2009, AJ 137:4322, Figure 4", True),
    Body("charon", "901", "999", 6.3872304, 5.0, "about 5 km at 1 sigma, formal, Brozovic and Jacobson 2024, AJ 167:256", True),
)
FLYBY_CENTERS = {"jupiter": "599", "saturn": "699", "uranus": "799", "neptune": "899", "pluto": "999"}
SMALL_BODIES = (
    ("ceres", "1;", DAY_MINUTES),
    ("halley", "90000030", DAY_MINUTES),
)
SPACECRAFT = (
    ("pioneer-10", "-23", datetime(1972, 3, 3, 3)),
    ("pioneer-11", "-24", datetime(1973, 4, 6, 3)),
    ("voyager-2", "-32", datetime(1977, 8, 20, 16)),
    ("voyager-1", "-31", datetime(1977, 9, 5, 14)),
    ("new-horizons", "-98", datetime(2006, 1, 19, 20)),
)
MONTHS = {m: i for i, m in enumerate(("JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"), 1)}
ENDS_AFTER = re.compile(r'No ephemeris for target ".*?" after A\.D\. (\d{4})-([A-Z]{3})-(\d{2}) (\d{2}):(\d{2})')
TARGET = re.compile(r"Target body name: (.*?)\s+\{source: (.*?)\}")


class KernelError(RuntimeError):
    pass


class SamplingError(RuntimeError):
    pass


class HorizonsError(RuntimeError):
    def __init__(self, message: str, ends: datetime | None = None) -> None:
        super().__init__(message)
        self.ends = ends


def query(command: str, center: str, start: datetime, stop: datetime, step_minutes: int) -> dict[str, str]:
    return {
        "format": "json",
        "COMMAND": f"'{command}'",
        "OBJ_DATA": "NO",
        "MAKE_EPHEM": "YES",
        "EPHEM_TYPE": "VECTORS",
        "CENTER": f"'{center}'",
        "REF_PLANE": "ECLIPTIC",
        "REF_SYSTEM": "ICRF",
        "TIME_TYPE": "TDB",
        "VEC_TABLE": "2",
        "VEC_CORR": "NONE",
        "VEC_LABELS": "NO",
        "OUT_UNITS": "KM-D",
        "CSV_FORMAT": "YES",
        "START_TIME": f"'{start:%Y-%m-%d %H:%M}'",
        "STOP_TIME": f"'{stop:%Y-%m-%d %H:%M}'",
        "STEP_SIZE": f"'{step_minutes}m'",
    }


def parse(body: bytes | str) -> tuple[np.ndarray, str]:
    try:
        answer = json.loads(body)
    except json.JSONDecodeError as error:
        raise HorizonsError(f"Horizons answered with something other than JSON: {error}") from None
    result = answer.get("result", "")
    if "error" in answer or "$$SOE" not in result or "$$EOE" not in result:
        text = answer.get("error") or result
        ends = ENDS_AFTER.search(text)
        moment = None
        if ends:
            year, month, day, hour, minute = ends.groups()
            moment = datetime(int(year), MONTHS[month], int(day), int(hour), int(minute))
        lines = [line.strip() for line in text.splitlines() if line.strip() and not line.startswith("*")]
        raise HorizonsError("Horizons answered without a table: " + " | ".join(lines[-6:]), moment)
    table = result.split("$$SOE", 1)[1].split("$$EOE", 1)[0]
    rows = []
    for line in table.strip().splitlines():
        fields = [field.strip() for field in line.split(",")]
        rows.append([float(fields[0])] + [float(field) for field in fields[2:8]])
    name = TARGET.search(result)
    target = f"{name.group(1)} [{name.group(2)}]" if name else ""
    return np.array(rows, dtype=np.float64).reshape(-1, 7), target


class Horizons:
    def __init__(self, cache: Path) -> None:
        self.cache = cache
        self.cache.mkdir(parents=True, exist_ok=True)
        self.last = 0.0
        self.downloads = 0

    def answer(self, label: str, params: dict[str, str]) -> bytes:
        url = f"{API}?{urllib.parse.urlencode(params)}"
        path = self.cache / f"{label}-{hashlib.sha256(url.encode()).hexdigest()[:16]}.json.gz"
        if path.is_file():
            return gzip.decompress(path.read_bytes())
        body = self.download(label, url)
        self.downloads += 1
        pending = path.with_suffix(".tmp")
        pending.write_bytes(gzip.compress(body))
        pending.replace(path)
        return body

    def download(self, label: str, url: str) -> bytes:
        wait = FIRST_WAIT
        failure: Exception | None = None
        for attempt in range(1, ERRORS_IN_A_ROW + 1):
            time.sleep(max(0.0, self.last + PAUSE - time.monotonic()))
            try:
                request = urllib.request.Request(url, headers={"User-Agent": AGENT, "Accept": "application/json"})
                with urllib.request.urlopen(request, timeout=600) as response:
                    return response.read()
            except urllib.error.HTTPError as error:
                with error:
                    if error.code == 400:
                        raise HorizonsError(f"Horizons refused {label}: {error.read().decode(errors='replace')}") from None
                failure = error
            except (OSError, http.client.HTTPException) as error:
                if isinstance(getattr(error, "reason", error), ssl.SSLCertVerificationError):
                    raise HorizonsError(
                        f"the certificate of Horizons was not verified ({error}). "
                        "Set SSL_CERT_FILE to a file of trusted certificates, e.g. /etc/ssl/cert.pem on macOS."
                    ) from None
                failure = error
            finally:
                self.last = time.monotonic()
            if attempt < ERRORS_IN_A_ROW:
                print(f"{label}: {failure}, waiting {wait:.0f} s", file=sys.stderr)
                time.sleep(wait)
                wait *= 2
        raise HorizonsError(f"stopped after {ERRORS_IN_A_ROW} errors in a row, the last one for {label}: {failure}")

    def series(self, label: str, command: str, center: str, start: datetime, stop: datetime, step_minutes: int) -> dict:
        step = timedelta(minutes=step_minutes)
        last = start + step * -(-(stop - start) // step)
        parts, target, ends = [], "", None
        begin = start
        while begin <= last:
            end = begin + step * min(ROWS_PER_REQUEST - 1, (last - begin) // step)
            try:
                rows, target = parse(self.answer(f"{label}-{begin:%Y%m%d%H%M}", query(command, center, begin, end, step_minutes)))
            except HorizonsError as error:
                if error.ends is None or error.ends <= begin:
                    raise HorizonsError(f"{label} ({command} about {center}): {error}") from None
                ends = error.ends
                end = begin + step * ((ends - begin) // step)
                rows, target = parse(self.answer(f"{label}-{begin:%Y%m%d%H%M}", query(command, center, begin, end, step_minutes)))
                parts.append(rows)
                break
            parts.append(rows)
            begin = end + step
        rows = np.concatenate(parts)
        if np.any(np.diff(rows[:, 0]) <= 0):
            raise HorizonsError(f"{label}: the times of the vectors do not increase")
        return {"rows": rows, "target": target, "ends": ends}


def days(rows: np.ndarray) -> np.ndarray:
    return rows[:, 0] - JD_J2000


def days_of(moment: datetime) -> float:
    return (moment - J2000) / timedelta(days=1)


def moment_of(day: float) -> datetime:
    return J2000 + timedelta(seconds=round(float(day) * 86400.0))


def stumpff(z: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    c, s = np.full_like(z, 0.5), np.full_like(z, 1.0 / 6.0)
    elliptic, hyperbolic = z > 1e-8, z < -1e-8
    root = np.sqrt(z[elliptic])
    c[elliptic] = (1.0 - np.cos(root)) / z[elliptic]
    s[elliptic] = (root - np.sin(root)) / root**3
    root = np.sqrt(-z[hyperbolic])
    c[hyperbolic] = (np.cosh(root) - 1.0) / -z[hyperbolic]
    s[hyperbolic] = (np.sinh(root) - root) / root**3
    return c, s


def kepler(position: np.ndarray, velocity: np.ndarray, dt: np.ndarray, mu: float = GM_SUN_KM3_PER_DAY2) -> np.ndarray:
    dt = np.asarray(dt, dtype=np.float64)
    r0 = float(np.linalg.norm(position))
    radial = float(position @ velocity) / r0
    alpha = 2.0 / r0 - float(velocity @ velocity) / mu
    root_mu = np.sqrt(mu)
    chi = root_mu * abs(alpha) * dt if abs(alpha) > 1e-30 else root_mu * dt / r0
    for _ in range(200):
        z = alpha * chi**2
        c, s = stumpff(z)
        residual = r0 * radial / root_mu * chi**2 * c + (1.0 - alpha * r0) * chi**3 * s + r0 * chi - root_mu * dt
        slope = r0 * radial / root_mu * chi * (1.0 - z * s) + (1.0 - alpha * r0) * chi**2 * c + r0
        change = residual / slope
        chi = chi - change
        if np.all(np.abs(change) <= 1e-11 * np.maximum(1.0, np.abs(chi))):
            break
    else:
        raise ArithmeticError("the universal anomaly did not converge")
    c, s = stumpff(alpha * chi**2)
    f = 1.0 - chi**2 / r0 * c
    g = dt - chi**3 * s / root_mu
    return f[:, None] * position + g[:, None] * velocity


def hermite(t: np.ndarray, rows: np.ndarray) -> np.ndarray:
    nodes = days(rows)
    i = np.clip(np.searchsorted(nodes, t) - 1, 0, len(nodes) - 2)
    h = (nodes[i + 1] - nodes[i])[:, None]
    u = ((t - nodes[i]) / h[:, 0])[:, None]
    p0, p1, v0, v1 = rows[i, 1:4], rows[i + 1, 1:4], rows[i, 4:7], rows[i + 1, 4:7]
    return (2 * u**3 - 3 * u**2 + 1) * p0 + (u**3 - 2 * u**2 + u) * h * v0 + (-2 * u**3 + 3 * u**2) * p1 + (u**3 - u**2) * h * v1


def closest(rows: np.ndarray, planet: np.ndarray | None, lo: float, hi: float) -> tuple[float, float]:
    t = np.linspace(lo, hi, round((hi - lo) * DAY_MINUTES) + 1)
    distance = np.linalg.norm(hermite(t, rows) - (0.0 if planet is None else hermite(t, planet)), axis=1)
    k = int(np.argmin(distance))
    return float(t[k]), float(distance[k])


def flybys(rows: np.ndarray, planets: dict[str, np.ndarray]) -> list[tuple[str, float]]:
    found = []
    t = days(rows)
    for name, planet in planets.items():
        distance = np.linalg.norm(rows[:, 1:4] - hermite(t, planet), axis=1)
        nearer = (distance[1:-1] < distance[:-2]) & (distance[1:-1] <= distance[2:]) & (distance[1:-1] < FLYBY_DISTANCE_KM)
        for k in np.flatnonzero(nearer):
            found.append((name, closest(rows, planet, float(t[k]), float(t[k + 2]))[0]))
    return sorted(found, key=lambda flyby: flyby[1])


def sphere_of_influence_km(planet: str) -> float:
    a_au, gm = FLYBY_PLANETS[planet]
    return a_au * AU_KM * (gm / GM_SUN_KM3_PER_S2) ** 0.4


def passage_step_minutes(gm: float, periapsis_km: float) -> int:
    seconds = np.sqrt(8 * PASSAGE_ERROR_SHARE * periapsis_km**3 / gm)
    return int(min(FLYBY_STEP_MINUTES, seconds // 60))


def passage_window(rows: np.ndarray, planet: np.ndarray, at: float, sphere: float) -> tuple[datetime, datetime]:
    t = days(rows)
    outside = np.linalg.norm(rows[:, 1:4] - hermite(t, planet), axis=1) > sphere
    k = int(np.searchsorted(t, at))
    entry = float(t[np.flatnonzero(outside[:k])[-1]])
    exit = float(t[k + np.flatnonzero(outside[k:])[0]])
    return moment_of(entry).replace(minute=0, second=0, microsecond=0), whole_hour(moment_of(exit) + timedelta(minutes=30))


def inside_run(rows: np.ndarray, at: float, sphere: float) -> np.ndarray:
    inside = np.linalg.norm(rows[:, 1:4], axis=1) <= sphere
    k = int(np.searchsorted(days(rows), at))
    first = np.flatnonzero(~inside[:k])[-1] + 1
    last = k + np.flatnonzero(~inside[k:])[0]
    return rows[first:last]


def whole_hour(moment: datetime) -> datetime:
    return (moment + timedelta(minutes=30)).replace(minute=0, second=0, microsecond=0)


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as file:
        for chunk in iter(functools.partial(file.read, 1 << 24), b""):
            digest.update(chunk)
    return digest.hexdigest()


def kernel_file(folder: Path, kernel: dict) -> Path:
    path = folder / kernel["name"]
    if path.is_file() and path.stat().st_size == kernel["bytes"] and sha256_of(path) == kernel["sha256"]:
        return path
    print(f"downloading {kernel['url']} ({kernel['bytes'] / 1e6:,.0f} MB)", flush=True)
    folder.mkdir(parents=True, exist_ok=True)
    pending = path.with_name(f"{path.name}.download")
    request = urllib.request.Request(kernel["url"], headers={"User-Agent": AGENT})
    with urllib.request.urlopen(request, timeout=600) as response, pending.open("wb") as file:
        while chunk := response.read(1 << 24):
            file.write(chunk)
    if (found := sha256_of(pending)) != kernel["sha256"]:
        pending.unlink()
        raise KernelError(f"{kernel['url']} has the SHA-256 {found}, and the list of kernels names {kernel['sha256']}")
    pending.replace(path)
    return path


def load_kernels(folder: Path) -> list[dict]:
    kernels = json.loads(KERNELS.read_text(encoding="utf-8"))["kernels"]
    for kernel in kernels:
        spiceypy.furnsh(str(kernel_file(folder, kernel)))
    return kernels


def rotation(axis: str, angle: np.ndarray | float) -> np.ndarray:
    c, s = np.cos(angle), np.sin(angle)
    one, zero = np.ones_like(c), np.zeros_like(c)
    rows = {"x": ((one, zero, zero), (zero, c, -s), (zero, s, c)), "z": ((c, -s, zero), (s, c, zero), (zero, zero, one))}[axis]
    return np.moveaxis(np.array(rows, dtype=np.float64), (0, 1), (-2, -1))


def position(body: Body, t: np.ndarray) -> np.ndarray:
    seconds = np.asarray(t, dtype=np.float64).ravel() * SECONDS_PER_DAY
    order = np.argsort(seconds, kind="stable")
    p = np.empty((len(seconds), 3))
    p[order] = spiceypy.cyice.spkpos_v(body.target, seconds[order], "ECLIPJ2000", "NONE", body.center)[0]
    return p.reshape((*np.shape(t), 3))


def turning_frame(body: Body) -> dict[str, float]:
    t = np.arange(days_of(START), days_of(body.stop), body.period_days / 6)
    return frame_through(t, position(body, t))


def frame_through(t: np.ndarray, r: np.ndarray) -> dict[str, float]:
    pole = np.cross(r[:-1], r[1:]).sum(axis=0)
    pole /= np.linalg.norm(pole)
    pole_node, pole_tilt = float(np.arctan2(pole[0], -pole[1])), float(np.arccos(np.clip(pole[2], -1.0, 1.0)))
    plane = r @ (rotation("x", -pole_tilt) @ rotation("z", -pole_node)).T
    normal = np.cross(plane[:-1], plane[1:])
    normal /= np.linalg.norm(normal, axis=1)[:, None]
    tilt = float(np.arccos(np.clip(normal[:, 2], -1.0, 1.0)).mean())
    node_rate, node = np.polyfit(t[:-1], np.unwrap(np.arctan2(normal[:, 0], -normal[:, 1])), 1) if tilt > 1e-6 else (0.0, 0.0)
    orbit = np.einsum("nij,nj->ni", rotation("x", np.full(t.shape, -tilt)) @ rotation("z", -(node + node_rate * t)), plane)
    phase_rate, phase = np.polyfit(t, np.unwrap(np.arctan2(orbit[:, 1], orbit[:, 0])), 1)
    return {
        "pole_node": pole_node,
        "pole_tilt": pole_tilt,
        "node": float(node),
        "node_rate": float(node_rate),
        "tilt": tilt,
        "phase": float(phase),
        "phase_rate": float(phase_rate),
    }


def into_frame(frame: dict[str, float] | None, t: np.ndarray, r: np.ndarray) -> np.ndarray:
    if frame is None:
        return r
    fixed = rotation("x", -frame["pole_tilt"]) @ rotation("z", -frame["pole_node"])
    moving = (
        rotation("z", -(frame["phase"] + frame["phase_rate"] * t))
        @ rotation("x", np.full(np.shape(t), -frame["tilt"]))
        @ rotation("z", -(frame["node"] + frame["node_rate"] * t))
    )
    return np.einsum("...ij,...j->...i", moving @ fixed, r)


def out_of_frame(frame: dict[str, float] | None, t: np.ndarray, y: np.ndarray) -> np.ndarray:
    if frame is None:
        return y
    fixed = rotation("x", -frame["pole_tilt"]) @ rotation("z", -frame["pole_node"])
    moving = (
        rotation("z", -(frame["phase"] + frame["phase_rate"] * t))
        @ rotation("x", np.full(np.shape(t), -frame["tilt"]))
        @ rotation("z", -(frame["node"] + frame["node_rate"] * t))
    )
    return np.einsum("...ji,...j->...i", moving @ fixed, y)


def lagrange_weights(s: np.ndarray) -> np.ndarray:
    w = np.ones((*np.shape(s), len(WINDOW)))
    for j, node in enumerate(WINDOW):
        for other in WINDOW:
            if other != node:
                w[..., j] *= (s - other) / (node - other)
    return w


def read_through_8(start: float, step: float, y: np.ndarray, t: np.ndarray) -> np.ndarray:
    x = (np.asarray(t, dtype=np.float64) - start) / step
    k = np.clip(np.floor(x).astype(np.int64), 3, len(y) - 5)
    return np.einsum("nj,njc->nc", lagrange_weights(x - k), y[k[:, None] + WINDOW[None, :]])


def quantum(target_km: float) -> float:
    return float(2.0 ** np.floor(np.log2(target_km / 4)))


def check_dates(body: Body, step: float, count: int) -> np.ndarray:
    first, last = days_of(START), days_of(body.stop)
    dates = np.random.default_rng(count).uniform(first, last, count)
    return np.concatenate([dates, [first, first + step / 2, last - step / 2, last]])


def largest_error(body: Body, frame: dict[str, float] | None, step: float, q: float, count: int) -> float:
    start = days_of(START) - PAD_STEPS * step
    dates = check_dates(body, step, count)
    k = np.floor((dates - start) / step)
    nodes = start + (k[:, None] + WINDOW[None, :]) * step
    y = np.round(into_frame(frame, nodes, position(body, nodes)) / q) * q
    read = np.einsum("nj,njc->nc", lagrange_weights((dates - start) / step - k), y)
    return float(np.linalg.norm(out_of_frame(frame, dates, read) - position(body, dates), axis=1).max())


def normal_of(frame: dict[str, float]) -> list[float]:
    pole = rotation("z", frame["pole_node"]) @ rotation("x", frame["pole_tilt"]) @ np.array([0.0, 0.0, 1.0])
    return [float(x) for x in pole]


def sampled(body: Body) -> tuple[np.ndarray, dict]:
    target_km = body.tolerance_km or max(FLOOR_KM, body.uncertainty_km or 0.0)
    frame = turning_frame(body) if body.turning else None
    span = days_of(body.stop) - days_of(START)
    q = quantum(target_km)
    for per_revolution in STEP_GRID[16 * body.period_days / span <= STEP_GRID]:
        step = body.period_days / float(per_revolution)
        if (
            largest_error(body, frame, step, q, CHECK_DATES) <= target_km
            and (error := largest_error(body, frame, step, q, CONFIRM_DATES)) <= target_km
        ):
            break
    else:
        raise SamplingError(f"{body.name}: no step of the grid reaches {target_km} km")
    start = days_of(START) - PAD_STEPS * step
    count = int(np.ceil(span / step)) + 2 * PAD_STEPS + 1
    t = start + np.arange(count) * step
    y = np.round(into_frame(frame, t, position(body, t)) / q) * q
    meta = {
        "source": "SPICE",
        "target": body.target,
        "center": body.center,
        "uncertainty_km": body.uncertainty_km,
        "uncertainty": body.source,
        "target_km": target_km,
        "quantum_km": q,
        "largest_error_km": error,
        "samples_per_revolution": float(per_revolution),
        "start": start,
        "step": step,
        "samples": count,
        "first": float(t[0]),
        "last": float(t[-1]),
    }
    if frame is not None:
        meta.update(frame=frame, normal=normal_of(frame))
    print(
        f"{body.name}: {count} samples, {per_revolution:g} per revolution, largest error {error:.3g} km of {target_km:g} km",
        flush=True,
    )
    return y, meta


def planet_rows(body: Body) -> np.ndarray:
    t = np.arange(days_of(START), days_of(STOP) + 1.0)
    states, _ = spiceypy.spkezr(body.target, t * SECONDS_PER_DAY, "ECLIPJ2000", "NONE", body.center)
    states = np.asarray(states, dtype=np.float64)
    return np.column_stack([t + JD_J2000, states[:, :3], states[:, 3:] * SECONDS_PER_DAY])


def fetch(horizons: Horizons, kernels: Path) -> tuple[dict[str, np.ndarray], dict[str, np.ndarray], dict[str, dict], dict[str, np.ndarray]]:
    load_kernels(kernels)
    stored: dict[str, np.ndarray] = {}
    series: dict[str, np.ndarray] = {}
    bodies: dict[str, dict] = {}
    passages: dict[str, np.ndarray] = {}
    for body in BODIES:
        stored[body.name], bodies[body.name] = sampled(body)
    planets = {body.name: planet_rows(body) for body in BODIES if body.name in FLYBY_PLANETS}

    def record(name: str, command: str, center: str, step_minutes: int, answer: dict) -> None:
        rows = answer["rows"]
        series[name] = rows
        bodies[name] = {
            "source": "Horizons",
            "command": command,
            "target": answer["target"],
            "center": center,
            "step_minutes": step_minutes,
        }
        print(
            f"{name}: {len(rows)} samples from {moment_of(days(rows)[0]):%Y-%m-%d %H:%M} to {moment_of(days(rows)[-1]):%Y-%m-%d %H:%M}",
            flush=True,
        )

    for name, command, step in SMALL_BODIES:
        record(name, command, SUN, step, horizons.series(name, command, SUN, START, STOP, step))

    for name, command, launch in SPACECRAFT:
        answer = horizons.series(name, command, SUN, launch, STOP, DAY_MINUTES)
        rows = answer["rows"]
        record(name, command, SUN, DAY_MINUTES, answer)
        encounters = []
        daily = rows
        for planet, at in flybys(rows, planets):
            middle = whole_hour(moment_of(at))
            window = (middle - FLYBY_HALF_WINDOW, middle + FLYBY_HALF_WINDOW)
            dense = horizons.series(f"{name}-{planet}", command, SUN, *window, FLYBY_STEP_MINUTES)["rows"]
            t = days(rows)
            rows = np.concatenate([rows[t < days(dense)[0]], dense, rows[t > days(dense)[-1]]])
            center = f"500@{FLYBY_CENTERS[planet]}"
            relative = horizons.series(f"{name}-{planet}-relative", command, center, *window, FLYBY_STEP_MINUTES)["rows"]
            when, distance = closest(relative, None, days(relative)[0], days(relative)[-1])
            sphere = sphere_of_influence_km(planet)
            step = passage_step_minutes(FLYBY_PLANETS[planet][1], distance)
            window = passage_window(daily, planets[planet], when, sphere)
            passage = f"{name}-at-{planet}"
            passages[passage] = inside_run(
                horizons.series(f"{name}-{planet}-passage", command, center, *window, step)["rows"], when, sphere
            )
            encounters.append(
                {
                    "planet": planet,
                    "time": when,
                    "date": f"{moment_of(when):%Y-%m-%d %H:%M}",
                    "distance_km": distance,
                    "passage": passage,
                    "sphere_of_influence_km": sphere,
                    "passage_step_minutes": step,
                }
            )
            print(
                f"  {planet}: closest {distance:,.0f} km on {moment_of(when):%Y-%m-%d %H:%M} TDB,"
                f" {len(passages[passage])} samples {step} min apart inside {sphere:,.0f} km",
                flush=True,
            )
        if answer["ends"] is not None:
            last = days(rows)[-1]
            ahead = np.arange(1.0, -(-(days_of(STOP) - last) // 1.0) + 1.0)
            continued = kepler(rows[-1, 1:4], rows[-1, 4:7], ahead)
            tail = np.column_stack([last + ahead + JD_J2000, continued, np.zeros_like(continued)])
            rows = np.concatenate([rows, tail])
            bodies[name]["horizons_ends"] = f"{answer['ends']:%Y-%m-%d %H:%M}"
            bodies[name]["kepler_from"] = float(last + 1.0)
            bodies[name]["kepler_from_date"] = f"{moment_of(last + 1.0):%Y-%m-%d %H:%M}"
            print(f"  Horizons ends {answer['ends']:%Y-%m-%d %H:%M}, Kepler orbit from {bodies[name]['kepler_from_date']}", flush=True)
        series[name] = rows
        bodies[name]["flybys"] = encounters
        bodies[name]["flyby_step_minutes"] = FLYBY_STEP_MINUTES
    return stored, series, bodies, passages


def write(
    path: Path,
    kernels: list[dict],
    stored: dict[str, np.ndarray],
    series: dict[str, np.ndarray],
    bodies: dict[str, dict],
    passages: dict[str, np.ndarray],
) -> None:
    writer = ContainerWriter(
        "solar-system-ephemeris/fetch.py",
        {
            "source": f"the SPICE kernels of kernels.json, with the SHA-256 {sha256_of(KERNELS)}, and JPL Horizons, {API}",
            "kernels": kernels,
            "frame": "ecliptic and mean equinox of J2000 (ECLIPJ2000 of SPICE, REF_PLANE=ECLIPTIC and REF_SYSTEM=ICRF of Horizons)",
            "time": "days from J2000 (2000-01-01 12:00 TDB, JD 2451545.0), in TDB",
            "positions": "km",
            "sampled": "positions of a body of SPICE at start + i * step, in its turning frame or in the ecliptic, read through 8 samples",
            "passages": "positions of a spacecraft about the center of a planet, inside its sphere of influence",
            "span": [f"{START:%Y-%m-%d}", f"{STOP:%Y-%m-%d}"],
            "bodies": bodies,
        },
    )
    for name, y in stored.items():
        writer.add_array(f"{name}/positions", np.ascontiguousarray(y), "float64")
    for name, rows in series.items():
        bodies[name].update(samples=len(rows), first=float(days(rows)[0]), last=float(days(rows)[-1]))
        writer.add_array(f"{name}/time", days(rows), "float64")
        writer.add_array(f"{name}/positions", np.ascontiguousarray(rows[:, 1:4]), "float64")
    for name, rows in passages.items():
        writer.add_array(f"{name}/time", days(rows), "float64")
        writer.add_array(f"{name}/positions", np.ascontiguousarray(rows[:, 1:4]), "float64")
    pending = path.with_suffix(".tmp")
    writer.write(pending)
    pending.replace(path)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Writes ephemeris.tyd from the SPICE kernels of kernels.json and from JPL Horizons, "
        "for the Solar system ephemeris example."
    )
    parser.add_argument("--kernels", type=Path, default=HERE / "data" / "kernels", help="the folder that keeps the SPICE kernels")
    parser.add_argument("--cache", type=Path, default=HERE / "data" / "horizons", help="the folder that keeps the answers of Horizons")
    parser.add_argument("--out", type=Path, default=HERE / "ephemeris.tyd", help="the container to write")
    args = parser.parse_args(argv)
    horizons = Horizons(args.cache)
    try:
        kernels = json.loads(KERNELS.read_text(encoding="utf-8"))["kernels"]
        stored, series, bodies, passages = fetch(horizons, args.kernels)
    except (HorizonsError, KernelError, SamplingError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    write(args.out, kernels, stored, series, bodies, passages)
    total = sum(len(y) for y in stored.values()) + sum(len(rows) for rows in series.values())
    print(
        f"{total} samples of {len(stored) + len(series)} bodies in {args.out}"
        f" ({args.out.stat().st_size / 1e6:.1f} MB), {horizons.downloads} downloads"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
