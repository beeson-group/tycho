# Glossary

The words used in TyCHO in a narrower sense than in everyday English, and the words coined for TyCHO, are defined here, each with one meaning across pytycho, the runtime, the schema, and the docs. An entry is added the moment a term is settled, hence the file grows as terms are settled, and the names in the code are chosen after it. Before a word is coined, the word that astrodynamics, NumPy, matplotlib, Plotly, or everyday English already has is used instead.

## Array reference

The JSON object `{"sha256", "dtype", "shape"}` with which an array of a data container is referred to in an object. The array is stored in the container with its SHA-256 as its name.

## Attribute

One number of a whole trajectory set, such as the mass ratio of the system in which every member was computed.

Avoid "parameter", which is one number per trajectory.

## Artwork

The kind of a surface map that is painted by hand, such as the maps of Phobos and Deimos.

## Blob

The data container of the catalog in which the members of one branch are stored, named by its own SHA-256.

## Board

A panel with a 2d camera on which the person at the page draws with the pointer, in place of moving the camera. What is drawn is a sketch or a pull, by the board mode that the page or the pencil sets, and the viewer sends it to the page as an event.

Avoid "canvas" and "whiteboard".

## Body-fixed frame

The frame of a planet or a moon that turns with its surface, with its z axis on the north pole and its x axis on the prime meridian, as in the rotation model of the IAU.

## Branch

The part of a family that is told apart by a symmetry or a resonance, such as the northern and the southern halo orbits, or the periapsis and the apoapsis branch of a Broucke family.

## Camera switch

The control in the header of a panel that names the camera of the panel and lists the cameras that the panel can show, i.e. a 3d camera and the planes xy, xz, and yz of the display frame. The camera that is chosen is kept in the state of the page for this shown panel. A declared panel can leave the camera switch out.

Avoid "view switch", "projection switch", and "2d/3d toggle".

## Candidate

A periodic orbit whose closure, i.e. the norm of its state after one period minus its initial state, exceeds `CLOSURE_TOLERANCE` times the Frobenius norm of its monodromy matrix, or `EXTENT_TOLERANCE` times its extent. An orbit that cannot be propagated over its period is a candidate as well. Whether an orbit is a candidate is computed, and never stored.

Avoid "guess" and "arc".

## Canonical bytes

The ASCII text, with sorted keys and without whitespace, into which the kind and the recipe of an object are written before the SHA-256 of its identifier is taken. Each number is written there as `=` followed by the 16 hexadecimal digits of its binary64 bits.

## Caption

The strip below the panels in which a readout may be shown.

## Catalog

The objects published at tycho.observer, of every kind and of every system, each with its recipe, its parameters, and its source. The catalog of a page is the part that the page is given, such as the periodic orbits of one release.

## Channel

A quantity stored at every sample of a trajectory, such as the time or the true anomaly.

Avoid "time history" and "attribute".

## Choice

An input that holds one of a list of strings, such as the name of a frame or of a colormap.

## Clock

The time of the animation, which is shared by every panel, so that all panels move together.

## Clock channel

The channel of the trajectories whose value is read as the time of the animation. A scene may offer several, and the person at the page switches among them with the playback control.

Avoid "active channel" and "independent variable".

## Clock mode

How the clock places each trajectory. In mode "fraction", every trajectory runs from its first to its last sample in one loop, whatever its period. In mode "epoch", every trajectory shows the same value of the clock channel, which is usually a time.

Avoid "value" for the mode "epoch".

## Closing rule

The rule by which the viewer decides on the release of a stroke whether its sketch is closed, from where the stroke crosses itself and from how near it ends to its start.

## Colormap variable

The quantity that the colormap of a page maps to colors, e.g. the Jacobi constant of each member on the catalog page.

Avoid "color by".

## Context

The trajectory set, the trajectory, and the sample in which an attribute or a channel has a value. A body with a trajectory has a context between two samples, with the weight of the second one, in which every channel is interpolated.

## Control point

One of the points of a sketch that give its curve, which is a B-spline. The curve follows the control points, and an open sketch starts at its first control point and ends at its last one. The person at the page drags a control point to bend the curve near it.

Avoid "node" and "vertex". Avoid "handle" as well, which is used for the draggable button with six dots in a panel header, i.e. the frame handle.

## Convention

A rule of TyCHO that is followed by default and may be argued with, as opposed to a hard invariant.

## Current member

