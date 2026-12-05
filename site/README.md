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
| `sources` | Every file of `site/` apart from `build.py`, this file, `_build/`, and `catalog/` |
| `icons` | `brand/`, the logo of the Beeson group as the icon of the browser tab in three sizes, copied from `talk/brand/` |
| `runtime` | `tycho.js`, copied from `web/dist/tycho.js` |
| `hero` | `hero/scene.tys` and `hero/data.tyd`, the scene of the viewer of the landing page, drawn from the members of JPL's L1 halo family in `examples/periodic-orbit-catalog/sample/` |
| `catalog` | `catalog/`, the releases of the catalog of periodic orbits, written by `catalog/build.py` as [the catalog](../docs/catalog.md) describes, the catalog tool, and the single-file page of the periodic orbit catalog |
| `o` | Nothing new, since `o/` is copied by `sources`. With a built catalog, the step checks that the example link of `o/index.html` resolves in it |
| `tools` | The landing page, without the entries of the tools whose folder was not built |

The icons are linked from the landing page and from the page of each tool.
The terms of their use are in [`talk/brand/NOTICE.md`](../talk/brand/NOTICE.md).
They are not written into the single-file page of the periodic orbit catalog or into the pages that are written with pytycho, since these pages are passed on outside the group.
The step `icons` is skipped while `talk/brand/` is missing, as in the source distribution of pytycho, and the icons that are linked from the pages are then missing from the output.

A step whose input is missing raises `Skipped`, its reason is printed, and the next step is run.
The input of the step `catalog` is `examples/periodic-orbit-catalog/periodic-orbit-catalog-input.tyd`, which is downloaded as the `README.md` of that example describes.
The step fails when the release that it writes differs from the release pinned in `catalog/releases.json`.
The step leaves out the members of `catalog/excluded.json`, and gives the members of `catalog/corrected.json` the state, the period, the Jacobi constant, and the stability index that are stored there, as [the catalog](../docs/catalog.md#corrected-members) describes.
Both files are written by `uv run python site/catalog/correct.py`, in which the nearest periodic orbit of every member of either file is computed again from the input with the propagator of pytycho, in about 3 minutes on 10 cores.
For a member of the partner of a mirrored branch, the mirror image of the nearest periodic orbit is taken with `NEGATE` of `build.py`, and it must not be a candidate either.
With `--sample`, the step writes the small catalog of `spec/catalog/fixture/` in place of the release, for the tests, and does not need the input.
The workflow of the site never passes `--sample`.

The catalog tool is the page of the example `examples/periodic-orbit-catalog/` over a release in place of its embedded catalog.
The step copies `page.js`, `catalog.js`, and `page.css` of the example into `catalog/`, together with `catalog/index.html` and `catalog/tool.css` of the site.
On `<html>` of `index.html`, `data-catalog="./"` names the root of the catalog, from which `page.js` reads the manifest, and `data-theme="dark"` keeps the tool dark, as the landing page is.
The members of a branch are fetched with `members` of the runtime only when the branch is first shown.
The data that a release lacks, i.e. the bifurcations, the pieces, the ends of a family, and the maps of the bodies, are not shown, and the switch of the period-triplings is disabled.
The step also writes `catalog/periodic-orbit-catalog.html`, the single-file page that `build.py` of the example writes from the same input, and writes its size into the link to it in the header of the tool.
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
In `web/test/site-catalog-page.test.ts`, the catalog tool is opened in the same way, from `site/_build/` when it holds the tool, and otherwise from a site that the test builds with `--sample`.
In the workflow `.github/workflows/pages.yml`, the input of the catalog is downloaded from the GitHub Release v0.5.0 and checked against its SHA-256, the site is built, and both page tests are run on every pull request.
At every push to `main`, the site is also deployed with GitHub Pages.
