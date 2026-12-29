from __future__ import annotations

import argparse
import hashlib
import sys
import time
from pathlib import Path

import numpy as np

import pytycho as ty

HERE = Path(__file__).resolve().parent
INPUT_SHA256: str | None = "70fd39da1c62ee08102020fd61f6a6801c7f7a3dd930e3585aca4d1b5fbc441a"
FAMILIES = [("7", 0.012155), ("8", 0.5), ("11", 0.5)]
FRAMES = {
    "rotating-pulsating": (("x", "y", "z"), "viridis"),
    "rotating": (("x̃", "ỹ", "z̃"), "blues"),
    "barycentric-inertial": (("ξ", "η", "ζ"), "plasma"),
    "inertial-m1": (("ξ₁", "η₁", "ζ₁"), "reds"),
    "inertial-m2": (("ξ₂", "η₂", "ζ₂"), "cividis"),
}
PANELS = {
    "pulsating": ("rotating-pulsating", "rotating-pulsating"),
    "inertial": ("barycentric-inertial", "barycentric inertial"),
    "rotating": ("rotating", "rotating"),
    "inertial-m1": ("inertial-m1", "inertial, centered on $m_1$"),
    "inertial-m2": ("inertial-m2", "inertial, centered on $m_2$"),
}
BRANCHES = [("periapsis", 0.0), ("apoapsis", float(np.pi))]
PHONE_COLORBARS = (
    "@media (max-width: 720px), (pointer: coarse) and (orientation: landscape) and (max-height: 500px) {\n"
    "  tycho-viewer::part(colorbars) { display: none; }\n"
    "  tycho-viewer::part(colorbars-inertial-m2) { display: flex; }\n"
    "}\n"
)
CHANNELS = ("true_anomaly", "rho", "time")
PARAMETERS = ("eccentricity", "period", "closure_error")
TITLE = "Broucke families in the elliptic restricted three-body problem"
SAMPLES = 480
FRAME_COUNT = 480


def declare_frames(scene: ty.Scene, titled: bool = True):
    def axes(frame: str):
        return FRAMES[frame][0] if titled else ("", "", "")

    pulsating = scene.frame("rotating-pulsating", label="rotating-pulsating", axes=axes("rotating-pulsating"), unit="DU")
    rotating = scene.frame("rotating", label="rotating", axes=axes("rotating"), unit="DU", parent=pulsating, scale=ty.channel("rho"))
    inertial = scene.frame(
        "barycentric-inertial",
        label="barycentric inertial",
        axes=axes("barycentric-inertial"),
        unit="DU",
        parent=rotating,
        rotation=ty.rotation("z", ty.channel("true_anomaly")),
    )
    m1 = scene.body("m1", frame=pulsating, position=[-ty.attr("mu"), 0.0, 0.0], label="$m_1$", color="#e69f00")
    m2 = scene.body("m2", frame=pulsating, position=[1 - ty.attr("mu"), 0.0, 0.0], label="$m_2$", color="#56b4e9")
    scene.frame("inertial-m1", label="inertial, centered on $m_1$", axes=axes("inertial-m1"), unit="DU", parent=inertial, origin=m1)
    scene.frame("inertial-m2", label="inertial, centered on $m_2$", axes=axes("inertial-m2"), unit="DU", parent=inertial, origin=m2)
    return pulsating, m1, m2


def declare_set(scene: ty.Scene, pulsating, family: str, branch: str, mu: float) -> ty.TrajectorySet:
    return scene.trajectory_set(
        f"family-{family}-{branch}",
        frame=pulsating,
        tags={"family": family, "branch": branch},
        attrs={"mu": mu},
        periodic=True,
        label=f"Broucke family {family}, {branch} branch",
    )


def subset(n_members: int, members_per_family: int | None) -> list[int]:
    members = list(range(n_members))
    if members_per_family is not None and n_members > 3 * members_per_family:
        n, mid = members_per_family, n_members // 2 - members_per_family // 2
        members = members[:n] + members[mid : mid + n] + members[-n:]
    return members


def read_input(path: Path) -> ty.Container:
    if not path.is_file():
        raise SystemExit(
            f"{path} does not exist. Download it with\n"
            "gh release download --repo beeson-group/tycho --pattern broucke-input.tyd --dir examples/broucke"
        )
    data = path.read_bytes()
    if INPUT_SHA256 is not None and (digest := hashlib.sha256(data).hexdigest()) != INPUT_SHA256:
        raise SystemExit(f"{path} has SHA-256 {digest}, not the {INPUT_SHA256} of the released input")
    return ty.Container(data)