The member of a slot whose orbit is drawn, and whose values are shown in the readouts. On the catalog page, it is the member at which the slider stands. It is told apart from a selected member. In a layer of a parameter panel, it is the member that the input of the layer shows.

## Data container

The binary file `data.tyd`, in which the named, typed arrays of a scene are stored.

Avoid "data file" and "view" for an array of the container.

## Date

A number part shown as a calendar date, `YYYY-MM-DD` or `YYYY-MM-DD HH:MM`, whose value is a number of days after the epoch of the date. The epoch of a date is a date and a time, as in astrodynamics, and it is not related to the clock mode "epoch".

## Display frame

The frame in which a panel draws.

## Displayed member

A member of a branch that the catalog tool displays. A branch of more than 1000 members has 1000 displayed members, at equal steps of arc length, and every member of a smaller branch is displayed.

## Divider

A bar between two parts of a page, or between two panels of a viewer, that is dragged or moved with the arrow keys to set the width or the height of one of them. It is the element `<tycho-divider>` of the runtime.

Avoid "splitter" and "resizer".

## Domain

The trajectory sets over which a slider ranges, whose values of the slider's parameter are the values at which the slider stops.

## DyLAN access verification page

The page of tycho.observer at `access/` on which a holder of a DyLAN license is let into the DyLAN-licensed tools. Each locked entry of the header leads there with `?for=` and the folder of its tool.

## DyLAN-licensed

Said of a tool of the site, i.e. Propagator, Corrector, and Optimizer, that only holders of a DyLAN license may use. Its folder is kept outside this repository, and its entry is shown locked in a build of the site without it.

Avoid "gated".

## Enhanced

The kind of a surface map that is made from measurements but whose colors are not the natural ones, e.g. stretched, tinted, or simulated from radar.

## Ephemeris trajectory

The path from a dated state, propagated in the ephemeris model on the SPICE kernels of the Solar system page. It is an object of the kind `trajectory` in the model `ephemeris/1`, and it is computed only by a worker of the licensed site, as #360 describes.

## Evaluator

The pure function of the runtime that returns what each panel draws at a frame index. It is held to the answers of the conformance corpus.

## Extent

The largest distance of the positions of a periodic orbit over one period from its initial position. The positions are those of the samples of `propagate` at `CHECK_TOLERANCE`, hence pytycho and the runtime give the same extent.

## Family

Periodic orbits that are continued from each other. In a catalog, a family is given by its system, its name, and, where it has them, its libration point and its branch.

## Feature

A named part of the scene format that a scene declares in its `requires` list, so that a reader that does not implement the part rejects the scene.

## Flight

The move of the camera from one view of a views control to another, over 2.5 s, in place of a cut. The body of the view keeps its place on screen, or glides to its place in the new view along a straight line, while the width of the view changes by orders of magnitude.

Avoid "zoom" and "transition".

## Forced model

A model whose equations depend on the independent variable, e.g. the ER3BP and the BCR4BP. A state of a forced model is given with its epoch, i.e. the value of the independent variable at the state.

## Frame

A reference frame, i.e. the coordinate system in which positions are expressed, such as the rotating frame of the restricted three-body problem.

Avoid "frame" and "animation frame" for an instant of the animation, which is a frame index.

## Frame count

The number of frame indices in one loop.

Avoid "steps" and "frames".

## Frame handle

The button at the left of a panel header, with six dots and the label of the display frame of the panel. A drag of the frame handle, or of the rest of the header, moves the panel. When the frame of the panel is a per-panel choice, a chevron with the list of frames follows the label.

Avoid "chip".

## Frame index

The integer number of an instant of the animation. Two indices that differ by a whole loop are the same instant.

Avoid "animation frame", "step", and "tick".

## Frozen recipe

The recipe of a kind of object whose keys and their meaning are fixed for a model, so that the identifiers computed from it stay valid. The recipes of the kinds system, periodic orbit, family, trajectory, transfer, and low-thrust transfer are frozen for the models listed on the Objects page of the docs.

## Ghost

The members of a family born at a bifurcation, drawn as a dashed curve in the parameter panel of the catalog page while the family that bifurcates is shown. A ghost does not change the axes of the panel.

## Hard invariant

A rule of TyCHO that is never traded away for another goal, and that an agent does not break without asking first. The hard invariants are listed at the top of `AGENTS.md`.

## Home view

The first view of a views control, e.g. the whole solar system, from which the person at the page goes to the other views.

## Identifier

The 32 characters computed from the kind and the recipe of an object, by which the object is cited, linked, and found.

## Inner view

