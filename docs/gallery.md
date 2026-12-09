# Gallery

Each page but the catalog is the unchanged output of {meth}`Scene.write_html <pytycho.Scene.write_html>`.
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
The eccentricity here belongs to the orbit of the primary and the secondary, and it differs from member to member.
The page has the following controls.

- Tabs pick the family and the branch.
- The frame handle in the header of each panel picks the frame of the panel.
- The slider or the colorbar picks the member by its eccentricity.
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


:::{grid-item-card} JPL's Three-Body Periodic Orbit Catalog, continued with PyDyLAN

The page holds the periodic orbits of JPL's [Three-Body Periodic Orbit Catalog](https://ssd.jpl.nasa.gov/tools/periodic_orbits.html) in seven systems, from Sun–Earth to Saturn–Titan.
Each orbit is stored as its initial state, period, stability index, and source.
Families that end early in the catalog are continued with PyDyLAN.
At most 1000 members of every branch are drawn, and mirror images such as the southern halo orbits are computed in the page.

The page is not written by {meth}`Scene.write_html <pytycho.Scene.write_html>`.
It is the [catalog tool](https://tycho.observer/catalog/) of the site, saved as HTML, i.e. with the runtime, the module of the tool, and the drawn members in one file.
The orbits shown are integrated in the page and handed to a `<tycho-viewer>` with `loadArrays`.

```{only} periodic_orbit_catalog_page and periodic_orbit_catalog_poster
<a href="examples/periodic-orbit-catalog.html"><img class="tycho-poster" src="examples/periodic-orbit-catalog.png" alt="A still of the periodic orbit catalog page"></a>
```

```{only} periodic_orbit_catalog_page
[Open the periodic orbit catalog page](site:examples/periodic-orbit-catalog.html), of {{ periodic_orbit_catalog_size }} or {{ periodic_orbit_catalog_transfer }} compressed.
```

```{only} not periodic_orbit_catalog_page
The page is attached to each [GitHub Release](https://github.com/beeson-group/tycho/releases), and the [README of the site](https://github.com/beeson-group/tycho/blob/main/site/README.md#saving-as-html) describes how it is built.
```
```{card-footer}
[`site/build.py`](https://github.com/beeson-group/tycho/blob/main/site/build.py)
```
:::


:::{grid-item-card} The solar system from 1972 to 2062, from the ephemerides of JPL

The page shows the planets, Ceres, comet Halley, thirteen moons, and five spacecraft over 90 years, from the SPICE kernels of NAIF and the Horizons system of JPL.
The Sun, the planets, Pluto, and the moons are spheres with maps, turned by the rotation model of the IAU and lit by the Sun.

- A press of a view button flies the camera from the whole system to a planet and its moons, or to one moon, with a clock slowed for each view.
  A hold of the button hides or shows its body, and the button is lit while its body is drawn.
  A planet view is opened with the other planets hidden, and a moon view with the other planets and the other moons of its planet hidden.
  The camera of a planet view is placed so that, on 1972-01-01, the Sun is behind it and 35 degrees to one side, and the planet is seen on its day side.
  The path of the planet about the Sun is drawn through its center.
  The camera looks from the north of the orbit, unless the plane of the moons would then be seen less than 15 degrees from edge-on.
  A grid in the plane of the orbit of the planet about the Sun shows the tilt of the orbits of the moons against this plane.
  A spacecraft that flies by the planet is shown with its path about the planet while it is inside the sphere of influence of the planet, and its path is hidden once it leaves.
- The steps jump to the launches and flybys of the five spacecraft and to the perihelia of Halley's comet.
- The date is shown in TDB.

Each moon is stored with 3 to 16 samples per revolution in a frame that turns with its mean orbit, and its position is off by at most 0.17 degrees as seen from its planet.

```{only} solar_system_page and solar_system_poster
<a href="examples/solar-system.html"><img class="tycho-poster" src="examples/solar-system.png" alt="A still of the solar system page"></a>
```

```{only} solar_system_page
[Open the solar system page](site:examples/solar-system.html), of {{ solar_system_size }} or {{ solar_system_transfer }} compressed.
```

```{only} not solar_system_page
The page is attached to each [GitHub Release](https://github.com/beeson-group/tycho/releases) after 0.5.0, and its [README](https://github.com/beeson-group/tycho/tree/main/examples/solar-system) describes how to build it.
```
```{card-footer}
[`examples/solar-system/build.py`](https://github.com/beeson-group/tycho/blob/main/examples/solar-system/build.py)
```
:::

::::
