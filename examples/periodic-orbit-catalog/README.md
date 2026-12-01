# The periodic-orbit catalog

The page of this example is a copy of JPL's [Three-Body Periodic Orbit Catalog](https://ssd.jpl.nasa.gov/tools/periodic_orbits.html) around one `<tycho-viewer>`. How the page is built, and where its input is downloaded from, is described in the docstring of [`build.py`](build.py).

[`catalog.js`](catalog.js) is the part of the page that another page can import. In it are the members of every family branch, the equations of motion of the circular restricted three-body problem (CR3BP), an integrator, the choice of a family and a member, the units, and the text of the CSV files. The DOM is not used in it, and nothing is imported. The rest of the page is [`page.js`](page.js) and [`page.css`](page.css).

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
  slot.select(slot.members[0]);
  const { time, states } = slot.branch.orbit(slot.member, { maxSamples: 512 });
</script>
```

In a page of one file there is not a second file to import from. `build.py` therefore writes `catalog.js` into the page with the keyword `export` removed, and embeds the container as base64.

## Interface

Every state is `x, y, z, vx, vy, vz` in the nondimensional rotating frame, with the primary at `-mu` and the secondary at `1 - mu` on the x axis, where `mu` is the mass ratio. Every export is documented in a comment above its definition.

| Export | Use |
| --- | --- |
| `Catalog` | The catalog over a parsed container, with `systems`, `families`, `system(id)`, `branches(system, family)`, and `branch(key)`. A branch that is the mirror image of another branch is computed from it at its first use. |
| `Branch` | The members of one family branch. Its arrays are `state`, `period`, `jacobi`, `stability`, and `source`, and its methods are `member(i)`, `value(property, i)`, `extent(property)`, `filter(ranges)`, `orbit(i, options)`, and `csv(indices, unit)`. |
| `Slot` | The choice of one branch and of one of its members. The menus of a page are filled from `choices()`, in which only what the catalog has is offered. With `choose(wish)` the slot is moved to the branch nearest to `wish`. The members are filtered with `filter(ranges)`, selected with `select(i)`, and previewed with `spread(count)`. |
| `propagate` | A state propagated over a duration, as described below. `derivative` and `jacobi` are the equations of motion and the Jacobi constant. |
| `units` | The factors and the names of the units of a system, which are nondimensional or km, km/s, and days. |
| `statesCsv`, `spread`, `branchName` | The CSV text of a propagated orbit, indices spread evenly over a family, and the name of a branch. |
| `TOLERANCE`, `PROPERTIES` | The default tolerance of `propagate`, and the properties by which members are filtered. |

## Integrator

In `propagate`, a state is propagated with the 5(4) pair of [Dormand and Prince](<https://doi.org/10.1016/0771-050X(80)90013-3>) in adaptive steps. One number is taken as the relative and as the absolute tolerance.

The default tolerance, $10^{-12}$, was chosen from the measurements below. For them, nine members of every branch of JPL's catalog, spread evenly over the branch, were propagated over one period. These are 2430 orbits in the 7 systems. The closure of an orbit is the distance between its first and its last position, in nondimensional length units. The times were measured in Node on one laptop, and are meant for comparing the rows.

| Tolerance | Steps, mean | Time per orbit, mean | Closure, median | Closure, 99% of the orbits |
| --- | --- | --- | --- | --- |
| $10^{-9}$ | 234 | 0.10 ms | $4.0 \times 10^{-8}$ | $1.3 \times 10^{-5}$ |
| $10^{-10}$ | 340 | 0.15 ms | $3.5 \times 10^{-9}$ | $1.2 \times 10^{-6}$ |
| $10^{-11}$ | 513 | 0.22 ms | $3.2 \times 10^{-10}$ | $9.2 \times 10^{-8}$ |
| $10^{-12}$ | 789 | 0.33 ms | $3.2 \times 10^{-11}$ | $6.9 \times 10^{-9}$ |
| $10^{-13}$ | 1228 | 0.51 ms | $3.7 \times 10^{-12}$ | $1.1 \times 10^{-9}$ |

With $10^{-12}$, 99% of the orbits are closed to less than $10^{-8}$ length units, and the slowest orbit of the sample takes about 3 ms. The largest closure is $10^{-5}$ at every tolerance from $10^{-10}$ on. It is the closure of one member of the Sun-Earth axial family at L5, whose initial state in JPL's data is not closer to a periodic orbit. The value of `jacobi` differs from the Jacobi constant in JPL's data by at most $7 \times 10^{-15}$.

## Sampling

The samples of `propagate` are the ends of the accepted steps, which lie close together where the motion is fast. With `maxSamples`, every k-th end is kept, for the smallest k that fits, and the last end is always kept. With `minSamples`, every step is cut into equal parts by the dense output of the pair, which is of order 4.

In the page, the selected orbit is drawn with 256 to 2048 samples at the default tolerance. Every orbit of the family preview is drawn with 96 to 160 samples at a tolerance of $10^{-9}$.

## Tests

The module is tested in `web/test/periodic-orbit-catalog.test.ts`, and the page in `web/test/periodic-orbit-catalog-page.test.ts`, in a headless Chrome at the size of a desktop and of a phone.
