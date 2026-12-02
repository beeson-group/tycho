# Gallery

Each page but the catalog and the zeta function is the unchanged output of {meth}`Scene.write_html <pytycho.Scene.write_html>`.
The pages are built for each release, attached to its [GitHub Release](https://github.com/beeson-group/tycho/releases), and copied into this site.

::::{grid} 1
:gutter: 4

:::{grid-item-card} Broucke families of the elliptic problem, in five frames

The page shows Broucke's (1969) families 7, 8 and 11 of the planar elliptic restricted three-body problem, on their periapsis and apoapsis branches.
A family is a set of periodic orbits that changes continuously from one member to the next.
Each of the 1877 members of the three families was propagated for one period with PyDyLAN.

The five frames of Broucke's figures form one frame tree, in which every frame but the root is defined against its parent by a scale, a rotation, or a shift of its origin.

- The orbits are stored in the rotating-pulsating frame, which is the root.
- The rotating frame is the rotating-pulsating frame scaled by the distance between the primary and the secondary, which changes along their elliptic orbit.
- The barycentric inertial frame is the rotating frame rotated by the true anomaly, which is the angle along the elliptic orbit of the primary and the secondary, measured from periapsis.
- The last two frames are inertial frames centered on the primary and on the secondary.

The page opens with all five frames on screen, on the periapsis branch of family 11 at an eccentricity of 0.25.
Below the frames, a parameter panel plots the closure error of the members of the branch against their eccentricity.
The eccentricity here belongs to the orbit of the primary and the secondary, and it differs from member to member.
The page has the following controls.

- Tabs pick the family and the branch.
- The frame handle in the header of each panel picks the frame of the panel.
- The slider, the colorbar, or a click in the parameter panel picks the member by its eccentricity.
- The menus of the parameter panel pick the parameter of each of its axes, among the eccentricity, the period, and the closure error.
- The clock runs on the true anomaly, the elapsed time, or the sample index, and the clock tabs switch between them.

Each frame has a separate colormap (a color scale) over the eccentricity, as in Broucke's figures, and its axes carry tick numbers and titles in DU, the distance unit.
In the rotating-pulsating frame DU is the current distance between the primary and the secondary, and in the other four frames it is the semi-major axis of their relative orbit.
About 40 members spread over the family stand out from the faint rest.
A kernel in eccentricity raises the opacity of the neighbors of the member shown, i.e. a member is drawn more opaque the closer its eccentricity lies to the eccentricity of the member shown.
The trail of the member shown is a glow in the color of this member, under a white line with a yellow head.
Every member is thinned to at most 480 samples by keeping a subset of its stored samples, and the page carries a time channel for every sample.

```{only} broucke_page and broucke_poster
<a href="examples/broucke.html"><img class="tycho-poster" src="examples/broucke.png" alt="A still of the Broucke page"></a>
```

```{only} broucke_page
[Open the Broucke page](site:examples/broucke.html). The interactive page has a size of {{ broucke_size }}, about {{ broucke_transfer }} to download in compressed form. It is too large to load together with this page, hence it opens separately.
```

```{only} not broucke_page
The page is not part of this build of the documentation. It is attached to each [GitHub Release](https://github.com/beeson-group/tycho/releases), and you can also build it from its input file as the [quickstart](quickstart.md#the-example) describes.
```
```{card-footer}
[`examples/broucke/build.py`](https://github.com/beeson-group/tycho/blob/main/examples/broucke/build.py)
```
:::

:::{grid-item-card} Invariant manifolds of Earth–Moon periodic orbits, in 3D

The page shows an L1 halo orbit and the L1 and L2 Lyapunov orbits of the Earth–Moon circular restricted three-body problem, each with its stable and unstable manifolds.
Each leg of a manifold holds 40 arcs, propagated for 8 TU with PyDyLAN.

One declared panel is shown in the rotating and in the barycentric inertial frame, under a 3d camera.
The clock is in epoch mode, hence every arc is drawn where it is at the same instant.
The arcs grow over 20 seconds of a 24-second loop and are held whole for the last 4.
Each arc starts 0.02 DU (about 7700 km) from its orbit, since closer in the 40 arcs of a leg merge into one band.
The halo orbit is nearly flat, hence z is stretched by a factor of 5, as the title of the z axis shows.

- Tabs pick the orbit and the frame.
- Two toggles show the stable and the unstable manifolds.
- The slider picks the arc drawn brighter, by the time at which it leaves or reaches the orbit.

```{only} manifolds_page and manifolds_poster
<a href="examples/manifolds.html"><img class="tycho-poster" src="examples/manifolds.png" alt="A still of the manifolds page"></a>
```

```{only} manifolds_page
[Open the manifolds page](site:examples/manifolds.html), of {{ manifolds_size }} or {{ manifolds_transfer }} compressed.
```

```{only} not manifolds_page
The page is attached to each [GitHub Release](https://github.com/beeson-group/tycho/releases), and its [README](https://github.com/beeson-group/tycho/tree/main/examples/manifolds) describes how to build it.
```
```{card-footer}
[`examples/manifolds/build.py`](https://github.com/beeson-group/tycho/blob/main/examples/manifolds/build.py)
```
:::

:::{grid-item-card} Continuous-to-discrete complex domains, s to z

The page morphs the s-plane into the z-plane under `z = exp(s * T)` over a 32-second timeline, taking the stable, unstable, and marginal regions to the interior, exterior, and unit circle.
Two 3d panels then show the magnitude surfaces of the Laplace and of the impulse-invariant Z-transform, with slices of the Fourier transform, the DTFT, the Fourier series, and the DFT.

- Sliders set the sampling period `T` and the sample count `N`, and a button replays the morph.
- A select picks a pole-zero preset, and tabs pick a linear or a logarithmic magnitude.
- Toggles show the stability regions, the aliasing strips, the causal region of convergence, the Fourier slices, and the signal in time.
- Poles and zeros are moved, added, and removed in the picker, and the surfaces and the response follow.

```{only} s_to_z_page and s_to_z_poster
<a href="examples/s-to-z.html"><img class="tycho-poster" src="examples/s-to-z.png" alt="A still of the complex domains page"></a>
```

```{only} s_to_z_page
[Open the complex domains page](site:examples/s-to-z.html), of {{ s_to_z_size }} or {{ s_to_z_transfer }} compressed.
```

```{only} not s_to_z_page
The page is attached to each [GitHub Release](https://github.com/beeson-group/tycho/releases), and `examples/s-to-z/build.py` builds it without input files.
```
```{card-footer}
[`examples/s-to-z/build.py`](https://github.com/beeson-group/tycho/blob/main/examples/s-to-z/build.py)
```
:::

:::{grid-item-card} The Riemann zeta function, summed from a finite number of terms

This page shows the plane of `s = σ + jω` morph into its image under the Riemann zeta function over a 14-second timeline.
The grid lines of constant `σ` and constant `ω`, the critical strip `0 < σ < 1`, and the half plane `σ > 1`, in which the series of the zeta function converges, are deformed together, while the camera zooms from the plane to its image.
The image of the critical line `σ = 1/2`, drawn in cyan, passes the origin at each zero on the line, e.g. at `ω = 14.1347`.
The series diverges for `σ ≤ 1`, hence the page sums 40 terms of its alternating version with the weights of Borwein's algorithm, which is accurate for `σ ≥ 1/2` while `|ω|` stays below about 40.

The page is the viewer inside a short page of its own, which shows this truncation order beside an info icon that explains it.
The controls of the page are the following.

- The playback bar plays the timeline, and its step buttons go to the plane, the morph, and the image.
- The Replay button plays the morph again.

The image of each sample of the grid is computed once, when the page opens, hence a frame costs the same as for the map from the s-plane to the z-plane.

```{only} zeta_page and zeta_poster
<a href="examples/zeta.html"><img class="tycho-poster" src="examples/zeta.png" alt="A still of the Riemann zeta function page"></a>
```

```{only} zeta_page
[Open the Riemann zeta function page](site:examples/zeta.html).
The interactive page has a size of {{ zeta_size }}, about {{ zeta_transfer }} to download in compressed form, and it opens separately.
```

```{only} not zeta_page
The page is not part of this build of the documentation.
It is attached to each [GitHub Release](https://github.com/beeson-group/tycho/releases), and you can also build it directly from `examples/zeta/build.py` without extra input files.
```
```{card-footer}
[`examples/zeta/build.py`](https://github.com/beeson-group/tycho/blob/main/examples/zeta/build.py)
```
:::

:::{grid-item-card} JPL's Three-Body Periodic Orbit Catalog, continued with PyDyLAN

The page holds the periodic orbits of JPL's [Three-Body Periodic Orbit Catalog](https://ssd.jpl.nasa.gov/tools/periodic_orbits.html) in seven systems, from Sun–Earth to Saturn–Titan.
Each orbit is stored as its initial state, period, stability index, and source.
Families that end early in the catalog are continued with PyDyLAN.
Every branch is thinned to at most 1000 members, and mirror images such as the southern halo orbits are computed in the page.

The page is not written by {meth}`Scene.write_html <pytycho.Scene.write_html>`.
Its `build.py` writes the catalog, the runtime, and a module into one file.
The orbits shown are integrated in the page and handed to a `<tycho-viewer>` with `loadArrays`.

```{only} periodic_orbit_catalog_page and periodic_orbit_catalog_poster
<a href="examples/periodic-orbit-catalog.html"><img class="tycho-poster" src="examples/periodic-orbit-catalog.png" alt="A still of the periodic orbit catalog page"></a>
```

```{only} periodic_orbit_catalog_page
[Open the periodic orbit catalog page](site:examples/periodic-orbit-catalog.html), of {{ periodic_orbit_catalog_size }} or {{ periodic_orbit_catalog_transfer }} compressed.
```

```{only} not periodic_orbit_catalog_page
The page is attached to each [GitHub Release](https://github.com/beeson-group/tycho/releases), and its [README](https://github.com/beeson-group/tycho/tree/main/examples/periodic-orbit-catalog) describes how to build it.
```
```{card-footer}
[`examples/periodic-orbit-catalog/build.py`](https://github.com/beeson-group/tycho/blob/main/examples/periodic-orbit-catalog/build.py)
```
:::

:::{grid-item-card} A board on the Earth–Moon rotating frame

The page shows the plane of the rotating frame of the Earth–Moon circular restricted three-body problem in nondimensional units, with the primary, the secondary, and the five libration points.
Its panel is a [board](api/javascript.md#the-board), i.e. a panel with a 2d camera on which the person at the page draws with a mouse, a finger, or a pen.
The page is written with `write_html(path, board="plane")`, hence the header of the panel holds a pencil button.

- While the pencil is pressed, a drag draws a sketch, e.g. the shape of an orbit about a libration point or of a transfer to the Moon.
- A smooth curve is fitted to each stroke, and the circles beside the curve are its control points, which can be dragged to bend the curve.
- What a reload of the page and the Reset scene button do with the sketches is described under [Sketches over a reload](api/javascript.md#sketches-over-a-reload).

A script in a host page reads the sketches from the viewer, e.g. as the first guess of a trajectory optimizer.

```{only} board_page and board_poster
<a href="examples/board.html"><img class="tycho-poster" src="examples/board.png" alt="A still of the board page"></a>
```

```{only} board_page
[Open the board page](site:examples/board.html).
The interactive page has a size of {{ board_size }}, about {{ board_transfer }} to download in compressed form, and it opens separately.
```

```{only} not board_page
The page is not part of this build of the documentation.
It is attached to each [GitHub Release](https://github.com/beeson-group/tycho/releases), and you can also build it directly from `examples/board/build.py` without extra input files.
```
```{card-footer}
[`examples/board/build.py`](https://github.com/beeson-group/tycho/blob/main/examples/board/build.py)
```
:::
::::
