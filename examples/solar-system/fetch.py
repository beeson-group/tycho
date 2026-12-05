from __future__ import annotations

import argparse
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

import numpy as np

from pytycho.container import ContainerWriter

HERE = Path(__file__).resolve().parent
API = "https://ssd.jpl.nasa.gov/api/horizons.api"
AGENT = "solar-system-example-fetch/1.0"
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

PLANETS = (
    ("mercury", "199", DAY_MINUTES),
    ("venus", "299", DAY_MINUTES),
    ("earth", "399", DAY_MINUTES),
    ("mars", "499", DAY_MINUTES),
    ("jupiter", "599", 10 * DAY_MINUTES),
    ("saturn", "699", 20 * DAY_MINUTES),
    ("uranus", "799", 60 * DAY_MINUTES),
    ("neptune", "899", 120 * DAY_MINUTES),
    ("pluto", "999", 240 * DAY_MINUTES),
)
COMMANDS = {name: command for name, command, _ in PLANETS}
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
MOONS = (
    ("moon", "301", "399", 27.321661, 16),
    ("phobos", "401", "499", 0.31891023, 8),
    ("deimos", "402", "499", 1.2624407, 3),
    ("io", "501", "599", 1.769137786, 4),
    ("europa", "502", "599", 3.551181041, 6),
    ("ganymede", "503", "599", 7.15455296, 4),
    ("callisto", "504", "599", 16.6890184, 6),
    ("enceladus", "602", "699", 1.370218, 4),
    ("titan", "606", "699", 15.945421, 12),
    ("titania", "703", "799", 8.7058717, 4),
    ("oberon", "704", "799", 13.4632389, 4),
    ("triton", "801", "899", 5.876854, 3),
    ("charon", "901", "999", 6.3872304, 3),
)
MONTHS = {m: i for i, m in enumerate(("JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"), 1)}
ENDS_AFTER = re.compile(r'No ephemeris for target ".*?" after A\.D\. (\d{4})-([A-Z]{3})-(\d{2}) (\d{2}):(\d{2})')
TARGET = re.compile(r"Target body name: (.*?)\s+\{source: (.*?)\}")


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


def mean_orbit(t: np.ndarray, positions: np.ndarray) -> tuple[float, np.ndarray]:
    momentum = np.cross(positions[:-1], positions[1:])
    normal = (momentum / np.linalg.norm(momentum, axis=1)[:, None]).mean(axis=0)
    normal /= np.linalg.norm(normal)
    first = positions[0] - (positions[0] @ normal) * normal
    first /= np.linalg.norm(first)
    second = np.cross(normal, first)
    angle = np.unwrap(np.arctan2(positions @ second, positions @ first))
    return float(np.polyfit(t, angle, 1)[0]), normal


def fetch(horizons: Horizons) -> tuple[dict[str, np.ndarray], dict[str, dict], dict[str, np.ndarray]]:
    series: dict[str, np.ndarray] = {}
    bodies: dict[str, dict] = {}
    planets: dict[str, np.ndarray] = {}
    passages: dict[str, np.ndarray] = {}

    def record(name: str, command: str, center: str, step_minutes: int, answer: dict) -> None:
        rows = answer["rows"]
        series[name] = rows
        bodies[name] = {"command": command, "target": answer["target"], "center": center, "step_minutes": step_minutes}
        print(
            f"{name}: {len(rows)} samples from {moment_of(days(rows)[0]):%Y-%m-%d %H:%M} to {moment_of(days(rows)[-1]):%Y-%m-%d %H:%M}",
            flush=True,
        )

    for name, command, step in PLANETS + SMALL_BODIES:
        answer = horizons.series(name, command, SUN, START, STOP, step)
        record(name, command, SUN, step, answer)
        if (name, command, step) in PLANETS:
            planets[name] = answer["rows"]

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
            relative = horizons.series(f"{name}-{planet}-relative", command, f"500@{COMMANDS[planet]}", *window, FLYBY_STEP_MINUTES)["rows"]
            when, distance = closest(relative, None, days(relative)[0], days(relative)[-1])
            sphere = sphere_of_influence_km(planet)
            step = passage_step_minutes(FLYBY_PLANETS[planet][1], distance)
            window = passage_window(daily, planets[planet], when, sphere)
            center = f"500@{COMMANDS[planet]}"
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

    for name, command, planet, period, per_revolution in MOONS:
        step = round(period * DAY_MINUTES / per_revolution)
        center = f"500@{planet}"
        record(name, command, center, step, horizons.series(name, command, center, START, STOP, step))
        motion, normal = mean_orbit(days(series[name]), series[name][:, 1:4])
        bodies[name].update(samples_per_revolution=per_revolution, mean_motion=motion, normal=[float(x) for x in normal])
    return series, bodies, passages


def write(path: Path, series: dict[str, np.ndarray], bodies: dict[str, dict], passages: dict[str, np.ndarray]) -> None:
    writer = ContainerWriter(
        "solar-system/fetch.py",
        {
            "source": f"JPL Horizons, {API}",
            "frame": "ecliptic and mean equinox of J2000 (REF_PLANE=ECLIPTIC, REF_SYSTEM=ICRF), geometric states",
            "time": "days from J2000 (2000-01-01 12:00 TDB, JD 2451545.0), in TDB",
            "positions": "km",
            "passages": "positions of a spacecraft about the center of a planet, inside its sphere of influence",
            "mean_motion": "rad/day",
            "span": [f"{START:%Y-%m-%d}", f"{STOP:%Y-%m-%d}"],
            "bodies": bodies,
        },
    )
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
        description="Downloads the ephemerides of the solar-system example from JPL Horizons into ephemeris.tyd."
    )
    parser.add_argument("--cache", type=Path, default=HERE / "data" / "horizons", help="the folder that keeps the answers of Horizons")
    parser.add_argument("--out", type=Path, default=HERE / "ephemeris.tyd", help="the container to write")
    args = parser.parse_args(argv)
    horizons = Horizons(args.cache)
    try:
        series, bodies, passages = fetch(horizons)
    except HorizonsError as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    write(args.out, series, bodies, passages)
    total = sum(len(rows) for rows in series.values())
    print(f"{total} samples of {len(series)} bodies in {args.out} ({args.out.stat().st_size / 1e6:.1f} MB), {horizons.downloads} downloads")
    return 0


if __name__ == "__main__":
    sys.exit(main())
