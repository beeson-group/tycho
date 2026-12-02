# Invariant manifolds

Invariant manifolds of Earth-Moon periodic orbits of the circular restricted three-body problem, as one TyCHO page, in 3D.

[`build.py`](build.py) reads `manifolds-input.tyd`, which holds an L1 halo, the L1 and the L2 Lyapunov orbits, and the four legs of the invariant manifold of each orbit, i.e. the stable and the unstable manifold on each side of the orbit, with 40 arcs a leg over 8 TU. It writes `manifolds.tys`, `manifolds.tyd`, and `manifolds.html` next to `build.py`, and it imports only NumPy, pytycho, and the standard library. TyCHO does not hold any of the dynamics, and every number comes from the input file.

## Input

`manifolds-input.tyd` is not in the repository. It is attached to the GitHub Release of each version after 0.2.0 and is downloaded next to `build.py`:

```sh
gh release download vX.Y.Z --repo beeson-group/tycho --pattern manifolds-input.tyd --dir examples/manifolds
```

or from `https://github.com/beeson-group/tycho/releases/download/vX.Y.Z/manifolds-input.tyd`, with the version of the checkout in place of X.Y.Z. The trajectories in it were computed with PyDyLAN, whose build is recorded under `provenance` in the meta of the file. The file is a TyCHO data container. For each case, i.e. `halo-L1`, `lyapunov-L1`, and `lyapunov-L2`, it holds the trajectory set `<case>-orbit` with one period of the orbit, and the trajectory sets `<case>-<stability>-<side>` with the arcs of the four legs. Each trajectory set holds the array `offsets` and the float64 arrays `positions` and `channels/time`, plus `parameters/period`, `parameters/jacobi`, and `parameters/closure_error` for an orbit and `parameters/departure` and `parameters/span` for a leg. Its meta holds the label, the mass ratio, the period, and the Jacobi constant of every case, the manifold time, and the number of arcs a leg.

## Time

The clock runs in epoch mode on one absolute time, so that every arc is drawn where it is at the same instant. The time of a manifold sample is the time along the orbit at which the arc meets it, the parameter `departure` of the input, plus PyDyLAN's time along the arc, which is negative along a stable leg. A stable arc is stored in reverse, from its far end toward the orbit, so that time increases along every trajectory. The arcs grow from minus the manifold time to the longest period plus the manifold time, over 20 of the 24 seconds of a loop, and the clock runs on for 4 seconds more, which hold the manifolds whole. An arc is hidden before its first sample, grows up to the moving point, and stays whole after its last sample (rule `before-after`). The orbit is the reference trajectory of the panels. Its one converged period is repeated with the time raised by whole periods until it covers the clock range, as the revolutions of rule `revolutions` do for a fraction clock, since an epoch clock does not have revolutions. The orbit is drawn as a trail one period long, which is the whole loop in the rotating frame and the last period of the inertial path in the inertial frame.

## Frames

The barycentric inertial frame turns about z by the time channel in TU, which is the inertial angle by the definition of TU. The Earth and the Moon are bodies at `-mu` and `1 - mu` in the rotating frame, respectively.

## Look

The stable legs are blue and the unstable legs vermilion, the selected arc of the slider is drawn brighter, and the two manifolds can be toggled. Each arc is drawn only between its first and its last sample at least CLEARANCE from its orbit, since closer in the arcs of a leg are drawn over the orbit as one bright band. The halo is nearly flat in z, hence the 3d camera stretches z by a factor of STRETCH_Z, and it turns by AUTO_ROTATE degrees about z over each loop.

With `--slide dark` or `--slide light`, the script instead writes `manifolds-slide-<mode>.html` and its two files, the page from which the video of the halo for a slide of the talk template is exported. It holds the halo alone, with the inertial panel above the rotating panel for a portrait figure box of 600 by 800 px. It is drawn in the colors of the deck for the mode, with a label on each panel, without the caption, and without a highlight. The video is exported from it with `web/scripts/video.mjs`:

```sh
node web/scripts/video.mjs examples/manifolds/manifolds-slide-dark.html clip-dark.mp4 --size 1200x1600 --dpr 2 --fps 60
```

With `--arcs N`, only the first N arcs of every leg are kept, for a quick run.
