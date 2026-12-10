# Scene format

A scene is stored in two files.
The arrays are stored as named, typed arrays in the data container, `data.tyd`.
What is drawn from these arrays, and how, is described in the scene document, `scene.tys`, a JSON file.
The meaning, the type, and the default of each key of `scene.tys` are given in the [scene reference](reference.md).
What one key cannot say is explained on this page, i.e. the layout of the data container, the direction of a transform, the run of the clock and of keyframes, and the conditions that tie a key to another key or to the data.

The name of the broken rule is written at the start of each error of pytycho and of the runtime, e.g. `transform-channels: ...`.
Each rule is defined below in a bullet that opens with its name in backticks.
A scene is checked when it is written, for every value of its inputs, and again when its page is opened.

## The data container

The layout of `data.tyd` at version 2 of the container is given below.

```
bytes 0..3    magic word "TYCD", the ASCII bytes of the letters T, Y, C, and D
bytes 4..7    u32 little endian, the version of the container (02 00 00 00)
bytes 8..11   u32 little endian, the byte length of the JSON header, without its padding
header        UTF-8 JSON without a byte order mark, padded with zero bytes up to the payload
payload       the arrays, from the smallest multiple of 8 that is at least 12 plus the header length
```

The header is one JSON object, `{"format": "tycho-data", "version": 2, "generator": string, "meta": object, "arrays": {name: entry}}`.
The optional `generator` is free text with the name of the program that wrote the file, and the optional `meta` is an object of extra information.
In `meta.casts`, the name of an array is mapped to the dtype of the array before it was cast to the stored dtype (rule `array-dtype`).
Each entry of `arrays` is `{"dtype": string, "shape": [int, ...], "encoding": string, ...}`, with the further keys of its encoding.

- An array with the encoding `"raw"` also has `"offset": int, "length": int`.
  Its bytes are stored as they are in memory, from byte `offset` of the payload, for `length` bytes.
- An array with the encoding `"shuffle-delta-deflate"` also has `"chunk_rows": int, "chunks": [[offset, length], ...]`.
  The array is cut along its first axis into chunks of `chunk_rows` rows, and each chunk is stored as one zlib stream, which can be decoded without the others.

Offsets and lengths are in bytes, and offsets are counted from the start of the payload.
The bytes of each array are padded with zeros to a multiple of 8, hence every raw array starts at a multiple of 8, and a `float64` view of it can be made without a copy.

- `container`. A file is rejected when it lacks the 12-byte preamble with the magic word `TYCD`, when its header runs past the end of the file or is not a JSON object with the `format` `"tycho-data"`, or when `generator`, `meta`, `arrays`, or an entry of `arrays` is not of the type given above.
- `container-version`. A container of any version but 2 is rejected.
  The version of the container is raised with a new encoding, and with any other change to how the bytes of an array are stored.
- `array-dtype`. The dtypes are `int8`, `uint8`, `int16`, `uint16`, `int32`, `uint32`, `float32`, and `float64`, each little endian.
  An array is stored in the dtype that you give, or in its own dtype when you do not give one, and any other dtype is refused.
  A cast that you ask for is recorded in `meta.casts`.
- `array-keys`. An entry of `arrays` has `dtype`, `shape`, `encoding`, and the keys of its encoding, and no other key, since the meaning of the bytes may depend on a key added later.
  A shape has at least one entry, and an array with a zero in its shape is empty.
  The `length` of a raw array is the product of its shape times its item size, and its `offset` is a multiple of 8.
- `c-order`. Arrays are stored in C order, i.e. row-major, with the last index varying fastest.
  The bytes of an array of shape `(S, 3)` are thus the three coordinates of row 0, then those of row 1, and so on.
- `shuffle-delta-deflate`. A chunk of `m` rows, each of `w` elements of `s` bytes, is encoded in four steps.
  1. The `m * w` elements, in C order, are read as unsigned little-endian integers of `s` bytes, with the bit pattern of a float kept as it is.
  2. Every row but the first is replaced by its difference from the row before, modulo `2^(8s)`.
  3. The bytes are shuffled into `t[q*m*w + e] = b[e*s + q]`, where `b[e*s + q]` is byte `q` of element `e`, so that the first bytes of all the elements come first, then the second bytes, and so on.
  4. The shuffled bytes are compressed as one zlib stream (RFC 1950), the format of `DecompressionStream('deflate')` in the browser.

  An array of `n` rows has `ceil(n / chunk_rows)` chunks.
  In decoding, the four steps are reversed, and every bit is recovered, NaN payloads, signed zeros, and subnormal numbers included.
  A chunk that does not inflate, whose checksum does not match, or that inflates to a number of bytes other than `m * w * s` is rejected.
  An array whose encoding would not be smaller is stored raw.

## The scene document

Only the keys of the schema are written into `scene.tys`.
A key that is not known to the runtime is ignored with a warning, so that the parts of the scene that are implemented are still drawn.

- `scene`. A document is rejected when it is not a JSON object, or when it lacks one of `format`, `version`, `frames`, `trajectory_sets`, `clock`, `panels`, and `initial`.
- `version`. The `version` of a scene is a string `"major.minor"`, e.g. `"0.6"`.
  Before version 1.0, a key, a value, or a feature may be renamed or removed from one minor version to the next, and from 1.0 on, a minor version only adds to the format.
  A scene of another major version, of a newer minor version, or with a feature in `requires` that is not implemented is rejected.
  An unknown kind of layer, panel, or control is rejected as well.
- `plain-text`. Every string of a scene is plain Unicode text, and HTML, Markdown, and LaTeX in a string are shown as they are.
  A string is written into the page as text only, hence markup or a script cannot be injected through it.
- `identifier`. Identifiers, i.e. the keys of `frames`, `bodies`, `trajectory_sets`, `inputs`, and `panels`, the ids of the shown panels, and the ids of the steps, match `[A-Za-z0-9_.-]+`.
  The name `@index` is reserved (rule `index-channel`), and a channel or a parameter of a trajectory set cannot be called `@index`.
- `finite-number`. Every number of `scene.tys` is finite, and NaN and infinity are refused.

## Trajectory sets

