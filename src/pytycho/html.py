"""Builds a self-contained HTML page, or one element for a slide, from a scene document, a data container, and the runtime bundle.

Both files are embedded base64-encoded as text in ``<script type="application/octet-stream">``
elements, so that a string of the scene cannot close a script tag. The container is embedded as it
is, since its arrays are already compressed. The two blocks are children of the ``<tycho-viewer>``
element, marked ``data-tycho="scene"`` and ``data-tycho="data"``, hence a page can hold several viewers.
The browser inflates the container's encoded arrays with the native ``DecompressionStream``, and parses
both with no library. The runtime itself is inlined by :func:`build_html`, so the page works offline,
from disk, inside an iframe on a reveal.js slide, or anywhere else a single HTML file can go.
:func:`build_embed` leaves the runtime out, for a page that vendors it once from :func:`runtime_js`.

The runtime bundle ships inside the wheel as ``pytycho/_static/tycho.js``, built from ``web/``
by ``npm run build``.
"""

from __future__ import annotations

import base64
import html as html_escape
import json
import os
import re
from importlib import resources
from pathlib import Path
from typing import Any

from .container import Container

MAX_STRING = 536_870_888


def _resource(name: str) -> str:
    return resources.files("pytycho").joinpath(name).read_text(encoding="utf-8")


def runtime_js() -> str:
    """The bundled browser runtime. Raises if the wheel was built without it."""
    try:
        return _resource("_static/tycho.js")
    except FileNotFoundError as err:
        raise RuntimeError(
            "pytycho/_static/tycho.js is missing: run `npm ci && npm run build` in web/ "
            "(a source checkout needs this once, and a published wheel includes it)"
        ) from err


def _encoded(document: dict[str, Any] | str, container: bytes) -> tuple[str, str]:
    text = document if isinstance(document, str) else json.dumps(document, separators=(",", ":"), ensure_ascii=False, allow_nan=False)
    scene_b64 = base64.b64encode(text.encode("utf-8")).decode("ascii")
    data_b64 = base64.b64encode(container).decode("ascii")
    for what, encoded in (("scene", scene_b64), ("data", data_b64)):
        if len(encoded) > MAX_STRING:
            raise ValueError(
                f"the base64 of the {what} is {len(encoded):,} characters, over the {MAX_STRING:,} that Chrome holds in one string, "
                "and the page would stay empty. Thin the scene's trajectory sets, or store fewer channels or trajectories"
            )
    return scene_b64, data_b64


def _viewer(scene_b64: str, data_b64: str, attributes: str) -> str:
    block = '<script type="application/octet-stream" data-tycho="{}" data-encoding="base64">{}</script>'
    return f"<tycho-viewer{attributes}>\n{block.format('scene', scene_b64)}\n{block.format('data', data_b64)}\n</tycho-viewer>"


def _check_board(document: dict[str, Any] | str, board: Any) -> None:
    panels = (json.loads(document) if isinstance(document, str) else document).get("panels", {})
    if not isinstance(board, str) or board not in panels:
        raise ValueError(f"the board is the id of a declared panel, and {board!r} is not one of {sorted(panels)}")
    if panels[board].get("kind") == "parameters":
        raise ValueError(f"a board needs a 2d camera, and the panel {board!r} is a parameter panel")
    if (panels[board].get("camera") or {}).get("kind") == "3d":
        raise ValueError(f"a board needs a 2d camera, and the panel {board!r} has a 3d camera")


