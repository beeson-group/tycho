"""A board on the Earth-Moon rotating frame, as one TyCHO page.

The page shows the plane of the rotating frame of the Earth-Moon circular restricted three-body problem, in nondimensional
units. The primary (the Earth) is at ``(-mu, 0)`` and the secondary (the Moon) is at ``(1 - mu, 0)``, where ``mu`` is the mass
ratio, and the five libration points are marked. The page is written with ``board="plane"``, hence a pencil button is shown in
the header of the panel. While the pencil is pressed, a drag on the panel draws a sketch, e.g. the shape of an orbit or of a
transfer. The script writes ``board.tys``, ``board.tyd``, and ``board.html`` next to itself, or into the folder given by
``--out``. It does not read an input file, and it imports only NumPy, pytycho, and the standard library.

Each sketch is sent to the page as the event ``tycho-sketch``, and a program in a host page can read the sketches from
``viewer.sketches``. Both are described under "The board" in ``docs/api/javascript.md``, as is what a reload of the page does
with the sketches.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np

import pytycho as ty

HERE = Path(__file__).resolve().parent

MU = 0.01215058560962404
"""The mass ratio of the Earth-Moon system, i.e. the mass of the Moon over the mass of both bodies, as given by the JPL
Three-Body Periodic Orbits API."""

PANEL = "plane"
"""The id of the declared panel with the board."""

WINDOW = [[-1.35, -1.15], [1.5, 1.15]]
"""Two opposite corners of the part of the plane that the panel shows at first, in nondimensional units."""

EARTH = "#56b4e9"
MOON = "#b8b6ae"
POINTS = "#e69f00"


def libration_points(mu: float) -> np.ndarray:
    """The five libration points L1 to L5 of the circular restricted three-body problem of mass ratio ``mu``, as an array of
    shape (5, 2) in the rotating frame, in nondimensional units.

    The three collinear points are the roots on the x axis of the derivative of the effective potential along x. They are found
    by Newton iteration from the start values of the Hill approximation. The two triangular points are at the tips of the
    equilateral triangles over the primary and the secondary.
    """

    def collinear(x: float) -> float:
        for _ in range(50):
            r1, r2 = x + mu, x - 1 + mu
            slope = x - (1 - mu) * r1 / abs(r1) ** 3 - mu * r2 / abs(r2) ** 3
            step = slope / (1 + 2 * (1 - mu) / abs(r1) ** 3 + 2 * mu / abs(r2) ** 3)
            x -= step
            if abs(step) < 1e-15:
                break
        return x

    hill = (mu / 3) ** (1 / 3)
    return np.array(
        [
            [collinear(1 - mu - hill), 0.0],
            [collinear(1 - mu + hill), 0.0],
            [collinear(-1 - 5 * mu / 12), 0.0],
            [0.5 - mu, np.sqrt(3) / 2],
            [0.5 - mu, -np.sqrt(3) / 2],
        ]
    )


def build_scene() -> ty.Scene:
    """The scene of the page, which is one 2d panel of the rotating frame with the two bodies and the five libration points."""
    scene = ty.Scene(title="Board on the Earth-Moon rotating frame")
    rotating = scene.frame("rotating", label="Earth-Moon rotating", axes=("x", "y"), unit="DU")
    earth = scene.body("earth", frame=rotating, position=[-MU, 0.0, 0.0], color=EARTH)
    moon = scene.body("moon", frame=rotating, position=[1 - MU, 0.0, 0.0], color=MOON)

    # the page is a still picture. a scene needs a clock over a channel, hence the clock has one frame index over the channel `time`
    still = {"time": [0.0, 1.0]}
    scene.clock("epoch", channels=["time"], range=[0.0, 1.0], frame_count=1)
    points = libration_points(MU)
    libration = scene.trajectory_set("libration-points", frame=rotating, label="libration points")
    for point in points:
        libration.add([point, point], channels=still)
    # the camera is fitted to the diagonal of WINDOW, which is not drawn, so that the outer points are clear of the edges of the panel
    window = scene.trajectory_set("window", frame=rotating)
    window.add(WINDOW, channels=still)

    # each name is written beside its point, clear of the axes, the bodies, and the other points. the names of L4 and L5 are
    # written toward the x axis, since the header and the tick numbers cover the upper and the lower edge of a wide panel
    places = [
        ((-7, -7), "end", "bottom"),
        ((7, -7), "start", "bottom"),
        ((0, -9), "center", "bottom"),
        ((0, 9), "center", "top"),
        ((0, -9), "center", "bottom"),
    ]
    names = [
        ty.label(["L", ty.sub(str(k + 1))], ty.at_point(*points[k]), offset=offset, align=align, baseline=baseline, size=13, color=POINTS)
        for k, (offset, align, baseline) in enumerate(places)
    ]
    names.append(ty.label("Earth", ty.at_point(-MU, 0.0), offset=(-10, 10), align="end", baseline="top", size=13))
    names.append(ty.label("Moon", ty.at_point(1 - MU, 0.0), offset=(6, 8), align="start", baseline="top", size=13))
    scene.panel(
        PANEL,
        frame=rotating,
        reference=ty.reference(ty.by_id(window.id), 0),
        layers=[
            ty.grid(),
            ty.axes(),
            ty.trajectories(ty.by_id(window.id), line=False),
            ty.points(ty.by_id(libration.id), marker=ty.marker("plus", size=9, color=POINTS)),
            ty.body(earth, size=14.0),
            ty.body(moon, size=7.0),
            *names,
        ],
        camera={"kind": "2d", "plane": "xy", "aspect": "equal"},
        label="Earth-Moon rotating",
    )
    scene.show("p1", panel=PANEL)
    return scene


def build(out_dir: Path, *, runtime: str | None = None) -> Path:
    """Writes ``board.tys``, ``board.tyd``, and ``board.html`` into ``out_dir`` and returns the path of the page."""
    scene = build_scene()
    out_dir.mkdir(parents=True, exist_ok=True)
    scene.write(out_dir / "board.tys", out_dir / "board.tyd")
    html_path = out_dir / "board.html"
    scene.write_html(html_path, board=PANEL, runtime=runtime)
    print(f"wrote {html_path.name}: {html_path.stat().st_size / 1e6:.2f} MB")
    return html_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").splitlines()[0])
    parser.add_argument("--out", type=Path, default=HERE, help="the folder the three files are written into, by default this folder")
    args = parser.parse_args(argv)
    build(args.out)
    return 0


if __name__ == "__main__":
    sys.exit(main())
