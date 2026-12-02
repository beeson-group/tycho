# JavaScript API

The npm package `@beeson-group/tycho` is the browser runtime, which has three parts.
The validator reads and checks `scene.tys` and `data.tyd`.
The evaluator computes what each panel draws, and it is pure, meaning that its result depends only on its arguments.
The `<tycho-viewer>` element, called the viewer below, is the custom HTML element that shows a scene on a page.
Every page that pytycho writes already carries the runtime inline.
The package thus serves to put the viewer in a page or an application that you build, or to read and evaluate scenes in JavaScript.

## Bundles

| File | Format | Import |
|---|---|---|
| `dist/tycho.esm.js` | ECMAScript (ES) module | `@beeson-group/tycho` |
| `dist/tycho.js` | IIFE (immediately invoked function expression), a classic script that defines the global `tycho` | `@beeson-group/tycho/iife` |

Both bundles are minified (compacted without changing what the code does) for ES2022, the 2022 edition of ECMAScript.
They include the MIT-licensed three.js, which draws the panels with WebGL, and mp4-muxer, which packs an exported video into an MP4 file.
Consequently, the package does not have runtime dependencies, and installing it does not pull in any other package.
Every bundle starts with a comment listing the bundled packages, whose notices are in `NOTICE` and `THIRD_PARTY_NOTICES.md`.
The IIFE is the file that pytycho inlines into its pages, and its global `tycho` carries the same exports as the ES module.

Loading either bundle registers the viewer wherever the browser supports custom elements.
The browser then builds a viewer for every `<tycho-viewer>` tag on the page.
Node.js, which runs JavaScript outside a browser, does not have custom elements.
Importing either bundle there does not register anything or throw, hence the validator and the evaluator can run in tests.

## Importing

A bundler is a build tool that packs the modules of an application into files for the browser.
With a bundler, install the package and import it as below.

```sh
npm install @beeson-group/tycho
```

```js
import '@beeson-group/tycho';                                  // registers <tycho-viewer>
import { Container, evaluate, validate } from '@beeson-group/tycho';
```

A page without a bundler loads the runtime as a module from a content delivery network that serves npm packages.
The version is fixed in the URL, since before version 1.0 a new minor version may break the scene format.
The URLs below load version {{ version }}, the version of this documentation.

{{ '```html\n<script type="module" src="https://cdn.jsdelivr.net/npm/@beeson-group/tycho@' ~ version ~ '/dist/tycho.esm.js"></script>\n```' }}

The page can also load the runtime as a classic script, which is a `<script>` element without `type="module"`.
This bundle registers the viewer like the ES module, and it also defines `tycho` on `window`.

{{ '```html\n<script src="https://cdn.jsdelivr.net/npm/@beeson-group/tycho@' ~ version ~ '/dist/tycho.js"></script>\n```' }}

## The element

```html
<tycho-viewer>
<script type="application/octet-stream" data-tycho="scene" data-encoding="base64">eyJmb3JtYXQiOi...</script>
<script type="application/octet-stream" data-tycho="data" data-encoding="base64">VFlDRAEAAAA...</script>
</tycho-viewer>
```

