# JavaScript API

The npm package `@beeson-group/tycho` holds the validator, the evaluator, and the `<tycho-viewer>` element, called the viewer below.
Every page that pytycho writes already carries it.
Use the package to put the viewer in a page or an application of your own, or to read and evaluate scenes in JavaScript.
Each export is described in the [JavaScript reference](javascript-reference.md).

## Bundles

| File | Format | Import |
|---|---|---|
| `dist/tycho.esm.js` | ES module | `@beeson-group/tycho` |
| `dist/tycho.js` | Classic script that defines the global `tycho`, inlined by pytycho | `@beeson-group/tycho/iife` |

Both bundles are minified for ES2022 and include three.js and mp4-muxer, hence the package does not have dependencies.
Their licenses are given in `NOTICE` and `THIRD_PARTY_NOTICES.md`.
The three.js of each bundle is exported as `THREE`, e.g. as `tycho.THREE` from the classic script.
A page drawn with three.js as well thus takes it from there, without a second copy of three.js.
Loading either bundle registers the viewer.
Under Node.js, which does not have custom elements, nothing is registered, and the validator and the evaluator still work.

## Importing

With a bundler, install the package and import it.

```sh
npm install @beeson-group/tycho
```

```js
import '@beeson-group/tycho';
import { Container, evaluate, validate } from '@beeson-group/tycho';
```

Without a bundler, load a fixed version from a CDN, since before version 1.0 a new minor version may break the scene format.

{{ '```html\n<script type="module" src="https://cdn.jsdelivr.net/npm/@beeson-group/tycho@' ~ version ~ '/dist/tycho.esm.js"></script>\n```' }}

{{ '```html\n<script src="https://cdn.jsdelivr.net/npm/@beeson-group/tycho@' ~ version ~ '/dist/tycho.js"></script>\n```' }}

## The viewer on a page

```html
<style>
  tycho-viewer { display: block; width: 100%; height: 480px; }
</style>
<tycho-viewer scene="scene.tys" data="data.tyd" autoplay></tycho-viewer>
```