A view of a views control that belongs to another view of the control, e.g. a moon of a planet. The buttons of the inner views of the shown view are shown in a second row of the control, and so are those of the view that the shown inner view belongs to.

## Input

A value that the person at the page can change, such as the member shown, a numeric slider, a list of 2D coordinates, or whether a layer is visible. An input is of kind parameter, choice, toggle, number, or points_2d, and it is either shared by every panel or held per panel.

Avoid "variable", "selector", and "state" for an input.

## Kernel

The Gaussian falloff with which a highlight also brightens the members whose parameter values are close to the value of the highlighted member.

## Keyframe

A value given at a time of the timeline, together with the easing toward the next keyframe. A value that moves along the timeline is given as a list of keyframes.

Avoid "key", "tween", "shot", and "camera key".

## Kind

What an object is, such as a system, a periodic orbit, or a family. The fields of a recipe are fixed by the kind of its object.

The kind of a surface map on the page Surface maps of the site is Real, Enhanced, or Artwork.

## Layer clock

A clock of one layer, by which the layer reads its own channel rather than the clock channel of the scene.

## Light

The body of a scene from whose position the spheres are lit under a 3d camera, e.g. the Sun, so that a planet has a day side and a night side. Under a 3d camera, its own sphere is drawn bright over its whole disc, with a glow around it.

Avoid "sun" and "lamp" for the light of a scene.

## Light mark

The sun icon that the viewer draws at the edge of a 3d panel, in the direction of the light of the scene, while the light is outside the panel or behind the camera.

## Locator

The files of a release of the catalog in which the identifier of every periodic orbit is mapped to its branch and its row.

## Loop

One cycle of the animation, after which the frame index starts over.

Avoid "loop" for a periodic trajectory.

## Member

One trajectory of a trajectory set, as an orbit is a member of a family.

## Morph

A layer that deforms declared curves and regions continuously along a closed-form homotopy over the timeline.

Avoid "tween".

## Network diagram

A drawing of a feed-forward neural network, in which the neurons of each layer of the network stand in a column, and a connection, a straight line, joins each neuron to every neuron of the next column. It is built by `Scene.network_diagram` from `trajectories` and `points` layers, and it is not a kind of layer.

Avoid "sketch", which is a curve drawn on a board. Avoid "layer" for a column, "node" for a neuron, and "edge" for a connection, since a layer is a part of a panel and an edge is the outline of a marker.

## Object

One entry with a kind and a recipe. Objects are what the catalog is made of, and what is passed between tools, scripts, and talks.

Avoid "record".

## Overlay

What a page paints over a panel with a 2d camera at each draw of the viewer, below or above the labels and the sketches of the panel, e.g. a trajectory that follows a sketch.

Avoid "layer", which names the parts of a panel in the scene.

## Page

The one HTML file that a user shares, in which a scene and the runtime are embedded, and which works offline.

Avoid "visualization", "demo", "deliverable", and "bundle".

## Panel

One picture on the page, with its own display frame, camera, reference trajectory, and layers.

Avoid "view", "plot", and "subplot".

## Panel area

The part of the page in which the panels are laid out.

Avoid "stage".

## Parameter

One number per trajectory, such as the Jacobi constant of each member of a family. An input of kind parameter holds a value of a parameter, and the member whose value is nearest is shown. The built-in parameter `@index` is the number of the member in its set. The parameters of an object are the numbers reported with it, which are kept outside its recipe.

Avoid "selector", and "value" or "derived" for the parameters of an object.

## Parameter panel

A panel in which one parameter is plotted against another, with one point for each member. A click or a drag on it sets a parameter input to the value of the nearest member, and the member that the input then shows becomes the current member. Among several members with one value, this is the first. In a scene, it is a declared panel of kind `parameters`, in which the members of its trajectory sets are plotted and an input of kind parameter is set. Such a declared panel does not have a display frame, a camera, or a reference trajectory. The parameter panel of the catalog page is drawn by the page itself beside the viewer, and it is not a declared panel of the scene.

Avoid "chart", "scatter plot", and "family plot".

## Part

One item of the list from which the text of a readout or a label is built, such as a fixed string or the value of a channel.

## Place

Where a readout is shown, either in a panel or in the caption.

## Pencil

The button in the header of a panel with which the person at the page switches the board of this panel between the mode `sketch`, in which sketches are drawn and edited, and the mode `show`, in which they are shown without their control points. It is shown on the panels of the declared panel that the attribute `board` of the viewer holds.

Avoid "pen", which is a kind of pointer, and "draw button".