A trajectory set is made of `trajectories` trajectories in one frame and with one meaning, e.g. the members of one family of periodic orbits.
The samples of all its trajectories are concatenated into single arrays, one trajectory after another.
The start of each trajectory is stored in the `offsets` array, of dtype `uint32` and shape `(trajectories + 1,)`, with `offsets[0] = 0`.
Trajectory `i` is made of the samples from `offsets[i]` up to but not including `offsets[i + 1]`, and the set has `S = offsets[trajectories]` samples in all.

- The `positions` array has the shape `(S, 2)` or `(S, 3)`, in the frame of the set, and a position of two components has `z = 0`.
- The array of a channel has the shape `(S,)`, one number per sample.
  A uniform channel has no array (rule `uniform-channel`).
- A parameter array has the shape `(trajectories,)`, one finite number per trajectory.

The rules of trajectory sets are the following.

- `trajectory-set`. A trajectory set is rejected when it is named but not declared, when it lacks `frame`, `trajectories`, `offsets`, or `positions`, when one of its arrays is missing or does not have the dtype and the shape above, or when a parameter is not finite.
- `two-samples`. Every trajectory has at least two samples.
- `periodic`. With `periodic: true`, the last sample of each trajectory is the closing sample, i.e. the first sample again one period later.
  The advance of a channel over one revolution is its value at the last sample minus its value at the first, e.g. the period for a time channel.
  Whether the first and the last position coincide is not checked.
- `monotone-clock-channel`. Each channel of `clock.channels` is finite and strictly monotone, increasing or decreasing, along every trajectory of a set with this channel.
  A trajectory is always traversed from sample 0 upward, also when its clock channel decreases.
- `index-channel`. The built-in channel `@index` is `i` at sample `i` of a trajectory, hence it is changed when a set is thinned.
  It may be a clock channel, but it is not allowed in a transform or in a readout, where the frame index is shown with `{"clock": "frame_index"}` instead.
  The built-in parameter `@index` is `i` on member `i` of a set.
- `uniform-channel`. A channel may have `start` and `step` in place of `array`, and its value at sample `i` of each trajectory is then `start + i * step`, computed in float64.
  The `step` is finite and not zero, hence a uniform channel is strictly monotone and may be a clock channel.
- `lagrange-8`. In a set with `"interpolation": "lagrange-8"`, the point at the fraction along `u` of a trajectory of `m` samples is read through 8 samples, where `x = u * (m - 1)` and `k = floor(x)`.
  The window is the samples `k - 3` to `k + 4`, moved to samples 0 to 7 or `m - 8` to `m - 1` near the first or the last sample, so that it never leaves the trajectory.
  The weight of sample `j` of the window is `L_j(x)`, the product of `(x - i) / (j - i)` over the other 7 samples `i` of the window, and the point is the sum of `L_j(x) * P_j`, computed in float64.
  The position and every channel of the context of a body are read this way before any transform (rule `body-trajectory`).
  So are a head and the two ends of a polyline, with each `P_j` transformed into the display frame first (rules `segment`, `head`, and `polyline`).
  A polyline of such a set also passes through 17 points before its end (rule `polyline`).
  Every trajectory of such a set has at least 8 samples, every clock channel of the set but `@index` is uniform, and the set is not periodic.
  The read is exact for a polynomial of degree 7 or less in the clock channel, e.g. for an angle of a uniform channel.

## Numbers that depend on context

A scalar of a scene, e.g. the angle of a rotation, is a number, an attribute, or a channel, and only some of these forms are allowed in each key.

- A number is a constant.
- An attribute, `{"attr": name, "factor": a, "offset": b}`, is `a * attrs[name] + b`, where `attrs[name]` is the attribute of the trajectory set.
  One attribute can thus be used for the origin of the primary at `-mu` and for the origin of the secondary at `1 - mu`.
- A channel, `{"channel": name}`, is the value of the channel at one sample, and its value is thus different along the trajectory.

An attribute or a channel has a value only in a context, i.e. a trajectory set, a trajectory of the set, and a sample of the trajectory.
In the context "set `halo`, trajectory 3, sample 42", `{"attr": "mu"}` is the `mu` of the set `halo`, and `{"channel": "t"}` is `t` at sample 42 of trajectory 3.

- `context-number`. A scalar in a form that is not allowed in its key is rejected, e.g. the channel `@index` in a transform.
- `sample-context`. A drawn sample is transformed in its own context, unless its layer has `read_from: reference` (rule `read-from`).
  A body without a trajectory does not have samples, hence it is transformed in the context of the reference trajectory of its panel, at the point at which it is drawn (rule `body-layer`).
  A body with a trajectory is transformed in its own context (rule `body-context`).
  The orbit of a body fixed in the rotating frame is thus drawn in an inertial frame.

## Frames

Each trajectory set is stored in one frame, and its positions are converted into the display frame of each panel when the page is drawn.
The frames are arranged in a tree, and every frame but the root is defined against its `parent` by an `origin`, a `rotation`, and a `scale`, each optional.

- `frame`. Frames that are not one tree are rejected, and so are a root with an origin, a rotation, or a scale, and a frame that is named but not declared.
- `transform`. A frame is defined against its parent by `p_child = s * R * (p_parent - o)`, where `p_parent` and `p_child` are the coordinates of one point in the parent and in the child, and `s`, `R`, and `o` are the scale, the rotation matrix, and the origin, respectively.
  The origin, in the coordinates of the parent, is thus subtracted first, the result is then rotated, and it is scaled last.
  The rotation is by `angle` radians about its axis, counterclockwise when seen from the positive end of the axis, so that a point fixed in the parent is seen in the child rotated by `+angle`.
  The inverse is `p_parent = o + R^T * (p_child / s)`.
  For a rotating frame seen from an inertial frame, the inertial frame is thus the child of the rotating frame, with `angle` the true anomaly `f`, and `p_inertial = R(f) * p_rotating`.
- `origin`. An `origin` is three scalars, the coordinates of the origin of the child in the parent, or `{"body": id}`, the position of the body in the parent.
  An angle and a scale are each a number, an attribute, or a channel.
  A scale is never zero, in any context of the page, the other revolutions of rules `revolutions` and `trail-wrap` included.
  A scale taken from a channel thus has one sign over all the samples of each trajectory and over their other revolutions.