def build_html(
    document: dict[str, Any] | str,
    container: bytes,
    *,
    title: str | None = None,
    runtime: str | None = None,
    kiosk: bool | str = False,
    kiosk_phone: bool | str = False,
    autoplay: bool = False,
    minimal: bool | str = False,
    board: str | None = None,
) -> str:
    """Renders the page as a string.

    ``document`` is the scene as a dict or as the text of ``scene.tys``. ``title`` defaults to the
    scene's title. ``kiosk`` hides the controls and autoplays, for slides, either as a flag or a token string such as
    ``"panels picker"``, which names the parts that stay. ``kiosk_phone``, in the same form, makes the viewer such a kiosk on a
    phone, in place of what ``kiosk`` and ``minimal`` say. ``autoplay`` plays the clock once the page is loaded.
    ``minimal`` applies the viewer's ``minimal`` attribute, either as a flag or a token string such as ``"slide"``.
    ``board`` is the id of a declared panel with a 2d camera. Every panel that shows it gets a pencil button,
    with which the person at the page draws sketches on the panel, and the page reads them from JavaScript.
    ``runtime`` overrides the bundled runtime, for development. Raises :class:`ValueError` when
    the base64 of the scene or of the data is longer than :data:`MAX_STRING`, for a ``board`` that is
    not a declared panel or that has a 3d camera, and for a ``runtime`` that holds a closing script tag.
    """
    if title is None:
        title = (json.loads(document) if isinstance(document, str) else document).get("title") or "TyCHO"
    js = runtime if runtime is not None else runtime_js()
    if "</script" in js.lower():
        raise ValueError("the runtime bundle contains a closing script tag")
    scene_b64, data_b64 = _encoded(document, container)
    page = _resource("template.html")
    attrs = ""
    if kiosk is True:
        attrs += " kiosk"
    elif isinstance(kiosk, str) and kiosk:
        attrs += f' kiosk="{html_escape.escape(kiosk)}"'
    if kiosk_phone is True:
        attrs += " kiosk-phone"
    elif isinstance(kiosk_phone, str) and kiosk_phone:
        attrs += f' kiosk-phone="{html_escape.escape(kiosk_phone)}"'
    if autoplay:
        attrs += " autoplay"
    if minimal is True:
        attrs += " minimal"
    elif isinstance(minimal, str) and minimal:
        attrs += f' minimal="{html_escape.escape(minimal)}"'
    if board is not None:
        _check_board(document, board)
        attrs += f' board="{html_escape.escape(board)}"'
    for key, value in (
        ("{{TITLE}}", html_escape.escape(str(title))),
        ("{{VIEWER}}", _viewer(scene_b64, data_b64, attrs)),
        ("{{RUNTIME}}", js),
    ):
        page = page.replace(key, value)
    return page


def build_embed(document: dict[str, Any] | str, container: bytes, **kwargs: Any) -> str:
    """Renders only the ``<tycho-viewer>`` element with its two blocks, for pasting into a slide.

    ``document`` is the scene as a dict or as the text of ``scene.tys``. Each keyword is an attribute of the element, e.g.
    ``theme="dark"`` or ``autoplay=True``, with an underscore written as a hyphen and a trailing underscore dropped, as in
    ``class_="wide"``. ``True`` gives an attribute without a value, and ``False`` and ``None`` leave it out. The output DOES NOT hold
    the runtime, which the page loads once for all its viewers from :func:`runtime_js`. Raises :class:`ValueError` for a ``theme``
    other than ``dark`` and ``light``, for a ``board`` that :func:`build_html` refuses, for a ``scene`` or ``data`` attribute,
    which the two blocks would override, for a name that is not an attribute name, and when the base64 of the scene or of the
    data is longer than :data:`MAX_STRING`.
    """
    attributes = ""
    for key, value in kwargs.items():
        name = key.rstrip("_").replace("_", "-")
        if not re.fullmatch(r"[A-Za-z][A-Za-z0-9-]*", name) or name in ("scene", "data"):
            raise ValueError(f"{key!r} cannot be an attribute of an embedded viewer")
        if name == "theme" and value not in ("dark", "light", None):
            raise ValueError(f'the theme is "dark" or "light", not {value!r}')
        if name == "board" and value is not False and value is not None:
            _check_board(document, value)
        if value is True:
            attributes += f" {name}"
        elif value is not False and value is not None:
            attributes += f' {name}="{html_escape.escape(str(value))}"'
    return _viewer(*_encoded(document, container), attributes)


def write_html(path: str | os.PathLike[str], document: dict[str, Any] | str, container: bytes, **kwargs: Any) -> dict[str, int]:
    """Writes the page from :func:`build_html` to ``path``, and returns the stored size in bytes of every array and of the page."""
    out = Path(path)
    out.write_text(build_html(document, container, **kwargs), encoding="utf-8")
    stored = Container(container)
    sizes = {name: stored.stored_size(name) for name in stored.names}
    sizes["page"] = out.stat().st_size
    return sizes
