# From s to z

The map `z = exp(s * T)` from the s-plane to the z-plane, as one TyCHO page.

The page shows the conformal map from the continuous to the discrete domain, the magnitude surfaces of the Laplace transform and of the causal impulse-invariant Z-transform, the causal region of convergence, Fourier slices, and a pole-zero picker. [`build.py`](build.py) writes `s-to-z.tys`, `s-to-z.tyd`, and `s-to-z.html` next to `build.py`, or into the folder given by `--out`. With `--slide` it writes the variant for a slide of a talk, `s-to-z-slide.html`, under the viewer's `minimal="slide"`. It does not read an input file, and it imports only NumPy, pytycho, and the standard library.