- `frame-path`. A position is taken from frame A to frame B through the inverse transforms from A up to the lowest common ancestor of A and B, then through the transforms down to B, all in one context.
- `transform-channels`. Every channel and every attribute in the transforms on the path from the frame of a set to the display frame is stored in the set.
  The channels and the attributes of the paths of the bodies of a panel, of its layers with `read_from: reference`, and of the target frame of an `inset_box` layer are stored in the set of the reference trajectory.
  So are the channels and the attributes of the angles of the rotations on the path from the frame of a `stars` layer to the display frame.
  Every channel and every attribute on the path from the frame of a body with a trajectory to the frame in which it is drawn is stored in the set of its trajectory, except on the paths of the origins at other bodies with a trajectory (rule `body-context`).
  The first channel of the clock is stored in the set of every context in which an origin at a body with a trajectory is taken.
  This rule is checked for every value of the inputs, since the display frame and the set may depend on an input.
- `body-origin-cycle`. An origin at a body does not depend on itself, directly or through other origins at bodies.

A frame with a `pair` is the pulsating frame of two bodies, a `primary` and a `secondary`.
It is turned and stretched with the line between the two bodies, as the rotating frame of the three-body problem is.
An orbit of the restricted three-body problem is thus drawn in it as its model computed it.

- `pair-frame`. A frame with a `pair` has a parent but no `origin`, `rotation`, or `scale`, and its primary and its secondary are two distinct bodies, each with a trajectory.
  The position `r` and the velocity `v` are those of the secondary relative to the primary, in the parent.
  Both are taken at the value `t` of the first clock channel in the current context, as for an origin at a body (rule `body-context`).
  The axes of the frame are `x = r / |r|`, `z = (r × v) / |r × v|`, and `y = z × x`, its origin is `o = p + mu * r`, where `p` is the position of the primary, and its scale is `s = 1 / |r|`.
  The frame is then `p_child = s * R * (p_parent - o)`, where the rows of `R` are `x`, `y`, and `z`, and a point at `(1 - mu, 0, 0)` in the frame is thus the secondary.
  The `mu` is a number in `[0, 1)`, e.g. the mass ratio of the pair, with which the origin is at the barycenter of the pair.
  The velocity of a body is the derivative of its position in the parent with respect to `t`, through every transform on the path from its frame to the parent.
  In a set read through 8 samples, this derivative is taken of the polynomial of rule `lagrange-8`.
  In another set, it is the change of the position over the segment of rule `segment`, divided by the change of the clock channel.
  The span of the pair is the range of `t` in which both trajectories have samples, and outside the span, the frame is the frame at the nearer end of the span.
  When the clock of the context is on another channel than the first, the bodies are placed at the shared value of this channel.
  The value `t` is then the value of the first clock channel of the secondary at the same point.
  A frame whose `r` or `r × v` is zero is rejected where it is evaluated.
  The paths from the frames of the two bodies to the parent do not pass through a frame with a `pair`.
  Every channel and every attribute on these paths is stored in the set of the trajectory of the body, as for an origin at a body, and neither body can be hidden.
- `pair-frozen`. A `pair` with `at`, in place of `mu`, is frozen, e.g. for an orbit of the two-body problem.
  The `at` is a value of the first clock channel in the span of the pair, and the axes and the scale of the frame are those of the frame at `at`.
  The origin is the position of the primary at `t`, hence the frame is carried along with the primary and is not turned.
- `pair-angle`. The angle of a pair frame without `at` is `theta(t)`, the integral of `|r × v| / |r|^2` over the first clock channel from the start of the span to `t`.
  It is the angle swept by the line of the pair, and it is not wrapped, hence it grows by about `2 pi` with every revolution of the pair.
  It is held at its value at the nearer end of the span outside the span.
  On a circular orbit of the pair at the angular rate `n`, `theta(t) = n * (t - t_0)`, and it is thus the time of the restricted three-body problem in its own units.

## Bodies

A body is a point with a `frame` and a `position` in this frame, three scalars that are each a number or an attribute.
A body may have a `trajectory` in place of a `position`, and it then moves along this trajectory (rule `body-trajectory`).
A body with a `radius` is also a sphere about its position, in the length unit of its frame, and the surface of the sphere is fixed in this frame.
Its north pole is on the +z axis, longitude 0 on the +x axis, and longitude 90 degrees east on the +y axis.

- `body`. A body is rejected when it is named but not declared, when its frame is not declared, when its position is not three scalars, or when it has both or neither of a position and a trajectory.
  The `image` of a body is the name of a `uint8` array.
- `body-radius`. The `radius` of a body is a positive number.
  The `texture` is the name of a `uint8` array with an equirectangular map of the surface, stored as a PNG, JPEG, or WebP file, with longitude -180 degrees at its left edge and the north pole at its top edge.
  The `rings` are in the xy plane of the frame of the body, from `inner` to `outer`, with `0 < inner < outer`, and their `texture` is a radial strip from `inner` at its left edge to `outer` at its right edge, whose alpha is the opacity of the rings.
  The `portrait` is the `longitude` and the `latitude`, in radians, of the point at the center of the portrait (rule `true-size`).
  A `texture`, `rings`, or `portrait` on a body without a `radius` is rejected.
- `body-trajectory`. A body with `"trajectory": {"set": id, "member": k}` is at the point of trajectory `k` of the set at the shared value `v` of the clock channel.
  The point lies between samples `j` and `j + 1` at the weight `w` of rule `segment`.
  The position and every channel of the context of the body are interpolated linearly between the two samples, as `(1 - w) * x_j + w * x_(j+1)`, before any transform.
  The position is then transformed from the `frame` of the body, which is the frame of the set by default, in this context.
  A moon that is stored in a frame turning at its mean rate thus stays on its orbit between two samples, where the chord of rule `segment` would cut inside it.
  A body may be declared in another frame than the one of its set, e.g. a libration point is the position of a moon in a frame that is scaled or rotated about the planet.
  The `before` and the `after` of the body, each `clamp` by default, apply as in rule `before-after`, and a hidden body is not drawn.
  A `before` or an `after` on a body without a trajectory is rejected.
  A body with a trajectory is allowed only on an `epoch` clock whose first channel is not `@index`, and every clock channel but `@index` is stored in its set.
