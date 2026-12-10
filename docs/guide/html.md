# The HTML page and the export

## Writing a scene

- {meth}`Scene.write_html(path) <pytycho.Scene.write_html>` writes one page that holds the scene, its data, and the runtime.
  It returns the size in bytes of every stored array and of the page.
- {meth}`Scene.write(tys_path, tyd_path) <pytycho.Scene.write>` writes the scene document `scene.tys` and the data container `data.tyd`.
  Both are serialized before either file is opened, hence a scene that fails its checks does not leave a file half written.
  The two files are read by a page you write yourself.

{func}`pytycho.build_html` and {func}`pytycho.write_html` do the same from a document and a container already written, e.g. read back from disk.
The first returns the page as a string, and the second writes it and returns the sizes.

## What the page holds

The page embeds both files base64-encoded in two `<script type="application/octet-stream">` elements, hence a string of the scene cannot close a script tag.
Each array of the container is already compressed in three steps (rule `shuffle-delta-deflate` of the [scene format](../format.md)).

1. The bit patterns of each column are delta-coded down the rows.
2. The bytes of the differences are shuffled, i.e. the bytes at the same position within their element are put next to each other.
3. The shuffled bytes are deflated in chunks of about 1 MiB.

Consecutive rows of a smooth trajectory are close, so the three steps roughly halve its size.
The `<tycho-viewer>` element inflates the chunks with the native `DecompressionStream` of the browser.
The inlined runtime weighs about 850 KB.

Every string of a scene is written into the page as text, never as markup (rule `plain-text`), and the `<title>` of the page is escaped.

Chrome does not hold a string longer than 536,870,888 characters.
Hence `build_html` rejects a scene or data whose base64 is longer, and such a scene has to be [thinned](thinning.md) or store fewer channels.
The page requires WebGL.
What the viewer changes is stored per browser in local storage, under a hash of `scene.tys`.

## Using the page

The top bar holds the title, the controls of the shared inputs, and the Add panel button.
A press of the Add panel button opens a menu with one item for each declared panel.
A press of an item adds its panel by splitting the largest one.
A page holds at most eight panels.

On a phone in landscape, at most 500 px high, the panels take the whole height.
The top bar, the tiles of the caption, and the footer are then stacked in a column at the right, scrolled with a finger.

### The panel header

The frame handle at the left names the frame of the panel, and its chevron switches it when the frame is a per-panel choice.
The header also holds the other per-panel inputs, the camera switch, a house icon that resets the view, and a × that closes the panel.

The camera switch offers the 3d camera and the planes xy, xz, and yz of the display frame.
The move to a new camera is animated, unless the browser asks for reduced motion.
A camera shows its moved view again when it is chosen again, until the view is reset.
The chosen camera is kept in the state of the page.
A scene leaves the switch out of a panel with `camera_switch=False`, e.g. for data in two dimensions.

