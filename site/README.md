# The site

The site of TyCHO is written by hand in HTML and CSS on the TyCHO runtime, without a site framework and without a bundler.
In each tool of the site, one shared runtime, `tycho.js`, is fetched from the site itself, unlike the pages that pytycho writes, in which the runtime and the data are embedded.
Every URL inside the site is relative, hence the site works under a path prefix, e.g. `https://<owner>.github.io/tycho/`, and at the root of a domain.

## Building

The site is assembled by `build.py` into `site/_build/`, which is emptied first and is not committed.

```sh
npm --prefix web ci && npm --prefix web run build
uv run python site/build.py --fetch
```

The steps in `STEPS` of `build.py` are run in order.

| Step | Output |
|---|---|
| `sources` | Every file of `site/` apart from `build.py`, `preview.py`, this file, `record.json`, `_build/`, `catalog/`, and `saved-page.js` |
| `icons` | `brand/`, the logo of the Beeson group as the icon of the browser tab in three sizes, copied from `talk/brand/` |
| `runtime` | `tycho.js`, copied from `web/dist/tycho.js` |
| `hero` | `hero/tall.tys`, `hero/wide.tys`, `hero/narrow.tys`, and `hero/data.tyd`, the three scenes of [the viewer of the landing page](#the-viewer-of-the-landing-page) and the data that they share, drawn from the members of JPL's L1 halo family in `catalog/sample/` |
| `catalog` | `catalog/`, the releases of the catalog of periodic orbits, written by `catalog/build.py` as [the catalog](../docs/catalog.md) describes, and [the catalog tool](#the-catalog-tool) |
| `solar-system` | `solar-system/scene.tys`, `solar-system/views.json`, and one `.tyd` file for each view, the scene and the arrays of [the solar system](#the-solar-system) |
| `maps` | `maps/`, the maps that pytycho ships with their facts, as [the surface maps](#surface-maps) describes |
| `o` | The hash of `examples/solar-system/kernels.json` and the address of the licensed site, written on the `<main>` of `o/index.html`, which `sources` copies |
| `tools` | The folders of the DyLAN-licensed tools given with `--tools`, as [the header](#the-header) describes |
| `header` | The header of every page, and the tiles and the preview of the landing page, as [the header](#the-header) describes |
| `save` | `catalog/periodic-orbit-catalog.html`, the catalog tool [saved as HTML](#saving-as-html) |

The icons are linked from the landing page and from the page of each tool.
The terms of their use are in [`talk/brand/NOTICE.md`](../talk/brand/NOTICE.md).
They are not written into a tool that is saved as HTML or into the pages that are written with pytycho, since these pages are passed on outside the group.
The source distribution of pytycho is without `talk/`, hence the icons are missing from a site that is built from it.

A step whose input is missing raises `Skipped`, its reason is printed, and the next step is run.
The inputs are named in `INPUTS` of `build.py`, each with the GitHub Release that holds it and with its SHA-256.
With `--fetch`, each input that is missing, or that has another SHA-256, is downloaded from its release before the site is built.
The build is ended when an input is not downloaded, or when the downloaded file has another SHA-256.
Without `--fetch`, nothing is downloaded.
The input of the step `catalog` is `catalog/periodic-orbit-catalog-input.tyd`, which is described under [Input](#input).
The input of the step `solar-system` is `examples/solar-system/ephemeris.tyd`, which is described in [the README of the example](../examples/solar-system/README.md).
The step fails when the release that it writes differs from the release pinned in `catalog/releases.json`.
The step leaves out the members of `catalog/excluded.json`, and gives the members of `catalog/corrected.json` the state, the period, the Jacobi constant, and the stability index that are stored there, as [the catalog](../docs/catalog.md#corrected-members) describes.
Both files are written by `uv run python site/catalog/correct.py`, in which the nearest periodic orbit of every member of either file is computed again from the input with the propagator of pytycho, in about 3 minutes on 10 cores.
For a member of the partner of a mirrored branch, the mirror image of the nearest periodic orbit is taken with `NEGATE` of `build.py`, and it must not be a candidate either.

Since only the members of these two files are checked in `correct.py`, every member of a built release is checked with the command below.

```sh
node site/catalog/scan.mjs [<root of the catalog>] [--release <name>]
```

Each member of every branch, mirrored branches included, is checked with `isCandidate` of the runtime built in `web/dist/`.
The root is `site/_build/catalog` by default, and the release is the latest one of its `releases.json`.
Each candidate is printed with its path and its row, and the command exits with status 1 when there is one.
The members are split over one worker thread per core, and the 831,937 members of release 2026.12 are scanned in about 15 minutes on the 8 cores of an Apple M2.
The scan is too slow for `uv run pytest`.
It is run by hand before a release is pinned.
In the workflow of the site, it is run before the site is deployed from `main`, at a push that changes `releases.json`, `excluded.json`, `corrected.json`, `build.py`, or `scan.mjs` of `site/catalog/`, or `cr3bp.ts` or `catalog.ts` of `web/src/`, and at every run started by hand.
With `--sample`, the step writes the small catalog of `spec/catalog/fixture/` in place of the release, for the tests, and does not need the input.
The step `solar-system` then writes a made-up scene with the Sun, two planets, and one moon.
The workflow of the site never passes `--sample`.

## The catalog tool

The catalog tool is a copy of JPL's [Three-Body Periodic Orbit Catalog](https://ssd.jpl.nasa.gov/tools/periodic_orbits.html) around one `<tycho-viewer>`, over the latest release of [the catalog](../docs/catalog.md).
It is made of `catalog/index.html`, `catalog/tool.css`, [`catalog/catalog.js`](catalog/catalog.js), [`catalog/parameter-panel.js`](catalog/parameter-panel.js), [`catalog/page.js`](catalog/page.js), and [`catalog/page.css`](catalog/page.css), which the step `catalog` copies into `catalog/`.
On `<html>` of `index.html`, `data-catalog="./"` names the root of the catalog, from which `page.js` reads the manifest, and `data-theme="dark"` keeps the tool dark, as the landing page is.
The drawn members of a branch are fetched with `members` of the runtime only when the branch is first shown.
The maps of the bodies of a system are fetched with the drawn members of its first branch that is shown.
The builder of a tool is expected to write `<folder>/index.html` into the output.
The choice of the system, family, libration point, and branch, the member, the drawn members, the filters, the settings, and the axes and the window of the parameter panel are kept in the tab store of the runtime under the page `catalog`.
They are written with `tycho.session.save` and read back when the tool loads in the same tab, e.g. after a reload or after Back without the back-forward cache.
The tool does not have work to lose, hence its `tyo` is empty, and the browser does not show its leave dialog for it.
The preview and the tiles of the landing page do not use the tab store.

### Input

`periodic-orbit-catalog-input.tyd` is downloaded into `site/catalog/` by a build with `--fetch`.
The file holds every member of every family branch of the seven systems of JPL's catalog, packed from JPL's answers and from the members computed with PyDyLAN, as described under [Packing the input](#packing-the-input).

### Drawn members

A release stores, for each branch, the members that the catalog tool draws, as [the catalog](../docs/catalog.md#drawn-members) describes.
They are at most `DRAWN` of `catalog/build.py`, i.e. 1000, chosen by `thin_by_arc` at equal steps of arc length along the branch in the space of `pack.normalized`.
A release is refused by `catalog/build.py` while a piece of a branch is left without a drawn member, since the bifurcations of such a piece would not be drawn.
The arc is measured with each step capped at one interval, and both ends of a branch are kept.

### The module of the catalog

In `catalog.js` are the members of every family branch and their orbits in the circular restricted three-body problem (CR3BP).
The choice of a family and a member, the units, and the distance of a sketch from the members are in it too.
The DOM is not used in it, and nothing is imported.
It propagates orbits with `tycho.propagate` and computes the Jacobi constant with `tycho.jacobi`, from the runtime that is loaded before it.
The rest of the tool is `page.js`, `page.css`, and [the module of the parameter panel](#the-module-of-the-parameter-panel).
Another page imports the module after the runtime.

```html
<script src="https://tycho.observer/tycho.js"></script>
<script type="module">
  import { Catalog, Slot } from 'https://tycho.observer/catalog/catalog.js';

  const catalog = await Catalog.open('https://tycho.observer/catalog/');
  await catalog.load('earth-moon/halo/L1/N');
  const slot = new Slot(catalog, { system: 'earth-moon', family: 'halo', libr: 1, branch: 'N' });
  slot.filter({ period: [2, 3] });
  slot.pick(slot.members[0]);
  const { time, states } = slot.branch.orbit(slot.member, { maxSamples: 512 });
</script>
```

Every state is `x, y, z, vx, vy, vz` in the nondimensional rotating frame, with the primary at `-mu` and the secondary at `1 - mu` on the x axis, where `mu` is the mass ratio.
Every export is documented in a comment above its definition.

| Export | Use |
| --- | --- |
| `Catalog` | The catalog over a release of the catalog of TyCHO, made with `await Catalog.open(root)`, with `systems`, `families`, `system(id)`, `branches(system, family)`, `find(wish)`, and `branch(key)`. The drawn members of a branch, and of the branches born at its bifurcations, are fetched with `await load(key)` before the first use of the branch, and `address(key, i)` gives the address of a member in the release. Each entry of `families` has the flag `planar`, which is true when every member of the family stays in the xy plane. |
| `Branch` | The drawn members of one family branch. Its arrays are `state`, `period`, `jacobi`, `stability`, and `source`, and `pieces` and `bifurcations` are those of the manifest with their rows moved onto the drawn members by `onDrawn`. Its methods are `member(i)`, `value(parameter, i)`, `extent(parameter)`, `filter(ranges)`, `orbit(i, options)`, `distance(i, curve)`, `nearest(curve)`, and `search(curve)`. |
| `Slot` | The choice of one branch and of one of its members. The menus of a page are filled from `choices()`, in which only what the catalog has is offered. With `choose(wish)` the slot is moved to the branch nearest to `wish`. The members are filtered with `filter(ranges)`, one of them is made the current member with `pick(i)`, and they are previewed with `spread(count)`. |
| `units` | The factors and the names of the units of a system, which are the nondimensional DU, DU/TU, and TU, or km, km/s, and days. |
| `spread`, `branchName` | Indices spread evenly over a family, and the name of a branch. |
| `tile(orbit, span)` | One period of an orbit repeated over a longer time, in at most 8192 samples, as described under the sampling. |
| `splineCurve`, `orbitCurve`, `resample`, `curveDistance` | Closed curves and their distance, in the xy plane or in space, as described under the sketch test. |
| `PARAMETERS` | The parameters by which members are filtered. |
| `FAMILIES`, `librationPoints(mu)` | The names of the families, and the five libration points of a mass ratio, for a release, whose manifest lacks them. |

### The module of the parameter panel

In `parameter-panel.js` is the parameter panel of the catalog tool, for any tool in which one parameter of the members of a family is plotted against another.
Nothing is imported in it, and its styles are in it too, hence a tool loads this one file after the runtime.
In it, `tycho.icon` and `tycho.colormapCss` of the runtime are called.
The colors `--fg`, `--bg`, `--dim`, and `--line` and the height of a control, `--control`, are read from the custom properties of the page.
The panel is as large as its container, whose size is set by the page.

```html
<script src="https://tycho.observer/tycho.js"></script>
<section id="chart" style="height: 400px"></section>
<script type="module">
  import { ParameterPanel, bifurcations } from 'https://tycho.observer/catalog/parameter-panel.js';

  const panel = new ParameterPanel(document.querySelector('#chart'), { x: 'jacobi', y: 'period', onpick: (i) => console.log(i) });
  panel.draw({
    parameters: [
      { id: 'jacobi', name: 'C', title: 'Jacobi constant, C' },
      { id: 'period', name: 'T', title: 'Period, T [TU]' },
    ],
    members: { jacobi, period },
    color: { parameter: 'jacobi', colormap: ['#30123b', '#7a0403'], truncate: [0.1, 0.92] },
    marks: bifurcations({ inPlane, outOfPlane, jacobi }),
    current: 0,
  });
</script>
```

| Export | Use |
| --- | --- |
| `ParameterPanel` | The panel, made with `new ParameterPanel(container, { x, y, onpick, onaxes })`, where `x` and `y` are the parameters of the two axes at first. The two menus of the axes, the button of the home view, and the canvas are added to the container, and the menus are named `<id of the container>-x` and `-y`. The nearest member of a click, a drag, or an arrow key is given to `onpick(i)`. After a change of an axis menu, `onaxes()` is called when the page gives it, and the panel is redrawn otherwise. Its `axes`, `window`, `plot`, `hits`, `menus`, `canvas`, `box`, `marks`, and `home` can be read. |
| `draw(data)` of a panel | Everything is drawn again from `data`, and with `draw()` the last data are drawn again. `parameters` lists the menus as `{ id, name, title, log, factor }`, where a value is multiplied by `factor` before it is drawn. In `members` are the arrays of the parameters, with one value per member. `current` is the index of the current member. `color` is `{ parameter, colormap, truncate }`, with the colormap as a list of `#rrggbb` and the part of it that is used. `marks` is a list of `{ type, at, into }`, where `type` is a key of `BIFURCATION`, `at` is a fractional index among the members, and `into` lists the names of the families born there. Also taken are `extents` of the parameters as `[lo, hi]`, the indices `shown` of the members that are drawn in color, the first members of the `pieces`, the `selected` members, and the `ghosts` as `{ members, pieces }`. |
| `bifurcations` | The [crossings](#crossings) of a planar family, found by the rule of `bifurcations.py` from `{ inPlane, outOfPlane, jacobi, pieces, stability }` with one value per member. It returns a list of `{ at, type, outOfPlane }`, which is given to a panel as `marks`. |
| `BIFURCATION` | The name, the explanation, and the look of each type of mark. The `data-tip` of a mark is shown in the tooltip of `attachTip` of the runtime. |
| `scaleOf(log, lo, hi)` | The scale of an axis or of the colors over an extent, which is logarithmic only when `log` is set and the extent spans a factor of 30 or more. |

### Integrator

In `tycho.propagate` of the runtime, and in `propagate` of pytycho, a state is propagated with the 5(4) pair of [Dormand and Prince](<https://doi.org/10.1016/0771-050X(80)90013-3>) in adaptive steps.
The relative and the absolute tolerance are equal by default.

The default tolerance, $10^{-12}$ or `INTEGRATOR_TOLERANCE`, was chosen from the measurements below.
For them, nine members of every branch of JPL's catalog, spread evenly over the branch, were propagated over one period.
These are 2430 orbits in the 7 systems.
The closure of an orbit is the distance between its first and its last position, in the nondimensional length unit DU, which JPL calls LU.
The times were measured in Node on one laptop, and are meant for comparing the rows.

| Tolerance | Steps, mean | Time per orbit, mean | Closure, median | Closure, 99% of the orbits |
| --- | --- | --- | --- | --- |
| $10^{-9}$ | 234 | 0.10 ms | $4.0 \times 10^{-8}$ | $1.3 \times 10^{-5}$ |
| $10^{-10}$ | 340 | 0.15 ms | $3.5 \times 10^{-9}$ | $1.2 \times 10^{-6}$ |
| $10^{-11}$ | 513 | 0.22 ms | $3.2 \times 10^{-10}$ | $9.2 \times 10^{-8}$ |
| $10^{-12}$ | 789 | 0.33 ms | $3.2 \times 10^{-11}$ | $6.9 \times 10^{-9}$ |
| $10^{-13}$ | 1228 | 0.51 ms | $3.7 \times 10^{-12}$ | $1.1 \times 10^{-9}$ |

With $10^{-12}$, 99% of the orbits are closed to less than $10^{-8}$ DU, and the slowest orbit of the sample takes about 3 ms.
The largest closure is $10^{-5}$ at every tolerance from $10^{-10}$ on.
It is the closure of one member of the Sun-Earth axial family at L5, whose initial state in JPL's data is not closer to a periodic orbit.
The value of `jacobi` differs from the Jacobi constant in JPL's data by at most $7 \times 10^{-15}$.

The integrator is also compared with PyDyLAN, whose Dormand-Prince 8(7) method propagated 37 orbits at a tolerance of $10^{-13}$.
Of them, 23 are members of JPL's catalog and 14 are members that PyDyLAN added, and all 7 systems are among them.
After half a period and after one period, every entry of the state of `propagate` differs from the one of PyDyLAN by less than $3 \times 10^{-10}$.
The orbits are in `web/test/periodic-orbit-catalog.pydylan.json`, and `web/test/cr3bp.test.ts` and `tests/test_cr3bp.py` hold the difference below $10^{-9}$.

### Sampling

The number of samples of `propagate` is the number of accepted steps plus one, raised to `minSamples` and capped at `maxSamples`.
With the number of steps plus one, the samples are the initial state and the ends of the steps, which lie close together where the motion is fast.

With another number $n$ of samples, sample $j$ lies at the step position $j s / (n - 1)$, where $s$ is the number of steps.
The whole part of the position is a step, and its fraction is the place inside this step.
Such a sample is computed with the dense output of the pair, which is of order 4.
The last sample is always the state at the end of the last step.

In the catalog tool, the orbit of the current member is drawn with 256 to 2048 samples at the default tolerance.
Every orbit of the family preview is drawn with 96 to 160 samples at a tolerance of $10^{-9}$.

A page that shows two orbits over the same time repeats the shorter one with `tile`, in at most 8192 samples.
Each repeated revolution keeps the same samples of the period, at least 128 of them.
At most 63 revolutions are therefore repeated.
An orbit whose period is less than a 63rd of the time is repeated 63 times, and it then stays at its initial state in the rotating frame.
The catalog tool shows one orbit over its own period, without `tile`.

### Sketch test

With the module, a page can test how well the person at the page sketches a member of a planar family.
Such a page hides the orbits and turns an xy panel of its viewer into a board, on which the person sketches the member as one closed curve.
When the orbits are shown again, the page states the distance of the sketch from this member, and the member of the branch that is nearest to the sketch.
The catalog tool does not have a board, and this part of the module is not used in it.

A curve is a flat array of the x and the y of its points, in DU, and its last point is joined to its first.
A sketch of the board is turned into a curve with `splineCurve`, and a propagated orbit with `orbitCurve`.
With `resample`, a curve is sampled again at equal steps of its length.

```js
const curve = resample(splineCurve(sketch.controlPoints), 256);
const { mean, largest } = branch.distance(slot.member, curve);
const nearest = branch.nearest(curve); // { index, mean, largest }
```

A sketch does not have a z, and it is therefore compared with an orbit in the xy plane.
Two orbits are compared in space instead, since a halo orbit and its mirror image across the xy plane have the same xy curve.
With the dimension 3, `orbitCurve` keeps the x, the y, and the z of each point, and `curveDistance` measures in space.
`resample` takes curves in the xy plane only.

```js
const { mean, largest } = curveDistance(orbitCurve(a, 3), orbitCurve(b, 3), 3);
```

`curveDistance` returns two numbers.
The mean distance is the average of two means, from each point of one curve to the polyline of the other.
The largest distance is the larger of the two largest such distances.
Both are measured at the points of the two curves only.
The largest distance is therefore near the Hausdorff distance of the curves only when both have many points, as the curves of `resample` and `orbitCurve` have.
Both distances are independent of the direction and of the first point of a curve.

In `Branch.distance`, the sketch is compared with the orbit of one member, sampled 512 to 1024 times at a tolerance of $10^{-9}$.
With a sketch of 256 points, the mean distance of a member from its own curve is below $3 \times 10^{-4}$ DU, and the largest distance below $3 \times 10^{-3}$, for the members of the test.

In `Branch.nearest`, every member of the branch is first compared coarsely, with 48 points of the sketch and 32 to 48 samples of the orbit at a tolerance of $10^{-6}$.
The 8 best members are then compared as in `Branch.distance`, and so are the neighbors of the best of them, for as long as a neighbor is nearer.
A member that cannot be propagated has infinite distances.
When no member of the branch can be propagated, the distances of the returned member are infinite, and a page then names no member.

`Branch.search` is the same search as a generator.
It yields after each comparison of a member, with the number of comparisons so far, and it returns what `Branch.nearest` returns.
A page runs the generator for about 12 ms at a time, and lets the browser draw a frame between two such runs, so that the playback and the controls stay alive.

For a branch of 1000 members, the search takes 190 to 290 ms in Chrome with the processor slowed down 6 times, on the laptop of the measurements above.
The search is slow for the long-period families of a system with a small mass ratio, whose orbits last hundreds of revolutions of the primaries.
For the 242 members of the Saturn-Enceladus long-period family at L4, it takes 2.8 s with the same slowdown.
In these families, and where the xy curves of distant members of a family almost coincide, another member may be returned in place of the nearest one.
The distance of the sketch from the returned member is then within about $10^{-3}$ DU of the smallest distance.
In the Saturn-Enceladus family, the xy curves of all members agree within about $10^{-5}$ DU, and the returned member is one of them.

### Bifurcations

In the parameter panel of the catalog tool, each tangent bifurcation and each simple fold bifurcation of the family is marked by a small diamond, and its type is shown in its tooltip.
The families born at a marked bifurcation are drawn dashed in the same axes, and the axes are fitted to the shown family alone.
Each period-doubling bifurcation is marked by a diamond as well.
Each period-tripling and period-quadrupling bifurcation is marked by a hollow circle.
Each collision, described below, is marked by a cross.
The legend below the panel has one entry for the family and one for each kind of marker, and each entry hides and shows what it names.
The period-tripling and period-quadrupling bifurcations are hidden at first.
Every marker is drawn at its place.
A marker whose center lies under the button of another marker has no button of its own, and the tooltip of this button lists both.
A family with two, three, or four times the period starts at such a bifurcation, and the marked family keeps its period.
The bifurcations are computed by [`catalog/pack.py`](catalog/pack.py) from all members of every branch, with [`catalog/bifurcations.py`](catalog/bifurcations.py), by the method described under [Finding the bifurcations](#finding-the-bifurcations), and they are stored in the input.
A release holds them over all members of each branch, as [the catalog](../docs/catalog.md#bifurcations) describes, and `onDrawn` of `catalog.js` moves them onto the drawn members.
The place of a bifurcation among the drawn members is found by linear interpolation in the row between the drawn members of its piece before and after it, and a bifurcation in a piece without a drawn member is not marked.
The first member of a piece is the first drawn member at or after the row at which the piece begins.

I checked the computation against JPL's data and against known bifurcations of the Earth-Moon system.
For the 3918 members of the L1 Lyapunov family, the largest computed stability index differs from the index in the input, which is JPL's or PyDyLAN's, by $1.2 \times 10^{-9}$ in the median, relative to it.
The L1 and L2 Lyapunov families bifurcate into the L1 and L2 halo families at C = 3.1744 and C = 3.1521, respectively, where JPL's halo families start.
They bifurcate into the L1 and L2 axial families at C = 3.0214 and C = 3.0138, and the L1 and L2 vertical families meet the axial families at C = 2.9918 and C = 2.9671.

In the whole catalog, 957 bifurcations are found, and a family born there is found for 94 of them.
They are 118 tangent bifurcations, 88 folds, 210 period-doublings, 287 period-triplings, and 254 period-quadruplings.
A family born there is found for 92 of the tangent bifurcations, the folds, and the period-doublings, and for 2 of the period-triplings.
Along a planar family, the in-plane and the out-of-plane index can cross a critical value between the same two members, e.g. along the 3:1 resonant family of the Sun-Mars system, and both crossings are marked.
The input also holds 92 collisions, where the two stability indices become equal along a family and turn into a complex pair, or back.
The indices meet inside (-1, 1) at the 14 Krein collisions, and outside [-1, 1] at the other 78.
They are all on the butterfly families, except one Krein collision on each branch of the L1 halo family of the Earth-Moon system.
In a system with a small mass ratio, one stability index of a resonant family stays near 1 along a stretch of the family, e.g. within $10^{-5}$ of 1 for the first 8947 members of the 2:3 resonant family of the Sun-Earth system.
A crossing is marked only where the index is farther than $10^{-5}$ from the critical value on both sides of it.
Hence the crossings of 1 along such a stretch are not marked.
A family that starts at a bifurcation, as the halo families do, is not marked at its first member, since its stability index reaches the critical value there without crossing it.
Where an index reaches the critical value and turns back, e.g. where an axial family passes through the Lyapunov family that it is born from, it is not marked either.
Members that pass close to the secondary, e.g. in the low prograde families of Mars-Phobos, have monodromy matrices that are not accurate, and their bifurcations are left out.

### Saving as HTML

The step `save` saves each tool of `SAVED` in `build.py` as HTML, i.e. as one Page that works offline.
For the catalog tool, it writes `catalog/periodic-orbit-catalog.html`, and writes its size into the link "Save as HTML" in the header of the tool.
Into the Page, the step inlines the stylesheets and the scripts of `index.html`, the runtime included.
A module script is joined with the modules that it imports by `module` of `build.py`.
Before it joins them, the step removes the keyword `export` from the declarations of an imported module and the imports of relative files.
It stops at any other `import` or `export`, at a dynamic import, and at `import.meta`.
Top-level declarations are checked for shared names at column zero, and destructuring declarations are outside this check.
Each file that the tool fetches, i.e. each file that its function of `SAVED` names, is embedded as base64 in a `<script type="application/octet-stream">` with its path in `data-path`.
The script `saved-page.js` replaces `fetch` with a function that answers from these files and refuses every other address, hence the Page fetches nothing.
For the catalog tool, these files are `releases.json`, the manifest of the latest release, the blobs of the drawn members, and the maps of the bodies.
A `<base>` element sets the address of the folder of the tool on `https://tycho.observer/`, hence the link to the Single object tool and the links of the header lead to the site.
The header of the Page is the one of the public site, with the DyLAN-licensed tools locked and without the logo.
The icons of the Beeson group are not written into the Page.

### Preview

With `?preview` in the address, e.g. `periodic-orbit-catalog.html?preview`, the catalog tool is shown as the preview that a website shows in a 16:9 iframe.
A script of `index.html` then sets `data-preview` on `<html>`.
In the preview, the header of the site, the title, the settings, the filters, the playback bar, the Table, the detailed information, and the line between the columns are hidden, and the viewer plays on load as a kiosk viewer that keeps its panel headers.
Below 1000 px, the four menus are shown in one row without their labels, above the viewer.

With a branch in the query, e.g. `?preview=saturn-titan/resonant/41`, the catalog tool is shown as the tile of the landing page instead.
It opens the current member of that branch, or of the first branch while the release does not have it.
Only the viewer is shown, as a kiosk viewer without panel headers and colorbars, paused on its first frame.
`TychoPreview.ready` of the page is then a promise of the function that plays the viewer.
In an iframe, the page posts `{ tycho: 'preview', ready: true }` to its parent, and plays the viewer 400 ms later.

### Sample

The folder `catalog/sample` holds a few of JPL's answers of the Earth-Moon system, trimmed to about 40 members each, whose origin is recorded in `sample/manifest.json`.
The fixture catalog of `spec/catalog/fixture/` is built from them, and the viewer of the landing page is drawn from them.

### Packing the input

Packs JPL's Three-Body Periodic Orbit Catalog, and the members that continue it, into one TyCHO data container.

[`catalog/pack.py`](catalog/pack.py) reads the answers that `fetch.py` keeps, one JSON file per family branch, and writes `periodic-orbit-catalog-input.tyd` next to `pack.py`.
This file is attached to the GitHub Release, and `catalog/build.py` reads it:

```sh
uv run python site/catalog/pack.py --jpl site/catalog/data/jpl --added FOLDER
```

With `--added FOLDER`, the members that PyDyLAN computed past the ends of JPL's families are attached.
One JSON file is read per continued branch, named as JPL's answer.
The answer must contain members of the same branch.
For each end, the file gives the index of the starting row in JPL's answer, the reason why the family ends, and the added members.
The reason is a short phrase, and its detail is written in sentences.
The catalog tool shows both.
The starting row must map to the first or last member in the packer's order.
Each end can be continued once.
If the branch has one member, the first continuation in the file goes at the first end and the second at the last.
The added members run outward from the starting row.
Without `--added`, only JPL's members are packed.

#### Order

JPL sorts the members of a family by the Jacobi constant.
Where this constant has a turning point along the family, two parts of the family are interleaved in this order.
Every branch is therefore ordered along the family curve, in the normalized space of `normalized`.
The members are joined by a minimum spanning tree, and the longest path of this tree is taken, with every member off this path inserted where it lengthens the path the least.
Where a family has a gap, this path can enter a piece of the family in its middle, hence a stretch between two jumps (see `jumps`) is reversed while this shortens the path.
Of this path and JPL's order, untangled in the same way, the shorter one is kept.
It starts at the end that comes first in JPL's data.
The branch is split at every long step that turns away from its neighbors.

#### Duplicates

A member whose Jacobi constant, period, and state agree with an earlier member within `DUPLICATE` is removed.
A member that agrees with the mirror image of another one in the xy plane is a second initial state of the same orbit, and of the two the one with the larger `vz` is kept.

#### Mirror images

The southern halo, butterfly, and dragonfly branches are reflected in the xy plane.
The families of L5 are reflected in the xz plane with time reversed.
A branch is computed from its partner when their JPL members match under reflection within the mirror tolerances.
Every orbit of the families reflected in the xy plane is its own mirror image in the xz plane, with time reversed.
A southern branch is also computed from its partner when its JPL members match the partner reflected in the xz plane within `MIRROR`.
Its JPL members are then the northern orbits, as in JPL's answer for the southern L1 halo family of Saturn-Titan.
The added members and end reasons of a mirrored branch are those of its partner.

#### Bifurcations

The bifurcations and collisions of every branch, and the families born at each bifurcation, are computed from all its members with `bifurcations.py`, by the method described under [Finding the bifurcations](#finding-the-bifurcations).
They are written into the entry of the branch in the meta, as `bifurcations`.
The place `at` of a bifurcation is a fractional index among all members of the branch.
The script runs the integrations in a pool of processes.
For the whole catalog, they take about 25 minutes on a laptop with 18 cores.

#### Layout

Every stored branch has a key `<system>/<family>[/L<n>][/<branch>]`.
Its members are stored in the order of continuation in the arrays `<key>/state` (float64, n by 6, in the nondimensional rotating frame), `<key>/period`, `<key>/jacobi`, and `<key>/stability` (float64), and `<key>/source` (uint8, 0 for JPL and 1 for PyDyLAN).
The systems, the families, and every branch, mirrored ones included, are described in the object `catalog` of the meta.
The SHA-256 of every answer of JPL is kept in its object `answers`.

The script imports only NumPy, pytycho, and the standard library, and it loads `bifurcations.py` from the same directory.

### Fetching JPL's answers

Downloads JPL's Three-Body Periodic Orbit Catalog, one request at a time, and keeps every answer as a file.

The catalog is served by the API `https://ssd-api.jpl.nasa.gov/periodic_orbits.api` of NASA/JPL Solar System Dynamics, which is documented at `https://ssd-api.jpl.nasa.gov/doc/periodic_orbits.html`.
[`catalog/fetch.py`](catalog/fetch.py) asks for every family branch of the seven systems, i.e. for 294 answers of about 160 MB together.
Each answer is written unchanged to `<cache>/<system>_<family>[_L<point>][_<branch>].json`.
A file that is already in the cache is not asked for again, hence a run that was stopped continues where it ended.
The address, the time of the download, the member count, and the SHA-256 of every answer are written to `<cache>/manifest.json`.
An answer missing from the manifest is recorded using the modification time of its cached file.

The rules that JPL sets for its APIs are kept.
One request is sent at a time, with a pause between two requests.
After an error the script waits, at first for 10 s and then twice as long each time, and it stops after five errors in a row.
It stops at once when the API refuses a request as bad (status 400), and it does not keep this answer.
The User-Agent header names `fetch.py`, the version of pytycho, and the address of the TyCHO repository.
A person who runs the script may add a contact with the environment variable `TYCHO_FETCH_CONTACT`, whose value is appended to the header.
The catalog tool never calls the API.

The script imports only pytycho, for its version, and the standard library:

```sh
uv run python site/catalog/fetch.py
```

Python checks the certificate of the API against the certificate bundle of the system.
Where this bundle lacks the root of the certificate, as it did on macOS 27 in December 2026, the script stops and says so.
The bundle of the package certifi has this root, and Python reads the path of another bundle from the environment variable `SSL_CERT_FILE`:

```sh
SSL_CERT_FILE=$(uv run --with certifi python -m certifi) uv run --with certifi python site/catalog/fetch.py
```

### Finding the bifurcations

The bifurcations and collisions of the family branches are computed for the parameter panel of the catalog tool.

The module `catalog/bifurcations.py` is imported by `pack.py`, which calls `find` once per system with all members of every branch, and stores the result in the input.
The module imports only NumPy.

#### Monodromy

The state of every member and its state transition matrix are integrated over one period in the circular restricted three-body problem (CR3BP), with the 5(4) pair of Dormand and Prince in adaptive steps.
The members of a branch are integrated together, each with its own steps, in the time divided by the period.
The state transition matrix after one period is the monodromy matrix.

#### Stability indices

The eigenvalues of the monodromy matrix are a trivial pair, 1 twice, and two pairs of a value and its reciprocal.
Each of the two nontrivial pairs gives one stability index, half the sum of its two values.
The right eigenvector of the trivial pair is the vector field at the initial state, and its left eigenvector is the gradient of the Jacobi constant.
The errors of the integration move the trivial pair off 1 along both, and most of all along a near-Keplerian family.
The monodromy matrix is therefore projected off both, which leaves its nontrivial eigenvalues and two zeros.
Both indices are computed from the traces of the projected matrix and of its square, as in the stability diagram of [Broucke 1969](https://doi.org/10.2514/3.5267), without eigenvalues.
Of a member of a planar family, the monodromy matrix has two decoupled blocks, in the plane and out of it.
Where the two indices are near each other, the errors of the integration can turn them into a complex pair.
The indices of a planar member are therefore taken from the two blocks (see `indices` in `bifurcations.py`).

#### Crossings

A bifurcation is found where one of the two indices crosses one of the critical values of `CRITICAL` along a branch.
The product of the differences of both indices from the critical value changes its sign there, and it is followed in place of the two indices.
The two indices of a planar member are real, and along a near-Keplerian family both can cross a critical value between the same two members, where the product keeps its sign.
Each index of a planar member is therefore followed on its own, with its difference from the critical value in place of the product.
Along a near-Keplerian family, an index can stay on 1 within the error of the integration, and the sign of the product is then noise.
A member is therefore on a side of the critical value only when its product is farther from zero than `NOISE` times the scatter of the product along the branch (see `scatter` in `bifurcations.py`).
The error of such an index also drifts slowly along the family, which the scatter does not show.
A member is therefore on a side only when its index nearer to the critical value is also farther than `DEPTH` from it.
An index that reaches the critical value and turns back, as where a family passes through the family it is born from, then stays on one side.
A crossing is found between two members on opposite sides with no member on a side between them, so a crossing that is shallower than the noise or than `DEPTH` is not found.
The place of the crossing is a fractional index along the branch, interpolated linearly in the product between the two neighboring members where its sign changes.
A crossing of a critical value other than 1 is left out where the index that crosses changes by more than `COARSE` between these two members (see `step` in `bifurcations.py`), since the members are too far apart to place it.
A tangent bifurcation where the Jacobi constant turns along the family is a fold.
Crossings over a gap between two pieces of a branch are left out.
Of a run of crossings of one type, each within `MERGE` members of the one before, only the first is kept.
The catalog gives one stability index for every member (see `catalog_index` in `bifurcations.py`).
A member for which the same index, computed from its monodromy matrix, differs from the catalog by more than `AGREEMENT` is left out, since its monodromy matrix is not accurate.

#### Collisions

A nontrivial pair of eigenvalues is elliptic when its index is inside (-1, 1), i.e. when both eigenvalues are on the unit circle, and hyperbolic when its index is outside [-1, 1].
The two nontrivial pairs collide where the two indices become equal, and turn from two real indices into a complex pair or back.
The square of half the difference of the two indices is real.
It is positive for two real indices and negative for a complex pair, and it is followed in place of the two indices, as the product is followed at a crossing.
Along a near-Keplerian family, the errors of the integration make the two indices a complex pair with a tiny imaginary part.
A member is therefore on a side only when half the difference is larger than `COLLISION` in size.
The indices of a planar member are real, so its in-plane and out-of-plane indices pass each other without a collision.
At a collision, both indices are equal to half their sum, which is interpolated linearly to the place of the collision.
Where half the sum is inside (-1, 1), two elliptic pairs collide, and the collision is a Krein collision, of the type `krein`.
Otherwise two hyperbolic pairs collide, and the collision is of the type `hyperbolic`.
Collisions are placed, and runs of collisions of one type are kept as their first, as crossings are.
No family is born at a collision.

#### Families

At a period-multiplying bifurcation of multiple n, a family with about n times the period starts, and the followed family keeps its period.
The families born at a bifurcation of multiple n are the other branches of the same system with a member that lies on the bifurcating orbit within `MATCH[n]`, and whose period is n times its period within the relative `PERIOD`.
Near the bifurcation, the members of a born family differ from the bifurcating orbit more in their state than in their period, so `PERIOD` is tighter than the bound in the state of a tangent bifurcation.
The bounds in the state of the multiples 2 to 4 are tighter, since many families of the catalog have a period near a multiple of another one.
The bifurcating orbit is the orbit of the member nearest to the crossing.
The distance of a state from the orbit is taken in the position and in the velocity, each divided by its largest range over the orbit.
Where a planar member crosses with its out-of-plane index (see `indices` in `bifurcations.py`), the born family leaves the plane, and only spatial branches are born there.
Where it crosses with its other index, only planar branches are born.
A branch that is the mirror image of another one is tested with its mirrored states, and it is not born at the bifurcations of this other branch.
A fold where a family is born is a tangent bifurcation.

## The solar system

The page `solar-system/`, Solar system ephemeris, is one `<tycho-viewer>` below the header.
Its scene is the one of the example in `examples/solar-system/`, i.e. the Sun, the planets, Pluto, their moons, and five spacecraft from 1972 to 2062, built by `solar_system` of the `build.py` of the example.
The step `solar-system` writes the scene as `scene.tys`, and it splits the arrays by view, since a page with every array embedded is 20 MB large.
`home.tyd` holds what the home view draws.
In it, the trajectory of each moon is cut to its first and its last sample, and the map of each moon is an image of 2 by 1 px in the color of the moon.
So is the map of a planet that is stored in more than `HOME_MAP_BYTES` of `build.py`, i.e. 150 kB.
`<panel>.tyd` holds these arrays in full for the view of one planet and for the views of its moons, and `views.json` names the file of each view.
A view whose arrays are all in `home.tyd` has no file.

[`solar-system/arrays.js`](solar-system/arrays.js) reads the folder of these files from `data-arrays` of the viewer.
It shows the scene with `loadArrays` over the arrays of `home.tyd`.
When a view is first shown in a panel, it fetches the file of the view and passes its arrays to `updateArrays`, and it writes the names of the files that the viewer holds into `data-shown`.
A file that is not read, e.g. one that is answered with 404, one whose arrays the viewer refuses, or one of which no byte has arrived for 20 s, is asked for again after 1 s, and then after twice as long each time, up to 30 s.
A file that is asked for again is fetched from the server, not from the cache of the browser.
It writes into the attribute `status` of the viewer that a view is loading, once its file has taken 1 s, and that a view did not load.

On the landing page, the same scene is shown below the tiles as a preview, in a viewer with `kiosk="views camera"`.
Only the views control, the sun icon, the Reset view button, and the date are kept there, and the clock is played.
The page source holds `<section class="preview" data-tool="solar-system"></section>`, which the step `header` fills with the viewer, with the full name of the tool as a link to its page, and with its line and its tooltip.
The solar system has no tile.
While `solar-system/index.html` is not built, the section is removed, hence the landing page never fetches a file that is missing.
The box of the preview has the ratio `--preview-aspect` of `site.css`, which is 2.2, and 0.8 in a window at most 760 px wide.

### Ephemeris trajectories

The Solar system page opens an ephemeris trajectory at the fragment `#tyk=<identifier>`, where the identifier is the one of the trajectory.
It takes the record of the identifier from IndexedDB with `take` of `site/carry.js`.
The record is one `.tyo` text with the propagated object and then its ephemeris trajectory, and the arrays of the samples beside it.
The page drops the fragment from the address, as it does for a `#tyo=` link.
The trajectory is drawn only when `recipe.kernels` equals `kernels` of `pairs.json`, the SHA-256 of `examples/solar-system/kernels.json`.
Its `source.from` must also be the identifier of the object of the record, and its `recipe.center` the NAIF code of the primary of the pair of the object.
Otherwise the page gives the reason below the Object menu, and the record is deleted.

The object is added to the legend as any other Object, and the trajectory right after it, in the same color.
The model orbit is dashed and the ephemeris trajectory is solid.
Each label is the first eight characters of the identifier, with "CR3BP" or "ephemeris" dimmed on a second line.
The page shows the view of the primary of the pair, and sets the clock to the epoch.
The trajectory is drawn by `objectScene` of the runtime, in a frame in km whose origin is the primary.
Its path is drawn whole, and its dot is drawn on the clock of the page, as the dot of a spacecraft.
The dot is hidden before the first sample and after the last sample.

The trajectory stays on the shelf in localStorage, like the other Objects, and its record stays in IndexedDB, until the object or the trajectory is removed from the legend.
Removing the object removes its trajectories too.
A reload shows the same Objects.
`solar-system/arrays.js` imports `objects.js` only for a `#tyo=` or `#tyk=` link, a loaded or dropped file, or Objects kept in the browser, hence a plain visit of the page does not load it.

### The record of the page

The file `record.json` is the record of the page, and the script [`web/scripts/record.mjs`](../web/scripts/record.mjs) measures the page against it.
The script opens the page of `site/_build/` in headless Chrome at 390 by 844 CSS px, with a device pixel ratio of 3, as a phone.
Each view is measured at 2026-01-01 00:00 TDB, with reduced motion, hence the camera of each view is at its start.
Three kinds of counts are kept in the record.

- The bytes of a view are the sum of the files that the page fetches for the view. For the view of the whole system, these are the files of the first opening. For another view, this is the file that `views.json` names for the view, fetched when the view is shown after the first opening.
- The draw calls of a view are counted over one whole frame in `renderer.info` of three.js, with `autoReset` turned off.
- The bytes of the runtime are the bytes of `tycho.js`.

`node web/scripts/record.mjs` fails when a count differs from its record, whether it is worse or better, and it prints the count, its record, and the new value.
The counts are compared without a tolerance.
With `--base` and the folder of a site built from the base of a pull request, the check also compares the frame time of the views `full` and `earth` on the two sites.
It fails when the head is slower than the base by more than 5 %.

The frame time is the CPU time of a frame, i.e. of the tick of the viewer and of the layout of the page, under the CPU throttling of the DevTools protocol at a rate of 4.
The script plays the clock from the fixed date and drives the frames itself, at 60 frames per second.
After each frame, it reads one pixel outside the timed span, which waits for the GPU, hence each frame starts with an idle GPU.
A round is 60 frames after 10 frames of warm-up, and its value is its median frame.
Each site is opened in two tabs, and the four tabs are opened in the order base, head, head, base, each in a browser context of its own.
After one round of warm-up in each tab, six rounds are measured in each tab, and the order of the tabs is reversed from one round to the next.
The value of a site in a round is the mean of its two tabs, and the check takes the median of the six ratios of the head to the base.
A view whose ratio is above 1.05 is measured again in four new tabs, and the check fails only when the second ratio is also above 1.05.
The frame time in the record is the median of the rounds of the head, and it is kept only for information.

A site built on macOS and one built on Linux differ in the bytes of their `.tyd` files.
On Linux, the scene differs in the last bits of some numbers between runners with and without AVX-512, because NumPy chooses its code at run time.
Hence the workflow of the site turns off the AVX-512 code of NumPy and of OpenBLAS, and the record is the one measured on the runner of CI.
The workflow fails when NumPy does not know a feature that `NPY_DISABLE_CPU_FEATURES` names, because NumPy only warns of such a feature and keeps its code.
The workflow of the site runs the check after the site is built, on each pull request and on `main`, and uploads the record that it measured as the artifact `solar-system-record`.
To lower or to raise the record, replace `record.json` with this artifact.

```sh
gh run download <run id> --name solar-system-record --dir site
```

## Surface maps

On the page `maps/`, Surface maps, each map of `src/pytycho/_maps/` is shown as it is stored, i.e. at the size at which pytycho draws it.
The map of a body is in the equirectangular projection, and the map of the rings of Saturn runs from their inner edge to their outer edge.
In the step `maps`, each file is copied into `maps/`, and one card is written for it from the entry of the map in [`maps/maps.json`](maps/maps.json).
An entry gives the body, the source and its website, the dates of the images, the kind, the imagery, and a note.
The size of a map is read from the header of its file, and its scale is the circumference of the body divided by the width of the map.
The credit of a map is taken from its row in `THIRD_PARTY_NOTICES.md`.
The resolution, the scale, and the dates of the images are shown in a `<tycho-readouts>` of the runtime, which `maps/page.js` fills from the attributes `data-items` of the list and `data-values` of each card.
Each fact is given the width of its longest value over all maps, hence the facts of every card are aligned.
The source and the credit are written below them, as text that may be wrapped.
The step fails when a shipped map is missing from the list, when the list has a map that is not shipped, when a kind is not one of `KINDS` of `build.py`, or when a map does not have a row in the notices.

The kind of a map is a measure of how close its colors are to the colors that an eye would see, and it is shown as a pill on each card.
A Real map is a mosaic of photographs in natural color, and an Artwork map is painted by hand.
An Enhanced map is any other mosaic or picture made from measurements.
The imagery of each map is also listed in its entry, and it is finer than its kind.
The imagery of a Real map is Real color, and the imagery of an Artwork map is Artistic.
The imagery of an Enhanced map is Enhanced color, Tinted, or Simulated.
Enhanced color is a mosaic whose colors were stretched or taken from filters beyond the visible.
Tinted is a gray mosaic given one color.
Simulated is drawn from data other than images, such as radar.
The imagery and the source of each map are named in the tooltip of the info icon of its card, a `<tycho-info>` of the runtime, followed by its note.
In the note, the meaning of the imagery for this map is explained.

## Single object

On the page `o/`, the objects of the fragment of its link are drawn and described.
A fragment `#tyo=...` holds the objects themselves, and any other fragment is an address or a name of [the catalog](../docs/catalog.md), which is read from `../catalog/`.
A `.tyo` file is opened from the file input or by a drop, and an identifier, an address, or a link from the field.
Whether a periodic orbit is a candidate is computed on the page, and its stability index too when the object does not give it.
The facts of the object are shown in a `<tycho-readouts>` of the runtime, each number in a fixed format.
The objects are saved and loaded as a `.tyo` file, their image is copied, and their contribution is prepared from the Object menu, `<tycho-object-menu>`, at the right of the title.
Only systems, periodic orbits, and families of the model `cr3bp/1` are drawn.
Objects of other models and of the kinds `trajectory` and `transfer` are listed with their identifier, and their model is named in a message.
In `web/test/object-page.test.ts`, the page is opened on a desktop and on a phone with the fixture catalog of `spec/catalog/fixture/` served as `catalog/`, hence the test does not need the full catalog.

### Send to ephemeris

Below the stage of `o/`, a row holds the Start date, the Duration [days], and the button Send to ephemeris.
On a desktop the row runs across the width of the stage, and on a phone it sits between the stage and the facts.
`site/build.py` writes `data-kernels`, the SHA-256 of `examples/solar-system/kernels.json`, and `data-licensed`, the address of `o/` on the licensed site, on the one `<main>` of `o/index.html`.
A licensed build writes `data-propagator`, the URL of a worker relative to the page, into the same `<main>` after `site/build.py`.
The messages of the worker are described in [The protocol of the worker](#the-protocol-of-the-worker), and its code is not part of this repository.

With a worker, the page starts it at load and waits for its message `ready`.
When the kernels of `ready` differ from `data-kernels`, the button is disabled, and the reason is given.
The start date and the duration are kept inside the span of `ready`, so that both the epoch and its end lie in it.
The pair of the object is matched with `pairOf` of `site/pairs.js` and with `solar-system/pairs.json`, as on the Solar system page.
The button fills as a bar with the progress of the worker, as "SPICE kernels 042 %" and then as "Propagation 042 %".
While the worker runs, the scene of the Solar system page and the files of the views of the pair are fetched into the HTTP cache.
The object and its ephemeris trajectory are written into one `.tyo` text, which is kept with the arrays of the samples in IndexedDB by `site/carry.js`, in the database `tycho`, under the identifier of the trajectory.
The page refuses a trajectory whose `source.from` is not the identifier of the object, and one that is not a valid object.
The Solar system page is then opened at `#tyk=<identifier>`, where the trajectory is drawn as described in [Ephemeris trajectories](#ephemeris-trajectories).

Without a worker, as on the public site, the button carries a lock.
It opens the same object on `o/` of the licensed site with the keys `epoch=`, `duration=`, and `send` of [a link](../docs/objects.md#links), hence the licensed page starts at once.
The start date is the `epoch=` of the link, or else today.
The duration is the `duration=` of the link, or else four periods of a periodic orbit, the time of flight of a trajectory, or the time from the departure state of a transfer to its arrival, in days of the matched pair.
The button is disabled for an object that the page refuses, for an object that is not a periodic orbit, a trajectory, or a transfer of the CR3BP, and for an object whose pair is not on the Solar system page.
Its info icon gives the reason.
In `web/test/object-page.test.ts`, a fake worker that is written from this protocol, `web/test/fake-propagator.js`, is served in place of the worker.

### The protocol of the worker

The protocol was drafted in [issue #360](https://github.com/beeson-group/tycho/issues/360).
The page of `o/` starts the worker with `new Worker(new URL(main.dataset.propagator, location.href))`.
The page and the worker exchange these messages with `postMessage`.
A time is given in seconds of TDB past J2000, i.e. the ephemeris time of SPICE.

```text
worker → page  {type: "ready", model: "ephemeris/1", kernels: <SHA-256>, version: <text>, span: [<time>, <time>]}
page → worker  {type: "propagate", id: <text>, object: <.tyo text>, arrays: {}, pair: {primary: <NAIF>, secondary: <NAIF>}, unit: <s>, epoch: <time>, duration: <s>}
worker → page  {type: "progress", id, stage: "kernels" | "propagation", done: <number in [0, 1]>}
worker → page  {type: "trajectory", id, object: <.tyo text>, arrays: {<sha256>: ArrayBuffer}}
worker → page  {type: "error", id, message: <text for the user>}
page → worker  {type: "cancel", id}
```

The page sends `arrays` of `propagate` empty, since the worker propagates from the recipe of the object and does not read its samples.
The arrays of the ephemeris trajectory are returned by the worker in `trajectory`.

- The worker sends `ready` once, when it is loaded. Its `kernels` is the SHA-256 of `examples/solar-system/kernels.json` with which the worker was built. The page compares it with `data-kernels`.
- `span` of `ready` is the span that the SPICE kernels of the worker cover. Both the epoch and the epoch plus the duration of a `propagate` lie in it.
- The `object` of `propagate` is the object shown on the page, e.g. a periodic orbit of `cr3bp/1`. Its state is converted into the dated state of the ephemeris trajectory by the worker.
- `pair` gives the NAIF ID codes of the pair that the page matched. The worker does not match the pair a second time.
- `unit` is the time unit of the pair in seconds, with which the page scales the duration. The worker scales the times of the burns of a transfer by it.
- A transfer is flown from its departure state with its burns, as one ephemeris trajectory. Each burn is converted to the ephemeris model at its epoch, and the transfer is not converged again.
- The `id` of `propagate` is new for each request. The page ignores every message whose `id` is not the one of its running request.
- `stage` of `progress` is `"kernels"` while the SPICE kernels of the request are fetched and loaded, and `"propagation"` after. `done` is the share within its stage, and for `"propagation"` it is |t - epoch| / |duration|.
- In the `object` of `trajectory`, one [ephemeris trajectory](../docs/objects.md#ephemeris-trajectories) is given, and its arrays are transferred as `ArrayBuffer`s. Its `source.from` is the identifier of the object of `propagate`.
- The `message` of `error` is one sentence for the user, without a stack, a path, or a name internal to the worker. It is shown on the page as it is.
- After `cancel`, the worker sends nothing more for its `id`.

## The header

The header of every page is written by the step `header` from `TOOLS` of `build.py`, in which the folder, the short name, the full name, the line of the tile, and the tooltip of each tool are kept, whether the tool is DyLAN-licensed, whether it takes an Object from a link, the roles in which it takes it, and whether it is listed under More.
The pages with `more` set, i.e. Surface maps and Single object, are not tools, and are listed in the More menu at the right of the tools rather than among them.
The entry of a page with `icon` set shows this icon of the runtime before its name, e.g. the `object` icon of the Object tool before Single object.
The More menu is opened with its button, and closed with a second press, with Escape, or with a press outside it.
Each page source holds `<header class="site">...</header>`, whose content is moved into the right part of the generated header, and `header.css` and `header.js` are linked from its `<head>`.
In the same step, `tokens.css` is linked before the first stylesheet of each page and each tool.
In `tokens.css`, the colors and fonts of the site and of the tools are defined once, for both color schemes with `light-dark()`, and a page or a tool picks its scheme with `color-scheme`.
The colors `--tycho-background`, `--tycho-foreground`, and `--tycho-interaction` are read by the parts of the runtime, and `--bg`, `--fg`, `--surface`, `--line`, `--dim`, `--interaction`, and `--highlight` by the stylesheets of the pages.
The blue of interaction, `--tycho-interaction`, is not written in `tokens.css`. The step `sources` writes it into the copy of `tokens.css` from `INTERACTION` of `web/src/runtime/colors.ts`, so that the blue is stored once.
The highlight, `--highlight`, is the foreground, and every pressed, open, selected, hovered, or focused part is drawn in it, apart from the tool strip of a panel, which is drawn in the blue of interaction.
The header is drawn in the dark scheme on every page.
A tool that is not DyLAN-licensed is shown only when `<folder>/index.html` was built, so that a dead link is never deployed.
A DyLAN-licensed tool is always shown.
While its folder is missing, its entry and its tile are locked and lead to `access/?for=<folder>`, [the DyLAN access verification page](#the-dylan-access-verification-page).
Each entry of a tool that takes an Object carries its full name in `data-send`, from which the entries under Send to of the Object menu of the catalog tool are built.
An entry whose tool takes an Object in more than one role, such as the Optimizer, also carries the roles in `data-roles`, and the Object menu offers one entry for each role, whose link carries the role as `?role=`.
The folders of DyLAN-licensed tools are kept outside this repository, and are copied into the output with `--tools <folder>`, where each subfolder named in `TOOLS` is one tool.

```sh
uv run python site/build.py --tools ~/path/to/dylan-tools --out ~/path/to/site
```

A build with `--tools` is refused while its output folder is inside this checkout, since a built DyLAN-licensed tool may not be written into it.

When a DyLAN-licensed tool is built, the logo of the Beeson group, `brand/logo.png`, is shown beside the mark.
The places of the logo and of the locks are reserved in every build, hence the other parts of the header stay in place.
On a phone, the entries are opened from the Tools button, as a menu in front of the page, in which the entries of More follow the tools below a line.
With `?preview`, the header is hidden.

On the landing page, the step writes one tile for each tool shown whose `preview` in `TOOLS` is set, i.e. the catalog tool and the DyLAN-licensed tools.
A tile shows the still `tiles/<folder>.webp`, 1600 by 1000 px, with a Play button over its lower left corner.
A click or a tap on the still or on the button plays the tile, and a second one stops it.
A tile plays the tool itself when its folder is built, at the address `<folder>/<preview>` in an iframe of 800 by 500 CSS px that is scaled to the tile.
Otherwise it plays the video `tiles/<folder>.mp4`, which is muted and looped.
The iframe is shown once the tool posts `{ tycho: 'preview', ready: true }`, and the button reads Failed when the tool has not posted it within 20 s.
The iframe takes no pointer input, hence a drag or a wheel over a tile scrolls the page.
Only one tile plays at a time, and a tile stops when it leaves the viewport or when Escape is pressed.
In a window at most 760 px wide, the tiles are a list with small stills, and a tap on a tile plays it on the stage above the list.
The tiles are played by `previews.js`.
The line of the catalog tile counts the periodic orbits and the systems of the latest release that was built.
The still of the catalog tile is the catalog tool with `?preview=<branch>`, and the stills and the videos of the DyLAN-licensed tools show the preview of each tool, opened with `?preview`.
They are recorded in Chrome from a build with the DyLAN-licensed tools, by `test/previews.mjs` of the repository of these tools, at 800 by 500 CSS px and a device pixel ratio of 2.
A still is at most 150 kB and a video at most 900 kB.
The info icon of a tile name and of the line of pytycho is positioned absolutely over the end padding of the text before it, hence the icon is never wrapped onto a line of its own.
Each page holds the meta element `tycho-site`, whose content is `SITE_ADDRESS` of `build.py`, i.e. `https://tycho.observer/`.
The Copy link button of the Single object tool copies links on this address in every build, and the copy button of the landing page copies the `pip install pytycho` line, not a link.

## The DyLAN access verification page

The page `access/` is public, and is written in every build.
The step `header` writes one recording for each DyLAN-licensed tool of `TOOLS`, i.e. `access/<folder>.mp4` with `access/<folder>.webp` as its poster, and the tooltip of the tool as its caption.
The recordings are H.264 MP4 files without sound, at 16:10.
Each recording was taken in Chrome from the tool in use, at 1280 by 800 px.
Its poster is its first frame at 640 by 400 px, hence the picture is not changed when the recording starts.
A recording is played once and then rests on its last frame.
A recording is not downloaded before it is played, and it is played only after the check below fails, while it is in view, and unless the person asked for reduced motion.

When the page is opened, one request with `mode: 'no-cors'` is sent to `LICENSED_ADDRESS` of `build.py`, the address of the licensed build on the tailnet of beeson-server.
Tailscale answers this request only on a device that is shared with beeson-server, and the opaque answer is enough.
On an answer, the page is replaced with `<LICENSED_ADDRESS><folder>/`, where the folder is the one of `?for=`, and the fragment of the address is kept, e.g. the `#tyo=` of a member sent from the catalog tool.
A missing `?for=`, or one that is not the folder of a DyLAN-licensed tool, leads to the root of the licensed build, hence the page never leads to an address read from its query.
Without an answer after 4 s, the page shows the button Open with Tailscale ON, which opens the same address without a new check.
The three texts of the status line and the button have reserved places, hence the other parts of the page stay in place between the three states.

## The Object menu of the catalog tool

The Object menu of the catalog tool is the `<tycho-object-menu>` of the runtime, in the title row, and it acts on the current member.
Under Save, Member .tyo writes the member as a `.tyo` file, and Family .tyo writes the object of kind `family` of its branch, i.e. the file `object/<identifier>.tyo` of the release, which `tycho.get` reads.
The catalog saved as HTML holds the family objects of its branches, hence Family .tyo works offline too.
Under Send to, the menu has one entry for each tool of the header that takes an Object, and one for the Object tool.
The address of an entry is the one of the entry of the header, i.e. the tool itself in a build with `--tools`, and otherwise `access/?for=<folder>`.
On a plain click on an entry of a tool, the member is kept in the tab store with `tycho.session.send`, and the tool is opened at this address in the same tab.
The member is not limited in size there.
On a Cmd-click, a Ctrl-click, or a middle click, the tool is opened in a new tab, with the member appended as `#tyo=` and written with `encodeLink` of the runtime.
A link longer than `LINK_LIMIT` of `page.js` is not opened in a new tab, and the member is then sent in the same tab.
The Object tool is opened at `o/#<address>`, in the same tab on a plain click and in a new tab otherwise.
The tools of the header take planar orbits only, hence their entries are disabled in place for a member of a family that leaves the plane z = 0.
In the catalog saved as HTML, the addresses lead to `https://tycho.observer/` through the `<base>` element of the Page.
The menu ends with Copy image and Contribute.

## The pick mode of the catalog tool

A tool opens the catalog in its pick mode with `pickFromCatalog` of the runtime, at `catalog/?pick=<role>&tool=<folder>`.
The keys `system`, `family`, `point`, `branch`, and `member` of the address name the member on which the catalog is opened, where `member` is the index among the drawn members of the branch.
Without them, the catalog is opened on the Lyapunov family of L1 for the role `departure` and of L2 for the role `arrival`, in the system given by `system` or in Earth-Moon, at the middle member of the branch.
For the tool `optimizer`, the families that leave the plane z = 0 are kept in the Family menu, disabled, with a lock before their name and the tooltip "The optimizer fits planar orbits only.".
In the pick mode, the footer of the viewer ends with the button Use as <role>, in the slot `action`, which sends the current member with `returnPick` of the runtime.
The member is sent as an Object together with its system, family, point, branch, and index, which the tool reads with `pickedRef`.
Both are public data of the catalog, hence they are posted to the window that opened the catalog, of any origin, and the catalog is closed.
A tool takes them only from the origin of the catalog, from the window it opened, and in the shape that `returnPick` gives them, so that a tool saved as HTML can pick from the catalog of the site.
Without such a window, the catalog is left for `../<folder>/?role=<role>&system=...&member=...#tyo=...`, where the tool reads the member with `catalogRef`.

## The viewer of the landing page

In the viewer of the landing page, the Earth-Moon L1 halo family is drawn in two panels, one in the rotating frame and one in the inertial frame of the Earth.
The bold orbit is the member of the family in 5:2 resonance with the Moon, i.e. the periodic orbit with the period 4π/5 TU, and its state is `HERO_STATE` of `build.py`.
This orbit is closed in the inertial frame after 5 revolutions, i.e. after 2 sidereal months, and its lowest altitude above the Moon is 26,354 km.
The loop of the clock is these 5 revolutions and lasts 60 s, hence the picture is continuous in both panels where the loop starts again.
The Earth and the Moon are drawn at true size with the maps that are shipped with pytycho.
The Earth is turned about the normal of the orbit plane of the Moon 55 times per loop, where the true count is 54.8, so that its map is also continuous.
The Moon keeps one side toward the Earth.

The step `hero` writes one scene for each shape of window.

| Scene | Window | Panels |
|---|---|---|
| `tall` | Unless the main pointer is a touch screen, at least 1280 px wide, 720 px high, and 1.4 times as wide as high | Side by side, with the inertial frame on the left and the text of the page in front of its lower part |
| `narrow` | At most 760 px wide | Stacked, with the inertial frame on top, drawn at the left in 44% of the width |
| `wide` | Every other window | Side by side, with the rotating frame on the left and the text below the box |

The ratio of the width to the height of the box of each scene is set once, as `--hero-aspect-<scene>` in `site.css`, and the cameras of the scene are framed for it in `build.py`.
The media queries of `site.css` set `--hero-aspect` and `--hero-scene` for the window.
A script of `index.html` shows the scene that `--hero-scene` names, at the load of the page and after every change of the size of the window or of the kind of pointer.

This viewer and the preview of the solar system have the attribute `pagescroll`, described in the [JavaScript API](../docs/api/javascript.md).
The wheel, a scroll on a trackpad, and a drag of one finger over a panel therefore scroll the page until the panel is clicked or tapped.

## Previewing

With `preview.py`, the runtime and the site are built from this checkout, as [Building](#building) describes, and the site is served on this machine at `http://127.0.0.1:8137/`.

```sh
uv run python site/preview.py
uv run python site/preview.py --stop
```

The site is served at the root of the address, as on `https://tycho.observer/`.
Each build is written into a new folder under `~/.cache/tycho-preview/<port>/`, and the server is switched to this folder only after the build is complete, hence an open page is never served a half-built site.
The output of the build is written to `build.log` in the same folder, and the output of the server to `server.log`.
Requests of byte ranges are answered, since Safari plays a video only from a server that answers them.
The server is started in a session of its own, hence it is not stopped when the shell that started it is closed, and a second start replaces it.
Another port is chosen with `--port`.
When Tailscale is running on this machine, the port is also published in the tailnet over HTTPS with `tailscale serve`, and its address is printed below the local one.
The tools of the site that need a secure context work at this address.
The mapping in the tailnet is removed with `--stop`.

## Testing and deploying

In `tests/test_site.py`, the site is built, and every link of its pages is checked to be relative and to point to a file of the output.
The tests that need the icons are skipped while `talk/brand/` is missing.
The bold orbit of the viewer of the landing page is propagated with pytycho, and it is checked to be closed in both frames and to stay above the Moon.
In `web/test/site-page.test.ts`, `site/_build/` is served under a path prefix and the landing page is opened in Chrome in the windows of a desktop, a phone, a phone held sideways, and a tablet held upright and sideways.
The same test builds a public site and a site with three made-up DyLAN-licensed tools with `--sample`, and checks that the parts of the landing page, the catalog tool, and the Single object tool stay in place while the phrase is typed, between the two builds, and while the Tools menu is opened.
On the landing page of the public site, it opens a view of the preview of the solar system, and checks that the file of the view is fetched once and that every part stays in place while its arrays arrive.
On a desktop and on a phone, it plays the tile of the catalog tool and then the video of a DyLAN-licensed tool, and checks that only one tile plays at a time, that the tiles and the solar system stay in place, that the clock of the solar system keeps running, and that a tile stops on a second press, on Escape, and out of the viewport.
On a desktop and on a phone, it scrolls the page with the wheel or with one finger over each panel of each viewer, and checks that the page is scrolled until the panel is pressed and that the camera is moved afterwards.
It opens the page of the solar system and checks that the viewer fills the window below the header.
On a desktop, it opens and closes the More menu, and checks that nothing else moves.
On a desktop and on a phone, it opens the page of the surface maps, and checks that every map is drawn at its own size, that nothing moves while a map loads, and that no two parts overlap.
In `tests/test_site.py`, each card of the surface maps is checked against the file, the list, and the notices that it is written from.
In both builds, it opens the DyLAN access verification page with the address of the tailnet answered, held, or refused through the Fetch domain of the Chrome DevTools Protocol, hence the test never reaches the tailnet.
The window of the desktop is then resized to the one of the phone, and the scene of the phone must be drawn.
This page test is skipped while `site/_build/` is missing.
In `web/test/site-catalog-page.test.ts`, the catalog tool is opened in the same way, from `site/_build/` when it holds the tool, and otherwise from a site that the test builds with `--sample`.
The module of the catalog is tested in `web/test/periodic-orbit-catalog.test.ts`.
In `web/test/periodic-orbit-catalog-page.test.ts`, the catalog tool is saved as HTML from a site built with `--sample`, over a release to which the bifurcations, the pieces, the ends, and the maps of the sample are added, and it is opened in Chrome at the size of a desktop and of a phone.
There, it is also opened with `?preview=<branch>` as the tile of the landing page, for a branch of the release and for one that the release does not have.
In `web/test/preview-page.test.ts`, the saved catalog tool is opened with `?preview`, also in an iframe of a page of the same origin.
In `web/test/catalog-scan.test.ts`, a release is built from the sample with a candidate planted in `earth-moon/lyapunov/L1` and one in `earth-moon/halo/L1/N`, whose mirror image is then a member of `earth-moon/halo/L1/S`.
In the scan of this release, the three members must be printed and the command must fail, and the scan of `spec/catalog/fixture/` must pass.
The catalog tool, the Single object tool, the solar system, and the surface maps of `site/_build/` are fuzzed with Bombadil at a desktop and a phone size, for 30 s each, with the command below.

```sh
npm --prefix web run fuzz -- 30s site
```

The Single object tool is opened with the member `EXAMPLE` of `web/test/site-page.test.ts`.
The properties that hold on every page are kept in `web/scripts/fuzz-spec.mjs`, and those of the solar system in `web/scripts/fuzz-spec-solar-system.mjs`.
The fuzz run is not part of the workflow.
In the workflow `.github/workflows/pages.yml`, the site is built with `--fetch`, and the page tests of the landing page, the catalog tool, and the Single object tool are run on every pull request.
At every push to `main`, the site is also deployed with GitHub Pages, after the scan of the release of the catalog for candidates when the push changes the release or the rule of a candidate.
