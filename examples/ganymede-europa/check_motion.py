import argparse
import json
import subprocess
from pathlib import Path

import numpy as np

PER_SECOND = 60
MOST_JUMP = 1.6
MOST_NAME = 2.0
NEIGHBORS = 8
SIZE = (320, 180)


def pictures(video):
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-i", video, "-vf", f"scale={SIZE[0]}:{SIZE[1]}:flags=area", "-f", "rawvideo", "-pix_fmt", "gray", "-"],
        capture_output=True,
        check=True,
    ).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, SIZE[1], SIZE[0]).astype(np.int16)


def around(values, reach=NEIGHBORS):
    padded = np.pad(values, reach, mode="edge")
    windows = np.lib.stride_tricks.sliding_window_view(padded, 2 * reach + 1)
    return np.median(np.delete(windows, reach, axis=1), axis=1)


def jumps(video):
    seen = pictures(video)[:, : -SIZE[1] // 12]
    change = np.abs(np.diff(seen, axis=0)).mean(axis=(1, 2))
    return change / (around(change) + 0.15)


def names(rows):
    out = {}
    for word in {word for row in rows for word in row["names"]}:
        place = np.array([row["names"].get(word, [np.nan, np.nan]) for row in rows], dtype=float)
        step = np.diff(place, axis=0)
        out[word] = np.linalg.norm(np.diff(step, axis=0), axis=1)
    return out


def check(video):
    rows = json.loads(Path(video).with_suffix(".json").read_text())
    if not any(row["names"] for row in rows):
        raise ValueError(f"no name was recorded with {video}")
    ratio = jumps(video)
    found = [f"the picture jumps at {k / PER_SECOND:.2f} s, by {ratio[k]:.2f}" for k in np.flatnonzero(ratio > MOST_JUMP)]
    for word, bend in names(rows).items():
        found += [f"{word} jumps at {k / PER_SECOND:.2f} s, by {bend[k]:.1f} px" for k in np.flatnonzero(bend > MOST_NAME)]
    print(f"{video}: {len(rows)} pictures, largest change against its neighbors {ratio.max():.2f} at {ratio.argmax() / PER_SECOND:.2f} s")
    for word, bend in names(rows).items():
        if np.isfinite(bend).any():
            print(f"  {word}: change of the step at most {np.nanmax(bend):.2f} px at {np.nanargmax(bend) / PER_SECOND:.2f} s")
    print("\n".join(found[:40]) or "  no jump")
    return not found


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Compare each picture of a recorded film with the pictures around it.")
    parser.add_argument("videos", nargs="+")
    results = [check(video) for video in parser.parse_args().videos]
    raise SystemExit(0 if all(results) else 1)
