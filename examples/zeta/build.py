"""The map ``s -> zeta(s)`` of the Riemann zeta function, as one TyCHO page.

The page shows the plane of ``s = sigma + j omega`` morph into its image under the zeta function, which is summed from a finite number
of terms. The grid lines of constant ``sigma`` and ``omega``, the critical strip, and the half plane in which the Dirichlet series
converges are deformed together, and the camera zooms from the plane to the image. The script writes ``zeta.tys``, ``zeta.tyd``, and
``zeta.html`` next to itself, or into the folder given by ``--out``. The page is the viewer inside ``page.html``, which holds the label
of the truncation order with its explanation. The script does not read an input file, and it imports only NumPy, pytycho, and the
standard library.
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

import numpy as np

import pytycho as ty

HERE = Path(__file__).resolve().parent

TERMS = 40
LIMIT = 16.0
EDGE = (-3.5, 4.5)
GAP = 0.5
FINE = 0.032
COARSE = 0.1

VIOLET = "#b06ef3"
ORANGE = "#f0a050"
BLUE = "#5b9bd5"
CYAN = "#38d0e8"
GRAY = "#8a8880"

SIGMA_LINES = ((-2.0, BLUE), (-1.0, BLUE), (0.0, BLUE), (2.0, ORANGE), (3.0, ORANGE))
OMEGA_LINES = (-16.0, -12.0, -8.0, -4.0, -2.0, 2.0, 4.0, 8.0, 12.0, 16.0)
MORPH = (3.5, 6.5)
STEPS = (
    ("plane", 0.0, "\u03c3 + j\u03c9 plane"),
    ("morph", MORPH[0], "Morph under \u03b6"),
    ("image", MORPH[1], "Image under \u03b6"),
)
SECONDS = 14.0
# the first window holds |omega| up to 16.8 at the aspect 1.9 of the panels of a 1440 by 900 page, and the last window holds the image
PLANE_WIDTH = 64.0
IMAGE_WIDTH = 13.0


def _samples(lo: float, hi: float, step: float) -> int:
    """The number of samples of a line from ``lo`` to ``hi`` whose consecutive samples are about ``step`` apart."""
    return round((hi - lo) / step) + 1


def _grid_items() -> list[dict]:
    """The lines and regions that the morph deforms, revealed one after the other while the plane is drawn."""

    def reveal(at: float, span: float = 1.4):
        return ty.keyframes((at, 0.0), (at + span, 1.0, "smooth"))

    items: list[dict] = []
    for lo, hi, color, opacity in ((0.0, 1.0, VIOLET, 0.10), (1.0, EDGE[1], ORANGE, 0.08)):
        for v in ((GAP, LIMIT), (-LIMIT, -GAP)):
            items.append(ty.morph_region([lo, hi], list(v), samples=(6, 96), color=color, opacity=opacity, reveal=reveal(0.2, 2.0)))
    for i, (sigma, color) in enumerate(SIGMA_LINES):
        step = FINE if sigma <= 1.0 else COARSE
        items.append(
            ty.morph_line(
                (sigma, -LIMIT), (sigma, LIMIT), samples=_samples(-LIMIT, LIMIT, step), color=color, width=1.5, reveal=reveal(0.2 + 0.2 * i)
            )
        )
    for v in ((GAP, LIMIT), (-LIMIT, -GAP)):
        items.append(ty.morph_line((1.0, v[0]), (1.0, v[1]), samples=_samples(*v, FINE), color=ORANGE, width=1.5, reveal=reveal(1.4)))
    items.append(
        ty.morph_line((0.5, -LIMIT), (0.5, LIMIT), samples=_samples(-LIMIT, LIMIT, FINE), color=CYAN, width=3.0, reveal=reveal(1.6))
    )
    for i, omega in enumerate(OMEGA_LINES):
        items.append(
            ty.morph_line(
                (EDGE[0], omega),
                (EDGE[1], omega),
                samples=_samples(*EDGE, 0.05),
                color=GRAY,
                width=1.2,
                opacity=0.75,
                reveal=reveal(1.6 + 0.05 * i, 1.2),
            )
        )
    return items


def build_scene() -> ty.Scene:
    """Constructs the scene of the page."""
    scene = ty.Scene(theme={"background": "#050505", "foreground": "#f2f2ef", "grid": "#232320"})
    frame = scene.frame("s", label="Complex plane", axes=("Re", "Im", "z"))
    origin = scene.trajectory_set("origin", frame=frame)
    origin.add(np.zeros((2, 3)), channels={"t": np.array([0.0, 1.0])})
    origin.describe("t")
    scene.clock("epoch", channels=["t"], labels=["t"], range=[0.0, 1.0], frame_count=int(SECONDS * 30), seconds=SECONDS, end="stop")
    for step_id, at, label in STEPS:
        scene.step(step_id, at, label=label)

    alpha = ty.keyframes((0.0, 0.0), (MORPH[0], 0.0), (MORPH[1], 1.0, "smooth"))
    camera = {
        "kind": "2d",
        "keyframes": [
            ty.camera_keyframe(0.0, center=[0.5, 0.0], width=PLANE_WIDTH),
            ty.camera_keyframe(MORPH[0], center=[0.5, 0.0], width=PLANE_WIDTH),
            ty.camera_keyframe(MORPH[1], center=[0.0, 0.0], width=IMAGE_WIDTH),
        ],
    }
    scene.panel(
        "zeta",
        label="\u03b6",
        frame=frame,
        reference=ty.reference(ty.by_id("origin"), 0),
        camera=camera,
        # the keyframes of the camera tell the story, and the axes are the real and the imaginary part of s, not x, y, and z
        camera_switch=False,
        layers=[ty.axes(), ty.morph(map="zeta", terms=TERMS, alpha=alpha, items=_grid_items())],
    )
    scene.show("zeta")
    scene.action_control("Replay", "plane", "image")
    scene.playback()
    return scene


def build(out_dir: Path, *, write_page: bool = True, runtime: str | None = None) -> Path:
    """Writes the scene files into ``out_dir``, and the page unless ``write_page`` is false, and returns the path of the page."""
    out_dir.mkdir(parents=True, exist_ok=True)
    scene = build_scene()
    scene.write(out_dir / "zeta.tys", out_dir / "zeta.tyd")
    html_path = out_dir / "zeta.html"
    if write_page:
        viewer = ty.build_embed(scene.to_document(), scene.to_container(), theme="dark")
        page = (HERE / "page.html").read_text(encoding="utf-8")
        script = runtime if runtime is not None else ty.html.runtime_js()
        html_path.write_text(
            page.replace("{{TERMS}}", str(TERMS)).replace("{{VIEWER}}", viewer).replace("{{RUNTIME}}", script), encoding="utf-8"
        )
        print(f"wrote {html_path} ({html_path.stat().st_size / 1e6:.2f} MB)")
    return html_path


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=(__doc__ or "").split("\n\n")[0])
    parser.add_argument("--out", type=Path, default=HERE, help="directory for zeta.tys, zeta.tyd, and zeta.html")
    parser.add_argument("--no-page", action="store_true", help="write the scene and the container without the page")
    args = parser.parse_args(argv)
    build(args.out, write_page=not args.no_page)
    return 0


if __name__ == "__main__":
    sys.exit(main())