- `body-context`. A body with a trajectory is transformed in its own context, i.e. its set, its trajectory, and the weight `w` between two of its samples.
  At an edge whose origin is a body with a trajectory, the position of this body is taken in its own context at the value of the first clock channel in the current context.
  The other scalars of the edge, and the edges after it, are taken in the current context.
  A sample of a trajectory about the Moon is thus placed about the Moon at the time of the sample.
  In the context of the reference trajectory at the fraction along, the origin is the position of the body at the shared value `v` of the clock channel instead, also when the fraction along is clamped to `[0, 1]`.
  This context places a body without a trajectory, a layer with `read_from: reference`, a label at a point, an inset box, and the stars of a `stars` layer.
  At a vertex of a trail of a body without a trajectory between samples `j` and `j + 1` of the reference trajectory, at the weight `w` of rule `segment`, the origin is the position of the body at `(1 - w) * c_j + w * c_(j+1)`, where `c` is the clock channel.
  A Sun fixed in the root frame is thus drawn about a planet at its place at the clock value, whatever the time grid of the reference trajectory.
  A body whose `before` or `after` is `hidden` is not allowed as an origin.
- `light`. The `light` of a scene is the id of a declared body, and a body whose `before` or `after` is `hidden` is not allowed as the light.
  A sphere under a `3d` camera is lit from the position of the light at the clock value, taken in the context of the sphere as in rule `body-context`.
  The direction of the light is the unit vector in the display frame from the center of the sphere toward the light.
  It does not depend on the rotation of the frame of the sphere, hence a globe that turns in a body-fixed frame turns under the light.
  A panel can be shown under a `3d` camera when its camera is `3d` or its `camera_switch` is not `false`.
  In such a panel, every channel and every attribute needed for the position of the light in the display frame is stored in the context of each lit sphere drawn at true size.
  A point of the rings of a lit sphere is in the shadow of the sphere when it lies behind the center of the sphere as seen from the light, at a distance less than the radius from the line through the center along the direction of the light.
  The rings are drawn in this shadow at the brightness of the night side of the sphere.
  The rings are drawn dimmer when the viewer and the light are on opposite sides of their plane.
  A point of the day side of a lit sphere is in the shadow of the rings when the ray from the point toward the light crosses the rings, and its light is then reduced by the opacity of the rings at the crossing.
  The sphere of the light itself is drawn bright over its whole disc under a `3d` camera.
  A sphere at the position of the light, a sphere under a `2d` camera, and every sphere of a scene without a `light` are lit from the viewer.

## Inputs and references

An input is a value that the person at the page can change with a control.
A shared input has one value for the page, and a per-panel input has one value per shown panel.
Where a scene needs a value, it is written as a literal or as `{"input": id}`.
A member reference or a highlight with an input of kind `parameter` is resolved to the trajectory whose parameter is nearest to the value of the input, and a tie is resolved to the lowest index.

- `input`. An input without a known kind or a default is rejected, and so are a reference to an input that is not declared and a value that is not of the kind of its input.
  A value of the wrong kind is never cast.
- `number-input`. The value of an input of kind `number` is a finite number in `[min, max]`, with `min < max`, an optional positive `step`, and a `default` in `[min, max]`.
- `points-2d`. The value of an input of kind `points_2d` is a list of `[x, y]` pairs of finite numbers, from `min_points` (0 by default) to `max_points` (6 by default) of them, within the optional bounds `[[x_min, x_max], [y_min, y_max]]`.
- `input-scope`. In a shown panel, `{"input": id}` is the value of the panel for a per-panel input, and the shared value otherwise, with the default of the input when the value is missing.
  A value of a shared input in a panel of `initial` is rejected.
- `set-query`. A set query is `{"set": id}`, or `{"tags": {name: value, ...}}`, the query of every trajectory set with all the given pairs among its tags.
  Where one set is needed, i.e. in a layer of a panel with a camera or in a reference trajectory, the layer is empty when the query does not match any set, and more than one match is an error.
  Where several sets are allowed, i.e. in the domain of a slider and in a layer of a parameter panel, every match is used.
- `members`. A member reference is `"all"`, `{"index": k}`, `{"evenly_spaced": n}`, or `{"input": id}` of an input of kind `parameter`.
  An index at or past the number of trajectories of the set is an error, and it is not clamped.
  The parameter of an input of kind `parameter` is stored in the set, unless it is `@index`.
  In a set of `N` trajectories, the trajectories `0, m, 2m, ...` below `N` and the last one are selected with `{"evenly_spaced": n}`, where `m` is `floor(N / n + 0.5)`, or 1 when `n >= N`.

## The clock

The clock is the time of the animation, and it is the same in every panel.
A frame index is an integer, and the progress is `q = i / frame_count` in `[0, 1)`, where `i` is the remainder of the frame index modulo `frame_count`.
In `fraction` mode, every trajectory is traversed from its first sample to its last in one loop.
In `epoch` mode, the trajectories are synchronized by the value of the clock channel, e.g. all of them are shown at the same time `t`.

- `clock`. A clock is rejected when its `mode` is not `fraction` or `epoch`, or when its `frame_count` is not an integer of at least 1, and so is a state whose clock channel is not one of `clock.channels`.
- `sample-fraction`. On a trajectory of `m` samples, sample `i` lies at the fraction along `u_i = (c[i] - c[0]) / (c[m-1] - c[0])`, where `c[0]` to `c[m-1]` are the values of the clock channel.
  For the channel `@index`, the fraction along is `u_i = i / (m - 1)`.
- `clock-mode`. In `fraction` mode, the fraction along every trajectory is the progress, `u = q`.
  In `epoch` mode, the clock has a `range` `[a, b]` or `keyframes` (rule `clock-keyframes`).
  With a range, the shared value of the clock channel is `v = a + q * (b - a)`, and the fraction along a trajectory is `u = (v - c[0]) / (c[m-1] - c[0])`, which is outside `[0, 1]` when `v` is outside the range of the trajectory.
- `before-after`. In `epoch` mode, you choose with the `before` and the `after` of a layer what is drawn at a fraction along below 0 and above 1, respectively.
  Under `clamp`, the fraction along is taken as 0 or 1, and under `hidden`, the trajectory is hidden.