| Attribute | Value |
|---|---|
| `scene` | a URL of `scene.tys`, or a CSS selector of a block, i.e. of a `<script type="application/octet-stream">` element holding `scene.tys` as base64 text. The browser treats a script of this type as data and does not run it |
| `data` | a URL of `data.tyd`, or a CSS selector of such a block |
| `theme` | `dark` or `light`, a built-in palette that replaces the theme of the scene. The viewer follows a later change of this attribute |
| `autoplay` | present or absent, whatever its value. When present, the viewer plays once the scene is loaded and the element is visible |
| `kiosk` | present or absent, whatever its value. When present, the viewer hides every control and plays as with `autoplay`, which suits a slide, and it neither restores nor stores the state |
| `minimal` | present or absent. When present, the viewer hides the Add panel group, the camera switch and the icons of the panel headers apart from the pencil of [a board](#the-board), the frame and rate readouts, the View group, and Export, while the title, the controls of the scene, play, the scrubber, and the speed menu stay. This suits a slide on which the controls of the scene are worked by hand. With the value `panels`, the Add panel group, the camera switch, and the icons of the panel headers stay as well, for a slide on which panels are added by hand. With the value `slide`, the View group stays while the playback speed selector and step navigation are hidden |
| `noexport` | present or absent, whatever its value. When present, the footer does not show the Export video capsule, which suits a page that is not meant for videos. The viewer follows a later change of this attribute, which cancels an export started from the removed capsule. The method `exportVideo` stays available to scripts |
| `board` | the id of a declared panel with a 2d camera. Every panel that shows this declared panel has a pencil button in its header, with which the person at the page draws sketches on the panel, as described under [The pencil](#the-pencil). The attribute is ignored when the scene does not have this declared panel, and when the camera of the declared panel is a 3d camera |

The viewer takes each file from its child block marked `data-tycho="scene"` or `data-tycho="data"`, else from the attribute, else from the block with the id `tycho-scene` or `tycho-data`.
A page can thus hold several viewers, each with its child blocks.
Under `prefers-reduced-motion: reduce`, neither `autoplay` nor `kiosk` starts the clock, and the controls still work.

The `data-encoding` of each script is `base64`, which is the default and the only encoding, since the arrays of the container are already compressed.
The viewer inflates (decompresses) these arrays with the browser's `DecompressionStream`.

The viewer looks up the selectors first in its root node, which is the document or the shadow root that contains it, and then in the document.
A shadow root is the hidden subtree of another custom element, in which the viewer may be placed.
The scripts may come after the element, since a viewer that connects while the document is still loading waits until the whole document has been parsed.

Apart from `theme`, the attributes are read once, when the element connects, which happens when it is inserted into the document.
A later change of an attribute does not load another scene, and the method `load` below serves for this instead.
Since the viewer fills its CSS box (the rectangle that the layout of the page gives it), it must be given a size.
The pages written by pytycho give it one with `tycho-viewer { display: block; width: 100%; height: 100%; }`.

The custom properties `--tycho-background`, `--tycho-foreground`, and `--tycho-grid` of the host take precedence over the theme.
The custom property `--tycho-sketch` of the host is the color in which [a board](#the-board) paints sketches and pulls.
Without it, they are painted in the orange accent color of the controls.
A page that draws its own trajectories in this orange sets the property to another color.
The custom property `--tycho-accent-2` of the host replaces the violet of what the pointer or the keyboard touches, e.g. a dragged panel handle and its drop marker.
The viewer draws text in this color as well, and the tint of the drop marker is the color at 16% opacity.
The viewer reads the custom properties of the host again when the `theme` attribute changes, hence a page may set one value for each theme, e.g. under the selector `tycho-viewer[theme="light"]`.
Text in HTML inherits the font of the host, and text that the viewer draws on a canvas is set in `--tycho-font` when this property is set.
A video export uses the same fonts as the page.
The clock runs only while the element intersects the viewport and the page is visible, and it resumes from where it paused.
A key that the viewer uses does not reach the page, so that a deck does not also navigate.

The element is a `TychoViewerElement`, with the methods and properties below.

| Member | What it does |
|---|---|
| `load(sceneText, dataBytes)` | loads a scene from the text of `scene.tys` and the bytes of `data.tyd`, in place of the attributes, and returns a promise that resolves once the scene or its error shows. A load begun later takes precedence over one still decoding, whose result is then dropped |
| `loadArrays(scene, arrays, options)` | shows a scene from typed arrays in memory, in place of the scene shown, as described under [Arrays in memory](#arrays-in-memory). It returns a promise that resolves once the viewer holds the scene, and that is rejected with a `TychoError` for a scene or arrays that break a rule |
| `updateArrays(arrays)` | replaces the named arrays of a scene that `loadArrays` showed, and keeps the state and the view of each panel |
| `state` | the current state snapshot (rule `state` of the spec), which holds the shown panels and their layout, the camera that was chosen with the camera switch of a panel, the values of the inputs, and the clock channel. It is `null` before a scene loads |
| `setInput(id, value, panel)` | sets the value of an input, as a control of the viewer does, without the event `tycho-input`, as described under [Inputs](#inputs) |
| `play()`, `pause()` | starts and stops the clock, and does not do anything before a scene loads |
| `playing` | whether the clock is set to run, which stays true while the clock waits for the element to be shown |
| `reset()` | returns to the initial state of the scene, removes the sketches of every [board](#the-board), and discards the stored state |
| `fitAll()` | returns every panel with camera keyframes to its keyframes (rule `camera-keyframes`), shows every member in each parameter panel, and fits the camera of every other panel to what the panel draws, panning and zooming it until its content fills it |
| `exportVideo(options)` | records a video of the current state, as described below |
| `seek(t)` | shows time `t` of the timeline, in seconds, paused (rule `timeline` of the spec) |
| `steps` | the steps of the scene, `{id, at, label}` in order of time, i.e. its named times for a presentation (rule `steps`) |
| `goto(step)` | shows a step, given by its id or its index, paused, and throws for a step the scene does not have |
| `playTo(step)` | plays from the time shown and pauses at the time of a step. A step behind the time shown is reached in the next loop |
| `next()`, `previous()` | plays to the next step, or shows the step before the time shown, and returns its id, or `null` when there is none |
| `countDraw(now)` | counts a draw of the page over the viewer in the frame rate, as described below |
| `time`, `currentStep` | the time shown in seconds, and the id of the last step at or before it |

The viewer fires the event `tycho-step` when playback reaches a step, with `detail: {id, index, at}`, and the event bubbles out of a shadow root.
A slide deck that advances a scene one step per click, e.g. on the fragments of a reveal.js slide, calls `next()` on each click, and `goto()` when the deck jumps to a slide.

```js
const viewer = document.querySelector('tycho-viewer');
viewer.addEventListener('tycho-step', (ev) => console.log(`reached ${ev.detail.id} at ${ev.detail.at} s`));
document.querySelector('#next').addEventListener('click', () => viewer.next());
```

Every draw of the viewer is counted in the frame rate of the Playback group, during playback and outside it, e.g. during a drag of a camera, of a slider, or on a colorbar.
A page that draws over the viewer, e.g. on a canvas over the panel area, counts each of its draws in the rate with `countDraw(now)`, where `now` is the time given to its callback of `requestAnimationFrame`.
A time at or before the last counted draw is not counted, hence a frame drawn by both the page and the viewer is counted once.
The viewer fires the event `tycho-fps` when the text of the rate changes, with `detail: {drawn, late, refresh}`, and with `detail: null` once a second has passed without a draw.
The rate is shown after about a second of draws.
The event bubbles out of a shadow root, as `tycho-step` does, and it is fired under `minimal` and `kiosk` as well, under which the rate is hidden.
A page that hides the Playback group can thus show the rate in a strip beside the viewer.

| Key | Value |
|---|---|
| `drawn` | the draws presented in the last second |
| `late` | the draws during playback that came more than half a refresh interval after the draw before, and 0 outside playback, where draws are made on demand, e.g. at each move of a drag |
| `refresh` | the refresh interval of the display in milliseconds, estimated from the draws of the last second |

The TypeScript type of the detail is exported as `FrameReport`.

```js
const rate = document.querySelector('#rate');
viewer.addEventListener('tycho-fps', (ev) => (rate.textContent = ev.detail === null ? '–– fps' : `${ev.detail.drawn} fps`));
```

A scene can also be fetched over the network rather than embedded in the page, and then passed to `load`, as below.

```js
import '@beeson-group/tycho';

const viewer = document.querySelector('tycho-viewer');
const [scene, data] = await Promise.all([
  fetch('scene.tys').then((r) => r.text()),
  fetch('data.tyd').then((r) => r.arrayBuffer()),
]);
await viewer.load(scene, new Uint8Array(data));
```

A scene that cannot be read shows its error in place of the panels, with the name of the rule it breaks.
The warnings of `validate` go to the console with the prefix `TyCHO:`.
A warning reports a problem that does not stop the scene from being drawn, e.g. an unknown key, which a validator ignores.

The viewer keeps the state in the browser's local storage, the storage that a site keeps in the browser across visits.
The key of a stored state is built from a hash of `scene.tys` (a short code computed from its text), so that a state saved for one scene is not applied to another.
Two pages of the same scene on one site therefore share their state.
A stored state is repaired against the scene before use, and only the parts that do not fit the scene are dropped.

The class is exported as `TychoViewerElement`, for a type annotation or an `instanceof` check.
The function `define(tag = 'tycho-viewer')` registers the element under another name when the default name is taken.
It does not do anything when an element of this name is already defined, or where custom elements do not exist.

## Inputs

A page can learn which value the person at the page gave to an input, and it can set the value of an input.
A page that computes what it shows needs both, e.g. to integrate the orbit of the member of a family that the person selected on a colorbar.

The viewer fires the event `tycho-input` when a control of the viewer changes the value of an input, with `detail: {id, value, panel}`.
The event bubbles out of a shadow root, as `tycho-step` does.

| Key | Value |
|---|---|
| `id` | the id of the input |
| `value` | the new value, which is a number for an input of kind `parameter` or `number`, a string for a choice, a boolean for a toggle, and an array of `[x, y]` pairs for an input of kind `points_2d` |
| `panel` | the key of the shown panel in `state.panels` for an input that is kept per panel, and `null` for a shared input |

The TypeScript type of the detail is exported as `InputDetail`.

The controls are the sliders, the tabs and the menus of the choices, the toggles, the pole-zero pad, the colorbars, the parameter panels, the keys that move a slider, and the Reset scene button.
The event is fired once for each input whose value changed, when `state` already has the new value.
A control that leaves the value as it is, e.g. a click on the tab that is selected, does not fire the event.
The Reset scene button fires the event for each input whose value it changed, in the panels that are shown before and after the reset.
During a drag on a colorbar or in a parameter panel, the event is fired at most once per animation frame.
A slider of the top bar fires the event at each `input` event of the browser, and the pole-zero pad at each move of the pointer.

The method `setInput(id, value, panel)` sets the value of an input as a control does, and the event is not fired for this value.
The event is not fired for `reset()` either, nor for a value that `load` or `loadArrays` dropped.
The argument `panel` is a key of `state.panels`.
An input that is kept per panel needs it, and it is ignored for a shared input.
The value of an input of kind `parameter` need not be the value of a member, since the member with the nearest value is shown.
`setInput` throws a `TychoError`, and the state stays as it was, for a value that the scene cannot take.
The rule of the error is `scene` when the viewer does not show a scene.
The rule is `input` for an id that the scene does not declare and for a value that does not fit the kind of the input.
The rule is `input-scope` for an input that is kept per panel when `panel` is not the key of a shown panel.

A colorbar is a slider of a shared input of kind `parameter`, as described under [Using the page](../guide/html.md#using-the-page).
A drag on it gives the value under the pointer, also between the values of the members that the colored layer draws.
A page that draws a few members of a family can thus select among all of them, one by one.
The same holds for a scene that `loadArrays` showed, and a call of `updateArrays` during a drag on the bar does not end the drag.
The page below shows a family that is colored by the parameter `jacobi`, with the shared input `c` over this parameter.
It integrates the orbit of the member that the person at the page selects on the colorbar, where `integrate` is a function of the page that returns the arrays of this orbit.

```js
viewer.addEventListener('tycho-input', (ev) => {
  if (ev.detail.id === 'c') void viewer.updateArrays(integrate(ev.detail.value));
});
// the page selects a member itself, e.g. from a link, and the event is not fired for it
viewer.setInput('c', 3.05);
void viewer.updateArrays(integrate(3.05));
```

## The board

A page can let the person at the page draw on a panel with a 2d camera, and read what was drawn.
Such a panel is a board.
The camera of a panel is the one that the person at the page chose with the camera switch in its header, and the declared camera otherwise.
On a board, the pointer draws in the display plane of the panel in place of moving the camera, and the viewer sends each drawing to the page as an event.
The viewer draws the input and does not compute anything from it.
A program in the page, such as a trajectory optimizer or a propagator, takes its input from the events.

| Member | What it does |
|---|---|
| `setBoardMode(panel, mode)` | sets what a press on a panel does. In the mode `'off'`, in which every panel starts, a press moves the camera. In the mode `'sketch'`, a press draws a sketch or drags a control point. In the mode `'pull'`, a press draws a pull. Here and below, `panel` is a key of `state.panels` |
| `sketches` | the sketches of every shown panel with a 2d camera, as an object that holds an array of sketches under the key of each panel. Every read returns a copy |
| `addSketch(panel, points, {closed, pixelsPerUnit, controlPoints})` | fits a sketch to points that the page gives, as if they were the samples of a stroke, and returns the sketch. `points` holds x, y, and z of each point in the display frame of the panel, in one flat array. With `controlPoints: true`, the points are the control points of the sketch, and nothing is fitted. The three options are described below |
| `closeSketch(panel, id)` | closes the open sketch with this id, and returns the closed sketch. A sketch that is closed already is returned as it is, without an event |
| `undoSketch(panel)` | removes the active sketch of a panel |
| `clearSketches(panel)` | removes every sketch of a panel |
| `setPullOrigin(panel, point)` | moves the origin of the pull that is under way on a panel to `point`, given as x, y, and z in the display frame. It does not do anything while no pull is under way |
| `panelView(panel)` | the view of a panel, as `{x0, x1, y0, y1, left, top, width, height}`, or `null` for a panel with a 3d camera and for a panel that has not been drawn yet |

In the result of `panelView`, the first four values are the part of the display plane that the panel shows, from `x0` to `x1` along the right axis of the camera and from `y0` to `y1` along its up axis.
The last four values are the rectangle of this drawing in CSS px, measured from the top left corner of the viewer element.
With these eight values, a page converts between a point of the display frame and a point of the page, e.g. to lay its own marker over a panel.
The TypeScript types of the board are exported as `BoardMode`, `Sketch`, `SketchOptions`, `SketchJoin`, `SketchDetail`, `PullDetail`, and `PanelView`.

On a board, the left mouse button and one finger draw.
The wheel, the middle and the right mouse button, and two fingers still move the camera, as described under [Using the page](../guide/html.md#using-the-page), and a double click does not fit the camera again.
A second finger that is pressed during a stroke or a pull cancels it, and the two fingers then pan and zoom the camera.
The removal of the viewer from the page cancels the stroke or the pull as well.
Its last event is then sent from a viewer that is not in the document, hence only a listener on the viewer itself gets it.
An error that the viewer shows in place of its panels, as after a `load` that fails, cancels the stroke or the pull too.
The boards are neither drawn nor given the pointer on a viewer with the attribute `kiosk`, and they are not drawn in a video export.
A page sets the color of sketches and pulls with the custom property `--tycho-sketch`, as described under [the element](#the-element).

The modes and the sketches of the boards are kept when `load` shows another scene.
A board is kept when the new scene shows a panel under the same key, from the same declared panel, with a 2d camera of the same plane.
A board does not keep the view of its panel, and `load` fits the camera of every panel again.
`panelView` returns `null` for a panel of the loaded scene until the panel is drawn.
A stroke or a pull that is under way on a board that is kept goes on.
Any other board is dropped, also when the person at the page removes its panel, shows another declared panel in it, or chooses a 3d camera or another plane with its camera switch.
The viewer then cancels the stroke or the pull that is under way on this board, and it removes the sketches of the board with the event `'clear'`.
These last events are given in the plane of the dropped board, and the last event of a pull has the scale and the frame at which the pull was drawn.
A panel that stays shown without its board has the mode `'off'`.
The boards are not part of `state`.
The viewer stores the sketches of a board with a pencil beside it, as described under [Sketches over a reload](#sketches-over-a-reload).
A sketch is kept as points of the display plane of its panel, hence it stays at the same coordinates when the person at the page changes the display frame of the panel.

### The pencil

With the attribute `board` of the viewer, the person at the page enters and leaves the mode `'sketch'` without a script of the page.
The attribute holds the id of a declared panel with a 2d camera.
Every panel that shows this declared panel has a pencil button in its header, before the house icon.
A press of the pencil sets the mode `'sketch'` on the board of its panel, and a second press sets the mode `'off'`.
The pencil is shown as pressed while its board is in the mode `'sketch'`, also when the page set this mode with `setBoardMode`.
While its panel shows a 3d camera that was chosen with the camera switch, the pencil stays in its place and is disabled.
The pencil is released when another camera is chosen, since the board is then dropped.
The pencil stays under the attribute `minimal`.
On a viewer with the attribute `kiosk` and in a video export, it is hidden with the header of its panel.
pytycho writes the attribute with the argument `board` of `write_html`, as described under [Using the page](../guide/html.md#using-the-page).

```html
<tycho-viewer board="plane"></tycho-viewer>
```

### Sketches

In the mode `'sketch'`, a drag draws a stroke, i.e. the path of the pointer from its press to its release.
The viewer keeps a sample of the stroke wherever the pointer is at least 2 px from the last sample, and it reads the positions that the browser coalesced into one event where the browser offers them.
A uniform cubic B-spline is fitted to the samples, with the fewest control points that bring the spline within 4 px of every sample.
A sketch has 4 control points at least, and at most 128 or two more than its stroke has samples, hence a long stroke with many turns, and a stroke of few samples that are far apart, may be fitted less closely.
The viewer fits a spline with every number of control points from 4 to 64 in turn and takes the first that is within 4 px, since a spline with one control point more may be further from the samples.
Above 64 it tests fewer numbers, hence a sketch of more than 64 control points may have a few more than the fewest.
The spline is fitted again in every animation frame in which the stroke grew, and once more on release.
While a stroke is drawn, the search starts at the number of control points of the frame before, hence the spline of a live event may have a few control points more than the spline of the release.
A stroke of fewer than three samples is removed on release.

On release, the closing rule decides whether the sketch is closed, where L is the length of the stroke on the screen.

1. A stroke whose last quarter crosses its first quarter is closed at the crossing, and the two tails beyond the crossing are cut off. Where the quarters cross more than once, the first crossing along the last quarter is taken.
2. Otherwise, a stroke that ends within the closing radius of its start is closed. The closing radius is 8 % of L, and 16 px at least. The tail of the stroke is cut off at the point of its last quarter that is nearest to the start, so that a stroke which runs on beside its start is not doubled there.
3. Any other stroke stays open, and so does every stroke with L below 64 px.

While a release would close the stroke, a ring of the closing radius is drawn around its start.
The ring of a stroke of more than 1,000 samples is decided on every k-th sample, for the least k that leaves 1,000 at most, hence the release, which reads every sample, may decide otherwise.

The sketches of a panel are drawn while its mode is `'sketch'`, each with its curve, its control polygon, and its control points.
In the modes `'off'` and `'pull'`, the sketches of a panel are kept and are not drawn.
A press within 12 px of a control point with a mouse, or within 22 px with a finger or a pen, drags this control point, and any other press starts a new stroke.
The sketch that was pressed or drawn last is the active sketch, which is drawn stronger.

A sketch is an object `{id, closed, degree, controlPoints, knots}`.

| Key | Value |
|---|---|
| `id` | a positive integer that no other sketch of the viewer has |
| `closed` | whether the spline is a closed curve |
| `degree` | 3 |
| `controlPoints` | a `Float64Array` with x, y, and z of each control point in the display frame of the panel. The coordinate along the normal of the display plane is 0. A closed sketch lists each control point once |
| `knots` | a `Float64Array` with the knots of the spline, laid out as described below |

Every sketch that the page gets has its own two arrays, in `sketches`, in the return value of a method, and in an event.
A page that writes into them hence does not change the sketch of the board.

An open sketch of n control points has n + 4 knots, namely 0 four times, then 1, 2, and so on up to n − 4, and then n − 3 four times.
These are the knots of a clamped uniform spline, which starts on the first control point at the parameter 0 and ends on the last one at the parameter n − 3.
A closed sketch of n control points has n + 7 knots, namely the integers from 0 to n + 6.
These are the knots of the spline whose control points are the n control points of the sketch followed by the first three of them again.
This spline runs once around the closed curve from the parameter 3 to the parameter n + 3, and it is as smooth where its end meets its start as anywhere else.
The first and the second derivative of a sketch along its parameter are continuous, hence so are its tangent and its curvature wherever the first derivative is not zero.
Control points that fold back, e.g. after a drag, can make the first derivative zero at a point, at which the sketch has a cusp.
A B-spline evaluator of another library hence takes the knots as they are, and the control points of a closed sketch with the first three appended.

The viewer sends the event `tycho-sketch` when a sketch changes, with `detail: {panel, change, live, sketch, join, error}`.
The event bubbles out of a shadow root, as `tycho-step` does.

| Key | Value |
|---|---|
| `panel` | the key of the panel |
| `change` | `'add'` for a sketch that is drawn or added, `'edit'` for a sketch of which a control point is dragged and for a sketch that is closed, `'remove'` for a stroke that does not become a sketch, `'undo'` for the sketch that `undoSketch` removed, and `'clear'` when `clearSketches` removed every sketch or when the board was dropped with its sketches |
| `live` | `true` during a drag, and `false` on release and after a call |
| `sketch` | the sketch after the change, or the sketch that was removed. It is `null` with `'clear'` |
| `join` | `null` for an open sketch, and `{how, gap, radius}` for a closed one |
| `error` | the largest distance in px between a sample of the stroke and the spline, at the scale of the panel. It grows when a control point is dragged away from the stroke |

A stroke sends `'add'` with `live: true` while it is drawn, at most once per animation frame, each time with the open spline that fits the stroke so far.
On release it sends one `'add'` with `live: false`, with the sketch as the closing rule left it.
The drag of a control point sends `'edit'` in the same way.
A stroke is in `sketches` from its release on.
A stroke that is canceled, or that is removed for its fewer than three samples, sends `'remove'` in place of the last `'add'`.
A stroke or a drag that sent an event with `live: true` hence ends with one event with `live: false`, as a pull that sent `'start'` ends with `'end'` or `'cancel'`.
The methods send their events with `live: false`, and a call that does not change anything does not send an event.
The viewer sends the events of a change of the boards once the change is done, also when a new scene drops several boards, hence a listener may call the methods of the board.
The events of such a call are sent after the events of the change that are still to be sent.

In `join`, `how` tells how the sketch was closed.
The values `'crossing'` and `'gap'` are the first and the second case of the closing rule.
The value `'button'` is a call of `closeSketch`, and `'forced'` is a call of `addSketch` with `closed: true`, for points whose ends the closing rule did not join or for control points.
`gap` is the distance in px from the end of the stroke to its start.
It is measured after the tail is cut off in the second case of the closing rule, and before the tails are cut off at a crossing.
`radius` is the closing radius of the whole stroke in px.
Both are measured at the scale at which the sketch was closed.

`addSketch` takes three options.
With `closed: true`, the closing rule is applied, and the sketch is closed also when the rule does not join its ends.
With `closed: false`, the sketch stays open, and without `closed`, the closing rule decides.
`pixelsPerUnit` is the scale at which the points are fitted and joined, in px per unit of the display frame, as one number or as an array of two for across and up the panel.
Without it, the points are fitted at the scale that the panel has now, hence the panel must have been drawn.
The 4 px of the fit and the closing radius are lengths on the screen, hence a page that adds recorded strokes again gives the scale at which each one was drawn.
The points are thinned to at least 2 px apart at this scale, as the samples of a stroke are.
With `controlPoints: true`, the points are taken as the control points of the sketch, without a fit and without the closing rule.
Four points or more are needed.
The sketch is open unless `closed` is true, and `pixelsPerUnit` is ignored, hence the panel need not have been drawn.
The `error` of such a sketch is 0, since it does not have a stroke, and the `join` of a closed one is `{how: 'forced', gap: 0, radius: 0}`.
A page restores its sketches in this way, e.g. after their board was dropped, as below.
The control points that it read from `sketches` give the same sketches again, each under a new id.

```js
const kept = viewer.sketches.p1;
viewer.clearSketches('p1');
for (const s of kept) viewer.addSketch('p1', s.controlPoints, { controlPoints: true, closed: s.closed });
```

`closeSketch` fits a closed spline to the curve of the open sketch, at the scale that the panel has now.

```js
const viewer = document.querySelector('tycho-viewer');
viewer.setBoardMode('p1', 'sketch');
viewer.addEventListener('tycho-sketch', (ev) => {
  const { change, live, sketch } = ev.detail;
  if (change === 'add' && !live) console.log(`sketch ${sketch.id} has ${sketch.controlPoints.length / 3} control points`);
});
```

### Sketches over a reload

The viewer stores the sketches of every board with a [pencil](#the-pencil) in the local storage of the browser whenever it stores the state, together with the pencils that are pressed.
The stored boards have a key of their own, which is built from the same hash of `scene.tys` as the key of the stored state.
After a reload of the page, the viewer adds the stored sketches again once the scene is shown, each under a new id, and it presses the pencils that were pressed.
It sends the event `tycho-sketch` with the change `'add'` for each of these sketches, with the `error` 0, and with the `join` `{how: 'forced', gap: 0, radius: 0}` for a closed one.
A page that listens from its start thus gets the stored sketches as it gets drawn ones.
A page that gives a board with a pencil sketches of its own at its start calls `clearSketches` first.
The stored sketches are on the board by then, and the sketches of the page would otherwise be added to them at every reload.
A panel gets its stored sketches only while it shows the declared panel of the attribute `board` and the plane of the sketches, as it did when they were stored.

A board without a pencil, i.e. one that the page switched on with `setBoardMode` on a panel that does not show the declared panel of the attribute, is left to the page.
Neither its sketches nor its mode are stored, hence the page sets the mode and adds its sketches again after a reload, e.g. with `addSketch` and `controlPoints: true`.
A viewer without the attribute `board` neither reads nor writes the stored boards.
The boards are neither stored nor added again on a viewer with the attribute `kiosk` and for a scene that `loadArrays` showed, as holds for the state.
`reset()` and the Reset scene button remove the sketches of every board with the event `'clear'`, release every pressed pencil, and discard the stored boards.
A stored board that cannot be read is left out, and a page whose local storage is blocked works without the storing.

### Pulls

In the mode `'pull'`, a drag draws a pull, i.e. a vector from an origin to the pointer.
A band is drawn from the origin to the pointer, with a ring around the pointer, and it is removed when the pull ends.
The viewer does not keep anything of a pull.

The viewer sends the event `tycho-pull` with `detail: {panel, phase, origin, vector, frame, pointerType, pixelsPerUnit}`, and this event bubbles out of a shadow root as well.

| Key | Value |
|---|---|
| `panel` | the key of the panel |
| `phase` | `'start'` at the press, `'move'` at most once per animation frame in which the pointer moved, `'end'` at the release, and `'cancel'` when the pull is canceled, e.g. by a second finger, by `setBoardMode`, when its board is dropped, or when the viewer is removed from the page |
| `origin` | x, y, and z of the origin in the display frame |
| `vector` | the vector from the origin to the pointer, in the display frame. It is zero at `'start'` |
| `frame` | the id of the display frame of the panel |
| `pointerType` | `'mouse'`, `'touch'`, or `'pen'` |
| `pixelsPerUnit` | the px per unit of the display frame across and up the panel, as an array of two |

The origin is the point of the press until the page moves it with `setPullOrigin`.
The band then starts at the new origin, and every later event of this pull has it.
A pull counts as under way while its `'start'` event is sent.
A listener of this event can hence move the origin, e.g. to a marker near the press, as below, where `nearestMarker` and `propagate` are functions of the page.

```js
viewer.setBoardMode('p1', 'pull');
viewer.addEventListener('tycho-pull', (ev) => {
  const { panel, phase, origin, vector } = ev.detail;
  if (phase === 'start') viewer.setPullOrigin(panel, nearestMarker(origin));
  if (phase === 'end') propagate(origin, vector);
});
```

### Errors

Every method of the board throws a `RangeError` for a `panel` that the viewer does not show.
Every method but `panelView` throws one for a panel with a 3d camera.
`setBoardMode` throws a `RangeError` for an unknown mode, and `closeSketch` for an id that no sketch of the panel has.
`addSketch` throws one for points that are not x, y, and z of two or more points in finite numbers, and for a `pixelsPerUnit` that is not positive.
It also throws one when the fit does not give control points in finite numbers at its scale, i.e. for points that are too far apart in px, and for a scale at which one px is not a finite number of units.
With `controlPoints: true`, it throws one for fewer than four points, and it does not check `pixelsPerUnit`.
`setPullOrigin` throws one for a point that is not x, y, and z in finite numbers.
`addSketch` without `pixelsPerUnit` and without `controlPoints`, and `closeSketch`, throw an `Error` for a panel that has not been drawn yet, i.e. one for which `panelView` returns `null`.

## Video export

```js
import { exportVideo } from '@beeson-group/tycho';

const blob = await exportVideo(viewer, { size: '1080p', fps: 30, loops: 2 });
```

The function `exportVideo(element, options)`, the same as `element.exportVideo(options)`, freezes the current state and resolves to an MP4 blob of H.264 video.
Freezing the state means that the state does not change during the recording.
A blob is the bytes of a file held in memory.
VP9 is not used in place of H.264, because QuickTime, the video player of every Mac, rejects VP9 in an MP4.

The returned promise rejects with an `AbortError` when `options.signal` aborts, as it does when the caller cancels the export.
It rejects with an error that gives the reason in three other cases.

- The browser lacks a WebCodecs encoder.
  WebCodecs is the browser API that encodes video frames.
- The browser lacks an H.264 encoder that takes the size.
- The export would pass `options.limits`, by default `EXPORT_LIMITS`, i.e. `{frames: 2000, seconds: 90}`.

Each frame is the picture that the viewer shows on the page at the time of this frame, when the viewer is laid out at the size of the video in CSS pixels.
The runtime lays out a hidden copy of the viewer at this size, inside the viewer, so that the copy inherits the fonts and the custom properties of the page, and it paints the copy's canvases and its text onto the frame.
A kiosk export thus leaves out the caption, as the kiosk page does, and the export of any other viewer holds the caption under the panels.

The options are an `ExportOptions` object, with the keys below.

| Option | Default | Meaning |
|---|---|---|
| `size` | `'720p'` | a `SizePreset`, i.e. `'720p'`, `'1080p'`, or `'panels'`, or an `ExportSize`, `{width, height, pixelRatio}`, with the width and the height in video pixels and the pixel ratio in video pixels per CSS pixel. The picture is laid out at a width of the width divided by the pixel ratio, in CSS pixels, hence with a higher ratio the same layout is drawn at a higher pixel density |
| `fps` | 30 | frames per second |
| `loops` | 1 | the number of loops of the clock that the video holds |
| `speed` | the speed of the viewer | the playback speed. One loop of the clock lasts `clock.seconds` divided by the speed when the scene sets `seconds`, and otherwise 8 s per revolution (one traversal of a periodic trajectory, rule `revolutions`) divided by the speed |
| `start` | 0 | the frame index of the first frame |
| `bitrate` | 0.08 bits per pixel per frame, within 1 to 40 Mbit/s | the target bitrate in bits per second. The default is ample for lines on a plain background |
| `kiosk` | the `kiosk` attribute of the viewer | whether the picture is that of a kiosk viewer, i.e. the panel area alone, which then fills the video, without the caption |
| `limits` | `EXPORT_LIMITS` | an `ExportLimits`, `{frames, seconds}`, the longest export allowed. One loop of 72 s at 60 fps, 4320 frames, needs `{frames: 4320, seconds: 72}` or more |
| `keyFrameInterval` | twice `fps`, i.e. a key frame every 2 s | the number of frames from one key frame to the next. `Infinity` gives a single key frame, the first, which suits a video that loops on a slide, since a software encoder makes the picture jump at each key frame |
| `hardwareAcceleration` | `'no-preference'` | the `hardwareAcceleration` of the encoder configuration of WebCodecs, i.e. `'no-preference'`, `'prefer-hardware'`, or `'prefer-software'` |
| `onConfig` | | a function called before the first frame with the encoder configuration that the browser accepted |
| `onProgress` | | a function called after each frame with the number of frames done and the total |
| `onFrame` | | a function called with each frame, a canvas, and its index, before the frame is encoded, e.g. to keep a still for a poster |
| `signal` | | an `AbortSignal` that cancels the export |

The video states its color in the MP4, as BT.709 primaries and matrix, the sRGB transfer function, and limited range, which are the values that the browser gives the frames of a canvas.

The function `sizePreset(preset, panelArea, devicePixelRatio, fps)` returns the `ExportSize` that a preset gives, which an export dialog you build can show before the export starts.
The three presets give the following sizes.

- The preset `720p` is 1280 by 720 at a pixel ratio of 1.
- The preset `1080p` is the same layout at 1920 by 1080 and a pixel ratio of 1.5, i.e. the picture of 720p drawn at 1.5 times the pixel density.
- The preset `panels` follows the panel area, i.e. the part of the viewer in which the panels are laid out, in three steps.
  1. It takes the size `{w, h}` of the panel area in CSS pixels, given as `panelArea` and 1280 by 720 by default, and rounds it down to even pixels, since H.264 requires both sides even.
  2. It then scales the size by the whole pixel ratio nearest `devicePixelRatio` (the number of physical pixels per CSS pixel of the screen), at most 2.
  3. It lowers this ratio in eighths until H.264 holds the size at `fps`, 30 by default, i.e. until a level of H.264 up to 5.2 takes the size and the rate and neither side exceeds 4096 pixels.

When the viewer exports a video, it passes the size of its panel area to `sizePreset`.

## Arrays in memory

A page that computes what it shows, e.g. with a propagator compiled to WebAssembly, gives its arrays to the viewer as typed arrays, without a `data.tyd`.

```js
const n = 2000;
const positions = new Float64Array(3 * n);
const time = new Float64Array(n);
// the page fills positions and time here
const arrays = {
  'orbit/offsets': Uint32Array.of(0, n),
  'orbit/positions': { data: positions, shape: [n, 3] },
  'orbit/time': time,
};
await viewer.loadArrays(scene, arrays);

// later, e.g. at each animation frame of a drag, with the positions computed for it in the Float64Array `dragged`
await viewer.updateArrays({ 'orbit/positions': { data: dragged, shape: [n, 3] } });
```

The method `loadArrays(scene, arrays, options)` shows a scene in place of the scene shown.
The argument `scene` is the scene document, as an object or as its JSON text.
The argument `arrays` is an object that maps the name of each array to an `ArrayInput`.
An `ArrayInput` is a typed array, or `{data, shape}` for an array of more than one dimension, where `data` is a typed array of the elements in C order.
A typed array alone is an array of one dimension.
The dtype of an array is the one of its typed array, e.g. `float64` for a `Float64Array`.
The typed arrays of the eight dtypes of the data container are taken, and a `Uint8ClampedArray`, a `BigInt64Array`, and a `BigUint64Array` are not.

The scene and the arrays are checked as `load` checks them.
For a scene or arrays that break a rule, the promise is rejected with a `TychoError`, and the viewer shows the scene that it showed before.
For any other error of the check, e.g. JSON text that cannot be parsed, the promise is rejected with a `TychoError` of rule `scene`.
The warnings go to the console, each distinct warning once, and at most 100 distinct warnings per viewer.

The viewer keeps its WebGL context, its panels, and its state, i.e. the panels shown, their layout, the values of the inputs, the frame shown, and whether the clock runs.
The state is repaired against the new scene as a stored state is, hence only the parts that do not fit the new scene are dropped.
A clock channel that the new scene lacks is replaced by the channel of its initial state, and the rest of the state is kept.
When the new scene has the same clock and the step of a `playTo` under way, with the same id at the same time, the viewer still pauses at this step.
Otherwise the clock runs on without a pause.
The top bar, the footer, and the headers of the panels are also kept when the new scene differs from the scene shown only in its trajectory sets and in the layers of its panels.
For any other difference they are built again, which closes an open menu.
A call with the text of the scene shown is the cheapest, since the scene is then not parsed again.
Two scenes are compared as their JSON text, in which the order of the keys counts.
A page that gives the scene as an object hence builds it with its keys in the same order at each call.

Without options, each panel is fitted to what it draws, as after `load`, and a parameter panel shows every member.
With `{keepView: true}`, the camera of each panel stays where it is.
The views that a panel keeps for the other cameras of its camera switch stay as well.
A parameter panel then keeps the part of each axis that it shows, unless the axis has another parameter than before.
A panel that shows another declared panel or another camera than before is fitted even then.
The scene, the state, and the views are those of the new scene once the promise resolves, and the picture is drawn in the next animation frame.

The method `updateArrays(arrays)` replaces the named arrays of a scene that `loadArrays` showed, and it keeps the other arrays, the state, and the views.
The new arrays may have other lengths, e.g. more samples per trajectory.
The scene is checked against the arrays again, and a rejected call leaves the viewer as it was.
The promise is also rejected when the viewer does not show a scene of `loadArrays`.

The arrays are not copied, and the viewer reads them for as long as their scene is shown.
The page must hence not write into a typed array before a later call has replaced it.
The buffer of the memory of a WebAssembly module has a fixed length, unless the page takes a resizable buffer with `toResizableBuffer()`.
A typed array over such an `ArrayBuffer` of fixed length is detached when the memory grows, hence the page gives a new typed array, or a copy, after the memory grew.
A typed array over a `SharedArrayBuffer` of fixed length is not detached, and it keeps its length when the memory grows.
The image of a body is decoded once per typed array that holds its file, hence another image is given as another typed array.

The state of a scene that `loadArrays` showed is neither restored from the local storage nor stored there.
A call of either method takes precedence over a `load` that is still decoding.
The video export works for such a scene as for any other.
The event `tycho-input` tells the page which value the person at the page gave to an input of such a scene, e.g. on a colorbar, as described under [Inputs](#inputs).

## Reading and evaluating

The exports below do not require a DOM, hence they run anywhere, in a browser or under Node.js.

| Export | What it does |
|---|---|
| `Container.parse(bytes)` | parses `data.tyd` from an `ArrayBuffer` or a typed array into a promise of a `Container`. It checks rules `array-dtype`, `array-keys`, `container-version`, and `shuffle-delta-deflate` for every array, and it decodes the encoded (compressed) arrays with `DecompressionStream`. On the container, `array(name)` returns one array, `has(name)` and `names()` report which arrays it holds, and `header` is the parsed JSON header |
| `decodeEmbedded(text, encoding)` | decodes the text of a `<script>` element embedded in the page into bytes, for `base64`, the only encoding |
| `validate(scene, data?, state?)` | checks a scene, and also its data and a state when they are given. It throws a `TychoError` for the first broken rule, and it returns the warnings as a list of strings |
| `evaluate(scene, data, state, frameIndex)` | the pure evaluator of the spec, which returns what each panel draws at a frame index as an `EvaluateResult`. It gives the same answer as {func}`pytycho.evaluate`, which is checked case by case through the conformance corpus |
| `TychoError` | the only error type that the validator and the evaluator throw, with `rule` set to the name of the broken rule, e.g. `'transform-channels'` or `'frame'` |
| `SCENE_MAJOR`, `SCENE_MINOR`, `DATA_VERSION` | the scene and container versions this runtime reads |

```js
import { Container, evaluate, validate } from '@beeson-group/tycho';

const scene = JSON.parse(sceneText);
const data = await Container.parse(dataBytes);
validate(scene, data, scene.initial);
const result = evaluate(scene, data, scene.initial, 100);
console.log(result.panels.p1.layers[1].members[0].head);
```

The functions `validate` and `evaluate` read arrays through a `DataStore`, i.e. any object with the two methods `has(name)` and `array(name)`.
A `Container` implements these methods, and arrays already in memory can implement them as well, so that a scene can be evaluated without a `data.tyd`.
The method `array` returns a `DataArray`, which holds the `name` of the array, its `dtype` (a `Dtype`, e.g. `'float32'`), its `shape`, and its elements as a `TypedArray`.
The elements are flat in C order, i.e. one row after another with the last index varying fastest.

The `header` of a container is a `DataHeader`, whose `arrays` give the `ArrayInfo` of each array.
An `ArrayInfo` describes how one array is stored.
It holds the `dtype`, the `shape`, and the `encoding` of the array, and it is one of two kinds (rule `container` of the spec).

- A `RawArrayInfo` adds the byte `offset` and `length` of the array in the payload, the part of the file that follows the header.
- An `EncodedArrayInfo` adds `chunk_rows` and `chunks`, the `[offset, length]` of each chunk, for an array that is compressed in chunks of `chunk_rows` rows.

The TypeScript types of the scene (`Scene`, `State`, `Panel`, `Layer`, and the rest) are generated from the JSON Schema.
Aliases name the parts that the schema describes in place without a name.
They are the layers `TrajectoriesLayer`, `ArrowLayer`, `InsetBoxLayer`, `BodyLayer`, `MarkLayer`, `LabelLayer`, and `PointsLayer`, the inputs `ParameterInput`, `Choice`, and `Toggle`, the `ChannelDef` and `ParameterDef` of a trajectory set, and the `ShownPanel` of one shown panel.
The alias `InputValue` is a number, a string, or a boolean, i.e. the value of an input of kind parameter, a choice, or a toggle.

The `EvaluateResult` of the evaluator maps each shown panel to a `PanelResult`, which holds the display `frame` of the panel (the frame it draws in) and one `LayerResult` per layer.
A layer result is one of seven kinds, told apart by its `kind`.

- A `TrajectoriesLayerResult` holds the matched `set` and one `MemberResult` per drawn member, with its `line`, the polyline that is drawn (rule `polyline`), and its `head`, the position of the moving point.
- An `ArrowLayerResult` holds the matched `set` and one `ArrowMemberResult` per drawn member, with the `base` of its arrow at the reading and its `tip`.
- An `InsetBoxLayerResult` holds the declared target `panel`, the `shown_panel` that shows it, its display `frame`, and the `origin` and `axes` of the map from that frame into the display frame of the layer's panel.
- A `BodyLayerResult` holds the `body`, its `position`, and its `trail`.
- A `MarkLayerResult` stands for axes and a grid, for which the evaluator does not compute anything.
- A `LabelLayerResult` holds the `position` of the anchor of the label in the display frame.
- A `PointsLayerResult` holds the matched `set` and one `PointsMemberResult` per drawn member, with the drawn samples as `points`.

A panel whose camera has keyframes also holds its `camera`, a `CameraResult` with the `center`, `width`, and `height` of its window.

Every position is a `Vec3` of three numbers.

## Readout numbers and colormaps

The function `formatNumber(x, digits)` writes a number as a readout shows it, where a readout is a piece of text on the page that shows current values.
It follows three rules.

- When `digits` is given, the number is written to `digits` significant digits with trailing zeros kept.
- Otherwise an integer is written as it is, and any other number is written to six significant digits with trailing zeros dropped.
- An exponent is written as `e` followed by the exponent, and a minus sign as U+2212, the typographic minus sign, in place of the hyphen.

The function `colormap(name, t)` returns the color of one of the viewer's colormaps at the position `t` in [0, 1], clamped, meaning that a `t` outside [0, 1] is moved to the nearer end.
The color is returned as three numbers in [0, 1], its red, green, and blue components.
The colormaps are `'viridis'`, `'plasma'`, `'magma'`, `'cividis'`, `'blues'`, and `'reds'` (the scene type `ColormapName`).
In place of a name, `name` may be a list of at least two `#rrggbb` colors, which lie at equal steps from the first at 0 to the last at 1, as a scene gives them (the scene type `Colormap`).
The color is written into the optional third argument when one is given.
The function `colormapCss(name, t)` gives the same color as a CSS `rgb()` string.
A legend or a plot outside the viewer drawn with these functions thus matches the colors of the viewer.
The maps `blues` and `reds` are the lighter part of matplotlib's `Blues` and `Reds`, from a mid blue or a mid red up to the lightest tint and without the near-black end of the full maps, so that their low end still shows on black.

## Icons

The function `icon(name)` returns one of the viewer's icons as a new `<svg>` element, with which a page around the viewer shows the same icons as the viewer.
The names are `'house'`, `'chevronDown'`, `'chevronLeft'`, `'chevronRight'`, `'grip'`, `'x'`, `'rotateCcw'`, `'turnLeft'`, `'turnRight'`, `'undo'`, `'plus'`, `'download'`, `'pencil'`, `'info'`, `'magnifier'`, `'settings'`, `'play'`, and `'pause'` (the type `IconName`).
The icons `undo`, an arrow bent back, `info`, a circled "i", `magnifier`, a lens, and `settings`, a cog, are not shown in the viewer.
They are meant for a page, e.g. for a button that undoes a change, for an icon that opens an explanation, for the lens beside a magnification factor such as ×8, and for a button that opens the settings of the display.
Every icon but `play` and `pause` is taken from [Lucide](https://lucide.dev).

The `<svg>` does not have a size.
Set its `width` and `height` in the stylesheet of the page, as below, since the stylesheet of the viewer is not applied outside the viewer.
The icon is drawn in the text color of the element around it, and it thus follows the `color` of its button.
In the example below, the cog is placed at the right end of the header of the page, and the settings are opened below it, aligned to its right edge.

```html
<style>
  header { position: relative; display: flex; align-items: center; }
  header h1 { margin-right: auto; }
  .cog svg { width: 16px; height: 16px; }
  #settings { position: absolute; top: 100%; right: 0; }
</style>
<header>
  <h1>Halo orbits</h1>
  <button class="cog" type="button" aria-label="Display settings" aria-controls="settings" aria-expanded="false"></button>
  <div id="settings" hidden><!-- the units, the coloring, ... --></div>
</header>
<script>
  const cog = document.querySelector('.cog');
  const settings = document.getElementById('settings');
  cog.append(tycho.icon('settings'));
  cog.addEventListener('click', () => {
    settings.hidden = !settings.hidden;
    cog.setAttribute('aria-expanded', String(!settings.hidden));
  });
</script>
```

The `<svg>` is hidden from assistive technology, such as a screen reader.
The label is therefore given to the button and not to the icon, e.g. with `aria-label`.

The package does not export anything else.
