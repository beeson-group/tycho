# Quickstart

## Install

```sh
pip install pytycho
```

pytycho requires Python 3.10 or later and NumPy.
Before version 1.0, a new minor version may break the scene format, hence pin the minor version, e.g. {{ "`pytycho>=" ~ version.split(".")[0] ~ "." ~ version.split(".")[1] ~ ",<" ~ version.split(".")[0] ~ "." ~ (version.split(".")[1] | int + 1) ~ "`" }}.

In a clone of the repository, build the runtime once and install pytycho in editable mode.

```sh
(cd web && npm ci && npm run build)   # writes web/dist and src/pytycho/_static/tycho.js
pip install -e .
```

## The minimal scene

The script below writes `loop.html`, a page of one looping trajectory in a rotating frame and in an inertial frame.

````{literalinclude} ../skills/tycho/SKILL.md
:language: python
:start-after: "```python"
:end-before: "```"
````

The terms are defined in the [glossary](glossary.md), and the keys in the [scene reference](reference.md).

- The frame `inertial` is the child of the root `rotating`.
  Each sample is turned about the z axis by its channel `angle`.
- The trajectory set `loop` holds one ellipse of 400 samples, stored in the rotating frame.
  With `periodic=True`, the last sample is the first one a period later, and a trail can reach back across the start.
- The input `frame` is a choice held per panel, hence each panel can show a different frame.
- One loop of the clock runs through 200 frame indices.
  The head advances in equal steps of the clock channel, `angle` or the sample index `@index`.
- The declared panel `main` draws the loop, then the loop again with a trail of 30 percent and a head, and then the axes.
  Bodies and readouts follow its reference trajectory, trajectory 0 of `loop`.
- The shown panels `p1` and `p2` show `main` side by side.
  Since `frame` is held per panel, its tabs appear in the header of each panel as a frame handle.

## What the page shows

Open `loop.html` in a browser, from disk or from a web server.
In the left panel, the ellipse stays put in the rotating frame.
In the right panel, the same samples are turned by their stored angles and trace another closed curve.
Between two samples, the runtime transforms both and then interpolates linearly (rule `segment` of the [scene format](format.md)).

| Action | Control |
|---|---|
| Play and pause | Space, or the play button |
| Step by one frame index | The left and right arrow keys |
| Switch the frame of a panel | The chevron of its frame handle |
| Change the clock channel | The clock tabs in the footer |
| Add a panel | The Add panel menu in the top bar |
| Rearrange the panels | A drag of a panel header |
| Reset the view of a panel | Its house icon, or a double-click |
| Turn the camera of a panel toward the light of the scene and follow it | Its sun icon, and the icon again to turn back |
| Reset the view of every panel | The key `f` |
| Reset the scene to its initial state | The circular arrow in the footer |

The shown panels, their layout, the input values, and the clock channel are kept in local storage, so that a reload restores them.
The sun icon is not kept, and a reload shows it released.
While the light of the scene is outside a 3d panel or behind its camera, a sun mark at the edge of the panel shows the direction of the light.

A scene that breaks a rule is not written.
Every builder checks its arguments, and `write_html`, `write`, and `to_document` check the whole scene for every value its inputs can take.
They raise {class}`~pytycho.SceneError` with one line per failure, which starts with the name of the broken rule of the [scene format](format.md), e.g. `transform-channels`.

## The example

[`examples/broucke/build.py`](https://github.com/beeson-group/tycho/blob/main/examples/broucke/build.py) draws Broucke's (1969) families 7, 8, and 11 of periodic orbits of the planar elliptic restricted three-body problem, in the five frames of his figures.
Its page is in the [gallery](gallery.md).

The script reads `broucke-input.tyd`, a data container of about 85 MB with one period of each of the 1877 members, computed with PyDyLAN.
The file is attached to each [GitHub Release](https://github.com/beeson-group/tycho/releases).
Download it from the release of your version and build the page.

{{ "```sh\ngh release download v" ~ version ~ " --repo beeson-group/tycho --pattern broucke-input.tyd --dir examples/broucke\npython examples/broucke/build.py\n```" }}

The script writes `broucke.tys`, `broucke.tyd`, and `broucke.html`, of about 13 MB, with each member thinned to 480 samples.

| Option | Effect |
|---|---|
| `--out DIR` | Writes the three files into `DIR`, by default the directory of the script |
| `--input FILE` | Reads another input file |
| `--members N` | Keeps the first, middle, and last `N` members of every family |
| `--no-page` | Writes the scene and the data without the page |

Each sample carries the true anomaly and the pulsation scale, read by the transforms of the frames, and the time.
The true anomaly is the angle of the primary and the secondary along their elliptic orbit, from periapsis.
The pulsation scale is the distance between the primary and the secondary.
The frame tree is explained in the function `declare_frames` of the script.
