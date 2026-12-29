"""Builds a self-contained HTML page, or one element for a slide, from a scene document, a data container, and the runtime bundle.

Both files are embedded base64-encoded as text in ``<script type="application/octet-stream">``
elements, so that a string of the scene cannot close a script tag. The container is embedded as it
is, since its arrays are already compressed. The two blocks are children of the ``<tycho-viewer>``
element, marked ``data-tycho="scene"`` and ``data-tycho="data"``, hence a page can contain several viewers.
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
                f"the base64 of the {what} is {len(encoded):,} characters, over the {MAX_STRING:,} that Chrome allows in one string, "
                "and the page would stay empty. Thin the scene's trajectory sets, or store fewer channels or trajectories"
            )
    return scene_b64, data_b64


def _viewer(scene_b64: str, data_b64: str, attributes: str) -> str:
    block = '<script type="application/octet-stream" data-tycho="{}" data-encoding="base64">{}</script>'
    return f"<tycho-viewer{attributes}>\n{block.format('scene', scene_b64)}\n{block.format('data', data_b64)}\n</tycho-viewer>"


def _check_theme(theme: Any) -> None:
    if theme not in ("dark", "light", None):
        raise ValueError(f'the theme is "dark" or "light", not {theme!r}')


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
    theme: str | None = None,
) -> str:
    """Render a standalone TyCHO page.

    :param document: The scene as a dictionary or the JSON text of ``scene.tys``.
    :param container: The encoded data container for the scene.
    :param title: The page title. Defaults to the scene's title or ``"TyCHO"``.
    :param runtime: A JavaScript override for development. Defaults to the bundled runtime.
    :param kiosk: Hide controls and autoplay for slides. Pass a flag or a token string such as
        ``"panels picker"`` to name the parts that stay visible.
    :param kiosk_phone: Set kiosk mode on phones, in the same form as ``kiosk``.
        On phones this overrides ``kiosk`` and ``minimal``.
    :param autoplay: Start the clock when the page loads.
    :param minimal: Set the viewer's minimal attribute as a flag or a token string such as ``"slide"``.
    :param board: ID of a declared panel with a 2D camera. Each displayed copy gets a pencil
        button for tracing sketches that the page can read from JavaScript.
    :param theme: The theme in which the page is opened, ``"dark"`` or ``"light"``. Defaults to that of the
        colors given in the scene, and without such colors to that of the reader's device. The reader can
        change it with the toggle at the top right.
    :returns: The HTML page as a string, with the runtime, scene, and data embedded.
    :raises ValueError: If the encoded scene or data exceeds :data:`MAX_STRING`, the board is
        undeclared, is a parameter panel, or has a 3D camera, the theme is invalid, or the runtime contains
        a closing script tag.
    :raises json.JSONDecodeError: If scene text is malformed.
    :raises TypeError: If the scene dictionary contains a value that cannot be serialized to JSON.
    :raises RuntimeError: If the bundled runtime is required and missing.
    """
    scene = json.loads(document) if isinstance(document, str) else document
    if title is None:
        title = scene.get("title") or "TyCHO"
    colors = {key: value for key, value in (scene.get("theme") or {}).items() if key != "font"}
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
        _check_board(scene, board)
        attrs += f' board="{html_escape.escape(board)}"'
    _check_theme(theme)
    if theme is not None:
        attrs += f' theme="{theme}"'
    for key, value in (
        ("{{TITLE}}", html_escape.escape(str(title))),
        ("{{COLORS}}", html_escape.escape(json.dumps(colors))),
        ("{{VIEWER}}", _viewer(scene_b64, data_b64, attrs)),
        ("{{RUNTIME}}", js),
    ):
        page = page.replace(key, value)
    return page


def build_embed(document: dict[str, Any] | str, container: bytes, **kwargs: Any) -> str:
    """Render the viewer element of a scene for embedding in a page or slide.

    :param document: The scene as a dictionary or the JSON text of ``scene.tys``.
    :param container: The encoded data container for the scene.
    :param kwargs: Viewer attributes such as ``theme="dark"`` or ``autoplay=True``.
        Trailing underscores are stripped, as in ``class_="wide"``, and remaining underscores
        become hyphens. ``True`` emits a valueless attribute. ``False`` and ``None`` omit the attribute
        when allowed by its validation.
    :returns: The viewer element with its encoded scene and data blocks. The host page
        loads :func:`runtime_js` once for all viewers.
    :raises ValueError: If an attribute name is invalid or reserved by the embedded scene or data blocks,
        the theme is invalid (supported values are ``"dark"``, ``"light"``, and ``None``), the board
        fails the checks in :func:`build_html`, or the encoded scene or data exceeds :data:`MAX_STRING`.
    :raises json.JSONDecodeError: If scene text is malformed when read to validate the board.
    :raises TypeError: If the scene dictionary contains a value that cannot be serialized to JSON.

    >>> import pytycho as ty
    >>> scene = ty.Scene()
    >>> frame = scene.frame("world")
    >>> track = scene.trajectory_set("track", frame=frame)
    >>> _ = track.add([[0, 0, 0], [1, 0, 0]])
    >>> scene.clock(channels=["@index"], frame_count=2)
    >>> _ = scene.panel("view", frame=frame, reference=ty.reference(track, 0), layers=[])
    >>> ty.build_embed(scene.to_document(), scene.to_container(), theme="dark").startswith("<tycho-viewer")
    True
    """
    attributes = ""
    for key, value in kwargs.items():
        name = key.rstrip("_").replace("_", "-")
        if not re.fullmatch(r"[A-Za-z][A-Za-z0-9-]*", name) or name in ("scene", "data"):
            raise ValueError(f"{key!r} cannot be an attribute of an embedded viewer")
        if name == "theme":
            _check_theme(value)
        if name == "board" and value is not False and value is not None:
            _check_board(document, value)
        if value is True:
            attributes += f" {name}"
        elif value is not False and value is not None:
            attributes += f' {name}="{html_escape.escape(str(value))}"'
    return _viewer(*_encoded(document, container), attributes)


def write_html(path: str | os.PathLike[str], document: dict[str, Any] | str, container: bytes, **kwargs: Any) -> dict[str, int]:
    """Write a standalone TyCHO page to disk.

    :param path: Destination file for the HTML page. An existing file is overwritten.
    :param document: The scene as a dictionary or the JSON text of ``scene.tys``.
    :param container: The encoded data container for the scene.
    :param kwargs: Rendering options forwarded to :func:`build_html`.
    :returns: The stored size in bytes of each array, keyed by name, and the HTML file size under ``"page"``.
    :raises OSError: If the page cannot be written or its size cannot be read.
    :raises ~pytycho.container.ContainerError: If the container is invalid or unsupported.
    :raises ValueError: If :func:`build_html` rejects a rendering input.
    :raises TypeError: If a rendering option is unknown or a scene value cannot be serialized to JSON.
    :raises RuntimeError: If the bundled runtime is required and missing.
    """
    out = Path(path)
    out.write_text(build_html(document, container, **kwargs), encoding="utf-8")
    stored = Container(container)
    sizes = {name: stored.stored_size(name) for name in stored.names}
    sizes["page"] = out.stat().st_size
    return sizes
