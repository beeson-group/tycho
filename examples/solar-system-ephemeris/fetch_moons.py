from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime, timedelta
from pathlib import Path

import fetch
import numpy as np
import spiceypy
from fetch import Body

from pytycho.container import ContainerWriter

HERE = Path(__file__).resolve().parent
KERNELS = HERE / "moon-kernels.json"
UNTIL_2050 = datetime(2050, 1, 1)
ORBIT_SHARE = 0.001
CHECK_STEP_MINUTES = 5917
SMALL_STEPS_DAYS = (64.0, 32.0, 16.0, 8.0, 4.0, 2.0, 1.0, 0.5)
PLANETS = {"5": "jupiter", "6": "saturn", "7": "uranus", "8": "neptune", "9": "pluto"}


def inner(name: str, target: int, distance_km: float, period_days: float, stop: datetime = fetch.STOP) -> Body:
    return Body(name, str(target), f"{str(target)[0]}99", period_days, None, "", True, ORBIT_SHARE * distance_km, stop)


INNER_MOONS = (
    inner("metis", 516, 128000.0, 0.29477881),
    inner("adrastea", 515, 129000.0, 0.29826043),
    inner("amalthea", 505, 181400.0, 0.49817907),
    inner("thebe", 514, 221900.0, 0.67453591),
    inner("s-2009-s-2", 65304, 117061.0, 0.47302622, datetime(2049, 12, 30)),
    inner("pan", 618, 133600.0, 0.57505072, UNTIL_2050),
    inner("daphnis", 635, 136500.0, 0.59408009, UNTIL_2050),
    inner("atlas", 615, 137700.0, 0.60168961, UNTIL_2050),
    inner("prometheus", 616, 139400.0, 0.61298829, UNTIL_2050),
    inner("pandora", 617, 141700.0, 0.62850646, UNTIL_2050),
    inner("epimetheus", 611, 151400.0, 0.69458984, UNTIL_2050),
    inner("janus", 610, 151500.0, 0.69458915, UNTIL_2050),
    inner("aegaeon", 653, 167500.0, 0.80809732, UNTIL_2050),
    inner("mimas", 601, 186000.0, 0.94242351),
    inner("methone", 632, 194700.0, 1.00955053),
    inner("anthe", 649, 198100.0, 1.03639843, UNTIL_2050),
    inner("pallene", 633, 212300.0, 1.15374572, UNTIL_2050),
    inner("tethys", 603, 295000.0, 1.88780224),
    inner("telesto", 613, 295000.0, 1.88780225),
    inner("calypso", 614, 295000.0, 1.8878022),
    inner("helene", 612, 377600.0, 2.73691567),
    inner("polydeuces", 634, 377600.0, 2.73691605),
    inner("dione", 604, 377700.0, 2.73691553),
    inner("rhea", 605, 527200.0, 4.51750274),
    inner("hyperion", 607, 1481500.0, 21.2766764),
    inner("iapetus", 608, 3561700.0, 79.33099241),
    inner("cordelia", 706, 49755.0, 0.33503619),
    inner("ophelia", 707, 53765.0, 0.37638023),
    inner("s-2025-u-1", 75052, 57844.0, 0.42001182),
    inner("bianca", 708, 59170.0, 0.43457952),
    inner("cressida", 709, 61770.0, 0.46356973),
    inner("desdemona", 710, 62663.0, 0.47364859),
    inner("juliet", 711, 64362.0, 0.49306697),
    inner("portia", 712, 66101.0, 0.51319126),
    inner("rosalind", 713, 69930.0, 0.55846347),
    inner("cupid", 727, 74396.0, 0.61283212),
    inner("belinda", 714, 75258.0, 0.62352969),
    inner("perdita", 725, 76418.0, 0.638006),
    inner("puck", 715, 86007.0, 0.76183348),
    inner("mab", 726, 97737.0, 0.92295089),
    inner("miranda", 705, 129846.0, 1.41347939),
    inner("ariel", 701, 190929.0, 2.5203792),
    inner("umbriel", 702, 265986.0, 4.14417713),
    inner("naiad", 803, 48228.0, 0.29439222),
    inner("thalassa", 804, 50075.0, 0.31148374),
    inner("despina", 805, 52526.0, 0.33465553),
    inner("galatea", 806, 61953.0, 0.42874446),
    inner("larissa", 807, 73548.0, 0.5546533),
    inner("hippocamp", 814, 105283.0, 0.95010313),
    inner("proteus", 808, 117647.0, 1.12231474),
    inner("styx", 905, 42410.0, 20.16191995),
    inner("nix", 902, 48689.0, 24.85472068),
    inner("kerberos", 904, 57749.0, 32.16795971),
    inner("hydra", 903, 64719.0, 38.20202475),
)
HORIZONS_STEP_MINUTES = {"thalassa": 120, "despina": 130, "galatea": 165}
SMALL_MOONS_OF_HORIZONS = (65249, 65254, 65259, 65263, 65266, 65271, 65273, 65276, 65279, 65282)