| Attribute | Value |
|---|---|
| `scene` | A URL of `scene.tys`, or a CSS selector of a `<script type="application/octet-stream">` block that holds it as base64 |
| `data` | A URL of `data.tyd`, or a CSS selector of such a block |
| `theme` | `dark` or `light`, a built-in palette in place of the theme of the scene |
| `autoplay` | Plays once the scene is loaded and the element is visible |
| `kiosk` | Hides every control, plays as with `autoplay`, and does not restore or store the state. Space-separated words keep parts. `panels` keeps the panel headers. `picker` keeps the pole-zero picker, beside the panels on a desktop and collapsed over them on a phone, with its column kept outside its time range. `gradients` keeps the gradient of each colorbar without its title and numbers. `replay` opens the viewer paused on the last frame of its timeline and keeps one replay button below the panels, which plays the timeline from its start. `views` keeps the views control above the panels. `camera` keeps the sun icon and the Reset view button of each panel, over the panel and without the rest of its header, and hides the Timeline view button, which does the same as Reset view. In every other kiosk viewer, the Timeline view button is shown as the house icon alone and is named Reset view. A kiosk viewer, one with `kiosk-phone`, and one with `minimal="slide"` take any height, and any other viewer is at least 240 px high |
| `kiosk-phone` | Makes the viewer a kiosk on a phone, i.e. at most 720 px wide or a phone in landscape, and its value names the parts that stay, as the value of `kiosk` does. On a phone, it replaces `kiosk` and `minimal`, and elsewhere it has no effect. Whether the viewer is on a phone is decided once, when the element connects |
| `minimal` | Hides the title of each panel, the Add panel button, the camera switch, the icons of the panel headers, i.e. the Reset view of one panel and the close button, the readouts, the View group, and Export. The frame handle of each panel and the [tool strip](#the-tool-strip) stay. With `panels`, the Add panel button, the camera switch, and the icons stay. With `slide`, the View group stays, and the speed menu and the step buttons are hidden |
| `collapsible` | Lets a drag of the border of the split at the root of the layout to the end remove its second panel, as described under [the divider](#the-divider) |
| `tools` | Names the built-in tools of the [tool strip](#the-tool-strip), separated by spaces, e.g. `tools="undo redo clear"`. An empty value hides the strip |
| `noexport` | Hides the Export video and Copy image buttons, and cancels an export started from Export video. `exportVideo`, `exportImage`, and `copyImage` still work |
| `status` | A line of text, shown below the header of the first panel, and in place of `loading…` before a scene is shown, e.g. while the page fetches the arrays for `updateArrays` |
| `board` | The id of a declared panel with a 2d camera, whose shown panels get [the pencil](#the-pencil), and ignored otherwise |
| `pagescroll` | Meant for a viewer on a page that is scrolled. The wheel and the touches over a 3d or 2d panel are left to the page until this panel is pressed, i.e. clicked or tapped. The wheel, a pinch, and a drag of a finger then act on the pressed panel, around which a line is drawn. They are left to the page again after Escape, after a press outside the viewer, and after a scroll of the page. A drag with a mouse still turns or pans a panel at once, and presses it |

A page written by pytycho embeds both files in the viewer instead.

```html
<tycho-viewer>
<script type="application/octet-stream" data-tycho="scene" data-encoding="base64">eyJmb3JtYXQiOi...</script>
<script type="application/octet-stream" data-tycho="data" data-encoding="base64">VFlDRAEAAAA...</script>
</tycho-viewer>
```

Each file is taken from the child block marked `data-tycho`, else from the attribute, else from the block with the id `tycho-scene` or `tycho-data`.
A page can thus hold several viewers.
Selectors are looked up in the root node of the viewer, i.e. its document or shadow root, and then in the document.
The blocks may come after the element.

Only `theme`, `noexport`, and `status` are followed after the element connects.
To show another scene, call `load`.
The viewer fills its CSS box, which must be given a size.

A press of a button of a views control flies the camera to the view in 2.5 s, through the home view when neither view is the home view.
A flight between a view and one of its inner views is direct, and a flight between two inner views of one view passes through this view.
A flight from an inner view to another view passes through the home view.
The buttons of the inner views fade in and out over the flight.
The clock keeps playing or stays paused, and its speed changes gradually from the speed of one panel to the speed of the other.
Under `prefers-reduced-motion: reduce`, neither `autoplay` nor `kiosk` starts the clock.
Under `prefers-reduced-motion: reduce`, a press of a button of a views control shows the view at once.
In a views control with view toggles, a hold of a button for 450 ms flips the toggle of its view, and a ring in the color of its body fills around the button while it is held.
A press with Shift and a press of the secondary button of the mouse flip the toggle at once.
The keys of a focused button of such a control are Space, which flips the toggle, and Enter, which shows the view.
The clock of a viewer runs only while the element is in the viewport and the page is visible.
The clock of a kiosk viewer keeps running while the element is out of the viewport or the page is hidden, and the viewer draws no frames then.
The keys used by the viewer do not reach the page, so that a deck does not also navigate.

### Style

| Custom property of the host | Effect |
|---|---|
| `--tycho-background`, `--tycho-foreground`, `--tycho-grid` | Override the theme |
| `--tycho-accent` | The color of the page, e.g. of the main button and of the filled track of a slider, by default orange. Pressed, open, hovered, and focused controls are drawn in the foreground |
| `--tycho-accent-text` | The color of the text on the accent, e.g. on the main button, by default black or white, whichever contrasts more with the accent |
| `--tycho-interaction` | The color of interaction, i.e. of the active tool and the focus of the tool strip, and of the sketches, by default blue. Every other pressed, open, selected, hovered, or focused part is drawn in the foreground |
| `--tycho-sketch` | The color of the sketches and pulls of [a board](#the-board), by default the color of interaction |
| `--tycho-accent-2` | The color of the area on which a dragged file is dropped, by default violet |
| `--tycho-font` | The font of the text drawn on a canvas, by default the font of the host |

The properties are read again when `theme` changes, hence a page may set them per theme, e.g. under `tycho-viewer[theme="light"]`.
A value written with `light-dark()` is read in the color scheme of the page.
A page that sets `--tycho-accent` and `--tycho-accent-text` on its root gives its accent to the viewer and to the parts of the runtime outside the viewer, e.g. a `<tycho-slider>`.
Outside the viewer, the text on the accent is black unless the page sets `--tycho-accent-text`.

```css
:root {
  --tycho-accent: light-dark(#236060, #ca923e);
  --tycho-accent-text: light-dark(#ffffff, #000000);
}
```

The colorbars of each panel are the CSS parts `colorbars` and `colorbars-<id>`, where `<id>` is the id of the declared panel.
A page thus hides them with `tycho-viewer::part(colorbars) { display: none; }`, or shows those of one declared panel only.

## Events

The viewer fires the events below, which bubble out of a shadow root.

| Event | Detail |
|---|---|
| `tycho-drawn` | `null`, once the first frame of a scene is drawn |
| `tycho-step` | `{id, index, at}`, i.e. the id, the index, and the time in seconds of the step that playback reached |
| `tycho-fps` | a [FrameReport](javascript-reference.md#framereport), or `null` once a second has passed without a draw |
| `tycho-play` | a [PlayDetail](javascript-reference.md#playdetail), at each press of Play or of the keys Space and `k` |
| `tycho-input` | an [InputDetail](javascript-reference.md#inputdetail) |
| `tycho-sketch` | a [SketchDetail](javascript-reference.md#sketchdetail) |
| `tycho-pull` | a [PullDetail](javascript-reference.md#pulldetail) |
| `tycho-board` | a [BoardDetail](javascript-reference.md#boarddetail) |
| `tycho-view` | a [ViewDetail](javascript-reference.md#viewdetail), at the first draw of each panel with a 2d camera and at each change of its view |

A deck advances the scene by one step per click with `next()`.

```js
const viewer = document.querySelector('tycho-viewer');
viewer.addEventListener('tycho-step', (ev) => console.log(`reached ${ev.detail.id} at ${ev.detail.at} s`));
document.querySelector('#next')?.addEventListener('click', () => viewer.next());
```

A page that hides the Playback group can show the frame rate in an element `#rate`.

```js
const rate = document.querySelector('#rate');
viewer.addEventListener('tycho-fps', (ev) => (rate.textContent = ev.detail === null ? '–– fps' : `${ev.detail.drawn} fps`));
```

## The clock

The Playback group of the footer starts with the clock, the element `<tycho-clock>`, i.e. the Play button and, to its right, the scrubber over the frames.
The clock is played and paused with this one button, and with the keys Space and `k`.
The viewer returns the clock as `clock`, or null without a `playback` control.
Each press of Play, Space, or `k` fires the event `tycho-play` with the state of the clock after the press.
A page disables the clock while there is nothing to play, and the keys of the clock, i.e. Space, `k`, the left and right arrows, Home, and the digits, are then ignored too.
In the example below, each press of Play starts the timeline from its first frame.
The clock is paused by `seek`, hence `play` is called after it.

```js
const showTransfer = (transfer) => {
  viewer.clock.disabled = transfer === null;
};
viewer.addEventListener('tycho-play', (event) => {
  if (!event.detail.playing) return;
  viewer.seek(0);
  viewer.play();
});
```

A page with a clock bar of its own, such as the catalog tool, places a `<tycho-clock>` in it and plays, pauses, and seeks the viewer from its events, as described under [TychoClockElement](javascript-reference.md#tychoclockelement).

## The slider

The slider of the runtime is the element `<tycho-slider>`, i.e. a label, a track, and a box with the typed value, in one row.
The sliders of a scene and of the pages of the site are drawn with it.
Its attributes are `label`, `unit`, `min`, `max`, `value`, `step`, `scale`, `decimals`, `snap`, `disabled`, `compact`, `stacked`, and `colormap`, as described under [TychoSliderElement](javascript-reference.md#tychosliderelement).

The stops of a slider are values on which the thumb snaps, each with a docking dot on the track and a name in a second row under the track.
The name of the stop on which the thumb is docked is bright.
The ends of a slider have neither a docking dot nor a name, unless a stop is given at `min` or at `max`.
The name of such an end may be a word, e.g. the model that the slider reaches there.
A stop without a `label` is named by its value.

The box is as wide as the widest value that the slider can show, hence no part moves while the thumb runs.
The label is never cut or covered.
When the label on one line, a track of 96 px, and the box do not fit in the width of the slider, the label and the box are drawn above the track, and the slider gets the attribute `narrow`.
The label then takes the width that the box leaves, and a long label wraps onto further lines.
The attribute `stacked` asks for this form at any width, e.g. for a slider with many stops whose names need the full width under the track.
An element with the attribute `slot="info"`, e.g. a `<tycho-info>`, is drawn after the label.

The sliders in a `<tycho-slider-group>` share the column of their labels, so that their tracks start at one place.
The group decides the form of all its sliders together, from its width only.

A slider with a `colormap` draws the filled part of its track in that colormap along its range, and its thumb in the color of its value.
Only the thumb takes the color of the value, and a docking dot looks the same on the filled and on the empty part of the track.
The colormap is a name of a colormap of the runtime, e.g. `plasma`, or a list of at least two `#rrggbb` colors at equal steps, with a `range` of the colormap that is `[0, 1]` by default.
The track of a list takes a color of the list every 2 px, and every color when the list is shorter.
A slider without a colormap draws its track in `--tone`, or else in the accent of the page.

```html
<tycho-slider-group>
  <tycho-slider label="Semi-major axis, a" unit="DU" min="0.02" max="5" step="0.0001" value="0.3"></tycho-slider>
  <tycho-slider label="Eccentricity, e" min="0" max="0.95" step="0.01" value="0.2"></tycho-slider>
  <tycho-slider label="Tolerance" min="1e-14" max="1e-6" scale="log" value="1e-12">
    <tycho-info slot="info" text="The relative tolerance of the integrator."></tycho-info>
  </tycho-slider>
</tycho-slider-group>
```

```js
const sigma = document.createElement('tycho-slider');
Object.assign(sigma, { label: 'Secondary parameter, σ', min: 0, max: 1, step: 0.001, value: 1 });
sigma.stops = [
  { value: 0, label: 'S2BP' },
  { value: 1, label: 'Earth–Moon' },
];
const mu = document.createElement('tycho-slider');
Object.assign(mu, { label: 'Mass ratio, μ', min: 1e-9, max: 0.5, scale: 'log', value: 0.01215, stacked: true });
mu.stops = [
  { value: 2.366e-4, label: 'Saturn–Titan' },
  { value: 0.01215, label: 'Earth–Moon' },
  { value: 0.10878, label: 'Pluto–Charon' },
];
const member = document.createElement('tycho-slider');
Object.assign(member, { label: 'Member', min: 0, max: 99, step: 1, value: 0 });
member.colormap = { name: 'plasma', range: [0.1, 0.9] };
document.body.append(sigma, mu, member);
```

## The divider

The divider of the runtime is the element `<tycho-divider>`, a bar that is dragged, or moved with the arrow keys, to set a length of a page.
A `vertical` bar stands between two parts side by side and sets the width of one of them.
A `horizontal` bar stands below or between parts and sets the height of one of them.
The border between two panels of a viewer is a divider too.

The neighbors of a divider are laid out by the page.
The length, in pixels, is written as the custom property named by `property` on the parent of the bar, or on another element set as its `target`.
The page reads this property in its own layout, e.g. in `grid-template-columns`.
The length is the one of the part before the bar, i.e. to its left or above it, or with `side="after"` the one of the part after it.

The attributes `min`, `max`, and `default` are lengths in pixels.
The length is clamped to `[min, max]`, also when the page changes either bound, e.g. after a resize of the window.
The arrow keys of the orientation of the bar move it by 16 px, and Home and a double click set the length back to `default`.
During a drag, the property is written at most once per frame, and each write fires an `input` event.
The end of a drag, a key, and a double click fire a `change` event.
The detail of both events is the length.

A divider is laid out with a width of zero, or a height of zero when horizontal, on the edge between the two parts.
A pointer is caught within 12 px around this edge, and within 28 px on a touch screen.
The line of the bar is drawn in the color of interaction while the bar is hovered, focused, or dragged.
A page hides a divider with `hidden` or with `display: none` where it stacks the two parts, e.g. on a phone.

With `collapsible="end"`, a drag that is released with less than 48 px left to the part after the bar removes this part.
A drag that is cancelled, e.g. by the browser taking over a touch, keeps the part.
For a bar without `side="after"`, the room left is measured from the length `extent`.
The length goes back to the one before the drag, the bar is hidden and gets the attribute `removed`, and `tycho-panel-removed` fires.
The page hides the part, e.g. with `hidden`, and shows it again when its property `removed` is set to false, which fires `tycho-panel-added`.
Both events bubble out of a shadow root.
A viewer whose `aside` is such a divider shows its Add panel button at the top right of its panels while the part is removed, also under `minimal`, and the button sets `removed` to false.
A viewer with the attribute `collapsible` removes its second panel in the same way, and its Add panel button brings the panel back at its size.
The layout of the state then gives the split a ratio of 1, hence a stored state keeps the panel removed.
The attributes are described under [TychoDividerElement](javascript-reference.md#tychodividerelement).

```html
<div class="row">
  <tycho-viewer scene="scene.tys" data="data.tyd"></tycho-viewer>
  <tycho-divider side="after" property="--chart" min="320" max="900" default="520" aria-label="Width of the chart"></tycho-divider>
  <section class="chart"></section>
</div>
<style>
  .row { display: grid; grid-template-columns: minmax(0, 1fr) 0 var(--chart); }
</style>
```

Between two panels of a viewer, the length is the width or the height of the first panel, and each panel keeps at least a tenth of the two.
Home and a double click set the split back to the one written in the scene.
The camera and the clock of the panels are kept while they are resized.
In a viewer with `kiosk`, the bar can be dragged but is left out of the order of the Tab key.

## A scene over the network


```js
const viewer = document.querySelector('tycho-viewer');
const [scene, data] = await Promise.all([fetch('scene.tys').then((r) => r.text()), fetch('data.tyd').then((r) => r.arrayBuffer())]);
await viewer.load(scene, new Uint8Array(data));
```

## Inputs

Below, a family is colored by a parameter, with the shared input `c` over it.
The page integrates the member picked on the colorbar with its own function `integrate`.
`tycho-input` is not fired for values set with `setInput`.

```js
viewer.addEventListener('tycho-input', (ev) => {
  if (ev.detail.id === 'c') void viewer.updateArrays(integrate(ev.detail.value));
});
viewer.setInput('c', 3.05);
await viewer.updateArrays(integrate(3.05));
```

## Arrays in memory

A page that computes what it shows passes its arrays with `loadArrays`, and replaces some of them with `updateArrays`, here with the positions `dragged` that it computed for a drag.

```js
const n = 2000;
const positions = new Float64Array(3 * n);
const time = new Float64Array(n);
const arrays = {
  'orbit/offsets': Uint32Array.of(0, n),
  'orbit/positions': { data: positions, shape: [n, 3] },
  'orbit/time': time,
};
await viewer.loadArrays(scene, arrays);
await viewer.updateArrays({ 'orbit/positions': { data: dragged, shape: [n, 3] } });
```

While the camera flies between two views of a views control, `updateArrays` waits, and the arrays are replaced when the flight has ended.
When `loadArrays` shows another scene during the flight, the promise of `updateArrays` is rejected.

## The board

A board is a shown panel with a 2d camera on which the person at the page draws, e.g. the first guess of a trajectory optimizer.
Its modes are described under [BoardMode](javascript-reference.md#boardmode), and its sketches under [Sketch](javascript-reference.md#sketch).
Below, each pull drawn on `p1` starts from the nearest marker of the page and is propagated, with the functions `nearestMarker` and `propagate` of the page.

```js
viewer.setBoardMode('p1', 'pull');
viewer.addEventListener('tycho-pull', (ev) => {
  const { panel, phase, origin, vector } = ev.detail;
  if (phase === 'start') viewer.setPullOrigin(panel, nearestMarker(origin));
  if (phase === 'end') propagate(origin, vector);
});
```

Sketches are restored from their control points, e.g. after their board was dropped.

```js
const kept = viewer.sketches.p1;
viewer.clearSketches('p1');
for (const s of kept) viewer.addSketch('p1', s.controlPoints, { controlPoints: true, closed: s.closed });
```

A page reads the curve of a sketch with `sampleSketch`, which gives points along it, and replaces its points with `setSketch`, which keeps its id.
The [options of a board](javascript-reference.md#boardoptions) are given with its mode, and are kept until they are given again.
Below, the board holds one sketch, which is left open.

```js
viewer.setBoardMode('p1', 'sketch', { single: true, closingRule: false });
```

### The pencil

With the attribute `board`, the person at the page draws without a script.
The [tool strip](#the-tool-strip) gets a pencil, which switches between the modes `'sketch'` and `'show'` the board of the panel that holds the strip, or else of the first panel that shows the declared panel of the attribute.
The [key `e`](../guide/html.md#keys) switches the board as the pencil does.
The pencil is shown pressed whenever the board is in the mode `'sketch'`, also when it was set with `setBoardMode`.
While the panel shows a 3d camera, the pencil is disabled, and a change of camera releases it.
A page disables the pencil of a board in place with the option `pencil: false`, e.g. while its data cannot be sketched, and the key `e` then passes over the board.
The viewer fires `tycho-board` for each change of mode that the page did not call for, so that a page can keep its own buttons in step with the pencil.
Beside the pencil, a button Select is disabled until the board is in the mode `'sketch'`.
While Select is pressed, a press acts as a press with Shift held, as described under [BoardMode](javascript-reference.md#boardmode), so that control points are selected on a touch screen without a keyboard.
Select is released when the board leaves the mode `'sketch'`.
The pencil and Select stay under `minimal`, and are hidden under `kiosk` and in a video.
Undo, Redo, and Clear of the strip act on the same board, and each is disabled in place while there is nothing to undo, redo, or clear.
pytycho writes the attribute with the argument `board` of `write_html`.

### The tool strip

The tool strip, the element `<tycho-tool-strip>`, is one column of tool buttons at the left edge of the top left panel, below its header.
The viewer returns it as `toolStrip`.
Its built-in tools are the pencil (`pencil`), Select (`select`), Undo (`undo`), Redo (`redo`), Clear (`clear`), Reset views (`reset`), the zoom tool (`zoom`), and the Table toggle (`table`).
By default, the strip shows the pencil, Select, Undo, Redo, and Clear with the attribute `board`, and the Table toggle while a panel has a Table.
The attribute `tools` of the viewer chooses the built-in tools instead, e.g. `tools="reset zoom"`.
Play is not a tool of the strip, since it is the button of [the clock](#the-clock).
A page adds a tool of its own with `addTool`, given an id, an icon, a label, and the kind `toggle` or `action`.
The label of each tool is its accessible name and its tooltip.
Each press of a tool sends the event `tycho-tool` with the id of the tool and, for a toggle, its state after the press.
A page cancels the built-in action of a tool with `preventDefault`, and a toggle is then switched back.
A switched-on tool is drawn in the color of interaction, `--tycho-interaction`.

```js
const strip = viewer.toolStrip;
strip.addTool({ id: 'grid', icon: 'table', label: 'Grid', kind: 'toggle' });
viewer.addEventListener('tycho-tool', (event) => {
  if (event.detail.id === 'grid') showGrid(event.detail.pressed);
});
```

One press of the zoom tool arms it.
A box then dragged over a panel, with a mouse or a finger, zooms that panel to the box, and the tool used before comes back.
Escape, or a second press of the tool, cancels it, and Reset views undoes the zoom.

The footer of the viewer keeps a place at its right end for the status and the main action of a page.
A page puts them there as children of the viewer with the attributes `slot="status"` and `slot="action"`.
When nothing else would be shown in the footer, e.g. in a viewer without a clock, the footer is left out.
The status and the action are then shown at the bottom right corner of the first panel of the bottom row, as the legend is shown at the bottom left corner.
They are shown above the legend and the readouts of the panel when fewer than 200 px are left beside these.
At most 360 px are given to the status and the action together, and a longer status is cut with an ellipsis.
The size of the panels and the place of the action are not changed when the status changes.
The header keeps a place beside the title for a menu of the page, e.g. a `<tycho-object-menu>`, which the page puts there as a child of the viewer with the attribute `slot="title"`.

### The sketch history

Each board keeps a [sketch history](javascript-reference.md#sketchhistory), i.e. the states of its sketches to which `undoSketch` goes back and from which `redoSketch` returns.
The person at the page goes back with Ctrl+Z or Cmd+Z, and returns with Ctrl+Shift+Z, Cmd+Shift+Z, or Ctrl+Y, as listed under the [keys](../guide/html.md#keys).
A page shows its own buttons with `tycho.icon('undo')` and `tycho.icon('redo')`, and disables each while `sketchHistory` gives 0 for it.

```js
const undo = document.querySelector('#undo');
undo.addEventListener('click', () => viewer.undoSketch('p1'));
viewer.addEventListener('tycho-sketch', () => (undo.disabled = viewer.sketchHistory('p1').undo === 0));
```

A stroke and a drag of a control point each keep a state.
A change by a call of the page keeps a state only when the page calls `markSketchHistory` after it.
Below, a button of the page replaces the points of a sketch with the result of its function `corrected`, and the page files the result under the name of the new state.
After `undoSketch` or `redoSketch`, the page finds its result again under `sketchHistory('p1').at`.

```js
const results = new Map();
document.querySelector('#correct').addEventListener('click', () => {
  const [sketch] = viewer.sketches.p1;
  const result = corrected(viewer.sampleSketch('p1', sketch.id));
  viewer.setSketch('p1', sketch.id, result.points);
  results.set(viewer.markSketchHistory('p1'), result);
});
```

The history and the options of a board are kept across `load`, `loadArrays`, and `updateArrays` for as long as the board is kept.
`reset()` empties the history and keeps the options.
Neither is stored over a reload.

### The board from a page

A page that draws its own buttons, or none, presses Select with `setSelecting` and reads it back with `selecting`.
Select is kept in step with the button, also on a board without a pencil.
`sketchSelection` gives the selected control points as a [SketchSelection](javascript-reference.md#sketchselection).

A [snap](javascript-reference.md#sketchsnap) moves control points of each sketch that changes, in every frame of a stroke or a drag and before its event.
Below, the first and the last control points of each sketch on `p1` are moved onto two orbits, with the function `nearestOn` of the page.
The selection is kept, and the sketch in each event is already snapped.

```js
viewer.setSnap('p1', (sketch) => {
  const points = Float64Array.from(sketch.controlPoints);
  const n = points.length;
  points.set(nearestOn(departure, points.subarray(0, 3)), 0);
  points.set(nearestOn(arrival, points.subarray(n - 3)), n - 3);
  return points;
});
```

The sketch of a stroke under way is sent with each live event of change `'add'`, and `sampleSketch` takes its id.
It is added to `sketches` at the release.

An [overlay](javascript-reference.md#overlay) paints what the page computes over a panel, e.g. a trajectory that follows the sketch.
It is painted at each draw, under the labels and the sketches with `under` and over them with `over`, in the CSS px of the viewer, clipped to the panel.
Below, the page draws its points `xs` and `ys` with the view of the panel, and calls `setOverlay` again whenever they change.

```js
const overlay = {
  over(g, v) {
    g.beginPath();
    xs.forEach((x, i) => g.lineTo(v.left + ((x - v.x0) / (v.x1 - v.x0)) * v.width, v.top + ((v.y1 - ys[i]) / (v.y1 - v.y0)) * v.height));
    g.strokeStyle = '#0af';
    g.stroke();
  },
};
viewer.setOverlay('p1', overlay);
```

`setPanelView` shows a box of the plane on a panel, and `panelView` gives the view that is shown.
The event `tycho-view` is fired after each draw in which the view of a panel with a 2d camera changed, e.g. after a pan or a zoom, so that a page sizes its marks to the scale of the panel.

### Sketches over a reload

The sketches of every board with a pencil, and whether its mode is `'off'`, `'show'`, or `'sketch'`, are stored in local storage with the state.
A board in the mode `'pull'` is stored as one in the mode `'off'`.
After a reload, the sketches are added again under new ids once the scene is shown, each with a `tycho-sketch` event of change `'add'`, `error` 0, and, when closed, `join` `{how: 'forced', gap: 0, radius: 0}`.
A page that listens from its start thus gets them as it gets drawn ones.
A stored mode other than `'off'` is set before the sketches are added, with the event `tycho-board`.
A page that adds its own sketches at its start calls `clearSketches` first, or they pile up at every reload.
A panel gets its stored sketches back only while it shows the same declared panel and plane.

Boards switched on with `setBoardMode` elsewhere are left to the page, which sets the mode and adds the sketches again after a reload.
Nothing is stored without the attribute `board`, under `kiosk`, or for a scene shown with `loadArrays`.
`reset()` and the Reset scene button clear every board, return every board with a pencil from the modes `'sketch'` and `'show'` to `'off'`, and discard the stored boards.
A stored board that cannot be read is left out, and blocked local storage is ignored.

## Video export

[`exportVideo`](javascript-reference.md#exportvideo) records the video of the [Export video button](../guide/html.md#the-video-export) from a script.

```js
import { exportVideo } from '@beeson-group/tycho';

const blob = await exportVideo(viewer, { size: '1080p', fps: 30, loops: 2 });
```

## Image export

The method `exportImage` of the viewer draws the viewer as it is shown into a PNG, and the method `copyImage` writes the same PNG to the clipboard, as the [Copy image button](../guide/html.md#the-image-copy) does.
Both take the options of `ImageOptions`.
With `trim: true`, the rows and the columns at the border of the image in which every pixel has the color of the background are cut, and a margin of 8 CSS pixels is kept around what is drawn.
The write to the clipboard is started before `copyImage` returns, hence Safari accepts a call from the handler of a click.
The promise of `copyImage` resolves to the PNG, and is rejected with a TychoError of rule `clipboard` when the browser cannot write an image to the clipboard or refuses to.

```js
const copy = document.createElement('button');
copy.textContent = 'Copy image';
copy.addEventListener('click', () => {
  viewer.copyImage({ trim: true }).catch((error) => (copy.title = error.message));
});
document.body.append(copy);
```

## Reading and evaluating

The data container, the validator, and the evaluator do not require a DOM.
The scene types, e.g. `Scene` and `Layer`, are generated from the JSON Schema, and their keys are described in the [scene reference](../reference.md).
Below, `sceneText` holds `scene.tys` and `dataBytes` the bytes of `data.tyd`.

```js
import { Container, evaluate, validate } from '@beeson-group/tycho';

const scene = JSON.parse(sceneText);
const data = await Container.parse(dataBytes);
validate(scene, data, scene.initial);
const result = evaluate(scene, data, scene.initial, 4);
console.log(result.panels.p1.layers[1].members[0].head);
```

## The table

The Table, the element `<tycho-table>`, lists one row per entry of a page, e.g. per member of a family or per transfer.
A page places it in a panel with `setTable`, and its columns, rows, and events are described in the reference of `TychoTableElement`.
With the attribute `multiple`, several rows are selected with Command or Control and with Shift, and with a press of half a second on a touch screen.
The detail of `tycho-select` then lists the selected rows in `ids`, with the primary row, the one clicked last, at the end.
With the attribute `hideable`, each row has an eye at its left end.
A click on the eye hides or shows its row, or every selected row when its row is selected, and sends `tycho-visibility` with the `ids` and their new state `hidden`.
The page keeps the state in the `hidden` of its rows.

```js
const table = document.createElement('tycho-table');
table.multiple = true;
table.hideable = true;
table.addEventListener('tycho-select', (event) => draw(event.detail.ids));
table.addEventListener('tycho-visibility', (event) => {
  for (const id of event.detail.ids) transfers.get(id).hidden = event.detail.hidden;
  table.rows = [...transfers.values()].map((t) => ({ id: t.id, color: t.color, hidden: t.hidden, values: { name: t.name } }));
});
viewer.setTable(table);
```

## The member strip

The member strip, the element `<tycho-member-strip>`, chooses a member of a family, as described in the reference of `TychoMemberStripElement`.
Its count, `member n of N`, is drawn at its right end.
A page that places the count elsewhere, e.g. on a line of its own on a phone, adds a `<tycho-member-count>` whose attribute `for` is the `id` of the strip.
This element shows the count of the strip with the same text, digits, and width, and the strip then leaves its own count out.
The page lays the element out in its own grid and may set its `text-align`.

```html
<div class="bar">
  <tycho-member-strip id="member"></tycho-member-strip>
  <tycho-member-count for="member"></tycho-member-count>
</div>
<style>
  .bar { display: grid; grid-template-columns: minmax(0, 1fr) auto; grid-template-areas: "strip strip" "count status"; }
</style>
```

## Icons

`icon` returns an icon of the viewer for a page around it, here the cog of the settings at the right end of the header.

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
  <div id="settings" hidden>Units</div>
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