- `segment`. The point at the fraction along `u` lies on the segment from sample `k` to sample `k + 1`, where `u_k <= u <= u_(k+1)`, at the weight `w = (u - u_k) / (u_(k+1) - u_k)`.
  The two samples are transformed into the display frame first, each in its own context, and the point is then `(1 - w) * P_k + w * P_(k+1)`, where `P_k` and `P_(k+1)` are the two transformed samples.
- `clock-channel-carried`. A fraction along is computed on every trajectory drawn with a `reveal` other than `none`, with a `head`, or with a `before` or an `after` of `hidden`, on every member of an `arrow` layer, and on the reference trajectory.
  Every channel of `clock.channels` but `@index` is stored in a set with such a trajectory, or the channel of the layer clock when the layer has one (rule `layer-clock`).
  A set drawn whole, never hidden, and without a head does not need these channels.
- `revolutions`. With `revolutions: n`, allowed only on a `fraction` clock, `n` revolutions are drawn in one loop, and the total fraction along `U = n * u` goes from 0 to `n`.
  The total fraction along `U` lies in revolution `j = min(floor(U), n - 1)`, at the fraction along `U - j` within the revolution.
  In revolution `j`, every channel is raised by `j` times its advance over one revolution (rule `periodic`), so that the rotation of a transform by a time channel continues in later revolutions.
  The closing sample of revolution `j` and the first sample of revolution `j + 1` are drawn as one point.
  With `n > 1`, every trajectory on which a fraction along is computed belongs to a periodic set.
- `polyline`. A polyline is a sequence of points joined by straight segments.
  The polyline between the fractions along `u_a <= u_b` is the point at `u_a`, every stored sample between them, and the point at `u_b`.
  In a set read through 8 samples (rule `lagrange-8`), the polyline also passes through the points at `x = x_b - 2^-j` for `j` from 0 to 16 that lie after `x_a`, where `x_a = u_a * (m - 1)` and `x_b = u_b * (m - 1)`.
  These points are ordered with the stored samples by `x`, and a point at a stored sample is not repeated.
  Each is read as a head is (rule `lagrange-8`).
  Hence no segment of the polyline covers more than half of its distance to the end at `u_b`.
- `trail-wrap`. A trail whose tail lies before the first sample is cut there when its set is not periodic.
  In a periodic set, the trail is drawn on into revolution -1, and further back when it is long enough, with every channel lowered by its advance over one revolution.
- `head`. With a `head`, the point at the fraction along is drawn, i.e. the moving point.
  The channel of the `glow` of a head is read at the nearer of the two samples of rule `segment`, and it is stored in the set.

## Panels and layers

The panels that a page may show are declared in `panels`, and one declared panel may be shown several times.
The `reference` of a declared panel is a set query and a member reference of one trajectory, the reference trajectory of the panel.
The bodies without a trajectory, the readouts, and the layers with `read_from: reference` of the panel are drawn in the context of the reference trajectory.
The `reveal` of a `trajectories` layer is `none`, `grow`, or `trail`.
With `none`, the whole trajectory is drawn, with `grow`, it is drawn from its first sample to the fraction along, and with `trail`, from the total fraction along `U - n * fraction` to the fraction along, where `fraction` is `trail.fraction`.

- `panel`. A declared panel is rejected when it lacks `frame`, `reference`, or `layers`, when its reference lacks `sets` or `member`, when its display frame is not declared, when its camera `plane` is not `xy`, `xz`, or `yz`, or when a layer has a `reveal` other than `none`, `grow`, and `trail` or a trail fraction outside `(0, 1]`.
- `camera-switch`. With the camera switch in the header of a shown panel, the person at the page chooses `3d` or one of the planes `xy`, `xz`, and `yz` of the display frame.
  The choice is kept as the `camera` of the shown panel in the state.
  A chosen camera other than the declared one does not have keyframes.
  The switch is left out of a declared panel with `"camera_switch": false`, e.g. for data of two dimensions, and a `camera_switch` that is not a boolean is rejected.
- `body-layer`. In a `body` layer, a body without a trajectory is drawn at the fraction along the reference trajectory, clamped to `[0, 1]`.
  Its `trail` is the path of the body over the vertices of a trail of the reference trajectory, each in the context of its vertex, and a body fixed in the rotating frame thus has a trail along its path in an inertial frame.
  A body with a trajectory is drawn at the shared clock value instead (rule `body-trajectory`), also when the panel does not have a reference trajectory.
  Its trail is drawn through its positions at 65 evenly spaced fractions along its own trajectory, from `u - fraction`, or 0 when this is lower, to `u`, where `u` is the fraction along its trajectory, clamped to `[0, 1]`.
  The trail does not start before `u_0`, the fraction along at the progress 0, i.e. at the first value of the clock, unless `u` is lower, and a trail thus never shows a time before the start of the clock.
  The `fraction` of its trail is thus a fraction of the span of its own trajectory, and bodies whose trajectories span different times have trails of different durations.
- `trail-origins`. The `trail_origins` of a `body` layer is `vertex` or `clock`, and `vertex` by default.
  With `clock`, at each vertex of the trail of a body with a trajectory, every origin at a body with a trajectory and every pair frame is taken at the shared clock value `v`, as in the context of the reference trajectory at the fraction along (rule `body-context`).
  The other scalars of the transforms are still taken in the context of the vertex.
  The trail of a moon in a frame whose origin is the moon is thus its path about its planet, drawn through the center of the moon.
  A `trail_origins` other than `vertex` and `clock` is rejected, and so is `clock` on a body without a trajectory.
- `true-size`. In a `body` layer with `"true_size": true`, the body is drawn at its `radius`, as a sphere under a `3d` camera, and as its portrait under a `2d` camera, i.e. seen from above the point of its `portrait`, with north up.
  A `true_size` that is not a boolean is rejected, and so is `true` for a body without a `radius`.
- `visible`. The `visible` of a layer or of an item is the id of a toggle, and the layer or the item is not drawn while the toggle is false.
  Its references are still checked, so that an error is not found only when the toggle is turned on.
- `read-from`. The `read_from` of a `trajectories` layer is `own` or `reference`.
  With `reference`, every sample is transformed in the context of the fraction along the reference trajectory, as a body is.
  The vertices, the head, and whether a member is hidden are still taken from the trajectory of the layer.
  A grid line stored in the rotating-pulsating frame of the elliptic problem is thus drawn where this frame is at the fraction along the reference trajectory, and `rho` and `true_anomaly` do not need to be stored in its set.
