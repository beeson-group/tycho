# tycho.observer

tycho.observer is written by hand in HTML and CSS on the TyCHO runtime. The script `preview.py` serves the build at `http://127.0.0.1:8137/` until it is run with `--stop`, and the workflow `.github/workflows/pages.yml` deploys the `main` branch to GitHub Pages.

```sh
npm --prefix web ci && npm --prefix web run build && uv run python observer/build.py --fetch
uv run python observer/preview.py
```