## Piece

A stretch of a family between two gaps, which the parameter panel of the catalog tool draws as a separate line.

## Playback

The control that plays and pauses the clock and switches the clock channel.

Avoid "transport".

## Points 2D

An input that stores a mutable list of 2D coordinates edited in a compact 2D picker pad.

Avoid "picker_state".

## Portrait

The form of a body with a true size under a 2d camera, i.e. its sphere seen from the portrait longitude and latitude, with north up on the screen, whatever the plane of the panel. pytycho sets the portrait of each shipped map, e.g. Jupiter at its Great Red Spot.

Avoid "face" and "disc".

## Primary row

The selected row of a Table that was clicked last. With several rows selected, it is drawn with a thin line above and below it. On the catalog page, it is the row of the current member.

## Pull

A vector that the person at the page draws on a board by a drag, from an origin to the pointer, as the band of a slingshot is pulled. The viewer sends the pull to the page while it is drawn, and keeps nothing of it.

Avoid "drag" and "arrow", which is a kind of layer.

## Pulsating frame

The frame of two bodies, a primary and a secondary, that move along trajectories. Its x axis points from the primary to the secondary, and its z axis along the angular momentum of their relative motion. Its unit of length is the distance between the two bodies, and its origin is their barycenter, mu of the way from the primary to the secondary. For two bodies on circular orbits, it is the rotating frame of the circular restricted three-body problem (CR3BP). Its frozen variant keeps the axes and the unit of one date, and has its origin at the primary. Pages call it the frame of the pair.

## Pulse

One lighting of a network diagram, which starts at a time of the timeline and runs from the first column to the last.

## Readout

A text that shows current values, such as the time or the Jacobi constant of the member shown.

## Real

The kind of a surface map that is a mosaic of photographs in natural color, such as the map of the Earth.

## Recipe

What is needed to recompute an object, e.g. the model, the mass ratio, the initial state, and the period of a periodic orbit. Only the kind and the recipe of an object are hashed into its identifier.

## Reference trajectory

The one trajectory that a panel follows, at whose current sample the bodies and the readouts of the panel are placed and read.

Avoid "driver" and "context".

## Release

The files of the catalog as cut in one month, named by year and month, such as `2026.12`. The files of a release are never changed or deleted.

## Revolution

One traversal of a periodic trajectory. A loop may run several revolutions of every periodic trajectory.

Avoid "lap" and "period", which is the duration of one revolution.

## Runtime

The JavaScript that draws a scene in the browser, which is embedded in every page and published on npm as `@beeson-group/tycho`.

## Sample

One stored point of a trajectory, with the value of every channel at this point.

## Save as HTML

To write a tool of the site into one file that works offline, with its stylesheets, its scripts, the runtime, and the files that it reads embedded. The periodic orbit catalog page is the catalog tool saved as HTML.

## Scene

What is shown on a page, as described by the scene document `scene.tys` and the data container `data.tyd`.

## Scene document

The JSON file `scene.tys`, in which what is drawn from the arrays of the data container, and how, is described.

## Select

The button beside the pencil with which the person at the page selects control points on a touch screen. While it is pressed, a press on the board acts as a press with Shift held. It is disabled while the pencil is released.

Avoid "lasso" and "selection mode".

## Selected member

A member that the person at the catalog page has added to the drawn members with Command or Control, e.g. by a click on its row of the Table or on its point in the chart. The selected members are drawn together with the current member, each in its color under Colormap variable, and they are marked in the chart and the Table. At most nine members are selected at once.

## Selection box

The box drawn 12 px out from two or more selected control points of a sketch, with which the person at the page moves, rotates, and scales them together. A drag inside the box moves the points, a drag of a corner scales them about the opposite corner, and a drag in the rotation zone, i.e. outside the box and near a corner, rotates them about the center of the box. A box whose shorter side is under 66 px only moves.

Avoid "frame", which is a reference frame, and "bounding box".

## Send

The button of the catalog tool whose menu opens the current member in a DyLAN-licensed tool, as `#tyo=` in the link of the tool.

## Single object

The tool of the site at `o/`, on which the objects of a link, an address of the catalog, or a `.tyo` file are drawn and described. Its short name in the header is Object.

Avoid "page of an object".

## Sketch

A curve that the person at the page draws on a board, kept as a cubic B-spline that the viewer fits to the stroke, i.e. to the path of the pointer from its press to its release.

Avoid "drawing", "path", and "curve" for the fitted spline with its control points.

