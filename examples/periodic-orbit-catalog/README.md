# The periodic orbit catalog

The page of this example is a copy of JPL's [Three-Body Periodic Orbit Catalog](https://ssd.jpl.nasa.gov/tools/periodic_orbits.html) around one `<tycho-viewer>`. How the page and its variant for a slide of a talk are built, and where their input is downloaded from, is described in the docstring of [`build.py`](build.py).

[`catalog.js`](catalog.js) is the part of the page that another page can import. In it are the members of every family branch, the equations of motion of the circular restricted three-body problem (CR3BP), and an integrator. The choice of a family and a member, the units, the text of the CSV files, and the distance of a sketch from the members are in it too. The DOM is not used in it, and nothing is imported. The rest of the page is [`page.js`](page.js) and [`page.css`](page.css).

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
| `Catalog` | The catalog over a parsed container, with `systems`, `families`, `system(id)`, `branches(system, family)`, and `branch(key)`. Each entry of `families` has the flag `planar`, which is true when every member of the family stays in the xy plane. A branch that is the mirror image of another branch is computed from it at its first use. |
| `Branch` | The members of one family branch. Its arrays are `state`, `period`, `jacobi`, `stability`, and `source`, and its methods are `member(i)`, `value(parameter, i)`, `extent(parameter)`, `filter(ranges)`, `orbit(i, options)`, `csv(indices, unit)`, `distance(i, curve)`, `nearest(curve)`, and `search(curve)`. |
| `Slot` | The choice of one branch and of one of its members. The menus of a page are filled from `choices()`, in which only what the catalog has is offered. With `choose(wish)` the slot is moved to the branch nearest to `wish`. The members are filtered with `filter(ranges)`, one of them is made the current member with `pick(i)`, and they are previewed with `spread(count)`. |
| `propagate` | A state propagated over a duration, as described below. `derivative` and `jacobi` are the equations of motion and the Jacobi constant. |
| `units` | The factors and the names of the units of a system, which are the nondimensional DU, DU/TU, and TU, or km, km/s, and days. |
| `statesCsv`, `spread`, `branchName` | The CSV text of a propagated orbit, indices spread evenly over a family, and the name of a branch. |
| `tile(orbit, span)` | One period of an orbit repeated over a longer time, in at most 8192 samples, as described under the sampling. |
| `splineCurve`, `orbitCurve`, `resample`, `curveDistance` | Closed curves in the xy plane and their distance, as described under the sketch test. |
| `TOLERANCE`, `PARAMETERS` | The default tolerance of `propagate`, and the parameters by which members are filtered. |

## Integrator

