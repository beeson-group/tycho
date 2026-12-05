# The periodic orbit catalog

The page of this example is a copy of JPL's [Three-Body Periodic Orbit Catalog](https://ssd.jpl.nasa.gov/tools/periodic_orbits.html) around one `<tycho-viewer>`. How the page and its variant for a slide of a talk are built, and where their input is downloaded from, is described below under [Building the page](#building-the-page).

[`catalog.js`](catalog.js) is the part of the page that another page can import. In it are the members of every family branch and their orbits in the circular restricted three-body problem (CR3BP). The choice of a family and a member, the units, the text of the CSV files, and the distance of a sketch from the members are in it too. The DOM is not used in it, and nothing is imported. It propagates orbits with `tycho.propagate` and computes the Jacobi constant with `tycho.jacobi`, from the runtime that is loaded before it. The rest of the page is [`page.js`](page.js) and [`page.css`](page.css). The same three files are the catalog tool of the site, described in `site/README.md`, in which `page.js` reads a release of the catalog in place of the embedded container.

## Importing the module

The catalog is read from a TyCHO data container. `build.py` writes this container as `periodic-orbit-catalog.tyd` next to the page.

```html
<script src="tycho.js"></script>
<script type="module">
  import { Catalog, Slot } from './catalog.js';

  const bytes = new Uint8Array(await (await fetch('periodic-orbit-catalog.tyd')).arrayBuffer());
  const catalog = new Catalog(await tycho.Container.parse(bytes));
  const slot = new Slot(catalog, { system: 'earth-moon', family: 'halo', libr: 1, branch: 'N' });
  slot.filter({ period: [2, 3] });
  slot.pick(slot.members[0]);
  const { time, states } = slot.branch.orbit(slot.member, { maxSamples: 512 });
</script>
```

In a page of one file there is not a second file to import from. `build.py` therefore writes `catalog.js` into the page with the keyword `export` removed, and embeds the container as base64.

## Interface

Every state is `x, y, z, vx, vy, vz` in the nondimensional rotating frame, with the primary at `-mu` and the secondary at `1 - mu` on the x axis, where `mu` is the mass ratio. Every export is documented in a comment above its definition.

| Export | Use |
| --- | --- |
| `Catalog` | The catalog over a parsed container, or over a release of the catalog of TyCHO with `await Catalog.open(root)`, with `systems`, `families`, `system(id)`, `branches(system, family)`, `find(wish)`, and `branch(key)`. The branch of a release is fetched with `await load(key)` before its first use, and `address(key, i)` gives the address of a member in the release. Each entry of `families` has the flag `planar`, which is true when every member of the family stays in the xy plane. A branch that is the mirror image of another branch is computed from it at its first use. |
| `Branch` | The members of one family branch. Its arrays are `state`, `period`, `jacobi`, `stability`, and `source`, and its methods are `member(i)`, `value(parameter, i)`, `extent(parameter)`, `filter(ranges)`, `orbit(i, options)`, `csv(indices, unit)`, `distance(i, curve)`, `nearest(curve)`, and `search(curve)`. |
| `Slot` | The choice of one branch and of one of its members. The menus of a page are filled from `choices()`, in which only what the catalog has is offered. With `choose(wish)` the slot is moved to the branch nearest to `wish`. The members are filtered with `filter(ranges)`, one of them is made the current member with `pick(i)`, and they are previewed with `spread(count)`. |
| `units` | The factors and the names of the units of a system, which are the nondimensional DU, DU/TU, and TU, or km, km/s, and days. |
| `statesCsv`, `spread`, `branchName` | The CSV text of a propagated orbit, indices spread evenly over a family, and the name of a branch. |
| `tile(orbit, span)` | One period of an orbit repeated over a longer time, in at most 8192 samples, as described under the sampling. |
| `splineCurve`, `orbitCurve`, `resample`, `curveDistance` | Closed curves and their distance, in the xy plane or in space, as described under the sketch test. |
| `PARAMETERS` | The parameters by which members are filtered. |
| `FAMILIES`, `librationPoints(mu)` | The names of the families, and the five libration points of a mass ratio, for a release, whose manifest lacks them. |

## Integrator

