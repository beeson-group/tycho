from __future__ import annotations

import json
import zipfile
from pathlib import Path

import numpy as np
import pytest

import pytycho as ty
from pytycho import links
from pytycho.container import Container

CASES = json.loads((Path(__file__).resolve().parents[1] / "spec" / "objects" / "show-contribute.json").read_text(encoding="utf-8"))
HALO = CASES["contribute"][0]["objects"]


@pytest.fixture(autouse=True)
def opened(monkeypatch):
    seen: list[str] = []
    monkeypatch.setattr(links.webbrowser, "open", lambda url: seen.append(url) or True)
    return seen


def test_the_constants_are_those_of_the_shared_cases():
    assert (CASES["observer"], CASES["link_limit"], CASES["form"], CASES["form_limit"]) == (
        links.OBSERVER,
        links.LINK_LIMIT,
        links.FORM,
        links.FORM_LIMIT,
    )


@pytest.mark.parametrize("case", CASES["show"], ids=lambda c: c["name"])
def test_show_puts_the_objects_in_the_link_of_the_page_or_in_a_file(case, tmp_path, monkeypatch, opened):
    monkeypatch.chdir(tmp_path)
    page = case["observer"] + "o/"
    if case["fits"]:
        link = ty.show(case["objects"], observer=case["observer"])
        assert link.startswith(page + "#tyo=")
        assert len(link) <= links.LINK_LIMIT
        assert ty.decode_link(link) == case["objects"]
        assert list(tmp_path.iterdir()) == []
    else:
        with pytest.warns(UserWarning, match="drop the file on it"):
            link = ty.show(case["objects"], observer=case["observer"])
        assert link == page
        assert ty.read(tmp_path / f"{ty.identifier(case['objects'][0])}.tyo") == case["objects"]
    assert opened == [link]


def test_show_writes_a_long_link_to_the_path_given_and_opens_nothing_when_told(tmp_path, opened):
    many = CASES["show"][2]["objects"]
    with pytest.warns(UserWarning, match="many.tyo"):
        assert ty.show(many, tmp_path / "many.tyo", browse=False) == links.OBSERVER + "o/"
    assert ty.read(tmp_path / "many.tyo") == many
    assert opened == []


def test_show_takes_an_address_of_tycho_observer_without_its_last_slash():
    assert ty.show(HALO, observer="http://localhost:8000", browse=False).startswith("http://localhost:8000/o/#tyo=")


def test_show_and_contribute_refuse_an_empty_list_and_an_invalid_object(tmp_path):
    with pytest.raises(ValueError, match="at least one object"):
        ty.show([], browse=False)
    with pytest.raises(ValueError, match="at least one object"):
        ty.contribute([], tmp_path, browse=False)
    with pytest.raises(ty.ObjectError, match=r"^object-kind: "):
        ty.contribute([{"kind": "torus", "recipe": {}}], tmp_path, browse=False)


@pytest.mark.parametrize("case", CASES["contribute"], ids=lambda c: c["name"])
def test_contribute_fills_the_form_with_the_objects_up_to_its_limit(case, tmp_path, opened):
    stem = ty.identifier(case["objects"][0])
    if case["attach"]:
        with pytest.warns(UserWarning, match=f"{stem}.json"):
            made = ty.contribute(case["objects"], tmp_path)
        attach = tmp_path / f"{stem}.json"
        assert made.attach == attach
        assert made.files == [tmp_path / f"{stem}.tyo", attach]
        assert attach.read_bytes() == made.files[0].read_bytes()
    else:
        made = ty.contribute(case["objects"], tmp_path)
        assert made.attach is None
        assert made.files == [tmp_path / f"{stem}.tyo"]
    assert made.link == case["link"]
    assert ty.read(made.files[0]) == case["objects"]
    assert opened == [made.link]


def test_contribute_writes_the_arrays_of_a_family_and_a_zip_to_attach(tmp_path, opened):
    state = np.array([[-0.4145618480314011, 0.0, 0.9075312043329507, 0.0, 1.4076145460136695, 0.0]])
    period = np.array([3.123314392276159])
    recipe = {
        "model": "cr3bp/1",
        "mass_ratio": 0.01215058560962404,
        "state": ty.array_reference(state),
        "period": ty.array_reference(period),
    }
    family = {"kind": "family", "recipe": recipe}
    stem = ty.identifier(family)
    with pytest.warns(UserWarning, match=f"{stem}.zip"):
        made = ty.contribute([family], tmp_path / "out", [period, state, np.zeros(3)], browse=False)
    out = tmp_path / "out"
    assert made.files == [out / f"{stem}.tyo", out / f"{stem}.tyd", out / f"{stem}.zip"]
    attach = out / f"{stem}.zip"
    assert made.attach == attach
    assert "&object=" in made.link
    container = Container((out / f"{stem}.tyd").read_bytes())
    assert sorted(container.names) == sorted([recipe["state"]["sha256"], recipe["period"]["sha256"]])
    np.testing.assert_array_equal(ty.resolve_array(recipe["state"], container), state)
    with zipfile.ZipFile(attach) as z:
        assert sorted(z.namelist()) == [f"{stem}.tyd", f"{stem}.tyo"]
    assert opened == []


def test_contribute_refuses_a_family_whose_arrays_are_not_given(tmp_path):
    recipe = {
        "model": "cr3bp/1",
        "mass_ratio": 0.5,
        "state": ty.array_reference(np.zeros((1, 6))),
        "period": ty.array_reference(np.ones(1)),
    }
    with pytest.raises(ty.ObjectError, match=r"^object-array: "):
        ty.contribute([{"kind": "family", "recipe": recipe}], tmp_path, [np.zeros((1, 6))], browse=False)
    assert list(tmp_path.iterdir()) == []