## Sketch history

The states of the sketches of a board to which the person at the page goes back and from which they return, each kept after a stroke, after a drag of a control point, or by a call of the page. Each state has a number as its name, under which a page files its own data for it.

Avoid "undo stack" and "step" for a state.

## Snap

A function of the page that moves control points of each sketch of a board that changes, e.g. to keep the ends of a stroke on two orbits. The viewer applies it in every frame of a stroke or a drag, before the event of the change.

Avoid "constraint" and "projection".

## Slider

The control that sets an input of kind parameter or number, stopping at parameter values in a domain or sweeping continuously over `[min, max]`.

## Slot

The choice of one family branch of a catalog and of one of its members, the current member, with the filters of the members. The catalog page has one slot, and a page that compares two orbits has two.

## Source

Where an object comes from, such as JPL, DyLAN, or the person who contributed it.

Avoid "provenance".

## SPICE kernel

A file of the SPICE toolkit of [NAIF](https://naif.jpl.nasa.gov/), the Navigation and Ancillary Information Facility of NASA at JPL. The solar-system example reads the positions of the Sun, the planets, Pluto, and 13 moons from the ephemerides of SPK kernels, such as `de440s.bsp`. `examples/solar-system/kernels.json` lists each SPICE kernel with its URL, SHA-256, and size.

Avoid "kernel" alone, which names the falloff of a highlight, and "BSP file".

## Start date

The date at which an object is sent to the ephemeris model, read as 00:00:00 TDB of that day. It is the epoch of the ephemeris trajectory.

## Step

A named time of the timeline at which a presentation stops, so that one click of the presenter plays the animation to the next step. The word is used in the same sense in the slides template.

Avoid "stage" and "chapter".

## Surface

A layer that draws a 3D height field over a 2D domain, from a stored height grid in `data.tyd` or a declared closed-form analytic field.

Avoid "mesh" and "plot".

## System

One pair of bodies with one model and one mass ratio, which is the value that JPL reports, such as the Earth-Moon system in the circular restricted three-body problem.

Avoid "mass parameter" for the mass ratio.

## Tab store

The saved state of the pages of the site and of its tools, kept per browser tab by `tycho.session` of the runtime, in IndexedDB under an id of the tab held in sessionStorage.
A page written by pytycho does not use it.

Avoid "session", which is the name of the module only.

## Tabs

The control that sets a choice, with one tab per value.

## Tag

A string that labels a whole trajectory set, by which a set is found among others.

## Texture

The equirectangular map of the surface of a body, or the radial strip of its rings, stored as a PNG, JPEG, or WebP file in a `uint8` array.

Avoid "skin", and avoid "image", which is the picture drawn in place of the dot of a body.

## Thrust setting

One entry of the thrust of a low-thrust transfer, i.e. a throttle and a direction of the thrust that hold from the time of the setting to the time of the next one, or to the arrival for the last one.

## Toggle

An input that holds true or false, and the control, drawn as a checkbox, that sets it.

## Tool

A page of tycho.observer, for which the runtime and the catalog are fetched from the site. A tool is not a Page, which is one file and works offline.

## Trajectory

One computed trajectory, stored as a sequence of samples.

Avoid "track", "trace", and "curve".

## Trajectory set

Trajectories that share a frame and a meaning, such as a family of periodic orbits, a manifold, or a grid of initial conditions.

Avoid "track set" and "family" for a set that is not a family.

## True size

The size at which a body layer with `true_size` draws a body, i.e. its radius, as a sphere under a 3d camera and as its portrait under a 2d camera. The dot of the layer is drawn while the sphere is smaller than the dot on the screen.

Avoid "real size" and "globe".

## Truncation order

The number of terms of a series that are summed before the sum is cut off, as in the `terms` of a `morph` layer with the map `zeta`, which evaluates the Riemann zeta function from this many terms.

Avoid "degree" and "length" for it.

## View

What the camera of a panel shows, which the person at the page may move, reset, or hand back to the keyframes of the timeline. A view of a views control is the view of a declared panel from its declared camera.

Avoid "view" for a panel or for an array of the data container.

## Views control

A control with one round button per view, each drawn as the image of a body, e.g. the Sun for the whole solar system and Mars for a panel about Mars. A press of a button shows the declared panel of its view in the first shown panel. A view may have inner views. In a views control with view toggles, a hold of a button flips the toggle of its view, e.g. whether its body is drawn.

## Viewer

The `<tycho-viewer>` element, in which a scene is shown on a page.
