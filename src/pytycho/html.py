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
    kiosk: bool = False,
    minimal: bool | str = False,
    board: str | None = None,
) -> str:
    """Render a complete standalone TyCHO HTML page.

    Parameters
    ----------
    document : dict or str
        Scene document as a dictionary or as the JSON text of a scene.tys file.
    container : bytes
        Encoded TyCHO data container holding the arrays used by the scene.
    title : str or None, optional
        Page title. If None, use the scene's title, falling back to "TyCHO".
    runtime : str or None, optional
        JavaScript runtime to inline in the page. If None, use the bundled
        runtime.
    kiosk : bool, optional
        If True, hide the viewer controls and start playback automatically.
    minimal : bool or str, optional
        If True, enable the viewer's minimal mode. A nonempty string sets
        the value of the minimal attribute, for example "slide".
    board : str or None, optional
        ID of a declared panel to enable as a drawing board. The panel must
        support a 2D camera.

    Returns
    -------
    str
        Complete HTML page with the scene, data, and JavaScript runtime inlined.

    Raises
    ------
    ValueError
        If the base64-encoded scene or data exceeds the size limit, the
        runtime contains a closing script tag, or the board does not name
        a supported panel.
    json.JSONDecodeError
        If the scene text is invalid JSON when read to resolve the title
        or validate the board.
    RuntimeError
        If the bundled runtime is requested but missing.
    """
    if title is None:
        title = (json.loads(document) if isinstance(document, str) else document).get("title") or "TyCHO"
    js = runtime if runtime is not None else runtime_js()
    if "</script" in js.lower():
        raise ValueError("the runtime bundle contains a closing script tag")
    scene_b64, data_b64 = _encoded(document, container)
    page = _resource("template.html")
    attrs = ""
    if kiosk:
        attrs += " kiosk"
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
    """Render a TyCHO viewer snippet for embedding in an existing page.

    Parameters
    ----------
    document : dict or str
        Scene document as a dictionary or as the JSON text of a scene.tys file.
    container : bytes
        Encoded TyCHO data container holding the arrays used by the scene.
    **kwargs : Any
        Attributes for the viewer element. Trailing underscores are stripped
        and remaining underscores become hyphens, so ``class_`` becomes ``class``.
        True emits an attribute without a value. False and None omit it.

    Returns
    -------
    str
        A <tycho-viewer> element containing the encoded scene and data.
        The host page must load the JavaScript runtime separately.

    Raises
    ------
    ValueError
        If an attribute name is invalid or reserved (scene or data), the
        theme is unsupported, the board does not name a supported panel,
        or the base64-encoded scene or data exceeds the size limit.
    json.JSONDecodeError
        If the scene text is invalid JSON when read to validate the board.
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
    """Write a standalone TyCHO HTML page from :func:`build_html` to disk.

    Parameters
    ----------
    path : str or os.PathLike[str]
        Destination file for the generated HTML. The parent directory must
        already exist. If the file exists, it is overwritten.
    document : dict or str
        Scene document as a dictionary or as the JSON text of a scene.tys file.
    container : bytes
        Encoded TyCHO data container holding the arrays used by the scene.
    **kwargs : Any
        Options forwarded to build_html, such as title, kiosk, and minimal.

    Returns
    -------
    dict[str, int]
        Maps each array name to its stored size in bytes. The ``"page"``
        entry gives the size of the written HTML file in bytes.

    Raises
    ------
    OSError
        If the destination cannot be written, for example because its
        parent directory does not exist.
    ContainerError
        If the container bytes are invalid or use an unsupported format.
    ValueError
        If :func:`build_html` rejects the scene, data, or rendering options.
    TypeError
        If a keyword option is unsupported by :func:`build_html` or the
        scene dictionary contains a value that cannot be serialized to JSON.
    RuntimeError
        If the bundled JavaScript runtime is requested but missing.

    Examples
    --------
    With an existing scene and its matching data container, write the
    standalone page and check its size:

    >>> from pathlib import Path
    >>> from pytycho.html import write_html
    >>> document = Path("scene.tys").read_text(encoding="utf-8")
    >>> container = Path("data.tyd").read_bytes()
    >>> sizes = write_html("viewer.html", document, container)
    >>> sizes["page"] == Path("viewer.html").stat().st_size
    True
    """
    out = Path(path)
    out.write_text(build_html(document, container, **kwargs), encoding="utf-8")
    stored = Container(container)
    sizes = {name: stored.stored_size(name) for name in stored.names}
    sizes["page"] = out.stat().st_size
    return sizes