In `tycho.propagate` of the runtime, and in `propagate` of pytycho, a state is propagated with the 5(4) pair of [Dormand and Prince](<https://doi.org/10.1016/0771-050X(80)90013-3>) in adaptive steps. The relative and the absolute tolerance are equal by default.

The default tolerance, $10^{-12}$ or `INTEGRATOR_TOLERANCE`, was chosen from the measurements below. For them, nine members of every branch of JPL's catalog, spread evenly over the branch, were propagated over one period. These are 2430 orbits in the 7 systems. The closure of an orbit is the distance between its first and its last position, in the nondimensional length unit DU, which JPL calls LU. The times were measured in Node on one laptop, and are meant for comparing the rows.

| Tolerance | Steps, mean | Time per orbit, mean | Closure, median | Closure, 99% of the orbits |
| --- | --- | --- | --- | --- |
| $10^{-9}$ | 234 | 0.10 ms | $4.0 \times 10^{-8}$ | $1.3 \times 10^{-5}$ |
| $10^{-10}$ | 340 | 0.15 ms | $3.5 \times 10^{-9}$ | $1.2 \times 10^{-6}$ |
| $10^{-11}$ | 513 | 0.22 ms | $3.2 \times 10^{-10}$ | $9.2 \times 10^{-8}$ |
| $10^{-12}$ | 789 | 0.33 ms | $3.2 \times 10^{-11}$ | $6.9 \times 10^{-9}$ |
| $10^{-13}$ | 1228 | 0.51 ms | $3.7 \times 10^{-12}$ | $1.1 \times 10^{-9}$ |

With $10^{-12}$, 99% of the orbits are closed to less than $10^{-8}$ DU, and the slowest orbit of the sample takes about 3 ms. The largest closure is $10^{-5}$ at every tolerance from $10^{-10}$ on. It is the closure of one member of the Sun-Earth axial family at L5, whose initial state in JPL's data is not closer to a periodic orbit. The value of `jacobi` differs from the Jacobi constant in JPL's data by at most $7 \times 10^{-15}$.

The integrator is also compared with PyDyLAN, whose Dormand-Prince 8(7) method propagated 37 orbits at a tolerance of $10^{-13}$. Of them, 23 are members of JPL's catalog and 14 are members that PyDyLAN added, and all 7 systems are among them. After half a period and after one period, every entry of the state of `propagate` differs from the one of PyDyLAN by less than $3 \times 10^{-10}$. The orbits are in `web/test/periodic-orbit-catalog.pydylan.json`, and `web/test/cr3bp.test.ts` and `tests/test_cr3bp.py` hold the difference below $10^{-9}$.

## Sampling

The number of samples of `propagate` is the number of accepted steps plus one, raised to `minSamples` and capped at `maxSamples`. With the number of steps plus one, the samples are the initial state and the ends of the steps, which lie close together where the motion is fast.

With another number $n$ of samples, sample $j$ lies at the step position $j s / (n - 1)$, where $s$ is the number of steps. The whole part of the position is a step, and its fraction is the place inside this step. Such a sample is computed with the dense output of the pair, which is of order 4. The last sample is always the state at the end of the last step.

In the page, the orbit of the current member is drawn with 256 to 2048 samples at the default tolerance. Every orbit of the family preview is drawn with 96 to 160 samples at a tolerance of $10^{-9}$.

A page that shows two orbits over the same time repeats the shorter one with `tile`, in at most 8192 samples. Each repeated revolution keeps the same samples of the period, at least 128 of them. At most 63 revolutions are therefore repeated. An orbit whose period is less than a 63rd of the time is repeated 63 times, and it then stays at its initial state in the rotating frame. The page of this example shows one orbit over its own period, without `tile`.

## Sketch test

With the module, a page can test how well the person at the page sketches a member of a planar family. Such a page hides the orbits and turns an xy panel of its viewer into a board, on which the person sketches the member as one closed curve. When the orbits are shown again, the page states the distance of the sketch from this member, and the member of the branch that is nearest to the sketch. The page of this example has no board, and this part of the module is not used in it.

A curve is a flat array of the x and the y of its points, in DU, and its last point is joined to its first. A sketch of the board is turned into a curve with `splineCurve`, and a propagated orbit with `orbitCurve`. With `resample`, a curve is sampled again at equal steps of its length.

```js
const curve = resample(splineCurve(sketch.controlPoints), 256);
const { mean, largest } = branch.distance(slot.member, curve);
const nearest = branch.nearest(curve); // { index, mean, largest }
```

A sketch does not have a z, and it is therefore compared with an orbit in the xy plane. Two orbits are compared in space instead, since a halo orbit and its mirror image across the xy plane have the same xy curve. With the dimension 3, `orbitCurve` keeps the x, the y, and the z of each point, and `curveDistance` measures in space. `resample` takes curves in the xy plane only.

```js
const { mean, largest } = curveDistance(orbitCurve(a, 3), orbitCurve(b, 3), 3);
```

`curveDistance` returns two numbers. The mean distance is the average of two means, from each point of one curve to the polyline of the other. The largest distance is the larger of the two largest such distances. Both are measured at the points of the two curves only. The largest distance is therefore near the Hausdorff distance of the curves only when both have many points, as the curves of `resample` and `orbitCurve` have. Both distances are independent of the direction and of the first point of a curve.

In `Branch.distance`, the sketch is compared with the orbit of one member, sampled 512 to 1024 times at a tolerance of $10^{-9}$. With a sketch of 256 points, the mean distance of a member from its own curve is below $3 \times 10^{-4}$ DU, and the largest distance below $3 \times 10^{-3}$, for the members of the test.

In `Branch.nearest`, every member of the branch is first compared coarsely, with 48 points of the sketch and 32 to 48 samples of the orbit at a tolerance of $10^{-6}$. The 8 best members are then compared as in `Branch.distance`, and so are the neighbors of the best of them, for as long as a neighbor is nearer. A member that cannot be propagated has infinite distances. When no member of the branch can be propagated, the distances of the returned member are infinite, and a page then names no member.

`Branch.search` is the same search as a generator. It yields after each comparison of a member, with the number of comparisons so far, and it returns what `Branch.nearest` returns. A page runs the generator for about 12 ms at a time, and lets the browser draw a frame between two such runs, so that the playback and the controls stay alive.

For a branch of 1000 members, the search takes 190 to 290 ms in Chrome with the processor slowed down 6 times, on the laptop of the measurements above. The search is slow for the long-period families of a system with a small mass ratio, whose orbits last hundreds of revolutions of the primaries. For the 242 members of the Saturn-Enceladus long-period family at L4, it takes 2.8 s with the same slowdown. In these families, and where the xy curves of distant members of a family almost coincide, another member may be returned in place of the nearest one. The distance of the sketch from the returned member is then within about $10^{-3}$ DU of the smallest distance. In the Saturn-Enceladus family, the xy curves of all members agree within about $10^{-5}$ DU, and the returned member is one of them.

## Bifurcations

In the parameter panel of the page, each tangent bifurcation and each simple fold bifurcation of the family is marked by a small diamond, and its type is shown in its tooltip. The families born at a marked bifurcation are drawn dashed in the same axes, and the axes are fitted to the shown family alone. Each period-doubling bifurcation is marked by a diamond as well. Each period-tripling and period-quadrupling bifurcation is marked by a hollow circle, which is shown only while "Period-tripling and -quadrupling" is ticked in the settings. Each collision, described below, is marked by a cross, whichever the switch. Every marker is drawn at its place. A marker whose center lies under the button of another marker has no button of its own, and the tooltip of this button lists both. A family with two, three, or four times the period starts at such a bifurcation, and the marked family keeps its period. The bifurcations are computed by [`pack.py`](pack.py) from all members of every branch, with [`bifurcations.py`](bifurcations.py), by the method described under [Finding the bifurcations](#finding-the-bifurcations). They are stored in the input of the page, and `build.py` places them among the members that it keeps, without integrating.

I checked the computation against JPL's data and against known bifurcations of the Earth-Moon system. For the 3918 members of the L1 Lyapunov family, the largest computed stability index differs from the index in the input, which is JPL's or PyDyLAN's, by $1.2 \times 10^{-9}$ in the median, relative to it. The L1 and L2 Lyapunov families bifurcate into the L1 and L2 halo families at C = 3.1744 and C = 3.1521, respectively, where JPL's halo families start. They bifurcate into the L1 and L2 axial families at C = 3.0214 and C = 3.0138, and the L1 and L2 vertical families meet the axial families at C = 2.9918 and C = 2.9671.

In the whole catalog, 957 bifurcations are found, and a family born there is found for 94 of them. At most 1000 members of a branch are kept in the page, with all of these bifurcations. The page marks the 118 tangent bifurcations, the 88 folds, and the 210 period-doublings, and it draws a family born there for 92 of them. With the switch, it marks the 287 period-triplings and the 254 period-quadruplings as well. A family born there is found for 2 of the period-triplings. Along a planar family, the in-plane and the out-of-plane index can cross a critical value between the same two members, e.g. along the 3:1 resonant family of the Sun-Mars system, and both crossings are marked. The input also holds 92 collisions, where the two stability indices become equal along a family and turn into a complex pair, or back. The indices meet inside (-1, 1) at the 14 Krein collisions, and outside [-1, 1] at the other 78, and the page marks all of them. They are all on the butterfly families, except one Krein collision on each branch of the L1 halo family of the Earth-Moon system. In a system with a small mass ratio, one stability index of a resonant family stays near 1 along a stretch of the family, e.g. within $10^{-5}$ of 1 for the first 8947 members of the 2:3 resonant family of the Sun-Earth system. A crossing is marked only where the index is farther than $10^{-5}$ from the critical value on both sides of it. Hence the crossings of 1 along such a stretch are not marked. A family that starts at a bifurcation, as the halo families do, is not marked at its first member, since its stability index reaches the critical value there without crossing it. Where an index reaches the critical value and turns back, e.g. where an axial family passes through the Lyapunov family that it is born from, it is not marked either. Members that pass close to the secondary, e.g. in the low prograde families of Mars-Phobos, have monodromy matrices that are not accurate, and their bifurcations are left out.

## Tests

The module is tested in `web/test/periodic-orbit-catalog.test.ts`, and the page in `web/test/periodic-orbit-catalog-page.test.ts`, in a headless Chrome at the size of a desktop and of a phone.

## Building the page

JPL's Three-Body Periodic Orbit Catalog, continued with PyDyLAN, as one TyCHO page.

[`build.py`](build.py) reads `periodic-orbit-catalog-input.tyd`, which holds every member of every family branch of the seven systems of the catalog, and thins every branch to at most `MEMBERS` members. It writes the thinned catalog as `periodic-orbit-catalog.tyd` and the page `periodic-orbit-catalog.html` next to `build.py`. It imports only NumPy, pytycho, and the standard library, and it loads `pack.py` and `bifurcations.py` from the same directory.

### Input

Download `periodic-orbit-catalog-input.tyd` from the latest GitHub Release next to `build.py`:

```sh
gh release download --repo beeson-group/tycho --pattern periodic-orbit-catalog-input.tyd --dir examples/periodic-orbit-catalog
```

The file is packed from JPL's answers and the members computed with PyDyLAN. Its layout is described under [Packing the input](#packing-the-input).

### Thinning

By default, the members nearest to equal intervals of arc length in the space of `pack.normalized` are kept. The arc is measured with each step capped at one interval. With `--rule every`, every k-th member is kept. Both rules keep the two ends of a branch. With `--compare KEY`, the script prints which members of the branch `KEY` each rule keeps.

### Page

The page is one HTML file without a template. The script writes into it `page.css`, the thinned catalog as base64, the TyCHO runtime, and one module of `catalog.js` followed by `page.js`, and the body is built by `page.js`. Before it joins the two files, the script removes the keyword `export` from the declarations of `catalog.js` and the import of `./catalog.js` from `page.js`. It stops at any other `import` or `export`. Top-level declarations are checked for shared names at column zero. Destructuring declarations are outside this check.

### Bifurcations

The bifurcations and collisions of every branch are read from its entry in the meta of the input, where `pack.py` stores them. The build of the page DOES NOT integrate. The place `at` of a bifurcation is a fractional index among all members of the branch in the input, and among the kept members in the thinned catalog. `on_kept` describes how one is turned into the other, and which bifurcations are left out.

### Sample

The folder `sample` holds a few of JPL's answers of the Earth-Moon system, trimmed to about 40 members each, whose origin is recorded in `sample/manifest.json`. With `--sample OUT`, the script packs them with `pack.py`, their bifurcations included, and builds a small page from the result into `OUT`, without the input file.

### Slide

With `--slide`, the script writes only `periodic-orbit-catalog-slide.html`, a page for a slide of a talk. Its `<tycho-viewer minimal="slide">` is written in its HTML, so that a host page can set `autoplay` and `noexport` on it. The page does not hold the catalog, the side panel, or `page.js`. The viewer shows the branch `SLIDE` in the colors of the dark page, in the rotating frame. Its camera looks from where the camera of the page looks at first, and it frames the family in a panel of 16:9. The `SLIDE_MEMBERS` members that the page previews are drawn faint. They are taken from the members that the page built with the same `--members` and `--rule` keeps. The current member of the page is drawn bold, with a head that goes around it once in each loop of the clock. The script propagates and samples these members with `propagate` of pytycho, which takes the same steps as the runtime. It reads the colors, the clock, the tolerances, and the numbers of samples from `page.js`.

### Preview

With `--preview`, the script writes `periodic-orbit-catalog-preview.html`, the page that claudiovestini.com shows in a 16:9 iframe. It is the page with `data-preview` on its `<html>` element. The page then hides its title, the settings, the filters, the playback bar, the table, the detailed information, and the line between the columns, and its viewer plays on load as a kiosk viewer that keeps its panel headers. The preview is shown in the dark theme, whatever the theme of the system. Below 1000 px, the four menus are shown in one row without their labels, above the viewer. With `--sample OUT`, the preview is written from the answers in `sample/`.

## Packing the input

Packs JPL's Three-Body Periodic Orbit Catalog, and the members that continue it, into one TyCHO data container.

[`pack.py`](pack.py) reads the answers that `fetch.py` keeps, one JSON file per family branch, and writes `periodic-orbit-catalog-input.tyd` next to `pack.py`. This file is attached to the GitHub Release, and `build.py` reads it:

```sh
uv run python examples/periodic-orbit-catalog/pack.py --jpl examples/periodic-orbit-catalog/data/jpl --added FOLDER
```

With `--added FOLDER`, the members that PyDyLAN computed past the ends of JPL's families are attached. One JSON file is read per continued branch, named as JPL's answer. The answer must contain members of the same branch. For each end, the file gives the index of the starting row in JPL's answer, the reason why the family ends, and the added members. The reason is a short phrase, and its detail is written in sentences. The page shows both. The starting row must map to the first or last member in the packer's order. Each end can be continued once. If the branch has one member, the first continuation in the file goes at the first end and the second at the last. The added members run outward from the starting row. Without `--added`, only JPL's members are packed.

### Order

JPL sorts the members of a family by the Jacobi constant. Where this constant has a turning point along the family, two parts of the family are interleaved in this order. Every branch is therefore ordered along the family curve, in the normalized space of `normalized`. The members are joined by a minimum spanning tree, and the longest path of this tree is taken, with every member off this path inserted where it lengthens the path the least. Where a family has a gap, this path can enter a piece of the family in its middle, hence a stretch between two jumps (see `jumps`) is reversed while this shortens the path. Of this path and JPL's order, untangled in the same way, the shorter one is kept. It starts at the end that comes first in JPL's data. The branch is split at every long step that turns away from its neighbors.

### Duplicates

A member whose Jacobi constant, period, and state agree with an earlier member within `DUPLICATE` is removed. A member that agrees with the mirror image of another one in the xy plane is a second initial state of the same orbit, and of the two the one with the larger `vz` is kept.

### Mirror images

The southern halo, butterfly, and dragonfly branches are reflected in the xy plane. The families of L5 are reflected in the xz plane with time reversed. A branch is computed from its partner when their JPL members match under reflection within the mirror tolerances. Every orbit of the families reflected in the xy plane is its own mirror image in the xz plane, with time reversed. A southern branch is also computed from its partner when its JPL members match the partner reflected in the xz plane within `MIRROR`. Its JPL members are then the northern orbits, as in JPL's answer for the southern L1 halo family of Saturn-Titan. The added members and end reasons of a mirrored branch are those of its partner.

### Bifurcations

The bifurcations and collisions of every branch, and the families born at each bifurcation, are computed from all its members with `bifurcations.py`, by the method described under [Finding the bifurcations](#finding-the-bifurcations). They are written into the entry of the branch in the meta, as `bifurcations`. The place `at` of a bifurcation is a fractional index among all members of the branch. The script runs the integrations in a pool of processes. For the whole catalog, they take about 25 minutes on a laptop with 18 cores.

### Layout

Every stored branch has a key `<system>/<family>[/L<n>][/<branch>]`. Its members are stored in the order of continuation in the arrays `<key>/state` (float64, n by 6, in the nondimensional rotating frame), `<key>/period`, `<key>/jacobi`, and `<key>/stability` (float64), and `<key>/source` (uint8, 0 for JPL and 1 for PyDyLAN). The systems, the families, and every branch, mirrored ones included, are described in the object `catalog` of the meta. The SHA-256 of every answer of JPL is kept in its object `answers`.

The script imports only NumPy, pytycho, and the standard library, and it loads `bifurcations.py` from the same directory.

## Fetching JPL's answers

Downloads JPL's Three-Body Periodic Orbit Catalog, one request at a time, and keeps every answer as a file.

The catalog is served by the API `https://ssd-api.jpl.nasa.gov/periodic_orbits.api` of NASA/JPL Solar System Dynamics, which is documented at `https://ssd-api.jpl.nasa.gov/doc/periodic_orbits.html`. [`fetch.py`](fetch.py) asks for every family branch of the seven systems, i.e. for 294 answers of about 160 MB together. Each answer is written unchanged to `<cache>/<system>_<family>[_L<point>][_<branch>].json`. A file that is already in the cache is not asked for again, hence a run that was stopped continues where it ended. The address, the time of the download, the member count, and the SHA-256 of every answer are written to `<cache>/manifest.json`. An answer missing from the manifest is recorded using the modification time of its cached file.

The rules that JPL sets for its APIs are kept. One request is sent at a time, with a pause between two requests. After an error the script waits, at first for 10 s and then twice as long each time, and it stops after five errors in a row. It stops at once when the API refuses a request as bad (status 400), and it does not keep this answer. The User-Agent header names `fetch.py`, the version of pytycho, and the address of the TyCHO repository. A person who runs the script may add a contact with the environment variable `TYCHO_FETCH_CONTACT`, whose value is appended to the header. The page of the example never calls the API.

The script imports only pytycho, for its version, and the standard library:

```sh
uv run python examples/periodic-orbit-catalog/fetch.py
```

Python checks the certificate of the API against the certificate bundle of the system. Where this bundle lacks the root of the certificate, as it did on macOS 27 in December 2026, the script stops and says so. The bundle of the package certifi has this root, and Python reads the path of another bundle from the environment variable `SSL_CERT_FILE`:

```sh
SSL_CERT_FILE=$(uv run --with certifi python -m certifi) uv run --with certifi python examples/periodic-orbit-catalog/fetch.py
```

## Finding the bifurcations

The bifurcations and collisions of the family branches of the periodic orbit catalog, for the parameter panel of its page.

This module is imported by `pack.py`, which calls `find` once per system with all members of every branch, and stores the result in the input of `build.py`. The module imports only NumPy.

### Monodromy

The state of every member and its state transition matrix are integrated over one period in the circular restricted three-body problem (CR3BP), with the 5(4) pair of Dormand and Prince in adaptive steps. The members of a branch are integrated together, each with its own steps, in the time divided by the period. The state transition matrix after one period is the monodromy matrix.

### Stability indices

The eigenvalues of the monodromy matrix are a trivial pair, 1 twice, and two pairs of a value and its reciprocal. Each of the two nontrivial pairs gives one stability index, half the sum of its two values. The right eigenvector of the trivial pair is the vector field at the initial state, and its left eigenvector is the gradient of the Jacobi constant. The errors of the integration move the trivial pair off 1 along both, and most of all along a near-Keplerian family. The monodromy matrix is therefore projected off both, which leaves its nontrivial eigenvalues and two zeros. Both indices are computed from the traces of the projected matrix and of its square, as in the stability diagram of [Broucke 1969](https://doi.org/10.2514/3.5267), without eigenvalues. Of a member of a planar family, the monodromy matrix has two decoupled blocks, in the plane and out of it. Where the two indices are near each other, the errors of the integration can turn them into a complex pair. The indices of a planar member are therefore taken from the two blocks (see `indices` in `bifurcations.py`).

### Crossings

A bifurcation is found where one of the two indices crosses one of the critical values of `CRITICAL` along a branch. The product of the differences of both indices from the critical value changes its sign there, and it is followed in place of the two indices. The two indices of a planar member are real, and along a near-Keplerian family both can cross a critical value between the same two members, where the product keeps its sign. Each index of a planar member is therefore followed on its own, with its difference from the critical value in place of the product. Along a near-Keplerian family, an index can stay on 1 within the error of the integration, and the sign of the product is then noise. A member is therefore on a side of the critical value only when its product is farther from zero than `NOISE` times the scatter of the product along the branch (see `scatter` in `bifurcations.py`). The error of such an index also drifts slowly along the family, which the scatter does not show. A member is therefore on a side only when its index nearer to the critical value is also farther than `DEPTH` from it. An index that reaches the critical value and turns back, as where a family passes through the family it is born from, then stays on one side. A crossing is found between two members on opposite sides with no member on a side between them, so a crossing that is shallower than the noise or than `DEPTH` is not found. The place of the crossing is a fractional index along the branch, interpolated linearly in the product between the two neighboring members where its sign changes. A crossing of a critical value other than 1 is left out where the index that crosses changes by more than `COARSE` between these two members (see `step` in `bifurcations.py`), since the members are too far apart to place it. A tangent bifurcation where the Jacobi constant turns along the family is a fold. Crossings over a gap between two pieces of a branch are left out. Of a run of crossings of one type, each within `MERGE` members of the one before, only the first is kept. The catalog gives one stability index for every member (see `catalog_index` in `bifurcations.py`). A member for which the same index, computed from its monodromy matrix, differs from the catalog by more than `AGREEMENT` is left out, since its monodromy matrix is not accurate.

### Collisions

A nontrivial pair of eigenvalues is elliptic when its index is inside (-1, 1), i.e. when both eigenvalues are on the unit circle, and hyperbolic when its index is outside [-1, 1]. The two nontrivial pairs collide where the two indices become equal, and turn from two real indices into a complex pair or back. The square of half the difference of the two indices is real. It is positive for two real indices and negative for a complex pair, and it is followed in place of the two indices, as the product is followed at a crossing. Along a near-Keplerian family, the errors of the integration make the two indices a complex pair with a tiny imaginary part. A member is therefore on a side only when half the difference is larger than `COLLISION` in size. The indices of a planar member are real, so its in-plane and out-of-plane indices pass each other without a collision. At a collision, both indices are equal to half their sum, which is interpolated linearly to the place of the collision. Where half the sum is inside (-1, 1), two elliptic pairs collide, and the collision is a Krein collision, of the type `krein`. Otherwise two hyperbolic pairs collide, and the collision is of the type `hyperbolic`. Collisions are placed, and runs of collisions of one type are kept as their first, as crossings are. No family is born at a collision.

### Families

At a period-multiplying bifurcation of multiple n, a family with about n times the period starts, and the followed family keeps its period. The families born at a bifurcation of multiple n are the other branches of the same system with a member that lies on the bifurcating orbit within `MATCH[n]`, and whose period is n times its period within the relative `PERIOD`. Near the bifurcation, the members of a born family differ from the bifurcating orbit more in their state than in their period, so `PERIOD` is tighter than the bound in the state of a tangent bifurcation. The bounds in the state of the multiples 2 to 4 are tighter, since many families of the catalog have a period near a multiple of another one. The bifurcating orbit is the orbit of the member nearest to the crossing. The distance of a state from the orbit is taken in the position and in the velocity, each divided by its largest range over the orbit. Where a planar member crosses with its out-of-plane index (see `indices` in `bifurcations.py`), the born family leaves the plane, and only spatial branches are born there. Where it crosses with its other index, only planar branches are born. A branch that is the mirror image of another one is tested with its mirrored states, and it is not born at the bifurcations of this other branch. A fold where a family is born is a tangent bifurcation.