def from_horizons(horizons: fetch.Horizons, body: Body, minutes: int) -> tuple[np.ndarray, dict]:
    target_km = body.tolerance_km or fetch.FLOOR_KM
    q = fetch.quantum(target_km)
    pads = timedelta(minutes=fetch.PAD_STEPS * minutes)
    center = f"500@{body.center}"
    answer = horizons.series(body.name, body.target, center, fetch.START - pads, body.stop + pads, minutes)
    t, r = fetch.days(answer["rows"]), answer["rows"][:, 1:4]
    frame = fetch.frame_through(t, r)
    y = np.round(fetch.into_frame(frame, t, r) / q) * q
    start, step = float(t[0]), minutes / fetch.DAY_MINUTES
    checks = horizons.series(f"{body.name}-check", body.target, center, fetch.START, body.stop, CHECK_STEP_MINUTES)["rows"]
    checks = checks[fetch.days(checks) <= fetch.days_of(body.stop)]
    dates = fetch.days(checks)
    read = fetch.out_of_frame(frame, dates, fetch.read_through_8(start, step, y, dates))
    error = float(np.linalg.norm(read - checks[:, 1:4], axis=1).max())
    if error > target_km:
        raise fetch.SamplingError(f"{body.name}: {minutes} min between the samples give an error of {error:.3g} km, above {target_km:g} km")
    return y, {
        "source": "Horizons",
        "target": answer["target"],
        "center": body.center,
        "target_km": target_km,
        "quantum_km": q,
        "largest_error_km": error,
        "samples_per_revolution": body.period_days / step,
        "start": start,
        "step": step,
        "samples": len(y),
        "first": start,
        "last": float(t[-1]),
        "frame": frame,
        "normal": fetch.normal_of(frame),
    }


def small_moon_from_horizons(horizons: fetch.Horizons, target: str) -> tuple[int, float, float, np.ndarray]:
    center = f"500@{target[0]}99"
    checks = horizons.series(f"{target}-check", target, center, fetch.START, fetch.STOP, CHECK_STEP_MINUTES)["rows"]
    checks = checks[fetch.days(checks) <= fetch.days_of(fetch.STOP)]
    distance_km = float(np.median(np.linalg.norm(checks[:, 1:4], axis=1)))
    q = fetch.quantum(ORBIT_SHARE * distance_km)
    for step in SMALL_STEPS_DAYS:
        pads = timedelta(days=fetch.PAD_STEPS * step)
        rows = horizons.series(target, target, center, fetch.START - pads, fetch.STOP + pads, round(step * fetch.DAY_MINUTES))["rows"]
        y = np.round(rows[:, 1:4] / q) * q
        read = fetch.read_through_8(float(fetch.days(rows)[0]), step, y, fetch.days(checks))
        error = float(np.linalg.norm(read - checks[:, 1:4], axis=1).max()) / distance_km
        if error <= ORBIT_SHARE:
            return int(target), step, error, y
    raise fetch.SamplingError(f"{target}: no step reaches {ORBIT_SHARE:g} of its distance")


