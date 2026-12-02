from __future__ import annotations

import gzip
import importlib.util
import os
import shutil
import sys
import urllib.request
from pathlib import Path

from sphinx.util import logging
from sphinx.util.docutils import SphinxDirective
from sphinx.util.tags import Tags

tags: Tags = globals()["tags"]
logger = logging.getLogger("conf")

DOCS = Path(__file__).resolve().parent
ROOT = DOCS.parent
sys.path.insert(0, str(ROOT / "src"))
sys.path.insert(0, str(DOCS))

import reference

import pytycho

SCENE_FORMAT = "0.6"
REPOSITORY = "https://github.com/beeson-group/tycho"

project = "TyCHO"
author = "the TyCHO authors"
release = pytycho.__version__
version = ".".join(release.split(".")[:2])


def _copyright() -> str:
    notice = ROOT / "NOTICE"
    lines = notice.read_text(encoding="utf-8").splitlines() if notice.is_file() else []
    return next((line.removeprefix("Copyright ") for line in lines if line.startswith("Copyright ")), f"2026 {author}")


copyright = _copyright()

extensions = [
    "myst_parser",
    "sphinx.ext.autodoc",
    "sphinx.ext.intersphinx",
    "sphinx_autodoc_typehints",
    "sphinx_design",
    "sphinx.ext.napoleon",
]
if importlib.util.find_spec("sphinx_llms_txt"):
    extensions.append("sphinx_llms_txt")

exclude_patterns = ["_build", "_extra", "README.md", "requirements.txt", ".DS_Store"]
suppress_warnings = ["misc.highlighting_failure"]
highlight_language = "none"

myst_enable_extensions = ["colon_fence", "substitution"]
myst_heading_anchors = 3
myst_url_schemes = {"http": None, "https": None, "mailto": None, "site": "{{path}}"}

EXTRA = DOCS / "_extra"
STAGED = EXTRA / "schema" / SCENE_FORMAT
STAGED.mkdir(parents=True, exist_ok=True)
for _name in ("scene.schema.json", "tycho-scene.md"):
    shutil.copyfile(ROOT / "spec" / _name, STAGED / _name)

EXAMPLES = EXTRA / "examples"
EXAMPLE_PAGES = ("broucke", "manifolds", "s-to-z", "zeta", "periodic-orbit-catalog", "board")
RELEASE_ASSETS = "https://github.com/beeson-group/tycho/releases/latest/download/"


def fetch_example_pages(dest: Path) -> None:
    dest.mkdir(parents=True, exist_ok=True)
    for name in [f"{page}.{ext}" for page in EXAMPLE_PAGES for ext in ("html", "png")]:
        try:
            with urllib.request.urlopen(RELEASE_ASSETS + name, timeout=300) as response:
                (dest / name).write_bytes(response.read())
        except OSError as error:
            logger.info("%s not fetched: %s", name, error)


if os.environ.get("READTHEDOCS") == "True" or os.environ.get("TYCHO_DOCS_EXAMPLES") == "1":
    fetch_example_pages(EXAMPLES)

reference.write(DOCS / "reference.md")

myst_substitutions = {
    "version": release,
    "scene_format": SCENE_FORMAT,
    "schema_link": f"[`schema/{SCENE_FORMAT}/scene.schema.json`](site:schema/{SCENE_FORMAT}/scene.schema.json)",
    "spec_link": f"[`schema/{SCENE_FORMAT}/tycho-scene.md`](site:schema/{SCENE_FORMAT}/tycho-scene.md)",
}
for _page in EXAMPLE_PAGES:
    _jinja_name = _page.replace("-", "_")
    _path = EXAMPLES / f"{_page}.html"
    if _path.is_file():
        _bytes = _path.read_bytes()
        tags.add(f"{_jinja_name}_page")
        myst_substitutions[f"{_jinja_name}_size"] = f"{len(_bytes) / 1e6:.1f} MB"
        myst_substitutions[f"{_jinja_name}_transfer"] = f"{len(gzip.compress(_bytes, 6)) / 1e6:.1f} MB"
    else:
        myst_substitutions[f"{_jinja_name}_size"] = myst_substitutions[f"{_jinja_name}_transfer"] = "unknown"
    if (EXAMPLES / f"{_page}.png").is_file():
        tags.add(f"{_jinja_name}_poster")

autodoc_member_order = "bysource"
always_document_param_types = True
typehints_defaults = "comma"

intersphinx_mapping = {
    "python": ("https://docs.python.org/3", None),
    "numpy": ("https://numpy.org/doc/stable/", None),
}

html_theme = "pydata_sphinx_theme"
html_baseurl = os.environ.get("READTHEDOCS_CANONICAL_URL", "")
html_title = f"TyCHO {release}"
html_extra_path = ["_extra"]
html_static_path = ["_static"]
html_css_files = ["tycho.css"]
html_show_sourcelink = False
html_theme_options = {
    "github_url": REPOSITORY,
    "header_links_before_dropdown": 7,
    "navbar_align": "left",
    "show_toc_level": 2,
    "footer_start": ["copyright"],
    "footer_end": ["sphinx-version", "theme-version"],
}

llms_txt_summary = (
    "TyCHO writes animated, interactive astrodynamics pages, each one self-contained HTML file: "
    "pytycho declares a scene over NumPy arrays, and the browser runtime draws it."
)


class IncludeIfPresent(SphinxDirective):
    required_arguments = 1
    has_content = True

    def run(self):
        rel, path = self.env.relfn2path(self.arguments[0], self.env.docname)
        self.env.note_dependency(rel)
        if Path(path).is_file():
            return self.parse_text_to_nodes(Path(path).read_text(encoding="utf-8"), allow_section_headings=True)
        return self.parse_content_to_nodes(allow_section_headings=True)


def setup(app):
    app.add_directive("include-if-present", IncludeIfPresent)
