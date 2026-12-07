# A board

A board on the Earth-Moon rotating frame, as one TyCHO page.

The page shows the plane of the rotating frame of the Earth-Moon circular restricted three-body problem, in nondimensional units. The primary (the Earth) is at `(-mu, 0)` and the secondary (the Moon) is at `(1 - mu, 0)`, where `mu` is the mass ratio, and the five libration points are marked. The page is written with `board="plane"`, hence a pencil button is shown in the header of the panel. While the pencil is pressed, a drag on the panel draws a sketch, e.g. the shape of an orbit or of a transfer. With the pencil released, the sketches stay shown without their control points, and a drag moves the view. [`build.py`](build.py) writes `board.tys`, `board.tyd`, and `board.html` next to `build.py`, or into the folder given by `--out`. It does not read an input file, and it imports only NumPy, pytycho, and the standard library.

Each sketch is sent to the page as the event `tycho-sketch`, and a program in a host page can read the sketches from `viewer.sketches`. Both are described under "The board" in `docs/api/javascript.md`, as is what a reload of the page does with the sketches.