- `arrow`. An arrow is drawn from its base, the point at the fraction along, to its tip `p + scale * v`, where `p` is the position and `v` the vector of the channels of `vector`, both in the frame of the set and blended between two samples as in rule `segment`.
  The channels of `vector` are not raised in later revolutions, and `@index` is not allowed among them.
  The `scale` is a constant per set, and `before` and `after` apply to an arrow as to a trajectory.
- `inset-box`. The `panel` of an `inset_box` layer is the id of another declared panel with a `2d` camera, and the target of the layer is the first shown panel of this declared panel in layout order.
  The window of the target is drawn, mapped from the display frame of the target into the display frame of the panel of the layer, in the context of the fraction along the reference trajectory.
  With a frame `zoom` that has `"parent": "rot"`, `"origin": [{"channel": "mx"}, {"channel": "my"}, 0]`, and `"scale": {"channel": "k"}`, the window is thus of half width `1 / k` about `(mx, my)` in `rot`.
- `morph`. In a `morph` layer, lines and rectangular regions of the complex plane are drawn, mapped through the homotopy `h_alpha(s)` of its `map`, at the `alpha` of the layer in `[0, 1]`, a number or keyframes.
  The map `"conformal_exp"` is `h_alpha(s) = alpha + (exp(alpha * s * T) - 1) / (alpha * ((1 - alpha) * T + alpha))`, where `T` is the positive `period` of the layer, a number or an input of kind `number`, and a coordinate `{"nyquist": k}` is `k * pi / T`.
  The map `"zeta"` is `h_alpha(s) = (1 - alpha) * s + alpha * zeta_n(s)`, where `zeta_n` is the sum of `n` terms of the alternating series of the Riemann zeta function with the weights of Borwein's algorithm, and `n`, the `terms` of the layer, is an integer from 1 to 400.
  For `Re(s) >= 1/2`, `n` should be at least `|Im(s)|` for a few correct digits, and larger for smaller `Re(s)`.
  A `"zeta"` sample within about `1.5e-4` of a zero of `1 - 2^(1 - s)`, e.g. the pole `s = 1`, is rejected, and so is a sample where the sum of the magnitudes of the terms is above `1e12` times `|1 - 2^(1 - s)|`, since the rounding error would then be visible.
  A line has `samples` points, 64 by default and at least 2, and a region has `samples` `[nu, nv]`, 24 each by default and at least 1.
- `surface`. In a `surface` layer, a height field is drawn over `[x0, x1] x [y0, y1]`, from a stored float32 or float64 array of shape `(ny, nx)`, at least 2 by 2 (`"grid"`), or from a rational function of the poles and the zeros of `points_2d` inputs (`"rational_s"` and `"rational_z"`).
  A rational surface has 1 to 6 poles and at most as many zeros, up to 5, and it is sampled on a `resolution` of `[nx, ny]`, 64 by default and at least 2.
  The `"rational_s"` surface is `|g * prod(s - z_j) / prod(s - p_k)|`, and `"rational_z"` is the magnitude of the impulse-invariant Z-transform for the positive `period` `T`.
  With the `scale` `"linear"`, the height is the magnitude `m`, and with `"log"`, it is `ln(1 + m)`.
  An optional `clamp` with positive `max` `C` and `softness` `w` caps the height `r` smoothly at `max(0, C - w * ln(1 + exp((C - r) / w)))`, and the height is then multiplied by the positive `height_scale` and by the `grow` in `[0, 1]`.
- `stars`. In a `stars` layer, the stars of a stored float32 or float64 array of shape `(n, 5)`, with `n` at least 1, are drawn behind the other layers of the panel.
  A row is the direction of a star in the `frame` of the layer, three numbers of any positive length, then its visual magnitude V, and then its color index B-V.
  A star is at infinite distance, in the direction of its row, turned from the frame of the layer into the display frame in the context of the reference trajectory at the fraction along.
  Only the rotations on the path between the two frames are applied (rule `frame-path`), and the origins and the scales are not.
  The angle of each rotation is interpolated linearly between the two samples of the fraction along, as `(1 - w) * a_j + w * a_(j+1)` at the weight `w` of rule `segment`.
  A star thus keeps its place when the camera is moved or zoomed, and it moves only when the camera or the display frame is turned.
  The stars are drawn only under a `3d` camera, and, when the frame of the layer is not the display frame, only while the panel has a reference trajectory.
  A layer is rejected when its frame is not declared, when its array is not stored or has another shape or dtype, when a number of a row is not finite, and when a direction has the length zero.
- `parameter-panel`. In a declared panel with `"kind": "parameters"`, one parameter is plotted against another, one point per member, for the trajectory sets that each of its `layers` matches.
  Its `x` and `y` are each a parameter or an input of kind `choice` whose values are parameters, `@index` included, and the parameters in its `log` are drawn on a log axis.
  The `input` of a layer is a shared input of kind `parameter`, which marks a member and is set when a member is picked.
  The parameters of both axes and of the input are stored in every matched set, and a parameter on a log axis is positive.
  A parameter panel does not have a camera, a display frame, or a reference trajectory.

The `color` of a `trajectories` layer, and of the marker of a `points` layer, may be read from a channel or a parameter of the set.
A color by thresholds has strictly increasing thresholds and one more color than thresholds, and a colormap is a name or at least two `#rrggbb` colors.
A colormap given by an input of kind `choice` is a map from each value of the input to a colormap.

## State

The state is everything that the person at the page can change, i.e. the shown panels and their layout, the camera of each shown panel, the values of the inputs, and the clock channel.
The `initial` of `scene.tys` is the state in which the page opens.
The layout order is the order of the leaves of the layout tree, side `a` of a split before side `b`.
A state restored from the storage of the browser is repaired, and `initial` is used when it cannot be.

- `state`. In a state, every shown panel names a declared panel, each shown panel is in the layout once, the clock channel is one of `clock.channels`, and every value fits its input.
  A `camera` is one of `3d`, `xy`, `xz`, and `yz`, and it is allowed only on a declared panel with the camera switch.

## Controls and readouts

