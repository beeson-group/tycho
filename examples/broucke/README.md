# Broucke's families

Families 7, 8 and 11 of the planar elliptic restricted three-body problem from Broucke 1969, as one TyCHO page.

The families and the five frames are those of Broucke's JPL Technical Report 32-1360, "Periodic orbits in the elliptic restricted three-body problem". [`build.py`](build.py) reads `broucke-input.tyd`, which holds one period of every member of the six family branches, and declares the five frames as a frame tree. It thins every orbit to at most 480 stored samples and writes `broucke.tys`, `broucke.tyd`, and `broucke.html` next to `build.py`. It imports only NumPy, pytycho, and the standard library. TyCHO does not hold any of the dynamics, and every number comes from the input file.

## Input

`broucke-input.tyd` is not in the repository. It is attached to the GitHub Release of each version and is downloaded next to `build.py`:

```sh
gh release download v0.3.1 --repo beeson-group/tycho --pattern broucke-input.tyd --dir examples/broucke
```

or from `https://github.com/beeson-group/tycho/releases/download/v0.3.1/broucke-input.tyd`, with the version of the checkout in place of 0.3.1. The trajectories in it were computed with PyDyLAN and thinned to at most 1920 samples a member in the same five frames. The file is a TyCHO data container. For each trajectory set `family-<family>-<branch>`, it holds the array `offsets` (uint32) and the float64 arrays `positions`, `channels/true_anomaly`, `channels/rho`, `channels/time`, `parameters/eccentricity`, `parameters/period`, and `parameters/closure_error`. Its meta holds the mass ratio, the tags, and the member count of every set, and the provenance.

## Frames

The orbits are stored in the rotating-pulsating frame. The rotating frame is the rotating-pulsating frame scaled by the pulsation scale `rho`, i.e. the distance between the primary and the secondary. The barycentric inertial frame is the rotating frame rotated by the true anomaly, and the two remaining frames are inertial, one centered on the primary and one on the secondary. The mass ratio `mu` differs per family (0.012155 for family 7 and 0.5 for families 8 and 11) and is therefore a set attribute. The primary and the secondary are bodies at `-mu` and `1 - mu` in the rotating-pulsating frame, respectively.

## Clock channels

The page opens on the elapsed nondimensional time, and the true anomaly, the independent variable of the elliptic problem, is offered as well, so that playback can be uniform in either. The stored sample index is the third clock channel.

## Look

Each frame is a declared panel with a separate colormap over the eccentricity, as in Broucke's figures, and Add panel offers the five frames. A sparse subset of about 40 members is drawn under the whole family, which is faint except near the selected member, where a kernel in eccentricity raises the opacity of its neighbors. The trail of the selected member is a glow and a comet in the member's colormap color, under a white line with a yellow head.

With `--members N`, only the first, middle, and last N members of every family branch are kept, for a quick run.