With `write_html(path, board="plane")`, every panel that shows the declared panel `plane`, which must have a 2d camera, gets a pencil icon.
While the pencil is pressed, a drag draws a sketch, i.e. a smooth curve fitted to the path of the pointer, and a drag of a control point bends it.
Shift and a click, or a click while the Select button beside the pencil is pressed, adds a control point to the selection or removes it.
A drag with Shift from empty space selects the control points inside its rectangle, and a double click or a double tap on a curve selects all of its control points.
A drag of a selected point moves every selected point, and a click on empty space empties the selection.
Two or more selected points are drawn in a selection box, which moves them with a drag inside it, scales them with a drag of a corner, and rotates them with a drag just outside a corner.
With the pencil released, the sketches stay shown without their control points, and a drag moves the view.
Scripts read the sketches as described under [The board](../api/javascript.md#the-board).

### Moving panels and views

| Gesture | Effect |
|---|---|
| A drag of a panel header onto another panel | Moves the panel to the side that the drop marker shows, or swaps the two at the center |
| A drag of the gap between two panels | Resizes them |
| A double click on a panel | Resets its view |
| A drag on a 3d panel | Turns the view about the up axis of the camera, or tilts it toward this axis |
| A drag on a 2d panel, Shift with a drag, or a drag with the middle button | Pans |
| The wheel or a pinch | Zooms |
| A drag with the right button | Zooms by a factor of 2 for each 100 CSS px, in when up |

While the pointer is over a 3d panel, its keys are listed at its foot, except under `minimal` and `kiosk` and on phones.

### Colorbars and parameter panels

A colorbar shows a colormap against its values at the top right of a panel.
Its end numbers carry enough significant digits to show their difference, and at least three.
When a shared parameter input is over the same parameter, the colorbar is a second slider for it, except on a kiosk page.
Its marker shows the value of the input.
With the colorbar focused, the arrow keys move the input by one stop, PageUp and PageDown by ten, and Home and End to the ends.

A parameter panel plots one parameter of the members against another.
The marker, a dot in a ring on a crosshair, shows the member of the shared parameter input.
A click or a drag near a member, within 48 px with a mouse or 22 px with a finger, makes it current.
Among members with one value, the first is shown.
With a mouse, the values of the member under the pointer are written beside it.
A drag away from the members pans, and the wheel over the numbers of an axis zooms this axis alone.
A second finger takes back the member chosen by the first, so that a pinch keeps the current member.
With the plot focused, the arrow keys go to the next and to the previous value, `+` and `-` zoom, and `0` resets the view.
The menus `x` and `y` in the header pick the parameter of an axis when the scene gives it by a choice.
A panel too small for the tick numbers and the axis titles plots the members without them.

### Keys

The keys act while the viewer has the focus, unless the focused control takes the key, as a button takes Space.
Text fields and selects keep every key.

| Key | Effect |
|---|---|
| Space or `k` | Plays and pauses |
| Right and left arrows | Steps by one frame index and pauses, or by ten with Shift |
| Home or `0` | Goes to frame index 0 |
| `1` to `9` | Goes to as many tenths of the loop |
| `f` | Resets the view of every panel |
| `e` | Presses and releases the pencil of a panel |
| Ctrl+Z or Cmd+Z | Goes back one state in the sketch history of a panel |
| Ctrl+Shift+Z, Cmd+Shift+Z, or Ctrl+Y | Returns to the state that the last Ctrl+Z left |
| Up and down arrows | Moves the first slider over a shared input by one stop, or ten with Shift |
| `x`, `y`, `z` | Shows a 3d panel from the positive side of the axis, or the negative side with Shift |
| `.` and `,` | Turns a 3d panel about the up axis by 15 degrees, or 90 with Shift |
| Escape | Closes an open menu or the export options |

The keys `x`, `y`, `z`, `.`, and `,` act on the 3d panel under the pointer, or on every 3d panel when the pointer is over none.
The key `e` acts on the panel under the pointer when this panel has a pencil, and otherwise on the first panel with a pencil.
The keys of the sketch history act on the panel with a pressed pencil on which the last press of the pointer was made, and otherwise on the first panel with a pressed pencil.
Without such a panel, they are left to the page.
After `f`, a panel whose camera has keyframes follows them again, a parameter panel shows every member, and any other panel is fitted to what it draws.
The keys that play, step, and seek require a playback control, except on a kiosk page.

## Embedding and kiosk pages

A page is embedded in another page, or on a reveal.js slide, through an iframe.

```html
<iframe src="loop.html" style="width: 100%; height: 600px; border: 0"></iframe>
```

`write_html(path, kiosk=True)` writes a kiosk page, meant for a slide.
A kiosk page hides the top bar, the panel headers, the tiles of the caption, and the footer, and plays at once.
The keys still work.
It starts from the initial state every time and does not store anything.
`write_html(path, kiosk="panels gradients")` writes a kiosk page that keeps the parts named in the string, here the panel headers and the gradients of the colorbars.
The words are listed under `kiosk` in the [JavaScript API](../api/javascript.md).
`write_html(path, kiosk_phone=True)` writes a page that is a kiosk on a phone only.
`write_html(path, autoplay=True)` writes a page that plays once it is loaded, with every control in place.

To put a scene on a slide without an iframe, paste the output of {func}`pytycho.build_embed` into the deck, and load {func}`pytycho.html.runtime_js` once per deck.
Each keyword of the call is an attribute of the viewer, e.g. `theme="dark"`.
To put the viewer in a page of your own, use the npm package ([JavaScript API](../api/javascript.md)).
On a page that is scrolled, give the viewer the attribute `pagescroll`, with which the wheel and the touches are left to the page until a panel is pressed.

## The video export

The Export video button in the footer records the current state as an MP4 video.
Its options are the size, the frame rate, and the number of loops, from one to four, and the number of frames and the length are shown beside them.
Start records the video with a progress bar and a Cancel button, and then downloads it, named after the title of the scene.
A viewer with the attribute `noexport` does not show the button.

The state is frozen during the recording, which starts at frame index 0.
Each frame is drawn at the progress that live playback would reach at its time, hence one loop lasts as long as it does live.
Every frame is drawn at a fixed size and pixel ratio, with the camera fit that the panels start with, so the video does not depend on the size of the window.

- The size is 1280 by 720, the default, 1920 by 1080, or the size of the panel area.
  The first two share one layout, at pixel ratios of 1 and 1.5.
  The panel area is taken at the pixel ratio of the screen, up to 2, lowered when H.264 cannot hold the size at the frame rate.
- The frame rate is 24, 30, or 60 frames per second.
  An export from the button is limited to 2000 frames and 90 seconds, and scripts can raise these limits.
  The options open at one loop and at the highest rate that keeps one loop within the limits, e.g. 24 for a loop of 72 seconds.
  A higher rate picked by hand is refused with its reason.
- Each frame holds the panels with their layers, tick numbers, axis titles, body labels, colorbars, and readouts, and the caption under them, in the fonts of the page.
  The title, the panel headers, and the controls are left out, and so is the caption of a kiosk page.

The frames are encoded as H.264 by the WebCodecs API of the browser and muxed into an MP4 by the runtime.
Without a WebCodecs H.264 encoder, the button is disabled, with the reason beside it.
The export does not fall back to VP9, since QuickTime rejects VP9 in an MP4.
Scripts export with [`exportVideo`](../api/javascript.md#video-export).

## The image copy

With the Copy image button, beside Export video in the footer, a PNG of the viewer is copied to the clipboard, e.g. to be pasted into a message or a slide.
The PNG is drawn as a frame of the video is, at the pixel ratio of the screen from 1 to 2, and its margins in which only the background is drawn are cut down to 8 CSS pixels.
A message above the footer is shown for four seconds, with the size of the copied image, or with the reason why the browser did not copy it.
A viewer with the attribute `noexport` or `minimal` does not show the button.
Scripts copy with [`copyImage`](../api/javascript.md#image-export).
