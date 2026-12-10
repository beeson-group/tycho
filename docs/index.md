# TyCHO

TyCHO, the Typed Celestial HTML Observer, turns trajectories computed elsewhere into pages.
A page is one HTML file with an animated, interactive picture of them, e.g. an orbit family in a rotating frame next to an inertial one.

A Python script declares what a page shows as a scene over NumPy arrays.
The pieces of a scene are defined in the [glossary](glossary.md).

- Trajectory sets hold the trajectories, i.e. sequences of samples, each of which may carry channels such as the time.
- Bodies are named points, e.g. the primary and the secondary.
- Frames form a tree, in which every frame but the root is defined against its parent.
- Inputs are the values that the person at the page can change.
- The clock is the time of the animation, shared by every panel.
- A panel is one picture, with its own frame, camera, reference trajectory, and layers.
  One declared panel may be shown several times, e.g. in two frames.
- Controls change the inputs and the clock, and readouts show current values.

The runtime only rotates, scales, and translates points, and blends linearly between stored samples.
It does not integrate equations of motion, hence every number on screen comes from the library that computed the trajectory.
The one exception are [periodic orbits](guide/periodic-orbits.md) of the circular restricted three-body problem, which pytycho and the runtime propagate from an initial state and a period.
The runtime and the data are inlined, so a page works offline, inside an iframe, and on a reveal.js slide.

## Two packages

| Package | Registry | Contents |
|---|---|---|
| `pytycho` | PyPI | The `Scene` builder, the data container, and the HTML writer |
| `@beeson-group/tycho` | npm | The validator, the evaluator, and the `<tycho-viewer>` element, as an ES module and as a classic script |

Most users need only `pytycho`, since each page it writes carries the runtime.
The npm package is for putting the viewer on a website or in an application.
Both are released together, at version {{ version }} for this documentation.

## Where to start

::::{grid} 1 2 2 3
:gutter: 3

:::{grid-item-card} Quickstart
:link: quickstart
:link-type: doc

You install pytycho, write the minimal scene, and build the Broucke example.
:::

:::{grid-item-card} How-to pages
:link: guide/thinning
:link-type: doc

[Thinning](guide/thinning.md) makes a page smaller.
Embedding and video export are explained in [the page](guide/html.md).
:::

:::{grid-item-card} Gallery
:link: gallery
:link-type: doc

The gallery shows the pages of the examples, from Broucke's periodic orbits to the map from the s-plane to the z-plane.
:::

:::{grid-item-card} Scene reference
:link: reference
:link-type: doc

Every key of a scene is described, from the JSON Schema.
:::

:::{grid-item-card} API
:link: api/index
:link-type: doc

The Python API and the JavaScript API of the viewer are documented.
:::

:::{grid-item-card} Glossary
:link: glossary
:link-type: doc

The glossary defines the words that TyCHO uses in a narrower sense than everyday English.
:::

:::{grid-item-card} Scene format
:link: format
:link-type: doc

The scene format gives the layout of the data container and every rule that an error names.
:::

:::{grid-item-card} Objects
:link: objects
:link-type: doc

An object is an entry of a catalog, e.g. a periodic orbit, exchanged as a `.tyo` file or a link under an identifier computed from its recipe.
:::

:::{grid-item-card} Agents
:link: agents
:link-type: doc

You install the agent skill, with which a coding agent writes scenes.
:::
::::

```{toctree}
:hidden:

Quickstart <quickstart>
Thinning <guide/thinning>
Periodic orbits <guide/periodic-orbits>
The page <guide/html>
Gallery <gallery>
Scene reference <reference>
Scene format <format>
Objects <objects>
Catalog <catalog>
API <api/index>
Glossary <glossary>
Agents <agents>
Changelog <changelog>
```
