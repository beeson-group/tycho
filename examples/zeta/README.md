# The zeta function

The map `s -> zeta(s)` of the Riemann zeta function, as one TyCHO page.

The page shows the plane of `s = sigma + j omega` morph into its image under the zeta function, which is summed from a finite number of terms. The grid lines of constant `sigma` and `omega`, the critical strip, and the half plane in which the Dirichlet series converges are deformed together, and the camera zooms from the plane to the image. [`build.py`](build.py) writes `zeta.tys`, `zeta.tyd`, and `zeta.html` next to `build.py`, or into the folder given by `--out`. The page is the viewer inside [`page.html`](page.html), which holds the label of the truncation order with its explanation. The script does not read an input file, and it imports only NumPy, pytycho, and the standard library.
