"""The object tool of tycho.observer, opened with :func:`show`, and their contribution to the catalog, prepared with :func:`contribute`.

Both calls are described in the section Showing and contributing objects of the page Objects of the docs.
"""

from __future__ import annotations

import os
import warnings
import webbrowser
import zipfile
from collections.abc import Iterable, Mapping
from pathlib import Path
from typing import Any, NamedTuple
from urllib.parse import quote

from .container import ContainerWriter
from .objects import _envelope_text, _fail, array_reference, encode_link, identifier, validate_object, write

OBSERVER = "https://tycho.observer/"
LINK_LIMIT = 1800
FORM = "https://github.com/beeson-group/tycho/issues/new?template=contribute-object.yml"
FORM_LIMIT = 6000

_URI_SAFE = "!*'()"


class Contribution(NamedTuple):
    """The files written by :func:`contribute`, the link of the filled form, and the file to drag into the form, if one is needed."""

    files: list[Path]
    link: str
    attach: Path | None


def _checked(objects: Iterable[Mapping[str, Any]]) -> list[Mapping[str, Any]]:
    objects = list(objects)
    if not objects:
        raise ValueError("the list of objects is empty, and at least one object is needed")
    for obj in objects:
        validate_object(obj)
    return objects


def _page(observer: str) -> str:
    return observer.rstrip("/") + "/o/"


def show(
    objects: Iterable[Mapping[str, Any]], path: str | os.PathLike[str] | None = None, *, observer: str = OBSERVER, browse: bool = True
) -> str:
    """The link of ``objects`` on the object tool, ``<observer>o/#tyo=...``, opened in the browser unless ``browse`` is false.

    The objects are written into the fragment of the link with :func:`encode_link`. A link longer than ``LINK_LIMIT``, i.e. 1,800
    characters, is not built. The objects are then written to the ``.tyo`` file at ``path``, by default ``<identifier>.tyo`` in the
    current directory, where the identifier is that of the first object. The object tool ``<observer>o/`` is returned and opened without
    the objects, and a :class:`UserWarning` is issued with the path of the file to drop on this tool. The address of tycho.observer is
    ``https://tycho.observer/`` unless ``observer`` is given.

    Raises :class:`~pytycho.ObjectError` on an invalid object, and :class:`ValueError` on an empty list.
    """
    objects = _checked(objects)
    link = _page(observer) + encode_link(objects)
    if len(link) > LINK_LIMIT:
        target = Path(path) if path is not None else Path(f"{identifier(objects[0])}.tyo")
        write(target, objects)
        link = _page(observer)
        warnings.warn(
            f"the link of the objects would be longer than {LINK_LIMIT} characters, hence they are written to {target}. "
            f"Open {link} and drop the file on it",
            UserWarning,
            stacklevel=2,
        )
    if browse:
        webbrowser.open(link)
    return link


def _references(obj: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    blocks = (obj["recipe"], obj.get("parameters", {}), obj.get("samples", {}))
    return [v for block in blocks for v in block.values() if isinstance(v, Mapping)]


def contribute(
    objects: Iterable[Mapping[str, Any]], directory: str | os.PathLike[str], arrays: Iterable[Any] = (), *, browse: bool = True
) -> Contribution:
    """Writes the files of a contribution of ``objects`` to the catalog into ``directory``, and fills the form of GitHub with them.

    The objects are checked with :func:`validate_object` and written to ``<identifier>.tyo``, where the identifier is that of
    the first object. When the objects refer to arrays, each array is looked up in ``arrays`` by its reference and written to
    ``<identifier>.tyd``. Raises :class:`~pytycho.ObjectError` with rule `object-array` when one of them is missing, and
    :class:`ValueError` on an empty list.

    The link of the new-issue form of ``beeson-group/tycho`` carries the ``.tyo`` text in the field Object. Above ``FORM_LIMIT``,
    i.e. 6,000 characters, the field is left empty and the ``.tyo`` file is copied to ``<identifier>.json``, a type that GitHub
    accepts as an attachment. The ``.tyo`` and ``.tyd`` files of objects with arrays are packed into ``<identifier>.zip``. This
    file is returned as ``attach``, and a :class:`UserWarning` is issued with its path, to be dragged into the field Files of the
    form. The form is opened in the browser unless ``browse`` is false. The author fills in the other fields and submits it.

    A contribution needs a figure or a video of the objects, which pytycho DOES NOT make. Open the objects on the object tool with
    :func:`show`, and save a picture or a video there with the export of the viewer.
    """
    objects = _checked(objects)
    stem = identifier(objects[0])
    stored = {array_reference(array)["sha256"]: array for array in arrays}
    references = [ref for obj in objects for ref in _references(obj)]
    for ref in references:
        if ref["sha256"] not in stored:
            _fail("object-array", f"the array {ref['sha256']} of shape {ref['shape']} is not among the arrays given")
    out = Path(directory)
    out.mkdir(parents=True, exist_ok=True)
    files = [out / f"{stem}.tyo"]
    write(files[0], objects)
    if references:
        writer = ContainerWriter()
        for ref in references:
            if ref["sha256"] not in writer.arrays:
                writer.add_array(ref["sha256"], stored[ref["sha256"]], ref["dtype"])
        files.append(out / f"{stem}.tyd")
        writer.write(files[1])
    link = FORM + "&title=" + quote(f"Object {stem}", safe=_URI_SAFE)
    filled = link + "&object=" + quote(_envelope_text(objects), safe=_URI_SAFE)
    attach = None
    if references:
        attach = out / f"{stem}.zip"
        with zipfile.ZipFile(attach, "w", zipfile.ZIP_DEFLATED) as z:
            for f in files:
                z.write(f, f.name)
    elif len(filled) > FORM_LIMIT:
        attach = out / f"{stem}.json"
        attach.write_bytes(files[0].read_bytes())
    if attach is not None:
        files.append(attach)
        warnings.warn(f"drag {attach} into the field Files of the form of GitHub", UserWarning, stacklevel=2)
    if len(filled) <= FORM_LIMIT:
        link = filled
    if browse:
        webbrowser.open(link)
    return Contribution(files, link, attach)
