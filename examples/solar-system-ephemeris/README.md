# Solar system ephemeris

The data files `ephemeris.tyd`, `inner-moons.tyd`, and `small-moons.tyd` are not in the repository. Download them from the GitHub Release `ephemeris-2026-12` into this folder, or write them with `uv run python examples/solar-system-ephemeris/fetch.py` and `uv run python examples/solar-system-ephemeris/fetch_moons.py`. For these scripts, about 3.7 GB and 7.6 GB of SPICE kernels are downloaded. Then run the build script with `uv run python examples/solar-system-ephemeris/build.py`.