With a control, the person at the page sets an input or plays the clock, and with a control of a per-panel input, only the value of its shown panel is set.
The stops of a slider over a parameter are the distinct values of the parameter in the sets of its `domain`, and the parameter is stored in each of these sets.
A readout is a list of parts, each a string or one of `{"input": id}`, `{"parameter": name}`, `{"attr": name}`, `{"channel": name}`, `{"clock": "frame_index"}`, `{"clock": "frame_count"}`, and `{"roc_status": ...}`.
A parameter, an attribute, or a channel of a readout is read from the reference trajectory, at its fraction along, and it is stored in the set of the reference trajectory.

- `control`. A control of an unknown kind is rejected, and so are a control whose input is not declared and a control whose input is of a kind that it does not set.
  A slider is for an input of kind `parameter` with a `domain`, or for an input of kind `number` without one.
  With a `show_range` of `[t_0, t_1]`, two finite times with `t_0 <= t_1`, the control is shown only during this part of the timeline.
  With a `points_2d` control, the person at the page edits the poles in its `input` and the zeros in its `secondary_input`, and each of its `presets` has 1 to 6 poles and at most as many zeros, up to 5.
- `action-control`. An `action` control has a `label`, a start `from`, and a stop `to`, each the id of a declared step or a time in `[0, L]`, where `L` is the length of a loop.
- `views-control`. A `views` control has a `label` and at least two `views`, each `{"panel": id, "body": id}`, and one button is shown per view, drawn as the `image` of its body.
  The `label` names the group of buttons and is not printed.
  Each `panel` is a declared panel with a `3d` camera, the panels of the views are distinct, and each `body` is a declared body with an `image`.
  The first view is the home view.
  When a button is pressed, the declared panel of the first shown panel in layout order is set to the `panel` of its view.
  The button of the view whose `panel` is the declared panel of the first shown panel is marked as pressed.
  A view may have inner views, its `views`, a list of at least one `{"panel": id, "body": id}`, e.g. one inner view per moon of a planet.
  An inner view does not have inner views, and its `panel` and its `body` follow the rules of the `panel` and the `body` of a view.
  A declared panel is the `panel` of at most one view or inner view of the control.
  The buttons of the inner views of the shown view are shown, and so are those of the view that the shown inner view belongs to.
  When the `panel` of an inner view is the declared panel of the first shown panel, its button is marked as pressed and the button of its view is marked as the view that it belongs to.
  A view or an inner view may name a `toggle`, the id of a declared toggle input with the scope `shared`, and either every view and inner view of the control names a toggle or none does.
  In a control with toggles, a press of a button shows its view and does not flip its toggle.
  In a control with toggles, a hold of a button for 450 ms flips its toggle, and a hold released earlier is a press.
  A press with Shift and a press of the secondary button of the mouse flip the toggle at once.
  On the keyboard, Enter shows the view of the focused button, and Space flips its toggle.
  In a control with toggles, a toggle is read in a declared panel when a layer or an item of the panel names it as `{"input": id}`.
  In a control with toggles, the button of a view whose toggle is read in the declared panel of the first shown panel is marked by the value of its toggle, and every other button is marked as on.
  In a control with toggles, a hold, a press with Shift, a secondary press, and Space do not flip a toggle that is not read in the declared panel of the first shown panel.
  In a control with toggles, the button of the view whose `panel` is the declared panel of the first shown panel is marked as the shown view.
  In a control with toggles, a view or an inner view may name `off`, a list of distinct ids of toggles that views or inner views of the control name.
  When a view or an inner view of the control names `off`, the control keeps the values of its toggles per view, and its toggles hold the values of the shown view.
  The values of the view that is shown when the page opens are those of the state of the page.
  When the control shows a view for the first time, each toggle of the control is false when the `off` of the view names it, and it holds its `default` otherwise.
  When the control shows a view again, each toggle of the control holds the value that it held when the view was last left.
  The values are switched when the declared panel of the first shown panel is set, i.e. at the start of a flight to the view, and over the flight the view that is left is drawn with its own values.

## The timeline

The timeline is the time of one loop in seconds, at speed 1.
At the progress `q`, it is `s = q * L`, where `L` is `clock.seconds`, or 8 seconds per revolution when `seconds` is not given.
A value that moves with the timeline rather than with a stored channel is given by keyframes, e.g. a camera that zooms in after seven seconds.
A keyframe is `[t, v]` or `[t, v, ease]`, where `t` is a time in seconds, `v` is a number, and `ease` is the name of the curve along which the value goes to `v` from the keyframe before.
A keyframed value is `{"keyframes": [keyframe, ...]}`.

- `timeline`. A keyframed value outside the range of its key is rejected, e.g. an opacity outside `[0, 1]`.
- `keyframes`. A keyframed value has at least one keyframe, and its times are finite and nondecreasing.
  Before the first keyframe its value is `v_0`, after the last it is the value of the last, and between keyframes `i` and `i + 1` it is `v_i + E(x) * (v_(i+1) - v_i)`, where `x = (s - t_i) / (t_(i+1) - t_i)` and `E` is the ease of keyframe `i + 1`.
  With two keyframes at one time, the value jumps to the value of the later one.
- `ease`. The eases are `linear`, the default, with `E(x) = x`, `smooth` with `x * x * (3 - 2 * x)`, `in` with `x^3`, `out` with `1 - (1 - x)^3`, `in-out` with `4 * x^3` below `x = 0.5` and `1 - (2 - 2 * x)^3 / 2` above, and `hold` with `E(x) = 0`, under which the value stays at `v_i` until the next keyframe.
  The ease of the first keyframe is not used.
- `clock-keyframes`. An `epoch` clock has a `range` or `keyframes`, not both.
  With keyframes, the shared value of the clock channel is the value of the keyframes at `s`, hence pauses, changes of speed, and eases in and out of the clock are possible.
- `layer-clock`. A `trajectories`, `arrow`, `points`, or `label` layer may have a layer clock, `{"channel": name, "range": [a, b]}` or `{"channel": name, "keyframes": [...]}`, with which its fractions along are computed in `epoch` mode and in one revolution, whatever the clock of the scene.
  Layers can thus run on different channels, e.g. a cloud that grows backward in time while the transfer it came from stays whole.
  A layer clock may also be `{"channel": name, "frame": id, "since": t_s}`, with neither a range nor keyframes, where `id` is a pair frame without `at`.
  The shared value of its channel is then `theta(t) - theta(t_s)` of the frame (rule `pair-angle`), where `t` is the shared value of the clock of the scene.
  When the clock is on another channel than the first, `t` is taken as in rule `pair-frame`.
  The optional `since` is a value of the first clock channel in the span of the pair, and it is the start of the span by default.
  In a periodic set, the fraction along `u` is then wrapped into `[0, 1)` as `u - floor(u)`, so that the moving point of an orbit of the model goes around it once per revolution of the pair.
  The phase of the moving point is set by the values of the channel, e.g. by the `start` of a uniform channel.