def small_moon(target: str) -> tuple[int, float, float, np.ndarray]:
    first, last = fetch.days_of(fetch.START), fetch.days_of(fetch.STOP)
    body = Body(target, target, f"{target[0]}99", 0.0, None, "", False)
    distance_km = float(np.median(np.linalg.norm(fetch.position(body, np.linspace(first, last, fetch.CHECK_DATES)), axis=1)))
    q = fetch.quantum(ORBIT_SHARE * distance_km)
    for step in SMALL_STEPS_DAYS:
        if all(
            (error := fetch.largest_error(body, None, step, q, count) / distance_km) <= ORBIT_SHARE
            for count in (fetch.CHECK_DATES // 10, 5 * fetch.CHECK_DATES)
        ):
            break
    else:
        raise fetch.SamplingError(f"{target}: no step reaches {ORBIT_SHARE:g} of its distance")
    count = int(np.ceil((last - first) / step)) + 2 * fetch.PAD_STEPS + 1
    t = first + (np.arange(count) - fetch.PAD_STEPS) * step
    return int(target), step, error, np.round(fetch.position(body, t) / q) * q


def small_moons(kernels: Path, listed: dict, horizons: fetch.Horizons) -> tuple[dict[str, np.ndarray], dict[str, dict]]:
    found: dict[tuple[str, float], list[tuple]] = {}
    for name, moons in listed["small_moons"].items():
        load_kernel(kernels, name)
        for target, label in moons.items():
            member = small_moon_from_horizons(horizons, target) if int(target) in SMALL_MOONS_OF_HORIZONS else small_moon(target)
            found.setdefault((PLANETS[target[0]], member[1]), []).append((*member, re.sub(r" 0(\d)$", r" \1", label)))
        print(f"{name}: {len(moons)} small moons", flush=True)
    stored, sets = {}, {}
    for (planet, step), members in sorted(found.items()):
        targets, _, errors, positions, labels = zip(*sorted(members, key=lambda member: member[0]), strict=True)
        name = f"{planet}-small-{step:g}"
        stored[name] = np.stack(positions)
        sampled = [target for target in targets if target in SMALL_MOONS_OF_HORIZONS]
        sets[name] = {
            "source": "SPICE and Horizons" if sampled else "SPICE",
            "planet": planet,
            "targets": targets,
            "targets_of_horizons": sampled,
            "labels": labels,
            "largest_error_share": max(errors),
            "start": fetch.days_of(fetch.START) - fetch.PAD_STEPS * step,
            "step": step,
            "samples": stored[name].shape[1],
        }
    return stored, sets


def load_kernel(folder: Path, name: str) -> None:
    kernels = [kernel for path in (fetch.KERNELS, KERNELS) for kernel in json.loads(path.read_text(encoding="utf-8"))["kernels"]]
    spiceypy.kclear()
    spiceypy.furnsh(str(fetch.kernel_file(folder, next(kernel for kernel in kernels if kernel["name"] == name))))


def inner_moons(kernels: Path, listed: dict, horizons: fetch.Horizons) -> tuple[dict[str, np.ndarray], dict[str, dict]]:
    kernel_of = {str(target): name for name, targets in listed["inner_moons"].items() for target in targets}
    stored, moons, loaded = {}, {}, None
    for body in INNER_MOONS:
        if body.name in HORIZONS_STEP_MINUTES:
            stored[body.name], moons[body.name] = from_horizons(horizons, body, HORIZONS_STEP_MINUTES[body.name])
            continue
        if kernel_of[body.target] != loaded:
            loaded = kernel_of[body.target]
            load_kernel(kernels, loaded)
        stored[body.name], moons[body.name] = fetch.sampled(body)
    return stored, moons


def write(path: Path, stored: dict[str, np.ndarray], bodies: dict[str, dict]) -> None:
    writer = ContainerWriter(
        "solar-system-ephemeris/fetch_moons.py",
        {
            "source": f"the SPICE kernels of moon-kernels.json, with the SHA-256 {fetch.sha256_of(KERNELS)}, and JPL Horizons, {fetch.API}",
            "frame": "ecliptic and mean equinox of J2000 (ECLIPJ2000 of SPICE), about the center of the planet",
            "time": "days from J2000 (2000-01-01 12:00 TDB, JD 2451545.0), in TDB",
            "positions": "km",
            "sampled": "positions at start + i * step, read through 8 samples, in the turning frame of an inner moon or in the ecliptic",
            "span": [f"{fetch.START:%Y-%m-%d}", f"{fetch.STOP:%Y-%m-%d}"],
            "bodies": bodies,
        },
    )
    for name, y in stored.items():
        writer.add_array(f"{name}/positions", np.ascontiguousarray(y), "float32")
    pending = path.with_suffix(".tmp")
    writer.write(pending)
    pending.replace(path)
    print(f"{len(bodies)} sets of positions in {path} ({path.stat().st_size / 1e6:.1f} MB)", flush=True)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description="Writes inner-moons.tyd and small-moons.tyd from the SPICE kernels of moon-kernels.json and from JPL Horizons, "
        "for the Solar system ephemeris example."
    )
    parser.add_argument("--kernels", type=Path, default=HERE / "data" / "kernels", help="the folder that keeps the SPICE kernels")
    parser.add_argument("--cache", type=Path, default=HERE / "data" / "horizons", help="the folder that keeps the answers of Horizons")
    parser.add_argument("--only", choices=("inner", "small"), help="write only one of the two files")
    parser.add_argument("--out", type=Path, default=HERE, help="the folder of the files to write")
    args = parser.parse_args(argv)
    listed = json.loads(KERNELS.read_text(encoding="utf-8"))
    horizons = fetch.Horizons(args.cache)
    try:
        if args.only != "small":
            write(args.out / "inner-moons.tyd", *inner_moons(args.kernels, listed, horizons))
        if args.only != "inner":
            write(args.out / "small-moons.tyd", *small_moons(args.kernels, listed, horizons))
    except (fetch.HorizonsError, fetch.KernelError, fetch.SamplingError) as error:
        print(f"error: {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