In `propagate`, a state is propagated with the 5(4) pair of [Dormand and Prince](<https://doi.org/10.1016/0771-050X(80)90013-3>) in adaptive steps. One number is taken as the relative and as the absolute tolerance.

The default tolerance, $10^{-12}$, was chosen from the measurements below. For them, nine members of every branch of JPL's catalog, spread evenly over the branch, were propagated over one period. These are 2430 orbits in the 7 systems. The closure of an orbit is the distance between its first and its last position, in the nondimensional length unit DU, which JPL calls LU. The times were measured in Node on one laptop, and are meant for comparing the rows.

| Tolerance | Steps, mean | Time per orbit, mean | Closure, median | Closure, 99% of the orbits |
| --- | --- | --- | --- | --- |
| $10^{-9}$ | 234 | 0.10 ms | $4.0 \times 10^{-8}$ | $1.3 \times 10^{-5}$ |
| $10^{-10}$ | 340 | 0.15 ms | $3.5 \times 10^{-9}$ | $1.2 \times 10^{-6}$ |
| $10^{-11}$ | 513 | 0.22 ms | $3.2 \times 10^{-10}$ | $9.2 \times 10^{-8}$ |
| $10^{-12}$ | 789 | 0.33 ms | $3.2 \times 10^{-11}$ | $6.9 \times 10^{-9}$ |
| $10^{-13}$ | 1228 | 0.51 ms | $3.7 \times 10^{-12}$ | $1.1 \times 10^{-9}$ |

With $10^{-12}$, 99% of the orbits are closed to less than $10^{-8}$ DU, and the slowest orbit of the sample takes about 3 ms. The largest closure is $10^{-5}$ at every tolerance from $10^{-10}$ on. It is the closure of one member of the Sun-Earth axial family at L5, whose initial state in JPL's data is not closer to a periodic orbit. The value of `jacobi` differs from the Jacobi constant in JPL's data by at most $7 \times 10^{-15}$.

The integrator is also compared with PyDyLAN, whose Dormand-Prince 8(7) method propagated 37 orbits at a tolerance of $10^{-13}$. Of them, 23 are members of JPL's catalog and 14 are members that PyDyLAN added, and all 7 systems are among them. After half a period and after one period, every entry of the state of `propagate` differs from the one of PyDyLAN by less than $3 \times 10^{-10}$. The orbits are in `web/test/periodic-orbit-catalog.pydylan.json`, and the test of the module holds the difference below $10^{-9}$.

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

`curveDistance` returns two numbers. The mean distance is the average of two means, from each point of one curve to the polyline of the other. The largest distance is the larger of the two largest such distances. Both are measured at the points of the two curves only. The largest distance is therefore near the Hausdorff distance of the curves only when both have many points, as the curves of `resample` and `orbitCurve` have. Both distances are independent of the direction and of the first point of a curve.

In `Branch.distance`, the sketch is compared with the orbit of one member, sampled 512 to 1024 times at a tolerance of $10^{-9}$. With a sketch of 256 points, the mean distance of a member from its own curve is below $3 \times 10^{-4}$ DU, and the largest distance below $3 \times 10^{-3}$, for the members of the test.

In `Branch.nearest`, every member of the branch is first compared coarsely, with 48 points of the sketch and 32 to 48 samples of the orbit at a tolerance of $10^{-6}$. The 8 best members are then compared as in `Branch.distance`, and so are the neighbors of the best of them, for as long as a neighbor is nearer. A member that cannot be propagated has infinite distances. When no member of the branch can be propagated, the distances of the returned member are infinite, and a page then names no member.

`Branch.search` is the same search as a generator. It yields after each comparison of a member, with the number of comparisons so far, and it returns what `Branch.nearest` returns. A page runs the generator for about 12 ms at a time, and lets the browser draw a frame between two such runs, so that the playback and the controls stay alive.

For a branch of 1000 members, the search takes 190 to 290 ms in Chrome with the processor slowed down 6 times, on the laptop of the measurements above. The search is slow for the long-period families of a system with a small mass ratio, whose orbits last hundreds of revolutions of the primaries. For the 242 members of the Saturn-Enceladus long-period family at L4, it takes 2.8 s with the same slowdown. In these families, and where the xy curves of distant members of a family almost coincide, another member may be returned in place of the nearest one. The distance of the sketch from the returned member is then within about $10^{-3}$ DU of the smallest distance. In the Saturn-Enceladus family, the xy curves of all members agree within about $10^{-5}$ DU, and the returned member is one of them.

## Bifurcations

In the parameter panel of the page, each tangent bifurcation and each simple fold bifurcation of the family is marked by a small diamond, and its type is shown in its tooltip. The families born at a marked bifurcation are drawn dashed in the same axes, and the axes are fitted to the shown family alone. Each period-doubling bifurcation is marked by a diamond as well. Each period-tripling and period-quadrupling bifurcation is marked by a hollow circle, which is shown only while "Period-tripling and -quadrupling" is ticked in the settings. Each collision, described below, is marked by a cross, whichever the switch. Every marker is drawn at its place. A marker whose center lies under the button of another marker has no button of its own, and the tooltip of this button lists both. A family with two, three, or four times the period starts at such a bifurcation, and the marked family keeps its period. The bifurcations are computed by [`pack.py`](pack.py) from all members of every branch, with [`bifurcations.py`](bifurcations.py), whose docstring describes the method. They are stored in the input of the page, and `build.py` places them among the members that it keeps, without integrating.

I checked the computation against JPL's data and against known bifurcations of the Earth-Moon system. For the 3918 members of the L1 Lyapunov family, the largest computed stability index differs from the index in the input, which is JPL's or PyDyLAN's, by $1.2 \times 10^{-9}$ in the median, relative to it. The L1 and L2 Lyapunov families bifurcate into the L1 and L2 halo families at C = 3.1744 and C = 3.1521, respectively, where JPL's halo families start. They bifurcate into the L1 and L2 axial families at C = 3.0214 and C = 3.0138, and the L1 and L2 vertical families meet the axial families at C = 2.9918 and C = 2.9671.

In the whole catalog, 957 bifurcations are found, and a family born there is found for 94 of them. At most 1000 members of a branch are kept in the page, with all of these bifurcations. The page marks the 118 tangent bifurcations, the 88 folds, and the 210 period-doublings, and it draws a family born there for 92 of them. With the switch, it marks the 287 period-triplings and the 254 period-quadruplings as well. A family born there is found for 2 of the period-triplings. Along a planar family, the in-plane and the out-of-plane index can cross a critical value between the same two members, e.g. along the 3:1 resonant family of the Sun-Mars system, and both crossings are marked. The input also holds 92 collisions, where the two stability indices become equal along a family and turn into a complex pair, or back. The indices meet inside (-1, 1) at the 14 Krein collisions, and outside [-1, 1] at the other 78, and the page marks all of them. They are all on the butterfly families, except one Krein collision on each branch of the L1 halo family of the Earth-Moon system. In a system with a small mass ratio, one stability index of a resonant family stays near 1 along a stretch of the family, e.g. within $10^{-5}$ of 1 for the first 8947 members of the 2:3 resonant family of the Sun-Earth system. A crossing is marked only where the index is farther than $10^{-5}$ from the critical value on both sides of it. Hence the crossings of 1 along such a stretch are not marked. A family that starts at a bifurcation, as the halo families do, is not marked at its first member, since its stability index reaches the critical value there without crossing it. Where an index reaches the critical value and turns back, e.g. where an axial family passes through the Lyapunov family that it is born from, it is not marked either. Members that pass close to the secondary, e.g. in the low prograde families of Mars-Phobos, have monodromy matrices that are not accurate, and their bifurcations are left out.

## Tests

The module is tested in `web/test/periodic-orbit-catalog.test.ts`, and the page in `web/test/periodic-orbit-catalog-page.test.ts`, in a headless Chrome at the size of a desktop and of a phone.
