# The site

The site of TyCHO is written by hand in HTML and CSS on the TyCHO runtime, without a site framework and without a bundler.
In each tool of the site, one shared runtime, `tycho.js`, is fetched from the site itself, unlike the pages that pytycho writes, in which the runtime and the data are embedded.
Every URL inside the site is relative, hence the site works under a path prefix, e.g. `https://<owner>.github.io/tycho/`, and at the root of a domain.

## Building

The site is assembled by `build.py` into `site/_build/`, which is emptied first and is not committed.

```sh
npm --prefix web ci && npm --prefix web run build
uv run python site/build.py
```

The steps in `STEPS` of `build.py` are run in order.

| Step | Output |
|---|---|
| `sources` | Every file of `site/` apart from `build.py`, this file, and `_build/` |
| `runtime` | `tycho.js`, copied from `web/dist/tycho.js` |
| `hero` | `hero/scene.tys` and `hero/data.tyd`, the scene of the viewer of the landing page, drawn from the members of JPL's L1 halo family in `examples/periodic-orbit-catalog/sample/` |
| `catalog` | `catalog/`, the releases of the catalog of periodic orbits, written by `catalog/build.py` as [the catalog](../docs/catalog.md) describes |
| `o` | Nothing new, since `o/` is copied by `sources`. With a built catalog, the step checks that the example link of `o/index.html` resolves in it |
| `tools` | The landing page, without the entries of the tools whose folder was not built |

A step whose input is missing raises `Skipped`, its reason is printed, and the next step is run.
The input of the step `catalog` is `examples/periodic-orbit-catalog/periodic-orbit-catalog-input.tyd`, which is downloaded as the `README.md` of that example describes.
The step fails when the release that it writes differs from the release pinned in `catalog/releases.json`.
The catalog does not have a page yet.
The builder of a tool is expected to write `<folder>/index.html` into the output.
On the landing page, the entry of each tool is an `<li data-folder="<folder>">` of the list of tools, and it is removed by the step `tools` while `<folder>/index.html` is missing, so that a dead link is never deployed.

## The page of an object

On the page `o/`, the objects of the fragment of its link are drawn and described.
A fragment `#tyo=...` holds the objects themselves, and any other fragment is an address or a name of [the catalog](../docs/catalog.md), which is read from `../catalog/`.
A `.tyo` file is opened from the file input or by a drop, and an identifier, an address, or a link from the field.
Whether a periodic orbit is a candidate is computed on the page, and its stability index too when the object does not give it.
In `web/test/object-page.test.ts`, the page is opened on a desktop and on a phone with the fixture catalog of `spec/catalog/fixture/` served as `catalog/`, hence the test does not need the full catalog.

The ratio of the width to the height of the box of the viewer of the landing page is set once, as `--hero-aspect` in `site.css`.
The camera of the viewer is framed for this ratio, and the box is kept at this ratio at every width, hence the family fills the box on a desktop and on a phone.

## Previewing

Serve the output under a path prefix, as GitHub Pages does, and open `http://localhost:8000/tycho/`.

```sh
mkdir -p /tmp/tycho-site && ln -sfn "$PWD/site/_build" /tmp/tycho-site/tycho
python3 -m http.server --directory /tmp/tycho-site 8000
```

## Testing and deploying

In `tests/test_site.py`, the site is built, and every link of its pages is checked to be relative and to point to a file of the output.
In `web/test/site-page.test.ts`, `site/_build/` is served under a path prefix and the landing page is opened in Chrome on a desktop and on a phone.
This page test is skipped while `site/_build/` is missing.
In the workflow `.github/workflows/pages.yml`, the site is built and the page test is run on every pull request.
At every push to `main`, the site is also deployed with GitHub Pages.