def build(
    input_path: Path, out_dir: Path, members_per_family: int | None, write_page: bool, preview: bool = False, runtime: str | None = None
) -> Path:
    source = read_input(input_path)
    meta = source.meta.get("sets", {})
    scene = ty.Scene(title=None if preview else TITLE)
    pulsating, m1, m2 = declare_frames(scene, titled=not preview)
    frames = list(FRAMES)

    t0 = time.time()
    for family, mu in FAMILIES:
        for branch, _ in BRANCHES:
            ts = declare_set(scene, pulsating, family, branch, mu)
            if ts.id not in meta or meta[ts.id].get("mu") != mu:
                raise SystemExit(f"{input_path} does not have a trajectory set {ts.id!r} at mass ratio {mu}")
            offsets = source.array(f"{ts.id}/offsets")
            positions = source.array(f"{ts.id}/positions")
            channels = {n: source.array(f"{ts.id}/channels/{n}") for n in CHANNELS}
            parameters = {n: source.array(f"{ts.id}/parameters/{n}") for n in PARAMETERS}
            members = subset(len(offsets) - 1, members_per_family)
            for i in members:
                rows = slice(int(offsets[i]), int(offsets[i + 1]))
                ts.add(
                    positions[rows],
                    channels={n: v[rows] for n, v in channels.items()},
                    parameters={n: float(v[i]) for n, v in parameters.items()},
                )
            ts.describe("true_anomaly", unit="rad")
            ts.describe("time", unit="TU")
            ts.describe("eccentricity", label="eccentricity")
            ts.describe("period", label="period", unit="rad")
            ts.describe("closure_error", label="closure error", unit="DU")
            kept = ts.thin(SAMPLES, frames=frames)
            print(
                f"family {family:>2} {branch:9}: {len(members):4d} members read and thinned to at most "
                f"{max(map(len, kept))} samples, {time.time() - t0:5.0f} s",
                flush=True,
            )

    family = scene.choice("family", ["7", "8", "11"], default="11", labels=["family 7", "family 8", "family 11"])
    branch = scene.choice("branch", ["periapsis", "apoapsis"], default="periapsis")
    e = scene.parameter("e", parameter="eccentricity", default=0.25)
    members_of = ty.by_tags(family=family, branch=branch)
    scene.clock(
        "fraction",
        channels=["time", "true_anomaly", "@index"],
        labels=["time", "true anomaly", "sample"],
        frame_count=FRAME_COUNT,
        revolutions=1,
    )
    for panel, (frame, label) in PANELS.items():
        by_frame = {"parameter": "eccentricity", "colormap": FRAMES[frame][1]}
        scene.panel(
            panel,
            label=label,
            frame=frame,
            reference=ty.reference(members_of, e),
            camera={"kind": "2d", "plane": "xy"},
            camera_switch=preview,
            layers=[
                ty.trajectories(members_of, ty.evenly_spaced(40), color=by_frame, opacity=0.4),
                ty.trajectories(
                    members_of,
                    "all",
                    color=by_frame,
                    opacity=0.05,
                    highlight={"input": e, "width": 2.5, "opacity": 1.0, "kernel": {"width": 0.05, "opacity": 0.55}},
                ),
                ty.trajectories(members_of, e, trail=0.3, taper=(0, 0), color=by_frame, width=22.0, opacity=0.3),
                ty.trajectories(members_of, e, trail=0.3, taper=(0, 0), color=by_frame, width=6.0),
                ty.trajectories(members_of, e, trail=0.3, head={"color": "#f0e442", "size": 9}, color="#ffffff", width=2.0),
                ty.body(m1, trail=1.0, size=6.0),
                ty.body(m2, trail=1.0, size=4.0),
                ty.axes(),
                ty.grid(),
            ],
        )
    scene.layout(
        ty.split(
            "row",
            0.6,
            ty.split("col", 0.66, ty.split("row", 0.5, "pulsating", "inertial"), "rotating"),
            ty.split("col", 0.5, "inertial-m1", "inertial-m2"),
        )
    )
    if not preview:
        scene.tabs(family, label="family")
        scene.tabs(branch, label="branch")
        scene.slider(e, label="eccentricity", domain=members_of)
        scene.playback()
        scene.readout(
            "caption",
            "e = ",
            {"parameter": "eccentricity", "digits": 4},
            ", period ",
            {"parameter": "period", "digits": 5},
            " rad, closure error ",
            {"parameter": "closure_error", "digits": 2},
            " DU, mu = ",
            {"attr": "mu", "digits": 6},
        )

    name = "broucke-preview" if preview else "broucke"
    out_dir.mkdir(parents=True, exist_ok=True)
    scene.write(out_dir / f"{name}.tys", out_dir / f"{name}.tyd")
    print(f"wrote {out_dir / f'{name}.tyd'} ({(out_dir / f'{name}.tyd').stat().st_size / 1e6:.1f} MB) in {time.time() - t0:.0f} s")
    page = out_dir / f"{name}.html"
    if write_page:
        sizes = scene.write_html(
            page,
            title=TITLE,
            kiosk="panels gradients" if preview else False,
            kiosk_phone="gradients" if preview else False,
            runtime=runtime,
        )
        if preview:
            page.write_text(page.read_text(encoding="utf-8").replace("</style>", PHONE_COLORBARS + "</style>", 1), encoding="utf-8")
        print(f"wrote {page} ({sizes['page'] / 1e6:.1f} MB)")
    return page


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--input", type=Path, default=HERE / "broucke-input.tyd", help="the input container from the GitHub Release")
    parser.add_argument("--out", type=Path, default=HERE, help="the directory to write broucke.tys, broucke.tyd, and broucke.html into")
    parser.add_argument("--members", type=int, default=None, help="keep 3N members per family for a quick run")
    parser.add_argument("--no-page", action="store_true", help="write the two files without the HTML page")
    parser.add_argument("--preview", action="store_true", help="write the variant for the preview on a website, broucke-preview.html")
    args = parser.parse_args(argv)
    build(args.input, args.out, args.members, not args.no_page, args.preview)


if __name__ == "__main__":
    sys.exit(main())