- `camera-keyframes`. The keyframes of a `2d` camera are `{"at": t, "width": w, "height": h, "center": [a, b], "follow": [target, ...], "offset": [da, db], "ease": name}`, each with the window of the panel at the time `at`.
  The `width` is the extent of the window along the first axis of the plane, and a `height` is given only under `"aspect": "free"`, by every keyframe or by none.
  A target `{"layer": i, "member": k}` is the point at the fraction along of member `k` of the `trajectories` layer `i` of the same panel, and the center of the keyframe is the mean of its targets plus `offset`.
  The center is blended linearly and the width geometrically, so that the rate of a zoom is steady.
- `camera-keyframes-3d`. The keyframes of a `3d` camera are `{"at": t, "center": [x, y, z], "width": w, "azimuth": a, "elevation": e, "ease": name}`, with the angles in degrees and `e` in `[-90, 90]`.
  The view is toward `center`, from the direction `cos(e) * (cos(a) * u_1 + sin(a) * u_2) + sin(e) * u_3`, where `u_3` is the `up` axis and `(u_1, u_2, u_3)` is `(x, y, z)`, `(y, z, x)`, or `(z, x, y)`.
  The azimuth is blended as a number, hence the turn from 179 to -179 is 358 degrees and not 2.
  A `3d` camera with both `keyframes` and `auto_rotate` is rejected.
- `label`. In a `label` layer, the `text`, a string or a list of readout parts, is written at the anchor `at`, which is a point of the display frame, a point of another frame, a member `{"sets": query, "member": k}` at its fraction along, or a place `{"screen": [fx, fy]}` of the panel.
- `timeline-parts`. Readouts, labels, and overlays may also contain `{"clock": "value"}`, the shared value of the clock channel, `{"clock": "time"}`, the time `s`, `{"keyframes": [...]}`, and `{"timed_text": [[t, text], ...]}`, the text of the last pair with `t <= s`.
  The parts `{"sub": text}` and `{"sup": text}` are a subscript and a superscript.
  A part of a number may have `factor` and `offset`, and `factor * x + offset` is then shown.
  A channel whose `interp` is `hold` is shown at one sample, without the blend, so that a count steps from one value to the next.
- `date`. A part of a number with a `date` shows its value `x`, after `factor` and `offset`, as the calendar date `x` days after the `epoch` of the date, in the proleptic Gregorian calendar with days of 86,400 seconds.
  The epoch is a date of the years 0001 to 9999 written as `YYYY-MM-DD`, `YYYY-MM-DDTHH:MM`, or `YYYY-MM-DDTHH:MM:SS`, without a time zone.
  The date is shown to the day as `YYYY-MM-DD`, or with `"to": "minute"` to the minute as `YYYY-MM-DD HH:MM`.
  A date without a `to`, e.g. `{"epoch": "2000-01-01"}`, is shown to the day.
  The time is rounded to the millisecond and then floored to the day or the minute, so that an exact minute computed in floating point is not shown as the minute before, and a date is not shown more than half a millisecond before it begins.
  A time before 0001-01-01 00:00 is shown as that date, a time after 9999-12-31 23:59 is shown as that date, and NaN is shown as nothing.
  The date keeps the width of 10 or 16 characters at every value, NaN included.
  A part with a `date` has no `digits`, `decimals`, `grouping`, or `width`, and a date is not given to an input whose value is not a number.
- `points`. In a `points` layer, the stored samples of the members are drawn, all of them with `reveal` `none`, and those up to the fraction along with `reveal` `grow`.
- `panel-speed`. The clock advances at the speed chosen in the playback control times the `speed` of the declared panel of the first shown panel in layout order, which is a number above 0 and 1 by default.
  A planet that takes years and a moon that takes hours can thus be watched on one clock, each in a panel of its own.
- `steps`. The `steps` of a scene are the named times at which a presentation is paused, with distinct identifiers and nondecreasing times in `[0, L]`.

## Overlays

The `overlays` of a scene are texts and legends drawn over the whole panel area, at `at`, the fractions `[fx, fy]` of its width and its height.
A legend lists entries, each with a label and a sample of what a panel draws, i.e. a `line`, a `marker`, `colors` side by side, or a `colormap` drawn as a bar.
An exported image or video shows the legend as the viewer shows it, without its hidden entries.

- `legend`. The `toggle` of a legend entry names a shared input of kind toggle, e.g. the toggle that a layer reads through `visible`.
  The sample and the label of the entry are then one button, the hide/show button, which sets the toggle.
  While the toggle is false, the entry is shown as hidden, with a crossed-out eye in place of its sample.
  An entry without a `toggle` is not a button.

## Export

- `export`. A video longer than the stated ceiling, in seconds or in images, is not exported.

## Features

The features in use are listed in the `requires` of a scene, and a scene with a feature that is not implemented in the runtime is rejected rather than drawn wrongly.
You do not have to write `requires` with pytycho.
The features of version 0.6 are `layers.arrows`, `layers.inset_box`, `layers.read_from`, `layers.clock`, `layers.label`, `layers.points`, `layers.morph`, `layers.surface`, `layers.stars`, `layers.trail_origins`, `frames.origin_channel`, `clock.keyframes`, `camera.keyframes`, `camera.keyframes_3d`, `inputs.number`, `inputs.points_2d`, `controls.action`, `controls.views`, `controls.inner_views`, `controls.view_toggles`, `panels.parameters`, `bodies.radius`, `bodies.trajectory`, `bodies.light`, `parts.date`, `trajectory_sets.interpolation`, `channels.uniform`, and `frames.pair`.
A key of the scale, the side, the pace, or the opacity of the picture alone, e.g. the `aspect` of a camera or the `seconds` of the clock, is not a feature.
