# The site

The site of TyCHO is written by hand in HTML and CSS on the TyCHO runtime. `preview.py` serves the build at `http://127.0.0.1:8137/` until `--stop`, and `.github/workflows/pages.yml` deploys `main` to GitHub Pages.

```sh
npm --prefix web ci && npm --prefix web run build && uv run python site/build.py --fetch
uv run python site/preview.py
```
